import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import {
  organizationMembers,
  organizations,
  tenantAdmins,
  tenants,
  user,
} from '#adapters/db/schema.js';
import {
  API_PATHS,
  SHOP_INTEGRATION_ROUTES,
  TENANT_HEADER,
  apiKeysShopManagementCreateOutputSchema,
  envelopeSchema,
} from '#core/contract/index.js';
import { FURGONETKA_CONFIG_GROUP } from '#core/domain/index.js';

import { buildApp } from './app.js';
import { createDeps, type AppDeps } from './composition.js';
import { envSchema } from './env.js';

const at = '2026-12-19T12:00:00.000Z';
const baseUrl = 'http://localhost:48731';

const sampleDefaults = {
  sender: {
    name: 'Org Warehouse',
    company: 'Holding Logistics',
    email: 'dispatch@example.test',
    phone: '+48600111222',
    street: 'Harbour 4',
    city: 'Gdansk',
    postcode: '80-001',
  },
  sendingPoints: { dpd: 'any_parcel_shop' },
  parcel: { lengthCm: 20, widthCm: 15, heightCm: 10, weightKg: 1.2 },
  labelMode: 'printed' as const,
  printFormat: 'pdf_a6' as const,
};

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: AppDeps;

beforeAll(async () => {
  database = await createTestDatabase(
    'together_org_furgonetka_routes_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together',
  );
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test',
    DATABASE_URL: database.url,
    REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: baseUrl,
    APP_BASE_DOMAIN: 'localhost',
    PAYMENT_PROVIDER: 'fake',
    BETTER_AUTH_SECRET: 'org-furgonetka-routes-test-secret-32-chars',
  }), { db: database.db, clock: { nowIso: () => at } });

  const db = database.db;
  await db.insert(user).values([
    { id: 'org-owner', name: 'Org Owner', email: 'org-owner@example.test', emailVerified: true },
    { id: 'org-admin', name: 'Org Admin', email: 'org-admin@example.test', emailVerified: true },
    { id: 'other-org-owner', name: 'Other Org Owner', email: 'other-org-owner@example.test', emailVerified: true },
    { id: 'ws-owner', name: 'Workspace Owner', email: 'ws-owner@example.test', emailVerified: true },
  ]);
  await db.insert(organizations).values([
    {
      id: 'org-1',
      slug: 'holding',
      name: 'Holding',
      status: 'active',
      createdAt: at,
      updatedAt: at,
    },
    {
      id: 'org-2',
      slug: 'other-holding',
      name: 'Other Holding',
      status: 'active',
      createdAt: at,
      updatedAt: at,
    },
  ]);
  await db.insert(organizationMembers).values([
    {
      id: 'om-owner',
      organizationId: 'org-1',
      userId: 'org-owner',
      role: 'owner',
      createdAt: at,
      createdByUserId: 'org-owner',
    },
    {
      id: 'om-admin',
      organizationId: 'org-1',
      userId: 'org-admin',
      role: 'admin',
      createdAt: at,
      createdByUserId: 'org-owner',
    },
    {
      id: 'om-other-owner',
      organizationId: 'org-2',
      userId: 'other-org-owner',
      role: 'owner',
      createdAt: at,
      createdByUserId: 'other-org-owner',
    },
  ]);
  await db.insert(tenants).values({
    id: 'acme',
    slug: 'acme',
    name: 'Acme',
    organizationId: 'org-1',
    createdAt: at,
  });
  await db.insert(tenantAdmins).values([
    { id: 'ta-ws-owner', tenantId: 'acme', userId: 'ws-owner', role: 'owner' },
    { id: 'ta-org-owner', tenantId: 'acme', userId: 'org-owner', role: 'owner' },
  ]);
});

afterAll(async () => {
  await database?.close();
});

const request = (
  userId: string | null,
  method: string,
  path: string,
  options: { body?: unknown; tenant?: string; headers?: Record<string, string>; urlOrigin?: string } = {},
) => {
  const origin = options.urlOrigin ?? baseUrl;
  return buildApp({
    ...deps,
    authPort: {
      ...deps.authPort,
      getAuthenticatedUser: async () => userId === null
        ? null
        : { sessionId: `session-${userId}`, userId, email: `${userId}@example.test`, name: userId, emailVerified: true, image: null },
    },
  }).request(`${origin}${path}`, {
    method,
    headers: {
      host: new URL(origin).host,
      origin,
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(userId === null ? {} : { cookie: 'better-auth.session_token=test-session' }),
      ...(options.tenant === undefined ? {} : { [TENANT_HEADER]: options.tenant }),
      ...options.headers,
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
};

describe('organization Furgonetka HTTP routes', () => {
  it('supports org configure, OAuth connect, webhook, services, source switch, headers, and workspace M2M/Studio write lock', async () => {
    const orgBase = '/api/organizations/org-1/furgonetka';

    const initial = await request('org-owner', 'GET', orgBase);
    expect(initial.status).toBe(200);
    expect(initial.headers.get('cache-control')).toBe('private, no-store');
    const initialJson = await initial.json();
    expect(initialJson).toMatchObject({
      ok: true,
      data: {
        redirectUri: `${baseUrl}/api/organizations/org-1/furgonetka/oauth/callback`,
        slots: { production: { status: 'not_configured' }, sandbox: { status: 'not_configured' } },
      },
    });

    const configured = await request('org-owner', 'POST', `${orgBase}/configure`, {
      body: {
        slot: 'production',
        app: { clientId: 'org-client-1234', clientSecret: 'org-secret-5678' },
        defaults: sampleDefaults,
      },
    });
    expect(configured.status).toBe(200);
    expect(configured.headers.get('cache-control')).toBe('private, no-store');

    const oauthStart = await request('org-owner', 'POST', `${orgBase}/oauth/start`, {
      body: { slot: 'production' },
    });
    expect(oauthStart.status).toBe(200);
    expect(oauthStart.headers.get('referrer-policy')).toBe('no-referrer');
    expect(oauthStart.headers.get('cache-control')).toBe('private, no-store');
    const oauthStartBody = await oauthStart.json();
    const state = new URL(oauthStartBody.data.url).searchParams.get('state') ?? '';
    expect(state.length).toBeGreaterThan(10);

    const oauthCallback = await request('org-owner', 'GET', `${orgBase}/oauth/callback?state=${encodeURIComponent(state)}&code=fake-code`);
    expect(oauthCallback.status).toBe(303);
    expect(oauthCallback.headers.get('referrer-policy')).toBe('no-referrer');
    expect(oauthCallback.headers.get('cache-control')).toBe('private, no-store');
    expect(oauthCallback.headers.get('location')).toBe('/panel/integrations?furgonetka=connected#carriers');

    const services = await request('org-owner', 'GET', `${orgBase}/services?slot=production`);
    expect(services.status).toBe(200);
    expect(services.headers.get('cache-control')).toBe('private, no-store');

    const webhookRotate = await request('org-owner', 'POST', `${orgBase}/webhook`, {
      body: { slot: 'production' },
    });
    expect(webhookRotate.status).toBe(200);
    expect(webhookRotate.headers.get('cache-control')).toBe('private, no-store');
    const webhookBody = await webhookRotate.json();
    expect(webhookBody.data.url).toMatch(/^http:\/\/localhost:48731\/api\/webhooks\/furgonetka\/[a-f0-9]{64}$/);

    const webhookRead = await request('org-owner', 'GET', `${orgBase}/webhook?slot=production`);
    expect(webhookRead.status).toBe(200);
    expect(await webhookRead.json()).toEqual(webhookBody);

    const switchPath = API_PATHS.organizationWorkspaceSourceSet
      .replace(':organizationId', 'org-1')
      .replace(':tenantId', 'acme');
    const switched = await request('org-owner', 'POST', switchPath, {
      body: { group: FURGONETKA_CONFIG_GROUP, source: 'organization' },
    });
    expect(switched.status).toBe(200);
    expect(await switched.json()).toEqual({ ok: true, data: { changed: true } });

    const wsSettings = await request('ws-owner', 'GET', '/api/integrations/furgonetka', { tenant: 'acme' });
    expect(wsSettings.status).toBe(200);
    expect(await wsSettings.json()).toMatchObject({
      ok: true,
      data: { source: 'organization', organizationStatus: 'active', slots: { production: { status: 'connected' } } },
    });

    const wsStudioWrite = await request('ws-owner', 'POST', '/api/integrations/furgonetka/configure', {
      tenant: 'acme',
      body: { slot: 'production', defaults: sampleDefaults },
    });
    expect(wsStudioWrite.status).toBe(409);
    expect(await wsStudioWrite.json()).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { reason: 'config_inherited' } },
    });

    const keyCreated = await request('ws-owner', 'POST', API_PATHS.apiKeysShopManagement, {
      tenant: 'acme',
      body: { name: 'Shop Key', mode: 'direct', scopes: ['shop:integrations:read', 'shop:integrations:write'], expiresAt: '2026-12-30T00:00:00.000Z' },
    });
    expect(keyCreated.status).toBe(200);
    const parsedKey = envelopeSchema(apiKeysShopManagementCreateOutputSchema).parse(await keyCreated.json());
    if (!parsedKey.ok) throw new Error('expected key');

    const m2mConfigure = await buildApp(deps).request(`${baseUrl}${SHOP_INTEGRATION_ROUTES.furgonetkaConfigure.path}`, {
      method: 'POST',
      headers: {
        host: 'localhost:48731',
        'content-type': 'application/json',
        'x-api-key': parsedKey.data.secret,
        [TENANT_HEADER]: 'acme',
      },
      body: JSON.stringify({ slot: 'production', defaults: sampleDefaults }),
    });
    expect(m2mConfigure.status).toBe(409);
    expect(await m2mConfigure.json()).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { reason: 'config_inherited' } },
    });

    const wsWebhookBlocked = await request('ws-owner', 'GET', '/api/integrations/furgonetka/webhook?slot=production', {
      tenant: 'acme',
      urlOrigin: 'http://acme.localhost:48731',
    });
    expect(wsWebhookBlocked.status).toBe(409);
    expect(await wsWebhookBlocked.json()).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { reason: 'config_inherited' } },
    });

    const orgDisconnectBlocked = await request('org-owner', 'POST', `${orgBase}/disconnect`, {
      body: { slot: 'production' },
    });
    expect(orgDisconnectBlocked.status).toBe(409);
    expect(await orgDisconnectBlocked.json()).toMatchObject({
      ok: false,
      error: { code: 'conflict', details: { reason: 'config_inherited' } },
    });

    const restored = await request('ws-owner', 'POST', API_PATHS.tenantConfigSourceSet, {
      tenant: 'acme',
      body: { group: FURGONETKA_CONFIG_GROUP, source: 'workspace' },
    });
    expect(restored.status).toBe(200);
    expect(await restored.json()).toEqual({ ok: true, data: { changed: true } });

    const orgDisconnected = await request('org-owner', 'POST', `${orgBase}/disconnect`, {
      body: { slot: 'production' },
    });
    expect(orgDisconnected.status).toBe(200);
    expect(await orgDisconnected.json()).toEqual({
      ok: true,
      data: { disconnected: true, providerRevocation: 'unconfirmed' },
    });
  });

  it('denies another organization owner across all 8 routes and denies an organization admin on all write routes', async () => {
    const orgBase = '/api/organizations/org-1/furgonetka';
    const otherOwnerJsonRoutes: { method: string; path: string; body?: unknown }[] = [
      { method: 'GET', path: orgBase },
      { method: 'POST', path: `${orgBase}/configure`, body: { slot: 'sandbox', defaults: sampleDefaults } },
      { method: 'GET', path: `${orgBase}/services?slot=sandbox` },
      { method: 'POST', path: `${orgBase}/oauth/start`, body: { slot: 'sandbox' } },
      { method: 'POST', path: `${orgBase}/disconnect`, body: { slot: 'sandbox' } },
      { method: 'GET', path: `${orgBase}/webhook?slot=sandbox` },
      { method: 'POST', path: `${orgBase}/webhook`, body: { slot: 'sandbox' } },
    ];
    for (const route of otherOwnerJsonRoutes) {
      const response = await request('other-org-owner', route.method, route.path, { body: route.body });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
    }
    const otherOwnerCallback = await request('other-org-owner', 'GET', `${orgBase}/oauth/callback?state=fake&code=fake`);
    expect(otherOwnerCallback.status).toBe(303);
    expect(otherOwnerCallback.headers.get('location')).toBe('/panel/integrations?furgonetka=failed#carriers');

    const adminSettings = await request('org-admin', 'GET', orgBase);
    expect(adminSettings.status).toBe(200);
    const adminServices = await request('org-admin', 'GET', `${orgBase}/services?slot=sandbox`);
    expect(adminServices.status).not.toBe(403);
    expect(adminServices.status).not.toBe(404);

    const adminWriteJsonRoutes: { method: string; path: string; body?: unknown }[] = [
      { method: 'POST', path: `${orgBase}/configure`, body: { slot: 'sandbox', defaults: sampleDefaults } },
      { method: 'POST', path: `${orgBase}/oauth/start`, body: { slot: 'sandbox' } },
      { method: 'POST', path: `${orgBase}/disconnect`, body: { slot: 'sandbox' } },
      { method: 'GET', path: `${orgBase}/webhook?slot=sandbox` },
      { method: 'POST', path: `${orgBase}/webhook`, body: { slot: 'sandbox' } },
    ];
    for (const route of adminWriteJsonRoutes) {
      const response = await request('org-admin', route.method, route.path, { body: route.body });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
    const adminCallback = await request('org-admin', 'GET', `${orgBase}/oauth/callback?state=fake&code=fake`);
    expect(adminCallback.status).toBe(303);
    expect(adminCallback.headers.get('location')).toBe('/panel/integrations?furgonetka=failed#carriers');
  });
});
