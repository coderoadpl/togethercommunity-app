import { describe, expect, it } from 'vitest';

import {
  absoluteBrandingAssetUrl,
  DELETED_MEMBER_DISPLAY,
  isMemberTombstone,
  isReservedTenantSlug,
  memberTombstone,
  mergeSignInNotice,
  resolveInvoiceVat,
  resolveTenantLogo,
  resolveTenantSocial,
  resolveVideoAutoplay,
  tenantSchema,
  tenantSettingsSchema,
  updateTenantSettingsInputSchema,
} from './tenant.js';

describe('resolveTenantLogo', () => {
  it('picks the variant matching the background', () => {
    const branding = { logoUrl: '/light.svg', logoDarkUrl: '/dark.svg' };

    expect(resolveTenantLogo(branding, 'light')).toBe('/light.svg');
    expect(resolveTenantLogo(branding, 'dark')).toBe('/dark.svg');
  });

  it('serves the only uploaded variant on both backgrounds', () => {
    const lightOnly = { logoUrl: '/light.svg', logoDarkUrl: null };
    const darkOnly = { logoUrl: null, logoDarkUrl: '/dark.svg' };

    expect(resolveTenantLogo(lightOnly, 'light')).toBe('/light.svg');
    expect(resolveTenantLogo(lightOnly, 'dark')).toBe('/light.svg');
    expect(resolveTenantLogo(darkOnly, 'light')).toBe('/dark.svg');
    expect(resolveTenantLogo(darkOnly, 'dark')).toBe('/dark.svg');
  });

  it('treats a tenant without any logo and without the dark field as unbranded', () => {
    expect(resolveTenantLogo({ logoUrl: null, logoDarkUrl: null }, 'dark')).toBeNull();
    expect(resolveTenantLogo({ logoUrl: null }, 'light')).toBeNull();
    expect(resolveTenantLogo({ logoUrl: '/light.svg' }, 'dark')).toBe('/light.svg');
  });
});

describe('absoluteBrandingAssetUrl', () => {
  it('resolves app-relative asset paths against the tenant origin', () => {
    expect(absoluteBrandingAssetUrl('/api/public/assets/logo/a.png', 'https://acme.together.test'))
      .toBe('https://acme.together.test/api/public/assets/logo/a.png');
  });

  it('keeps an absolute pointer and passes a missing one through', () => {
    expect(absoluteBrandingAssetUrl('https://cdn.example.com/a.png', 'https://acme.together.test'))
      .toBe('https://cdn.example.com/a.png');
    expect(absoluteBrandingAssetUrl(null, 'https://acme.together.test')).toBeNull();
  });
});

describe('isReservedTenantSlug', () => {
  it('reserves the platform host label', () => {
    expect(isReservedTenantSlug('start')).toBe(true);
    expect(isReservedTenantSlug('starter')).toBe(false);
  });
});

describe('resolveVideoAutoplay', () => {
  it.each([
    { defaultValue: false, overrideAllowed: false, memberValue: null, expected: false },
    { defaultValue: true, overrideAllowed: false, memberValue: false, expected: true },
    { defaultValue: false, overrideAllowed: true, memberValue: null, expected: false },
    { defaultValue: true, overrideAllowed: true, memberValue: null, expected: true },
    { defaultValue: false, overrideAllowed: true, memberValue: true, expected: true },
    { defaultValue: true, overrideAllowed: true, memberValue: false, expected: false },
  ])(
    'resolves default=$defaultValue override=$overrideAllowed member=$memberValue',
    ({ defaultValue, overrideAllowed, memberValue, expected }) => {
      expect(resolveVideoAutoplay({
        videoAutoplayDefault: defaultValue,
        memberVideoAutoplayOverride: overrideAllowed,
      }, memberValue)).toBe(expected);
    },
  );
});

describe('tenantSchema', () => {
  it('requires declared lifecycle status and plan values', () => {
    const tenant = {
      id: 'tenant-1',
      slug: 'acme',
      name: 'Acme',
      status: 'active',
      plan: 'self_hosted',
      contentVersion: 1,
    };

    expect(tenantSchema.parse(tenant)).toEqual(tenant);
    expect(tenantSchema.safeParse({ ...tenant, status: 'deleted' }).success).toBe(false);
    expect(tenantSchema.safeParse({ ...tenant, plan: 'enterprise' }).success).toBe(false);
  });
});

describe('updateTenantSettingsInputSchema', () => {
  it('leaves omitted fields undefined so the use-case can keep the stored value', () => {
    const parsed = updateTenantSettingsInputSchema.parse({});
    expect('billingPortalUrl' in parsed).toBe(false);
    expect('bunnyStreamLibraryId' in parsed).toBe(false);
    expect('bunnyStreamCdnHostname' in parsed).toBe(false);
  });

  it('treats an empty string as an explicit clear (null)', () => {
    expect(updateTenantSettingsInputSchema.parse({ billingPortalUrl: '' })).toEqual({ billingPortalUrl: null });
    expect(updateTenantSettingsInputSchema.parse({ bunnyStreamLibraryId: '' })).toEqual({ bunnyStreamLibraryId: null });
    expect(updateTenantSettingsInputSchema.parse({ bunnyStreamCdnHostname: '' })).toEqual({
      bunnyStreamCdnHostname: null,
    });
  });

  it('passes null through as a clear', () => {
    expect(updateTenantSettingsInputSchema.parse({ billingPortalUrl: null })).toEqual({ billingPortalUrl: null });
  });

  it('keeps a valid billing-portal URL and trims a library id', () => {
    expect(updateTenantSettingsInputSchema.parse({ billingPortalUrl: 'https://billing.example.com' })).toEqual({
      billingPortalUrl: 'https://billing.example.com',
    });
    expect(updateTenantSettingsInputSchema.parse({ bunnyStreamLibraryId: '  lib-1  ' })).toEqual({
      bunnyStreamLibraryId: 'lib-1',
    });
    expect(updateTenantSettingsInputSchema.parse({ bunnyStreamCdnHostname: '  vz-demo.b-cdn.net  ' })).toEqual({
      bunnyStreamCdnHostname: 'vz-demo.b-cdn.net',
    });
  });

  it('rejects a malformed billing-portal URL rather than storing garbage', () => {
    expect(updateTenantSettingsInputSchema.safeParse({ billingPortalUrl: 'not-a-url' }).success).toBe(false);
  });

  it('accepts only a bare CDN hostname', () => {
    expect(updateTenantSettingsInputSchema.safeParse({ bunnyStreamCdnHostname: 'vz-demo.b-cdn.net' }).success).toBe(true);
    expect(updateTenantSettingsInputSchema.safeParse({ bunnyStreamCdnHostname: 'https://vz-demo.b-cdn.net' }).success).toBe(false);
    expect(updateTenantSettingsInputSchema.safeParse({ bunnyStreamCdnHostname: 'vz-demo.b-cdn.net/path' }).success).toBe(false);
  });

  it('leaves missing cross-border VAT fields missing and refuses an edit without a known field', () => {
    const complete = { enabled: true, destinationTaxationChosen: false, ossRegistered: false, courseSupplyClassification: 'electronic_service', vatUeRegistered: true };
    const parsed = (crossBorderVat: unknown) => updateTenantSettingsInputSchema.safeParse({ crossBorderVat });
    expect(parsed({ vatUeRegistered: true })).toEqual({ success: true, data: { crossBorderVat: { vatUeRegistered: true } } });
    expect(parsed({ ...complete, note: 'ignored' })).toEqual({ success: true, data: { crossBorderVat: complete } });
    expect(parsed(null)).toEqual({ success: true, data: { crossBorderVat: null } });
    const refusal = (crossBorderVat: unknown) => parsed(crossBorderVat).error?.flatten().fieldErrors.crossBorderVat;
    for (const edit of [{}, { ossRegistered: undefined }, { ossRegistered: null }, { ossRegistered: 'yes' }]) {
      expect(refusal(edit)).toEqual([expect.stringContaining('Send at least one valid field')]);
    }
    expect(refusal({ enabled: true, ossRegistred: true })).toEqual([expect.stringContaining("'ossRegistred'")]);
  });

  it('leaves missing seller fields missing', () => {
    for (const edit of [{ invoiceSellerAddress: 'Example Street 2' }, { invoiceVatMode: 'exempt' }, { billingPortalUrl: null }]) {
      expect(updateTenantSettingsInputSchema.parse(edit)).toStrictEqual(edit);
    }
  });

  it('accepts supported domestic VAT rates and rejects arbitrary rates', () => {
    expect(updateTenantSettingsInputSchema.parse({ invoiceVatRatePercent: 8 })).toEqual({
      invoiceVatRatePercent: 8,
    });
    expect(updateTenantSettingsInputSchema.safeParse({ invoiceVatRatePercent: 12 }).success).toBe(false);
  });

  it('accepts partial exemption updates and validates individual field bounds', () => {
    expect(updateTenantSettingsInputSchema.safeParse({ invoiceVatMode: 'exempt' }).success).toBe(true);
    expect(updateTenantSettingsInputSchema.safeParse({
      invoiceVatMode: 'exempt',
      invoiceExemptionBasisKind: 'art_43_1',
      invoiceExemptionBasis: 'art. 43 ust. 1 pkt 2',
    }).success).toBe(true);
    expect(updateTenantSettingsInputSchema.safeParse({
      invoiceVatMode: 'exempt',
      invoiceExemptionBasisKind: 'other',
      invoiceExemptionBasis: 'x'.repeat(257),
    }).success).toBe(false);
  });

  it('accepts a renamed tenant and social profiles without exposing a slug update', () => {
    expect(updateTenantSettingsInputSchema.parse({
      name: '  Acme Academy  ',
      socialLinks: [{ label: 'YouTube', url: 'https://youtube.com/@acme' }],
      slug: 'renamed-slug',
    })).toEqual({
      name: 'Acme Academy',
      socialLinks: [{ label: 'YouTube', url: 'https://youtube.com/@acme' }],
    });
  });

  it('rejects empty names, malformed profile urls and more than eight links', () => {
    expect(updateTenantSettingsInputSchema.safeParse({ name: '   ' }).success).toBe(false);
    expect(updateTenantSettingsInputSchema.safeParse({
      socialLinks: [{ label: 'YouTube', url: 'not-a-url' }],
    }).success).toBe(false);
    expect(updateTenantSettingsInputSchema.safeParse({
      socialLinks: [{ label: 'YouTube', url: 'javascript:alert(1)' }],
    }).success).toBe(false);
    expect(updateTenantSettingsInputSchema.safeParse({
      socialLinks: Array.from({ length: 9 }, (_, index) => ({
        label: `Profile ${String(index)}`,
        url: `https://social.example.com/${String(index)}`,
      })),
    }).success).toBe(false);
  });
});

describe('resolveInvoiceVat', () => {
  const base = tenantSettingsSchema.parse({
    name: 'Acme',
    signInNotice: { enabled: false, text: '' },
    billingPortalUrl: null,
    bunnyStreamLibraryId: null,
    bunnyStreamCdnHostname: null,
  });

  it('distinguishes configured, unset, and incomplete treatments', () => {
    expect(resolveInvoiceVat({ ...base, invoiceVatRatePercent: 23 })).toEqual({
      ok: true,
      treatment: { kind: 'rate', percent: 23 },
    });
    expect(resolveInvoiceVat(base)).toEqual({ ok: false, reason: 'unset' });
    expect(resolveInvoiceVat({ ...base, invoiceVatMode: null, invoiceVatRatePercent: 23 })).toEqual({
      ok: false,
      reason: 'unset',
    });
    expect(resolveInvoiceVat({ ...base, invoiceVatMode: 'exempt' })).toEqual({
      ok: false,
      reason: 'exempt_basis_missing',
    });
    expect(resolveInvoiceVat({
      ...base,
      invoiceVatMode: 'exempt',
      invoiceExemptionBasisKind: 'other_statute',
      invoiceExemptionBasis: 'Section 1 of the regulation',
    })).toEqual({
      ok: true,
      treatment: {
        kind: 'exempt',
        basisKind: 'other_statute',
        basis: 'Section 1 of the regulation',
      },
    });
  });
});

describe('resolveTenantSocial', () => {
  const tenant = {
    id: 'tenant-1', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1,
  } as const;

  it('falls back to the tenant name and logo', () => {
    expect(resolveTenantSocial(tenant, {
      name: 'Acme',
      socialLinks: [],
      signInNotice: { enabled: false, text: '' },
      billingPortalUrl: null,
      bunnyStreamLibraryId: null,
      bunnyStreamCdnHostname: null,
      logoUrl: '/logo.svg',
      logoDarkUrl: null,
      accentColor: null,
      accentLight: null,
      faviconUrl: null,
      ogTitle: null,
      ogDescription: null,
      ogImageUrl: null,
      supportEmail: null,
      supportUrl: null,
      termsUrl: null,
      privacyUrl: null,
      defaultHomeSpaceId: null,
    }, 'https://acme.together.test')).toEqual({
      title: 'Acme',
      description: null,
      imageUrl: 'https://acme.together.test/logo.svg',
    });
  });

  it('prefers configured social metadata', () => {
    expect(resolveTenantSocial(tenant, {
      name: 'Acme',
      socialLinks: [],
      signInNotice: { enabled: false, text: '' },
      billingPortalUrl: null,
      bunnyStreamLibraryId: null,
      bunnyStreamCdnHostname: null,
      logoUrl: '/logo.svg',
      logoDarkUrl: null,
      accentColor: null,
      accentLight: null,
      faviconUrl: null,
      ogTitle: 'Acme Academy',
      ogDescription: 'Learn with Acme',
      ogImageUrl: 'https://cdn.example.com/social.png',
      supportEmail: null,
      supportUrl: null,
      termsUrl: null,
      privacyUrl: null,
      defaultHomeSpaceId: null,
    }, 'https://acme.together.test')).toEqual({
      title: 'Acme Academy',
      description: 'Learn with Acme',
      imageUrl: 'https://cdn.example.com/social.png',
    });
  });

  it('falls back to the dark logo when it is the only uploaded variant', () => {
    expect(resolveTenantSocial(tenant, {
      name: 'Acme',
      socialLinks: [],
      signInNotice: { enabled: false, text: '' },
      billingPortalUrl: null,
      bunnyStreamLibraryId: null,
      bunnyStreamCdnHostname: null,
      logoUrl: null,
      logoDarkUrl: '/api/public/assets/logo-dark/dark.png',
      accentColor: null,
      accentLight: null,
      faviconUrl: null,
      ogTitle: null,
      ogDescription: null,
      ogImageUrl: null,
      supportEmail: null,
      supportUrl: null,
      termsUrl: null,
      privacyUrl: null,
      defaultHomeSpaceId: null,
    }, 'https://acme.together.test')).toEqual({
      title: 'Acme',
      description: null,
      imageUrl: 'https://acme.together.test/api/public/assets/logo-dark/dark.png',
    });
  });
});

describe('tenantSettingsSchema', () => {
  it('accepts a fully-cleared settings row', () => {
    expect(tenantSettingsSchema.parse({
      name: 'Acme',
      signInNotice: { enabled: false, text: '' },
      billingPortalUrl: null,
      bunnyStreamLibraryId: null,
      bunnyStreamCdnHostname: null,
    })).toEqual({
      name: 'Acme',
      socialLinks: [],
      signInNotice: { enabled: false, text: '' },
      billingPortalUrl: null,
      bunnyStreamLibraryId: null,
      bunnyStreamCdnHostname: null,
      logoUrl: null,
      logoDarkUrl: null,
      accentColor: null,
      accentLight: null,
      faviconUrl: null,
      ogTitle: null,
      ogDescription: null,
      ogImageUrl: null,
      supportEmail: null,
      supportUrl: null,
      termsUrl: null,
      privacyUrl: null,
      defaultHomeSpaceId: null,
    });
  });
});

describe('DELETED_MEMBER_DISPLAY', () => {
  it('uses a language-neutral marker for an erased account', () => {
    expect(DELETED_MEMBER_DISPLAY).toBe('[deleted-member]');
  });
});

describe('sign-in notice settings', () => {
  it('defaults existing settings to a disabled empty notice', () => {
    expect(tenantSettingsSchema.parse({ name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null }).signInNotice)
      .toEqual({ enabled: false, text: '' });
  });
  it('trims outer whitespace, preserves line breaks and limits text to 600 characters', () => {
    expect(updateTenantSettingsInputSchema.parse({ signInNotice: { enabled: true, text: '  First line\nSecond line  ' } }).signInNotice)
      .toEqual({ enabled: true, text: 'First line\nSecond line' });
    expect(updateTenantSettingsInputSchema.safeParse({ signInNotice: { enabled: true, text: 'a'.repeat(601) } }).success).toBe(false);
  });
  it('leaves a missing field missing and refuses an edit without a known field', () => {
    const parsed = (signInNotice: unknown) => updateTenantSettingsInputSchema.safeParse({ signInNotice });
    expect(parsed({ text: ' Welcome ' })).toEqual({ success: true, data: { signInNotice: { text: 'Welcome' } } });
    expect(parsed({ enabled: true, text: 'Welcome', note: 'ignored' })).toEqual({ success: true, data: { signInNotice: { enabled: true, text: 'Welcome' } } });
    for (const edit of [null, {}, { enabled: undefined }, { enabled: 'yes' }]) {
      expect(parsed(edit).error?.flatten().fieldErrors.signInNotice).toEqual(['Send at least one valid field of: enabled, text']);
    }
    expect(parsed({ enabled: true, txt: 'Welcome' }).error?.flatten().fieldErrors.signInNotice).toEqual([expect.stringContaining("'txt'")]);
  });
  it('keeps the stored value of a field missing from the edit', () => {
    const stored = { enabled: true, text: 'Welcome' };
    expect(mergeSignInNotice(stored, { enabled: false })).toEqual({ enabled: false, text: 'Welcome' });
    expect(mergeSignInNotice(stored, { text: '' })).toEqual({ enabled: true, text: '' });
    expect(mergeSignInNotice(stored, { enabled: false, text: 'Closed' })).toEqual({ enabled: false, text: 'Closed' });
  });
});

describe('isMemberTombstone', () => {
  it('recognises only the replacement address of that erased member', () => {
    expect(isMemberTombstone({ memberId: 'm1', memberEmail: memberTombstone('m1').email })).toBe(true);
    expect(isMemberTombstone({ memberId: 'm2', memberEmail: memberTombstone('m1').email })).toBe(false);
    expect(isMemberTombstone({ memberId: 'm1', memberEmail: 'buyer@anonymized.invalid' })).toBe(false);
    expect(isMemberTombstone({ memberId: 'm1', memberEmail: 'buyer@example.com' })).toBe(false);
  });
});
