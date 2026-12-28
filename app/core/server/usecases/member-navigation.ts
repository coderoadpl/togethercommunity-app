import {
  directMessagesEnabled,
  isCatalogueListed,
  ok,
  type AppError,
  type MemberNavigation,
  type MemberNavigationCourse,
  type Product,
  type Result,
  type Space,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type {
  Clock,
  CourseLessonRepository,
  CourseModuleRepository,
  CourseRepository,
  MemberCourseProgressRepository,
  PostRepository,
  ProductGrantRepository,
  ProductRepository,
  SpaceRepository,
  SpaceSeenRepository,
  SpaceSubscriptionRepository,
  TenantRepository,
} from '../ports.js';
import { fullCourseLookup } from './access.js';
import { requireMemberOrStaff, spaceVisibleToMemberScope } from './community-access.js';
import { resolveMemberAccessLookup } from './entitlements.js';
import { countCourseProgress } from './member-learning.js';

export interface MemberNavigationDeps {
  spaces: SpaceRepository;
  spaceSubscriptions: SpaceSubscriptionRepository;
  spaceSeen: SpaceSeenRepository;
  posts: PostRepository;
  grants: ProductGrantRepository;
  products: ProductRepository;
  courses: CourseRepository;
  modules: CourseModuleRepository;
  lessons: CourseLessonRepository;
  progress: MemberCourseProgressRepository;
  tenants: TenantRepository;
  clock: Clock;
}

const hasUnreadPosts = (latestPostAt: string | undefined, seenAt: string | undefined): boolean =>
  latestPostAt !== undefined && (seenAt === undefined || latestPostAt > seenAt);

const courseIdsByProduct = (
  products: Product[],
  knownCourseIds: Set<string>,
): Map<string, string[]> =>
  new Map(
    products.map((product) => [
      product.id,
      [...new Set(product.accessItems.map((item) => item.courseId))].filter((courseId) =>
        knownCourseIds.has(courseId),
      ),
    ]),
  );

const spaceCourseIds = (space: Space, coursesByProduct: Map<string, string[]>): string[] =>
  space.visibility === 'product'
    ? [...new Set(space.productIds.flatMap((productId) => coursesByProduct.get(productId) ?? []))]
    : [];

export const getMemberNavigation = async (
  ctx: Ctx,
  deps: MemberNavigationDeps,
): Promise<Result<MemberNavigation, AppError>> => {
  const actor = requireMemberOrStaff(ctx, 'space:read');
  if (!actor.ok) return actor;
  const { tenantId, userId } = actor.value;
  const scope =
    ctx.identity.staffRole === null && ctx.identity.memberId !== null
      ? { tenantId, memberId: ctx.identity.memberId }
      : null;

  const now = deps.clock.nowIso();
  let activeGrantsPromise: ReturnType<ProductGrantRepository['listActiveForMember']> | null = null;
  const cachedGrants: Pick<ProductGrantRepository, 'listActiveForMember' | 'listGrantedProducts'> = scope === null ? deps.grants : {
    listGrantedProducts: (grantTenantId, memberId) => deps.grants.listGrantedProducts(grantTenantId, memberId),
    listActiveForMember: (grantTenantId, memberId, at) => {
      if (grantTenantId !== scope.tenantId || memberId !== scope.memberId) {
        return deps.grants.listActiveForMember(grantTenantId, memberId, at);
      }
      activeGrantsPromise ??= deps.grants.listActiveForMember(grantTenantId, memberId, now);
      return activeGrantsPromise;
    },
  };
  const navigationDeps = scope === null ? deps : { grants: cachedGrants, clock: { nowIso: () => now } };

  const [spaces, courses, modules, lessons, products, settings, progressRows] = await Promise.all([
    deps.spaces.list(tenantId),
    deps.courses.list(tenantId),
    deps.modules.list(tenantId),
    deps.lessons.listOutlines(tenantId),
    deps.products.listPublishedByTenant(tenantId),
    deps.tenants.findSettings(tenantId),
    scope === null ? Promise.resolve([]) : deps.progress.listByMember(tenantId, scope.memberId),
    ...(scope === null ? [] : [cachedGrants.listActiveForMember(tenantId, scope.memberId, now)]),
  ]);
  const coursesByProduct = courseIdsByProduct(
    products,
    new Set(courses.filter((course) => !course.archivedAt).map((course) => course.id)),
  );

  const listedProducts = products.filter(isCatalogueListed);
  const publishedProductIds = new Set(listedProducts.map((product) => product.id));
  const productsById = new Map(
    listedProducts.map((product) => [product.id, { id: product.id, title: product.title }]),
  );
  const publishedProductIdsForSpace = (space: Pick<Space, 'productIds'>) =>
    space.productIds.filter((productId) => publishedProductIds.has(productId));
  const productSummariesForIds = (productIds: string[]) =>
    productIds.flatMap((productId) => {
      const product = productsById.get(productId);
      return product === undefined ? [] : [product];
    });
  const accessibleSpaces: Space[] = [];
  const lockedSpaces: Space[] = [];
  for (const space of spaces) {
    const accessible = scope === null || (await spaceVisibleToMemberScope(scope, space, navigationDeps));
    if (accessible) accessibleSpaces.push(space);
    else if (space.productIds.some((productId) => publishedProductIds.has(productId))) {
      lockedSpaces.push(space);
    }
  }

  const accessibleSpaceIds = accessibleSpaces.map((space) => space.id);
  const [followed, latestPostAt, seenMarks, lookup] = await Promise.all([
    deps.spaceSubscriptions.listForUser(tenantId, { userId, spaceIds: accessibleSpaceIds }),
    deps.posts.latestRootPostAt(tenantId, accessibleSpaceIds),
    deps.spaceSeen.listForUser(tenantId, { userId, spaceIds: accessibleSpaceIds }),
    scope === null ? Promise.resolve(null) : resolveMemberAccessLookup(scope, navigationDeps),
  ]);
  const followedIds = new Set(followed.map((subscription) => subscription.spaceId));
  const seenAtBySpace = new Map(seenMarks.map((mark) => [mark.spaceId, mark.seenAt]));

  const lessonsById = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  const progressByCourse = new Map(progressRows.map((row) => [row.courseId, row]));

  const navigationCourses: MemberNavigationCourse[] = [];
  for (const course of courses) {
    if (course.archivedAt) continue;
    const row = progressByCourse.get(course.id);
    const counts = countCourseProgress({
      course,
      modules,
      lessonsById,
      lookup: lookup ?? fullCourseLookup(course.id),
      completedLessonIds: row?.completedLessonIds ?? [],
    });
    if (counts === null) continue;
    navigationCourses.push({
      courseId: course.id,
      courseName: course.name,
      completedLessonCount: counts.completedLessonIds.length,
      accessibleLessonCount: counts.accessibleLessonCount,
      ...(row?.lastViewedLessonId === undefined
        ? {}
        : { lastViewedLessonId: row.lastViewedLessonId }),
      lastActivityAt: row?.updatedAt ?? null,
    });
  }

  return ok({
    spaces: accessibleSpaces.map((space) => ({
      id: space.id,
      slug: space.slug,
      name: space.name,
      visibility: space.visibility,
      publicReadOnly: space.publicReadOnly,
      position: space.position,
      isFollowing: followedIds.has(space.id),
      unread: hasUnreadPosts(latestPostAt.get(space.id), seenAtBySpace.get(space.id)),
      courseIds: spaceCourseIds(space, coursesByProduct),
      products: productSummariesForIds(space.productIds),
    })),
    courses: navigationCourses,
    lockedSpaces: lockedSpaces.map((space) => {
      const productIds = publishedProductIdsForSpace(space);
      return {
        id: space.id,
        slug: space.slug,
        name: space.name,
        description: space.description,
        productIds,
        products: productSummariesForIds(productIds),
      };
    }),
    directMessagesEnabled: settings === null || directMessagesEnabled(settings),
  });
};
