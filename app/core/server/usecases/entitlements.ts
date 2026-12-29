import {
  err,
  forbidden,
  notFound,
  ok,
  validation,
  type AccessItem,
  type AppError,
  type Course,
  type CourseLesson,
  type CourseLessonOutline,
  type CourseStructureWithAccess,
  type NextLesson,
  type Product,
  type ProductGrant,
  type Result,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import { authorizeTenant } from '../authorize.js';
import type {
  Clock,
  CourseLessonRepository,
  CourseModuleRepository,
  CourseRepository,
  MemberCourseProgressRepository,
  ProductGrantRepository,
  ProductRepository,
} from '../ports.js';
import {
  aggregateAccessItems,
  buildAccessLookup,
  buildCourseStructure,
  coursesContainingLesson,
  fullCourseLookup,
  isLessonAccessibleByLookup,
  lessonLocations,
  linearizeCourse,
  locateAccessibleLesson,
  locateLesson,
  type AccessLookup,
} from './access.js';

export interface EntitlementsDeps {
  grants: ProductGrantRepository;
  clock: Clock;
}

export interface CourseAccessDeps extends EntitlementsDeps {
  courses: CourseRepository;
  modules: CourseModuleRepository;
  lessons: CourseLessonRepository;
  progress: MemberCourseProgressRepository;
  products: ProductRepository;
}

interface MemberScope {
  tenantId: string;
  memberId: string;
}

const requireMember = (ctx: Ctx, capability: 'member:product:read'): Result<MemberScope, AppError> => {
  const tenant = authorizeTenant(ctx, capability);
  if (!tenant.ok) return tenant;
  if (!ctx.identity.memberId) return err(forbidden('Only members have entitlements'));
  return ok({ tenantId: tenant.value, memberId: ctx.identity.memberId });
};

const isStaff = (ctx: Ctx): boolean => ctx.identity.staffRole !== null;

const isAnonymous = (ctx: Ctx): boolean =>
  ctx.identity.memberId === null && ctx.identity.staffRole === null;

/**
 * A free preview reaches an anonymous visitor only through a publicly visible
 * course; without one the lesson stays behind the login nudge.
 */
const previewOpenToAnonymous = async (
  tenantId: string,
  lessonId: string,
  deps: Pick<CourseAccessDeps, 'courses' | 'modules'>,
): Promise<boolean> => {
  const [courses, modules] = await Promise.all([deps.courses.list(tenantId), deps.modules.list(tenantId)]);
  return coursesContainingLesson(lessonId, courses, modules).some((course) => course.publiclyVisible && !course.archivedAt);
};

export const activeMemberGrants = async (
  scope: MemberScope,
  now: string,
  deps: { grants: Pick<ProductGrantRepository, 'listActiveForMember'> },
): Promise<ProductGrant[]> => deps.grants.listActiveForMember(scope.tenantId, scope.memberId, now);

export const resolveMemberEntitlements = async (
  ctx: Ctx,
  deps: EntitlementsDeps,
): Promise<Result<AccessItem[], AppError>> => {
  const scope = requireMember(ctx, 'member:product:read');
  if (!scope.ok) return scope;

  const activeGrants = await activeMemberGrants(scope.value, deps.clock.nowIso(), deps);
  if (activeGrants.length === 0) return ok([]);

  const activeProductIds = new Set(activeGrants.map((grant) => grant.productId));
  const grantedProducts = await deps.grants.listGrantedProducts(
    scope.value.tenantId,
    scope.value.memberId,
  );
  const activeProducts = grantedProducts.filter((product) => activeProductIds.has(product.id));
  return ok(aggregateAccessItems(activeProducts));
};

export const resolveMemberAccessLookup = async (
  scope: MemberScope,
  deps: { grants: Pick<ProductGrantRepository, 'listActiveForMember' | 'listGrantedProducts'>; clock: Clock },
): Promise<AccessLookup> => {
  const activeGrants = await activeMemberGrants(scope, deps.clock.nowIso(), deps);
  if (activeGrants.length === 0) return buildAccessLookup([]);
  const activeProductIds = new Set(activeGrants.map((grant) => grant.productId));
  const grantedProducts = await deps.grants.listGrantedProducts(scope.tenantId, scope.memberId);
  const activeProducts = grantedProducts.filter((product) => activeProductIds.has(product.id));
  return buildAccessLookup(aggregateAccessItems(activeProducts));
};

const lessonMap = (lessons: CourseLessonOutline[]): Map<string, CourseLessonOutline> =>
  new Map(lessons.map((lesson) => [lesson.id, lesson]));

export const isLessonAccessible = async (
  ctx: Ctx,
  lessonId: string,
  deps: CourseAccessDeps,
): Promise<Result<void, AppError>> => {
  const tenant = authorizeTenant(ctx, 'lesson:play');
  if (!tenant.ok) return tenant;
  if (!lessonId) return err(validation('lessonId is required'));
  if (isStaff(ctx)) return ok(undefined);
  if (!ctx.identity.memberId) return err(forbidden('Only members have entitlements'));

  const [courses, modules] = await Promise.all([
    deps.courses.list(tenant.value),
    deps.modules.list(tenant.value),
  ]);
  const locations = lessonLocations(lessonId, courses, modules);
  if (locations.length === 0) return err(notFound(`No lesson "${lessonId}" in this tenant`));

  const lookup = await resolveMemberAccessLookup(
    { tenantId: tenant.value, memberId: ctx.identity.memberId },
    deps,
  );
  return locations.some((location) =>
    isLessonAccessibleByLookup(lookup, { courseId: location.course.id, moduleId: location.moduleId, lessonId }))
    ? ok(undefined)
    : err(forbidden('This lesson is not accessible'));
};

export const getAccessibleLesson = async (
  ctx: Ctx,
  lessonId: string,
  deps: CourseAccessDeps,
): Promise<Result<CourseLesson, AppError>> => {
  const tenant = authorizeTenant(ctx, 'lesson:play');
  if (!tenant.ok) return tenant;
  const lesson = await deps.lessons.findById(tenant.value, lessonId);
  if (lesson?.isPreview === true) {
    if (!isAnonymous(ctx)) return ok(lesson);
    return (await previewOpenToAnonymous(tenant.value, lessonId, deps))
      ? ok(lesson)
      : err(forbidden('This lesson is not accessible'));
  }
  const access = await isLessonAccessible(ctx, lessonId, deps);
  if (!access.ok) return access;
  if (!lesson) return err(notFound(`No lesson "${lessonId}" in this tenant`));
  return ok(lesson);
};

export const getCourseStructureWithAccess = async (
  ctx: Ctx,
  courseId: string,
  deps: CourseAccessDeps,
): Promise<Result<CourseStructureWithAccess, AppError>> => {
  const tenant = authorizeTenant(ctx, 'lesson:play');
  if (!tenant.ok) return tenant;
  if (!courseId) return err(validation('courseId is required'));
  if (!isStaff(ctx) && !ctx.identity.memberId) {
    return err(forbidden('Only members or staff can view course structure'));
  }

  const course = await deps.courses.findById(tenant.value, courseId);
  if (!course) return err(notFound(`No course "${courseId}" in this tenant`));

  const [modules, lessons] = await Promise.all([
    deps.modules.list(tenant.value),
    deps.lessons.listOutlines(tenant.value),
  ]);

  let lookup: AccessLookup;
  let completedLessonIds = new Set<string>();
  let publishedProducts: Product[] = [];
  if (isStaff(ctx)) {
    lookup = fullCourseLookup(course.id);
  } else if (ctx.identity.memberId) {
    const scope = { tenantId: tenant.value, memberId: ctx.identity.memberId };
    lookup = await resolveMemberAccessLookup(scope, deps);
    const existing = await deps.progress.findByMemberAndCourse(tenant.value, {
      memberId: scope.memberId,
      courseId: course.id,
    });
    if (existing) completedLessonIds = new Set(existing.completedLessonIds);
    publishedProducts = await deps.products.listPublishedByTenant(tenant.value);
  } else {
    lookup = buildAccessLookup([]);
  }

  return ok(
    buildCourseStructure(
      course,
      modules,
      lessonMap(lessons),
      lookup,
      completedLessonIds,
      publishedProducts,
    ),
  );
};

export const listMyCourses = async (
  ctx: Ctx,
  deps: CourseAccessDeps,
): Promise<Result<Course[], AppError>> => {
  const tenant = authorizeTenant(ctx, 'lesson:play');
  if (!tenant.ok) return tenant;

  const courses = (await deps.courses.list(tenant.value)).filter((course) => !course.archivedAt);
  if (isStaff(ctx)) return ok(courses);
  if (!ctx.identity.memberId) return err(forbidden('Only members can list their courses'));

  const [modules, lessons] = await Promise.all([
    deps.modules.list(tenant.value),
    deps.lessons.listOutlines(tenant.value),
  ]);
  const lookup = await resolveMemberAccessLookup(
    { tenantId: tenant.value, memberId: ctx.identity.memberId },
    deps,
  );
  const lessonsById = lessonMap(lessons);
  const accessible = courses.filter((course) => {
    const structure = buildCourseStructure(course, modules, lessonsById, lookup, new Set());
    return structure.accessStatus !== 'not-accessible';
  });
  return ok(accessible);
};

export const getNextLesson = async (
  ctx: Ctx,
  lessonId: string,
  deps: CourseAccessDeps,
): Promise<Result<NextLesson, AppError>> => {
  const tenant = authorizeTenant(ctx, 'lesson:play');
  if (!tenant.ok) return tenant;
  if (!lessonId) return err(validation('lessonId is required'));
  if (!isStaff(ctx) && !ctx.identity.memberId) {
    return err(forbidden('Only members or staff can navigate lessons'));
  }

  const [courses, modules, lessons] = await Promise.all([
    deps.courses.list(tenant.value),
    deps.modules.list(tenant.value),
    deps.lessons.listOutlines(tenant.value),
  ]);
  const first = locateLesson(lessonId, courses, modules);
  if (!first) return err(notFound(`No lesson "${lessonId}" in this tenant`));
  const location = isStaff(ctx) || !ctx.identity.memberId
    ? first
    : locateAccessibleLesson(
      lessonId, courses, modules,
      await resolveMemberAccessLookup({ tenantId: tenant.value, memberId: ctx.identity.memberId }, deps),
    ) ?? first;

  const linear = linearizeCourse(location.course, modules, lessonMap(lessons));
  const index = linear.findIndex((content) =>
    content.lessonId === lessonId && content.moduleId === location.moduleId && content.chapterId === location.chapterId);
  const next = index >= 0 ? linear[index + 1] : undefined;
  return ok(next ? { id: next.lessonId, name: next.name } : null);
};
