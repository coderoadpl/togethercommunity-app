import { describe, expect, it } from 'vitest';

import {
  computeCourseModuleName,
  tenantSettingsSchema,
  type Course,
  type CourseLesson,
  type CourseModule,
  type Identity,
  type MemberCourseProgress,
  type Product,
  type ProductGrant,
  type Space,
  type TenantSettings,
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
  SpaceSubscription,
  SpaceSubscriptionRepository,
  TenantRepository,
} from '../ports.js';
import { getMemberNavigation, type MemberNavigationDeps } from './member-navigation.js';

const NOW = '2026-06-01T00:00:00.000Z';
const PAST = '2026-01-01T00:00:00.000Z';
const EARLIER = '2026-05-01T00:00:00.000Z';

const identity = (over: Partial<Identity>): Identity => ({
  userId: 'u-mem1',
  email: 'mem1@together.dev',
  name: 'Member One',
  emailVerified: true,
  tenantAccess: 'member',
  tenantId: 't1',
  tenantSlug: 'acme',
  tenantName: 'Acme',
  staffRole: null,
  memberId: 'mem1',
  image: null,
  memberDisplayName: null,
  memberBannedAt: null,
  memberDmOptOutAt: null,
  memberLanguage: null,
  memberVideoAutoplay: false,
  ...over,
});

const memberCtx = (over: Partial<Identity> = {}): Ctx => ({ identity: identity(over) });

const staffCtx = (): Ctx => ({
  identity: identity({ userId: 'u-staff', staffRole: 'owner', memberId: null }),
});

const space = (over: Partial<Space>): Space => ({
  id: 's-open',
  tenantId: 't1',
  slug: 's-open',
  name: 'Open space',
  description: null,
  visibility: 'members',
  productIds: [],
  publicReadOnly: false,
  position: 0,
  archivedAt: null,
  createdAt: PAST,
  ...over,
});

const lesson = (id: string): CourseLesson => ({
  id,
  tenantId: 't1',
  name: `Lesson ${id}`,
  isPreview: false,
  contents: [],
  legacyId: null,
  createdAt: PAST,
});

const module = (
  id: string,
  lessonIds: string[],
  courseIds: string[],
): CourseModule => ({
  id,
  tenantId: 't1',
  courseIds,
  title: `Module ${id}`,
  prefix: null,
  name: computeCourseModuleName(null, `Module ${id}`),
  chapters: [
    {
      id: `ch-${id}`,
      name: `Chapter ${id}`,
      contents: lessonIds.map((lessonId) => ({
        id: `c-${lessonId}`,
        name: `C ${lessonId}`,
        lessonId,
      })),
    },
  ],
  legacyId: null,
  createdAt: PAST,
});

const course = (id: string): Course => ({
  id,
  tenantId: 't1',
  name: `Course ${id}`,
  description: '',
  imageUrl: null,
  moduleOrder: [],
  publiclyVisible: false,
  legacyId: null,
  createdAt: PAST,
});

const product = (id: string, accessItems: Product['accessItems']): Product => ({
  id,
  tenantId: 't1',
  type: 'course',
  slug: id,
  title: `Product ${id}`,
  description: '',
  coverUrl: null,
  priceCents: 0,
  currency: 'PLN',
  visibility: 'listed',
  salesChannel: 'any',
  deliveryMethod: 'pickup',
  published: true,
  accessItems,
  legacyId: null,
  createdAt: PAST,
});

const grant = (id: string, productId: string): ProductGrant => ({
  mode: 'live',
  id,
  tenantId: 't1',
  memberId: 'mem1',
  productId,
  source: 'manual',
  startsAt: PAST,
  expiresAt: null,
  legacyId: null,
  createdAt: PAST,
});

const progressRow = (
  courseId: string,
  completedLessonIds: string[],
  lastViewedLessonId?: string,
): MemberCourseProgress => ({
  id: `prog-${courseId}`,
  tenantId: 't1',
  memberId: 'mem1',
  courseId,
  completedLessonIds,
  ...(lastViewedLessonId === undefined ? {} : { lastViewedLessonId }),
  updatedAt: EARLIER,
});

const m1 = module('m1', ['l1', 'l2', 'l3'], ['c1']);
const m2 = module('m2', ['l4'], ['c1']);
const m3 = module('m3', ['l5'], ['c2']);

const allCourses = [course('c1'), course('c2')];
const allModules = [m1, m2, m3];
const allLessons = ['l1', 'l2', 'l3', 'l4', 'l5'].map(lesson);

const pModuleM1 = product('p-module-m1', [{ level: 'modules', courseId: 'c1', moduleIds: ['m1'] }]);
const pCourseC2 = product('p-course-c2', [{ level: 'course', courseId: 'c2' }]);

const openSpace = space({});
const entitledSpace = space({
  id: 's-module',
  slug: 's-module',
  name: 'Module space',
  visibility: 'product',
  productIds: ['p-module-m1'],
  position: 1,
});
const lockedSpace = space({
  id: 's-locked',
  slug: 's-locked',
  name: 'Locked space',
  description: 'Sold separately',
  visibility: 'product',
  productIds: ['p-course-c2'],
  position: 2,
});
const archivedSpace = space({
  id: 's-archived',
  slug: 's-archived',
  name: 'Archived space',
  position: 3,
  archivedAt: EARLIER,
});

const allSpaces = [openSpace, entitledSpace, lockedSpace, archivedSpace];

const clock: Clock = { nowIso: () => NOW };

const tenantsRepo = (directMessagesEnabled: boolean): TenantRepository => ({
  findById: async () => null,
  findBySlug: async () => null,
  findSole: async () => null,
  findSettings: async (): Promise<TenantSettings> =>
    tenantSettingsSchema.parse({
      name: 'Tenant',
      billingPortalUrl: null,
      bunnyStreamLibraryId: null,
      directMessagesEnabled,
    }),
  changeSettings: async () => null,
  createTenantWithOwnerGrant: async () => null,
  hasAny: async () => true,
});

const deps = (input: {
  courses?: Course[];
  spaces?: Space[];
  products?: Product[];
  grants?: ProductGrant[];
  progress?: MemberCourseProgress[];
  follows?: SpaceSubscription[];
  latestRootPostAt?: Record<string, string>;
  seenMarks?: Array<{ spaceId: string; seenAt: string }>;
  directMessagesEnabled?: boolean;
}): MemberNavigationDeps => {
  const spaces = input.spaces ?? allSpaces;
  const products = input.products ?? [];
  const grants = input.grants ?? [];
  const progress = input.progress ?? [];
  const follows = input.follows ?? [];
  const latestRootPostAt = input.latestRootPostAt ?? {};
  const seenMarks = input.seenMarks ?? [];

  const spacesRepo: SpaceRepository = {
    list: async (tenantId, options) =>
      spaces.filter(
        (row) =>
          row.tenantId === tenantId && (options?.includeArchived === true || row.archivedAt === null),
      ),
    findById: async () => null,
    findBySlug: async () => null,
    create: async () => undefined,
    update: async () => null,
    setArchived: async () => null,
    delete: async () => false,
    stats: async () => new Map(),
  };

  const spaceSubscriptionsRepo: SpaceSubscriptionRepository = {
    follow: async () => undefined,
    unfollow: async () => false,
    listFollowersPage: async () => [],
    listForUser: async (tenantId, query) =>
      follows.filter(
        (row) =>
          row.tenantId === tenantId &&
          row.userId === query.userId &&
          query.spaceIds.includes(row.spaceId),
      ),
  };

  const postsRepo: PostRepository = {
    createPost: async (_tenantId, post) => post,
    findById: async () => null,
    findByIds: async () => [],
    countByAuthorSince: async () => 0,
    listRecentBodiesByAuthor: async () => [],
    listByAuthor: async () => [],
    listThreadsForContext: async () => ({ threads: [], nextCursor: null }),
    listThreadsForSpaces: async () => ({ threads: [], nextCursor: null }),
    listRepliesForRoots: async () => new Map(),
    countRepliesIncludingDeleted: async () => new Map(),
    listReplies: async () => [],
    updateBody: async () => null,
    softDelete: async () => null,
    purge: async () => false,
    setPinned: async () => null,
    listPinnedForContext: async () => [],
    countPinnedForContext: async () => 0,
    latestRootPostAt: async (_tenantId, spaceIds) =>
      new Map(Object.entries(latestRootPostAt).filter(([spaceId]) => spaceIds.includes(spaceId))),
    search: async () => [],
  };

  const spaceSeenRepo: SpaceSeenRepository = {
    markSeen: async () => undefined,
    listForUser: async (_tenantId, query) =>
      seenMarks.filter((row) => query.spaceIds.includes(row.spaceId)),
  };

  const grantsRepo: ProductGrantRepository = {
    findById: async () => null,
    findGrant: async () => null,
    createGrant: async () => true,
    setGrantWindow: async () => null,
    revokeGrant: async () => null,
    listForMemberWithProductNames: async () => [],
    listActiveForMember: async (tenantId, memberId, now) =>
      grants.filter(
        (row) =>
          row.tenantId === tenantId &&
          row.memberId === memberId &&
          row.startsAt <= now &&
          (row.expiresAt === null || row.expiresAt >= now),
      ),
    listGrantedProducts: async (tenantId, memberId) => {
      const ids = new Set(
        grants
          .filter((row) => row.tenantId === tenantId && row.memberId === memberId)
          .map((row) => row.productId),
      );
      return products.filter((row) => row.tenantId === tenantId && ids.has(row.id));
    },
  };

  const productsRepo: ProductRepository = {
    listByTenant: async (tenantId) => products.filter((row) => row.tenantId === tenantId),
    listPublishedByTenant: async (tenantId) =>
      products.filter((row) => row.tenantId === tenantId && row.published),
    findById: async (_t, id) => products.find((row) => row.id === id) ?? null,
    create: async () => 'created',
    updateAccessItems: async () => null,
    setPublished: async () => undefined,
    bumpContentVersion: async () => undefined,
  };

  const coursesRepo: CourseRepository = {
    list: async () => input.courses ?? allCourses,
    findById: async (_t, id) => allCourses.find((row) => row.id === id) ?? null,
    findByIds: async (_t, ids) => allCourses.filter((row) => ids.includes(row.id)),
    create: async () => undefined,
    delete: async () => false,
  };

  const modulesRepo: CourseModuleRepository = {
    list: async () => allModules,
    findById: async (_t, id) => allModules.find((row) => row.id === id) ?? null,
    findByIds: async (_t, ids) => allModules.filter((row) => ids.includes(row.id)),
    create: async () => undefined,
    delete: async () => false,
  };

  const lessonsRepo: CourseLessonRepository = {
    list: async () => allLessons,
    listPreviews: async () => [],
    listOutlines: async () => allLessons,
    findById: async (_t, id) => allLessons.find((row) => row.id === id) ?? null,
    findByIds: async (_t, ids) => allLessons.filter((row) => ids.includes(row.id)),
    create: async () => undefined,
    delete: async () => false,
  };

  const progressRepo: MemberCourseProgressRepository = {
    findByMemberAndCourse: async () => null,
    listByMember: async (tenantId, memberId) =>
      progress.filter((row) => row.tenantId === tenantId && row.memberId === memberId),
    addCompletedLesson: async () => {
      throw new Error('not used');
    },
    removeCompletedLesson: async () => [],
    setLastViewed: async () => {
      throw new Error('not used');
    },
    update: async (_t, row) => row,
    countReferencingLesson: async () => 0,
  };

  return {
    spaces: spacesRepo,
    spaceSubscriptions: spaceSubscriptionsRepo,
    spaceSeen: spaceSeenRepo,
    posts: postsRepo,
    grants: grantsRepo,
    products: productsRepo,
    courses: coursesRepo,
    modules: modulesRepo,
    lessons: lessonsRepo,
    progress: progressRepo,
    tenants: tenantsRepo(input.directMessagesEnabled ?? true),
    clock,
  };
};

const entitledToModuleM1 = {
  products: [pModuleM1, pCourseC2],
  grants: [grant('g1', 'p-module-m1')],
};

const pBothCourses = product('p-both', [
  { level: 'course', courseId: 'c1' },
  { level: 'lessons', courseId: 'c2', lessonIds: ['l5'] },
]);
const pForgottenCourse = product('p-forgotten', [{ level: 'course', courseId: 'c-removed' }]);

const secondModuleSpace = space({
  id: 's-module-2',
  slug: 's-module-2',
  name: 'Second module space',
  visibility: 'product',
  productIds: ['p-module-m1'],
  position: 4,
});

const sharedSpace = space({
  id: 's-shared',
  slug: 's-shared',
  name: 'Shared space',
  visibility: 'product',
  productIds: ['p-both'],
  position: 5,
});

const forgottenCourseSpace = space({
  id: 's-forgotten',
  slug: 's-forgotten',
  name: 'Forgotten course space',
  visibility: 'product',
  productIds: ['p-forgotten'],
  position: 6,
});

describe('getMemberNavigation', () => {
  it('requires a tenant', async () => {
    const result = await getMemberNavigation(memberCtx({ tenantId: null }), deps({}));
    expect(result).toMatchObject({ ok: false, error: { code: 'tenant_not_found' } });
  });

  it('forbids an identity that is neither a member nor staff', async () => {
    const result = await getMemberNavigation(memberCtx({ memberId: null }), deps({}));
    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('splits spaces by entitlement and never exposes an archived space', async () => {
    const result = await getMemberNavigation(memberCtx(), deps(entitledToModuleM1));
    expect(result).toMatchObject({
      ok: true,
      value: {
        spaces: [
          { id: 's-open', visibility: 'members', position: 0, isFollowing: false },
          { id: 's-module', visibility: 'product', position: 1, isFollowing: false },
        ],
        lockedSpaces: [
          {
            id: 's-locked',
            slug: 's-locked',
            name: 'Locked space',
            description: 'Sold separately',
            productIds: ['p-course-c2'],
          },
        ],
      },
    });
  });

  it('joins the follow state of the viewing user', async () => {
    const result = await getMemberNavigation(
      memberCtx(),
      deps({
        ...entitledToModuleM1,
        follows: [{ tenantId: 't1', userId: 'u-mem1', spaceId: 's-module', createdAt: PAST }],
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        spaces: [{ id: 's-open', isFollowing: false }, { id: 's-module', isFollowing: true }],
      },
    });
  });

  it('counts completions inside the entitled lessons and carries the last viewed lesson', async () => {
    const result = await getMemberNavigation(
      memberCtx(),
      deps({
        ...entitledToModuleM1,
        progress: [progressRow('c1', ['l1', 'l4'], 'l2')],
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        courses: [
          {
            courseId: 'c1',
            courseName: 'Course c1',
            completedLessonCount: 1,
            accessibleLessonCount: 3,
            lastViewedLessonId: 'l2',
            lastActivityAt: EARLIER,
          },
        ],
      },
    });
  });

  it('skips courses without an accessible lesson', async () => {
    const result = await getMemberNavigation(memberCtx(), deps(entitledToModuleM1));
    expect(result).toMatchObject({ ok: true, value: { courses: [{ courseId: 'c1' }] } });
  });

  it('omits the last viewed lesson and the activity stamp before the first visit', async () => {
    const result = await getMemberNavigation(
      memberCtx(),
      deps({ products: [pCourseC2], grants: [grant('g1', 'p-course-c2')] }),
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        courses: [
          {
            courseId: 'c2',
            completedLessonCount: 0,
            accessibleLessonCount: 1,
            lastActivityAt: null,
          },
        ],
      },
    });
    expect(result.ok && result.value.courses[0]).not.toHaveProperty('lastViewedLessonId');
  });

  it('flags a space whose newest root post is younger than the viewer mark', async () => {
    const result = await getMemberNavigation(
      memberCtx(),
      deps({
        ...entitledToModuleM1,
        latestRootPostAt: { 's-open': '2026-05-20T00:00:00.000Z', 's-module': '2026-05-20T00:00:00.000Z' },
        seenMarks: [{ spaceId: 's-open', seenAt: '2026-05-10T00:00:00.000Z' }, { spaceId: 's-module', seenAt: '2026-05-25T00:00:00.000Z' }],
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      value: { spaces: [{ id: 's-open', unread: true }, { id: 's-module', unread: false }] },
    });
  });

  it('flags a never-seen space with posts and stays quiet for an empty one', async () => {
    const result = await getMemberNavigation(
      memberCtx(),
      deps({ ...entitledToModuleM1, latestRootPostAt: { 's-open': EARLIER } }),
    );
    expect(result).toMatchObject({
      ok: true,
      value: { spaces: [{ id: 's-open', unread: true }, { id: 's-module', unread: false }] },
    });
  });

  it('hides a locked space that only an unpublished product would unlock', async () => {
    const result = await getMemberNavigation(
      memberCtx(),
      deps({
        ...entitledToModuleM1,
        products: [pModuleM1, { ...pCourseC2, published: false }],
      }),
    );
    expect(result).toMatchObject({ ok: true, value: { lockedSpaces: [] } });
  });

  it('uses the published checkout product when a draft product is listed first', async () => {
    const draftFirstSpace = space({
      id: 's-draft-first',
      slug: 's-draft-first',
      name: 'Draft first',
      visibility: 'product',
      productIds: ['p-draft', 'p-course-c2'],
    });
    const draftProduct = {
      ...product('p-draft', [{ level: 'course', courseId: 'c1' }]),
      published: false,
    };

    const result = await getMemberNavigation(
      memberCtx(),
      deps({ spaces: [draftFirstSpace], products: [draftProduct, pCourseC2] }),
    );

    expect(result).toMatchObject({
      ok: true,
      value: {
        lockedSpaces: [
          {
            id: 's-draft-first',
            productIds: ['p-course-c2'],
            products: [{ id: 'p-course-c2', title: 'Product p-course-c2' }],
          },
        ],
      },
    });
  });

  it('never flags a locked space', async () => {
    const result = await getMemberNavigation(
      memberCtx(),
      deps({ ...entitledToModuleM1, latestRootPostAt: { 's-locked': NOW } }),
    );
    expect(result.ok && result.value.lockedSpaces[0]).not.toHaveProperty('unread');
  });

  it('associates a product-gated space with the course its product grants', async () => {
    const result = await getMemberNavigation(
      memberCtx(),
      deps({ spaces: [openSpace, entitledSpace], ...entitledToModuleM1 }),
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        spaces: [
          { id: 's-open', courseIds: [] },
          { id: 's-module', courseIds: ['c1'] },
        ],
      },
    });
  });

  it('carries public flags and product summaries for sidebar labels', async () => {
    const result = await getMemberNavigation(
      memberCtx(),
      deps({
        spaces: [{ ...openSpace, publicReadOnly: true }, entitledSpace],
        products: [pModuleM1],
        grants: [grant('g1', 'p-module-m1')],
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        spaces: [
          { id: 's-open', publicReadOnly: true, products: [] },
          { id: 's-module', products: [{ id: 'p-module-m1', title: 'Product p-module-m1' }] },
        ],
      },
    });
  });

  it('associates every space gated by the same product with that course', async () => {
    const result = await getMemberNavigation(
      memberCtx(),
      deps({ spaces: [entitledSpace, secondModuleSpace], ...entitledToModuleM1 }),
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        spaces: [
          { id: 's-module', courseIds: ['c1'] },
          { id: 's-module-2', courseIds: ['c1'] },
        ],
      },
    });
  });

  it('carries every course a shared gating product grants', async () => {
    const result = await getMemberNavigation(
      memberCtx(),
      deps({
        spaces: [sharedSpace],
        products: [pBothCourses],
        grants: [grant('g1', 'p-both')],
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      value: { spaces: [{ id: 's-shared', courseIds: ['c1', 'c2'] }] },
    });
  });

  it('leaves a space unassociated when its products grant no course of this tenant', async () => {
    const result = await getMemberNavigation(
      memberCtx(),
      deps({
        spaces: [forgottenCourseSpace],
        products: [pForgottenCourse],
        grants: [grant('g1', 'p-forgotten')],
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      value: { spaces: [{ id: 's-forgotten', courseIds: [] }] },
    });
  });

  it('gives staff every space and course without any entitlement', async () => {
    const result = await getMemberNavigation(staffCtx(), deps({}));
    expect(result).toMatchObject({
      ok: true,
      value: {
        spaces: [{ id: 's-open' }, { id: 's-module' }, { id: 's-locked' }],
        lockedSpaces: [],
        courses: [
          { courseId: 'c1', accessibleLessonCount: 4, completedLessonCount: 0 },
          { courseId: 'c2', accessibleLessonCount: 1, completedLessonCount: 0 },
        ],
      },
    });
  });
});


it('hides unlisted purchase suggestions while preserving spaces already owned', async () => {
  const result = await getMemberNavigation(memberCtx(), deps({
    ...entitledToModuleM1,
    products: entitledToModuleM1.products.map((entry) => ({ ...entry, visibility: 'unlisted' })),
  }));
  expect(result).toMatchObject({ ok: true, value: {
    spaces: [{ id: 's-open' }, { id: 's-module' }], lockedSpaces: [],
  } });
  if (!result.ok) throw new Error('Expected navigation');
  expect(result.value.spaces.flatMap((entry) => entry.products)).toEqual([]);
});


it('hides purchase suggestions of products sold only through sales links while preserving spaces already owned', async () => {
  const result = await getMemberNavigation(memberCtx(), deps({
    ...entitledToModuleM1,
    products: entitledToModuleM1.products.map((entry) => ({ ...entry, salesChannel: 'sales_links_only' })),
  }));
  expect(result).toMatchObject({ ok: true, value: {
    spaces: [{ id: 's-open' }, { id: 's-module' }], lockedSpaces: [],
  } });
  if (!result.ok) throw new Error('Expected navigation');
  expect(result.value.spaces.flatMap((entry) => entry.products)).toEqual([]);
});


it('hides archived courses from member navigation and restores them', async () => {
  const courses: Course[] = [{ ...course('c1'), archivedAt: NOW }];
  const d = deps({ ...entitledToModuleM1, courses });
  expect(await getMemberNavigation(memberCtx(), d)).toMatchObject({ ok: true, value: { courses: [] } });
  courses[0] = course('c1');
  expect(await getMemberNavigation(memberCtx(), d)).toMatchObject({ ok: true, value: { courses: [{ courseId: 'c1' }] } });
});

it('reads active member grants once even when multiple product-gated spaces exist', async () => {
  let grantReads = 0;
  const gatedSpaces = Array.from({ length: 6 }, (_entry, index) =>
    space({
      id: `s-gated-${String(index)}`,
      slug: `s-gated-${String(index)}`,
      visibility: 'product',
      productIds: [`p-${String(index)}`],
      position: index + 1,
    }),
  );
  const base = deps({
    ...entitledToModuleM1,
    spaces: [space({ id: 's-open' }), ...gatedSpaces],
  });
  const countingDeps: MemberNavigationDeps = {
    ...base,
    grants: {
      ...base.grants,
      listActiveForMember: async (tenantId, memberId, now) => {
        grantReads += 1;
        return base.grants.listActiveForMember(tenantId, memberId, now);
      },
    },
  };
  const result = await getMemberNavigation(memberCtx(), countingDeps);
  expect(result.ok).toBe(true);
  expect(grantReads).toBe(1);
});

describe('active grants read once per request', () => {
  const grantFor = (id: string, memberId: string, productId: string, over: Partial<ProductGrant> = {}): ProductGrant => ({
    ...grant(id, productId), memberId, ...over,
  });
  const shared = (): MemberNavigationDeps => deps({
    products: [pModuleM1, pCourseC2, { ...product('p-other', []), tenantId: 't2' }],
    spaces: [
      ...allSpaces,
      space({ id: 's-other-gated', slug: 's-other-gated', tenantId: 't2', visibility: 'product', productIds: ['p-other'], position: 9 }),
      space({ id: 's-other-open', slug: 's-other-open', tenantId: 't2', position: 10 }),
    ],
    grants: [
      grantFor('g1', 'mem1', 'p-module-m1'),
      grantFor('g2', 'mem2', 'p-course-c2'),
      grantFor('g3', 'mem3', 'p-module-m1', { expiresAt: PAST }),
      grantFor('g4', 'mem4', 'p-course-c2', { startsAt: '2027-01-01T00:00:00.000Z' }),
      grantFor('g5', 'mem1', 'p-other', { tenantId: 't2' }),
    ],
  });
  const summary = async (ctx: Ctx, d: MemberNavigationDeps) => {
    const result = await getMemberNavigation(ctx, d);
    if (!result.ok) throw new Error(result.error.message);
    return {
      spaces: result.value.spaces.map((entry) => entry.id),
      locked: result.value.lockedSpaces.map((entry) => entry.id),
      courses: result.value.courses.map((entry) => [entry.courseId, entry.accessibleLessonCount]),
    };
  };
  const member = (memberId: string): Ctx => memberCtx({ memberId, userId: `u-${memberId}` });

  it('answers overlapping requests of different members from each member own grants', async () => {
    const d = shared();
    const [first, second, expired, future, none, staff, again] = await Promise.all([
      summary(member('mem1'), d), summary(member('mem2'), d), summary(member('mem3'), d), summary(member('mem4'), d),
      summary(member('mem5'), d), summary(staffCtx(), d), summary(member('mem1'), d),
    ]);
    expect(first).toEqual({ spaces: ['s-open', 's-module'], locked: ['s-locked'], courses: [['c1', 3]] });
    expect(second).toEqual({ spaces: ['s-open', 's-locked'], locked: ['s-module'], courses: [['c2', 1]] });
    for (const without of [expired, future, none]) {
      expect(without).toEqual({ spaces: ['s-open'], locked: ['s-module', 's-locked'], courses: [] });
    }
    expect(staff.spaces).toEqual(['s-open', 's-module', 's-locked']);
    expect(again).toEqual(first);
  });

  it('keeps a member of another workspace inside that workspace', async () => {
    const d = shared();
    const holder = await summary(memberCtx({ tenantId: 't2', tenantSlug: 'globex', memberId: 'mem1' }), d);
    expect(holder).toMatchObject({ spaces: ['s-other-gated', 's-other-open'], locked: [] });
    const stranger = await summary(memberCtx({ tenantId: 't2', tenantSlug: 'globex', memberId: 'mem2' }), d);
    expect(stranger.spaces).toEqual(['s-other-open']);
    expect(JSON.stringify(await getMemberNavigation(member('mem1'), d))).not.toContain('s-other');
  });

  it('judges every space at the instant the request started', async () => {
    const d = shared();
    const instants: string[] = [];
    let tick = 0;
    const moving: MemberNavigationDeps = {
      ...d,
      clock: { nowIso: () => new Date(Date.parse(NOW) + (tick++) * 60_000).toISOString() },
      grants: { ...d.grants, listActiveForMember: async (tenantId, memberId, now) => { instants.push(now); return d.grants.listActiveForMember(tenantId, memberId, now); } },
    };
    expect((await summary(member('mem1'), moving)).spaces).toEqual(['s-open', 's-module']);
    expect(instants).toEqual([NOW]);
  });
});

it('works with a grants adapter whose methods live on its prototype', async () => {
  class GrantStore {
    activeReads = 0;
    readonly #source: ProductGrantRepository;
    constructor(source: ProductGrantRepository) { this.#source = source; }
    findById(...args: Parameters<ProductGrantRepository['findById']>) { return this.#source.findById(...args); }
    findGrant(...args: Parameters<ProductGrantRepository['findGrant']>) { return this.#source.findGrant(...args); }
    createGrant(...args: Parameters<ProductGrantRepository['createGrant']>) { return this.#source.createGrant(...args); }
    setGrantWindow(...args: Parameters<ProductGrantRepository['setGrantWindow']>) { return this.#source.setGrantWindow(...args); }
    revokeGrant(...args: Parameters<ProductGrantRepository['revokeGrant']>) { return this.#source.revokeGrant(...args); }
    listForMemberWithProductNames(...args: Parameters<ProductGrantRepository['listForMemberWithProductNames']>) { return this.#source.listForMemberWithProductNames(...args); }
    listActiveForMember(...args: Parameters<ProductGrantRepository['listActiveForMember']>) { this.activeReads += 1; return this.#source.listActiveForMember(...args); }
    listGrantedProducts(...args: Parameters<ProductGrantRepository['listGrantedProducts']>) { return this.#source.listGrantedProducts(...args); }
  }
  const base = deps({ ...entitledToModuleM1, spaces: [...allSpaces, secondModuleSpace] });
  const grants = new GrantStore(base.grants);

  const result = await getMemberNavigation(memberCtx(), { ...base, grants });

  expect(result).toEqual(await getMemberNavigation(memberCtx(), base));
  expect(result).toMatchObject({ ok: true, value: { courses: [{ courseId: 'c1', accessibleLessonCount: 3 }] } });
  expect(grants.activeReads).toBe(1);
});
