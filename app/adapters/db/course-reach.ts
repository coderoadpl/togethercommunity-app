import { and, asc, eq, isNull, ne, sql, type SQL } from 'drizzle-orm';

import type { CourseReachRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { insertEntityVersion } from './entity-versions.js';
import { parseCourse } from './repositories.js';
import { courseLessons, courseModules, courses } from './schema.js';

export const placesCourse = (courseId: string): SQL => sql`${courseModules.courseIds} @> ${JSON.stringify([courseId])}::jsonb`;

const lessonIdsPlacedIn = (tenantId: string, courseId: SQL): SQL => sql`(
  select content.value->>'lessonId' as lesson_id
  from ${courseModules} as source_module
  cross join lateral jsonb_array_elements(source_module.chapters) as chapter(value)
  cross join lateral jsonb_array_elements(coalesce(chapter.value->'contents', '[]'::jsonb)) as content(value)
  where source_module.tenant_id = ${tenantId} and source_module.course_ids @> jsonb_build_array(${courseId})
)`;

const placementCount = sql<number>`(
  select count(*)::int
  from jsonb_array_elements(${courseModules.chapters}) as chapter(value)
  cross join lateral jsonb_array_elements(coalesce(chapter.value->'contents', '[]'::jsonb)) as content(value)
)`;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];

export const createCourseReachRepository = (db: Db): CourseReachRepository => ({
  findStoredReachState: async (tenantId, courseId) => {
    const [row] = await db.select({
      name: courses.name,
      publiclyVisible: courses.publiclyVisible,
      archivedAt: courses.archivedAt,
      salesUrl: courses.salesUrl,
    }).from(courses).where(and(eq(courses.tenantId, tenantId), eq(courses.id, courseId))).limit(1);
    return row === undefined
      ? null
      : { name: row.name, publiclyVisible: row.publiclyVisible, archived: row.archivedAt !== null, salesUrl: row.salesUrl };
  },
  readPlacement: async (tenantId, courseId, limits) => {
    const placed = await db.select({ id: courseModules.id, placements: placementCount }).from(courseModules)
      .where(and(eq(courseModules.tenantId, tenantId), placesCourse(courseId)))
      .orderBy(asc(courseModules.id))
      .limit(limits.placedModules + 1);
    const placements = placed.reduce((total, module) => total + module.placements, 0);
    if (placed.length > limits.placedModules || placements > limits.lessonPlacements) return { kind: 'too_large' };
    const previews = await db.select({ id: courseLessons.id }).from(courseLessons).where(and(
      eq(courseLessons.tenantId, tenantId),
      eq(courseLessons.isPreview, true),
      sql`${courseLessons.id} in (select placed.lesson_id from ${lessonIdsPlacedIn(tenantId, sql`${courseId}::text`)} as placed)`,
    ));
    const previewLessonIds = previews.map((lesson) => lesson.id);
    const elsewhere = previewLessonIds.length === 0 ? [] : await db.select({
      courseId: courses.id,
      lessonIds: sql<unknown>`coalesce((
        select jsonb_agg(distinct placed.lesson_id)
        from ${lessonIdsPlacedIn(tenantId, sql`${courses.id}`)} as placed
        where placed.lesson_id in (select jsonb_array_elements_text(${JSON.stringify(previewLessonIds)}::jsonb))
      ), '[]'::jsonb)`,
    }).from(courses).where(and(
      eq(courses.tenantId, tenantId),
      ne(courses.id, courseId),
      eq(courses.publiclyVisible, true),
      isNull(courses.archivedAt),
    ));
    return {
      kind: 'read',
      placedModuleIds: placed.map((module) => module.id),
      previewLessonIds,
      previewsOpenElsewhere: elsewhere.flatMap((course) => strings(course.lessonIds).map((lessonId) => ({ lessonId, courseId: course.courseId }))),
    };
  },
  patchReach: async (tenantId, courseId, changes, version) => db.transaction(async (tx) => {
    await insertEntityVersion(tx, tenantId, version);
    const [saved] = await tx.update(courses).set(changes)
      .where(and(eq(courses.tenantId, tenantId), eq(courses.id, courseId))).returning();
    return saved === undefined ? null : parseCourse(saved);
  }),
});
