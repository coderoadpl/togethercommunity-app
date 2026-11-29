import {
  computeCourseModuleName,
  decodeShopCourseCatalogCursor,
  encodeShopCourseCatalogCursor,
  err,
  forbidden,
  internal,
  notFound,
  ok,
  SHOP_COURSE_CATALOG_LIMITS,
  shopCourseCatalogIdSchema,
  shopCourseCatalogListQuerySchema,
  shopCourseSchema,
  shopLessonSchema,
  shopModuleSchema,
  storedShopCatalogIdsSchema,
  storedShopModuleChaptersSchema,
  validation,
  type AppError,
  type Result,
  type ShopCourse,
  type ShopCourseCatalogList,
  type ShopCourseCatalogPosition,
  type ShopLesson,
  type ShopModule,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { ContentHash } from '../ports.js';
import type {
  ShopCourseCatalogPage,
  ShopCourseCatalogReader,
  StoredShopCourse,
  StoredShopLesson,
  StoredShopModule,
} from '../shop-course-catalog-ports.js';
import { modulesForCourse } from './access.js';

export interface ShopCourseReadDeps {
  shopCourseCatalog: ShopCourseCatalogReader;
  contentHash: ContentHash;
}

interface ShopCatalogPage<T> {
  items: T[];
  nextCursor: string | null;
}

const ENVELOPE_RESERVE_BYTES = 256 + SHOP_COURSE_CATALOG_LIMITS.cursorMaxLength;

const keyOnlyRefusal = (ctx: Ctx): AppError | null =>
  ctx.machineActor?.kind === 'shop_management_key' && ctx.capabilities !== undefined && ctx.impersonation === undefined
    ? null
    : forbidden('Courses, modules and lessons are read here only with a shop management key');

const cursorBinding = (deps: Pick<ShopCourseReadDeps, 'contentHash'>, tenantId: string, list: ShopCourseCatalogList): string =>
  deps.contentHash.sha256(`shop-course-catalog:${list}:${tenantId}`).slice(0, 32);

const byteLength = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

const unreadable = (kind: 'course' | 'module' | 'lesson', id: string): AppError =>
  internal(`The stored ${kind} ${id} does not fit the course structure answer`);

const requestedPage = (
  tenantId: string,
  list: ShopCourseCatalogList,
  input: unknown,
  deps: Pick<ShopCourseReadDeps, 'contentHash'>,
): Result<ShopCourseCatalogPage, AppError> => {
  const parsed = shopCourseCatalogListQuerySchema.safeParse(input);
  if (!parsed.success) return err(validation(`Invalid ${list} list query`, parsed.error.flatten()));
  const limit = parsed.data.limit ?? SHOP_COURSE_CATALOG_LIMITS.defaultPageSize;
  if (parsed.data.cursor === undefined) return ok({ after: null, limit });
  const after = decodeShopCourseCatalogCursor(parsed.data.cursor, list, cursorBinding(deps, tenantId, list));
  return after === null ? err(validation(`Invalid ${list} cursor: continue only with a cursor this list answered`)) : ok({ after, limit });
};

const listPage = async <Item>(
  tenantId: string,
  list: ShopCourseCatalogList,
  input: unknown,
  deps: Pick<ShopCourseReadDeps, 'contentHash'>,
  positions: (page: ShopCourseCatalogPage) => Promise<ShopCourseCatalogPosition[]>,
  hydrate: (id: string) => Promise<Result<Item | null, AppError>>,
): Promise<Result<ShopCatalogPage<Item>, AppError>> => {
  const page = requestedPage(tenantId, list, input, deps);
  if (!page.ok) return page;
  const found = await positions({ after: page.value.after, limit: page.value.limit + 1 });
  const budget = SHOP_COURSE_CATALOG_LIMITS.pageBytes - ENVELOPE_RESERVE_BYTES;
  const items: Item[] = [];
  let used = 0;
  let last: ShopCourseCatalogPosition | null = null;
  let cut = false;
  for (const position of found.slice(0, page.value.limit)) {
    const item = await hydrate(position.id);
    if (!item.ok) return item;
    if (item.value !== null) {
      const bytes = byteLength(item.value) + (items.length === 0 ? 0 : 1);
      if (items.length > 0 && used + bytes > budget) {
        cut = true;
        break;
      }
      items.push(item.value);
      used += bytes;
    }
    last = position;
  }
  const more = cut || found.length > page.value.limit;
  const nextCursor = more && last !== null ? encodeShopCourseCatalogCursor(list, cursorBinding(deps, tenantId, list), last) : null;
  return ok({ items, nextCursor });
};

const validId = (id: string, label: string): Result<string, AppError> => {
  const parsed = shopCourseCatalogIdSchema.safeParse(id);
  return parsed.success ? ok(parsed.data) : err(validation(`Invalid ${label} id`, parsed.error.flatten()));
};

const toShopCourse = (row: StoredShopCourse): Result<ShopCourse, AppError> => {
  const moduleOrder = storedShopCatalogIdsSchema.safeParse(row.storedModuleOrder);
  if (!moduleOrder.success) return err(unreadable('course', row.id));
  const course = shopCourseSchema.safeParse({
    id: row.id,
    name: row.name,
    publiclyVisible: row.publiclyVisible,
    archived: row.archived,
    createdAt: row.createdAt,
    moduleIds: modulesForCourse({ id: row.id, moduleOrder: moduleOrder.data }, row.attachedModules).map((module) => module.id),
  });
  return course.success ? ok(course.data) : err(unreadable('course', row.id));
};

const toShopModule = async (
  tenantId: string,
  row: StoredShopModule,
  reader: ShopCourseCatalogReader,
): Promise<Result<ShopModule, AppError>> => {
  const courseIds = storedShopCatalogIdsSchema.safeParse(row.storedCourseIds);
  const chapters = storedShopModuleChaptersSchema.safeParse(row.storedChapters);
  if (!courseIds.success || !chapters.success) return err(unreadable('module', row.id));
  const workspaceCourses = new Set(await reader.existingCourseIds(tenantId, courseIds.data));
  const workspaceLessons = new Set(await reader.existingLessonIds(tenantId, chapters.data.flatMap((chapter) =>
    chapter.contents.map((content) => content.lessonId))));
  const module = shopModuleSchema.safeParse({
    id: row.id,
    title: row.title,
    prefix: row.prefix,
    name: computeCourseModuleName(row.prefix, row.title),
    courseIds: courseIds.data.filter((courseId) => workspaceCourses.has(courseId)),
    chapters: chapters.data.map((chapter) => ({
      id: chapter.id,
      name: chapter.name,
      lessonIds: chapter.contents.map((content) => content.lessonId).filter((lessonId) => workspaceLessons.has(lessonId)),
    })),
    createdAt: row.createdAt,
  });
  return module.success ? ok(module.data) : err(unreadable('module', row.id));
};

const toShopLesson = (row: StoredShopLesson): Result<ShopLesson, AppError> => {
  const lesson = shopLessonSchema.safeParse({
    id: row.id,
    name: row.name,
    isPreview: row.isPreview,
    durationMinutes: row.durationMinutes,
    createdAt: row.createdAt,
    blocks: row.storedBlockTypes,
    attachmentCount: row.attachmentCount,
  });
  return lesson.success ? ok(lesson.data) : err(unreadable('lesson', row.id));
};

const hydratedCourse = async (tenantId: string, id: string, deps: ShopCourseReadDeps): Promise<Result<ShopCourse | null, AppError>> => {
  const row = await deps.shopCourseCatalog.findCourse(tenantId, id);
  return row === null ? ok(null) : toShopCourse(row);
};

const hydratedModule = async (tenantId: string, id: string, deps: ShopCourseReadDeps): Promise<Result<ShopModule | null, AppError>> => {
  const row = await deps.shopCourseCatalog.findModule(tenantId, id);
  return row === null ? ok(null) : toShopModule(tenantId, row, deps.shopCourseCatalog);
};

const hydratedLesson = async (tenantId: string, id: string, deps: ShopCourseReadDeps): Promise<Result<ShopLesson | null, AppError>> => {
  const row = await deps.shopCourseCatalog.findLesson(tenantId, id);
  return row === null ? ok(null) : toShopLesson(row);
};

export const listShopCourses = async (
  ctx: Ctx,
  input: unknown,
  deps: ShopCourseReadDeps,
): Promise<Result<{ courses: ShopCourse[]; nextCursor: string | null }, AppError>> => {
  const refusal = keyOnlyRefusal(ctx);
  if (refusal !== null) return err(refusal);
  const tenant = authorizeTenant(ctx, 'course:catalog:read');
  if (!tenant.ok) return tenant;
  const page = await listPage(tenant.value, 'courses', input, deps,
    (requested) => deps.shopCourseCatalog.listCoursePositions(tenant.value, requested),
    (id) => hydratedCourse(tenant.value, id, deps));
  return page.ok ? ok({ courses: page.value.items, nextCursor: page.value.nextCursor }) : page;
};

export const getShopCourse = async (
  ctx: Ctx,
  id: string,
  deps: ShopCourseReadDeps,
): Promise<Result<{ course: ShopCourse }, AppError>> => {
  const refusal = keyOnlyRefusal(ctx);
  if (refusal !== null) return err(refusal);
  const tenant = authorizeTenant(ctx, 'course:catalog:read');
  if (!tenant.ok) return tenant;
  const courseId = validId(id, 'course');
  if (!courseId.ok) return courseId;
  const course = await hydratedCourse(tenant.value, courseId.value, deps);
  if (!course.ok) return course;
  return course.value === null ? err(notFound('Course not found')) : ok({ course: course.value });
};

export const listShopModules = async (
  ctx: Ctx,
  input: unknown,
  deps: ShopCourseReadDeps,
): Promise<Result<{ modules: ShopModule[]; nextCursor: string | null }, AppError>> => {
  const refusal = keyOnlyRefusal(ctx);
  if (refusal !== null) return err(refusal);
  const tenant = authorizeTenant(ctx, 'course:catalog:read');
  if (!tenant.ok) return tenant;
  const page = await listPage(tenant.value, 'modules', input, deps,
    (requested) => deps.shopCourseCatalog.listModulePositions(tenant.value, requested),
    (id) => hydratedModule(tenant.value, id, deps));
  return page.ok ? ok({ modules: page.value.items, nextCursor: page.value.nextCursor }) : page;
};

export const listShopLessons = async (
  ctx: Ctx,
  input: unknown,
  deps: ShopCourseReadDeps,
): Promise<Result<{ lessons: ShopLesson[]; nextCursor: string | null }, AppError>> => {
  const refusal = keyOnlyRefusal(ctx);
  if (refusal !== null) return err(refusal);
  const tenant = authorizeTenant(ctx, 'course:catalog:read');
  if (!tenant.ok) return tenant;
  const page = await listPage(tenant.value, 'lessons', input, deps,
    (requested) => deps.shopCourseCatalog.listLessonPositions(tenant.value, requested),
    (id) => hydratedLesson(tenant.value, id, deps));
  return page.ok ? ok({ lessons: page.value.items, nextCursor: page.value.nextCursor }) : page;
};

export const getShopLesson = async (
  ctx: Ctx,
  id: string,
  deps: ShopCourseReadDeps,
): Promise<Result<{ lesson: ShopLesson }, AppError>> => {
  const refusal = keyOnlyRefusal(ctx);
  if (refusal !== null) return err(refusal);
  const tenant = authorizeTenant(ctx, 'course:catalog:read');
  if (!tenant.ok) return tenant;
  const lessonId = validId(id, 'lesson');
  if (!lessonId.ok) return lessonId;
  const lesson = await hydratedLesson(tenant.value, lessonId.value, deps);
  if (!lesson.ok) return lesson;
  return lesson.value === null ? err(notFound('Lesson not found')) : ok({ lesson: lesson.value });
};
