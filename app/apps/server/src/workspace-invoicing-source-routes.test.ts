import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import {
  ksefInvoiceSeries,
  members,
  organizationAuditEvents,
  organizationMembers,
  organizations,
  organizationSecrets,
  tenantAdmins,
  tenantAuditEvents,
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

import { buildApp } from './app.js';
import { createDeps, type AppDeps } from './composition.js';
import { envSchema } from './env.js';

const at = '2026-12-18T12:00:00.000Z';
const baseUrl = 'http://localhost:48730';
const organizationToken = 'ksef-org-routes-private-token';
const organizationNip = '5260250274';
const workspaceToken = 'ksef-ws-routes-private-token';
const workspaceNip = '5555555555';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: AppDeps;

const organizationPath = (organizationId: string, tenantId: string) =>
  API_PATHS.organizationWorkspaceInvoicingSourceSet
    .replace(':organizationId', organizationId)
    .replace(':tenantId', tenantId);

beforeAll(async () => {
  database = await createTestDatabase(
    'together_invoicing_source_routes_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together',
  );
  deps = createDeps(
    envSchema.parse({
      NODE_ENV: 'test',
      DATABASE_URL: database.url,
      REALTIME_TRANSPORT: 'in-process',
      APP_BASE_URL: baseUrl,
      APP_BASE_DOMAIN: 'localhost',
      PAYMENT_PROVIDER: 'fake',
      BETTER_AUTH_SECRET: 'invoicing-source-routes-test-secret-32-chars',
    }),
    { db: database.db, clock: { nowIso: () => at } },
  );
  const db = database.db;
  await db.insert(organizations).values([
    {
      id: 'org-1', slug: 'holding', name: 'Holding', createdAt: at, updatedAt: at,
      legalName: 'Holding Sp. z o.o.', legalAddress: 'Holding Street 2, 00-002 Warsaw',
      invoicingProvider: 'ksef', ksefSubmissionMode: 'automatic',
    },
    { id: 'org-2', slug: 'other', name: 'Other', createdAt: at, updatedAt: at },
    {
      id: 'org-suspended', slug: 'paused', name: 'Paused', status: 'suspended', createdAt: at, updatedAt: at,
      legalName: 'Paused Sp. z o.o.', legalAddress: 'Paused Street 3, 00-003 Warsaw',
      invoicingProvider: 'ksef', ksefSubmissionMode: 'automatic',
    },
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
    { id: 'globex', slug: 'globex', name: 'Globex', organizationId: 'org-suspended', invoicingProvider: 'ksef', createdAt: at },
    { id: 'solo', slug: 'solo', name: 'Solo', createdAt: at },
    { id: 'inheriting-reader', slug: 'inheriting-reader', name: 'Inheriting reader', organizationId: 'org-1', createdAt: at },
    { id: 'own-reader', slug: 'own-reader', name: 'Own reader', organizationId: 'org-suspended', invoicingProvider: 'ksef', createdAt: at },
  ]);
  const staff = [
    ['acme', 'ws-owner', 'owner'],
    ['acme', 'ws-admin', 'admin'],
    ['initech', 'ws-admin', 'admin'],
    ['globex', 'globex-owner', 'owner'],
    ['solo', 'ws-admin', 'admin'],
    ['inheriting-reader', 'ws-admin', 'admin'],
    ['own-reader', 'own-owner', 'owner'],
  ] as const;
  await db.insert(tenantAdmins).values(staff.map(([tenantId, userId, role]) => ({ id: `${tenantId}-${userId}`, tenantId, userId, role })));
  await db.insert(user).values([
    { id: 'ws-owner', name: 'ws-owner', email: 'ws-owner@example.test', emailVerified: true },
    { id: 'globex-owner', name: 'globex-owner', email: 'globex-owner@example.test', emailVerified: true },
  ]);
  const people = [
    ...staff.map(([tenantId, userId]) => [tenantId, userId] as const),
    ['acme', 'org-owner'] as const,
    ['acme', 'plain-member'] as const,
  ];
  await db.insert(members).values(people.map(([tenantId, userId]) => ({
    id: `${tenantId}-${userId}-member`, tenantId, userId, email: `${userId}@example.test`, createdAt: at,
  })));
  for (const organizationId of ['org-1', 'org-suspended']) {
    await db.insert(organizationSecrets).values([
      { id: `${organizationId}-token`, organizationId, key: 'ksef.token', ...deps.secretCrypto.encrypt(organizationToken), maskedPreview: '••••oken', updatedAt: at },
      { id: `${organizationId}-nip`, organizationId, key: 'ksef.contextNip', ...deps.secretCrypto.encrypt(organizationNip), maskedPreview: '••••0274', updatedAt: at },
    ]);
  }
  for (const tenantId of ['globex', 'own-reader']) {
    await db.insert(tenantSecrets).values([
      { id: `${tenantId}-token`, tenantId, key: 'ksef.token', ...deps.secretCrypto.encrypt(workspaceToken), maskedPreview: '••••oken', updatedAt: at },
      { id: `${tenantId}-nip`, tenantId, key: 'ksef.contextNip', ...deps.secretCrypto.encrypt(workspaceNip), maskedPreview: '••••5555', updatedAt: at },
    ]);
  }
  await db.insert(ksefInvoiceSeries).values([
    { series: 'GLOBEX', tenantId: 'globex', reservedAt: at, reservedByUserId: 'org-owner' },
    { series: 'INHERIT', tenantId: 'inheriting-reader', reservedAt: at, reservedByUserId: 'org-owner' },
  ]);
  await db.insert(tenantConfigSources).values([
    { tenantId: 'globex', configGroup: 'invoicing', source: 'organization', updatedAt: at, updatedByUserId: 'org-owner' },
    { tenantId: 'inheriting-reader', configGroup: 'invoicing', source: 'organization', updatedAt: at, updatedByUserId: 'org-owner' },
  ]);
}, 60_000);

afterAll(async () => { await database?.close(); });

const request = (
  userId: string | null,
  method: string,
  path: string,
  options: { body?: unknown; tenant?: string; headers?: Record<string, string> } = {},
) => buildApp({
  ...deps,
  authPort: {
    ...deps.authPort,
    getAuthenticatedUser: async () => userId === null ? null : ({
      sessionId: `session-${userId}`, userId, email: `${userId}@example.test`, name: userId, emailVerified: true, image: null,
    }),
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

const stored = async () => ({
  sources: await database.db.select().from(tenantConfigSources),
  series: await database.db.select().from(ksefInvoiceSeries),
  organizationAudits: await database.db.select().from(organizationAuditEvents),
  tenantAudits: await database.db.select().from(tenantAuditEvents),
});

describe('workspace invoicing source routes', () => {
  it('requires a session on every route, also from a valid shop management key holding the read scope', async () => {
    const created = await request('ws-owner', 'POST', API_ROUTES.apiKeysShopManagementCreate.path, {
      tenant: 'acme', body: { name: 'Integration reader', scopes: ['shop:integrations:read'], expiresAt: '2026-12-25T00:00:00.000Z' },
    });
    expect(created.status).toBe(200);
    const { secret } = z.object({ ok: z.literal(true), data: apiKeysShopManagementCreateOutputSchema }).parse(await created.json()).data;
    const keyHeaders = { 'x-api-key': secret };
    expect((await request(null, 'GET', SHOP_INTEGRATION_ROUTES.listSecrets.path, { tenant: 'acme', headers: keyHeaders })).status).toBe(200);
    const before = await stored();
    for (const headers of [{}, keyHeaders, { authorization: 'Bearer application-key' }]) {
      expect((await request(null, 'POST', organizationPath('org-1', 'acme'), { body: { source: 'organization' }, headers })).status).toBe(401);
      expect((await request(null, 'POST', API_PATHS.tenantInvoicingSourceSet, { body: { source: 'workspace' }, tenant: 'acme', headers })).status).toBe(401);
      expect((await request(null, 'GET', API_PATHS.tenantInvoicingSource, { tenant: 'acme', headers })).status).toBe(401);
    }
    expect(await stored()).toEqual(before);
  });

  it('lets only the organization owner switch, isolates cross-org/cross-tenant callers, refuses suspended orgs and validates the body strictly', async () => {
    const before = await stored();
    expect((await request('org-admin', 'POST', organizationPath('org-1', 'acme'), { body: { source: 'organization' } })).status).toBe(403);
    expect((await request('plain-member', 'POST', organizationPath('org-1', 'acme'), { body: { source: 'organization' } })).status).toBe(404);
    expect((await request('other-owner', 'POST', organizationPath('org-1', 'acme'), { body: { source: 'organization' } })).status).toBe(404);
    expect((await request('other-owner', 'POST', organizationPath('org-2', 'acme'), { body: { source: 'organization' } })).status).toBe(404);
    expect((await request('org-owner', 'POST', organizationPath('org-1', 'solo'), { body: { source: 'organization' } })).status).toBe(404);
    expect((await request('org-owner', 'POST', organizationPath('org-suspended', 'globex'), { body: { source: 'workspace' } })).status).toBe(403);
    for (const body of [
      { source: 'organization', token: organizationToken },
      { source: 'organization', series: 'FV/1' },
      { source: 'organization', series: 'A'.repeat(13) },
      { source: 'shared' },
      null,
    ]) {
      const refused = await answer(await request('org-owner', 'POST', organizationPath('org-1', 'acme'), { body }));
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).not.toContain(organizationToken);
    }
    expect((await request('org-owner', 'POST', organizationPath('org-1', 'acme'), {
      body: { source: 'organization' }, headers: { origin: 'https://foreign.example.test' },
    })).status).toBe(403);
    expect(await stored()).toEqual(before);

    expect(await answer(await request('org-owner', 'POST', organizationPath('org-1', 'acme'), { body: { source: 'organization' } })))
      .toEqual({ status: 200, body: { ok: true, data: { changed: true, source: 'organization', series: 'ACME' } } });
    expect(await answer(await request('org-owner', 'POST', organizationPath('org-1', 'acme'), { body: { source: 'organization' } })))
      .toEqual({ status: 200, body: { ok: true, data: { changed: false, source: 'organization', series: 'ACME' } } });
    expect(await answer(await request('org-owner', 'POST', organizationPath('org-1', 'acme'), { body: { source: 'organization', series: 'OTHER' } })))
      .toMatchObject({ status: 409, body: { ok: false, error: { code: 'conflict', details: { reason: 'invoice_series_fixed' } } } });
    expect(await answer(await request('org-owner', 'POST', organizationPath('org-1', 'initech'), { body: { source: 'organization', series: 'acme' } })))
      .toMatchObject({ status: 409, body: { ok: false, error: { code: 'conflict', details: { reason: 'invoice_series_taken' } } } });

    const publicAudit = await answer(await request('org-owner', 'GET', API_PATHS.organizationAuditEvents.replace(':organizationId', 'org-1')));
    expect(publicAudit).toMatchObject({
      status: 200,
      body: {
        ok: true,
        data: {
          events: expect.arrayContaining([
            expect.objectContaining({
              kind: 'config_source.changed',
              subjectTenantId: 'acme',
              data: { group: 'invoicing', from: 'workspace', to: 'organization' },
            }),
            expect.objectContaining({
              kind: 'invoicing.series_cutover',
              subjectTenantId: 'acme',
              data: { series: 'ACME', numbering: 'FV/ACME/<year>/<number>' },
            }),
          ]),
        },
      },
    });
  });

  it('lets only a direct workspace owner switch back, denies members and cross-tenant owners, and works while the org is suspended', async () => {
    const before = await stored();
    expect((await request('globex-owner', 'POST', API_PATHS.tenantInvoicingSourceSet, { body: { source: 'organization' }, tenant: 'globex' })).status).toBe(400);
    expect((await request('globex-owner', 'POST', API_PATHS.tenantInvoicingSourceSet, { body: { source: 'workspace', tenantId: 'acme' }, tenant: 'globex' })).status).toBe(400);
    expect((await request('plain-member', 'POST', API_PATHS.tenantInvoicingSourceSet, { body: { source: 'workspace' }, tenant: 'acme' })).status).toBe(403);
    expect((await request('globex-owner', 'POST', API_PATHS.tenantInvoicingSourceSet, { body: { source: 'workspace' }, tenant: 'acme' })).status).toBe(403);
    expect((await request('ws-admin', 'POST', API_PATHS.tenantInvoicingSourceSet, { body: { source: 'workspace' }, tenant: 'acme' })).status).toBe(403);
    expect((await request('org-owner', 'POST', API_PATHS.tenantInvoicingSourceSet, { body: { source: 'workspace' }, tenant: 'acme' })).status).toBe(403);
    expect((await request('globex-owner', 'POST', API_PATHS.tenantInvoicingSourceSet, {
      body: { source: 'workspace' }, tenant: 'globex', headers: { origin: 'https://foreign.example.test' },
    })).status).toBe(403);
    expect(await stored()).toEqual(before);

    expect(await answer(await request('globex-owner', 'POST', API_PATHS.tenantInvoicingSourceSet, { body: { source: 'workspace' }, tenant: 'globex' })))
      .toEqual({ status: 200, body: { ok: true, data: { changed: true, source: 'workspace', series: 'GLOBEX' } } });
    expect(await database.db.query.tenantConfigSources.findMany({ where: (row, { eq }) => eq(row.tenantId, 'globex') })).toEqual([]);
    const audits = await database.db.query.tenantAuditEvents.findMany({ where: (row, { eq }) => eq(row.tenantId, 'globex') });
    expect(audits).toEqual([expect.objectContaining({
      kind: 'config_source.changed', actorUserId: 'globex-owner', reason: 'invoicing:organization->workspace',
    })]);
  });

  it('reads the invoicing source for staff only, denies members and cross-tenant callers, and leaks no secret', async () => {
    const read = async (userId: string, tenant: string) => answer(await request(userId, 'GET', API_PATHS.tenantInvoicingSource, { tenant }));
    expect((await read('plain-member', 'acme')).status).toBe(403);
    expect((await read('globex-owner', 'acme')).status).toBe(403);
    const inheriting = await read('ws-admin', 'inheriting-reader');
    expect(inheriting).toEqual({
      status: 200,
      body: {
        ok: true,
        data: {
          organization: { slug: 'holding', name: 'Holding' },
          source: 'organization',
          series: 'INHERIT',
          workspaceConfigured: false,
          effectiveConfigured: true,
        },
      },
    });
    expect(await read('ws-admin', 'initech')).toEqual({
      status: 200,
      body: {
        ok: true,
        data: {
          organization: { slug: 'holding', name: 'Holding' },
          source: 'workspace',
          series: null,
          workspaceConfigured: false,
          effectiveConfigured: false,
        },
      },
    });
    expect(await read('ws-admin', 'solo')).toEqual({
      status: 200,
      body: {
        ok: true,
        data: {
          organization: null,
          source: 'workspace',
          series: null,
          workspaceConfigured: false,
          effectiveConfigured: false,
        },
      },
    });
    const own = await read('own-owner', 'own-reader');
    expect(own).toEqual({
      status: 200,
      body: {
        ok: true,
        data: {
          organization: { slug: 'paused', name: 'Paused' },
          source: 'workspace',
          series: null,
          workspaceConfigured: true,
          effectiveConfigured: true,
        },
      },
    });
    expect(await read('globex-owner', 'globex')).toEqual({
      status: 200,
      body: {
        ok: true,
        data: {
          organization: { slug: 'paused', name: 'Paused' },
          source: 'workspace',
          series: 'GLOBEX',
          workspaceConfigured: true,
          effectiveConfigured: true,
        },
      },
    });
    const text = JSON.stringify([inheriting, own]);
    for (const value of [organizationToken, workspaceToken, organizationNip, workspaceNip, 'org-1', 'ws-owner', 'org-owner']) {
      expect(text).not.toContain(value);
    }
  });

  it('keeps the existing organization source read in its shape', async () => {
    const tenantId = 'inheriting-reader';
    const response = await request(
      'org-admin',
      'GET',
      API_PATHS.organizationWorkspaceSources.replace(':organizationId', 'org-1').replace(':tenantId', tenantId),
    );
    const parsed = envelopeSchema(organizationWorkspaceSourcesOutputSchema.strict()).parse(await response.json());
    expect(parsed).toMatchObject({
      ok: true,
      data: {
        workspace: { id: tenantId },
        sources: expect.arrayContaining([expect.objectContaining({ group: 'invoicing', source: 'organization' })]),
      },
    });
  });
});
