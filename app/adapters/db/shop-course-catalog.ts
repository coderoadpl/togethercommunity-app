import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import type {
  ShopCourseCatalogCourseRow,
  ShopCourseCatalogLessonRow,
  ShopCourseCatalogModuleRef,
  ShopCourseCatalogModuleRow,
  ShopCourseCatalogPage,
  ShopCourseCatalogReader,
} from '#core/server/index.js';

import type { Db } from './client.js';
import { courseLessons, courseModules, courses } from './schema.js';

const after = (createdAt: AnyPgColumn, id: AnyPgColumn, page: ShopCourseCatalogPage): SQL | undefined =>
  page.after === null ? undefined : sql`(${createdAt}, ${id}) > (${page.after.createdAt}::text, ${page.after.id}::text)`;

const textArray = (values: readonly string[]): SQL =>
  sql`array(select jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;

const courseColumns = {
  id: courses.id,
  name: courses.name,
  description: courses.description,
  publiclyVisible: courses.publiclyVisible,
  archivedAt: courses.archivedAt,
  createdAt: courses.createdAt,
  moduleOrder: courses.moduleOrder,
};

interface CourseColumns {
  id: string;
  name: string;
  description: string;
  publiclyVisible: boolean;
  archivedAt: string | null;
  createdAt: string;
  moduleOrder: string[];
}

const modulesAttachedTo = async (db: Db, tenantId: string, courseIds: readonly string[]): Promise<ShopCourseCatalogModuleRef[]> =>
  courseIds.length === 0
    ? []
    : db
        .select({ id: courseModules.id, courseIds: courseModules.courseIds, createdAt: courseModules.createdAt })
        .from(courseModules)
        .where(and(eq(courseModules.tenantId, tenantId), sql`${courseModules.courseIds} ?| ${textArray(courseIds)}`));

const withModules = async (db: Db, tenantId: string, rows: readonly CourseColumns[]): Promise<ShopCourseCatalogCourseRow[]> => {
  const modules = await modulesAttachedTo(db, tenantId, rows.map((row) => row.id));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    publiclyVisible: row.publiclyVisible,
    archived: row.archivedAt !== null,
    createdAt: row.createdAt,
    moduleOrder: row.moduleOrder,
    modules: modules.filter((module) => module.courseIds.includes(row.id)),
  }));
};

const existingIds = async (
  db: Db,
  tenantId: string,
  table: typeof courses | typeof courseLessons,
  ids: readonly string[],
): Promise<Set<string>> => {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.tenantId, tenantId), sql`${table.id} = any(${textArray([...new Set(ids)])})`));
  return new Set(rows.map((row) => row.id));
};

const blockTypes = sql<string[]>`coalesce((select jsonb_agg(stored_block.block ->> 'type' order by stored_block.position) from jsonb_array_elements("course_lessons"."contents") with ordinality as stored_block(block, position)), '[]'::jsonb)`;

const readyAttachmentCount = sql<number>`(select count(*)::int from "lesson_attachments" as ready_attachment where ready_attachment."tenant_id" = "course_lessons"."tenant_id" and ready_attachment."lesson_id" = "course_lessons"."id" and ready_attachment."status" = 'ready')`;

const lessonColumns = {
  id: courseLessons.id,
  name: courseLessons.name,
  isPreview: courseLessons.isPreview,
  durationMinutes: courseLessons.durationMinutes,
  createdAt: courseLessons.createdAt,
  blocks: blockTypes,
  attachmentCount: readyAttachmentCount,
};

export const createShopCourseCatalogReader = (db: Db): ShopCourseCatalogReader => ({
  listCourses: async (tenantId, page) => {
    const rows = await db
      .select(courseColumns)
      .from(courses)
      .where(and(eq(courses.tenantId, tenantId), after(courses.createdAt, courses.id, page)))
      .orderBy(asc(courses.createdAt), asc(courses.id))
      .limit(page.limit);
    return withModules(db, tenantId, rows);
  },
  findCourse: async (tenantId, id) => {
    const rows = await db
      .select(courseColumns)
      .from(courses)
      .where(and(eq(courses.tenantId, tenantId), eq(courses.id, id)))
      .limit(1);
    return (await withModules(db, tenantId, rows))[0] ?? null;
  },
  listModules: async (tenantId, page) => {
    const rows = await db
      .select({
        id: courseModules.id,
        title: courseModules.title,
        prefix: courseModules.prefix,
        courseIds: courseModules.courseIds,
        chapters: courseModules.chapters,
        createdAt: courseModules.createdAt,
      })
      .from(courseModules)
      .where(and(eq(courseModules.tenantId, tenantId), after(courseModules.createdAt, courseModules.id, page)))
      .orderBy(asc(courseModules.createdAt), asc(courseModules.id))
      .limit(page.limit);
    const knownCourses = await existingIds(db, tenantId, courses, rows.flatMap((row) => row.courseIds));
    const knownLessons = await existingIds(db, tenantId, courseLessons, rows.flatMap((row) =>
      row.chapters.flatMap((chapter) => chapter.contents.map((content) => content.lessonId))));
    return rows.map((row): ShopCourseCatalogModuleRow => ({
      id: row.id,
      title: row.title,
      prefix: row.prefix,
      courseIds: row.courseIds.filter((courseId) => knownCourses.has(courseId)),
      chapters: row.chapters.map((chapter) => ({
        id: chapter.id,
        name: chapter.name,
        lessonIds: chapter.contents.map((content) => content.lessonId).filter((lessonId) => knownLessons.has(lessonId)),
      })),
      createdAt: row.createdAt,
    }));
  },
  listLessons: async (tenantId, page): Promise<ShopCourseCatalogLessonRow[]> => {
    const lessonPage = db.$with('shop_lesson_page').as(
      db
        .select({ pageTenantId: sql<string>`${courseLessons.tenantId}`.as('page_tenant_id'), pageId: sql<string>`${courseLessons.id}`.as('page_id') })
        .from(courseLessons)
        .where(and(eq(courseLessons.tenantId, tenantId), after(courseLessons.createdAt, courseLessons.id, page)))
        .orderBy(asc(courseLessons.createdAt), asc(courseLessons.id))
        .limit(page.limit),
    );
    return db
      .with(lessonPage)
      .select(lessonColumns)
      .from(lessonPage)
      .innerJoin(courseLessons, and(eq(courseLessons.tenantId, lessonPage.pageTenantId), eq(courseLessons.id, lessonPage.pageId)))
      .where(eq(courseLessons.tenantId, tenantId))
      .orderBy(asc(courseLessons.createdAt), asc(courseLessons.id));
  },
  findLesson: async (tenantId, id) => {
    const rows = await db
      .select(lessonColumns)
      .from(courseLessons)
      .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, id)))
      .limit(1);
    return rows[0] ?? null;
  },
});
