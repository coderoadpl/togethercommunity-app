import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

import type { ImportRedirectMutation } from '#core/server/index.js';

import type { Db } from './client.js';
import { createTenantRedirectRepository } from './redirects.js';
import { createTestDatabase } from './test-database-name.js';
import { importAuditEvents, tenantApiKeys, tenantRedirects, tenants } from './schema.js';

const baseDatabaseUrl =
  process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const NOW = '1998-08-14T10:00:00.000Z';
const TENANT_ID = 'tenant-redirects';
const OTHER_TENANT_ID = 'tenant-redirects-other';

let db: Db;
let closeTestDatabase: () => Promise<void>;

beforeAll(async () => {
  const testDatabase = await createTestDatabase('together_redirects_test', baseDatabaseUrl);
  db = testDatabase.db;
  closeTestDatabase = testDatabase.close;
  const workspaces = [
    { id: TENANT_ID, slug: 'redirects' },
    { id: OTHER_TENANT_ID, slug: 'redirects-other' },
  ];
  for (const workspace of workspaces) {
    await db.insert(tenants).values({
      id: workspace.id,
      slug: workspace.slug,
      name: 'Redirects',
      createdAt: NOW,
    });
    await db.insert(tenantApiKeys).values({
      id: `import-key-${workspace.slug}`,
      tenantId: workspace.id,
      name: 'Import',
      keyHash: `redirects-key-hash-${workspace.slug}`,
      scopes: ['import:content'],
      createdAt: NOW,
      expiresAt: '1998-08-20T10:00:00.000Z',
    });
  }
}, 60_000);

afterAll(async () => {
  await closeTestDatabase();
});

const mutation = (
  overrides: Partial<ImportRedirectMutation['resource']> = {},
  action: ImportRedirectMutation['action'] = 'created',
  tenantId = TENANT_ID,
): ImportRedirectMutation => ({
  action,
  resource: {
    id: 'redirect-course',
    tenantId,
    fromPath: '/course/javascript',
    targetKind: 'course',
    targetId: 'course-js',
    targetPath: '/my/courses/course-js',
    targetAnchor: null,
    permanent: true,
    locked: false,
    hitCount: 0,
    lastHitAt: null,
    origin: 'import',
    createdBy: null,
    createdAt: NOW,
    ...overrides,
  },
  event: {
    id: `audit-${overrides.id ?? 'redirect-course'}-${action}-${tenantId}`,
    tenantId,
    apiKeyId: tenantId === TENANT_ID ? 'import-key-redirects' : 'import-key-redirects-other',
    kind: 'redirect',
    importKey: overrides.id ?? 'redirect-course',
    resourceId: overrides.id ?? 'redirect-course',
    action,
    payloadHash: 'a'.repeat(64),
    at: NOW,
  },
});

describe('tenant redirect repository', () => {
  it('commits a redirect, reads it back by path, and updates it in place', async () => {
    const repository = createTenantRedirectRepository(db);

    expect(await repository.commit(TENANT_ID, mutation())).toBe('saved');
    expect(await repository.findByFromPath(TENANT_ID, '/course/javascript')).toMatchObject({
      id: 'redirect-course',
      targetPath: '/my/courses/course-js',
      permanent: true,
    });
    expect(await repository.commit(TENANT_ID, mutation({ permanent: false }, 'updated'))).toBe('saved');
    expect(await repository.findById(TENANT_ID, 'redirect-course')).toMatchObject({ permanent: false });
  });

  it('rejects a foreign audit API key and rolls back the redirect and audit', async () => {
    const repository = createTenantRedirectRepository(db);
    const attempted = mutation({ id: 'redirect-foreign-key', fromPath: '/foreign-key' });
    attempted.event.apiKeyId = 'import-key-redirects-other';

    await expect(repository.commit(TENANT_ID, attempted))
      .rejects.toThrow('Import audit API key does not belong to tenant');
    expect(await repository.findById(TENANT_ID, attempted.resource.id)).toBeNull();
    expect(await db.select().from(importAuditEvents).where(eq(importAuditEvents.id, attempted.event.id)))
      .toEqual([]);
  });

  it('refuses a second redirect for the same path but allows it for another tenant', async () => {
    const repository = createTenantRedirectRepository(db);

    expect(await repository.commit(TENANT_ID, mutation({ id: 'redirect-duplicate' }))).toBe('path_taken');
    expect(await repository.commit(
      OTHER_TENANT_ID,
      mutation({ id: 'redirect-other-tenant' }, 'created', OTHER_TENANT_ID),
    )).toBe('saved');
    expect(await repository.findById(TENANT_ID, 'redirect-other-tenant')).toBeNull();
    expect(await repository.listPage(TENANT_ID, { limit: 50, offset: 0 })).toMatchObject({ total: 1 });
  });

  it('creates a manual redirect, refuses a taken path, and deletes it', async () => {
    const repository = createTenantRedirectRepository(db);
    const manual = {
      ...mutation({ id: 'redirect-manual', fromPath: '/offer' }).resource,
      origin: 'manual' as const,
      createdBy: 'user-owner',
    };

    expect(await repository.create(TENANT_ID, manual)).toBe('saved');
    expect(await repository.create(TENANT_ID, { ...manual, id: 'redirect-manual-twin' }))
      .toBe('path_taken');
    expect(await repository.findById(TENANT_ID, 'redirect-manual'))
      .toMatchObject({ origin: 'manual', createdBy: 'user-owner' });
    expect(await repository.deleteById(OTHER_TENANT_ID, 'redirect-manual')).toBe(false);
    expect(await repository.deleteById(TENANT_ID, 'redirect-manual')).toBe(true);
    expect(await repository.findById(TENANT_ID, 'redirect-manual')).toBeNull();

    const locked = { ...manual, id: 'redirect-locked', fromPath: '/locked', locked: true };
    expect(await repository.create(TENANT_ID, locked)).toBe('saved');
    expect(await repository.deleteById(TENANT_ID, locked.id)).toBe(false);
    expect(await repository.findById(TENANT_ID, locked.id)).toMatchObject({ locked: true });
    await db.delete(tenantRedirects).where(eq(tenantRedirects.id, locked.id));
  });

  it('pages and searches over both paths, ordered by source path', async () => {
    const repository = createTenantRedirectRepository(db);
    for (const [index, fromPath] of ['/a-one', '/a-two', '/b-three'].entries()) {
      expect(await repository.create(TENANT_ID, {
        ...mutation({ id: `redirect-page-${String(index)}`, fromPath }).resource,
        targetPath: index === 2 ? '/my/needle' : '/my',
      })).toBe('saved');
    }

    const firstPage = await repository.listPage(TENANT_ID, { limit: 2, offset: 0 });
    expect(firstPage.redirects.map((entry) => entry.fromPath)).toEqual(['/a-one', '/a-two']);
    expect(firstPage.total).toBe(4);

    const secondPage = await repository.listPage(TENANT_ID, { limit: 2, offset: 2 });
    expect(secondPage.redirects.map((entry) => entry.fromPath)).toEqual(['/b-three', '/course/javascript']);

    expect(await repository.listPage(TENANT_ID, { limit: 50, offset: 0, search: 'needle' }))
      .toMatchObject({ total: 1, redirects: [{ fromPath: '/b-three' }] });
    expect(await repository.listPage(TENANT_ID, { limit: 50, offset: 0, search: 'a-t' }))
      .toMatchObject({ total: 1, redirects: [{ fromPath: '/a-two' }] });
    expect(await repository.listPage(TENANT_ID, { limit: 50, offset: 0, search: '%' }))
      .toMatchObject({ total: 0 });
    expect(await repository.listPage(TENANT_ID, { limit: 0, offset: 0 }))
      .toEqual({ total: 4, redirects: [] });
  });

  it('uses safe defaults for rows written without the new fields', async () => {
    const repository = createTenantRedirectRepository(db);
    await db.insert(tenantRedirects).values({
      id: 'redirect-defaults',
      tenantId: TENANT_ID,
      fromPath: '/printed/defaults',
      targetKind: 'path',
      targetId: null,
      targetPath: '/my',
      permanent: false,
      origin: 'manual',
      createdBy: 'user-owner',
      createdAt: NOW,
    });

    expect(await repository.findById(TENANT_ID, 'redirect-defaults')).toMatchObject({
      targetAnchor: null,
      locked: false,
      hitCount: 0,
      lastHitAt: null,
    });
  });

  it('increments the hit counter atomically under concurrent requests', async () => {
    const repository = createTenantRedirectRepository(db);
    const redirectId = 'redirect-concurrent-hits';
    expect(await repository.create(TENANT_ID, mutation({
      id: redirectId,
      fromPath: '/printed/concurrent',
    }).resource)).toBe('saved');

    await Promise.all([
      repository.incrementHit(TENANT_ID, redirectId),
      repository.incrementHit(TENANT_ID, redirectId),
    ]);

    expect(await repository.findById(TENANT_ID, redirectId)).toMatchObject({
      hitCount: 2,
      lastHitAt: expect.any(String),
    });
  });

  it('scopes updates and hit increments to the owning tenant', async () => {
    const repository = createTenantRedirectRepository(db);
    const redirect = mutation({
      id: 'redirect-tenant-boundary',
      fromPath: '/printed/tenant-boundary',
    }).resource;
    expect(await repository.create(TENANT_ID, redirect)).toBe('saved');

    expect(await repository.update(OTHER_TENANT_ID, {
      ...redirect,
      targetPath: '/my/changed',
    })).toBeNull();
    await repository.incrementHit(OTHER_TENANT_ID, redirect.id);

    expect(await repository.findById(TENANT_ID, redirect.id)).toMatchObject({
      targetPath: redirect.targetPath,
      hitCount: 0,
      lastHitAt: null,
    });
  });

  it('reads a directly written target path as a path and skips one that is not a local path', async () => {
    const repository = createTenantRedirectRepository(db);
    const readBack = async (targetPath: string) => {
      await db.insert(tenantRedirects).values({
        ...mutation({ id: 'redirect-direct', fromPath: '/direct' }).resource,
        targetPath,
      });
      const redirect = await repository.findByFromPath(TENANT_ID, '/direct');
      await db.delete(tenantRedirects).where(eq(tenantRedirects.id, 'redirect-direct'));
      return redirect?.targetPath ?? null;
    };

    expect(await readBack('/a\r\nb c')).toBe('/a%0D%0Ab%20c');
    expect(await readBack('/\n/other.example')).toBe('/%0A/other.example');
    expect(await readBack('/a?x=1#y')).toBe('/a%3Fx=1%23y');
    for (const notLocal of ['', 'relative', '//other.example/x', 'https://example.org/x']) {
      expect(await readBack(notLocal)).toBeNull();
    }
  });

  it('lists the other redirects when a directly written row cannot be shown', async () => {
    const repository = createTenantRedirectRepository(db);
    const search = '/unlistable';
    expect(await repository.create(TENANT_ID, mutation({ id: 'redirect-listable', fromPath: `${search}/a` }).resource))
      .toBe('saved');

    for (const unusable of [
      { targetPath: '' },
      { targetPath: 'relative' },
      { targetPath: '//other.example/x' },
      { targetPath: 'https://example.org/x' },
      { targetPath: `/${' '.repeat(700)}` },
      { targetAnchor: 'Not An Anchor' },
      { fromPath: `${search}/b c` },
    ]) {
      await db.insert(tenantRedirects).values({
        ...mutation({ id: 'redirect-unlistable', fromPath: `${search}/b` }).resource,
        ...unusable,
      });
      const page = await repository.listPage(TENANT_ID, { limit: 50, offset: 0, search });
      await db.delete(tenantRedirects).where(eq(tenantRedirects.id, 'redirect-unlistable'));
      expect(page.redirects.map((entry) => entry.id)).toEqual(['redirect-listable']);
      expect(page.total).toBe(2);
    }
    await db.delete(tenantRedirects).where(eq(tenantRedirects.id, 'redirect-listable'));
  });

  it('finds a directly written target path by the form the list shows', async () => {
    const repository = createTenantRedirectRepository(db);
    const everyEncodedCharacter = Array.from({ length: 0x10000 }, (_, code) => String.fromCharCode(code))
      .filter((character) => /[\s?#]/u.test(character));
    const findIds = async (search: string) =>
      (await repository.listPage(TENANT_ID, { limit: 50, offset: 0, search })).redirects.map((entry) => entry.id);

    for (const targetPath of [
      '/direct-target/a b%20c',
      `/direct-target/${everyEncodedCharacter.join('-')}`,
    ]) {
      await db.insert(tenantRedirects).values({
        ...mutation({ id: 'redirect-shown', fromPath: '/shown' }).resource,
        targetPath,
      });
      const shown = (await repository.findById(TENANT_ID, 'redirect-shown'))?.targetPath ?? '';
      expect(shown).not.toBe(targetPath);
      expect(await findIds(shown)).toEqual(['redirect-shown']);
      expect(await findIds(targetPath)).toEqual(['redirect-shown']);
      expect(await findIds(shown.replaceAll('%20', '_20'))).toEqual([]);
      await db.delete(tenantRedirects).where(eq(tenantRedirects.id, 'redirect-shown'));
    }
  });

  it('refuses to let an import update a manual row', async () => {
    const repository = createTenantRedirectRepository(db);
    const manual = {
      ...mutation({ id: 'redirect-owned', fromPath: '/promocja' }).resource,
      origin: 'manual' as const,
      createdBy: 'user-owner',
    };

    expect(await repository.create(TENANT_ID, manual)).toBe('saved');
    expect(await repository.commit(
      TENANT_ID,
      mutation({ id: 'redirect-owned', fromPath: '/promocja', targetPath: '/my/needle' }, 'updated'),
    )).toBe('conflict');
    expect(await repository.findById(TENANT_ID, 'redirect-owned'))
      .toMatchObject({ origin: 'manual', targetPath: '/my/courses/course-js', createdBy: 'user-owner' });
  });

  it('refuses to let an import update a locked imported row', async () => {
    const repository = createTenantRedirectRepository(db);
    const redirectId = 'redirect-import-locked';

    expect(await repository.commit(TENANT_ID, mutation({
      id: redirectId,
      fromPath: '/printed/locked',
      locked: true,
    }))).toBe('saved');
    expect(await repository.commit(TENANT_ID, mutation({
      id: redirectId,
      fromPath: '/printed/locked',
      targetPath: '/my/changed',
      locked: false,
    }, 'updated'))).toBe('conflict');
    expect(await repository.findById(TENANT_ID, redirectId)).toMatchObject({
      targetPath: '/my/courses/course-js',
      locked: true,
    });
  });
});
