import { describe, expect, it, vi } from 'vitest';

import {
  buildSnapshot,
  capabilitiesForPrincipal,
  computeCourseModuleName,
  type Course,
  type CourseLesson,
  type CourseModule,
  type Identity,
  type MemberCourseProgress,
  type Product,
  type ProductGrant,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type {
  Clock,
  CourseLessonRepository,
  CourseModuleRepository,
  CourseRepository,
  EntityVersionRecord,
  LessonEditionRepository,
  MemberCourseProgressRepository,
  ProductGrantRepository,
  ProductRepository,
} from '../ports.js';
import {
  getAccessibleLesson,
  getCourseStructureWithAccess,
  getNextLesson,
  isLessonAccessible,
  listMyCourses,
  resolveMemberEntitlements,
  type CourseAccessDeps,
} from './entitlements.js';
import { getLessonEdition, listLessonEditions, markLessonEdition, unmarkLessonEdition, type LessonEditionWriteDeps } from './lesson-editions.js';

const NOW = '1998-06-01T00:00:00.000Z';

const nn = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('unexpected undefined');
  return value;
};

const identity = (over: Partial<Identity>): Identity => ({
  userId: 'u1',
  email: 'member@together.dev',
  name: 'Member',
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

const ctx = (over: Partial<Identity>): Ctx => ({ identity: identity(over) });

const lesson = (id: string): CourseLesson => ({
  id,
  tenantId: 't1',
  name: `Lesson ${id}`,
  isPreview: false,
  contents: [],
  legacyId: null,
  createdAt: '1998-01-01T00:00:00.000Z',
});

const module = (
  id: string,
  createdAt: string,
  chapters: CourseModule['chapters'],
  courseIds: string[],
): CourseModule => ({
  id,
  tenantId: 't1',
  courseIds,
  title: `Module ${id}`,
  prefix: null,
  name: computeCourseModuleName(null, `Module ${id}`),
  chapters,
  legacyId: null,
  createdAt,
});

const course = (id: string, moduleOrder: string[] = []): Course => ({
  id,
  tenantId: 't1',
  name: `Course ${id}`,
  description: '',
  imageUrl: null,
  moduleOrder,
  publiclyVisible: false,
  legacyId: null,
  createdAt: '1998-01-01T00:00:00.000Z',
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
  createdAt: '1998-01-01T00:00:00.000Z',
});

const grant = (
  id: string,
  productId: string,
  startsAt: string,
  expiresAt: string | null,
): ProductGrant => ({
  mode: 'live',
  id,
  tenantId: 't1',
  memberId: 'mem1',
  productId,
  source: 'manual',
  startsAt,
  expiresAt,
  legacyId: null,
  createdAt: '1998-01-01T00:00:00.000Z',
});

// Course c1: module m1 (ch1:[l1,l2], ch2:[l3]) then module m2 (ch3:[l4,l5], ch4:[l6]).
const m1 = module(
  'm1',
  '1998-01-01T00:00:00.000Z',
  [
    { id: 'ch1', name: 'Chapter 1', contents: [
      { id: 'c-l1', name: 'C L1', lessonId: 'l1' },
      { id: 'c-l2', name: 'C L2', lessonId: 'l2' },
    ] },
    { id: 'ch2', name: 'Chapter 2', contents: [{ id: 'c-l3', name: 'C L3', lessonId: 'l3' }] },
  ],
  ['c1'],
);
const m2 = module(
  'm2',
  '1998-02-01T00:00:00.000Z',
  [
    { id: 'ch3', name: 'Chapter 3', contents: [
      { id: 'c-l4', name: 'C L4', lessonId: 'l4' },
      { id: 'c-l5', name: 'C L5', lessonId: 'l5' },
    ] },
    { id: 'ch4', name: 'Chapter 4', contents: [{ id: 'c-l6', name: 'C L6', lessonId: 'l6' }] },
  ],
  ['c1'],
);

const c1 = course('c1');
const c2 = course('c2');
const lessons = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6'].map(lesson);

const pCourse = product('p-course', [{ level: 'course', courseId: 'c1' }]);
const pModule = product('p-module', [{ level: 'modules', courseId: 'c1', moduleIds: ['m1'] }]);
const pLesson = product('p-lesson', [{ level: 'lessons', courseId: 'c1', lessonIds: ['l4'] }]);
const pCourseExceptM2 = product('p-course-except-m2', [
  { level: 'course', courseId: 'c1', excludedModuleIds: ['m2'] },
]);

const clock: Clock = { nowIso: () => NOW };

const coursesRepo = (rows: Course[]): CourseRepository => ({
  list: async () => rows,
  findById: async (_t, id) => rows.find((r) => r.id === id) ?? null,
  findByIds: async (_t, ids) => rows.filter((r) => ids.includes(r.id)),
  create: async () => undefined,
  update: async () => null,
  delete: async () => false,
});

const modulesRepo = (rows: CourseModule[]): CourseModuleRepository => ({
  list: async () => rows,
  findById: async (_t, id) => rows.find((r) => r.id === id) ?? null,
  findByIds: async (_t, ids) => rows.filter((r) => ids.includes(r.id)),
  create: async () => undefined,
  update: async () => null,
  delete: async () => false,
});

const lessonsRepo = (rows: CourseLesson[]): CourseLessonRepository => ({
  list: async () => rows,
  listPreviews: async () => [],
  listOutlines: async () => rows,
  findById: async (_t, id) => rows.find((r) => r.id === id) ?? null,
  findByIds: async (_t, ids) => rows.filter((r) => ids.includes(r.id)),
  create: async () => undefined,
  update: async () => null,
  delete: async () => false,
});

const grantsRepo = (grants: ProductGrant[], products: Product[]): ProductGrantRepository => ({
  findById: async (_t, id) => grants.find((g) => g.id === id) ?? null,
  findGrant: async () => null,
  createGrant: async () => true,
  setGrantWindow: async () => null,
  revokeGrant: async () => null,
  listForMemberWithProductNames: async () => [],
  listActiveForMember: async (tenantId, memberId, now) =>
    grants.filter(
      (g) =>
        g.tenantId === tenantId &&
        g.memberId === memberId &&
        g.startsAt <= now &&
        (g.expiresAt === null || g.expiresAt >= now),
    ),
  listGrantedProducts: async (tenantId, memberId) => {
    const ids = new Set(
      grants.filter((g) => g.tenantId === tenantId && g.memberId === memberId).map((g) => g.productId),
    );
    return products.filter((p) => p.tenantId === tenantId && ids.has(p.id));
  },
});

const progressRepo = (rows: MemberCourseProgress[]): MemberCourseProgressRepository => ({
  findByMemberAndCourse: async (tenantId, input) =>
    rows.find(
      (r) => r.tenantId === tenantId && r.memberId === input.memberId && r.courseId === input.courseId,
    ) ?? null,
  listByMember: async (tenantId, memberId) =>
    rows.filter((r) => r.tenantId === tenantId && r.memberId === memberId),
  addCompletedLesson: async () => {
    throw new Error('not used');
  },
  removeCompletedLesson: async () => [],
  setLastViewed: async () => {
    throw new Error('not used');
  },
  update: async (_t, progress) => progress,
  countReferencingLesson: async (tenantId, lessonId) =>
    rows.filter(
      (r) =>
        r.tenantId === tenantId &&
        (r.completedLessonIds.includes(lessonId) || r.lastViewedLessonId === lessonId),
    ).length,
});

const productsRepo = (rows: Product[]): ProductRepository => ({
  listByTenant: async (tenantId) => rows.filter((p) => p.tenantId === tenantId),
  listPublishedByTenant: async (tenantId) =>
    rows.filter((p) => p.tenantId === tenantId && p.published),
  findById: async (tenantId, id) => rows.find((p) => p.tenantId === tenantId && p.id === id) ?? null,
  create: async () => 'created',
  updateAccessItems: async () => null,
  setPublished: async () => undefined,
  bumpContentVersion: async () => undefined,
});

const deps = (
  grants: ProductGrant[],
  products: Product[],
  courses: Course[] = [c1],
  modules: CourseModule[] = [m1, m2],
  progress: MemberCourseProgress[] = [],
  lessonRows: CourseLesson[] = lessons,
): CourseAccessDeps => ({
  grants: grantsRepo(grants, products),
  courses: coursesRepo(courses),
  modules: modulesRepo(modules),
  lessons: lessonsRepo(lessonRows),
  progress: progressRepo(progress),
  products: productsRepo(products),
  clock,
});

describe('resolveMemberEntitlements', () => {
  it('aggregates access items from active grants', async () => {
    const result = await resolveMemberEntitlements(
      ctx({}),
      deps([grant('g1', 'p-course', '1998-05-01T00:00:00.000Z', '1998-07-01T00:00:00.000Z')], [pCourse]),
    );
    expect(result).toEqual({
      ok: true,
      value: [{ level: 'course', courseId: 'c1' }],
    });
  });

  it('ignores expired grants', async () => {
    const result = await resolveMemberEntitlements(
      ctx({}),
      deps([grant('g1', 'p-course', '1998-01-01T00:00:00.000Z', '1998-02-01T00:00:00.000Z')], [pCourse]),
    );
    expect(result).toEqual({ ok: true, value: [] });
  });

  it('ignores future-dated grants', async () => {
    const result = await resolveMemberEntitlements(
      ctx({}),
      deps([grant('g1', 'p-course', '1998-12-01T00:00:00.000Z', null)], [pCourse]),
    );
    expect(result).toEqual({ ok: true, value: [] });
  });

  it('honours perpetual grants (null expiresAt)', async () => {
    const result = await resolveMemberEntitlements(
      ctx({}),
      deps([grant('g1', 'p-module', '1998-01-01T00:00:00.000Z', null)], [pModule]),
    );
    expect(result).toMatchObject({ ok: true, value: [{ moduleIds: ['m1'] }] });
  });

  it('forbids staff without a member row', async () => {
    const result = await resolveMemberEntitlements(
      ctx({ memberId: null, staffRole: 'owner' }),
      deps([], []),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('requires a resolved tenant', async () => {
    const result = await resolveMemberEntitlements(ctx({ tenantId: null }), deps([], []));
    expect(result).toMatchObject({ ok: false, error: { code: 'tenant_not_found' } });
  });
});

describe('isLessonAccessible — 3-tier semantics', () => {
  const active = (productId: string): ProductGrant[] => [
    grant('g1', productId, '1998-05-01T00:00:00.000Z', '1998-07-01T00:00:00.000Z'),
  ];

  it('course-level grant unlocks every lesson', async () => {
    const d = deps(active('p-course'), [pCourse]);
    expect(await isLessonAccessible(ctx({}), 'l1', d)).toMatchObject({ ok: true });
    expect(await isLessonAccessible(ctx({}), 'l6', d)).toMatchObject({ ok: true });
  });

  it('module-level grant unlocks only that module', async () => {
    const d = deps(active('p-module'), [pModule]);
    expect(await isLessonAccessible(ctx({}), 'l1', d)).toMatchObject({ ok: true });
    expect(await isLessonAccessible(ctx({}), 'l4', d)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('lesson-level grant unlocks only that lesson', async () => {
    const d = deps(active('p-lesson'), [pLesson]);
    expect(await isLessonAccessible(ctx({}), 'l4', d)).toMatchObject({ ok: true });
    expect(await isLessonAccessible(ctx({}), 'l1', d)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('staff are always accessible without any grant', async () => {
    const d = deps([], []);
    expect(await isLessonAccessible(ctx({ staffRole: 'admin', memberId: null }), 'l1', d)).toMatchObject({
      ok: true,
    });
  });

  it('a member with no grant is forbidden', async () => {
    const d = deps([], []);
    expect(await isLessonAccessible(ctx({}), 'l1', d)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('expired and future grants do not grant access', async () => {
    const expired = deps(
      [grant('g1', 'p-course', '1998-01-01T00:00:00.000Z', '1998-02-01T00:00:00.000Z')],
      [pCourse],
    );
    const future = deps([grant('g1', 'p-course', '1998-12-01T00:00:00.000Z', null)], [pCourse]);
    expect(await isLessonAccessible(ctx({}), 'l1', expired)).toMatchObject({ ok: false });
    expect(await isLessonAccessible(ctx({}), 'l1', future)).toMatchObject({ ok: false });
  });

  it('unknown lesson is not found', async () => {
    const d = deps(active('p-course'), [pCourse]);
    expect(await isLessonAccessible(ctx({}), 'nope', d)).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
  });

  it('anonymous (no tenant) is tenant_not_found', async () => {
    const d = deps([], []);
    expect(await isLessonAccessible(ctx({ tenantId: null, memberId: null }), 'l1', d)).toMatchObject({
      ok: false,
      error: { code: 'tenant_not_found' },
    });
  });
});

describe('isLessonAccessible — course-level exclusions', () => {
  const active = (productId: string, id = 'g1'): ProductGrant =>
    grant(id, productId, '1998-05-01T00:00:00.000Z', '1998-07-01T00:00:00.000Z');

  it('a course grant with an excluded module locks that module but not the rest', async () => {
    const d = deps([active('p-course-except-m2')], [pCourseExceptM2]);
    expect(await isLessonAccessible(ctx({}), 'l1', d)).toMatchObject({ ok: true });
    expect(await isLessonAccessible(ctx({}), 'l4', d)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('a second module-level grant overrides the exclusion', async () => {
    const d = deps(
      [active('p-course-except-m2'), active('p-module-m2', 'g2')],
      [pCourseExceptM2, product('p-module-m2', [{ level: 'modules', courseId: 'c1', moduleIds: ['m2'] }])],
    );
    expect(await isLessonAccessible(ctx({}), 'l1', d)).toMatchObject({ ok: true });
    expect(await isLessonAccessible(ctx({}), 'l4', d)).toMatchObject({ ok: true });
  });

  it('ignores dangling ids without crashing or granting', async () => {
    const dangling = product('p-dangling', [
      { level: 'course', courseId: 'ghost-course' },
      { level: 'modules', courseId: 'c1', moduleIds: ['ghost-module'] },
      { level: 'lessons', courseId: 'c1', lessonIds: ['ghost-lesson'] },
    ]);
    const d = deps([active('p-dangling')], [dangling]);
    expect(await isLessonAccessible(ctx({}), 'l1', d)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });
});

describe('exclusions of a module that two courses share', () => {
  const active = (productId: string, id: string): ProductGrant =>
    grant(id, productId, '1998-05-01T00:00:00.000Z', '1998-07-01T00:00:00.000Z');
  const shared = { ...m2, courseIds: ['c1', 'c2'] };
  const c1WithoutM2 = { level: 'course' as const, courseId: 'c1', excludedModuleIds: ['m2'] };
  const sharedDeps = (products: Product[]) =>
    deps(products.map((row, index) => active(row.id, `g${String(index)}`)), products, [c1, c2], [m1, shared]);
  const moduleStatus = async (d: CourseAccessDeps, courseId: string, moduleId: string) => {
    const result = await getCourseStructureWithAccess(ctx({}), courseId, d);
    if (!result.ok) throw new Error('expected ok');
    return result.value.modules.find((row) => row.id === moduleId)?.accessStatus;
  };
  const expectOpensOnlyInC2 = async (d: CourseAccessDeps) => {
    expect(await isLessonAccessible(ctx({}), 'l4', d)).toMatchObject({ ok: true });
    expect(await moduleStatus(d, 'c2', 'm2')).toBe('fully-accessible');
    expect(await moduleStatus(d, 'c1', 'm2')).toBe('not-accessible');
    expect(await moduleStatus(d, 'c1', 'm1')).toBe('fully-accessible');
  };

  it('opens the module in a course another product grants whole, and not in the course whose item excludes it', async () => {
    await expectOpensOnlyInC2(sharedDeps([product('p-c2', [{ level: 'course', courseId: 'c2' }]), product('p-c1-without-m2', [c1WithoutM2])]));
  });

  it('opens it in the other course when one product names both courses', async () => {
    await expectOpensOnlyInC2(sharedDeps([product('p-both', [c1WithoutM2, { level: 'course', courseId: 'c2' }])]));
  });

  it('opens it in the excluding course when another product grants that course without the exclusion', async () => {
    const d = sharedDeps([product('p-c1-without-m2', [c1WithoutM2]), product('p-c1', [{ level: 'course', courseId: 'c1' }])]);
    expect(await isLessonAccessible(ctx({}), 'l4', d)).toMatchObject({ ok: true });
    expect(await moduleStatus(d, 'c1', 'm2')).toBe('fully-accessible');
  });

  it('opens it in both courses when a modules item names it', async () => {
    const d = sharedDeps([product('p-c1-without-m2', [c1WithoutM2]), product('p-m2', [{ level: 'modules', courseId: 'c2', moduleIds: ['m2'] }])]);
    expect(await moduleStatus(d, 'c1', 'm2')).toBe('fully-accessible');
    expect(await moduleStatus(d, 'c2', 'm2')).toBe('fully-accessible');
  });

  it('keeps it closed everywhere for a member who has only the course without it', async () => {
    const d = sharedDeps([product('p-c1-without-m2', [c1WithoutM2])]);
    expect(await isLessonAccessible(ctx({}), 'l4', d)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await moduleStatus(d, 'c2', 'm2')).toBe('not-accessible');
  });

  it('plays a lesson of the module for a member who has only the second course it is attached to', async () => {
    const d = sharedDeps([product('p-c2', [{ level: 'course', courseId: 'c2' }])]);
    expect(await getAccessibleLesson(ctx({}), 'l4', d)).toMatchObject({ ok: true, value: { id: 'l4' } });
    expect(await isLessonAccessible(ctx({}), 'l1', d)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const listed = await listMyCourses(ctx({}), d);
    if (!listed.ok) throw new Error('expected ok');
    expect(listed.value.map((row) => row.id)).toEqual(['c2']);
  });
});

describe('getCourseStructureWithAccess — course-level exclusions', () => {
  const active = (productId: string): ProductGrant[] => [
    grant('g1', productId, '1998-05-01T00:00:00.000Z', '1998-07-01T00:00:00.000Z'),
  ];

  it('renders an excluded module as not-accessible and the course as partially-accessible', async () => {
    const result = await getCourseStructureWithAccess(
      ctx({}),
      'c1',
      deps(active('p-course-except-m2'), [pCourseExceptM2]),
    );
    if (!result.ok) throw new Error('expected ok');
    expect(result.value.accessStatus).toBe('partially-accessible');
    const modA = nn(result.value.modules[0]);
    const modB = nn(result.value.modules[1]);
    expect(modA.accessStatus).toBe('fully-accessible');
    expect(modB.accessStatus).toBe('not-accessible');
  });
});

describe('getCourseStructureWithAccess', () => {
  const active = (productId: string): ProductGrant[] => [
    grant('g1', productId, '1998-05-01T00:00:00.000Z', '1998-07-01T00:00:00.000Z'),
  ];

  it('always returns the full syllabus regardless of access', async () => {
    const result = await getCourseStructureWithAccess(ctx({}), 'c1', deps([], []));
    if (!result.ok) throw new Error('expected ok');
    expect(result.value.modules.map((m) => m.id)).toEqual(['m1', 'm2']);
    const mod0 = nn(result.value.modules[0]);
    expect(mod0.chapters.map((c) => c.id)).toEqual(['ch1', 'ch2']);
    const ch0 = nn(mod0.chapters[0]);
    expect(ch0.lessons.map((l) => l.lessonId)).toEqual(['l1', 'l2']);
    expect(nn(ch0.lessons[0]).name).toBe('Lesson l1');
  });

  it('marks everything not-accessible for a member with no grant', async () => {
    const result = await getCourseStructureWithAccess(ctx({}), 'c1', deps([], []));
    if (!result.ok) throw new Error('expected ok');
    expect(result.value.accessStatus).toBe('not-accessible');
    expect(result.value.modules.every((m) => m.accessStatus === 'not-accessible')).toBe(true);
  });

  it('marks everything fully-accessible under a course-level grant', async () => {
    const result = await getCourseStructureWithAccess(ctx({}), 'c1', deps(active('p-course'), [pCourse]));
    if (!result.ok) throw new Error('expected ok');
    expect(result.value.accessStatus).toBe('fully-accessible');
    expect(result.value.modules.every((m) => m.accessStatus === 'fully-accessible')).toBe(true);
  });

  it('module-level access makes the course partially-accessible', async () => {
    const result = await getCourseStructureWithAccess(ctx({}), 'c1', deps(active('p-module'), [pModule]));
    if (!result.ok) throw new Error('expected ok');
    expect(result.value.accessStatus).toBe('partially-accessible');
    const modA = nn(result.value.modules[0]);
    const modB = nn(result.value.modules[1]);
    expect(modA.accessStatus).toBe('fully-accessible');
    expect(modB.accessStatus).toBe('not-accessible');
    expect(modA.chapters.every((c) => c.accessStatus === 'fully-accessible')).toBe(true);
    expect(modB.chapters.every((c) => c.accessStatus === 'not-accessible')).toBe(true);
  });

  it('lesson-level access makes the containing chapter and module partially-accessible', async () => {
    const result = await getCourseStructureWithAccess(ctx({}), 'c1', deps(active('p-lesson'), [pLesson]));
    if (!result.ok) throw new Error('expected ok');
    expect(result.value.accessStatus).toBe('partially-accessible');
    const modB = nn(result.value.modules[1]);
    expect(modB.accessStatus).toBe('partially-accessible');
    const ch3 = nn(modB.chapters[0]);
    expect(ch3.accessStatus).toBe('partially-accessible');
    expect(nn(ch3.lessons[0]).accessStatus).toBe('fully-accessible');
    expect(nn(ch3.lessons[1]).accessStatus).toBe('not-accessible');
  });

  it('staff see the full course as fully-accessible', async () => {
    const result = await getCourseStructureWithAccess(
      ctx({ staffRole: 'owner', memberId: null }),
      'c1',
      deps([], []),
    );
    if (!result.ok) throw new Error('expected ok');
    expect(result.value.accessStatus).toBe('fully-accessible');
  });

  it('rolls completion up from lessons through chapters, modules and course', async () => {
    const progress: MemberCourseProgress = {
      id: 'pr1',
      tenantId: 't1',
      memberId: 'mem1',
      courseId: 'c1',
      completedLessonIds: ['l1', 'l2', 'l3'],
      updatedAt: NOW,
    };
    const result = await getCourseStructureWithAccess(
      ctx({}),
      'c1',
      deps(active('p-course'), [pCourse], [c1], [m1, m2], [progress]),
    );
    if (!result.ok) throw new Error('expected ok');
    expect(result.value.completionStatus).toBe('partially-completed');
    const modA = nn(result.value.modules[0]);
    const modB = nn(result.value.modules[1]);
    expect(modA.completionStatus).toBe('fully-completed');
    expect(modB.completionStatus).toBe('not-completed');
    expect(nn(modA.chapters[0]).completionStatus).toBe('fully-completed');
  });

  it('a single completed lesson makes its chapter partially-completed', async () => {
    const progress: MemberCourseProgress = {
      id: 'pr1',
      tenantId: 't1',
      memberId: 'mem1',
      courseId: 'c1',
      completedLessonIds: ['l1'],
      updatedAt: NOW,
    };
    const result = await getCourseStructureWithAccess(
      ctx({}),
      'c1',
      deps(active('p-course'), [pCourse], [c1], [m1, m2], [progress]),
    );
    if (!result.ok) throw new Error('expected ok');
    expect(nn(nn(result.value.modules[0]).chapters[0]).completionStatus).toBe('partially-completed');
  });

  it('unknown course is not found', async () => {
    const result = await getCourseStructureWithAccess(ctx({}), 'nope', deps([], []));
    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});

describe('getCourseStructureWithAccess — durations and upsell', () => {
  const priced = (id: string, priceCents: number, accessItems: Product['accessItems'], published = true): Product => ({
    ...product(id, accessItems),
    priceCents,
    published,
  });

  const catalogue = [
    priced('p-full', 10000, [{ level: 'course', courseId: 'c1' }]),
    priced('p-m2', 5000, [{ level: 'modules', courseId: 'c1', moduleIds: ['m2'] }]),
    priced('p-l4', 1972, [{ level: 'lessons', courseId: 'c1', lessonIds: ['l4'] }]),
    priced('p-draft', 100, [{ level: 'course', courseId: 'c1' }], false),
  ];

  const lessonsAt = (result: Awaited<ReturnType<typeof getCourseStructureWithAccess>>) => {
    if (!result.ok) throw new Error('expected ok');
    return result.value.modules.flatMap((m) => m.chapters.flatMap((c) => c.lessons));
  };

  it('points each locked lesson at the cheapest published covering product', async () => {
    const result = await getCourseStructureWithAccess(ctx({}), 'c1', deps([], catalogue));
    const all = lessonsAt(result);
    const byId = new Map(all.map((l) => [l.lessonId, l]));
    expect(nn(byId.get('l1')).unlockProductId).toBe('p-full');
    expect(nn(byId.get('l4')).unlockProductId).toBe('p-l4');
    expect(nn(byId.get('l5')).unlockProductId).toBe('p-m2');
  });

  it('prefers the cheapest paid covering product regardless of catalogue ordering', async () => {
    const free = priced('p-free', 0, [{ level: 'course', courseId: 'c1' }]);
    const paid = priced('p-paid', 3900, [{ level: 'course', courseId: 'c1' }]);
    for (const products of [[free, paid], [paid, free]]) {
      const result = await getCourseStructureWithAccess(ctx({}), 'c1', deps([], products));
      expect(lessonsAt(result).every((lessonRow) => lessonRow.unlockProductId === 'p-paid')).toBe(true);
    }
  });

  it('falls back to a free covering product when no paid product covers the lesson', async () => {
    const free = priced('p-free', 0, [{ level: 'course', courseId: 'c1' }]);
    const unrelatedPaid = priced('p-paid-other', 100, [{ level: 'course', courseId: 'other' }]);
    for (const products of [[free, unrelatedPaid], [unrelatedPaid, free]]) {
      const result = await getCourseStructureWithAccess(ctx({}), 'c1', deps([], products));
      expect(lessonsAt(result).every((lessonRow) => lessonRow.unlockProductId === 'p-free')).toBe(true);
    }
  });

  it('never suggests unpublished products even when they are cheapest', async () => {
    const result = await getCourseStructureWithAccess(ctx({}), 'c1', deps([], catalogue));
    expect(lessonsAt(result).some((l) => l.unlockProductId === 'p-draft')).toBe(false);
  });

  it('never suggests a product sold only through sales links even when it is cheapest', async () => {
    const linkOnly = { ...priced('p-link', 100, [{ level: 'course', courseId: 'c1' }]), salesChannel: 'sales_links_only' as const };
    const result = await getCourseStructureWithAccess(ctx({}), 'c1', deps([], [...catalogue, linkOnly]));
    expect(lessonsAt(result).some((l) => l.unlockProductId === 'p-link')).toBe(false);
    expect(nn(lessonsAt(result).find((l) => l.lessonId === 'l1')).unlockProductId).toBe('p-full');
  });

  it('omits the upsell on accessible lessons and when nothing covers a lesson', async () => {
    const covered = await getCourseStructureWithAccess(
      ctx({}),
      'c1',
      deps([grant('g1', 'p-full', '1998-05-01T00:00:00.000Z', null)], catalogue),
    );
    expect(lessonsAt(covered).every((l) => l.unlockProductId === undefined)).toBe(true);

    const uncovered = await getCourseStructureWithAccess(ctx({}), 'c1', deps([], []));
    expect(lessonsAt(uncovered).every((l) => l.unlockProductId === undefined)).toBe(true);
  });

  it('carries lesson durations into the structure', async () => {
    const timed = lessons.map((l) => (l.id === 'l1' ? { ...l, durationMinutes: 12 } : l));
    const result = await getCourseStructureWithAccess(
      ctx({}),
      'c1',
      deps([], [], [c1], [m1, m2], [], timed),
    );
    const byId = new Map(lessonsAt(result).map((l) => [l.lessonId, l]));
    expect(nn(byId.get('l1')).durationMinutes).toBe(12);
    expect(nn(byId.get('l2')).durationMinutes).toBeUndefined();
  });
});

describe('listMyCourses', () => {
  const active = (productId: string): ProductGrant[] => [
    grant('g1', productId, '1998-05-01T00:00:00.000Z', '1998-07-01T00:00:00.000Z'),
  ];

  it('returns courses with at least partial access', async () => {
    const result = await listMyCourses(ctx({}), deps(active('p-module'), [pModule], [c1, c2]));
    if (!result.ok) throw new Error('expected ok');
    expect(result.value.map((c) => c.id)).toEqual(['c1']);
  });

  it('excludes courses with no access', async () => {
    const result = await listMyCourses(ctx({}), deps([], [], [c1, c2]));
    if (!result.ok) throw new Error('expected ok');
    expect(result.value).toEqual([]);
  });

  it('staff see every course', async () => {
    const result = await listMyCourses(
      ctx({ staffRole: 'admin', memberId: null }),
      deps([], [], [c1, c2]),
    );
    if (!result.ok) throw new Error('expected ok');
    expect(result.value.map((c) => c.id)).toEqual(['c1', 'c2']);
  });
});

describe('getAccessibleLesson', () => {
  const active = (productId: string): ProductGrant[] => [
    grant('g1', productId, '1998-05-01T00:00:00.000Z', '1998-07-01T00:00:00.000Z'),
  ];

  it('returns the lesson with its contents when accessible', async () => {
    const result = await getAccessibleLesson(ctx({}), 'l1', deps(active('p-module'), [pModule]));
    expect(result).toMatchObject({ ok: true, value: { id: 'l1', name: 'Lesson l1' } });
  });

  it('is forbidden when the lesson is outside the granted module', async () => {
    const result = await getAccessibleLesson(ctx({}), 'l4', deps(active('p-module'), [pModule]));
    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('is forbidden once the only grant has expired', async () => {
    const expired = deps(
      [grant('g1', 'p-course', '1998-01-01T00:00:00.000Z', '1998-02-01T00:00:00.000Z')],
      [pCourse],
    );
    expect(await getAccessibleLesson(ctx({}), 'l1', expired)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('serves a free preview lesson to a member without a matching grant', async () => {
    const withPreview = deps([], [], [c1], [m1, m2], [], lessons.map(
      (row) => (row.id === 'l4' ? { ...row, isPreview: true } : row),
    ));

    expect(await getAccessibleLesson(ctx({}), 'l4', withPreview)).toMatchObject({
      ok: true,
      value: { id: 'l4', isPreview: true },
    });
    expect(await getAccessibleLesson(ctx({}), 'l1', withPreview)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('lets staff read any lesson without a grant', async () => {
    const result = await getAccessibleLesson(ctx({ staffRole: 'owner', memberId: null }), 'l6', deps([], []));
    expect(result).toMatchObject({ ok: true, value: { id: 'l6' } });
  });

  const previewLessons = lessons.map((row) => (row.id === 'l4' ? { ...row, isPreview: true } : row));
  const anonymous: Ctx = {
    identity: identity({ memberId: null, staffRole: null }),
    capabilities: capabilitiesForPrincipal('public'),
  };

  it('serves a preview to an anonymous visitor through a publicly visible course', async () => {
    const withPublicCourse = deps(
      [],
      [],
      [{ ...c1, publiclyVisible: true }],
      [m1, m2],
      [],
      previewLessons,
    );

    expect(await getAccessibleLesson(anonymous, 'l4', withPublicCourse)).toMatchObject({
      ok: true,
      value: { id: 'l4', isPreview: true },
    });
  });

  it('hides anonymous previews of archived public courses until restored', async () => {
    const courses: Course[] = [{ ...c1, publiclyVisible: true, archivedAt: NOW }];
    const d = deps([], [], courses, [m1, m2], [], previewLessons);
    expect(await getAccessibleLesson(anonymous, 'l4', d)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    courses[0] = { ...c1, publiclyVisible: true, archivedAt: null };
    expect(await getAccessibleLesson(anonymous, 'l4', d)).toMatchObject({ ok: true, value: { id: 'l4' } });
  });

  it('is forbidden for an anonymous visitor when no containing course is publicly visible', async () => {
    const withPrivateCourse = deps([], [], [c1], [m1, m2], [], previewLessons);

    expect(await getAccessibleLesson(anonymous, 'l4', withPrivateCourse)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('accepts a preview when any of the containing courses is publicly visible', async () => {
    const sharedModules = [{ ...m2, courseIds: ['c1', 'c2'] }];
    const withMixedCourses = deps(
      [],
      [],
      [c1, { ...c2, publiclyVisible: true }],
      sharedModules,
      [],
      previewLessons,
    );

    expect(await getAccessibleLesson(anonymous, 'l4', withMixedCourses)).toMatchObject({
      ok: true,
      value: { id: 'l4', isPreview: true },
    });
  });
});

describe('getNextLesson', () => {
  const d = deps([], []);

  it('returns the following lesson within a chapter', async () => {
    expect(await getNextLesson(ctx({}), 'l1', d)).toEqual({ ok: true, value: { id: 'l2', name: 'Lesson l2' } });
  });

  it('crosses chapter and module boundaries', async () => {
    // l3 is the last lesson of module m1; l4 is the first of module m2.
    expect(await getNextLesson(ctx({}), 'l3', d)).toEqual({ ok: true, value: { id: 'l4', name: 'Lesson l4' } });
  });

  it('returns null at the very end of the course', async () => {
    expect(await getNextLesson(ctx({}), 'l6', d)).toEqual({ ok: true, value: null });
  });

  describe('for a lesson whose module two courses share', () => {
    const m3 = module('m3', '1998-03-01T00:00:00.000Z', [
      { id: 'ch5', name: 'Chapter 5', contents: [{ id: 'c-l7', name: 'C L7', lessonId: 'l7' }] },
    ], ['c2']);
    const shared = { ...m2, courseIds: ['c1', 'c2'] };
    const withGrants = (accessItems: Product['accessItems']) => deps(
      [grant('g1', 'p-shared', '1998-05-01T00:00:00.000Z', '1998-07-01T00:00:00.000Z')],
      [product('p-shared', accessItems)],
      [c1, course('c2', ['m2', 'm3'])],
      [m1, shared, m3],
      [],
      [...lessons, lesson('l7')],
    );

    it('walks the course that opens the lesson for a member who holds only the second course', async () => {
      expect(await getNextLesson(ctx({}), 'l6', withGrants([{ level: 'course', courseId: 'c2' }]))).toEqual({ ok: true, value: { id: 'l7', name: 'Lesson l7' } });
    });

    it('walks the course that opens it when the item of the first course excludes the module', async () => {
      expect(await getNextLesson(ctx({}), 'l6', withGrants([
        { level: 'course', courseId: 'c1', excludedModuleIds: ['m2'] },
        { level: 'course', courseId: 'c2' },
      ]))).toEqual({ ok: true, value: { id: 'l7', name: 'Lesson l7' } });
    });

    it('walks the first course for a member whose items open no course holding the lesson', async () => {
      expect(await getNextLesson(ctx({}), 'l6', withGrants([
        { level: 'course', courseId: 'c1', excludedModuleIds: ['m2'] },
      ]))).toEqual({ ok: true, value: null });
      expect(await getNextLesson(ctx({}), 'l6', withGrants([]))).toEqual({ ok: true, value: null });
    });

    it('keeps walking the first course for a member it opens the lesson for, and for staff', async () => {
      const both = withGrants([{ level: 'course', courseId: 'c2' }, { level: 'course', courseId: 'c1' }]);
      expect(await getNextLesson(ctx({}), 'l6', both)).toEqual({ ok: true, value: null });
      expect(await getNextLesson(ctx({ staffRole: 'owner', memberId: null }), 'l6', withGrants([]))).toEqual({ ok: true, value: null });
    });
  });

  it('walks on from the occurrence that opens the lesson when one course holds it in two modules', async () => {
    const closedFirst = module('m-closed', '1998-03-01T00:00:00.000Z', [
      { id: 'ch-closed', name: 'Closed', contents: [{ id: 'c-twice-1', name: 'Twice', lessonId: 'l-twice' }, { id: 'c-after-closed', name: 'After closed', lessonId: 'l-after-closed' }] },
    ], ['c-dup']);
    const openSecond = module('m-open', '1998-03-02T00:00:00.000Z', [
      { id: 'ch-open', name: 'Open', contents: [{ id: 'c-twice-2', name: 'Twice', lessonId: 'l-twice' }, { id: 'c-after-open', name: 'After open', lessonId: 'l-after-open' }] },
    ], ['c-dup']);
    const d = deps(
      [grant('g1', 'p-open', '1998-05-01T00:00:00.000Z', '1998-07-01T00:00:00.000Z')],
      [product('p-open', [{ level: 'modules', courseId: 'c-dup', moduleIds: ['m-open'] }])],
      [course('c-dup', ['m-closed', 'm-open'])],
      [closedFirst, openSecond],
      [],
      [lesson('l-twice'), lesson('l-after-closed'), lesson('l-after-open')],
    );
    expect(await getNextLesson(ctx({}), 'l-twice', d)).toEqual({ ok: true, value: { id: 'l-after-open', name: 'Lesson l-after-open' } });
    expect(await getNextLesson(ctx({ staffRole: 'owner', memberId: null }), 'l-twice', d)).toEqual({ ok: true, value: { id: 'l-after-closed', name: 'Lesson l-after-closed' } });
  });

  it('unknown lesson is not found', async () => {
    expect(await getNextLesson(ctx({}), 'nope', d)).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
  });
});

describe('reader lesson editions', () => {
  const harness = (access: CourseAccessDeps) => {
    const records = new Map<string, { version: EntityVersionRecord; number: string; note: string | null; markedAt: string }>();
    const lessonEditions: LessonEditionRepository = {
      list: async (_tenantId, lessonId) => [...records.values()].filter((row) => row.version.entityId === lessonId)
        .map((row) => ({ versionId: row.version.id, number: row.number, note: row.note, markedAt: row.markedAt, version: row.version })),
      find: async (_tenantId, lessonId, number) => {
        const row = records.get(number);
        return row?.version.entityId === lessonId ? row.version : null;
      },
      mark: async (_tenantId, version, edition, markedAt) => {
        const existing = records.get(edition.number);
        if (existing !== undefined && existing.version.id !== version.id) return 'conflict';
        const row = { version, number: edition.number, note: edition.note ?? null, markedAt };
        records.set(edition.number, row);
        return { versionId: version.id, number: row.number, note: row.note, markedAt };
      },
      unmark: async (_tenantId, lessonId, number) => {
        if (records.get(number)?.version.entityId !== lessonId) return false;
        return records.delete(number);
      },
    };
    const snapshot = buildSnapshot('course_lesson', { ...lesson('l4'), name: 'Chapter 3 earlier', isPreview: true });
    if (!snapshot.ok) throw new Error(snapshot.error.message);
    const version: EntityVersionRecord = { id: 'version-1', entityKind: 'course_lesson', entityId: 'l4', ...snapshot.value, createdAt: NOW, createdBy: null };
    const staffDeps: LessonEditionWriteDeps = { ...access, lessonEditions,
      lessonEditionTransaction: { run: async (_tenantId, _lessonId, operation) => operation(staffDeps) }, ids: { nextId: () => 'current-version' },
      entityVersions: { list: async () => [], findById: async () => ({ ...version, ordinal: 1 }) } };
    return { deps: { ...access, lessonEditions }, staffDeps, version };
  };

  it('only exposes marked versions and hides them again after unmarking', async () => {
    const h = harness(deps([grant('g1', 'p-course', '1998-01-01T00:00:00.000Z', null)], [pCourse]));
    expect(await listLessonEditions(ctx({}), 'l4', h.deps)).toEqual({ ok: true, value: { editions: [], currentEdition: null } });
    expect(await getLessonEdition(ctx({}), 'l4', '1', h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await markLessonEdition(ctx({ staffRole: 'owner' }), { lessonId: 'l4', versionId: 'version-1', edition: { number: '1' } }, h.staffDeps))
      .toMatchObject({ ok: true, value: { number: '1' } });
    expect(await listLessonEditions(ctx({}), 'l4', h.deps)).toEqual({
      ok: true, value: { editions: [{ number: '1', note: null, markedAt: NOW, matchesLive: false }], currentEdition: null },
    });
    expect(await getLessonEdition(ctx({}), 'l4', '1', h.deps)).toMatchObject({ ok: true, value: { id: 'l4', name: 'Chapter 3 earlier', isPreview: false } });
    expect(await unmarkLessonEdition(ctx({ staffRole: 'owner' }), { lessonId: 'l4', number: '1' }, h.staffDeps)).toEqual({ ok: true, value: undefined });
    expect(await getLessonEdition(ctx({}), 'l4', '1', h.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('denies a member without a grant even when the stored snapshot was a preview', async () => {
    const h = harness(deps([], []));
    await h.deps.lessonEditions.mark('t1', h.version, { number: '1' }, NOW, null);
    expect(await listLessonEditions(ctx({}), 'l4', h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await getLessonEdition(ctx({}), 'l4', '1', h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await markLessonEdition(ctx({}), { lessonId: 'l4', edition: { number: '2' } }, h.staffDeps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it.each([true, false])('uses the public preview course access rule: %s', async (publiclyVisible) => {
    const previewLessons = lessons.map((row) => row.id === 'l4' ? { ...row, isPreview: true } : row);
    const h = harness(deps([], [], [{ ...c1, publiclyVisible }], [m1, m2], [], previewLessons));
    await h.deps.lessonEditions.mark('t1', h.version, { number: '1' }, NOW, null);
    const anonymous: Ctx = { identity: identity({ memberId: null }), capabilities: capabilitiesForPrincipal('public') };
    expect((await getLessonEdition(anonymous, 'l4', '1', h.deps)).ok).toBe(publiclyVisible);
    expect((await listLessonEditions(anonymous, 'l4', h.deps)).ok).toBe(publiclyVisible);
  });

  it('captures current content and rejects a duplicate number', async () => {
    const h = harness(deps([], []));
    const staff = ctx({ staffRole: 'owner' });
    await markLessonEdition(staff, { lessonId: 'l4', versionId: 'version-1', edition: { number: '1' } }, h.staffDeps);
    expect(await markLessonEdition(staff, { lessonId: 'l4', edition: { number: '1' } }, h.staffDeps))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await markLessonEdition(staff, { lessonId: 'l4', edition: { number: '2', note: 'Current text' } }, h.staffDeps))
      .toMatchObject({ ok: true, value: { number: '2', note: 'Current text' } });
    expect(await getLessonEdition(staff, 'l4', '2', h.deps)).toMatchObject({ ok: true, value: { name: 'Lesson l4' } });
  });

  it('names the newest edition whose reader content equals the live lesson', async () => {
    const live = lesson('l4');
    let current: CourseLesson = live;
    const access = deps([grant('g1', 'p-course', '1998-01-01T00:00:00.000Z', null)], [pCourse]);
    const h = harness({ ...access, lessons: { ...access.lessons, findById: async (_tenantId, id) => id === 'l4' ? current : null } });
    const staff = ctx({ staffRole: 'owner' });
    await markLessonEdition(staff, { lessonId: 'l4', versionId: 'version-1', edition: { number: '1' } }, h.staffDeps);
    await markLessonEdition(staff, { lessonId: 'l4', edition: { number: '2' } }, h.staffDeps);
    expect(await listLessonEditions(ctx({}), 'l4', h.deps)).toMatchObject({ ok: true, value: { currentEdition: '2' } });
    current = { ...live, isPreview: true, createdAt: '1999-01-01T00:00:00.000Z' };
    expect(await listLessonEditions(ctx({}), 'l4', h.deps)).toMatchObject({ ok: true, value: { currentEdition: '2' } });
    current = { ...live, contents: [{ type: 'html', html: '<p>Rewritten after the edition</p>' }] };
    expect(await listLessonEditions(ctx({}), 'l4', h.deps)).toEqual({ ok: true, value: {
      editions: [{ number: '1', note: null, markedAt: NOW, matchesLive: false }, { number: '2', note: null, markedAt: NOW, matchesLive: false }], currentEdition: null,
    } });
    current = { ...live, name: 'Chapter 3 earlier' };
    expect(await listLessonEditions(ctx({}), 'l4', h.deps)).toMatchObject({ ok: true, value: { currentEdition: '1' } });
  });

  it('marks every edition equal to the live lesson and names the newest one current from a single repository read', async () => {
    const h = harness(deps([grant('g1', 'p-course', '1998-01-01T00:00:00.000Z', null)], [pCourse]));
    const staff = ctx({ staffRole: 'owner' });
    await markLessonEdition(staff, { lessonId: 'l4', versionId: 'version-1', edition: { number: '1' } }, h.staffDeps);
    await markLessonEdition(staff, { lessonId: 'l4', edition: { number: '2' } }, h.staffDeps);
    await markLessonEdition(staff, { lessonId: 'l4', edition: { number: '10' } }, h.staffDeps);
    const list = vi.spyOn(h.deps.lessonEditions, 'list');
    const find = vi.spyOn(h.deps.lessonEditions, 'find');
    expect(await listLessonEditions(ctx({}), 'l4', h.deps)).toEqual({ ok: true, value: {
      editions: [
        { number: '1', note: null, markedAt: NOW, matchesLive: false },
        { number: '2', note: null, markedAt: NOW, matchesLive: true },
        { number: '10', note: null, markedAt: NOW, matchesLive: true },
      ],
      currentEdition: '10',
    } });
    expect(list).toHaveBeenCalledOnce();
    expect(list).toHaveBeenCalledWith('t1', 'l4');
    expect(find).not.toHaveBeenCalled();
  });

  it('computes the current edition only within the 100 highest edition numbers the repository returns', async () => {
    const h = harness(deps([grant('g1', 'p-course', '1998-01-01T00:00:00.000Z', null)], [pCourse]));
    const live = buildSnapshot('course_lesson', lesson('l4'));
    if (!live.ok) throw new Error(live.error.message);
    const matchingVersion: EntityVersionRecord = { ...h.version, id: 'version-live', ...live.value };
    await h.deps.lessonEditions.mark('t1', matchingVersion, { number: '1' }, NOW, null);
    for (let number = 2; number <= 101; number += 1) {
      await h.deps.lessonEditions.mark('t1', { ...h.version, id: `version-${String(number)}` }, { number: String(number) }, NOW, null);
    }
    const all = await h.deps.lessonEditions.list('t1', 'l4');
    expect(all).toHaveLength(101);
    const newestHundred = all.filter((row) => row.number !== '1').reverse();
    vi.spyOn(h.deps.lessonEditions, 'list').mockResolvedValue(newestHundred);

    const listed = await listLessonEditions(ctx({}), 'l4', h.deps);
    expect(listed).toMatchObject({ ok: true, value: { currentEdition: null } });
    if (!listed.ok) throw new Error(listed.error.message);
    expect(listed.value.editions).toHaveLength(100);
    expect(listed.value.editions.some((edition) => edition.number === '1')).toBe(false);
    expect(listed.value.editions.every((edition) => !edition.matchesLive)).toBe(true);
    expect(await getLessonEdition(ctx({}), 'l4', '1', h.deps)).toMatchObject({ ok: true, value: { id: 'l4', name: 'Lesson l4' } });
  });

  it.each([undefined, 'version-1'])('maps a conditional mark rejection to conflict for version %s', async (versionId) => {
    const h = harness(deps([], []));
    const mark = vi.spyOn(h.staffDeps.lessonEditions, 'mark').mockResolvedValue('conflict');
    expect(await markLessonEdition(ctx({ staffRole: 'owner' }), {
      lessonId: 'l4', versionId, edition: { number: '3' },
    }, h.staffDeps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(mark).toHaveBeenCalledWith('t1', expect.objectContaining({
      id: versionId ?? 'current-version',
    }), { number: '3' }, NOW, null);
  });

  it('passes the observed edition number to a conditional mark', async () => {
    const h = harness(deps([], []));
    h.staffDeps.entityVersions.findById = async () => ({ ...h.version, ordinal: 1,
      edition: { versionId: h.version.id, number: '2', note: null, markedAt: NOW } });
    const mark = vi.spyOn(h.staffDeps.lessonEditions, 'mark').mockResolvedValue('conflict');
    expect(await markLessonEdition(ctx({ staffRole: 'owner' }), {
      lessonId: 'l4', versionId: h.version.id, edition: { number: '3' },
    }, h.staffDeps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(mark).toHaveBeenCalledWith('t1', expect.objectContaining({ id: h.version.id }), { number: '3' }, NOW, '2');
  });

  it.each([true, false])('reuses the latest version only when its payload matches current content: %s', async (matches) => {
    const h = harness(deps([], []));
    const snapshot = buildSnapshot('course_lesson', lesson('l4'));
    if (!snapshot.ok) throw new Error(snapshot.error.message);
    const latest = { ...h.version, ...snapshot.value, id: 'latest-version', ordinal: 2,
      payload: matches ? Object.fromEntries(Object.entries(lesson('l4')).reverse()) : h.version.payload };
    const staffDeps = { ...h.staffDeps, entityVersions: {
      list: async (tenantId: string, query: { entityKind: string; entityId: string; limit: number }) => {
        expect(tenantId).toBe('t1');
        expect(query).toEqual({ entityKind: 'course_lesson', entityId: 'l4', limit: 1 });
        return [latest];
      },
      findById: async (tenantId: string, versionId: string) => {
        expect(tenantId).toBe('t1');
        expect(versionId).toBe(latest.id);
        return latest;
      },
    } };
    staffDeps.lessonEditionTransaction = { run: async (_tenantId, _lessonId, operation) => operation(staffDeps) };
    expect(await markLessonEdition(ctx({ staffRole: 'owner' }), {
      lessonId: 'l4', edition: { number: '2' },
    }, staffDeps)).toMatchObject({
      ok: true, value: { versionId: matches ? 'latest-version' : 'current-version' },
    });
  });
});


it('hides archived courses from member lists while preserving granted lesson access', async () => {
  const courses: Course[] = [{ ...c1, archivedAt: NOW }];
  const d = deps([grant('g1', 'p-course', '1998-01-01T00:00:00.000Z', null)], [pCourse], courses);
  expect(await listMyCourses(ctx({}), d)).toEqual({ ok: true, value: [] });
  expect(await isLessonAccessible(ctx({}), 'l1', d)).toEqual({ ok: true, value: undefined });
  expect(await getCourseStructureWithAccess(ctx({}), 'c1', d)).toMatchObject({ ok: true });
  expect(await getNextLesson(ctx({}), 'l1', d)).toMatchObject({ ok: true, value: { id: 'l2' } });
  courses[0] = c1;
  expect(await listMyCourses(ctx({}), d)).toMatchObject({ ok: true, value: [{ id: 'c1' }] });
});

describe('lessons and modules a proposal creates in a new course', () => {
  const created = course('c-new', ['m-new']);
  const placed = lesson('l-placed');
  const unplaced = lesson('l-unplaced');
  const newModule = module('m-new', '1998-03-01T00:00:00.000Z', [{ id: 'ch-new', name: 'Start', contents: [{ id: 'e-new', name: placed.name, lessonId: placed.id }] }], ['c-new']);
  const active = [grant('g1', 'p-course', '1998-05-01T00:00:00.000Z', '1998-07-01T00:00:00.000Z')];
  const built = deps(active, [pCourse], [c1, created], [m1, m2, newModule], [], [...lessons, placed, unplaced]);
  const before = deps(active, [pCourse]);

  it.each(['owner', 'admin'] as const)('lets the %s with a member id open both new lessons at once, placed or not', async (staffRole) => {
    const staffMember = ctx({ staffRole, tenantAccess: 'staff', memberId: 'mem1' });
    expect(await isLessonAccessible(staffMember, placed.id, built)).toEqual({ ok: true, value: undefined });
    expect(await isLessonAccessible(staffMember, unplaced.id, built)).toEqual({ ok: true, value: undefined });
  });

  it('changes no grant of a member: the same member opens neither new lesson and keeps the lessons it opened before', async () => {
    expect(await resolveMemberEntitlements(ctx({}), built)).toEqual(await resolveMemberEntitlements(ctx({}), before));
    expect(await isLessonAccessible(ctx({}), placed.id, built)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await isLessonAccessible(ctx({}), unplaced.id, built)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await isLessonAccessible(ctx({}), 'l1', built)).toEqual({ ok: true, value: undefined });
  });
});
