import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { courseLessons, courseModules, courses, lessonAttachments, tenants } from './schema.js';
import { createShopCourseCatalogReader } from './shop-course-catalog.js';
import { createTestDatabase } from './test-database-name.js';

const ACME = 'acme';
const STUDIO = 'studio';
const T0 = '2026-11-01T00:00:00.000Z';
const T1 = '2026-11-02T00:00:00.000Z';
const T2 = '2026-11-03T00:00:00.000Z';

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
  for (const id of [ACME, STUDIO]) await db.insert(tenants).values({ id, slug: id, name: 'Workspace', createdAt: T0 });
  await db.insert(courses).values([
    { id: 'course-private', tenantId: ACME, name: 'Private course', description: 'Hidden', imageUrl: 'https://cdn.example.test/cover.png', salesUrl: 'https://acme.example.test/buy', moduleOrder: ['module-b', 'module-studio', 'module-a'], publiclyVisible: false, archivedAt: T1, legacyId: 'legacy-1', createdAt: T0 },
    { id: 'course-public', tenantId: ACME, name: 'Public course', description: '', moduleOrder: [], publiclyVisible: true, createdAt: T0 },
    { id: 'course-later', tenantId: ACME, name: 'Later course', description: '', createdAt: T1 },
    { id: 'course-private', tenantId: STUDIO, name: 'Studio course', description: 'Studio', createdAt: T0 },
  ]);
  await db.insert(courseModules).values([
    { id: 'module-a', tenantId: ACME, courseIds: ['course-private', 'course-public'], title: 'Basics', prefix: 'Part 1', chapters: [chapter('chapter-1', ['lesson-paid', 'lesson-gone'])], createdAt: T0 },
    { id: 'module-b', tenantId: ACME, courseIds: ['course-private', 'course-gone'], title: 'Advanced', prefix: null, chapters: [], createdAt: T1 },
    { id: 'module-free', tenantId: ACME, courseIds: [], title: 'Unattached', prefix: null, chapters: [], legacyId: 'legacy-module', createdAt: T2 },
    { id: 'module-studio', tenantId: STUDIO, courseIds: ['course-private'], title: 'Studio module', prefix: null, chapters: [chapter('chapter-s', ['lesson-paid'])], createdAt: T0 },
  ]);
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
  ]);
  await db.insert(lessonAttachments).values([
    { id: 'attachment-ready-1', tenantId: ACME, lessonId: 'lesson-paid', fileName: 'workbook.pdf', contentType: 'application/pdf', sizeBytes: 10, storageKey: 'lesson-attachments/a1', status: 'ready', createdAt: T0 },
    { id: 'attachment-ready-2', tenantId: ACME, lessonId: 'lesson-paid', fileName: 'slides.pdf', contentType: 'application/pdf', sizeBytes: 10, storageKey: 'lesson-attachments/a2', status: 'ready', createdAt: T0 },
    { id: 'attachment-pending', tenantId: ACME, lessonId: 'lesson-paid', fileName: 'draft.pdf', contentType: 'application/pdf', sizeBytes: 10, storageKey: 'lesson-attachments/a3', status: 'pending', createdAt: T0 },
    { id: 'attachment-studio', tenantId: STUDIO, lessonId: 'lesson-paid', fileName: 'studio.pdf', contentType: 'application/pdf', sizeBytes: 10, storageKey: 'lesson-attachments/s1', status: 'ready', createdAt: T0 },
  ]);
}, 120_000);

afterAll(async () => { await database?.close(); });

describe('shop course catalog reader', () => {
  it('lists the courses of the workspace only, in creation then id order, with the modules attached to each', async () => {
    const rows = await reader.listCourses(ACME, { after: null, limit: 10 });
    expect(rows.map((row) => row.id)).toEqual(['course-private', 'course-public', 'course-later']);
    expect(rows[0]).toEqual({
      id: 'course-private', name: 'Private course', description: 'Hidden', publiclyVisible: false, archived: true, createdAt: T0,
      moduleOrder: ['module-b', 'module-studio', 'module-a'],
      modules: [
        { id: 'module-a', courseIds: ['course-private', 'course-public'], createdAt: T0 },
        { id: 'module-b', courseIds: ['course-private', 'course-gone'], createdAt: T1 },
      ],
    });
    expect(rows[2]?.modules).toEqual([]);
  });

  it('continues after a position with a tied creation time by id', async () => {
    expect((await reader.listCourses(ACME, { after: { createdAt: T0, id: 'course-private' }, limit: 10 })).map((row) => row.id))
      .toEqual(['course-public', 'course-later']);
    expect((await reader.listCourses(ACME, { after: { createdAt: T0, id: 'course-public' }, limit: 1 })).map((row) => row.id))
      .toEqual(['course-later']);
  });

  it('finds a course of the workspace and never one of another workspace', async () => {
    expect((await reader.findCourse(STUDIO, 'course-private'))?.name).toBe('Studio course');
    expect((await reader.findCourse(STUDIO, 'course-public'))).toBeNull();
    expect((await reader.findCourse(ACME, 'course-missing'))).toBeNull();
  });

  it('lists every module, unattached ones included, with only the course and lesson ids of the workspace', async () => {
    expect(await reader.listModules(ACME, { after: null, limit: 10 })).toEqual([
      { id: 'module-a', title: 'Basics', prefix: 'Part 1', courseIds: ['course-private', 'course-public'], chapters: [{ id: 'chapter-1', name: 'Chapter chapter-1', lessonIds: ['lesson-paid'] }], createdAt: T0 },
      { id: 'module-b', title: 'Advanced', prefix: null, courseIds: ['course-private'], chapters: [], createdAt: T1 },
      { id: 'module-free', title: 'Unattached', prefix: null, courseIds: [], chapters: [], createdAt: T2 },
    ]);
  });

  it('names the block types of a lesson in order and counts only its ready attachments', async () => {
    expect(await reader.listLessons(ACME, { after: null, limit: 10 })).toEqual([
      { id: 'lesson-paid', name: 'Paid lesson', isPreview: false, durationMinutes: 12, createdAt: T0, blocks: ['video', 'html', 'link'], attachmentCount: 2 },
      { id: 'lesson-unplaced', name: 'Unplaced lesson', isPreview: true, durationMinutes: null, createdAt: T0, blocks: [], attachmentCount: 0 },
    ]);
    expect(await reader.findLesson(STUDIO, 'lesson-paid')).toEqual({
      id: 'lesson-paid', name: 'Studio lesson', isPreview: false, durationMinutes: null, createdAt: T0, blocks: ['html'], attachmentCount: 1,
    });
    expect(await reader.findLesson(STUDIO, 'lesson-unplaced')).toBeNull();
  });

  it('reads the stored blocks of the lessons of its page only', async () => {
    await database.db.insert(courseLessons).values({ id: 'lesson-broken', tenantId: ACME, name: 'Broken blocks', contents: [], createdAt: T2 });
    await database.db.execute(sql`update course_lessons set contents = '"not an array"'::jsonb where tenant_id = ${ACME} and id = 'lesson-broken'`);
    try {
      expect((await reader.listLessons(ACME, { after: null, limit: 2 })).map((row) => row.id)).toEqual(['lesson-paid', 'lesson-unplaced']);
      await expect(reader.listLessons(ACME, { after: null, limit: 3 })).rejects.toThrow();
    } finally {
      await database.db.execute(sql`delete from course_lessons where tenant_id = ${ACME} and id = 'lesson-broken'`);
    }
  });
});
