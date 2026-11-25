import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { organizationSecrets, organizations, organizationStripeEndpoints, orders, processedPaymentEvents, products, productPrices, tenantConfigSources, tenants } from '#adapters/db/schema.js';
import { createRecordedStripeProvider, signStripeFixture } from '#adapters/payment/stripe-testing.js';
import { API_PATHS, TENANT_HEADER } from '#core/contract/index.js';

import { buildApp } from './app.js';
import { createDeps, createPaymentSecretResolvers, stripePaymentProviderConfig, type AppDeps } from './composition.js';
import { envSchema } from './env.js';

const at = '2026-11-25T12:00:00.000Z';
const key = 'rk_live_organization_checkout_private';
const secret = 'whsec_organization_checkout_private';
const endpoint = 'we_organization_checkout_private';
const baseUrl = 'http://localhost:48730';
const productId = '00000000-0000-4000-8000-000000000001';
const exporter = new InMemorySpanExporter();
const tracer = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
const logs: string[] = [];
const calls: Array<{ authorization: string | null; path: string }> = [];
let checkoutMetadata: Record<string, string> = {};
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: AppDeps;

beforeAll(async () => {
  tracer.register();
  database = await createTestDatabase('together_orgstripe_checkout_test', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  deps = createDeps(envSchema.parse({ NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost', PAYMENT_PROVIDER: 'fake', BETTER_AUTH_SECRET: 'organization-checkout-test-secret-32-characters' }), { db: database.db, clock: { nowIso: () => at } });
  deps.logger = { error: (message) => logs.push(message), warn: (message) => logs.push(message) };
  deps.dispatchEmail = () => undefined;
  deps.authPort = { ...deps.authPort, ensureUser: async () => ({ userId: 'buyer-user', created: true }), createEnrollmentMagicLink: async () => ({ url: 'https://example.test/magic' }) };
  deps.payment = createRecordedStripeProvider(
    stripePaymentProviderConfig(createPaymentSecretResolvers(deps.tenantSecrets, database.db, deps.secretCrypto)),
    async (request) => {
      calls.push({ authorization: request.headers.get('authorization'), path: new URL(request.url).pathname });
      if (new URL(request.url).pathname !== '/v1/checkout/sessions') throw new Error('Unexpected provider request');
      checkoutMetadata = Object.fromEntries([...new URLSearchParams(await request.text())]
        .filter(([name]) => /^metadata\[[^\]]+\]$/.test(name)).map(([name, value]) => [name.slice(9, -1), value]));
      return new Response(JSON.stringify({ id: 'cs_organization_paid', url: 'https://checkout.example.test/session' }), {
        status: 200, headers: { 'content-type': 'application/json', 'request-id': 'req_checkout' },
      });
    },
  );
  await database.db.insert(organizations).values({ id: 'org-1', slug: 'holding', name: 'Holding', createdAt: at, updatedAt: at });
  await database.db.insert(tenants).values({ id: 'acme', slug: 'acme', name: 'Acme', organizationId: 'org-1', createdAt: at });
  await database.db.insert(organizationSecrets).values({ id: 'key-live', organizationId: 'org-1', key: 'stripe.restrictedKey', ...deps.secretCrypto.encrypt(key), maskedPreview: '••••vate', updatedAt: at });
  await database.db.insert(organizationStripeEndpoints).values({ organizationId: 'org-1', mode: 'live', endpointId: endpoint, ...deps.secretCrypto.encrypt(secret), apiVersion: '2025-09-30.clover', updatedAt: at, updatedByUserId: 'owner' });
  await database.db.insert(tenantConfigSources).values({ tenantId: 'acme', configGroup: 'payments_live', source: 'organization', updatedAt: at, updatedByUserId: 'owner' });
  await database.db.insert(products).values({ id: productId, tenantId: 'acme', type: 'course', slug: 'guide', title: 'Guide', description: '', priceCents: 4900, currency: 'PLN', published: true, accessItems: [], vatRate: 23, createdAt: at });
  await database.db.insert(productPrices).values({ id: 'price-guide', tenantId: 'acme', productId, kind: 'one_time', amountCents: 4900, currency: 'PLN', active: true, createdAt: at });
});
afterAll(async () => { await tracer.shutdown(); await database?.close(); });

const deliver = (app: ReturnType<typeof buildApp>, raw: string, signingSecret = secret) => app.request(`${baseUrl}/api/webhooks/stripe-organization/org-1`, {
  method: 'POST', body: raw, headers: { 'stripe-signature': signStripeFixture(raw, signingSecret) },
});

describe('organization checkout and webhook end to end', () => {
  it('starts a paid public checkout with the organization key and fulfills its signed event through the full application', async () => {
    const app = buildApp(deps);
    expect(await deps.paymentSource.read('acme', 'live')).toEqual({ source: 'organization', keyPresent: true, keyMode: 'live', webhookReady: true });
    const response = await app.request(`${baseUrl}${API_PATHS.checkoutSession}`, {
      method: 'POST', headers: { [TENANT_HEADER]: 'acme', 'content-type': 'application/json' },
      body: JSON.stringify({ productId, email: 'buyer@example.test', language: 'en' }),
    });
    expect({ status: response.status, body: await response.json() }).toMatchObject({ status: 200, body: { ok: true } });
    expect(calls).toEqual([{ authorization: `Bearer ${key}`, path: '/v1/checkout/sessions' }]);
    expect(checkoutMetadata).toMatchObject({ tenantId: 'acme', productId });
    const raw = JSON.stringify({ id: 'evt_organization_paid', type: 'checkout.session.completed', livemode: true,
      data: { object: { id: 'cs_organization_paid', metadata: checkoutMetadata, customer: 'cus_buyer', customer_email: 'buyer@example.test',
        payment_status: 'paid', payment_intent: 'pi_organization_paid', amount_total: 4900, currency: 'pln' } } });
    const first = await deliver(app, raw);
    expect({ status: first.status, body: await first.json() }).toEqual({ status: 200, body: { ok: true, data: { received: true, processed: true } } });
    const duplicate = await deliver(app, raw);
    expect(await duplicate.json()).toEqual({ ok: true, data: { received: true, processed: false } });
    const saved = await database.db.select().from(orders);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ tenantId: 'acme', status: 'paid', amountCents: 4900, providerObjectIds: { checkoutSession: 'cs_organization_paid' } });
    const processed = await database.db.select().from(processedPaymentEvents);
    expect(processed).toHaveLength(1);
    expect(processed[0]).toMatchObject({ tenantId: 'acme', id: 'evt_organization_paid' });
    expect(await deps.tenantSecrets.listByTenant('acme')).toEqual([]);
  });

  it('redacts provider verification failures in HTTP, logs and actual tracing output', async () => {
    const app = buildApp({ ...deps, payment: { ...deps.payment, verifyWebhookEvent: async () => { throw new Error(`${key} ${secret} ${endpoint}`); } } });
    const response = await deliver(app, '{}');
    const body: unknown = await response.json();
    expect(response.status).toBe(400);
    expect(body).toMatchObject({ ok: false });
    await tracer.forceFlush();
    const output = JSON.stringify({ body, logs, spans: exporter.getFinishedSpans().map((span) => ({ attributes: span.attributes, events: span.events })) });
    for (const value of [key, secret, endpoint]) expect(output).not.toContain(value);
  });
});
