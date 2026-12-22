import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { BETTER_AUTH_PASSWORD_SIGN_IN_PATH, BETTER_AUTH_SIGN_UP_PATH } from '#adapters/auth/create-auth.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { changeProposals, shopManagementKeyEvents, tenantAdmins, tenants } from '#adapters/db/schema.js';
import {
  API_PATHS,
  API_ROUTES,
  apiKeysShopManagementCreateOutputSchema,
  changeProposalProposedOutputSchema,
  SHOP_INTEGRATION_ROUTES,
  SHOP_ORDER_ROUTES,
  shopIntegrationContracts,
} from '#core/contract/index.js';
import { furgonetkaContracts } from '#core/contract/furgonetka.js';
import { err, integrationUnavailable, ok, type StorageConfiguration, type TenantSecretKey } from '#core/domain/index.js';

import { buildApp } from './app.js';
import { createDeps, type AppDeps } from './composition.js';
import { envSchema } from './env.js';

const baseUrl = 'http://localhost:48730';
const acmeHost = 'acme.localhost:48730';
const studioHost = 'studio.localhost:48730';
const email = 'shop-integrations-owner@example.test';
const password = 'shop-integrations-password-15';
const now = '2026-11-15T10:00:00.000Z';
const expiresAt = '2026-11-22T00:00:00.000Z';
const testEnv = {
  NODE_ENV: 'test', REALTIME_TRANSPORT: 'in-process',
  APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost',
  BETTER_AUTH_SECRET: 'shop-integration-routes-test-secret-at-least-32-characters',
};
const READ = 'shop:integrations:read';
const WRITE = 'shop:integrations:write';
const validNip = '1234563218';
const storage = {
  provider: 'minio', endpoint: 'https://storage.example.test', region: 'eu-central-1',
  bucket: 'shop-assets', accessKeyId: 'access-key-id', secretAccessKey: 'secret-access-key',
} as const;
const sender = {
  name: 'Warehouse', company: 'Example Press', email: 'warehouse@example.test', phone: '600700800',
  street: 'Garden Street', buildingNumber: '5', city: 'Warsaw', postCode: '00-950',
};

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let app: ReturnType<typeof buildApp>;
let deps: ReturnType<typeof createDeps>;
let ownerToken: string;
let ownerCookie: string;
let ownerId: string;
const registeredWebhooks: { tenantId: string; restrictedKey: string; webhookUrl: string }[] = [];
const deletedWebhooks: string[] = [];
const storageProbes: { input: StorageConfiguration; corsOrigins: string[] | undefined }[] = [];

const envelope = <S extends z.ZodTypeAny>(schema: S) => z.object({ ok: z.literal(true), data: schema });
const errorOf = async (response: Response) =>
  z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }).parse(await response.json()).error;

const ownerRequest = (method: string, path: string, body?: unknown, host = acmeHost) => app.request(`${baseUrl}${path}`, {
  method,
  headers: { host, authorization: `Bearer ${ownerToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const createShopKey = async (scopes: string[], host = acmeHost, mode: 'direct' | 'propose' = 'direct') => {
  const response = await ownerRequest(API_ROUTES.apiKeysShopManagementCreate.method, API_ROUTES.apiKeysShopManagementCreate.path, {
    name: `Shop ${scopes.join(' ')}`, scopes, expiresAt, mode,
  }, host);
  expect(response.status).toBe(200);
  return envelope(apiKeysShopManagementCreateOutputSchema).parse(await response.json()).data;
};

const keyed = (secret: string, method: string, path: string, body?: unknown, host = acmeHost) => app.request(`${baseUrl}${path}`, {
  method,
  headers: { host, 'x-api-key': secret, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const secretPath = (key: string): string => SHOP_INTEGRATION_ROUTES.deleteSecret.path.replace(':key', encodeURIComponent(key));

const storedSecret = async (tenantId: string, key: TenantSecretKey): Promise<string | null> => {
  const resolved = await deps.secretResolver.resolve(tenantId, key);
  return resolved.ok ? resolved.value : null;
};

const storedKeys = async (tenantId: string): Promise<string[]> =>
  (await deps.tenantSecrets.listByTenant(tenantId)).map((secret) => secret.key).toSorted();

const listSecrets = async (secret: string, host = acmeHost) => {
  const response = await keyed(secret, 'GET', SHOP_INTEGRATION_ROUTES.listSecrets.path, undefined, host);
  expect(response.status).toBe(200);
  return envelope(shopIntegrationContracts.listSecrets.output).parse(await response.json()).data;
};

const writeRoutes = [
  ['POST', SHOP_INTEGRATION_ROUTES.setSecret.path, { key: 'ifirma.username', value: 'refused' }],
  ['DELETE', secretPath('ifirma.username'), undefined],
  ['POST', SHOP_INTEGRATION_ROUTES.stripeConfigure.path, { mode: 'test', restrictedKey: 'rk_test_refused' }],
  ['POST', SHOP_INTEGRATION_ROUTES.stripeProbe.path, { mode: 'test' }],
  ['POST', SHOP_INTEGRATION_ROUTES.storageConfigure.path, storage],
  ['POST', SHOP_INTEGRATION_ROUTES.shipxConfigure.path, { production: { organizationId: '999' } }],
] as const;

const readRoutes = [SHOP_INTEGRATION_ROUTES.listSecrets.path, SHOP_INTEGRATION_ROUTES.shipxSettings.path] as const;

beforeAll(async () => {
  database = await createTestDatabase(
    'together_shop_integration_routes_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/postgres',
  );
  deps = createDeps(envSchema.parse({ ...testEnv, DATABASE_URL: database.url }), { db: database.db, clock: { nowIso: () => now } });
  let endpointSequence = 0;
  app = buildApp({
    ...deps,
    payment: {
      ...deps.payment,
      configureWebhook: async (input) => {
        registeredWebhooks.push(input);
        endpointSequence += 1;
        return ok({ webhookEndpointId: `we_fake_${String(endpointSequence)}`, webhookSecret: `whsec_fake_${input.tenantId}_${String(endpointSequence)}` });
      },
      deleteWebhookEndpoint: async (input) => {
        deletedWebhooks.push(input.webhookEndpointId);
        return ok({ deleted: true });
      },
      probeStripePermissions: async (input) => ok((['Webhook Endpoints', 'Checkout Sessions'] as const).map((resource) => ({
        resource, permission: 'write' as const, status: input.mode === 'test' ? 'ok' as const : 'missing' as const,
      }))),
    },
    storage: {
      ...deps.storage,
      probe: async (input, corsOrigins) => {
        storageProbes.push({ input, corsOrigins });
        return input.bucket === 'unreachable'
          ? err(integrationUnavailable('The bucket is unreachable'))
          : ok({ code: 'storage.available', message: 'Storage is available.' });
      },
    },
  });

  const signup = await app.request(`${baseUrl}${BETTER_AUTH_SIGN_UP_PATH}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ name: 'Shop Integrations Owner', email, password }),
  });
  expect(signup.status).toBe(200);
  ownerId = z.object({ user: z.object({ id: z.string() }) }).parse(await signup.json()).user.id;
  await database.db.execute(`update "user" set email_verified = true where id = '${ownerId}'`);
  for (const tenantId of ['acme', 'studio']) {
    await database.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Workspace', createdAt: now });
    await database.db.insert(tenantAdmins).values({ id: `grant-${tenantId}`, tenantId, userId: ownerId, role: 'owner' });
  }
  const signin = await app.request(`${baseUrl}${BETTER_AUTH_PASSWORD_SIGN_IN_PATH}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ email, password }),
  });
  expect(signin.status).toBe(200);
  ownerCookie = signin.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
  ownerToken = z.object({ token: z.string() }).parse(await signin.json()).token;
}, 120_000);

afterAll(async () => { await database?.close(); });

describe('Furgonetka order routes in each provider mode', () => {
  it('only enables keyed fulfilment for the fake provider and preserves real-provider session access', async () => {
    const writer = await createShopKey(['shop:orders:read', 'shop:fulfilment:write']);
    const orderId = 'unknown-order';
    const shipmentPath = SHOP_ORDER_ROUTES.furgonetkaShipment.path.replace(':orderId', orderId);
    const fakeRead = await keyed(writer.secret, 'GET', shipmentPath);
    expect(fakeRead.status).toBe(404);
    expect(await errorOf(fakeRead)).toMatchObject({ code: 'not_found' });

    const realDeps = createDeps(envSchema.parse({
      ...testEnv, DATABASE_URL: database.url, PAYMENT_PROVIDER: 'stripe', FURGONETKA_HTTP: 'enabled',
    }), { db: database.db, clock: { nowIso: () => now } });
    expect(realDeps.furgonetkaCheckout?.lookup).toBeTypeOf('function');
    expect(realDeps.furgonetkaCheckout?.map).toBeUndefined();
    const realApp = buildApp(realDeps);
    const routes = [SHOP_ORDER_ROUTES.furgonetkaShipment, SHOP_ORDER_ROUTES.furgonetkaQuote, SHOP_ORDER_ROUTES.furgonetkaBuy,
      SHOP_ORDER_ROUTES.furgonetkaRefresh, SHOP_ORDER_ROUTES.furgonetkaDiscard, SHOP_ORDER_ROUTES.furgonetkaLabel];
    for (const { method, path } of routes) {
      const response = await realApp.request(`${baseUrl}${path.replace(':orderId', orderId)}`, {
        method, headers: { host: acmeHost, 'x-api-key': writer.secret },
      });
      expect(response.status, `${method} ${path}`).toBe(412);
      expect(await errorOf(response)).toMatchObject({ code: 'integration_not_configured' });
    }
    const sessionRead = await realApp.request(`${baseUrl}${API_ROUTES.furgonetkaShipment.path.replace(':orderId', orderId)}`, {
      headers: { host: acmeHost, authorization: `Bearer ${ownerToken}` },
    });
    expect(sessionRead.status).toBe(404);
    expect(await errorOf(sessionRead)).toMatchObject({ code: 'not_found' });
  });
});

describe('Furgonetka configuration and browser OAuth', () => {
  it('separates integrations read and write, refuses mixed and proposed writes, and honors the deployment switch', async () => {
    const configure = SHOP_INTEGRATION_ROUTES.furgonetkaConfigure.path;
    const body = { slot: 'sandbox', app: { clientId: 'example-key', clientSecret: 'example-secret' } };
    const readOnly = await createShopKey([READ]);
    const proposed = await createShopKey([READ], acmeHost, 'propose');
    const writer = await createShopKey([READ, WRITE]);
    expect((await keyed(readOnly.secret, 'POST', configure, body)).status).toBe(403);
    expect((await keyed(proposed.secret, 'POST', configure, body)).ok).toBe(false);
    const mixed = await app.request(`${baseUrl}${configure}`, {
      method: 'POST', headers: { host: acmeHost, 'x-api-key': writer.secret, cookie: ownerCookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    expect(mixed.ok).toBe(false);
    const disabled = buildApp({ ...deps, shopManagementKeysSwitch: 'disabled' });
    expect((await disabled.request(`${baseUrl}${configure}`, { method: 'POST', headers: { host: acmeHost, 'x-api-key': writer.secret } })).status).toBe(404);
    const saved = await keyed(writer.secret, 'POST', configure, body);
    expect(saved.status).toBe(200);
    expect(await saved.text()).not.toContain('example-secret');
    const listed = await keyed(readOnly.secret, 'GET', SHOP_INTEGRATION_ROUTES.furgonetkaSettings.path);
    expect(listed.status).toBe(200);
  });

  it('keeps the same configuration slot isolated across two workspaces', async () => {
    const { furgonetkaConfigure: configure, furgonetkaSettings: settings } = SHOP_INTEGRATION_ROUTES;
    const acme = {
      tenantId: 'acme', host: acmeHost, key: await createShopKey([READ, WRITE], acmeHost),
      app: { clientId: 'fixture-client-1010', clientSecret: 'fixture-secret-1011' },
    };
    const studio = {
      tenantId: 'studio', host: studioHost, key: await createShopKey([READ, WRITE], studioHost),
      app: { clientId: 'fixture-client-2020', clientSecret: 'fixture-secret-2021' },
    };
    const slot = 'sandbox';
    for (const { key, host, app: credentials } of [acme, studio]) {
      const saved = await keyed(key.secret, configure.method, configure.path, { slot, app: credentials }, host);
      expect(saved.status).toBe(200);
    }
    for (const [workspace, other] of [[acme, studio], [studio, acme]] as const) {
      const foreignRead = await keyed(workspace.key.secret, settings.method, settings.path, undefined, other.host);
      const foreignWrite = await keyed(workspace.key.secret, configure.method, configure.path, { slot, app: workspace.app }, other.host);
      expect(foreignRead.status).toBe(401);
      expect(foreignWrite.status).toBe(401);
    }
    for (const { tenantId, host, app: credentials } of [acme, studio]) {
      const { secret } = await createShopKey([READ], host);
      const response = await keyed(secret, settings.method, settings.path, undefined, host);
      expect(response.status).toBe(200);
      const { slots } = envelope(furgonetkaContracts.settings.output).parse(await response.json()).data;
      expect(slots[slot]).toMatchObject({
        status: 'disconnected', clientId: `••••${credentials.clientId.slice(-4)}`, clientSecret: `••••${credentials.clientSecret.slice(-4)}`,
      });
      expect(await storedSecret(tenantId, 'furgonetka.sandbox.clientSecret')).toBe(credentials.clientSecret);
    }
  });

  it.each(['sandbox', 'production'])('connects the fake %s only from the owner browser and never echoes callback parameters', async (slot) => {
    const origin = `${new URL(baseUrl).protocol}//${acmeHost}`;
    const input = { slot, app: { clientId: 'example-app', clientSecret: 'example-browser-secret' } };
    expect((await ownerRequest('POST', API_ROUTES.furgonetkaConfigure.path, input)).status).toBe(200);
    expect((await ownerRequest('POST', API_ROUTES.furgonetkaOAuthStart.path, { slot })).status).toBe(403);
    const start = (requestOrigin: string) => app.request(`${origin}${API_ROUTES.furgonetkaOAuthStart.path}`, {
      method: 'POST', headers: { host: acmeHost, origin: requestOrigin, cookie: ownerCookie, 'content-type': 'application/json' }, body: JSON.stringify({ slot }),
    });
    expect((await start('http://studio.localhost:48730')).status).toBe(403);
    const response = await start(origin);
    expect(response.status).toBe(200);
    const { url } = envelope(z.object({ url: z.string().url() })).parse(await response.json()).data;
    const callback = (target: string) => app.request(target, { headers: { host: acmeHost, cookie: ownerCookie } });
    const duplicate = await callback(`${url}&code=another-code`);
    expect(duplicate.headers.get('location')).toBe('/panel/integrations?furgonetka=failed#carriers');
    const connected = await callback(url);
    expect(connected.status).toBe(303);
    expect(connected.headers.get('location')).toBe('/panel/integrations?furgonetka=connected#carriers');
    expect(connected.headers.get('cache-control')).toContain('no-store');
    expect(connected.headers.get('referrer-policy')).toBe('no-referrer');
    expect((await callback(url)).headers.get('location')).toBe('/panel/integrations?furgonetka=failed#carriers');
    const services = await ownerRequest('GET', `${API_ROUTES.furgonetkaServices.path}?slot=${slot}`);
    expect(services.status).toBe(200);
    const companyId = slot === 'sandbox' ? 101 : 201;
    expect(await services.json()).toMatchObject({ ok: true, data: [
      { carrierCode: 'dpd', companyId, serviceId: companyId + 1, owner: 'furgonetka' },
      { carrierCode: 'dpd', companyId, serviceId: companyId + 2, owner: 'client' },
    ] });
  });
});

describe('shop integration routes with a shop management key', () => {
  it('configures test-mode Stripe with a unique endpoint secret and keeps the live pair and another workspace intact', async () => {
    const liveSession = await ownerRequest(API_ROUTES.stripeConfigure.method, API_ROUTES.stripeConfigure.path, { mode: 'live', restrictedKey: 'rk_live_acme_owner' });
    expect(liveSession.status).toBe(200);
    const studio = await createShopKey([READ, WRITE], studioHost);
    const studioConfigured = await keyed(studio.secret, 'POST', SHOP_INTEGRATION_ROUTES.stripeConfigure.path, { mode: 'test', restrictedKey: 'rk_test_studio' }, studioHost);
    expect(studioConfigured.status).toBe(200);
    const studioBefore = await deps.tenantSecrets.listByTenant('studio');
    const liveBefore = {
      key: await storedSecret('acme', 'stripe.restrictedKey'),
      secret: await storedSecret('acme', 'stripe.webhookSecret'),
      endpoint: await storedSecret('acme', 'stripe.webhookEndpointId'),
    };
    expect(liveBefore.key).toBe('rk_live_acme_owner');

    const { secret } = await createShopKey([READ, WRITE]);
    const configured = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.stripeConfigure.path, { mode: 'test', restrictedKey: 'rk_test_acme' });
    expect(configured.status).toBe(200);
    expect(envelope(shopIntegrationContracts.stripeConfigure.output).parse(await configured.json()).data)
      .toEqual({ mode: 'test', webhookUrl: 'http://acme.localhost:48730/api/webhooks/stripe/acme?mode=test' });
    expect(registeredWebhooks.at(-1)).toEqual({ tenantId: 'acme', restrictedKey: 'rk_test_acme', webhookUrl: 'http://acme.localhost:48730/api/webhooks/stripe/acme?mode=test' });

    const testSecret = await storedSecret('acme', 'stripe.testWebhookSecret');
    expect(testSecret).toMatch(/^whsec_fake_acme_\d+$/u);
    expect(testSecret).not.toBe(await storedSecret('studio', 'stripe.testWebhookSecret'));
    expect(testSecret).not.toBe(liveBefore.secret);
    expect(await storedSecret('acme', 'stripe.testRestrictedKey')).toBe('rk_test_acme');
    expect({
      key: await storedSecret('acme', 'stripe.restrictedKey'),
      secret: await storedSecret('acme', 'stripe.webhookSecret'),
      endpoint: await storedSecret('acme', 'stripe.webhookEndpointId'),
    }).toEqual(liveBefore);
    expect(await deps.tenantSecrets.listByTenant('studio')).toEqual(studioBefore);
    expect(deletedWebhooks).toEqual([]);

    const listed = await listSecrets(secret);
    expect(listed.stripeMode).toBe('live');
    expect(listed.secrets.map((entry) => entry.key)).toEqual(expect.arrayContaining(['stripe.testRestrictedKey', 'stripe.testWebhookSecret', 'stripe.testWebhookEndpointId']));
    expect(JSON.stringify(listed)).not.toContain('rk_test_acme');
    expect(JSON.stringify(listed)).not.toContain(testSecret ?? 'missing');
    expect(listed.secrets.find((entry) => entry.key === 'stripe.testRestrictedKey')?.maskedPreview).toBe('••••acme');
  });

  it('rejects a Stripe key of the other mode before any provider call or write', async () => {
    const { secret } = await createShopKey([WRITE]);
    const before = await deps.tenantSecrets.listByTenant('acme');
    const calls = registeredWebhooks.length;
    for (const body of [{ mode: 'test', restrictedKey: 'rk_live_wrong_slot' }, { mode: 'test', restrictedKey: 'sk_test_secret' }, { mode: 'test' }]) {
      const response = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.stripeConfigure.path, body);
      expect(response.status).toBe(400);
      expect((await errorOf(response)).code).toBe('validation');
    }
    expect(registeredWebhooks).toHaveLength(calls);
    expect(await deps.tenantSecrets.listByTenant('acme')).toEqual(before);
  });

  it('probes the stored Stripe key through the payment provider', async () => {
    const { secret } = await createShopKey([WRITE]);
    const response = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.stripeProbe.path, { mode: 'test' });
    expect(response.status).toBe(200);
    expect(envelope(shopIntegrationContracts.stripeProbe.output).parse(await response.json()).data)
      .toMatchObject({ mode: 'test', allOk: true, checkedAt: now });
    const invalid = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.stripeProbe.path, { mode: 'staging' });
    expect(invalid.status).toBe(400);
  });

  it('probes and stores storage with the workspace origins and rejects a malformed or unreachable bucket before persistence', async () => {
    const { secret } = await createShopKey([READ, WRITE]);
    const configured = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.storageConfigure.path, storage);
    expect(configured.status).toBe(200);
    expect(envelope(shopIntegrationContracts.storageConfigure.output).parse(await configured.json()).data)
      .toEqual({ diagnostic: { code: 'storage.available', message: 'Storage is available.' }, secret: { key: 's3.configuration', maskedPreview: '••••', updatedAt: now } });
    expect(storageProbes.at(-1)).toEqual({ input: storage, corsOrigins: ['http://acme.localhost:48730', baseUrl] });
    expect(JSON.parse(await storedSecret('acme', 's3.configuration') ?? '{}')).toEqual(storage);

    const probes = storageProbes.length;
    for (const body of [
      { ...storage, endpoint: 'ftp://storage.example.test' },
      { ...storage, provider: 'unknown' },
      { ...storage, secretAccessKey: '' },
    ]) {
      const response = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.storageConfigure.path, body);
      expect(response.status).toBe(400);
      expect((await errorOf(response)).code).toBe('validation');
    }
    expect(storageProbes).toHaveLength(probes);
    const unreachable = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.storageConfigure.path, { ...storage, bucket: 'unreachable' });
    expect(unreachable.status).toBe(503);
    expect(JSON.parse(await storedSecret('acme', 's3.configuration') ?? '{}')).toEqual(storage);
  });

  it('configures the ShipX slots, sender and sending methods, shows them masked and writes no other secret name', async () => {
    const { secret } = await createShopKey([READ, WRITE]);
    const keysBefore = await storedKeys('acme');
    const sandbox = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.shipxConfigure.path, {
      sender, sandbox: { organizationId: '12345', token: 'shipx-token-abcd' },
    });
    expect(sandbox.status).toBe(200);
    expect(envelope(shopIntegrationContracts.shipxConfigure.output).parse(await sandbox.json()).data).toEqual({
      source: 'workspace',
      sender, lockerSendingMethod: 'parcel_locker', courierSendingMethod: 'pop',
      sandbox: { organizationId: { maskedPreview: '••••2345', updatedAt: now }, token: { maskedPreview: '••••abcd', updatedAt: now }, configured: true },
      production: { organizationId: null, token: null, configured: false },
    });
    const production = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.shipxConfigure.path, {
      lockerSendingMethod: 'pop', courierSendingMethod: 'dispatch_order',
      production: { organizationId: '67890', token: 'shipx-live-token-wxyz' },
    });
    expect(production.status).toBe(200);
    const view = envelope(shopIntegrationContracts.shipxConfigure.output).parse(await production.json()).data;
    expect(view).toEqual({
      source: 'workspace',
      sender, lockerSendingMethod: 'pop', courierSendingMethod: 'dispatch_order',
      sandbox: { organizationId: { maskedPreview: '••••2345', updatedAt: now }, token: { maskedPreview: '••••abcd', updatedAt: now }, configured: true },
      production: { organizationId: { maskedPreview: '••••7890', updatedAt: now }, token: { maskedPreview: '••••wxyz', updatedAt: now }, configured: true },
    });
    const shown = await keyed(secret, 'GET', SHOP_INTEGRATION_ROUTES.shipxSettings.path);
    expect(shown.status).toBe(200);
    expect(envelope(shopIntegrationContracts.shipxSettings.output).parse(await shown.json()).data).toEqual(view);
    expect(await storedSecret('acme', 'shipx.sandbox.token')).toBe('shipx-token-abcd');
    expect(await storedSecret('acme', 'shipx.production.token')).toBe('shipx-live-token-wxyz');
    const added = (await storedKeys('acme')).filter((key) => !keysBefore.includes(key));
    expect(added.toSorted()).toEqual(['shipx.production.organizationId', 'shipx.production.token', 'shipx.sandbox.organizationId', 'shipx.sandbox.token']);

    const others = (await deps.tenantSecrets.listByTenant('acme')).filter((row) => !row.key.startsWith('shipx.'));
    for (const body of [
      { production: { organizationId: 'not-a-number' } },
      { sender: { ...sender, phone: '12' } },
      { sender: { ...sender, postCode: '00950' } },
      { sandbox: { token: 'replacement', clearCredentials: true } },
      { environment: 'sandbox' },
      { courierSendingMethod: null },
      { courierSendingMethod: 'parcel_locker' },
      { organizationId: '11111' },
      { token: 'replacement' },
      { clearCredentials: true },
      { unknownField: true },
      { live: { organizationId: '11111', token: 'replacement' } },
      { production: { key: 'stripe.restrictedKey', token: 'rk_live_smuggled' } },
      { 'stripe.restrictedKey': 'rk_live_smuggled' },
      { production: { 'shipx.organizationId': '11111' } },
    ]) {
      const response = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.shipxConfigure.path, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect((await errorOf(response)).code).toBe('validation');
    }
    const after = await keyed(secret, 'GET', SHOP_INTEGRATION_ROUTES.shipxSettings.path);
    expect(envelope(shopIntegrationContracts.shipxSettings.output).parse(await after.json()).data).toEqual(view);
    expect(await storedSecret('acme', 'shipx.production.token')).toBe('shipx-live-token-wxyz');
    expect((await deps.tenantSecrets.listByTenant('acme')).filter((row) => !row.key.startsWith('shipx.'))).toEqual(others);

    const cleared = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.shipxConfigure.path, { production: { clearCredentials: true } });
    expect(cleared.status).toBe(200);
    expect(envelope(shopIntegrationContracts.shipxConfigure.output).parse(await cleared.json()).data).toEqual({
      ...view, production: { organizationId: null, token: null, configured: false },
    });
    expect(await storedSecret('acme', 'shipx.sandbox.token')).toBe('shipx-token-abcd');
    expect(await storedKeys('acme')).not.toContain('shipx.production.token');
    expect((await deps.tenantSecrets.listByTenant('acme')).filter((row) => !row.key.startsWith('shipx.'))).toEqual(others);
  });

  it('rejects an unknown field at any level of a configure body before any provider call or write', async () => {
    const { secret } = await createShopKey([READ, WRITE]);
    const before = await deps.tenantSecrets.listByTenant('acme');
    const webhooks = registeredWebhooks.length;
    const probes = storageProbes.length;
    for (const [path, body] of [
      [SHOP_INTEGRATION_ROUTES.shipxConfigure.path, { sender: { ...sender, compnay: 'Other Press' } }],
      [SHOP_INTEGRATION_ROUTES.stripeConfigure.path, { mode: 'test', restrictedKey: 'rk_test_strict', webhookSecret: 'whsec_typed' }],
      [SHOP_INTEGRATION_ROUTES.stripeProbe.path, { mode: 'test', verbose: true }],
      [SHOP_INTEGRATION_ROUTES.storageConfigure.path, { ...storage, bucket: 'strict-bucket', forcePathStyle: true }],
      [SHOP_INTEGRATION_ROUTES.setSecret.path, { key: 'ksef.token', value: 'ksef-strict-token', environment: 'test' }],
    ] as const) {
      const response = await keyed(secret, 'POST', path, body);
      expect(response.status, path).toBe(400);
      expect((await errorOf(response)).code).toBe('validation');
    }
    expect(registeredWebhooks).toHaveLength(webhooks);
    expect(storageProbes).toHaveLength(probes);
    expect(await deps.tenantSecrets.listByTenant('acme')).toEqual(before);
  });

  it('sets, lists masked and deletes the allow-listed iFirma and KSeF credentials', async () => {
    const { secret } = await createShopKey([READ, WRITE]);
    for (const [key, value] of [
      ['ifirma.invoiceApiKey', 'ifirma-hmac-key-0001'],
      ['ifirma.username', 'seller-login'],
      ['ksef.token', 'ksef-live-token-9999'],
      ['ksef.contextNip', ` ${validNip} `],
      ['ksef.test.token', 'ksef-test-token-7777'],
      ['ksef.test.contextNip', validNip],
    ] as const) {
      const response = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.setSecret.path, { key, value });
      expect(response.status, key).toBe(200);
      expect(envelope(shopIntegrationContracts.setSecret.output).parse(await response.json()).data.secret)
        .toEqual({ key, maskedPreview: `••••${value.trim().slice(-4)}`, updatedAt: now });
    }
    expect(await storedSecret('acme', 'ksef.contextNip')).toBe(validNip);
    const listed = await listSecrets(secret);
    expect(listed.secrets.find((entry) => entry.key === 'ifirma.invoiceApiKey')?.maskedPreview).toBe('••••0001');
    expect(JSON.stringify(listed)).not.toContain('ifirma-hmac-key-0001');

    const deleted = await keyed(secret, 'DELETE', secretPath('ksef.test.token'));
    expect(deleted.status).toBe(200);
    expect(envelope(shopIntegrationContracts.deleteSecret.output).parse(await deleted.json()).data).toEqual({ key: 'ksef.test.token' });
    expect(await storedKeys('acme')).not.toContain('ksef.test.token');
    const again = await keyed(secret, 'DELETE', secretPath('ksef.test.token'));
    expect(again.status).toBe(404);
  });

  it.each([
    'stripe.restrictedKey', 'stripe.testRestrictedKey', 'stripe.webhookSecret', 'stripe.testWebhookEndpointId',
    's3.configuration', 's3.accessKeyId', 'shipx.token', 'shipx.organizationId', 'telemetry.mongodb',
    'shipx.sandbox.organizationId', 'shipx.sandbox.token', 'shipx.production.organizationId', 'shipx.production.token',
    'bunny.apiKey', 'ses.secretAccessKey', 'smtp.password', 'resend.apiKey', 'analyticsMetaCapiAccessToken', 'unknown.key',
  ])('rejects a generic write and delete of %s with validation and keeps every secret', async (key) => {
    const { secret } = await createShopKey([READ, WRITE]);
    const before = await deps.tenantSecrets.listByTenant('acme');
    const set = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.setSecret.path, { key, value: key.startsWith('stripe.') ? 'rk_live_raw_override' : 'raw-override' });
    expect(set.status).toBe(400);
    expect((await errorOf(set)).code).toBe('validation');
    const removed = await keyed(secret, 'DELETE', secretPath(key));
    expect(removed.status).toBe(400);
    expect((await errorOf(removed)).code).toBe('validation');
    expect(await deps.tenantSecrets.listByTenant('acme')).toEqual(before);
  });

  it.each([
    ['a webhook signing secret', 'stripe.testWebhookSecret'],
    ['a webhook endpoint id', 'stripe.webhookEndpointId'],
    ['the Meta Conversions API token', 'analyticsMetaCapiAccessToken'],
    ['a video-hosting credential', 'bunny.securityKey'],
    ['a mail credential', 'ses.accessKeyId'],
    ['a carrier credential', 'shipx.organizationId'],
    ['a carrier slot credential', 'shipx.production.token'],
  ] as const)('refuses a key the generic write and delete of %s that an owner session stored, and the owner session still removes it', async (_group, key) => {
    const stored = await ownerRequest(API_ROUTES.tenantSecretSet.method, API_ROUTES.tenantSecretSet.path, { key, value: `owner-${key}` });
    expect(stored.status, key).toBe(200);
    const { secret } = await createShopKey([READ, WRITE]);
    const before = await deps.tenantSecrets.listByTenant('acme');
    const set = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.setSecret.path, { key, value: 'key-override' });
    expect(set.status, key).toBe(400);
    expect((await errorOf(set)).code).toBe('validation');
    const removed = await keyed(secret, 'DELETE', secretPath(key));
    expect(removed.status, key).toBe(400);
    expect((await errorOf(removed)).code).toBe('validation');
    expect(await deps.tenantSecrets.listByTenant('acme')).toEqual(before);
    expect(await storedSecret('acme', key)).toBe(`owner-${key}`);
    const ownerRemoved = await ownerRequest(API_ROUTES.tenantSecretDelete.method, API_PATHS.tenantSecretDelete.replace(':key', key));
    expect(ownerRemoved.status, key).toBe(200);
    expect(await storedKeys('acme')).not.toContain(key);
  });

  it('refuses a key the generic write and delete of an unknown secret name', async () => {
    const { secret } = await createShopKey([READ, WRITE]);
    const before = await deps.tenantSecrets.listByTenant('acme');
    for (const [method, path, body] of [
      ['POST', SHOP_INTEGRATION_ROUTES.setSecret.path, { key: 'payments.payoutAccount', value: 'key-override' }],
      ['DELETE', secretPath('payments.payoutAccount'), undefined],
    ] as const) {
      const response = await keyed(secret, method, path, body);
      expect(response.status, method).toBe(400);
      expect((await errorOf(response)).code).toBe('validation');
    }
    expect(await deps.tenantSecrets.listByTenant('acme')).toEqual(before);
  });

  it.each([
    ['an invalid KSeF NIP', { key: 'ksef.contextNip', value: '1234567890' }],
    ['a short KSeF test NIP', { key: 'ksef.test.contextNip', value: '123' }],
    ['an empty iFirma key', { key: 'ifirma.invoiceApiKey', value: '   ' }],
    ['a missing value', { key: 'ifirma.username' }],
    ['an extra field', { key: 'ifirma.username', value: 'seller', mode: 'live' }],
  ])('rejects %s before persistence', async (_label, body) => {
    const { secret } = await createShopKey([WRITE]);
    const before = await deps.tenantSecrets.listByTenant('acme');
    const response = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.setSecret.path, body);
    expect(response.status).toBe(400);
    expect((await errorOf(response)).code).toBe('validation');
    expect(await deps.tenantSecrets.listByTenant('acme')).toEqual(before);
  });

  it('serves masked reads to an integrations-read key and refuses its writes', async () => {
    const { secret } = await createShopKey([READ]);
    for (const path of readRoutes) expect((await keyed(secret, 'GET', path)).status, path).toBe(200);
    const before = await deps.tenantSecrets.listByTenant('acme');
    for (const [method, path, body] of writeRoutes) {
      const response = await keyed(secret, method, path, body);
      expect(response.status, path).toBe(403);
      expect(await errorOf(response), path).toEqual({ code: 'forbidden', message: `${WRITE} is not permitted` });
    }
    expect(await deps.tenantSecrets.listByTenant('acme')).toEqual(before);
  });

  it('refuses catalog, order, fulfilment and settings keys on every integration route', async () => {
    const before = await deps.tenantSecrets.listByTenant('acme');
    for (const scopes of [
      ['shop:catalog:read', 'shop:catalog:write'],
      ['shop:orders:read', 'shop:fulfilment:write'],
      ['shop:settings:read', 'shop:settings:write'],
    ]) {
      const { secret } = await createShopKey(scopes);
      for (const path of readRoutes) {
        const response = await keyed(secret, 'GET', path);
        expect(response.status, path).toBe(403);
        expect(await errorOf(response)).toEqual({ code: 'forbidden', message: `${READ} is not permitted` });
      }
      for (const [method, path, body] of writeRoutes) {
        const response = await keyed(secret, method, path, body);
        expect(response.status, path).toBe(403);
        expect(await errorOf(response)).toEqual({ code: 'forbidden', message: `${WRITE} is not permitted` });
      }
    }
    expect(await deps.tenantSecrets.listByTenant('acme')).toEqual(before);
  });

  it('keeps an integrations key away from team, key, session integration and other-workspace routes', async () => {
    const { apiKey, secret } = await createShopKey([READ, WRITE]);
    const before = await deps.tenantSecrets.listByTenant('acme');
    for (const [method, path, body] of [
      [API_ROUTES.apiKeys.method, API_ROUTES.apiKeys.path, undefined],
      [API_ROUTES.apiKeysCreate.method, API_ROUTES.apiKeysCreate.path, { name: 'Escalated' }],
      [API_ROUTES.apiKeyRevoke.method, API_PATHS.apiKeyRevoke.replace(':id', apiKey.id), undefined],
      [API_ROUTES.apiKeysShopManagement.method, API_ROUTES.apiKeysShopManagement.path, undefined],
      [API_ROUTES.apiKeysShopManagementCreate.method, API_ROUTES.apiKeysShopManagementCreate.path, { name: 'Escalated', scopes: [READ, WRITE], expiresAt }],
      [API_ROUTES.apiKeysShopManagementRevoke.method, API_PATHS.apiKeysShopManagementRevoke.replace(':id', apiKey.id), undefined],
      [API_ROUTES.tenantTeam.method, API_ROUTES.tenantTeam.path, undefined],
      [API_ROUTES.tenantTeamAdd.method, API_ROUTES.tenantTeamAdd.path, { email: 'intruder@example.test' }],
      [API_ROUTES.tenantSecrets.method, API_ROUTES.tenantSecrets.path, undefined],
      [API_ROUTES.tenantSecretSet.method, API_ROUTES.tenantSecretSet.path, { key: 'stripe.restrictedKey', value: 'rk_live_escalated' }],
      [API_ROUTES.tenantSecretDelete.method, API_PATHS.tenantSecretDelete.replace(':key', 'stripe.restrictedKey'), undefined],
      [API_ROUTES.stripeConfigure.method, API_ROUTES.stripeConfigure.path, { mode: 'live', restrictedKey: 'rk_live_escalated' }],
      [API_ROUTES.stripeProbePermissions.method, API_ROUTES.stripeProbePermissions.path, { mode: 'live' }],
      [API_ROUTES.storageConfigure.method, API_ROUTES.storageConfigure.path, storage],
      ['GET', API_PATHS.shipxSettings, undefined],
      ['POST', API_PATHS.shipxConfigure, { production: { organizationId: '999' } }],
    ] as const) {
      const response = await keyed(secret, method, path, body);
      expect(response.status, `${method} ${path}`).toBe(401);
    }
    for (const path of readRoutes) {
      const response = await keyed(secret, 'GET', path, undefined, studioHost);
      expect(response.status, path).toBe(401);
      expect(await errorOf(response)).toEqual({ code: 'unauthorized', message: 'Invalid API key' });
    }
    const foreign = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.setSecret.path, { key: 'ifirma.username', value: 'foreign' }, studioHost);
    expect(foreign.status).toBe(401);
    expect(await deps.tenantSecrets.listByTenant('acme')).toEqual(before);
    expect(await storedKeys('studio')).not.toContain('ifirma.username');
    for (const route of [API_ROUTES.apiKeys, API_ROUTES.apiKeysShopManagement]) {
      const keys = await ownerRequest(route.method, route.path);
      expect(keys.status, route.path).toBe(200);
      expect(JSON.stringify(await keys.json()), route.path).not.toContain('Escalated');
    }
  });

  it('lets an integrations-write key replace the live Stripe slot by owner decision', async () => {
    const { secret } = await createShopKey([WRITE]);
    const configured = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.stripeConfigure.path, { mode: 'live', restrictedKey: 'rk_live_acme_provisioning' });
    expect(configured.status).toBe(200);
    expect(envelope(shopIntegrationContracts.stripeConfigure.output).parse(await configured.json()).data)
      .toEqual({ mode: 'live', webhookUrl: 'http://acme.localhost:48730/api/webhooks/stripe/acme' });
    expect(await storedSecret('acme', 'stripe.restrictedKey')).toBe('rk_live_acme_provisioning');
  });
});

describe('shop management key history of keyed integration writes', () => {
  const requestRows = async (apiKeyId: string) => (await database.db.select().from(shopManagementKeyEvents))
    .filter((event) => event.apiKeyId === apiKeyId && event.kind === 'request');
  const byRoute = <T extends { method: string | null; route: string | null }>(rows: T[]): T[] =>
    rows.toSorted((left, right) => `${left.route ?? ''} ${left.method ?? ''}`.localeCompare(`${right.route ?? ''} ${right.method ?? ''}`));

  it('writes one row per write with the route and the secret key name as the only resource, never a credential', async () => {
    const { apiKey, secret } = await createShopKey([READ, WRITE]);
    const credentials = ['ksef-history-token-4242', 'rk_test_history_4242', 'history-access-key-id', 'history-secret-access-key', '54321', 'shipx-history-token'];
    const calls = [
      ['POST', SHOP_INTEGRATION_ROUTES.setSecret.path, SHOP_INTEGRATION_ROUTES.setSecret.path, { key: 'ksef.test.token', value: 'ksef-history-token-4242' }, 'ksef.test.token'],
      ['DELETE', secretPath('ksef.test.token'), SHOP_INTEGRATION_ROUTES.deleteSecret.path, undefined, 'ksef.test.token'],
      ['POST', SHOP_INTEGRATION_ROUTES.stripeConfigure.path, SHOP_INTEGRATION_ROUTES.stripeConfigure.path, { mode: 'test', restrictedKey: 'rk_test_history_4242' }, null],
      ['POST', SHOP_INTEGRATION_ROUTES.stripeProbe.path, SHOP_INTEGRATION_ROUTES.stripeProbe.path, { mode: 'test' }, null],
      ['POST', SHOP_INTEGRATION_ROUTES.storageConfigure.path, SHOP_INTEGRATION_ROUTES.storageConfigure.path, { ...storage, accessKeyId: 'history-access-key-id', secretAccessKey: 'history-secret-access-key' }, null],
      ['POST', SHOP_INTEGRATION_ROUTES.shipxConfigure.path, SHOP_INTEGRATION_ROUTES.shipxConfigure.path, { production: { organizationId: '54321', token: 'shipx-history-token' } }, null],
    ] as const;
    const expected = [];
    for (const [method, path, route, body, resourceId] of calls) {
      const response = await keyed(secret, method, path, body);
      expect(response.status, path).toBe(200);
      expected.push({ apiKeyId: apiKey.id, actorUserId: ownerId, method, route, resourceId });
    }
    const rows = await requestRows(apiKey.id);
    expect(byRoute(rows.map(({ apiKeyId, actorUserId, method, route, resourceId }) =>
      ({ apiKeyId, actorUserId, method, route, resourceId })))).toEqual(byRoute(expected));
    const recorded = JSON.stringify(rows.map(({ route, resourceId }) => ({ route, resourceId })));
    for (const credential of credentials) expect(recorded).not.toContain(credential);
  });

  it('writes no row for a write the key scope does not allow', async () => {
    const { apiKey, secret } = await createShopKey([READ]);
    const refused = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.setSecret.path, { key: 'ifirma.username', value: 'refused-login' });
    expect(refused.status).toBe(403);
    expect(await requestRows(apiKey.id)).toEqual([]);
  });

  it('keeps no resource id when the secret name is not an allow-listed name, so a credential sent as the name is never stored', async () => {
    const { apiKey, secret } = await createShopKey([READ, WRITE]);
    const credential = 'a3f9c2e17b4d4e0f9a6b8c5d2e1f0a9b';
    const swapped = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.setSecret.path, { key: credential, value: 'ifirma.invoiceApiKey' });
    expect(swapped.status).toBe(400);
    const deleted = await keyed(secret, 'DELETE', secretPath(credential));
    expect(deleted.status).toBe(400);
    const rows = await requestRows(apiKey.id);
    expect(byRoute(rows.map(({ method, route, resourceId }) => ({ method, route, resourceId })))).toEqual(byRoute([
      { method: 'POST', route: SHOP_INTEGRATION_ROUTES.setSecret.path, resourceId: null },
      { method: 'DELETE', route: SHOP_INTEGRATION_ROUTES.deleteSecret.path, resourceId: null },
    ]));
    expect(JSON.stringify(rows)).not.toContain(credential);
  });
});

describe('the InPost sender routes', () => {
  const proposed = {
    name: 'Acme Studio', company: null, email: 'parcels@acme.example.test', phone: '600000001',
    street: 'Main', buildingNumber: '1', city: 'Warsaw', postCode: '00-001',
  };
  const createProposeKey = async (scopes: string[], host = acmeHost) => {
    const response = await ownerRequest(API_ROUTES.apiKeysShopManagementCreate.method, API_ROUTES.apiKeysShopManagementCreate.path, {
      name: `Proposer ${scopes.join(' ')}`, scopes, expiresAt, mode: 'propose',
    }, host);
    expect(response.status).toBe(200);
    return envelope(apiKeysShopManagementCreateOutputSchema).parse(await response.json()).data;
  };
  const storedSender = async (tenantId: string): Promise<unknown> =>
    (await database.db.select({ id: tenants.id, sender: tenants.shipxSender }).from(tenants)).find((row) => row.id === tenantId)?.sender ?? null;
  const proposalRows = async (apiKeyId: string) => (await database.db.select().from(changeProposals)).filter((row) => row.proposedByKeyId === apiKeyId);
  const requests = async (apiKeyId: string) => (await database.db.select().from(shopManagementKeyEvents))
    .filter((event) => event.apiKeyId === apiKeyId && event.kind === 'request');

  it('gives a write-only propose-mode key the narrow sender read and the sender proposal and refuses every other integration route', async () => {
    const { apiKey, secret } = await createProposeKey([WRITE]);
    const secretsBefore = await deps.tenantSecrets.listByTenant('acme');
    for (const path of readRoutes) {
      const response = await keyed(secret, 'GET', path);
      expect(response.status, path).toBe(403);
      expect(await response.text(), path).not.toMatch(/maskedPreview|stripe/u);
    }
    for (const [method, path, body] of writeRoutes) {
      const response = await keyed(secret, method, path, body);
      expect(response.status, `${method} ${path}`).toBe(403);
    }
    const read = await keyed(secret, 'GET', SHOP_INTEGRATION_ROUTES.shipxSender.path);
    expect(read.status).toBe(200);
    const view = envelope(shopIntegrationContracts.shipxSender.output).parse(await read.json()).data;
    expect(Object.keys(view).sort()).toEqual(['connections', 'sender']);
    expect(Object.keys(view.connections).sort()).toEqual(['production', 'sandbox']);
    expect(Object.keys(view.connections.production)).toEqual(['configured']);
    const before = await storedSender('acme');
    const submitted = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.shipxSetSender.path, { sender: { ...proposed, phone: '+48 600 000 001' } });
    expect(submitted.status).toBe(202);
    const receipt = envelope(changeProposalProposedOutputSchema).parse(await submitted.json()).data.proposal;
    expect(receipt).toMatchObject({ operation: 'shipx.set-sender', status: 'pending', input: { sender: proposed }, target: { kind: 'settings', id: null } });
    expect(await storedSender('acme')).toEqual(before);
    expect(await deps.tenantSecrets.listByTenant('acme')).toEqual(secretsBefore);
    expect((await proposalRows(apiKey.id)).map((row) => row.operation)).toEqual(['shipx.set-sender']);
    expect((await requests(apiKey.id)).find((row) => row.route === SHOP_INTEGRATION_ROUTES.shipxSetSender.path)?.resourceId).toBeNull();
  });

  it('keeps the reads of a propose-mode key that holds the integrations read scope only, and refuses it the sender routes', async () => {
    const { secret } = await createProposeKey([READ]);
    for (const path of readRoutes) expect((await keyed(secret, 'GET', path)).status, path).toBe(200);
    expect((await keyed(secret, 'GET', SHOP_INTEGRATION_ROUTES.shipxSender.path)).status).toBe(403);
    expect((await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.shipxSetSender.path, { sender: proposed })).status).toBe(403);
  });

  it('saves the sender alone for a direct-mode key and refuses it the narrow read', async () => {
    const { secret } = await createShopKey([READ, WRITE]);
    const secretsBefore = await deps.tenantSecrets.listByTenant('acme');
    const saved = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.shipxSetSender.path, { sender: { ...proposed, city: 'Gdansk' } });
    expect(saved.status).toBe(200);
    expect(envelope(shopIntegrationContracts.shipxSetSender.output).parse(await saved.json()).data).toEqual({ sender: { ...proposed, city: 'Gdansk' } });
    expect(await storedSender('acme')).toEqual({ ...proposed, city: 'Gdansk' });
    expect(await deps.tenantSecrets.listByTenant('acme')).toEqual(secretsBefore);
    expect((await keyed(secret, 'GET', SHOP_INTEGRATION_ROUTES.shipxSender.path)).status).toBe(403);
    expect(await storedSender('studio')).not.toEqual({ ...proposed, city: 'Gdansk' });
  });

  it.each(['direct', 'propose'] as const)('leaves no canary of a refused %s-mode body in the key history, the proposals, the answer or the logs', async (mode) => {
    const { apiKey, secret } = mode === 'direct' ? await createShopKey([WRITE]) : await createProposeKey([WRITE]);
    const canary = `canary-${mode}-7f3e9b1c`;
    const written: string[] = [];
    const capture = (chunk: unknown) => { written.push(String(chunk)); return true; };
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(capture);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(capture);
    const consoleCalls = (['log', 'info', 'warn', 'error'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { written.push(args.map(String).join(' ')); }));
    const answers: string[] = [];
    try {
      for (const body of [
        { id: canary, sender: proposed },
        { sender: { ...proposed, note: canary } },
        { sender: proposed, production: { token: canary, organizationId: canary } },
      ]) {
        const response = await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.shipxSetSender.path, body);
        expect(response.status).toBe(400);
        answers.push(await response.text());
      }
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
      for (const spy of consoleCalls) spy.mockRestore();
    }
    expect(answers.join('\n')).not.toContain(canary);
    expect(written.join('\n')).not.toContain(canary);
    expect(JSON.stringify(await requests(apiKey.id))).not.toContain(canary);
    expect((await requests(apiKey.id)).map((row) => row.resourceId)).toEqual([null, null, null]);
    expect(JSON.stringify(await database.db.select().from(changeProposals))).not.toContain(canary);
  });

  it('records no resource id from a refused propose-mode body on the id-less integration writes, and a direct-mode key still configures them', async () => {
    const { apiKey, secret } = await createProposeKey([WRITE]);
    const canary = 'canary-idless-4c2a9e71';
    const idless = [
      SHOP_INTEGRATION_ROUTES.stripeConfigure,
      SHOP_INTEGRATION_ROUTES.stripeProbe,
      SHOP_INTEGRATION_ROUTES.storageConfigure,
      SHOP_INTEGRATION_ROUTES.shipxConfigure,
    ];
    for (const route of idless) {
      const response = await keyed(secret, route.method, route.path, { id: canary, productId: canary });
      expect(response.status, route.path).toBe(403);
      expect(await response.text(), route.path).not.toContain(canary);
    }
    const rows = await requests(apiKey.id);
    expect(rows.map((row) => row.route).toSorted()).toEqual(idless.map((route) => route.path).toSorted());
    expect(rows.map((row) => row.resourceId)).toEqual([null, null, null, null]);
    expect(JSON.stringify(await database.db.select().from(shopManagementKeyEvents))).not.toContain(canary);

    const direct = await createShopKey([READ, WRITE]);
    for (const [route, body] of [
      [SHOP_INTEGRATION_ROUTES.stripeConfigure, { mode: 'test', restrictedKey: 'rk_test_idless_direct' }],
      [SHOP_INTEGRATION_ROUTES.stripeProbe, { mode: 'test' }],
      [SHOP_INTEGRATION_ROUTES.storageConfigure, storage],
      [SHOP_INTEGRATION_ROUTES.shipxConfigure, { production: { organizationId: '777' } }],
    ] as const) {
      expect((await keyed(direct.secret, route.method, route.path, body)).status, route.path).toBe(200);
    }
    expect((await requests(direct.apiKey.id)).map((row) => row.resourceId)).toEqual([null, null, null, null]);
  });

  it('answers that InPost ShipX is unavailable on both routes in both modes when the deployment has no ShipX integration', async () => {
    const withoutShipx: AppDeps = { ...deps };
    delete withoutShipx.shipxIntegration;
    const bare = buildApp(withoutShipx);
    const direct = await createShopKey([WRITE]);
    const proposer = await createProposeKey([WRITE]);
    for (const { secret } of [direct, proposer]) {
      for (const [method, body] of [['GET', undefined], ['POST', { sender: proposed }]] as const) {
        const response = await bare.request(`${baseUrl}${SHOP_INTEGRATION_ROUTES.shipxSender.path}`, {
          method,
          headers: { host: acmeHost, 'x-api-key': secret, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        expect(response.status, method).toBe(500);
        expect(await errorOf(response)).toEqual({ code: 'internal', message: 'InPost ShipX is unavailable' });
      }
    }
    expect(await proposalRows(proposer.apiKey.id)).toEqual([]);
  });

  it('never reaches another workspace', async () => {
    const studioBefore = await storedSender('studio');
    const { secret } = await createProposeKey([WRITE]);
    expect((await keyed(secret, 'POST', SHOP_INTEGRATION_ROUTES.shipxSetSender.path, { sender: { ...proposed, city: 'Lodz' } }, studioHost)).status).toBe(401);
    expect(await storedSender('studio')).toEqual(studioBefore);
  });
});
