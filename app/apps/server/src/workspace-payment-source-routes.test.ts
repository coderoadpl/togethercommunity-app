import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import {
  members,
  organizationAuditEvents,
  organizationMembers,
  organizations,
  organizationSecrets,
  organizationStripeEndpoints,
  tenantAdmins,
  tenantAuditEvents,
  tenantConfigSources,
  tenants,
  tenantSecrets,
  user,
} from '#adapters/db/schema.js';
import {
  API_PATHS, API_ROUTES, SHOP_INTEGRATION_ROUTES, TENANT_HEADER, apiKeysShopManagementCreateOutputSchema, envelopeSchema, organizationWorkspaceSourcesOutputSchema,
} from '#core/contract/index.js';
import { ok } from '#core/domain/index.js';

import { buildApp } from './app.js';
import { createDeps, type AppDeps } from './composition.js';
import { envSchema } from './env.js';

const at = '2026-11-25T12:00:00.000Z';
const baseUrl = 'http://localhost:48730';
const organizationKey = 'rk_live_organization_routes_private';
const workspaceKey = 'rk_live_workspace_routes_private';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: AppDeps;
let proofs = 0;

const organizationPath = (organizationId: string, tenantId: string) =>
  API_PATHS.organizationWorkspaceSourceSet.replace(':organizationId', organizationId).replace(':tenantId', tenantId);

beforeAll(async () => {
  database = await createTestDatabase('together_payment_source_routes_test', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  deps = createDeps(envSchema.parse({ NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost', PAYMENT_PROVIDER: 'fake', BETTER_AUTH_SECRET: 'payment-source-routes-test-secret-32-characters' }), { db: database.db, clock: { nowIso: () => at } });
  deps.payment = { ...deps.payment, checkOrganizationWebhookEndpoint: async () => ok({ accessible: true }), checkWorkspaceWebhookEndpoint: async () => { proofs++; return ok({ accessible: true }); } };
  const db = database.db;
  await db.insert(organizations).values([
    { id: 'org-1', slug: 'holding', name: 'Holding', createdAt: at, updatedAt: at },
    { id: 'org-2', slug: 'other', name: 'Other', createdAt: at, updatedAt: at },
    { id: 'org-suspended', slug: 'paused', name: 'Paused', status: 'suspended', createdAt: at, updatedAt: at },
  ]);
  await db.insert(organizationMembers).values([
    { id: 'm-owner', organizationId: 'org-1', userId: 'org-owner', role: 'owner', createdAt: at, createdByUserId: 'operator' },
    { id: 'm-admin', organizationId: 'org-1', userId: 'org-admin', role: 'admin', createdAt: at, createdByUserId: 'org-owner' },
    { id: 'm-other', organizationId: 'org-2', userId: 'other-owner', role: 'owner', createdAt: at, createdByUserId: 'operator' },
    { id: 'm-suspended', organizationId: 'org-suspended', userId: 'org-owner', role: 'owner', createdAt: at, createdByUserId: 'operator' },
  ]);
  await db.insert(tenants).values([
    { id: 'acme', slug: 'acme', name: 'Acme', organizationId: 'org-1', createdAt: at },
    { id: 'initech', slug: 'initech', name: 'Initech', organizationId: 'org-1', createdAt: at },
    { id: 'globex', slug: 'globex', name: 'Globex', organizationId: 'org-suspended', createdAt: at },
    { id: 'solo', slug: 'solo', name: 'Solo', createdAt: at },
    { id: 'inheriting-reader', slug: 'inheriting-reader', name: 'Inheriting reader', organizationId: 'org-1', createdAt: at },
    { id: 'own-reader', slug: 'own-reader', name: 'Own reader', organizationId: 'org-suspended', createdAt: at },
  ]);
  const staff = [
    ['acme', 'ws-owner', 'owner'], ['acme', 'ws-admin', 'admin'], ['initech', 'ws-admin', 'admin'], ['globex', 'ws-owner', 'owner'], ['solo', 'ws-admin', 'admin'],
    ['inheriting-reader', 'ws-admin', 'admin'], ['own-reader', 'ws-owner', 'owner'],
  ] as const;
  await db.insert(tenantAdmins).values(staff.map(([tenantId, userId, role]) => ({ id: `${tenantId}-${userId}`, tenantId, userId, role })));
  await db.insert(user).values({ id: 'ws-owner', name: 'ws-owner', email: 'ws-owner@example.test', emailVerified: true });
  const people = [...staff.map(([tenantId, userId]) => [tenantId, userId] as const), ['acme', 'org-owner'] as const];
  await db.insert(members).values(people.map(([tenantId, userId]) => ({ id: `${tenantId}-${userId}-member`, tenantId, userId, email: `${userId}@example.test`, createdAt: at })));
  for (const organizationId of ['org-1', 'org-suspended']) {
    await db.insert(organizationSecrets).values({ id: `${organizationId}-key`, organizationId, key: 'stripe.restrictedKey', ...deps.secretCrypto.encrypt(organizationKey), maskedPreview: '••••vate', updatedAt: at });
    await db.insert(organizationStripeEndpoints).values({ organizationId, mode: 'live', endpointId: `we_${organizationId}`, ...deps.secretCrypto.encrypt('whsec_organization_routes_private'),
      apiVersion: '2025-09-30.clover', updatedAt: at, updatedByUserId: 'org-owner' });
  }
  for (const tenantId of ['globex', 'own-reader']) {
    await db.insert(tenantSecrets).values([
      { id: `${tenantId}-key`, tenantId, key: 'stripe.restrictedKey', ...deps.secretCrypto.encrypt(workspaceKey), maskedPreview: '••••vate', updatedAt: at },
      { id: `${tenantId}-secret`, tenantId, key: 'stripe.webhookSecret', ...deps.secretCrypto.encrypt('whsec_workspace_routes_private'), maskedPreview: '••••vate', updatedAt: at },
      { id: `${tenantId}-endpoint`, tenantId, key: 'stripe.webhookEndpointId', ...deps.secretCrypto.encrypt('we_workspace_routes_private'), maskedPreview: '••••vate', updatedAt: at },
    ]);
  }
  await db.insert(tenantConfigSources).values([
    { tenantId: 'globex', configGroup: 'payments_live', source: 'organization', updatedAt: at, updatedByUserId: 'org-owner' },
    { tenantId: 'inheriting-reader', configGroup: 'payments_live', source: 'organization', updatedAt: at, updatedByUserId: 'org-owner' },
  ]);
});
afterAll(async () => { await database?.close(); });

const request = (userId: string | null, method: string, path: string, options: { body?: unknown; tenant?: string; headers?: Record<string, string> } = {}) => buildApp({
  ...deps,
  authPort: { ...deps.authPort, getAuthenticatedUser: async () => userId === null ? null : ({ sessionId: `session-${userId}`, userId, email: `${userId}@example.test`, name: userId, emailVerified: true, image: null }) },
}).request(`${baseUrl}${path}`, {
  method,
  headers: {
    host: 'localhost:48730', origin: baseUrl, 'content-type': 'application/json',
    ...(userId === null ? {} : { cookie: 'better-auth.session_token=test-session' }),
    ...(options.tenant === undefined ? {} : { [TENANT_HEADER]: options.tenant }),
    ...options.headers,
  },
  ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
});
const answer = async (response: Response) => ({ status: response.status, body: await response.json() });
const stored = async () => ({
  sources: await database.db.select().from(tenantConfigSources),
  organizationAudits: await database.db.select().from(organizationAuditEvents),
  tenantAudits: await database.db.select().from(tenantAuditEvents),
});
const live = (source: 'organization' | 'workspace') => ({ group: 'payments_live', source });
const payments = (liveSource: 'organization' | 'workspace', liveWorkspace: boolean, liveEffective: boolean) => [
  { group: 'payments_live', source: liveSource, workspaceConfigured: liveWorkspace, effectiveConfigured: liveEffective },
  { group: 'payments_test', source: 'workspace', workspaceConfigured: false, effectiveConfigured: false },
];

describe('workspace payment source routes', () => {
  it('requires a session on every route, also from a valid shop management key holding the read scope', async () => {
    const created = await request('ws-owner', 'POST', API_ROUTES.apiKeysShopManagementCreate.path, {
      tenant: 'acme', body: { name: 'Integration reader', scopes: ['shop:integrations:read'], expiresAt: '2026-12-01T00:00:00.000Z' },
    });
    expect(created.status).toBe(200);
    const { secret } = z.object({ ok: z.literal(true), data: apiKeysShopManagementCreateOutputSchema }).parse(await created.json()).data;
    const keyHeaders = { 'x-api-key': secret };
    expect((await request(null, 'GET', SHOP_INTEGRATION_ROUTES.listSecrets.path, { tenant: 'acme', headers: keyHeaders })).status).toBe(200);
    const before = await stored();
    for (const headers of [{}, keyHeaders, { authorization: 'Bearer application-key' }]) {
      expect((await request(null, 'POST', organizationPath('org-1', 'acme'), { body: live('organization'), headers })).status).toBe(401);
      expect((await request(null, 'POST', API_PATHS.tenantConfigSourceSet, { body: live('workspace'), tenant: 'acme', headers })).status).toBe(401);
      expect((await request(null, 'GET', API_PATHS.tenantConfigSources, { tenant: 'acme', headers })).status).toBe(401);
    }
    expect(await stored()).toEqual(before);
  });

  it('lets only the organization owner switch, refuses a suspended organization and validates the body strictly', async () => {
    const before = await stored();
    expect((await request('org-admin', 'POST', organizationPath('org-1', 'acme'), { body: live('organization') })).status).toBe(403);
    expect((await request('other-owner', 'POST', organizationPath('org-1', 'acme'), { body: live('organization') })).status).toBe(404);
    expect((await request('other-owner', 'POST', organizationPath('org-2', 'acme'), { body: live('organization') })).status).toBe(404);
    expect((await request('org-owner', 'POST', organizationPath('org-suspended', 'globex'), { body: live('workspace') })).status).toBe(403);
    for (const body of [{ ...live('organization'), restrictedKey: organizationKey }, { group: 'invoicing', source: 'organization' }, { group: 'payments_live', source: 'shared' }, null]) {
      const refused = await answer(await request('org-owner', 'POST', organizationPath('org-1', 'acme'), { body }));
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).not.toContain(organizationKey);
    }
    expect((await request('org-owner', 'POST', organizationPath('org-1', 'acme'), { body: live('organization'), headers: { origin: 'https://foreign.example.test' } })).status).toBe(403);
    expect(await stored()).toEqual(before);
    expect(await answer(await request('org-owner', 'POST', organizationPath('org-1', 'acme'), { body: live('organization') }))).toEqual({ status: 200, body: { ok: true, data: { changed: true } } });
    expect(await answer(await request('org-owner', 'POST', organizationPath('org-1', 'acme'), { body: live('organization') }))).toEqual({ status: 200, body: { ok: true, data: { changed: false } } });
    expect((await database.db.query.tenantConfigSources.findMany({ where: (row, { eq }) => eq(row.tenantId, 'acme') })).map((row) => row.configGroup)).toEqual(['payments_live']);
    const publicAudit = await answer(await request('org-owner', 'GET', API_PATHS.organizationAuditEvents.replace(':organizationId', 'org-1')));
    expect(publicAudit).toMatchObject({ status: 200, body: { ok: true, data: { events: [{
      kind: 'config_source.changed', subjectTenantId: 'acme',
      data: { group: 'payments_live', from: 'workspace', to: 'organization', sameAccountProof: false },
    }] } } });
    expect(JSON.stringify(publicAudit.body)).not.toContain('credentialDigest');
  });

  it('lets only a direct workspace owner switch back, also while the organization is suspended', async () => {
    const before = await stored();
    expect((await request('ws-owner', 'POST', API_PATHS.tenantConfigSourceSet, { body: live('organization'), tenant: 'globex' })).status).toBe(400);
    expect((await request('ws-owner', 'POST', API_PATHS.tenantConfigSourceSet, { body: { ...live('workspace'), tenantId: 'acme' }, tenant: 'globex' })).status).toBe(400);
    expect((await request('ws-admin', 'POST', API_PATHS.tenantConfigSourceSet, { body: live('workspace'), tenant: 'acme' })).status).toBe(403);
    expect((await request('org-owner', 'POST', API_PATHS.tenantConfigSourceSet, { body: live('workspace'), tenant: 'acme' })).status).toBe(403);
    expect((await request('ws-owner', 'POST', API_PATHS.tenantConfigSourceSet, { body: live('workspace'), tenant: 'globex', headers: { origin: 'https://foreign.example.test' } })).status).toBe(403);
    expect(await stored()).toEqual(before);
    const proofsBefore = proofs;
    expect(await answer(await request('ws-owner', 'POST', API_PATHS.tenantConfigSourceSet, { body: live('workspace'), tenant: 'globex' }))).toEqual({ status: 200, body: { ok: true, data: { changed: true } } });
    expect(proofs - proofsBefore).toBe(2);
    expect(await database.db.query.tenantConfigSources.findMany({ where: (row, { eq }) => eq(row.tenantId, 'globex') })).toEqual([]);
    const audits = await database.db.query.tenantAuditEvents.findMany({ where: (row, { eq }) => eq(row.tenantId, 'globex') });
    expect(audits).toEqual([expect.objectContaining({ kind: 'config_source.changed', actorUserId: 'ws-owner', reason: 'payments_live:organization->workspace' })]);
  });

  it('reads the source of both modes without any secret', async () => {
    const read = async (userId: string, tenant: string) => answer(await request(userId, 'GET', API_PATHS.tenantConfigSources, { tenant }));
    const inheriting = await read('ws-admin', 'inheriting-reader');
    expect(inheriting).toEqual({ status: 200, body: { ok: true, data: { organization: { slug: 'holding', name: 'Holding' }, payments: payments('organization', false, true) } } });
    expect(await read('ws-admin', 'initech')).toEqual({ status: 200, body: { ok: true, data: { organization: { slug: 'holding', name: 'Holding' }, payments: payments('workspace', false, false) } } });
    expect(await read('ws-admin', 'solo')).toEqual({ status: 200, body: { ok: true, data: { organization: null, payments: payments('workspace', false, false) } } });
    const own = await read('ws-owner', 'own-reader');
    expect(own).toEqual({ status: 200, body: { ok: true, data: { organization: { slug: 'paused', name: 'Paused' }, payments: payments('workspace', true, true) } } });
    const text = JSON.stringify([inheriting, own]);
    for (const value of [organizationKey, workspaceKey, 'whsec_', 'we_', 'org-1', 'ws-owner', 'org-owner']) expect(text).not.toContain(value);
  });

  it('keeps the existing organization source read in its shape', async () => {
    const tenantId = 'inheriting-reader';
    const response = await request('org-admin', 'GET', API_PATHS.organizationWorkspaceSources.replace(':organizationId', 'org-1').replace(':tenantId', tenantId));
    const parsed = envelopeSchema(organizationWorkspaceSourcesOutputSchema.strict()).parse(await response.json());
    expect(parsed).toMatchObject({ ok: true, data: { workspace: { id: tenantId }, sources: expect.arrayContaining([expect.objectContaining({ group: 'payments_live', source: 'organization' })]) } });
  });
});
