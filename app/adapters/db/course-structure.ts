import { and, eq, inArray, sql } from 'drizzle-orm';

import { chapterSchema, courseSchema, storedLessonContentsSchema } from '#core/domain/index.js';
import type { CourseStructureRepository, LessonPlacementIds } from '#core/server/index.js';

import type { Db } from './client.js';
import { insertEntityVersion } from './entity-versions.js';
import { courseLessons, courseModules, courses } from './schema.js';

const storedIdsSchema = courseSchema.shape.moduleOrder;

const storedChaptersSchema = chapterSchema.array();

const unreadable = (): never => {
  throw new Error('A stored course structure does not hold the shape the course reader requires');
};

const storedIds = (value: unknown) => {
  const parsed = storedIdsSchema.safeParse(value);
  return parsed.success ? parsed.data : unreadable();
};

const storedContents = (value: unknown) => {
  const parsed = storedLessonContentsSchema.safeParse(value);
  return parsed.success ? parsed.data : unreadable();
};

const storedChapters = (value: unknown) => {
  const parsed = storedChaptersSchema.safeParse(value);
  return parsed.success ? parsed.data : unreadable();
};

const chaptersHoldLesson = (lessonId: string) => sql`exists (
  select 1
  from jsonb_array_elements(${courseModules.chapters}) as chapter(value)
  cross join lateral jsonb_array_elements(coalesce(chapter.value->'contents', '[]'::jsonb)) as content(value)
  where content.value->>'lessonId' = ${lessonId}
)`;

// Without table statistics the planner otherwise repeats the lesson filter for every course a module is compared with;
// a materialized set is computed once whatever the planner estimates.
const modulesHoldingLesson = (db: Db, tenantId: string, lessonId: string) => {
  const narrowed = db.select({ id: courseModules.id, courseIds: courseModules.courseIds }).from(courseModules)
    .where(and(eq(courseModules.tenantId, tenantId), chaptersHoldLesson(lessonId)));
  return db.$with('modules_holding_lesson', { id: courseModules.id, courseIds: courseModules.courseIds })
    .as(sql`with narrowed as materialized (${narrowed.getSQL()}) select id, course_ids from narrowed`);
};

const placedInCourse = (tenantId: string, holding: ReturnType<typeof modulesHoldingLesson>) =>
  and(eq(courses.tenantId, tenantId), sql`${holding.courseIds} @> jsonb_build_array(${courses.id})`);

const placingCourses = (db: Db, tenantId: string, lessonId: string) => {
  const holding = modulesHoldingLesson(db, tenantId, lessonId);
  return db.with(holding).selectDistinct({
    id: courses.id,
    publiclyVisible: courses.publiclyVisible,
    archivedAt: courses.archivedAt,
  }).from(courses)
    .innerJoin(holding, placedInCourse(tenantId, holding))
    .orderBy(courses.id);
};

const lessonPlacementOf = async (db: Db, tenantId: string, lessonId: string): Promise<LessonPlacementIds> => {
  const placed = await placingCourses(db, tenantId, lessonId);
  const modules = await db.select({ id: courseModules.id }).from(courseModules)
    .where(and(eq(courseModules.tenantId, tenantId), chaptersHoldLesson(lessonId)))
    .orderBy(courseModules.id);
  return { courseIds: placed.map((course) => course.id), moduleIds: modules.map((module) => module.id) };
};

export const createCourseStructureRepository = (db: Db): CourseStructureRepository => ({
  lessonShells: async (tenantId, lessonIds) => lessonIds.length === 0 ? [] : db.select({
    id: courseLessons.id,
    name: courseLessons.name,
    isPreview: courseLessons.isPreview,
    contentBlocks: sql<number>`jsonb_array_length(${courseLessons.contents})::int`,
  }).from(courseLessons).where(and(eq(courseLessons.tenantId, tenantId), inArray(courseLessons.id, [...lessonIds]))),
  createLesson: async (tenantId, lesson) => {
    await db.insert(courseLessons).values({
      id: lesson.id,
      tenantId,
      name: lesson.name,
      isPreview: lesson.isPreview,
      contents: lesson.contents,
      durationMinutes: lesson.durationMinutes ?? null,
      legacyId: lesson.legacyId,
      createdAt: lesson.createdAt,
    });
  },
  moduleShell: async (tenantId, moduleId) => {
    const [row] = await db.select({
      title: courseModules.title,
      prefix: courseModules.prefix,
      courseIds: courseModules.courseIds,
      chapters: courseModules.chapters,
    }).from(courseModules).where(and(eq(courseModules.tenantId, tenantId), eq(courseModules.id, moduleId))).limit(1);
    return row === undefined
      ? null
      : { title: row.title, prefix: row.prefix, courseIds: storedIds(row.courseIds), chapters: storedChapters(row.chapters) };
  },
  storedModuleOrder: async (tenantId, courseId) => {
    const [row] = await db.select({ moduleOrder: courses.moduleOrder }).from(courses)
      .where(and(eq(courses.tenantId, tenantId), eq(courses.id, courseId))).limit(1);
    return row === undefined ? null : storedIds(row.moduleOrder);
  },
  insertModuleInCourse: async (tenantId, courseId, module) => {
    const appended = await db.update(courses)
      .set({ moduleOrder: sql`${courses.moduleOrder} || jsonb_build_array(${module.id}::text)` })
      .where(and(eq(courses.tenantId, tenantId), eq(courses.id, courseId)))
      .returning({ id: courses.id });
    if (appended.length === 0) return false;
    await db.insert(courseModules).values({
      id: module.id,
      tenantId,
      courseIds: module.courseIds,
      title: module.title,
      prefix: module.prefix,
      chapters: module.chapters,
      legacyId: module.legacyId,
      createdAt: module.createdAt,
    });
    return true;
  },
  renameLesson: async (tenantId, lessonId, name, version) => {
    await insertEntityVersion(db, tenantId, version);
    const written = await db.update(courseLessons).set({ name })
      .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, lessonId)))
      .returning({ id: courseLessons.id });
    return written.length > 0;
  },
  renameModule: async (tenantId, moduleId, changes, version) => {
    await insertEntityVersion(db, tenantId, version);
    const written = await db.update(courseModules).set({
      ...(changes.title === undefined ? {} : { title: changes.title }),
      ...(changes.prefix === undefined ? {} : { prefix: changes.prefix }),
    }).where(and(eq(courseModules.tenantId, tenantId), eq(courseModules.id, moduleId)))
      .returning({ id: courseModules.id });
    return written.length > 0;
  },
  lessonContentForProposal: async (tenantId, lessonId) => {
    const [row] = await db.select({ contents: courseLessons.contents, isPreview: courseLessons.isPreview })
      .from(courseLessons)
      .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, lessonId)))
      .for('update');
    if (row === undefined) return null;
    const holding = modulesHoldingLesson(db, tenantId, lessonId);
    const placing = await db.with(holding).selectDistinct({ id: courses.id }).from(courses)
      .innerJoin(holding, placedInCourse(tenantId, holding))
      .where(and(eq(courses.publiclyVisible, true), sql`${courses.archivedAt} is null`))
      .orderBy(courses.id);
    return { contents: storedContents(row.contents), isPreview: row.isPreview, publicCourseIds: placing.map((course) => course.id) };
  },
  replaceLessonContents: async (tenantId, lessonId, contents, version) => {
    await insertEntityVersion(db, tenantId, version);
    const written = await db.update(courseLessons).set({ contents: sql`${JSON.stringify(contents)}::jsonb` })
      .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, lessonId)))
      .returning({ id: courseLessons.id });
    return written.length > 0;
  },
  lessonDurationForProposal: async (tenantId, lessonId) => {
    const [row] = await db.select({ durationMinutes: courseLessons.durationMinutes }).from(courseLessons)
      .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, lessonId)))
      .for('update');
    return row === undefined ? null : { durationMinutes: row.durationMinutes };
  },
  setLessonDuration: async (tenantId, lessonId, durationMinutes, version) => {
    await insertEntityVersion(db, tenantId, version);
    const written = await db.update(courseLessons).set({ durationMinutes })
      .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, lessonId)))
      .returning({ id: courseLessons.id });
    return written.length > 0;
  },
  lessonPlacement: (tenantId, lessonId) => lessonPlacementOf(db, tenantId, lessonId),
  lessonPreviewForProposal: async (tenantId, lessonId) => {
    const [row] = await db.select({ isPreview: courseLessons.isPreview }).from(courseLessons)
      .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, lessonId)))
      .for('update');
    if (row === undefined) return null;
    const holding = modulesHoldingLesson(db, tenantId, lessonId);
    const pairs = await db.with(holding).select({
      moduleId: holding.id,
      courseId: courses.id,
      publiclyVisible: courses.publiclyVisible,
      archivedAt: courses.archivedAt,
    }).from(holding)
      .innerJoin(courses, placedInCourse(tenantId, holding))
      .orderBy(courses.id, holding.id);
    const placing = new Map(pairs.map((pair) => [pair.courseId, { id: pair.courseId, publiclyVisible: pair.publiclyVisible, archived: pair.archivedAt !== null }]));
    return {
      isPreview: row.isPreview,
      placingCourses: [...placing.values()],
      placingModuleIds: [...new Set(pairs.map((pair) => pair.moduleId))].sort(),
    };
  },
  setLessonPreview: async (tenantId, lessonId, isPreview, version) => {
    await insertEntityVersion(db, tenantId, version);
    const written = await db.update(courseLessons).set({ isPreview })
      .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, lessonId)))
      .returning({ id: courseLessons.id });
    return written.length > 0;
  },
});
