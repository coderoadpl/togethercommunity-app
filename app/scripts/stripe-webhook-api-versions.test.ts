import { createHmac, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkoutSnapshots, productPrices, products, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import legacyAddress from '#adapters/payment/fixtures/checkout-completed-2020-03-02-address-paid.json' with { type: 'json' };
import legacyLocker from '#adapters/payment/fixtures/checkout-completed-2020-03-02-locker-free.json' with { type: 'json' };
import cloverAddress from '#adapters/payment/fixtures/checkout-completed-2025-09-30-address-paid.json' with { type: 'json' };
import cloverLocker from '#adapters/payment/fixtures/checkout-completed-2025-09-30-locker-free.json' with { type: 'json' };
import { createStripePaymentProvider } from '#adapters/payment/stripe.js';
import { API_PATHS } from '#core/contract/index.js';
import type { CheckoutShippingSnapshot, OrderLine, OrderShipping } from '#core/domain/index.js';
import { buildTenantSecret } from '#core/server/index.js';

import { buildApp } from '../apps/server/src/app.js';
import { createDeps, createPaymentSecretResolvers, stripePaymentProviderConfig } from '../apps/server/src/composition.js';
import { envSchema } from '../apps/server/src/env.js';

const baseUrl = 'http://localhost:48730';
const tenantId = 'tenant-a';
const now = '2026-11-15T10:00:00.000Z';
const secret = `whsec_${randomUUID()}`;
const courseId = 'product-course';
const bookId = 'product-book';
const downloadId = 'product-download';

const courier = { rateId: 'courier', label: 'Courier', amountCents: 1599, vatRatePercent: 23, carrier: 'other', pickupPoint: null } as const;
const locker = {
  rateId: 'locker', label: 'Parcel locker', amountCents: 0, vatRatePercent: 23, carrier: 'inpost',
  pickupPoint: { provider: 'inpost', code: 'WAW01M', name: 'Next to the main entrance', address: 'Main Street 1, 00-001 Warsaw' },
} as const;

const addressShipping = {
  ...courier,
  phone: '+48500100300',
  address: { name: 'Test Buyer', line1: 'Market Square 1', line2: 'Flat 2', postalCode: '31-001', city: 'Cracow', country: 'PL' },
} satisfies OrderShipping;
const lockerShipping = {
  ...locker,
  phone: '+48500100200',
  address: { name: 'Test Buyer', line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' },
} satisfies OrderShipping;

const catalog = {
  course: { id: courseId, title: 'Course', type: 'course', priceCents: 4900, vatRate: 23, deliveryMethod: 'pickup' },
  book: { id: bookId, title: 'Printed book', type: 'physical', priceCents: 3900, vatRate: 5, deliveryMethod: 'shipping' },
  download: { id: downloadId, title: 'Download', type: 'digital_download', priceCents: 2500, vatRate: 23, deliveryMethod: 'pickup' },
} as const;

const line = (productId: string, name: string, productType: OrderLine['productType'], grossCents: number, vatRate: 5 | 23): OrderLine => {
  const netCents = Math.round(grossCents * 100 / (100 + vatRate));
  return { productId, name, productType, grossCents, netCents, vatRate, vatCents: grossCents - netCents, vatExemptionBasis: null, issuedCount: null };
};
const productLine = (product: (typeof catalog)[keyof typeof catalog]): OrderLine => ({
  ...line(product.id, product.title, product.type, product.priceCents, product.vatRate),
  priceId: `price-${product.id}`,
});

const digitalCheckout = (apiVersion: string, suffix: string) => ({
  id: `evt_digital_${suffix}`,
  api_version: apiVersion,
  type: 'checkout.session.completed',
  livemode: true,
  data: { object: {
    id: `cs_live_digital${suffix}`,
    object: 'checkout.session',
    mode: 'payment',
    payment_status: 'paid',
    amount_total: 2500,
    currency: 'pln',
    customer_email: null,
    customer_details: { email: 'download@example.test' },
    payment_intent: `pi_digital_${suffix}`,
    metadata: { tenantId, productId: downloadId, checkoutSnapshotId: `snapshot-digital-${suffix}` },
  } },
});

const cases = [
  { name: '2020-03-02 recorded paid courier', event: legacyAddress, shipping: addressShipping, total: 9519, discount: 880 },
  { name: '2020-03-02 recorded free locker', event: legacyLocker, shipping: lockerShipping, total: 8800, discount: 0 },
  { name: '2025-09-30.clover recorded paid courier', event: cloverAddress, shipping: addressShipping, total: 9519, discount: 880 },
  { name: '2025-09-30.clover recorded free locker', event: cloverLocker, shipping: lockerShipping, total: 8800, discount: 0 },
  { name: '2020-03-02 synthetic digital download', event: digitalCheckout(legacyAddress.api_version, 'legacy'), shipping: null, total: 2500, discount: 0 },
  { name: '2025-09-30.clover synthetic digital download', event: digitalCheckout(cloverAddress.api_version, 'clover'), shipping: null, total: 2500, discount: 0 },
];

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
let app: ReturnType<typeof buildApp>;

beforeAll(async () => {
  database = await createTestDatabase(
    'together_stripe_webhook_versions_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/postgres',
  );
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost',
    BETTER_AUTH_SECRET: 'stripe-webhook-versions-test-secret-at-least-32-characters',
  }), { db: database.db, clock: { nowIso: () => now } });
  const stripe = createStripePaymentProvider(stripePaymentProviderConfig(createPaymentSecretResolvers(deps.tenantSecrets, database.db, deps.secretCrypto)));
  app = buildApp({ ...deps, dispatchEmail: () => undefined, payment: { ...deps.payment, verifyWebhookEvent: stripe.verifyWebhookEvent } });
  await database.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Replay workspace', createdAt: now });
  await database.db.insert(products).values(Object.values(catalog).map((product) => ({
    ...product, tenantId, slug: product.id, description: product.title, currency: 'PLN', published: true, createdAt: now,
  })));
  await database.db.insert(productPrices).values(Object.values(catalog).map((product) => ({
    id: `price-${product.id}`, tenantId, productId: product.id, kind: 'one_time' as const, interval: null,
    amountCents: product.priceCents, currency: 'PLN', active: true, createdAt: now,
  })));
  await deps.tenantSecrets.upsert(tenantId, buildTenantSecret(tenantId, 'stripe.webhookSecret', secret, deps));
}, 120_000);

afterAll(async () => { await database?.close(); });

const deliver = async (payload: string, processed: boolean) => {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
  const response = await app.request(`${baseUrl}${API_PATHS.stripeWebhook.replace(':tenantId', tenantId)}`, {
    method: 'POST',
    headers: { host: `${tenantId}.localhost:48730`, 'stripe-signature': `t=${timestamp},v1=${signature}`, 'content-type': 'application/json' },
    body: payload,
  });
  const body: unknown = await response.json();
  expect(response.status, `Signed webhook response: ${JSON.stringify(body)}`).toBe(200);
  expect(body).toStrictEqual({ ok: true, data: { received: true, processed } });
};

const settledRows = async (memberId: string, email: string, eventId: string) => ({
  orders: await database.db.query.orders.findMany({
    where: (table, { and, eq }) => and(eq(table.tenantId, tenantId), eq(table.memberId, memberId)),
  }),
  grants: await database.db.query.productGrants.findMany({
    where: (table, { and, eq }) => and(eq(table.tenantId, tenantId), eq(table.memberId, memberId)),
  }),
  events: await database.db.query.processedPaymentEvents.findMany({
    where: (table, { and, eq }) => and(eq(table.tenantId, tenantId), eq(table.id, eventId)),
  }),
  emails: await database.db.query.emailOutbox.findMany({
    columns: { id: true, kind: true },
    where: (table, { and, eq }) => and(eq(table.tenantId, tenantId), eq(table.to, email)),
  }),
});

describe('signed Stripe Checkout webhooks across recorded API versions', () => {
  it.each(cases)('settles $name once and ignores a duplicate delivery', async ({ event, shipping, total, discount }) => {
    const session = event.data.object;
    const { metadata } = session;
    const salesLinkId = 'salesLinkId' in metadata ? metadata.salesLinkId : null;
    const selection = shipping === null ? null : {
      rateId: shipping.rateId, label: shipping.label, amountCents: shipping.amountCents, vatRatePercent: shipping.vatRatePercent,
      carrier: shipping.carrier, pickupPoint: shipping.pickupPoint, allowedCountries: ['PL'],
    } satisfies CheckoutShippingSnapshot;
    const lines = selection === null ? [productLine(catalog.download)] : [
      productLine(catalog.course), productLine(catalog.book),
      line(`shipping:${selection.rateId}`, selection.label, 'shipping', selection.amountCents, selection.vatRatePercent),
    ];
    await database.db.insert(checkoutSnapshots).values({
      id: metadata.checkoutSnapshotId, tenantId, salesLinkId, mode: 'live', providerSessionId: session.id,
      lines, shipping: selection, currency: 'PLN', createdAt: now,
    });
    if ('checkoutConsentCaptureId' in metadata && metadata.checkoutConsentCaptureId !== undefined) {
      await deps.checkoutConsentCaptures.create(tenantId, {
        id: metadata.checkoutConsentCaptureId, createdAt: now,
        capture: {
          termsAccepted: true, termsUrl: 'https://store.example.test/terms', privacyUrl: 'https://store.example.test/privacy',
          selectedDefinitionIds: [], attachedDefinitionIds: [], collectedAt: now, confirmationBaseUrl: 'https://store.example.test',
        },
      });
    }

    const email = `${event.id.toLowerCase()}@example.test`;
    const payload = JSON.stringify({ ...event, data: { ...event.data, object: {
      ...session, customer_email: session.customer_email === null ? null : email, customer_details: { ...session.customer_details, email },
    } } });
    await deliver(payload, true);

    const member = await deps.members.findByEmail(tenantId, email);
    if (member === null) throw new Error(`No member enrolled for ${event.id}`);
    const settled = await settledRows(member.id, email, event.id);
    expect(settled.orders, 'Exactly one paid order with the recorded delivery').toMatchObject([{
      productId: metadata.productId, salesLinkId, kind: 'one_time', status: 'paid', provider: 'stripe', mode: 'live',
      amountCents: total, discountCents: discount, currency: 'PLN', shipping, fulfilmentStatus: shipping === null ? null : 'to_pack',
      providerObjectIds: { checkoutSession: session.id, paymentIntent: session.payment_intent },
    }]);
    expect(settled.grants, 'Access is granted only to the digital product in the order').toMatchObject([{
      productId: metadata.productId, memberId: member.id, source: 'stripe', mode: 'live', expiresAt: null,
    }]);
    expect(settled.events).toMatchObject([{ id: event.id, objectId: session.id, status: 'processed' }]);
    expect(settled.emails).toMatchObject([{ kind: 'welcome-sign-in' }]);

    await deliver(payload, false);
    expect(await settledRows(member.id, email, event.id), 'Redelivery does not change the order, grant, webhook ledger or email outbox').toStrictEqual(settled);
  });
});
