import { computeCourseModuleName } from '#core/domain/index.js';

import type {
  CourseArchiveRepository,
  CourseLessonRepository,
  CourseModuleRepository,
  CourseRepository,
  CourseWriteTransaction,
} from '../ports.js';

export interface CourseWriteFakeRepositories {
  courses: Pick<CourseRepository, 'findById' | 'update'> & Partial<CourseArchiveRepository>;
  modules: Pick<CourseModuleRepository, 'list' | 'findById' | 'update'>;
  lessons: Pick<CourseLessonRepository, 'findByIds'>;
}

const unserializedCourseWrites = (repositories: CourseWriteFakeRepositories): CourseWriteTransaction => ({
  run: async (tenantId, targets, operation) => {
    const course = targets.courseId === undefined ? null : await repositories.courses.findById(tenantId, targets.courseId);
    const courseMissing = targets.courseId !== undefined && course === null;
    const module = targets.moduleId === undefined || courseMissing ? null : await repositories.modules.findById(tenantId, targets.moduleId);
    return operation({ course, module }, {
      courses: {
        updateFields: async (courseTenantId, courseId, changes, version) => {
          const current = await repositories.courses.findById(courseTenantId, courseId);
          if (current === null) return null;
          return repositories.courses.update(courseTenantId, { ...current, ...changes }, version);
        },
        setArchived: async (courseTenantId, courseId, archivedAt, version) => {
          if (repositories.courses.setArchived === undefined) throw new Error('setArchived is not used here');
          return repositories.courses.setArchived(courseTenantId, courseId, archivedAt, version);
        },
      },
      modules: {
        list: (moduleTenantId) => repositories.modules.list(moduleTenantId),
        updateFields: async (moduleTenantId, moduleId, changes, version) => {
          const current = await repositories.modules.findById(moduleTenantId, moduleId);
          if (current === null) return null;
          const next = { ...current, ...changes };
          return repositories.modules.update(moduleTenantId, { ...next, name: computeCourseModuleName(next.prefix, next.title) }, version);
        },
      },
      lessons: { findByIds: (lessonTenantId, ids) => repositories.lessons.findByIds(lessonTenantId, ids) },
    });
  },
});

export const serialCourseWriteFakeWithoutRollback = (repositories: CourseWriteFakeRepositories): CourseWriteTransaction => {
  const writes = unserializedCourseWrites(repositories);
  let lastRun: Promise<unknown> = Promise.resolve();
  return {
    run: (tenantId, targets, operation) => {
      const run = lastRun.then(() => writes.run(tenantId, targets, operation));
      lastRun = run.catch(() => undefined);
      return run;
    },
  };
};
