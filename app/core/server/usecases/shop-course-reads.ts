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
  shopCourseCatalogPositionSchema,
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

const PLAIN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u;

const unreadable = (kind: 'course' | 'module' | 'lesson', id: string): AppError =>
  internal(PLAIN_ID_PATTERN.test(id)
    ? `The stored ${kind} ${id} does not fit the course structure answer`
    : `A stored ${kind} does not fit the course structure answer`);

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

interface StoredRow {
  id: string;
  instant: string | null;
}

type Projection<Row, Item> = (row: Row) => Result<Item, AppError>;

const emitted = <Row extends StoredRow, Item>(
  kind: 'course' | 'module' | 'lesson',
  row: Row,
  project: Projection<Row, Item>,
): Result<{ item: Item; position: ShopCourseCatalogPosition }, AppError> => {
  const position = shopCourseCatalogPositionSchema.safeParse({ instant: row.instant, id: row.id });
  if (!position.success) return err(unreadable(kind, row.id));
  const item = project(row);
  return item.ok ? ok({ item: item.value, position: position.data }) : item;
};

const listPage = async <Row extends StoredRow, Item>(
  tenantId: string,
  list: ShopCourseCatalogList,
  kind: 'course' | 'module' | 'lesson',
  input: unknown,
  deps: Pick<ShopCourseReadDeps, 'contentHash'>,
  read: (page: ShopCourseCatalogPage) => Promise<Row[]>,
  projection: (rows: readonly Row[]) => Promise<Projection<Row, Item>>,
): Promise<Result<ShopCatalogPage<Item>, AppError>> => {
  const page = requestedPage(tenantId, list, input, deps);
  if (!page.ok) return page;
  const rows = await read({ after: page.value.after, limit: page.value.limit + 1 });
  const answerable = rows.slice(0, page.value.limit);
  const project = await projection(answerable);
  const budget = SHOP_COURSE_CATALOG_LIMITS.pageBytes - ENVELOPE_RESERVE_BYTES;
  const items: Item[] = [];
  let used = 0;
  let last: ShopCourseCatalogPosition | null = null;
  for (const row of answerable) {
    if (items.length > 0 && used >= budget) break;
    const next = emitted(kind, row, project);
    if (!next.ok) return next;
    const bytes = byteLength(next.value.item) + (items.length === 0 ? 0 : 1);
    if (items.length > 0 && used + bytes > budget) break;
    items.push(next.value.item);
    used += bytes;
    last = next.value.position;
  }
  const nextCursor = items.length < rows.length && last !== null
    ? encodeShopCourseCatalogCursor(list, cursorBinding(deps, tenantId, list), last)
    : null;
  return ok({ items, nextCursor });
};

const validId = (id: string, label: string): Result<string, AppError> => {
  const parsed = shopCourseCatalogIdSchema.safeParse(id);
  return parsed.success ? ok(parsed.data) : err(validation(`Invalid ${label} id`, parsed.error.flatten()));
};

const byCreation = (a: StoredRow, b: StoredRow): number => {
  if (a.instant === b.instant) return a.id.localeCompare(b.id);
  if (a.instant === null) return 1;
  if (b.instant === null) return -1;
  return a.instant < b.instant ? -1 : 1;
};

const courseProjection = async (
  tenantId: string,
  rows: readonly StoredShopCourse[],
  reader: ShopCourseCatalogReader,
): Promise<Projection<StoredShopCourse, ShopCourse>> => {
  const modules = (await reader.modulesOfCourses(tenantId, rows.map((row) => row.id))).flatMap((module) => {
    const courseIds = storedShopCatalogIdsSchema.safeParse(module.storedCourseIds);
    return courseIds.success ? [{ id: module.id, instant: module.instant, courseIds: new Set(courseIds.data) }] : [];
  });
  return (row) => {
    const moduleOrder = storedShopCatalogIdsSchema.safeParse(row.storedModuleOrder);
    if (!moduleOrder.success) return err(unreadable('course', row.id));
    const rank = new Map(moduleOrder.data.map((moduleId, index) => [moduleId, index]));
    const moduleIds = modules
      .filter((module) => module.courseIds.has(row.id))
      .sort((a, b) => {
        const rankA = rank.get(a.id) ?? Number.POSITIVE_INFINITY;
        const rankB = rank.get(b.id) ?? Number.POSITIVE_INFINITY;
        return rankA === rankB ? byCreation(a, b) : rankA - rankB;
      })
      .map((module) => module.id);
    const course = shopCourseSchema.safeParse({
      id: row.id,
      name: row.name,
      publiclyVisible: row.publiclyVisible,
      archived: row.archived,
      createdAt: row.createdAt,
      moduleIds,
    });
    return course.success ? ok(course.data) : err(unreadable('course', row.id));
  };
};

const storedReferences = (row: StoredShopModule) => {
  const courseIds = storedShopCatalogIdsSchema.safeParse(row.storedCourseIds);
  const chapters = storedShopModuleChaptersSchema.safeParse(row.storedChapters);
  return courseIds.success && chapters.success ? { courseIds: courseIds.data, chapters: chapters.data } : null;
};

const moduleProjection = async (
  tenantId: string,
  rows: readonly StoredShopModule[],
  reader: ShopCourseCatalogReader,
): Promise<Projection<StoredShopModule, ShopModule>> => {
  const references = rows.flatMap((row) => storedReferences(row) ?? []);
  const workspaceCourses = new Set(await reader.existingCourseIds(tenantId, references.flatMap((stored) => stored.courseIds)));
  const workspaceLessons = new Set(await reader.existingLessonIds(tenantId, references.flatMap((stored) =>
    stored.chapters.flatMap((chapter) => chapter.contents.map((content) => content.lessonId)))));
  return (row) => {
    const stored = storedReferences(row);
    if (stored === null) return err(unreadable('module', row.id));
    const module = shopModuleSchema.safeParse({
      id: row.id,
      title: row.title,
      prefix: row.prefix,
      name: computeCourseModuleName(row.prefix, row.title),
      courseIds: stored.courseIds.filter((courseId) => workspaceCourses.has(courseId)),
      chapters: stored.chapters.map((chapter) => ({
        id: chapter.id,
        name: chapter.name,
        lessonIds: chapter.contents.map((content) => content.lessonId).filter((lessonId) => workspaceLessons.has(lessonId)),
      })),
      createdAt: row.createdAt,
    });
    return module.success ? ok(module.data) : err(unreadable('module', row.id));
  };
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

export const listShopCourses = async (
  ctx: Ctx,
  input: unknown,
  deps: ShopCourseReadDeps,
): Promise<Result<{ courses: ShopCourse[]; nextCursor: string | null }, AppError>> => {
  const refusal = keyOnlyRefusal(ctx);
  if (refusal !== null) return err(refusal);
  const tenant = authorizeTenant(ctx, 'course:catalog:read');
  if (!tenant.ok) return tenant;
  const page = await listPage(tenant.value, 'courses', 'course', input, deps,
    (requested) => deps.shopCourseCatalog.listCourses(tenant.value, requested),
    (rows) => courseProjection(tenant.value, rows, deps.shopCourseCatalog));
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
  if (row === null) return err(notFound('Course not found'));
  const course = emitted('course', row, await courseProjection(tenant.value, [row], deps.shopCourseCatalog));
  return course.ok ? ok({ course: course.value.item }) : course;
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
  const page = await listPage(tenant.value, 'modules', 'module', input, deps,
    (requested) => deps.shopCourseCatalog.listModules(tenant.value, requested),
    (rows) => moduleProjection(tenant.value, rows, deps.shopCourseCatalog));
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
  const page = await listPage(tenant.value, 'lessons', 'lesson', input, deps,
    (requested) => deps.shopCourseCatalog.listLessons(tenant.value, requested),
    async () => toShopLesson);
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
  if (row === null) return err(notFound('Lesson not found'));
  const lesson = emitted('lesson', row, toShopLesson);
  return lesson.ok ? ok({ lesson: lesson.value.item }) : lesson;
};
