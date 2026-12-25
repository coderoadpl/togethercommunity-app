import { asc, eq, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { CHANGE_PROPOSAL_LIMITS, changeProposalExpiresAt } from '#core/domain/index.js';
import type { ChangeProposalEventDraft, ChangeProposalTargetLocks, ChangeProposalTransition } from '#core/server/index.js';

import {
  countCapReached,
  createChangeProposalEventRepository,
  createChangeProposalRepository,
  createChangeProposalTargetLabelReader,
  createChangeProposalTargetLocks,
  recordProposalExpiry,
  updateProposalStatus,
  withdrawPendingChangeProposalsOfKey,
} from './change-proposals.js';
import type { Db } from './client.js';
import { PATIENT_BOUNDS } from './lock-wait-test-helpers.js';
import {
  changeProposalEvents,
  changeProposals,
  courseLessons,
  courseModules,
  courses,
  productDownloadAssets,
  productPrices,
  products,
  productStock,
  salesLinks,
  tenants,
} from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const own = 'workspace';
const other = 'other';
const both = [other, own];
const createdAt = '2026-01-01T00:00:00.000Z';
const now = '2026-01-01T12:00:00.000Z';
const expiresAt = changeProposalExpiresAt(createdAt);
const keyId = 'shared-key';
const sharedId = 'shared-target';

const statements: { query: string; parameters: unknown[] }[] = [];
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;
const nextId = (prefix: string): string => `${prefix}-${String(++sequence)}`;

const storeProposals = async (tenantId: string, rows: readonly Partial<typeof changeProposals.$inferInsert>[]): Promise<string[]> => {
  const stored = await database.db.insert(changeProposals).values(rows.map((overrides) => ({
    id: nextId('proposal'), tenantId, operation: 'product.update', input: { id: sharedId }, effect: {}, targetKind: 'product', targetId: sharedId,
    status: 'pending' as const, proposedByKeyId: keyId, proposedByKeyName: 'Catalogue agent', proposedByIssuerUserId: 'user-issuer', createdAt, expiresAt,
    ...overrides,
  }))).returning({ id: changeProposals.id });
  return stored.map((row) => row.id);
};

const storeProposal = async (tenantId: string, overrides: Partial<typeof changeProposals.$inferInsert> = {}): Promise<string> => {
  const [id] = await storeProposals(tenantId, [overrides]);
  if (id === undefined) throw new Error('Expected a stored proposal');
  return id;
};

const eventDraft = (at = now): ChangeProposalEventDraft => ({ id: nextId('event'), actorUserId: 'user-owner', apiKeyId: null, note: null, at });

const rejection = (): ChangeProposalTransition => ({
  status: 'rejected', decidedByUserId: 'user-owner', decidedAt: now, decisionNote: null, appliedResourceId: null, failureCode: null, failureMessage: null,
  event: eventDraft(),
});

const proposalStates = async () => Object.fromEntries((await database.db.select().from(changeProposals)).map((row) => [row.id, row.status]));

const eventKinds = async () => (await database.db.select().from(changeProposalEvents).orderBy(asc(changeProposalEvents.sequence)))
  .map((row) => ({ tenantId: row.tenantId, proposalId: row.proposalId, kind: row.kind }));

const parametersOf = (fragments: readonly string[]): unknown[][] =>
  statements.filter(({ query }) => fragments.every((fragment) => query.includes(fragment))).map(({ parameters }) => parameters);

const storeCatalogue = async (): Promise<void> => {
  await database.db.insert(products).values(both.map((tenantId) => ({
    id: sharedId, tenantId, slug: 'shared', title: `Product of ${tenantId}`, type: 'physical' as const, description: '', priceCents: 0, currency: 'EUR' as const, createdAt,
  })));
  await database.db.insert(productStock).values(both.map((tenantId) => ({ tenantId, productId: sharedId, onHand: 1, updatedAt: createdAt })));
  await database.db.insert(productPrices).values(both.map((tenantId) => ({
    id: `price-${tenantId}`, tenantId, productId: sharedId, kind: 'one_time' as const, amountCents: 1000, currency: 'EUR' as const, createdAt,
  })));
  await database.db.insert(productDownloadAssets).values(both.map((tenantId) => ({
    id: `asset-${tenantId}`, tenantId, productId: sharedId, lineageId: `asset-${tenantId}`, fileName: 'guide.pdf', contentType: 'application/pdf', sizeBytes: 1,
    storageKey: `${tenantId}/guide.pdf`, createdAt,
  })));
  await database.db.insert(salesLinks).values(both.map((tenantId) => ({
    id: `link-${tenantId}`, tenantId, slug: 'shared', title: `Link of ${tenantId}`, heading: '', description: '', productIds: [sharedId], active: false, listed: false,
    revision: 1, createdAt, updatedAt: createdAt,
  })));
  await database.db.insert(courses).values(both.map((tenantId) => ({ id: sharedId, tenantId, name: `Course of ${tenantId}`, description: '', createdAt })));
  await database.db.insert(courseLessons).values(both.map((tenantId) => ({ id: sharedId, tenantId, name: `Lesson of ${tenantId}`, createdAt })));
  await database.db.insert(courseModules).values(both.map((tenantId) => ({ id: sharedId, tenantId, title: `Module of ${tenantId}`, createdAt })));
};

const targetTables = {
  products: { table: products, owner: products.tenantId, id: products.id },
  stock: { table: productStock, owner: productStock.tenantId, id: productStock.productId },
  prices: { table: productPrices, owner: productPrices.tenantId, id: productPrices.productId },
  files: { table: productDownloadAssets, owner: productDownloadAssets.tenantId, id: productDownloadAssets.productId },
  modules: { table: courseModules, owner: courseModules.tenantId, id: courseModules.id },
} as const satisfies Record<string, { table: PgTable; owner: PgColumn; id: PgColumn }>;

const unlockedOwners = async (name: keyof typeof targetTables): Promise<unknown[]> => {
  const { table, owner, id } = targetTables[name];
  return (await database.db.select({ owner: sql`${owner}` }).from(table).where(eq(id, sharedId)).orderBy(asc(owner)).for('update', { skipLocked: true }))
    .map((row) => row.owner);
};

const whileHolding = async <T>(take: (locks: ChangeProposalTargetLocks) => Promise<unknown>, observe: () => Promise<T>): Promise<T> =>
  database.db.transaction(async (tx) => {
    await take(createChangeProposalTargetLocks(tx));
    return observe();
  });

const withLockTimeout = async <T>(work: (tx: Db) => Promise<T>): Promise<T> => database.db.transaction(async (tx) => {
  await tx.execute(sql`set local lock_timeout = '2s'`);
  return work(tx);
});

beforeAll(async () => {
  database = await createTestDatabase(
    'together_change_proposals_scope',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together',
    undefined,
    { logQuery: (query, parameters) => { statements.push({ query, parameters }); } },
  );
  await database.db.insert(tenants).values(both.map((id) => ({ id, slug: id, name: id, createdAt })));
  await storeCatalogue();
}, 60_000);

afterAll(async () => { await database?.close(); });

beforeEach(async () => {
  await database.db.delete(changeProposalEvents);
  await database.db.delete(changeProposals);
  statements.length = 0;
});

describe('change proposal statements of two workspaces that share a key id', () => {
  it.each([
    ['key_pending', keyId, Array.from({ length: CHANGE_PROPOSAL_LIMITS.pendingPerKey }, () => ({}))],
    ['key_coupons', keyId, Array.from({ length: CHANGE_PROPOSAL_LIMITS.pendingCouponsPerKey }, () => ({ operation: 'coupon.create' }))],
    ['workspace_pending', 'idle-key', Array.from({ length: CHANGE_PROPOSAL_LIMITS.pendingPerWorkspace }, () => ({}))],
    ['key_daily', keyId, Array.from({ length: CHANGE_PROPOSAL_LIMITS.createdPerKeyPerWindow }, () => ({ status: 'rejected' as const, decidedAt: now }))],
  ] as const)('counts the %s cap from the proposals of the calling workspace only', async (cap, askedKey, rows) => {
    await storeProposals(other, rows);
    await storeProposal(own);

    expect(await countCapReached(database.db, other, askedKey, now, 'coupon.create')).toBe(cap);
    expect(await countCapReached(database.db, own, askedKey, now, 'coupon.create')).toBeNull();
  });

  it('locks no pending proposal of another workspace', async () => {
    const foreignId = await storeProposal(other);
    const repository = createChangeProposalRepository(database.db, PATIENT_BOUNDS);

    expect(await repository.lockPending(own, foreignId)).toBeNull();
    expect(await repository.lockPending(other, foreignId)).toMatchObject({ id: foreignId });
  });

  it('moves no proposal of another workspace to a new status', async () => {
    const foreignId = await storeProposal(other);

    expect(await updateProposalStatus(database.db, own, foreignId, rejection())).toBeNull();
    expect(await proposalStates()).toEqual({ [foreignId]: 'pending' });
    expect(await updateProposalStatus(database.db, other, foreignId, rejection())).toMatchObject({ status: 'rejected' });
  });

  it('decides no proposal of another workspace', async () => {
    const foreignId = await storeProposal(other);
    const seen: string[] = [];

    expect(await createChangeProposalRepository(database.db, PATIENT_BOUNDS).decide(own, foreignId, {}, (locked) => {
      seen.push(locked.id);
      return { kind: 'move', at: now, transition: rejection() };
    })).toEqual({ kind: 'not_found' });
    expect(seen).toEqual([]);
    expect(await proposalStates()).toEqual({ [foreignId]: 'pending' });
  });

  it('records no expiry for a proposal of another workspace', async () => {
    const foreignId = await storeProposal(other);

    expect(await recordProposalExpiry(database.db, own, foreignId, eventDraft(expiresAt))).toBe(false);
    expect(await eventKinds()).toEqual([]);
    expect(await recordProposalExpiry(database.db, other, foreignId, eventDraft(expiresAt))).toBe(true);
  });

  it('withdraws only the pending proposals of the calling workspace', async () => {
    const foreignId = await storeProposal(other);
    const ownId = await storeProposal(own);

    await withdrawPendingChangeProposalsOfKey(database.db, own, keyId, 'keyRevoked', { actorUserId: 'user-owner', at: now, nextEventId: () => nextId('event') });

    expect(await proposalStates()).toEqual({ [foreignId]: 'pending', [ownId]: 'withdrawn' });
    expect(await eventKinds()).toEqual([{ tenantId: own, proposalId: ownId, kind: 'withdrawn' }]);
  });

  it('lists only the proposals of the calling workspace for the shared key', async () => {
    await storeProposals(other, [{}, {}]);
    const ownId = await storeProposal(own);
    const repository = createChangeProposalRepository(database.db, PATIENT_BOUNDS);

    expect((await repository.listByKey(own, keyId, { limit: 10, now })).proposals.map((proposal) => proposal.id)).toEqual([ownId]);
  });

  it('reads no events of a proposal of another workspace', async () => {
    const foreignId = await storeProposal(other);
    await updateProposalStatus(database.db, other, foreignId, rejection());
    const events = createChangeProposalEventRepository(database.db);

    expect(await events.listByProposal(own, foreignId)).toEqual([]);
    expect(await events.listByProposal(other, foreignId)).toMatchObject([{ kind: 'rejected' }]);
  });

  it('names the calling workspace in the statements whose rows an earlier check already ties to it', async () => {
    const expiredId = await storeProposal(own);
    const withdrawnId = await storeProposal(own);
    await recordProposalExpiry(database.db, own, expiredId, eventDraft(expiresAt));
    await withdrawPendingChangeProposalsOfKey(database.db, own, keyId, 'keyRevoked', { actorUserId: 'user-owner', at: now, nextEventId: () => nextId('event') });

    expect(parametersOf(['select coalesce(max("sequence"), 0)', 'from "change_proposal_events"'])).toEqual(
      [[own, expiredId], [own, expiredId], [own, withdrawnId]],
    );
    expect(parametersOf(['select "id" from "change_proposal_events"'])).toEqual([[own, expiredId, 'expired', 1]]);
    expect(parametersOf(['update "change_proposals"'])).toEqual([
      ['withdrawn', 'user-owner', now, own, expiredId],
      ['withdrawn', 'user-owner', now, own, withdrawnId],
    ]);
  });
});

describe('change proposal target labels of two workspaces that share target ids', () => {
  it('answers the price and sales link of the calling workspace only', async () => {
    const labels = await createChangeProposalTargetLabelReader(database.db).labels(own, both.flatMap((tenantId) => [
      { kind: 'price' as const, id: `price-${tenantId}` },
      { kind: 'sales-link' as const, id: `link-${tenantId}` },
    ]));

    expect(labels.map(({ kind, id, label }) => ({ kind, id, label }))).toEqual([
      { kind: 'price', id: `price-${own}`, label: `Product of ${own}` },
      { kind: 'sales-link', id: `link-${own}`, label: `Link of ${own}` },
    ]);
  });

  it('answers the course and lesson titles of the calling workspace only', async () => {
    expect(await createChangeProposalTargetLabelReader(database.db).accessTitles(own, { courseIds: [sharedId], moduleIds: [], lessonIds: [sharedId] })).toEqual({
      courses: [{ id: sharedId, title: `Course of ${own}`, archived: false }],
      modules: [],
      lessons: [{ id: sharedId, title: `Lesson of ${own}` }],
    });
  });
});

describe('change proposal target locks of two workspaces that share target ids', () => {
  it.each(['products', 'stock', 'prices', 'files'] as const)('locks the %s of the calling workspace only before a deletion', async (name) => {
    expect(await whileHolding((locks) => locks.lock(own, { kind: 'product', id: sharedId }, 'delete'), () => unlockedOwners(name))).toEqual([other]);
  });

  it('locks the stock of the calling workspace only before a product change', async () => {
    expect(await whileHolding((locks) => locks.lock(own, { kind: 'product', id: sharedId }), () => unlockedOwners('stock'))).toEqual([other]);
  });

  it('locks the module of the calling workspace only', async () => {
    expect(await whileHolding((locks) => locks.lock(own, { kind: 'module', id: sharedId }), () => unlockedOwners('modules'))).toEqual([other]);
  });

  it('locks the modules of a lesson placement in the calling workspace only', async () => {
    expect(await whileHolding(
      (locks) => locks.lockLessonPlacement(own, { courseIds: [], moduleIds: [sharedId] }),
      () => unlockedOwners('modules'),
    )).toEqual([other]);
  });

  it('locks the settings row of the calling workspace only', async () => {
    expect(await whileHolding((locks) => locks.lock(own, { kind: 'settings', id: null }), () =>
      database.db.select({ id: tenants.id }).from(tenants).for('update', { skipLocked: true }))).toEqual([{ id: other }]);
  });

  it('finds no sales link of another workspace to lock', async () => {
    const lock = (tenantId: string) => database.db.transaction((tx) => createChangeProposalTargetLocks(tx).lock(tenantId, { kind: 'sales-link', id: `link-${other}` }));

    expect(await lock(own)).toBe(false);
    expect(await lock(other)).toBe(true);
  });

  it('lets two workspaces change their sales links at the same time', async () => {
    expect(await whileHolding((locks) => locks.lock(other, { kind: 'sales-link', id: null }), () =>
      withLockTimeout((tx) => createChangeProposalTargetLocks(tx).lock(own, { kind: 'sales-link', id: `link-${own}` })))).toBe(true);
  });
});
