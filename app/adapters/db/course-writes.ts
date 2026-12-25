import { and, eq, TransactionRollbackError } from 'drizzle-orm';

import type { AppError, Course, CourseLesson, CourseModule, Result } from '#core/domain/index.js';
import type {
  CourseFieldChanges,
  CourseLessonFieldChanges,
  CourseModuleFieldChanges,
  CourseWriteRepositories,
  CourseWriteTransaction,
  EntityVersionRecord,
} from '#core/server/index.js';

import { busyAfterRollback } from './change-proposal-bounds.js';
import type { Db } from './client.js';
import { insertEntityVersion } from './entity-versions.js';
import {
  createCourseLessonRepository,
  createCourseModuleRepository,
  createCourseRepository,
  createProductRepository,
  parseCourse,
  parseLesson,
  parseModule,
} from './repositories.js';
import { courseLessons, courseModules, courses } from './schema.js';

const lockCourse = async (tx: Db, tenantId: string, courseId: string): Promise<Course | null> => {
  const [row] = await tx.select().from(courses)
    .where(and(eq(courses.tenantId, tenantId), eq(courses.id, courseId))).for('update');
  return row === undefined ? null : parseCourse(row);
};

const lockModule = async (tx: Db, tenantId: string, moduleId: string): Promise<CourseModule | null> => {
  const [row] = await tx.select().from(courseModules)
    .where(and(eq(courseModules.tenantId, tenantId), eq(courseModules.id, moduleId))).for('update');
  return row === undefined ? null : parseModule(row);
};

const lockLesson = async (tx: Db, tenantId: string, lessonId: string): Promise<CourseLesson | null> => {
  const [row] = await tx.select().from(courseLessons)
    .where(and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, lessonId))).for('update');
  return row === undefined ? null : parseLesson(row);
};

export const updateCourseFields = async (
  tx: Db,
  tenantId: string,
  courseId: string,
  changes: CourseFieldChanges,
  version?: EntityVersionRecord,
): Promise<Course | null> => {
  if (version) await insertEntityVersion(tx, tenantId, version);
  const where = and(eq(courses.tenantId, tenantId), eq(courses.id, courseId));
  const [row] = Object.keys(changes).length === 0
    ? await tx.select().from(courses).where(where)
    : await tx.update(courses).set(changes).where(where).returning();
  return row === undefined ? null : parseCourse(row);
};

const updateModuleFields = async (
  tx: Db,
  tenantId: string,
  moduleId: string,
  changes: CourseModuleFieldChanges,
  version?: EntityVersionRecord,
): Promise<CourseModule | null> => {
  if (version) await insertEntityVersion(tx, tenantId, version);
  const where = and(eq(courseModules.tenantId, tenantId), eq(courseModules.id, moduleId));
  const [row] = Object.keys(changes).length === 0
    ? await tx.select().from(courseModules).where(where)
    : await tx.update(courseModules).set(changes).where(where).returning();
  return row === undefined ? null : parseModule(row);
};

const updateLessonFields = async (
  tx: Db,
  tenantId: string,
  lessonId: string,
  changes: CourseLessonFieldChanges,
  version?: EntityVersionRecord,
): Promise<CourseLesson | null> => {
  if (version) await insertEntityVersion(tx, tenantId, version);
  const where = and(eq(courseLessons.tenantId, tenantId), eq(courseLessons.id, lessonId));
  const [row] = Object.keys(changes).length === 0
    ? await tx.select().from(courseLessons).where(where)
    : await tx.update(courseLessons).set(changes).where(where).returning();
  return row === undefined ? null : parseLesson(row);
};

const repositoriesOver = (tx: Db): CourseWriteRepositories => {
  const courseRows = createCourseRepository(tx);
  const modules = createCourseModuleRepository(tx);
  const lessons = createCourseLessonRepository(tx);
  const products = createProductRepository(tx);
  return {
    courses: {
      list: (tenantId) => courseRows.list(tenantId),
      updateFields: (tenantId, courseId, changes, version) => updateCourseFields(tx, tenantId, courseId, changes, version),
      setArchived: (tenantId, courseId, archivedAt, version) => courseRows.setArchived(tenantId, courseId, archivedAt, version),
    },
    modules: {
      list: (tenantId) => modules.list(tenantId),
      updateFields: (tenantId, moduleId, changes, version) => updateModuleFields(tx, tenantId, moduleId, changes, version),
    },
    lessons: {
      findByIds: (tenantId, ids) => lessons.findByIds(tenantId, ids),
      updateFields: (tenantId, lessonId, changes, version) => updateLessonFields(tx, tenantId, lessonId, changes, version),
    },
    products: { bumpContentVersion: (tenantId) => products.bumpContentVersion(tenantId) },
  };
};

const runIn = (db: Db): CourseWriteTransaction['run'] =>
  async (tenantId, targets, operation) => {
    let rejected: Result<never, AppError> | null = null;
    try {
      return await db.transaction(async (tx) => {
        // Course before module before lesson, the order in which a group approval locks these rows in advance; one order keeps the writers of this transaction from forming a lock cycle with each other.
        const course = targets.courseId === undefined ? null : await lockCourse(tx, tenantId, targets.courseId);
        const courseMissing = targets.courseId !== undefined && course === null;
        const module = targets.moduleId === undefined || courseMissing ? null : await lockModule(tx, tenantId, targets.moduleId);
        const lesson = targets.lessonId === undefined ? null : await lockLesson(tx, tenantId, targets.lessonId);
        const result = await operation({ course, module, lesson }, repositoriesOver(tx));
        if (!result.ok) { rejected = result; tx.rollback(); }
        return result;
      }, { isolationLevel: 'read committed' });
    } catch (cause) {
      if (rejected !== null && cause instanceof TransactionRollbackError) return rejected;
      throw cause;
    }
  };

export const createCourseWriteTransaction = (db: Db): CourseWriteTransaction => {
  const run = runIn(db);
  return {
    run,
    runUnlessBusy: (tenantId, targets, operation) => busyAfterRollback(() => run(tenantId, targets, operation), 'busy' as const),
  };
};
