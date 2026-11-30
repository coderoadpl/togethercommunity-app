import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';

import type { CourseReachRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { insertEntityVersion } from './entity-versions.js';
import { parseCourse } from './repositories.js';
import { courseLessons, courseModules, courses } from './schema.js';

const placesCourse = (courseId: string): SQL => sql`${courseModules.courseIds} @> ${JSON.stringify([courseId])}::jsonb`;

const placedLessonIds = sql<unknown>`coalesce((
  select jsonb_agg(content.value->'lessonId')
  from jsonb_array_elements(${courseModules.chapters}) as chapter(value)
  cross join lateral jsonb_array_elements(coalesce(chapter.value->'contents', '[]'::jsonb)) as content(value)
), '[]'::jsonb)`;

const openThroughAnotherPublicCourse = (tenantId: string, courseId: string): SQL<boolean> => sql<boolean>`exists (
  select 1
  from ${courses} as other_course
  join ${courseModules} as other_module
    on other_module.tenant_id = other_course.tenant_id and other_module.course_ids @> jsonb_build_array(other_course.id)
  cross join lateral jsonb_array_elements(other_module.chapters) as chapter(value)
  cross join lateral jsonb_array_elements(coalesce(chapter.value->'contents', '[]'::jsonb)) as content(value)
  where other_course.tenant_id = ${tenantId}
    and other_course.id <> ${courseId}
    and other_course.publicly_visible
    and other_course.archived_at is null
    and content.value->>'lessonId' = "course_lessons"."id"
)`;

const entries = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const strings = (value: unknown): string[] => entries(value).filter((entry): entry is string => typeof entry === 'string');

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
  lockPlacement: async (tenantId, courseId, limits, facts) => {
    // Live writers take the course before a module, so sharing the placed modules after the course row keeps that order.
    const placed = await db.select({ id: courseModules.id, lessonIds: placedLessonIds }).from(courseModules)
      .where(and(eq(courseModules.tenantId, tenantId), placesCourse(courseId)))
      .orderBy(asc(courseModules.id))
      .limit(limits.placedModules + 1)
      .for('share');
    const placements = placed.reduce((total, module) => total + entries(module.lessonIds).length, 0);
    if (placed.length > limits.placedModules || placements > limits.lessonPlacements) return { kind: 'too_large' };
    if (facts === 'bounds') return { kind: 'within_bounds' };
    const lessonIds = [...new Set(placed.flatMap((module) => strings(module.lessonIds)))];
    const previews = lessonIds.length === 0 ? [] : await db.select({
      id: courseLessons.id,
      openElsewhere: openThroughAnotherPublicCourse(tenantId, courseId),
    }).from(courseLessons).where(and(
      eq(courseLessons.tenantId, tenantId),
      eq(courseLessons.isPreview, true),
      inArray(courseLessons.id, lessonIds),
    ));
    return {
      kind: 'read',
      placedModuleIds: placed.map((module) => module.id),
      previewLessonIds: previews.map((lesson) => lesson.id),
      previewsOpenElsewhere: previews.filter((lesson) => lesson.openElsewhere).map((lesson) => lesson.id),
    };
  },
  patchReach: async (tenantId, courseId, changes, version) => db.transaction(async (tx) => {
    await insertEntityVersion(tx, tenantId, version);
    const [saved] = await tx.update(courses).set(changes)
      .where(and(eq(courses.tenantId, tenantId), eq(courses.id, courseId))).returning();
    return saved === undefined ? null : parseCourse(saved);
  }),
});
