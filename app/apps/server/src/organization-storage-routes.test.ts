import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createTestDatabase } from '#adapters/db/test-database-name.js';
import {
  members,
  organizationAuditEvents,
  organizationMembers,
  organizations,
  organizationSecrets,
  tenantAdmins,
  tenantConfigSources,
  tenants,
  tenantSecrets,
  user,
} from '#adapters/db/schema.js';
import {
  API_PATHS,
  API_ROUTES,
  SHOP_ASSETS_ROUTES,
  TENANT_HEADER,
  apiKeysShopManagementCreateOutputSchema,
  imageAssetUploadOutputSchema,
} from '#core/contract/index.js';
import { err, appError, ok, type StorageListInput } from '#core/domain/index.js';

import { buildApp } from './app.js';
import { createDeps, type AppDeps } from './composition.js';
import { envSchema } from './env.js';

const at = '2026-12-18T12:00:00.000Z';
const baseUrl = 'http://localhost:48730';
const organizationAccessKeyId = 'ORGANIZATIONACCESSKEYID';
const organizationSecretAccessKey = 'organization-storage-private-secret';
const workspaceSecretAccessKey = 'workspace-storage-private-secret';
const organizationConnection = {
  provider: 'minio', endpoint: 'https://objects.example.test', region: 'eu-central-1', bucket: 'holding-bucket',
  accessKeyId: organizationAccessKeyId, secretAccessKey: organizationSecretAccessKey,
} as const;
const workspaceConnection = {
  provider: 'minio', endpoint: 'https://own.example.test', region: 'eu-central-1', bucket: 'akademia-bucket',
  accessKeyId: 'WORKSPACEACCESSKEYID', secretAccessKey: workspaceSecretAccessKey,
} as const;
const upload = { kind: 'product-image', fileName: 'photo.jpg', contentType: 'image/jpeg', sizeBytes: 1024 } as const;

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: AppDeps;
let listedInputs: StorageListInput[] = [];
let listing: 'empty' | 'occupied' | 'unreachable' = 'empty';

const storagePath = (organizationId: string) => API_PATHS.organizationStorage.replace(':organizationId', organizationId);
const probePath = (organizationId: string) => API_PATHS.organizationStorageProbe.replace(':organizationId', organizationId);
const configurePath = (organizationId: string) => API_PATHS.organizationStorageConfigure.replace(':organizationId', organizationId);
const sourcePath = (organizationId: string, tenantId: string) =>
  API_PATHS.organizationWorkspaceSourceSet.replace(':organizationId', organizationId).replace(':tenantId', tenantId);

beforeAll(async () => {
  database = await createTestDatabase(
    'together_organization_storage_routes_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together',
  );
  const created = createDeps(
    envSchema.parse({
      NODE_ENV: 'test',
      DATABASE_URL: database.url,
      REALTIME_TRANSPORT: 'in-process',
      APP_BASE_URL: baseUrl,
      APP_BASE_DOMAIN: 'localhost',
      PAYMENT_PROVIDER: 'fake',
      BETTER_AUTH_SECRET: 'organization-storage-routes-secret-32-chars',
    }),
    { db: database.db, clock: { nowIso: () => at } },
  );
  deps = {
    ...created,
    storage: {
      ...created.storage,
      probe: async () => ok({ code: 'storage.available', message: 'Storage available' }),
      list: async (input) => {
        listedInputs.push(input);
        if (listing === 'unreachable') return err(appError('integration_unavailable', 'Storage unreachable'));
        return ok({
          objects: listing === 'occupied' ? [{ key: `${input.prefix}existing.jpg`, sizeBytes: 1, lastModified: at }] : [],
          continuationToken: null,
        });
      },
    },
  };
  const db = database.db;
  await db.insert(organizations).values([
    { id: 'org-1', slug: 'holding', name: 'Holding', createdAt: at, updatedAt: at },
    { id: 'org-2', slug: 'other', name: 'Other', createdAt: at, updatedAt: at },
  ]);
  await db.insert(organizationMembers).values([
    { id: 'm-owner', organizationId: 'org-1', userId: 'org-owner', role: 'owner', createdAt: at, createdByUserId: 'operator' },
    { id: 'm-admin', organizationId: 'org-1', userId: 'org-admin', role: 'admin', createdAt: at, createdByUserId: 'org-owner' },
    { id: 'm-other', organizationId: 'org-2', userId: 'other-owner', role: 'owner', createdAt: at, createdByUserId: 'operator' },
  ]);
  await db.insert(tenants).values([
    { id: 'tenant-acme', slug: 'acme', name: 'Acme', organizationId: 'org-1', createdAt: at },
    { id: 'tenant-studio', slug: 'studio', name: 'Studio', organizationId: 'org-1', createdAt: at },
    { id: 'tenant-akademia', slug: 'akademia', name: 'Akademia', organizationId: 'org-1', createdAt: at },
    { id: 'tenant-solo', slug: 'solo', name: 'Solo', createdAt: at },
    { id: 'tenant-outsider', slug: 'outsider', name: 'Outsider', organizationId: 'org-2', createdAt: at },
  ]);
  const staff = [
    ['tenant-acme', 'ws-owner', 'owner'],
    ['tenant-acme', 'ws-admin', 'admin'],
    ['tenant-studio', 'ws-owner', 'owner'],
    ['tenant-akademia', 'ws-owner', 'owner'],
    ['tenant-solo', 'ws-owner', 'owner'],
    ['tenant-outsider', 'outsider-owner', 'owner'],
  ] as const;
  await db.insert(tenantAdmins).values(staff.map(([tenantId, userId, role]) => ({ id: `${tenantId}-${userId}`, tenantId, userId, role })));
  await db.insert(user).values([
    { id: 'ws-owner', name: 'ws-owner', email: 'ws-owner@example.test', emailVerified: true },
  ]);
  const people = [
    ...staff.map(([tenantId, userId]) => [tenantId, userId] as const),
    ['tenant-acme', 'plain-member'] as const,
  ];
  await db.insert(members).values(people.map(([tenantId, userId]) => ({
    id: `${tenantId}-${userId}-member`, tenantId, userId, email: `${userId}@example.test`, createdAt: at,
  })));
  await db.insert(tenantSecrets).values({
    id: 'akademia-storage', tenantId: 'tenant-akademia', key: 's3.configuration',
    ...created.secretCrypto.encrypt(JSON.stringify(workspaceConnection)), maskedPreview: '••••', updatedAt: at,
  });
}, 60_000);

beforeEach(() => {
  listedInputs = [];
  listing = 'empty';
});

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

const uploadEnvelope = z.object({ ok: z.literal(true), data: imageAssetUploadOutputSchema });

const startUpload = async (tenant: string) => {
  const response = await request('ws-owner', 'POST', API_PATHS.productImageUpload, { tenant, body: upload });
  expect(response.status).toBe(200);
  const { data } = uploadEnvelope.parse(await response.json());
  return { ...data, target: new URL(data.upload.url) };
};

const switchSource = (tenantId: string, body: Record<string, unknown>) =>
  request('org-owner', 'POST', sourcePath('org-1', tenantId), { body: { group: 'storage', ...body } });

const stored = async () => ({
  secrets: await database.db.select().from(organizationSecrets),
  sources: await database.db.select().from(tenantConfigSources),
  audits: await database.db.select().from(organizationAuditEvents),
});

describe('organization storage routes', () => {
  it('requires a session on every storage route', async () => {
    const before = await stored();
    expect((await request(null, 'GET', storagePath('org-1'))).status).toBe(401);
    expect((await request(null, 'POST', probePath('org-1'), { body: organizationConnection })).status).toBe(401);
    expect((await request(null, 'POST', configurePath('org-1'), { body: organizationConnection })).status).toBe(401);
    expect((await request(null, 'POST', sourcePath('org-1', 'tenant-acme'), { body: { group: 'storage', source: 'organization' } })).status).toBe(401);
    expect((await request(null, 'GET', API_PATHS.tenantStorageSource, { tenant: 'acme' })).status).toBe(401);
    expect((await request(null, 'POST', API_PATHS.tenantConfigSourceSet, { tenant: 'acme', body: { group: 'storage', source: 'workspace' } })).status).toBe(401);
    expect(await stored()).toEqual(before);
  });

  it('lets only the organization owner probe and configure, isolates other organizations and validates the body strictly', async () => {
    const before = await stored();
    for (const path of [probePath('org-1'), configurePath('org-1')]) {
      expect((await request('org-admin', 'POST', path, { body: organizationConnection })).status).toBe(403);
      expect((await request('plain-member', 'POST', path, { body: organizationConnection })).status).toBe(404);
      expect((await request('other-owner', 'POST', path, { body: organizationConnection })).status).toBe(404);
      expect((await request('org-owner', 'POST', path, {
        body: organizationConnection, headers: { origin: 'https://foreign.example.test' },
      })).status).toBe(403);
      for (const body of [
        { ...organizationConnection, rootPrefix: '../escape' },
        { ...organizationConnection, rootPrefix: 'shops/../other' },
        { ...organizationConnection, rootPrefix: 'workspaces' },
        { ...organizationConnection, rootPrefix: 'shops/Workspaces' },
        { ...organizationConnection, rootPrefix: 'shops\u0000hidden' },
        { ...organizationConnection, rootPrefix: 'https://objects.example.test/shops' },
        { ...organizationConnection, rootPrefix: 'shops%2f..%2fother' },
        { ...organizationConnection, keyPrefix: 'shops' },
        { ...organizationConnection, endpoint: 'file:///etc/passwd' },
        null,
      ]) {
        const refused = await answer(await request('org-owner', 'POST', path, { body }));
        expect(refused.status).toBe(400);
        expect(JSON.stringify(refused.body)).not.toContain(organizationSecretAccessKey);
      }
    }
    expect((await request('plain-member', 'GET', storagePath('org-1'))).status).toBe(404);
    expect((await request('other-owner', 'GET', storagePath('org-1'))).status).toBe(404);
    expect(await stored()).toEqual(before);
  });

  it('refuses to inherit a storage the organization has not configured and leaves a new workspace without storage', async () => {
    expect(await answer(await request('org-owner', 'GET', storagePath('org-1')))).toEqual({
      status: 200, body: { ok: true, data: { connection: null, updatedAt: null, inheritingWorkspaces: 0 } },
    });
    expect(await answer(await switchSource('tenant-acme', { source: 'organization' })))
      .toMatchObject({ status: 409, body: { ok: false, error: { code: 'conflict', details: { reason: 'organization_storage_unconfigured' } } } });
    expect(await answer(await request('ws-owner', 'POST', API_PATHS.productImageUpload, { tenant: 'acme', body: upload })))
      .toMatchObject({ status: 412, body: { ok: false, error: { code: 'integration_not_configured' } } });
    expect((await stored()).sources).toEqual([]);
  });

  it('stores the organization storage encrypted and answers with its location only', async () => {
    const probed = await answer(await request('org-owner', 'POST', probePath('org-1'), { body: { ...organizationConnection, rootPrefix: '/shops/' } }));
    expect(probed).toEqual({ status: 200, body: { ok: true, data: { diagnostic: { code: 'storage.available', message: 'Storage available' } } } });
    expect((await stored()).secrets).toEqual([]);

    const location = { provider: 'minio', endpoint: 'https://objects.example.test', region: 'eu-central-1', bucket: 'holding-bucket', rootPrefix: 'shops' };
    const configured = await answer(await request('org-owner', 'POST', configurePath('org-1'), { body: { ...organizationConnection, rootPrefix: '/shops/' } }));
    expect(configured).toEqual({
      status: 200,
      body: {
        ok: true,
        data: {
          diagnostic: { code: 'storage.available', message: 'Storage available' },
          status: { connection: location, updatedAt: at, inheritingWorkspaces: 0 },
        },
      },
    });
    for (const reader of ['org-owner', 'org-admin']) {
      const read = await answer(await request(reader, 'GET', storagePath('org-1')));
      expect(read).toEqual({ status: 200, body: { ok: true, data: { connection: location, updatedAt: at, inheritingWorkspaces: 0 } } });
    }
    const { secrets, audits } = await stored();
    expect(secrets).toEqual([expect.objectContaining({ organizationId: 'org-1', key: 's3.configuration', maskedPreview: '••••' })]);
    expect(audits).toEqual([expect.objectContaining({ organizationId: 'org-1', kind: 'storage.configured', actorUserId: 'org-owner' })]);
    const exposed = JSON.stringify([configured.body, secrets, audits]);
    expect(exposed).not.toContain(organizationSecretAccessKey);
    expect(exposed).not.toContain(organizationAccessKeyId);
  });

  it('serves a new workspace from the organization storage under its own folder, with the subfolder in the object key', async () => {
    expect(await answer(await switchSource('tenant-acme', { source: 'organization', subfolder: '/shop-a/' })))
      .toEqual({ status: 200, body: { ok: true, data: { changed: true } } });
    expect(listedInputs).toEqual([]);
    expect(await answer(await switchSource('tenant-acme', { source: 'organization', subfolder: 'shop-a' })))
      .toEqual({ status: 200, body: { ok: true, data: { changed: false } } });

    const started = await startUpload('acme');
    expect(started.target.origin).toBe('https://objects.example.test');
    expect(started.key).toMatch(/^image-asset-candidates\/tenant-acme\/product-image\/[^/]+\.jpg$/);
    expect(started.target.pathname).toBe(`/holding-bucket/shops/shop-a/workspaces/tenant-acme/${started.key}`);
    expect(started.servePath).toBe(`/api/public/assets/product-image/${started.key.split('/').at(-1) ?? ''}`);
    expect(started.target.searchParams.get('X-Amz-Credential')).toContain(organizationAccessKeyId);
    expect(started.upload.url).not.toContain(organizationSecretAccessKey);

    expect(await answer(await request('ws-admin', 'GET', API_PATHS.tenantStorageSource, { tenant: 'acme' }))).toEqual({
      status: 200,
      body: { ok: true, data: { source: 'organization', subfolder: 'shop-a', organization: { slug: 'holding', name: 'Holding' }, configured: true } },
    });
    expect((await request('plain-member', 'GET', API_PATHS.tenantStorageSource, { tenant: 'acme' })).status).toBe(403);
    expect((await request('outsider-owner', 'GET', API_PATHS.tenantStorageSource, { tenant: 'acme' })).status).toBe(403);
  });

  it('signs the same folder for a shop management key', async () => {
    const created = await request('ws-owner', 'POST', API_ROUTES.apiKeysShopManagementCreate.path, {
      tenant: 'acme', body: { name: 'Catalog writer', scopes: ['shop:catalog:write'], expiresAt: '2026-12-25T00:00:00.000Z' },
    });
    expect(created.status).toBe(200);
    const { secret } = z.object({ ok: z.literal(true), data: apiKeysShopManagementCreateOutputSchema }).parse(await created.json()).data;
    const response = await request(null, 'POST', SHOP_ASSETS_ROUTES.productImageUpload.path, {
      tenant: 'acme', body: upload, headers: { 'x-api-key': secret },
    });
    expect(response.status).toBe(200);
    const { data } = uploadEnvelope.parse(await response.json());
    expect(new URL(data.upload.url).pathname).toBe(`/holding-bucket/shops/shop-a/workspaces/tenant-acme/${data.key}`);
  });

  it('keeps two workspaces apart when they share a subfolder or name none', async () => {
    expect((await switchSource('tenant-studio', { source: 'organization', subfolder: 'shop-a' })).status).toBe(200);
    const acme = await startUpload('acme');
    const studio = await startUpload('studio');
    expect(studio.target.pathname).toBe(`/holding-bucket/shops/shop-a/workspaces/tenant-studio/${studio.key}`);
    expect(studio.target.pathname.startsWith('/holding-bucket/shops/shop-a/workspaces/tenant-acme/')).toBe(false);
    expect(acme.target.pathname.startsWith('/holding-bucket/shops/shop-a/workspaces/tenant-studio/')).toBe(false);

    expect((await switchSource('tenant-studio', { source: 'organization', subfolder: null })).status).toBe(200);
    const unnamed = await startUpload('studio');
    expect(unnamed.target.pathname).toBe(`/holding-bucket/shops/workspaces/tenant-studio/${unnamed.key}`);

    for (const subfolder of ['workspaces/tenant-acme', 'shop-a/workspaces/tenant-acme', '../shop-a', 'shop-a/..', 'shop-a\u0000', 'shop-a%2f..', 'a/b/c/d/e']) {
      const before = await stored();
      expect((await switchSource('tenant-studio', { source: 'organization', subfolder })).status).toBe(400);
      expect(await stored()).toEqual(before);
    }
    expect((await switchSource('tenant-studio', { source: 'workspace', subfolder: 'shop-a' })).status).toBe(400);
    expect((await switchSource('tenant-studio', { source: 'organization', tenantId: 'tenant-acme' })).status).toBe(400);
  });

  it('keeps a workspace on its own storage until it inherits, guards its stored files and restores the own storage on the way back', async () => {
    const own = await startUpload('akademia');
    expect(own.target.origin).toBe('https://own.example.test');
    expect(own.target.pathname).toBe(`/akademia-bucket/${own.key}`);
    expect(await answer(await request('ws-owner', 'GET', API_PATHS.tenantStorageSource, { tenant: 'akademia' }))).toEqual({
      status: 200,
      body: { ok: true, data: { source: 'workspace', subfolder: null, organization: { slug: 'holding', name: 'Holding' }, configured: true } },
    });

    listing = 'occupied';
    expect(await answer(await switchSource('tenant-akademia', { source: 'organization', subfolder: 'school' })))
      .toMatchObject({ status: 409, body: { ok: false, error: { code: 'conflict', details: { reason: 'stored_objects_present' } } } });
    expect(listedInputs.map((input) => [input.configuration.bucket, input.configuration.keyPrefix, input.prefix])).toEqual([
      ['akademia-bucket', undefined, 'image-assets/tenant-akademia/'],
    ]);
    listing = 'unreachable';
    expect(await answer(await switchSource('tenant-akademia', { source: 'organization', subfolder: 'school' })))
      .toMatchObject({ status: 409, body: { ok: false, error: { code: 'conflict', details: { reason: 'stored_objects_unverified' } } } });
    expect((await startUpload('akademia')).target.origin).toBe('https://own.example.test');

    expect(await answer(await switchSource('tenant-akademia', { source: 'organization', subfolder: 'school', objectsCopied: true })))
      .toEqual({ status: 200, body: { ok: true, data: { changed: true } } });
    const inherited = await startUpload('akademia');
    expect(inherited.target.pathname).toBe(`/holding-bucket/shops/school/workspaces/tenant-akademia/${inherited.key}`);
    expect(await answer(await request('ws-owner', 'POST', API_PATHS.storageConfigure, { tenant: 'akademia', body: workspaceConnection })))
      .toMatchObject({ status: 409, body: { ok: false, error: { code: 'conflict', details: { reason: 'config_inherited' } } } });

    const restore = (userId: string, tenant: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
      request(userId, 'POST', API_PATHS.tenantConfigSourceSet, { tenant, body: { group: 'storage', ...body }, headers });
    expect((await restore('ws-owner', 'akademia', { source: 'organization' })).status).toBe(400);
    expect((await restore('ws-owner', 'akademia', { source: 'workspace', subfolder: 'school' })).status).toBe(400);
    expect((await restore('ws-admin', 'acme', { source: 'workspace' })).status).toBe(403);
    expect((await restore('org-owner', 'akademia', { source: 'workspace' })).status).toBe(403);
    expect((await restore('outsider-owner', 'akademia', { source: 'workspace' })).status).toBe(403);
    expect((await restore('ws-owner', 'akademia', { source: 'workspace' }, { origin: 'https://foreign.example.test' })).status).toBe(403);
    listing = 'occupied';
    expect(await answer(await restore('ws-owner', 'akademia', { source: 'workspace' })))
      .toMatchObject({ status: 409, body: { ok: false, error: { code: 'conflict', details: { reason: 'stored_objects_present' } } } });
    expect(listedInputs.at(-1)).toMatchObject({
      configuration: { bucket: 'holding-bucket', keyPrefix: 'shops/school/workspaces/tenant-akademia' },
      prefix: 'image-assets/tenant-akademia/',
    });
    expect(await answer(await restore('ws-owner', 'akademia', { source: 'workspace', objectsCopied: true })))
      .toEqual({ status: 200, body: { ok: true, data: { changed: true } } });
    const restored = await startUpload('akademia');
    expect(restored.target.pathname).toBe(`/akademia-bucket/${restored.key}`);
  });

  it('refuses workspaces of another organization and workspaces outside any organization', async () => {
    const before = await stored();
    expect((await switchSource('tenant-solo', { source: 'organization' })).status).toBe(404);
    expect((await switchSource('tenant-outsider', { source: 'organization' })).status).toBe(404);
    const foreign = (userId: string, organizationId: string, tenantId: string) =>
      request(userId, 'POST', sourcePath(organizationId, tenantId), { body: { group: 'storage', source: 'organization' } });
    expect((await foreign('other-owner', 'org-1', 'tenant-acme')).status).toBe(404);
    expect((await foreign('other-owner', 'org-2', 'tenant-acme')).status).toBe(404);
    expect((await foreign('org-admin', 'org-1', 'tenant-studio')).status).toBe(403);
    expect(await answer(await foreign('other-owner', 'org-2', 'tenant-outsider')))
      .toMatchObject({ status: 409, body: { ok: false, error: { code: 'conflict', details: { reason: 'organization_storage_unconfigured' } } } });
    expect(await stored()).toEqual(before);
  });

  it('refuses to move the organization storage under inheriting workspaces without the objects-copied confirmation', async () => {
    const moved = { ...organizationConnection, bucket: 'holding-archive', rootPrefix: 'shops' };
    expect(await answer(await request('org-owner', 'POST', configurePath('org-1'), { body: moved })))
      .toMatchObject({ status: 409, body: { ok: false, error: { code: 'conflict', details: { reason: 'inheriting_workspaces_present' } } } });
    expect((await startUpload('acme')).target.pathname.startsWith('/holding-bucket/shops/shop-a/workspaces/tenant-acme/')).toBe(true);

    expect((await request('org-owner', 'POST', configurePath('org-1'), { body: { ...moved, objectsCopied: true } })).status).toBe(200);
    const acme = await startUpload('acme');
    expect(acme.target.pathname).toBe(`/holding-archive/shops/shop-a/workspaces/tenant-acme/${acme.key}`);
  });
});
