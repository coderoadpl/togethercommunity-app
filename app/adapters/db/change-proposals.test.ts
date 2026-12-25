import { and, eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  CHANGE_PROPOSAL_LIMITS,
  changeProposalExpiresAt,
  type ChangeProposal,
  type ShopManagementKey,
  type ShopManagementKeyEvent,
} from '#core/domain/index.js';
import type { ChangeProposalEventDraft } from '#core/server/index.js';

import {
  createChangeProposalEventRepository,
  createChangeProposalRepository,
  createChangeProposalTargetLabelReader,
  createChangeProposalTargetLocks,
} from './change-proposals.js';
import type { Db } from './client.js';
import { createLockWaitWatch, PATIENT_BOUNDS } from './lock-wait-test-helpers.js';
import { lockNotAvailable } from './pg-errors.js';
import {
  changeProposalEvents,
  changeProposals,
  courseLessons,
  courseModules,
  courses,
  productPrices,
  products,
  shopManagementKeyEvents,
  shopManagementKeys,
  tenants,
} from './schema.js';
import { createCourseModuleRepository } from './repositories.js';
import { createShopManagementKeyRepository } from './shop-management-keys.js';
import { createTestDatabase } from './test-database-name.js';

const TENANT = 't-change-proposals';
const NEIGHBOUR = 't-change-proposals-neighbour';
const CREATED = '2026-01-01T00:00:00.000Z';
const NOW = '2026-01-02T00:00:00.000Z';
const KEY_EXPIRY = '2026-01-20T00:00:00.000Z';
const OWNER = 'user-owner';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;
const nextId = (prefix: string): string => `${prefix}-${String(++sequence)}`;

const proposal = (overrides: Partial<ChangeProposal> = {}): ChangeProposal => {
  const createdAt = overrides.createdAt ?? CREATED;
  return {
    id: nextId('proposal'),
    tenantId: TENANT,
    groupId: null,
    groupPosition: null,
    operation: 'product.update',
    input: { id: 'product-1', title: 'After' },
    effect: { title: { before: 'Before', after: 'After' } },
    target: { kind: 'product', id: 'product-1' },
    status: 'pending',
    proposedByKeyId: 'key-propose',
    proposedByKeyName: 'Catalogue agent',
    proposedByIssuerUserId: OWNER,
    createdAt,
    expiresAt: changeProposalExpiresAt(createdAt),
    decidedByUserId: null,
    decidedAt: null,
    decisionNote: null,
    appliedResourceId: null,
    failureCode: null,
    failureMessage: null,
    ...overrides,
  };
};

const keyEvent = (): ChangeProposalEventDraft =>
  ({ id: nextId('event'), actorUserId: null, apiKeyId: 'key-propose', note: null, at: CREATED });

const shopKey = (overrides: Partial<ShopManagementKey> = {}): ShopManagementKey => ({
  id: 'key-propose',
  tenantId: TENANT,
  name: 'Catalogue agent',
  keyHash: nextId('hash'),
  scopes: ['shop:catalog:read', 'shop:catalog:write'],
  mode: 'propose',
  issuedByUserId: OWNER,
  createdAt: CREATED,
  expiresAt: KEY_EXPIRY,
  revokedAt: null,
  ...overrides,
});

const keyLifecycleEvent = (key: ShopManagementKey, kind: ShopManagementKeyEvent['kind'] = 'created'): ShopManagementKeyEvent => ({
  id: nextId('key-event'), tenantId: key.tenantId, apiKeyId: key.id, kind, actorUserId: OWNER,
  method: null, route: null, resourceId: null, at: CREATED,
});

const storeKey = async (overrides: Partial<ShopManagementKey> = {}): Promise<ShopManagementKey> => {
  const key = shopKey(overrides);
  await createShopManagementKeyRepository(database.db).create(key.tenantId, key, keyLifecycleEvent(key));
  return key;
};

const bulkInsert = async (count: number, overrides: Partial<ChangeProposal> = {}): Promise<void> => {
  const rows = Array.from({ length: count }, () => {
    const row = proposal(overrides);
    return {
      id: row.id, tenantId: row.tenantId, groupId: null, groupPosition: null, operation: row.operation, input: row.input,
      effect: row.effect, targetKind: row.target.kind, targetId: row.target.id, status: row.status,
      proposedByKeyId: row.proposedByKeyId, proposedByKeyName: row.proposedByKeyName,
      proposedByIssuerUserId: row.proposedByIssuerUserId, createdAt: row.createdAt, expiresAt: row.expiresAt,
      decidedByUserId: row.decidedByUserId, decidedAt: row.decidedAt,
    };
  });
  await database.db.insert(changeProposals).values(rows);
};

const repo = () => createChangeProposalRepository(database.db, PATIENT_BOUNDS);

const { takeAfterHolderCommits } = createLockWaitWatch(beforeEach);

const eventsOf = async (proposalId: string) =>
  createChangeProposalEventRepository(database.db).listByProposal(TENANT, proposalId);

beforeAll(async () => {
  database = await createTestDatabase('together_change_proposals', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values([
    { id: TENANT, slug: 'acme', name: 'Acme', createdAt: CREATED },
    { id: NEIGHBOUR, slug: 'studio', name: 'Studio', createdAt: CREATED },
  ]);
  await database.db.insert(products).values({
    id: 'product-1', tenantId: TENANT, slug: 'course', title: 'Course', type: 'course', published: false,
    description: '', priceCents: 0, currency: 'EUR', createdAt: CREATED,
  });
  await database.db.insert(productPrices).values({
    id: 'price-1', tenantId: TENANT, productId: 'product-1', kind: 'one_time', amountCents: 1000, currency: 'EUR', createdAt: CREATED,
  });
  await database.db.insert(courses).values({ id: 'course-1', tenantId: TENANT, name: 'Intro course', description: '', createdAt: CREATED });
});

afterAll(async () => { await database?.close(); });

beforeEach(async () => {
  await database.db.delete(changeProposalEvents);
  await database.db.delete(changeProposals);
  await database.db.delete(shopManagementKeyEvents);
  await database.db.delete(shopManagementKeys);
  await storeKey();
});

describe('change proposal creation', () => {
  it('stores a pending proposal with its first event', async () => {
    const created = await repo().create(TENANT, proposal({ id: 'proposal-a' }), keyEvent(), NOW);

    expect(created).toMatchObject({ kind: 'created', proposal: { id: 'proposal-a', status: 'pending', target: { kind: 'product', id: 'product-1' } } });
    expect(await repo().findById(TENANT, 'proposal-a')).toMatchObject({ id: 'proposal-a', effect: { title: { before: 'Before', after: 'After' } } });
    expect(await eventsOf('proposal-a')).toEqual([expect.objectContaining({ sequence: 1, kind: 'proposed', apiKeyId: 'key-propose' })]);
  });

  it.each<[string, Parameters<typeof storeKey>[0]]>([
    ['a direct-mode key', { mode: 'direct', scopes: ['shop:catalog:write'] }],
    ['a revoked key', { revokedAt: CREATED }],
    ['an expired key', { expiresAt: NOW }],
  ])('refuses a proposal from %s', async (_label, overrides) => {
    await database.db.delete(shopManagementKeys);
    await storeKey(overrides);
    expect(await repo().create(TENANT, proposal(), keyEvent(), NOW)).toEqual({ kind: 'key_inactive' });
    expect(await database.db.select().from(changeProposals)).toEqual([]);
  });

  it('refuses a proposal whose key belongs to another workspace', async () => {
    await storeKey({ id: 'key-neighbour', tenantId: NEIGHBOUR });
    expect(await repo().create(TENANT, proposal({ proposedByKeyId: 'key-neighbour' }), keyEvent(), NOW)).toEqual({ kind: 'key_inactive' });
  });

  it('refuses a proposal filed under another workspace', async () => {
    await expect(repo().create(NEIGHBOUR, proposal(), keyEvent(), NOW)).rejects.toThrow(/another tenant/u);
  });

  it('answers busy without writing when the workspace proposal lock stays held', async () => {
    const holder = new pg.Client({ connectionString: database.url });
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`change-proposals:${TENANT}`]);
      expect(await createChangeProposalRepository(database.db, { lockWaitMs: 300 }).create(TENANT, proposal(), keyEvent(), NOW)).toEqual({ kind: 'busy' });
    } finally {
      await holder.query('rollback');
      await holder.end();
    }
    expect(await database.db.select().from(changeProposals)).toEqual([]);
    expect(await repo().create(TENANT, proposal(), keyEvent(), NOW)).toMatchObject({ kind: 'created' });
  }, 30_000);

  it('answers busy without writing when a row after the workspace lock stays locked past the bounded wait', async () => {
    const holder = new pg.Client({ connectionString: database.url });
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('select id from shop_management_keys where tenant_id = $1 and id = $2 for update', [TENANT, 'key-propose']);
      const quick = createChangeProposalRepository(database.db, { lockWaitMs: 100 });
      expect(await quick.create(TENANT, proposal(), keyEvent(), NOW)).toEqual({ kind: 'busy' });
    } finally {
      await holder.query('rollback');
      await holder.end();
    }
    expect(await database.db.select().from(changeProposals)).toEqual([]);
  }, 30_000);

  it.each([0, -1, 1.5, Number.NaN, 2_147_483_648])('refuses to construct with a lock wait of %s ms', (lockWaitMs) => {
    expect(() => createChangeProposalRepository(database.db, { lockWaitMs })).toThrow(/lock wait/u);
  });

  it.each([0, -1, 1.5, Number.NaN, 2_147_483_648])('refuses to construct with a statement time bound of %s ms', (approvalStatementMs) => {
    expect(() => createChangeProposalRepository(database.db, { approvalStatementMs })).toThrow(/statement time bound/u);
  });

  it('refuses an effect over the stored size limit before writing', async () => {
    const effect = { description: { before: '', after: 'x'.repeat(CHANGE_PROPOSAL_LIMITS.effectMaxBytes) } };
    expect(await repo().create(TENANT, proposal({ effect }), keyEvent(), NOW)).toEqual({ kind: 'cap_exceeded', cap: 'effect_size' });
    expect(await database.db.select().from(changeProposals)).toEqual([]);
  });
});

describe('change proposal caps', () => {
  it('reports a reached count cap read-only, before any insert', async () => {
    expect(await repo().countCapReached(TENANT, 'key-propose', NOW, 'product.update')).toBeNull();
    await bulkInsert(CHANGE_PROPOSAL_LIMITS.pendingPerKey);
    expect(await repo().countCapReached(TENANT, 'key-propose', NOW, 'product.update')).toBe('key_pending');
    expect(await repo().countCapReached(TENANT, 'key-other', NOW, 'product.update')).toBeNull();
    expect(await repo().countCapReached(TENANT, 'key-propose', '2026-03-01T00:00:00.000Z', 'product.update')).toBeNull();
  });

  it('caps the pending proposals of one key and ignores expired ones', async () => {
    await bulkInsert(CHANGE_PROPOSAL_LIMITS.pendingPerKey - 1);
    await bulkInsert(5, { createdAt: '2025-11-01T00:00:00.000Z' });
    expect(await repo().create(TENANT, proposal(), keyEvent(), NOW)).toMatchObject({ kind: 'created' });
    expect(await repo().create(TENANT, proposal(), keyEvent(), NOW)).toEqual({ kind: 'cap_exceeded', cap: 'key_pending' });
  });

  it('caps the pending proposals of the workspace across keys', async () => {
    for (let index = 0; index < 5; index += 1) await storeKey({ id: `key-${String(index)}` });
    for (let index = 0; index < 5; index += 1) {
      await bulkInsert(CHANGE_PROPOSAL_LIMITS.pendingPerWorkspace / 5, { proposedByKeyId: `key-${String(index)}` });
    }
    expect(await repo().create(TENANT, proposal(), keyEvent(), NOW)).toEqual({ kind: 'cap_exceeded', cap: 'workspace_pending' });
  });

  it('caps the proposals one key creates in a day whatever their status', async () => {
    await bulkInsert(CHANGE_PROPOSAL_LIMITS.createdPerKeyPerWindow, {
      createdAt: '2026-01-01T12:00:00.000Z', status: 'withdrawn', decidedAt: '2026-01-01T12:00:00.000Z',
    });
    expect(await repo().create(TENANT, proposal({ createdAt: NOW }), keyEvent(), NOW)).toEqual({ kind: 'cap_exceeded', cap: 'key_daily' });
    expect(await repo().create(TENANT, proposal({ createdAt: '2026-01-03T00:00:00.000Z' }), keyEvent(), '2026-01-03T00:00:00.000Z'))
      .toMatchObject({ kind: 'created' });
  });

  it('admits exactly one of two concurrent proposals at the last free slot', async () => {
    await bulkInsert(CHANGE_PROPOSAL_LIMITS.pendingPerKey - 1);
    const results = await Promise.all([
      repo().create(TENANT, proposal(), keyEvent(), NOW),
      repo().create(TENANT, proposal(), keyEvent(), NOW),
    ]);
    expect(results.map((result) => result.kind).sort()).toEqual(['cap_exceeded', 'created']);
    expect((await database.db.select().from(changeProposals)).length).toBe(CHANGE_PROPOSAL_LIMITS.pendingPerKey);
  });

  const COUPON: Partial<ChangeProposal> = {
    operation: 'coupon.create',
    input: { code: 'SPRING10', kind: 'percent', value: 10, scope: { kind: 'all' }, appliesTo: 'one_time' },
    effect: { exists: { before: false, after: true }, code: { before: null, after: 'SPRING10' } },
    target: { kind: 'coupon', id: null },
  };

  const STORED_ARCHIVE: Partial<ChangeProposal> = {
    operation: 'coupon.archive',
    input: { id: 'coupon-spring' },
    effect: { status: { before: 'active', after: 'archived' } },
    target: { kind: 'coupon', id: 'coupon-spring' },
  };

  it('caps the unexpired pending coupon proposals of one key, a stored archive among them, and leaves its other proposals and other keys alone', async () => {
    await storeKey({ id: 'key-other' });
    await bulkInsert(CHANGE_PROPOSAL_LIMITS.pendingCouponsPerKey - 2, COUPON);
    await bulkInsert(1, STORED_ARCHIVE);
    await bulkInsert(5, { ...COUPON, createdAt: '2025-11-01T00:00:00.000Z' });
    await bulkInsert(5, { ...COUPON, status: 'withdrawn', decidedAt: CREATED });
    expect(await repo().countCapReached(TENANT, 'key-propose', NOW, 'coupon.create')).toBeNull();

    expect(await repo().create(TENANT, proposal(COUPON), keyEvent(), NOW)).toMatchObject({ kind: 'created' });

    expect(await repo().countCapReached(TENANT, 'key-propose', NOW, 'coupon.create')).toBe('key_coupons');
    expect(await repo().create(TENANT, proposal(COUPON), keyEvent(), NOW)).toEqual({ kind: 'cap_exceeded', cap: 'key_coupons' });
    expect(await repo().create(TENANT, proposal(), keyEvent(), NOW)).toMatchObject({ kind: 'created' });
    expect(await repo().create(TENANT, proposal({ ...COUPON, proposedByKeyId: 'key-other' }), keyEvent(), NOW)).toMatchObject({ kind: 'created' });
  });

  it('admits exactly one of two concurrent coupon proposals at the last free coupon slot', async () => {
    await bulkInsert(CHANGE_PROPOSAL_LIMITS.pendingCouponsPerKey - 2, COUPON);
    await bulkInsert(1, STORED_ARCHIVE);
    const results = await Promise.all([
      repo().create(TENANT, proposal(COUPON), keyEvent(), NOW),
      repo().create(TENANT, proposal(COUPON), keyEvent(), NOW),
    ]);
    expect(results.map((result) => result.kind === 'cap_exceeded' ? result.cap : result.kind).sort()).toEqual(['created', 'key_coupons']);
    expect((await database.db.select().from(changeProposals)).length).toBe(CHANGE_PROPOSAL_LIMITS.pendingCouponsPerKey);
  });
});

describe('change proposal caps under a repeatable read session default', () => {
  it('counts a proposal committed while the creation waited', async () => {
    await bulkInsert(CHANGE_PROPOSAL_LIMITS.pendingPerKey - 1);
    const createOver = (db: Db) =>
      createChangeProposalRepository(db, PATIENT_BOUNDS).create(TENANT, proposal(), keyEvent(), NOW);
    expect(await takeAfterHolderCommits({
      databaseUrl: database.url,
      sessionDefault: 'repeatable read',
      hold: createOver,
      take: createOver,
    })).toEqual({ kind: 'cap_exceeded', cap: 'key_pending' });
    expect(await database.db.select().from(changeProposals)).toHaveLength(CHANGE_PROPOSAL_LIMITS.pendingPerKey);
  });
});

describe('change proposal reads', () => {
  beforeEach(async () => {
    await storeKey({ id: 'key-other' });
    await storeKey({ id: 'key-neighbour', tenantId: NEIGHBOUR });
    await repo().create(TENANT, proposal({ id: 'p-own-1', createdAt: '2026-01-01T00:00:01.000Z' }), keyEvent(), NOW);
    await repo().create(TENANT, proposal({ id: 'p-own-2', createdAt: '2026-01-01T00:00:02.000Z' }), keyEvent(), NOW);
    await repo().create(TENANT, proposal({ id: 'p-own-old', createdAt: '2025-11-01T00:00:00.000Z' }), keyEvent(), '2025-11-01T00:00:00.000Z');
    await repo().create(TENANT, proposal({ id: 'p-other', proposedByKeyId: 'key-other' }), keyEvent(), NOW);
    await repo().create(NEIGHBOUR, proposal({ id: 'p-neighbour', tenantId: NEIGHBOUR, proposedByKeyId: 'key-neighbour' }), keyEvent(), NOW);
  });

  it('reads a proposal only inside its workspace and, for a key, only its own', async () => {
    expect(await repo().findById(NEIGHBOUR, 'p-own-1')).toBeNull();
    expect(await repo().findByKey(TENANT, 'key-propose', 'p-own-1')).toMatchObject({ id: 'p-own-1' });
    expect(await repo().findByKey(TENANT, 'key-propose', 'p-other')).toBeNull();
    expect(await repo().findByKey(NEIGHBOUR, 'key-propose', 'p-own-1')).toBeNull();
  });

  it('lists newest first, pages by cursor and derives expiry from the clock', async () => {
    const first = await repo().listByKey(TENANT, 'key-propose', { limit: 1, now: NOW, status: 'pending' });
    expect(first.proposals.map(({ id }) => id)).toEqual(['p-own-2']);
    const second = await repo().listByKey(TENANT, 'key-propose', { limit: 1, now: NOW, status: 'pending', cursor: first.nextCursor ?? '' });
    expect(second).toEqual({ proposals: [expect.objectContaining({ id: 'p-own-1' })], nextCursor: null });
    expect((await repo().listByKey(TENANT, 'key-propose', { limit: 10, now: NOW, status: 'expired' })).proposals.map(({ id }) => id))
      .toEqual(['p-own-old']);
    expect((await repo().list(TENANT, { limit: 10, now: NOW })).proposals.map(({ id }) => id).sort())
      .toEqual(['p-other', 'p-own-1', 'p-own-2', 'p-own-old']);
  });

  it('lists a pending row past its expiry under decided and not under pending', async () => {
    await bulkInsert(1, { status: 'rejected', decidedByUserId: OWNER, decidedAt: CREATED });

    const listed = async (status: 'pending' | 'decided') =>
      (await repo().list(TENANT, { limit: 10, now: NOW, status })).proposals;
    expect((await listed('pending')).map(({ id }) => id).toSorted()).toEqual(['p-other', 'p-own-1', 'p-own-2']);
    const decided = await listed('decided');
    expect(decided.map(({ status }) => status).toSorted()).toEqual(['pending', 'rejected']);
    expect(decided.find(({ status }) => status === 'pending')).toMatchObject({ id: 'p-own-old', expiresAt: changeProposalExpiresAt('2025-11-01T00:00:00.000Z') });
  });

  it('reads, lists and locks a row whose operation this release does not know', async () => {
    await database.db.insert(changeProposals).values({
      id: 'p-later', tenantId: TENANT, groupId: null, groupPosition: null, operation: 'image.attach-cover',
      input: { productId: 'product-1', imageId: 'image-1' }, effect: { coverUrl: { before: null, after: 'https://cdn.example.test/c.png' } },
      targetKind: 'product', targetId: 'product-1', status: 'pending', proposedByKeyId: 'key-propose', proposedByKeyName: 'Catalogue agent',
      proposedByIssuerUserId: OWNER, createdAt: '2026-01-01T00:00:03.000Z', expiresAt: changeProposalExpiresAt('2026-01-01T00:00:03.000Z'),
      decidedByUserId: null, decidedAt: null,
    });
    expect(await repo().findById(TENANT, 'p-later')).toMatchObject({ operation: 'image.attach-cover', status: 'pending' });
    expect(await repo().findByKey(TENANT, 'key-propose', 'p-later')).toMatchObject({ operation: 'image.attach-cover' });
    expect((await repo().list(TENANT, { limit: 10, now: NOW })).proposals.map(({ id }) => id)).toContain('p-later');
    expect((await repo().listByKey(TENANT, 'key-propose', { limit: 10, now: NOW, status: 'pending' })).proposals.map(({ id }) => id)).toContain('p-later');
    expect(await repo().lockPending(TENANT, 'p-later')).toMatchObject({ id: 'p-later' });
  });

  it('answers an empty page for a cursor from another workspace or key', async () => {
    expect(await repo().listByKey(TENANT, 'key-propose', { limit: 10, now: NOW, cursor: 'p-other' }))
      .toEqual({ proposals: [], nextCursor: null });
    expect(await repo().list(TENANT, { limit: 10, now: NOW, cursor: 'p-neighbour' })).toEqual({ proposals: [], nextCursor: null });
  });
});

describe('change proposal existence', () => {
  it('says whether the workspace holds any proposal, whatever its status, and ignores other workspaces', async () => {
    await storeKey({ id: 'key-neighbour', tenantId: NEIGHBOUR });
    await bulkInsert(1, { tenantId: NEIGHBOUR, proposedByKeyId: 'key-neighbour' });
    expect(await repo().hasAny(TENANT)).toBe(false);
    expect(await repo().hasAny(NEIGHBOUR)).toBe(true);

    await bulkInsert(1, { status: 'rejected', decidedByUserId: OWNER, decidedAt: CREATED });
    expect(await repo().hasAny(TENANT)).toBe(true);
    await database.db.delete(changeProposals).where(eq(changeProposals.tenantId, TENANT));
    await bulkInsert(1, { createdAt: '2025-11-01T00:00:00.000Z' });
    expect(await repo().hasAny(TENANT)).toBe(true);
  });
});

describe('change proposal transitions', () => {
  const rejection = (at = NOW) => ({
    status: 'rejected' as const, decidedByUserId: OWNER, decidedAt: at, decisionNote: 'Not now', appliedResourceId: null,
    failureCode: null, failureMessage: null,
    event: { id: nextId('event'), actorUserId: OWNER, apiKeyId: null, note: 'Not now', at },
  });

  it('moves a pending proposal once, with the next event in sequence', async () => {
    await repo().create(TENANT, proposal({ id: 'p-1' }), keyEvent(), NOW);
    expect(await repo().transition(TENANT, 'p-1', rejection())).toMatchObject({ kind: 'written', value: { status: 'rejected', decisionNote: 'Not now' } });
    expect(await repo().transition(TENANT, 'p-1', rejection())).toEqual({ kind: 'written', value: null });
    expect((await eventsOf('p-1')).map(({ sequence, kind }) => ({ sequence, kind })))
      .toEqual([{ sequence: 1, kind: 'proposed' }, { sequence: 2, kind: 'rejected' }]);
  });

  it('moves nothing across workspaces, for another key or past expiry', async () => {
    await repo().create(TENANT, proposal({ id: 'p-1' }), keyEvent(), NOW);
    expect(await repo().transition(NEIGHBOUR, 'p-1', rejection())).toEqual({ kind: 'written', value: null });
    expect(await repo().transition(TENANT, 'p-1', rejection(), { keyId: 'key-other' })).toEqual({ kind: 'written', value: null });
    expect(await repo().transition(TENANT, 'p-1', rejection(), { unexpiredAt: '2026-03-01T00:00:00.000Z' })).toEqual({ kind: 'written', value: null });
    expect(await repo().findById(TENANT, 'p-1')).toMatchObject({ status: 'pending' });
    expect(await eventsOf('p-1')).toHaveLength(1);
  });

  it('records an expiry once and only past the expiry instant', async () => {
    await repo().create(TENANT, proposal({ id: 'p-1' }), keyEvent(), NOW);
    const expiry = (at: string) => ({ id: nextId('event'), actorUserId: OWNER, apiKeyId: null, note: null, at });
    expect(await repo().recordExpiry(TENANT, 'p-1', expiry(NOW))).toEqual({ kind: 'written', value: false });
    expect(await repo().recordExpiry(TENANT, 'p-1', expiry('2026-02-01T00:00:00.000Z'))).toEqual({ kind: 'written', value: true });
    expect(await repo().recordExpiry(TENANT, 'p-1', expiry('2026-02-02T00:00:00.000Z'))).toEqual({ kind: 'written', value: false });
    expect((await eventsOf('p-1')).map(({ kind }) => kind)).toEqual(['proposed', 'expired']);
  });

  it('answers busy and moves nothing when the proposal row stays locked past the bounded wait', async () => {
    await repo().create(TENANT, proposal({ id: 'p-1' }), keyEvent(), NOW);
    const quick = createChangeProposalRepository(database.db, { lockWaitMs: 100 });
    const holder = new pg.Client({ connectionString: database.url });
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('select id from change_proposals where tenant_id = $1 and id = $2 for update', [TENANT, 'p-1']);
      expect(await quick.transition(TENANT, 'p-1', rejection())).toEqual({ kind: 'busy' });
      expect(await quick.recordExpiry(TENANT, 'p-1', { id: nextId('event'), actorUserId: OWNER, apiKeyId: null, note: null, at: '2026-02-01T00:00:00.000Z' }))
        .toEqual({ kind: 'busy' });
    } finally {
      await holder.query('rollback');
      await holder.end();
    }
    expect(await repo().findById(TENANT, 'p-1')).toMatchObject({ status: 'pending' });
    expect(await eventsOf('p-1')).toHaveLength(1);
  }, 30_000);
});

describe('key revocation and purge', () => {
  const withdrawalEvent = (at = NOW) => ({ at, actorUserId: OWNER, nextEventId: () => nextId('withdrawal') });

  beforeEach(async () => {
    await storeKey({ id: 'key-other' });
    await repo().create(TENANT, proposal({ id: 'p-pending' }), keyEvent(), NOW);
    await repo().create(TENANT, proposal({ id: 'p-rejected' }), keyEvent(), NOW);
    await repo().transition(TENANT, 'p-rejected', {
      status: 'rejected', decidedByUserId: OWNER, decidedAt: NOW, decisionNote: null, appliedResourceId: null,
      failureCode: null, failureMessage: null, event: { id: nextId('event'), actorUserId: OWNER, apiKeyId: null, note: null, at: NOW },
    });
    await repo().create(TENANT, proposal({ id: 'p-other', proposedByKeyId: 'key-other' }), keyEvent(), NOW);
    await repo().create(TENANT, proposal({ id: 'p-expired', createdAt: '2025-11-01T00:00:00.000Z' }), keyEvent(), '2025-11-01T00:00:00.000Z');
    await repo().create(TENANT, proposal({ id: 'p-other-expired', proposedByKeyId: 'key-other', createdAt: '2025-11-01T00:00:00.000Z' }), keyEvent(), '2025-11-01T00:00:00.000Z');
  });

  const expectStillExpired = async (proposalId: string) => {
    expect(await repo().findById(TENANT, proposalId)).toMatchObject({ status: 'pending', decidedAt: null, decidedByUserId: null });
    expect((await eventsOf(proposalId)).map(({ kind }) => kind)).toEqual(['proposed']);
    const expired = await repo().list(TENANT, { limit: 10, now: NOW, status: 'expired' });
    expect(expired.proposals.map(({ id }) => id)).toContain(proposalId);
  };

  it('withdraws the revoked key\'s pending proposals in the revocation', async () => {
    const key = shopKey();
    const revoked = await createShopManagementKeyRepository(database.db)
      .revoke(TENANT, 'key-propose', NOW, keyLifecycleEvent(key, 'revoked'), withdrawalEvent());

    expect(revoked).toMatchObject({ id: 'key-propose', revokedAt: NOW, mode: 'propose' });
    expect(await repo().findById(TENANT, 'p-pending')).toMatchObject({ status: 'withdrawn', decidedByUserId: OWNER, decidedAt: NOW });
    expect(await repo().findById(TENANT, 'p-rejected')).toMatchObject({ status: 'rejected' });
    expect(await repo().findById(TENANT, 'p-other')).toMatchObject({ status: 'pending' });
    expect((await eventsOf('p-pending')).at(-1)).toMatchObject({
      sequence: 2, kind: 'withdrawn', actorUserId: OWNER, apiKeyId: 'key-propose', note: 'key_revoked',
    });
  });

  it('leaves the revoked key\'s expired proposals expired', async () => {
    await createShopManagementKeyRepository(database.db)
      .revoke(TENANT, 'key-propose', NOW, keyLifecycleEvent(shopKey(), 'revoked'), withdrawalEvent());
    await expectStillExpired('p-expired');
  });

  it('withdraws nothing when the revocation finds no active key', async () => {
    await database.db.update(shopManagementKeys).set({ revokedAt: CREATED }).where(eq(shopManagementKeys.id, 'key-propose'));
    expect(await createShopManagementKeyRepository(database.db)
      .revoke(TENANT, 'key-propose', NOW, keyLifecycleEvent(shopKey(), 'revoked'), withdrawalEvent())).toBeNull();
    expect(await repo().findById(TENANT, 'p-pending')).toMatchObject({ status: 'pending' });
  });

  it('rolls the revocation back when withdrawing fails', async () => {
    const failing = { ...withdrawalEvent(), nextEventId: () => { throw new Error('withdrawal failed'); } };
    await expect(createShopManagementKeyRepository(database.db)
      .revoke(TENANT, 'key-propose', NOW, keyLifecycleEvent(shopKey(), 'revoked'), failing)).rejects.toThrow('withdrawal failed');
    const [key] = await database.db.select().from(shopManagementKeys).where(eq(shopManagementKeys.id, 'key-propose'));
    expect(key?.revokedAt).toBeNull();
    expect(await repo().findById(TENANT, 'p-pending')).toMatchObject({ status: 'pending' });
  });

  it('withdraws every purged key\'s pending proposals and keeps their history', async () => {
    const purged = await createShopManagementKeyRepository(database.db)
      .purge(TENANT, (apiKeyId) => keyLifecycleEvent(shopKey({ id: apiKeyId }), 'purged'), withdrawalEvent());

    expect(purged).toBe(2);
    expect(await database.db.select().from(shopManagementKeys).where(eq(shopManagementKeys.tenantId, TENANT))).toEqual([]);
    expect(await repo().findById(TENANT, 'p-pending')).toMatchObject({ status: 'withdrawn', proposedByKeyId: 'key-propose' });
    expect(await repo().findById(TENANT, 'p-other')).toMatchObject({ status: 'withdrawn', proposedByKeyId: 'key-other' });
    expect(await repo().findById(TENANT, 'p-rejected')).toMatchObject({ status: 'rejected' });
    expect((await eventsOf('p-other')).at(-1)).toMatchObject({ kind: 'withdrawn', note: 'key_purged', apiKeyId: 'key-other' });
    await expectStillExpired('p-expired');
    await expectStillExpired('p-other-expired');
  });
});

describe('change proposal storage checks', () => {
  const insertRaw = (overrides: Record<string, unknown>) => database.db.execute(sql`
    insert into change_proposals (id, tenant_id, operation, input, effect, target_kind, target_id, status, proposed_by_key_id,
      proposed_by_key_name, proposed_by_issuer_user_id, created_at, expires_at, decided_at, failure_code)
    values (${nextId('raw')}, ${TENANT}, ${overrides['operation'] ?? 'product.update'}, '{}'::jsonb, '{}'::jsonb,
      ${overrides['targetKind'] ?? 'product'}, 'product-1', ${overrides['status'] ?? 'pending'}, 'key-propose', 'Agent', ${OWNER},
      ${CREATED}, ${overrides['expiresAt'] ?? changeProposalExpiresAt(CREATED)}, ${overrides['decidedAt'] ?? null},
      ${overrides['failureCode'] ?? null})`);

  it.each([
    ['an operation that is not a lowercase family and action', { operation: 'Image.Upload' }, /change_proposals_operation_check/u],
    ['an operation without an action', { operation: 'image' }, /change_proposals_operation_check/u],
    ['an operation over the length bound', { operation: `image.${'a'.repeat(60)}` }, /change_proposals_operation_check/u],
    ['an unknown status', { status: 'expired', decidedAt: NOW }, /change_proposals_status_check/u],
    ['a decided proposal without a decision time', { status: 'rejected' }, /change_proposals_decision_shape_check/u],
    ['a failure without a code', { status: 'failed', decidedAt: NOW }, /change_proposals_failure_shape_check/u],
    ['an expiry before creation', { expiresAt: '2025-01-01T00:00:00.000Z' }, /change_proposals_expiry_check/u],
    ['an unknown target kind', { targetKind: 'order' }, /change_proposals_target_kind_check/u],
  ])('rejects %s at the database', async (_label, overrides, constraint) => {
    await expect(insertRaw(overrides)).rejects.toMatchObject({ cause: { message: expect.stringMatching(constraint) } });
  });

  it('stores an operation of the right shape that this release does not know', async () => {
    await expect(insertRaw({ operation: 'image.attach-cover' })).resolves.toMatchObject({ command: 'INSERT' });
  });

  it('stores a proposal on a course, lesson or module target, and no other course structure kind', async () => {
    await expect(insertRaw({ operation: 'course.update', targetKind: 'course' })).resolves.toMatchObject({ command: 'INSERT' });
    await expect(insertRaw({ operation: 'lesson.create', targetKind: 'lesson' })).resolves.toMatchObject({ command: 'INSERT' });
    await expect(insertRaw({ operation: 'module.create', targetKind: 'module' })).resolves.toMatchObject({ command: 'INSERT' });
    await expect(insertRaw({ operation: 'module.create', targetKind: 'chapter' }))
      .rejects.toMatchObject({ cause: { message: expect.stringMatching(/change_proposals_target_kind_check/u) } });
  });

  it('refuses the course write scope on a direct-mode key and without its read scope on a propose-mode key at the database', async () => {
    await expect(database.db.insert(shopManagementKeys).values({ ...shopKey({ id: 'key-courses-direct', mode: 'direct', scopes: ['shop:courses:read', 'shop:courses:write'] }) }))
      .rejects.toMatchObject({ cause: { message: expect.stringMatching(/shop_management_keys_direct_courses_write_check/u) } });
    await expect(database.db.insert(shopManagementKeys).values({ ...shopKey({ id: 'key-courses-blind', scopes: ['shop:catalog:read', 'shop:courses:write'] }) }))
      .rejects.toMatchObject({ cause: { message: expect.stringMatching(/shop_management_keys_propose_read_scopes_check/u) } });
    await database.db.insert(shopManagementKeys).values({ ...shopKey({ id: 'key-courses', scopes: ['shop:courses:read', 'shop:courses:write'] }) });
  });

  it('keeps one event per sequence number', async () => {
    await repo().create(TENANT, proposal({ id: 'p-1' }), keyEvent(), NOW);
    await expect(database.db.insert(changeProposalEvents).values({
      id: nextId('event'), tenantId: TENANT, proposalId: 'p-1', sequence: 1, kind: 'rejected', actorUserId: OWNER, at: NOW,
    })).rejects.toMatchObject({ cause: { message: expect.stringMatching(/change_proposal_events_tenant_proposal_sequence_uidx/u) } });
  });

  it('refuses a propose-mode key with a live-only scope at the database', async () => {
    await expect(database.db.insert(shopManagementKeys).values({
      ...shopKey({ id: 'key-bad', scopes: ['shop:catalog:read', 'shop:catalog:write', 'shop:fulfilment:write'] }),
    })).rejects.toMatchObject({ cause: { message: expect.stringMatching(/shop_management_keys_propose_scopes_check/u) } });
  });

  it('refuses a propose-mode key with both integration scopes at the database and stores either one alone', async () => {
    await expect(database.db.insert(shopManagementKeys).values({
      ...shopKey({ id: 'key-pair', scopes: ['shop:integrations:read', 'shop:integrations:write'] }),
    })).rejects.toMatchObject({ cause: { message: expect.stringMatching(/shop_management_keys_propose_scopes_check/u) } });
    await database.db.insert(shopManagementKeys).values({ ...shopKey({ id: 'key-sender-only', scopes: ['shop:integrations:write'] }) });
    await database.db.insert(shopManagementKeys).values({ ...shopKey({ id: 'key-reader-only', scopes: ['shop:integrations:read'] }) });
    await database.db.insert(shopManagementKeys).values({ ...shopKey({ id: 'key-pair-direct', mode: 'direct', scopes: ['shop:integrations:read', 'shop:integrations:write'] }) });
  });

  it.each([
    ['shop:catalog:write', ['shop:catalog:write', 'shop:settings:read']],
    ['shop:settings:write', ['shop:catalog:read', 'shop:settings:write']],
  ] as const)('refuses a propose-mode key with %s and without its read scope at the database', async (_scope, scopes) => {
    await expect(database.db.insert(shopManagementKeys).values({ ...shopKey({ id: 'key-blind', scopes: [...scopes] }) }))
      .rejects.toMatchObject({ cause: { message: expect.stringMatching(/shop_management_keys_propose_read_scopes_check/u) } });
    await database.db.insert(shopManagementKeys).values({ ...shopKey({ id: 'key-blind-direct', mode: 'direct', scopes: [...scopes] }) });
  });

  it('deletes a workspace with its proposals and events', async () => {
    await storeKey({ id: 'key-neighbour', tenantId: NEIGHBOUR });
    await repo().create(NEIGHBOUR, proposal({ id: 'p-gone', tenantId: NEIGHBOUR, proposedByKeyId: 'key-neighbour' }), keyEvent(), NOW);
    await database.db.delete(tenants).where(eq(tenants.id, NEIGHBOUR));
    expect(await database.db.select().from(changeProposals).where(eq(changeProposals.tenantId, NEIGHBOUR))).toEqual([]);
    expect(await database.db.select().from(changeProposalEvents).where(and(eq(changeProposalEvents.tenantId, NEIGHBOUR)))).toEqual([]);
    await database.db.insert(tenants).values({ id: NEIGHBOUR, slug: 'studio', name: 'Studio', createdAt: CREATED });
  });
});

describe('change proposal target labels of courses, lessons and modules', () => {
  it('answers the name and reach of a course of the workspace only, also when another workspace holds the same id', async () => {
    await database.db.insert(courses).values([
      { id: 'course-shared', tenantId: TENANT, name: 'Acme shared course', description: '', publiclyVisible: false, createdAt: CREATED },
      { id: 'course-shared', tenantId: NEIGHBOUR, name: 'Studio shared course', description: '', publiclyVisible: true, archivedAt: NOW, createdAt: CREATED },
      { id: 'course-studio-only', tenantId: NEIGHBOUR, name: 'Studio only course', description: '', publiclyVisible: true, createdAt: CREATED },
    ]);

    const labels = await createChangeProposalTargetLabelReader(database.db).labels(TENANT, [
      { kind: 'course', id: 'course-shared' },
      { kind: 'course', id: 'course-studio-only' },
    ]);

    expect(labels).toEqual([{ kind: 'course', id: 'course-shared', label: 'Acme shared course', price: null, course: { publiclyVisible: false, archived: false } }]);
    expect(JSON.stringify(labels)).not.toContain('Studio');
  });

  it('answers the live name of a lesson and the shown name of a module of the workspace only, and nothing for a row that is gone', async () => {
    await database.db.insert(courseLessons).values([
      { id: 'lesson-shared', tenantId: TENANT, name: 'Acme lesson', createdAt: CREATED },
      { id: 'lesson-shared', tenantId: NEIGHBOUR, name: 'Studio lesson', createdAt: CREATED },
    ]);
    await database.db.insert(courseModules).values([
      { id: 'module-shared', tenantId: TENANT, title: '  Basics\t', prefix: 'Part 1', createdAt: CREATED },
      { id: 'module-shared', tenantId: NEIGHBOUR, title: 'Studio module', createdAt: CREATED },
      { id: 'module-studio-only', tenantId: NEIGHBOUR, title: 'Studio only module', createdAt: CREATED },
    ]);

    const reader = createChangeProposalTargetLabelReader(database.db);
    const labels = await reader.labels(TENANT, [
      { kind: 'lesson', id: 'lesson-shared' },
      { kind: 'lesson', id: 'lesson-gone' },
      { kind: 'module', id: 'module-shared' },
      { kind: 'module', id: 'module-studio-only' },
    ]);

    expect(labels).toEqual([
      { kind: 'lesson', id: 'lesson-shared', label: 'Acme lesson', price: null, course: null },
      { kind: 'module', id: 'module-shared', label: 'Part 1 - Basics', price: null, course: null },
    ]);
    expect((await createCourseModuleRepository(database.db).findByIds(TENANT, ['module-shared'])).map((row) => row.name)).toEqual(['Part 1 - Basics']);
    expect((await reader.accessTitles(TENANT, { courseIds: [], moduleIds: ['module-shared'], lessonIds: [] })).modules)
      .toEqual([{ id: 'module-shared', title: 'Part 1 - Basics' }]);
    expect(JSON.stringify(labels)).not.toContain('Studio');
  });
});

describe('change proposal target locks', () => {
  it('reports whether the target row exists in the workspace', async () => {
    const locks = createChangeProposalTargetLocks(database.db);
    expect(await locks.lock(TENANT, { kind: 'product', id: 'product-1' })).toBe(true);
    expect(await locks.lock(NEIGHBOUR, { kind: 'product', id: 'product-1' })).toBe(false);
    expect(await locks.lock(TENANT, { kind: 'product', id: null })).toBe(true);
    expect(await locks.lock(TENANT, { kind: 'price', id: 'price-1' })).toBe(true);
    expect(await locks.lock(NEIGHBOUR, { kind: 'price', id: 'price-1' })).toBe(false);
    expect(await locks.lock(TENANT, { kind: 'price', id: null })).toBe(false);
    expect(await locks.lock(TENANT, { kind: 'settings', id: null })).toBe(true);
    expect(await locks.lock(TENANT, { kind: 'course', id: 'course-1' })).toBe(true);
    expect(await locks.lock(NEIGHBOUR, { kind: 'course', id: 'course-1' })).toBe(false);
    expect(await locks.lock(TENANT, { kind: 'course', id: null })).toBe(true);
  });

  it('holds the course row exclusively, as the live course writers do, until the surrounding transaction ends', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let locked: () => void = () => undefined;
    const lockTaken = new Promise<void>((resolve) => { locked = resolve; });
    const holder = database.db.transaction(async (tx) => {
      expect(await createChangeProposalTargetLocks(tx).lock(TENANT, { kind: 'course', id: 'course-1' })).toBe(true);
      locked();
      await held;
    });
    await lockTaken;
    const probe = await database.db.transaction(async (tx) =>
      tx.select({ id: courses.id }).from(courses).where(eq(courses.id, 'course-1')).for('key share', { noWait: true }).then(() => 'acquired', () => 'blocked'));
    release();
    await holder;
    expect(probe).toBe('blocked');
  });

  it('refuses a target kind this release does not know, even for the id of an existing product, and locks nothing', async () => {
    const refused = await database.db.transaction(async (tx) => {
      const locks = createChangeProposalTargetLocks(tx);
      const answers = [];
      for (const kind of ['space', 'Product', 'products']) {
        for (const purpose of ['change', 'delete', 'files'] as const) answers.push(await locks.lock(TENANT, { kind, id: 'product-1' }, purpose));
        answers.push(await locks.lock(TENANT, { kind, id: null }));
      }
      const probe = await database.db.transaction(async (other) =>
        other.select({ id: products.id }).from(products).where(eq(products.id, 'product-1')).for('update', { noWait: true }).then(() => 'acquired', () => 'blocked'));
      return { answers, probe };
    });
    expect(refused.answers.every((answer) => !answer)).toBe(true);
    expect(refused.answers).toHaveLength(12);
    expect(refused.probe).toBe('acquired');
  });

  it('holds the product row until the surrounding transaction ends', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let locked: () => void = () => undefined;
    const lockTaken = new Promise<void>((resolve) => { locked = resolve; });
    const holder = database.db.transaction(async (tx) => {
      expect(await createChangeProposalTargetLocks(tx).lock(TENANT, { kind: 'product', id: 'product-1' })).toBe(true);
      locked();
      await held;
    });
    await lockTaken;
    const probe = await database.db.transaction((tx) =>
      tx.select({ id: products.id }).from(products).where(eq(products.id, 'product-1')).for('update', { noWait: true }))
      .then(() => 'acquired', (cause: unknown) => {
        if (lockNotAvailable(cause)) return 'blocked';
        throw cause;
      });
    release();
    await holder;
    expect(probe).toBe('blocked');
  });
});
