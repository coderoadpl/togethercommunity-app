import { and, asc, eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createContentHash } from '#adapters/crypto/content-hash.js';
import {
  capabilitiesForApiKey,
  PERSONALIZATION_MEMBERSHIP_MESSAGE,
  SALES_LINKS_ONLY_MEMBERSHIP_MESSAGE,
  type ImportContentKind,
  type TenantApiKey,
} from '#core/domain/index.js';
import {
  importM2mContent,
  validateM2mImport,
  type Ctx,
  type M2mImportContentDeps,
  type M2mImportValidationDeps,
} from '#core/server/index.js';

import { changeProposalTransactionLock } from './change-proposal-bounds.js';
import type { Db } from './client.js';
import { createImportContentRepository } from './content-import.js';
import { createImportAuditEventRepository } from './import-audit-events.js';
import { createLockWaitWatch, SESSION_DEFAULTS } from './lock-wait-test-helpers.js';
import {
  createCourseLessonRepository,
  createCourseModuleRepository,
  createCourseRepository,
  createProductRepository,
} from './repositories.js';
import { courseLessons, courseModules, courses, entityVersions, importAuditEvents, products, tenantApiKeys, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const NOW = '1998-08-14T10:00:00.000Z';
const LATER = '1998-08-14T10:05:00.000Z';
const EARLIER = '1998-08-01T10:00:00.000Z';
const DATASET_VERSION = 'together-import/v1';
const KINDS = ['course', 'module', 'lesson', 'product'] as const;
const TABLES = { course: courses, module: courseModules, lesson: courseLessons, product: products };
const GALLERY = [{ url: 'https://images.example.org/studio.jpg', alt: 'Studio' }];
const PERSONALIZATION = { label: 'Engraving', description: '', inputLabel: 'Text', maxLength: 20, condition: null };

type Tenant = { id: string; apiKey: TenantApiKey; ctx: Ctx };

let db: Db;
let databaseUrl: string;
let closeTestDatabase: () => Promise<void>;
let deps: M2mImportContentDeps & M2mImportValidationDeps;
let idSequence = 0;

const { untilBlockedBy, commitWhileBlocking, takeAfterHolderCommits } = createLockWaitWatch(beforeEach);

const tenantFixture = (slug: string): Tenant => {
  const id = `tenant-${slug}`;
  const apiKey: TenantApiKey = {
    id: `key-${slug}`, tenantId: id, name: 'Migration', keyHash: `hash-${slug}`, scopes: ['import:content'],
    createdAt: NOW, expiresAt: '1998-08-20T10:00:00.000Z', revokedAt: null,
  };
  return {
    id,
    apiKey,
    ctx: {
      identity: {
        userId: 'api-key', email: 'api-key@invalid.test', name: 'Migration API', emailVerified: true,
        tenantAccess: 'member', tenantId: id, tenantSlug: slug, tenantName: slug, staffRole: null, memberId: null,
        memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false, image: null,
        memberDisplayName: null,
      },
      capabilities: capabilitiesForApiKey(apiKey),
    },
  };
};

const recordOf = (kind: ImportContentKind, name: string): Record<string, unknown> => {
  if (kind === 'course') return { importKey: kind, name, description: '', imageUrl: null, moduleOrder: [] };
  if (kind === 'module') return { importKey: kind, courseKeys: [], title: name, prefix: null, chapters: [] };
  if (kind === 'lesson') return { importKey: kind, name, isPreview: false, contents: [] };
  return {
    importKey: kind, type: 'course', slug: `product-${name.toLowerCase()}`, title: name, description: '', coverUrl: null,
    priceCents: 0, currency: 'EUR', accessItems: [],
  };
};

const importRecord = async (tenant: Tenant, kind: ImportContentKind, record: unknown, using: M2mImportContentDeps = deps) => {
  const imported = await importM2mContent(tenant.ctx, tenant.apiKey, kind, { datasetVersion: DATASET_VERSION, records: [record] }, using);
  if (!imported.ok) throw new Error(imported.error.message);
  return imported.value.results[0];
};

const runningBeforeCommit = (step: () => Promise<unknown>): M2mImportContentDeps => ({
  ...deps,
  importContent: {
    commit: async (...input) => {
      await step();
      return deps.importContent.commit(...input);
    },
  },
});

const at = (instant: string): M2mImportContentDeps => ({ ...deps, clock: { nowIso: () => instant } });

const createTenant = async (slug: string): Promise<Tenant> => {
  const tenant = tenantFixture(slug);
  await db.insert(tenants).values({ id: tenant.id, slug, name: slug, createdAt: NOW });
  await db.insert(tenantApiKeys).values({ ...tenant.apiKey, scopes: tenant.apiKey.scopes });
  return tenant;
};

const catalogue = async (slug: string): Promise<Tenant> => {
  const tenant = await createTenant(slug);
  for (const kind of KINDS) {
    expect(await importRecord(tenant, kind, recordOf(kind, 'First'))).toEqual({ importKey: kind, action: 'created', id: kind });
  }
  return tenant;
};

const storedName = async (tenant: Tenant, kind: ImportContentKind): Promise<string | undefined> => {
  if (kind === 'course') return (await db.select({ name: courses.name }).from(courses).where(eq(courses.tenantId, tenant.id)))[0]?.name;
  if (kind === 'module') return (await db.select({ name: courseModules.title }).from(courseModules).where(eq(courseModules.tenantId, tenant.id)))[0]?.name;
  if (kind === 'lesson') return (await db.select({ name: courseLessons.name }).from(courseLessons).where(eq(courseLessons.tenantId, tenant.id)))[0]?.name;
  return (await db.select({ name: products.title }).from(products).where(eq(products.tenantId, tenant.id)))[0]?.name;
};

const storedCreatedAt = async (tenant: Tenant, kind: ImportContentKind): Promise<string | undefined> => {
  const [row] = await db.select({ createdAt: TABLES[kind].createdAt }).from(TABLES[kind]).where(eq(TABLES[kind].tenantId, tenant.id));
  return row === undefined ? undefined : new Date(row.createdAt).toISOString();
};

const renameInStudio = async (tenant: Tenant, kind: ImportContentKind, name: string): Promise<void> => {
  if (kind === 'course') await db.update(courses).set({ name }).where(eq(courses.tenantId, tenant.id));
  if (kind === 'module') await db.update(courseModules).set({ title: name }).where(eq(courseModules.tenantId, tenant.id));
  if (kind === 'lesson') await db.update(courseLessons).set({ name }).where(eq(courseLessons.tenantId, tenant.id));
  if (kind === 'product') await db.update(products).set({ title: name }).where(eq(products.tenantId, tenant.id));
};

const deleteTarget = async (tx: Db, tenant: Tenant, kind: ImportContentKind): Promise<void> => {
  await tx.delete(TABLES[kind]).where(eq(TABLES[kind].tenantId, tenant.id));
};

const editProduct = async (tx: Db, tenant: Tenant, changes: Partial<typeof products.$inferInsert>): Promise<void> => {
  await tx.update(products).set(changes).where(and(eq(products.tenantId, tenant.id), eq(products.id, 'product')));
};

const auditCount = async (tenant: Tenant): Promise<number> =>
  (await db.select({ id: importAuditEvents.id }).from(importAuditEvents).where(eq(importAuditEvents.tenantId, tenant.id))).length;

const workspaceRows = async (tenant: Tenant) => ({
  courses: await db.select().from(courses).where(eq(courses.tenantId, tenant.id)),
  modules: await db.select().from(courseModules).where(eq(courseModules.tenantId, tenant.id)),
  lessons: await db.select().from(courseLessons).where(eq(courseLessons.tenantId, tenant.id)),
  products: await db.select().from(products).where(eq(products.tenantId, tenant.id)),
  versions: await db.select().from(entityVersions).where(eq(entityVersions.tenantId, tenant.id)).orderBy(asc(entityVersions.id)),
  events: await db.select().from(importAuditEvents).where(eq(importAuditEvents.tenantId, tenant.id)).orderBy(asc(importAuditEvents.id)),
});

const changedConcurrently = (kind: ImportContentKind) => ({
  importKey: kind, action: 'error', error: { code: 'conflict', message: `Imported ${kind} "${kind}" changed concurrently` },
});

const withClients = async (run: (holder: pg.Client, observer: pg.Client, holderPid: number) => Promise<void>): Promise<void> => {
  const holder = new pg.Client({ connectionString: databaseUrl });
  const observer = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([holder.connect(), observer.connect()]);
  try {
    const { rows: [backend] } = await holder.query<{ pid: number }>('select pg_backend_pid() as pid');
    if (backend === undefined) throw new Error('The holder reported no backend');
    await run(holder, observer, backend.pid);
  } finally {
    await Promise.all([holder.end(), observer.end()]);
  }
};

beforeAll(async () => {
  const testDatabase = await createTestDatabase('together_content_import', baseDatabaseUrl);
  db = testDatabase.db;
  databaseUrl = testDatabase.url;
  closeTestDatabase = testDatabase.close;
  deps = {
    courses: createCourseRepository(db),
    modules: createCourseModuleRepository(db),
    lessons: createCourseLessonRepository(db),
    products: createProductRepository(db),
    importAuditEvents: createImportAuditEventRepository(db),
    tenantDomains: { listByTenant: async () => [] },
    appBaseUrl: 'http://localhost:48730',
    baseDomain: 'localhost',
    singleTenantMode: false,
    importContent: createImportContentRepository(db),
    importUsers: {
      findAuthUserByEmail: async () => null, findMemberById: async () => null, findMemberByEmail: async () => null,
      findGrantById: async () => null, findGrantByPair: async () => null, findProgressById: async () => null,
      findProgressByPair: async () => null,
    },
    redirects: {
      findById: async () => null, findByFromPath: async () => null, listPage: async () => ({ redirects: [], total: 0 }),
    },
    ids: { nextId: () => `generated-${String((idSequence += 1)).padStart(6, '0')}` },
    clock: { nowIso: () => NOW },
    hash: createContentHash(),
  };
}, 120_000);

afterAll(async () => { await closeTestDatabase(); });

describe('a product import against a Studio save between its planning read and its write', () => {
  const studioChanges = { salesChannel: 'sales_links_only' as const, images: GALLERY };

  it('keeps the sales channel and the gallery that the record does not carry', async () => {
    const tenant = await catalogue('omitted-fields');

    const result = await importRecord(tenant, 'product', recordOf('product', 'Second'), runningBeforeCommit(() => editProduct(db, tenant, studioChanges)));

    expect(result).toEqual({ importKey: 'product', action: 'updated', id: 'product' });
    const { products: [stored], versions } = await workspaceRows(tenant);
    expect(stored).toMatchObject({ title: 'Second', ...studioChanges });
    expect(versions.at(-1)?.payload).toMatchObject({ title: 'Second', ...studioChanges });
  });

  it('waits for a Studio save that is still open and keeps what it stored', async () => {
    const tenant = await catalogue('open-studio-save');

    const result = await commitWhileBlocking(
      { db, url: databaseUrl },
      (tx) => editProduct(tx, tenant, studioChanges),
      () => importRecord(tenant, 'product', recordOf('product', 'Second')),
    );

    expect(result).toEqual({ importKey: 'product', action: 'updated', id: 'product' });
    expect((await workspaceRows(tenant)).products[0]).toMatchObject({ title: 'Second', ...studioChanges });
  });

  it.each(SESSION_DEFAULTS)('keeps what that save stored when the sessions default to %s', async (sessionDefault) => {
    const tenant = await catalogue(`default-${sessionDefault.replace(' ', '-')}`);

    const result = await takeAfterHolderCommits({
      databaseUrl,
      sessionDefault,
      hold: (tx) => editProduct(tx, tenant, studioChanges),
      take: (taker) => importRecord(tenant, 'product', recordOf('product', 'Second'), {
        ...deps, importContent: createImportContentRepository(taker),
      }),
    });

    expect(result).toEqual({ importKey: 'product', action: 'updated', id: 'product' });
    expect((await workspaceRows(tenant)).products[0]).toMatchObject({ title: 'Second', ...studioChanges });
  });

  it.each([
    { name: 'a personalization', changes: { personalization: PERSONALIZATION }, message: PERSONALIZATION_MEMBERSHIP_MESSAGE },
    { name: 'the sales-links-only channel', changes: { salesChannel: 'sales_links_only' as const }, message: SALES_LINKS_ONLY_MEMBERSHIP_MESSAGE },
  ])('refuses to turn a product into a membership once it has $name', async ({ name, changes, message }) => {
    const tenant = await catalogue(`membership-${name.replaceAll(' ', '-')}`);
    const eventsBefore = await auditCount(tenant);

    const result = await importRecord(
      tenant, 'product', { ...recordOf('product', 'Second'), type: 'membership' },
      runningBeforeCommit(() => editProduct(db, tenant, changes)),
    );

    expect((await workspaceRows(tenant)).products[0]).toMatchObject({ type: 'course', title: 'First', ...changes });
    expect(result).toMatchObject({ action: 'error', error: { code: 'validation', message } });
    expect(await auditCount(tenant)).toBe(eventsBefore);
  });
});

describe('a course import against an archive between its planning read and its write', () => {
  it('records the archived state of the locked course in its version', async () => {
    const tenant = await catalogue('archived-course');

    const result = await importRecord(tenant, 'course', recordOf('course', 'Second'), runningBeforeCommit(() =>
      db.update(courses).set({ archivedAt: LATER }).where(eq(courses.tenantId, tenant.id))));

    expect(result).toEqual({ importKey: 'course', action: 'updated', id: 'course' });
    const { versions } = await workspaceRows(tenant);
    expect(versions.at(-1)).toMatchObject({ entityKind: 'course', payload: { name: 'Second', archivedAt: LATER } });
  });
});

describe.each(KINDS)('two imports of the same %s key', (kind) => {
  it('does not call a record unchanged after another import stored a different payload', async () => {
    const tenant = await catalogue(`stale-unchanged-${kind}`);

    const result = await importRecord(tenant, kind, recordOf(kind, 'First'), runningBeforeCommit(() => importRecord(tenant, kind, recordOf(kind, 'Second'))));
    const repeated = await importRecord(tenant, kind, recordOf(kind, 'First'));

    expect(result).toEqual(changedConcurrently(kind));
    expect(repeated).toEqual({ importKey: kind, action: 'updated', id: kind });
    expect(await storedName(tenant, kind)).toBe('First');
  });

  it('does not write a payload another import already stored over a later Studio save', async () => {
    const tenant = await catalogue(`stale-updated-${kind}`);

    const result = await importRecord(tenant, kind, recordOf(kind, 'Second'), runningBeforeCommit(async () => {
      await importRecord(tenant, kind, recordOf(kind, 'Second'));
      await renameInStudio(tenant, kind, 'Studio');
    }));

    expect(await storedName(tenant, kind)).toBe('Studio');
    expect(result).toEqual(changedConcurrently(kind));
  });

  it('does not call a record unchanged after its row was deleted', async () => {
    const tenant = await catalogue(`deleted-${kind}`);
    const eventsBefore = await auditCount(tenant);

    const result = await commitWhileBlocking(
      { db, url: databaseUrl },
      (tx) => deleteTarget(tx, tenant, kind),
      () => importRecord(tenant, kind, recordOf(kind, 'First')),
    );

    expect(result).toEqual(changedConcurrently(kind));
    expect(await auditCount(tenant)).toBe(eventsBefore);
  });

  it('fails only the record when both create the key at the same time', async () => {
    const tenant = await createTenant(`both-create-${kind}`);
    await withClients(async (holder, observer, holderPid) => {
      await holder.query('begin');
      await holder.query('lock table import_audit_events in exclusive mode');
      const first = importRecord(tenant, kind, recordOf(kind, 'First'));
      const [firstPid] = await untilBlockedBy(observer, holderPid);
      if (firstPid === undefined) throw new Error('The first import does not wait');
      const second = importRecord(tenant, kind, recordOf(kind, 'Second')).catch((cause: unknown) => ({ thrown: cause }));
      await untilBlockedBy(observer, firstPid);
      await holder.query('commit');

      expect(await first).toEqual({ importKey: kind, action: 'created', id: kind });
      expect(await second).toEqual(changedConcurrently(kind));
    });
    expect(await storedName(tenant, kind)).toBe('First');
  });

  it('lets the import that commits last decide what the next import compares with', async () => {
    const tenant = await catalogue(`commit-order-${kind}`);
    await importRecord(tenant, kind, recordOf(kind, 'Second'), at(LATER));
    await importRecord(tenant, kind, recordOf(kind, 'Third'));

    const repeated = await importRecord(tenant, kind, recordOf(kind, 'Second'));

    expect(await storedName(tenant, kind)).toBe('Second');
    expect(repeated).toEqual({ importKey: kind, action: 'updated', id: kind });
  });

  it('keeps the creation time the other import stored when the record omits it', async () => {
    const tenant = await catalogue(`omitted-created-at-${kind}`);

    const result = await commitWhileBlocking(
      { db, url: databaseUrl },
      (tx) => importRecord(tenant, kind, { ...recordOf(kind, 'Second'), createdAt: EARLIER }, {
        ...deps, importContent: createImportContentRepository(tx),
      }),
      () => importRecord(tenant, kind, recordOf(kind, 'Third')),
    );

    expect(result).toEqual({ importKey: kind, action: 'updated', id: kind });
    expect(await storedName(tenant, kind)).toBe('Third');
    expect(await storedCreatedAt(tenant, kind)).toBe(EARLIER);
  });

  it('is decided from the rows of its own workspace only', async () => {
    const tenant = await catalogue(`own-${kind}`);
    const neighbour = await catalogue(`neighbour-${kind}`);
    await importRecord(neighbour, kind, recordOf(kind, 'Neighbour'), at(LATER));
    const newcomer = await createTenant(`newcomer-${kind}`);
    const neighbourBefore = await workspaceRows(neighbour);

    await withClients(async (holder, observer, holderPid) => {
      await holder.query('begin');
      await holder.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [changeProposalTransactionLock(neighbour.id)]);
      for (const table of ['courses', 'course_modules', 'course_lessons', 'products']) {
        await holder.query(`select id from ${table} where tenant_id = $1 for update`, [neighbour.id]);
      }
      const imports = (async () => [
        await importRecord(newcomer, kind, recordOf(kind, 'First')),
        await importRecord(tenant, kind, recordOf(kind, 'First')),
        await importRecord(tenant, kind, recordOf(kind, 'Second')),
      ])();
      const waited = untilBlockedBy(observer, holderPid).then(() => 'waited for the other workspace', () => 'never waited');
      expect(await Promise.race([imports, waited])).toEqual([
        { importKey: kind, action: 'created', id: kind },
        { importKey: kind, action: 'unchanged', id: kind },
        { importKey: kind, action: 'updated', id: kind },
      ]);
      await holder.query('rollback');
    });
    expect(await workspaceRows(neighbour)).toEqual(neighbourBefore);
  });
});

describe('locks of a content import', () => {
  it('waits for an open approval before it locks a course that the approval still needs', async () => {
    const tenant = await catalogue('approval-first');
    await withClients(async (holder, observer, holderPid) => {
      await holder.query('begin');
      await holder.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [changeProposalTransactionLock(tenant.id)]);
      await holder.query('select id from products where tenant_id = $1 and id = $2 for no key update', [tenant.id, 'product']);
      const importing = importRecord(tenant, 'product', {
        ...recordOf('product', 'Second'), accessItems: [{ level: 'course', courseKey: 'course' }],
      }).catch((cause: unknown) => ({ thrown: cause }));
      await untilBlockedBy(observer, holderPid);
      await holder.query('select id from courses where tenant_id = $1 and id = $2 for update', [tenant.id, 'course']);
      await holder.query('commit');

      expect(await importing).toEqual({ importKey: 'product', action: 'updated', id: 'product' });
    });
  });

  it('writes nothing and waits for nothing in a dry run', async () => {
    const tenant = await catalogue('dry-run');
    const before = await workspaceRows(tenant);
    await withClients(async (holder, observer, holderPid) => {
      await holder.query('begin');
      await holder.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [changeProposalTransactionLock(tenant.id)]);
      for (const table of ['courses', 'course_modules', 'course_lessons', 'products']) {
        await holder.query(`select id from ${table} where tenant_id = $1 for update`, [tenant.id]);
      }
      const validating = validateM2mImport(
        { ...tenant.ctx, capabilities: ['import:validate', 'import:content-write'] },
        {
          datasetVersion: DATASET_VERSION,
          records: [
            ...KINDS.map((kind) => ({ kind, ...recordOf(kind, kind === 'course' ? 'First' : 'Second') })),
            { kind: 'lesson', ...recordOf('lesson', 'New'), importKey: 'lesson-new' },
          ],
        },
        deps,
      );
      const waited = untilBlockedBy(observer, holderPid).then(() => 'waited', () => 'never waited');
      expect(await Promise.race([validating, waited])).toMatchObject({
        ok: true,
        value: {
          valid: true,
          plan: { create: { lesson: 1 }, update: { module: 1, lesson: 1, product: 1 }, unchanged: { course: 1 } },
        },
      });
      await holder.query('rollback');
    });
    expect(await workspaceRows(tenant)).toEqual(before);
  });
});
