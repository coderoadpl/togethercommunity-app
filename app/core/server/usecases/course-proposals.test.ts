import { describe, expect, it, vi } from 'vitest';

import {
  changeProposalCourseReview,
  changeProposalGroupCourseNameDrift,
  changeProposalOwnerDetailSchema,
  changeProposalReference,
  ok,
  type AppError,
  type Course,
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
  submitGroupedChangeProposal,
} from './change-proposal-groups.js';
import { approveChangeProposal, getChangeProposal, submitChangeProposal } from './change-proposals.js';
import { shopManagementKeyCapabilities } from './shop-machine-auth.js';

const TENANT = 'tenant-acme';
const NEIGHBOUR = 'tenant-studio';
const OWNER = 'user-owner';
const ISSUER = 'user-issuer';
const NOW = '2026-03-01T10:00:00.000Z';
const KEY_ID = 'key-courses';
const OTHER_KEY_ID = 'key-courses-other';
const SCOPES: ShopManagementScope[] = ['shop:catalog:read', 'shop:catalog:write', 'shop:courses:read', 'shop:courses:write'];
const CREATED_AT = '2026-01-01T00:00:00.000Z';

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: OWNER, email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  ...overrides,
});

const ownerSession: Ctx = { identity: identity() };

const keyCtx = (apiKeyId = KEY_ID, mode: ShopManagementKey['mode'] = 'propose', scopes: ShopManagementScope[] = SCOPES): Ctx => ({
  identity: identity({ userId: ISSUER, email: 'issuer@example.test' }),
  capabilities: shopManagementKeyCapabilities({ scopes, mode }),
  machineActor: { kind: 'shop_management_key', apiKeyId, mode },
});

const shopKey = (id: string): ShopManagementKey => ({
  id, tenantId: TENANT, name: 'Course agent', keyHash: `hash-${id}`, scopes: SCOPES, mode: 'propose',
  issuedByUserId: ISSUER, createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
});

const course = (id: string, name: string, overrides: Partial<Course> = {}): Course => ({
  id, tenantId: TENANT, name, description: 'About it', imageUrl: null, salesUrl: null, moduleOrder: [], publiclyVisible: false, archivedAt: null,
  legacyId: null, createdAt: CREATED_AT, ...overrides,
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

const harness = () => {
  const state = emptyCatalogState();
  state.courses.push(
    course('course-intro', 'Intro course'),
    course('course-public', 'Public course', { publiclyVisible: true }),
    course('course-archived', 'Old course', { archivedAt: CREATED_AT }),
    course('course-neighbour', 'Neighbour course', { tenantId: NEIGHBOUR }),
  );
  state.products.push(product('product-guide', 'guide'));
  const keys = [shopKey(KEY_ID), shopKey(OTHER_KEY_ID)];
  const store = createChangeProposalStoreFake(keys);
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
  const propose = (operation: 'course.create' | 'course.update', input: unknown, ctx = keyCtx()) => submitChangeProposal(ctx, { operation, input }, deps);
  const group = async (ctx = keyCtx()) => unwrap(await createChangeProposalGroup(ctx, { title: 'Course launch' }, deps)).id;
  const join = (groupId: string, operation: 'course.create' | 'course.update' | 'product.create' | 'product.set-access', input: unknown, ctx = keyCtx()) =>
    submitGroupedChangeProposal(ctx, { groupId, operation, input }, deps);
  const lastItem = async (groupId: string, operation: Parameters<typeof join>[1], input: unknown, ctx = keyCtx()) =>
    unwrap(await join(groupId, operation, input, ctx)).items.at(-1)?.id ?? '';
  const approveGroup = async (groupId: string) => {
    const shown = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, deps));
    return approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: shown.items.map((item) => item.id) }, deps);
  };
  const courseNamed = (name: string) => state.courses.find((candidate) => candidate.tenantId === TENANT && candidate.name === name);
  return { state, store, transaction, deps, propose, group, join, lastItem, approveGroup, courseNamed };
};

type Harness = ReturnType<typeof harness>;

const liveCourse = (h: Harness, id: string) => h.state.courses.find((candidate) => candidate.id === id);

describe('proposing a new course', () => {
  it('stores the whole private, empty course it would create and changes nothing live', async () => {
    const h = harness();
    const before = structuredClone(h.state);

    const receipt = unwrap(await h.propose('course.create', { name: '  Field course ' }));

    expect(receipt).toMatchObject({ operation: 'course.create', status: 'pending', target: { kind: 'course', id: null }, input: { name: 'Field course' } });
    expect(h.state).toEqual(before);
    expect(h.store.proposals[0]?.effect).toEqual({
      exists: { before: false, after: true },
      name: { before: null, after: 'Field course' },
      description: { before: null, after: '' },
      publiclyVisible: { before: null, after: false },
      archived: { before: null, after: false },
      moduleOrder: { before: null, after: [] },
    });
  });

  it('creates exactly the stored course on approval, as the approving owner, and nothing a member sees', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('course.create', { name: 'Field course' }));
    const coursesBefore = h.state.courses.length;

    const approved = unwrap(await approveChangeProposal(ownerSession, { id: receipt.id }, h.deps));

    expect(approved).toMatchObject({ status: 'applied', appliedResourceId: expect.any(String) });
    expect(h.state.courses).toHaveLength(coursesBefore + 1);
    expect(liveCourse(h, approved.appliedResourceId ?? '')).toMatchObject({
      tenantId: TENANT, name: 'Field course', description: '', imageUrl: null, salesUrl: null, moduleOrder: [], publiclyVisible: false, archivedAt: null,
    });
    expect(h.state.contentVersionBumps).toBe(0);
    expect(h.state.products.map((product) => product.accessItems)).toEqual([[]]);
  });

  it.each([
    ['a visible course', { name: 'Field course', publiclyVisible: true }],
    ['a description', { name: 'Field course', description: 'About it' }],
    ['a sales address', { name: 'Field course', salesUrl: 'https://acme.example.test/field' }],
    ['a cover', { name: 'Field course', imageUrl: '/cover.png' }],
    ['a name on two lines', { name: 'Field\ncourse' }],
    ['a name with a direction override', { name: 'Field‮course' }],
    ['a name that looks like a reference', { name: '$proposal:generated-1' }],
  ])('refuses %s and stores nothing', async (_label, input) => {
    const h = harness();
    expect(await h.propose('course.create', input)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.store.proposals).toEqual([]);
  });
});

describe('proposing a course rename', () => {
  it('stores the name before and after with the visibility and archive state at submission, locks the course and changes nothing live', async () => {
    const h = harness();
    const before = structuredClone(h.state);

    const receipt = unwrap(await h.propose('course.update', { id: 'course-intro', name: 'Intro to tea' }));

    expect(receipt).toMatchObject({ operation: 'course.update', target: { kind: 'course', id: 'course-intro' }, input: { id: 'course-intro', name: 'Intro to tea' } });
    expect(h.store.proposals[0]?.effect).toEqual({
      name: { before: 'Intro course', after: 'Intro to tea' },
      publiclyVisible: { before: false, after: false },
      archived: { before: false, after: false },
    });
    expect(h.state).toEqual(before);
    expect(h.transaction.courseLocks).toEqual([{ courseIds: ['course-intro'], targetLocksBefore: 0 }]);
    expect(h.transaction.locks).toEqual([{ kind: 'course', id: 'course-intro' }]);
  });

  it('renames on approval as the approving owner, keeping every other field, and is stale once the stored name moved', async () => {
    const h = harness();
    const applied = unwrap(await h.propose('course.update', { id: 'course-intro', name: 'Intro to tea' }));
    const moved = unwrap(await h.propose('course.update', { id: 'course-archived', name: 'Older course' }));
    const archived = liveCourse(h, 'course-archived');
    if (archived === undefined) throw new Error('No archived course');
    archived.name = 'Renamed live';

    expect(unwrap(await approveChangeProposal(ownerSession, { id: applied.id }, h.deps))).toMatchObject({ status: 'applied', appliedResourceId: 'course-intro' });
    expect(liveCourse(h, 'course-intro')).toEqual(course('course-intro', 'Intro to tea'));
    expect(h.state.entityVersionAuthors).toEqual([OWNER]);
    expect(h.state.contentVersionBumps).toBe(0);
    expect(unwrap(await approveChangeProposal(ownerSession, { id: moved.id }, h.deps))).toMatchObject({ status: 'stale' });
    expect(liveCourse(h, 'course-archived')?.name).toBe('Renamed live');
  });

  it.each([
    ['the course became public', 'course-intro', (live: Course) => { live.publiclyVisible = true; }],
    ['the course was archived', 'course-public', (live: Course) => { live.archivedAt = NOW; }],
    ['the course was made private', 'course-public', (live: Course) => { live.publiclyVisible = false; }],
    ['the course was restored', 'course-archived', (live: Course) => { live.archivedAt = null; }],
  ] as const)('ends stale, renaming nothing, when %s after submission', async (_label, id, move) => {
    const h = harness();
    const receipt = unwrap(await h.propose('course.update', { id, name: 'Renamed course' }));
    const live = liveCourse(h, id);
    if (live === undefined) throw new Error(`No course ${id}`);
    const name = live.name;
    move(live);
    const bumps = h.state.contentVersionBumps;

    expect(unwrap(await approveChangeProposal(ownerSession, { id: receipt.id }, h.deps))).toMatchObject({ status: 'stale' });
    expect(liveCourse(h, id)?.name).toBe(name);
    expect(h.state.entityVersionAuthors).toEqual([]);
    expect(h.state.contentVersionBumps).toBe(bumps);
  });

  it('renames an archived course, which changes nothing a member sees', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('course.update', { id: 'course-archived', name: 'Older course' }));
    expect(unwrap(await approveChangeProposal(ownerSession, { id: receipt.id }, h.deps))).toMatchObject({ status: 'applied' });
    expect(liveCourse(h, 'course-archived')).toMatchObject({ name: 'Older course', archivedAt: CREATED_AT });
    expect(h.state.contentVersionBumps).toBe(0);
  });

  it('bumps the public content version when it renames a publicly visible course, as the live rename does, and tells the owner it is public', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('course.update', { id: 'course-public', name: 'Public tea course' }));
    expect(h.state.contentVersionBumps).toBe(0);

    const shown = unwrap(await getChangeProposal(ownerSession, { id: receipt.id }, h.deps));
    expect(changeProposalOwnerDetailSchema.parse(shown).targetCourse).toEqual({ publiclyVisible: true, archived: false });
    expect(shown.targetLabel).toBe('Public course');
    expect(changeProposalCourseReview(shown)).toEqual({ operation: 'course.update', nameBefore: 'Public course', nameAfter: 'Public tea course', publiclyVisible: true });

    unwrap(await approveChangeProposal(ownerSession, { id: receipt.id }, h.deps));
    expect(h.state.contentVersionBumps).toBe(1);
  });

  it('refuses a rename to the stored name as a change of nothing', async () => {
    const h = harness();
    const refused = await h.propose('course.update', { id: 'course-intro', name: ' Intro course ' });
    expect(refused).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(refused.ok || refused.error.message).toMatch(/change nothing/u);
    expect(h.store.proposals).toEqual([]);
  });

  it.each([
    ['another workspace\'s course', 'course-neighbour'],
    ['a course that does not exist', 'course-missing'],
  ])('answers %s with the refusal the course read gives, and never touches it', async (_label, id) => {
    const h = harness();
    const before = structuredClone(h.state);
    expect(await h.propose('course.update', { id, name: 'Taken over' })).toEqual({ ok: false, error: { code: 'not_found', message: 'Course not found' } });
    expect(h.state).toEqual(before);
    expect(h.store.proposals).toEqual([]);
  });

  it.each([
    ['a visibility change', { id: 'course-intro', name: 'Intro', publiclyVisible: true }],
    ['a module order', { id: 'course-intro', name: 'Intro', moduleOrder: [] }],
    ['an archive flag', { id: 'course-intro', name: 'Intro', archived: true }],
    ['no name', { id: 'course-intro' }],
    ['a reference outside a group', { id: changeProposalReference('generated-1'), name: 'Intro' }],
  ])('refuses %s and stores nothing', async (_label, input) => {
    const h = harness();
    expect(await h.propose('course.update', input)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.store.proposals).toEqual([]);
  });

  it('accepts a text outside a group that only begins like a reference, and refuses one in the reference namespace', async () => {
    const h = harness();
    const titled = (title: string) => submitChangeProposal(keyCtx(), { operation: 'product.update', input: { id: 'product-guide', title } }, h.deps);
    expect(unwrap(await titled('$proposal-based pricing'))).toMatchObject({ operation: 'product.update', input: { title: '$proposal-based pricing' } });
    for (const title of ['$proposal:', '$proposal:generated-1', '$proposal:not an id']) {
      expect(await titled(title), title).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(h.store.proposals).toHaveLength(1);
  });

  it('refuses a direct-mode key and a key without the course scopes before any dry run', async () => {
    const h = harness();
    expect(await h.propose('course.create', { name: 'Field course' }, keyCtx(KEY_ID, 'direct', ['shop:courses:read'])))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await h.propose('course.create', { name: 'Field course' }, keyCtx(KEY_ID, 'propose', ['shop:catalog:read', 'shop:catalog:write'])))
      .toEqual({ ok: false, error: { code: 'forbidden', message: 'proposal:submit:courses is not permitted' } });
    expect(h.transaction.calls).toEqual([]);
  });
});

describe('course references inside a group', () => {
  it.each([false, true])('compares the two ordered renames of a live course with the initial name (moved: %s)', async (moved) => {
    const h = harness();
    const groupId = await h.group();
    await h.lastItem(groupId, 'course.update', { id: 'course-public', name: 'Middle' });
    await h.lastItem(groupId, 'course.update', { id: 'course-public', name: 'Final' });
    const live = liveCourse(h, 'course-public');
    if (live === undefined) throw new Error('No public course');
    if (moved) live.name = 'Other live name';
    const { items } = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps));
    expect(items.map((item) => item.effect['name'])).toEqual([
      { before: 'Public course', after: 'Middle' }, { before: 'Middle', after: 'Final' },
    ]);
    expect(changeProposalGroupCourseNameDrift(items)).toEqual(new Map(moved ? [['course-public', 'Other live name']] : []));
    expect(unwrap(await h.approveGroup(groupId)).status).toBe(moved ? 'stale' : 'applied');
    expect(liveCourse(h, 'course-public')?.name).toBe(moved ? 'Other live name' : 'Final');
  });

  it('renames a course created earlier in the group and grants it with a new product, applied as one unit', async () => {
    const h = harness();
    const groupId = await h.group();
    const created = await h.lastItem(groupId, 'course.create', { name: 'Field course' });
    const reference = changeProposalReference(created);
    await h.lastItem(groupId, 'course.update', { id: reference, name: 'Field course, second edition' });
    await h.lastItem(groupId, 'product.create', {
      title: 'Field pack', slug: 'field-pack', type: 'digital_download', priceCents: 0, currency: 'EUR',
      accessItems: [{ level: 'course', courseId: reference }],
    });
    const [, rename, grant] = h.store.proposals;
    expect(rename?.target).toEqual({ kind: 'course', id: reference });
    expect(grant?.effect['accessItems']).toEqual({ before: null, after: [{ level: 'course', courseId: reference }] });

    const accessTitles = vi.spyOn(h.deps.changeProposalTargetLabels, 'accessTitles');
    const shown = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, h.deps));
    expect(shown.items[2]?.accessLabels).toEqual({ courses: [{ id: reference, title: null }], modules: [], lessons: [] });
    expect(accessTitles).not.toHaveBeenCalled();

    const approved = unwrap(await h.approveGroup(groupId));

    expect(approved.status).toBe('applied');
    const live = h.courseNamed('Field course, second edition');
    expect(live).toMatchObject({ publiclyVisible: false, moduleOrder: [] });
    expect(h.state.products.find((candidate) => candidate.slug === 'field-pack')?.accessItems).toEqual([{ level: 'course', courseId: live?.id }]);
    expect(approved.items.map((item) => item.appliedResourceId)).toEqual([live?.id, live?.id, expect.any(String)]);
  });

  it('leaves no course behind when the product that grants it fails at approval', async () => {
    const h = harness();
    const groupId = await h.group();
    const created = await h.lastItem(groupId, 'course.create', { name: 'Field course' });
    await h.lastItem(groupId, 'product.create', {
      title: 'Field pack', slug: 'field-pack', type: 'digital_download', priceCents: 0, currency: 'EUR',
      accessItems: [{ level: 'course', courseId: changeProposalReference(created) }],
    });
    h.state.products.push(product('product-taken', 'field-pack'));
    const coursesBefore = structuredClone(h.state.courses);

    const approved = unwrap(await h.approveGroup(groupId));

    expect(approved.status).toBe('failed');
    expect(h.state.courses).toEqual(coursesBefore);
    expect(h.courseNamed('Field course')).toBeUndefined();
  });

  it.each([
    ['a product reference where a course is expected', 'product.set-access', (created: string) => ({ id: 'product-guide', accessItems: [{ level: 'course', courseId: changeProposalReference(created) }] })],
    ['a rename of a created product', 'course.update', (created: string) => ({ id: changeProposalReference(created), name: 'Renamed' })],
  ] as const)('refuses %s at submission', async (_label, operation, input) => {
    const h = harness();
    const groupId = await h.group();
    const created = await h.lastItem(groupId, 'product.create', { title: 'Field pack', slug: 'field-pack', type: 'digital_download', priceCents: 0, currency: 'EUR' });
    expect(await h.join(groupId, operation, input(created))).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.store.proposals).toHaveLength(1);
  });

  it.each([
    ['modules', 'product.create', (reference: string) => ({
      title: 'Field pack', slug: 'field-pack', type: 'digital_download', priceCents: 0, currency: 'EUR',
      accessItems: [{ level: 'modules', courseId: reference, moduleIds: ['module-1'] }],
    })],
    ['lessons', 'product.set-access', (reference: string) => ({ id: 'product-guide', accessItems: [{ level: 'lessons', courseId: reference, lessonIds: ['lesson-1'] }] })],
    ['excluded modules', 'product.set-access', (reference: string) => ({ id: 'product-guide', accessItems: [{ level: 'course', courseId: reference, excludedModuleIds: ['module-1'] }] })],
  ] as const)('refuses at submission a grant of %s of a course created in the group, which can only be granted whole', async (_label, operation, input) => {
    const h = harness();
    const groupId = await h.group();
    const created = await h.lastItem(groupId, 'course.create', { name: 'Field course' });
    const refused = await h.join(groupId, operation, input(changeProposalReference(created)));
    expect(refused).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(refused.ok || refused.error.message).toMatch(/may only grant the whole course/u);
    expect(h.store.proposals).toHaveLength(1);
  });

  it('refuses a reference to a course created in another group or by another key', async () => {
    const h = harness();
    const first = await h.group();
    const created = await h.lastItem(first, 'course.create', { name: 'Field course' });
    const second = await h.group();
    const otherKeyGroup = await h.group(keyCtx(OTHER_KEY_ID));
    expect(await h.join(second, 'course.update', { id: changeProposalReference(created), name: 'Renamed' }))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await h.join(otherKeyGroup, 'course.update', { id: changeProposalReference(created), name: 'Renamed' }, keyCtx(OTHER_KEY_ID)))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await h.join(first, 'course.update', { id: changeProposalReference(created), name: 'Renamed' }, keyCtx(OTHER_KEY_ID)))
      .toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(h.store.proposals).toHaveLength(1);
  });

  it('pre-locks every live course the group names, the renamed one included, before any item locks a product, and never a course it creates', async () => {
    const h = harness();
    const groupId = await h.group();
    await h.lastItem(groupId, 'product.set-access', { id: 'product-guide', accessItems: [{ level: 'course', courseId: 'course-public' }] });
    const created = await h.lastItem(groupId, 'course.create', { name: 'Field course' });
    await h.lastItem(groupId, 'course.update', { id: 'course-intro', name: 'Intro to tea' });
    const atSubmission = h.transaction.courseLocks.length;
    await h.lastItem(groupId, 'course.update', { id: changeProposalReference(created), name: 'Field course, renamed' });
    await h.lastItem(groupId, 'product.set-access', { id: 'product-guide', accessItems: [{ level: 'course', courseId: changeProposalReference(created) }] });
    const submissionLocks = h.transaction.courseLocks.slice(atSubmission).map((record) => record.courseIds);
    expect(submissionLocks).toContainEqual(['course-intro', 'course-public']);
    expect(submissionLocks.flat().filter((id) => id.startsWith('$proposal:'))).toEqual([]);
    const marks = { courseLocks: h.transaction.courseLocks.length, locks: h.transaction.locks.length };

    unwrap(await h.approveGroup(groupId));

    const [preLock] = h.transaction.courseLocks.slice(marks.courseLocks);
    expect(preLock).toEqual({ courseIds: ['course-intro', 'course-public'], targetLocksBefore: marks.locks });
    expect(h.transaction.courseLocks.slice(atSubmission).flatMap((record) => record.courseIds)).not.toContain(changeProposalReference(created));
  });
});
