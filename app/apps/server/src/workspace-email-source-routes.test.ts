import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import {
  members,
  organizationAuditEvents,
  organizationMembers,
  organizations,
  organizationSecrets,
  tenantAdmins,
  tenantAuditEvents,
  tenantConfigSources,
  tenantDomains,
  tenants,
  tenantSesSettings,
  user,
} from '#adapters/db/schema.js';
import {
  API_PATHS,
  API_ROUTES,
  SHOP_INTEGRATION_ROUTES,
  TENANT_HEADER,
  apiKeysShopManagementCreateOutputSchema,
} from '#core/contract/index.js';
import { ok } from '#core/domain/index.js';

import { buildApp } from './app.js';
import { createDeps, type AppDeps } from './composition.js';
import { envSchema } from './env.js';

const at = '2026-12-18T12:00:00.000Z';
const baseUrl = 'http://localhost:48730';
const organizationAccessKey = 'AKIAORGANIZATIONROUTESPRIVATE';
const organizationSecretKey = 'org_ses_secret_routes_private_value';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: AppDeps;
const identityChecks: string[] = [];

const organizationPath = (organizationId: string, tenantId: string) =>
  API_PATHS.organizationWorkspaceEmailSourceSet.replace(':organizationId', organizationId).replace(':tenantId', tenantId);

beforeAll(async () => {
  database = await createTestDatabase('together_email_source_routes_test', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test',
    DATABASE_URL: database.url,
    REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: baseUrl,
    APP_BASE_DOMAIN: 'localhost',
    PAYMENT_PROVIDER: 'fake',
    BETTER_AUTH_SECRET: 'email-source-routes-test-secret-32-characters',
  }), { db: database.db, clock: { nowIso: () => at } });
  if (deps.marketing?.sesOnboarding !== undefined) {
    const onboarding = deps.marketing.sesOnboarding;
    deps.marketing = {
      ...deps.marketing,
      sesOnboarding: {
        ...onboarding,
        controlPlane: {
          ...onboarding.controlPlane,
          readIdentity: async (credentials, identity) => {
            identityChecks.push(`${credentials.accessKeyId}:${identity}`);
            return ok({ verified: true, dkimVerified: true, records: [] });
          },
        },
      },
    };
  }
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
  ]);
  const staff = [
    ['acme', 'ws-owner', 'owner'],
    ['acme', 'ws-admin', 'admin'],
    ['initech', 'ws-admin', 'admin'],
    ['globex', 'ws-owner', 'owner'],
    ['solo', 'solo-owner', 'owner'],
  ] as const;
  await db.insert(tenantAdmins).values(staff.map(([tenantId, userId, role]) => ({ id: `${tenantId}-${userId}`, tenantId, userId, role })));
  await db.insert(user).values({ id: 'ws-owner', name: 'ws-owner', email: 'ws-owner@example.test', emailVerified: true });
  const people = [
    ...staff.map(([tenantId, userId]) => [tenantId, userId] as const),
    ['acme', 'org-owner'] as const,
    ['acme', 'plain-member'] as const,
    ['globex', 'plain-member'] as const,
  ];
  await db.insert(members).values(people.map(([tenantId, userId]) => ({ id: `${tenantId}-${userId}-member`, tenantId, userId, email: `${userId}@example.test`, createdAt: at })));
  await db.insert(tenantDomains).values([
    { id: 'td-acme', tenantId: 'acme', domain: 'acme.example.test', kind: 'custom', verified: true, verifiedAt: at, createdAt: at },
    { id: 'td-globex', tenantId: 'globex', domain: 'globex.example.test', kind: 'custom', verified: true, verifiedAt: at, createdAt: at },
  ]);
  await db.insert(tenantSesSettings).values([
    {
      tenantId: 'acme', fromAddress: 'hello@acme.example.test', fromName: 'Acme', identity: 'acme.example.test',
      webhookToken: 'acme-webhook-token-12345678', identityVerifiedAt: at, configurationSet: 'together-own-acme',
      snsTopicArn: 'arn:aws:sns:eu-central-1:123456789012:together-own-acme', webhookVerifiedAt: at, trackingEnabled: true,
      quotaRefreshedAt: at, inSandbox: false, broadcastsEnabled: true,
    },
    {
      tenantId: 'globex', fromAddress: 'hello@globex.example.test', fromName: 'Globex', identity: 'globex.example.test',
      webhookToken: 'globex-webhook-token-123456', identityVerifiedAt: at,
    },
  ]);
  for (const organizationId of ['org-1', 'org-suspended']) {
    await db.insert(organizationSecrets).values([
      { id: `${organizationId}-ses-key`, organizationId, key: 'ses.accessKeyId', ...deps.secretCrypto.encrypt(organizationAccessKey), maskedPreview: '••••VATE', updatedAt: at },
      { id: `${organizationId}-ses-secret`, organizationId, key: 'ses.secretAccessKey', ...deps.secretCrypto.encrypt(organizationSecretKey), maskedPreview: '••••alue', updatedAt: at },
      { id: `${organizationId}-ses-region`, organizationId, key: 'ses.region', ...deps.secretCrypto.encrypt('eu-central-1'), maskedPreview: '••••al-1', updatedAt: at },
    ]);
  }
  await db.insert(tenantConfigSources).values([
    { tenantId: 'globex', configGroup: 'email_transport', source: 'organization', updatedAt: at, updatedByUserId: 'org-owner' },
  ]);
});

afterAll(async () => { await database?.close(); });

const request = (
  userId: string | null,
  method: string,
  path: string,
  options: { body?: unknown; tenant?: string; headers?: Record<string, string>; emailVerified?: boolean } = {},
) => buildApp({
  ...deps,
  authPort: {
    ...deps.authPort,
    getAuthenticatedUser: async () => userId === null ? null : ({
      sessionId: `session-${userId}`,
      userId,
      email: `${userId}@example.test`,
      name: userId,
      emailVerified: options.emailVerified ?? true,
      image: null,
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
  organizationAudits: await database.db.select().from(organizationAuditEvents),
  tenantAudits: await database.db.select().from(tenantAuditEvents),
});

describe('workspace e-mail source routes', () => {
  it('requires a session on every route, also from a valid shop management key holding the read scope', async () => {
    const created = await request('ws-owner', 'POST', API_ROUTES.apiKeysShopManagementCreate.path, {
      tenant: 'acme',
      body: { name: 'Integration reader', scopes: ['shop:integrations:read'], expiresAt: '2026-12-30T00:00:00.000Z' },
    });
    expect(created.status).toBe(200);
    const { secret } = z.object({ ok: z.literal(true), data: apiKeysShopManagementCreateOutputSchema }).parse(await created.json()).data;
    const keyHeaders = { 'x-api-key': secret };
    expect((await request(null, 'GET', SHOP_INTEGRATION_ROUTES.listSecrets.path, { tenant: 'acme', headers: keyHeaders })).status).toBe(200);
    const before = await stored();
    for (const headers of [{}, keyHeaders, { authorization: 'Bearer application-key' }]) {
      expect((await request(null, 'POST', organizationPath('org-1', 'acme'), { body: { source: 'organization' }, headers })).status).toBe(401);
      expect((await request(null, 'POST', API_PATHS.tenantEmailSourceSet, { body: { source: 'workspace' }, tenant: 'acme', headers })).status).toBe(401);
      expect((await request(null, 'GET', API_PATHS.tenantEmailSource, { tenant: 'acme', headers })).status).toBe(401);
    }
    expect(await stored()).toEqual(before);
  });

  it('denies non-staff members and enforces cross-tenant and cross-organization isolation', async () => {
    const before = await stored();
    expect((await request('plain-member', 'GET', API_PATHS.tenantEmailSource, { tenant: 'acme' })).status).toBe(403);
    expect((await request('plain-member', 'POST', API_PATHS.tenantEmailSourceSet, { tenant: 'acme', body: { source: 'workspace' } })).status).toBe(403);
    expect((await request('plain-member', 'POST', organizationPath('org-1', 'acme'), { body: { source: 'organization' } })).status).toBe(404);
    expect((await request('org-admin', 'POST', organizationPath('org-1', 'acme'), { body: { source: 'organization' } })).status).toBe(403);
    expect((await request('other-owner', 'POST', organizationPath('org-1', 'acme'), { body: { source: 'organization' } })).status).toBe(404);
    expect((await request('other-owner', 'POST', organizationPath('org-2', 'acme'), { body: { source: 'organization' } })).status).toBe(404);
    expect((await request('org-owner', 'POST', organizationPath('org-1', 'solo'), { body: { source: 'organization' } })).status).toBe(404);
    expect((await request('org-owner', 'POST', organizationPath('org-suspended', 'globex'), { body: { source: 'workspace' } })).status).toBe(403);
    expect((await request('ws-owner', 'GET', API_PATHS.tenantEmailSource, { tenant: 'solo' })).status).toBe(403);
    expect((await request('ws-owner', 'POST', API_PATHS.tenantEmailSourceSet, { tenant: 'solo', body: { source: 'workspace' } })).status).toBe(403);
    expect(await stored()).toEqual(before);
  });

  it('validates bodies strictly, guards origin, switches to inherited SES, re-checks identity and audits both sides', async () => {
    const before = await stored();
    for (const body of [{ source: 'organization', secretKey: organizationSecretKey }, { source: 'shared' }, {}, null]) {
      const refused = await answer(await request('org-owner', 'POST', organizationPath('org-1', 'acme'), { body }));
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).not.toContain(organizationSecretKey);
    }
    expect((await request('org-owner', 'POST', organizationPath('org-1', 'acme'), {
      body: { source: 'organization' },
      headers: { origin: 'https://foreign.example.test' },
    })).status).toBe(403);
    expect(await stored()).toEqual(before);

    const switched = await answer(await request('org-owner', 'POST', organizationPath('org-1', 'acme'), { body: { source: 'organization' } }));
    expect(switched).toEqual({
      status: 200,
      body: {
        ok: true,
        data: {
          changed: true,
          transport: {
            source: 'organization',
            inheritedSesAvailable: true,
            credentialsConfigured: true,
            smtpConfigured: false,
            resendConfigured: false,
            emailSendingConfigured: true,
          },
        },
      },
    });
    expect(identityChecks).toContain(`${organizationAccessKey}:acme.example.test`);
    expect(await answer(await request('org-owner', 'POST', organizationPath('org-1', 'acme'), { body: { source: 'organization' } }))).toMatchObject({
      status: 200,
      body: { ok: true, data: { changed: false, transport: { source: 'organization' } } },
    });

    const publicAudit = await answer(await request('org-owner', 'GET', API_PATHS.organizationAuditEvents.replace(':organizationId', 'org-1')));
    expect(publicAudit).toMatchObject({
      status: 200,
      body: {
        ok: true,
        data: {
          events: [expect.objectContaining({
            kind: 'config_source.changed',
            subjectTenantId: 'acme',
            data: { group: 'email_transport', from: 'workspace', to: 'organization' },
          })],
        },
      },
    });
    const tenantAudits = await database.db.query.tenantAuditEvents.findMany({ where: (row, { eq }) => eq(row.tenantId, 'acme') });
    expect(tenantAudits).toEqual([expect.objectContaining({
      kind: 'config_source.changed',
      actorUserId: 'org-owner',
      reason: 'email_transport:workspace->organization',
    })]);
  });

  it('lets only a direct workspace owner restore the workspace source, also while the organization is suspended', async () => {
    const before = await stored();
    expect((await request('ws-owner', 'POST', API_PATHS.tenantEmailSourceSet, { body: { source: 'organization' }, tenant: 'globex' })).status).toBe(400);
    expect((await request('ws-owner', 'POST', API_PATHS.tenantEmailSourceSet, { body: { source: 'workspace', tenantId: 'acme' }, tenant: 'globex' })).status).toBe(400);
    expect((await request('ws-admin', 'POST', API_PATHS.tenantEmailSourceSet, { body: { source: 'workspace' }, tenant: 'acme' })).status).toBe(403);
    expect((await request('org-owner', 'POST', API_PATHS.tenantEmailSourceSet, { body: { source: 'workspace' }, tenant: 'acme' })).status).toBe(403);
    expect((await request('ws-owner', 'POST', API_PATHS.tenantEmailSourceSet, {
      body: { source: 'workspace' },
      tenant: 'globex',
      headers: { origin: 'https://foreign.example.test' },
    })).status).toBe(403);
    expect(await stored()).toEqual(before);

    expect(await answer(await request('ws-owner', 'POST', API_PATHS.tenantEmailSourceSet, { body: { source: 'workspace' }, tenant: 'globex' }))).toMatchObject({
      status: 200,
      body: { ok: true, data: { changed: true, transport: { source: 'workspace' } } },
    });
    expect(await database.db.query.tenantConfigSources.findMany({ where: (row, { eq }) => eq(row.tenantId, 'globex') })).toEqual([]);
    const audits = await database.db.query.tenantAuditEvents.findMany({ where: (row, { eq }) => eq(row.tenantId, 'globex') });
    expect(audits).toEqual([expect.objectContaining({
      kind: 'config_source.changed',
      actorUserId: 'ws-owner',
      reason: 'email_transport:organization->workspace',
    })]);
    expect(await answer(await request('solo-owner', 'POST', API_PATHS.tenantEmailSourceSet, { body: { source: 'workspace' }, tenant: 'solo' }))).toMatchObject({
      status: 200,
      body: { ok: true, data: { changed: false, transport: { source: 'workspace' } } },
    });
  });

  it('shows the organization and transport status to staff without leaking secrets or internal ids', async () => {
    const inheriting = await answer(await request('ws-admin', 'GET', API_PATHS.tenantEmailSource, { tenant: 'acme' }));
    expect(inheriting).toEqual({
      status: 200,
      body: {
        ok: true,
        data: {
          organization: { slug: 'holding', name: 'Holding' },
          transport: {
            source: 'organization',
            inheritedSesAvailable: true,
            credentialsConfigured: true,
            smtpConfigured: false,
            resendConfigured: false,
            emailSendingConfigured: true,
          },
        },
      },
    });
    const standalone = await answer(await request('solo-owner', 'GET', API_PATHS.tenantEmailSource, { tenant: 'solo' }));
    expect(standalone).toEqual({
      status: 200,
      body: {
        ok: true,
        data: {
          organization: null,
          transport: {
            source: 'workspace',
            inheritedSesAvailable: false,
            credentialsConfigured: false,
            smtpConfigured: false,
            resendConfigured: false,
            emailSendingConfigured: false,
          },
        },
      },
    });
    const text = JSON.stringify([inheriting, standalone]);
    for (const value of [organizationAccessKey, organizationSecretKey, 'org-1', 'ws-owner', 'org-owner']) {
      expect(text).not.toContain(value);
    }
  });

  it('requires organization ownership to change sender address or identity on an inherited workspace while letting workspace staff edit non-sender fields', async () => {
    const basePayload = {
      fromAddress: 'hello@acme.example.test',
      fromName: 'Acme',
      identity: 'acme.example.test',
      configurationSet: null,
      snsTopicArn: null,
      trackingEnabled: false,
      autoPauseOnCritical: false,
      footerLegalName: 'Acme Ltd',
      footerAddress: 'Main Street 1',
    };

    for (const actor of ['ws-admin', 'ws-owner'] as const) {
      expect((await request(actor, 'POST', API_PATHS.marketingSesSettings, {
        tenant: 'acme',
        body: { ...basePayload, fromAddress: 'ceo@holding.example.test', identity: 'holding.example.test' },
      })).status).toBe(403);
      expect((await request(actor, 'POST', API_PATHS.marketingSesSettings, {
        tenant: 'acme',
        body: { ...basePayload, fromAddress: 'other@acme.example.test' },
      })).status).toBe(403);
    }

    const footerUpdate = await answer(await request('ws-admin', 'POST', API_PATHS.marketingSesSettings, {
      tenant: 'acme',
      body: { ...basePayload, fromName: 'Acme News', footerLegalName: 'Acme Updated Ltd' },
    }));
    expect(footerUpdate).toMatchObject({
      status: 200,
      body: { ok: true, data: { settings: { fromAddress: 'hello@acme.example.test', identity: 'acme.example.test', fromName: 'Acme News', footerLegalName: 'Acme Updated Ltd' } } },
    });

    const unownedDomainRefused = await request('org-owner', 'POST', API_PATHS.marketingSesSettings, {
      tenant: 'acme',
      body: { ...basePayload, fromAddress: 'ceo@holding.example.test', identity: 'holding.example.test' },
    });
    expect(unownedDomainRefused.status).toBe(400);

    const unverifiedOwnerRefused = await request('org-owner', 'POST', API_PATHS.marketingSesSettings, {
      tenant: 'acme',
      emailVerified: false,
      body: { ...basePayload, fromAddress: 'news@mail.acme.example.test', identity: 'mail.acme.example.test' },
    });
    expect(unverifiedOwnerRefused.status).toBe(403);

    for (const actor of ['ws-admin', 'ws-owner'] as const) {
      expect((await request(actor, 'POST', API_PATHS.marketingSesIdentityStart, {
        tenant: 'acme',
        body: { kind: 'domain' },
      })).status).toBe(403);
    }
    expect((await request('org-owner', 'POST', API_PATHS.marketingSesIdentityStart, {
      tenant: 'acme',
      emailVerified: false,
      body: { kind: 'domain' },
    })).status).toBe(403);

    const orgOwnerChange = await answer(await request('org-owner', 'POST', API_PATHS.marketingSesSettings, {
      tenant: 'acme',
      body: { ...basePayload, fromAddress: 'news@mail.acme.example.test', identity: 'mail.acme.example.test' },
    }));
    expect(orgOwnerChange).toMatchObject({
      status: 200,
      body: { ok: true, data: { settings: { fromAddress: 'news@mail.acme.example.test', identity: 'mail.acme.example.test' } } },
    });
  });
});
