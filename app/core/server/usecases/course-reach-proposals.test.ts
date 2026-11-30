import { describe, expect, it, vi } from 'vitest';

import {
  CHANGE_PROPOSAL_COURSE_REACH_LIMITS,
  CHANGE_PROPOSAL_COURSE_REACH_TOO_LARGE_NOTE,
  CHANGE_PROPOSAL_COURSE_REFUSALS,
  changeProposalReference,
  courseReachGroupSummary,
  courseReachSentences,
  ok,
  type AppError,
  type Course,
  type CourseLesson,
  type CourseModule,
  type Identity,
  type Product,
  type Result,
  type ShopManagementKey,
  type ShopManagementScope,
} from '#core/domain/index.js';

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
} from '../testing/change-proposal-fakes.js';
import { noProposedFiles } from '../testing/key-download-fakes.js';
import {
  approveChangeProposalGroup,
  createChangeProposalGroup,
  getChangeProposalGroup,
  getOwnChangeProposalGroup,
  submitGroupedChangeProposal,
} from './change-proposal-groups.js';
import { approveChangeProposal, getChangeProposal, getOwnChangeProposal, submitChangeProposal } from './change-proposals.js';
import { shopManagementKeyCapabilities } from './shop-machine-auth.js';

const TENANT = 'tenant-acme';
const NEIGHBOUR = 'tenant-studio';
const OWNER = 'user-owner';
const ISSUER = 'user-issuer';
const NOW = '2026-03-01T10:00:00.000Z';
const KEY_ID = 'key-courses';
const COURSE_SCOPES: ShopManagementScope[] = ['shop:courses:read', 'shop:courses:write'];
const CREATED_AT = '2026-01-01T00:00:00.000Z';

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: OWNER, email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  ...overrides,
});

const ownerSession: Ctx = { identity: identity() };

const keyCtx = (scopes: ShopManagementScope[] = COURSE_SCOPES): Ctx => ({
  identity: identity({ userId: ISSUER, email: 'issuer@example.test' }),
  capabilities: shopManagementKeyCapabilities({ scopes, mode: 'propose' }),
  machineActor: { kind: 'shop_management_key', apiKeyId: KEY_ID, mode: 'propose' },
});

const shopKey: ShopManagementKey = {
  id: KEY_ID, tenantId: TENANT, name: 'Course agent', keyHash: 'hash', scopes: COURSE_SCOPES, mode: 'propose',
  issuedByUserId: ISSUER, createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
};

const course = (id: string, overrides: Partial<Course> = {}): Course => ({
  id, tenantId: TENANT, name: `Course ${id}`, description: 'About it', imageUrl: null, salesUrl: null, moduleOrder: [], publiclyVisible: false,
  archivedAt: null, legacyId: null, createdAt: CREATED_AT, ...overrides,
});

const placing = (id: string, courseIds: string[], lessonIds: string[], tenantId = TENANT): CourseModule => ({
  id, tenantId, courseIds, title: `Module ${id}`, prefix: null, name: `Module ${id}`, legacyId: null, createdAt: CREATED_AT,
  chapters: [{ id: `${id}-chapter`, name: 'Chapter', contents: lessonIds.map((lessonId) => ({ id: `${id}-${lessonId}`, name: lessonId, lessonId })) }],
});

const lesson = (id: string, isPreview: boolean, tenantId = TENANT): CourseLesson => ({
  id, tenantId, name: `Lesson ${id}`, isPreview, contents: [], legacyId: null, createdAt: CREATED_AT,
});

const product = (id: string, courseId: string): Product => ({
  id, tenantId: TENANT, type: 'digital_download', slug: id, title: 'Secret bundle title', description: '', coverUrl: null,
  priceCents: 0, currency: 'EUR', published: false, visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup',
  accessItems: [{ level: 'course', courseId }], legacyId: null, createdAt: CREATED_AT, vatRate: null, vatExemptionBasis: null,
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

const STORED_URL = 'https://acme.example.test/buy';

const harness = () => {
  const state = emptyCatalogState();
  state.courses.push(
    course('course-intro'),
    course('course-public', { publiclyVisible: true, salesUrl: STORED_URL }),
    course('course-sampler', { publiclyVisible: true }),
    course('course-old', { publiclyVisible: true, archivedAt: CREATED_AT, salesUrl: 'https://acme.example.test/old' }),
    course('course-legacy-url', { salesUrl: 'https://agent:secret@acme.example.test/legacy' }),
    course('course-neighbour', { tenantId: NEIGHBOUR, publiclyVisible: true }),
  );
  state.modules.push(
    placing('module-intro', ['course-intro'], ['lesson-taste', 'lesson-brew', 'lesson-shared']),
    placing('module-public', ['course-public'], ['lesson-shared', 'lesson-deep']),
    placing('module-sampler', ['course-sampler'], ['lesson-shared']),
    placing('module-neighbour', ['course-neighbour'], ['lesson-taste'], NEIGHBOUR),
  );
  state.lessons.push(
    lesson('lesson-taste', true), lesson('lesson-brew', false), lesson('lesson-shared', true), lesson('lesson-deep', false),
    lesson('lesson-taste', true, NEIGHBOUR),
  );
  const store = createChangeProposalStoreFake([shopKey]);
  const transaction = createChangeProposalTransactionFake(state, store, noSecrets);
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
    shopManagementKeys: { listByTenant: async (tenantId: string) => [shopKey].filter((key) => key.tenantId === tenantId) },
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
  type Operation = 'course.create' | 'course.update' | 'course.archive' | 'course.restore';
  const propose = (operation: Operation, input: unknown, ctx = keyCtx()) => submitChangeProposal(ctx, { operation, input }, deps);
  const approve = async (id: string) => unwrap(await approveChangeProposal(ownerSession, { id }, deps));
  const group = async () => unwrap(await createChangeProposalGroup(keyCtx(), { title: 'Course reach' }, deps)).id;
  const join = (groupId: string, operation: Operation | 'product.create', input: unknown, ctx = keyCtx(['shop:catalog:read', 'shop:catalog:write', ...COURSE_SCOPES])) =>
    submitGroupedChangeProposal(ctx, { groupId, operation, input }, deps);
  const lastItem = async (groupId: string, operation: Operation, input: unknown) => unwrap(await join(groupId, operation, input)).items.at(-1)?.id ?? '';
  const approveGroup = async (groupId: string) => {
    const shown = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, deps));
    return approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: shown.items.map((item) => item.id) }, deps);
  };
  const live = (id: string, tenantId = TENANT) => {
    const found = state.courses.find((candidate) => candidate.tenantId === tenantId && candidate.id === id);
    if (found === undefined) throw new Error(`No course ${id}`);
    return found;
  };
  const stored = (id: string) => {
    const found = store.proposals.find((proposal) => proposal.id === id);
    if (found === undefined) throw new Error(`No proposal ${id}`);
    return found;
  };
  return { state, store, transaction, deps, propose, approve, group, join, lastItem, approveGroup, live, stored };
};

type Harness = ReturnType<typeof harness>;

const receiptKeys = ['appliedResourceId', 'createdAt', 'decisionNote', 'expiresAt', 'failureCode', 'groupId', 'id', 'input', 'operation', 'status', 'target'];

const visibilityKept = {
  archived: { before: false, after: false },
  salesUrl: { before: null, after: null },
  placedModuleIds: { before: ['module-intro'], after: ['module-intro'] },
  previewLessonIds: { before: ['lesson-shared', 'lesson-taste'], after: ['lesson-shared', 'lesson-taste'] },
  previewsOpenElsewhere: {
    before: [{ courseId: 'course-public', lessonId: 'lesson-shared' }, { courseId: 'course-sampler', lessonId: 'lesson-shared' }],
    after: [{ courseId: 'course-public', lessonId: 'lesson-shared' }, { courseId: 'course-sampler', lessonId: 'lesson-shared' }],
  },
};

describe('proposing to make a course public', () => {
  it('records the change and every fact its review states as kept entries, takes the reach locks and changes nothing live', async () => {
    const h = harness();
    const before = structuredClone(h.state);

    const receipt = unwrap(await h.propose('course.update', { id: 'course-intro', publiclyVisible: true }));

    expect(Object.keys(receipt).sort()).toEqual(receiptKeys);
    expect(receipt).toEqual({
      id: expect.any(String), status: 'pending', operation: 'course.update', target: { kind: 'course', id: 'course-intro' }, groupId: null,
      createdAt: NOW, expiresAt: expect.any(String), input: { id: 'course-intro', publiclyVisible: true },
      decisionNote: null, appliedResourceId: null, failureCode: null,
    });
    expect(h.stored(receipt.id).effect).toEqual({ publiclyVisible: { before: false, after: true }, ...visibilityKept });
    expect(h.state).toEqual(before);
    expect(h.transaction.reachLocks).toEqual([{ kind: 'course', id: 'course-intro' }]);
    expect(h.transaction.courseLocks).toEqual([{ courseIds: ['course-intro'], targetLocksBefore: 0 }]);
  });

  it('applies exactly the visibility on approval, keeping the stored name and sales address, with one history snapshot and one content version bump', async () => {
    const h = harness();
    h.live('course-intro').name = '  Intro  ';
    h.live('course-intro').salesUrl = 'https://acme.example.test/Kept?x=1';
    const receipt = unwrap(await h.propose('course.update', { id: 'course-intro', publiclyVisible: true }));

    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied', appliedResourceId: 'course-intro' });
    expect(h.live('course-intro')).toEqual(course('course-intro', { name: '  Intro  ', salesUrl: 'https://acme.example.test/Kept?x=1', publiclyVisible: true }));
    expect(h.state.entityVersionAuthors).toEqual([OWNER]);
    expect(h.state.contentVersionBumps).toBe(1);
  });

  it.each([
    ['the course became public', (h: Harness) => { h.live('course-intro').publiclyVisible = true; }],
    ['the course was archived', (h: Harness) => { h.live('course-intro').archivedAt = NOW; }],
    ['its sales address changed', (h: Harness) => { h.live('course-intro').salesUrl = 'https://acme.example.test/new'; }],
    ['a module was placed in it', (h: Harness) => { h.state.modules.push(placing('module-late', ['course-intro'], [])); }],
    ['a module left it', (h: Harness) => { h.state.modules = h.state.modules.filter((module) => module.id !== 'module-intro'); }],
    ['a lesson in it became a preview', (h: Harness) => {
      const brew = h.state.lessons.find((entry) => entry.id === 'lesson-brew');
      if (brew !== undefined) brew.isPreview = true;
    }],
    ['another course that keeps a preview open was made private', (h: Harness) => { h.live('course-sampler').publiclyVisible = false; }],
  ])('ends stale, changing nothing, when %s after submission', async (_label, move) => {
    const h = harness();
    const receipt = unwrap(await h.propose('course.update', { id: 'course-intro', publiclyVisible: true }));
    move(h);
    const before = structuredClone(h.state);

    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale' });
    expect(h.state).toEqual(before);
    const own = unwrap(await getOwnChangeProposal(keyCtx(), { id: receipt.id }, h.deps));
    expect(own).toEqual({ ...receipt, status: 'stale', decisionNote: null, appliedResourceId: null, failureCode: null });
  });

  it('applies unchanged kept facts and a request that repeats the stored visibility still records it as a kept fact', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('course.update', { id: 'course-public', publiclyVisible: true, salesUrl: 'https://acme.example.test/new' }));
    expect(h.stored(receipt.id).effect).toEqual({
      salesUrl: { before: STORED_URL, after: 'https://acme.example.test/new' },
      publiclyVisible: { before: true, after: true },
      archived: { before: false, after: false },
      placedModuleIds: { before: ['module-public'], after: ['module-public'] },
      previewLessonIds: { before: ['lesson-shared'], after: ['lesson-shared'] },
      previewsOpenElsewhere: { before: [{ courseId: 'course-sampler', lessonId: 'lesson-shared' }], after: [{ courseId: 'course-sampler', lessonId: 'lesson-shared' }] },
    });
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied' });
    expect(h.live('course-public')).toMatchObject({ publiclyVisible: true, salesUrl: 'https://acme.example.test/new', name: 'Course course-public' });
    expect(h.state.contentVersionBumps).toBe(1);
  });

  it('refuses a change of nothing, counting only changed entries, and stores nothing', async () => {
    const h = harness();
    for (const input of [{ id: 'course-intro', publiclyVisible: false }, { id: 'course-public', salesUrl: STORED_URL }, { id: 'course-intro', salesUrl: null }]) {
      const refused = await h.propose('course.update', input);
      expect(refused, JSON.stringify(input)).toEqual({ ok: false, error: { code: 'validation', message: 'Invalid course update: it would change nothing the owner can see' } });
    }
    expect(h.store.proposals).toEqual([]);
  });

  it('reviews the page that opens, its modules and preview lessons, the preview already open elsewhere and unchanged member access', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('course.update', { id: 'course-intro', publiclyVisible: true }));
    const shown = unwrap(await getChangeProposal(ownerSession, { id: receipt.id }, h.deps));
    expect(shown.accessLabels).toEqual({
      courses: [],
      modules: [{ id: 'module-intro', title: 'Module module-intro' }],
      lessons: [{ id: 'lesson-shared', title: 'Lesson lesson-shared' }, { id: 'lesson-taste', title: 'Lesson lesson-taste' }],
    });
    expect(courseReachSentences(shown)).toEqual([
      { kind: 'page-opens', modules: [{ id: 'module-intro', title: null }], previewLessons: [{ id: 'lesson-taste', title: null }] },
      { kind: 'previews-already-open', lessons: [{ id: 'lesson-shared', title: null }] },
      { kind: 'member-access-unchanged' },
    ]);
  });

  it('never reads, locks or names another workspace\'s course, module or lesson', async () => {
    const h = harness();
    const neighbour = structuredClone(h.state.courses.filter((entry) => entry.tenantId === NEIGHBOUR));
    expect(await h.propose('course.update', { id: 'course-neighbour', publiclyVisible: false })).toEqual({ ok: false, error: { code: 'not_found', message: 'Course not found' } });
    expect(await h.propose('course.archive', { courseId: 'course-neighbour' })).toEqual({ ok: false, error: { code: 'not_found', message: 'Course not found' } });
    const receipt = unwrap(await h.propose('course.update', { id: 'course-intro', publiclyVisible: true }));
    expect(JSON.stringify(h.stored(receipt.id).effect)).not.toContain('course-neighbour');
    expect(h.state.courses.filter((entry) => entry.tenantId === NEIGHBOUR)).toEqual(neighbour);
    expect(h.store.proposals).toHaveLength(1);
  });
});

describe('proposing a sales address', () => {
  it('records the address with the page state it is reviewed against, and bumps the content version of a public course on approval', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('course.update', { id: 'course-sampler', salesUrl: 'https://xn--bcher-kva.example/kurs' }));
    expect(h.stored(receipt.id).effect).toEqual({
      salesUrl: { before: null, after: 'https://xn--bcher-kva.example/kurs' },
      publiclyVisible: { before: true, after: true },
      archived: { before: false, after: false },
    });
    expect(courseReachSentences(h.stored(receipt.id))).toEqual([
      { kind: 'sales-address-active', address: { address: 'https://xn--bcher-kva.example/kurs', host: 'xn--bcher-kva.example', asciiHost: null } },
      { kind: 'member-access-unchanged' },
    ]);
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied' });
    expect(h.state.contentVersionBumps).toBe(1);
  });

  it('keeps the content version of a private course and ends stale once the course became public', async () => {
    const h = harness();
    const quiet = unwrap(await h.propose('course.update', { id: 'course-intro', salesUrl: 'https://acme.example.test/intro' }));
    const moved = unwrap(await h.propose('course.update', { id: 'course-legacy-url', salesUrl: 'https://acme.example.test/legacy' }));
    expect(await h.approve(quiet.id)).toMatchObject({ status: 'applied' });
    expect(h.state.contentVersionBumps).toBe(0);
    h.live('course-legacy-url').publiclyVisible = true;
    expect(await h.approve(moved.id)).toMatchObject({ status: 'stale' });
    expect(h.live('course-legacy-url').salesUrl).toBe('https://agent:secret@acme.example.test/legacy');
  });

  it.each([
    ['an http address', 'http://acme.example.test/buy'],
    ['a user name and password', 'https://agent:secret@acme.example.test/buy'],
    ['a user name alone', 'https://agent@acme.example.test/buy'],
    ['an address over 2,000 characters', `https://acme.example.test/${'a'.repeat(1_975)}`],
    ['a direction override', 'https://acme.example.test/\u202Ebuy'],
    ['a space', 'https://acme.example.test/a b'],
    ['a surrounding space', ' https://acme.example.test/buy'],
    ['no address at all', 'acme.example.test/buy'],
  ])('refuses %s and stores nothing', async (_label, salesUrl) => {
    const h = harness();
    expect(await h.propose('course.update', { id: 'course-intro', salesUrl })).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid course update' } });
    expect(h.store.proposals).toEqual([]);
  });

  it('accepts an address of exactly 2,000 characters and stores it as written', async () => {
    const h = harness();
    const salesUrl = `https://acme.example.test/${'a'.repeat(1_974)}`;
    expect(salesUrl).toHaveLength(2_000);
    const receipt = unwrap(await h.propose('course.update', { id: 'course-intro', salesUrl }));
    expect(receipt.input).toEqual({ id: 'course-intro', salesUrl });
  });

  it('refuses to open a page with a stored address the proposal rule does not pass, unless the same item proposes a new one', async () => {
    const h = harness();
    expect(await h.propose('course.update', { id: 'course-legacy-url', publiclyVisible: true }))
      .toEqual({ ok: false, error: { code: 'validation', message: CHANGE_PROPOSAL_COURSE_REFUSALS.storedSalesUrlBecomesActive } });
    expect(h.store.proposals).toEqual([]);
    unwrap(await h.propose('course.update', { id: 'course-legacy-url', publiclyVisible: true, salesUrl: null }));
    unwrap(await h.propose('course.update', { id: 'course-legacy-url', publiclyVisible: true, salesUrl: 'https://acme.example.test/new' }));
    expect(h.store.proposals).toHaveLength(2);
  });

  it('clears the address with null and says the offer link leaves the page', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('course.update', { id: 'course-public', salesUrl: null }));
    expect(courseReachSentences(h.stored(receipt.id))).toEqual([{ kind: 'sales-address-removed', pageShown: true }, { kind: 'member-access-unchanged' }]);
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied' });
    expect(h.live('course-public').salesUrl).toBeNull();
  });
});

describe('proposing to archive or restore a course', () => {
  it('archives a public course with its preview facts kept, and bumps the content version once', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('course.archive', { courseId: 'course-public' }));
    expect(receipt).toMatchObject({ operation: 'course.archive', target: { kind: 'course', id: 'course-public' }, input: { courseId: 'course-public' } });
    expect(h.stored(receipt.id).effect).toEqual({
      archived: { before: false, after: true },
      publiclyVisible: { before: true, after: true },
      previewLessonIds: { before: ['lesson-shared'], after: ['lesson-shared'] },
      previewsOpenElsewhere: { before: [{ courseId: 'course-sampler', lessonId: 'lesson-shared' }], after: [{ courseId: 'course-sampler', lessonId: 'lesson-shared' }] },
    });
    expect(courseReachSentences(h.stored(receipt.id))).toEqual([
      { kind: 'page-closes', previewLessons: [] },
      { kind: 'previews-stay-open', lessons: [{ id: 'lesson-shared', title: null }] },
      { kind: 'members-list-leaves' },
      { kind: 'members-without-page', archived: true },
    ]);
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied', appliedResourceId: 'course-public' });
    expect(h.live('course-public')).toMatchObject({ archivedAt: NOW, publiclyVisible: true, salesUrl: STORED_URL });
    expect(h.state.contentVersionBumps).toBe(1);
    expect(h.state.entityVersionAuthors).toEqual([OWNER]);
  });

  it('refuses at submission while a product names the course, naming no product, and fails at approval when one started naming it after', async () => {
    const h = harness();
    h.state.products.push(product('product-bundle', 'course-intro'));
    const refused = await h.propose('course.archive', { courseId: 'course-intro' });
    expect(refused).toEqual({ ok: false, error: { code: 'validation', message: CHANGE_PROPOSAL_COURSE_REFUSALS.namedByProduct } });
    expect(JSON.stringify(refused)).not.toMatch(/Secret bundle|product-bundle/u);

    const receipt = unwrap(await h.propose('course.archive', { courseId: 'course-sampler' }));
    h.state.products.push(product('product-sampler', 'course-sampler'));
    const approved = await h.approve(receipt.id);
    expect(approved).toMatchObject({ status: 'failed', failureCode: 'validation', failureMessage: CHANGE_PROPOSAL_COURSE_REFUSALS.namedByProduct });
    expect(h.live('course-sampler').archivedAt).toBeNull();
    const own = unwrap(await getOwnChangeProposal(keyCtx(), { id: receipt.id }, h.deps));
    expect(own).toEqual({ ...receipt, status: 'failed', failureCode: 'validation' });
    expect(JSON.stringify(own)).not.toMatch(/Secret bundle|product-sampler/u);
  });

  it('restores an archived public course with its address shown, and refuses a stored address the rule does not pass', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('course.restore', { courseId: 'course-old' }));
    expect(h.stored(receipt.id).effect).toEqual({
      archived: { before: true, after: false },
      publiclyVisible: { before: true, after: true },
      salesUrl: { before: 'https://acme.example.test/old', after: 'https://acme.example.test/old' },
      placedModuleIds: { before: [], after: [] },
      previewLessonIds: { before: [], after: [] },
      previewsOpenElsewhere: { before: [], after: [] },
    });
    expect(courseReachSentences(h.stored(receipt.id))).toEqual([
      { kind: 'page-opens', modules: [], previewLessons: [] },
      { kind: 'sales-address-active', address: { address: 'https://acme.example.test/old', host: 'acme.example.test', asciiHost: null } },
      { kind: 'members-list-returns' },
    ]);
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied' });
    expect(h.live('course-old').archivedAt).toBeNull();

    const legacy = h.live('course-legacy-url');
    legacy.archivedAt = CREATED_AT;
    legacy.publiclyVisible = true;
    expect(await h.propose('course.restore', { courseId: 'course-legacy-url' }))
      .toEqual({ ok: false, error: { code: 'validation', message: CHANGE_PROPOSAL_COURSE_REFUSALS.storedSalesUrlBecomesActive } });
  });

  it('refuses an archive of an archived course and a restore of an active one as a change of nothing, never stored', async () => {
    const h = harness();
    expect(await h.propose('course.archive', { courseId: 'course-old' })).toEqual({ ok: false, error: { code: 'validation', message: 'Invalid course archive: it would change nothing the owner can see' } });
    expect(await h.propose('course.restore', { courseId: 'course-intro' })).toEqual({ ok: false, error: { code: 'validation', message: 'Invalid course restore: it would change nothing the owner can see' } });
    expect(h.store.proposals).toEqual([]);
  });

  it('ends stale when the course reached the target state before approval', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('course.archive', { courseId: 'course-intro' }));
    h.live('course-intro').archivedAt = NOW;
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale' });
  });

  it('refuses input other than a course id and a reference outside a group', async () => {
    const h = harness();
    for (const input of [{ courseId: 'course-intro', archived: true }, { id: 'course-intro' }, { courseId: changeProposalReference('generated-1') }]) {
      expect(await h.propose('course.archive', input), JSON.stringify(input)).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(h.store.proposals).toEqual([]);
  });
});

describe('the review bound', () => {
  const crowd = (h: Harness, count: number, lessonsEach = 0) => {
    for (let index = 0; index < count; index += 1) {
      h.state.modules.push(placing(`module-crowd-${String(index).padStart(3, '0')}`, ['course-intro'], Array.from({ length: lessonsEach }, (_value, at) => `lesson-crowd-${String(at)}`)));
    }
  };

  it('refuses at submission with its own cap a course placing more modules or lesson placements than one review allows', async () => {
    const h = harness();
    crowd(h, CHANGE_PROPOSAL_COURSE_REACH_LIMITS.placedModules);
    const refused = await h.propose('course.update', { id: 'course-intro', publiclyVisible: true });
    expect(refused).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalCap: 'course_reach_size' } } });
    const placements = harness();
    crowd(placements, 2, CHANGE_PROPOSAL_COURSE_REACH_LIMITS.lessonPlacements / 2);
    expect(await placements.propose('course.archive', { courseId: 'course-intro' })).toMatchObject({ ok: false, error: { details: { changeProposalCap: 'course_reach_size' } } });
    expect([...h.store.proposals, ...placements.store.proposals]).toEqual([]);
  });

  it('ends an approval stale with a note once the course grew past the bound, and the key sees no note', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('course.update', { id: 'course-intro', publiclyVisible: true }));
    crowd(h, CHANGE_PROPOSAL_COURSE_REACH_LIMITS.placedModules);
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale' });
    const shown = unwrap(await getChangeProposal(ownerSession, { id: receipt.id }, h.deps));
    expect(shown.events.at(-1)).toMatchObject({ kind: 'stale', note: CHANGE_PROPOSAL_COURSE_REACH_TOO_LARGE_NOTE });
    expect(unwrap(await getOwnChangeProposal(keyCtx(), { id: receipt.id }, h.deps))).toMatchObject({ status: 'stale', decisionNote: null });
    expect(h.live('course-intro').publiclyVisible).toBe(false);
  });
});

describe('reach items in a group', () => {
  it('allows one reach item per course, compared by live id or reference, and a later name-only update of the same course', async () => {
    const h = harness();
    const groupId = await h.group();
    const first = await h.lastItem(groupId, 'course.update', { id: 'course-intro', publiclyVisible: true });
    for (const [operation, input] of [
      ['course.update', { id: 'course-intro', salesUrl: 'https://acme.example.test/intro' }],
      ['course.archive', { courseId: 'course-intro' }],
    ] as const) {
      expect(await h.join(groupId, operation, input)).toEqual({
        ok: false,
        error: {
          code: 'conflict',
          message: 'A group changes who can see a course at most once; put every change of this course into one item; nothing was stored',
          details: { changeProposalGroupItem: first },
        },
      });
    }
    await h.lastItem(groupId, 'course.update', { id: 'course-intro', name: 'Intro, renamed' });
    const created = await h.lastItem(groupId, 'course.create', { name: 'Field course' });
    await h.lastItem(groupId, 'course.update', { id: changeProposalReference(created), publiclyVisible: true });
    expect(await h.join(groupId, 'course.update', { id: changeProposalReference(created), salesUrl: 'https://acme.example.test/field' }))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(h.store.proposals).toHaveLength(4);
  });

  it('refuses an archive or restore of a course created in the group', async () => {
    const h = harness();
    const groupId = await h.group();
    const created = await h.lastItem(groupId, 'course.create', { name: 'Field course' });
    for (const operation of ['course.archive', 'course.restore'] as const) {
      expect(await h.join(groupId, operation, { courseId: changeProposalReference(created) })).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(h.store.proposals).toHaveLength(1);
  });

  it('makes a course created earlier in the group public, recording kept facts read from the course the group created, and applies both as one unit', async () => {
    const h = harness();
    const groupId = await h.group();
    const created = await h.lastItem(groupId, 'course.create', { name: 'Field course' });
    const reach = await h.lastItem(groupId, 'course.update', { id: changeProposalReference(created), publiclyVisible: true, salesUrl: 'https://acme.example.test/field' });
    expect(h.stored(reach).target).toEqual({ kind: 'course', id: changeProposalReference(created) });
    expect(h.stored(reach).effect).toEqual({
      publiclyVisible: { before: false, after: true },
      salesUrl: { before: null, after: 'https://acme.example.test/field' },
      archived: { before: false, after: false },
      placedModuleIds: { before: [], after: [] },
      previewLessonIds: { before: [], after: [] },
      previewsOpenElsewhere: { before: [], after: [] },
    });
    const approved = unwrap(await h.approveGroup(groupId));
    expect(approved.status).toBe('applied');
    const field = h.state.courses.find((entry) => entry.name === 'Field course');
    expect(field).toMatchObject({ publiclyVisible: true, salesUrl: 'https://acme.example.test/field', archivedAt: null });
  });

  it('states the final state of a shared preview when the same group also closes the other course, and the key sees only its own items', async () => {
    const h = harness();
    const groupId = await h.group();
    const closing = await h.lastItem(groupId, 'course.update', { id: 'course-public', publiclyVisible: false });
    await h.lastItem(groupId, 'course.archive', { courseId: 'course-sampler' });
    const shown = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps));
    const summary = courseReachGroupSummary(shown.items);
    expect(summary?.lessons).toEqual([{ lesson: { id: 'lesson-shared', title: null }, openAfterGroup: false }]);
    expect([...summary?.summarizedLessonIds.get(closing) ?? []]).toEqual(['lesson-shared']);
    const first = shown.items.find((item) => item.id === closing);
    if (first === undefined) throw new Error('No closing item');
    expect(courseReachSentences(first, { summarizedLessonIds: new Set(['lesson-shared']) })).toEqual([
      { kind: 'page-closes', previewLessons: [] },
      { kind: 'member-access-unchanged' },
      { kind: 'members-without-page', archived: false },
    ]);
    const own = unwrap(await getOwnChangeProposalGroup(keyCtx(), { id: groupId }, h.deps));
    expect(JSON.stringify(own)).not.toMatch(/lesson-shared|module-public|previewLessonIds/u);
    expect(own.items.map((item) => Object.keys(item).sort())).toEqual([receiptKeys, receiptKeys]);
    expect(own.items.map(({ id, operation, input, target, status, groupId: itemGroup, appliedResourceId, decisionNote, failureCode }) =>
      ({ id, operation, input, target, status, itemGroup, appliedResourceId, decisionNote, failureCode }))).toEqual([
      { id: closing, operation: 'course.update', input: { id: 'course-public', publiclyVisible: false }, target: { kind: 'course', id: 'course-public' },
        status: 'pending', itemGroup: groupId, appliedResourceId: null, decisionNote: null, failureCode: null },
      { id: expect.any(String), operation: 'course.archive', input: { courseId: 'course-sampler' }, target: { kind: 'course', id: 'course-sampler' },
        status: 'pending', itemGroup: groupId, appliedResourceId: null, decisionNote: null, failureCode: null },
    ]);
    expect(unwrap(await h.approveGroup(groupId)).status).toBe('applied');
    expect(h.live('course-public').publiclyVisible).toBe(false);
    expect(h.live('course-sampler').archivedAt).toBe(NOW);
  });

  it('refuses the append under the group lock when an earlier reach item holds an effect this release cannot review', async () => {
    const h = harness();
    const groupId = await h.group();
    const first = await h.lastItem(groupId, 'course.update', { id: 'course-public', publiclyVisible: false });
    const candidate = { ...h.stored(first), id: 'candidate', groupPosition: 2, target: { kind: 'course', id: 'course-sampler' }, operation: 'course.archive', input: { courseId: 'course-sampler' } };
    h.stored(first).effect = { publiclyVisible: { before: true, after: false } };
    const event = { id: 'event-candidate', actorUserId: null, apiKeyId: KEY_ID, note: null, at: NOW };
    expect(await h.store.groups.addItem(TENANT, candidate, event, { nowIso: () => NOW })).toEqual({ kind: 'course_reach_summary_unavailable' });
    expect(await h.store.groups.addItem(TENANT, { ...candidate, target: { kind: 'course', id: 'course-public' }, input: { courseId: 'course-public' } }, event, { nowIso: () => NOW }))
      .toEqual({ kind: 'course_reach_repeated', existingId: first });
    expect(h.store.proposals).toHaveLength(1);
  });
});
