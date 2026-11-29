import { and, asc, eq, sql, type SQL } from 'drizzle-orm';

import type { ShopCourseCatalogPosition } from '#core/domain/index.js';
import type { ShopCourseCatalogPage, ShopCourseCatalogReader } from '#core/server/index.js';

import type { Db } from './client.js';
import { courseLessons, courseModules, courses } from './schema.js';

type CatalogTable = typeof courses | typeof courseModules | typeof courseLessons;

const instantOf = (table: CatalogTable): SQL<string> =>
  sql<string>`to_char(${table.createdAt}::timestamptz at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const after = (table: CatalogTable, page: ShopCourseCatalogPage): SQL | undefined =>
  page.after === null
    ? undefined
    : sql`(${table.createdAt}::timestamptz, ${table.id}) > (${page.after.instant}::timestamptz, ${page.after.id}::text)`;

const textArray = (values: readonly string[]): SQL =>
  sql`array(select jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;

const positionsOf = async (db: Db, table: CatalogTable, tenantId: string, page: ShopCourseCatalogPage): Promise<ShopCourseCatalogPosition[]> =>
  db
    .select({ id: table.id, instant: instantOf(table) })
    .from(table)
    .where(and(eq(table.tenantId, tenantId), after(table, page)))
    .orderBy(sql`${table.createdAt}::timestamptz`, asc(table.id))
    .limit(page.limit);

const existingIds = async (db: Db, tenantId: string, table: typeof courses | typeof courseLessons, ids: readonly string[]): Promise<string[]> => {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.tenantId, tenantId), sql`${table.id} = any(${textArray([...new Set(ids)])})`));
  return rows.map((row) => row.id);
};

const storedBlockTypes = sql<unknown>`case when jsonb_typeof("course_lessons"."contents") = 'array' then coalesce((select jsonb_agg(stored_block.block ->> 'type' order by stored_block.position) from jsonb_array_elements("course_lessons"."contents") with ordinality as stored_block(block, position)), '[]'::jsonb) end`;

const readyAttachmentCount = sql<number>`(select count(*)::int from "lesson_attachments" as ready_attachment where ready_attachment."tenant_id" = "course_lessons"."tenant_id" and ready_attachment."lesson_id" = "course_lessons"."id" and ready_attachment."status" = 'ready')`;

export const createShopCourseCatalogReader = (db: Db): ShopCourseCatalogReader => ({
  listCoursePositions: async (tenantId, page) => positionsOf(db, courses, tenantId, page),
  findCourse: async (tenantId, id) => {
    const [row] = await db
      .select({
        id: courses.id,
        name: courses.name,
        publiclyVisible: courses.publiclyVisible,
        archivedAt: courses.archivedAt,
        createdAt: courses.createdAt,
        storedModuleOrder: courses.moduleOrder,
      })
      .from(courses)
      .where(and(eq(courses.tenantId, tenantId), eq(courses.id, id)))
      .limit(1);
    if (row === undefined) return null;
    const attachedModules = await db
      .select({ id: courseModules.id, courseIds: courseModules.courseIds, createdAt: courseModules.createdAt })
      .from(courseModules)
      .where(and(eq(courseModules.tenantId, tenantId), sql`${courseModules.courseIds} ? ${id}`));
    return {
      id: row.id,
      name: row.name,
      publiclyVisible: row.publiclyVisible,
      archived: row.archivedAt !== null,
      createdAt: row.createdAt,
      storedModuleOrder: row.storedModuleOrder,
      attachedModules,
    };
  },
  listModulePositions: async (tenantId, page) => positionsOf(db, courseModules, tenantId, page),
  findModule: async (tenantId, id) => {
    const [row] = await db
      .select({
        id: courseModules.id,
        title: courseModules.title,
        prefix: courseModules.prefix,
        storedCourseIds: courseModules.courseIds,
        storedChapters: courseModules.chapters,
        createdAt: courseModules.createdAt,
      })
      .from(courseModules)
      .where(and(eq(courseModules.tenantId, tenantId), eq(courseModules.id, id)))
      .limit(1);
    return row ?? null;
  },
  listLessonPositions: async (tenantId, page) => positionsOf(db, courseLessons, tenantId, page),
  findLesson: async (tenantId, id) => {
    const [row] = await db
      .select({
        id: courseLessons.id,
        name: courseLessons.name,
        isPreview: courseLessons.isPreview,
        durationMinutes: courseLessons.durationMinutes,
        createdAt: courseLessons.createdAt,
        storedBlockTypes,
        attachmentCount: readyAttachmentCount,
      })
      .from(courseLessons)
      .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, id)))
      .limit(1);
    return row ?? null;
  },
  existingCourseIds: async (tenantId, ids) => existingIds(db, tenantId, courses, ids),
  existingLessonIds: async (tenantId, ids) => existingIds(db, tenantId, courseLessons, ids),
});
