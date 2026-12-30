import { describe, expect, it, vi } from 'vitest';

import { ok, salesLinkSchema, tenantSettingsSchema, type EmailOutboxPayload } from '#core/domain/index.js';

import type {
  Member,
  MemberSubscription,
  Order,
  Product,
  ProductGrant,
  ProductPrice,
} from '#core/domain/index.js';

import type { AuthPort, ProductRepository, PurchaseRepository, TenantRepository } from '../ports.js';
import { createPickupPointDirectoryFake } from '../testing/pickup-point-fake.js';
import { createStockRepositoryFake } from '../testing/stock-fake.js';
import { surfaceOriginsFixture } from '../testing/surface-origin-fakes.js';
import { validateCheckoutSelection } from './checkout.js';
import { simulatePurchase, simulateValidatedPurchase, type SimulatePurchaseDeps } from './simulate-purchase.js';

const product = (id: string, tenantId: string, published: boolean): Product => ({
  id,
  tenantId,
  type: 'course',
  slug: id,
  title: `Product ${id}`,
  description: `Description ${id}`,
  coverUrl: null,
  priceCents: 1000,
  currency: 'PLN',
  visibility: 'listed',
  salesChannel: 'any',
  deliveryMethod: 'pickup',
  published,
  accessItems: [],
  legacyId: null,
  createdAt: '1998-07-12T00:00:00.000Z',
});

const monthlyPrice = (id: string, tenantId: string, productId: string): ProductPrice => ({
  id,
  tenantId,
  productId,
  kind: 'recurring',
  interval: 'month',
  amountCents: 2900,
  currency: 'PLN',
  active: true,
  createdAt: '1998-07-12T00:00:00.000Z',
});

const fakeProducts = (initial: Product[]): ProductRepository => ({
  listByTenant: async (tenantId) => initial.filter((p) => p.tenantId === tenantId),
  listPublishedByTenant: async (tenantId) =>
    initial.filter((p) => p.tenantId === tenantId && p.published),
  findById: async (tenantId, id) =>
    initial.find((p) => p.tenantId === tenantId && p.id === id) ?? null,
  create: async () => 'created',
  updateAccessItems: async () => null,
  setPublished: async () => undefined,
  bumpContentVersion: async () => undefined,
});

const fakePurchases = () => {
  const store: Member[] = [];
  const grants: ProductGrant[] = [];
  const repo: PurchaseRepository = {
    createMemberGrant: async (input) => {
      let member = store.find((m) => m.tenantId === input.tenantId && m.userId === input.userId);
      if (!member) {
        member = {
          id: input.memberId,
          tenantId: input.tenantId,
          userId: input.userId,
          email: input.email,
          displayName: null,
          tags: [],
          marketingConsents: {},
          externalCustomerIds: {},
          createdAt: input.createdAt,
          deletedAt: null,
    bannedAt: null,
    bannedReason: null,
    bannedByUserId: null,
    dmOptOutAt: null,
        };
        store.push(member);
      }
      const existingGrant = grants.find(
        (g) =>
          g.tenantId === input.tenantId &&
          g.memberId === member.id &&
          g.productId === input.productId,
      );
      if (existingGrant) return { member, grantCreated: false };
      grants.push({
        mode: 'live',
        id: input.grantId,
        tenantId: input.tenantId,
        memberId: member.id,
        productId: input.productId,
        source: 'simulated',
        startsAt: input.createdAt,
        expiresAt: null,
        legacyId: null,
        createdAt: input.createdAt,
      });
      return { member, grantCreated: true };
    },
  };
  return { repo, members: store, grants };
};

const fakeAuth = (): AuthPort => ({
  getAuthenticatedUser: async () => null,
  listSessions: async () => [],
  revokeSessions: async () => undefined,
  findUserByEmail: async () => null,
  initialize: async () => undefined,
  ensureUser: async () => ({ userId: 'user-1', created: true }),
  requestMagicLink: async () => undefined,
  createEnrollmentMagicLink: async () => ({ url: 'https://example.com/magic' }),
});

const fakeTenants = (): TenantRepository => ({
  findById: async (tenantId) => ({ id: tenantId, slug: tenantId, name: `Workspace ${tenantId}`, status: 'active', plan: 'hosted', contentVersion: 1 }),
  findBySlug: async () => null,
  findSole: async () => null,
  findSettings: async () => null,
  changeSettings: async () => null,
  createTenantWithOwnerGrant: async () => null,
  hasAny: async () => true,
});

const harness = (input: { products: Product[]; prices?: ProductPrice[] }) => {
  const purchases = fakePurchases();
  const members: Member[] = [];
  const grants = new Map<string, ProductGrant>();
  const orders: Order[] = [];
  const subscriptions = new Map<string, MemberSubscription>();
  const prices = input.prices ?? input.products.map((item) => ({
    ...monthlyPrice(`price-${item.id}`, item.tenantId, item.id), kind: 'one_time' as const, interval: null, amountCents: item.priceCents,
  }));
  let sequence = 0;

  const deps: SimulatePurchaseDeps = {
    products: fakeProducts(input.products),
    purchases: purchases.repo,
    authPort: fakeAuth(),
    members: {
      findById: async () => null,
      findByEmail: async (tenantId, email) =>
        members.find((m) => m.tenantId === tenantId && m.email === email) ?? null,
      listWithProductIds: async () => [],
      create: async (_tenantId, member) => {
        members.push(member);
      },
      updateEmail: async () => null,
      updateLanguage: async () => null,
      updateVideoAutoplay: async () => null,
      updateDisplayName: async () => null,
      updateDmOptOut: async () => null,
    setBanned: async () => null,
    },
    prices: {
      listByProduct: async (tenantId, productId) =>
        prices.filter((p) => p.tenantId === tenantId && p.productId === productId),
      listActiveByProducts: async () => prices,
      findById: async (tenantId, id) =>
        prices.find((p) => p.tenantId === tenantId && p.id === id) ?? null,
      create: async () => undefined,
      setActive: async () => null,
    },
    orders: {
      completeTestCheckout: async () => null,
      create: async (_tenantId, order) => {
        orders.push(order);
      },
      list: async () => ({ orders: [], total: 0 }),
      revenueSince: async () => [],
      countSince: async () => 0,
      listPaidWithoutGrant: async () => [],
    },
    subscriptions: {
      findById: async (_tenantId, id) => subscriptions.get(id) ?? null,
      findByProviderSubscriptionId: async () => null,
      listKnownProviderSubscriptionIds: async () => [],
      listForMember: async (_tenantId, memberId) =>
        Array.from(subscriptions.values()).filter((s) => s.memberId === memberId),
      create: async (_tenantId, subscription) => {
        subscriptions.set(subscription.id, subscription);
      },
      update: async (_tenantId, subscription) => {
        subscriptions.set(subscription.id, subscription);
        return subscription;
      },
      countActive: async () => 0,
    },
    grants: {
      findById: async (_tenantId, id) => grants.get(id) ?? null,
      findGrant: async (tenantId, memberId, productId) =>
        Array.from(grants.values()).find(
          (g) => g.tenantId === tenantId && g.memberId === memberId && g.productId === productId,
        ) ?? null,
      createGrant: async (_tenantId, grant) => {
        grants.set(grant.id, grant);
        return true;
      },
      setGrantWindow: async (_tenantId, id, window) => {
        const existing = grants.get(id);
        if (!existing) return null;
        const updated = { ...existing, ...window };
        grants.set(id, updated);
        return updated;
      },
      revokeGrant: async () => null,
      listForMemberWithProductNames: async () => [],
      listActiveForMember: async () => [],
      listGrantedProducts: async () => [],
    },
    ids: { nextId: () => `id-${++sequence}` },
    clock: { nowIso: () => '1998-07-12T00:00:00.000Z' },
    tenants: fakeTenants(),
    logger: { warn: () => undefined },
    surfaceOrigins: surfaceOriginsFixture({ appBaseUrl: 'https://together.example.com', baseDomain: 'together.example.com', singleTenantMode: false }),
  };

  return { deps, purchases, orders, subscriptions, grants, members };
};

it.each([undefined, 'EUR'] as const)('records a fixed-currency simulated order with requested currency %s', async (currency) => {
  const base: ProductPrice = { ...monthlyPrice('pln', 't-acme', 'p1'), kind: 'one_time', interval: null, amountCents: 1000 };
  const h = harness({ products: [product('p1', 't-acme', true)], prices: [base, { ...base, id: 'eur', currency: 'EUR', amountCents: 300 }] });
  expect(await simulatePurchase('t-acme', {
    email: 'buyer@example.test', productId: 'p1', ...(currency === undefined ? {} : { currency }),
  }, h.deps)).toMatchObject({ ok: true });
  expect(h.orders[0]).toMatchObject({ currency: currency ?? 'PLN', amountCents: currency === 'EUR' ? 300 : 1000 });
});

describe('simulatePurchase', () => {
  it('refuses coupon-gated delivery on both coupon-less simulation entry points before any side effects', async () => {
    const shipped: Product = { ...product('printed', 'tenant-1', true), type: 'physical', deliveryMethod: 'shipping', vatRate: 23 };
    const h = harness({ products: [shipped] });
    const initialized = vi.spyOn(h.deps.authPort, 'initialize');
    h.deps.tenants.findSettings = async () => tenantSettingsSchema.parse({ name: 'Workspace', billingPortalUrl: null, bunnyStreamLibraryId: null, shippingRates: [
      { id: 'invited', label: 'Invited collection', amountCents: 0, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: ['coupon-1'] },
    ] });
    const input = { productId: shipped.id, email: 'buyer@example.test', shipping: { rateId: 'invited' } };
    expect(await simulatePurchase('tenant-1', input, h.deps)).toMatchObject({ ok: false, error: { message: 'The selected delivery option is not available' } });
    expect(await simulateValidatedPurchase('tenant-1', input, { product: shipped, price: null,
      shipping: { rateId: 'invited', label: 'Invited collection', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: null, allowedCountries: ['PL'] },
    }, h.deps)).toMatchObject({ ok: false, error: { message: 'The selected delivery option is not available' } });
    expect(h.orders).toEqual([]);
    expect(initialized).not.toHaveBeenCalled();
  });

  it.each([
    { input: { invoiceRequested: false }, expected: false },
    { input: { billing: { nip: null, companyName: 'Jane Example', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' } }, expected: true },
    { input: {}, expected: undefined },
  ])('records only a known invoice choice ($expected)', async ({ input, expected }) => {
    const h = harness({ products: [product('p1', 't-acme', true)] });
    expect(await simulatePurchase('t-acme', { email: 'buyer@example.test', productId: 'p1', ...input }, h.deps)).toMatchObject({ ok: true });
    expect(h.orders).toHaveLength(1);
    if (expected === undefined) expect(h.orders[0]).not.toHaveProperty('invoiceRequested');
    else expect(h.orders[0]).toHaveProperty('invoiceRequested', expected);
  });
  it('provisions exactly one member, one grant and one order when run twice', async () => {
    const h = harness({ products: [product('p1', 't-acme', true)] });

    const first = await simulatePurchase('t-acme', { email: 'buyer@together.dev', productId: 'p1' }, h.deps);
    expect(first).toMatchObject({ ok: true, value: { alreadyOwned: false } });

    const second = await simulatePurchase('t-acme', { email: 'buyer@together.dev', productId: 'p1' }, h.deps);
    expect(second).toMatchObject({ ok: true, value: { alreadyOwned: true, orderId: null } });

    expect(h.purchases.members).toHaveLength(1);
    expect(h.purchases.grants).toHaveLength(1);
    expect(h.orders).toHaveLength(1);
    expect(h.orders[0]).toMatchObject({
      kind: 'one_time',
      status: 'paid',
      amountCents: 1000,
      provider: 'simulated',
    });
    expect(first.ok && second.ok && first.value.memberId).toBe(
      second.ok ? second.value.memberId : '',
    );
  });

  it('starts a simulated subscription for a recurring price', async () => {
    const h = harness({
      products: [product('p1', 't-acme', true)],
      prices: [monthlyPrice('price-1', 't-acme', 'p1')],
    });

    const result = await simulatePurchase(
      't-acme',
      { email: 'buyer@together.dev', productId: 'p1', priceId: 'price-1' },
      h.deps,
    );

    expect(result).toMatchObject({ ok: true, value: { alreadyOwned: false } });
    expect(h.subscriptions.size).toBe(1);
    const subscription = Array.from(h.subscriptions.values())[0];
    expect(subscription).toMatchObject({
      status: 'active',
      priceId: 'price-1',
      provider: 'simulated',
      currentPeriodEnd: '1998-08-12T00:00:00.000Z',
    });
    expect(h.orders).toHaveLength(1);
    expect(h.orders[0]).toMatchObject({ kind: 'recurring', status: 'paid', amountCents: 2900 });
    const grant = Array.from(h.grants.values())[0];
    expect(grant?.expiresAt).toBe('1998-08-15T00:00:00.000Z');

    const repeat = await simulatePurchase(
      't-acme',
      { email: 'buyer@together.dev', productId: 'p1', priceId: 'price-1' },
      h.deps,
    );
    expect(repeat).toMatchObject({ ok: true, value: { alreadyOwned: true } });
    expect(h.subscriptions.size).toBe(1);
    expect(h.orders).toHaveLength(1);
  });

  it('returns not_found for an unpublished product', async () => {
    const h = harness({ products: [product('p1', 't-acme', false)] });

    const result = await simulatePurchase('t-acme', { email: 'buyer@together.dev', productId: 'p1' }, h.deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(h.purchases.members).toHaveLength(0);
  });

  it('returns not_found for a product owned by another tenant', async () => {
    const h = harness({ products: [product('p1', 't-other', true)] });

    const result = await simulatePurchase('t-acme', { email: 'buyer@together.dev', productId: 'p1' }, h.deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});


const bundleHarness = () => {
  const products: Product[] = [
    { ...product('print', 'workspace', true), type: 'physical', priceCents: 1050, vatRate: 5 },
    { ...product('download', 'workspace', true), type: 'digital_download', priceCents: 1080, vatRate: 8 },
    { ...product('course', 'workspace', true), priceCents: 1230, vatRate: 23 },
  ];
  const h = harness({ products, prices: products.map((item) => ({ ...monthlyPrice(`price-${item.id}`, 'workspace', item.id), amountCents: item.priceCents, kind: 'one_time', interval: null })) });
  const link = salesLinkSchema.parse({ id: 'link', tenantId: 'workspace', slug: 'complete-bundle', title: 'Complete bundle', heading: 'Complete bundle', productIds: products.map((item) => item.id), active: true, revision: 1, createdAt: h.deps.clock.nowIso(), updatedAt: h.deps.clock.nowIso() });
  h.deps.salesLinks = { list: async () => [link], findById: async (tenantId, id) => tenantId === link.tenantId && id === link.id ? link : null, findBySlug: async () => link, save: async (_, next) => ok(next), delete: async () => ok(undefined) };
  let transactionCalls = 0;
  let rejectOrder = false;
  const queued: { to: string; payload: EmailOutboxPayload }[] = [];
  const emailOutbox = { enqueue: async (message: { id: string; to: string; payload: EmailOutboxPayload }) => { queued.push({ to: message.to, payload: message.payload }); return ok({ id: message.id }); } };
  h.deps.paymentTransaction = { run: async (operation) => {
    transactionCalls += 1;
    const membersBefore = [...h.members];
    const grantsBefore = new Map(h.grants);
    const ordersBefore = [...h.orders];
    try {
      return await operation({ members: h.deps.members, grants: h.deps.grants, ...(h.deps.stock === undefined ? {} : { stock: h.deps.stock }), emailOutbox, orders: { ...h.deps.orders, create: async (tenantId, order) => {
        if (rejectOrder) throw new Error('Order write failed');
        await h.deps.orders.create(tenantId, order);
      } } });
    } catch (error) {
      h.members.splice(0, h.members.length, ...membersBefore);
      h.orders.splice(0, h.orders.length, ...ordersBefore);
      h.grants.clear();
      for (const [key, grant] of grantsBefore) h.grants.set(key, grant);
      throw error;
    }
  } };
  return { ...h, queued, transactionCalls: () => transactionCalls, rejectOrderWrite: () => { rejectOrder = true; } };
};

it('simulates one mixed-rate bundle payment and grants only its digital products in one transaction', async () => {
  const h = bundleHarness();
  const result = await simulatePurchase('workspace', { email: 'buyer@example.test', productId: 'print', salesLinkId: 'link' }, h.deps);
  expect(result).toMatchObject({ ok: true, value: { alreadyOwned: false, orderId: expect.any(String) } });
  expect(h.transactionCalls()).toBe(1);
  expect(h.members).toHaveLength(1);
  expect([...h.grants.values()].map((grant) => grant.productId)).toEqual(['download', 'course']);
  expect(h.purchases.grants).toHaveLength(0);
  expect(h.orders).toHaveLength(1);
  expect(h.orders[0]).toMatchObject({ salesLinkId: 'link', amountCents: 3360, provider: 'simulated', lines: [
    { productId: 'print', grossCents: 1050, netCents: 1000, vatCents: 50, vatRate: 5, issuedCount: 0 },
    { productId: 'download', grossCents: 1080, netCents: 1000, vatCents: 80, vatRate: 8, issuedCount: null },
    { productId: 'course', grossCents: 1230, netCents: 1000, vatCents: 230, vatRate: 23, issuedCount: null },
  ] });
});

it('rolls back simulated member and grants when the bundled order write fails', async () => {
  const h = bundleHarness();
  h.rejectOrderWrite();
  await expect(simulatePurchase('workspace', { email: 'buyer@example.test', productId: 'print', salesLinkId: 'link' }, h.deps)).rejects.toThrow('Order write failed');
  expect(h.transactionCalls()).toBe(1);
  expect(h.members).toHaveLength(0);
  expect(h.grants.size).toBe(0);
  expect(h.orders).toHaveLength(0);
});

it('rejects foreign and unknown simulated sales links before any write', async () => {
  const h = bundleHarness();
  const ensureUser = vi.spyOn(h.deps.authPort, 'ensureUser');
  for (const [tenantId, salesLinkId] of [['foreign', 'link'], ['workspace', 'unknown']]) {
    expect(await simulatePurchase(tenantId ?? '', { email: 'buyer@example.test', productId: 'print', salesLinkId: salesLinkId ?? '' }, h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  }
  expect(ensureUser).not.toHaveBeenCalled();
  expect(h.transactionCalls()).toBe(0);
});

it('records a standalone physical purchase without creating any access grant', async () => {
  const h = bundleHarness();
  expect(await simulatePurchase('workspace', { email: 'buyer@example.test', productId: 'print' }, h.deps)).toMatchObject({ ok: true });
  expect(h.transactionCalls()).toBe(1);
  expect(h.grants.size).toBe(0);
  expect(h.purchases.grants).toHaveLength(0);
  expect(h.orders[0]).toMatchObject({ salesLinkId: null, amountCents: 1050, lines: [{ productId: 'print', issuedCount: 0 }] });
});

it('alerts staff about low stock from a simulated purchase like the paid webhook does', async () => {
  const h = bundleHarness();
  const stock = createStockRepositoryFake();
  stock.track('workspace', 'print', 2, 1);
  h.deps.stock = stock.repository;
  h.deps.tenantAccess = { listStaffForTenant: async () => [{ userId: 'owner', email: 'owner@example.test', staffRole: 'owner', language: 'en' }] };
  expect(await simulatePurchase('workspace', { email: 'buyer@example.test', productId: 'print' }, h.deps)).toMatchObject({ ok: true });
  expect(stock.levels.get('workspace', 'print')).toMatchObject({ onHand: 1, reserved: 0, lowStockNotifiedAt: '1998-07-12T00:00:00.000Z' });
  expect(h.queued).toEqual([{ to: 'owner@example.test', payload: expect.objectContaining({ kind: 'stock-low', available: 1, threshold: 1, oversold: false, productTitle: 'Product print' }) }]);
  expect(stock.events.map((event) => event.type)).toEqual(['reserved', 'committed']);
});

it('locks stock before recording the order and taking the sales-link lock, in the same order as the paid webhook', async () => {
  const h = bundleHarness();
  const stock = createStockRepositoryFake();
  stock.track('workspace', 'print', 1);
  const steps: string[] = [];
  const orders = h.deps.orders;
  h.deps.orders = { ...orders, create: async (tenantId, order) => { steps.push('order'); await orders.create(tenantId, order); } };
  h.deps.stock = {
    ...stock.repository,
    reserve: async (tenantId, input) => { steps.push('reserve'); return stock.repository.reserve(tenantId, input); },
    commit: async (tenantId, input) => { steps.push('commit'); return stock.repository.commit(tenantId, input); },
  };
  expect(await simulatePurchase('workspace', { email: 'buyer@example.test', productId: 'print', salesLinkId: 'link' }, h.deps)).toMatchObject({ ok: true });
  expect(steps).toEqual(['reserve', 'order', 'commit']);
  expect(stock.levels.get('workspace', 'print')).toMatchObject({ onHand: 0, reserved: 0 });
});

describe('simulated shipped purchase', () => {
  const shippedHarness = () => {
    const shipped: Product = { ...product('accessory', 't-acme', true), type: 'physical', deliveryMethod: 'shipping', priceCents: 4900, vatRate: 23 };
    const h = harness({ products: [shipped] });
    h.deps.tenants = {
      findById: async () => null, findBySlug: async () => null, findSole: async () => null,
      findSettings: async () => tenantSettingsSchema.parse({ name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null, shippingRates: [
        { id: 'locker', label: 'Parcel locker', amountCents: 1499, carrier: 'inpost', pickupPoint: 'inpost_locker', active: true },
      ] }),
      changeSettings: async () => null, createTenantWithOwnerGrant: async () => { throw new Error('Unused'); }, hasAny: async () => true,
    };
    h.deps.paymentTransaction = { run: async (operation) => operation({ members: h.deps.members, orders: h.deps.orders, grants: h.deps.grants, emailOutbox: { enqueue: async (message) => ok({ id: message.id }) } }) };
    h.deps.pickupPoints = createPickupPointDirectoryFake();
    return h;
  };

  it('synthesises a Polish address and records the same shipped order shape as a paid checkout', async () => {
    const h = shippedHarness();
    const result = await simulatePurchase('t-acme', {
      email: 'buyer@together.dev', productId: 'accessory', shipping: { rateId: 'locker', phone: '+48 500 000 000', pickupPoint: { provider: 'inpost', code: 'waw01m' } },
    }, h.deps);
    expect(result).toMatchObject({ ok: true, value: { alreadyOwned: false } });
    expect(h.orders).toHaveLength(1);
    expect(h.orders[0]).toMatchObject({
      amountCents: 6399, fulfilmentStatus: 'to_pack',
      lines: [{ productId: 'accessory', productType: 'physical', grossCents: 4900 }, { productId: 'shipping:locker', productType: 'shipping', grossCents: 1499, vatRate: 23, issuedCount: null }],
      shipping: {
        rateId: 'locker', label: 'Parcel locker', pickupPoint: { provider: 'inpost', code: 'WAW01M', name: 'Next to the main entrance', address: 'Main Street 1, 00-001 Warsaw' },
        address: { country: 'PL' }, phone: '+48500000000',
      },
    });
    expect(h.grants.size).toBe(0);
  });

  it('executes an already validated selection without asking the carrier again', async () => {
    const h = shippedHarness();
    const directory = createPickupPointDirectoryFake();
    h.deps.pickupPoints = directory;
    const input = { email: 'buyer@together.dev', productId: 'accessory', shipping: { rateId: 'locker', phone: '+48 500 000 000', pickupPoint: { provider: 'inpost' as const, code: 'waw01m' } } };
    const selection = await validateCheckoutSelection('t-acme', input, h.deps);
    if (!selection.ok) throw new Error('Expected a valid selection');
    expect(await simulateValidatedPurchase('t-acme', input, selection.value, h.deps)).toMatchObject({ ok: true });
    expect(directory.lookups).toHaveLength(1);
    expect(h.orders[0]).toMatchObject({ shipping: { pickupPoint: { code: 'WAW01M' } } });
  });

  it('requires a delivery choice for a shipped product', async () => {
    const h = shippedHarness();
    expect(await simulatePurchase('t-acme', { email: 'buyer@together.dev', productId: 'accessory' }, h.deps))
      .toMatchObject({ ok: false, error: { code: 'shipping_required' } });
    expect(h.orders).toHaveLength(0);
  });
});

describe('simulated international delivery', () => {
  const manualHarness = (shipsTo?: readonly string[]) => {
    const shipped: Product = { ...product('accessory', 't-acme', true), type: 'physical', deliveryMethod: 'shipping', priceCents: 4900, vatRate: 23 };
    const h = harness({ products: [shipped] });
    h.deps.tenants = {
      findById: async () => null, findBySlug: async () => null, findSole: async () => null,
      findSettings: async () => tenantSettingsSchema.parse({ name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null, shippingRates: [
        { id: 'manual', label: 'Courier', amountCents: 1999, carrier: 'other', pickupPoint: 'none', active: true, ...(shipsTo === undefined ? {} : { shipsTo }) },
      ] }),
      changeSettings: async () => null, createTenantWithOwnerGrant: async () => { throw new Error('Unused'); }, hasAny: async () => true,
    };
    h.deps.paymentTransaction = { run: async (operation) => operation({ members: h.deps.members, orders: h.deps.orders, grants: h.deps.grants, emailOutbox: { enqueue: async (message) => ok({ id: message.id }) } }) };
    return { h, shipped };
  };
  const input = { email: 'buyer@example.test', productId: 'accessory', shipping: { rateId: 'manual' } };

  it('stores a neutral foreign address for a manual option that excludes Poland', async () => {
    const { h } = manualHarness(['GB']);
    expect(await simulatePurchase('t-acme', input, h.deps)).toMatchObject({ ok: true });
    expect(h.orders).toHaveLength(1);
    expect(h.orders[0]).toMatchObject({
      fulfilmentStatus: 'to_pack',
      shipping: { rateId: 'manual', carrier: 'other', address: { country: 'GB', line1: 'Sample Road 1', city: 'Sample City', postalCode: '10000' }, phone: '+442079460000' },
    });
  });

  it('keeps the Polish simulated address for a Poland-only option and for one that includes Poland', async () => {
    for (const shipsTo of [undefined, ['DE', 'PL']]) {
      const { h } = manualHarness(shipsTo);
      expect(await simulatePurchase('t-acme', input, h.deps)).toMatchObject({ ok: true });
      expect(h.orders[0]).toMatchObject({ shipping: { address: { country: 'PL', city: 'Warsaw', postalCode: '00-001' }, phone: '+48500000000' } });
    }
  });

  it('creates no order when the destinations allow no simulated country', async () => {
    const { h, shipped } = manualHarness(['GB']);
    const result = await simulateValidatedPurchase('t-acme', input, { product: shipped, price: null,
      shipping: { rateId: 'manual', label: 'Courier', amountCents: 1999, vatRatePercent: 23, carrier: 'other', pickupPoint: null, allowedCountries: [] },
    }, h.deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.orders).toEqual([]);
  });
});

