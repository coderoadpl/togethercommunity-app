import pg from 'pg';
import { and, eq, sql, TransactionRollbackError } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildSnapshot, type Identity } from '#core/domain/index.js';
import type { CourseWriteTransaction } from '#core/server/index.js';
import { restoreContentVersion, type ContentRestoreDeps } from '#core/server/usecases/content-history.js';
import {
  archiveCourse,
  attachModuleToCourse,
  detachModuleFromCourse,
  restoreCourse,
  updateCourse,
  updateModule,
} from '#core/server/usecases/course-management.js';

import type { Db } from './client.js';
import { createCourseWriteTransaction } from './course-writes.js';
import {
  createCourseLessonRepository,
  createCourseModuleRepository,
  createCourseRepository,
  createEntityVersionRepository,
  createLessonAttachmentRepository,
  createMemberCourseProgressRepository,
  createProductRepository,
} from './repositories.js';
import { courseLessons, courseModules, courses, entityVersions, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-11-01T00:00:00.000Z';
const ACME = 'course-writes-acme';
const STUDIO = 'course-writes-studio';
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_course_writes', baseDatabaseUrl);
  await database.db.insert(tenants).values([
    { id: ACME, slug: 'acme', name: 'Acme', createdAt: now },
    { id: STUDIO, slug: 'studio', name: 'Studio', createdAt: now },
  ]);
});
afterAll(async () => { await database?.close(); });

const staff = (tenantId: string): { identity: Identity } => ({ identity: {
  userId: 'creator', email: 'creator@example.test', name: 'Creator', emailVerified: true,
  tenantAccess: 'staff', tenantId, tenantSlug: tenantId === ACME ? 'acme' : 'studio', tenantName: 'Workspace', staffRole: 'owner',
  memberId: null, image: null, memberDisplayName: null, memberBannedAt: null,
  memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
} });

const unused = (): never => { throw new Error('Not used by course writes'); };

let nextId = 0;
const deps = (courseWrites: CourseWriteTransaction = createCourseWriteTransaction(database.db)): ContentRestoreDeps => {
  const { db } = database;
  return {
    courses: createCourseRepository(db),
    modules: createCourseModuleRepository(db),
    lessons: createCourseLessonRepository(db),
    products: createProductRepository(db),
    progress: createMemberCourseProgressRepository(db),
    attachments: createLessonAttachmentRepository(db),
    entityVersions: createEntityVersionRepository(db),
    userDisplays: { findDisplayNames: async () => new Map() },
    auditEvents: { record: async () => undefined },
    courseWrites,
    logger: { error: unused },
    storage: {
      putObject: unused, list: unused, getObject: unused, objectUrl: unused, probe: unused, copyObject: unused, digestObject: unused, probeCors: unused,
      presignPut: unused, presignGet: unused, delete: unused, head: unused, healthcheck: unused, test: unused,
    },
    secretResolver: { resolve: unused },
    ids: { nextId: () => { nextId += 1; return `course-writes-id-${String(nextId)}`; } },
    clock: { nowIso: () => now },
  };
};

const seedCourse = async (
  tenantId: string,
  id: string,
  fields: { name?: string; moduleOrder?: string[]; publiclyVisible?: boolean; salesUrl?: string; archivedAt?: string } = {},
): Promise<void> => {
  await database.db.insert(courses).values({
    id, tenantId, name: fields.name ?? `Course ${id}`, description: '', moduleOrder: fields.moduleOrder ?? [],
    publiclyVisible: fields.publiclyVisible ?? false, salesUrl: fields.salesUrl ?? null, archivedAt: fields.archivedAt ?? null, createdAt: now,
  });
};

const seedModule = async (
  tenantId: string,
  id: string,
  fields: { courseIds?: string[]; title?: string; prefix?: string } = {},
): Promise<void> => {
  await database.db.insert(courseModules).values({
    id, tenantId, courseIds: fields.courseIds ?? [], title: fields.title ?? `Module ${id}`, prefix: fields.prefix ?? null, chapters: [], createdAt: now,
  });
};

const seedLesson = async (tenantId: string, id: string): Promise<void> => {
  await database.db.insert(courseLessons).values({ id, tenantId, name: `Lesson ${id}`, contents: [], createdAt: now });
};

const courseRow = async (tenantId: string, id: string) => {
  const [row] = await database.db.select().from(courses).where(and(eq(courses.tenantId, tenantId), eq(courses.id, id)));
  if (row === undefined) throw new Error(`Missing course ${id}`);
  return row;
};

const moduleRow = async (tenantId: string, id: string) => {
  const [row] = await database.db.select().from(courseModules).where(and(eq(courseModules.tenantId, tenantId), eq(courseModules.id, id)));
  if (row === undefined) throw new Error(`Missing module ${id}`);
  return row;
};

const contentVersion = async (tenantId: string): Promise<number> => {
  const [row] = await database.db.select({ contentVersion: tenants.contentVersion }).from(tenants).where(eq(tenants.id, tenantId));
  if (row === undefined) throw new Error(`Missing tenant ${tenantId}`);
  return row.contentVersion;
};

const versionsOf = (tenantId: string, entityKind: 'course' | 'course_module', entityId: string) =>
  database.db.select().from(entityVersions).where(and(
    eq(entityVersions.tenantId, tenantId), eq(entityVersions.entityKind, entityKind), eq(entityVersions.entityId, entityId),
  ));

const holdingRowLock = async <T>(
  lock: { table: 'courses' | 'course_modules'; tenantId: string; id: string },
  whileHeld: (holder: pg.Client) => Promise<T>,
): Promise<T> => {
  const holder = new pg.Client({ connectionString: database.url });
  await holder.connect();
  try {
    await holder.query('BEGIN');
    await holder.query(`SELECT id FROM ${lock.table} WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [lock.tenantId, lock.id]);
    try {
      return await whileHeld(holder);
    } finally {
      await holder.query('COMMIT');
    }
  } finally {
    await holder.end();
  }
};

const overTransactions = (
  db: Db,
  transaction: (...args: Parameters<Db['transaction']>) => Promise<unknown>,
): Db => new Proxy(db, {
  get: (target, property, receiver): unknown => property === 'transaction' ? transaction : Reflect.get(target, property, receiver),
});

const boundedLockWaits = (): CourseWriteTransaction => createCourseWriteTransaction(overTransactions(
  database.db,
  (operation, config) => database.db.transaction(async (tx) => {
    await tx.execute(sql`set local lock_timeout = '5s'`);
    return operation(tx);
  }, config),
));

const lockModuleWithoutWaiting = async (holder: pg.Client, tenantId: string, id: string): Promise<void> => {
  await holder.query('SELECT id FROM course_modules WHERE tenant_id = $1 AND id = $2 FOR UPDATE NOWAIT', [tenantId, id]);
};

const waitForRowLock = async (holder: pg.Client): Promise<void> => {
  await expect.poll(async () => {
    // Inside the holder's open transaction pg_stat_activity keeps its first snapshot until it is cleared.
    await holder.query('SELECT pg_stat_clear_snapshot()');
    const result = await holder.query<{ waiting: unknown }>(
      "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid() AND query ILIKE '%for update%') AS waiting",
    );
    return result.rows[0]?.waiting === true;
  }, { timeout: 5000, interval: 10 }).toBe(true);
};

const whileRowLocked = async <T>(
  lock: { table: 'courses' | 'course_modules'; tenantId: string; id: string },
  start: () => Promise<T>,
  concurrentChange: (holder: pg.Client) => Promise<void>,
): Promise<T> => {
  const { writer, settled } = await holdingRowLock(lock, async (holder) => {
    const started = start();
    const startedSettled = started.then(() => undefined, () => undefined);
    await waitForRowLock(holder);
    await concurrentChange(holder);
    return { writer: started, settled: startedSettled };
  });
  await settled;
  return writer;
};

describe('course writes wait for the row lock and keep concurrent changes', () => {
  it('an editor save of the name keeps a visibility change committed while it waited', async () => {
    await seedCourse(ACME, 'edit-name');
    const result = await whileRowLocked(
      { table: 'courses', tenantId: ACME, id: 'edit-name' },
      () => updateCourse(staff(ACME), { id: 'edit-name', name: 'Renamed course' }, deps()),
      async (holder) => { await holder.query('UPDATE courses SET publicly_visible = true WHERE tenant_id = $1 AND id = $2', [ACME, 'edit-name']); },
    );
    expect(result).toMatchObject({ ok: true, value: { name: 'Renamed course', publiclyVisible: true } });
    expect(await courseRow(ACME, 'edit-name')).toMatchObject({ name: 'Renamed course', publiclyVisible: true });
    expect((await versionsOf(ACME, 'course', 'edit-name')).map((row) => row.payload)).toMatchObject([{ name: 'Course edit-name', publiclyVisible: true }]);
  });

  it('attach keeps a visibility change committed while it waited', async () => {
    await seedCourse(ACME, 'attach-course');
    await seedModule(ACME, 'attach-module');
    const result = await whileRowLocked(
      { table: 'courses', tenantId: ACME, id: 'attach-course' },
      () => attachModuleToCourse(staff(ACME), { courseId: 'attach-course', moduleId: 'attach-module' }, deps()),
      async (holder) => { await holder.query('UPDATE courses SET publicly_visible = true WHERE tenant_id = $1 AND id = $2', [ACME, 'attach-course']); },
    );
    expect(result).toMatchObject({ ok: true, value: { courseIds: ['attach-course'] } });
    expect(await courseRow(ACME, 'attach-course')).toMatchObject({ publiclyVisible: true, moduleOrder: ['attach-module'] });
    expect(await moduleRow(ACME, 'attach-module')).toMatchObject({ courseIds: ['attach-course'] });
    expect((await versionsOf(ACME, 'course', 'attach-course')).map((row) => row.payload))
      .toMatchObject([{ publiclyVisible: true, moduleOrder: [] }]);
  });

  it('attach waits for the course row without holding the module row', async () => {
    await seedCourse(ACME, 'order-attach-course');
    await seedModule(ACME, 'order-attach-module');
    const result = await whileRowLocked(
      { table: 'courses', tenantId: ACME, id: 'order-attach-course' },
      () => attachModuleToCourse(staff(ACME), { courseId: 'order-attach-course', moduleId: 'order-attach-module' }, deps()),
      async (holder) => { await lockModuleWithoutWaiting(holder, ACME, 'order-attach-module'); },
    );
    expect(result).toMatchObject({ ok: true, value: { courseIds: ['order-attach-course'] } });
  });

  it('detach waits for the course row without holding the module row', async () => {
    await seedCourse(ACME, 'order-detach-course', { moduleOrder: ['order-detach-module'] });
    await seedModule(ACME, 'order-detach-module', { courseIds: ['order-detach-course'] });
    const result = await whileRowLocked(
      { table: 'courses', tenantId: ACME, id: 'order-detach-course' },
      () => detachModuleFromCourse(staff(ACME), { courseId: 'order-detach-course', moduleId: 'order-detach-module' }, deps()),
      async (holder) => { await lockModuleWithoutWaiting(holder, ACME, 'order-detach-module'); },
    );
    expect(result).toMatchObject({ ok: true, value: { courseIds: [] } });
  });

  it.each(['attach', 'detach'] as const)('%s to a missing course answers not found without touching a locked module', async (action) => {
    await seedModule(ACME, `held-${action}-module`, { courseIds: action === 'detach' ? ['missing-course'] : [] });
    const before = await moduleRow(ACME, `held-${action}-module`);
    const write = action === 'attach' ? attachModuleToCourse : detachModuleFromCourse;
    const result = await holdingRowLock(
      { table: 'course_modules', tenantId: ACME, id: `held-${action}-module` },
      () => write(staff(ACME), { courseId: 'missing-course', moduleId: `held-${action}-module` }, deps(boundedLockWaits())),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'not_found', message: 'No course "missing-course" in this tenant' } });
    expect(await moduleRow(ACME, `held-${action}-module`)).toEqual(before);
  });

  it('attach appends to a module order another attach committed while it waited', async () => {
    await seedCourse(ACME, 'attach-order');
    await seedModule(ACME, 'attach-order-first');
    await seedModule(ACME, 'attach-order-second');
    await whileRowLocked(
      { table: 'courses', tenantId: ACME, id: 'attach-order' },
      () => attachModuleToCourse(staff(ACME), { courseId: 'attach-order', moduleId: 'attach-order-second' }, deps()),
      async (holder) => {
        await holder.query(`UPDATE course_modules SET course_ids = '["attach-order"]'::jsonb WHERE tenant_id = $1 AND id = $2`, [ACME, 'attach-order-first']);
        await holder.query(`UPDATE courses SET module_order = '["attach-order-first"]'::jsonb WHERE tenant_id = $1 AND id = $2`, [ACME, 'attach-order']);
      },
    );
    expect(await courseRow(ACME, 'attach-order')).toMatchObject({ moduleOrder: ['attach-order-first', 'attach-order-second'] });
  });

  it('detach keeps a description change committed while it waited', async () => {
    await seedCourse(ACME, 'detach-course', { moduleOrder: ['detach-module'] });
    await seedModule(ACME, 'detach-module', { courseIds: ['detach-course'] });
    const result = await whileRowLocked(
      { table: 'courses', tenantId: ACME, id: 'detach-course' },
      () => detachModuleFromCourse(staff(ACME), { courseId: 'detach-course', moduleId: 'detach-module' }, deps()),
      async (holder) => { await holder.query("UPDATE courses SET description = 'Written meanwhile' WHERE tenant_id = $1 AND id = $2", [ACME, 'detach-course']); },
    );
    expect(result).toMatchObject({ ok: true, value: { courseIds: [] } });
    expect(await courseRow(ACME, 'detach-course')).toMatchObject({ description: 'Written meanwhile', moduleOrder: [] });
    expect(await moduleRow(ACME, 'detach-module')).toMatchObject({ courseIds: [] });
    expect((await versionsOf(ACME, 'course', 'detach-course')).map((row) => row.payload))
      .toMatchObject([{ description: 'Written meanwhile', moduleOrder: ['detach-module'] }]);
  });

  it('a module update keeps a placement an attach committed while it waited', async () => {
    await seedCourse(ACME, 'placed-course');
    await seedModule(ACME, 'placed-module');
    const result = await whileRowLocked(
      { table: 'course_modules', tenantId: ACME, id: 'placed-module' },
      () => updateModule(staff(ACME), { id: 'placed-module', title: 'Renamed module' }, deps()),
      async (holder) => {
        await holder.query(`UPDATE course_modules SET course_ids = '["placed-course"]'::jsonb WHERE tenant_id = $1 AND id = $2`, [ACME, 'placed-module']);
      },
    );
    expect(result).toMatchObject({ ok: true, value: { title: 'Renamed module', courseIds: ['placed-course'] } });
    expect(await moduleRow(ACME, 'placed-module')).toMatchObject({ title: 'Renamed module', courseIds: ['placed-course'] });
    expect((await versionsOf(ACME, 'course_module', 'placed-module')).map((row) => row.payload)).toMatchObject([{ title: 'Module placed-module', courseIds: ['placed-course'] }]);
  });

  it('archive keeps a rename committed while it waited and snapshots the locked row', async () => {
    await seedCourse(ACME, 'archive-course');
    const result = await whileRowLocked(
      { table: 'courses', tenantId: ACME, id: 'archive-course' },
      () => archiveCourse(staff(ACME), { courseId: 'archive-course' }, deps()),
      async (holder) => { await holder.query("UPDATE courses SET name = 'Renamed meanwhile' WHERE tenant_id = $1 AND id = $2", [ACME, 'archive-course']); },
    );
    expect(result).toMatchObject({ ok: true, value: { name: 'Renamed meanwhile', archivedAt: now } });
    expect(await courseRow(ACME, 'archive-course')).toMatchObject({ name: 'Renamed meanwhile' });
    expect((await versionsOf(ACME, 'course', 'archive-course')).map((row) => row.payload)).toMatchObject([{ name: 'Renamed meanwhile', archivedAt: null }]);
  });

  it('archive decides under the lock that an archive committed while it waited left nothing to do', async () => {
    await seedCourse(ACME, 'archived-meanwhile');
    const before = await contentVersion(ACME);
    const result = await whileRowLocked(
      { table: 'courses', tenantId: ACME, id: 'archived-meanwhile' },
      () => archiveCourse(staff(ACME), { courseId: 'archived-meanwhile' }, deps()),
      async (holder) => { await holder.query('UPDATE courses SET archived_at = $1 WHERE tenant_id = $2 AND id = $3', ['2026-10-01T00:00:00.000Z', ACME, 'archived-meanwhile']); },
    );
    expect(result).toMatchObject({ ok: true, value: { archivedAt: '2026-10-01T00:00:00.000Z' } });
    expect(await versionsOf(ACME, 'course', 'archived-meanwhile')).toEqual([]);
    expect(await contentVersion(ACME)).toBe(before);
  });

  it('restore from the archive keeps a rename committed while it waited and snapshots the locked row', async () => {
    await seedCourse(ACME, 'unarchive-course', { archivedAt: '2026-10-01T00:00:00.000Z' });
    const result = await whileRowLocked(
      { table: 'courses', tenantId: ACME, id: 'unarchive-course' },
      () => restoreCourse(staff(ACME), { courseId: 'unarchive-course' }, deps()),
      async (holder) => { await holder.query("UPDATE courses SET name = 'Renamed meanwhile' WHERE tenant_id = $1 AND id = $2", [ACME, 'unarchive-course']); },
    );
    expect(result).toMatchObject({ ok: true, value: { name: 'Renamed meanwhile', archivedAt: null } });
    expect(await courseRow(ACME, 'unarchive-course')).toMatchObject({ name: 'Renamed meanwhile', archivedAt: null });
    expect((await versionsOf(ACME, 'course', 'unarchive-course')).map((row) => row.payload))
      .toMatchObject([{ name: 'Renamed meanwhile', archivedAt: '2026-10-01T00:00:00.000Z' }]);
  });

  it('restore from the archive decides under the lock that a restore committed while it waited left nothing to do', async () => {
    await seedCourse(ACME, 'unarchived-meanwhile', { archivedAt: '2026-10-01T00:00:00.000Z' });
    const before = await contentVersion(ACME);
    const result = await whileRowLocked(
      { table: 'courses', tenantId: ACME, id: 'unarchived-meanwhile' },
      () => restoreCourse(staff(ACME), { courseId: 'unarchived-meanwhile' }, deps()),
      async (holder) => { await holder.query('UPDATE courses SET archived_at = NULL WHERE tenant_id = $1 AND id = $2', [ACME, 'unarchived-meanwhile']); },
    );
    expect(result).toMatchObject({ ok: true, value: { archivedAt: null } });
    expect(await versionsOf(ACME, 'course', 'unarchived-meanwhile')).toEqual([]);
    expect(await contentVersion(ACME)).toBe(before);
  });

  it('history restore places a module attached during the wait where the stored order says', async () => {
    await seedCourse(ACME, 'restore-course', { moduleOrder: ['restore-first'] });
    await seedModule(ACME, 'restore-first', { courseIds: ['restore-course'] });
    await seedModule(ACME, 'restore-second');
    const stored = await createCourseRepository(database.db).findById(ACME, 'restore-course');
    if (stored === null) throw new Error('Expected the seeded course');
    const snapshot = buildSnapshot('course', { ...stored, name: 'Restored name', moduleOrder: ['restore-second', 'restore-first'] });
    if (!snapshot.ok) throw new Error('Expected a course snapshot');
    await database.db.insert(entityVersions).values({
      id: 'restore-version', tenantId: ACME, entityKind: 'course', entityId: 'restore-course',
      schemaVersion: snapshot.value.schemaVersion, payload: snapshot.value.payload, createdAt: now, createdBy: null,
    });
    const result = await whileRowLocked(
      { table: 'courses', tenantId: ACME, id: 'restore-course' },
      () => restoreContentVersion(staff(ACME), { versionId: 'restore-version' }, deps()),
      async (holder) => {
        await holder.query(`UPDATE course_modules SET course_ids = '["restore-course"]'::jsonb WHERE tenant_id = $1 AND id = $2`, [ACME, 'restore-second']);
        await holder.query(`UPDATE courses SET module_order = '["restore-first", "restore-second"]'::jsonb WHERE tenant_id = $1 AND id = $2`, [ACME, 'restore-course']);
      },
    );
    expect(result).toMatchObject({ ok: true });
    expect(await courseRow(ACME, 'restore-course')).toMatchObject({ name: 'Restored name', moduleOrder: ['restore-second', 'restore-first'] });
  });
});

describe('course writes write only what they change', () => {
  it('a failing course write of attach leaves the module unchanged', async () => {
    await seedCourse(ACME, 'failing-course');
    await seedModule(ACME, 'failing-module');
    const real = createCourseWriteTransaction(database.db);
    const failing: CourseWriteTransaction = {
      run: (tenantId, targets, operation) => real.run(tenantId, targets, (locked, repositories) => operation(locked, {
        ...repositories,
        courses: { ...repositories.courses, updateFields: () => Promise.reject(new Error('Injected course write failure')) },
      })),
    };
    await expect(attachModuleToCourse(staff(ACME), { courseId: 'failing-course', moduleId: 'failing-module' }, deps(failing)))
      .rejects.toThrow('Injected course write failure');
    expect(await moduleRow(ACME, 'failing-module')).toMatchObject({ courseIds: [] });
    expect(await courseRow(ACME, 'failing-course')).toMatchObject({ moduleOrder: [] });
  });

  const courseWriteFindsNoRow = (): CourseWriteTransaction => {
    const real = createCourseWriteTransaction(database.db);
    return {
      run: (tenantId, targets, operation) => real.run(tenantId, targets, (locked, repositories) => operation(locked, {
        ...repositories,
        courses: {
          ...repositories.courses,
          updateFields: async (...args) => {
            await repositories.courses.updateFields(...args);
            return null;
          },
        },
      })),
    };
  };

  it.each(['attach', 'detach'] as const)('a course write of %s that finds no row rolls back the module write that ran first', async (action) => {
    const courseId = `no-row-${action}-course`;
    const moduleId = `no-row-${action}-module`;
    await seedCourse(ACME, courseId, { moduleOrder: action === 'detach' ? [moduleId] : [] });
    await seedModule(ACME, moduleId, { courseIds: action === 'detach' ? [courseId] : [] });
    const course = await courseRow(ACME, courseId);
    const module = await moduleRow(ACME, moduleId);
    const write = action === 'attach' ? attachModuleToCourse : detachModuleFromCourse;
    expect(await write(staff(ACME), { courseId, moduleId }, deps(courseWriteFindsNoRow())))
      .toMatchObject({ ok: false, error: { code: 'not_found', message: `No course "${courseId}" in this tenant` } });
    expect(await courseRow(ACME, courseId)).toEqual(course);
    expect(await moduleRow(ACME, moduleId)).toEqual(module);
    expect(await versionsOf(ACME, 'course', courseId)).toEqual([]);
    expect(await versionsOf(ACME, 'course_module', moduleId)).toEqual([]);
  });

  it('lets a database failure during the rollback of an error result escape', async () => {
    const rollbackFails = overTransactions(database.db, (...args) => database.db.transaction(...args).then(
      () => { throw new Error('Expected the transaction to roll back'); },
      (cause: unknown) => {
        if (cause instanceof TransactionRollbackError) throw new Error('Connection lost during rollback');
        throw cause;
      },
    ));
    await expect(updateCourse(staff(ACME), { id: 'rollback-missing', name: 'Renamed' }, deps(createCourseWriteTransaction(rollbackFails))))
      .rejects.toThrow('Connection lost during rollback');
  });

  it('an id-only save keeps the stored course and module rows byte for byte and records the previous version', async () => {
    await seedCourse(ACME, 'id-only-course', { name: '  Spaced name  ', salesUrl: '  https://courses.example.org/offer  ' });
    await seedModule(ACME, 'id-only-module', { title: '  Spaced title  ' });
    const course = await courseRow(ACME, 'id-only-course');
    const module = await moduleRow(ACME, 'id-only-module');
    const before = await contentVersion(ACME);
    expect(await updateCourse(staff(ACME), { id: 'id-only-course' }, deps()))
      .toMatchObject({ ok: true, value: { name: 'Spaced name', salesUrl: 'https://courses.example.org/offer' } });
    expect(await updateModule(staff(ACME), { id: 'id-only-module' }, deps()))
      .toMatchObject({ ok: true, value: { title: 'Spaced title', name: 'Spaced title' } });
    expect(await courseRow(ACME, 'id-only-course')).toEqual(course);
    expect(await moduleRow(ACME, 'id-only-module')).toEqual(module);
    expect((await versionsOf(ACME, 'course', 'id-only-course')).map((row) => row.payload)).toMatchObject([{ name: 'Spaced name' }]);
    expect((await versionsOf(ACME, 'course_module', 'id-only-module')).map((row) => row.payload)).toMatchObject([{ title: 'Spaced title' }]);
    expect(await contentVersion(ACME)).toBe(before);
  });

  it('a prefix-only module edit derives the name from the normalised title and keeps the stored title', async () => {
    await seedModule(ACME, 'prefix-module', { title: '  Spaced title  ' });
    expect(await updateModule(staff(ACME), { id: 'prefix-module', prefix: 'Part 1' }, deps()))
      .toMatchObject({ ok: true, value: { title: 'Spaced title', prefix: 'Part 1', name: 'Part 1 - Spaced title' } });
    expect(await moduleRow(ACME, 'prefix-module')).toMatchObject({ title: '  Spaced title  ', prefix: 'Part 1' });
  });

  it('a chapters edit accepts a lesson of the workspace and refuses one of another workspace', async () => {
    await seedModule(ACME, 'chapters-module');
    await seedLesson(ACME, 'acme-lesson');
    await seedLesson(STUDIO, 'studio-lesson');
    const chapters = (lessonId: string) => [{ id: 'chapter', name: 'Chapter', contents: [{ id: 'entry', name: 'Entry', lessonId }] }];
    expect(await updateModule(staff(ACME), { id: 'chapters-module', chapters: chapters('acme-lesson') }, deps()))
      .toMatchObject({ ok: true, value: { chapters: chapters('acme-lesson') } });
    const accepted = await moduleRow(ACME, 'chapters-module');
    const versions = await versionsOf(ACME, 'course_module', 'chapters-module');
    expect(versions).toHaveLength(1);
    expect(await updateModule(staff(ACME), { id: 'chapters-module', chapters: chapters('studio-lesson') }, deps()))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await moduleRow(ACME, 'chapters-module')).toEqual(accepted);
    expect(await versionsOf(ACME, 'course_module', 'chapters-module')).toEqual(versions);
  });

  it('a visibility-only editor save keeps a stored name with surrounding spaces byte for byte', async () => {
    await seedCourse(ACME, 'spaced-course', { name: '  Spaced name  ' });
    await seedModule(ACME, 'spaced-module', { title: '  Spaced title  ' });
    expect(await updateCourse(staff(ACME), { id: 'spaced-course', publiclyVisible: true }, deps())).toMatchObject({ ok: true });
    expect(await updateModule(staff(ACME), { id: 'spaced-module', chapters: [] }, deps())).toMatchObject({ ok: true });
    expect(await courseRow(ACME, 'spaced-course')).toMatchObject({ name: '  Spaced name  ', publiclyVisible: true });
    expect(await moduleRow(ACME, 'spaced-module')).toMatchObject({ title: '  Spaced title  ' });
  });

  it('bumps the content version exactly once where it bumped before and not otherwise', async () => {
    await seedCourse(ACME, 'bump-course');
    await seedModule(ACME, 'bump-module');
    const bumpsOf = async (write: () => Promise<{ ok: boolean }>): Promise<number> => {
      const before = await contentVersion(ACME);
      expect(await write()).toMatchObject({ ok: true });
      return (await contentVersion(ACME)) - before;
    };
    expect(await bumpsOf(() => updateCourse(staff(ACME), { id: 'bump-course', name: 'Private rename' }, deps()))).toBe(0);
    expect(await bumpsOf(() => updateCourse(staff(ACME), { id: 'bump-course', publiclyVisible: true }, deps()))).toBe(1);
    expect(await bumpsOf(() => updateCourse(staff(ACME), { id: 'bump-course', publiclyVisible: true }, deps()))).toBe(0);
    expect(await bumpsOf(() => updateCourse(staff(ACME), { id: 'bump-course', description: 'Public copy' }, deps()))).toBe(1);
    expect(await bumpsOf(() => attachModuleToCourse(staff(ACME), { courseId: 'bump-course', moduleId: 'bump-module' }, deps()))).toBe(0);
    expect(await bumpsOf(() => updateModule(staff(ACME), { id: 'bump-module', title: 'Bumped title' }, deps()))).toBe(0);
    expect(await bumpsOf(() => detachModuleFromCourse(staff(ACME), { courseId: 'bump-course', moduleId: 'bump-module' }, deps()))).toBe(0);
    expect(await bumpsOf(() => archiveCourse(staff(ACME), { courseId: 'bump-course' }, deps()))).toBe(1);
    expect(await bumpsOf(() => archiveCourse(staff(ACME), { courseId: 'bump-course' }, deps()))).toBe(0);
  });

  it('never locks or writes the rows of another workspace', async () => {
    await seedCourse(ACME, 'shared-course');
    await seedCourse(STUDIO, 'shared-course');
    await seedCourse(STUDIO, 'studio-course');
    await seedModule(STUDIO, 'studio-module', { courseIds: ['studio-course'] });
    const holder = new pg.Client({ connectionString: database.url });
    await holder.connect();
    const bounded = () => deps(boundedLockWaits());
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM courses WHERE tenant_id = $1 FOR UPDATE', [STUDIO]);
      await holder.query('SELECT id FROM course_modules WHERE tenant_id = $1 FOR UPDATE', [STUDIO]);
      expect(await updateCourse(staff(ACME), { id: 'shared-course', name: 'Acme only' }, bounded())).toMatchObject({ ok: true });
      expect(await updateCourse(staff(ACME), { id: 'studio-course', name: 'Stolen' }, bounded())).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(await updateModule(staff(ACME), { id: 'studio-module', title: 'Stolen' }, bounded())).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(await attachModuleToCourse(staff(ACME), { courseId: 'shared-course', moduleId: 'studio-module' }, bounded())).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(await detachModuleFromCourse(staff(ACME), { courseId: 'studio-course', moduleId: 'studio-module' }, bounded())).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(await archiveCourse(staff(ACME), { courseId: 'studio-course' }, bounded())).toMatchObject({ ok: false, error: { code: 'not_found' } });
    } finally {
      await holder.query('COMMIT');
      await holder.end();
    }
    expect(await courseRow(STUDIO, 'shared-course')).toMatchObject({ name: 'Course shared-course' });
    expect(await courseRow(STUDIO, 'studio-course')).toMatchObject({ name: 'Course studio-course', archivedAt: null });
    expect(await moduleRow(STUDIO, 'studio-module')).toMatchObject({ title: 'Module studio-module', courseIds: ['studio-course'] });
    expect(await courseRow(ACME, 'shared-course')).toMatchObject({ name: 'Acme only', moduleOrder: [] });
    expect(await versionsOf(ACME, 'course', 'shared-course')).toHaveLength(1);
    expect(await versionsOf(STUDIO, 'course', 'shared-course')).toEqual([]);
    expect(await versionsOf(STUDIO, 'course', 'studio-course')).toEqual([]);
    expect(await versionsOf(STUDIO, 'course_module', 'studio-module')).toEqual([]);
  });
});
