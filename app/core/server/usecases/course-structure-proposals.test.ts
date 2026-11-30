import { describe, expect, it, vi } from 'vitest';

import {
  CHANGE_PROPOSAL_COURSE_STRUCTURE_TOO_LARGE_NOTE,
  changeProposalCourseGroupConflictError,
  changeProposalReference,
  ok,
  type AppError,
  type ChangeProposalEffect,
  type ChangeProposalInput,
  type Course,
  type CourseLesson,
  type CourseModule,
  type Identity,
  type Product,
  type Result,
  type ShopManagementKey,
  type ShopManagementScope,
} from '#core/domain/index.js';
import type * as Domain from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type { StorageProvider } from '../ports.js';
import {
  changeProposalOwnerViewFakes,
  createChangeProposalStoreFake,
  createChangeProposalTransactionFake,
  createQuarantinedImagesFake,
  createUnreadNotificationsFake,
  emptyCatalogState,
  fakeContentHash,
  type FakeChangeProposalTransactionHooks,
} from '../testing/change-proposal-fakes.js';
import { noProposedFiles } from '../testing/key-download-fakes.js';
import {
  approveChangeProposalGroup,
  createChangeProposalGroup,
  getChangeProposalGroup,
  getOwnChangeProposalGroup,
  submitGroupedChangeProposal,
  withdrawOwnChangeProposalGroup,
} from './change-proposal-groups.js';
import { CHANGE_PROPOSAL_OPERATIONS } from './change-proposal-operations.js';
import { approveChangeProposal, getChangeProposal, submitChangeProposal } from './change-proposals.js';
import { shopManagementKeyCapabilities } from './shop-machine-auth.js';

const resolvedOperations = vi.hoisted((): string[] => []);

vi.mock('#core/domain/index.js', async (importOriginal) => {
  const domain = await importOriginal<typeof Domain>();
  return {
    ...domain,
    resolveChangeProposalReferences: (...args: Parameters<typeof domain.resolveChangeProposalReferences>) => {
      resolvedOperations.push(args[0]);
      return domain.resolveChangeProposalReferences(...args);
    },
  };
});

const TENANT = 'tenant-acme';
const NEIGHBOUR = 'tenant-studio';
const OWNER = 'user-owner';
const ISSUER = 'user-issuer';
const NOW = '2026-03-01T10:00:00.000Z';
const KEY_ID = 'key-courses';
const OTHER_KEY_ID = 'key-courses-other';
const SCOPES: ShopManagementScope[] = ['shop:catalog:read', 'shop:catalog:write', 'shop:courses:read', 'shop:courses:write'];
const COURSE_SCOPES: ShopManagementScope[] = ['shop:courses:read', 'shop:courses:write'];
const CREATED_AT = '2026-01-01T00:00:00.000Z';

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: OWNER, email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  ...overrides,
});

const ownerSession: Ctx = { identity: identity() };

const keyCtx = (apiKeyId = KEY_ID, scopes: ShopManagementScope[] = SCOPES): Ctx => ({
  identity: identity({ userId: ISSUER, email: 'issuer@example.test' }),
  capabilities: shopManagementKeyCapabilities({ scopes, mode: 'propose' }),
  machineActor: { kind: 'shop_management_key', apiKeyId, mode: 'propose' },
});

const shopKey = (id: string, scopes: ShopManagementScope[] = SCOPES): ShopManagementKey => ({
  id, tenantId: TENANT, name: 'Course agent', keyHash: `hash-${id}`, scopes, mode: 'propose',
  issuedByUserId: ISSUER, createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
});

const course = (id: string, overrides: Partial<Course> = {}): Course => ({
  id, tenantId: TENANT, name: id, description: '', imageUrl: null, salesUrl: null, moduleOrder: [], publiclyVisible: false, archivedAt: null,
  legacyId: null, createdAt: CREATED_AT, ...overrides,
});

const lesson = (id: string, tenantId = TENANT): CourseLesson => ({
  id, tenantId, name: id, isPreview: false, contents: [], legacyId: null, createdAt: CREATED_AT,
});

const placingModule = (id: string, courseId: string, lessonIds: readonly string[]): CourseModule => ({
  id, tenantId: TENANT, courseIds: [courseId], title: id, prefix: null, name: id, legacyId: null, createdAt: CREATED_AT,
  chapters: [{ id: `${id}-chapter`, name: 'Chapter', contents: lessonIds.map((lessonId, index) => ({ id: `${id}-${String(index)}`, name: lessonId, lessonId })) }],
});

const product = (id: string, slug: string): Product => ({
  id, tenantId: TENANT, type: 'digital_download', slug, title: 'Field guide', description: '', coverUrl: null,
  priceCents: 0, currency: 'EUR', published: false, visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup',
  accessItems: [], legacyId: null, createdAt: CREATED_AT, vatRate: null, vatExemptionBasis: null,
});

const refusingStorage = (): StorageProvider => {
  const refuse = () => { throw new Error('No storage call is expected'); };
  return {
    objectUrl: (_configuration, key) => new URL(`https://storage.example.test/${key}`),
    delete: refuse, list: refuse, getObject: refuse, putObject: refuse, probe: refuse, copyObject: refuse, digestObject: refuse, probeCors: refuse,
    presignPut: refuse, presignGet: refuse, head: refuse, healthcheck: refuse, test: refuse,
  };
};

const noSecrets = { resolve: async () => ok('{}') };

const unwrap = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

type Operation = 'course.create' | 'course.update' | 'lesson.create' | 'module.create' | 'product.create' | 'product.set-access';

const harness = (hooks: FakeChangeProposalTransactionHooks = {}) => {
  const state = emptyCatalogState();
  state.courses.push(course('course-live'), course('course-neighbour', { tenantId: NEIGHBOUR }));
  state.lessons.push(lesson('lesson-live'), lesson('lesson-neighbour', NEIGHBOUR));
  state.products.push(product('product-guide', 'guide'));
  const keys = [shopKey(KEY_ID), shopKey(OTHER_KEY_ID), shopKey('key-courses-only', COURSE_SCOPES)];
  const store = createChangeProposalStoreFake(keys);
  const transaction = createChangeProposalTransactionFake(state, store, noSecrets, hooks);
  const accounts = [
    { userId: ISSUER, email: 'issuer@example.test', ownerOf: [TENANT] },
    { userId: OWNER, email: 'owner@example.test', ownerOf: [TENANT] },
  ];
  let sequence = 0;
  const deps = {
    changeProposalTransaction: transaction,
    changeProposals: store.repository,
    changeProposalGroups: store.groups,
    changeProposalEvents: store.events,
    shopManagementKeys: { listByTenant: async (tenantId: string) => keys.filter((key) => key.tenantId === tenantId) },
    ...createUnreadNotificationsFake(accounts),
    ...changeProposalOwnerViewFakes(state, accounts),
    ...noProposedFiles(),
    storage: refusingStorage(),
    quarantinedImages: createQuarantinedImagesFake(state, store).repository,
    secretResolver: noSecrets,
    contentHash: fakeContentHash,
    logger: { error: vi.fn<(message: string) => void>() },
    ids: { nextId: () => `generated-${String(++sequence)}` },
    clock: { nowIso: () => NOW },
  };
  const group = async (ctx = keyCtx()) => unwrap(await createChangeProposalGroup(ctx, { title: 'Course launch' }, deps)).id;
  const join = (groupId: string, operation: Operation, input: unknown, ctx = keyCtx()) => submitGroupedChangeProposal(ctx, { groupId, operation, input }, deps);
  const lastItem = async (groupId: string, operation: Operation, input: unknown, ctx = keyCtx()) =>
    unwrap(await join(groupId, operation, input, ctx)).items.at(-1)?.id ?? '';
  const approveGroup = async (groupId: string) => {
    const shown = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, deps));
    return approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: shown.items.map((item) => item.id) }, deps);
  };
  const stored = (id: string) => {
    const found = store.proposals.find((proposal) => proposal.id === id);
    if (found === undefined) throw new Error(`No proposal ${id}`);
    return found;
  };
  return { state, store, transaction, deps, group, join, lastItem, approveGroup, stored };
};

type Harness = ReturnType<typeof harness>;

const ref = changeProposalReference;

const courseWithLessons = async (h: Harness, groupId: string, names: readonly string[], ctx = keyCtx()) => {
  const courseItem = await h.lastItem(groupId, 'course.create', { name: 'Ceramics' }, ctx);
  const lessons = [];
  for (const name of names) lessons.push(await h.lastItem(groupId, 'lesson.create', { name }, ctx));
  return { courseItem, lessons };
};

const liveRows = (h: Harness) => ({
  courses: structuredClone(h.state.courses),
  modules: structuredClone(h.state.modules),
  lessons: structuredClone(h.state.lessons),
  products: structuredClone(h.state.products),
});

describe('a group that builds a course with its lessons, modules and product', () => {
  it('stores what it would create without creating it, then applies everything in order with server-made chapter and entry ids', async () => {
    const h = harness();
    const before = liveRows(h);
    const groupId = await h.group();
    const { courseItem, lessons } = await courseWithLessons(h, groupId, ['Clay', 'Glaze', 'Kiln']);
    const [clay, glaze, kiln] = lessons.map(ref);
    const first = await h.lastItem(groupId, 'module.create', {
      courseId: ref(courseItem), title: 'Basics', prefix: 'Part 1',
      chapters: [{ name: 'Start', lessons: [glaze, clay] }, { name: 'Empty', lessons: [] }],
    });
    const second = await h.lastItem(groupId, 'module.create', { courseId: ref(courseItem), title: 'Firing', chapters: [{ name: 'Heat', lessons: [kiln] }] });
    await h.lastItem(groupId, 'product.create', {
      title: 'Ceramics pack', slug: 'ceramics-pack', type: 'digital_download', priceCents: 0, currency: 'EUR',
      accessItems: [{ level: 'course', courseId: ref(courseItem) }],
    });

    expect(liveRows(h)).toEqual(before);
    expect(h.stored(first).effect).toEqual({
      exists: { before: false, after: true },
      title: { before: null, after: 'Basics' },
      prefix: { before: null, after: 'Part 1' },
      name: { before: null, after: 'Part 1 - Basics' },
      courseIds: { before: null, after: [ref(courseItem)] },
      chapters: {
        before: null,
        after: [
          { id: `${first}.c1`, name: 'Start', contents: [{ id: `${first}.c1.e1`, name: 'Glaze', lessonId: glaze }, { id: `${first}.c1.e2`, name: 'Clay', lessonId: clay }] },
          { id: `${first}.c2`, name: 'Empty', contents: [] },
        ],
      },
      courseModuleOrder: { before: [], after: [ref(first)] },
    });
    expect(h.stored(second).effect['courseModuleOrder']).toEqual({ before: [ref(first)], after: [ref(first), ref(second)] });
    expect(h.stored(lessons[0] ?? '').effect).toEqual({
      exists: { before: false, after: true }, name: { before: null, after: 'Clay' }, isPreview: { before: null, after: false }, contentBlocks: { before: null, after: 0 },
    });

    const approved = unwrap(await h.approveGroup(groupId));

    expect(approved.status).toBe('applied');
    const created = h.state.courses.find((candidate) => candidate.name === 'Ceramics');
    const lessonRows = lessons.map((id) => h.state.lessons.find((row) => row.id === approved.items.find((entry) => entry.id === id)?.appliedResourceId));
    expect(lessonRows.map((row) => row && { name: row.name, isPreview: row.isPreview, contents: row.contents, durationMinutes: row.durationMinutes }))
      .toEqual(['Clay', 'Glaze', 'Kiln'].map((name) => ({ name, isPreview: false, contents: [], durationMinutes: undefined })));
    const moduleIds = [first, second].map((id) => approved.items.find((entry) => entry.id === id)?.appliedResourceId);
    expect(created?.moduleOrder).toEqual(moduleIds);
    const [basics, firing] = moduleIds.map((id) => h.state.modules.find((row) => row.id === id));
    const [clayId, glazeId, kilnId] = lessonRows.map((row) => row?.id);
    expect(basics).toMatchObject({
      courseIds: [created?.id], title: 'Basics', prefix: 'Part 1', name: 'Part 1 - Basics',
      chapters: [
        { id: `${first}.c1`, name: 'Start', contents: [{ id: `${first}.c1.e1`, name: 'Glaze', lessonId: glazeId }, { id: `${first}.c1.e2`, name: 'Clay', lessonId: clayId }] },
        { id: `${first}.c2`, name: 'Empty', contents: [] },
      ],
    });
    expect(firing?.chapters).toEqual([{ id: `${second}.c1`, name: 'Heat', contents: [{ id: `${second}.c1.e1`, name: 'Kiln', lessonId: kilnId }] }]);
    expect(approved.items.map((entry) => entry.appliedResourceId)).toEqual([created?.id, clayId, glazeId, kilnId, ...moduleIds, expect.any(String)]);
    expect(h.state.products.find((candidate) => candidate.slug === 'ceramics-pack')?.accessItems).toEqual([{ level: 'course', courseId: created?.id }]);
    expect(h.state.courses.find((candidate) => candidate.id === 'course-neighbour')).toEqual(before.courses.find((candidate) => candidate.id === 'course-neighbour'));
  });

  it('leaves no course, lesson or module behind when the last item fails at approval', async () => {
    const h = harness();
    const groupId = await h.group();
    const { courseItem, lessons } = await courseWithLessons(h, groupId, ['Clay']);
    await h.lastItem(groupId, 'module.create', { courseId: ref(courseItem), title: 'Basics', chapters: [{ name: 'Start', lessons: lessons.map(ref) }] });
    await h.lastItem(groupId, 'product.create', {
      title: 'Ceramics pack', slug: 'ceramics-pack', type: 'digital_download', priceCents: 0, currency: 'EUR', accessItems: [{ level: 'course', courseId: ref(courseItem) }],
    });
    h.state.products.push(product('product-taken', 'ceramics-pack'));
    const before = liveRows(h);

    expect(unwrap(await h.approveGroup(groupId)).status).toBe('failed');
    expect(liveRows(h)).toEqual(before);
  });

  it('accepts a single new lesson, which changes nothing until the owner, and no key or admin, approves it', async () => {
    const h = harness();
    const before = liveRows(h);
    const receipt = unwrap(await submitChangeProposal(keyCtx(), { operation: 'lesson.create', input: { name: 'Clay' } }, h.deps));
    expect(receipt).toMatchObject({ operation: 'lesson.create', target: { kind: 'lesson', id: null }, input: { name: 'Clay' }, status: 'pending' });
    expect(liveRows(h)).toEqual(before);
    for (const ctx of [keyCtx(), { identity: identity({ staffRole: 'admin', userId: 'user-admin' }) }]) {
      expect(await approveChangeProposal(ctx, { id: receipt.id }, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
    expect(liveRows(h)).toEqual(before);
    expect(h.stored(receipt.id).status).toBe('pending');

    const approved = unwrap(await approveChangeProposal(ownerSession, { id: receipt.id }, h.deps));

    expect(approved).toMatchObject({ status: 'applied', appliedResourceId: expect.any(String) });
    expect(h.state.lessons.filter((row) => row.id === approved.appliedResourceId)).toEqual([
      { id: approved.appliedResourceId, tenantId: TENANT, name: 'Clay', isPreview: false, contents: [], legacyId: null, createdAt: NOW },
    ]);
    expect(h.state.lessons).toHaveLength(before.lessons.length + 1);
    expect({ courses: h.state.courses, modules: h.state.modules, products: h.state.products })
      .toEqual({ courses: before.courses, modules: before.modules, products: before.products });
  });

  it.each([
    ['as stored', ''],
    ['once its leading spaces are trimmed', '  '],
  ])('ends a stored single lesson stale, with nothing created, when its stored name reads as a proposal reference %s', async (_label, padding) => {
    const h = harness();
    const receipt = unwrap(await submitChangeProposal(keyCtx(), { operation: 'lesson.create', input: { name: 'Clay' } }, h.deps));
    const reference = ref('generated-1');
    const row = h.stored(receipt.id);
    row.input = { name: `${padding}${reference}` };
    row.effect = { ...row.effect, name: { before: null, after: reference } };
    const before = liveRows(h);

    expect(unwrap(await approveChangeProposal(ownerSession, { id: receipt.id }, h.deps)).status).toBe('stale');
    expect(liveRows(h)).toEqual(before);
  });
});

describe('what a module may name', () => {
  it('refuses a module outside a group before anything is read', async () => {
    const h = harness();
    const result = await submitChangeProposal(keyCtx(), { operation: 'module.create', input: { courseId: 'course-live', title: 'Basics', chapters: [] } }, h.deps);
    expect(result).toEqual({ ok: false, error: { code: 'validation', message: 'A module.create proposal needs a group: its course and its lessons are created by earlier items of the same group' } });
    expect(h.store.proposals).toEqual([]);
  });

  it.each([
    ['a live course id', (course: string, _lesson: string) => ({ courseId: 'course-live', title: 'Basics', chapters: [{ name: 'Start', lessons: [ref(_lesson)] }] })],
    ['a live lesson id', (course: string) => ({ courseId: ref(course), title: 'Basics', chapters: [{ name: 'Start', lessons: ['lesson-live'] }] })],
    ['another workspace\'s lesson id', (course: string) => ({ courseId: ref(course), title: 'Basics', chapters: [{ name: 'Start', lessons: ['lesson-neighbour'] }] })],
    ['a lesson where the course stands', (_course: string, lesson: string) => ({ courseId: ref(lesson), title: 'Basics', chapters: [] })],
    ['an item that does not exist yet', (course: string) => ({ courseId: ref(course), title: 'Basics', chapters: [{ name: 'Start', lessons: [ref('generated-999')] }] })],
  ] as const)('refuses %s at submission and stores nothing', async (_label, input) => {
    const h = harness();
    const groupId = await h.group();
    const { courseItem, lessons } = await courseWithLessons(h, groupId, ['Clay']);
    const result = await h.join(groupId, 'module.create', input(courseItem, lessons[0] ?? ''));
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.store.proposals).toHaveLength(2);
  });

  it.each([
    ['a product item', 'product.set-access', { id: 'product-guide', accessItems: [{ level: 'course', courseId: 'course-live' }] }],
    ['a reach item', 'course.update', { id: 'course-live', publiclyVisible: true }],
  ] as const)('refuses a live course id by the reference rule also after %s that names that course, and stores nothing', async (_label, operation, earlierInput) => {
    const h = harness();
    const groupId = await h.group();
    await h.lastItem(groupId, operation, earlierInput);
    const stored = structuredClone(h.store.proposals);
    expect(await h.join(groupId, 'module.create', { courseId: 'course-live', title: 'Basics', chapters: [] })).toEqual({ ok: false, error: {
      code: 'validation',
      message: '"courseId" must name the course an earlier item of this group creates, as $proposal:<item id>; a new module goes only into a course proposed in the same group',
    } });
    expect(h.store.proposals).toEqual(stored);
  });

  it('refuses a lesson that an item of another group or another key creates', async () => {
    const h = harness();
    const otherGroup = await h.group();
    const foreignLesson = await h.lastItem(otherGroup, 'lesson.create', { name: 'Foreign' });
    const otherKeyGroup = await h.group(keyCtx(OTHER_KEY_ID));
    const otherKeyLesson = await h.lastItem(otherKeyGroup, 'lesson.create', { name: 'Other key' }, keyCtx(OTHER_KEY_ID));
    const groupId = await h.group();
    const { courseItem } = await courseWithLessons(h, groupId, []);
    for (const lessonItem of [foreignLesson, otherKeyLesson]) {
      const result = await h.join(groupId, 'module.create', { courseId: ref(courseItem), title: 'Basics', chapters: [{ name: 'Start', lessons: [ref(lessonItem)] }] });
      expect(result).toMatchObject({ ok: false, error: { code: 'validation', message: `${ref(lessonItem)} names no earlier proposal of this group` } });
    }
  });

  type Elsewhere = { later: string; otherGroup: string; otherKey: string; otherWorkspace: string; lesson: string; course: string; own: string; rename: string };
  const placing = (input: ChangeProposalInput, lessonItem: string) => ({ ...input, chapters: [{ name: 'Start', lessons: [ref(lessonItem)] }] });
  type StoredChange = [
    string,
    (input: ChangeProposalInput, items: Elsewhere) => ChangeProposalInput,
    ((effect: ChangeProposalEffect, items: Elsewhere) => ChangeProposalEffect)?,
  ];

  it.each<StoredChange>([
    ['a literal course id', (input) => ({ ...input, courseId: 'course-live' }), (effect) => ({ ...effect, courseIds: { before: null, after: ['course-live'] } })],
    ['a literal lesson id', (input) => ({ ...input, chapters: [{ name: 'Start', lessons: ['lesson-live'] }] }), (effect, items) => ({
      ...effect,
      chapters: { before: null, after: [{ id: `${items.own}.c1`, name: 'Start', contents: [{ id: `${items.own}.c1.e1`, name: 'lesson-live', lessonId: 'lesson-live' }] }] },
    })],
    ['a reference to a later item', (input, items) => placing(input, items.later)],
    ['a reference to an item of another group', (input, items) => placing(input, items.otherGroup)],
    ['a reference to an item of another key', (input, items) => placing(input, items.otherKey)],
    ['a reference to an item of another workspace', (input, items) => placing(input, items.otherWorkspace)],
    ['a lesson where the course stands', (input, items) => ({ ...input, courseId: ref(items.lesson) })],
    ['a reference to its own id', (input, items) => placing(input, items.own)],
    ['a course where a lesson stands', (input, items) => placing(input, items.course)],
    ['a course item that creates nothing', (input, items) => ({ ...input, courseId: ref(items.rename) })],
    ['51 chapters', (input) => ({ ...input, chapters: Array.from({ length: 51 }, (_, index) => ({ name: `Chapter ${String(index)}`, lessons: [] })) })],
    ['a lesson placed twice', (input, items) =>
      ({ ...input, chapters: [{ name: 'A', lessons: [ref(items.lesson)] }, { name: 'B', lessons: [ref(items.lesson)] }] })],
  ])('ends stale at approval, with none of its references resolved, no course placement or structure of it read or written and the earlier items rolled back, when the stored input holds %s', async (_label, change, effectOf) => {
    const h = harness();
    const otherGroup = await h.lastItem(await h.group(), 'lesson.create', { name: 'Foreign' });
    const otherKey = await h.lastItem(await h.group(keyCtx(OTHER_KEY_ID)), 'lesson.create', { name: 'Other key' }, keyCtx(OTHER_KEY_ID));
    const otherWorkspace = await h.lastItem(await h.group(), 'lesson.create', { name: 'Neighbour' });
    Object.assign(h.stored(otherWorkspace), { tenantId: NEIGHBOUR });
    const groupId = await h.group();
    const { courseItem, lessons } = await courseWithLessons(h, groupId, ['Clay']);
    const rename = await h.lastItem(groupId, 'course.update', { id: ref(courseItem), name: 'Pottery' });
    const moduleItem = await h.lastItem(groupId, 'module.create', { courseId: ref(courseItem), title: 'Basics', chapters: [{ name: 'Start', lessons: lessons.map(ref) }] });
    const later = await h.lastItem(groupId, 'lesson.create', { name: 'Later' });
    const elsewhere = { later, otherGroup, otherKey, otherWorkspace, lesson: lessons[0] ?? '', course: courseItem, own: moduleItem, rename };
    h.stored(moduleItem).input = change(h.stored(moduleItem).input, elsewhere);
    if (effectOf !== undefined) h.stored(moduleItem).effect = effectOf(h.stored(moduleItem).effect, elsewhere);
    const before = liveRows(h);
    const placementReads = h.transaction.placementLocks.length;
    const structureCalls = h.transaction.structureCalls.length;
    const resolved = resolvedOperations.length;

    const approved = unwrap(await h.approveGroup(groupId));

    expect(approved.status).toBe('stale');
    expect(approved.items.find((entry) => entry.id === moduleItem)?.status).toBe('stale');
    expect(resolvedOperations.slice(resolved)).toEqual(['course.create', 'lesson.create', 'course.update']);
    expect(h.transaction.structureCalls.slice(structureCalls)).toEqual(['createLesson', 'lessonShells']);
    expect(h.transaction.placementLocks).toHaveLength(placementReads);
    expect(liveRows(h)).toEqual(before);
  });

  it('refuses a stored module that places 201 lessons in the input validation the approval runs on the stored input, since no group holds 201 earlier lessons', () => {
    const lessonsFrom = (first: number, count: number) => Array.from({ length: count }, (_, index) => ref(`generated-${String(first + index)}`));
    const placingLessons = (count: number) => ({
      courseId: ref('generated-1'), title: 'Basics', chapters: [{ name: 'Start', lessons: lessonsFrom(2, 100) }, { name: 'More', lessons: lessonsFrom(102, count - 100) }],
    });
    expect(CHANGE_PROPOSAL_OPERATIONS['module.create'].prepare(placingLessons(200)).ok).toBe(true);
    expect(CHANGE_PROPOSAL_OPERATIONS['module.create'].prepare(placingLessons(201))).toEqual({
      ok: false, error: { code: 'validation', message: 'Invalid module', details: { formErrors: [], fieldErrors: { chapters: ['A module places at most 200 lessons'] } } },
    });
  });

  it('answers the key as for a missing group once an item of another key sits in it, and ends the group stale at approval', async () => {
    const h = harness();
    const groupId = await h.group();
    const { courseItem, lessons } = await courseWithLessons(h, groupId, ['Clay']);
    const moduleInput = { courseId: ref(courseItem), title: 'Basics', chapters: [{ name: 'Start', lessons: lessons.map(ref) }] };
    const moduleItem = await h.lastItem(groupId, 'module.create', moduleInput);
    const lessonRow = h.stored(lessons[0] ?? '');
    lessonRow.proposedByKeyId = OTHER_KEY_ID;
    const missing = { ok: false, error: { code: 'not_found', message: `No change proposal group "${groupId}" for this key` } };
    const rows = structuredClone(h.store.proposals);
    const calls = h.transaction.calls.length;

    expect(await h.join(groupId, 'lesson.create', { name: 'Glaze' })).toEqual(missing);
    expect(await getOwnChangeProposalGroup(keyCtx(), { id: groupId }, h.deps)).toEqual(missing);
    expect(await withdrawOwnChangeProposalGroup(keyCtx(), { id: groupId }, h.deps)).toEqual(missing);
    expect(await h.store.groups.decide(TENANT, groupId, { keyId: KEY_ID }, () => { throw new Error('No decision is expected'); })).toEqual({ kind: 'not_found' });
    expect(h.store.proposals).toEqual(rows);
    expect(h.transaction.calls).toHaveLength(calls);
    const before = liveRows(h);

    const approved = unwrap(await h.approveGroup(groupId));

    expect(approved.status).toBe('stale');
    expect(approved.items.map((entry) => [entry.id, entry.status])).toEqual([[courseItem, 'stale'], [lessonRow.id, 'stale'], [moduleItem, 'stale']]);
    expect(liveRows(h)).toEqual(before);
  });

  it('ends a stored module outside a group stale at approval', async () => {
    const h = harness();
    const groupId = await h.group();
    const { courseItem, lessons } = await courseWithLessons(h, groupId, ['Clay']);
    const moduleItem = await h.lastItem(groupId, 'module.create', { courseId: ref(courseItem), title: 'Basics', chapters: [{ name: 'Start', lessons: lessons.map(ref) }] });
    Object.assign(h.stored(moduleItem), { groupId: null, groupPosition: null });
    const before = liveRows(h);
    const approved = unwrap(await approveChangeProposal(ownerSession, { id: moduleItem }, h.deps));
    expect(approved.status).toBe('stale');
    expect(liveRows(h)).toEqual(before);
  });
});

describe('group rules of modules', () => {
  it('refuses a module after a product that grants its course, and a reach change after a module of its course', async () => {
    const h = harness();
    const groupId = await h.group();
    const { courseItem, lessons } = await courseWithLessons(h, groupId, ['Clay']);
    const productItem = await h.lastItem(groupId, 'product.create', {
      title: 'Ceramics pack', slug: 'ceramics-pack', type: 'digital_download', priceCents: 0, currency: 'EUR', accessItems: [{ level: 'course', courseId: ref(courseItem) }],
    });
    const moduleInput = { courseId: ref(courseItem), title: 'Basics', chapters: [{ name: 'Start', lessons: lessons.map(ref) }] };
    expect(await h.join(groupId, 'module.create', moduleInput)).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupItem: productItem } } });

    const second = await h.group();
    const built = await courseWithLessons(h, second, ['Clay']);
    const moduleItem = await h.lastItem(second, 'module.create', { courseId: ref(built.courseItem), title: 'Basics', chapters: [] });
    expect(await h.join(second, 'course.update', { id: ref(built.courseItem), publiclyVisible: true }))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupItem: moduleItem } } });
    expect(await h.join(second, 'product.set-access', { id: 'product-guide', accessItems: [{ level: 'course', courseId: ref(built.courseItem) }] }))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupItem: moduleItem } } });
  });

  const orderConflicts = async (h: Harness) => {
    const reachFirst = await h.group();
    const reached = await courseWithLessons(h, reachFirst, []);
    const reachItem = await h.lastItem(reachFirst, 'course.update', { id: ref(reached.courseItem), publiclyVisible: true });
    const productFirst = await h.group();
    const granted = await courseWithLessons(h, productFirst, []);
    const productItem = await h.lastItem(productFirst, 'product.create', {
      title: 'Ceramics pack', slug: 'ceramics-pack', type: 'digital_download', priceCents: 0, currency: 'EUR', accessItems: [{ level: 'course', courseId: ref(granted.courseItem) }],
    });
    const addressFirst = await h.group();
    const addressed = await courseWithLessons(h, addressFirst, []);
    const addressItem = await h.lastItem(addressFirst, 'course.update', { id: ref(addressed.courseItem), salesUrl: 'https://acme.example.test/ceramics' });
    const accessFirst = await h.group();
    const listed = await courseWithLessons(h, accessFirst, []);
    const accessItem = await h.lastItem(accessFirst, 'product.set-access', { id: 'product-guide', accessItems: [{ level: 'course', courseId: ref(listed.courseItem) }] });
    const moduleFirst = await h.group();
    const built = await courseWithLessons(h, moduleFirst, []);
    const moduleItem = await h.lastItem(moduleFirst, 'module.create', { courseId: ref(built.courseItem), title: 'Basics', chapters: [] });
    return [
      ['course_structure_after_reach', reachFirst, reachItem, 'module.create', { courseId: ref(reached.courseItem), title: 'Basics', chapters: [] }],
      ['course_structure_after_reach', addressFirst, addressItem, 'module.create', { courseId: ref(addressed.courseItem), title: 'Basics', chapters: [] }],
      ['course_structure_after_product', productFirst, productItem, 'module.create', { courseId: ref(granted.courseItem), title: 'Basics', chapters: [] }],
      ['course_structure_after_product', accessFirst, accessItem, 'module.create', { courseId: ref(listed.courseItem), title: 'Basics', chapters: [] }],
      ['course_reach_after_structure', moduleFirst, moduleItem, 'course.update', { id: ref(built.courseItem), salesUrl: 'https://acme.example.test/ceramics' }],
      ['course_reach_after_structure', moduleFirst, moduleItem, 'course.update', { id: ref(built.courseItem), publiclyVisible: true }],
      ['product_access_after_structure', moduleFirst, moduleItem, 'product.set-access', { id: 'product-guide', accessItems: [{ level: 'course', courseId: ref(built.courseItem) }] }],
    ] as const;
  };

  it('refuses each order conflict with its exact refusal before any dry run', async () => {
    const h = harness();
    for (const [kind, groupId, existingId, operation, input] of await orderConflicts(h)) {
      const runs = h.transaction.calls.length;
      const stored = h.store.proposals.length;
      expect(await h.join(groupId, operation, input), kind).toEqual({ ok: false, error: changeProposalCourseGroupConflictError({ kind, existingId }) });
      expect(h.transaction.calls, kind).toHaveLength(runs);
      expect(h.store.proposals, kind).toHaveLength(stored);
    }
  });

  it.each(['course_structure_after_reach', 'course_reach_after_structure', 'course_structure_after_product', 'product_access_after_structure'] as const)(
    'answers %s from the insert after a valid preview with the same refusal',
    async (kind) => {
      const h = harness();
      const groupId = await h.group();
      const { courseItem, lessons } = await courseWithLessons(h, groupId, ['Clay']);
      vi.spyOn(h.store.groups, 'addItem').mockResolvedValueOnce({ kind, existingId: courseItem });
      const runs = h.transaction.calls.length;
      const result = await h.join(groupId, 'module.create', { courseId: ref(courseItem), title: 'Basics', chapters: [{ name: 'Start', lessons: lessons.map(ref) }] });
      expect(result).toEqual({ ok: false, error: changeProposalCourseGroupConflictError({ kind, existingId: courseItem }) });
      expect(h.transaction.calls.slice(runs)).toEqual(['dryRun']);
      expect(h.store.proposals).toHaveLength(2);
    },
  );

  it('refuses the same pairs under the group lock', async () => {
    const h = harness();
    const groupId = await h.group();
    const { courseItem } = await courseWithLessons(h, groupId, []);
    const moduleItem = await h.lastItem(groupId, 'module.create', { courseId: ref(courseItem), title: 'Basics', chapters: [] });
    const event = { id: 'event-candidate', actorUserId: null, apiKeyId: KEY_ID, note: null, at: NOW };
    const reach = {
      ...h.stored(moduleItem), id: 'candidate', groupPosition: 3, operation: 'course.update', target: { kind: 'course', id: ref(courseItem) },
      input: { id: ref(courseItem), publiclyVisible: true }, effect: { publiclyVisible: { before: false, after: true } },
    };
    expect(await h.store.groups.addItem(TENANT, reach, event, { nowIso: () => NOW })).toEqual({ kind: 'course_reach_after_structure', existingId: moduleItem });
    const access = {
      ...reach, operation: 'product.set-access', target: { kind: 'product', id: 'product-guide' },
      input: { id: 'product-guide', accessItems: [{ level: 'course', courseId: ref(courseItem) }] }, effect: { accessItems: { before: [], after: [] } },
    };
    expect(await h.store.groups.addItem(TENANT, access, event, { nowIso: () => NOW })).toEqual({ kind: 'product_access_after_structure', existingId: moduleItem });
    expect(h.store.proposals).toHaveLength(2);
  });
});

describe('bounds of a course built by proposals', () => {
  const TOO_LARGE = {
    ok: false,
    error: {
      code: 'conflict',
      message: 'With this module the course would place more than 200 modules or more than 2000 lessons in them, which is more than a proposal can review; nothing was stored',
      details: { changeProposalCap: 'course_structure_size' },
    },
  };

  const appendModule = async (modules: number, placements: number) => {
    const h = harness({
      beforePlacementLock: (tenantId, courseId, state) => {
        for (let index = 0; index < modules; index += 1) {
          const lessonIds = index === 0 ? Array.from({ length: placements }, (_, position) => `placed-${String(position)}`) : [];
          state.modules.push({ ...placingModule(`module-crowd-${String(index)}`, courseId, lessonIds), tenantId });
        }
      },
    });
    const groupId = await h.group();
    const { courseItem, lessons } = await courseWithLessons(h, groupId, ['Clay', 'Glaze']);
    const stored = h.store.proposals.length;
    const result = await h.join(groupId, 'module.create', { courseId: ref(courseItem), title: 'Next', chapters: [{ name: 'Start', lessons: lessons.map(ref) }] });
    return { result, added: h.store.proposals.length - stored };
  };

  it('allows a module that brings the course to 200 modules and refuses one that brings it to 201', async () => {
    expect(await appendModule(199, 0)).toEqual({ result: expect.objectContaining({ ok: true }), added: 1 });
    expect(await appendModule(200, 0)).toEqual({ result: TOO_LARGE, added: 0 });
  });

  it('allows a module that brings the course to 2,000 lesson placements and refuses one more', async () => {
    expect(await appendModule(1, 1_998)).toEqual({ result: expect.objectContaining({ ok: true }), added: 1 });
    expect(await appendModule(1, 1_999)).toEqual({ result: TOO_LARGE, added: 0 });
  });

  it.each([
    ['199 other modules', 'applied', 199, 0],
    ['200 other modules', 'stale', 200, 0],
    ['1,999 other lesson placements', 'applied', 1, 1_999],
    ['2,000 other lesson placements', 'stale', 1, 2_000],
  ] as const)('at approval, a module that places one lesson in a course that already holds %s ends %s', async (_label, status, modules, placements) => {
    const added = { modules: 0, placements: 0 };
    const h = harness({
      beforePlacementLock: (tenantId, courseId, state) => {
        for (let index = 0; index < added.modules; index += 1) {
          const lessonIds = index === 0 ? Array.from({ length: added.placements }, (_, position) => `placed-${String(position)}`) : [];
          state.modules.push({ ...placingModule(`module-added-${String(index)}`, courseId, lessonIds), tenantId });
        }
      },
    });
    const groupId = await h.group();
    const { courseItem, lessons } = await courseWithLessons(h, groupId, ['Clay']);
    const moduleItem = await h.lastItem(groupId, 'module.create', { courseId: ref(courseItem), title: 'Basics', chapters: [{ name: 'Start', lessons: lessons.map(ref) }] });
    Object.assign(added, { modules, placements });
    const before = liveRows(h);

    const approved = unwrap(await h.approveGroup(groupId));

    expect(approved.status).toBe(status);
    const decided = approved.items.find((entry) => entry.id === moduleItem);
    if (status === 'stale') {
      expect(decided).toMatchObject({ status: 'stale', appliedResourceId: null });
      expect(unwrap(await getChangeProposal(ownerSession, { id: moduleItem }, h.deps)).events.at(-1))
        .toMatchObject({ kind: 'stale', note: CHANGE_PROPOSAL_COURSE_STRUCTURE_TOO_LARGE_NOTE });
      expect(liveRows(h)).toEqual(before);
    } else {
      expect(h.state.modules.filter((row) => row.id === decided?.appliedResourceId)).toHaveLength(1);
    }
  });
});

describe('what the key sees', () => {
  it('answers a key that holds only the course scopes with its own input, status and target, and never an entry id or a name it did not send', async () => {
    const h = harness();
    const ctx = keyCtx('key-courses-only', COURSE_SCOPES);
    const groupId = await h.group(ctx);
    const { courseItem, lessons } = await courseWithLessons(h, groupId, ['Clay'], ctx);
    const moduleInput = { courseId: ref(courseItem), title: 'Basics', chapters: [{ name: 'Start', lessons: lessons.map(ref) }] };
    await h.lastItem(groupId, 'module.create', moduleInput, ctx);
    const own = unwrap(await getOwnChangeProposalGroup(ctx, { id: groupId }, h.deps));
    const fields = ['appliedResourceId', 'createdAt', 'decisionNote', 'expiresAt', 'failureCode', 'groupId', 'id', 'input', 'operation', 'status', 'target'];
    expect(own.items.map((entry) => Object.keys(entry).sort())).toEqual([fields, fields, fields]);
    expect(own.items.map(({ operation, input, target, status, appliedResourceId, decisionNote, failureCode }) =>
      ({ operation, input, target, status, appliedResourceId, decisionNote, failureCode }))).toEqual([
      { operation: 'course.create', input: { name: 'Ceramics' }, target: { kind: 'course', id: null }, status: 'pending', appliedResourceId: null, decisionNote: null, failureCode: null },
      { operation: 'lesson.create', input: { name: 'Clay' }, target: { kind: 'lesson', id: null }, status: 'pending', appliedResourceId: null, decisionNote: null, failureCode: null },
      { operation: 'module.create', input: moduleInput, target: { kind: 'module', id: null }, status: 'pending', appliedResourceId: null, decisionNote: null, failureCode: null },
    ]);
    expect(JSON.stringify(own)).not.toMatch(/\.c1|courseModuleOrder|contentBlocks/u);
  });
});
