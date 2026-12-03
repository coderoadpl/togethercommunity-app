import { and, eq, TransactionRollbackError } from 'drizzle-orm';

import type { AppError, Course, CourseModule, Result } from '#core/domain/index.js';
import type {
  CourseFieldChanges,
  CourseModuleFieldChanges,
  CourseWriteRepositories,
  CourseWriteTransaction,
  EntityVersionRecord,
} from '#core/server/index.js';

import type { Db } from './client.js';
import { insertEntityVersion } from './entity-versions.js';
import {
  createCourseLessonRepository,
  createCourseModuleRepository,
  createCourseRepository,
  parseCourse,
  parseModule,
} from './repositories.js';
import { courseModules, courses } from './schema.js';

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

const repositoriesOver = (tx: Db): CourseWriteRepositories => {
  const courseRows = createCourseRepository(tx);
  const modules = createCourseModuleRepository(tx);
  const lessons = createCourseLessonRepository(tx);
  return {
    courses: {
      updateFields: (tenantId, courseId, changes, version) => updateCourseFields(tx, tenantId, courseId, changes, version),
      setArchived: (tenantId, courseId, archivedAt, version) => courseRows.setArchived(tenantId, courseId, archivedAt, version),
    },
    modules: {
      list: (tenantId) => modules.list(tenantId),
      updateFields: (tenantId, moduleId, changes, version) => updateModuleFields(tx, tenantId, moduleId, changes, version),
    },
    lessons: { findByIds: (tenantId, ids) => lessons.findByIds(tenantId, ids) },
  };
};

export const createCourseWriteTransaction = (db: Db): CourseWriteTransaction => ({
  run: async (tenantId, targets, operation) => {
    let rejected: Result<never, AppError> | null = null;
    try {
      return await db.transaction(async (tx) => {
        // A writer that needs both rows takes the course before the module; one order for all of them prevents a lock cycle.
        const course = targets.courseId === undefined ? null : await lockCourse(tx, tenantId, targets.courseId);
        const courseMissing = targets.courseId !== undefined && course === null;
        const module = targets.moduleId === undefined || courseMissing ? null : await lockModule(tx, tenantId, targets.moduleId);
        const result = await operation({ course, module }, repositoriesOver(tx));
        if (!result.ok) { rejected = result; tx.rollback(); }
        return result;
      }, { isolationLevel: 'read committed' });
    } catch (cause) {
      if (rejected !== null && cause instanceof TransactionRollbackError) return rejected;
      throw cause;
    }
  },
});
