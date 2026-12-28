import { computeCourseModuleName } from '#core/domain/index.js';

import type {
  CourseArchiveRepository,
  CourseLessonRepository,
  CourseModuleRepository,
  CourseRepository,
  CourseWriteTransaction,
  ProductRepository,
} from '../ports.js';

export interface CourseWriteFakeRepositories {
  courses: Pick<CourseRepository, 'list' | 'findById' | 'update'> & Partial<CourseArchiveRepository>;
  modules: Pick<CourseModuleRepository, 'list' | 'findById' | 'update'>;
  lessons: Pick<CourseLessonRepository, 'findById' | 'findByIds' | 'update'>;
  products?: Pick<ProductRepository, 'bumpContentVersion'>;
}

const unserializedCourseWrites = (repositories: CourseWriteFakeRepositories): Pick<CourseWriteTransaction, 'run'> => ({
  run: async (tenantId, targets, operation) => {
    const course = targets.courseId === undefined ? null : await repositories.courses.findById(tenantId, targets.courseId);
    const courseMissing = targets.courseId !== undefined && course === null;
    const module = targets.moduleId === undefined || courseMissing ? null : await repositories.modules.findById(tenantId, targets.moduleId);
    const lesson = targets.lessonId === undefined ? null : await repositories.lessons.findById(tenantId, targets.lessonId);
    return operation({ course, module, lesson }, {
      courses: {
        list: (courseTenantId) => repositories.courses.list(courseTenantId),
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
      lessons: {
        findByIds: (lessonTenantId, ids) => repositories.lessons.findByIds(lessonTenantId, ids),
        updateFields: async (lessonTenantId, lessonId, { durationMinutes, ...changes }, version) => {
          const current = await repositories.lessons.findById(lessonTenantId, lessonId);
          if (current === null) return null;
          const { durationMinutes: currentDuration, ...rest } = current;
          const nextDuration = durationMinutes === undefined ? currentDuration : durationMinutes ?? undefined;
          return repositories.lessons.update(lessonTenantId, {
            ...rest, ...changes, ...(nextDuration === undefined ? {} : { durationMinutes: nextDuration }),
          }, version);
        },
      },
      products: {
        bumpContentVersion: async (productTenantId) => {
          if (repositories.products === undefined) throw new Error('bumpContentVersion is not used here');
          await repositories.products.bumpContentVersion(productTenantId);
        },
      },
    });
  },
});

export const serialCourseWriteFakeWithoutRollback = (repositories: CourseWriteFakeRepositories): CourseWriteTransaction => {
  const writes = unserializedCourseWrites(repositories);
  let lastRun: Promise<unknown> = Promise.resolve();
  const runNext: CourseWriteTransaction['run'] = (tenantId, targets, operation) => {
    const run = lastRun.then(() => writes.run(tenantId, targets, operation));
    lastRun = run.catch(() => undefined);
    return run;
  };
  return { run: runNext, runUnlessBusy: runNext };
};
