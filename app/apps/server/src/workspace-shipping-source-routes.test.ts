import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import {
  members,
  orders,
  organizationMembers,
  organizations,
  organizationSecrets,
  products,
  tenantAdmins,
  tenantConfigSources,
  tenants,
  tenantSecrets,
  user,
} from '#adapters/db/schema.js';
import {
  API_PATHS,
  API_ROUTES,
  SHOP_INTEGRATION_ROUTES,
  TENANT_HEADER,
  apiKeysShopManagementCreateOutputSchema,
  envelopeSchema,
  organizationWorkspaceSourcesOutputSchema,
} from '#core/contract/index.js';
import {
  SHIPPING_CONFIG_GROUP,
  shipxOrderViewSchema,
  shipxSettingsViewSchema,
  type ShipxSender,
} from '#core/domain/index.js';

import { buildApp } from './app.js';
import { createDeps, type AppDeps } from './composition.js';
import { envSchema } from './env.js';

const at = '2026-12-18T12:00:00.000Z';
const baseUrl = 'http://localhost:48730';

const orgSender: ShipxSender = {
  name: 'Holding Warehouse',
  company: 'Holding Group',
  email: 'holding-shipx@example.test',
  phone: '600111222',
  street: 'Harbour',
  buildingNumber: '4',
  city: 'Gdansk',
  postCode: '80-001',
};

const wsSender: ShipxSender = {
  name: 'Workspace Dispatch',
  company: null,
  email: 'workspace-shipx@example.test',
  phone: '600333444',
  street: 'Garden',
  buildingNumber: '9',
  city: 'Warsaw',
  postCode: '00-001',
};

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: AppDeps;

const organizationPath = (organizationId: string, tenantId: string) =>
  API_PATHS.organizationWorkspaceSourceSet.replace(':organizationId', organizationId).replace(':tenantId', tenantId);

beforeAll(async () => {
  database = await createTestDatabase(
    'together_shipping_source_routes_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together',
  );
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test',
    DATABASE_URL: database.url,
    REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: baseUrl,
    APP_BASE_DOMAIN: 'localhost',
    PAYMENT_PROVIDER: 'fake',
    BETTER_AUTH_SECRET: 'shipping-source-routes-test-secret-32-characters',
  }), { db: database.db, clock: { nowIso: () => at } });

  const db = database.db;
  await db.insert(organizations).values([
    { id: 'org-1', slug: 'holding', name: 'Holding', status: 'active', shipxEnvironment: 'sandbox', shipxSender: orgSender, createdAt: at, updatedAt: at },
    { id: 'org-2', slug: 'other', name: 'Other', status: 'active', shipxEnvironment: 'sandbox', shipxSender: orgSender, createdAt: at, updatedAt: at },
    { id: 'org-suspended', slug: 'paused', name: 'Paused', status: 'suspended', shipxEnvironment: 'sandbox', shipxSender: orgSender, createdAt: at, updatedAt: at },
    { id: 'org-empty', slug: 'unready', name: 'Unready', status: 'active', shipxEnvironment: 'sandbox', shipxSender: null, createdAt: at, updatedAt: at },
  ]);
  await db.insert(organizationMembers).values([
    { id: 'm-owner', organizationId: 'org-1', userId: 'org-owner', role: 'owner', createdAt: at, createdByUserId: 'operator' },
    { id: 'm-admin', organizationId: 'org-1', userId: 'org-admin', role: 'admin', createdAt: at, createdByUserId: 'org-owner' },
    { id: 'm-other', organizationId: 'org-2', userId: 'other-owner', role: 'owner', createdAt: at, createdByUserId: 'operator' },
    { id: 'm-suspended', organizationId: 'org-suspended', userId: 'org-owner', role: 'owner', createdAt: at, createdByUserId: 'operator' },
    { id: 'm-empty', organizationId: 'org-empty', userId: 'empty-owner', role: 'owner', createdAt: at, createdByUserId: 'operator' },
  ]);
  await db.insert(tenants).values([
    { id: 'acme', slug: 'acme', name: 'Acme', organizationId: 'org-1', shipxSender: wsSender, shipxLockerSendingMethod: 'parcel_locker', shipxCourierSendingMethod: 'pop', createdAt: at },
    { id: 'globex', slug: 'globex', name: 'Globex', organizationId: 'org-suspended', shipxSender: wsSender, createdAt: at },
    { id: 'unready-ws', slug: 'unready-ws', name: 'Unready WS', organizationId: 'org-empty', createdAt: at },
  ]);
  const staff = [
    ['acme', 'ws-owner', 'owner'],
    ['acme', 'ws-admin', 'admin'],
    ['globex', 'ws-owner', 'owner'],
  ] as const;
  await db.insert(tenantAdmins).values(staff.map(([tenantId, userId, role]) => ({ id: `${tenantId}-${userId}`, tenantId, userId, role })));
  await db.insert(user).values([
    { id: 'ws-owner', name: 'ws-owner', email: 'ws-owner@example.test', emailVerified: true },
    { id: 'buyer-user', name: 'Buyer', email: 'buyer@example.test', emailVerified: true },
  ]);
  const people = [
    ...staff.map(([tenantId, userId]) => [tenantId, userId] as const),
    ['acme', 'org-owner'] as const,
    ['acme', 'ws-member'] as const,
    ['acme', 'buyer-user'] as const,
  ];
  await db.insert(members).values(people.map(([tenantId, userId]) => ({
    id: `${tenantId}-${userId}-member`,
    tenantId,
    userId,
    email: `${userId}@example.test`,
    createdAt: at,
  })));
  await db.insert(products).values({
    id: 'stand',
    tenantId: 'acme',
    type: 'physical',
    deliveryMethod: 'shipping',
    slug: 'stand',
    title: 'Printed stand',
    description: '',
    priceCents: 4900,
    currency: 'PLN',
    published: true,
    vatRate: 23,
    createdAt: at,
  });
  await db.insert(orders).values({
    id: 'order-shipx-1',
    tenantId: 'acme',
    memberId: 'acme-buyer-user-member',
    productId: 'stand',
    kind: 'one_time',
    status: 'paid',
    mode: 'test',
    amountCents: 6399,
    currency: 'PLN',
    provider: 'stripe',
    fulfilmentStatus: 'to_pack',
    shipping: {
      rateId: 'locker',
      label: 'Parcel locker',
      amountCents: 1499,
      vatRatePercent: 23,
      carrier: 'inpost',
      pickupPoint: { provider: 'inpost', code: 'WAW01M', name: null, address: null },
      address: { name: 'Jane Buyer', line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' },
      phone: '+48500000000',
    },
    createdAt: at,
    paidAt: at,
  });
  await db.insert(organizationSecrets).values([
    { id: 'org-1-sbx-id', organizationId: 'org-1', key: 'shipx.sandbox.organizationId', ...deps.secretCrypto.encrypt('9001'), maskedPreview: '••••9001', updatedAt: at },
    { id: 'org-1-sbx-tok', organizationId: 'org-1', key: 'shipx.sandbox.token', ...deps.secretCrypto.encrypt('org-secret-sandbox-token-9001'), maskedPreview: '••••9001', updatedAt: at },
    { id: 'org-susp-sbx-id', organizationId: 'org-suspended', key: 'shipx.sandbox.organizationId', ...deps.secretCrypto.encrypt('9002'), maskedPreview: '••••9002', updatedAt: at },
    { id: 'org-susp-sbx-tok', organizationId: 'org-suspended', key: 'shipx.sandbox.token', ...deps.secretCrypto.encrypt('org-susp-token-9002'), maskedPreview: '••••9002', updatedAt: at },
  ]);
  await db.insert(tenantSecrets).values([
    { id: 'acme-sbx-id', tenantId: 'acme', key: 'shipx.sandbox.organizationId', ...deps.secretCrypto.encrypt('5678'), maskedPreview: '••••5678', updatedAt: at },
    { id: 'acme-sbx-tok', tenantId: 'acme', key: 'shipx.sandbox.token', ...deps.secretCrypto.encrypt('ws-secret-sandbox-token-5678'), maskedPreview: '••••5678', updatedAt: at },
  ]);
  await db.insert(tenantConfigSources).values({
    tenantId: 'globex',
    configGroup: SHIPPING_CONFIG_GROUP,
    source: 'organization',
    updatedAt: at,
    updatedByUserId: 'org-owner',
  });
});

afterAll(async () => {
  await database?.close();
});

const request = (
  userId: string | null,
  method: string,
  path: string,
  options: { body?: unknown; tenant?: string; headers?: Record<string, string>; appDeps?: AppDeps } = {},
) => buildApp({
  ...(options.appDeps ?? deps),
  authPort: {
    ...deps.authPort,
    getAuthenticatedUser: async () => userId === null
      ? null
      : { sessionId: `session-${userId}`, userId, email: `${userId}@example.test`, name: userId, emailVerified: true, image: null },
  },
}).request(`${baseUrl}${path}`, {
  method,
  headers: {
    host: 'localhost:48730',
    origin: baseUrl,
    'content-type': 'application/json',
    ...(userId === null ? {} : { cookie: 'better-auth.session_token=test-session' }),
    ...(options.tenant === undefined ? {} : { [TENANT_HEADER]: options.tenant }),
    ...options.headers,
  },
  ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
});

const answer = async (response: Response) => ({ status: response.status, body: await response.json() });
const shippingBody = (source: 'organization' | 'workspace') => ({ group: SHIPPING_CONFIG_GROUP, source });

describe('workspace shipping source routes', () => {
  it('requires a session and refuses anonymous, shop management key, and application key callers', async () => {
    const created = await request('ws-owner', 'POST', API_ROUTES.apiKeysShopManagementCreate.path, {
      tenant: 'acme',
      body: { name: 'Integrations writer', scopes: ['shop:integrations:read', 'shop:integrations:write'], expiresAt: '2026-12-30T00:00:00.000Z' },
    });
    expect(created.status).toBe(200);
    const { secret } = z.object({ ok: z.literal(true), data: apiKeysShopManagementCreateOutputSchema }).parse(await created.json()).data;

    for (const headers of [{}, { 'x-api-key': secret }, { authorization: 'Bearer application-key' }]) {
      expect((await request(null, 'POST', organizationPath('org-1', 'acme'), { body: shippingBody('organization'), headers })).status).toBe(401);
      expect((await request(null, 'POST', API_PATHS.tenantConfigSourceSet, { body: shippingBody('workspace'), tenant: 'acme', headers })).status).toBe(401);
    }
  });

  it('enforces organization ownership, cross-tenant isolation, suspended refusal, CSRF origin, and unconfigured conflict', async () => {
    expect((await request('org-admin', 'POST', organizationPath('org-1', 'acme'), { body: shippingBody('organization') })).status).toBe(403);
    expect((await request('other-owner', 'POST', organizationPath('org-1', 'acme'), { body: shippingBody('organization') })).status).toBe(404);
    expect((await request('other-owner', 'POST', organizationPath('org-2', 'acme'), { body: shippingBody('organization') })).status).toBe(404);
    expect((await request('ws-member', 'POST', organizationPath('org-1', 'acme'), { body: shippingBody('organization') })).status).toBe(404);
    expect((await request('org-owner', 'POST', organizationPath('org-suspended', 'globex'), { body: shippingBody('workspace') })).status).toBe(403);
    expect((await request('org-owner', 'POST', organizationPath('org-1', 'acme'), {
      body: shippingBody('organization'),
      headers: { origin: 'https://foreign.example.test' },
    })).status).toBe(403);

    const unconfigured = await answer(await request('empty-owner', 'POST', organizationPath('org-empty', 'unready-ws'), {
      body: shippingBody('organization'),
    }));
    expect(unconfigured).toMatchObject({
      status: 409,
      body: { ok: false, error: { code: 'conflict', details: { reason: 'organization_shipping_unconfigured' } } },
    });

    expect((await request('ws-member', 'POST', API_PATHS.tenantConfigSourceSet, { body: shippingBody('workspace'), tenant: 'acme' })).status).toBe(403);
    expect((await request('ws-admin', 'POST', API_PATHS.tenantConfigSourceSet, { body: shippingBody('workspace'), tenant: 'acme' })).status).toBe(403);
    expect((await request('org-owner', 'POST', API_PATHS.tenantConfigSourceSet, { body: shippingBody('workspace'), tenant: 'acme' })).status).toBe(403);
    expect((await request('ws-owner', 'POST', API_PATHS.tenantConfigSourceSet, { body: shippingBody('organization'), tenant: 'acme' })).status).toBe(400);
    expect((await request('ws-owner', 'POST', API_PATHS.tenantConfigSourceSet, {
      body: shippingBody('workspace'),
      tenant: 'globex',
      headers: { origin: 'https://foreign.example.test' },
    })).status).toBe(403);

    expect(await answer(await request('ws-owner', 'POST', API_PATHS.tenantConfigSourceSet, {
      body: shippingBody('workspace'),
      tenant: 'globex',
    }))).toEqual({ status: 200, body: { ok: true, data: { changed: true } } });
  });

  it('runs the full vertical slice for ShipX inheritance, settings protection, shipment creation, suspended fail-closed, and restore', async () => {
    expect(await answer(await request('org-owner', 'POST', organizationPath('org-1', 'acme'), {
      body: shippingBody('organization'),
    }))).toEqual({ status: 200, body: { ok: true, data: { changed: true } } });

    const sourcesResponse = await request('org-admin', 'GET', API_PATHS.organizationWorkspaceSources.replace(':organizationId', 'org-1').replace(':tenantId', 'acme'));
    expect(envelopeSchema(organizationWorkspaceSourcesOutputSchema).parse(await sourcesResponse.json())).toMatchObject({
      ok: true,
      data: { sources: expect.arrayContaining([expect.objectContaining({ group: SHIPPING_CONFIG_GROUP, source: 'organization' })]) },
    });

    const settingsResponse = await request('ws-owner', 'GET', API_PATHS.shipxSettings, { tenant: 'acme' });
    const settingsText = await settingsResponse.text();
    expect(settingsText).not.toContain('org-secret-sandbox-token-9001');
    expect(settingsText).not.toContain('ws-secret-sandbox-token-5678');
    expect(envelopeSchema(shipxSettingsViewSchema).parse(JSON.parse(settingsText))).toEqual({
      ok: true,
      data: {
        source: 'organization',
        sender: orgSender,
        lockerSendingMethod: 'parcel_locker',
        courierSendingMethod: 'pop',
        sandbox: {
          organizationId: { maskedPreview: '••••9001', updatedAt: at },
          token: { maskedPreview: '••••9001', updatedAt: at },
          configured: true,
        },
        production: { organizationId: null, token: null, configured: false },
      },
    });

    const refusedSender = await answer(await request('ws-owner', 'POST', API_PATHS.shipxConfigure, {
      tenant: 'acme',
      body: { sender: wsSender },
    }));
    expect(refusedSender).toMatchObject({
      status: 409,
      body: { ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } },
    });

    const refusedSlot = await answer(await request('ws-owner', 'POST', API_PATHS.shipxConfigure, {
      tenant: 'acme',
      body: { sandbox: { organizationId: '1111', token: 'blocked' } },
    }));
    expect(refusedSlot).toMatchObject({
      status: 409,
      body: { ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } },
    });

    const methodsOnly = await request('ws-owner', 'POST', API_PATHS.shipxConfigure, {
      tenant: 'acme',
      body: { lockerSendingMethod: 'pop', courierSendingMethod: 'dispatch_order' },
    });
    expect(methodsOnly.status).toBe(200);
    expect(envelopeSchema(shipxSettingsViewSchema).parse(await methodsOnly.json())).toMatchObject({
      ok: true,
      data: { source: 'organization', sender: orgSender, lockerSendingMethod: 'pop', courierSendingMethod: 'dispatch_order' },
    });

    const directKeyRes = await request('ws-owner', 'POST', API_ROUTES.apiKeysShopManagementCreate.path, {
      tenant: 'acme',
      body: { name: 'Direct shop key', scopes: ['shop:integrations:read', 'shop:integrations:write'], expiresAt: '2026-12-30T00:00:00.000Z', mode: 'direct' },
    });
    const directKey = z.object({ ok: z.literal(true), data: apiKeysShopManagementCreateOutputSchema }).parse(await directKeyRes.json()).data.secret;
    const refusedDirectSender = await answer(await request(null, 'POST', SHOP_INTEGRATION_ROUTES.shipxSetSender.path, {
      tenant: 'acme',
      headers: { 'x-api-key': directKey },
      body: { sender: wsSender },
    }));
    expect(refusedDirectSender).toMatchObject({
      status: 409,
      body: { ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } },
    });

    const proposeKeyRes = await request('ws-owner', 'POST', API_ROUTES.apiKeysShopManagementCreate.path, {
      tenant: 'acme',
      body: { name: 'Propose shop key', scopes: ['shop:integrations:write'], expiresAt: '2026-12-30T00:00:00.000Z', mode: 'propose' },
    });
    const proposeKey = z.object({ ok: z.literal(true), data: apiKeysShopManagementCreateOutputSchema }).parse(await proposeKeyRes.json()).data.secret;
    const senderRead = await answer(await request(null, 'GET', SHOP_INTEGRATION_ROUTES.shipxSender.path, {
      tenant: 'acme',
      headers: { 'x-api-key': proposeKey },
    }));
    expect(senderRead).toEqual({
      status: 200,
      body: { ok: true, data: { sender: orgSender, connections: { sandbox: { configured: true }, production: { configured: false } } } },
    });

    const shipxIntegration = deps.shipxIntegration;
    if (shipxIntegration === undefined) throw new Error('Expected shipxIntegration');
    const createSpy = vi.spyOn(shipxIntegration.shipx.fake, 'createShipment');
    const created = await request('ws-owner', 'POST', API_PATHS.shipxCreate.replace(':orderId', 'order-shipx-1'), {
      tenant: 'acme',
    });
    expect(created.status).toBe(200);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy.mock.calls[0]?.[0]).toEqual({
      environment: 'sandbox',
      organizationId: '9001',
      token: 'org-secret-sandbox-token-9001',
    });
    expect(createSpy.mock.calls[0]?.[1]?.sender).toEqual(orgSender);
    createSpy.mockRestore();

    await database.db.execute("update organizations set status = 'suspended' where id = 'org-1'");
    const suspendedView = await request('ws-owner', 'GET', API_PATHS.shipxShipment.replace(':orderId', 'order-shipx-1'), { tenant: 'acme' });
    expect(envelopeSchema(shipxOrderViewSchema).parse(await suspendedView.json())).toMatchObject({
      ok: true,
      data: { available: false, reason: 'organization_suspended', environment: 'sandbox' },
    });

    expect(await answer(await request('ws-owner', 'POST', API_PATHS.tenantConfigSourceSet, {
      body: shippingBody('workspace'),
      tenant: 'acme',
    }))).toEqual({ status: 200, body: { ok: true, data: { changed: true } } });

    const restoredSettings = await request('ws-owner', 'GET', API_PATHS.shipxSettings, { tenant: 'acme' });
    expect(envelopeSchema(shipxSettingsViewSchema).parse(await restoredSettings.json())).toMatchObject({
      ok: true,
      data: {
        source: 'workspace',
        sender: wsSender,
        sandbox: { organizationId: { maskedPreview: '••••5678' }, token: { maskedPreview: '••••5678' }, configured: true },
      },
    });

    const orgAudits = await database.db.query.organizationAuditEvents.findMany({ where: (row, { eq }) => eq(row.organizationId, 'org-1') });
    expect(orgAudits.map((row) => row.data)).toEqual([
      { group: 'shipping_carrier', from: 'workspace', to: 'organization' },
      { group: 'shipping_carrier', from: 'organization', to: 'workspace' },
    ]);
    const tenantAudits = await database.db.query.tenantAuditEvents.findMany({ where: (row, { eq }) => eq(row.tenantId, 'acme') });
    expect(tenantAudits.filter((row) => row.kind === 'config_source.changed').map((row) => row.reason)).toEqual([
      'shipping_carrier:workspace->organization',
      'shipping_carrier:organization->workspace',
    ]);
  });
});
