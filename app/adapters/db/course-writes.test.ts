import pg from 'pg';
import { and, eq, sql, TransactionRollbackError } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { buildSnapshot, type AccessItem, type Chapter, type Identity, type LessonBlock } from '#core/domain/index.js';
import type { CourseWriteTransaction } from '#core/server/index.js';
import { restoreContentVersion, type ContentRestoreDeps } from '#core/server/usecases/content-history.js';
import {
  archiveCourse,
  attachModuleToCourse,
  deleteLesson,
  detachModuleFromCourse,
  restoreCourse,
  updateCourse,
  updateLesson,
  updateModule,
  updateProductAccessItems,
} from '#core/server/usecases/course-management.js';
import { updateProduct } from '#core/server/usecases/products.js';

import type { Db } from './client.js';
import { createCourseWriteTransaction } from './course-writes.js';
import { createLockWaitWatch } from './lock-wait-test-helpers.js';
import {
  createCourseLessonRepository,
  createCourseModuleRepository,
  createCourseRepository,
  createEntityVersionRepository,
  createLessonAttachmentRepository,
  createMemberCourseProgressRepository,
  createProductRepository,
} from './repositories.js';
import { courseLessons, courseModules, courses, entityVersions, products, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-11-01T00:00:00.000Z';
const ACME = 'course-writes-acme';
const STUDIO = 'course-writes-studio';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
const { untilLockWaiters } = createLockWaitWatch(beforeEach);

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
  fields: { courseIds?: string[]; title?: string; prefix?: string; chapters?: Chapter[] } = {},
): Promise<void> => {
  await database.db.insert(courseModules).values({
    id, tenantId, courseIds: fields.courseIds ?? [], title: fields.title ?? `Module ${id}`, prefix: fields.prefix ?? null, chapters: fields.chapters ?? [], createdAt: now,
  });
};

const textBlocks = (html: string): LessonBlock[] => [{ type: 'html', html }];

const seedLesson = async (
  tenantId: string,
  id: string,
  fields: { name?: string; isPreview?: boolean; contents?: LessonBlock[]; durationMinutes?: number } = {},
): Promise<void> => {
  await database.db.insert(courseLessons).values({
    id, tenantId, name: fields.name ?? `Lesson ${id}`, isPreview: fields.isPreview ?? false,
    contents: fields.contents ?? [], durationMinutes: fields.durationMinutes ?? null, createdAt: now,
  });
};

const chapterNaming = (id: string, ...lessonIds: string[]): Chapter =>
  ({ id, name: `Chapter ${id}`, contents: lessonIds.map((lessonId) => ({ id: `${id}-${lessonId}`, name: `Entry ${lessonId}`, lessonId })) });

const seedProduct = async (tenantId: string, id: string, accessItems: AccessItem[] = []): Promise<void> => {
  await database.db.insert(products).values({
    id, tenantId, type: 'course', slug: id, title: `Product ${id}`, description: '', priceCents: 1000, currency: 'PLN',
    vatRate: 23, published: false, accessItems, createdAt: now,
  });
};

const productRow = async (tenantId: string, id: string) => {
  const [row] = await database.db.select().from(products).where(and(eq(products.tenantId, tenantId), eq(products.id, id)));
  if (row === undefined) throw new Error(`Missing product ${id}`);
  return row;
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

const lessonRow = async (tenantId: string, id: string) => {
  const [row] = await database.db.select().from(courseLessons).where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, id)));
  if (row === undefined) throw new Error(`Missing lesson ${id}`);
  return row;
};

const contentVersion = async (tenantId: string): Promise<number> => {
  const [row] = await database.db.select({ contentVersion: tenants.contentVersion }).from(tenants).where(eq(tenants.id, tenantId));
  if (row === undefined) throw new Error(`Missing tenant ${tenantId}`);
  return row.contentVersion;
};

const versionsOf = (tenantId: string, entityKind: 'course' | 'course_module' | 'course_lesson' | 'product', entityId: string) =>
  database.db.select().from(entityVersions).where(and(
    eq(entityVersions.tenantId, tenantId), eq(entityVersions.entityKind, entityKind), eq(entityVersions.entityId, entityId),
  ));

const holdingRowLock = async <T>(
  lock: { table: 'courses' | 'course_modules' | 'course_lessons' | 'products'; tenantId: string; id: string },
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

const whileRowLocked = async <T>(
  lock: { table: 'courses' | 'course_modules' | 'course_lessons' | 'products'; tenantId: string; id: string },
  start: () => Promise<T>,
  concurrentChange: (holder: pg.Client) => Promise<void>,
): Promise<T> => {
  const observer = new pg.Client({ connectionString: database.url });
  await observer.connect();
  try {
    const { writer, settled } = await holdingRowLock(lock, async (holder) => {
      const started = start();
      const startedSettled = started.then(() => undefined, () => undefined);
      await untilLockWaiters(observer, 1);
      await concurrentChange(holder);
      return { writer: started, settled: startedSettled };
    });
    await settled;
    return writer;
  } finally {
    await observer.end();
  }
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

const overlappingLessonEdits = async (lessonId: string, first: Record<string, unknown>, second: Record<string, unknown>) => {
  const observer = new pg.Client({ connectionString: database.url });
  await observer.connect();
  try {
    const edits = await holdingRowLock({ table: 'course_lessons', tenantId: ACME, id: lessonId }, async () => {
      const firstEdit = updateLesson(staff(ACME), { id: lessonId, ...first }, deps());
      await untilLockWaiters(observer, 1);
      const secondEdit = updateLesson(staff(ACME), { id: lessonId, ...second }, deps());
      await untilLockWaiters(observer, 2);
      return { results: Promise.all([firstEdit, secondEdit]) };
    });
    return await edits.results;
  } finally {
    await observer.end();
  }
};

describe('overlapping lesson edits keep the fields the other one saved', () => {
  it('a rename keeps new contents saved meanwhile and records them in its previous version', async () => {
    await seedLesson(ACME, 'contents-lesson', { contents: textBlocks('<p>Old text</p>') });
    const results = await overlappingLessonEdits('contents-lesson', { contents: textBlocks('<p>New text</p>') }, { name: 'Renamed lesson' });
    expect(results).toMatchObject([{ ok: true }, { ok: true, value: { name: 'Renamed lesson', contents: textBlocks('<p>New text</p>') } }]);
    expect(await lessonRow(ACME, 'contents-lesson')).toMatchObject({ name: 'Renamed lesson', contents: textBlocks('<p>New text</p>') });
    const payloads = (await versionsOf(ACME, 'course_lesson', 'contents-lesson')).map((row) => row.payload);
    expect(payloads).toHaveLength(2);
    expect(payloads).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Lesson contents-lesson', contents: textBlocks('<p>Old text</p>') }),
      expect.objectContaining({ name: 'Lesson contents-lesson', contents: textBlocks('<p>New text</p>') }),
    ]));
  });

  it('a rename keeps a preview flag turned off meanwhile', async () => {
    await seedLesson(ACME, 'preview-off-lesson', { isPreview: true });
    const results = await overlappingLessonEdits('preview-off-lesson', { isPreview: false }, { name: 'Renamed lesson' });
    expect(results).toMatchObject([{ ok: true }, { ok: true, value: { name: 'Renamed lesson', isPreview: false } }]);
    expect(await lessonRow(ACME, 'preview-off-lesson')).toMatchObject({ name: 'Renamed lesson', isPreview: false });
  });

  it('a lesson edit that waited for a deletion answers not found and records no version', async () => {
    await seedLesson(ACME, 'deleted-meanwhile');
    const result = await whileRowLocked(
      { table: 'course_lessons', tenantId: ACME, id: 'deleted-meanwhile' },
      () => updateLesson(staff(ACME), { id: 'deleted-meanwhile', name: 'Renamed lesson' }, deps()),
      async (holder) => { await holder.query('DELETE FROM course_lessons WHERE tenant_id = $1 AND id = $2', [ACME, 'deleted-meanwhile']); },
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'not_found', message: 'No lesson "deleted-meanwhile" in this tenant' } });
    expect(await versionsOf(ACME, 'course_lesson', 'deleted-meanwhile')).toEqual([]);
  });

  it('a history restore records the contents saved while it waited as the version it replaced', async () => {
    await seedLesson(ACME, 'restored-lesson', { contents: textBlocks('<p>Current text</p>') });
    const stored = await createCourseLessonRepository(database.db).findById(ACME, 'restored-lesson');
    if (stored === null) throw new Error('Expected the seeded lesson');
    const snapshot = buildSnapshot('course_lesson', { ...stored, name: 'Restored name', contents: textBlocks('<p>Restored text</p>') });
    if (!snapshot.ok) throw new Error('Expected a lesson snapshot');
    await database.db.insert(entityVersions).values({
      id: 'restore-lesson-version', tenantId: ACME, entityKind: 'course_lesson', entityId: 'restored-lesson',
      schemaVersion: snapshot.value.schemaVersion, payload: snapshot.value.payload, createdAt: now, createdBy: null,
    });
    const result = await whileRowLocked(
      { table: 'course_lessons', tenantId: ACME, id: 'restored-lesson' },
      () => restoreContentVersion(staff(ACME), { versionId: 'restore-lesson-version' }, deps()),
      async (holder) => {
        await holder.query('UPDATE course_lessons SET contents = $1::jsonb, duration_minutes = 10 WHERE tenant_id = $2 AND id = $3',
          [JSON.stringify(textBlocks('<p>Saved meanwhile</p>')), ACME, 'restored-lesson']);
      },
    );
    expect(result).toMatchObject({ ok: true });
    expect(await lessonRow(ACME, 'restored-lesson'))
      .toMatchObject({ name: 'Restored name', contents: textBlocks('<p>Restored text</p>'), durationMinutes: null });
    const recorded = (await versionsOf(ACME, 'course_lesson', 'restored-lesson')).filter((row) => row.id !== 'restore-lesson-version');
    expect(recorded.map((row) => row.payload)).toMatchObject([{ contents: textBlocks('<p>Saved meanwhile</p>'), durationMinutes: 10 }]);
  });

  it('turning the preview on is refused when the course became private while the edit waited for the lesson', async () => {
    await seedCourse(ACME, 'private-meanwhile', { publiclyVisible: true });
    await seedModule(ACME, 'private-meanwhile-module', { courseIds: ['private-meanwhile'], chapters: [chapterNaming('first', 'private-meanwhile-lesson')] });
    await seedLesson(ACME, 'private-meanwhile-lesson');
    const result = await whileRowLocked(
      { table: 'course_lessons', tenantId: ACME, id: 'private-meanwhile-lesson' },
      () => updateLesson(staff(ACME), { id: 'private-meanwhile-lesson', isPreview: true }, deps()),
      async () => { await database.db.update(courses).set({ publiclyVisible: false }).where(and(eq(courses.tenantId, ACME), eq(courses.id, 'private-meanwhile'))); },
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await lessonRow(ACME, 'private-meanwhile-lesson')).toMatchObject({ isPreview: false });
    expect(await versionsOf(ACME, 'course_lesson', 'private-meanwhile-lesson')).toEqual([]);
  });

  it.each(['courses', 'course_modules'] as const)('turning the preview on locks no row of %s', async (table) => {
    const id = `unlocked-${table}`;
    await seedCourse(ACME, id, { publiclyVisible: true });
    await seedModule(ACME, id, { courseIds: [id], chapters: [chapterNaming('first', id)] });
    await seedLesson(ACME, id);
    expect(await holdingRowLock({ table, tenantId: ACME, id }, () => updateLesson(staff(ACME), { id, isPreview: true }, deps(boundedLockWaits()))))
      .toMatchObject({ ok: true, value: { isPreview: true } });
  });
});

describe('lesson deletion and product edits decide on the row they lock', () => {
  it('a lesson deletion keeps a chapter edit committed while it waited for the module', async () => {
    await seedLesson(ACME, 'module-lesson');
    await seedLesson(ACME, 'module-kept-lesson');
    await seedModule(ACME, 'cleaned-module', { chapters: [chapterNaming('first', 'module-lesson')] });
    const editedMeanwhile = [chapterNaming('first', 'module-lesson'), chapterNaming('second', 'module-kept-lesson')];
    const result = await whileRowLocked(
      { table: 'course_modules', tenantId: ACME, id: 'cleaned-module' },
      () => deleteLesson(staff(ACME), { id: 'module-lesson' }, deps()),
      async (holder) => {
        await holder.query("UPDATE course_modules SET title = 'Renamed meanwhile', chapters = $1::jsonb WHERE tenant_id = $2 AND id = $3",
          [JSON.stringify(editedMeanwhile), ACME, 'cleaned-module']);
      },
    );
    expect(result).toMatchObject({ ok: true });
    expect(await moduleRow(ACME, 'cleaned-module')).toMatchObject({
      title: 'Renamed meanwhile', chapters: [chapterNaming('first'), chapterNaming('second', 'module-kept-lesson')],
    });
    expect((await versionsOf(ACME, 'course_module', 'cleaned-module')).map((row) => row.payload))
      .toMatchObject([{ title: 'Renamed meanwhile', chapters: editedMeanwhile }]);
  });

  it('a lesson deletion records no module version when an edit committed while it waited already removed the lesson', async () => {
    await seedLesson(ACME, 'module-removed-lesson');
    await seedModule(ACME, 'already-cleaned-module', { chapters: [chapterNaming('first', 'module-removed-lesson')] });
    const result = await whileRowLocked(
      { table: 'course_modules', tenantId: ACME, id: 'already-cleaned-module' },
      () => deleteLesson(staff(ACME), { id: 'module-removed-lesson' }, deps()),
      async (holder) => {
        await holder.query("UPDATE course_modules SET chapters = '[]'::jsonb WHERE tenant_id = $1 AND id = $2", [ACME, 'already-cleaned-module']);
      },
    );
    expect(result).toMatchObject({ ok: true });
    expect(await moduleRow(ACME, 'already-cleaned-module')).toMatchObject({ chapters: [] });
    expect(await versionsOf(ACME, 'course_module', 'already-cleaned-module')).toEqual([]);
  });

  it('a lesson deletion never returns a course that staff removed from the product while it waited', async () => {
    await seedCourse(ACME, 'granted-course');
    await seedCourse(ACME, 'removed-course');
    await seedLesson(ACME, 'granted-lesson');
    const narrowed: AccessItem[] = [{ level: 'lessons', courseId: 'granted-course', lessonIds: ['granted-lesson', 'other-lesson'] }];
    await seedProduct(ACME, 'cleaned-product', [...narrowed, { level: 'course', courseId: 'removed-course' }]);
    const result = await whileRowLocked(
      { table: 'products', tenantId: ACME, id: 'cleaned-product' },
      () => deleteLesson(staff(ACME), { id: 'granted-lesson' }, deps()),
      async (holder) => {
        await holder.query('UPDATE products SET access_items = $1::jsonb WHERE tenant_id = $2 AND id = $3', [JSON.stringify(narrowed), ACME, 'cleaned-product']);
      },
    );
    expect(result).toMatchObject({ ok: true });
    expect(await productRow(ACME, 'cleaned-product'))
      .toMatchObject({ accessItems: [{ level: 'lessons', courseId: 'granted-course', lessonIds: ['other-lesson'] }] });
    expect((await versionsOf(ACME, 'product', 'cleaned-product')).map((row) => row.payload)).toMatchObject([{ accessItems: narrowed }]);
  });

  it('a lesson deletion records no product version when staff removed the lesson while it waited', async () => {
    await seedCourse(ACME, 'emptied-course');
    await seedLesson(ACME, 'emptied-lesson');
    await seedProduct(ACME, 'emptied-product', [{ level: 'lessons', courseId: 'emptied-course', lessonIds: ['emptied-lesson'] }]);
    const result = await whileRowLocked(
      { table: 'products', tenantId: ACME, id: 'emptied-product' },
      () => deleteLesson(staff(ACME), { id: 'emptied-lesson' }, deps()),
      async (holder) => {
        await holder.query("UPDATE products SET access_items = '[]'::jsonb WHERE tenant_id = $1 AND id = $2", [ACME, 'emptied-product']);
      },
    );
    expect(result).toMatchObject({ ok: true });
    expect(await productRow(ACME, 'emptied-product')).toMatchObject({ accessItems: [] });
    expect(await versionsOf(ACME, 'product', 'emptied-product')).toEqual([]);
  });

  it('a lesson deletion removes the lesson from a product that also grants an archived course', async () => {
    await seedCourse(ACME, 'active-grant');
    await seedCourse(ACME, 'archived-grant', { archivedAt: now });
    await seedLesson(ACME, 'archived-list-lesson');
    await seedProduct(ACME, 'archived-list-product', [
      { level: 'lessons', courseId: 'active-grant', lessonIds: ['archived-list-lesson'] },
      { level: 'course', courseId: 'archived-grant' },
    ]);
    expect(await deleteLesson(staff(ACME), { id: 'archived-list-lesson' }, deps())).toMatchObject({ ok: true });
    expect(await productRow(ACME, 'archived-list-product')).toMatchObject({ accessItems: [{ level: 'course', courseId: 'archived-grant' }] });
  });

  it('an access list save records the list it replaced, not the list it read before waiting', async () => {
    await seedCourse(ACME, 'first-grant');
    await seedCourse(ACME, 'second-grant');
    await seedProduct(ACME, 'replaced-product');
    const committedMeanwhile: AccessItem[] = [{ level: 'course', courseId: 'first-grant' }];
    const result = await whileRowLocked(
      { table: 'products', tenantId: ACME, id: 'replaced-product' },
      () => updateProductAccessItems(staff(ACME), { id: 'replaced-product', accessItems: [{ level: 'course', courseId: 'second-grant' }] }, { ...deps(), lessons: createCourseLessonRepository(database.db), checkoutConsentDefinitions: { findById: async () => null } }),
      async (holder) => {
        await holder.query('UPDATE products SET access_items = $1::jsonb WHERE tenant_id = $2 AND id = $3', [JSON.stringify(committedMeanwhile), ACME, 'replaced-product']);
      },
    );
    expect(result).toMatchObject({ ok: true, value: { accessItems: [{ level: 'course', courseId: 'second-grant' }] } });
    expect((await versionsOf(ACME, 'product', 'replaced-product')).map((row) => row.payload)).toMatchObject([{ accessItems: committedMeanwhile }]);
  });

  it('a title edit keeps the VAT rate, price, access list and publication committed while it waited', async () => {
    await seedCourse(ACME, 'titled-course');
    await seedProduct(ACME, 'titled-product');
    const result = await whileRowLocked(
      { table: 'products', tenantId: ACME, id: 'titled-product' },
      () => updateProduct(staff(ACME), { id: 'titled-product', title: 'Renamed product' }, deps()),
      async (holder) => {
        await holder.query(`UPDATE products SET vat_rate = '8'::jsonb, description = 'Written meanwhile', price_cents = 2500, published = true,
          access_items = '[{"level":"course","courseId":"titled-course"}]'::jsonb WHERE tenant_id = $1 AND id = $2`, [ACME, 'titled-product']);
      },
    );
    const committedMeanwhile = {
      vatRate: 8, description: 'Written meanwhile', priceCents: 2500, published: true, accessItems: [{ level: 'course', courseId: 'titled-course' }],
    };
    expect(result).toMatchObject({ ok: true, value: { title: 'Renamed product', ...committedMeanwhile } });
    expect(await productRow(ACME, 'titled-product')).toMatchObject({ title: 'Renamed product', ...committedMeanwhile });
    expect((await versionsOf(ACME, 'product', 'titled-product')).map((row) => row.payload))
      .toMatchObject([{ title: 'Product titled-product', vatRate: 8, description: 'Written meanwhile' }]);
  });
});

describe('course writes write only what they change', () => {
  it('a failing course write of attach leaves the module unchanged', async () => {
    await seedCourse(ACME, 'failing-course');
    await seedModule(ACME, 'failing-module');
    const real = createCourseWriteTransaction(database.db);
    const failing: CourseWriteTransaction = {
      ...real,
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
      ...real,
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

  it('an id-only save keeps the stored lesson row byte for byte and records the previous version', async () => {
    await seedLesson(ACME, 'id-only-lesson', { name: '  Spaced name  ', contents: textBlocks('<p>Text</p>'), durationMinutes: 12 });
    const lesson = await lessonRow(ACME, 'id-only-lesson');
    const before = await contentVersion(ACME);
    expect(await updateLesson(staff(ACME), { id: 'id-only-lesson' }, deps())).toMatchObject({ ok: true, value: { name: 'Spaced name' } });
    expect(await lessonRow(ACME, 'id-only-lesson')).toEqual(lesson);
    expect((await versionsOf(ACME, 'course_lesson', 'id-only-lesson')).map((row) => row.payload)).toMatchObject([{ name: 'Spaced name', durationMinutes: 12 }]);
    expect(await contentVersion(ACME)).toBe(before);
  });

  it.each([
    ['name', { name: 'Renamed lesson' }],
    ['preview flag', { isPreview: false }],
    ['contents', { contents: textBlocks('<p>New text</p>') }],
    ['duration', { durationMinutes: 30 }],
    ['cleared duration', { durationMinutes: null }],
  ])('a lesson edit that sends only the %s writes only that column', async (label, change) => {
    const id = `single-field-${label}`;
    await seedLesson(ACME, id, { name: '  Spaced name  ', isPreview: true, contents: textBlocks('<p>Text</p>'), durationMinutes: 12 });
    const lesson = await lessonRow(ACME, id);
    const before = await contentVersion(ACME);
    expect(await updateLesson(staff(ACME), { id, ...change }, deps())).toMatchObject({ ok: true });
    expect(await lessonRow(ACME, id)).toEqual({ ...lesson, ...change });
    expect(await contentVersion(ACME)).toBe(before + 1);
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

  it('clearing the sales address stores null and keeps the other columns', async () => {
    await seedCourse(ACME, 'cleared-address', { salesUrl: 'https://courses.example.org/offer' });
    const course = await courseRow(ACME, 'cleared-address');
    expect(await updateCourse(staff(ACME), { id: 'cleared-address', salesUrl: null }, deps())).toMatchObject({ ok: true, value: { salesUrl: null } });
    expect(await courseRow(ACME, 'cleared-address')).toEqual({ ...course, salesUrl: null });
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
    await seedLesson(ACME, 'shared-lesson');
    await seedLesson(STUDIO, 'shared-lesson');
    await seedLesson(STUDIO, 'foreign-lesson');
    const holder = new pg.Client({ connectionString: database.url });
    await holder.connect();
    const bounded = () => deps(boundedLockWaits());
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM courses WHERE tenant_id = $1 FOR UPDATE', [STUDIO]);
      await holder.query('SELECT id FROM course_modules WHERE tenant_id = $1 FOR UPDATE', [STUDIO]);
      await holder.query('SELECT id FROM course_lessons WHERE tenant_id = $1 FOR UPDATE', [STUDIO]);
      expect(await updateLesson(staff(ACME), { id: 'shared-lesson', name: 'Acme only' }, bounded())).toMatchObject({ ok: true });
      expect(await updateLesson(staff(ACME), { id: 'foreign-lesson', name: 'Stolen' }, bounded())).toMatchObject({ ok: false, error: { code: 'not_found' } });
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
    expect(await lessonRow(ACME, 'shared-lesson')).toMatchObject({ name: 'Acme only' });
    expect(await lessonRow(STUDIO, 'shared-lesson')).toMatchObject({ name: 'Lesson shared-lesson' });
    expect(await lessonRow(STUDIO, 'foreign-lesson')).toMatchObject({ name: 'Lesson foreign-lesson' });
    expect(await versionsOf(ACME, 'course', 'shared-course')).toHaveLength(1);
    expect(await versionsOf(STUDIO, 'course', 'shared-course')).toEqual([]);
    expect(await versionsOf(STUDIO, 'course', 'studio-course')).toEqual([]);
    expect(await versionsOf(STUDIO, 'course_module', 'studio-module')).toEqual([]);
  });
});
