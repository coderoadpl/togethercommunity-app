import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { courseLessons, courseModules, courses, lessonAttachments, tenants } from './schema.js';
import { createShopCourseCatalogReader } from './shop-course-catalog.js';
import { createTestDatabase } from './test-database-name.js';

const ACME = 'acme';
const STUDIO = 'studio';
const AKADEMIA = 'akademia';
const T0 = '2026-11-01T00:00:00.000Z';
const T1 = '2026-11-02T00:00:00.000Z';
const T2 = '2026-11-03T00:00:00.000Z';
const I0 = '2026-11-01T00:00:00.000000Z';
const I1 = '2026-11-02T00:00:00.000000Z';
const I2 = '2026-11-03T00:00:00.000000Z';
const UNREADABLE_CREATED_AT = [
  'sentinel-created-at', '2026-02-30T00:00:00Z', '2026-11-01 00:00:00Z', '0000-01-01T00:00:00Z', '0001-01-01T00:30:00+01:00',
  '9999-12-31T23:59:59.9999999Z', '2026-11-01T24:00:00Z', '2026-11-01T00:00:60Z', '2026-13-01T00:00:00Z', '',
];

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let reader: ReturnType<typeof createShopCourseCatalogReader>;

const chapter = (id: string, lessonIds: string[]) => ({
  id, name: `Chapter ${id}`, contents: lessonIds.map((lessonId) => ({ id: `${id}-${lessonId}`, name: `Content ${lessonId}`, lessonId })),
});

beforeAll(async () => {
  database = await createTestDatabase(
    'together_shop_course_catalog_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/postgres',
  );
  reader = createShopCourseCatalogReader(database.db);
  const { db } = database;
  for (const id of [ACME, STUDIO, AKADEMIA]) await db.insert(tenants).values({ id, slug: id, name: 'Workspace', createdAt: T0 });
  await db.insert(courses).values([
    { id: 'course-private', tenantId: ACME, name: 'Private course', description: 'Hidden', imageUrl: 'https://cdn.example.test/cover.png', salesUrl: 'https://acme.example.test/buy', moduleOrder: ['module-b', 'module-studio', 'module-a'], publiclyVisible: false, archivedAt: T1, legacyId: 'legacy-1', createdAt: T0 },
    { id: 'course-public', tenantId: ACME, name: 'Public course', description: '', moduleOrder: [], publiclyVisible: true, createdAt: T0 },
    { id: 'course-later', tenantId: ACME, name: 'Later course', description: '', createdAt: T1 },
    { id: 'course-private', tenantId: STUDIO, name: 'Studio course', description: 'Studio', createdAt: T0 },
    { id: 'course-studio-only', tenantId: STUDIO, name: 'Studio only', description: '', createdAt: T0 },
    { id: 'course-b', tenantId: AKADEMIA, name: 'Milliseconds', description: '', createdAt: '2026-11-01T00:00:00.000Z' },
    { id: 'course-a', tenantId: AKADEMIA, name: 'Whole seconds', description: '', createdAt: '2026-11-01T00:00:00Z' },
    { id: 'course-0', tenantId: AKADEMIA, name: 'Offset', description: '', createdAt: '2026-11-01T01:00:00+01:00' },
    { id: 'course-c', tenantId: AKADEMIA, name: 'Half a second', description: '', createdAt: '2026-11-01T00:00:00.5Z' },
    { id: 'course-d', tenantId: AKADEMIA, name: 'Nanoseconds', description: '', createdAt: '2026-11-01T00:00:01.123456789Z' },
    ...UNREADABLE_CREATED_AT.map((createdAt, index) => ({ id: `course-unreadable-${String(index)}`, tenantId: STUDIO, name: 'Unreadable', description: '', createdAt })),
  ]);
  await db.insert(courseModules).values([
    { id: 'module-a', tenantId: ACME, courseIds: ['course-private', 'course-public'], title: 'Basics', prefix: 'Part 1', chapters: [chapter('chapter-1', ['lesson-paid', 'lesson-studio-only'])], createdAt: T0 },
    { id: 'module-b', tenantId: ACME, courseIds: ['course-private', 'course-studio-only'], title: 'Advanced', prefix: null, chapters: [], createdAt: T1 },
    { id: 'module-free', tenantId: ACME, courseIds: [], title: 'Unattached', prefix: null, chapters: [], legacyId: 'legacy-module', createdAt: T2 },
    { id: 'module-studio', tenantId: STUDIO, courseIds: ['course-private'], title: 'Studio module', prefix: null, chapters: [chapter('chapter-s', ['lesson-paid'])], createdAt: T0 },
    { id: 'module-keyed', tenantId: ACME, courseIds: [], title: 'Keyed', prefix: null, chapters: [], createdAt: T2 },
    { id: 'module-text', tenantId: ACME, courseIds: [], title: 'Text', prefix: null, chapters: [], createdAt: T2 },
    { id: 'module-undated', tenantId: ACME, courseIds: ['course-private'], title: 'Undated', prefix: null, chapters: [], createdAt: 'not a time' },
  ]);
  await db.execute(sql`update course_modules set course_ids = '{"course-private": true}'::jsonb where tenant_id = ${ACME} and id = 'module-keyed'`);
  await db.execute(sql`update course_modules set course_ids = '"course-private"'::jsonb where tenant_id = ${ACME} and id = 'module-text'`);
  await db.insert(courseLessons).values([
    {
      id: 'lesson-paid', tenantId: ACME, name: 'Paid lesson', isPreview: false, durationMinutes: 12, legacyId: 'legacy-lesson', createdAt: T0,
      contents: [
        { type: 'video', storageKey: 'videos/secret.mp4', streamVideoId: 'stream-1', streamLibraryId: 'library-1' },
        { type: 'html', html: '<p>Paid body</p>' },
        { type: 'link', url: 'https://docs.example.test/signed?token=abc', description: 'Notes' },
      ],
    },
    { id: 'lesson-unplaced', tenantId: ACME, name: 'Unplaced lesson', isPreview: true, contents: [], createdAt: T0 },
    { id: 'lesson-paid', tenantId: STUDIO, name: 'Studio lesson', contents: [{ type: 'html', html: '<p>Studio</p>' }], createdAt: T0 },
    { id: 'lesson-studio-only', tenantId: STUDIO, name: 'Studio only lesson', contents: [], createdAt: T0 },
    { id: 'lesson-scalar', tenantId: AKADEMIA, name: 'Scalar blocks', contents: [], createdAt: T0 },
    { id: 'lesson-untyped', tenantId: AKADEMIA, name: 'Untyped block', contents: [], createdAt: T0 },
  ]);
  await db.execute(sql`update course_lessons set contents = '"not a list"'::jsonb where tenant_id = ${AKADEMIA} and id = 'lesson-scalar'`);
  await db.execute(sql`update course_lessons set contents = '[{"type": "html"}, {"html": "<p>x</p>"}, "loose"]'::jsonb where tenant_id = ${AKADEMIA} and id = 'lesson-untyped'`);
  await db.insert(lessonAttachments).values([
    { id: 'attachment-ready-1', tenantId: ACME, lessonId: 'lesson-paid', fileName: 'workbook.pdf', contentType: 'application/pdf', sizeBytes: 10, storageKey: 'lesson-attachments/a1', status: 'ready', createdAt: T0 },
    { id: 'attachment-ready-2', tenantId: ACME, lessonId: 'lesson-paid', fileName: 'slides.pdf', contentType: 'application/pdf', sizeBytes: 10, storageKey: 'lesson-attachments/a2', status: 'ready', createdAt: T0 },
    { id: 'attachment-pending', tenantId: ACME, lessonId: 'lesson-paid', fileName: 'draft.pdf', contentType: 'application/pdf', sizeBytes: 10, storageKey: 'lesson-attachments/a3', status: 'pending', createdAt: T0 },
    { id: 'attachment-studio', tenantId: STUDIO, lessonId: 'lesson-paid', fileName: 'studio.pdf', contentType: 'application/pdf', sizeBytes: 10, storageKey: 'lesson-attachments/s1', status: 'ready', createdAt: T0 },
  ]);
}, 120_000);

afterAll(async () => { await database?.close(); });

const positions = (rows: readonly { id: string; instant: string | null }[]) => rows.map((row) => ({ id: row.id, instant: row.instant }));

describe('shop course catalog pages', () => {
  it('list the rows of the workspace only, by creation instant then id, with the instant in one canonical form', async () => {
    expect(positions(await reader.listCourses(ACME, { after: null, limit: 10 }))).toEqual([
      { id: 'course-private', instant: I0 }, { id: 'course-public', instant: I0 }, { id: 'course-later', instant: I1 },
    ]);
    expect(positions(await reader.listModules(ACME, { after: null, limit: 10 }))).toEqual([
      { id: 'module-a', instant: I0 }, { id: 'module-b', instant: I1 }, { id: 'module-free', instant: I2 },
      { id: 'module-keyed', instant: I2 }, { id: 'module-text', instant: I2 }, { id: 'module-undated', instant: null },
    ]);
    expect(positions(await reader.listLessons(ACME, { after: null, limit: 10 }))).toEqual([
      { id: 'lesson-paid', instant: I0 }, { id: 'lesson-unplaced', instant: I0 },
    ]);
  });

  it('continue after a position with a tied instant by id, and read no more rows than asked', async () => {
    expect(positions(await reader.listCourses(ACME, { after: { instant: I0, id: 'course-private' }, limit: 10 })))
      .toEqual([{ id: 'course-public', instant: I0 }, { id: 'course-later', instant: I1 }]);
    expect(positions(await reader.listCourses(ACME, { after: { instant: I0, id: 'course-public' }, limit: 1 })))
      .toEqual([{ id: 'course-later', instant: I1 }]);
  });

  it('order one instant written with another precision or offset as the same time, and round a long fraction to one canonical instant', async () => {
    const all = await reader.listCourses(AKADEMIA, { after: null, limit: 10 });
    expect(positions(all)).toEqual([
      { id: 'course-0', instant: I0 }, { id: 'course-a', instant: I0 }, { id: 'course-b', instant: I0 },
      { id: 'course-c', instant: '2026-11-01T00:00:00.500000Z' }, { id: 'course-d', instant: '2026-11-01T00:00:01.123457Z' },
    ]);
    const walked: string[] = [];
    let after: { instant: string; id: string } | null = null;
    for (;;) {
      const [next]: { instant: string | null; id: string }[] = await reader.listCourses(AKADEMIA, { after, limit: 1 });
      if (next?.instant === undefined || next.instant === null) break;
      walked.push(next.id);
      after = { instant: next.instant, id: next.id };
    }
    expect(walked).toEqual(['course-0', 'course-a', 'course-b', 'course-c', 'course-d']);
  });

  it('read a creation time that is not a timestamp of the years 0001 to 9999 as no instant, after every other row, by id, without failing', async () => {
    const unreadable = UNREADABLE_CREATED_AT.map((_, index) => `course-unreadable-${String(index)}`).sort();
    const all = await reader.listCourses(STUDIO, { after: null, limit: 20 });
    expect(positions(all)).toEqual([
      { id: 'course-private', instant: I0 }, { id: 'course-studio-only', instant: I0 },
      ...unreadable.map((id) => ({ id, instant: null })),
    ]);
    expect(all.find((row) => row.id === 'course-unreadable-0')?.createdAt).toBe('sentinel-created-at');
    expect(positions(await reader.listCourses(STUDIO, { after: { instant: I0, id: 'course-studio-only' }, limit: 20 })))
      .toEqual(unreadable.map((id) => ({ id, instant: null })));
    expect(await reader.findCourse(STUDIO, 'course-unreadable-0')).toMatchObject({ instant: null, createdAt: 'sentinel-created-at' });
  });

  it('read only the projected columns of a course row', async () => {
    expect((await reader.listCourses(ACME, { after: null, limit: 1 }))[0]).toEqual({
      id: 'course-private', name: 'Private course', publiclyVisible: false, archived: true, createdAt: T0, instant: I0,
      storedModuleOrder: ['module-b', 'module-studio', 'module-a'],
    });
  });

  it('read a module with its stored references as stored', async () => {
    expect((await reader.listModules(ACME, { after: null, limit: 1 }))[0]).toEqual({
      id: 'module-a', title: 'Basics', prefix: 'Part 1', storedCourseIds: ['course-private', 'course-public'],
      storedChapters: [chapter('chapter-1', ['lesson-paid', 'lesson-studio-only'])], createdAt: T0, instant: I0,
    });
  });
});

describe('shop course catalog rows', () => {
  it('find a course of the workspace, never one of another workspace', async () => {
    expect(await reader.findCourse(ACME, 'course-private')).toEqual({
      id: 'course-private', name: 'Private course', publiclyVisible: false, archived: true, createdAt: T0, instant: I0,
      storedModuleOrder: ['module-b', 'module-studio', 'module-a'],
    });
    expect(await reader.findCourse(STUDIO, 'course-public')).toBeNull();
    expect(await reader.findCourse(ACME, 'course-missing')).toBeNull();
  });

  it('read the modules of the workspace whose stored course list names one of the courses, in one statement', async () => {
    const attached = await reader.modulesOfCourses(ACME, ['course-private', 'course-later']);
    expect([...attached].sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'module-a', instant: I0, storedCourseIds: ['course-private', 'course-public'] },
      { id: 'module-b', instant: I1, storedCourseIds: ['course-private', 'course-studio-only'] },
      { id: 'module-undated', instant: null, storedCourseIds: ['course-private'] },
    ]);
    expect((await reader.modulesOfCourses(STUDIO, ['course-private'])).map((module) => module.id)).toEqual(['module-studio']);
    expect(await reader.modulesOfCourses(ACME, ['course-later'])).toEqual([]);
    expect(await reader.modulesOfCourses(ACME, [])).toEqual([]);
  });

  it('name the block types of a lesson in order and count only its ready attachments', async () => {
    expect(await reader.findLesson(ACME, 'lesson-paid')).toEqual({
      id: 'lesson-paid', name: 'Paid lesson', isPreview: false, durationMinutes: 12, createdAt: T0, instant: I0, storedBlockTypes: ['video', 'html', 'link'], attachmentCount: 2,
    });
    expect(await reader.findLesson(ACME, 'lesson-unplaced')).toEqual({
      id: 'lesson-unplaced', name: 'Unplaced lesson', isPreview: true, durationMinutes: null, createdAt: T0, instant: I0, storedBlockTypes: [], attachmentCount: 0,
    });
    expect(await reader.findLesson(STUDIO, 'lesson-paid')).toEqual({
      id: 'lesson-paid', name: 'Studio lesson', isPreview: false, durationMinutes: null, createdAt: T0, instant: I0, storedBlockTypes: ['html'], attachmentCount: 1,
    });
    expect(await reader.findLesson(STUDIO, 'lesson-unplaced')).toBeNull();
    expect(await reader.listLessons(ACME, { after: null, limit: 10 })).toEqual([
      await reader.findLesson(ACME, 'lesson-paid'), await reader.findLesson(ACME, 'lesson-unplaced'),
    ]);
  });

  it('read stored blocks that are not a list, or a block without a type, without failing', async () => {
    expect(await reader.findLesson(AKADEMIA, 'lesson-scalar')).toMatchObject({ storedBlockTypes: null });
    expect(await reader.findLesson(AKADEMIA, 'lesson-untyped')).toMatchObject({ storedBlockTypes: ['html', null, null] });
    expect((await reader.listLessons(AKADEMIA, { after: null, limit: 10 })).map((row) => row.storedBlockTypes)).toEqual([null, ['html', null, null]]);
  });

  it('confirm only the course and lesson ids of the workspace, not ids that exist only in another workspace', async () => {
    expect((await reader.existingCourseIds(ACME, ['course-private', 'course-studio-only', 'course-gone', 'course-private'])).sort()).toEqual(['course-private']);
    expect(await reader.existingCourseIds(STUDIO, ['course-private', 'course-studio-only'])).toHaveLength(2);
    expect(await reader.existingLessonIds(ACME, ['lesson-paid', 'lesson-studio-only'])).toEqual(['lesson-paid']);
    expect(await reader.existingLessonIds(ACME, [])).toEqual([]);
  });
});
