import { SHOP_COURSE_ROUTES } from '#core/contract/index.js';
import { getShopCourse, getShopLesson, listShopCourses, listShopLessons, listShopModules } from '#core/server/index.js';

import type { AppDeps } from './composition.js';
import { respond } from './respond.js';
import type { ShopMachineRoute } from './shop-machine-auth.js';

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
];
