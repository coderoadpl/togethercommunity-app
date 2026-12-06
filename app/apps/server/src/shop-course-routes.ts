import type { Context } from 'hono';
import type { ZodTypeAny } from 'zod';

import { SHOP_COURSE_ROUTES, shopCourseContracts } from '#core/contract/index.js';
import { err, ok, validation, type AppError, type Result } from '#core/domain/index.js';
import { getShopCourse, getShopLesson, listShopCourses, listShopLessons, listShopModules } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import type { AppDeps } from './composition.js';
import { readJson } from './read-json.js';
import { respond } from './respond.js';
import { directModeRefusal, type ShopMachineRoute } from './shop-machine-auth.js';

const courseCreateInput = async (c: Context<AppVars>): Promise<Result<unknown, AppError>> => {
  const parsed = shopCourseContracts.createCourse.input.safeParse(await readJson(c.req.raw));
  return parsed.success ? ok(parsed.data) : err(validation('Invalid course', parsed.error.flatten()));
};

const courseRenameInput = async (c: Context<AppVars>): Promise<Result<unknown, AppError>> => {
  const parsed = shopCourseContracts.renameCourse.input.safeParse(await readJson(c.req.raw));
  return parsed.success
    ? ok({ id: c.req.param('id') ?? '', name: parsed.data.name })
    : err(validation('Invalid course rename', parsed.error.flatten()));
};

const courseUpdateInput = async (c: Context<AppVars>): Promise<Result<unknown, AppError>> => {
  const parsed = shopCourseContracts.updateCourse.input.safeParse(await readJson(c.req.raw));
  return parsed.success
    ? ok({ id: c.req.param('id') ?? '', ...parsed.data })
    : err(validation('Invalid course update', parsed.error.flatten()));
};

const renameInput = (contract: ZodTypeAny, message: string) =>
  async (c: Context<AppVars>): Promise<Result<unknown, AppError>> => {
    const parsed = contract.safeParse(await readJson(c.req.raw));
    return parsed.success ? ok({ id: c.req.param('id') ?? '', ...parsed.data }) : err(validation(message, parsed.error.flatten()));
  };

const courseIdInput = (message: string) => async (c: Context<AppVars>): Promise<Result<unknown, AppError>> => {
  const parsed = shopCourseContracts.archiveCourse.input.safeParse(await readJson(c.req.raw));
  return parsed.success ? ok({ courseId: c.req.param('id') ?? '' }) : err(validation(message, parsed.error.flatten()));
};

const structureInput = (contract: ZodTypeAny, message: string) =>
  async (c: Context<AppVars>): Promise<Result<unknown, AppError>> => {
    const parsed = contract.safeParse(await readJson(c.req.raw));
    return parsed.success ? ok(parsed.data) : err(validation(message, parsed.error.flatten()));
  };

const refusedForDirectMode = () => respond(err(directModeRefusal()));

export const shopCourseRoutes = (deps: AppDeps): readonly ShopMachineRoute[] => [
  {
    ...SHOP_COURSE_ROUTES.listCourses,
    handler: async (c, { ctx }) => respond(await listShopCourses(ctx, c.req.query(), deps)),
  },
  {
    ...SHOP_COURSE_ROUTES.getCourse,
    handler: async (c, { ctx }) => respond(await getShopCourse(ctx, c.req.param('id') ?? '', deps)),
  },
  {
    ...SHOP_COURSE_ROUTES.listModules,
    handler: async (c, { ctx }) => respond(await listShopModules(ctx, c.req.query(), deps)),
  },
  {
    ...SHOP_COURSE_ROUTES.listLessons,
    handler: async (c, { ctx }) => respond(await listShopLessons(ctx, c.req.query(), deps)),
  },
  {
    ...SHOP_COURSE_ROUTES.getLesson,
    handler: async (c, { ctx }) => respond(await getShopLesson(ctx, c.req.param('id') ?? '', deps)),
  },
  {
    ...SHOP_COURSE_ROUTES.createCourse,
    recordsResourceId: false,
    proposeMode: { kind: 'proposal', operation: 'course.create', toInput: courseCreateInput, directMode: 'refuse' },
    handler: refusedForDirectMode,
  },
  {
    ...SHOP_COURSE_ROUTES.renameCourse,
    proposeMode: { kind: 'proposal', operation: 'course.update', toInput: courseRenameInput, directMode: 'refuse' },
    handler: refusedForDirectMode,
  },
  {
    ...SHOP_COURSE_ROUTES.updateCourse,
    proposeMode: { kind: 'proposal', operation: 'course.update', toInput: courseUpdateInput, directMode: 'refuse' },
    handler: refusedForDirectMode,
  },
  {
    ...SHOP_COURSE_ROUTES.archiveCourse,
    proposeMode: { kind: 'proposal', operation: 'course.archive', toInput: courseIdInput('Invalid course archive'), directMode: 'refuse' },
    handler: refusedForDirectMode,
  },
  {
    ...SHOP_COURSE_ROUTES.restoreCourse,
    proposeMode: { kind: 'proposal', operation: 'course.restore', toInput: courseIdInput('Invalid course restore'), directMode: 'refuse' },
    handler: refusedForDirectMode,
  },
  {
    ...SHOP_COURSE_ROUTES.createLesson,
    recordsResourceId: false,
    proposeMode: { kind: 'proposal', operation: 'lesson.create', toInput: structureInput(shopCourseContracts.createLesson.input, 'Invalid lesson'), directMode: 'refuse' },
    handler: refusedForDirectMode,
  },
  {
    ...SHOP_COURSE_ROUTES.createModule,
    recordsResourceId: false,
    proposeMode: { kind: 'proposal', operation: 'module.create', toInput: structureInput(shopCourseContracts.createModule.input, 'Invalid module'), directMode: 'refuse' },
    handler: refusedForDirectMode,
  },
  {
    ...SHOP_COURSE_ROUTES.renameLesson,
    proposeMode: { kind: 'proposal', operation: 'lesson.update', toInput: renameInput(shopCourseContracts.renameLesson.input, 'Invalid lesson rename'), directMode: 'refuse' },
    handler: refusedForDirectMode,
  },
  {
    ...SHOP_COURSE_ROUTES.setLessonContent,
    proposeMode: { kind: 'proposal', operation: 'lesson.update-content', toInput: renameInput(shopCourseContracts.setLessonContent.input, 'Invalid lesson content'), directMode: 'refuse' },
    handler: refusedForDirectMode,
  },
  {
    ...SHOP_COURSE_ROUTES.setLessonDuration,
    proposeMode: { kind: 'proposal', operation: 'lesson.set-duration', toInput: renameInput(shopCourseContracts.setLessonDuration.input, 'Invalid lesson duration'), directMode: 'refuse' },
    handler: refusedForDirectMode,
  },
  {
    ...SHOP_COURSE_ROUTES.setLessonPreview,
    proposeMode: { kind: 'proposal', operation: 'lesson.set-preview', toInput: renameInput(shopCourseContracts.setLessonPreview.input, 'Invalid lesson preview flag'), directMode: 'refuse' },
    handler: refusedForDirectMode,
  },
  {
    ...SHOP_COURSE_ROUTES.renameModule,
    proposeMode: { kind: 'proposal', operation: 'module.update', toInput: renameInput(shopCourseContracts.renameModule.input, 'Invalid module rename'), directMode: 'refuse' },
    handler: refusedForDirectMode,
  },
];
