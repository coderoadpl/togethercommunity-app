import pg from 'pg';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildSnapshot, type Identity } from '#core/domain/index.js';
import type { CourseWriteTransaction } from '#core/server/index.js';
import { restoreContentVersion, type ContentRestoreDeps } from '#core/server/usecases/content-history.js';
import {
  archiveCourse,
  attachModuleToCourse,
  detachModuleFromCourse,
  updateCourse,
  updateModule,
} from '#core/server/usecases/course-management.js';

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
import { courseModules, courses, entityVersions, tenants } from './schema.js';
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
  fields: { name?: string; moduleOrder?: string[]; publiclyVisible?: boolean } = {},
): Promise<void> => {
  await database.db.insert(courses).values({
    id, tenantId, name: fields.name ?? `Course ${id}`, description: '', moduleOrder: fields.moduleOrder ?? [],
    publiclyVisible: fields.publiclyVisible ?? false, createdAt: now,
  });
};

const seedModule = async (tenantId: string, id: string, fields: { courseIds?: string[]; title?: string } = {}): Promise<void> => {
  await database.db.insert(courseModules).values({
    id, tenantId, courseIds: fields.courseIds ?? [], title: fields.title ?? `Module ${id}`, chapters: [], createdAt: now,
  });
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

const versionsOf = (entityId: string) =>
  database.db.select().from(entityVersions).where(eq(entityVersions.entityId, entityId));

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
  const holder = new pg.Client({ connectionString: database.url });
  await holder.connect();
  try {
    await holder.query('BEGIN');
    await holder.query(`SELECT id FROM ${lock.table} WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [lock.tenantId, lock.id]);
    const writer = start();
    const settled = writer.then(() => undefined, () => undefined);
    try {
      await waitForRowLock(holder);
      await concurrentChange(holder);
    } finally {
      await holder.query('COMMIT');
    }
    await settled;
    return await writer;
  } finally {
    await holder.end();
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
    expect((await versionsOf('edit-name')).map((row) => row.payload)).toMatchObject([{ name: 'Course edit-name', publiclyVisible: true }]);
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
    expect((await versionsOf('placed-module')).map((row) => row.payload)).toMatchObject([{ title: 'Module placed-module', courseIds: ['placed-course'] }]);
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
    expect((await versionsOf('archive-course')).map((row) => row.payload)).toMatchObject([{ name: 'Renamed meanwhile', archivedAt: null }]);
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
    expect(await versionsOf('archived-meanwhile')).toEqual([]);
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
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM courses WHERE tenant_id = $1 FOR UPDATE', [STUDIO]);
      await holder.query('SELECT id FROM course_modules WHERE tenant_id = $1 FOR UPDATE', [STUDIO]);
      expect(await updateCourse(staff(ACME), { id: 'shared-course', name: 'Acme only' }, deps())).toMatchObject({ ok: true });
      expect(await updateCourse(staff(ACME), { id: 'studio-course', name: 'Stolen' }, deps())).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(await updateModule(staff(ACME), { id: 'studio-module', title: 'Stolen' }, deps())).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(await attachModuleToCourse(staff(ACME), { courseId: 'shared-course', moduleId: 'studio-module' }, deps())).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(await detachModuleFromCourse(staff(ACME), { courseId: 'studio-course', moduleId: 'studio-module' }, deps())).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(await archiveCourse(staff(ACME), { courseId: 'studio-course' }, deps())).toMatchObject({ ok: false, error: { code: 'not_found' } });
    } finally {
      await holder.query('COMMIT');
      await holder.end();
    }
    expect(await courseRow(STUDIO, 'shared-course')).toMatchObject({ name: 'Course shared-course' });
    expect(await courseRow(STUDIO, 'studio-course')).toMatchObject({ name: 'Course studio-course', archivedAt: null });
    expect(await moduleRow(STUDIO, 'studio-module')).toMatchObject({ title: 'Module studio-module', courseIds: ['studio-course'] });
    expect(await courseRow(ACME, 'shared-course')).toMatchObject({ name: 'Acme only', moduleOrder: [] });
  });
});
