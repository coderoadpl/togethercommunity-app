import { z } from 'zod';

import {
  courseCreateProposalInputSchema,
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
} as const;

const idInputSchema = z.object({ id: shopCourseCatalogIdSchema }).strict();

export const shopCourseContracts = {
  listCourses: { input: shopCourseCatalogListQuerySchema, output: shopCoursesPageSchema },
  getCourse: { input: idInputSchema, output: shopCourseAnswerSchema },
  listModules: { input: shopCourseCatalogListQuerySchema, output: shopModulesPageSchema },
  listLessons: { input: shopCourseCatalogListQuerySchema, output: shopLessonsPageSchema },
  getLesson: { input: idInputSchema, output: shopLessonAnswerSchema },
  createCourse: { input: courseCreateProposalInputSchema, output: changeProposalProposedOutputSchema },
  renameCourse: { input: z.object({ name: z.string() }).strict(), output: changeProposalProposedOutputSchema },
} as const;
