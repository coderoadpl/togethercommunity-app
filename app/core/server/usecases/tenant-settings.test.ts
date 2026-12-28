import { appError } from '#core/domain/index.js';
import { describe, expect, it, vi } from 'vitest';

import { buildCouponCreation, couponCreateInputSchema, err, shippingRateSchema, shippingRatesSchema, validation, type Identity, type Space, type TenantSettings } from '#core/domain/index.js';

import type { LockedWorkspaceReader } from '../ports.js';
import { inMemoryChangeSettings } from '../testing/tenant-settings-fake.js';

import { getMemberSettings, getTenantSettings, updateTenantSettings, type TenantSettingsDeps } from './tenant-settings.js';

const settings: TenantSettings = {
  name: 'Alpha',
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
  supportEmail: 'private@creator.test',
  supportUrl: null,
  termsUrl: null,
  privacyUrl: null,
  defaultHomeSpaceId: null,
};

const space = (overrides: Partial<Space> = {}): Space => ({
  id: 'space-1',
  tenantId: 'tenant-1',
  slug: 'community',
  name: 'Community',
  description: null,
  visibility: 'members',
  productIds: [],
  publicReadOnly: true,
  position: 0,
  archivedAt: null,
  createdAt: '2026-07-15T10:00:00.000Z',
  ...overrides,
});

const holdingSpace = (stored: Space | null): Pick<LockedWorkspaceReader, 'findSpace'> => ({
  findSpace: async (tenantId, id) => (stored !== null && stored.tenantId === tenantId && stored.id === id ? stored : null),
});

const identity = (staffRole: Identity['staffRole']): Identity => ({
  userId: 'user-1',
  email: 'user@example.com',
  name: 'User',
  emailVerified: true,
  tenantAccess: staffRole === null ? 'member' : 'staff',
  tenantId: 'tenant-1',
  tenantSlug: 'alpha',
  tenantName: 'Alpha',
  staffRole,
  memberId: staffRole === null ? 'member-1' : null,
image: null,
memberDisplayName: null,
memberBannedAt: null,
memberDmOptOutAt: null,
memberLanguage: null,
memberVideoAutoplay: false,
});

const deps: TenantSettingsDeps = {
  tenants: {
    findById: async () => null,
    findBySlug: async () => null,
    findSole: async () => null,
    hasAny: async () => false,
    findSettings: async () => settings,
    changeSettings: inMemoryChangeSettings(() => settings, undefined, holdingSpace(space())),
    createTenantWithOwnerGrant: async () => {
      throw new Error('not used');
    },
  },
  products: { bumpContentVersion: async () => undefined },
  personalisationMaxBytes: 20 * 1024 * 1024,
};

const tenantsReading = (current: TenantSettings): TenantSettingsDeps['tenants'] => ({
  ...deps.tenants,
  findSettings: async () => current,
  changeSettings: inMemoryChangeSettings(() => current),
});

const memberSettings = {
  billingPortalUrl: null,
  supportConfigured: true,
  supportUrl: null,
  videoAutoplayDefault: false,
  memberVideoAutoplayOverride: false,
};

describe('settings projections', () => {
  it('returns exactly the member allowlist with legacy autoplay defaults', async () => {
    expect(await getMemberSettings({ identity: identity(null) }, deps)).toEqual({
      ok: true, value: { settings: memberSettings },
    });
  });

  it('reports support availability from the recipient rather than a stored flag', async () => {
    expect(await getMemberSettings({ identity: identity(null) }, {
      tenants: { ...deps.tenants, findSettings: async () => ({ ...settings, supportEmail: null, supportConfigured: true }) },
    })).toEqual({ ok: true, value: { settings: { ...memberSettings, supportConfigured: false } } });
  });

  it.each(['owner', 'admin'] as const)('preserves the full staff payload for %s', async (role) => {
    expect(await getTenantSettings({ identity: identity(role) }, deps)).toEqual({
      ok: true,
      value: {
        settings: { ...settings, supportConfigured: true },
        personalisationMaxBytes: deps.personalisationMaxBytes,
      },
    });
    expect(await getMemberSettings({ identity: identity(role) }, deps)).toEqual({
      ok: true, value: { settings: memberSettings },
    });
  });

  it('forbids members from reading the staff projection', async () => {
    expect(await getTenantSettings({ identity: identity(null) }, deps))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('never grants the staff projection to explicit capability contexts without a staff role', async () => {
    const ctx = {
      identity: { ...identity(null), memberId: null, tenantAccess: 'none' as const },
      capabilities: ['tenant:settings:read', 'member:settings:read'] as const,
    };
    expect(await getTenantSettings(ctx, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await getMemberSettings(ctx, deps)).toEqual({ ok: true, value: { settings: memberSettings } });
  });

  it('keeps impersonation on the member projection even with explicit staff capabilities', async () => {
    const ctx = {
      identity: identity(null),
      capabilities: ['tenant:settings:read', 'member:settings:read'] as const,
      impersonation: {
        id: 'impersonation-1', subjectMemberId: 'member-1', subjectName: 'Member',
        actorUserId: 'owner-1', actorEmail: 'owner@example.test', actorName: 'Owner',
        actorStaffRole: 'owner' as const, expiresAt: '1998-07-12T12:00:00.000Z',
      },
    };
    expect(await getTenantSettings(ctx, deps))
      .toMatchObject({ ok: false, error: { code: 'impersonation_read_only' } });
    expect(await getMemberSettings(ctx, deps)).toEqual({ ok: true, value: { settings: memberSettings } });
  });

  it('requires the member read capability and an existing tenant', async () => {
    expect(await getMemberSettings({ identity: identity(null), capabilities: [] }, deps))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await getMemberSettings({ identity: identity(null) }, {
      tenants: { ...deps.tenants, findSettings: async () => null },
    })).toMatchObject({ ok: false, error: { code: 'tenant_not_found' } });
  });

  it('omits telemetry store settings for staff', async () => {
    const result = await getTenantSettings({ identity: identity('admin') }, deps);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Expected tenant settings');
    expect(result.value.settings).not.toHaveProperty('telemetryStore');
  });
});

describe('updateTenantSettings', () => {
  const adminCtx = {
    identity: identity('admin'),
    capabilities: ['tenant:settings:write' as const],
  };

  const broker = shippingRateSchema.parse({
    id: 'broker', label: 'Broker pickup', amountCents: 900, active: true, carrier: 'furgonetka', pickupPoint: 'furgonetka_point',
    furgonetka: { carrierCode: 'dpd', carrierLabel: 'DPD', pointType: 'parcel_machine', services: { production: { serviceId: 201, companyId: 200 } } },
  });
  const inpost = shippingRateSchema.parse({ id: 'locker', label: 'Locker', amountCents: 1000, active: true, carrier: 'inpost', pickupPoint: 'inpost_locker' });
  const carrierUnavailable = validation('Carrier directory unavailable');
  const unlockingCoupon = buildCouponCreation('tenant-1', couponCreateInputSchema.parse({ code: 'EXAMPLE', kind: 'amount', value: 1, currency: 'PLN', scope: { kind: 'all' }, appliesTo: 'one_time' }), { couponId: 'coupon-1', eventId: 'event-1' }, '2026-11-05T12:00:00.000Z').coupon;

  it('round-trips coupon gates through staff settings and removes them only on an explicit list replacement', async () => {
    const gated = { ...inpost, unlockedByCouponIds: [unlockingCoupon.id] };
    const tenants = tenantsReading({ ...settings, shippingRates: [gated] });
    const read = await getTenantSettings({ identity: identity('admin') }, { ...deps, tenants });
    if (!read.ok) throw new Error('Expected settings');
    const coupons = { findById: vi.fn(async () => unlockingCoupon) };
    const saved = await updateTenantSettings(adminCtx, { shippingRates: shippingRatesSchema.parse(read.value.settings.shippingRates) }, { ...deps, tenants, coupons });
    expect(saved).toMatchObject({ ok: true, value: { shippingRates: [gated] } });
    expect(coupons.findById).toHaveBeenCalledWith('tenant-1', unlockingCoupon.id);
    expect(await updateTenantSettings(adminCtx, { shippingRates: [inpost] }, { ...deps, tenants, coupons }))
      .toMatchObject({ ok: true, value: { shippingRates: [inpost] } });
  });

  it.each(['missing', 'foreign', 'unconfigured'] as const)('rejects a %s unlocking coupon before changing settings', async (kind) => {
    const changeSettings = vi.fn(deps.tenants.changeSettings);
    const coupons = kind === 'unconfigured' ? undefined : { findById: async () => kind === 'missing' ? null : { ...unlockingCoupon, tenantId: 'another-workspace' } };
    const result = await updateTenantSettings(adminCtx, { shippingRates: [{ ...inpost, unlockedByCouponIds: [unlockingCoupon.id] }] }, {
      ...deps, tenants: { ...deps.tenants, changeSettings }, coupons,
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(changeSettings).not.toHaveBeenCalled();
  });

  it('saves the InPost price and widget token without revalidating an unchanged broker binding', async () => {
    const service = vi.fn(async () => err(carrierUnavailable));
    const tenantSettings = { ...settings, shippingRates: [inpost, broker] };
    const edited = { shippingRates: [{ ...inpost, amountCents: 1100 }, broker], inpostGeowidgetToken: 'fixture-widget-token' };
    expect(await updateTenantSettings(adminCtx, edited, {
      ...deps, tenants: tenantsReading(tenantSettings), furgonetkaCheckout: { service },
    })).toMatchObject({ ok: true, value: edited });
    expect(service).not.toHaveBeenCalled();
  });

  const differentService = shippingRateSchema.parse({
    ...broker, furgonetka: { ...broker.furgonetka, services: { production: { serviceId: 999, companyId: 200 } } },
  });
  it.each([
    { label: 'new', currentRates: [] },
    { label: 'reactivated', currentRates: [{ ...broker, active: false }] },
    { label: 'changed', currentRates: [differentService] },
  ])('checks $label broker bindings against the directory', async ({ currentRates }) => {
    const service = vi.fn(async () => err(carrierUnavailable));
    expect(await updateTenantSettings(adminCtx, { shippingRates: [broker] }, {
      ...deps, tenants: tenantsReading({ ...settings, shippingRates: currentRates }), furgonetkaCheckout: { service },
    })).toEqual(err(carrierUnavailable));
    expect(service).toHaveBeenCalledExactlyOnceWith('tenant-1', 'production', [{ serviceId: 201, companyId: 200, carrierCode: 'dpd', carrierLabel: 'DPD' }]);
  });

  it('does not restore a concurrently removed broker binding without verifying it', async () => {
    const service = vi.fn(async () => err(carrierUnavailable));
    const tenants = {
      ...tenantsReading({ ...settings, shippingRates: [broker] }),
      changeSettings: inMemoryChangeSettings(() => ({ ...settings, shippingRates: [] })),
    };
    expect(await updateTenantSettings(adminCtx, { shippingRates: [inpost, broker] }, {
      ...deps, tenants, furgonetkaCheckout: { service },
    })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(service).not.toHaveBeenCalled();
  });

  describe('with a starting point', () => {
    const read = { ...settings, shippingRates: [inpost] };
    const newer = { ...settings, shippingRates: [{ ...inpost, amountCents: 1500 }] };
    const edited = { shippingRates: [inpost, { ...broker, unlockedByCouponIds: [unlockingCoupon.id] }] };
    const conflict = { ok: false, error: { code: 'conflict', message: 'Settings changed since they were read: shippingRates', details: { reason: 'outdated_copy' } } };
    const countingDeps = (tenants: TenantSettingsDeps['tenants']) => {
      const service = vi.fn(async () => err(carrierUnavailable));
      const findById = vi.fn(async () => unlockingCoupon);
      const findSettings = vi.fn(tenants.findSettings);
      return {
        service, findById, findSettings,
        deps: { ...deps, tenants: { ...tenants, findSettings }, coupons: { findById }, furgonetkaCheckout: { service } },
      };
    };

    it('refuses an outdated copy before it reads a coupon or asks the carrier directory', async () => {
      const outdated = countingDeps(tenantsReading(newer));
      expect(await updateTenantSettings(adminCtx, { ...edited, startedFrom: { shippingRates: read.shippingRates } }, outdated.deps)).toMatchObject(conflict);
      expect(outdated.service).not.toHaveBeenCalled();
      expect(outdated.findById).not.toHaveBeenCalled();
    });

    it('answers a conflict instead of a coupon refusal for an outdated copy', async () => {
      const outdated = countingDeps(tenantsReading(newer));
      expect(await updateTenantSettings(adminCtx, { ...edited, startedFrom: { shippingRates: read.shippingRates } }, {
        ...outdated.deps, coupons: { findById: async () => null },
      })).toMatchObject(conflict);
    });

    it('checks coupons and the carrier directory for a current copy', async () => {
      const current = countingDeps(tenantsReading(read));
      expect(await updateTenantSettings(adminCtx, { ...edited, startedFrom: { shippingRates: read.shippingRates } }, current.deps)).toEqual(err(carrierUnavailable));
      expect(current.findById).toHaveBeenCalledOnce();
      expect(current.service).toHaveBeenCalledOnce();
    });

    it('passes a conflict of the carrier connection on without the outdated-copy reason', async () => {
      const carrierConflict = appError('conflict', 'The carrier connection changed');
      const current = countingDeps(tenantsReading(read));
      expect(await updateTenantSettings(adminCtx, { ...edited, startedFrom: { shippingRates: read.shippingRates } }, {
        ...current.deps, furgonetkaCheckout: { service: async () => err(carrierConflict) },
      })).toEqual(err(carrierConflict));
    });

    it('still refuses under the lock when another session saves after the first comparison', async () => {
      const overtaken = countingDeps({ ...tenantsReading(read), changeSettings: inMemoryChangeSettings(() => newer) });
      expect(await updateTenantSettings(adminCtx, {
        shippingRates: [{ ...inpost, label: 'Renamed' }], startedFrom: { shippingRates: read.shippingRates },
      }, overtaken.deps)).toMatchObject(conflict);
      expect(overtaken.findSettings).toHaveBeenCalledOnce();
    });

    it('reads nothing before the write for a request without a starting point', async () => {
      const plain = countingDeps(tenantsReading(newer));
      expect(await updateTenantSettings(adminCtx, { shippingRates: read.shippingRates }, plain.deps)).toMatchObject({ ok: true });
      expect(plain.findSettings).not.toHaveBeenCalled();
    });

    it('checks the permission before the comparison', async () => {
      const refused = countingDeps(tenantsReading(newer));
      expect(await updateTenantSettings({ identity: identity(null) }, { ...edited, startedFrom: { shippingRates: read.shippingRates } }, refused.deps))
        .toMatchObject({ ok: false, error: { code: 'forbidden' } });
      expect(refused.findSettings).not.toHaveBeenCalled();
    });
  });

  it('stores, preserves and clears the optional light accent', async () => {
    const saved = await updateTenantSettings(adminCtx, { accentLight: '#786000' }, deps);
    expect(saved).toMatchObject({ ok: true, value: { accentLight: '#786000', accentColor: null } });
    const configured = { ...deps, tenants: tenantsReading({ ...settings, accentLight: '#786000' }) };
    expect(await updateTenantSettings(adminCtx, { name: 'Acme' }, configured))
      .toMatchObject({ ok: true, value: { accentLight: '#786000' } });
    expect(await updateTenantSettings(adminCtx, { accentLight: '' }, configured))
      .toMatchObject({ ok: true, value: { accentLight: null } });
    expect(await updateTenantSettings(adminCtx, { accentLight: 'yellow' }, deps))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('invalidates public caches after storing settings', async () => {
    const contentVersionBumps: string[] = [];
    const result = await updateTenantSettings(adminCtx, { accentColor: '#0E7490' }, {
      ...deps,
      products: {
        bumpContentVersion: async (tenantId) => {
          contentVersionBumps.push(tenantId);
        },
      },
    });

    expect(result).toMatchObject({ ok: true, value: { accentColor: '#0E7490' } });
    expect(contentVersionBumps).toEqual(['tenant-1']);
  });

  it('round-trips the display name and social links while keeping the slug outside settings', async () => {
    const result = await updateTenantSettings(adminCtx, {
      name: 'Alpha Studio',
      socialLinks: [
        { label: 'Instagram', url: 'https://instagram.com/alpha' },
        { label: 'YouTube', url: 'https://youtube.com/@alpha' },
      ],
    }, deps);

    expect(result).toMatchObject({
      ok: true,
      value: {
        name: 'Alpha Studio',
        socialLinks: [
          { label: 'Instagram', url: 'https://instagram.com/alpha' },
          { label: 'YouTube', url: 'https://youtube.com/@alpha' },
        ],
      },
    });
    expect(result.ok && 'slug' in result.value).toBe(false);
  });

  it('stores both logo variants and clears only the one sent empty', async () => {
    let current: TenantSettings = settings;
    const statefulDeps: TenantSettingsDeps = {
      ...deps,
      tenants: {
        ...deps.tenants,
        findSettings: async () => current,
        changeSettings: inMemoryChangeSettings(() => current, (next) => {
          current = next;
        }),
      },
    };

    expect(await updateTenantSettings(adminCtx, {
      logoUrl: '/api/public/assets/logo/light.png',
      logoDarkUrl: '/api/public/assets/logo-dark/dark.png',
    }, statefulDeps)).toMatchObject({
      ok: true,
      value: {
        logoUrl: '/api/public/assets/logo/light.png',
        logoDarkUrl: '/api/public/assets/logo-dark/dark.png',
      },
    });

    expect(await updateTenantSettings(adminCtx, { logoDarkUrl: '' }, statefulDeps)).toMatchObject({
      ok: true,
      value: { logoUrl: '/api/public/assets/logo/light.png', logoDarkUrl: null },
    });
  });

  it('rejects an exempt mode without a legal basis', async () => {
    expect(await updateTenantSettings(adminCtx, {
      invoiceVatMode: 'exempt',
      invoiceVatRatePercent: null,
      invoiceExemptionBasisKind: null,
      invoiceExemptionBasis: null,
    }, deps)).toMatchObject({
      ok: false,
      error: { code: 'invoice_exemption_basis_missing' },
    });
  });

  it('stores a coherent exempt treatment', async () => {
    expect(await updateTenantSettings(adminCtx, {
      invoiceVatMode: 'exempt',
      invoiceExemptionBasisKind: 'art_113_1',
      invoiceExemptionBasis: 'art. 113 ust. 1',
    }, deps)).toMatchObject({
      ok: true,
      value: {
        invoiceVatMode: 'exempt',
        invoiceVatRatePercent: null,
        invoiceExemptionBasisKind: 'art_113_1',
        invoiceExemptionBasis: 'art. 113 ust. 1',
      },
    });
  });

  it('rejects clearing the basis through a partial update while exempt', async () => {
    const exemptDeps: TenantSettingsDeps = {
      ...deps,
      tenants: tenantsReading({
        ...settings,
        invoiceVatMode: 'exempt',
        invoiceVatRatePercent: null,
        invoiceExemptionBasisKind: 'art_113_1',
        invoiceExemptionBasis: 'art. 113 ust. 1',
      }),
    };

    expect(await updateTenantSettings(adminCtx, {
      invoiceExemptionBasis: '',
    }, exemptDeps)).toMatchObject({
      ok: false,
      error: { code: 'invoice_exemption_basis_missing' },
    });
  });

  it('accepts a publicly readable active space as the tenant home space', async () => {
    expect(await updateTenantSettings(adminCtx, { defaultHomeSpaceId: 'space-1' }, deps)).toMatchObject({
      ok: true,
      value: { defaultHomeSpaceId: 'space-1' },
    });
  });

  it('clears the tenant home space with an empty value', async () => {
    expect(await updateTenantSettings(adminCtx, { defaultHomeSpaceId: '' }, deps)).toMatchObject({
      ok: true,
      value: { defaultHomeSpaceId: null },
    });
  });

  it.each([
    ['unknown', null],
    ['non-public', space({ publicReadOnly: false })],
    ['archived', space({ archivedAt: '2026-07-16T10:00:00.000Z' })],
  ])('rejects a %s space as the tenant home space', async (_label, stored) => {
    expect(
      await updateTenantSettings(adminCtx, { defaultHomeSpaceId: 'space-1' }, {
        ...deps, tenants: { ...deps.tenants, changeSettings: inMemoryChangeSettings(() => settings, undefined, holdingSpace(stored)) },
      }),
    ).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('clears exemption fields when switching back to a VAT rate', async () => {
    const exemptDeps: TenantSettingsDeps = {
      ...deps,
      tenants: tenantsReading({
        ...settings,
        invoiceVatMode: 'exempt',
        invoiceVatRatePercent: null,
        invoiceExemptionBasisKind: 'art_113_1',
        invoiceExemptionBasis: 'art. 113 ust. 1',
      }),
    };

    expect(await updateTenantSettings(adminCtx, {
      invoiceVatMode: 'rate',
      invoiceVatRatePercent: 23,
    }, exemptDeps)).toMatchObject({
      ok: true,
      value: {
        invoiceVatMode: 'rate',
        invoiceVatRatePercent: 23,
        invoiceExemptionBasisKind: null,
        invoiceExemptionBasis: null,
      },
    });
  });
});


describe('analytics settings permissions', () => {
  it('allows the owner to save all five analytics settings', async () => {
    const result = await updateTenantSettings({ identity: identity('owner') }, {
      analyticsTagId: 'G-ABC123', analyticsMetaPixelId: '12345678', analyticsConsentCookieName: 'consent',
      analyticsConsentCookieValue: 'analytics:true', analyticsLoadWithoutConsent: true,
    }, deps);
    expect(result).toMatchObject({ ok: true, value: {
      analyticsTagId: 'G-ABC123', analyticsMetaPixelId: '12345678', analyticsConsentCookieName: 'consent',
      analyticsConsentCookieValue: 'analytics:true', analyticsLoadWithoutConsent: true,
    } });
  });

  it('denies admins unrelated settings even when included alongside analytics', async () => {
    expect(await updateTenantSettings({ identity: identity('admin') }, {
      analyticsTagId: 'G-ABC123', name: 'Changed name',
    }, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await updateTenantSettings({ identity: identity('admin') }, { name: 'Changed name' }, deps))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it.each(['admin', null] as const)('denies analytics updates for staff role %s', async (staffRole) => {
    expect(await updateTenantSettings({ identity: identity(staffRole) }, { analyticsTagId: 'G-ABC123' }, deps))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('preserves omitted fields and clears text through the existing patch path', async () => {
    const configured = { ...deps, tenants: tenantsReading({
      ...settings, analyticsTagId: 'G-ABC123', analyticsMetaPixelId: '12345678', analyticsConsentCookieName: 'consent',
      analyticsConsentCookieValue: 'analytics:true', analyticsLoadWithoutConsent: true,
    }) };
    expect(await updateTenantSettings({ identity: identity('owner') }, { analyticsTagId: '', analyticsMetaPixelId: '' }, configured))
      .toMatchObject({ ok: true, value: {
        analyticsTagId: null, analyticsMetaPixelId: null, analyticsConsentCookieName: 'consent',
        analyticsConsentCookieValue: 'analytics:true', analyticsLoadWithoutConsent: true,
      } });
  });
});
