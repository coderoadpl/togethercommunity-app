import { z } from 'zod';

import {
  courseCreateProposalInputSchema,
  courseUpdateProposalBodySchema,
  lessonContentProposalBodySchema,
  lessonCreateProposalInputSchema,
  lessonDurationProposalBodySchema,
  lessonPreviewProposalBodySchema,
  lessonUpdateProposalBodySchema,
  moduleCreateProposalInputSchema,
  moduleUpdateProposalBodySchema,
  shopCourseAnswerSchema,
  shopCourseCatalogIdSchema,
  shopCourseCatalogListQuerySchema,
  shopCoursesPageSchema,
  shopLessonAnswerSchema,
  shopLessonsPageSchema,
  shopModulesPageSchema,
  type ShopManagementScope,
} from '#core/domain/index.js';

import { changeProposalProposedOutputSchema } from './change-proposals.js';

const READ = 'shop:courses:read' satisfies ShopManagementScope;

const WRITE = 'shop:courses:write' satisfies ShopManagementScope;

export const SHOP_COURSE_ROUTES = {
  listCourses: { method: 'GET', path: '/api/m2m/shop/courses', scope: READ },
  getCourse: { method: 'GET', path: '/api/m2m/shop/courses/:id', scope: READ },
  listModules: { method: 'GET', path: '/api/m2m/shop/modules', scope: READ },
  listLessons: { method: 'GET', path: '/api/m2m/shop/lessons', scope: READ },
  getLesson: { method: 'GET', path: '/api/m2m/shop/lessons/:id', scope: READ },
  createCourse: { method: 'POST', path: '/api/m2m/shop/courses', scope: WRITE },
  renameCourse: { method: 'POST', path: '/api/m2m/shop/courses/:id', scope: WRITE },
  updateCourse: { method: 'POST', path: '/api/m2m/shop/courses/:id/update', scope: WRITE },
  archiveCourse: { method: 'POST', path: '/api/m2m/shop/courses/:id/archive', scope: WRITE },
  restoreCourse: { method: 'POST', path: '/api/m2m/shop/courses/:id/restore', scope: WRITE },
  createLesson: { method: 'POST', path: '/api/m2m/shop/lessons', scope: WRITE },
  createModule: { method: 'POST', path: '/api/m2m/shop/modules', scope: WRITE },
  renameLesson: { method: 'POST', path: '/api/m2m/shop/lessons/:id', scope: WRITE },
  setLessonContent: { method: 'POST', path: '/api/m2m/shop/lessons/:id/content', scope: WRITE },
  setLessonDuration: { method: 'POST', path: '/api/m2m/shop/lessons/:id/duration', scope: WRITE },
  setLessonPreview: { method: 'POST', path: '/api/m2m/shop/lessons/:id/preview', scope: WRITE },
  renameModule: { method: 'POST', path: '/api/m2m/shop/modules/:id', scope: WRITE },
} as const;

const idInputSchema = z.object({ id: shopCourseCatalogIdSchema }).strict();

const emptyBodySchema = z.object({}).strict();

export const shopCourseContracts = {
  listCourses: { input: shopCourseCatalogListQuerySchema, output: shopCoursesPageSchema },
  getCourse: { input: idInputSchema, output: shopCourseAnswerSchema },
  listModules: { input: shopCourseCatalogListQuerySchema, output: shopModulesPageSchema },
  listLessons: { input: shopCourseCatalogListQuerySchema, output: shopLessonsPageSchema },
  getLesson: { input: idInputSchema, output: shopLessonAnswerSchema },
  createCourse: { input: courseCreateProposalInputSchema, output: changeProposalProposedOutputSchema },
  renameCourse: { input: courseCreateProposalInputSchema, output: changeProposalProposedOutputSchema },
  updateCourse: { input: courseUpdateProposalBodySchema, output: changeProposalProposedOutputSchema },
  archiveCourse: { input: emptyBodySchema, output: changeProposalProposedOutputSchema },
  restoreCourse: { input: emptyBodySchema, output: changeProposalProposedOutputSchema },
  createLesson: { input: lessonCreateProposalInputSchema, output: changeProposalProposedOutputSchema },
  createModule: { input: moduleCreateProposalInputSchema, output: changeProposalProposedOutputSchema },
  renameLesson: { input: lessonUpdateProposalBodySchema, output: changeProposalProposedOutputSchema },
  setLessonContent: { input: lessonContentProposalBodySchema, output: changeProposalProposedOutputSchema },
  setLessonDuration: { input: lessonDurationProposalBodySchema, output: changeProposalProposedOutputSchema },
  setLessonPreview: { input: lessonPreviewProposalBodySchema, output: changeProposalProposedOutputSchema },
  renameModule: { input: moduleUpdateProposalBodySchema, output: changeProposalProposedOutputSchema },
} as const;
