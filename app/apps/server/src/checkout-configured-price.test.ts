import { afterAll, beforeAll, expect, it } from 'vitest';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { checkoutSnapshots, coupons, orders, productGrants, productPrices, products, tenants, tenantSecrets, user } from '#adapters/db/schema.js';
import { API_PATHS, TENANT_HEADER } from '#core/contract/index.js';
import { ok } from '#core/domain/index.js';

import { buildApp } from './app.js';
import { createDeps, type AppDeps } from './composition.js';
import { envSchema } from './env.js';

const at = '2026-12-28T12:00:00.000Z';
const baseUrl = 'http://localhost:48730';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: AppDeps;
const calls: Parameters<AppDeps['payment']['createCheckoutSession']>[0][] = [];
let fixture = 0;

beforeAll(async () => {
  database = await createTestDatabase('together_configured_checkout', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  deps = createDeps(envSchema.parse({ NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost', PAYMENT_PROVIDER: 'fake', BETTER_AUTH_SECRET: 'configured-checkout-test-secret-32-characters' }), { db: database.db, clock: { nowIso: () => at } });
  deps.dispatchEmail = () => undefined;
  deps.authPort = { ...deps.authPort, ensureUser: async () => ({ userId: 'buyer', created: false }), createEnrollmentMagicLink: async () => ({ url: 'https://example.test/magic' }) };
  deps.payment = { ...deps.payment, createCheckoutSession: async (input) => {
    calls.push(input);
    return ok({ sessionId: `cs_configured_${String(calls.length)}`, url: 'https://checkout.example.test/session' });
  } };
  await database.db.insert(tenants).values({ id: 'acme', slug: 'acme', name: 'Acme', createdAt: at,
    termsUrl: 'https://example.test/terms', privacyUrl: 'https://example.test/privacy',
    shippingRates: [{ id: 'courier', label: 'Courier', amountCents: 1500, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true }],
  });
  await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.test', name: 'Buyer Example' });
  for (const [id, key, value] of [
    ['key', 'stripe.restrictedKey', 'rk_live_fixture'], ['webhook', 'stripe.webhookSecret', 'whsec_fixture'],
  ] as const) {
    await database.db.insert(tenantSecrets).values({ id, tenantId: 'acme', key, ...deps.secretCrypto.encrypt(value), maskedPreview: 'fixture', updatedAt: at });
  }
});
afterAll(async () => { await database?.close(); });

const checkout = async (priceCents: number, price: 'paid' | 'free' | 'inactive' | 'imported' | 'missing' | 'recurring' = 'paid', physical = false, extra: Record<string, unknown> = {}) => {
  fixture += 1;
  const productId = `00000000-0000-4000-8000-${String(fixture).padStart(12, '0')}`;
  await database.db.insert(products).values({ id: productId, tenantId: 'acme', type: physical ? 'physical' : 'course', slug: `guide-${String(fixture)}`, title: 'Guide', description: '', priceCents, currency: 'PLN', published: true, accessItems: [], vatRate: 23, deliveryMethod: physical ? 'shipping' : 'pickup', createdAt: at });
  if (price !== 'missing') await database.db.insert(productPrices).values({ id: `price-${String(fixture)}`, tenantId: 'acme', productId, kind: price === 'recurring' ? 'recurring' : 'one_time', interval: price === 'recurring' ? 'month' : null, amountCents: price === 'free' ? 0 : 4900, currency: 'PLN', active: price !== 'inactive' && price !== 'imported', imported: price === 'imported', createdAt: at });
  const before = calls.length;
  const response = await buildApp(deps).request(`${baseUrl}${API_PATHS.checkoutSession}`, {
    method: 'POST', headers: { [TENANT_HEADER]: 'acme', 'content-type': 'application/json' },
    body: JSON.stringify({ productId, email: 'buyer@example.test', language: 'en', termsAccepted: true, ...(physical ? { shipping: { rateId: 'courier' } } : {}), ...extra }),
  });
  const body: unknown = await response.json();
  return { productId, status: response.status, body, payment: calls.slice(before) };
};

it.each([0, 1100, 9900])('uses the configured price through HTTP when the product base amount is %s', async (priceCents) => {
  const result = await checkout(priceCents);
  expect(result).toMatchObject({ status: 200, body: { ok: true }, payment: [{ priceCents: 4900, currency: 'PLN' }] });
  expect((await database.db.select().from(orders)).filter((order) => order.productId === result.productId)).toEqual([]);
  expect((await database.db.select().from(productGrants)).filter((grant) => grant.productId === result.productId)).toEqual([]);
  const snapshots = await database.db.select().from(checkoutSnapshots);
  expect(snapshots.find((snapshot) => snapshot.lines[0]?.productId === result.productId)?.lines[0]?.grossCents).toBe(4900);
});

it.each(['missing', 'inactive', 'imported', 'recurring'] as const)('refuses HTTP checkout with only %s prices', async (price) => {
  const result = await checkout(0, price);
  expect(result).toMatchObject({ status: 400, body: { ok: false, error: { code: 'validation' } }, payment: [] });
  expect((await database.db.select().from(orders)).filter((order) => order.productId === result.productId)).toEqual([]);
  expect((await database.db.select().from(productGrants)).filter((grant) => grant.productId === result.productId)).toEqual([]);
});

it('charges the configured physical product price as well as delivery', async () => {
  expect(await checkout(0, 'paid', true)).toMatchObject({ status: 200, body: { ok: true }, payment: [{ priceCents: 4900, shipping: { option: { amountCents: 1500 } } }] });
});

it('keeps an active zero price available through HTTP and records the free order', async () => {
  const result = await checkout(0, 'free');
  expect(result).toMatchObject({ status: 200, body: { ok: true }, payment: [] });
  expect((await database.db.select().from(orders)).filter((order) => order.productId === result.productId)).toMatchObject([{ status: 'paid', amountCents: 0 }]);
  expect((await database.db.select().from(productGrants)).filter((grant) => grant.productId === result.productId)).toHaveLength(1);
});

it('rechecks configured price evidence before completing a payment-free order', async () => {
  const list = deps.prices.listActiveByProducts;
  deps.prices.listActiveByProducts = async (...input) => (await list(...input)).map((price) => ({ ...price, amountCents: 0 }));
  try {
    const result = await checkout(0);
    expect(result).toMatchObject({ status: 400, body: { ok: false, error: { code: 'validation' } }, payment: [] });
    expect((await database.db.select().from(orders)).filter((order) => order.productId === result.productId)).toEqual([]);
    expect((await database.db.select().from(productGrants)).filter((grant) => grant.productId === result.productId)).toEqual([]);
  } finally {
    deps.prices.listActiveByProducts = list;
  }
});

it('refuses an unknown checkout currency at the HTTP boundary', async () => {
  const response = await buildApp(deps).request(`${baseUrl}${API_PATHS.checkoutSession}`, {
    method: 'POST', headers: { [TENANT_HEADER]: 'acme', 'content-type': 'application/json' },
    body: JSON.stringify({ productId: '00000000-0000-4000-8000-000000000001', email: 'buyer@example.test', currency: 'GBP' }),
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation' } });
});

it.each([50, 100])('calculates a %s percent coupon from the configured price', async (value) => {
  const code = `SAVE${String(value)}`;
  await database.db.insert(coupons).values({ id: code, tenantId: 'acme', code, kind: 'percent', value, scope: { kind: 'all' }, appliesTo: 'one_time', createdAt: at });
  const result = await checkout(0, 'paid', false, { couponCode: code });
  expect(result).toMatchObject({ status: 200, body: { ok: true, data: { coupon: { originalCents: 4900, discountCents: value === 100 ? 4900 : 2450, finalCents: value === 100 ? 0 : 2450 } } } });
  const snapshots = await database.db.select().from(checkoutSnapshots);
  expect(snapshots.find((snapshot) => snapshot.lines[0]?.productId === result.productId)?.lines[0])
    .toMatchObject({ grossCents: 4900, netCents: 3984, vatCents: 916, vatRate: 23 });
  const recorded = (await database.db.select().from(orders)).filter((order) => order.productId === result.productId);
  if (value === 100) {
    expect(result.payment).toEqual([]);
    expect(recorded).toMatchObject([{ status: 'paid', amountCents: 0, discountCents: 4900 }]);
  } else {
    expect(result.payment).toMatchObject([{ priceCents: 4900 }]);
    expect(recorded).toEqual([]);
  }
});
