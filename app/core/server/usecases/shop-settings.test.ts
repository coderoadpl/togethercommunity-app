import { describe, expect, it } from 'vitest';

import { buildCouponCreation, couponCreateInputSchema, shippingRateSchema, shippingRatesSchema, shopSettingsSchema, type Identity, type TenantSettings } from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import { inMemoryChangeSettings } from '../testing/tenant-settings-fake.js';

import { getShopSettings, updateShopSettings } from './shop-settings.js';
import type { TenantSettingsDeps } from './tenant-settings.js';

const stored: TenantSettings = {
  name: 'Alpha',
  socialLinks: [],
  signInNotice: { enabled: true, text: 'Staff notice' },
  billingPortalUrl: 'https://billing.example.test',
  bunnyStreamLibraryId: 'library-1',
  bunnyStreamCdnHostname: null,
  logoUrl: null,
  logoDarkUrl: null,
  accentColor: null,
  accentLight: null,
  faviconUrl: null,
  ogTitle: 'Private title',
  ogDescription: null,
  ogImageUrl: null,
  supportEmail: 'help@example.test',
  supportUrl: 'https://brand.example.test/help',
  termsUrl: null,
  privacyUrl: null,
  defaultHomeSpaceId: null,
  analyticsTagId: 'G-ABCDEF1234',
  invoiceVatMode: 'rate',
  invoiceVatRatePercent: 23,
  shippingRates: [],
};

const owner: Identity = {
  userId: 'user-1',
  email: 'owner@example.test',
  name: 'Owner',
  emailVerified: true,
  image: null,
  tenantAccess: 'staff',
  tenantId: 'tenant-1',
  tenantSlug: 'alpha',
  tenantName: 'Alpha',
  staffRole: 'owner',
  memberId: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
};

const keyCtx = (capabilities: Ctx['capabilities']): Ctx => ({
  identity: owner,
  ...(capabilities === undefined ? {} : { capabilities }),
  machineActor: { kind: 'shop_management_key', apiKeyId: 'key-1', mode: 'direct' },
});

const harness = (initial: TenantSettings = stored) => {
  const writes: TenantSettings[] = [];
  let current = initial;
  const deps: TenantSettingsDeps = {
    tenants: {
      findById: async () => null,
      findBySlug: async () => null,
      findSole: async () => null,
      hasAny: async () => false,
      findSettings: async () => current,
      changeSettings: inMemoryChangeSettings(() => current, (next) => {
        writes.push(next);
        current = next;
      }),
      createTenantWithOwnerGrant: async () => {
        throw new Error('not used');
      },
    },
    spaces: {
      list: async () => [],
      findById: async () => null,
      findBySlug: async () => null,
      create: async () => undefined,
      update: async () => null,
      setArchived: async () => null,
      delete: async () => false,
      stats: async () => new Map(),
    },
    products: { bumpContentVersion: async () => undefined },
    personalisationMaxBytes: 1024,
  };
  return { deps, writes };
};

describe('shop settings use-cases', () => {
  it('refuses every new coupon reference before lookup for a settings-only key', async () => {
    const h = harness();
    const lookups: string[] = [];
    const coupon = buildCouponCreation('tenant-1', couponCreateInputSchema.parse({ code: 'EXAMPLE', kind: 'amount', value: 1, currency: 'PLN', scope: { kind: 'all' }, appliesTo: 'one_time' }), { couponId: 'owned', eventId: 'event-1' }, '2026-11-05T12:00:00.000Z').coupon;
    const deps = { ...h.deps, coupons: { findById: async (_tenantId: string, id: string) => {
      lookups.push(id);
      return id === 'owned' ? coupon : null;
    } } };
    const ctx = keyCtx(['tenant:settings:read', 'tenant:settings:write']);
    const answers = [];
    for (const id of ['owned', 'missing', 'foreign']) {
      answers.push(await updateShopSettings(ctx, { shippingRates: [{ id: 'delivery', label: 'Delivery', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: [id] }] }, deps));
    }
    expect(answers[0]).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(lookups).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it('retains a coupon only on the delivery option where it is already stored', async () => {
    const h = harness({ ...stored, shippingRates: [
      { id: 'delivery-a', label: 'A', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: ['coupon-1'] },
      { id: 'delivery-b', label: 'B', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true },
    ] });
    const ctx = keyCtx(['tenant:settings:read', 'tenant:settings:write']);
    const sameOption = { id: 'delivery-a', label: 'A', amountCents: 0, vatRatePercent: 23 as const, carrier: 'other' as const, pickupPoint: 'none' as const, active: true, unlockedByCouponIds: ['coupon-1'] };
    const existingPublicOption = { id: 'delivery-b', label: 'B', amountCents: 0, vatRatePercent: 23 as const, carrier: 'other' as const, pickupPoint: 'none' as const, active: true };
    const coupon = buildCouponCreation('tenant-1', couponCreateInputSchema.parse({ code: 'EXAMPLE', kind: 'amount', value: 1, currency: 'PLN', scope: { kind: 'all' }, appliesTo: 'one_time' }), { couponId: 'coupon-1', eventId: 'event-1' }, '2026-11-05T12:00:00.000Z').coupon;
    const lookups: string[] = [];
    const deps = { ...h.deps, coupons: { findById: async (_tenantId: string, id: string) => {
      lookups.push(id);
      return id === coupon.id ? coupon : id === 'owned' ? { ...coupon, id } : id === 'foreign' ? { ...coupon, id, tenantId: 'tenant-other' } : null;
    } } };
    const answers = [];
    for (const rateId of ['delivery-a', 'delivery-b', 'delivery-c']) {
      for (const id of ['coupon-1', 'owned', 'missing', 'foreign']) {
        if (rateId === 'delivery-a' && id === 'coupon-1') continue;
        answers.push(await updateShopSettings(ctx, { shippingRates: [{ ...sameOption, id: rateId, unlockedByCouponIds: [id] }] }, deps));
      }
    }
    expect(answers[0]).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(lookups).toEqual([]);
    expect(h.writes).toEqual([]);
    const retained = await updateShopSettings(ctx, { shippingRates: [sameOption, existingPublicOption] }, deps);
    expect(retained).toMatchObject({ ok: true });
    expect(h.writes).toHaveLength(1);
  });

  it('rechecks a retained coupon against the settings read under the write lock', async () => {
    const gated = { id: 'delivery-a', label: 'A', amountCents: 0, vatRatePercent: 23 as const, carrier: 'other' as const, pickupPoint: 'none' as const, active: true, unlockedByCouponIds: ['coupon-1'] };
    const ungated = { id: 'delivery-a', label: 'A', amountCents: 0, vatRatePercent: 23 as const, carrier: 'other' as const, pickupPoint: 'none' as const, active: true };
    const coupon = buildCouponCreation('tenant-1', couponCreateInputSchema.parse({ code: 'EXAMPLE', kind: 'amount', value: 1, currency: 'PLN', scope: { kind: 'all' }, appliesTo: 'one_time' }), { couponId: 'coupon-1', eventId: 'event-1' }, '2026-11-05T12:00:00.000Z').coupon;
    const afterConcurrentRemoval = () => {
      const h = harness({ ...stored, shippingRates: [ungated] });
      const deps = {
        ...h.deps,
        tenants: { ...h.deps.tenants, findSettings: async () => ({ ...stored, shippingRates: [gated] }) },
        coupons: { findById: async (_tenantId: string, id: string) => id === coupon.id ? coupon : null },
      };
      return { deps, writes: h.writes };
    };

    const withoutCatalog = afterConcurrentRemoval();
    const refused = await updateShopSettings(keyCtx(['tenant:settings:read', 'tenant:settings:write']), { shippingRates: [gated] }, withoutCatalog.deps);
    expect(refused).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(withoutCatalog.writes).toEqual([]);

    const withCatalog = afterConcurrentRemoval();
    const allowed = await updateShopSettings(keyCtx(['tenant:settings:read', 'tenant:settings:write', 'coupon:catalog:read']), { shippingRates: [gated] }, withCatalog.deps);
    expect(allowed).toMatchObject({ ok: true });
    expect(withCatalog.writes).toHaveLength(1);
  });

  it('round-trips coupon gates through management-key reads and writes with workspace ownership checks', async () => {
    const h = harness();
    const coupon = buildCouponCreation('tenant-1', couponCreateInputSchema.parse({ code: 'EXAMPLE', kind: 'amount', value: 1, currency: 'PLN', scope: { kind: 'all' }, appliesTo: 'one_time' }), { couponId: 'coupon-1', eventId: 'event-1' }, '2026-11-05T12:00:00.000Z').coupon;
    const deps = { ...h.deps, coupons: { findById: async (tenantId: string, id: string) => tenantId === coupon.tenantId && id === coupon.id ? coupon : null } };
    const gated = shippingRateSchema.parse({ id: 'invited', label: 'Invited collection', amountCents: 0, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: [coupon.id] });
    const ctx = keyCtx(['tenant:settings:read', 'tenant:settings:write', 'coupon:catalog:read']);
    expect(await updateShopSettings(ctx, { shippingRates: [gated] }, deps)).toMatchObject({ ok: true });
    const read = await getShopSettings(ctx, deps);
    if (!read.ok) throw new Error('Expected shop settings');
    expect(await updateShopSettings(ctx, { shippingRates: shippingRatesSchema.parse(read.value.shippingRates) }, deps)).toMatchObject({ ok: true, value: { shippingRates: [gated] } });
    expect(await updateShopSettings(ctx, { shippingRates: [{ ...gated, unlockedByCouponIds: ['foreign-coupon'] }] }, deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.writes).toHaveLength(2);
    const { unlockedByCouponIds: removed, ...publicRate } = gated;
    expect(removed).toEqual([coupon.id]);
    expect(await updateShopSettings(ctx, { shippingRates: [publicRate] }, deps)).toMatchObject({ ok: true, value: { shippingRates: [publicRate] } });
  });

  it('projects only the allow-listed fields', async () => {
    const { deps } = harness();
    const result = await getShopSettings(keyCtx(['tenant:settings:read']), deps);
    if (!result.ok) throw new Error('Expected settings');
    expect(Object.keys(result.value).toSorted()).toEqual(Object.keys(shopSettingsSchema.shape).toSorted());
    expect(result.value).toMatchObject({ name: 'Alpha', supportEmail: 'help@example.test', invoiceVatRatePercent: 23, ogTitle: 'Private title', ogDescription: null });
    expect(result.value).not.toHaveProperty('analyticsTagId');
    expect(result.value).not.toHaveProperty('signInNotice');
    expect(result.value).not.toHaveProperty('billingPortalUrl');
  });

  it('merges a patch into the stored settings and keeps every other field', async () => {
    const { deps, writes } = harness();
    const result = await updateShopSettings(keyCtx(['tenant:settings:write']), { termsUrl: 'https://brand.example.test/terms', supportUrl: null }, deps);
    expect(result).toMatchObject({ ok: true, value: { termsUrl: 'https://brand.example.test/terms', supportUrl: null, supportEmail: 'help@example.test' } });
    expect(writes).toEqual([{ ...stored, termsUrl: 'https://brand.example.test/terms', supportUrl: null, invoiceExemptionBasisKind: null, invoiceExemptionBasis: null }]);
  });

  it('rejects fields outside the allow-list even when a caller passes a wider object', async () => {
    const { deps, writes } = harness();
    const wider = { termsUrl: 'https://brand.example.test/terms', analyticsTagId: null, signInNotice: { enabled: false, text: '' } };
    expect(await updateShopSettings(keyCtx(['tenant:settings:write']), wider, deps))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(writes).toEqual([]);
  });

  it('needs the settings capabilities of the key', async () => {
    const { deps, writes } = harness();
    expect(await getShopSettings(keyCtx(['product:read']), deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await updateShopSettings(keyCtx(['tenant:settings:read']), { name: 'Renamed' }, deps))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(writes).toEqual([]);
  });

  it('keeps the staff-role requirement of the settings read', async () => {
    const { deps } = harness();
    const ctx: Ctx = { identity: { ...owner, staffRole: null, tenantAccess: 'none' }, capabilities: ['tenant:settings:read'] };
    expect(await getShopSettings(ctx, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
});
