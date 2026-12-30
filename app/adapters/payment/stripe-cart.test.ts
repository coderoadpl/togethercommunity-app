import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';

import { allocatePaidOrderLineGross, calculateDiscount, checkoutCartInputSchema, ok, type CheckoutCartInput, type Product, type ProductPrice, type Coupon, type CouponCheckoutSession } from '#core/domain/index.js';
import { fulfillStripeWebhook, startCheckoutSession, validateCartSelection, type PaymentProvider } from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyBaseUrl, legacyNow, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';

import { checkoutProductIdsMetadata } from './metadata.js';
import { createStripePaymentProvider, stripeCheckoutSessionParams } from './stripe.js';
import { withWorkspaceOnlyResolver } from '#core/server/testing/payment-source-fake.js';

type PortInput = Parameters<PaymentProvider['createCheckoutSession']>[0];

const POSTER = '00000000-0000-4000-8000-000000000001';
const MUG = '00000000-0000-4000-8000-000000000002';
const webhookSecret = 'whsec_cart';
const signer = new Stripe('sk_test_unused');

const product = (id: string, title: string, vatRate: Product['vatRate']): Product => ({
  id, tenantId: legacyTenant.id, type: 'physical', slug: `product-${id.slice(-1)}`, title, description: '', coverUrl: null,
  priceCents: 0, currency: 'PLN', visibility: 'listed', salesChannel: 'any', published: true, accessItems: [], legacyId: null,
  deliveryMethod: 'pickup', vatRate, createdAt: '2026-11-01T09:00:00.000Z',
});

const price = (id: string, productId: string, amountCents: number): ProductPrice => ({
  id, tenantId: legacyTenant.id, productId, kind: 'one_time', interval: null, amountCents, currency: 'PLN', active: true, createdAt: '2026-11-01T09:00:00.000Z',
});

const cartProducts = [product(POSTER, 'Poster', 8), product(MUG, 'Mug', 23)];
const cartPrices = [price('price-poster', POSTER, 3500), price('price-mug', MUG, 2500)];

const createCartHarness = (respond: (path: string) => Response | undefined = () => undefined) => {
  const h = createLegacyCheckoutHarness();
  const findById = async (tenantId: string, id: string) => cartProducts.find((item) => item.tenantId === tenantId && item.id === id) ?? null;
  h.checkoutDeps.products = { ...h.checkoutDeps.products, findById };
  h.webhookDeps.products = { ...h.webhookDeps.products, findById };
  const cartPriceRepo = {
    ...h.checkoutDeps.prices,
    findById: async (tenantId: string, id: string) => cartPrices.find((item) => item.tenantId === tenantId && item.id === id) ?? null,
    listActiveByProducts: async (tenantId: string, productIds: string[]) => cartPrices.filter((item) => item.tenantId === tenantId && productIds.includes(item.productId)),
  };
  h.checkoutDeps.prices = cartPriceRepo;
  h.webhookDeps.prices = cartPriceRepo;
  h.captures.set('capture-1', {
    termsAccepted: true, termsUrl: 'https://acme.example.com/terms', privacyUrl: 'https://acme.example.com/privacy',
    selectedDefinitionIds: [], attachedDefinitionIds: [], collectedAt: legacyNow, confirmationBaseUrl: `${legacyBaseUrl}/marketing/confirm`,
  });
  const bodies: string[] = [];
  const idempotencyKeys: (string | null)[] = [];
  const inputs: PortInput[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    bodies.push(await request.text());
    idempotencyKeys.push(request.headers.get('idempotency-key'));
    const path = new URL(request.url).pathname;
    const answer = respond(path);
    if (answer !== undefined) return answer;
    if (path === '/v1/coupons') return new Response(JSON.stringify({ id: 'coupon_checkout_once', object: 'coupon' }), { headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ id: 'cs_live_cart1', object: 'checkout.session', url: 'https://checkout.stripe.com/c/pay/cs_live_cart1' }), {
      status: 200, headers: { 'content-type': 'application/json', 'request-id': 'req_cart' },
    });
  };
  const provider = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok('rk_live_cart') },
    clientFactory: (key) => new Stripe(key, { maxNetworkRetries: 0, httpClient: Stripe.createFetchHttpClient(fetchImpl) }),
  }));
  h.checkoutDeps.payment = {
    ...provider,
    createCheckoutSession: async (input) => {
      inputs.push(structuredClone(input));
      return provider.createCheckoutSession(input);
    },
  };
  return { h, bodies, idempotencyKeys, inputs, provider };
};

const cartCheckout = async (h: ReturnType<typeof createLegacyCheckoutHarness>, input: CheckoutCartInput) => {
  const parsed = checkoutCartInputSchema.parse(input);
  const selection = await validateCartSelection(legacyTenant.id, parsed, h.checkoutDeps);
  if (!selection.ok) return selection;
  return startCheckoutSession(legacyTenant, legacyBaseUrl, parsed, selection.value, h.checkoutDeps, 'capture-1');
};

const signedCompletion = (provider: PaymentProvider, metadata: Record<string, string>, amountTotal: number, discountTotal = 0) => {
  const payloadRaw = JSON.stringify({
    id: 'evt_cart', object: 'event', api_version: '2025-03-31.basil', created: Math.floor(Date.parse(legacyNow) / 1000),
    livemode: true, type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_live_cart1', object: 'checkout.session', livemode: true, mode: 'payment', status: 'complete', payment_status: 'paid',
        currency: 'pln', customer: null, customer_email: 'buyer@example.com', payment_intent: 'pi_cart1', subscription: null, invoice: null,
        amount_total: amountTotal, total_details: { amount_discount: discountTotal, amount_shipping: 0, amount_tax: 0 },
        customer_details: { email: 'buyer@example.com', name: 'Buyer Example', phone: null, address: null, tax_ids: [] },
        metadata,
      },
    },
  });
  return provider.verifyWebhookEvent({
    tenantId: legacyTenant.id, mode: 'live', webhookSecret, payloadRaw,
    signatureHeader: signer.webhooks.generateTestHeaderString({ payload: payloadRaw, secret: webhookSecret }),
  });
};

describe('cart checkout through the Stripe adapter and a signed completion', () => {
  it('charges each line at its unit price times its quantity and commits the line quantities at payment', async () => {
    const { h, bodies, inputs, provider } = createCartHarness();
    h.stockFake.track(legacyTenant.id, POSTER, 5);
    h.stockFake.track(legacyTenant.id, MUG, 4);
    expect(await cartCheckout(h, { lines: [{ productId: POSTER, quantity: 2 }, { productId: MUG, quantity: 1 }], email: 'buyer@example.com', termsAccepted: true }))
      .toStrictEqual(ok({ url: 'https://checkout.stripe.com/c/pay/cs_live_cart1', free: false }));
    const [input] = inputs;
    if (input === undefined) throw new Error('Expected one payment request');
    expect(input).toMatchObject({ productId: POSTER, priceCents: 9500, lines: [{ productId: POSTER, quantity: 2, grossCents: 7000 }, { productId: MUG, quantity: 1, grossCents: 2500 }] });
    const params = stripeCheckoutSessionParams(input);
    expect(params.line_items).toStrictEqual([
      { quantity: 2, price_data: { currency: 'pln', unit_amount: 3500, product_data: { name: 'Poster' } } },
      { quantity: 1, price_data: { currency: 'pln', unit_amount: 2500, product_data: { name: 'Mug' } } },
    ]);
    expect(params).not.toHaveProperty('line_items.0.adjustable_quantity');
    const body = new URLSearchParams(bodies[0]);
    expect([body.get('line_items[0][quantity]'), body.get('line_items[0][price_data][unit_amount]'), body.get('line_items[1][quantity]'), body.get('line_items[1][price_data][unit_amount]')])
      .toStrictEqual(['2', '3500', '1', '2500']);
    expect(h.stockFake.reservations.map((row) => [row.productId, row.quantity, row.status])).toStrictEqual([[POSTER, 2, 'active'], [MUG, 1, 'active']]);

    const metadata = Object.fromEntries(Object.entries(params.metadata ?? {}).map(([key, value]) => [key, String(value)]));
    const event = await signedCompletion(provider, metadata, 9500);
    if (!event.ok) throw new Error(event.error.message);
    expect(await fulfillStripeWebhook(legacyTenant, event.value, h.webhookDeps)).toStrictEqual(ok({ processed: true }));
    expect(h.orders).toHaveLength(1);
    expect(h.orders[0]).toMatchObject({
      status: 'paid', productId: POSTER, amountCents: 9500, currency: 'PLN',
      lines: [
        { productId: POSTER, quantity: 2, grossCents: 7000, priceId: 'price-poster' },
        { productId: MUG, quantity: 1, grossCents: 2500, priceId: 'price-mug' },
      ],
    });
    expect(h.stockFake.events.filter((row) => row.type === 'committed').map((row) => [row.productId, row.quantity]))
      .toStrictEqual([[POSTER, -2], [MUG, -1]]);
    expect(h.stockFake.levels.get(legacyTenant.id, POSTER)).toMatchObject({ onHand: 3, reserved: 0 });
    expect(h.stockFake.levels.get(legacyTenant.id, MUG)).toMatchObject({ onHand: 3, reserved: 0 });
    expect(h.errors).toStrictEqual([]);
  });

  it.each([
    ['confirms', 200, 'released'],
    ['fails', 500, 'active'],
  ] as const)('expires an open session Stripe created without a URL and releases the stock hold only when the expiry %s', async (_case, expiryStatus, reservation) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const requested: string[] = [];
    const { h } = createCartHarness((path) => {
      requested.push(path);
      if (path === '/v1/checkout/sessions') return json({ id: 'cs_live_nourl', object: 'checkout.session', status: 'open', url: null });
      if (path === '/v1/checkout/sessions/cs_live_nourl/expire') {
        return expiryStatus === 200
          ? json({ id: 'cs_live_nourl', object: 'checkout.session', status: 'expired', url: null })
          : json({ error: { type: 'api_error', message: 'Unavailable' } }, expiryStatus);
      }
      if (path === '/v1/checkout/sessions/cs_live_nourl') return json({ id: 'cs_live_nourl', object: 'checkout.session', status: 'open', url: null });
      return undefined;
    });
    h.stockFake.track(legacyTenant.id, POSTER, 5);
    expect(await cartCheckout(h, { lines: [{ productId: POSTER, quantity: 2 }], email: 'buyer@example.com', termsAccepted: true }))
      .toStrictEqual({ ok: false, error: { code: 'validation', message: 'Invalid checkout session response' } });
    expect(requested.slice(0, 2)).toStrictEqual(['/v1/checkout/sessions', '/v1/checkout/sessions/cs_live_nourl/expire']);
    expect(h.stockFake.reservations.map((row) => [row.productId, row.quantity, row.status])).toStrictEqual([[POSTER, 2, reservation]]);
  });

  it('refuses a line quantity above the per-line hold maximum before calling Stripe', async () => {
    const { h, inputs } = createCartHarness();
    const refused = await cartCheckout(h, { lines: [{ productId: POSTER, quantity: 11 }], email: 'buyer@example.com', termsAccepted: true });
    expect(refused.ok ? null : refused.error.code).toBe('validation');
    expect(inputs).toStrictEqual([]);
  });
});

const createPerUnitCartHarness = (value: number) => {
  const harness = createCartHarness();
  const { h } = harness;
  const coupon: Coupon = {
    id: 'coupon-per-unit', tenantId: legacyTenant.id, code: 'PERUNIT', kind: 'amount', value, currency: 'PLN',
    scope: { kind: 'products', productIds: [MUG], mode: 'per_unit' }, appliesTo: 'one_time', recurringDuration: 'first_invoice',
    startsAt: null, endsAt: null, maxRedemptions: 1, maxRedemptionsPerMember: 1, status: 'active', partnerLabel: null,
    stripeCouponId: 'legacy_coupon', stripePromotionCodeId: 'legacy_promotion', createdAt: legacyNow,
  };
  const sessions: CouponCheckoutSession[] = [];
  const coupons = {
    findByCode: async () => coupon, findById: async () => coupon,
    cacheStripeIds: async (): Promise<Coupon> => { throw new Error('Per-unit checkout must not cache provider identifiers'); },
  };
  const couponCheckoutSessions = {
    create: async (_tenantId: string, session: CouponCheckoutSession) => { sessions.push(session); },
    attachProviderSession: async (_tenantId: string, id: string, providerSessionId: string) => {
      const session = sessions.find((row) => row.id === id);
      if (session !== undefined) session.providerSessionId = providerSessionId;
    },
    findById: async (_tenantId: string, id: string) => sessions.find((row) => row.id === id) ?? null,
  };
  let claims = 0;
  const redemptions: NonNullable<typeof h.checkoutDeps.couponRedemptions> = {
    counts: async () => ({ total: claims, member: claims }),
    createOrderAndClaim: async (_tenantId, claim) => { claims += 1; h.orders.push(claim.order); return true; },
  };
  const priceHistory = { lowestSince: async (_tenantId: string, input: { currentAmountCents: number }) => input.currentAmountCents };
  Object.assign(h.checkoutDeps, { coupons, couponCheckoutSessions, couponRedemptions: redemptions, priceHistory });
  Object.assign(h.webhookDeps, { coupons, couponCheckoutSessions, couponRedemptions: redemptions, priceHistory });
  const transaction = h.webhookDeps.paymentTransaction;
  h.webhookDeps.paymentTransaction = { run: async (operation) => transaction.run((scope) => operation({ ...scope, couponRedemptions: redemptions })) };
  return { ...harness, coupon, claimCount: () => claims };
};

const perUnitCart: CheckoutCartInput = { lines: [{ productId: POSTER, quantity: 1 }, { productId: MUG, quantity: 3 }], couponCode: 'PERUNIT', email: 'buyer@example.com', termsAccepted: true };

it.each([1000, 4000])('creates one checkout-specific capped coupon and attributes the mixed cart payment (value %i)', async (value) => {
  const { h, bodies, idempotencyKeys, inputs, provider, coupon, claimCount } = createPerUnitCartHarness(value);
  const discount = Math.min(value, 2500) * 3;
  const original = 3500 + 2500 * 3;
  const paid = original - discount;
  expect(await cartCheckout(h, perUnitCart)).toMatchObject({ ok: true, value: { free: false } });
  expect(bodies).toHaveLength(2);
  expect(Object.fromEntries(new URLSearchParams(bodies[0]))).toEqual({
    amount_off: String(discount), currency: 'pln', duration: 'once', max_redemptions: '1',
    redeem_by: String(Date.parse(legacyNow) / 1000 + 3600), name: 'PERUNIT',
    'metadata[tenantId]': legacyTenant.id, 'metadata[couponId]': coupon.id,
  });
  const sessionBody = new URLSearchParams(bodies[1]);
  expect(sessionBody.get('discounts[0][coupon]')).toBe('coupon_checkout_once');
  expect(sessionBody.has('discounts[0][promotion_code]')).toBe(false);
  expect(sessionBody.get('line_items[0][price_data][unit_amount]')).toBe('3500');
  expect(sessionBody.get('line_items[1][price_data][unit_amount]')).toBe('2500');
  expect(sessionBody.get('line_items[1][quantity]')).toBe('3');
  expect(sessionBody.get('expires_at')).toBe(String(Date.parse(legacyNow) / 1000 + 3600));
  const input = inputs[0];
  if (input === undefined) throw new Error('Missing checkout request');
  expect(input).not.toHaveProperty('promotionCodeId');
  expect(input.couponCheckoutSessionId).toEqual(expect.any(String));
  expect(idempotencyKeys).toEqual([
    `per-unit-coupon:${String(input.couponCheckoutSessionId)}`,
    `per-unit-checkout:${String(input.couponCheckoutSessionId)}`,
  ]);
  const params = stripeCheckoutSessionParams(input, 'coupon_checkout_once');
  const metadata = Object.fromEntries(Object.entries(params.metadata ?? {}).map(([key, entry]) => [key, String(entry)]));
  const event = await signedCompletion(provider, metadata, paid, discount);
  if (!event.ok) throw new Error(event.error.message);
  expect(await fulfillStripeWebhook(legacyTenant, event.value, h.webhookDeps)).toEqual(ok({ processed: true }));
  expect(h.orders).toHaveLength(1);
  expect(h.orders[0]).toMatchObject({ amountCents: paid, discountCents: discount, couponId: coupon.id,
    lines: [{ grossCents: 3500, quantity: 1 }, { grossCents: 7500, quantity: 3 }] });
  expect((h.orders[0]?.amountCents ?? 0) + (h.orders[0]?.discountCents ?? 0)).toBe(original);
  const order = h.orders[0];
  if (order?.lines === undefined) throw new Error('Missing paid order lines');
  expect(order.lines.map((line) => line.discountCents)).toEqual([undefined, discount]);
  expect(order.lines[0]).not.toHaveProperty('discountCents');
  expect(order.lines.reduce((sum, line) => sum + (line.discountCents ?? 0), 0)).toBe(order.discountCents);
  const snapshot = await h.checkoutDeps.checkoutSnapshots?.findById(legacyTenant.id, input.checkoutSnapshotId ?? '');
  expect(snapshot?.lines).toEqual(order.lines);
  expect(input.lines?.every((line) => !('discountCents' in line))).toBe(true);
  const allocated = allocatePaidOrderLineGross(order.lines, order.amountCents);
  expect(allocated.reduce((sum, amount) => sum + amount, 0)).toBe(paid);
  expect(allocated).toEqual(value === 1000 ? [3500, 4500] : [3500, 0]);
  expect(claimCount()).toBe(1);
  expect(await fulfillStripeWebhook(legacyTenant, event.value, h.webhookDeps)).toEqual(ok({ processed: false }));
  expect(claimCount()).toBe(1);
  expect(h.errors).toEqual([]);
});

it('keeps the earlier stock expiry on a per-unit checkout that holds stock', async () => {
  const { h, bodies } = createPerUnitCartHarness(1000);
  h.stockFake.track(legacyTenant.id, MUG, 5);
  expect(await cartCheckout(h, perUnitCart)).toMatchObject({ ok: true, value: { free: false } });
  expect(bodies).toHaveLength(2);
  expect(new URLSearchParams(bodies[0]).get('redeem_by')).toBe(String(Date.parse(legacyNow) / 1000 + 3600));
  expect(new URLSearchParams(bodies[1]).get('expires_at')).toBe(String(Date.parse(legacyNow) / 1000 + 31 * 60));
});

it.each([{ recurringInterval: 'month' as const }, { promotionCodeId: 'legacy-promotion' }])('refuses incompatible per-unit provider requests before network access (%j)', async (incompatible) => {
  const { provider, bodies } = createCartHarness();
  const result = await provider.createCheckoutSession({
    tenantId: legacyTenant.id, productId: POSTER, productName: 'Poster', priceCents: 3500, currency: 'PLN',
    successUrl: `${legacyBaseUrl}/checkout/x?status=success`, cancelUrl: `${legacyBaseUrl}/checkout/x?status=cancelled`,
    perUnitCoupon: { couponId: 'coupon-1', code: 'PERUNIT', discountCents: 1000, redeemBy: '2026-11-01T10:00:00.000Z' },
    ...incompatible,
  });
  expect(result).toMatchObject({ ok: false, error: { code: 'validation', message: 'Per-unit fixed coupons require a one-time checkout without a promotion code' } });
  expect(bodies).toEqual([]);
});

it('refuses a per-unit provider request without a recorded coupon checkout before network access', async () => {
  const { provider, bodies } = createCartHarness();
  const result = await provider.createCheckoutSession({
    tenantId: legacyTenant.id, productId: POSTER, productName: 'Poster', priceCents: 3500, currency: 'PLN',
    successUrl: `${legacyBaseUrl}/checkout/x?status=success`, cancelUrl: `${legacyBaseUrl}/checkout/x?status=cancelled`,
    perUnitCoupon: { couponId: 'coupon-1', code: 'PERUNIT', discountCents: 1000, redeemBy: '2026-11-01T10:00:00.000Z' },
  });
  expect(result).toMatchObject({ ok: false, error: { code: 'validation', message: 'Per-unit fixed coupons require a recorded coupon checkout' } });
  expect(bodies).toEqual([]);
});

it('sends no idempotency key for a checkout without a per-unit coupon', async () => {
  const { provider, idempotencyKeys } = createCartHarness();
  expect(await provider.createCheckoutSession({
    tenantId: legacyTenant.id, productId: POSTER, productName: 'Poster', priceCents: 3500, currency: 'PLN',
    successUrl: `${legacyBaseUrl}/checkout/x?status=success`, cancelUrl: `${legacyBaseUrl}/checkout/x?status=cancelled`,
  })).toMatchObject({ ok: true });
  expect(idempotencyKeys).toEqual([null]);
});

it('sends an exact aggregate discount while retaining twenty lines and two hundred original units', async () => {
  const { provider, bodies } = createCartHarness();
  const lines = Array.from({ length: 20 }, (_, index) => ({
    productId: `product-${String(index)}`, name: `Product ${String(index)}`, grossCents: 50000, quantity: 10,
  }));
  const discountCents = calculateDiscount(lines.map((line) => ({ amountCents: line.grossCents / line.quantity, quantity: line.quantity, eligible: true })), {
    kind: 'amount', value: 1000, scope: { kind: 'all', mode: 'per_unit' },
  });
  expect(await provider.createCheckoutSession({
    tenantId: legacyTenant.id, productId: 'product-0', productName: 'Product 0', lines,
    priceCents: 1000000, currency: 'PLN', successUrl: `${legacyBaseUrl}/success`, cancelUrl: `${legacyBaseUrl}/cancel`,
    perUnitCoupon: { couponId: 'coupon-1', code: 'EACH10', discountCents, redeemBy: '2026-11-01T10:00:00.000Z' },
    couponCheckoutSessionId: 'coupon-checkout-1',
  })).toMatchObject({ ok: true });
  expect(new URLSearchParams(bodies[0]).get('amount_off')).toBe('200000');
  const session = new URLSearchParams(bodies[1]);
  for (let index = 0; index < 20; index += 1) {
    expect(session.get(`line_items[${String(index)}][quantity]`)).toBe('10');
    expect(session.get(`line_items[${String(index)}][price_data][unit_amount]`)).toBe('5000');
  }
  expect(session.get('discounts[0][coupon]')).toBe('coupon_checkout_once');
});

it('keeps the whole-order promotion request unchanged', () => {
  expect(stripeCheckoutSessionParams({
    tenantId: 'tenant-a', productId: 'product-1', productName: 'Product', priceCents: 4900,
    currency: 'PLN', successUrl: 'https://example.test/success', cancelUrl: 'https://example.test/cancel', promotionCodeId: 'promotion-1',
  })).toEqual({
    mode: 'payment', payment_intent_data: { metadata: { tenantId: 'tenant-a' } },
    success_url: 'https://example.test/success', cancel_url: 'https://example.test/cancel',
    line_items: [{ quantity: 1, price_data: { currency: 'pln', unit_amount: 4900, product_data: { name: 'Product' } } }],
    metadata: { tenantId: 'tenant-a', productId: 'product-1', priceId: '', memberEmail: '', language: '' },
    discounts: [{ promotion_code: 'promotion-1' }],
  });
});

describe('cart metadata within Stripe limits', () => {
  it('keeps 20 lines of 36-character product IDs within 50 keys and 500 characters per value', () => {
    const lines = Array.from({ length: 20 }, (_, index) => ({
      productId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, name: `Product ${String(index)}`, grossCents: 1000 * (index + 1), quantity: index + 1,
    }));
    const params = stripeCheckoutSessionParams({
      tenantId: legacyTenant.id, productId: lines[0]?.productId ?? '', productName: 'Product 0', checkoutSnapshotId: 'checkout-id-1',
      attribution: { utmSource: 's'.repeat(100), utmMedium: 'm'.repeat(100), utmCampaign: 'c'.repeat(100), utmContent: 't'.repeat(100), utmTerm: 'k'.repeat(100), fbclid: 'f'.repeat(200), gclid: 'g'.repeat(200), capturedAt: legacyNow },
      lines, priceCents: lines.reduce((total, line) => total + line.grossCents, 0), currency: 'PLN',
      successUrl: `${legacyBaseUrl}/checkout/x?status=success`, cancelUrl: `${legacyBaseUrl}/checkout/x?status=cancelled`,
      customerEmail: 'buyer@example.com', language: 'pl', checkoutConsentCaptureId: 'capture-1', couponCheckoutSessionId: 'coupon-session-1',
    });
    const metadata = Object.fromEntries(Object.entries(params.metadata ?? {}).map(([key, value]) => [key, String(value)]));
    expect(Object.keys(metadata).length).toBeLessThanOrEqual(50);
    expect(Math.max(...Object.values(metadata).map((value) => value.length))).toBeLessThanOrEqual(500);
    expect(Object.keys(metadata).filter((key) => key.startsWith('productIds'))).toStrictEqual(['productIds_0', 'productIds_1']);
    expect(checkoutProductIdsMetadata(metadata)).toStrictEqual({ productIds: JSON.stringify(lines.map((line) => line.productId)) });
    expect(params.line_items?.map((item) => [item.quantity, item.price_data?.unit_amount])).toStrictEqual(lines.map((line) => [line.quantity, 1000]));
  });
});
