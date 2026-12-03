import { describe, expect, it, vi } from 'vitest';

import {
  changeProposalCourseGroupConflictError,
  ok,
  type AppError,
  type Course,
  type CourseLesson,
  type LessonBlock,
  type CourseModule,
  type Identity,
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
  type FakeChangeProposalTransactionHooks,
} from '../testing/change-proposal-fakes.js';
import { noProposedFiles } from '../testing/key-download-fakes.js';
import { approveChangeProposalGroup, createChangeProposalGroup, getChangeProposalGroup, submitGroupedChangeProposal } from './change-proposal-groups.js';
import { approveChangeProposal, getChangeProposal, submitChangeProposal } from './change-proposals.js';
import { shopManagementKeyCapabilities } from './shop-machine-auth.js';

const TENANT = 'tenant-acme';
const NEIGHBOUR = 'tenant-studio';
const OWNER = 'user-owner';
const ISSUER = 'user-issuer';
const NOW = '2026-03-01T10:00:00.000Z';
const KEY_ID = 'key-courses';
const SCOPES: ShopManagementScope[] = ['shop:catalog:read', 'shop:catalog:write', 'shop:courses:read', 'shop:courses:write'];
const CREATED_AT = '2026-01-01T00:00:00.000Z';
const RECEIPT_KEYS = ['appliedResourceId', 'createdAt', 'decisionNote', 'expiresAt', 'failureCode', 'groupId', 'id', 'input', 'operation', 'status', 'target'];

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  userId: OWNER, email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  ...overrides,
});

const ownerSession: Ctx = { identity: identity() };

const keyCtx = (scopes: ShopManagementScope[] = SCOPES): Ctx => ({
  identity: identity({ userId: ISSUER, email: 'issuer@example.test' }),
  capabilities: shopManagementKeyCapabilities({ scopes, mode: 'propose' }),
  machineActor: { kind: 'shop_management_key', apiKeyId: KEY_ID, mode: 'propose' },
});

const shopKey = (id: string): ShopManagementKey => ({
  id, tenantId: TENANT, name: 'Course agent', keyHash: `hash-${id}`, scopes: SCOPES, mode: 'propose',
  issuedByUserId: ISSUER, createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
});

const course = (id: string, moduleOrder: string[], tenantId = TENANT): Course => ({
  id, tenantId, name: id, description: '', imageUrl: null, salesUrl: null, moduleOrder, publiclyVisible: false, archivedAt: null,
  legacyId: null, createdAt: CREATED_AT,
});

const lesson = (id: string, name: string, overrides: Partial<CourseLesson> = {}): CourseLesson => ({
  id, tenantId: TENANT, name, isPreview: false, contents: [], legacyId: null, createdAt: CREATED_AT, ...overrides,
});

const courseModule = (id: string, title: string, prefix: string | null, lessonIds: readonly string[], tenantId = TENANT): CourseModule => ({
  id, tenantId, courseIds: ['course-intro'], title, prefix, name: prefix === null ? title : `${prefix} - ${title}`, legacyId: null, createdAt: CREATED_AT,
  chapters: [{ id: `${id}-chapter`, name: 'Chapter', contents: lessonIds.map((lessonId, index) => ({ id: `${id}-${String(index)}`, name: `Stored ${lessonId}`, lessonId })) }],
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

type Operation = 'lesson.update' | 'lesson.update-content' | 'module.update' | 'course.update' | 'product.set-access' | 'product.delete-draft' | 'lesson.create';

const harness = (hooks: FakeChangeProposalTransactionHooks = {}) => {
  const state = emptyCatalogState();
  state.courses.push(course('course-intro', ['module-b', 'module-a']), course('course-other', [], NEIGHBOUR));
  state.lessons.push(
    lesson('lesson-b', 'Clay'),
    lesson('lesson-a', 'Glaze'),
    lesson('lesson-preview', 'Taste', { isPreview: true }),
    { ...lesson('lesson-neighbour', 'Elsewhere'), tenantId: NEIGHBOUR },
  );
  state.modules.push(
    courseModule('module-b', 'Basics', 'Part 1', ['lesson-b', 'lesson-preview']),
    courseModule('module-a', 'Firing', null, ['lesson-a']),
    courseModule('module-neighbour', 'Elsewhere', null, [], NEIGHBOUR),
  );
  const keys = [shopKey(KEY_ID)];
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
  const propose = (operation: Operation, input: unknown) => submitChangeProposal(keyCtx(), { operation, input }, deps);
  const approve = async (id: string) => unwrap(await approveChangeProposal(ownerSession, { id }, deps));
  const group = async () => unwrap(await createChangeProposalGroup(keyCtx(), { title: 'Renames' }, deps)).id;
  const join = (groupId: string, operation: Operation, input: unknown) => submitGroupedChangeProposal(keyCtx(), { groupId, operation, input }, deps);
  const approveGroup = async (groupId: string) => {
    const shown = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, deps));
    return unwrap(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: shown.items.map((item) => item.id) }, deps));
  };
  const lessonRow = (id: string) => state.lessons.find((row) => row.id === id);
  const moduleRow = (id: string) => state.modules.find((row) => row.id === id);
  return { state, store, transaction, deps, propose, approve, group, join, approveGroup, lessonRow, moduleRow };
};

describe('proposing a lesson rename', () => {
  it('stores the name before and after alone, locks the lesson and changes nothing live', async () => {
    const h = harness();
    const before = structuredClone(h.state);

    const receipt = unwrap(await h.propose('lesson.update', { id: 'lesson-b', name: 'Wet clay' }));

    expect(Object.keys(receipt).sort()).toEqual(RECEIPT_KEYS);
    expect(receipt).toMatchObject({ status: 'pending', operation: 'lesson.update', target: { kind: 'lesson', id: 'lesson-b' }, input: { id: 'lesson-b', name: 'Wet clay' } });
    expect(h.store.proposals[0]?.effect).toEqual({ name: { before: 'Clay', after: 'Wet clay' } });
    expect(h.state).toEqual(before);
    expect(h.transaction.locks).toEqual([{ kind: 'lesson', id: 'lesson-b' }]);
  });

  it('writes only the name on approval, records one entity version by the owner, and keeps the stored chapter entry label', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('lesson.update', { id: 'lesson-b', name: 'Wet clay' }));
    const otherRows = structuredClone(h.state.lessons.filter((row) => row.id !== 'lesson-b'));

    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied', appliedResourceId: 'lesson-b' });

    expect(h.lessonRow('lesson-b')).toEqual(lesson('lesson-b', 'Wet clay'));
    expect(h.state.lessons.filter((row) => row.id !== 'lesson-b')).toEqual(otherRows);
    expect(h.state.entityVersionAuthors).toEqual([OWNER]);
    expect(h.state.contentVersionBumps).toBe(0);
    expect(h.moduleRow('module-b')?.chapters[0]?.contents[0]?.name).toBe('Stored lesson-b');
  });

  it('moves the content version only for a preview lesson, as the live lesson save does', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose('lesson.update', { id: 'lesson-preview', name: 'Tasting' }));
    await h.approve(receipt.id);
    expect(h.state.contentVersionBumps).toBe(1);
    expect(h.lessonRow('lesson-preview')).toMatchObject({ name: 'Tasting', isPreview: true });
  });

  it('refuses a name equal to the stored one, compared on the raw stored value', async () => {
    const h = harness();
    expect(await h.propose('lesson.update', { id: 'lesson-b', name: 'Clay' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await h.propose('lesson.update', { id: 'lesson-b', name: ' Clay ' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    h.state.lessons[0] = lesson('lesson-b', 'Clay ');
    expect(unwrap(await h.propose('lesson.update', { id: 'lesson-b', name: 'Clay' })).input).toEqual({ id: 'lesson-b', name: 'Clay' });
    expect(h.store.proposals.map((proposal) => proposal.effect)).toEqual([{ name: { before: 'Clay ', after: 'Clay' } }]);
  });

  it.each([
    ['a missing lesson', 'lesson-missing'],
    ['a lesson of another workspace', 'lesson-neighbour'],
  ])('answers %s as not found, storing and writing nothing', async (_label, id) => {
    const h = harness();
    const before = structuredClone(h.state);
    expect(await h.propose('lesson.update', { id, name: 'Kiln' })).toMatchObject({ ok: false, error: { code: 'not_found', message: 'Lesson not found' } });
    expect(h.store.proposals).toEqual([]);
    expect(h.state).toEqual(before);
  });

  it.each([
    ['the stored name moved', (h: ReturnType<typeof harness>) => { h.state.lessons[0] = lesson('lesson-b', 'Moved'); }],
    ['the lesson is gone', (h: ReturnType<typeof harness>) => { h.state.lessons.splice(0, 1); }],
  ])('ends stale, writing nothing, when %s after submission', async (_label, move) => {
    const h = harness();
    const receipt = unwrap(await h.propose('lesson.update', { id: 'lesson-b', name: 'Wet clay' }));
    move(h);
    const before = structuredClone(h.state);
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale', appliedResourceId: null });
    expect(h.state).toEqual(before);
  });

  it.each([
    ['alone', false],
    ['in a group after a sibling rename', true],
  ])('ends stale %s, writing no version row, content version or sibling, when the stored effect was emptied', async (_label, grouped) => {
    const h = harness();
    const groupId = grouped ? await h.group() : null;
    if (groupId !== null) unwrap(await h.join(groupId, 'lesson.update', { id: 'lesson-b', name: 'Wet clay' }));
    if (groupId === null) unwrap(await h.propose('lesson.update', { id: 'lesson-preview', name: 'Tasting' }));
    else unwrap(await h.join(groupId, 'lesson.update', { id: 'lesson-preview', name: 'Tasting' }));
    const stored = h.store.proposals.at(-1);
    if (stored === undefined) throw new Error('No proposal');
    stored.effect = {};
    h.state.lessons[2] = lesson('lesson-preview', 'Tasting', { isPreview: true });
    const before = structuredClone(h.state);

    const status = groupId === null ? (await h.approve(stored.id)).status : (await h.approveGroup(groupId)).status;

    expect(status).toBe('stale');
    expect(h.store.proposals.map((proposal) => proposal.status)).toEqual(grouped ? ['stale', 'stale'] : ['stale']);
    expect(h.state).toEqual(before);
    expect(h.state.entityVersionAuthors).toEqual([]);
    expect(h.state.contentVersionBumps).toBe(0);
  });
});

describe('proposing a module rename', () => {
  it.each([
    ['a title alone', { title: 'Shaping' }, { title: { before: 'Basics', after: 'Shaping' }, prefix: { before: 'Part 1', after: 'Part 1' } }, { title: 'Shaping', prefix: 'Part 1', name: 'Part 1 - Shaping' }],
    ['a prefix alone', { prefix: 'Part 2' }, { title: { before: 'Basics', after: 'Basics' }, prefix: { before: 'Part 1', after: 'Part 2' } }, { title: 'Basics', prefix: 'Part 2', name: 'Part 2 - Basics' }],
    ['a removed prefix', { prefix: null }, { title: { before: 'Basics', after: 'Basics' }, prefix: { before: 'Part 1', after: null } }, { title: 'Basics', prefix: null, name: 'Basics' }],
    ['both', { title: 'Shaping', prefix: 'Part 2' }, { title: { before: 'Basics', after: 'Shaping' }, prefix: { before: 'Part 1', after: 'Part 2' } }, { title: 'Shaping', prefix: 'Part 2', name: 'Part 2 - Shaping' }],
    ['a title equal to the stored one with a new prefix', { title: 'Basics', prefix: 'Part 2' }, { title: { before: 'Basics', after: 'Basics' }, prefix: { before: 'Part 1', after: 'Part 2' } }, { title: 'Basics', prefix: 'Part 2', name: 'Part 2 - Basics' }],
  ])('records %s with the other column kept, and writes only the named columns on approval', async (_label, fields, effect, written) => {
    const h = harness();
    const before = structuredClone(h.state);
    const receipt = unwrap(await h.propose('module.update', { id: 'module-b', ...fields }));
    expect(h.store.proposals[0]?.effect).toEqual(effect);
    expect(h.state).toEqual(before);
    expect(h.transaction.locks).toEqual([{ kind: 'module', id: 'module-b' }]);

    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied', appliedResourceId: 'module-b' });
    expect(h.moduleRow('module-b')).toEqual({ ...courseModule('module-b', 'Basics', 'Part 1', ['lesson-b', 'lesson-preview']), ...written });
    expect(h.state.entityVersionAuthors).toEqual([OWNER]);
    expect(h.state.contentVersionBumps).toBe(0);
  });

  it('refuses a rename that names only stored values', async () => {
    const h = harness();
    for (const fields of [{ title: 'Basics' }, { prefix: 'Part 1' }, { title: 'Basics', prefix: 'Part 1' }]) {
      expect(await h.propose('module.update', { id: 'module-b', ...fields }), JSON.stringify(fields)).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(await h.propose('module.update', { id: 'module-a', prefix: null })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await h.propose('module.update', { id: 'module-neighbour', title: 'Kiln' })).toMatchObject({ ok: false, error: { code: 'not_found', message: 'Module not found' } });
    expect(h.store.proposals).toEqual([]);
  });

  it.each([
    ['the title moved', (row: CourseModule) => ({ ...row, title: 'Moved', name: 'Part 1 - Moved' })],
    ['the kept prefix moved', (row: CourseModule) => ({ ...row, prefix: 'Part 9', name: 'Part 9 - Basics' })],
  ])('ends stale, writing nothing, when %s after submission', async (_label, move) => {
    const h = harness();
    const receipt = unwrap(await h.propose('module.update', { id: 'module-b', title: 'Shaping' }));
    const index = h.state.modules.findIndex((row) => row.id === 'module-b');
    const row = h.state.modules[index];
    if (row === undefined) throw new Error('No module');
    h.state.modules[index] = move(row);
    const before = structuredClone(h.state);
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale' });
    expect(h.state).toEqual(before);
  });
});

describe('renames in a group', () => {
  it('locks the courses, then the renamed modules, then the renamed lessons, each in id order, before any item runs', async () => {
    const h = harness();
    const groupId = await h.group();
    for (const [operation, input] of [
      ['lesson.update', { id: 'lesson-b', name: 'Wet clay' }],
      ['module.update', { id: 'module-b', title: 'Shaping' }],
      ['lesson.update', { id: 'lesson-a', name: 'Gloss' }],
      ['module.update', { id: 'module-a', prefix: 'Part 2' }],
      ['course.update', { id: 'course-intro', name: 'Ceramics' }],
    ] as const) unwrap(await h.join(groupId, operation, input));
    const atApproval = h.transaction.locks.length;
    const courseLocksAtApproval = h.transaction.courseLocks.length;

    expect((await h.approveGroup(groupId)).status).toBe('applied');

    expect(h.transaction.courseLocks.slice(courseLocksAtApproval)[0]).toEqual({ courseIds: ['course-intro'], targetLocksBefore: atApproval });
    expect(h.transaction.locks.slice(atApproval, atApproval + 4)).toEqual([
      { kind: 'module', id: 'module-a' },
      { kind: 'module', id: 'module-b' },
      { kind: 'lesson', id: 'lesson-a' },
      { kind: 'lesson', id: 'lesson-b' },
    ]);
    expect([h.lessonRow('lesson-b')?.name, h.lessonRow('lesson-a')?.name, h.moduleRow('module-b')?.name, h.moduleRow('module-a')?.name])
      .toEqual(['Wet clay', 'Gloss', 'Part 1 - Shaping', 'Part 2 - Firing']);
    expect(h.state.courses.find((row) => row.id === 'course-intro')?.name).toBe('Ceramics');
  });

  const lessonGrant = () => [{ level: 'lessons' as const, courseId: 'course-intro', lessonIds: ['lesson-b'] }];
  const moduleGrant = () => [{ level: 'modules' as const, courseId: 'course-intro', moduleIds: ['module-b'] }];
  type Grants = Array<ReturnType<typeof lessonGrant>[number] | ReturnType<typeof moduleGrant>[number]>;
  const renameLesson = (name: string) => ['lesson.update', { id: 'lesson-b', name }] as const;
  const RENAME_MODULE = ['module.update', { id: 'module-b', title: 'Shaping' }] as const;
  const REACH = ['course.update', { id: 'course-intro', publiclyVisible: true }] as const;
  const setAccess = (accessItems: Grants) => ['product.set-access', { id: 'product-pack', accessItems }] as const;
  const DELETE_DRAFT = ['product.delete-draft', { productId: 'product-pack' }] as const;
  const withPack = (h: ReturnType<typeof harness>, accessItems: Grants) => {
    h.state.products.push({
      id: 'product-pack', tenantId: TENANT, type: 'digital_download', slug: 'pack', title: 'Pack', description: '', coverUrl: null,
      priceCents: 0, currency: 'EUR', published: false, visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup',
      accessItems, legacyId: null, createdAt: CREATED_AT, vatRate: null, vatExemptionBasis: null,
    });
  };

  it.each([
    ['a second rename of one lesson', 'structure_rename_repeated', [], renameLesson('Wet clay'), renameLesson('Dry clay')],
    ['a rename after a course reach item', 'structure_rename_after_reach', [], REACH, RENAME_MODULE],
    ['a course reach item after a rename', 'course_reach_after_structure_rename', [], renameLesson('Wet clay'), REACH],
    ['a rename after a product naming the lesson', 'structure_rename_after_product', [], setAccess(lessonGrant()), renameLesson('Wet clay')],
    ['a product naming the module after its rename', 'product_access_after_structure_rename', [], RENAME_MODULE, setAccess(moduleGrant())],
    ['a rename after a product removing the last grant of the lesson', 'structure_rename_after_product', lessonGrant(), setAccess([]), renameLesson('Wet clay')],
    ['a product removing the last grant of the lesson after its rename', 'product_access_after_structure_rename', lessonGrant(), renameLesson('Wet clay'), setAccess([])],
    ['a rename after a product removing the last grant of the module', 'structure_rename_after_product', moduleGrant(), setAccess([]), RENAME_MODULE],
    ['a product removing the last grant of the module after its rename', 'product_access_after_structure_rename', moduleGrant(), RENAME_MODULE, setAccess([])],
    ['a rename after deleting a draft that grants the lesson', 'structure_rename_after_product', lessonGrant(), DELETE_DRAFT, renameLesson('Wet clay')],
    ['deleting a draft that grants the module after its rename', 'product_access_after_structure_rename', moduleGrant(), RENAME_MODULE, DELETE_DRAFT],
    ['a rename after deleting a draft whose recorded list names the lesson, the grant removed since', 'structure_rename_after_product', lessonGrant(), DELETE_DRAFT, renameLesson('Wet clay'), true],
  ] as const)('refuses %s naming the earlier item on submission, storing nothing more', async (_label, kind, live, first, second, ...grantRemovedBetween) => {
    const h = harness();
    withPack(h, [...live]);
    const groupId = await h.group();
    const earlier = unwrap(await h.join(groupId, first[0], first[1])).items.at(-1)?.id ?? '';
    if (grantRemovedBetween.includes(true)) h.state.products = h.state.products.map((product) => ({ ...product, accessItems: [] }));
    const before = structuredClone(h.state);

    expect(await h.join(groupId, second[0], second[1])).toEqual({ ok: false, error: changeProposalCourseGroupConflictError({ kind, existingId: earlier }) });
    expect(h.store.proposals).toHaveLength(1);
    expect(h.state).toEqual(before);
  });

  it('ends the group stale, applying nothing and locking the row once, when a renamed row was missing at its advance lock', async () => {
    let missing = false;
    const h = harness({
      afterTargetLock: (_tenantId, target, found, state) => {
        if (missing && !found && target.id === 'module-b') state.modules.push(courseModule('module-b', 'Basics', 'Part 1', ['lesson-b', 'lesson-preview']));
      },
    });
    const groupId = await h.group();
    unwrap(await h.join(groupId, 'lesson.update', { id: 'lesson-b', name: 'Wet clay' }));
    unwrap(await h.join(groupId, 'module.update', { id: 'module-b', title: 'Shaping' }));
    h.state.modules = h.state.modules.filter((row) => row.id !== 'module-b');
    missing = true;
    const atApproval = h.transaction.locks.length;

    expect((await h.approveGroup(groupId)).status).toBe('stale');

    expect(h.transaction.locks.slice(atApproval)).toEqual([{ kind: 'module', id: 'module-b' }]);
    expect(h.store.proposals.map((proposal) => proposal.status)).toEqual(['stale', 'stale']);
    expect(h.lessonRow('lesson-b')?.name).toBe('Clay');
    expect(h.state.entityVersionAuthors).toEqual([]);
  });

  it('answers a missing renamed lesson not found before any earlier item runs', async () => {
    const h = harness();
    const groupId = await h.group();
    unwrap(await h.join(groupId, 'module.update', { id: 'module-b', title: 'Shaping' }));
    const atJoin = h.transaction.locks.length;

    expect(await h.join(groupId, 'lesson.update', { id: 'lesson-missing', name: 'Kiln' })).toEqual({ ok: false, error: { code: 'not_found', message: 'Lesson not found' } });

    expect(h.transaction.locks.slice(atJoin)).toEqual([{ kind: 'module', id: 'module-b' }, { kind: 'lesson', id: 'lesson-missing' }]);
    expect(h.store.proposals).toHaveLength(1);
  });

  it('refuses a rename of a lesson an earlier item creates and points at that item', async () => {
    const h = harness();
    const groupId = await h.group();
    const created = unwrap(await h.join(groupId, 'lesson.create', { name: 'Clay' })).items.at(-1)?.id ?? '';
    const refused = await h.join(groupId, 'lesson.update', { id: `$proposal:${created}`, name: 'Wet clay' });
    expect(refused).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(refused.ok ? '' : refused.error.message).toContain('a lesson an item of a group creates is named in that item');
  });
});

describe('the target of a rename on the owner view', () => {
  it('names the live lesson and the shown module name of the workspace, and no name once the row is gone', async () => {
    const h = harness();
    const lessonRename = unwrap(await h.propose('lesson.update', { id: 'lesson-b', name: 'Wet clay' }));
    const moduleRename = unwrap(await h.propose('module.update', { id: 'module-b', title: 'Foundations' }));
    const labelOf = async (id: string) => unwrap(await getChangeProposal(ownerSession, { id }, h.deps)).targetLabel;

    expect([await labelOf(lessonRename.id), await labelOf(moduleRename.id)]).toEqual(['Clay', 'Part 1 - Basics']);

    h.state.lessons.splice(h.state.lessons.findIndex((row) => row.id === 'lesson-b'), 1, { ...lesson('lesson-b', 'Elsewhere'), tenantId: NEIGHBOUR });
    expect(await labelOf(lessonRename.id)).toBeNull();
  });

  it('names the live lesson of a content change, and no name once the row is gone', async () => {
    const h = harness();
    const contentChange = unwrap(await h.propose('lesson.update-content', { id: 'lesson-b', contents: [] }));
    const labelOf = async () => unwrap(await getChangeProposal(ownerSession, { id: contentChange.id }, h.deps)).targetLabel;

    expect(await labelOf()).toBe('Clay');

    h.state.lessons.splice(h.state.lessons.findIndex((row) => row.id === 'lesson-b'), 1, { ...lesson('lesson-b', 'Elsewhere'), tenantId: NEIGHBOUR });
    expect(await labelOf()).toBeNull();
  });
});

describe('proposing a lesson content change', () => {
  const BLOCKS: LessonBlock[] = [
    { type: 'html', html: '<p>Clay</p>' },
    { type: 'link', url: 'https://example.test/kiln', description: 'Kiln' },
    { type: 'embed', embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', collapsed: true },
  ];
  const NEW_BLOCK = { type: 'html', html: '<p>Wet clay</p>' } as const;
  const withContent = (h: ReturnType<typeof harness>, id: string, contents: LessonBlock[]) => {
    h.state.lessons = h.state.lessons.map((row) => row.id === id ? { ...row, contents } : row);
  };
  const content = (h: ReturnType<typeof harness>, id = 'lesson-b', contents: unknown = [{ kept: 2 }, NEW_BLOCK, { kept: 0 }]) =>
    h.propose('lesson.update-content', { id, contents });

  it.each([
    ['a lesson outside the preview', 'lesson-b', 0],
    ['a preview lesson', 'lesson-preview', 1],
  ])('keeps, reorders and leaves out stored blocks, writes only the contents of %s and moves the content version as the live save does', async (_label, id, bumps) => {
    const h = harness();
    withContent(h, id, BLOCKS);
    const before = structuredClone(h.state);
    const receipt = unwrap(await content(h, id));
    const after = [BLOCKS[2], NEW_BLOCK, BLOCKS[0]];
    const isPreview = bumps === 1;
    expect(h.store.proposals[0]?.effect).toEqual({
      contents: { before: BLOCKS, after }, isPreview: { before: isPreview, after: isPreview }, publicCourseIds: { before: [], after: [] },
    });
    expect(h.state).toEqual(before);
    expect(h.transaction.locks).toEqual([{ kind: 'lesson', id }]);

    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied', appliedResourceId: id });
    const row = before.lessons.find((lessonRow) => lessonRow.id === id);
    expect(h.lessonRow(id)).toEqual({ ...row, contents: after });
    expect(h.state.lessons.filter((lessonRow) => lessonRow.id !== id)).toEqual(before.lessons.filter((lessonRow) => lessonRow.id !== id));
    expect([h.state.entityVersionAuthors, h.state.contentVersionBumps]).toEqual([[OWNER], bumps]);
  });

  it('accepts content equal to the stored content and applies it with no write, version or content version', async () => {
    const h = harness();
    withContent(h, 'lesson-preview', BLOCKS);
    const receipt = unwrap(await content(h, 'lesson-preview', [{ kept: 0 }, { kept: 1 }, { kept: 2 }]));
    const before = structuredClone(h.state);
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied', appliedResourceId: 'lesson-preview' });
    expect(h.state).toEqual(before);
    expect([h.state.entityVersionAuthors, h.state.contentVersionBumps]).toEqual([[], 0]);
  });

  it.each([
    ['a position outside the stored content', [NEW_BLOCK, { kept: 3 }], { message: 'Block 2: there is no block at position 3' }],
    ['a new video block', [{ type: 'video', storageKey: 'clip' }], {
      message: 'Invalid lesson content', details: { fieldErrors: { contents: ['Block 1: a new video block cannot be proposed; add it in the panel'] } },
    }],
  ])('refuses %s with the block number, storing nothing', async (_label, contents, refusal) => {
    const h = harness();
    withContent(h, 'lesson-b', BLOCKS);
    expect(await content(h, 'lesson-b', contents)).toMatchObject({ ok: false, error: { code: 'validation', ...refusal } });
    expect(h.store.proposals).toEqual([]);
  });

  it('accepts a link to a host named constructor as an ordinary link block', async () => {
    const h = harness();
    withContent(h, 'lesson-b', BLOCKS);
    const url = 'https://constructor/x';
    unwrap(await content(h, 'lesson-b', [{ kept: 0 }, { type: 'link', url }]));
    expect(h.store.proposals[0]?.effect).toMatchObject({ contents: { after: [BLOCKS[0], { type: 'link', url }] } });
  });

  it('answers a link to a host named __proto__ with the address rule, as any host not starting with a letter or digit', async () => {
    const h = harness();
    withContent(h, 'lesson-b', BLOCKS);
    expect(await content(h, 'lesson-b', [{ kept: 0 }, { type: 'link', url: 'https://__proto__/x' }])).toEqual({ ok: false, error: {
      code: 'validation', message: 'Block 2: the link address must be a full address starting with https://',
    } });
    expect(h.store.proposals).toEqual([]);
  });

  it('refuses a disallowed element naming it only in the details', async () => {
    const h = harness();
    withContent(h, 'lesson-b', BLOCKS);
    expect(await content(h, 'lesson-b', [{ kept: 0 }, { type: 'html', html: '<p onclick="go()">a</p>' }])).toEqual({ ok: false, error: {
      code: 'validation',
      message: 'Block 2: the HTML holds an attribute that is not allowed',
      details: { changeProposalRefusal: 'html_attribute_not_allowed', refusedElement: 'p', refusedAttribute: 'onclick' },
    } });
    expect(h.store.proposals).toEqual([]);
  });

  it.each([
    ['the short-host form', 'https://youtu.be/videoseries'],
    ['the watch form', 'https://www.youtube.com/watch?v=videoseries'],
  ])('refuses a videoseries embed in %s as block 2, storing nothing', async (_label, embedUrl) => {
    const h = harness();
    withContent(h, 'lesson-b', BLOCKS);
    expect(await content(h, 'lesson-b', [{ kept: 0 }, { type: 'embed', embedUrl }])).toEqual({ ok: false, error: {
      code: 'validation', message: 'Block 2: the lesson page would not accept this block',
    } });
    expect(h.store.proposals).toEqual([]);
  });

  it.each([
    ['a NUL character', 'lesson\u0000b'],
    ['an unpaired surrogate', 'lesson-\uD800'],
  ])('refuses a lesson id with %s before any lesson lookup', async (_label, id) => {
    const h = harness();
    expect(await content(h, id, [NEW_BLOCK])).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid lesson content' } });
    expect(h.transaction.structureCalls).toEqual([]);
    expect(h.transaction.locks).toEqual([]);
    expect(h.store.proposals).toEqual([]);
  });

  it.each([
    ['a lesson of another workspace', 'lesson-neighbour'],
    ['a missing lesson', 'lesson-missing'],
  ])('answers %s as not found without reading another workspace', async (_label, id) => {
    const h = harness();
    const before = structuredClone(h.state);
    expect(await content(h, id, [NEW_BLOCK])).toMatchObject({ ok: false, error: { code: 'not_found', message: 'Lesson not found' } });
    expect([h.store.proposals, h.state]).toEqual([[], before]);
  });

  const EURO = '\u20ac';
  it('returns identical receipts across stored byte sizes without storing or applying an oversized effect', async () => {
    const bounded = harness();
    const oversized = harness();
    const id = 'lesson-b';
    withContent(bounded, id, [{ type: 'html', html: `<p>${EURO.repeat(174_000)}</p>` }]);
    withContent(oversized, id, [{ type: 'html', html: `<p>${EURO.repeat(180_000)}</p>` }]);
    const entries = [{ kept: 0 }, { type: 'html', html: `<p>${EURO.repeat(19_990)}</p>` }];
    const receipt = unwrap(await content(oversized, id, entries));
    expect(receipt).toEqual(unwrap(await content(bounded, id, entries)));
    const effect = bounded.store.proposals[0]?.effect;
    expect(effect).toHaveProperty('contents');
    expect(new TextEncoder().encode(JSON.stringify(effect)).length).toBeLessThan(1_280 * 1024);
    expect(oversized.store.proposals[0]?.effect).toEqual({});
    const before = structuredClone(oversized.state);
    expect(await oversized.approve(receipt.id)).toMatchObject({ status: 'stale', appliedResourceId: null, decisionNote: null });
    expect(oversized.state).toEqual(before);
  });

  it('gives both lesson states the same group receipt and applies nothing when a stored effect is unavailable', async () => {
    const bounded = harness();
    const oversized = harness();
    const id = 'lesson-b';
    withContent(bounded, id, BLOCKS.slice(0, 1));
    withContent(oversized, id, [{ type: 'html', html: `<p>${EURO.repeat(180_000)}</p>` }]);
    const addItems = async (h: ReturnType<typeof harness>) => {
      const groupId = await h.group();
      const first = unwrap(await h.join(groupId, 'lesson.update-content', { id, contents: [{ kept: 0 }] }));
      const second = unwrap(await h.join(groupId, 'lesson.update', { id, name: 'Wet clay' }));
      return { groupId, first, second };
    };
    const receipt = await addItems(oversized);
    expect(receipt.second.items).toHaveLength(2);
    expect(receipt).toEqual(await addItems(bounded));
    const before = structuredClone(oversized.state);
    expect((await oversized.approveGroup(receipt.groupId)).status).toBe('stale');
    expect(oversized.state).toEqual(before);
  });

  it.each([
    ['the stored content moved', (h: ReturnType<typeof harness>) => { withContent(h, 'lesson-b', BLOCKS.slice(0, 2)); }],
    ['the preview flag moved', (h: ReturnType<typeof harness>) => { h.state.lessons = h.state.lessons.map((row) => row.id === 'lesson-b' ? { ...row, isPreview: true } : row); }],
    ['a course placing the lesson went public', (h: ReturnType<typeof harness>) => { h.state.courses = h.state.courses.map((row) => ({ ...row, publiclyVisible: true })); }],
  ])('ends stale with nothing written when %s after submission', async (_label, move) => {
    const h = harness();
    withContent(h, 'lesson-b', BLOCKS);
    const receipt = unwrap(await content(h));
    move(h);
    const before = structuredClone(h.state);
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale', appliedResourceId: null });
    expect([h.state, h.state.entityVersionAuthors]).toEqual([before, []]);
  });

  it('applies a rename and a content change of one lesson in one group in order, locking the content lessons in id order', async () => {
    const h = harness();
    withContent(h, 'lesson-b', BLOCKS);
    const groupId = await h.group();
    unwrap(await h.join(groupId, 'lesson.update', { id: 'lesson-b', name: 'Wet clay' }));
    unwrap(await h.join(groupId, 'lesson.update-content', { id: 'lesson-b', contents: [{ kept: 1 }] }));
    unwrap(await h.join(groupId, 'lesson.update-content', { id: 'lesson-a', contents: [NEW_BLOCK] }));
    const atApproval = h.transaction.locks.length;

    expect((await h.approveGroup(groupId)).status).toBe('applied');

    expect(h.transaction.locks.slice(atApproval, atApproval + 2)).toEqual([{ kind: 'lesson', id: 'lesson-a' }, { kind: 'lesson', id: 'lesson-b' }]);
    expect(h.lessonRow('lesson-b')).toMatchObject({ name: 'Wet clay', contents: [BLOCKS[1]] });
    expect(h.lessonRow('lesson-a')?.contents).toEqual([NEW_BLOCK]);
  });

  const CONTENT = ['lesson.update-content', { id: 'lesson-b', contents: [NEW_BLOCK] }] as const;
  const REACH = ['course.update', { id: 'course-intro', publiclyVisible: true }] as const;
  it.each([
    ['a second content change of one lesson', 'lesson_content_repeated', CONTENT, CONTENT],
    ['a content change after a course reach item', 'lesson_content_with_reach', REACH, CONTENT],
    ['a course reach item after a content change', 'course_reach_with_lesson_content', CONTENT, REACH],
  ] as const)('refuses %s in separate groups, naming the earlier item and storing nothing more', async (_label, kind, first, second) => {
    const h = harness();
    const groupId = await h.group();
    const earlier = unwrap(await h.join(groupId, first[0], first[1])).items.at(-1)?.id ?? '';
    expect(await h.join(groupId, second[0], second[1])).toEqual({ ok: false, error: changeProposalCourseGroupConflictError({ kind, existingId: earlier }) });
    expect(h.store.proposals).toHaveLength(1);
  });

  it('refuses the content of a lesson an earlier item of the group creates', async () => {
    const h = harness();
    const groupId = await h.group();
    const created = unwrap(await h.join(groupId, 'lesson.create', { name: 'Clay' })).items.at(-1)?.id ?? '';
    const refused = await h.join(groupId, 'lesson.update-content', { id: `$proposal:${created}`, contents: [NEW_BLOCK] });
    expect(refused.ok ? '' : refused.error.message).toContain('propose the content of a lesson an item of this group creates once that group is approved');
  });
});
