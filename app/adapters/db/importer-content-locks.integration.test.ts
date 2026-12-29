import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { ImportAuthGateway } from '#adapters/auth/import-credential.js';

import { changeProposalTransactionLock } from './change-proposal-bounds.js';
import type { Db } from './client.js';
import { runImport, type KindReport, type TenantBundle } from './importer.js';
import { createLockWaitWatch, SESSION_DEFAULTS } from './lock-wait-test-helpers.js';
import * as schema from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const { courseLessons, courseModules, courses, tenants } = schema;

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-11-01T00:00:00.000Z';
const ACME = 'import-locks-acme';
const STUDIO = 'import-locks-studio';
const KINDS = ['courses', 'modules', 'lessons'] as const;
type Kind = (typeof KINDS)[number];

type TenantImportResult = Awaited<ReturnType<typeof runImport>>['tenants'][number];

let database: Awaited<ReturnType<typeof createTestDatabase>>;
const { untilBlockedBy, takeAfterHolderCommits } = createLockWaitWatch(beforeEach);

const unused = (): never => { throw new Error('A bundle without users needs no accounts'); };
const gateway: ImportAuthGateway = { ensureImportedUser: unused, inspectImportedUser: unused };

const tableOf = { courses, modules: courseModules, lessons: courseLessons } as const;

interface Texts { name: string; detail: string }
type Entries = Record<string, Texts>;

const paragraph = (html: string) => [{ type: 'html' as const, html }];

const bundleOf = (entries: Partial<Record<Kind, Entries>>): TenantBundle => ({
  users: [], products: [], members: [], grants: [], progress: [],
  courses: Object.entries(entries.courses ?? {}).map(([legacyId, { name, detail }]) =>
    ({ legacyId, name, description: detail, imageUrl: null, moduleOrder: [] })),
  modules: Object.entries(entries.modules ?? {}).map(([legacyId, { name, detail }]) =>
    ({ legacyId, courseLegacyIds: [], title: name, prefix: detail, name, chapters: [] })),
  lessons: Object.entries(entries.lessons ?? {}).map(([legacyId, { name, detail }]) =>
    ({ legacyId, name, contents: paragraph(detail) })),
});

const insertRow = async (db: Db, kind: Kind, tenantId: string, id: string, { name, detail }: Texts, legacyId: string | null): Promise<void> => {
  const row = { id, tenantId, legacyId, createdAt: now };
  if (kind === 'courses') await db.insert(courses).values({ ...row, name, description: detail, moduleOrder: [] });
  if (kind === 'modules') await db.insert(courseModules).values({ ...row, title: name, prefix: detail, courseIds: [], chapters: [] });
  if (kind === 'lessons') await db.insert(courseLessons).values({ ...row, name, contents: paragraph(detail) });
};

const seedRow = (kind: Kind, tenantId: string, id: string, texts: Texts, legacyId = id): Promise<void> =>
  insertRow(database.db, kind, tenantId, id, texts, legacyId);

const editDetail = async (tx: Db, kind: Kind, id: string, detail: string): Promise<void> => {
  if (kind === 'courses') await tx.update(courses).set({ description: detail }).where(eq(courses.id, id));
  if (kind === 'modules') await tx.update(courseModules).set({ prefix: detail }).where(eq(courseModules.id, id));
  if (kind === 'lessons') await tx.update(courseLessons).set({ contents: paragraph(detail) }).where(eq(courseLessons.id, id));
};

const setLegacyId = async (tx: Db, kind: Kind, id: string, legacyId: string | null): Promise<void> => {
  const table = tableOf[kind];
  await tx.update(table).set({ legacyId }).where(and(eq(table.tenantId, ACME), eq(table.id, id)));
};

const legacyIdsOf = async (kind: Kind, tenantId: string): Promise<Record<string, string | null>> => {
  const table = tableOf[kind];
  const rows = await database.db.select({ id: table.id, legacyId: table.legacyId }).from(table).where(eq(table.tenantId, tenantId));
  return Object.fromEntries(rows.map((row) => [row.id, row.legacyId]));
};

const holdRow = async (tx: Db, kind: Kind, id: string, tenantId = ACME): Promise<void> => {
  const table = tableOf[kind];
  await tx.select({ id: table.id }).from(table).where(and(eq(table.tenantId, tenantId), eq(table.id, id))).for('update');
};

const textsOf = async (kind: Kind, tenantId: string): Promise<Entries> => {
  const table = tableOf[kind];
  const rows = await database.db.select().from(table).where(eq(table.tenantId, tenantId));
  return Object.fromEntries(rows.map((row) => {
    if ('description' in row) return [row.id, { name: row.name, detail: row.description }];
    if ('title' in row) return [row.id, { name: row.title, detail: row.prefix ?? '' }];
    const [block] = row.contents;
    return [row.id, { name: row.name, detail: block?.type === 'html' ? block.html : '' }];
  }));
};

const importIntoAcme = async (db: Db, bundle: TenantBundle, apply = true): Promise<TenantImportResult & { verified: boolean | undefined }> => {
  const { tenants: [result], verification } = await runImport(db, gateway, [
    { tenant: { bundleSlug: 'acme', tenantId: ACME, tenantSlug: 'acme', tenantName: 'Acme', created: false }, bundle },
  ], { apply, nowIso: () => now, emailHmac: { compute: (_tenantId, email) => email } });
  if (result === undefined) throw new Error('The import reported no workspace');
  return { ...result, verified: verification?.pass };
};

const reportOf = (result: TenantImportResult, kind: Kind): KindReport => {
  const report = result.kinds.find((entry) => entry.kind === kind);
  if (report === undefined) throw new Error(`No report for ${kind}`);
  return report;
};

const DETAIL_FIELD = { courses: 'description', modules: 'prefix', lessons: 'contents' } as const;
const STORED: Texts = { name: 'Stored', detail: 'stored detail' };
const BUNDLED: Texts = { name: 'Bundled', detail: 'stored detail' };

const withObserver = async <T>(work: (observer: pg.Client) => Promise<T>): Promise<T> => {
  const observer = new pg.Client({ connectionString: database.url });
  await observer.connect();
  try {
    return await work(observer);
  } finally {
    await observer.end();
  }
};

const backendOf = async (tx: Db): Promise<number> => {
  const [backend] = await tx.select({ pid: sql<number>`pid` }).from(sql`(select pg_backend_pid() as pid) as backend`);
  if (backend === undefined) throw new Error('Missing backend pid');
  return backend.pid;
};

const proposalLockOf = (tenantId: string) => sql`hashtextextended(${changeProposalTransactionLock(tenantId)}, 0)`;

beforeAll(async () => {
  database = await createTestDatabase('together_import_locks', baseDatabaseUrl);
  await database.db.insert(tenants).values([
    { id: ACME, slug: 'acme', name: 'Acme', createdAt: now },
    { id: STUDIO, slug: 'studio', name: 'Studio', createdAt: now },
  ]);
}, 60_000);
afterAll(async () => { await database?.close(); });
beforeEach(async () => {
  await database.db.delete(courses);
  await database.db.delete(courseModules);
  await database.db.delete(courseLessons);
});

describe.each(KINDS)('bundle import of existing %s', (kind) => {
  describe.each(SESSION_DEFAULTS)('with sessions that default to %s', (sessionDefault) => {
    it('decides on the row an edit committed while the import waited', async () => {
      await seedRow(kind, ACME, 'row-a', STORED);
      const result = await takeAfterHolderCommits({
        databaseUrl: database.url,
        sessionDefault,
        hold: (tx) => editDetail(tx, kind, 'row-a', 'edited detail'),
        take: (db) => importIntoAcme(db, bundleOf({ [kind]: { 'row-a': BUNDLED } })),
      });
      const changes = reportOf(result, kind).samples[0]?.changes ?? [];
      expect(changes).toHaveLength(2);
      expect(changes[1]).toMatchObject({ field: DETAIL_FIELD[kind], before: expect.stringContaining('edited detail') });
      expect(await textsOf(kind, ACME)).toEqual({ 'row-a': BUNDLED });
    });

    it('does not skip a row that matched the bundle only before the edit', async () => {
      await seedRow(kind, ACME, 'row-a', STORED);
      const result = await takeAfterHolderCommits({
        databaseUrl: database.url,
        sessionDefault,
        hold: (tx) => editDetail(tx, kind, 'row-a', 'edited detail'),
        take: (db) => importIntoAcme(db, bundleOf({ [kind]: { 'row-a': STORED } })),
      });
      expect(reportOf(result, kind)).toMatchObject({ create: 0, update: 1, skip: 0 });
      expect(await textsOf(kind, ACME)).toEqual({ 'row-a': STORED });
    });

    it('creates the row again under its id when it was deleted while the import waited', async () => {
      await seedRow(kind, ACME, 'row-a', STORED, 'legacy-a');
      const result = await takeAfterHolderCommits({
        databaseUrl: database.url,
        sessionDefault,
        hold: (tx) => tx.delete(tableOf[kind]).where(eq(tableOf[kind].id, 'row-a')),
        take: (db) => importIntoAcme(db, bundleOf({ [kind]: { 'legacy-a': BUNDLED } })),
      });
      expect(reportOf(result, kind)).toMatchObject({ create: 1, update: 0, skip: 0 });
      expect(await textsOf(kind, ACME)).toEqual({ 'row-a': BUNDLED });
      expect(result.verified).toBe(true);
    });

    it.each([['cleared', null], ['changed', 'legacy-z']])('updates the row whose legacy id was %s while the import waited', async (_change, legacyId) => {
      const theirs: Texts = { name: 'Theirs', detail: 'their detail' };
      await seedRow(kind, STUDIO, 'row-a', theirs, 'legacy-a');
      await seedRow(kind, ACME, 'row-a', STORED, 'legacy-a');
      const result = await takeAfterHolderCommits({
        databaseUrl: database.url,
        sessionDefault,
        hold: (tx) => setLegacyId(tx, kind, 'row-a', legacyId),
        take: (db) => importIntoAcme(db, bundleOf({ [kind]: { 'legacy-a': BUNDLED } })),
      });
      expect(reportOf(result, kind)).toMatchObject({
        create: 0, update: 1, skip: 0, anomalies: [],
        samples: [{ key: 'legacy-a', changes: [{ before: '"Stored"', after: '"Bundled"' }] }],
      });
      expect(result.verified).toBe(false);
      expect(await textsOf(kind, ACME)).toEqual({ 'row-a': BUNDLED });
      expect(await legacyIdsOf(kind, ACME)).toEqual({ 'row-a': legacyId });
      expect(await textsOf(kind, STUDIO)).toEqual({ 'row-a': theirs });
    });
  });

  it('writes each entry to its planned row when two rows swapped their legacy ids while the import waited', async () => {
    await seedRow(kind, ACME, 'row-a', STORED, 'legacy-a');
    await seedRow(kind, ACME, 'row-b', STORED, 'legacy-b');
    const forA: Texts = { name: 'For A', detail: 'detail a' };
    const forB: Texts = { name: 'For B', detail: 'detail b' };
    const result = await takeAfterHolderCommits({
      databaseUrl: database.url,
      sessionDefault: 'read committed',
      hold: async (tx) => {
        await setLegacyId(tx, kind, 'row-a', null);
        await setLegacyId(tx, kind, 'row-b', 'legacy-a');
        await setLegacyId(tx, kind, 'row-a', 'legacy-b');
      },
      take: (db) => importIntoAcme(db, bundleOf({ [kind]: { 'legacy-a': forA, 'legacy-b': forB } })),
    });
    expect(reportOf(result, kind)).toMatchObject({ create: 0, update: 2, skip: 0 });
    expect(await textsOf(kind, ACME)).toEqual({ 'row-a': forA, 'row-b': forB });
  });

  const importWhileRowAppears = (legacyId: string | null) => takeAfterHolderCommits({
    databaseUrl: database.url,
    sessionDefault: 'read committed',
    hold: async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${proposalLockOf(ACME)})`);
      await insertRow(tx, kind, ACME, 'legacy-a', STORED, legacyId);
    },
    take: (db) => importIntoAcme(db, bundleOf({ [kind]: { 'legacy-a': BUNDLED } })),
  });

  it('updates a row that appeared after planning under the planned id and the same legacy id', async () => {
    expect(reportOf(await importWhileRowAppears('legacy-a'), kind)).toMatchObject({ create: 0, update: 1, skip: 0 });
    expect(await textsOf(kind, ACME)).toEqual({ 'legacy-a': BUNDLED });
  });

  it('fails instead of overwriting a row that appeared after planning under the planned id without the legacy id', async () => {
    await expect(importWhileRowAppears(null)).rejects.toMatchObject({ cause: { code: '23505' } });
    expect(await textsOf(kind, ACME)).toEqual({ 'legacy-a': STORED });
  });

  it('locks the rows in id order, whatever the order of the bundle', async () => {
    await seedRow(kind, ACME, 'row-b', STORED);
    await seedRow(kind, ACME, 'row-a', STORED);
    // Without index scans the rows arrive in insertion order, so only the query's own ordering can put row-a first.
    const importers = new pg.Pool({ connectionString: database.url, options: '-c enable_indexscan=off -c enable_bitmapscan=off' });
    try {
      await withObserver(async (observer) => {
        const { importing } = await database.db.transaction(async (tx) => {
          await holdRow(tx, kind, 'row-a');
          const started = importIntoAcme(drizzle(importers, { schema }), bundleOf({ [kind]: { 'row-b': BUNDLED, 'row-a': BUNDLED } }));
          await untilBlockedBy(observer, await backendOf(tx));
          const table = tableOf[kind];
          await expect(tx.select({ id: table.id }).from(table).where(eq(table.id, 'row-b')).for('update', { noWait: true }))
            .resolves.toHaveLength(1);
          return { importing: started };
        });
        expect(reportOf(await importing, kind).update).toBe(2);
      });
    } finally {
      await importers.end();
    }
  });

  it('keeps proposal approvals out while it waits for a row', async () => {
    await seedRow(kind, ACME, 'row-a', STORED);
    await withObserver(async (observer) => {
      const { importing, approvalLocks } = await database.db.transaction(async (tx) => {
        await holdRow(tx, kind, 'row-a');
        const started = importIntoAcme(database.db, bundleOf({ [kind]: { 'row-a': BUNDLED } }));
        await untilBlockedBy(observer, await backendOf(tx));
        const [approval] = await database.db.select({ taken: sql<boolean>`taken` })
          .from(sql`(select pg_try_advisory_xact_lock(${proposalLockOf(ACME)}) as taken) as approval`);
        return { importing: started, approvalLocks: approval?.taken };
      });
      expect(approvalLocks).toBe(false);
      expect(reportOf(await importing, kind).update).toBe(1);
    });
  });

  it('neither waits for, reads nor changes the row another workspace keeps under the same id and legacy id', async () => {
    const theirs: Texts = { name: 'Theirs', detail: 'their detail' };
    await seedRow(kind, STUDIO, 'row-a', theirs);
    await seedRow(kind, ACME, 'row-a', STORED);
    const result = await withObserver((observer) => database.db.transaction(async (tx) => {
      await holdRow(tx, kind, 'row-a', STUDIO);
      const holder = await backendOf(tx);
      return Promise.race([
        importIntoAcme(database.db, bundleOf({ [kind]: { 'row-a': BUNDLED } })),
        untilBlockedBy(observer, holder).then(() => { throw new Error('The import waits for the other workspace'); }),
      ]);
    }));
    const report = reportOf(result, kind);
    expect(report).toMatchObject({ create: 0, update: 1, skip: 0 });
    expect(JSON.stringify(report.samples)).not.toContain('Theirs');
    expect(await textsOf(kind, ACME)).toEqual({ 'row-a': BUNDLED });
    expect(await textsOf(kind, STUDIO)).toEqual({ 'row-a': theirs });
  });

  it('runs beside a proposal approval of another workspace', async () => {
    await seedRow(kind, ACME, 'row-a', STORED);
    const result = await withObserver((observer) => database.db.transaction(async (approval) => {
      await approval.execute(sql`select pg_advisory_xact_lock(${proposalLockOf(STUDIO)})`);
      const holder = await backendOf(approval);
      return Promise.race([
        importIntoAcme(database.db, bundleOf({ [kind]: { 'row-a': BUNDLED } })),
        untilBlockedBy(observer, holder).then(() => { throw new Error('The import waits for the other workspace'); }),
      ]);
    }));
    expect(reportOf(result, kind).update).toBe(1);
  });

  it('plans a dry run without waiting for a locked row', async () => {
    await seedRow(kind, ACME, 'row-a', STORED);
    await database.db.transaction(async (tx) => {
      await holdRow(tx, kind, 'row-a');
      const result = await importIntoAcme(database.db, bundleOf({ [kind]: { 'row-a': BUNDLED } }), false);
      expect(reportOf(result, kind).update).toBe(1);
    });
    expect(await textsOf(kind, ACME)).toEqual({ 'row-a': STORED });
  });
});
