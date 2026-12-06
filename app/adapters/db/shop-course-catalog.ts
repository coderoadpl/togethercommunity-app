import { and, asc, eq, sql, type AnyColumn, type SQL } from 'drizzle-orm';

import type { ShopCourseCatalogPage, ShopCourseCatalogReader } from '#core/server/index.js';

import type { Db } from './client.js';
import { courseLessons, courseModules, courses, type coupons } from './schema.js';

type CatalogTable = typeof courses | typeof courseModules | typeof courseLessons | typeof coupons;

const ISO_INSTANT_PATTERN = sql.raw(`'^(?!0000)[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]+)?(Z|[+-](0[0-9]|1[0-4])(:?[0-5][0-9])?)$'`);

const guardedTimestamp = (createdAt: AnyColumn): SQL => {
  const year = sql`substr(${createdAt}, 1, 4)::int`;
  const lastDay = sql`case substr(${createdAt}, 6, 2) when '02' then case when ${year} % 4 = 0 and (${year} % 100 <> 0 or ${year} % 400 = 0) then 29 else 28 end when '04' then 30 when '06' then 30 when '09' then 30 when '11' then 30 else 31 end`;
  return sql`case when ${createdAt} ~ ${ISO_INSTANT_PATTERN} then case when substr(${createdAt}, 9, 2)::int <= ${lastDay} then ${createdAt}::timestamptz end end`;
};

const readableTimestamp = (table: CatalogTable): SQL => {
  const timestamp = guardedTimestamp(table.createdAt);
  return sql`case when ${timestamp} >= '0001-01-01T00:00:00Z'::timestamptz and ${timestamp} < '10000-01-01T00:00:00Z'::timestamptz then ${timestamp} end`;
};

export const instantOf = (table: CatalogTable): SQL<string | null> =>
  sql<string | null>`to_char(${readableTimestamp(table)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export const pageOrder = (table: CatalogTable): SQL[] => [sql`${readableTimestamp(table)} asc nulls last`, asc(table.id)];

export const afterPosition = (table: CatalogTable, page: ShopCourseCatalogPage): SQL | undefined => {
  if (page.after === null) return undefined;
  const timestamp = readableTimestamp(table);
  return sql`(${timestamp} is null or (${timestamp}, ${table.id}) > (${page.after.instant}::timestamptz, ${page.after.id}::text))`;
};

const textArray = (values: readonly string[]): SQL =>
  sql`array(select jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;

const existingIds = async (db: Db, tenantId: string, table: typeof courses | typeof courseLessons, ids: readonly string[]): Promise<string[]> => {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.tenantId, tenantId), sql`${table.id} = any(${textArray([...new Set(ids)])})`));
  return rows.map((row) => row.id);
};

const courseColumns = {
  id: courses.id,
  name: courses.name,
  publiclyVisible: courses.publiclyVisible,
  archivedAt: courses.archivedAt,
  createdAt: courses.createdAt,
  instant: instantOf(courses),
  storedModuleOrder: courses.moduleOrder,
};

const toStoredCourse = ({ archivedAt, ...row }: { id: string; name: string; publiclyVisible: boolean; archivedAt: string | null; createdAt: string; instant: string | null; storedModuleOrder: unknown }) => ({
  ...row,
  archived: archivedAt !== null,
});

const moduleColumns = {
  id: courseModules.id,
  title: courseModules.title,
  prefix: courseModules.prefix,
  storedCourseIds: courseModules.courseIds,
  storedChapters: courseModules.chapters,
  createdAt: courseModules.createdAt,
  instant: instantOf(courseModules),
};

const lessonColumns = {
  id: courseLessons.id,
  name: courseLessons.name,
  isPreview: courseLessons.isPreview,
  durationMinutes: courseLessons.durationMinutes,
  createdAt: courseLessons.createdAt,
  instant: instantOf(courseLessons),
  storedBlockTypes: sql<unknown>`case when jsonb_typeof("course_lessons"."contents") = 'array' then coalesce((select jsonb_agg(stored_block.block ->> 'type' order by stored_block.position) from jsonb_array_elements("course_lessons"."contents") with ordinality as stored_block(block, position)), '[]'::jsonb) end`,
  attachmentCount: sql<number>`(select count(*)::int from "lesson_attachments" as ready_attachment where ready_attachment."tenant_id" = "course_lessons"."tenant_id" and ready_attachment."lesson_id" = "course_lessons"."id" and ready_attachment."status" = 'ready')`,
};

export const createShopCourseCatalogReader = (db: Db): ShopCourseCatalogReader => ({
  listCourses: async (tenantId, page) => {
    const rows = await db
      .select(courseColumns)
      .from(courses)
      .where(and(eq(courses.tenantId, tenantId), afterPosition(courses, page)))
      .orderBy(...pageOrder(courses))
      .limit(page.limit);
    return rows.map(toStoredCourse);
  },
  findCourse: async (tenantId, id) => {
    const [row] = await db
      .select(courseColumns)
      .from(courses)
      .where(and(eq(courses.tenantId, tenantId), eq(courses.id, id)))
      .limit(1);
    return row === undefined ? null : toStoredCourse(row);
  },
  modulesOfCourses: async (tenantId, courseIds) => {
    if (courseIds.length === 0) return [];
    return db
      .select({ id: courseModules.id, instant: instantOf(courseModules), storedCourseIds: courseModules.courseIds })
      .from(courseModules)
      .where(and(
        eq(courseModules.tenantId, tenantId),
        sql`jsonb_typeof(${courseModules.courseIds}) = 'array'`,
        sql`${courseModules.courseIds} ?| ${textArray([...new Set(courseIds)])}`,
      ));
  },
  listModules: async (tenantId, page) => db
    .select(moduleColumns)
    .from(courseModules)
    .where(and(eq(courseModules.tenantId, tenantId), afterPosition(courseModules, page)))
    .orderBy(...pageOrder(courseModules))
    .limit(page.limit),
  listLessons: async (tenantId, page) => db
    .select(lessonColumns)
    .from(courseLessons)
    .where(and(eq(courseLessons.tenantId, tenantId), afterPosition(courseLessons, page)))
    .orderBy(...pageOrder(courseLessons))
    .limit(page.limit),
  findLesson: async (tenantId, id) => {
    const [row] = await db
      .select(lessonColumns)
      .from(courseLessons)
      .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, id)))
      .limit(1);
    return row ?? null;
  },
  existingCourseIds: async (tenantId, ids) => existingIds(db, tenantId, courses, ids),
  existingLessonIds: async (tenantId, ids) => existingIds(db, tenantId, courseLessons, ids),
});
