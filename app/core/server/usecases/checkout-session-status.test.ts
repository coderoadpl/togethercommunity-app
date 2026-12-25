import { describe, expect, it, vi } from 'vitest';

import { err, notFound, ok, metaCapiCopy, salesLinkSchema, tenantSettingsSchema, type CheckoutSnapshot, type Order, type Product, type Tenant, type TenantSettings } from '#core/domain/index.js';
import { type PaymentRefundRepository } from '../ports.js';
import { tenantDomainFixture } from '../testing/tenant-domain-fakes.js';
import type { MetaCapiDeps } from './meta-capi.js';
import { getCheckoutSessionStatus } from './checkout-session-status.js';

const order: Order = {
  id: 'order-1',
  tenantId: 'tenant-1',
  memberId: 'member-1',
  productId: 'product-1',
  priceId: null,
  kind: 'one_time',
  status: 'paid',
  mode: 'live',
  amountCents: 1000,
  currency: 'PLN',
  provider: 'stripe',
  providerObjectIds: { checkoutSession: 'cs_live_paid123' },
  couponId: null,
  discountCents: 0,
  createdAt: '2026-10-01T12:00:00.000Z',
};

const harness = (rows: Order[] = [order], settings: TenantSettings | null = null, product: Product | null = null) => {
  const findOrderByProviderObjectIds = vi.fn<PaymentRefundRepository['findOrderByProviderObjectIds']>(
    async (tenantId, ids, mode) => rows.find((row) => row.tenantId === tenantId
      && row.mode === mode && row.providerObjectIds.checkoutSession === ids.checkoutSession) ?? null,
  );
  return {
    salesLinks: { findById: vi.fn(async () => salesLinkSchema.parse({
      id: 'link-1', tenantId: 'tenant-1', slug: 'workbook', title: 'Workbook', heading: 'Workbook', productIds: ['product-1'],
      active: true, revision: 1, createdAt: order.createdAt, updatedAt: order.createdAt,
    })) },
    tenants: { findSettings: vi.fn(async () => settings) },
    products: { findById: vi.fn(async () => product) },
    paymentRefunds: {
      findOrderByProviderObjectIds,
      findLatestSubscriptionOrder: async () => null,
      listAccessRetainingOrdersForMemberProduct: async () => [],
      markOrderRefunded: async () => null,
      markOrderPartiallyRefunded: async () => null,
      attachPaymentReferences: async () => undefined,
      recordPaidPeriod: async () => undefined,
      findOrderPaidForPeriod: async () => null,
      findPeriodEndHeldBackBy: async () => null,
      reassignHeldBackPeriods: async () => undefined,
      shortenPaidPeriods: async () => undefined,
      revokeTransferredAccess: async () => 0,
    },
  };
};

describe('getCheckoutSessionStatus', () => {
  it.each(['paid', 'partially_refunded', 'refunded'] as const)('reports %s orders as paid without exposing order data', async (status) => {
    const deps = harness([{ ...order, status }]);
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toEqual({
      ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time' },
    });
    expect(deps.paymentRefunds.findOrderByProviderObjectIds).toHaveBeenCalledExactlyOnceWith(
      'tenant-1', { checkoutSession: 'cs_live_paid123' }, 'live',
    );
  });

  it.each([
    ['unknown session', order, 'tenant-1', 'cs_live_unknown'],
    ['foreign tenant', order, 'tenant-2', 'cs_live_paid123'],
    ['wrong mode', { ...order, mode: 'test' }, 'tenant-1', 'cs_live_paid123'],
    ['pending order', { ...order, status: 'pending' }, 'tenant-1', 'cs_live_paid123'],
  ] as const)('reports pending for %s', async (_case, row, tenantId, sessionId) => {
    expect(await getCheckoutSessionStatus(tenantId, sessionId, harness([row]))).toEqual({
      ok: true, value: { status: 'pending' },
    });
  });

  it.each([
    ['foreign tenant', { ...order, tenantId: 'tenant-2' }],
    ['wrong mode', { ...order, mode: 'test' }],
    ['another session', { ...order, providerObjectIds: { checkoutSession: 'cs_live_other' } }],
    ['failed payment', { ...order, status: 'failed' }],
  ] as const)('never treats a repository result for %s as paid', async (_case, row) => {
    const deps = harness();
    deps.paymentRefunds.findOrderByProviderObjectIds.mockResolvedValue(row);
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toEqual({
      ok: true, value: { status: 'pending' },
    });
  });

  it('looks up test sessions in test mode', async () => {
    const sessionId = 'cs_test_paid123';
    const deps = harness([{ ...order, mode: 'test', providerObjectIds: { checkoutSession: sessionId } }]);
    expect(await getCheckoutSessionStatus('tenant-1', sessionId, deps)).toEqual({
      ok: true, value: { status: 'paid', mode: 'test', purchaseKind: 'one_time' },
    });
    expect(deps.paymentRefunds.findOrderByProviderObjectIds).toHaveBeenCalledExactlyOnceWith(
      'tenant-1', { checkoutSession: sessionId }, 'test',
    );
  });

  it.each(['', 'cs_live_', 'cs_test_', 'cs_other_abc', 'cs_live_a-b', 'cs_live_a_b', `cs_live_${'a'.repeat(201)}`])(
    'rejects malformed session ids without a repository lookup: %s', async (sessionId) => {
      const deps = harness();
      expect(await getCheckoutSessionStatus('tenant-1', sessionId, deps)).toMatchObject({
        ok: false, error: { code: 'validation' },
      });
      expect(deps.paymentRefunds.findOrderByProviderObjectIds).not.toHaveBeenCalled();
    },
  );
});

const analyticsSettings = tenantSettingsSchema.parse({
  name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null, analyticsTagId: 'G-ABCDEF',
});

describe('checkout session client reference', () => {
  const referenced: Order = { ...order, clientReference: 'shop-cart-8812' };

  it.each([
    ['without analytics', null],
    ['with analytics', analyticsSettings],
  ])('returns the client reference of its own paid session %s', async (_case, settings) => {
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', harness([referenced], settings))).toMatchObject({
      ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time', clientReference: 'shop-cart-8812' },
    });
  });

  it.each([
    ['a pending order', { ...referenced, status: 'pending' }, 'cs_live_paid123'],
    ['another session', referenced, 'cs_live_other123'],
  ] as const)('withholds the client reference of %s', async (_case, row, sessionId) => {
    expect(await getCheckoutSessionStatus('tenant-1', sessionId, harness([row]))).toEqual({
      ok: true, value: { status: 'pending' },
    });
  });
});

describe('checkout session purchase analytics', () => {
  it.each([
    analyticsSettings,
    { ...analyticsSettings, analyticsTagId: null, analyticsMetaPixelId: '12345678' },
    { ...analyticsSettings, analyticsMetaPixelId: '12345678' },
  ])('returns immutable order lines and gross major units with configured analytics %j', async (settings) => {
    const deps = harness([{ ...order, amountCents: 12999, lines: [
      { productId: 'product-1', name: 'First product', productType: 'digital_download', grossCents: 9900,
        netCents: 9900, vatRate: null, vatCents: 0, vatExemptionBasis: null, issuedCount: null },
      { productId: 'product-2', name: 'Second product', productType: 'digital_download', grossCents: 3099,
        netCents: 3099, vatRate: null, vatCents: 0, vatExemptionBasis: null, issuedCount: null },
    ] }], settings);
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toEqual({
      ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time', analytics: {
        fbclid: null, attributionAt: null, transactionId: 'order-1', value: 129.99, currency: 'PLN', offerSlug: null, items: [
          { itemId: 'product-1', itemName: 'First product', price: 99 },
          { itemId: 'product-2', itemName: 'Second product', price: 30.99 },
        ],
      } },
    });
    expect(deps.products.findById).not.toHaveBeenCalled();
    expect(deps.salesLinks.findById).not.toHaveBeenCalled();
  });

  it('sends the units and the unit price of a line above one unit', async () => {
    const deps = harness([{ ...order, amountCents: 13500, lines: [
      { productId: 'product-1', name: 'Printed accessory', productType: 'physical', quantity: 3, grossCents: 13500,
        netCents: 12857, vatRate: 5, vatCents: 643, vatExemptionBasis: null, issuedCount: 0 },
    ] }], analyticsSettings);
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toMatchObject({
      ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time', analytics: { value: 135, items: [{ itemId: 'product-1', itemName: 'Printed accessory', price: 45, quantity: 3 }] } },
    });
  });

  it('keeps the shipping fee in the value but not among the purchased items', async () => {
    const deps = harness([{ ...order, amountCents: 6399, lines: [
      { productId: 'product-1', name: 'Printed accessory', productType: 'physical', grossCents: 4900,
        netCents: 3984, vatRate: 23, vatCents: 916, vatExemptionBasis: null, issuedCount: 0 },
      { productId: 'shipping:locker', name: 'Parcel locker', productType: 'shipping', grossCents: 1499,
        netCents: 1219, vatRate: 23, vatCents: 280, vatExemptionBasis: null, issuedCount: null },
    ] }], analyticsSettings);
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toMatchObject({
      ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time', analytics: { value: 63.99, items: [{ itemId: 'product-1', itemName: 'Printed accessory', price: 49 }] } },
    });
  });

  it('resolves the order sales link within its tenant', async () => {
    const deps = harness([{ ...order, salesLinkId: 'link-1' }], analyticsSettings);
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toMatchObject({
      ok: true, value: { analytics: { offerSlug: 'workbook' } },
    });
    expect(deps.salesLinks.findById).toHaveBeenCalledExactlyOnceWith('tenant-1', 'link-1');
  });

  it('does not expose a sales link slug from another tenant', async () => {
    const deps = harness([{ ...order, salesLinkId: 'link-1' }], analyticsSettings);
    deps.salesLinks.findById.mockResolvedValue(salesLinkSchema.parse({
      id: 'link-1', tenantId: 'tenant-2', slug: 'foreign-workbook', title: 'Foreign workbook',
      heading: 'Foreign workbook', productIds: ['product-2'], active: true, revision: 1,
      createdAt: order.createdAt, updatedAt: order.createdAt,
    }));
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toMatchObject({
      ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time', analytics: { offerSlug: null } },
    });
    expect(deps.salesLinks.findById).toHaveBeenCalledExactlyOnceWith('tenant-1', 'link-1');
  });

  it('returns a null offer slug when the sales link no longer exists', async () => {
    const deps = { ...harness([{ ...order, salesLinkId: 'deleted-link' }], analyticsSettings),
      salesLinks: { findById: async () => null },
    };
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toMatchObject({
      ok: true, value: { analytics: { offerSlug: null } },
    });
  });

  it('uses the tenant product for historical orders without line snapshots', async () => {
    const product: Product = {
      id: order.productId, tenantId: order.tenantId, type: 'digital_download', slug: 'historical-product',
      title: 'Historical product', description: '', coverUrl: null, priceCents: 9999, currency: 'PLN',
      published: false, visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup', accessItems: [], legacyId: null, createdAt: order.createdAt,
    };
    const deps = harness([order], analyticsSettings, product);
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toEqual({
      ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time', analytics: { fbclid: null, attributionAt: null, transactionId: 'order-1', value: 10, currency: 'PLN', offerSlug: null,
        items: [{ itemId: 'product-1', itemName: 'Historical product', price: 10 }],
      } },
    });
    expect(deps.products.findById).toHaveBeenCalledExactlyOnceWith('tenant-1', 'product-1');
  });

  it.each(['pending', 'failed'] as const)('does not expose configured analytics for a %s order', async (status) => {
    const deps = harness([{ ...order, status }], analyticsSettings);
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toEqual({
      ok: true, value: { status: 'pending' },
    });
    expect(deps.tenants.findSettings).not.toHaveBeenCalled();
  });

  it('does not expose analytics for an unknown session even when configured', async () => {
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_unknown', harness([order], analyticsSettings))).toEqual({
      ok: true, value: { status: 'pending' },
    });
  });
});


it('includes the saved click id and capture time only in configured paid analytics', async () => {
  const attribution = { fbclid: 'click_123', capturedAt: '2026-10-15T10:00:00.000Z' };
  const deps = harness([{ ...order, attribution }], analyticsSettings);
  expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toMatchObject({
    ok: true, value: { analytics: { fbclid: attribution.fbclid, attributionAt: attribution.capturedAt } },
  });
  expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', harness([{ ...order, attribution }]))).toEqual({
    ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time' },
  });
});

it('reports the chosen first variant in purchase analytics while retaining the saved offer slug', async () => {
  const deps = harness([{ ...order, productId: 'white', salesLinkId: 'link-1', amountCents: 2100, lines: [
    { productId: 'white', name: 'White edition', productType: 'physical', grossCents: 2100,
      netCents: 2000, vatRate: 5, vatCents: 100, vatExemptionBasis: null, issuedCount: 0 },
  ] }], analyticsSettings);
  expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toMatchObject({ ok: true, value: {
    status: 'paid', analytics: { offerSlug: 'workbook', value: 21, items: [{ itemId: 'white', itemName: 'White edition', price: 21 }] },
  } });
  expect(deps.salesLinks.findById).toHaveBeenCalledWith('tenant-1', 'link-1');
  expect(deps.products.findById).not.toHaveBeenCalled();
});

const capiPurchase: Order = { ...order, paidAt: order.createdAt, amountCents: 1200, lines: [
  { productId: 'product-1', name: 'Book', productType: 'physical', grossCents: 1000, netCents: 1000,
    vatRate: null, vatCents: 0, vatExemptionBasis: null, issuedCount: 0 },
  { productId: 'shipping', name: 'Delivery', productType: 'shipping', grossCents: 200, netCents: 200,
    vatRate: null, vatCents: 0, vatExemptionBasis: null, issuedCount: null },
] };

const capiDeps = (deps: ReturnType<typeof harness>, tokenStored = true) => {
  const findOrder = vi.fn<MetaCapiDeps['repository']['findOrder']>(async () => ({ order: capiPurchase, consent: { consent: 'undecided', withdrawnAt: null },
    email: 'buyer@example.org', memberDeleted: false, sourceUrl: 'https://example.org/checkout/book', consentAt: null }));
  const metaCapi: MetaCapiDeps = { tenants: deps.tenants, clock: { nowIso: () => order.createdAt }, hash: { sha256: (text) => {
    if (typeof text !== 'string') throw new Error('Consent snapshots must be text');
    return text;
  } },
    secrets: { resolve: async () => tokenStored ? ok('secret-token') : err(notFound()) },
    repository: { findOrder, decide: async () => err(notFound()), listDueTenantIds: async () => [], processNext: async () => false, listEvents: async () => [], listMemberConsents: async () => [] } };
  return { metaCapi, findOrder };
};

it('preserves shipping analytics and locale-resolved CAPI status for a tenant with Meta conversions enabled', async () => {
  const settings = { ...analyticsSettings, analyticsMetaCapiEnabled: true, analyticsMetaPixelId: '1234567890', privacyUrl: 'https://example.org/privacy' };
  const deps = harness([capiPurchase], settings);
  const { metaCapi } = capiDeps(deps);
  for (const locale of ['en', 'pl'] as const) {
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', { ...deps, metaCapi }, locale)).toMatchObject({
      ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time', analytics: { value: 12, items: [{ itemId: 'product-1', itemName: 'Book', price: 10 }] },
        metaCapi: { ...metaCapiCopy(settings, locale), enabled: true, locale, textVersion: JSON.stringify(metaCapiCopy(settings, locale)) } },
    });
  }
});

it('returns the CAPI state without asking for consent when the workspace has no access token', async () => {
  const settings = { ...analyticsSettings, analyticsMetaCapiEnabled: true, analyticsMetaPixelId: '1234567890', privacyUrl: 'https://example.org/privacy' };
  const deps = harness([capiPurchase], settings);
  const { metaCapi } = capiDeps(deps, false);
  const result = await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', { ...deps, metaCapi }, 'en');
  expect(result).toMatchObject({ ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time', analytics: { value: 12 },
    metaCapi: { ...metaCapiCopy(settings, 'en'), consent: 'undecided', withdrawnAt: null, enabled: false } } });
  expect(JSON.stringify(result)).not.toContain('secret-token');
});

it.each([
  ['the flag is off', { analyticsMetaCapiEnabled: false, analyticsMetaPixelId: '1234567890' }],
  ['no pixel is configured', { analyticsMetaCapiEnabled: true, analyticsMetaPixelId: null }],
  ['neither is configured', { analyticsMetaCapiEnabled: false, analyticsMetaPixelId: null, analyticsTagId: null }],
])('returns the pre-CAPI response shape without Meta queries when %s', async (_case, overrides) => {
  const settings = { ...analyticsSettings, privacyUrl: 'https://example.org/privacy', ...overrides };
  const deps = harness([capiPurchase], settings);
  const { metaCapi, findOrder } = capiDeps(deps);
  const result = await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', { ...deps, metaCapi }, 'en');
  const plain = await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps, 'en');
  expect(result).toEqual(plain);
  expect(result.ok && 'metaCapi' in result.value).toBe(false);
  expect(findOrder).not.toHaveBeenCalled();
  expect(deps.tenants.findSettings).toHaveBeenCalledTimes(2);
});

it.each(['paid', 'partially_refunded', 'refunded'] as const)('reports a %s order cancelled because it sold out as cancelled without analytics or Meta conversion data', async (status) => {
  const settings = { ...analyticsSettings, analyticsMetaCapiEnabled: true, analyticsMetaPixelId: '1234567890', privacyUrl: 'https://example.org/privacy' };
  const deps = harness([{ ...capiPurchase, status, cancelReason: 'out_of_stock' }], settings);
  const { metaCapi, findOrder } = capiDeps(deps);
  expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', { ...deps, metaCapi }, 'en')).toEqual({
    ok: true, value: { status: 'cancelled', charged: true },
  });
  expect(findOrder).not.toHaveBeenCalled();
  expect(deps.tenants.findSettings).not.toHaveBeenCalled();
});

it('reports an order cancelled because it sold out with nothing charged as not charged', async () => {
  const deps = harness([{ ...capiPurchase, amountCents: 0, cancelReason: 'out_of_stock' }], analyticsSettings);
  expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps, 'en')).toEqual({
    ok: true, value: { status: 'cancelled', charged: false },
  });
});

describe('checkout session shop return address', () => {
  const shopSettings = tenantSettingsSchema.parse({
    name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null, checkoutReturnOrigins: ['https://shop.example.test'],
  });
  const snapshot: CheckoutSnapshot = {
    id: 'checkout-1', tenantId: 'tenant-1', salesLinkId: null, providerSessionId: 'cs_live_paid123', mode: 'live',
    returnUrl: 'https://shop.example.test/thanks?lang=pl', currency: 'PLN', createdAt: order.createdAt,
    lines: [{ productId: 'product-1', name: 'Poster', productType: 'physical', grossCents: 1000, netCents: 813, vatRate: 23, vatCents: 187, vatExemptionBasis: null, issuedCount: null }],
  };
  const withSnapshots = (settings: TenantSettings | null, rows: CheckoutSnapshot[] = [snapshot], orders: Order[] = [order]) => {
    const findByProviderSession = vi.fn(async (tenantId: string, providerSessionId: string) =>
      rows.find((row) => row.tenantId === tenantId && row.providerSessionId === providerSessionId) ?? null);
    return { ...harness(orders, settings), checkoutSnapshots: { findByProviderSession } };
  };

  const withDomainOwner = <T extends object>(deps: T, ownerTenantId: string) => ({
    ...deps,
    tenantDomains: { findAnyByDomain: async (host: string) => tenantDomainFixture({ id: 'domain-shop', tenantId: ownerTenantId, domain: host }) },
  });

  it('returns the stored return address and checkout reference of its own paid session', async () => {
    const deps = withSnapshots(shopSettings);
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toEqual({
      ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time', returnUrl: 'https://shop.example.test/thanks?lang=pl', checkoutRef: 'checkout-1' },
    });
    expect(deps.checkoutSnapshots.findByProviderSession).toHaveBeenCalledExactlyOnceWith('tenant-1', 'cs_live_paid123');
  });

  it('does not return the address of another session', async () => {
    const other: Order = { ...order, providerObjectIds: { checkoutSession: 'cs_live_other123' } };
    const deps = withSnapshots(shopSettings, [snapshot], [order, other]);
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_other123', deps)).toEqual({ ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time' } });
  });

  it('does not return the address when the lookup answers with a row of another session or workspace', async () => {
    for (const row of [{ ...snapshot, providerSessionId: 'cs_live_other123' }, { ...snapshot, tenantId: 'tenant-2' }]) {
      const deps = withSnapshots(shopSettings);
      deps.checkoutSnapshots.findByProviderSession.mockResolvedValue(row);
      expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toEqual({ ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time' } });
    }
  });

  it('does not return the address once its origin is no longer allowed', async () => {
    const moved = tenantSettingsSchema.parse({ ...shopSettings, checkoutReturnOrigins: ['https://store.example.test'] });
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', withSnapshots(moved))).toEqual({ ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time' } });
    const deps = withSnapshots(null);
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toEqual({ ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time' } });
    expect(deps.checkoutSnapshots.findByProviderSession).not.toHaveBeenCalled();
  });

  it('returns an address on the external storefront without listing its origin', async () => {
    const external = tenantSettingsSchema.parse({ ...shopSettings, checkoutReturnOrigins: [], storefront: { mode: 'external', externalOrigin: 'https://shop.example.test' } });
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', withDomainOwner(withSnapshots(external), 'tenant-1'))).toEqual({
      ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time', returnUrl: 'https://shop.example.test/thanks?lang=pl', checkoutRef: 'checkout-1' },
    });
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', withDomainOwner(withSnapshots(external), 'tenant-2')))
      .toEqual({ ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time' } });
    const builtin = tenantSettingsSchema.parse({ ...external, storefront: { mode: 'builtin', externalOrigin: null } });
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', withSnapshots(builtin))).toEqual({ ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time' } });
  });

  it('returns an address on the Storefront origin of its own workspace only', async () => {
    const surfaceOrigins = {
      appBaseUrl: 'https://togethercommunity.app', baseDomain: 'togethercommunity.app', singleTenantMode: false,
      tenantDomains: { listByTenant: async () => [] }, surfaceAssignments: { listByTenant: async () => [] },
    };
    const onPlatform = { ...snapshot, returnUrl: 'https://acme.togethercommunity.app/shop' };
    const unlisted = tenantSettingsSchema.parse({ ...shopSettings, checkoutReturnOrigins: [] });
    const withSlug = (slug: string) => ({
      ...withSnapshots(unlisted, [onPlatform]),
      surfaceOrigins,
      tenants: { findSettings: async () => unlisted, findById: async (id: string): Promise<Tenant> => ({ id, slug, name: slug, status: 'active', plan: 'hosted', contentVersion: 1 }) },
    });
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', withSlug('acme'))).toMatchObject({ ok: true, value: { returnUrl: 'https://acme.togethercommunity.app/shop' } });
    const other = withSlug('studio');
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', other)).toEqual({ ok: true, value: { status: 'paid', mode: 'live', purchaseKind: 'one_time' } });
  });

  it('does not return the address before the session is paid', async () => {
    const deps = withSnapshots(shopSettings, [snapshot], [{ ...order, status: 'pending' }]);
    expect(await getCheckoutSessionStatus('tenant-1', 'cs_live_paid123', deps)).toEqual({ ok: true, value: { status: 'pending' } });
    expect(deps.checkoutSnapshots.findByProviderSession).not.toHaveBeenCalled();
  });
});

it('checks free returns against a completed zero-value order in this workspace', async () => {
  const free = { ...order, amountCents: 0, provider: 'simulated' as const, providerObjectIds: { checkoutSession: 'free_123' } };
  expect(await getCheckoutSessionStatus('tenant-1', 'free_123', harness([free]))).toEqual(ok({ status: 'paid', mode: 'live', purchaseKind: 'one_time' }));
  for (const row of [{ ...free, tenantId: 'other' }, { ...free, amountCents: 100 }, { ...free, provider: 'stripe' as const }]) {
    expect(await getCheckoutSessionStatus('tenant-1', 'free_123', harness([row]))).toEqual(ok({ status: 'pending' }));
  }
});

it('returns no purchase analytics for a free order even when the workspace tracks purchases', async () => {
  const free = { ...order, amountCents: 0, provider: 'simulated' as const, providerObjectIds: { checkoutSession: 'free_123' } };
  const tracked = { ...analyticsSettings, analyticsMetaPixelId: '12345678' };
  expect(await getCheckoutSessionStatus('tenant-1', 'free_123', harness([free], tracked))).toEqual(ok({ status: 'paid', mode: 'live', purchaseKind: 'one_time' }));
});
