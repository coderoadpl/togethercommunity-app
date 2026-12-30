import type { CheckoutPersonalizationRequest, CheckoutSessionInput, CheckoutSnapshot, CouponCheckoutSession, StripeMode } from '#core/domain/index.js';
import { describe, expect, it, vi } from 'vitest';

import {
  CHECKOUT_MODE_CHANGED_MESSAGE,
  COUPON_CODE_MAX_LENGTH,
  err,
  integrationUnavailable,
  notFound,
  ok,
  validation,
  type Coupon,
  type Order,
  type Product,
  type ProductPrice,
  type Tenant,
  type TenantSecret,
} from '#core/domain/index.js';
import type { CheckoutDeps, PaymentProvider, PaymentSourceReader } from '#core/server/index.js';

import { createStockRepositoryFake } from '../testing/stock-fake.js';
import { createCheckoutInlineAttemptFake } from '../testing/checkout-inline-attempt-fake.js';
import { workspaceOnlyPaymentSource } from '../testing/payment-source-fake.js';

const tenant: Tenant = {
  id: 'tenant-a',
  slug: 'alpha',
  name: 'Alpha',
  status: 'active',
  plan: 'hosted',
  contentVersion: 1,
};

const product: Product = {
  id: 'product-1',
  tenantId: 'tenant-a',
  type: 'course',
  slug: 'course-one',
  title: 'Course One',
  description: 'Learn.',
  coverUrl: null,
  priceCents: 4900,
  currency: 'PLN',
  visibility: 'listed',
  salesChannel: 'any',
  deliveryMethod: 'pickup',
  published: true,
  accessItems: [],
  legacyId: null,
  createdAt: '2026-07-14T10:00:00.000Z',
};

const secret = (key: TenantSecret['key']): TenantSecret => ({
  id: key,
  tenantId: 'tenant-a',
  key,
  ciphertext: 'ciphertext',
  iv: 'iv',
  authTag: 'tag',
  maskedPreview: '••••test',
  updatedAt: '2026-07-14T10:00:00.000Z',
});

const freeCoupon: Coupon = {
  id: 'coupon-free',
  tenantId: 'tenant-a',
  code: 'FREE',
  kind: 'percent',
  value: 100,
  scope: { kind: 'all' },
  appliesTo: 'both',
  recurringDuration: 'first_invoice',
  startsAt: null,
  endsAt: null,
  maxRedemptions: null,
  maxRedemptionsPerMember: null,
  status: 'active',
  partnerLabel: null,
  stripeCouponId: null,
  stripePromotionCodeId: null,
  createdAt: '2026-07-01T00:00:00.000Z',
};

const recurringPrice: ProductPrice = {
  id: 'price-recurring',
  tenantId: 'tenant-a',
  productId: product.id,
  kind: 'recurring',
  interval: 'month',
  amountCents: 4900,
  currency: 'PLN',
  active: true,
  createdAt: '2026-07-01T00:00:00.000Z',
};

const oneTimePrice: ProductPrice = { ...recurringPrice, id: 'price-one-time', kind: 'one_time', interval: null };

const checkoutDeps = (): CheckoutDeps => ({
  paymentSource: workspaceOnlyPaymentSource,
  products: {
    listByTenant: async () => [],
    listPublishedByTenant: async () => [],
    findById: async () => product,
    create: async () => 'created',
    updateAccessItems: async () => null,
    setPublished: async () => undefined,
    bumpContentVersion: async () => undefined,
  },
  prices: {
    listByProduct: async () => [],
    listActiveByProducts: async () => [oneTimePrice],
    findById: async () => null,
    create: async () => undefined,
    setActive: async () => null,
  },
  tenantSecrets: {
    listByTenant: async () => [],
    findByKey: async (_tenantId, key) => secret(key),
    upsert: async (_tenantId, value) => value,
    upsertMany: async (_tenantId, secrets) => [...secrets],
    delete: async () => false,
  },
  payment: {
    test: async () => ok({ code: 'payment.available', message: 'Payment is available.' }),
    createCheckoutSession: async () =>
      ok({ url: 'https://checkout.stripe.test/default', sessionId: 'default' }),
    expireCheckoutSession: async () => ok({ expired: true }),
    cancelSubscription: async () => ok({ canceled: true, alreadySettled: false }),
    verifyWebhookEvent: async () =>
      ok({ id: 'evt-1', type: 'ignored', objectId: null, checkoutSession: null }),
  },
});

describe('createCheckoutSession', () => {
  it('rejects an unpublished product', async () => {
    const base = checkoutDeps();
    const result = await (await import('./checkout.js')).createCheckoutSession(
      tenant,
      'https://alpha.example.com',
      { productId: product.id },
      {
        ...base,
        products: { ...base.products, findById: async () => ({ ...product, published: false }) },
      },
    );
    expect(result).toEqual({
      ok: false,
      error: {
        code: 'not_found',
        message: `No published product "${product.id}" in this tenant`,
      },
    });
  });

  it.each([
    ['missing', null],
    ['belonging to another product', { ...recurringPrice, productId: 'product-2' }],
    ['inactive', { ...recurringPrice, active: false }],
  ] as const)('rejects a %s price', async (_case, foundPrice) => {
    const base = checkoutDeps();
    const result = await (await import('./checkout.js')).createCheckoutSession(
      tenant,
      'https://alpha.example.com',
      { productId: product.id, priceId: recurringPrice.id },
      {
        ...base,
        prices: {
          ...base.prices,
          findById: async () => foundPrice,
        },
      },
    );
    expect(result).toEqual({
      ok: false,
      error: {
        code: 'not_found',
        message: `No active price "${recurringPrice.id}" for this product`,
      },
    });
  });

  it.each([
    ['without a selected price', undefined, null],
    ['on a one-time price', 'price-one-time', { ...recurringPrice, id: 'price-one-time', kind: 'one_time', interval: null }],
  ] as const)('rejects a membership checkout %s', async (_case, priceId, foundPrice) => {
    const base = checkoutDeps();
    const result = await (await import('./checkout.js')).createCheckoutSession(
      tenant,
      'https://alpha.example.com',
      { productId: product.id, ...(priceId === undefined ? {} : { priceId }) },
      {
        ...base,
        products: { ...base.products, findById: async () => ({ ...product, type: 'membership' as const }) },
        prices: { ...base.prices, findById: async () => foundPrice },
      },
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'validation', message: 'Membership products require a recurring price' },
    });
  });

  it('rejects checkout when tenant Stripe secrets are missing', async () => {
    const base = checkoutDeps();
    const result = await (await import('./checkout.js')).createCheckoutSession(
      tenant,
      'https://alpha.example.com',
      { productId: product.id },
      {
        ...base,
        tenantSecrets: { ...base.tenantSecrets, findByKey: async () => null },
      },
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('propagates provider failure with its error code', async () => {
    const base = checkoutDeps();
    const result = await (await import('./checkout.js')).createCheckoutSession(
      tenant,
      'https://alpha.example.com',
      { productId: product.id },
      {
        ...base,
        payment: {
          ...base.payment,
          createCheckoutSession: async () => err(integrationUnavailable('Stripe unavailable')),
        },
      },
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
  });

  it('returns a free fulfillment handoff without creating a provider session', async () => {
    let providerSessions = 0;
    const base = checkoutDeps();
    const result = await (await import('./checkout.js')).createCheckoutSession(
      tenant,
      'https://alpha.example.com',
      { productId: product.id, email: 'buyer@example.com', couponCode: 'FREE' },
      {
        ...base,
        payment: {
          ...base.payment,
          ensureCouponPromotion: async () =>
            ok({ stripeCouponId: 'stripe-coupon', stripePromotionCodeId: 'promotion-free' }),
          createCheckoutSession: async () => {
            providerSessions += 1;
            return ok({ url: 'https://unused.test', sessionId: 'unused' });
          },
        },
        coupons: {
          findByCode: async () => freeCoupon,
          findById: async () => freeCoupon,
          cacheStripeIds: async () => freeCoupon,
        },
        couponRedemptions: {
          counts: async () => ({ total: 0, member: 0 }),
          createOrderAndClaim: async () => true,
        },
        couponCheckoutSessions: {
          create: async () => undefined,
          attachProviderSession: async () => undefined,
          findById: async () => null,
        },
        priceHistory: { lowestSince: async () => product.priceCents },
        ids: { nextId: () => 'coupon-session-free' },
        clock: { nowIso: () => '2026-07-27T00:00:00.000Z' },
      },
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        free: true,
        couponCheckoutSessionId: 'coupon-session-free',
        coupon: { finalCents: 0, discountCents: 4900 },
      },
    });
    expect(providerSessions).toBe(0);
  });

  it('uses the provider for a fully discounted recurring checkout', async () => {
    const base = checkoutDeps();
    let providerSessions = 0;
    const result = await (await import('./checkout.js')).createCheckoutSession(
      tenant,
      'https://alpha.example.com',
      {
        productId: product.id,
        priceId: recurringPrice.id,
        email: 'buyer@example.com',
        couponCode: 'FREE',
      },
      {
        ...base,
        prices: {
          ...base.prices,
          findById: async () => recurringPrice,
        },
        payment: {
          ...base.payment,
          ensureCouponPromotion: async () =>
            ok({ stripeCouponId: 'stripe-coupon', stripePromotionCodeId: 'promotion-free' }),
          createCheckoutSession: async (input) => {
            providerSessions += 1;
            expect(input.recurringInterval).toBe('month');
            return ok({ url: 'https://checkout.stripe.test/subscription', sessionId: 'cs-sub' });
          },
        },
        coupons: {
          findByCode: async () => freeCoupon,
          findById: async () => freeCoupon,
          cacheStripeIds: async () => freeCoupon,
        },
        couponRedemptions: {
          counts: async () => ({ total: 0, member: 0 }),
          createOrderAndClaim: async () => true,
        },
        couponCheckoutSessions: {
          create: async () => undefined,
          attachProviderSession: async () => undefined,
          findById: async () => null,
        },
        priceHistory: { lowestSince: async () => recurringPrice.amountCents },
        ids: { nextId: () => 'coupon-session-subscription' },
        clock: { nowIso: () => '2026-07-27T00:00:00.000Z' },
      },
    );

    expect(result).toMatchObject({
      ok: true,
      value: { free: false, url: 'https://checkout.stripe.test/subscription' },
    });
    expect(providerSessions).toBe(1);
  });

  it('hands the provider a discount for every invoice when a subscription checkout uses a forever coupon', async () => {
    const base = checkoutDeps();
    const foreverCoupon: Coupon = { ...freeCoupon, id: 'coupon-forever', code: 'ALWAYS', value: 50, appliesTo: 'recurring', recurringDuration: 'forever' };
    const promotions: Parameters<NonNullable<PaymentProvider['ensureCouponPromotion']>>[0][] = [];
    const sessions: Parameters<PaymentProvider['createCheckoutSession']>[0][] = [];
    const result = await (await import('./checkout.js')).createCheckoutSession(
      tenant,
      'https://alpha.example.com',
      { productId: product.id, priceId: recurringPrice.id, email: 'buyer@example.com', couponCode: 'ALWAYS' },
      {
        ...base,
        prices: { ...base.prices, findById: async () => recurringPrice },
        payment: {
          ...base.payment,
          ensureCouponPromotion: async (input) => {
            promotions.push(input);
            return ok({ stripeCouponId: 'stripe-coupon', stripePromotionCodeId: 'promotion-always' });
          },
          createCheckoutSession: async (input) => {
            sessions.push(input);
            return ok({ url: 'https://checkout.stripe.test/subscription', sessionId: 'cs-sub' });
          },
        },
        coupons: {
          findByCode: async () => foreverCoupon,
          findById: async () => foreverCoupon,
          cacheStripeIds: async () => foreverCoupon,
        },
        couponRedemptions: {
          counts: async () => ({ total: 0, member: 0 }),
          createOrderAndClaim: async () => true,
        },
        couponCheckoutSessions: {
          create: async () => undefined,
          attachProviderSession: async () => undefined,
          findById: async () => null,
        },
        priceHistory: { lowestSince: async () => recurringPrice.amountCents },
        ids: { nextId: () => 'coupon-session-forever' },
        clock: { nowIso: () => '2026-07-27T00:00:00.000Z' },
      },
    );

    expect(result).toMatchObject({ ok: true, value: { free: false } });
    expect(promotions).toEqual([expect.objectContaining({ couponId: 'coupon-forever', recurringDuration: 'forever' })]);
    expect(sessions).toEqual([expect.objectContaining({ recurringInterval: 'month', promotionCodeId: 'promotion-always' })]);
  });

  it('roundtrips product, email, language, metadata inputs and tenant-host return URLs', async () => {
    const calls: Parameters<PaymentProvider['createCheckoutSession']>[0][] = [];
    const deps: CheckoutDeps = {
      paymentSource: workspaceOnlyPaymentSource,
      products: {
        listByTenant: async () => [],
        listPublishedByTenant: async () => [],
        findById: async (tenantId) => (tenantId === 'tenant-a' ? product : null),
        create: async () => 'created',
        updateAccessItems: async () => null,
        setPublished: async () => undefined,
        bumpContentVersion: async () => undefined,
      },
      prices: {
        listByProduct: async () => [],
        listActiveByProducts: async () => [oneTimePrice],
        findById: async () => null,
        create: async () => undefined,
        setActive: async () => null,
      },
      tenantSecrets: {
        listByTenant: async () => [],
        findByKey: async (tenantId, key) => (tenantId === 'tenant-a' ? secret(key) : null),
        upsert: async (_tenantId, value) => value,
        upsertMany: async (_tenantId, secrets) => [...secrets],
        delete: async () => false,
      },
      payment: {
        test: async () => ok({ code: 'payment.available', message: 'Payment is available.' }),
        createCheckoutSession: async (input) => {
          calls.push(input);
          return ok({ url: 'https://checkout.stripe.test/cs_1', sessionId: 'cs_1' });
        },
        expireCheckoutSession: async () => ok({ expired: true }),
        cancelSubscription: async () => ok({ canceled: true, alreadySettled: false }),
        verifyWebhookEvent: async () =>
          ok({ id: 'evt_1', type: 'ignored', objectId: null, checkoutSession: null }),
      },
    };
    const checkout = await import('./checkout.js');
    const result = await checkout.createCheckoutSession(
      tenant,
      'https://alpha.example.com',
      { productId: 'product-1', email: 'buyer@example.com', language: 'pl' },
      deps,
    );

    expect(result).toEqual({
      ok: true,
      value: { url: 'https://checkout.stripe.test/cs_1', free: false },
    });
    expect(calls).toEqual([
      {
        tenantId: 'tenant-a',
        mode: 'live',
        productId: 'product-1',
        productName: 'Course One',
        priceCents: 4900,
        priceId: oneTimePrice.id,
        currency: 'PLN',
        successUrl:
          'https://alpha.example.com/checkout/product-1?status=success&purchase_kind=one_time&session_id={CHECKOUT_SESSION_ID}',
        cancelUrl: 'https://alpha.example.com/checkout/product-1?status=cancelled',
        customerEmail: 'buyer@example.com',
        language: 'pl',
      },
    ]);
  });

  it('marks a recurring-price return as a subscription success', async () => {
    const calls: Parameters<PaymentProvider['createCheckoutSession']>[0][] = [];
    const deps: CheckoutDeps = {
      paymentSource: workspaceOnlyPaymentSource,
      products: {
        listByTenant: async () => [],
        listPublishedByTenant: async () => [],
        findById: async () => product,
        create: async () => 'created',
        updateAccessItems: async () => null,
        setPublished: async () => undefined,
        bumpContentVersion: async () => undefined,
      },
      prices: {
        listByProduct: async () => [],
        listActiveByProducts: async () => [],
        findById: async () => ({
          id: 'price-monthly',
          tenantId: 'tenant-a',
          productId: product.id,
          kind: 'recurring',
          interval: 'month',
          amountCents: 3900,
          currency: 'PLN',
          active: true,
          createdAt: '2026-07-18T10:00:00.000Z',
        }),
        create: async () => undefined,
        setActive: async () => null,
      },
      tenantSecrets: {
        listByTenant: async () => [],
        findByKey: async (_tenantId, key) => secret(key),
        upsert: async (_tenantId, value) => value,
        upsertMany: async (_tenantId, secrets) => [...secrets],
        delete: async () => false,
      },
      payment: {
        test: async () => ok({ code: 'payment.available', message: 'Payment is available.' }),
        createCheckoutSession: async (input) => {
          calls.push(input);
          return ok({ url: 'https://checkout.stripe.test/cs_sub', sessionId: 'cs_sub' });
        },
        expireCheckoutSession: async () => ok({ expired: true }),
        cancelSubscription: async () => ok({ canceled: true, alreadySettled: false }),
        verifyWebhookEvent: async () =>
          ok({ id: 'evt_1', type: 'ignored', objectId: null, checkoutSession: null }),
      },
    };
    const checkout = await import('./checkout.js');
    const result = await checkout.createCheckoutSession(
      tenant,
      'https://alpha.example.com',
      { productId: product.id, priceId: 'price-monthly' },
      deps,
    );

    expect(result.ok).toBe(true);
    expect(calls[0]).toMatchObject({
      priceId: 'price-monthly',
      recurringInterval: 'month',
      successUrl:
        'https://alpha.example.com/checkout/product-1?status=success&purchase_kind=subscription&session_id={CHECKOUT_SESSION_ID}',
    });
  });
});


it.each([false, true])('starts an unlisted zero-price checkout without Stripe (explicit price: %s)', async (explicitPrice) => {
  const base = checkoutDeps();
  const createSession = vi.fn(base.payment.createCheckoutSession);
  const freeProduct: Product = { ...product, priceCents: explicitPrice ? 4900 : 0, visibility: 'unlisted' };
  const price: ProductPrice = { ...recurringPrice, kind: 'one_time', interval: null, amountCents: 0 };
  const result = await (await import('./checkout.js')).createCheckoutSession(
    tenant, 'https://alpha.example.com',
    { productId: product.id, email: 'guest@example.com', ...(explicitPrice ? { priceId: price.id } : {}) },
    {
      ...base,
      products: { ...base.products, findById: async () => freeProduct },
      prices: { ...base.prices, listActiveByProducts: async () => [price], findById: async () => price },
      tenantSecrets: { ...base.tenantSecrets, findByKey: async () => null },
      payment: { ...base.payment, createCheckoutSession: createSession },
    },
  );
  expect(result).toEqual({ ok: true, value: {
    free: true, url: `https://alpha.example.com/checkout/${product.id}?status=success&purchase_kind=one_time`,
  } });
  expect(createSession).not.toHaveBeenCalled();
});

it('requires an email for a free checkout', async () => {
  const base = checkoutDeps();
  const result = await (await import('./checkout.js')).createCheckoutSession(
    tenant, 'https://alpha.example.com', { productId: product.id },
    { ...base, products: { ...base.products, findById: async () => ({ ...product, priceCents: 0 }) },
      prices: { ...base.prices, listActiveByProducts: async () => [{ ...oneTimePrice, amountCents: 0 }] } },
  );
  expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
});


it('allows direct paid checkout for an unlisted product', async () => {
  const base = checkoutDeps();
  const createSession = vi.fn(base.payment.createCheckoutSession);
  const result = await (await import('./checkout.js')).createCheckoutSession(
    tenant, 'https://alpha.example.com', { productId: product.id, email: 'guest@example.com' },
    { ...base,
      products: { ...base.products, findById: async () => ({ ...product, visibility: 'unlisted' }) },
      payment: { ...base.payment, createCheckoutSession: createSession },
    },
  );
  expect(result).toMatchObject({ ok: true, value: { free: false } });
  expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ productId: product.id, priceCents: product.priceCents }));
});

it('records the sandbox session as a pending test order before returning its URL', async () => {
  const base = checkoutDeps();
  const recorded: Order[] = [];
  const create = vi.fn(base.payment.createCheckoutSession);
  const { startCheckoutSession } = await import('./checkout.js');
  const result = await startCheckoutSession(tenant, 'https://alpha.example.com',
    { productId: product.id, invoiceRequested: false, email: 'staff@example.test', attribution: { utmSource: 'meta', fbclid: 'X' } }, { product, price: oneTimePrice }, {
      ...base, payment: { ...base.payment, createCheckoutSession: create },
      ids: { nextId: () => 'order-test' }, clock: { nowIso: () => '2026-09-12T12:00:00.000Z' },
      orders: { create: async (_tenantId, order) => { recorded.push(order); }, completeTestCheckout: async () => null,
        list: async () => ({ orders: [], total: 0 }), revenueSince: async () => [], countSince: async () => 0, listPaidWithoutGrant: async () => [] },
    }, undefined, { mode: 'test', memberId: 'staff-member' });
  expect(result).toMatchObject({ ok: true });
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ mode: 'test', customerEmail: 'staff@example.test',
    successUrl: expect.stringContaining('test_purchase=1') }));
  expect(recorded).toMatchObject([{ invoiceRequested: false, attribution: { utmSource: 'meta', fbclid: 'X', capturedAt: '2026-09-12T12:00:00.000Z' }, mode: 'test', status: 'pending', memberId: 'staff-member', providerObjectIds: { checkoutSession: 'default' } }]);
});

it('rejects billing data when the invoice choice is explicitly no', async () => {
  const { startCheckoutSession } = await import('./checkout.js');
  const result = await startCheckoutSession(tenant, 'https://alpha.example.com', { productId: product.id, invoiceRequested: false,
    billing: { nip: null, companyName: 'Jane Example', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' },
  }, { product, price: null }, checkoutDeps());
  expect(result).toMatchObject({ ok: false, error: { code: 'validation', message: 'billing requires invoiceRequested to be true or omitted' } });
});

const bundleCheckout = () => {
  const base = checkoutDeps();
  const products: Product[] = [
    { ...product, vatRate: 23 },
    { ...product, id: 'physical-1', title: 'Printed item', type: 'physical', priceCents: 2100, vatRate: 5 },
  ];
  const link = {
    id: 'link-1', tenantId: tenant.id, slug: 'collection', title: 'Collection', heading: 'Collection',
    description: '', productIds: products.map((item) => item.id), active: true, listed: false,
    validFrom: null, validTo: null, variantGroup: null, variantLabel: null, coverUrl: null, createdAt: product.createdAt, updatedAt: product.createdAt, revision: 1,
  };
  const snapshots: CheckoutSnapshot[] = [];
  const calls: Parameters<PaymentProvider['createCheckoutSession']>[0][] = [];
  const deps: CheckoutDeps = {
    ...base,
    ids: { nextId: () => 'snapshot-1' }, clock: { nowIso: () => '2026-10-08T12:00:00.000Z' },
    products: { ...base.products, findById: async (_tenantId, id) => products.find((item) => item.id === id) ?? null },
    prices: { ...base.prices, listActiveByProducts: async () => products.map((item) => ({ id: `price-${item.id}`, tenantId: tenant.id, productId: item.id, kind: 'one_time', interval: null, amountCents: item.priceCents, currency: item.currency, active: true, createdAt: item.createdAt })) },
    salesLinks: {
      list: async () => [link], findById: async () => link, findBySlug: async () => link,
      save: async (_tenantId, value) => ok(value), delete: async () => ok(undefined),
    },
    checkoutSnapshots: {
      create: async (_tenantId, snapshot) => { snapshots.push(snapshot); },
      markProviderPending: async (tenantId, id, mode) => {
        const row = snapshots.find((item) => item.tenantId === tenantId && item.id === id);
        if (row !== undefined) row.mode = mode;
      },
      attachProviderSession: async (tenantId, id, providerSessionId) => {
        const snapshot = snapshots.find((item) => item.tenantId === tenantId && item.id === id);
        if (snapshot !== undefined) snapshot.providerSessionId = providerSessionId;
      },
      findById: async () => snapshots[0] ?? null,
      findByProviderSession: async () => null,
    },
    payment: { ...base.payment, createCheckoutSession: async (input) => {
      calls.push(input); return ok({ sessionId: 'bundle-session', url: 'https://checkout.stripe.test/bundle' });
    } },
  };
  return { deps, link, products, calls, snapshots };
};

it.each(['single', 'sales-link', 'direct'] as const)('buys fixed EUR prices through the %s checkout and defaults to PLN', async (path) => {
  const h = await directCheckout();
  const basePrices = await h.deps.prices.listActiveByProducts(tenant.id, h.link.productIds);
  h.deps.prices.listActiveByProducts = async () => [...basePrices, ...basePrices.map((price) => ({
    ...price, id: `${price.id}-eur`, currency: 'EUR', amountCents: 1500,
  }))];
  const { createCheckoutSession } = await import('./checkout.js');
  const { createDirectSalesLinkCheckout } = await import('./direct-sales-link-checkout.js');
  const start = (currency?: 'EUR') => path === 'direct'
    ? createDirectSalesLinkCheckout(tenant, 'https://workspace.example.com', {
      slug: h.link.slug, ...(currency === undefined ? {} : { currency }),
      termsAcceptanceMessage: () => 'I accept the terms.', couponDisclosureMessage: () => '',
    }, h.deps)
    : createCheckoutSession(tenant, 'https://workspace.example.com', {
      productId: product.id, ...(path === 'sales-link' ? { salesLinkId: h.link.id } : {}),
      ...(currency === undefined ? {} : { currency }),
    }, h.deps);
  expect(await start('EUR')).toMatchObject({ ok: true });
  expect(h.calls[0]).toMatchObject({ currency: 'EUR', priceCents: path === 'single' ? 1500 : 3000 });
  expect(h.snapshots[0]).toMatchObject({ currency: 'EUR' });
  expect(h.calls[0]?.successUrl).toContain('&currency=EUR');
  expect(h.calls[0]?.cancelUrl).toContain('&currency=EUR');
  expect(await start()).toMatchObject({ ok: true });
  expect(h.calls[1]).toMatchObject({ currency: 'PLN', priceCents: path === 'single' ? 4900 : 7000 });
});

it('keeps the sales-link currency when a selected variant has a different base currency', async () => {
  const h = await directCheckout();
  const base = h.products[0];
  if (base === undefined) throw new Error('Missing product fixture');
  base.variantGroup = 'edition';
  const variant = { ...base, id: 'alternate', slug: 'alternate', currency: 'EUR', variantLabel: 'Alternate' };
  h.products.push(variant);
  h.link.productIds = [base.id];
  const prices = await h.deps.prices.listActiveByProducts(tenant.id, [base.id, variant.id]);
  const variantPrice = prices.find((price) => price.productId === variant.id);
  const basePrice = prices.find((price) => price.productId === base.id);
  if (variantPrice === undefined || basePrice === undefined) throw new Error('Missing variant price fixture');
  prices.push({ ...variantPrice, id: 'alternate-pln', currency: 'PLN', amountCents: 3200 }, { ...basePrice, id: 'base-eur', currency: 'EUR', amountCents: 900 });
  h.deps.prices.listActiveByProducts = async () => prices;
  const { getPublicSalesLink } = await import('./sales-links.js');
  const { validateCheckoutSelection, createCheckoutSession } = await import('./checkout.js');
  const { validateSelectionCoupon } = await import('./checkout-coupon.js');
  const selections = [{ productId: base.id, variantProductId: variant.id }];
  if (h.deps.salesLinks === undefined || h.deps.tenants === undefined || h.deps.clock === undefined || h.deps.ids === undefined) throw new Error('Missing checkout dependencies');
  const offer = await getPublicSalesLink(tenant.id, h.link.slug, {
    salesLinks: h.deps.salesLinks, products: { findByIds: async (_, ids) => h.products.filter((item) => ids.includes(item.id)), listPublishedByTenant: async () => h.products },
    prices: h.deps.prices, tenants: h.deps.tenants, clock: h.deps.clock, ids: h.deps.ids,
  }, selections);
  expect(offer).toMatchObject({ ok: true, value: { currency: 'PLN', totalCents: 3200 } });
  const input = { productId: base.id, salesLinkSlug: h.link.slug, variantSelections: selections };
  const selection = await validateCheckoutSelection(tenant.id, input, h.deps, { shipping: 'ignore' });
  expect(selection).toMatchObject({ ok: true, value: { productPrices: [{ currency: 'PLN', amountCents: 3200 }] } });
  if (!selection.ok) throw new Error(selection.error.message);
  h.deps.coupons = { findByCode: async () => ({ ...freeCoupon, value: 10 }), findById: async () => freeCoupon, cacheStripeIds: async () => freeCoupon };
  h.deps.couponRedemptions = { counts: async () => ({ total: 0, member: 0 }), createOrderAndClaim: async () => true };
  h.deps.priceHistory = { lowestSince: async (_, input) => input.currentAmountCents };
  const coupon = await validateSelectionCoupon(tenant.id, { code: 'SAVE', email: 'buyer@example.test', amountCents: 3200, currency: 'PLN' }, selection.value, h.deps);
  expect(coupon).toMatchObject({ ok: true, value: { breakdown: { currency: 'PLN', originalCents: 3200 } } });
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', input, h.deps)).toMatchObject({ ok: true });
  expect(h.snapshots[0]).toMatchObject({ currency: 'PLN', lines: [{ grossCents: 3200 }] });
  expect(h.calls[0]).toMatchObject({ currency: 'PLN', priceCents: 3200 });
  if (!offer.ok) throw new Error(offer.error.message);
  for (const currency of offer.value.currencies) {
    const fetched = await getPublicSalesLink(tenant.id, h.link.slug, {
      salesLinks: h.deps.salesLinks, products: { findByIds: async (_, ids) => h.products.filter((item) => ids.includes(item.id)), listPublishedByTenant: async () => h.products },
      prices: h.deps.prices, tenants: h.deps.tenants, clock: h.deps.clock, ids: h.deps.ids,
    }, selections, currency);
    expect(fetched.ok).toBe(true);
    expect(await createCheckoutSession(tenant, 'https://workspace.example.com', { ...input, currency }, h.deps)).toMatchObject({ ok: true });
    expect(h.calls.at(-1)).toMatchObject({ currency, priceCents: fetched.ok ? fetched.value.totalCents : -1 });
  }
});

it('rejects a single explicit price in a different requested currency', async () => {
  const deps = checkoutDeps();
  deps.prices.findById = async () => ({ ...recurringPrice, kind: 'one_time', interval: null });
  const { createCheckoutSession } = await import('./checkout.js');
  expect(await createCheckoutSession(tenant, 'https://alpha.example.com', {
    productId: product.id, priceId: recurringPrice.id, currency: 'EUR',
  }, deps)).toEqual(err(validation(`Price "${recurringPrice.id}" uses PLN, but EUR was requested`)));
});

it('requires a selection when configured prices are ambiguous', async () => {
  const h = await directCheckout();
  const basePrices = await h.deps.prices.listActiveByProducts(tenant.id, [product.id]);
  h.deps.prices.listActiveByProducts = async () => basePrices.flatMap((price) => [
    { ...price, id: `${price.id}-a`, amountCents: 3000 },
    { ...price, id: `${price.id}-b`, amountCents: 3500 },
    { ...price, id: `${price.id}-eur`, currency: 'EUR', amountCents: 1500 },
  ]);
  const { createCheckoutSession } = await import('./checkout.js');
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id }, h.deps))
    .toMatchObject({ ok: false, error: { code: 'validation' } });
  expect(h.calls).toHaveLength(0);
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, currency: 'EUR' }, h.deps)).toMatchObject({ ok: true });
  expect(h.calls[0]).toMatchObject({ currency: 'EUR', priceCents: 1500 });
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, currency: 'PLN' }, h.deps))
    .toEqual(err(validation('Product requires an active price; send priceId, or currency for an unambiguous one-time price')));
});

it('creates one checkout with ordered product lines and freezes their VAT amounts', async () => {
  const h = bundleCheckout();
  const { createCheckoutSession } = await import('./checkout.js');
  const result = await createCheckoutSession(tenant, 'https://workspace.example.com', {
    productId: product.id, salesLinkId: h.link.id,
  }, h.deps);
  expect(result.ok).toBe(true);
  expect(h.calls).toHaveLength(1);
  expect(h.calls[0]?.successUrl).toContain('/offer/collection?status=success');
  expect(h.calls[0]).toMatchObject({ salesLinkId: h.link.id, checkoutSnapshotId: 'snapshot-1', priceCents: 7000,
    lines: [{ productId: product.id, grossCents: 4900 }, { productId: 'physical-1', name: 'Printed item', grossCents: 2100 }] });
  expect(h.snapshots[0]?.lines).toEqual([
    { productId: product.id, priceId: `price-${product.id}`, name: product.title, productType: 'course', grossCents: 4900, netCents: 3984, vatCents: 916, vatRate: 23, vatExemptionBasis: null, vatExemptionBasisKind: null, issuedCount: null },
    { productId: 'physical-1', priceId: 'price-physical-1', name: 'Printed item', productType: 'physical', grossCents: 2100, netCents: 2000, vatCents: 100, vatRate: 5, vatExemptionBasis: null, vatExemptionBasisKind: null, issuedCount: 0 },
  ]);
});

it.each([
  { reason: 'inactive', change: { active: false } },
  { reason: 'not yet valid', change: { validFrom: '2026-10-09T00:00:00.000Z' } },
  { reason: 'expired', change: { validTo: '2026-10-01T00:00:00.000Z' } },
  { reason: 'missing', change: null },
])('rejects a $reason sales link', async ({ change }) => {
  const h = bundleCheckout();
  if (h.deps.salesLinks === undefined) throw new Error('Missing sales-link fixture');
  h.deps.salesLinks.findById = async () => change === null ? null : { ...h.link, ...change };
  const { createCheckoutSession } = await import('./checkout.js');
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, salesLinkId: h.link.id }, h.deps))
    .toEqual(err(notFound('Sales link not found')));
  expect(h.calls).toHaveLength(0);
});

it('rejects a sales link when the clock is unavailable', async () => {
  const h = bundleCheckout();
  const { createCheckoutSession } = await import('./checkout.js');
  delete h.deps.clock;
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, salesLinkId: h.link.id }, h.deps))
    .toEqual(err(notFound('Sales link not found')));
  expect(h.calls).toHaveLength(0);
});

it.each([
  { reason: 'unpublished', change: { published: false }, error: notFound('Sales link not found') },
  { reason: 'missing', change: null, error: notFound('Sales link not found') },
  { reason: 'a membership', change: { type: 'membership' as const }, error: validation('Subscriptions cannot be included in a sales link') },
])('rejects a sales link when a linked product is $reason', async ({ change, error }) => {
  const h = bundleCheckout();
  const findProduct = h.deps.products.findById;
  h.deps.products.findById = async (tenantId, id) => {
    const found = await findProduct(tenantId, id);
    return id !== 'physical-1' || found === null ? found : change === null ? null : { ...found, ...change };
  };
  const { createCheckoutSession } = await import('./checkout.js');
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, salesLinkId: h.link.id }, h.deps)).toEqual(err(error));
  expect(h.calls).toHaveLength(0);
});

it('rejects a sales link whose first product does not match the request', async () => {
  const h = bundleCheckout();
  const { createCheckoutSession } = await import('./checkout.js');
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: 'physical-1', salesLinkId: h.link.id }, h.deps))
    .toEqual(err(validation('Invalid sales link selection')));
  expect(h.calls).toHaveLength(0);
});

it.each(['no active one-time price', 'two active one-time prices'])('rejects a linked product with %s', async (reason) => {
  const h = bundleCheckout();
  const listPrices = h.deps.prices.listActiveByProducts;
  h.deps.prices.listActiveByProducts = async (tenantId, ids) => {
    const prices = await listPrices(tenantId, ids);
    const primary = prices.find((price) => price.productId === product.id);
    if (primary === undefined) throw new Error('Missing price fixture');
    return reason === 'no active one-time price'
      ? prices.filter((price) => price.productId !== product.id)
      : [...prices, { ...primary, id: 'second-active-price' }];
  };
  const { createCheckoutSession } = await import('./checkout.js');
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, salesLinkId: h.link.id }, h.deps))
    .toEqual(err(validation('Every sales-link product requires exactly one active one-time price')));
  expect(h.calls).toHaveLength(0);
});

it('rejects a sales link with one-time prices in different currencies', async () => {
  const h = bundleCheckout();
  const listPrices = h.deps.prices.listActiveByProducts;
  h.deps.prices.listActiveByProducts = async (tenantId, ids) => (await listPrices(tenantId, ids))
    .map((price) => price.productId === 'physical-1' ? { ...price, currency: 'EUR' } : price);
  const { createCheckoutSession } = await import('./checkout.js');
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, salesLinkId: h.link.id }, h.deps))
    .toEqual(err(validation('Sales-link products must use the same currency')));
  expect(h.calls).toHaveLength(0);
});

it.each([
  { reason: 'a coupon', product: { ...product }, coupon: { couponCode: 'EXAMPLE' } },
  { reason: 'a zero total', product: { ...product, priceCents: 0 }, coupon: {} },
])('rejects a staff test checkout with $reason', async ({ product: selected, coupon }) => {
  const h = checkoutDeps();
  const startPayment = vi.spyOn(h.payment, 'createCheckoutSession');
  const { startCheckoutSession } = await import('./checkout.js');
  expect(await startCheckoutSession(tenant, 'https://workspace.example.com', { productId: selected.id, ...coupon }, { product: selected, price: null }, h, undefined, { mode: 'test', memberId: 'staff-member' }))
    .toEqual(err(validation('Test checkout requires a paid price without a coupon')));
  expect(startPayment).not.toHaveBeenCalled();
});

it('rejects a recurring price for a physical product before creating a checkout session', async () => {
  const base = checkoutDeps();
  const createCheckout = vi.spyOn(base.payment, 'createCheckoutSession');
  const checkout = await import('./checkout.js');
  const result = await checkout.createCheckoutSession(tenant, 'https://example.test', { productId: product.id, priceId: recurringPrice.id }, {
    ...base,
    products: { ...base.products, findById: async () => ({ ...product, type: 'physical' }) },
    prices: { ...base.prices, findById: async () => recurringPrice },
  });
  expect(result).toMatchObject({ ok: false, error: { code: 'validation', message: 'Physical products require a one-time price' } });
  expect(createCheckout).not.toHaveBeenCalled();
});

it('uses replacement price amounts, currencies and identifiers throughout bundle checkout', async () => {
  const h = bundleCheckout();
  const prices = (await h.deps.prices.listActiveByProducts(tenant.id, h.link.productIds)).map((price, index) => ({ ...price, id: `replacement-${index}`, amountCents: index === 0 ? 5900 : 3100, currency: 'EUR' }));
  h.deps.prices.listActiveByProducts = async () => prices;
  const history = vi.fn(async (_tenantId: string, input: { currentAmountCents: number }) => input.currentAmountCents);
  h.deps.priceHistory = { lowestSince: history };
  h.deps.coupons = { findByCode: async () => freeCoupon, findById: async () => freeCoupon, cacheStripeIds: async () => freeCoupon };
  h.deps.couponRedemptions = { counts: async () => ({ total: 0, member: 0 }), createOrderAndClaim: async () => true };
  h.deps.couponCheckoutSessions = { create: async () => undefined, findById: async () => null, attachProviderSession: async () => undefined };
  const { createCheckoutSession } = await import('./checkout.js');
  const paid = await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, salesLinkSlug: h.link.slug }, h.deps);
  expect(paid.ok).toBe(true);
  expect(h.calls[0]).toMatchObject({ priceCents: 9000, currency: 'EUR', lines: [{ grossCents: 5900 }, { grossCents: 3100 }] });
  expect(h.snapshots[0]).toMatchObject({ currency: 'EUR', lines: [{ priceId: 'replacement-0', grossCents: 5900 }, { priceId: 'replacement-1', grossCents: 3100 }] });
  const discounted = await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, salesLinkId: h.link.id, couponCode: 'FREE', email: 'buyer@example.test' }, h.deps);
  expect(discounted).toMatchObject({ ok: true, value: { coupon: { originalCents: 9000, currency: 'EUR', lowestPriceLast30DaysCents: 9000 } } });
  expect(history).toHaveBeenCalledWith(tenant.id, expect.objectContaining({ productId: product.id, priceId: 'replacement-0', currentAmountCents: 5900 }));
  expect(history).toHaveBeenCalledWith(tenant.id, expect.objectContaining({ productId: 'physical-1', priceId: 'replacement-1', currentAmountCents: 3100 }));
});

it.each(['missing', 'ambiguous', 'imported', 'inactive', 'currency'])('rejects invalid bundle prices before checkout: %s', async (reason) => {
  const h = bundleCheckout();
  const prices = await h.deps.prices.listActiveByProducts(tenant.id, h.link.productIds);
  const first = prices[0];
  if (first === undefined) throw new Error('Missing price fixture');
  h.deps.prices.listActiveByProducts = async () => reason === 'missing' ? prices.slice(1)
    : reason === 'ambiguous' ? [...prices, { ...first, id: 'another-price' }]
    : prices.map((price) => price.id !== first.id ? price : { ...price, ...(reason === 'imported' ? { imported: true } : reason === 'inactive' ? { active: false } : { currency: 'EUR' }) });
  const { createCheckoutSession } = await import('./checkout.js');
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, salesLinkId: h.link.id }, h.deps)).toMatchObject({ ok: false });
  expect(h.snapshots).toHaveLength(0);
  expect(h.calls).toHaveLength(0);
});

const directCheckout = async (cancelReturnUrl?: string | null) => {
  const h = bundleCheckout();
  if (h.deps.salesLinks !== undefined) {
    h.deps.salesLinks.findBySlug = async () => ({ ...h.link, cancelReturnUrl });
  }
  h.deps.secretCrypto = {
    encrypt: (plaintext) => ({ ciphertext: plaintext, iv: 'iv', authTag: 'tag' }),
    decrypt: (stored) => ok(stored.ciphertext === 'stripe.testRestrictedKey' ? 'rk_test_available' : 'rk_live_available'),
  };
  h.deps.tenantSecrets.findByKey = async (_tenantId, key) => ({ ...secret(key), ciphertext: key });
  const { tenantSettingsSchema } = await import('#core/domain/index.js');
  const settings = tenantSettingsSchema.parse({
    name: 'Workspace', billingPortalUrl: null, bunnyStreamLibraryId: null,
    defaultLanguage: 'en', termsUrl: 'https://workspace.example.com/terms',
    privacyUrl: 'https://workspace.example.com/privacy', accentColor: '#112233',
  });
  h.deps.tenants = {
    findById: async () => tenant, findBySlug: async () => tenant, findSole: async () => tenant,
    findSettings: async () => settings, changeSettings: async () => null,
    createTenantWithOwnerGrant: async () => tenant, hasAny: async () => true,
  };
  const { createDirectSalesLinkCheckout } = await import('./direct-sales-link-checkout.js');
  const deps = { ...h.deps, logger: { warn: vi.fn(), error: vi.fn() } };
  const start = (returnUrl?: string, couponCode?: string) => createDirectSalesLinkCheckout(tenant, 'https://workspace.example.com', {
    slug: h.link.slug,
    ...(couponCode === undefined ? {} : { couponCode }),
    ...(returnUrl === undefined ? {} : { returnUrl }),
    termsAcceptanceMessage: ({ termsUrl, privacyUrl }) => `I accept the [Terms](${termsUrl}) and the [Privacy policy](${privacyUrl}).`,
    couponDisclosureMessage: (breakdown, language) => `${language}: lowest ${breakdown.lowestPriceLast30DaysCents} ${breakdown.currency}`,
  }, deps);
  return { ...h, deps, settings, start };
};

it.each([false, true])('rejects a direct sales link without a first product (link exists: %s)', async (exists) => {
  const h = await directCheckout();
  if (h.deps.salesLinks === undefined) throw new Error('Missing sales-link fixture');
  h.deps.salesLinks.findBySlug = async () => exists ? { ...h.link, productIds: [] } : null;
  expect(await h.start()).toEqual(err(notFound('Sales link not found')));
  expect(h.snapshots).toHaveLength(0);
  expect(h.calls).toHaveLength(0);
});

it('rejects a direct sales link without a configured Stripe account', async () => {
  const h = await directCheckout();
  h.deps.tenantSecrets.findByKey = async () => null;
  expect(await h.start()).toEqual(err(validation('Stripe is not configured for this tenant')));
  expect(h.snapshots).toHaveLength(0);
  expect(h.calls).toHaveLength(0);
});

it('creates an anonymous direct session using tenant language, legal URLs and branding', async () => {
  const h = await directCheckout();
  expect(await h.start()).toEqual(ok({ url: 'https://checkout.stripe.test/bundle' }));
  expect(h.calls).toHaveLength(1);
  expect(h.calls[0]).toMatchObject({
    mode: 'live', language: 'en', checkoutBranding: { displayName: 'Workspace', buttonColor: '#112233' },
    directCheckout: { termsUrl: h.settings.termsUrl, privacyUrl: h.settings.privacyUrl,
      termsAcceptanceMessage: 'I accept the [Terms](https://workspace.example.com/terms) and the [Privacy policy](https://workspace.example.com/privacy).' },
    successUrl: 'https://workspace.example.com/offer/collection?status=success&purchase_kind=one_time&salesLinkId=link-1&session_id={CHECKOUT_SESSION_ID}',
    cancelUrl: 'https://workspace.example.com/offer/collection?status=cancelled&salesLinkId=link-1',
  });
  expect(h.calls[0]).not.toHaveProperty('customerEmail');
  expect(h.calls[0]?.directCheckout).not.toHaveProperty('disclosureMessage');
  expect(h.snapshots[0]).toMatchObject({ mode: 'live', providerSessionId: 'bundle-session', salesLinkId: h.link.id });
});

it.each([
  { configured: 'https://sales.example/offer', requested: 'https://sales.example/offer?section=details#buy', expected: 'https://sales.example/offer?section=details#buy' },
  { configured: 'https://sales.example/offer', requested: undefined, expected: 'https://sales.example/offer' },
  { configured: 'https://sales.example/offer', requested: 'https://untrusted.example/offer', expected: 'https://sales.example/offer' },
  { configured: null, requested: 'https://sales.example/offer', expected: 'https://workspace.example.com/offer/collection?status=cancelled&salesLinkId=link-1' },
])('resolves the direct cancel URL to $expected for requested $requested', async ({ configured, requested, expected }) => {
  const h = await directCheckout(configured);
  expect(await h.start(requested)).toEqual(ok({ url: 'https://checkout.stripe.test/bundle' }));
  expect(h.calls).toHaveLength(1);
  expect(h.calls[0]).toMatchObject({
    cancelUrl: expected,
    successUrl: 'https://workspace.example.com/offer/collection?status=success&purchase_kind=one_time&salesLinkId=link-1&session_id={CHECKOUT_SESSION_ID}',
  });
});

it('keeps the Together checkout cancel URL when the sales link configures an external return address', async () => {
  const h = await directCheckout('https://sales.example/offer');
  if (h.deps.salesLinks === undefined) throw new Error('Missing sales-link fixture');
  h.deps.salesLinks.findById = h.deps.salesLinks.findBySlug;
  const { createCheckoutSession } = await import('./checkout.js');
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', {
    productId: product.id, salesLinkId: h.link.id,
  }, h.deps)).toMatchObject({ ok: true });
  expect(h.calls[0]).toMatchObject({
    cancelUrl: 'https://workspace.example.com/offer/collection?status=cancelled&checkout=together&salesLinkId=link-1',
    successUrl: 'https://workspace.example.com/offer/collection?status=success&purchase_kind=one_time&salesLinkId=link-1&session_id={CHECKOUT_SESSION_ID}',
  });
});

it('uses only live credentials for direct checkout even when a test key exists', async () => {
  const h = await directCheckout();
  const findKey = vi.spyOn(h.deps.tenantSecrets, 'findByKey');
  expect(await h.start()).toMatchObject({ ok: true });
  expect(h.calls[0]).toMatchObject({ mode: 'live' });
  expect(h.calls[0]?.successUrl).not.toContain('test_purchase');
  expect(h.calls[0]?.cancelUrl).not.toContain('test=');
  expect(findKey.mock.calls.every(([, key]) => !key.startsWith('stripe.test'))).toBe(true);
  expect(h.snapshots[0]).toMatchObject({ mode: 'live', providerSessionId: 'bundle-session' });
});

it.each(['termsUrl', 'privacyUrl'] as const)('rejects direct checkout without %s before creating a session', async (field) => {
  const h = await directCheckout();
  h.settings[field] = null;
  expect(await h.start()).toMatchObject({ ok: false, error: { code: 'validation' } });
  expect(h.calls).toHaveLength(0);
  expect(h.snapshots).toHaveLength(0);
});

it('requires the Together fallback when any bundle product has purchase consents', async () => {
  const h = await directCheckout();
  const second = h.products[1];
  if (second === undefined) throw new Error('Missing product fixture');
  second.checkoutConsentDefinitionIds = ['marketing-1'];
  expect(await h.start()).toMatchObject({ ok: false, error: { code: 'validation' } });
  expect(h.calls).toHaveLength(0);
});

it('logs a failed direct session expiry without replacing the snapshot attach error', async () => {
  const h = await directCheckout();
  const error = vi.fn();
  h.deps.logger = { ...h.deps.logger, error };
  const expire = vi.fn(async () => err(validation('Provider diagnostic')));
  h.deps.payment.expireCheckoutSession = expire;
  if (h.deps.checkoutSnapshots === undefined) throw new Error('Missing snapshot fixture');
  h.deps.checkoutSnapshots.attachProviderSession = async () => { throw new Error('Storage unavailable'); };
  await expect(h.start()).rejects.toThrow('Storage unavailable');
  expect(expire).toHaveBeenCalledWith({ tenantId: tenant.id, sessionId: 'bundle-session', mode: 'live' });
  expect(error).toHaveBeenCalledExactlyOnceWith('[direct-checkout] Could not expire session=bundle-session error=validation');
});

it('applies tenant checkout appearance to existing single-product and subscription sessions', async () => {
  const h = await directCheckout();
  const { createCheckoutSession } = await import('./checkout.js');
  h.deps.prices.findById = async () => recurringPrice;
  await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id }, h.deps);
  await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, priceId: recurringPrice.id }, h.deps);
  expect(h.calls).toHaveLength(2);
  for (const call of h.calls) {
    expect(call.checkoutBranding).toMatchObject({ displayName: 'Workspace', buttonColor: '#112233' });
    expect(call).not.toHaveProperty('directCheckout');
  }
  expect(h.calls[1]?.recurringInterval).toBe('month');
});

it('captures campaign parameters with the server timestamp on direct checkout and its snapshot', async () => {
  const h = await directCheckout();
  const { createDirectSalesLinkCheckout } = await import('./direct-sales-link-checkout.js');
  const result = await createDirectSalesLinkCheckout(tenant, 'https://workspace.example.com', {
    slug: h.link.slug, attribution: { utmSource: ' meta ', utmMedium: 'paid', fbclid: 'X' },
    termsAcceptanceMessage: () => 'I accept the terms and privacy policy.',
    couponDisclosureMessage: () => 'Lowest price in the last 30 days.',
  }, h.deps);
  expect(result.ok).toBe(true);
  const attribution = { utmSource: 'meta', utmMedium: 'paid', fbclid: 'X', capturedAt: '2026-10-08T12:00:00.000Z' };
  expect(h.calls[0]?.attribution).toEqual(attribution);
  expect(h.snapshots[0]?.attribution).toEqual(attribution);
  expect(h.calls[0]?.cancelUrl).toBe('https://workspace.example.com/offer/collection?status=cancelled&salesLinkId=link-1&utm_source=meta&utm_medium=paid&fbclid=X');
});

it('captures SPA attribution in the payment session and binds its snapshot for erasure', async () => {
  const h = bundleCheckout();
  const { createCheckoutSession } = await import('./checkout.js');
  const result = await createCheckoutSession(tenant, 'https://workspace.example.com', {
    productId: h.products[0]?.id ?? '', salesLinkId: h.link.id, attribution: { utmSource: 'meta', fbclid: 'X' },
  }, h.deps);
  expect(result.ok).toBe(true);
  const attribution = { utmSource: 'meta', fbclid: 'X', capturedAt: '2026-10-08T12:00:00.000Z' };
  expect(h.calls[0]?.attribution).toEqual(attribution);
  expect(h.snapshots[0]?.attribution).toEqual(attribution);
  expect(h.calls[0]?.cancelUrl).toBe('https://workspace.example.com/offer/collection?status=cancelled&checkout=together&salesLinkId=link-1&utm_source=meta&fbclid=X');
  expect(h.snapshots[0]?.providerSessionId).toBe('bundle-session');
});

it('keeps sanitized campaign parameters on a configured direct checkout cancellation return', async () => {
  const h = await directCheckout('https://sales.example/offer');
  const { createDirectSalesLinkCheckout } = await import('./direct-sales-link-checkout.js');
  expect(await createDirectSalesLinkCheckout(tenant, 'https://workspace.example.com', {
    slug: h.link.slug,
    returnUrl: 'https://sales.example/offer?section=details&utm_source=old#buy',
    attribution: { utmSource: 'meta', utmCampaign: 'Launch + 2026', fbclid: 'X', gclid: '<invalid>' },
    termsAcceptanceMessage: () => 'I accept the terms and privacy policy.',
    couponDisclosureMessage: () => 'Lowest price in the last 30 days.',
  }, h.deps)).toMatchObject({ ok: true });
  expect(h.calls[0]?.cancelUrl).toBe('https://sales.example/offer?section=details&utm_source=meta&utm_campaign=Launch+%2B+2026&fbclid=X#buy');
});

it('expires the SPA payment session when snapshot binding fails', async () => {
  const h = bundleCheckout();
  const { createCheckoutSession } = await import('./checkout.js');
  if (h.deps.checkoutSnapshots === undefined) throw new Error('Missing snapshot fixture');
  h.deps.checkoutSnapshots.attachProviderSession = async () => { throw new Error('Storage unavailable'); };
  const expired: string[] = [];
  h.deps.payment.expireCheckoutSession = async ({ sessionId }) => { expired.push(sessionId); return ok({ expired: true }); };
  await expect(createCheckoutSession(tenant, 'https://workspace.example.com', {
    productId: product.id, salesLinkId: h.link.id,
  }, h.deps)).rejects.toThrow('Storage unavailable');
  expect(expired).toEqual(['bundle-session']);
});


const directCouponCheckout = async (patch: Partial<Coupon> = {}) => {
  const h = await directCheckout();
  const coupon = { ...freeCoupon, code: 'SAVE', value: 50, ...patch };
  const sessions: CouponCheckoutSession[] = [];
  const findByCode = vi.fn(async () => coupon);
  const attach = vi.fn(async () => undefined);
  const ensurePromotion = vi.fn(async () => ok({ stripeCouponId: 'stripe-coupon', stripePromotionCodeId: 'promotion-save' }));
  let nextId = 0;
  h.deps.ids = { nextId: () => `id-${++nextId}` };
  h.deps.coupons = { findByCode, findById: async () => coupon, cacheStripeIds: async () => coupon };
  h.deps.couponRedemptions = { counts: async () => ({ total: 0, member: 0 }), createOrderAndClaim: async () => true };
  h.deps.couponCheckoutSessions = { create: async (_, session) => { sessions.push(session); }, attachProviderSession: attach, findById: async () => null };
  h.deps.priceHistory = { lowestSince: async (_, input) => input.currentAmountCents };
  h.deps.payment.ensureCouponPromotion = ensurePromotion;
  return { ...h, coupon, sessions, findByCode, attach, ensurePromotion };
};

it('hands a fully discounted per-unit order to free fulfillment without creating provider objects', async () => {
  const h = await directCouponCheckout({ kind: 'amount', value: 4900, currency: 'PLN', appliesTo: 'one_time', scope: { kind: 'all', mode: 'per_unit' } });
  const { createCheckoutSession } = await import('./checkout.js');
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', {
    productId: product.id, salesLinkId: h.link.id, email: 'buyer@example.test', couponCode: 'SAVE',
  }, h.deps)).toMatchObject({ ok: true, value: { free: true, coupon: { originalCents: 7000, discountCents: 7000, finalCents: 0 } } });
  expect(h.calls).toHaveLength(0);
  expect(h.ensurePromotion).not.toHaveBeenCalled();
  expect(h.sessions).toMatchObject([{ originalCents: 7000, discountCents: 7000, finalCents: 0 }]);
  expect(h.snapshots[0]?.lines.map((line) => line.discountCents)).toEqual([4900, 2100]);
});

it('carries a computed per-unit discount through direct checkout without a cached promotion', async () => {
  const h = await directCouponCheckout({ kind: 'amount', value: 1000, currency: 'PLN', appliesTo: 'one_time', scope: { kind: 'all', mode: 'per_unit' } });
  expect(await h.start(undefined, 'SAVE')).toMatchObject({ ok: true });
  expect(h.ensurePromotion).not.toHaveBeenCalled();
  expect(h.calls[0]).not.toHaveProperty('promotionCodeId');
  expect(h.calls[0]).toMatchObject({ priceCents: 7000, expiresAt: '2026-10-08T13:00:00.000Z', perUnitCoupon: { couponId: h.coupon.id, code: 'SAVE', discountCents: 2000, redeemBy: '2026-10-08T13:00:00.000Z' } });
  expect(h.sessions[0]).toMatchObject({ originalCents: 7000, discountCents: 2000, finalCents: 5000 });
  expect(h.snapshots[0]?.lines.map((line) => line.discountCents)).toEqual([1000, 1000]);
  expect(h.snapshots[0]?.lines.reduce((sum, line) => sum + (line.discountCents ?? 0), 0)).toBe(h.sessions[0]?.discountCents);
  expect(h.calls[0]?.lines?.every((line) => !('discountCents' in line))).toBe(true);
});

it('marks the per-unit direct snapshot once, after the stock hold and before the provider session', async () => {
  const h = await directCouponCheckout({ kind: 'amount', value: 1000, currency: 'PLN', appliesTo: 'one_time', scope: { kind: 'all', mode: 'per_unit' } });
  const held = trackPrintedItem(h.deps);
  const create = h.deps.payment.createCheckoutSession;
  const seen: unknown[] = [];
  h.deps.payment.createCheckoutSession = async (input) => {
    seen.push({ modes: h.snapshots.map((snapshot) => snapshot.mode), reserved: held.stock.levels.get(tenant.id, 'physical-1')?.reserved });
    return create(input);
  };
  expect(await h.start(undefined, 'SAVE')).toMatchObject({ ok: true });
  expect(seen).toEqual([{ modes: ['live'], reserved: 1 }]);
  expect(h.snapshots).toHaveLength(1);
});

it('marks the per-unit hosted snapshot once, after the stock hold and before the provider session', async () => {
  const h = await directCouponCheckout({ kind: 'amount', value: 1000, currency: 'PLN', appliesTo: 'one_time', scope: { kind: 'all', mode: 'per_unit' } });
  const held = trackPrintedItem(h.deps);
  const create = h.deps.payment.createCheckoutSession;
  const seen: unknown[] = [];
  h.deps.payment.createCheckoutSession = async (input) => {
    seen.push({ modes: h.snapshots.map((snapshot) => snapshot.mode), reserved: held.stock.levels.get(tenant.id, 'physical-1')?.reserved });
    return create(input);
  };
  const { createCheckoutSession } = await import('./checkout.js');
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', {
    productId: product.id, salesLinkId: h.link.id, email: 'buyer@example.test', couponCode: 'SAVE',
  }, h.deps)).toMatchObject({ ok: true });
  expect(seen).toEqual([{ modes: ['live'], reserved: 1 }]);
  expect(h.snapshots).toHaveLength(1);
});

it('refuses a per-unit direct checkout whose stock is gone at reservation, with no snapshot or provider call', async () => {
  const h = await directCouponCheckout({ kind: 'amount', value: 1000, currency: 'PLN', appliesTo: 'one_time', scope: { kind: 'all', mode: 'per_unit' } });
  const stock = createStockRepositoryFake();
  stock.track(tenant.id, 'physical-1', 1);
  const reserve = stock.repository.reserve;
  stock.repository.reserve = async (tenantId, input) => {
    stock.track(tenant.id, 'physical-1', 0);
    return reserve(tenantId, input);
  };
  h.deps.stock = stock.repository;
  expect(await h.start(undefined, 'SAVE')).toMatchObject({ ok: false, error: { code: 'sold_out' } });
  expect(h.calls).toHaveLength(0);
  expect(h.snapshots).toHaveLength(0);
  expect(h.ensurePromotion).not.toHaveBeenCalled();
});

it('releases the stock hold without a provider session when the per-unit direct snapshot cannot be created', async () => {
  const h = await directCouponCheckout({ kind: 'amount', value: 1000, currency: 'PLN', appliesTo: 'one_time', scope: { kind: 'all', mode: 'per_unit' } });
  const held = trackPrintedItem(h.deps);
  if (h.deps.checkoutSnapshots === undefined) throw new Error('Missing snapshot fixture');
  h.deps.checkoutSnapshots.create = async () => { throw new Error('Storage unavailable'); };
  await expect(h.start(undefined, 'SAVE')).rejects.toThrow('Storage unavailable');
  expect(h.calls).toHaveLength(0);
  expect(held.release).toHaveBeenCalledOnce();
  expect(held.stock.levels.get(tenant.id, 'physical-1')).toMatchObject({ onHand: 1, reserved: 0 });
});

it.each(['direct', 'hosted'] as const)('leaves whole-order coupon discounts off %s checkout snapshot lines', async (path) => {
  const h = await directCouponCheckout({ kind: 'amount', value: 1000, currency: 'PLN', appliesTo: 'one_time', scope: { kind: 'all', mode: 'whole_order' } });
  const { createCheckoutSession } = await import('./checkout.js');
  const result = path === 'direct' ? await h.start(undefined, 'SAVE')
    : await createCheckoutSession(tenant, 'https://workspace.example.com', {
      productId: product.id, salesLinkId: h.link.id, email: 'buyer@example.test', couponCode: 'SAVE',
    }, h.deps);
  expect(result).toMatchObject({ ok: true });
  expect(h.sessions[0]?.discountCents).toBe(1000);
  expect(h.snapshots[0]?.lines).toHaveLength(2);
  for (const line of h.snapshots[0]?.lines ?? []) expect(line).not.toHaveProperty('discountCents');
});

it('expires a per-unit checkout at the earlier of the stock hold and the redemption deadline', async () => {
  const { checkoutSessionExpiry } = await import('./checkout-coupon.js');
  const perUnit = { perUnitCoupon: { couponId: 'coupon-1', code: 'SAVE', discountCents: 1000, redeemBy: '2026-10-08T13:00:00.000Z' } };
  expect(checkoutSessionExpiry('2026-10-08T12:31:00.000Z', perUnit)).toEqual({ expiresAt: '2026-10-08T12:31:00.000Z' });
  expect(checkoutSessionExpiry('2026-10-08T13:10:00.000Z', perUnit)).toEqual({ expiresAt: '2026-10-08T13:00:00.000Z' });
  expect(checkoutSessionExpiry(undefined, perUnit)).toEqual({ expiresAt: '2026-10-08T13:00:00.000Z' });
  expect(checkoutSessionExpiry('2026-10-08T12:31:00.000Z', { promotionCodeId: 'promo-1' })).toEqual({ expiresAt: '2026-10-08T12:31:00.000Z' });
  expect(checkoutSessionExpiry(undefined, { promotionCodeId: 'promo-1' })).toEqual({});
});

it('applies a direct bundle coupon with the shared snapshot and Stripe metadata', async () => {
  const h = await directCouponCheckout();
  expect(await h.start(undefined, ' save ')).toEqual(ok({ url: 'https://checkout.stripe.test/bundle' }));
  expect(h.findByCode).toHaveBeenCalledWith(tenant.id, 'SAVE');
  expect(h.calls[0]).toMatchObject({ promotionCodeId: 'promotion-save', couponCheckoutSessionId: 'id-1', checkoutSnapshotId: 'id-2', priceCents: 7000 });
  expect(h.calls[0]?.directCheckout).toMatchObject({ disclosureMessage: 'en: lowest 7000 PLN' });
  expect(h.calls[0]).not.toHaveProperty('customerEmail');
  expect(h.sessions).toEqual([{
    id: 'id-1', tenantId: tenant.id, couponId: h.coupon.id, providerSessionId: null,
    memberEmail: null, productId: product.id, priceId: null, originalCents: 7000,
    discountCents: 3500, finalCents: 3500, currency: 'PLN', startedAt: '2026-10-08T12:00:00.000Z',
  }]);
  expect(h.attach).toHaveBeenCalledWith(tenant.id, 'id-1', 'bundle-session');
});

it.each([
  { cancelReturnUrl: null, expected: 'https://workspace.example.com/offer/collection?status=cancelled&salesLinkId=link-1&code=SAVE' },
  { cancelReturnUrl: 'https://sales.example/offer', expected: 'https://sales.example/offer' },
])('carries the applied coupon code only on the default direct cancel URL: $expected', async ({ cancelReturnUrl, expected }) => {
  const h = await directCouponCheckout();
  if (h.deps.salesLinks === undefined) throw new Error('Missing sales-link fixture');
  h.deps.salesLinks.findBySlug = async () => ({ ...h.link, cancelReturnUrl });
  expect(await h.start(undefined, ' save ')).toMatchObject({ ok: true });
  expect(h.calls[0]).toMatchObject({ promotionCodeId: 'promotion-save', cancelUrl: expected });
});

it.each([
  { couponCode: ' save ', expected: 'https://workspace.example.com/offer/collection?status=cancelled&checkout=together&salesLinkId=link-1&code=SAVE' },
  { couponCode: undefined, expected: 'https://workspace.example.com/offer/collection?status=cancelled&checkout=together&salesLinkId=link-1' },
])('carries an applied coupon code on the Together checkout cancel URL: $expected', async ({ couponCode, expected }) => {
  const h = await directCouponCheckout();
  const { createCheckoutSession } = await import('./checkout.js');
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', {
    productId: product.id, salesLinkId: h.link.id, email: 'buyer@example.com',
    ...(couponCode === undefined ? {} : { couponCode }),
  }, h.deps)).toMatchObject({ ok: true });
  expect(h.calls[0]?.cancelUrl).toBe(expected);
  expect(h.calls[0]?.promotionCodeId).toBe(couponCode === undefined ? undefined : 'promotion-save');
});

it('looks up a direct coupon code of exactly the maximum length and treats a longer one as invalid', async () => {
  const code = 'A'.repeat(COUPON_CODE_MAX_LENGTH);
  const h = await directCouponCheckout({ code });
  expect(await h.start(undefined, code.toLowerCase())).toEqual(ok({ url: 'https://checkout.stripe.test/bundle' }));
  expect(h.findByCode).toHaveBeenCalledWith(tenant.id, code);
  expect(h.calls[0]).toMatchObject({ promotionCodeId: 'promotion-save', couponCheckoutSessionId: 'id-1' });
  const longer = await directCouponCheckout({ code: `${code}A` });
  expect(await longer.start(undefined, `${code}A`)).toEqual(ok({ url: 'https://checkout.stripe.test/bundle' }));
  expect(longer.findByCode).not.toHaveBeenCalled();
  expect(longer.calls[0]).not.toHaveProperty('promotionCodeId');
  expect(longer.sessions).toHaveLength(0);
});

it.each(['unknown', 'archived', 'expired', 'future', 'exhausted', 'scope'] as const)('continues direct checkout without an invalid coupon: %s', async (reason) => {
  const h = await directCouponCheckout(reason === 'archived' ? { status: 'archived' }
    : reason === 'expired' ? { endsAt: '2026-09-01T00:00:00.000Z' }
      : reason === 'future' ? { startsAt: '2027-01-01T00:00:00.000Z' }
        : reason === 'exhausted' ? { maxRedemptions: 1 }
          : reason === 'scope' ? { scope: { kind: 'products', productIds: [product.id] } } : {});
  if (reason === 'unknown' && h.deps.coupons !== undefined) h.deps.coupons.findByCode = async () => null;
  if (reason === 'exhausted' && h.deps.couponRedemptions !== undefined) h.deps.couponRedemptions.counts = async () => ({ total: 1, member: 0 });
  expect(await h.start(undefined, 'SAVE')).toMatchObject({ ok: true });
  expect(h.calls).toHaveLength(1);
  expect(h.calls[0]).not.toHaveProperty('promotionCodeId');
  expect(h.calls[0]).not.toHaveProperty('couponCheckoutSessionId');
  expect(h.calls[0]?.cancelUrl).not.toContain('code=');
  expect(h.sessions).toHaveLength(0);
  expect(h.ensurePromotion).not.toHaveBeenCalled();
});

it.each(['promotion', 'capture'] as const)('fails direct checkout instead of charging full price when coupon %s fails', async (stage) => {
  const h = await directCouponCheckout();
  if (stage === 'promotion') h.deps.payment.ensureCouponPromotion = async () => err(integrationUnavailable('Promotion creation failed'));
  else delete h.deps.couponCheckoutSessions;
  expect(await h.start(undefined, 'SAVE')).toMatchObject({
    ok: false, error: { message: stage === 'promotion' ? 'Promotion creation failed' : 'Coupon checkout is not configured' },
  });
  expect(h.calls).toHaveLength(0);
  expect(h.snapshots).toEqual(stage === 'promotion' ? [expect.objectContaining({ mode: 'live' })] : []);
  expect(h.sessions).toHaveLength(0);
  expect(h.attach).not.toHaveBeenCalled();
  expect(h.deps.logger.warn).toHaveBeenCalledExactlyOnceWith(stage === 'promotion'
    ? '[direct-checkout] Coupon promotion unavailable tenant=tenant-a: Promotion creation failed'
    : '[direct-checkout] Coupon capture unavailable tenant=tenant-a: Coupon checkout is not configured');
});

it('preserves the selected currency when a direct coupon routes to Together checkout', async () => {
  const h = await directCouponCheckout({ maxRedemptionsPerMember: 1 });
  const basePrices = await h.deps.prices.listActiveByProducts(tenant.id, h.link.productIds);
  h.deps.prices.listActiveByProducts = async () => [...basePrices, ...basePrices.map((price) => ({ ...price, id: `${price.id}-eur`, currency: 'EUR', amountCents: price.amountCents + 500 }))];
  const { createDirectSalesLinkCheckout } = await import('./direct-sales-link-checkout.js');
  expect(await createDirectSalesLinkCheckout(tenant, 'https://workspace.example.com', {
    slug: h.link.slug, currency: 'EUR', couponCode: 'SAVE',
    termsAcceptanceMessage: () => 'I accept the terms.', couponDisclosureMessage: () => '',
  }, h.deps)).toEqual(ok({ url: 'https://workspace.example.com/offer/collection?currency=EUR&checkout=together&code=SAVE' }));
  expect(h.calls).toHaveLength(0);
});

it('routes a member-limited coupon to email collection before applying a discount', async () => {
  const h = await directCouponCheckout({ maxRedemptionsPerMember: 1 });
  const { resolveDirectSalesLinkCoupon } = await import('./direct-sales-link-checkout.js');
  expect(await resolveDirectSalesLinkCoupon(tenant.id, { slug: h.link.slug, couponCode: ' save ' }, h.deps)).toEqual(ok({ kind: 'together' }));
  expect(await h.start(undefined, ' save ')).toEqual(ok({ url: 'https://workspace.example.com/offer/collection?checkout=together&code=SAVE' }));
  expect(h.calls).toHaveLength(0);
  expect(h.sessions).toHaveLength(0);
  expect(h.ensurePromotion).not.toHaveBeenCalled();
});

it('routes a fully discounted direct checkout to the Together checkout', async () => {
  const h = await directCouponCheckout({ value: 100 });
  const { resolveDirectSalesLinkCoupon } = await import('./direct-sales-link-checkout.js');
  expect(await resolveDirectSalesLinkCoupon(tenant.id, { slug: h.link.slug, couponCode: 'SAVE' }, h.deps)).toEqual(ok({ kind: 'together' }));
  expect(await h.start(undefined, 'SAVE')).toEqual(ok({ url: 'https://workspace.example.com/offer/collection?checkout=together&code=SAVE' }));
  expect(h.calls).toHaveLength(0);
  expect(h.sessions).toHaveLength(0);
  expect(h.ensurePromotion).not.toHaveBeenCalled();
});

it('treats an archived member-limited coupon as invalid instead of routing it to email collection', async () => {
  const h = await directCouponCheckout({ maxRedemptionsPerMember: 1, status: 'archived' });
  const { resolveDirectSalesLinkCoupon } = await import('./direct-sales-link-checkout.js');
  expect(await resolveDirectSalesLinkCoupon(tenant.id, { slug: h.link.slug, couponCode: 'SAVE' }, h.deps)).toEqual(ok({ kind: 'invalid' }));
  expect(await h.start(undefined, 'SAVE')).toEqual(ok({ url: 'https://checkout.stripe.test/bundle' }));
  expect(h.calls).toHaveLength(1);
  expect(h.calls[0]).not.toHaveProperty('promotionCodeId');
  expect(h.sessions).toHaveLength(0);
  expect(h.ensurePromotion).not.toHaveBeenCalled();
});

const trackPrintedItem = (deps: CheckoutDeps) => {
  const stock = createStockRepositoryFake();
  stock.track(tenant.id, 'physical-1', 1);
  const release = vi.spyOn(stock.repository, 'release');
  deps.stock = stock.repository;
  return { stock, release };
};

describe('workspace payment readiness for coupon checkout', () => {
  const couponCheckout = async (patch: Partial<Coupon> = {}) => {
    const h = await directCouponCheckout(patch);
    const { stock } = trackPrintedItem(h.deps);
    const providerCalls = [
      h.ensurePromotion,
      vi.spyOn(h.deps.payment, 'createCheckoutSession'),
      vi.spyOn(h.deps.payment, 'expireCheckoutSession'),
      vi.spyOn(h.deps.payment, 'cancelSubscription'),
      vi.spyOn(h.deps.payment, 'verifyWebhookEvent'),
      vi.spyOn(h.deps.payment, 'test'),
    ];
    const { createCheckoutSession } = await import('./checkout.js');
    const start = (code = 'SAVE', overrides: Partial<CheckoutSessionInput> = {}) => createCheckoutSession(tenant, 'https://workspace.example.com', {
      productId: product.id, salesLinkId: h.link.id, email: 'buyer@example.test', couponCode: code, ...overrides,
    }, h.deps);
    return { ...h, start, stock, providerCalls };
  };

  const omitSigningSecret = (h: Awaited<ReturnType<typeof couponCheckout>>) => {
    const configuredFind = h.deps.tenantSecrets.findByKey;
    h.deps.tenantSecrets.findByKey = (tenantId, key) => key === 'stripe.webhookSecret' ? Promise.resolve(null) : configuredFind(tenantId, key);
  };

  const expectNoPaymentWork = (h: Awaited<ReturnType<typeof couponCheckout>>) => {
    for (const providerCall of h.providerCalls) expect(providerCall).not.toHaveBeenCalled();
    expect(h.sessions).toHaveLength(0);
    expect(h.stock.reservations).toHaveLength(0);
  };

  it.each([
    { stored: 'restricted key', key: 'stripe.restrictedKey', discount: 'without a coupon', code: undefined },
    { stored: 'restricted key', key: 'stripe.restrictedKey', discount: 'with a payable coupon', code: 'SAVE' },
    { stored: 'webhook signing secret', key: 'stripe.webhookSecret', discount: 'without a coupon', code: undefined },
    { stored: 'webhook signing secret', key: 'stripe.webhookSecret', discount: 'with a payable coupon', code: 'SAVE' },
  ])('refuses checkout $discount when the $stored cannot be read', async ({ key, code }) => {
    const h = await couponCheckout();
    if (h.deps.secretCrypto === undefined) throw new Error('Missing secret crypto fixture');
    const decrypt = h.deps.secretCrypto.decrypt;
    vi.spyOn(h.deps.secretCrypto, 'decrypt').mockImplementation((stored) =>
      stored.ciphertext === key ? err(validation('Stored value cannot be read')) : decrypt(stored));

    expect(await h.start('SAVE', { couponCode: code })).toEqual(err(validation('Stripe is not configured for this tenant')));
    expectNoPaymentWork(h);
  });

  it('refuses a fully discounted recurring checkout without configured payments', async () => {
    const h = await couponCheckout({ value: 100 });
    omitSigningSecret(h);
    h.deps.prices.findById = async () => recurringPrice;

    expect(await h.start('SAVE', { salesLinkId: undefined, priceId: recurringPrice.id }))
      .toEqual(err(validation('Stripe is not configured for this tenant')));
    expectNoPaymentWork(h);
  });

  it('refuses a fully discounted checkout with a restored delivery fee without configured payments', async () => {
    const h = await couponCheckout({ value: 100 });
    omitSigningSecret(h);
    const printed = h.products[1];
    const tenants = h.deps.tenants;
    if (printed === undefined || tenants === undefined) throw new Error('Missing delivery fixture');
    printed.deliveryMethod = 'shipping';
    tenants.findSettings = async () => ({ ...h.settings, shippingRates: [
      { id: 'courier', label: 'Courier', amountCents: 1999, freeFromCents: 7000, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true },
    ] });

    expect(await h.start('SAVE', { shipping: { rateId: 'courier' } }))
      .toEqual(err(validation('Stripe is not configured for this tenant')));
    expectNoPaymentWork(h);
  });

  it('refuses a payable cart coupon checkout without configured payments', async () => {
    const h = await couponCheckout();
    omitSigningSecret(h);
    const lines = h.products.map((item, index) => {
      item.id = `00000000-0000-4000-8000-00000000000${index + 1}`;
      if (item.type === 'physical') h.stock.track(tenant.id, item.id, 1);
      return { productId: item.id, quantity: 1 };
    });
    const input = { lines, email: 'buyer@example.test', couponCode: 'SAVE' };
    const { validateCartSelection } = await import('./checkout-cart.js');
    const { startCheckoutSession } = await import('./checkout.js');
    const selection = await validateCartSelection(tenant.id, input, h.deps);
    if (!selection.ok) throw new Error(selection.error.message);

    expect(await startCheckoutSession(tenant, 'https://workspace.example.com', input, selection.value, h.deps))
      .toEqual(err(validation('Stripe is not configured for this tenant')));
    expectNoPaymentWork(h);
  });

  it.each([
    { reason: 'the webhook signing secret is missing', keyMode: 'live', hasSigningSecret: false },
    { reason: 'both Stripe secrets are missing', keyMode: null, hasSigningSecret: false },
    { reason: 'the restricted key is missing', keyMode: null, hasSigningSecret: true },
    { reason: 'the restricted key is for test mode', keyMode: 'test', hasSigningSecret: true },
  ])('refuses a payable coupon checkout when $reason', async ({ keyMode, hasSigningSecret }) => {
    const h = await couponCheckout();
    const configuredFind = h.deps.tenantSecrets.findByKey;
    const findByKey = vi.spyOn(h.deps.tenantSecrets, 'findByKey').mockImplementation((tenantId, key) =>
      (key === 'stripe.restrictedKey' && keyMode === null) || (key === 'stripe.webhookSecret' && !hasSigningSecret)
        ? Promise.resolve(null) : configuredFind(tenantId, key));
    if (keyMode === 'test') {
      if (h.deps.secretCrypto === undefined) throw new Error('Missing secret crypto fixture');
      vi.spyOn(h.deps.secretCrypto, 'decrypt').mockReturnValue(ok('rk_test_available'));
    }

    expect(await h.start()).toEqual(err(validation('Stripe is not configured for this tenant')));
    expect(findByKey.mock.calls).toEqual([[tenant.id, 'stripe.restrictedKey'], [tenant.id, 'stripe.webhookSecret']]);
    for (const providerCall of h.providerCalls) expect(providerCall).not.toHaveBeenCalled();
    expect(h.sessions).toHaveLength(0);
    expect(h.stock.reservations).toHaveLength(0);
  });

  it('completes a fully discounted one-time checkout without configured payments', async () => {
    const h = await couponCheckout({ value: 100 });
    const findByKey = vi.spyOn(h.deps.tenantSecrets, 'findByKey').mockResolvedValue(null);

    expect(await h.start()).toEqual(ok({
      url: 'https://workspace.example.com/offer/collection?status=success&purchase_kind=one_time',
      coupon: {
        couponId: h.coupon.id, code: 'SAVE', originalCents: 7000, discountCents: 7000, finalCents: 0,
        lowestPriceLast30DaysCents: 7000, currency: 'PLN',
      },
      couponCheckoutSessionId: 'id-2', checkoutSnapshotId: 'id-1', free: true,
    }));
    expect(findByKey).not.toHaveBeenCalled();
    for (const providerCall of h.providerCalls) expect(providerCall).not.toHaveBeenCalled();
    expect(h.sessions).toHaveLength(1);
    expect(h.stock.reservations).toHaveLength(1);
  });

  it.each(['unknown', 'expired', 'exhausted'] as const)('refuses an %s coupon before checking payment readiness', async (reason) => {
    const h = await couponCheckout(reason === 'expired' ? { endsAt: '2026-09-01T00:00:00.000Z' }
      : reason === 'exhausted' ? { maxRedemptions: 1 } : {});
    const findByKey = vi.spyOn(h.deps.tenantSecrets, 'findByKey').mockResolvedValue(null);
    if (h.deps.coupons === undefined || h.deps.couponRedemptions === undefined) throw new Error('Missing coupon fixture');
    if (reason === 'unknown') h.deps.coupons.findByCode = async () => null;
    if (reason === 'exhausted') h.deps.couponRedemptions.counts = async () => ({ total: 1, member: 0 });

    expect(await h.start()).toEqual(err(validation('Coupon cannot be applied')));
    expect(findByKey).not.toHaveBeenCalled();
    for (const providerCall of h.providerCalls) expect(providerCall).not.toHaveBeenCalled();
    expect(h.sessions).toHaveLength(0);
    expect(h.stock.reservations).toHaveLength(0);
  });
});

it('surfaces the snapshot binding failure and keeps the SPA stock hold to its own expiry when expiring the session fails too', async () => {
  const h = bundleCheckout();
  const held = trackPrintedItem(h.deps);
  const logger = { error: vi.fn() };
  h.deps.logger = logger;
  if (h.deps.checkoutSnapshots === undefined) throw new Error('Missing snapshot fixture');
  h.deps.checkoutSnapshots.attachProviderSession = async () => { throw new Error('Storage unavailable'); };
  h.deps.payment.expireCheckoutSession = async () => { throw new Error('Stripe unavailable'); };
  const { createCheckoutSession } = await import('./checkout.js');
  await expect(createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, salesLinkId: h.link.id }, h.deps)).rejects.toThrow('Storage unavailable');
  expect(held.release).not.toHaveBeenCalled();
  expect(logger.error).toHaveBeenCalledExactlyOnceWith('[checkout] Could not expire session=bundle-session');
  expect(held.stock.levels.get(tenant.id, 'physical-1')).toMatchObject({ onHand: 1, reserved: 1 });
});

it.each(['succeeds', 'fails'] as const)('surfaces the SPA coupon binding failure when the stock release %s', async (releaseOutcome) => {
  const h = bundleCheckout();
  const held = trackPrintedItem(h.deps);
  if (releaseOutcome === 'fails') held.release.mockRejectedValueOnce(new Error('Stock storage unavailable'));
  const logger = { error: vi.fn() };
  h.deps.logger = logger;
  const coupon = { ...freeCoupon, code: 'SAVE', value: 50 };
  h.deps.coupons = { findByCode: async () => coupon, findById: async () => coupon, cacheStripeIds: async () => coupon };
  h.deps.couponRedemptions = { counts: async () => ({ total: 0, member: 0 }), createOrderAndClaim: async () => true };
  h.deps.couponCheckoutSessions = { create: async () => undefined, findById: async () => null, attachProviderSession: async () => { throw new Error('Coupon storage unavailable'); } };
  h.deps.priceHistory = { lowestSince: async (_, input) => input.currentAmountCents };
  h.deps.payment.ensureCouponPromotion = async () => ok({ stripeCouponId: 'stripe-coupon', stripePromotionCodeId: 'promotion-save' });
  const { createCheckoutSession } = await import('./checkout.js');
  await expect(createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, salesLinkId: h.link.id, couponCode: 'SAVE', email: 'buyer@example.test' }, h.deps)).rejects.toThrow('Coupon storage unavailable');
  expect(h.calls).toHaveLength(1);
  expect(held.release).toHaveBeenCalledOnce();
  if (releaseOutcome === 'fails') {
    expect(logger.error).toHaveBeenCalledExactlyOnceWith('[checkout] cleanup after a failed checkout failed: Stock storage unavailable');
  } else {
    expect(logger.error).not.toHaveBeenCalled();
    expect(held.stock.levels.get(tenant.id, 'physical-1')).toMatchObject({ onHand: 1, reserved: 0 });
  }
});

const expiryOutcomes = [
  ['is confirmed', async () => ok({ expired: true as const }), 'released'],
  ['is refused', async () => err(validation('Stripe could not expire the session')), 'active'],
  ['throws', async () => { throw new Error('Stripe unavailable'); }, 'active'],
] as const;

const invalidHostedResponses = [
  ['without a URL', { sessionId: 'bundle-session' }],
  ['with a client secret', { sessionId: 'bundle-session', url: 'https://checkout.stripe.test/bundle', clientSecret: 'bundle-secret' }],
] as const;

it.each(invalidHostedResponses.flatMap(([shape, response]) => expiryOutcomes.map(([expiry, outcome, status]) => [shape, expiry, response, outcome, status] as const)))(
  'refuses a hosted session response %s and keeps the stock hold unless its expiry %s',
  async (_shape, _expiry, response, outcome, status) => {
    const h = bundleCheckout();
    const held = trackPrintedItem(h.deps);
    h.deps.logger = { error: vi.fn() };
    h.deps.payment.createCheckoutSession = async () => ok(response);
    const expire = vi.fn(outcome);
    h.deps.payment.expireCheckoutSession = expire;
    const { createCheckoutSession } = await import('./checkout.js');
    expect(await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, salesLinkId: h.link.id }, h.deps))
      .toEqual(err(validation('Invalid checkout session response')));
    expect(expire).toHaveBeenCalledExactlyOnceWith({ tenantId: tenant.id, sessionId: 'bundle-session', mode: 'live' });
    expect(held.stock.reservations.map((reservation) => reservation.status)).toEqual([status]);
    expect(h.snapshots[0]?.providerSessionId).toBeUndefined();
  },
);

it.each(expiryOutcomes)('expires the SPA session when binding the coupon session fails and keeps the stock hold unless the expiry %s', async (_expiry, outcome, status) => {
  const h = bundleCheckout();
  const held = trackPrintedItem(h.deps);
  h.deps.logger = { error: vi.fn() };
  const coupon = { ...freeCoupon, code: 'SAVE', value: 50 };
  h.deps.coupons = { findByCode: async () => coupon, findById: async () => coupon, cacheStripeIds: async () => coupon };
  h.deps.couponRedemptions = { counts: async () => ({ total: 0, member: 0 }), createOrderAndClaim: async () => true };
  h.deps.couponCheckoutSessions = { create: async () => undefined, findById: async () => null, attachProviderSession: async () => { throw new Error('Coupon storage unavailable'); } };
  h.deps.priceHistory = { lowestSince: async (_, input) => input.currentAmountCents };
  h.deps.payment.ensureCouponPromotion = async () => ok({ stripeCouponId: 'stripe-coupon', stripePromotionCodeId: 'promotion-save' });
  const expire = vi.fn(outcome);
  h.deps.payment.expireCheckoutSession = expire;
  const { createCheckoutSession } = await import('./checkout.js');
  await expect(createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, salesLinkId: h.link.id, couponCode: 'SAVE', email: 'buyer@example.test' }, h.deps)).rejects.toThrow('Coupon storage unavailable');
  expect(expire).toHaveBeenCalledExactlyOnceWith({ tenantId: tenant.id, sessionId: 'bundle-session', mode: 'live' });
  expect(held.stock.reservations.map((reservation) => reservation.status)).toEqual([status]);
});

describe('a checkout started directly through the use-case for a mode inherited from the organization', () => {
  const inheritedLive: PaymentSourceReader = {
    read: async () => ({ source: 'organization', keyPresent: true, webhookReady: false, keyMode: 'live' }),
  };

  const orderFixture = (order: 'free' | 'coupon', paymentSource: PaymentSourceReader) => {
    const h = bundleCheckout();
    h.deps.paymentSource = paymentSource;
    const held = trackPrintedItem(h.deps);
    if (order === 'free') for (const item of h.products) item.priceCents = 0;
    const coupon = { ...freeCoupon, code: 'SAVE', value: 50 };
    const couponSessions: CouponCheckoutSession[] = [];
    const ensurePromotion = vi.fn(async () => ok({ stripeCouponId: 'stripe-coupon', stripePromotionCodeId: 'promotion-save' }));
    let nextId = 0;
    h.deps.ids = { nextId: () => `id-${++nextId}` };
    h.deps.coupons = { findByCode: async () => coupon, findById: async () => coupon, cacheStripeIds: async () => coupon };
    h.deps.couponRedemptions = { counts: async () => ({ total: 0, member: 0 }), createOrderAndClaim: async () => true };
    h.deps.couponCheckoutSessions = { create: async (_, session) => { couponSessions.push(session); }, attachProviderSession: async () => undefined, findById: async () => null };
    h.deps.priceHistory = { lowestSince: async (_, input) => input.currentAmountCents };
    h.deps.payment.ensureCouponPromotion = ensurePromotion;
    const input = { productId: product.id, salesLinkId: h.link.id, email: 'buyer@example.test', ...(order === 'coupon' ? { couponCode: 'SAVE' } : {}) };
    const writes = () => ({
      snapshots: h.snapshots.length, stockHolds: held.stock.reservations.length, couponSessions: couponSessions.length,
      providerSessions: h.calls.length, promotions: ensurePromotion.mock.calls.length,
    });
    return { h, input, writes };
  };

  it.each(['free', 'coupon'] as const)('refuses a %s order before it writes a snapshot, a stock hold or a coupon session or calls the provider', async (order) => {
    const { createCheckoutSession } = await import('./checkout.js');
    const inherited = orderFixture(order, inheritedLive);
    expect(await createCheckoutSession(tenant, 'https://workspace.example.com', inherited.input, inherited.h.deps))
      .toEqual({ ok: false, error: { code: 'validation', message: 'Stripe is not configured for this tenant' } });
    expect(inherited.writes()).toEqual({ snapshots: 0, stockHolds: 0, couponSessions: 0, providerSessions: 0, promotions: 0 });

    const workspace = orderFixture(order, workspaceOnlyPaymentSource);
    expect(await createCheckoutSession(tenant, 'https://workspace.example.com', workspace.input, workspace.h.deps)).toMatchObject({ ok: true, value: { free: order === 'free' } });
    expect(workspace.writes()).toEqual(order === 'free'
      ? { snapshots: 1, stockHolds: 1, couponSessions: 0, providerSessions: 0, promotions: 0 }
      : { snapshots: 1, stockHolds: 1, couponSessions: 1, providerSessions: 1, promotions: 1 });
  });
});

it('surfaces the original failure when releasing the stock hold after a failed Stripe session creation fails too', async () => {
  const h = bundleCheckout();
  const held = trackPrintedItem(h.deps);
  held.release.mockRejectedValueOnce(new Error('Stock storage unavailable'));
  const logger = { error: vi.fn() };
  h.deps.logger = logger;
  h.deps.payment.createCheckoutSession = async () => { throw new Error('Stripe unavailable'); };
  const { createCheckoutSession } = await import('./checkout.js');
  await expect(createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, salesLinkId: h.link.id }, h.deps)).rejects.toThrow('Stripe unavailable');
  expect(held.release).toHaveBeenCalledOnce();
  expect(logger.error).toHaveBeenCalledExactlyOnceWith('[checkout] cleanup after a failed checkout failed: Stock storage unavailable');
});

it('releases the stock hold without opening a session when the direct snapshot cannot be created', async () => {
  const h = await directCheckout();
  const held = trackPrintedItem(h.deps);
  if (h.deps.checkoutSnapshots === undefined) throw new Error('Missing snapshot fixture');
  h.deps.checkoutSnapshots.create = async () => { throw new Error('Storage unavailable'); };
  const expire = vi.spyOn(h.deps.payment, 'expireCheckoutSession');
  await expect(h.start()).rejects.toThrow('Storage unavailable');
  expect(h.calls).toHaveLength(0);
  expect(expire).not.toHaveBeenCalled();
  expect(held.release).toHaveBeenCalledOnce();
  expect(held.stock.levels.get(tenant.id, 'physical-1')).toMatchObject({ onHand: 1, reserved: 0 });
});

it.each(['succeeds', 'fails'] as const)('expires the session when binding the coupon session fails and releases the direct handoff stock hold only once the expiry %s', async (expiryOutcome) => {
  const h = await directCouponCheckout();
  const held = trackPrintedItem(h.deps);
  const expired: string[] = [];
  h.deps.payment.expireCheckoutSession = async ({ sessionId }) => {
    expired.push(sessionId);
    if (expiryOutcome === 'fails') throw new Error('Stripe unavailable');
    return ok({ expired: true });
  };
  h.attach.mockRejectedValueOnce(new Error('Coupon storage unavailable'));
  await expect(h.start(undefined, 'SAVE')).rejects.toThrow('Coupon storage unavailable');
  expect(expired).toEqual(['bundle-session']);
  expect(h.deps.logger.error).toHaveBeenCalledTimes(expiryOutcome === 'fails' ? 1 : 0);
  if (expiryOutcome === 'fails') {
    expect(held.release).not.toHaveBeenCalled();
    expect(held.stock.levels.get(tenant.id, 'physical-1')).toMatchObject({ onHand: 1, reserved: 1 });
    return;
  }
  expect(held.release).toHaveBeenCalledExactlyOnceWith(tenant.id, expect.objectContaining({ checkoutSnapshotId: h.calls[0]?.checkoutSnapshotId, reason: 'checkout_failed' }));
  expect(held.stock.levels.get(tenant.id, 'physical-1')).toMatchObject({ onHand: 1, reserved: 0 });
});

it.each([
  ['is confirmed', async () => ok({ expired: true as const }), 0],
  ['is refused', async () => err(validation('Provider diagnostic')), 1],
  ['throws', async () => { throw new Error('Stripe unavailable'); }, 1],
] as const)('expires a direct session created without a URL and releases its stock hold only when the expiry %s', async (_case, expire, reserved) => {
  const h = await directCheckout();
  const held = trackPrintedItem(h.deps);
  h.deps.payment.createCheckoutSession = async (input) => {
    h.calls.push(input);
    return ok({ sessionId: 'bundle-session' });
  };
  const expiry = vi.fn(expire);
  h.deps.payment.expireCheckoutSession = expiry;
  expect(await h.start()).toEqual(err(validation('Hosted checkout URL is missing')));
  expect(expiry).toHaveBeenCalledExactlyOnceWith({ tenantId: tenant.id, sessionId: 'bundle-session', mode: 'live' });
  expect(held.release).toHaveBeenCalledTimes(1 - reserved);
  expect(held.stock.levels.get(tenant.id, 'physical-1')).toMatchObject({ onHand: 1, reserved });
  expect(h.snapshots[0]?.providerSessionId).toBeUndefined();
});

const variantBundleCheckout = () => {
  const h = bundleCheckout();
  const first = h.products[0];
  if (first === undefined) throw new Error('Missing base product');
  first.variantGroup = 'courses';
  const sibling: Product = { ...first, id: 'variant-white', title: 'White edition', priceCents: 6000 };
  h.products.push(sibling);
  const stock = createStockRepositoryFake();
  stock.track(tenant.id, first.id, 0);
  stock.track(tenant.id, sibling.id, 3);
  stock.track(tenant.id, 'physical-1', 2);
  h.deps.stock = stock.repository;
  const reserve = vi.spyOn(stock.repository, 'reserve');
  const findById = vi.spyOn(h.deps.products, 'findById');
  return { ...h, first, sibling, reserve, findById, variantSelections: [{ productId: first.id, variantProductId: sibling.id }] };
};

it('uses a swapped first line for the payment identity, ordered snapshot, hold, amount and cancel URL', async () => {
  const h = variantBundleCheckout();
  const { createCheckoutSession } = await import('./checkout.js');
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', {
    productId: h.first.id, salesLinkSlug: h.link.slug, variantSelections: h.variantSelections,
  }, h.deps)).toMatchObject({ ok: true });
  expect(h.calls[0]).toMatchObject({ productId: h.sibling.id, productName: h.sibling.title, priceCents: 8100,
    lines: [{ productId: h.sibling.id }, { productId: 'physical-1' }] });
  expect(h.calls[0]?.cancelUrl).toContain(`&variant=${h.first.id}.${h.sibling.id}`);
  expect(h.snapshots[0]?.lines.map((line) => line.productId)).toEqual([h.sibling.id, 'physical-1']);
  expect(h.reserve).toHaveBeenCalledOnce();
  expect(h.reserve.mock.calls[0]?.[1]).toMatchObject({ items: [{ productId: h.sibling.id, quantity: 1 }, { productId: 'physical-1', quantity: 1 }] });
  expect(h.findById.mock.calls.every(([tenantId]) => tenantId === tenant.id)).toBe(true);
});

it.each(['base', 'group', 'no-group', 'unpublished', 'tenant', 'membership', 'type', 'delivery', 'repeated', 'duplicate', 'no-link', 'currency', 'vat', 'ambiguous'])('rejects invalid bundle variant %s before holding stock or capturing a snapshot', async (reason) => {
  const h = variantBundleCheckout();
  if (reason === 'base') h.variantSelections[0] = { productId: 'foreign-base', variantProductId: h.sibling.id };
  if (reason === 'group') h.sibling.variantGroup = 'another';
  if (reason === 'no-group') h.sibling.variantGroup = null;
  if (reason === 'unpublished') h.sibling.published = false;
  if (reason === 'tenant') h.products.splice(2, 1);
  if (reason === 'membership') h.sibling.type = 'membership';
  if (reason === 'type') h.sibling.type = 'physical';
  if (reason === 'delivery') h.sibling.deliveryMethod = 'shipping';
  if (reason === 'repeated') h.variantSelections.push(...h.variantSelections);
  if (reason === 'duplicate') {
    h.link.productIds = [h.first.id, h.sibling.id];
  }
  if (reason === 'currency') h.sibling.currency = 'EUR';
  if (reason === 'vat') h.sibling.vatRate = null;
  if (reason === 'ambiguous') {
    const list = h.deps.prices.listActiveByProducts;
    h.deps.prices.listActiveByProducts = async (tenantId, ids) => {
      const prices = await list(tenantId, ids);
      const price = prices.find((item) => item.productId === h.sibling.id);
      return price === undefined ? prices : [...prices, { ...price, id: 'second-price' }];
    };
  }
  const { createCheckoutSession } = await import('./checkout.js');
  expect(await createCheckoutSession(tenant, 'https://workspace.example.com', {
    productId: h.first.id, ...(reason === 'no-link' ? {} : { salesLinkSlug: h.link.slug }), variantSelections: h.variantSelections,
  }, h.deps)).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid sales link selection' } });
  expect(h.reserve).not.toHaveBeenCalled();
  expect(h.snapshots).toHaveLength(0);
  expect(h.calls).toHaveLength(0);
});

describe('a product sold only through sales links', () => {
  const standaloneAnswer = async (present: boolean, input: { productId: string; priceId?: string; couponCode?: string }) => {
    const base = checkoutDeps();
    const { createCheckoutSession } = await import('./checkout.js');
    return createCheckoutSession(tenant, 'https://alpha.example.com', input, {
      ...base,
      products: { ...base.products, findById: async (_tenantId, id) => present && id === product.id ? { ...product, salesChannel: 'sales_links_only' } : null },
      prices: { ...base.prices, findById: async () => recurringPrice },
    });
  };

  it.each([
    ['without a price', { productId: product.id }],
    ['with a price and a coupon', { productId: product.id, priceId: recurringPrice.id, couponCode: 'FREE' }],
  ])('refuses a standalone checkout %s exactly like an unknown product', async (_case, input) => {
    const refused = await standaloneAnswer(true, input);
    expect(refused).toEqual(await standaloneAnswer(false, input));
    expect(refused).toEqual(err({ code: 'not_found', message: `No published product "${product.id}" in this tenant` }));
  });

  it('refuses every caller of the standalone selection the same way', async () => {
    const { validateCheckoutSelection } = await import('./checkout.js');
    const base = checkoutDeps();
    const answer = async (present: boolean) => validateCheckoutSelection(tenant.id, { productId: product.id }, {
      ...base,
      products: { ...base.products, findById: async () => present ? { ...product, salesChannel: 'sales_links_only' } : null },
    });
    expect(await answer(true)).toEqual(await answer(false));
  });

  it('still sells it as a line of an active sales link', async () => {
    const h = bundleCheckout();
    for (const item of h.products) item.salesChannel = 'sales_links_only';
    const { createCheckoutSession } = await import('./checkout.js');
    expect(await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, salesLinkId: h.link.id }, h.deps))
      .toMatchObject({ ok: true });
    expect(h.calls[0]).toMatchObject({ salesLinkId: h.link.id, lines: [{ productId: product.id }, { productId: 'physical-1' }] });
  });

  it('still sells it as a variant chosen inside a sales link', async () => {
    const h = variantBundleCheckout();
    h.first.salesChannel = 'sales_links_only';
    h.sibling.salesChannel = 'sales_links_only';
    const { createCheckoutSession } = await import('./checkout.js');
    expect(await createCheckoutSession(tenant, 'https://workspace.example.com', {
      productId: h.first.id, salesLinkSlug: h.link.slug, variantSelections: h.variantSelections,
    }, h.deps)).toMatchObject({ ok: true });
    expect(h.calls[0]).toMatchObject({ productId: h.sibling.id, lines: [{ productId: h.sibling.id }, { productId: 'physical-1' }] });
  });
});

describe('checkout personalisation', () => {
  const condition = 'I understand a personalised item is made to my order.';
  const setting = { label: 'Add an engraving', description: 'Up to three lines.', inputLabel: 'Engraving text', maxLength: 20, condition };
  const recorded = (text: string) => ({ ...setting, text, requestedAt: '2026-10-08T12:00:00.000Z', conditionAcceptedAt: '2026-10-08T12:00:00.000Z' });
  const personalizedBundle = () => {
    const h = bundleCheckout();
    const printed = h.products[1];
    if (printed === undefined) throw new Error('Missing printed product');
    printed.personalization = setting;
    return { ...h, printed };
  };
  const start = async (h: ReturnType<typeof bundleCheckout>, personalizations: CheckoutPersonalizationRequest[] | undefined) => {
    const { createCheckoutSession } = await import('./checkout.js');
    return createCheckoutSession(tenant, 'https://workspace.example.com', {
      productId: product.id, salesLinkSlug: h.link.slug,
      ...(personalizations === undefined ? {} : { personalizations }),
    }, h.deps);
  };

  it('writes the typed text with the setting wording and server times into the snapshot line and keeps it out of the payment lines', async () => {
    const h = personalizedBundle();
    expect(await start(h, [{ productId: 'physical-1', text: '  For Alex  ', conditionAccepted: true }])).toMatchObject({ ok: true });
    expect(h.snapshots[0]?.lines[1]).toMatchObject({ productId: 'physical-1', grossCents: 2100, personalization: recorded('For Alex') });
    expect(h.snapshots[0]?.lines[0]).not.toHaveProperty('personalization');
    expect(h.calls[0]?.lines).toEqual([
      expect.not.objectContaining({ personalization: expect.anything() }),
      expect.not.objectContaining({ personalization: expect.anything() }),
    ]);
    expect(JSON.stringify(h.calls)).not.toContain('For Alex');
    expect(h.calls[0]).toMatchObject({ priceCents: 7000 });
  });

  it('keeps the snapshot wording when the seller later edits the setting', async () => {
    const h = personalizedBundle();
    await start(h, [{ productId: 'physical-1', text: 'For Alex', conditionAccepted: true }]);
    h.printed.personalization = { ...setting, label: 'Changed label', condition: 'A different condition.' };
    expect(h.snapshots[0]?.lines[1]?.personalization).toEqual(recorded('For Alex'));
  });

  it('leaves the request, the snapshot and the payment input unchanged when the buyer asks for nothing', async () => {
    const plain = bundleCheckout();
    const personalized = personalizedBundle();
    expect(await start(personalized, undefined)).toEqual(await start(plain, undefined));
    expect(personalized.snapshots).toEqual(plain.snapshots);
    expect(personalized.calls).toEqual(plain.calls);
    const empty = personalizedBundle();
    await start(empty, []);
    expect(empty.snapshots).toEqual(plain.snapshots);
    expect(empty.calls).toEqual(plain.calls);
  });

  it.each([
    ['a product outside the selection', [{ productId: 'other-product', text: 'Hi', conditionAccepted: true }]],
    ['a duplicate product', [{ productId: 'physical-1', text: 'Hi', conditionAccepted: true }, { productId: 'physical-1', text: 'Again', conditionAccepted: true }]],
    ['a product without a setting', [{ productId: product.id, text: 'Hi', conditionAccepted: true }]],
    ['an empty text', [{ productId: 'physical-1', text: '  ', conditionAccepted: true }]],
    ['a text over the limit', [{ productId: 'physical-1', text: 'x'.repeat(21), conditionAccepted: true }]],
    ['an unaccepted condition', [{ productId: 'physical-1', text: 'Hi', conditionAccepted: false }]],
  ])('refuses %s before any snapshot, coupon session, stock hold or payment session', async (_case, requests) => {
    const h = personalizedBundle();
    const held = trackPrintedItem(h.deps);
    const couponSessions = vi.fn(async () => undefined);
    h.deps.couponCheckoutSessions = { create: couponSessions, findById: async () => null, attachProviderSession: async () => undefined };
    expect(await start(h, requests)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.snapshots).toHaveLength(0);
    expect(h.calls).toHaveLength(0);
    expect(couponSessions).not.toHaveBeenCalled();
    expect(held.stock.reservations).toEqual([]);
  });

  it('checks the current setting of the chosen variant, not of the base product', async () => {
    const h = variantBundleCheckout();
    h.sibling.personalization = setting;
    const { createCheckoutSession } = await import('./checkout.js');
    const request = (productId: string) => createCheckoutSession(tenant, 'https://workspace.example.com', {
      productId: h.first.id, salesLinkSlug: h.link.slug, variantSelections: h.variantSelections,
      personalizations: [{ productId, text: 'For Alex', conditionAccepted: true }],
    }, h.deps);
    expect(await request(h.first.id)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.snapshots).toHaveLength(0);
    expect(await request(h.sibling.id)).toMatchObject({ ok: true });
    expect(h.snapshots[0]?.lines[0]).toMatchObject({ productId: h.sibling.id, personalization: recorded('For Alex') });
  });

  it('records a null acceptance time when the setting has no condition, even if the buyer ticked it', async () => {
    const h = personalizedBundle();
    h.printed.personalization = { ...setting, condition: null };
    await start(h, [{ productId: 'physical-1', text: 'For Alex', conditionAccepted: true }]);
    expect(h.snapshots[0]?.lines[1]?.personalization).toMatchObject({ condition: null, conditionAcceptedAt: null });
  });

  it('records the personalisation of a single-product checkout in its snapshot', async () => {
    const h = bundleCheckout();
    const single = { ...product, id: 'single-book', type: 'physical' as const, personalization: { ...setting, condition: null } };
    h.deps.products = { ...h.deps.products, findById: async (_tenantId, id) => id === single.id ? single : null };
    h.deps.prices = { ...h.deps.prices, listActiveByProducts: async () => [{ ...oneTimePrice, productId: single.id }], findById: async () => null };
    const { createCheckoutSession } = await import('./checkout.js');
    expect(await createCheckoutSession(tenant, 'https://workspace.example.com', {
      productId: single.id, personalizations: [{ productId: single.id, text: 'For Alex', conditionAccepted: false }],
    }, h.deps)).toMatchObject({ ok: true });
    expect(h.snapshots[0]?.lines[0]).toMatchObject({ productId: single.id, personalization: { text: 'For Alex', conditionAcceptedAt: null } });
    expect(JSON.stringify(h.calls)).not.toContain('For Alex');
  });

  it('refuses a personalisation on a subscription purchase before any snapshot or payment session', async () => {
    const h = bundleCheckout();
    const course = { ...product, id: 'course-sub', personalization: { ...setting, condition: null } };
    const monthly = { ...recurringPrice, productId: course.id };
    h.deps.products = { ...h.deps.products, findById: async (_tenantId, id) => id === course.id ? course : null };
    h.deps.prices = { ...h.deps.prices, findById: async (_tenantId, id) => id === monthly.id ? monthly : null };
    const { createCheckoutSession } = await import('./checkout.js');
    expect(await createCheckoutSession(tenant, 'https://workspace.example.com', {
      productId: course.id, priceId: monthly.id, personalizations: [{ productId: course.id, text: 'For Alex', conditionAccepted: false }],
    }, h.deps)).toMatchObject({ ok: false, error: { code: 'validation', message: 'A subscription purchase cannot carry a personalisation' } });
    expect(h.snapshots).toHaveLength(0);
    expect(h.calls).toHaveLength(0);
  });

  it('carries the personalisation on the pending order of a staff test purchase', async () => {
    const h = personalizedBundle();
    const pending: Order[] = [];
    h.deps.orders = { create: async (_tenantId, order) => { pending.push(order); }, completeTestCheckout: async () => null,
      list: async () => ({ orders: [], total: 0 }), revenueSince: async () => [], countSince: async () => 0, listPaidWithoutGrant: async () => [] };
    const { startCheckoutSession, validateCheckoutSelection } = await import('./checkout.js');
    const input = { productId: product.id, salesLinkSlug: h.link.slug, email: 'staff@example.test', personalizations: [{ productId: 'physical-1', text: 'For Alex', conditionAccepted: true }] };
    const selection = await validateCheckoutSelection(tenant.id, input, h.deps);
    if (!selection.ok) throw new Error('selection failed');
    expect(await startCheckoutSession(tenant, 'https://workspace.example.com', input, selection.value, h.deps, undefined, { mode: 'test', memberId: 'staff-member' }))
      .toMatchObject({ ok: true });
    expect(pending).toMatchObject([{ mode: 'test', status: 'pending', lines: [{ productId: product.id }, { productId: 'physical-1', personalization: recorded('For Alex') }] }]);
    expect(h.snapshots[0]?.lines[1]?.personalization).toEqual(recorded('For Alex'));
  });

  it('refuses the direct sales-link handoff for a link with a personalised product', async () => {
    const h = await directCheckout();
    const printed = h.products[1];
    if (printed === undefined) throw new Error('Missing printed product');
    printed.personalization = setting;
    expect(await h.start()).toMatchObject({ ok: false, error: { code: 'validation', message: 'This sales link requires the workspace checkout page' } });
    expect(h.calls).toHaveLength(0);
    expect(h.snapshots).toHaveLength(0);
  });
});

it.each(['single', 'cart', 'sales-link', 'subscription', 'direct-sales-link'] as const)(
  'known defect: leaves two unbound hosted sessions payable for repeated %s submissions', async (kind) => {
    const h = await directCheckout();
    const checkoutProductId = kind === 'cart' ? '00000000-0000-4000-8000-000000000001' : product.id;
    if (kind === 'cart') {
      const first = h.products[0];
      if (first === undefined) throw new Error('Missing product fixture');
      h.products[0] = { ...first, id: checkoutProductId };
    }
    let nextId = 0;
    h.deps.ids = { nextId: () => `checkout-record-${String(++nextId)}` };
    h.deps.prices.findById = async () => recurringPrice;
    const open = new Set<string>();
    const create = vi.spyOn(h.deps.payment, 'createCheckoutSession').mockImplementation(async () => {
      const sessionId = `cs_live_example_${String(open.size + 1)}`;
      open.add(sessionId);
      return ok({ sessionId, url: `https://checkout.example.test/${sessionId}` });
    });
    const expire = vi.spyOn(h.deps.payment, 'expireCheckoutSession').mockImplementation(async ({ sessionId }) => {
      open.delete(sessionId);
      return ok({ expired: true });
    });
    const { createCheckoutSession, startCheckoutSession } = await import('./checkout.js');
    const { validateCartSelection } = await import('./checkout-cart.js');
    const input = {
      productId: checkoutProductId, email: 'buyer@example.test',
      ...(kind === 'subscription' ? { priceId: recurringPrice.id } : {}),
      ...(kind === 'sales-link' ? { salesLinkSlug: h.link.slug } : {}),
    };
    const start = async () => {
      if (kind === 'direct-sales-link') return h.start();
      if (kind !== 'cart') return createCheckoutSession(tenant, 'https://workspace.example.test', input, h.deps);
      const selection = await validateCartSelection(tenant.id, { lines: [{ productId: checkoutProductId, quantity: 1 }], email: input.email }, h.deps);
      if (!selection.ok) return selection;
      return startCheckoutSession(tenant, 'https://workspace.example.test', input, selection.value, h.deps);
    };

    expect(await start()).toMatchObject({ ok: true });
    expect(await start()).toMatchObject({ ok: true });

    expect(create).toHaveBeenCalledTimes(2);
    expect(expire).not.toHaveBeenCalled();
    expect(open).toEqual(new Set(['cs_live_example_1', 'cs_live_example_2']));
    expect(h.snapshots.map((snapshot) => snapshot.providerSessionId)).toEqual([...open]);
    for (const [request] of create.mock.calls) {
      expect(request).not.toHaveProperty('inlineAttempt');
      expect(request).not.toHaveProperty('idempotencyKey');
    }
  },
);

const withElements = (deps: CheckoutDeps) => {
  deps.stripeElementsEnabled = true;
  deps.secretCrypto = {
    encrypt: (ciphertext) => ({ ciphertext, iv: 'iv', authTag: 'tag' }),
    decrypt: ({ ciphertext }) => ok(ciphertext),
  };
  deps.tenantSecrets.findByKey = async (_tenant, key) => ({ ...secret(key), ciphertext:
    key === 'stripe.publishableKey' ? 'tag:pk_live_example' : key === 'stripe.restrictedKey' ? 'rk_live_example' : 'other' });
  deps.checkoutInlineAttempts ??= createCheckoutInlineAttemptFake().repository;
  deps.clock ??= { nowIso: () => '2026-12-22T10:00:00.000Z' };
  return deps;
};

const attemptId = '7d1c2a40-5d43-4bd6-9a1e-3f0f4b8d2c11';
const inlineInput = { productId: product.id, inline: true, expectedMode: 'live' as const, inlinePublishableKey: 'pk_live_example', email: 'buyer@example.test', inlineAttemptId: attemptId };

it.each(['no key', 'different account', 'missing email', 'terms', 'shipping', 'policy disabled', 'rotated credential'])(
  'binds the hosted fallback to the attempt for %s', async (reason) => {
    const { startCheckoutSession } = await import('./checkout.js');
    const deps = withElements(checkoutDeps());
    const read = deps.tenantSecrets.findByKey;
    if (reason === 'rotated credential') {
      deps.tenantSecrets.findByKey = async (id, key) => key === 'stripe.restrictedKey'
        ? { ...secret(key), authTag: 'new-tag', ciphertext: 'rk_live_rotated' } : read(id, key);
    }
    if (reason === 'policy disabled') deps.stripeElementsEnabled = false;
    if (reason === 'no key') deps.tenantSecrets.findByKey = async (id, key) => key === 'stripe.publishableKey' ? null : read(id, key);
    const create = vi.spyOn(deps.payment, 'createCheckoutSession');
    const input = { ...inlineInput, ...(reason === 'missing email' ? { email: undefined } : {}),
      ...(reason === 'different account' ? { inlinePublishableKey: 'pk_live_different' } : {}) };
    const selected = reason === 'shipping' ? { ...product, deliveryMethod: 'shipping' as const } : product;
    const result = await startCheckoutSession(tenant, 'https://shop.example.test', input, { product: selected, price: oneTimePrice }, deps,
      undefined, undefined, reason === 'terms' ? { termsUrl: 'https://shop.example.test/terms', privacyUrl: 'https://shop.example.test/privacy', termsAcceptanceMessage: 'Accept terms' } : undefined);
    expect(result).toMatchObject({ ok: true, value: { url: 'https://checkout.stripe.test/default' } });
    const [request, credential] = create.mock.calls[0] ?? [];
    expect(request?.inline).toBeUndefined();
    expect(request?.inlineAttempt).toEqual({ id: attemptId, generation: 1 });
    expect(credential).toEqual({ restrictedKey: reason === 'rotated credential' ? 'rk_live_rotated' : 'rk_live_example' });
  },
);

it.each([true, false])('leaves attempt storage untouched for a hosted request without an attempt (inline enabled: %s)', async (enabled) => {
  const { createCheckoutSession } = await import('./checkout.js');
  const deps = withElements(checkoutDeps());
  deps.stripeElementsEnabled = enabled;
  const attempts = createCheckoutInlineAttemptFake();
  deps.checkoutInlineAttempts = attempts.repository;
  const touched = (['claim', 'retire', 'settle', 'record'] as const).map((method) => vi.spyOn(attempts.repository, method));
  const create = vi.spyOn(deps.payment, 'createCheckoutSession');
  expect(await createCheckoutSession(tenant, 'https://shop.example.test', { productId: product.id, email: 'buyer@example.test' }, deps))
    .toMatchObject({ ok: true, value: { url: 'https://checkout.stripe.test/default' } });
  for (const method of touched) expect(method).not.toHaveBeenCalled();
  expect(create.mock.calls[0]).toHaveLength(1);
  expect(create.mock.calls[0]?.[0]).not.toHaveProperty('inlineAttempt');
  expect(create.mock.calls[0]?.[0]).not.toHaveProperty('idempotencyKey');
});

it('refuses an attempt it cannot bind to the workspace payment account', async () => {
  const { createCheckoutSession } = await import('./checkout.js');
  const deps = withElements(checkoutDeps());
  deps.paymentSource = { read: async () => ({ source: 'organization', keyPresent: true, webhookReady: true, keyMode: 'live' }) };
  const create = vi.spyOn(deps.payment, 'createCheckoutSession');
  expect(await createCheckoutSession(tenant, 'https://shop.example.test', inlineInput, deps))
    .toMatchObject({ ok: false, error: { code: 'conflict', message: 'This checkout can no longer continue here; reload the page' } });
  expect(create).not.toHaveBeenCalled();
});

const paidCoupon: Coupon = { ...freeCoupon, id: 'coupon-paid', code: 'SAVE', value: 10 };

it.each([
  ...(['inline', 'hosted', 'coupon-discounted inline'] as const).flatMap((kind) => (['restricted key', 'webhook secret', 'readable key'] as const).map((missing) => [kind, missing] as const)),
])('refuses a %s request naming an attempt as unconfigured, before claiming it, when the workspace has no %s', async (kind, missing) => {
  const { createCheckoutSession } = await import('./checkout.js');
  const deps = withElements(checkoutDeps());
  const ensurePromotion = vi.fn(async () => ok({ stripeCouponId: 'stripe-coupon', stripePromotionCodeId: 'promotion-save' }));
  deps.payment.ensureCouponPromotion = ensurePromotion;
  deps.coupons = { findByCode: async () => paidCoupon, findById: async () => paidCoupon, cacheStripeIds: async () => paidCoupon };
  deps.couponRedemptions = { counts: async () => ({ total: 0, member: 0 }), createOrderAndClaim: async () => true };
  deps.couponCheckoutSessions = { create: async () => undefined, attachProviderSession: async () => undefined, findById: async () => null };
  deps.priceHistory = { lowestSince: async (_, history) => history.currentAmountCents };
  deps.ids = { nextId: () => 'coupon-session-1' };
  const attempts = createCheckoutInlineAttemptFake();
  deps.checkoutInlineAttempts = attempts.repository;
  const read = deps.tenantSecrets.findByKey;
  deps.tenantSecrets.findByKey = async (id, key) => {
    if (missing === 'restricted key' && key === 'stripe.restrictedKey') return null;
    if (missing === 'webhook secret' && key === 'stripe.webhookSecret') return null;
    return read(id, key);
  };
  if (missing === 'readable key') deps.secretCrypto = { encrypt: (ciphertext) => ({ ciphertext, iv: 'iv', authTag: 'tag' }), decrypt: () => err(validation('Unreadable secret')) };
  const claim = vi.spyOn(attempts.repository, 'claim');
  const create = vi.spyOn(deps.payment, 'createCheckoutSession');
  const input = kind === 'hosted' ? { ...inlineInput, inline: undefined } : kind === 'inline' ? inlineInput : { ...inlineInput, couponCode: 'SAVE' };
  expect(await createCheckoutSession(tenant, 'https://shop.example.test', input, deps))
    .toEqual(err(validation('Stripe is not configured for this tenant')));
  expect(ensurePromotion).not.toHaveBeenCalled();
  expect(claim).not.toHaveBeenCalled();
  expect(attempts.rowOf(tenant.id, attemptId)).toBeUndefined();
  expect(create).not.toHaveBeenCalled();
});

it('pins the verified tenant credential, never projects live into test and rejects drift before creation', async () => {
  const { getPaymentConfig, createCheckoutSession } = await import('./checkout.js');
  const deps = withElements(checkoutDeps());
  const create = vi.spyOn(deps.payment, 'createCheckoutSession').mockResolvedValue(ok({ clientSecret: 'client', sessionId: 'cs_live_one' }));
  expect(await getPaymentConfig(tenant.id, deps)).toMatchObject({ value: { stripePublishableKey: 'pk_live_example' } });
  expect(await getPaymentConfig(tenant.id, deps, 'test')).not.toHaveProperty('value.stripePublishableKey');
  expect(await createCheckoutSession(tenant, 'https://shop.example.test', { ...inlineInput, expectedMode: 'test' }, deps)).toMatchObject({ ok: false });
  expect(create).not.toHaveBeenCalled();
  expect(await createCheckoutSession(tenant, 'https://shop.example.test', inlineInput, deps)).toMatchObject({ value: { clientSecret: 'client' } });
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ inline: true, successUrl: expect.stringContaining('session_id={CHECKOUT_SESSION_ID}') }), { restrictedKey: 'rk_live_example' });
});

it('refuses a hosted checkout that expects test mode where the session resolves live and accepts one that names no mode', async () => {
  const { createCheckoutSession } = await import('./checkout.js');
  const deps = checkoutDeps();
  const create = vi.spyOn(deps.payment, 'createCheckoutSession').mockResolvedValue(ok({ url: 'https://checkout.stripe.test/live', sessionId: 'cs_live_one' }));
  const hosted = { productId: product.id, email: 'buyer@example.test' };
  expect(await createCheckoutSession(tenant, 'https://shop.example.test', { ...hosted, expectedMode: 'test' }, deps))
    .toEqual({ ok: false, error: expect.objectContaining({ code: 'validation', message: CHECKOUT_MODE_CHANGED_MESSAGE }) });
  expect(create).not.toHaveBeenCalled();
  expect(await createCheckoutSession(tenant, 'https://shop.example.test', hosted, deps)).toMatchObject({ ok: true });
  expect(create).toHaveBeenCalledOnce();
});

describe('inline checkout attempts', () => {
  const liveKey = { restrictedKey: 'rk_live_example' };
  const keyVersion = 'stripe.restrictedKey:2026-07-14T10:00:00.000Z';
  const startedAt = '2026-12-22T10:00:00.000Z';
  const hostedInput = { ...inlineInput, inline: undefined };
  const replaced = { ok: false, error: { code: 'conflict', message: 'This checkout was replaced by a newer one' } };
  const inProgress = { ok: false, error: { code: 'conflict', message: 'A payment for this checkout is already in progress' } };
  type SessionResponse = { sessionId: string; url?: string; clientSecret?: string };
  const claimedSession = (sessionId: string | null) => ({ claimedAt: startedAt, mode: 'live' as const, keyVersion, sessionId });

  interface Gate { arrive: () => void; released: Promise<void> }
  const gate = (queue: Gate[]) => {
    let arrive: () => void = () => undefined;
    let release: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => { arrive = () => resolve(); });
    const released = new Promise<void>((resolve) => { release = () => resolve(); });
    queue.push({ arrive: () => arrive(), released });
    return { arrived, release: () => release() };
  };
  const pass = async (queue: Gate[]) => {
    const next = queue.shift();
    if (next === undefined) return;
    next.arrive();
    await next.released;
  };

  const attemptHarness = () => {
    const deps = withElements(checkoutDeps());
    const attempts = createCheckoutInlineAttemptFake();
    deps.checkoutInlineAttempts = attempts.repository;
    let now = Date.parse(startedAt);
    deps.clock = { nowIso: () => new Date(now).toISOString() };
    const provider = new Map<string, { generation: number; createdAt: number; expiresAt: number }>();
    const returned: string[] = [];
    const gates: { request: Gate[]; create: Gate[]; record: Gate[]; sweep: Gate[] } = { request: [], create: [], record: [], sweep: [] };
    const record = attempts.repository.record;
    vi.spyOn(attempts.repository, 'record').mockImplementation(async (...args) => {
      const recorded = await record(...args);
      await pass(gates.record);
      return recorded;
    });
    let created = 0;
    let reshapeNext: ((response: SessionResponse) => SessionResponse) | undefined;
    const create = vi.spyOn(deps.payment, 'createCheckoutSession').mockImplementation(async (input) => {
      await pass(gates.request);
      created += 1;
      const sessionId = `cs_live_${String(created)}`;
      provider.set(sessionId, {
        generation: input.inlineAttempt?.generation ?? 0, createdAt: now, expiresAt: Date.parse(input.expiresAt ?? '2026-12-23T10:00:00.000Z'),
      });
      await pass(gates.create);
      const response = input.inline === true ? { clientSecret: `${sessionId}_secret`, sessionId } : { url: `https://checkout.stripe.test/${sessionId}`, sessionId };
      const shape = reshapeNext;
      reshapeNext = undefined;
      return ok(shape === undefined ? response : shape(response));
    });
    const expire = vi.spyOn(deps.payment, 'expireCheckoutSession').mockImplementation(async ({ sessionId }) => {
      provider.delete(sessionId);
      return ok({ expired: true });
    });
    const sweep = vi.fn<NonNullable<PaymentProvider['expireOpenInlineSessions']>>(async ({ beforeGeneration, createdSince }) => {
      await pass(gates.sweep);
      const older = [...provider]
        .filter(([, session]) => session.generation < beforeGeneration && session.createdAt >= Date.parse(createdSince))
        .map(([sessionId]) => sessionId);
      for (const sessionId of older) provider.delete(sessionId);
      return ok({ expired: older.length });
    });
    deps.payment.expireOpenInlineSessions = sweep;
    const openSessions = () => [...provider].filter(([, session]) => now < session.expiresAt).map(([sessionId]) => sessionId);
    const start = async (input: CheckoutSessionInput) => {
      const { createCheckoutSession } = await import('./checkout.js');
      const result = await createCheckoutSession(tenant, 'https://shop.example.test', input, deps);
      const sessionId = result.ok ? result.value.clientSecret?.replace(/_secret$/, '') ?? result.value.url?.replace('https://checkout.stripe.test/', '') : undefined;
      if (sessionId !== undefined) returned.push(sessionId);
      return result;
    };
    const retire = async (generation: number) => {
      const { retireCheckoutInlineAttempt } = await import('./checkout.js');
      return retireCheckoutInlineAttempt(tenant.id, { attemptId, generation }, deps);
    };
    return {
      deps, attempts, create, expire, sweep, returned, start, retire, openSessions,
      payable: () => returned.filter((sessionId) => openSessions().includes(sessionId)),
      pauseRequest: () => gate(gates.request),
      pauseCreation: () => gate(gates.create),
      pauseAfterRecord: () => gate(gates.record),
      pauseSweep: () => gate(gates.sweep),
      advance: (ms: number) => { now += ms; },
      answerNext: (shape: (response: SessionResponse) => SessionResponse) => { reshapeNext = shape; },
      loseNextRecord: () => {
        vi.spyOn(attempts.repository, 'record').mockRejectedValueOnce(new Error('connection lost'));
        expire.mockRejectedValueOnce(new Error('connection lost'));
      },
    };
  };
  const inputs = { inline: inlineInput, hosted: hostedInput };
  const orders = [['inline', 'hosted'], ['hosted', 'inline'], ['inline', 'inline'], ['hosted', 'hosted']] as const;

  it('expires the payable session of the attempt before replacing it and keys each creation by generation', async () => {
    const h = attemptHarness();
    expect(await h.start(inlineInput)).toMatchObject({ ok: true, value: { clientSecret: 'cs_live_1_secret', inlineGeneration: 1 } });
    expect(h.expire).not.toHaveBeenCalled();
    expect(await h.start({ ...inlineInput, email: 'changed@example.test' })).toMatchObject({ ok: true, value: { clientSecret: 'cs_live_2_secret', inlineGeneration: 2 } });
    expect(h.expire).toHaveBeenCalledExactlyOnceWith({ tenantId: tenant.id, sessionId: 'cs_live_1', mode: 'live' }, liveKey);
    expect(h.create.mock.calls.map(([input]) => [input.idempotencyKey, input.inlineAttempt])).toEqual([
      [`inline-checkout:${tenant.id}:${attemptId}:1`, { id: attemptId, generation: 1 }],
      [`inline-checkout:${tenant.id}:${attemptId}:2`, { id: attemptId, generation: 2 }],
    ]);
    expect(h.attempts.rowOf(tenant.id, attemptId)).toEqual({ generation: 2, session: claimedSession('cs_live_2') });
    expect(h.payable()).toEqual(['cs_live_2']);
  });

  it.each([
    ['without a client secret', ({ sessionId }: SessionResponse) => ({ sessionId })],
    ['with a URL', (response: SessionResponse) => ({ ...response, url: 'https://checkout.stripe.test/cs_live_1' })],
  ] as const)('refuses an inline session response %s whose expiry fails, returns nothing payable and expires it at the next request', async (_shape, shape) => {
    const h = attemptHarness();
    h.answerNext(shape);
    h.expire.mockRejectedValueOnce(new Error('Stripe unavailable'));
    expect(await h.start(inlineInput)).toEqual(err(validation('Invalid checkout session response')));
    expect(h.expire).toHaveBeenCalledExactlyOnceWith({ tenantId: tenant.id, sessionId: 'cs_live_1', mode: 'live' }, liveKey);
    expect(h.attempts.rowOf(tenant.id, attemptId)).toEqual({ generation: 1, session: claimedSession(null) });
    expect(h.openSessions()).toEqual(['cs_live_1']);
    expect(h.payable()).toEqual([]);
    expect(await h.start(inlineInput)).toMatchObject({ ok: true, value: { clientSecret: 'cs_live_2_secret', inlineGeneration: 2 } });
    expect(h.openSessions()).toEqual(['cs_live_2']);
    expect(h.payable()).toEqual(['cs_live_2']);
  });

  it.each(orders)('expires the returned %s session before a later %s request returns another', async (first, second) => {
    const h = attemptHarness();
    expect(await h.start(inputs[first])).toMatchObject({ ok: true });
    expect(await h.start(inputs[second])).toMatchObject({ ok: true });
    expect(h.returned).toEqual(['cs_live_1', 'cs_live_2']);
    expect(h.openSessions()).toEqual(['cs_live_2']);
  });

  it.each(orders)('leaves one payable session when a %s request is overtaken during creation by a %s request', async (first, second) => {
    const h = attemptHarness();
    const held = h.pauseCreation();
    const overtaken = h.start(inputs[first]);
    await held.arrived;
    expect(await h.start(inputs[second])).toMatchObject({ ok: true });
    expect(h.payable()).toEqual(['cs_live_2']);
    held.release();
    expect(await overtaken).toMatchObject(replaced);
    expect(h.returned).toEqual(['cs_live_2']);
    expect(h.openSessions()).toEqual(['cs_live_2']);
  });

  it.each(orders)('returns a %s session recorded before a %s request overtook it only after that request has expired it', async (first, second) => {
    const h = attemptHarness();
    const recorded = h.pauseAfterRecord();
    const overtaken = h.start(inputs[first]);
    await recorded.arrived;
    expect(h.attempts.rowOf(tenant.id, attemptId)).toEqual({ generation: 1, session: claimedSession('cs_live_1') });
    expect(await h.start(inputs[second])).toMatchObject({ ok: true });
    expect(h.expire).toHaveBeenCalledExactlyOnceWith({ tenantId: tenant.id, sessionId: 'cs_live_1', mode: 'live' }, liveKey);
    recorded.release();
    expect(await overtaken).toMatchObject({ ok: true });
    expect(h.returned).toEqual(['cs_live_2', 'cs_live_1']);
    expect(h.openSessions()).toEqual(['cs_live_2']);
    expect(h.payable()).toEqual(['cs_live_2']);
  });

  it.each(orders)('refuses to record a %s session once a %s request has claimed, even before that sweep ends', async (first, second) => {
    const h = attemptHarness();
    const creating = h.pauseCreation();
    const overtaken = h.start(inputs[first]);
    await creating.arrived;
    const sweeping = h.pauseSweep();
    const newer = h.start(inputs[second]);
    await sweeping.arrived;
    creating.release();
    expect(await overtaken).toMatchObject(replaced);
    sweeping.release();
    expect(await newer).toMatchObject({ ok: true });
    expect(h.returned).toEqual(['cs_live_2']);
    expect(h.openSessions()).toEqual(['cs_live_2']);
  });

  const expiryFailures = ['is refused', 'throws'] as const;
  const failOwnExpiry = (h: ReturnType<typeof attemptHarness>, failure: (typeof expiryFailures)[number]) => {
    if (failure === 'throws') h.expire.mockRejectedValueOnce(new Error('connection lost'));
    else h.expire.mockResolvedValueOnce(err(validation('Stripe could not expire the session')));
  };
  const overtakeBeforeCreation = async (h: ReturnType<typeof attemptHarness>, first: keyof typeof inputs, second: keyof typeof inputs, failure: (typeof expiryFailures)[number]) => {
    const slow = h.pauseRequest();
    const overtaken = h.start(inputs[first]);
    await slow.arrived;
    expect(await h.start(inputs[second])).toMatchObject({ ok: true, value: second === 'inline' ? { inlineGeneration: 2 } : {} });
    failOwnExpiry(h, failure);
    slow.release();
    expect(await overtaken).toMatchObject(replaced);
    expect(h.returned).toEqual(['cs_live_1']);
    expect(h.openSessions()).toEqual(['cs_live_1', 'cs_live_2']);
  };
  const leftoverCases = orders.flatMap(([first, second]) => expiryFailures.map((failure) => [first, second, failure] as const));

  it.each(leftoverCases)('expires the unreturned session of a %s request overtaken by a %s request before it existed, whose own expiry %s, at the next request', async (first, second, failure) => {
    const h = attemptHarness();
    await overtakeBeforeCreation(h, first, second, failure);
    expect(await h.start(inputs[first])).toMatchObject({ ok: true });
    expect(h.returned).toEqual(['cs_live_1', 'cs_live_3']);
    expect(h.openSessions()).toEqual(['cs_live_3']);
  });

  it.each(leftoverCases)('expires the unreturned session of a %s request overtaken by a %s request before it existed, whose own expiry %s, at the retire', async (first, second, failure) => {
    const h = attemptHarness();
    await overtakeBeforeCreation(h, first, second, failure);
    expect(await h.retire(2)).toEqual(ok({ retired: true }));
    expect(h.openSessions()).toEqual([]);
  });

  it('lets a late sweep of an overtaken request expire only generations older than its own claim', async () => {
    const h = attemptHarness();
    h.loseNextRecord();
    await expect(h.start(inlineInput)).rejects.toThrow('connection lost');
    expect(h.openSessions()).toEqual(['cs_live_1']);
    const late = h.pauseSweep();
    const overtaken = h.start(inlineInput);
    await late.arrived;
    expect(await h.start(hostedInput)).toMatchObject({ ok: true, value: { url: 'https://checkout.stripe.test/cs_live_2' } });
    expect(h.openSessions()).toEqual(['cs_live_2']);
    late.release();
    expect(await overtaken).toMatchObject(replaced);
    expect(h.sweep.mock.calls.map(([input]) => input.beforeGeneration)).toEqual([2, 3]);
    expect(h.payable()).toEqual(['cs_live_2']);
    expect(h.create).toHaveBeenCalledTimes(2);
  });

  it('refuses a new session while the previous one cannot be expired and keeps it recorded', async () => {
    const h = attemptHarness();
    await h.start(inlineInput);
    h.expire.mockResolvedValue(err(validation('Checkout session is complete')));
    expect(await h.start(inlineInput)).toMatchObject(inProgress);
    expect(h.create).toHaveBeenCalledOnce();
    expect(h.attempts.rowOf(tenant.id, attemptId)?.session).toEqual(claimedSession('cs_live_1'));
    expect(h.payable()).toEqual(['cs_live_1']);
  });

  it.each([['inline', inlineInput], ['hosted', hostedInput]] as const)('caps every %s session bound to the attempt at one hour from its claim', async (_kind, input) => {
    const h = attemptHarness();
    await h.start(input);
    expect(h.create.mock.calls[0]?.[0].expiresAt).toBe('2026-12-22T11:00:00.000Z');
  });

  it.each(['never arrived', 'answer lost', 'expiry failed', 'already retired'] as const)('creates a fresh inline generation on the same attempt after best-effort retirement: %s', async (outcome) => {
    const h = attemptHarness();
    expect(await h.start(inlineInput)).toMatchObject({ ok: true, value: { clientSecret: 'cs_live_1_secret', inlineGeneration: 1 } });
    if (outcome === 'answer lost' || outcome === 'already retired') expect(await h.retire(1)).toEqual(ok({ retired: true }));
    if (outcome === 'expiry failed') {
      h.expire.mockRejectedValueOnce(new Error('Answer lost'));
      await expect(h.retire(1)).rejects.toThrow('Answer lost');
    }
    if (outcome === 'expiry failed' || outcome === 'already retired') expect(await h.retire(1)).toEqual(ok({ retired: false }));
    const generation = outcome === 'never arrived' ? 2 : 3;
    expect(await h.start(inlineInput)).toMatchObject({ ok: true, value: { clientSecret: 'cs_live_2_secret', inlineGeneration: generation } });
    expect(h.create.mock.calls.map(([input]) => input.inlineAttempt)).toEqual([
      { id: attemptId, generation: 1 }, { id: attemptId, generation },
    ]);
    expect(h.openSessions()).toEqual(['cs_live_2']);
    expect(h.payable()).toEqual(['cs_live_2']);
    expect(await h.retire(1)).toEqual(ok({ retired: false }));
    expect(h.openSessions()).toEqual(['cs_live_2']);
  });

  it('retires only the generation the client holds and only within its workspace', async () => {
    const h = attemptHarness();
    expect(await h.retire(1)).toEqual(ok({ retired: false }));
    await h.start(inlineInput);
    const { retireCheckoutInlineAttempt } = await import('./checkout.js');
    expect(await retireCheckoutInlineAttempt('tenant-b', { attemptId, generation: 1 }, h.deps)).toEqual(ok({ retired: false }));
    expect(h.expire).not.toHaveBeenCalled();
    expect(h.attempts.rowOf(tenant.id, attemptId)?.session).toEqual(claimedSession('cs_live_1'));
    expect(await h.retire(1)).toEqual(ok({ retired: true }));
    expect(h.expire).toHaveBeenCalledExactlyOnceWith({ tenantId: tenant.id, sessionId: 'cs_live_1', mode: 'live' }, liveKey);
    expect(h.attempts.rowOf(tenant.id, attemptId)?.session).toEqual(claimedSession(null));
    expect(h.openSessions()).toEqual([]);
    expect(await h.retire(2)).toEqual(ok({ retired: false }));
    expect(await retireCheckoutInlineAttempt(tenant.id, { attemptId: 'not-a-uuid', generation: 1 }, h.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('retires a session still being created so the overtaken request expires its own', async () => {
    const h = attemptHarness();
    const held = h.pauseCreation();
    const pending = h.start(inlineInput);
    await held.arrived;
    expect(await h.retire(1)).toEqual(ok({ retired: false }));
    expect(h.openSessions()).toEqual([]);
    held.release();
    expect(await pending).toMatchObject(replaced);
    expect(h.returned).toEqual([]);
  });

  const closes = {
    retire: (h: ReturnType<typeof attemptHarness>) => h.retire(1),
    'free order': async (h: ReturnType<typeof attemptHarness>) => {
      const find = h.deps.products.findById;
      h.deps.products.findById = async (tenantId, id) => id === 'free-1' ? { ...product, id, priceCents: 0 } : find(tenantId, id);
      const list = h.deps.prices.listActiveByProducts;
      h.deps.prices.listActiveByProducts = async (...input) => [...await list(...input),
        { ...oneTimePrice, id: 'price-free-1', productId: 'free-1', amountCents: 0 }];
      return h.start({ productId: 'free-1', email: 'buyer@example.test', inlineAttemptId: attemptId });
    },
  };

  it.each(Object.entries(closes).flatMap(([name, close]) => expiryFailures.map((failure) => [name, failure, close] as const)))(
    'expires at the next request a session that arrives minutes after a %s closed its attempt and whose own expiry %s',
    async (_name, failure, close) => {
      const h = attemptHarness();
      const requested = h.pauseRequest();
      const late = h.start(inlineInput);
      await requested.arrived;
      expect(await close(h)).toMatchObject({ ok: true });
      expect(h.attempts.rowOf(tenant.id, attemptId)).toEqual({ generation: 2, session: claimedSession(null) });
      h.advance(20 * 60 * 1000);
      failOwnExpiry(h, failure);
      requested.release();
      expect(await late).toMatchObject(replaced);
      expect(h.openSessions()).toEqual(['cs_live_1']);
      expect(h.payable()).toEqual([]);
      h.sweep.mockClear();
      expect(await h.start(inlineInput)).toMatchObject({ ok: true, value: { clientSecret: 'cs_live_2_secret', inlineGeneration: 3 } });
      expect(h.sweep).toHaveBeenCalledExactlyOnceWith({
        mode: 'live', tenantId: tenant.id, inlineAttemptId: attemptId, createdSince: '2026-12-22T09:45:00.000Z', beforeGeneration: 3,
      }, liveKey);
      expect(h.openSessions()).toEqual(['cs_live_2']);
      expect(h.payable()).toEqual(['cs_live_2']);
    },
  );

  it('sweeps from the claim of the replaced session, not from the clock of the replacing request', async () => {
    const h = attemptHarness();
    h.loseNextRecord();
    await expect(h.start(inlineInput)).rejects.toThrow('connection lost');
    h.advance(40 * 60 * 1000);
    const requested = h.pauseRequest();
    const late = h.start(inlineInput);
    await requested.arrived;
    h.advance(10 * 60 * 1000);
    h.expire.mockRejectedValueOnce(new Error('connection lost'));
    expect(await h.start(inlineInput)).toMatchObject({ ok: true, value: { clientSecret: 'cs_live_2_secret', inlineGeneration: 3 } });
    expect(h.sweep.mock.calls.map(([query]) => [query.createdSince, query.beforeGeneration])).toEqual([
      ['2026-12-22T09:45:00.000Z', 2],
      ['2026-12-22T10:25:00.000Z', 3],
    ]);
    expect(h.openSessions()).toEqual(['cs_live_2']);
    requested.release();
    expect(await late).toMatchObject(replaced);
    expect(h.openSessions()).toEqual(['cs_live_2', 'cs_live_3']);
    expect(h.payable()).toEqual(['cs_live_2']);
    h.advance(5 * 60 * 1000);
    expect(await h.start(hostedInput)).toMatchObject({ ok: true, value: { url: 'https://checkout.stripe.test/cs_live_4' } });
    expect(h.sweep.mock.calls.at(-1)?.[0]).toMatchObject({ createdSince: '2026-12-22T10:35:00.000Z', beforeGeneration: 4 });
    expect(h.openSessions()).toEqual(['cs_live_4']);
    expect(h.payable()).toEqual(['cs_live_4']);
  });

  it('ignores a late retire of an older session once a newer one exists', async () => {
    const h = attemptHarness();
    await h.start(inlineInput);
    expect(await h.start(inlineInput)).toMatchObject({ value: { inlineGeneration: 2 } });
    expect(await h.retire(1)).toEqual(ok({ retired: false }));
    expect(h.expire).toHaveBeenCalledExactlyOnceWith({ tenantId: tenant.id, sessionId: 'cs_live_1', mode: 'live' }, liveKey);
    expect(h.attempts.rowOf(tenant.id, attemptId)?.session).toEqual(claimedSession('cs_live_2'));
  });

  it('refuses to retire a session that can no longer be expired and keeps refusing the hosted fallback', async () => {
    const h = attemptHarness();
    await h.start(inlineInput);
    h.expire.mockResolvedValue(err(validation('Checkout session is complete')));
    expect(await h.retire(1)).toMatchObject(inProgress);
    expect(await h.start(hostedInput)).toMatchObject(inProgress);
    expect(h.create).toHaveBeenCalledOnce();
  });

  it('expires the inline session before the hosted fallback when the retire never arrived', async () => {
    const h = attemptHarness();
    await h.start(inlineInput);
    h.create.mockImplementationOnce(async (input) => {
      expect(h.expire).toHaveBeenCalledExactlyOnceWith({ tenantId: tenant.id, sessionId: 'cs_live_1', mode: 'live' }, liveKey);
      expect(input.inline).toBeUndefined();
      expect(input.inlineAttempt).toEqual({ id: attemptId, generation: 2 });
      return ok({ url: 'https://checkout.stripe.test/hosted', sessionId: 'cs_live_hosted' });
    });
    expect(await h.start(hostedInput)).toEqual(ok({ url: 'https://checkout.stripe.test/hosted', free: false }));
    expect(h.attempts.rowOf(tenant.id, attemptId)?.session).toEqual(claimedSession('cs_live_hosted'));
  });

  it('expires its own session and gives none to the buyer when recording it throws', async () => {
    const h = attemptHarness();
    vi.spyOn(h.attempts.repository, 'record').mockRejectedValueOnce(new Error('connection lost'));
    await expect(h.start(inlineInput)).rejects.toThrow('connection lost');
    expect(h.expire).toHaveBeenCalledExactlyOnceWith({ tenantId: tenant.id, sessionId: 'cs_live_1', mode: 'live' }, liveKey);
    expect(h.openSessions()).toEqual([]);
    expect(h.returned).toEqual([]);
  });

  it('sweeps a created but unrecorded session before creating the next one', async () => {
    const h = attemptHarness();
    h.loseNextRecord();
    await expect(h.start(inlineInput)).rejects.toThrow('connection lost');
    expect(h.attempts.rowOf(tenant.id, attemptId)).toEqual({ generation: 1, session: claimedSession(null) });
    expect(h.openSessions()).toEqual(['cs_live_1']);
    expect(await h.start(inlineInput)).toMatchObject({ ok: true, value: { clientSecret: 'cs_live_2_secret', inlineGeneration: 2 } });
    expect(h.sweep).toHaveBeenCalledExactlyOnceWith({
      mode: 'live', tenantId: tenant.id, inlineAttemptId: attemptId, createdSince: '2026-12-22T09:45:00.000Z', beforeGeneration: 2,
    }, liveKey);
    expect(h.openSessions()).toEqual(['cs_live_2']);
    expect(h.attempts.rowOf(tenant.id, attemptId)).toEqual({ generation: 2, session: claimedSession('cs_live_2') });
  });

  it('refuses a new session while an unrecorded one cannot be swept', async () => {
    const h = attemptHarness();
    h.loseNextRecord();
    await expect(h.start(inlineInput)).rejects.toThrow('connection lost');
    h.sweep.mockResolvedValue(err(validation('Too many open checkout sessions to search')));
    expect(await h.start(inlineInput)).toMatchObject(inProgress);
    expect(await h.start(hostedInput)).toMatchObject(inProgress);
    expect(h.create).toHaveBeenCalledOnce();
    expect(h.openSessions()).toEqual(['cs_live_1']);
  });

  const credentialChanges = {
    removed: (deps: CheckoutDeps) => {
      const read = deps.tenantSecrets.findByKey;
      deps.tenantSecrets.findByKey = async (id, key) => key === 'stripe.restrictedKey' ? null : read(id, key);
    },
    undecryptable: (deps: CheckoutDeps) => {
      const read = deps.tenantSecrets.findByKey;
      deps.tenantSecrets.findByKey = async (id, key) => key === 'stripe.restrictedKey' ? { ...secret(key), ciphertext: 'damaged' } : read(id, key);
      deps.secretCrypto = {
        encrypt: (ciphertext) => ({ ciphertext, iv: 'iv', authTag: 'tag' }),
        decrypt: ({ ciphertext }) => ciphertext === 'damaged' ? err(validation('Secret cannot be decrypted')) : ok(ciphertext),
      };
    },
    'replaced by another account': (deps: CheckoutDeps) => {
      const read = deps.tenantSecrets.findByKey;
      deps.tenantSecrets.findByKey = async (id, key) => key === 'stripe.restrictedKey'
        ? { ...secret(key), updatedAt: '2026-12-22T10:05:00.000Z', ciphertext: 'rk_live_other', iv: 'iv-2', authTag: 'tag-2' } : read(id, key);
    },
    'saved again': (deps: CheckoutDeps) => {
      const read = deps.tenantSecrets.findByKey;
      deps.tenantSecrets.findByKey = async (id, key) => key === 'stripe.restrictedKey'
        ? { ...secret(key), updatedAt: '2026-12-22T10:05:00.000Z', ciphertext: 'rk_live_example', iv: 'iv-2', authTag: 'tag-2' } : read(id, key);
    },
  };
  const changeNames = ['removed', 'undecryptable', 'replaced by another account', 'saved again'] as const;
  const changes = changeNames.flatMap((change) => [[change, 'recorded'], [change, 'unrecorded']] as const);

  it.each(changes)('keeps the attempt in progress when its credential was %s (%s session)', async (change, state) => {
    const h = attemptHarness();
    if (state === 'unrecorded') {
      h.loseNextRecord();
      await expect(h.start(inlineInput)).rejects.toThrow('connection lost');
    } else {
      await h.start(inlineInput);
    }
    h.expire.mockClear();
    credentialChanges[change](h.deps);
    expect(await h.retire(1)).toMatchObject(inProgress);
    expect(await h.start(hostedInput)).toMatchObject({ ok: false });
    expect(await h.start(inlineInput)).toMatchObject({ ok: false });
    expect(h.expire).not.toHaveBeenCalled();
    expect(h.sweep).not.toHaveBeenCalled();
    expect(h.create).toHaveBeenCalledOnce();
    expect(h.attempts.rowOf(tenant.id, attemptId)?.session).toEqual(claimedSession(state === 'recorded' ? 'cs_live_1' : null));
    expect(h.openSessions()).toEqual(['cs_live_1']);
  });

  const replacements = (['replaced by another account', 'saved again'] as const).flatMap((change) => [[change, 'recorded'], [change, 'unrecorded']] as const);

  it.each(replacements)('continues without the provider once the credential was %s and every %s session of the claim has expired', async (change, state) => {
    const h = attemptHarness();
    if (state === 'unrecorded') {
      h.loseNextRecord();
      await expect(h.start(inlineInput)).rejects.toThrow('connection lost');
    } else {
      await h.start(inlineInput);
    }
    h.expire.mockClear();
    credentialChanges[change](h.deps);
    h.advance(75 * 60 * 1000 - 1);
    expect(await h.start(hostedInput)).toMatchObject(inProgress);
    h.advance(1);
    expect(h.openSessions()).toEqual([]);
    expect(await h.start(hostedInput)).toMatchObject({ ok: true, value: { url: 'https://checkout.stripe.test/cs_live_2' } });
    expect(h.expire).not.toHaveBeenCalled();
    expect(h.sweep).not.toHaveBeenCalled();
    expect(h.create.mock.calls[1]?.[1]).toEqual({ restrictedKey: change === 'saved again' ? 'rk_live_example' : 'rk_live_other' });
    expect(h.payable()).toEqual(['cs_live_2']);
  });

  it.each([
    ['live', 'test', 'with'], ['live', 'test', 'without'], ['test', 'live', 'with'], ['test', 'live', 'without'],
  ] as const)('releases a %s session for a %s request only %s the key of the mode it was created in', async (from, to, key) => {
    const h = attemptHarness();
    const read = h.deps.tenantSecrets.findByKey;
    const keys = { live: 'stripe.restrictedKey', test: 'stripe.testRestrictedKey' } as const;
    const restrictedKeys = { live: 'rk_live_example', test: 'rk_test_example' } as const;
    const storeKeys = (stored: readonly StripeMode[]) => {
      h.deps.tenantSecrets.findByKey = async (id, name) => {
        const mode = name === keys.test ? 'test' : name === keys.live ? 'live' : null;
        if (mode === null) return read(id, name);
        return stored.includes(mode) ? { ...secret(name), ciphertext: restrictedKeys[mode] } : null;
      };
    };
    storeKeys(['live', 'test']);
    h.deps.orders = { create: async () => undefined, completeTestCheckout: async () => null,
      list: async () => ({ orders: [], total: 0 }), revenueSince: async () => [], countSince: async () => 0, listPaidWithoutGrant: async () => [] };
    h.deps.ids = { nextId: () => 'order-1' };
    const { startCheckoutSession } = await import('./checkout.js');
    const request = (mode: StripeMode) => mode === 'live'
      ? h.start(hostedInput)
      : startCheckoutSession(tenant, 'https://shop.example.test', { ...hostedInput, expectedMode: 'test' }, { product, price: oneTimePrice }, h.deps,
        undefined, { mode: 'test', memberId: 'staff-member' });
    expect(await request(from)).toMatchObject({ ok: true });
    if (key === 'without') storeKeys([to]);
    const next = await request(to);
    if (key === 'without') {
      expect(next).toMatchObject(inProgress);
      expect(h.expire).not.toHaveBeenCalled();
      expect(h.create).toHaveBeenCalledOnce();
      return;
    }
    expect(next).toMatchObject({ ok: true });
    expect(h.expire).toHaveBeenCalledExactlyOnceWith({ tenantId: tenant.id, sessionId: 'cs_live_1', mode: from }, { restrictedKey: restrictedKeys[from] });
    expect(h.create.mock.calls[1]).toEqual([expect.objectContaining({ mode: to, inlineAttempt: { id: attemptId, generation: 2 } }), { restrictedKey: restrictedKeys[to] }]);
    expect(h.openSessions()).toEqual(['cs_live_2']);
  });

  const seedHeldSession = async (deps: CheckoutDeps) => {
    const attempts = createCheckoutInlineAttemptFake();
    deps.checkoutInlineAttempts = attempts.repository;
    await attempts.repository.claim(tenant.id, attemptId, startedAt);
    await attempts.repository.settle(tenant.id, attemptId, 1, claimedSession(null), startedAt);
    await attempts.repository.record(tenant.id, attemptId, 1, 'cs_live_held', startedAt);
    deps.payment.expireOpenInlineSessions = async () => ok({ expired: 0 });
    return attempts;
  };

  it.each(['zero total', 'free coupon'] as const)('closes the attempt before completing a %s order', async (path) => {
    const coupon = path === 'free coupon' ? await directCouponCheckout({ kind: 'amount', value: 4900, currency: 'PLN', appliesTo: 'one_time', scope: { kind: 'all', mode: 'per_unit' } }) : undefined;
    const deps = withElements(coupon?.deps ?? checkoutDeps());
    if (coupon === undefined) {
      deps.products.findById = async () => ({ ...product, priceCents: 0 });
      deps.prices.listActiveByProducts = async () => [{ ...oneTimePrice, amountCents: 0 }];
    }
    const attempts = await seedHeldSession(deps);
    const expire = vi.spyOn(deps.payment, 'expireCheckoutSession');
    const { createCheckoutSession } = await import('./checkout.js');
    const input = { productId: product.id, email: 'buyer@example.test', inlineAttemptId: attemptId,
      ...(coupon === undefined ? {} : { salesLinkId: coupon.link.id, couponCode: 'SAVE' }) };
    expect(await createCheckoutSession(tenant, 'https://workspace.example.com', input, deps)).toMatchObject({ ok: true, value: { free: true } });
    expect(expire).toHaveBeenCalledExactlyOnceWith({ tenantId: tenant.id, sessionId: 'cs_live_held', mode: 'live' }, liveKey);
    expect(attempts.rowOf(tenant.id, attemptId)).toEqual({ generation: 2, session: claimedSession(null) });
  });

  it('refuses a free order while the held session cannot be expired', async () => {
    const deps = withElements(checkoutDeps());
    deps.products.findById = async () => ({ ...product, priceCents: 0 });
    deps.prices.listActiveByProducts = async () => [{ ...oneTimePrice, amountCents: 0 }];
    const attempts = await seedHeldSession(deps);
    vi.spyOn(deps.payment, 'expireCheckoutSession').mockResolvedValue(err(validation('Checkout session is complete')));
    const { createCheckoutSession } = await import('./checkout.js');
    expect(await createCheckoutSession(tenant, 'https://workspace.example.com', { productId: product.id, email: 'buyer@example.test', inlineAttemptId: attemptId }, deps))
      .toMatchObject(inProgress);
    expect(attempts.rowOf(tenant.id, attemptId)?.session).toEqual(claimedSession('cs_live_held'));
  });

  const stockedAttempt = () => {
    const h = bundleCheckout();
    withElements(h.deps);
    const { stock, release } = trackPrintedItem(h.deps);
    const attempts = createCheckoutInlineAttemptFake();
    h.deps.checkoutInlineAttempts = attempts.repository;
    const start = async () => {
      const { createCheckoutSession } = await import('./checkout.js');
      return createCheckoutSession(tenant, 'https://workspace.example.com', {
        productId: product.id, salesLinkId: h.link.id, email: 'buyer@example.test', inlineAttemptId: attemptId,
      }, h.deps);
    };
    return { ...h, stock, release, attempts, start };
  };

  it.each(['throws', 'is refused'] as const)('releases the stock hold when claiming the attempt %s', async (outcome) => {
    const h = stockedAttempt();
    if (outcome === 'throws') vi.spyOn(h.attempts.repository, 'claim').mockRejectedValueOnce(new Error('connection lost'));
    else vi.spyOn(h.attempts.repository, 'settle').mockResolvedValueOnce(false);
    if (outcome === 'throws') await expect(h.start()).rejects.toThrow('connection lost');
    else expect(await h.start()).toMatchObject(replaced);
    expect(h.calls).toHaveLength(0);
    expect(h.release).toHaveBeenCalledOnce();
    expect(h.stock.reservations.map((reservation) => reservation.status)).toEqual(['released']);
  });

  it.each(['throws', 'loses its generation'] as const)('expires the session and releases the stock hold when recording it %s', async (outcome) => {
    const h = stockedAttempt();
    const expire = vi.spyOn(h.deps.payment, 'expireCheckoutSession');
    if (outcome === 'throws') vi.spyOn(h.attempts.repository, 'record').mockRejectedValueOnce(new Error('connection lost'));
    else vi.spyOn(h.attempts.repository, 'record').mockResolvedValueOnce(false);
    if (outcome === 'throws') await expect(h.start()).rejects.toThrow('connection lost');
    else expect(await h.start()).toMatchObject(replaced);
    expect(h.calls[0]?.inlineAttempt).toEqual({ id: attemptId, generation: 1 });
    expect(expire).toHaveBeenCalledExactlyOnceWith({ tenantId: tenant.id, sessionId: 'bundle-session', mode: 'live' }, liveKey);
    expect(h.release).toHaveBeenCalledOnce();
    expect(h.stock.reservations.map((reservation) => reservation.status)).toEqual(['released']);
  });

  it.each([
    ['throws', 'throws'], ['loses its generation', 'is refused'],
  ] as const)('keeps the stock hold to its own expiry when recording the session %s and expiring it %s', async (recording, expiry) => {
    const h = stockedAttempt();
    if (recording === 'throws') vi.spyOn(h.attempts.repository, 'record').mockRejectedValueOnce(new Error('connection lost'));
    else vi.spyOn(h.attempts.repository, 'record').mockResolvedValueOnce(false);
    const expire = vi.spyOn(h.deps.payment, 'expireCheckoutSession');
    if (expiry === 'throws') expire.mockRejectedValueOnce(new Error('Stripe unavailable'));
    else expire.mockResolvedValueOnce(err(validation('Stripe could not expire the session')));
    if (recording === 'throws') await expect(h.start()).rejects.toThrow('connection lost');
    else expect(await h.start()).toMatchObject(replaced);
    expect(expire).toHaveBeenCalledOnce();
    expect(h.release).not.toHaveBeenCalled();
    expect(h.stock.reservations.map((reservation) => reservation.status)).toEqual(['active']);
  });
});

it('hands eligible direct links to the consent form before creating a session and preserves explicit cancel destinations', async () => {
  const h = await directCheckout();
  for (const item of h.products) item.type = 'course';
  withElements(h.deps);
  expect(await h.start()).toEqual(ok({ url: 'https://workspace.example.com/offer/collection?checkout=together&terms=page' }));
  expect(h.calls).toHaveLength(0);
  expect(h.snapshots).toHaveLength(0);
  const custom = await directCheckout('https://shop.example.test/cart');
  withElements(custom.deps);
  await custom.start();
  expect(custom.calls[0]?.cancelUrl).toBe('https://shop.example.test/cart');
});

it('keeps a stock hold hosted and attaches one coupon capture even with a verified pair', async () => {
  const h = await directCouponCheckout();
  for (const item of h.products) item.type = 'course';
  withElements(h.deps);
  const { stock } = trackPrintedItem(h.deps);
  const { createCheckoutSession } = await import('./checkout.js');
  const result = await createCheckoutSession(tenant, 'https://workspace.example.com', {
    ...inlineInput, salesLinkId: h.link.id, couponCode: 'SAVE',
  }, h.deps);
  expect(result).toMatchObject({ ok: true, value: { url: 'https://checkout.stripe.test/bundle' } });
  expect(h.calls).toHaveLength(1);
  expect(h.calls[0]?.inline).toBeUndefined();
  expect(stock.reservations).toHaveLength(1);
  expect(h.sessions).toHaveLength(1);
  expect(h.attach).toHaveBeenCalledOnce();
});
