import {
  computeCourseModuleName,
  decodeShopCourseCatalogCursor,
  encodeShopCourseCatalogCursor,
  err,
  forbidden,
  notFound,
  ok,
  SHOP_COURSE_CATALOG_LIMITS,
  shopCourseCatalogIdSchema,
  shopCourseCatalogListQuerySchema,
  shopCourseSchema,
  shopLessonSchema,
  shopModuleSchema,
  validation,
  type AppError,
  type Result,
  type ShopCourse,
  type ShopCourseCatalogList,
  type ShopLesson,
  type ShopModule,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { ContentHash } from '../ports.js';
import type {
  ShopCourseCatalogCourseRow,
  ShopCourseCatalogLessonRow,
  ShopCourseCatalogModuleRow,
  ShopCourseCatalogPage,
  ShopCourseCatalogReader,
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

const boundedShopCatalogPage = <T extends { createdAt: string; id: string }>(
  rows: readonly T[],
  limit: number,
  nextCursor: (last: T) => string,
): ShopCatalogPage<T> => {
  const budget = SHOP_COURSE_CATALOG_LIMITS.pageBytes - ENVELOPE_RESERVE_BYTES;
  const items: T[] = [];
  let used = 0;
  for (const row of rows.slice(0, limit)) {
    const bytes = byteLength(row) + (items.length === 0 ? 0 : 1);
    if (items.length > 0 && used + bytes > budget) break;
    items.push(row);
    used += bytes;
  }
  const last = items.at(-1);
  return { items, nextCursor: items.length < rows.length && last !== undefined ? nextCursor(last) : null };
};

const listPage = async <Row, Item extends { createdAt: string; id: string }>(
  tenantId: string,
  list: ShopCourseCatalogList,
  input: unknown,
  deps: Pick<ShopCourseReadDeps, 'contentHash'>,
  read: (page: ShopCourseCatalogPage) => Promise<Row[]>,
  project: (row: Row) => Item,
): Promise<Result<ShopCatalogPage<Item>, AppError>> => {
  const page = requestedPage(tenantId, list, input, deps);
  if (!page.ok) return page;
  const rows = (await read({ after: page.value.after, limit: page.value.limit + 1 })).map(project);
  const binding = cursorBinding(deps, tenantId, list);
  return ok(boundedShopCatalogPage(rows, page.value.limit, (last) =>
    encodeShopCourseCatalogCursor(list, binding, { createdAt: last.createdAt, id: last.id })));
};

const validId = (id: string, label: string): Result<string, AppError> => {
  const parsed = shopCourseCatalogIdSchema.safeParse(id);
  return parsed.success ? ok(parsed.data) : err(validation(`Invalid ${label} id`, parsed.error.flatten()));
};

const toShopCourse = (row: ShopCourseCatalogCourseRow): ShopCourse => shopCourseSchema.parse({
  id: row.id,
  name: row.name,
  description: row.description,
  publiclyVisible: row.publiclyVisible,
  archived: row.archived,
  createdAt: row.createdAt,
  moduleIds: modulesForCourse(row, row.modules).map((module) => module.id),
});

const toShopModule = (row: ShopCourseCatalogModuleRow): ShopModule => shopModuleSchema.parse({
  id: row.id,
  title: row.title,
  prefix: row.prefix,
  name: computeCourseModuleName(row.prefix, row.title),
  courseIds: row.courseIds,
  chapters: row.chapters.map((chapter) => ({ id: chapter.id, name: chapter.name, lessonIds: chapter.lessonIds })),
  createdAt: row.createdAt,
});

const toShopLesson = (row: ShopCourseCatalogLessonRow): ShopLesson => shopLessonSchema.parse({
  id: row.id,
  name: row.name,
  isPreview: row.isPreview,
  durationMinutes: row.durationMinutes,
  createdAt: row.createdAt,
  blocks: row.blocks,
  attachmentCount: row.attachmentCount,
});

export const listShopCourses = async (
  ctx: Ctx,
  input: unknown,
  deps: ShopCourseReadDeps,
): Promise<Result<{ courses: ShopCourse[]; nextCursor: string | null }, AppError>> => {
  const refusal = keyOnlyRefusal(ctx);
  if (refusal !== null) return err(refusal);
  const tenant = authorizeTenant(ctx, 'course:catalog:read');
  if (!tenant.ok) return tenant;
  const page = await listPage(tenant.value, 'courses', input, deps, (requested) => deps.shopCourseCatalog.listCourses(tenant.value, requested), toShopCourse);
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
  const row = await deps.shopCourseCatalog.findCourse(tenant.value, courseId.value);
  return row === null ? err(notFound('Course not found')) : ok({ course: toShopCourse(row) });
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
  const page = await listPage(tenant.value, 'modules', input, deps, (requested) => deps.shopCourseCatalog.listModules(tenant.value, requested), toShopModule);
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
  const page = await listPage(tenant.value, 'lessons', input, deps, (requested) => deps.shopCourseCatalog.listLessons(tenant.value, requested), toShopLesson);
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
  const row = await deps.shopCourseCatalog.findLesson(tenant.value, lessonId.value);
  return row === null ? err(notFound('Lesson not found')) : ok({ lesson: toShopLesson(row) });
};
