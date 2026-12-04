import { describe, expect, it, vi } from 'vitest';

import {
  ok,
  type AppError,
  type Course,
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
} from '../testing/change-proposal-fakes.js';
import { noProposedFiles } from '../testing/key-download-fakes.js';
import { approveChangeProposalGroup, createChangeProposalGroup, getChangeProposalGroup, submitGroupedChangeProposal } from './change-proposal-groups.js';
import { approveChangeProposal, submitChangeProposal } from './change-proposals.js';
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

const keyCtx = (): Ctx => ({
  identity: identity({ userId: ISSUER, email: 'issuer@example.test' }),
  capabilities: shopManagementKeyCapabilities({ scopes: SCOPES, mode: 'propose' }),
  machineActor: { kind: 'shop_management_key', apiKeyId: KEY_ID, mode: 'propose' },
});

const shopKey = (id: string): ShopManagementKey => ({
  id, tenantId: TENANT, name: 'Course agent', keyHash: `hash-${id}`, scopes: SCOPES, mode: 'propose',
  issuedByUserId: ISSUER, createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
});

const course = (id: string, overrides: Partial<Course> = {}): Course => ({
  id, tenantId: TENANT, name: id, description: 'Hand building for beginners', imageUrl: null, salesUrl: null, moduleOrder: [],
  publiclyVisible: false, archivedAt: null, legacyId: null, createdAt: CREATED_AT, ...overrides,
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

type Operation = 'course.update' | 'course.archive' | 'course.restore';

const harness = () => {
  const state = emptyCatalogState();
  state.courses.push(
    course('course-private'),
    course('course-public', { publiclyVisible: true }),
    course('course-archived', { archivedAt: '2026-02-01T00:00:00.000Z' }),
    course('course-neighbour', { tenantId: NEIGHBOUR }),
  );
  const keys = [shopKey(KEY_ID)];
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
  const propose = (input: unknown) => submitChangeProposal(keyCtx(), { operation: 'course.update', input }, deps);
  const approve = async (id: string) => unwrap(await approveChangeProposal(ownerSession, { id }, deps));
  const group = async () => unwrap(await createChangeProposalGroup(keyCtx(), { title: 'Descriptions' }, deps)).id;
  const join = (groupId: string, operation: Operation, input: unknown) => submitGroupedChangeProposal(keyCtx(), { groupId, operation, input }, deps);
  const approveGroup = async (groupId: string) => {
    const shown = unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, deps));
    return unwrap(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: shown.items.map((item) => item.id) }, deps));
  };
  const courseRow = (id: string) => state.courses.find((row) => row.id === id);
  const replaceCourse = (id: string, overrides: Partial<Course>) => {
    const index = state.courses.findIndex((row) => row.id === id);
    const row = state.courses[index];
    if (row === undefined) throw new Error('No course');
    state.courses[index] = { ...row, ...overrides };
  };
  return { state, store, transaction, deps, propose, approve, group, join, approveGroup, courseRow, replaceCourse };
};

const validationMessage = (result: Result<unknown, AppError>): string => {
  if (result.ok) throw new Error('Expected a refusal');
  expect(result.error.code).toBe('validation');
  return JSON.stringify(result.error);
};

describe('proposing a course description', () => {
  it('stores the description before and after with the kept reach facts, locks the course and changes nothing live', async () => {
    const h = harness();
    const before = structuredClone(h.state);

    const receipt = unwrap(await h.propose({ id: 'course-private', description: 'Wheel throwing\nfor beginners' }));

    expect(Object.keys(receipt).sort()).toEqual(RECEIPT_KEYS);
    expect(receipt).toMatchObject({
      status: 'pending', operation: 'course.update', target: { kind: 'course', id: 'course-private' },
      input: { id: 'course-private', description: 'Wheel throwing\nfor beginners' }, failureCode: null, decisionNote: null,
    });
    expect(JSON.stringify(receipt)).not.toContain('Hand building');
    expect(h.store.proposals[0]?.effect).toEqual({
      description: { before: 'Hand building for beginners', after: 'Wheel throwing\nfor beginners' },
      publiclyVisible: { before: false, after: false },
      archived: { before: false, after: false },
    });
    expect(h.transaction.courseLocks.map((lock) => lock.courseIds)).toEqual([['course-private']]);
    expect(h.state).toEqual(before);
  });

  it.each([
    ['name', { name: 'Ceramics' }],
    ['publiclyVisible', { publiclyVisible: true }],
    ['salesUrl', { salesUrl: 'https://example.test/sale' }],
    ['an unknown field', { imageUrl: 'https://example.test/cover.png' }],
  ])('refuses %s beside the description, storing nothing', async (_label, extra) => {
    const h = harness();
    const result = await h.propose({ id: 'course-private', description: 'New text', ...extra });
    expect(result.ok).toBe(false);
    expect(h.store.proposals).toEqual([]);
  });

  it('names the description-alone rule when a known course field comes beside it', async () => {
    const h = harness();
    expect(validationMessage(await h.propose({ id: 'course-private', description: 'New text', name: 'Ceramics' }))).toContain('Send the description as its own item');
  });

  it.each([
    ['a tab', 'Clay\tglaze'],
    ['a carriage return', 'Clay\r\nglaze'],
    ['a zero-width space', 'Clay​glaze'],
    ['a bidirectional override', 'Clay‮glaze'],
  ])('refuses a description with %s', async (_label, description) => {
    const h = harness();
    expect(validationMessage(await h.propose({ id: 'course-private', description }))).toContain('the description');
    expect(h.store.proposals).toEqual([]);
  });

  it('accepts 5,000 characters and refuses 5,001', async () => {
    const h = harness();
    expect(unwrap(await h.propose({ id: 'course-private', description: 'a'.repeat(5_000) })).status).toBe('pending');
    expect(validationMessage(await h.propose({ id: 'course-public', description: 'a'.repeat(5_001) }))).toContain('at most 5,000 characters');
  });

  it('returns the same receipt for a matching description and a replacement, and makes no write for a match', async () => {
    const matching = harness();
    const changing = harness();
    const input = { id: 'course-private', description: 'Hand building for beginners' };
    changing.replaceCourse(input.id, { description: 'Wheel throwing' });
    const receipt = unwrap(await matching.propose(input));
    expect(receipt).toEqual(unwrap(await changing.propose(input)));
    expect(matching.store.proposals[0]?.effect.description).toEqual({ before: input.description, after: input.description });
    const before = structuredClone(matching.state);
    expect(await matching.approve(receipt.id)).toMatchObject({ status: 'applied', appliedResourceId: input.id });
    expect(matching.state).toEqual(before);
  });

  it('keeps later group submissions independent of a stored course description', async () => {
    const stable = harness();
    const edited = harness();
    const stableId = await stable.group();
    const editedId = await edited.group();
    const input = { id: 'course-private', description: 'New text' };
    expect(await stable.join(stableId, 'course.update', input)).toEqual(await edited.join(editedId, 'course.update', input));
    edited.replaceCourse(input.id, { description: 'Staff edit' });
    const rename = { id: input.id, name: 'Evening class' };
    const receipt = unwrap(await stable.join(stableId, 'course.update', rename));
    expect(receipt.items).toHaveLength(2);
    expect(receipt).toEqual(unwrap(await edited.join(editedId, 'course.update', rename)));
    const before = structuredClone(edited.state);
    expect((await edited.approveGroup(editedId)).status).toBe('stale');
    expect(edited.state).toEqual(before);
  });

  it.each([
    ['a missing course', 'course-missing'],
    ['a course of another workspace', 'course-neighbour'],
  ])('answers %s as not found', async (_label, id) => {
    const h = harness();
    expect(await h.propose({ id, description: 'New text' })).toMatchObject({ ok: false, error: { code: 'not_found', message: 'Course not found' } });
    expect(h.store.proposals).toEqual([]);
  });

  it('refuses a description of a course proposed earlier in the same group, while a rename of it is accepted', async () => {
    const h = harness();
    const groupId = await h.group();
    unwrap(await submitGroupedChangeProposal(keyCtx(), { groupId, operation: 'course.create', input: { name: 'Raku' } }, h.deps));
    const created = h.store.proposals[0]?.id ?? '';
    const refused = await h.join(groupId, 'course.update', { id: `$proposal:${created}`, description: 'New text' });
    expect(refused).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(refused.ok ? '' : refused.error.message).toContain('a course description change names a live course by its id');
    unwrap(await h.join(groupId, 'course.update', { id: `$proposal:${created}`, name: 'Raku firing' }));
    expect(h.store.proposals).toHaveLength(2);
  });

  it('refuses a description starting with the reference prefix, outside a group and in one', async () => {
    const h = harness();
    expect(await h.propose({ id: 'course-private', description: '$proposal:abc' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    const groupId = await h.group();
    expect(await h.join(groupId, 'course.update', { id: 'course-private', description: '$proposal-based pricing' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(h.store.proposals).toEqual([]);
  });
});

describe('approving a course description', () => {
  it('writes only the description of a private course, records one version by the owner and leaves the content version alone', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose({ id: 'course-private', description: 'Wheel throwing' }));
    const others = structuredClone(h.state.courses.filter((row) => row.id !== 'course-private'));

    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied', appliedResourceId: 'course-private' });

    expect(h.courseRow('course-private')).toEqual(course('course-private', { description: 'Wheel throwing' }));
    expect(h.state.courses.filter((row) => row.id !== 'course-private')).toEqual(others);
    expect(h.state.entityVersionAuthors).toEqual([OWNER]);
    expect(h.state.contentVersionBumps).toBe(0);
    expect(h.transaction.courseLocks.at(-1)?.courseIds).toEqual(['course-private']);
  });

  it('moves the content version for a public course, as the live course save does', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose({ id: 'course-public', description: 'Wheel throwing' }));
    await h.approve(receipt.id);
    expect(h.courseRow('course-public')).toEqual(course('course-public', { publiclyVisible: true, description: 'Wheel throwing' }));
    expect(h.state.contentVersionBumps).toBe(1);
  });

  it('moves the content version for a public course while it is archived, as the live course save does', async () => {
    const h = harness();
    h.replaceCourse('course-archived', { publiclyVisible: true });
    const receipt = unwrap(await h.propose({ id: 'course-archived', description: 'Wheel throwing' }));
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied' });
    expect(h.courseRow('course-archived')).toMatchObject({ publiclyVisible: true, archivedAt: '2026-02-01T00:00:00.000Z', description: 'Wheel throwing' });
    expect(h.state.contentVersionBumps).toBe(1);
  });

  it('clears the description with an empty text', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose({ id: 'course-archived', description: '' }));
    expect(h.store.proposals[0]?.effect).toMatchObject({ description: { before: 'Hand building for beginners', after: '' }, archived: { before: true, after: true } });
    await h.approve(receipt.id);
    expect(h.courseRow('course-archived')?.description).toBe('');
  });

  it.each([
    ['the description moved', { description: 'Edited in the panel' }],
    ['the course became public', { publiclyVisible: true }],
    ['the course was archived', { archivedAt: '2026-02-28T00:00:00.000Z' }],
  ])('ends stale, writing nothing, when %s after submission', async (_label, moved) => {
    const h = harness();
    const receipt = unwrap(await h.propose({ id: 'course-private', description: 'Wheel throwing' }));
    h.replaceCourse('course-private', moved);
    const before = structuredClone(h.state);
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale', appliedResourceId: null });
    expect(h.state).toEqual(before);
  });

  it('ends stale, writing nothing, when the stored effect lost its entries though the live text still equals the stored one', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose({ id: 'course-private', description: 'Wheel throwing' }));
    const stored = h.store.proposals[0];
    if (stored === undefined) throw new Error('No proposal');
    stored.effect = {};
    h.replaceCourse('course-private', { description: 'Wheel throwing' });
    const before = structuredClone(h.state);
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale', appliedResourceId: null });
    expect(h.state).toEqual(before);
    expect(h.state.entityVersionAuthors).toEqual([]);
    expect(h.state.contentVersionBumps).toBe(0);
  });

  it('refuses a submission with a field named after an object member beside the description', async () => {
    const h = harness();
    expect(validationMessage(await h.propose({ id: 'course-private', description: 'New text', constructor: 'x' }))).toContain('Send the description as its own item');
    expect(h.store.proposals).toEqual([]);
  });

  it('ends stale, writing nothing, when the stored input holds a field named after an object member beside the description', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose({ id: 'course-private', description: 'Wheel throwing' }));
    const stored = h.store.proposals[0];
    if (stored === undefined) throw new Error('No proposal');
    stored.input = { ...stored.input, constructor: 'x' };
    const before = structuredClone(h.state);
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'stale', appliedResourceId: null, decisionNote: null });
    expect(h.state).toEqual(before);
    expect(h.state.entityVersionAuthors).toEqual([]);
  });

  it('applies when only a field outside the snapshot moved', async () => {
    const h = harness();
    const receipt = unwrap(await h.propose({ id: 'course-private', description: 'Wheel throwing' }));
    h.replaceCourse('course-private', { name: 'Renamed in the panel', salesUrl: 'https://example.test/sale' });
    expect(await h.approve(receipt.id)).toMatchObject({ status: 'applied' });
    expect(h.courseRow('course-private')).toMatchObject({ name: 'Renamed in the panel', description: 'Wheel throwing' });
  });
});

describe('a course description in a group', () => {
  const DESCRIBE = ['course.update', { id: 'course-private', description: 'Wheel throwing' }] as const;
  const DESCRIBE_AGAIN = ['course.update', { id: 'course-private', description: 'Glazing' }] as const;
  const REACH = ['course.update', { id: 'course-private', publiclyVisible: true }] as const;
  const SALES = ['course.update', { id: 'course-private', salesUrl: 'https://example.test/sale' }] as const;
  const ARCHIVE = ['course.archive', { courseId: 'course-private' }] as const;
  const RESTORE = ['course.restore', { courseId: 'course-archived' }] as const;
  const DESCRIBE_ARCHIVED = ['course.update', { id: 'course-archived', description: 'Wheel throwing' }] as const;
  type Item = readonly [Operation, Record<string, unknown>];

  it.each<[string, Item, Item, string]>([
    ['a repeated description', DESCRIBE, DESCRIBE_AGAIN, 'already changes the description of this course'],
    ['a description after a visibility change', REACH, DESCRIBE, 'sets the visibility or sales address of this course'],
    ['a description after a sales address change', SALES, DESCRIBE, 'sets the visibility or sales address of this course'],
    ['a visibility change after a description', DESCRIBE, REACH, 'changes the description of this course'],
    ['a sales address change after a description', DESCRIBE, SALES, 'changes the description of this course'],
    ['a description after an archive', ARCHIVE, DESCRIBE, 'archives it or restores it'],
    ['an archive after a description', DESCRIBE, ARCHIVE, 'changes the description of this course'],
    ['a description after a restore', RESTORE, DESCRIBE_ARCHIVED, 'archives it or restores it'],
    ['a restore after a description', DESCRIBE_ARCHIVED, RESTORE, 'changes the description of this course'],
  ])('refuses %s of the same course, storing nothing of the second item', async (_label, first, second, message) => {
    const h = harness();
    const groupId = await h.group();
    unwrap(await h.join(groupId, first[0], first[1]));
    const stored = h.store.proposals[0];
    const refused = await h.join(groupId, second[0], second[1]);
    expect(refused).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupItem: stored?.id } } });
    expect(refused.ok ? '' : refused.error.message).toContain(message);
    expect(h.store.proposals).toHaveLength(1);
  });

  it('accepts a description and a rename of the same course in either order and applies both', async () => {
    for (const order of ['description first', 'rename first'] as const) {
      const h = harness();
      const groupId = await h.group();
      const items: Item[] = [DESCRIBE, ['course.update', { id: 'course-private', name: 'Ceramics' }]];
      for (const [operation, input] of order === 'description first' ? items : [...items].reverse()) unwrap(await h.join(groupId, operation, input));
      expect((await h.approveGroup(groupId)).status, order).toBe('applied');
      expect(h.courseRow('course-private'), order).toMatchObject({ name: 'Ceramics', description: 'Wheel throwing' });
    }
  });

  it('ends the whole group stale and applies no item when a description item lost its stored effect', async () => {
    const h = harness();
    const groupId = await h.group();
    unwrap(await h.join(groupId, 'course.update', { id: 'course-public', name: 'Ceramics' }));
    unwrap(await h.join(groupId, DESCRIBE[0], DESCRIBE[1]));
    const described = h.store.proposals[1];
    if (described === undefined) throw new Error('No proposal');
    described.effect = {};
    h.replaceCourse('course-private', { description: 'Wheel throwing' });
    const before = structuredClone(h.state);
    expect((await h.approveGroup(groupId)).status).toBe('stale');
    expect(h.state).toEqual(before);
    expect(h.courseRow('course-public')?.name).toBe('course-public');
    expect(h.state.entityVersionAuthors).toEqual([]);
  });

  it('accepts descriptions of different courses beside a reach change of another course', async () => {
    const h = harness();
    const groupId = await h.group();
    unwrap(await h.join(groupId, 'course.update', { id: 'course-public', publiclyVisible: false }));
    unwrap(await h.join(groupId, DESCRIBE[0], DESCRIBE[1]));
    unwrap(await h.join(groupId, DESCRIBE_ARCHIVED[0], DESCRIBE_ARCHIVED[1]));
    expect((await h.approveGroup(groupId)).status).toBe('applied');
    expect(h.state.courses.map((row) => [row.id, row.description, row.publiclyVisible])).toEqual([
      ['course-private', 'Wheel throwing', false],
      ['course-public', 'Hand building for beginners', false],
      ['course-archived', 'Wheel throwing', false],
      ['course-neighbour', 'Hand building for beginners', false],
    ]);
  });
});
