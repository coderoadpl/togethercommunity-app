import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { closeDb, createDb } from '#adapters/db/client.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import {
  checkoutSnapshots, coupons, members, memberSubscriptions, orders, organizationMembers, organizations, organizationSecrets, organizationStripeEndpoints, products, productPrices, salesLinks, tenants, tenantSecrets, user,
} from '#adapters/db/schema.js';
import { STRIPE_WEBHOOK_EVENTS } from '#adapters/payment/stripe.js';
import { createRecordedStripeProvider, signStripeFixture } from '#adapters/payment/stripe-testing.js';
import { API_PATHS, TENANT_HEADER } from '#core/contract/index.js';
import { ok } from '#core/domain/index.js';
import { createDirectSalesLinkCheckout, startCheckoutSession, validateCheckoutSelection } from '#core/server/index.js';

import { buildApp } from './app.js';
import { createDeps, createPaymentSecretResolvers, stripePaymentProviderConfig, type AppDeps } from './composition.js';
import { envSchema } from './env.js';

const at = '2026-11-25T12:00:00.000Z';
const baseUrl = 'http://localhost:48730';
const organizationKey = 'rk_live_organization_switch_private';
const organizationSecret = 'whsec_organization_switch_private';
const sharedKey = 'rk_live_shared_workspace_private';
const sharedSecret = 'whsec_shared_workspace_private';
const sharedEndpoint = 'we_shared_workspace_private';
const restoringEndpoint = 'we_restoring_workspace_private';
const calls: Array<{ authorization: string | null; method: string; path: string }> = [];
const healthyEndpointFor = (tenantId: string) => ({ status: 'enabled', url: `http://${tenantId}.localhost:48730/api/webhooks/stripe/${tenantId}`, enabled_events: [...STRIPE_WEBHOOK_EVENTS] });
let restoringEndpointState = healthyEndpointFor('restoring');
const sessions = new Map<string, Record<string, string>>();
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: AppDeps;

const PRODUCT_NUMBER: Readonly<Record<string, string>> = { fresh: '1', shared: '2', simulated: '3', restoring: '4', 'refused-checkout': '5', 'free-checkout': '6', 'direct-checkout': '7', 'refused-terms': '8', 'refused-stock': '9', 'single-connection-workspace': 'a', 'single-connection-organization': 'b', 'lease-lost': 'c', 'refused-coupon-stock': 'd', 'retry-source': 'e', 'refused-unit-stock': 'f', 'deadlock-workspace': '10', 'deadlock-organization': '11', 'free-repeat-single': '12', 'free-repeat-cart': '13' };
const productOf = (tenantId: string) => `00000000-0000-4000-8000-${(PRODUCT_NUMBER[tenantId] ?? '9').padStart(12, '0')}`;

const environmentFor = (databaseUrl: string) => envSchema.parse({
  NODE_ENV: 'test', DATABASE_URL: databaseUrl, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost',
  PAYMENT_PROVIDER: 'fake', BETTER_AUTH_SECRET: 'payment-switch-e2e-test-secret-32-characters',
});

beforeAll(async () => {
  database = await createTestDatabase('together_payment_switch_e2e_test', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  deps = createDeps(environmentFor(database.url), { db: database.db, clock: { nowIso: () => at } });
  deps.logger = { error: () => undefined, warn: () => undefined };
  deps.devEndpoints = { simulatedPayments: true, exposeMagicLinks: false };
  deps.dispatchEmail = () => undefined;
  deps.authPort = {
    ...deps.authPort,
    ensureUser: async (email) => ({ userId: `user-${email}`, created: true }),
    createEnrollmentMagicLink: async () => ({ url: 'https://example.test/magic' }),
    getAuthenticatedUser: async () => ({ sessionId: 'session-owner', userId: 'org-owner', email: 'org-owner@example.test', name: 'Owner', emailVerified: true, image: null }),
  };
  deps.payment = createRecordedStripeProvider(
    stripePaymentProviderConfig(createPaymentSecretResolvers(deps.tenantSecrets, database.db, deps.secretCrypto)),
    async (request) => {
      const path = new URL(request.url).pathname;
      calls.push({ authorization: request.headers.get('authorization'), method: request.method, path });
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', 'request-id': 'req_test' } });
      if (request.method === 'GET' && path === '/v1/webhook_endpoints/we_organization_switch') {
        return json({ id: 'we_organization_switch', object: 'webhook_endpoint', livemode: true, metadata: { organizationId: 'org-1' },
          status: 'enabled', url: `${baseUrl}/api/webhooks/stripe-organization/org-1`, enabled_events: [...STRIPE_WEBHOOK_EVENTS] });
      }
      if (request.method === 'GET' && path === `/v1/webhook_endpoints/${sharedEndpoint}`) {
        return json({ id: sharedEndpoint, object: 'webhook_endpoint', livemode: true, metadata: { tenantId: 'shared' }, ...healthyEndpointFor('shared') });
      }
      if (request.method === 'GET' && path === `/v1/webhook_endpoints/${restoringEndpoint}`) {
        return json({ id: restoringEndpoint, object: 'webhook_endpoint', livemode: true, metadata: { tenantId: 'restoring' }, ...restoringEndpointState });
      }
      if (request.method === 'POST' && path === '/v1/checkout/sessions') {
        const metadata = Object.fromEntries([...new URLSearchParams(await request.text())]
          .filter(([name]) => /^metadata\[[^\]]+\]$/.test(name)).map(([name, value]) => [name.slice(9, -1), value]));
        const id = `cs_switch_${String(sessions.size + 1)}`;
        sessions.set(id, metadata);
        return json({ id, url: `https://checkout.example.test/${id}` });
      }
      throw new Error('Unexpected provider request');
    },
  );
  const db = database.db;
  await db.insert(organizations).values({ id: 'org-1', slug: 'holding', name: 'Holding', createdAt: at, updatedAt: at });
  await db.insert(organizationMembers).values({ id: 'member-owner', organizationId: 'org-1', userId: 'org-owner', role: 'owner', createdAt: at, createdByUserId: 'operator' });
  await db.insert(organizationSecrets).values({ id: 'org-key', organizationId: 'org-1', key: 'stripe.restrictedKey', ...deps.secretCrypto.encrypt(organizationKey), maskedPreview: '••••vate', updatedAt: at });
  await db.insert(organizationStripeEndpoints).values({ organizationId: 'org-1', mode: 'live', endpointId: 'we_organization_switch', ...deps.secretCrypto.encrypt(organizationSecret),
    apiVersion: '2025-09-30.clover', updatedAt: at, updatedByUserId: 'org-owner' });
  for (const tenantId of Object.keys(PRODUCT_NUMBER)) {
    const amountCents = tenantId.startsWith('free-') ? 0 : 4900;
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: tenantId, organizationId: 'org-1', createdAt: at,
      ...(tenantId === 'direct-checkout' ? { termsUrl: 'https://example.test/terms', privacyUrl: 'https://example.test/privacy' } : {}),
    });
    await db.insert(products).values({ id: productOf(tenantId), tenantId, type: 'course', slug: 'guide', title: 'Guide', description: '', priceCents: amountCents, currency: 'PLN', published: true, accessItems: [], vatRate: 23, createdAt: at });
    await db.insert(productPrices).values({ id: `price-${tenantId}`, tenantId, productId: productOf(tenantId), kind: 'one_time', amountCents, currency: 'PLN', active: true, createdAt: at });
  }
  await db.insert(salesLinks).values({ id: 'guide-link', tenantId: 'direct-checkout', slug: 'guide', title: 'Guide', heading: 'Guide', description: '',
    productIds: [productOf('direct-checkout')], active: true, listed: true, revision: 1, createdAt: at, updatedAt: at });
  await db.insert(productPrices).values({ id: 'price-simulated-monthly', tenantId: 'simulated', productId: productOf('simulated'), kind: 'recurring', interval: 'month',
    amountCents: 1900, currency: 'PLN', active: true, createdAt: at });
  await db.insert(coupons).values({ id: 'coupon-simulated', tenantId: 'simulated', code: 'SIMULATED', kind: 'percent', value: 10, scope: { kind: 'all' }, appliesTo: 'both', createdAt: at });
  for (const [tenantId, endpoint] of [['shared', sharedEndpoint], ['restoring', restoringEndpoint]] as const) {
    await db.insert(tenantSecrets).values([
      { id: `${tenantId}-key`, tenantId, key: 'stripe.restrictedKey', ...deps.secretCrypto.encrypt(sharedKey), maskedPreview: '••••vate', updatedAt: at },
      { id: `${tenantId}-secret`, tenantId, key: 'stripe.webhookSecret', ...deps.secretCrypto.encrypt(sharedSecret), maskedPreview: '••••vate', updatedAt: at },
      { id: `${tenantId}-endpoint`, tenantId, key: 'stripe.webhookEndpointId', ...deps.secretCrypto.encrypt(endpoint), maskedPreview: '••••vate', updatedAt: at },
    ]);
  }
});
afterAll(async () => { await database?.close(); });

const switchSource = async (tenantId: string, source: 'organization' | 'workspace', now = at) => {
  const response = await buildApp({ ...deps, clock: { nowIso: () => now } }).request(`${baseUrl}${API_PATHS.organizationWorkspaceSourceSet.replace(':organizationId', 'org-1').replace(':tenantId', tenantId)}`, {
    method: 'POST', headers: { host: 'localhost:48730', origin: baseUrl, 'content-type': 'application/json', cookie: 'better-auth.session_token=test-session' },
    body: JSON.stringify({ group: 'payments_live', source }),
  });
  return { status: response.status, body: await response.json() };
};
const requestCheckout = (tenantId: string, email: string, appDeps = deps) => buildApp(appDeps).request(`${baseUrl}${API_PATHS.checkoutSession}`, {
  method: 'POST', headers: { [TENANT_HEADER]: tenantId, 'content-type': 'application/json' },
  body: JSON.stringify({ productId: productOf(tenantId), email, language: 'en' }),
});
const checkout = async (tenantId: string, email: string, appDeps = deps) => {
  const before = sessions.size;
  const response = await requestCheckout(tenantId, email, appDeps);
  expect(response.status).toBe(200);
  expect(sessions.size).toBe(before + 1);
  const id = [...sessions.keys()].at(-1) ?? '';
  return JSON.stringify({ id: `evt_${id}`, type: 'checkout.session.completed', livemode: true,
    data: { object: { id, metadata: sessions.get(id), customer: `cus_${id}`, customer_email: email,
      payment_status: 'paid', payment_intent: `pi_${id}`, amount_total: 4900, currency: 'pln' } } });
};
const checkoutSnapshotRepository = () => {
  const repository = deps.checkoutSnapshots;
  if (repository === undefined) throw new Error('Missing checkout snapshots fixture');
  return repository;
};
const checkoutWithoutAttachedSession = (tenantId: string, email: string) => checkout(tenantId, email, {
  ...deps,
  checkoutSnapshots: { ...checkoutSnapshotRepository(), attachProviderSession: async () => undefined },
});
const storedSecret = async (tenantId: string): Promise<string> => {
  const stored = await deps.tenantSecrets.findByKey(tenantId, 'stripe.webhookSecret');
  const decrypted = stored === null ? null : deps.secretCrypto.decrypt(stored);
  if (decrypted?.ok !== true) throw new Error('The workspace has no readable signing secret');
  return decrypted.value;
};
const deliver = async (route: 'organization' | 'workspace', tenantId: string, raw: string, appDeps = deps) => {
  const path = route === 'organization' ? '/api/webhooks/stripe-organization/org-1' : API_PATHS.stripeWebhook.replace(':tenantId', tenantId);
  const secret = route === 'organization' ? organizationSecret : await storedSecret(tenantId);
  const response = await buildApp(appDeps).request(`${baseUrl}${path}`, {
    method: 'POST', body: raw, headers: { 'stripe-signature': signStripeFixture(raw, secret) },
  });
  return { status: response.status, body: await response.json() };
};
const processed = (value: boolean) => ({ status: 200, body: { ok: true, data: { received: true, processed: value } } });
const rejectionsOf = async (tenantId: string) => database.db.query.paymentEventRejections.findMany({ where: (row, { eq }) => eq(row.tenantId, tenantId) });
const refundJobsOf = async (tenantId: string) => database.db.query.orderRefundJobs.findMany({ where: (row, { eq }) => eq(row.tenantId, tenantId) });
const ordersOf = async (tenantId: string) => database.db.query.orders.findMany({ where: (row, { eq }) => eq(row.tenantId, tenantId) });
const sourcesOf = async (tenantId: string) => database.db.query.tenantConfigSources.findMany({ where: (row, { eq }) => eq(row.tenantId, tenantId) });
const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
};
const snapshotsOf = async (tenantId: string) => database.db.query.checkoutSnapshots.findMany({ where: (row, { eq }) => eq(row.tenantId, tenantId) });
const configuredCheckoutSecrets = (): AppDeps['tenantSecrets'] => ({
  ...deps.tenantSecrets,
  findByKey: async (tenantId, key) => ({
    id: `stub-${key}`, tenantId, key, ...deps.secretCrypto.encrypt(key === 'stripe.restrictedKey' ? sharedKey : sharedSecret),
    maskedPreview: '', updatedAt: at,
  }),
});
const configureWorkspaceWebhook = async (tenantId: string): Promise<void> => {
  await database.db.insert(tenantSecrets).values([
    { id: `${tenantId}-key`, tenantId, key: 'stripe.restrictedKey', ...deps.secretCrypto.encrypt(sharedKey), maskedPreview: '', updatedAt: at },
    { id: `${tenantId}-signing`, tenantId, key: 'stripe.webhookSecret', ...deps.secretCrypto.encrypt(sharedSecret), maskedPreview: '', updatedAt: at },
  ]);
};
const afterGraceDepsFor = async (tenantId: string): Promise<AppDeps> => {
  const initial = await deps.stripeWebhookSource.read(tenantId, 'live');
  const expired = initial?.latestSwitch;
  if (expired == null) throw new Error('Missing switch fixture');
  const afterWindow = (state: typeof initial) => state?.latestSwitch?.id !== expired.id ? state : {
    ...state, observedAt: new Date(Date.parse(expired.at) + 60 * 60_000).toISOString(),
  };
  return { ...deps, stripeWebhookSource: {
    ...deps.stripeWebhookSource,
    read: async (...input) => afterWindow(await deps.stripeWebhookSource.read(...input)),
    inspect: (workspace, mode, decide) => deps.stripeWebhookSource.inspect(workspace, mode, (snapshot) =>
      decide({ ...snapshot, state: afterWindow(snapshot.state) })),
  } };
};


describe('switching the payment source end to end', () => {
  it.each(['workspace', 'organization'] as const)('records only positively owned events on the inactive %s route without provider lookups', async (route) => {
    const tenantId = `ownership-${route}`;
    await database.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Workspace', organizationId: 'org-1', createdAt: at });
    await database.db.insert(products).values({ id: tenantId, tenantId, slug: 'course', title: 'Course', description: '', priceCents: 4900, currency: 'PLN', createdAt: at });
    expect(await switchSource(tenantId, 'organization')).toMatchObject({ status: 200 });
    if (route === 'organization') expect(await switchSource(tenantId, 'workspace')).toMatchObject({ status: 200 });
    await configureWorkspaceWebhook(tenantId);
    const foreignId = `foreign-${route}`;
    await database.db.insert(tenants).values({ id: foreignId, slug: foreignId, name: 'Other workspace', createdAt: at });
    await database.db.insert(products).values({ id: foreignId, tenantId: foreignId, slug: 'course', title: 'Course', description: '', priceCents: 4900, currency: 'PLN', createdAt: at });
    await database.db.insert(user).values({ id: tenantId, email: `${tenantId}@example.test`, name: 'Buyer' });
    for (const owner of [tenantId, foreignId]) {
      const memberId = `${tenantId}-${owner}`;
      await database.db.insert(members).values({ id: memberId, tenantId: owner, userId: tenantId,
        email: `${tenantId}@example.test`, externalCustomerIds: owner === tenantId ? { stripe: `cus_${tenantId}` } : {}, createdAt: at });
      await database.db.insert(orders).values({ id: memberId, tenantId: owner, memberId, productId: owner,
        kind: 'one_time', status: 'paid', amountCents: 4900, currency: 'PLN', provider: 'stripe',
        providerObjectIds: { charge: `ch_${memberId}`, paymentIntent: `pi_${memberId}`, invoice: `in_${memberId}` }, createdAt: at });
    }
    const callCount = calls.length;
    const raw = (id: string, type: string, object: unknown) => JSON.stringify({ id, type, livemode: true, data: { object } });
    expect(await deliver(route, tenantId, raw(`evt_unknown_${route}`, 'customer.subscription.deleted', {
      id: `sub_unknown_${route}`, customer: `cus_${tenantId}`, status: 'canceled',
    }))).toEqual(processed(false));
    const refund = (owner: string) => raw(`evt_refund_${tenantId}_${owner}`, 'charge.refunded', {
      id: `ch_${tenantId}-${owner}`, customer: `cus_${tenantId}`, payment_intent: `pi_${tenantId}-${owner}`,
      invoice: `in_${tenantId}-${owner}`, amount: 4900, amount_refunded: 4900, refunded: true,
    });
    expect(await deliver(route, tenantId, refund(foreignId))).toEqual(processed(false));
    expect(await rejectionsOf(tenantId)).toEqual([]);
    expect(await deliver(route, tenantId, refund(tenantId))).toEqual(processed(false));
    expect(await rejectionsOf(tenantId)).toEqual([expect.objectContaining({ eventId: `evt_refund_${tenantId}_${tenantId}`, resolvedAt: null })]);
    await database.db.insert(productPrices).values({ id: tenantId, tenantId, productId: tenantId, kind: 'recurring', interval: 'month', amountCents: 4900, currency: 'PLN', active: true, createdAt: at });
    await database.db.insert(memberSubscriptions).values({ id: tenantId, tenantId, memberId: `${tenantId}-${tenantId}`, productId: tenantId, priceId: tenantId,
      provider: 'stripe', providerSubscriptionId: `sub_owned_${route}`, mode: 'live', status: 'active', currentPeriodEnd: at, createdAt: at, updatedAt: at });
    expect(await deliver(route, tenantId, raw(`evt_subscription_${route}`, 'customer.subscription.deleted', {
      id: `sub_owned_${route}`, status: 'canceled',
    }))).toEqual(processed(false));
    expect(await rejectionsOf(tenantId)).toEqual(expect.arrayContaining([expect.objectContaining({ eventId: `evt_subscription_${route}`, resolvedAt: null })]));
    expect(calls).toHaveLength(callCount);
    calls.length = 0;
  });

  it('does not record an inactive workspace delivery with conflicting signed checkout metadata', async () => {
    const tenantId = 'conflicting-checkout';
    const foreignId = 'foreign-checkout';
    await database.db.insert(tenants).values([
      { id: tenantId, slug: tenantId, name: 'Workspace', organizationId: 'org-1', createdAt: at },
      { id: foreignId, slug: foreignId, name: 'Other workspace', createdAt: at },
    ]);
    expect(await switchSource(tenantId, 'organization')).toMatchObject({ status: 200 });
    await configureWorkspaceWebhook(tenantId);
    const raw = JSON.stringify({ id: 'evt_conflicting_checkout', type: 'checkout.session.completed', livemode: true,
      data: { object: {
        id: 'cs_conflicting_checkout', metadata: { tenantId }, customer: 'cus_conflicting_checkout', customer_email: 'buyer@example.test',
        payment_status: 'paid', payment_intent: { id: 'pi_conflicting_checkout', metadata: { tenantId: foreignId } }, amount_total: 4900, currency: 'pln',
      } } });
    const callCount = calls.length;
    expect(await deliver('workspace', tenantId, raw)).toEqual(processed(false));
    expect(await rejectionsOf(tenantId)).toEqual([]);
    expect(await ordersOf(tenantId)).toEqual([]);
    expect(await database.db.query.processedPaymentEvents.findMany({ where: (row, { eq }) => eq(row.tenantId, tenantId) })).toEqual([]);
    expect(await database.db.query.productGrants.findMany({ where: (row, { eq }) => eq(row.tenantId, tenantId) })).toEqual([]);
    expect(calls).toHaveLength(callCount);
    calls.length = 0;
  });

  it('lets a fresh workspace take payments through the organization', async () => {
    expect(await switchSource('fresh', 'organization')).toEqual({ status: 200, body: { ok: true, data: { changed: true } } });
    expect(calls).toEqual([{ authorization: `Bearer ${organizationKey}`, method: 'GET', path: '/v1/webhook_endpoints/we_organization_switch' }]);
    calls.length = 0;
    const event = await checkout('fresh', 'fresh-buyer@example.test');
    expect(calls).toEqual([{ authorization: `Bearer ${organizationKey}`, method: 'POST', path: '/v1/checkout/sessions' }]);
    expect(await deliver('organization', 'fresh', event)).toEqual(processed(true));
    expect(await ordersOf('fresh')).toEqual([expect.objectContaining({ status: 'paid', amountCents: 4900 })]);
    expect(await deps.tenantSecrets.listByTenant('fresh')).toEqual([]);
    await deps.tenantSecrets.upsert('fresh', {
      id: 'fresh-signing', tenantId: 'fresh', key: 'stripe.webhookSecret', ...deps.secretCrypto.encrypt(sharedSecret), maskedPreview: '', updatedAt: at,
    });
    const next = await checkout('fresh', 'second-fresh-buyer@example.test');
    expect(await deliver('workspace', 'fresh', next)).toEqual(processed(false));
    expect(await deliver('organization', 'fresh', next)).toEqual(processed(true));
  });

  it('resolves a refused delivery when its prerequisite returns and applies the purchase only once', async () => {
    const tenantId = 'retry-source';
    expect(await switchSource(tenantId, 'organization')).toMatchObject({ status: 200, body: { data: { changed: true } } });
    const event = await checkout(tenantId, 'retry-buyer@example.test');
    const [snapshot] = await snapshotsOf(tenantId);
    if (snapshot === undefined) throw new Error('Missing checkout snapshot fixture');
    await database.db.execute("DELETE FROM checkout_snapshots WHERE tenant_id = 'retry-source'");
    const rejections = () => database.db.query.paymentEventRejections.findMany({ where: (row, { eq }) => eq(row.tenantId, tenantId) });
    const claims = () => database.db.query.processedPaymentEvents.findMany({ where: (row, { eq }) => eq(row.tenantId, tenantId) });
    const grants = () => database.db.query.productGrants.findMany({ where: (row, { eq }) => eq(row.tenantId, tenantId) });

    expect(await deliver('organization', tenantId, event)).toEqual({
      status: 400, body: { ok: false, error: { code: 'validation', message: 'Organization webhook refused: validation' } },
    });
    expect(await rejections()).toEqual([expect.objectContaining({ reasonCode: 'validation', attempts: 1, resolvedAt: null })]);
    expect(await claims()).toEqual([]);
    expect(await ordersOf(tenantId)).toEqual([]);
    expect(await grants()).toEqual([]);

    await database.db.insert(checkoutSnapshots).values(snapshot);
    expect(await deliver('organization', tenantId, event)).toEqual(processed(true));
    const settledRejections = await rejections();
    const settledClaims = await claims();
    const settledOrders = await ordersOf(tenantId);
    const settledGrants = await grants();
    expect(settledRejections).toEqual([expect.objectContaining({ attempts: 1, resolvedAt: expect.any(String) })]);
    expect(new Date(settledRejections[0]?.resolvedAt ?? '').toISOString()).toBe(at);
    expect(settledClaims).toEqual([expect.objectContaining({ status: 'processed', workerId: null })]);
    expect(settledOrders).toEqual([expect.objectContaining({ status: 'paid', amountCents: 4900 })]);
    expect(settledGrants).toHaveLength(1);

    expect(await deliver('organization', tenantId, event)).toEqual(processed(false));
    expect(await rejections()).toEqual(settledRejections);
    expect(await claims()).toEqual(settledClaims);
    expect(await ordersOf(tenantId)).toEqual(settledOrders);
    expect(await grants()).toEqual(settledGrants);
  });

  it.each(['workspace', 'organization'] as const)('fulfills a %s checkout with a single database connection', async (route) => {
    const tenantId = `single-connection-${route}`;
    if (route === 'organization') {
      expect(await switchSource(tenantId, 'organization')).toMatchObject({ status: 200 });
    } else {
      await configureWorkspaceWebhook(tenantId);
    }
    const event = await checkoutWithoutAttachedSession(tenantId, 'single-connection-buyer@example.test');
    const single = createDb('node-postgres', database.url, { max: 1, connectionTimeoutMillis: 1_000 });
    try {
      const singleDeps = createDeps(environmentFor(database.url), { db: single, clock: deps.clock });
      const outcome = await deliver(route, tenantId, event, {
        ...singleDeps, payment: deps.payment, logger: deps.logger, dispatchEmail: deps.dispatchEmail,
        authPort: { ...singleDeps.authPort, ensureUser: deps.authPort.ensureUser, createEnrollmentMagicLink: deps.authPort.createEnrollmentMagicLink },
      });
      expect(outcome).toEqual(processed(true));
      expect(await ordersOf(tenantId)).toEqual([expect.objectContaining({ status: 'paid', amountCents: 4900 })]);
      expect(await snapshotsOf(tenantId)).toEqual([expect.objectContaining({ providerSessionId: expect.stringMatching(/^cs_switch_/) })]);
    } finally {
      await closeDb(single);
    }
  });

  it.each([
    ['workspace', 'Internal error', ['event=', 'error=internal:']],
    ['organization', 'Organization webhook refused: internal', ['event=']],
  ] as const)('keeps database details of a deadlocked %s delivery out of the answer and applies the redelivery', async (route, message, detailedLogFields) => {
    const tenantId = `deadlock-${route}`;
    if (route === 'organization') {
      expect(await switchSource(tenantId, 'organization')).toMatchObject({ status: 200 });
    } else {
      await configureWorkspaceWebhook(tenantId);
    }
    const event = await checkout(tenantId, 'deadlock-buyer@example.test');
    const error = vi.fn<(line: string) => void>();
    const loggedDeps = { ...deps, logger: { ...deps.logger, error } };
    await database.db.execute(`CREATE FUNCTION raise_test_deadlock() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'deadlock detected' USING ERRCODE = 'deadlock_detected'; END $$`);
    try {
      await database.db.execute(`CREATE TRIGGER raise_test_deadlock BEFORE INSERT ON orders
        FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}') EXECUTE FUNCTION raise_test_deadlock()`);
      expect(await deliver(route, tenantId, event, loggedDeps)).toEqual({
        status: 500, body: { ok: false, error: { code: 'internal', message } },
      });
    } finally {
      await database.db.execute('DROP FUNCTION raise_test_deadlock() CASCADE');
    }
    const detailedLogs = error.mock.calls.flat().filter((line) => /insert into .*deadlock detected.*40P01/.test(line));
    expect(detailedLogs).toEqual(detailedLogFields.map((field) => expect.stringContaining(`[stripe-webhook] tenant=${tenantId} ${field}`)));
    expect(await rejectionsOf(tenantId)).toEqual([expect.objectContaining({ reasonCode: 'internal', attempts: 1, resolvedAt: null })]);
    expect(await ordersOf(tenantId)).toEqual([]);

    expect(await deliver(route, tenantId, event, loggedDeps)).toEqual(processed(true));
    expect(await rejectionsOf(tenantId)).toEqual([expect.objectContaining({ attempts: 1, resolvedAt: expect.any(String) })]);
    expect(await ordersOf(tenantId)).toEqual([expect.objectContaining({ status: 'paid', amountCents: 4900 })]);
  });

  it('rolls back a checkout application and asks for another delivery if the claim is no longer held', async () => {
    const tenantId = 'lease-lost';
    await configureWorkspaceWebhook(tenantId);
    const event = await checkoutWithoutAttachedSession(tenantId, 'lease-buyer@example.test');
    const reclaimedAt = '2026-11-25T12:06:00.000Z';
    const claimsOfTenant = () => database.db.query.processedPaymentEvents.findMany({ where: (row, { eq }) => eq(row.tenantId, tenantId) });
    let guards = 0;
    const stripeWebhookSource: AppDeps['stripeWebhookSource'] = {
      ...deps.stripeWebhookSource,
      run: async (id, mode, operation) => {
        const result = await deps.stripeWebhookSource.run(id, mode, operation);
        if (++guards === 1) {
          const [eventClaim] = await claimsOfTenant();
          if (eventClaim === undefined) throw new Error('Missing event claim fixture');
          expect(await deps.processedPaymentEvents.claim(tenantId, eventClaim, {
            workerId: 'other-worker', now: reclaimedAt, leaseExpiresAt: reclaimedAt,
          })).toBe('claimed');
        }
        return result;
      },
    };
    expect(await deliver('workspace', tenantId, event, { ...deps, stripeWebhookSource })).toMatchObject({ status: 500, body: { ok: false, error: { code: 'internal' } } });
    expect(await ordersOf(tenantId)).toEqual([]);
    expect(await snapshotsOf(tenantId)).toEqual([expect.objectContaining({ providerSessionId: null })]);
    expect(await claimsOfTenant()).toEqual([expect.objectContaining({ status: 'processing', workerId: 'other-worker' })]);
    expect(await deliver('workspace', tenantId, event, { ...deps, clock: { nowIso: () => reclaimedAt } })).toEqual(processed(true));
    expect(await ordersOf(tenantId)).toHaveLength(1);
  });

  it('lets a workspace without credentials switch immediately after a checkout is refused for missing credentials', async () => {
    const tenantId = 'refused-checkout';
    const callCount = calls.length;
    const response = await requestCheckout(tenantId, 'buyer@example.test');
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Stripe is not configured for this tenant' } });
    expect(calls).toHaveLength(callCount);
    const snapshots = await snapshotsOf(tenantId);
    expect(snapshots).toEqual([expect.objectContaining({ providerSessionId: null, mode: null, createdAt: at })]);

    expect(await switchSource(tenantId, 'organization')).toEqual({ status: 200, body: { ok: true, data: { changed: true } } });
    expect(await snapshotsOf(tenantId)).toEqual(snapshots);
  });

  it.each(['refused-terms', 'refused-stock'])('does not count a %s checkout toward a fresh switch', async (tenantId) => {
    const tenant = await deps.tenants.findById(tenantId);
    if (tenant === null) throw new Error('Missing checkout workspace fixture');
    const productId = productOf(tenantId);
    const noStock = tenantId === 'refused-stock';
    const input = { productId, email: 'buyer@example.test', ...(noStock ? {} : { couponCode: 'TERMS' }) };
    if (!noStock) {
      await database.db.insert(coupons).values({ id: 'coupon-terms', tenantId, code: 'TERMS', kind: 'percent', value: 10, scope: { kind: 'all' }, appliesTo: 'both', createdAt: at });
    }
    const selection = await validateCheckoutSelection(tenantId, input, deps);
    if (!selection.ok) throw new Error('Checkout selection failed');
    if (noStock) {
      expect(await deps.stock.enableTracking(tenantId, {
        productId, onHand: 0, lowStockThreshold: null, actorUserId: 'org-owner', now: at,
      })).toMatchObject({ ok: true });
    }
    const terms = noStock ? undefined : {
      termsUrl: 'https://example.test/terms', privacyUrl: 'https://example.test/privacy', termsAcceptanceMessage: 'x'.repeat(1201),
    };
    const callCount = calls.length;
    const ensureCouponPromotion = vi.fn(async () => ok({ stripeCouponId: 'coupon_fixture', stripePromotionCodeId: 'promo_fixture' }));
    const response = await startCheckoutSession(tenant, baseUrl, input, selection.value, {
      ...deps, tenantSecrets: configuredCheckoutSecrets(), payment: { ...deps.payment, ensureCouponPromotion },
    }, undefined, undefined, terms);
    expect(response).toMatchObject({ ok: false, error: noStock ? { code: 'sold_out' }
      : { code: 'validation', message: 'Checkout terms acceptance text exceeds 1200 characters' } });
    expect(calls).toHaveLength(callCount);
    expect(ensureCouponPromotion).not.toHaveBeenCalled();
    expect(await snapshotsOf(tenantId)).toEqual([expect.objectContaining({ providerSessionId: null, mode: null, createdAt: at })]);
    expect(await switchSource(tenantId, 'organization')).toMatchObject({ status: 200, body: { ok: true, data: { changed: true } } });
  });

  it('retains the provider promotion of a stock-refused paid coupon checkout and blocks a fresh switch', async () => {
    const tenantId = 'refused-coupon-stock';
    const tenant = await deps.tenants.findById(tenantId);
    if (tenant === null) throw new Error('Missing checkout workspace fixture');
    const productId = productOf(tenantId);
    const input = { productId, email: 'buyer@example.test', couponCode: 'SAVE' };
    await database.db.insert(coupons).values({ id: 'coupon-stock', tenantId, code: 'SAVE', kind: 'percent', value: 10,
      scope: { kind: 'all' }, appliesTo: 'both', createdAt: at });
    const selection = await validateCheckoutSelection(tenantId, input, deps);
    if (!selection.ok) throw new Error('Checkout selection failed');
    const providerIds = { stripeCouponId: 'coupon_stock', stripePromotionCodeId: 'promo_stock' };
    const ensureCouponPromotion = vi.fn(async () => {
      expect(await deps.stock.enableTracking(tenantId, {
        productId, onHand: 0, lowStockThreshold: null, actorUserId: 'org-owner', now: at,
      })).toMatchObject({ ok: true });
      return ok(providerIds);
    });
    const createCheckoutSession = vi.fn(deps.payment.createCheckoutSession);
    expect(await startCheckoutSession(tenant, baseUrl, input, selection.value, {
      ...deps, tenantSecrets: configuredCheckoutSecrets(), payment: { ...deps.payment, ensureCouponPromotion, createCheckoutSession },
    })).toMatchObject({ ok: false, error: { code: 'sold_out' } });
    expect(ensureCouponPromotion).toHaveBeenCalledOnce();
    expect(createCheckoutSession).not.toHaveBeenCalled();
    expect(await database.db.query.coupons.findFirst({ where: (row, { eq }) => eq(row.tenantId, tenantId) })).toMatchObject(providerIds);
    expect(await snapshotsOf(tenantId)).toEqual([expect.objectContaining({ providerSessionId: null, mode: 'live', createdAt: at })]);
    expect(await database.db.query.couponCheckoutSessions.findMany({ where: (row, { eq }) => eq(row.tenantId, tenantId) }))
      .toEqual([expect.objectContaining({ providerSessionId: null })]);
    expect(await switchSource(tenantId, 'organization', '2026-11-25T13:01:00.000Z')).toMatchObject({ status: 409, body: { ok: false,
      error: { code: 'conflict', details: { reason: 'provider_objects_present' } } } });
  });

  it('does not count a stock-refused per-unit coupon checkout toward a fresh switch', async () => {
    const tenantId = 'refused-unit-stock';
    const tenant = await deps.tenants.findById(tenantId);
    if (tenant === null) throw new Error('Missing checkout workspace fixture');
    const productId = productOf(tenantId);
    const input = { productId, email: 'buyer@example.test', couponCode: 'EACH' };
    await database.db.insert(coupons).values({ id: 'coupon-unit-stock', tenantId, code: 'EACH', kind: 'amount', value: 1000, currency: 'PLN',
      scope: { kind: 'all', mode: 'per_unit' }, appliesTo: 'one_time', createdAt: at });
    const selection = await validateCheckoutSelection(tenantId, input, deps);
    if (!selection.ok) throw new Error('Checkout selection failed');
    expect(await deps.stock.enableTracking(tenantId, {
      productId, onHand: 0, lowStockThreshold: null, actorUserId: 'org-owner', now: at,
    })).toMatchObject({ ok: true });
    const ensureCouponPromotion = vi.fn(deps.payment.ensureCouponPromotion);
    const createCheckoutSession = vi.fn(deps.payment.createCheckoutSession);
    expect(await startCheckoutSession(tenant, baseUrl, input, selection.value, {
      ...deps, tenantSecrets: configuredCheckoutSecrets(), payment: { ...deps.payment, ensureCouponPromotion, createCheckoutSession },
    })).toMatchObject({ ok: false, error: { code: 'sold_out' } });
    expect(ensureCouponPromotion).not.toHaveBeenCalled();
    expect(createCheckoutSession).not.toHaveBeenCalled();
    expect(await snapshotsOf(tenantId)).toEqual([expect.objectContaining({ providerSessionId: null, mode: null, createdAt: at })]);
    expect(await switchSource(tenantId, 'organization')).toMatchObject({ status: 200, body: { ok: true, data: { changed: true } } });
    expect(await switchSource(tenantId, 'workspace')).toMatchObject({ status: 200, body: { ok: true, data: { changed: true } } });
  });

  it('blocks a fresh payment source switch while direct checkout is waiting for its provider session', async () => {
    const tenantId = 'direct-checkout';
    const tenant = await deps.tenants.findById(tenantId);
    if (tenant === null) throw new Error('Missing direct checkout workspace');
    const started = deferred<string>();
    const provider = deferred<Awaited<ReturnType<AppDeps['payment']['createCheckoutSession']>>>();
    const providerSession = { sessionId: 'cs_direct_pending', url: 'https://checkout.example.test/cs_direct_pending' };
    const checkout = createDirectSalesLinkCheckout(tenant, baseUrl, {
      slug: 'guide', termsAcceptanceMessage: () => 'I accept the terms.', couponDisclosureMessage: () => '',
    }, {
      ...deps,
      tenantSecrets: configuredCheckoutSecrets(),
      payment: { ...deps.payment, createCheckoutSession: async (input) => {
        if (input.checkoutSnapshotId === undefined) throw new Error('Missing checkout snapshot reference');
        started.resolve(input.checkoutSnapshotId);
        return provider.promise;
      } },
    });
    let snapshotId: string;
    try {
      snapshotId = await Promise.race([started.promise, checkout.then(() => { throw new Error('Checkout finished before calling the provider'); })]);
      expect(await snapshotsOf(tenantId)).toEqual([expect.objectContaining({ id: snapshotId, mode: 'live', providerSessionId: null })]);
      expect(await switchSource(tenantId, 'organization')).toMatchObject({ status: 409, body: { ok: false,
        error: { code: 'conflict', details: { reason: 'checkout_in_progress' } } } });
    } finally {
      provider.resolve(ok(providerSession));
    }
    expect(await checkout).toEqual(ok({ url: providerSession.url }));
    expect(await snapshotsOf(tenantId)).toEqual([expect.objectContaining({ id: snapshotId, providerSessionId: providerSession.sessionId })]);
  });

  it('records the mode before a direct checkout starts coupon promotion setup', async () => {
    const tenantId = 'direct-checkout';
    const tenant = await deps.tenants.findById(tenantId);
    if (tenant === null) throw new Error('Missing direct checkout workspace');
    await database.db.insert(coupons).values({ id: 'coupon-direct', tenantId, code: 'DIRECT', kind: 'percent', value: 10, scope: { kind: 'all' }, appliesTo: 'both', createdAt: at });
    const snapshots = checkoutSnapshotRepository();
    const stages: string[] = [];
    let pendingSnapshotId: string | undefined;
    const sessionId = 'cs_direct_coupon';
    const response = await createDirectSalesLinkCheckout(tenant, baseUrl, {
      slug: 'guide', couponCode: 'DIRECT', termsAcceptanceMessage: () => 'I accept the terms.', couponDisclosureMessage: () => 'Coupon applied.',
    }, {
      ...deps, tenantSecrets: configuredCheckoutSecrets(),
      checkoutSnapshots: { ...snapshots, create: async (id, snapshot) => {
        await snapshots.create(id, snapshot);
        stages.push('snapshot');
        pendingSnapshotId = snapshot.id;
      } },
      payment: {
        ...deps.payment,
        ensureCouponPromotion: async () => {
          stages.push('promotion');
          expect(await snapshots.findById(tenantId, pendingSnapshotId ?? '')).toMatchObject({ mode: 'live', providerSessionId: null });
          return ok({ stripeCouponId: 'coupon_fixture', stripePromotionCodeId: 'promo_fixture' });
        },
        createCheckoutSession: async (input) => {
          stages.push('session');
          expect(input).toMatchObject({ checkoutSnapshotId: pendingSnapshotId, promotionCodeId: 'promo_fixture' });
          return ok({ sessionId, url: `https://checkout.example.test/${sessionId}` });
        },
      },
    });
    expect(response).toEqual(ok({ url: `https://checkout.example.test/${sessionId}` }));
    expect(stages).toEqual(['snapshot', 'promotion', 'session']);
  });

  it.each(['single', 'cart'] as const)('known defect: creates separate orders for identical free %s requests with the same attempt', async (kind) => {
    const tenantId = `free-repeat-${kind}`;
    const before = (await ordersOf(tenantId)).length;
    const input = {
      ...(kind === 'single' ? { productId: productOf(tenantId) } : { lines: [{ productId: productOf(tenantId), quantity: 1 }] }),
      email: `repeat-free-${kind}@example.test`, language: 'en', inlineAttemptId: crypto.randomUUID(),
    };
    const app = buildApp(deps);
    const request = () => app.request(`${baseUrl}${API_PATHS.checkoutSession}`, {
      method: 'POST', headers: { [TENANT_HEADER]: tenantId, 'content-type': 'application/json' }, body: JSON.stringify(input),
    });
    const responses = [await request(), await request()];
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const results = await Promise.all(responses.map((response) => response.json()));
    const urls = results.map((result) => z.object({ ok: z.literal(true), data: z.object({ free: z.literal(true), url: z.string() }) }).parse(result).data.url);
    expect(new Set(urls).size).toBe(2);
    expect(await ordersOf(tenantId)).toHaveLength(before + 2);
  });

  it('lets a workspace without credentials switch after completing a free order', async () => {
    const tenantId = 'free-checkout';
    const callCount = calls.length;
    expect((await requestCheckout(tenantId, 'buyer@example.test')).status).toBe(200);
    expect(calls).toHaveLength(callCount);
    expect(await ordersOf(tenantId)).toEqual([expect.objectContaining({ provider: 'simulated', status: 'paid', amountCents: 0 })]);
    const snapshots = await snapshotsOf(tenantId);
    expect(snapshots).toEqual([expect.objectContaining({ providerSessionId: expect.stringMatching(/^free_/), mode: null, createdAt: at })]);
    expect(await switchSource(tenantId, 'organization')).toEqual({ status: 200, body: { ok: true, data: { changed: true } } });
    expect(await snapshotsOf(tenantId)).toEqual(snapshots);
  });

  it('fulfills one order per event when a same-account workspace receives it on both routes, also concurrently', async () => {
    const first = await checkout('shared', 'first-buyer@example.test');
    expect(calls.at(-1)).toEqual({ authorization: `Bearer ${sharedKey}`, method: 'POST', path: '/v1/checkout/sessions' });
    expect(await deliver('organization', 'shared', first)).toEqual(processed(false));
    calls.length = 0;
    expect(await switchSource('shared', 'organization')).toEqual({ status: 200, body: { ok: true, data: { changed: true } } });
    expect(calls).toEqual([
      { authorization: `Bearer ${organizationKey}`, method: 'GET', path: '/v1/webhook_endpoints/we_organization_switch' },
      { authorization: `Bearer ${organizationKey}`, method: 'GET', path: `/v1/webhook_endpoints/${sharedEndpoint}` },
      { authorization: `Bearer ${sharedKey}`, method: 'GET', path: `/v1/webhook_endpoints/${sharedEndpoint}` },
    ]);
    const before = (await ordersOf('shared')).length;
    const inactiveDeps = { ...deps, logger: { ...deps.logger, error: vi.fn() }, dispatchEmail: vi.fn(),
      payment: { ...deps.payment, cancelSubscription: vi.fn(deps.payment.cancelSubscription) }, dispatchOrderRefunds: vi.fn() };
    const grantsBefore = await database.db.query.productGrants.findMany({ where: (row, { eq }) => eq(row.tenantId, 'shared') });
    const cancellations = JSON.stringify({ id: 'evt_inherited_cancel', type: 'customer.subscription.deleted', livemode: true,
      data: { object: { id: 'sub_inherited', metadata: { tenantId: 'shared' }, status: 'canceled' } } });
    const refund = JSON.stringify({ id: 'evt_inherited_refund', type: 'charge.refunded', livemode: true,
      data: { object: { id: 'ch_inherited', metadata: { tenantId: 'shared' }, amount: 4900, amount_refunded: 4900, refunded: true } } });
    const unavailable: AppDeps = { ...inactiveDeps, stripeWebhookSource: {
      ...deps.stripeWebhookSource,
      run: (tenantId, mode, action, organizationId) => deps.stripeWebhookSource.run(tenantId, mode, (tx) => action({
        ...tx, paymentEventRejections: { ...tx.paymentEventRejections, recordSourceRefusal: async () => { throw new Error('Storage unavailable'); } },
      }), organizationId),
    } };
    expect(await deliver('workspace', 'shared', first, unavailable)).toMatchObject({ status: 500, body: { ok: false, error: { code: 'internal' } } });
    expect(await rejectionsOf('shared')).toEqual([]);
    for (const raw of [first, cancellations, refund]) expect(await deliver('workspace', 'shared', raw, inactiveDeps)).toEqual(processed(false));
    expect(await database.db.query.productGrants.findMany({ where: (row, { eq }) => eq(row.tenantId, 'shared') })).toEqual(grantsBefore);
    expect(await refundJobsOf('shared')).toEqual([]);
    expect(inactiveDeps.payment.cancelSubscription).not.toHaveBeenCalled();
    expect(inactiveDeps.dispatchOrderRefunds).not.toHaveBeenCalled();
    expect(inactiveDeps.dispatchEmail).not.toHaveBeenCalled();
    expect(await rejectionsOf('shared')).toHaveLength(3);
    expect(await rejectionsOf('shared')).toEqual(expect.arrayContaining([
      expect.objectContaining({ eventId: 'evt_inherited_cancel', attempts: 1, resolvedAt: null }),
      expect.objectContaining({ eventId: 'evt_inherited_refund', attempts: 1, resolvedAt: null }),
    ]));
    expect(inactiveDeps.logger.error).toHaveBeenCalledWith(expect.stringContaining('[stripe-webhook] inherited-source tenant=shared mode=live'));
    expect(await deliver('workspace', 'shared', first)).toEqual(processed(false));
    const firstId = z.object({ id: z.string() }).parse(JSON.parse(first)).id;
    expect((await rejectionsOf('shared')).find((row) => row.eventId === firstId)).toMatchObject({ attempts: 2, resolvedAt: null });
    expect(await ordersOf('shared')).toHaveLength(before);
    expect(await deliver('organization', 'shared', first)).toEqual(processed(true));
    const resolved = await rejectionsOf('shared');
    expect(resolved.find((row) => row.eventId === firstId)).toMatchObject({ attempts: 2, resolvedAt: expect.any(String) });
    expect(await deliver('workspace', 'shared', first)).toEqual(processed(false));
    expect(await rejectionsOf('shared')).toEqual(resolved);
    expect(await ordersOf('shared')).toHaveLength(before + 1);

    const second = await checkout('shared', 'second-buyer@example.test');
    const answers = await Promise.all([deliver('workspace', 'shared', second), deliver('organization', 'shared', second)]);
    expect(answers.filter((answer) => JSON.stringify(answer) === JSON.stringify(processed(true)))).toEqual([processed(true)]);
    expect(answers.every((answer) => answer.status === 200 || answer.status === 409)).toBe(true);
    expect(await deliver('organization', 'shared', second)).toEqual(processed(false));
    expect(await ordersOf('shared')).toHaveLength(before + 2);

    const afterGraceDeps = await afterGraceDepsFor('shared');
    const afterWindow = await checkout('shared', 'after-window@example.test');
    expect(await deliver('workspace', 'shared', afterWindow, afterGraceDeps)).toEqual(processed(false));
    const callCount = calls.length;
    const invoice = JSON.stringify({ id: 'evt_refused_invoice_fixture', type: 'invoice.paid', livemode: true,
      data: { object: { id: 'in_fixture', subscription: 'sub_fixture', metadata: { tenantId: 'shared' }, amount_paid: 4900, currency: 'pln' } },
    });
    const enrich = vi.fn(deps.payment.enrichWebhookInvoice);
    expect(await deliver('workspace', 'shared', invoice, {
      ...afterGraceDeps, payment: { ...deps.payment, enrichWebhookInvoice: enrich },
    })).toEqual(processed(false));
    expect(enrich).not.toHaveBeenCalled();
    expect(calls).toHaveLength(callCount);
    const soldOut = await checkout('shared', 'sold-out-buyer@example.test');
    await deps.tenantSecrets.upsert('shared', {
      id: 'shared-secret-rotated', tenantId: 'shared', key: 'stripe.webhookSecret', ...deps.secretCrypto.encrypt('whsec_rotated_fixture'),
      maskedPreview: '', updatedAt: at,
    });
    expect(await deps.stock.enableTracking('shared', {
      productId: productOf('shared'), onHand: 0, lowStockThreshold: null, actorUserId: 'org-owner', now: at,
    })).toMatchObject({ ok: true });
    const appDeps = { ...deps, logger: { ...deps.logger, error: vi.fn() }, dispatchOrderRefunds: vi.fn() };
    expect(await deliver('workspace', 'shared', soldOut, appDeps)).toEqual(processed(false));
    expect(appDeps.logger.error).toHaveBeenCalledExactlyOnceWith(`[stripe-webhook] inherited-source tenant=shared mode=live event=${z.object({ id: z.string() }).parse(JSON.parse(soldOut)).id} type=checkout.session.completed`);
    expect(await ordersOf('shared')).toHaveLength(before + 2);
    expect(await refundJobsOf('shared')).toEqual([]);
    expect(appDeps.dispatchOrderRefunds).not.toHaveBeenCalled();

    expect(await switchSource('shared', 'workspace', '2026-11-25T12:06:00.000Z')).toEqual({ status: 200, body: { ok: true, data: { changed: true } } });
    expect(await deliver('workspace', 'shared', soldOut, appDeps)).toEqual(processed(true));
    expect(await ordersOf('shared')).toHaveLength(before + 3);
    expect(await refundJobsOf('shared')).toEqual([expect.objectContaining({ reason: 'out_of_stock' })]);
  });

  it('switches back only to an enabled endpoint addressed to the workspace, which then fulfils events of objects created while it inherited', async () => {
    const tenantId = 'restoring';
    const healthyEndpoint = healthyEndpointFor(tenantId);
    restoringEndpointState = healthyEndpoint;
    expect(await switchSource(tenantId, 'organization')).toEqual({ status: 200, body: { ok: true, data: { changed: true } } });
    const before = (await ordersOf(tenantId)).length;
    const whileRefused = await checkout(tenantId, 'refused-buyer@example.test');
    const unfit = [
      { ...healthyEndpoint, status: 'disabled' },
      { ...healthyEndpoint, url: `${baseUrl}/api/webhooks/stripe/${tenantId}` },
      { ...healthyEndpoint, enabled_events: healthyEndpoint.enabled_events.filter((type) => type !== 'checkout.session.completed') },
    ];
    for (const endpoint of unfit) {
      restoringEndpointState = endpoint;
      expect(await switchSource(tenantId, 'workspace')).toEqual({ status: 409, body: { ok: false,
        error: { code: 'conflict', message: expect.any(String), details: { reason: 'provider_account_mismatch' } } } });
      expect(await sourcesOf(tenantId)).toEqual([expect.objectContaining({ configGroup: 'payments_live', source: 'organization' })]);
    }
    expect(await deliver('organization', tenantId, whileRefused)).toEqual(processed(true));
    expect(await ordersOf(tenantId)).toHaveLength(before + 1);

    const whileInheriting = await checkout(tenantId, 'inheriting-buyer@example.test');
    const afterWindow = await afterGraceDepsFor(tenantId);
    expect(await deliver('workspace', tenantId, whileInheriting, afterWindow)).toEqual(processed(false));
    restoringEndpointState = healthyEndpoint;
    expect(await switchSource(tenantId, 'workspace')).toEqual({ status: 200, body: { ok: true, data: { changed: true } } });
    expect(await sourcesOf(tenantId)).toEqual([]);
    expect(await deliver('organization', tenantId, whileInheriting, afterWindow)).toEqual(processed(true));
    expect(await deliver('workspace', tenantId, whileInheriting, afterWindow)).toEqual(processed(false));
    expect(await ordersOf(tenantId)).toHaveLength(before + 2);
    const afterRestore = await checkout(tenantId, 'after-restore@example.test');
    expect(await deliver('organization', tenantId, afterRestore, await afterGraceDepsFor(tenantId))).toEqual(processed(false));
    expect(await deliver('workspace', tenantId, afterRestore)).toEqual(processed(true));
  });
});

describe('simulated payment history', () => {
  const simulate = async (path: string, body: unknown) => {
    const response = await buildApp(deps).request(`${baseUrl}${path}`, {
      method: 'POST', headers: { [TENANT_HEADER]: 'simulated', 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const parsed = z.object({ ok: z.literal(true), data: z.object({ subscriptionId: z.string().nullable().optional() }).passthrough() }).safeParse(await response.json());
    return { status: response.status, subscriptionId: parsed.success ? parsed.data.data.subscriptionId : undefined };
  };

  it('lets a workspace with simulated purchases, a simulated subscription cycle and a simulated coupon purchase switch the fresh way', async () => {
    const { subscriptionId, status } = await simulate(API_PATHS.devSimulatePurchase, { email: 'simulated-buyer@example.test', productId: productOf('simulated'), priceId: 'price-simulated-monthly' });
    expect(status).toBe(200);
    expect(subscriptionId).toEqual(expect.any(String));
    expect((await simulate(API_PATHS.devSubscriptionSimulateCycle, { subscriptionId })).status).toBe(200);
    expect((await simulate(API_PATHS.devSubscriptionSimulateFailure, { subscriptionId })).status).toBe(200);
    expect((await simulate(API_PATHS.devSimulatePurchase, { email: 'coupon-buyer@example.test', productId: productOf('simulated'), priceId: 'price-simulated', couponCode: 'SIMULATED' })).status).toBe(200);
    const events = await database.db.query.processedPaymentEvents.findMany({ where: (row, { eq }) => eq(row.tenantId, 'simulated') });
    expect(events.map((event) => event.id)).toEqual(expect.arrayContaining([expect.stringMatching(/^sim_evt_/), expect.stringMatching(/^event_simulated_/)]));
    expect(await database.db.query.couponCheckoutSessions.findMany({ where: (row, { eq }) => eq(row.tenantId, 'simulated') }))
      .toEqual([expect.objectContaining({ providerSessionId: expect.stringMatching(/^simulated_/) })]);

    const snapshots = await snapshotsOf('simulated');
    expect(snapshots).toEqual([expect.objectContaining({ providerSessionId: expect.stringMatching(/^simulated_/), mode: null })]);
    expect(await switchSource('simulated', 'organization')).toEqual({ status: 200, body: { ok: true, data: { changed: true } } });
    expect(await snapshotsOf('simulated')).toEqual(snapshots);
  });
});
