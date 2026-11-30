import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createTenantSecretResolver } from '#adapters/crypto/tenant-secret-resolver.js';
import { createContentHash } from '#adapters/crypto/content-hash.js';
import {
  changeProposalExpiresAt,
  changeProposalGroupKeyReceiptSchema,
  changeProposalGroupOwnerViewSchema,
  changeProposalKeyReceiptPageSchema,
  changeProposalKeyReceiptSchema,
  changeProposalOwnerDetailSchema,
  changeProposalOwnerPageSchema,
  changeProposalOwnerViewSchema,
  ok,
  type Identity,
  type ShopManagementKey,
} from '#core/domain/index.js';
import {
  approveChangeProposal,
  approveChangeProposalGroup,
  getChangeProposal,
  getChangeProposalGroup,
  getChangeProposalSummary,
  getOwnChangeProposal,
  getOwnChangeProposalGroup,
  listChangeProposals,
  listOwnChangeProposals,
  rejectChangeProposal,
  rejectChangeProposalGroup,
  shopManagementKeyCapabilities,
  submitChangeProposal,
  withdrawOwnChangeProposal,
  type Ctx,
  type StorageProvider,
} from '#core/server/index.js';

import { createChangeProposalGroupRepository } from './change-proposal-groups.js';
import { createQuarantinedImageRepository } from './change-proposal-images.js';
import { createChangeProposalOwnerNotifier, createChangeProposalPeopleReader } from './change-proposal-people.js';
import { createChangeProposalTransaction } from './change-proposal-transaction.js';
import { createChangeProposalEventRepository, createChangeProposalRepository, createChangeProposalTargetLabelReader } from './change-proposals.js';
import { createKeyDownloadFileRepository } from './key-download-files.js';
import { createTenantSecretRepository } from './repositories.js';
import {
  changeProposalEvents,
  changeProposalGroups,
  changeProposals,
  entityVersions,
  products,
  shopManagementKeyEvents,
  shopManagementKeys,
  tenantAdmins,
  tenants,
  user,
} from './schema.js';
import { createShopManagementKeyRepository } from './shop-management-keys.js';
import { createTestDatabase } from './test-database-name.js';

const TENANT = 't-unknown-target';
const NOW = '2026-03-01T10:00:00.000Z';
const OWNER = 'user-owner';
const ISSUER = 'user-issuer';
const KEY_ID = 'key-propose';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;

const identity = (userId: string): Identity => ({
  userId, email: `${userId}@example.test`, name: userId, emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
});

const key: ShopManagementKey = {
  id: KEY_ID, tenantId: TENANT, name: 'Catalogue agent', keyHash: 'hash-unknown-target',
  scopes: ['shop:catalog:read', 'shop:catalog:write'], mode: 'propose', issuedByUserId: ISSUER,
  createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
};

const keyCtx: Ctx = {
  identity: identity(ISSUER),
  capabilities: shopManagementKeyCapabilities(key),
  machineActor: { kind: 'shop_management_key', apiKeyId: KEY_ID, mode: 'propose' },
};

const ownerSession: Ctx = { identity: identity(OWNER) };

const secretCrypto = createSecretCrypto(Buffer.alloc(32, 7).toString('base64'));

const storage: StorageProvider = (() => {
  const refuse = () => { throw new Error('No storage call is expected'); };
  return {
    objectUrl: (configuration, objectKey) => new URL(`${configuration.endpoint}/${configuration.bucket}/${objectKey}`),
    delete: async () => ok({ deleted: true }),
    list: refuse, getObject: refuse, putObject: refuse, probe: refuse, copyObject: refuse, digestObject: refuse, probeCors: refuse, presignPut: refuse,
    presignGet: refuse, head: refuse, healthcheck: refuse, test: refuse,
  };
})();

const deps = () => {
  const db = database.db;
  return {
    changeProposalTransaction: createChangeProposalTransaction(db, { error: vi.fn<(message: string) => void>() }, (connection) =>
      createTenantSecretResolver(createTenantSecretRepository(connection), secretCrypto)),
    changeProposals: createChangeProposalRepository(db),
    changeProposalGroups: createChangeProposalGroupRepository(db),
    changeProposalEvents: createChangeProposalEventRepository(db),
    shopManagementKeys: createShopManagementKeyRepository(db),
    changeProposalTargetLabels: createChangeProposalTargetLabelReader(db),
    changeProposalPeople: createChangeProposalPeopleReader(db),
    changeProposalOwnerNotifier: createChangeProposalOwnerNotifier(db),
    realtimeBus: { publish: () => undefined },
    quarantinedImages: createQuarantinedImageRepository(db),
    keyDownloadFiles: createKeyDownloadFileRepository(db),
    secretResolver: createTenantSecretResolver(createTenantSecretRepository(db), secretCrypto),
    contentHash: createContentHash(),
    storage,
    logger: { error: vi.fn<(message: string) => void>() },
    ids: { nextId: () => `unknown-target-${String(++sequence)}` },
    clock: { nowIso: () => NOW },
  };
};

interface PlantedRow {
  id: string;
  operation: string;
  targetKind: string;
  targetId?: string | null;
  createdAt?: string;
  groupId?: string;
  groupPosition?: number;
}

const plant = async (row: PlantedRow): Promise<string> => {
  const createdAt = row.createdAt ?? '2026-02-28T10:00:00.000Z';
  await database.db.insert(changeProposals).values({
    id: row.id, tenantId: TENANT, groupId: row.groupId ?? null, groupPosition: row.groupPosition ?? null, operation: row.operation,
    input: { id: 'mug', title: 'From a later release' }, effect: { title: { before: 'Mug', after: 'From a later release' } },
    targetKind: 'product', targetId: row.targetId === undefined ? 'mug' : row.targetId, status: 'pending', proposedByKeyId: KEY_ID,
    proposedByKeyName: 'Catalogue agent', proposedByIssuerUserId: ISSUER, createdAt, expiresAt: changeProposalExpiresAt(createdAt),
    decidedByUserId: null, decidedAt: null,
  });
  await database.db.execute(sql`update ${changeProposals} set target_kind = ${row.targetKind} where ${changeProposals.id} = ${row.id}`);
  await database.db.insert(changeProposalEvents).values({
    id: `${row.id}-proposed`, tenantId: TENANT, proposalId: row.id, sequence: 1, kind: 'proposed', actorUserId: null, apiKeyId: KEY_ID, at: createdAt,
  });
  return row.id;
};

const submitTitle = async (title: string): Promise<string> => {
  const submitted = await submitChangeProposal(keyCtx, { operation: 'product.update', input: { id: 'mug', title } }, deps());
  if (!submitted.ok) throw new Error(submitted.error.message);
  return submitted.value.id;
};

const productTitle = async () =>
  (await database.db.select({ title: products.title }).from(products).where(and(eq(products.tenantId, TENANT), eq(products.id, 'mug'))))[0]?.title;

const productVersions = async () =>
  (await database.db.select({ id: entityVersions.id }).from(entityVersions).where(eq(entityVersions.tenantId, TENANT))).length;

const staleNote = async (id: string) =>
  (await createChangeProposalEventRepository(database.db).listByProposal(TENANT, id)).find((event) => event.kind === 'stale')?.note ?? null;

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const LATER_OPERATION_NOTE = 'This release does not know the operation "course.update", so the proposal cannot be applied; nothing was changed';

beforeAll(async () => {
  database = await createTestDatabase('together_change_proposal_unknown_target', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.execute(sql`alter table change_proposals drop constraint change_proposals_target_kind_check`);
  await database.db.execute(sql`alter table change_proposals add constraint change_proposals_target_kind_check check (char_length(target_kind) between 1 and 64)`);
  await database.db.insert(tenants).values({ id: TENANT, slug: 'acme', name: 'Acme', createdAt: NOW });
  await database.db.insert(user).values([
    { id: ISSUER, email: 'issuer@example.test', name: 'Issuer', emailVerified: true },
    { id: OWNER, email: 'owner@example.test', name: 'Owner', emailVerified: true },
  ]);
  await database.db.insert(tenantAdmins).values([
    { id: 'grant-issuer', tenantId: TENANT, userId: ISSUER, role: 'owner' },
    { id: 'grant-owner', tenantId: TENANT, userId: OWNER, role: 'owner' },
  ]);
});

afterAll(async () => { await database?.close(); });

beforeEach(async () => {
  for (const table of [changeProposalEvents, changeProposals, changeProposalGroups, shopManagementKeyEvents, shopManagementKeys, entityVersions, products]) {
    await database.db.delete(table);
  }
  await createShopManagementKeyRepository(database.db).create(TENANT, key, {
    id: `key-event-${String(++sequence)}`, tenantId: TENANT, apiKeyId: KEY_ID, kind: 'created', actorUserId: ISSUER,
    method: null, route: null, resourceId: null, at: key.createdAt,
  });
  await database.db.insert(products).values({
    id: 'mug', tenantId: TENANT, slug: 'mug', title: 'Mug', type: 'physical', published: false, everPublished: false,
    description: '', priceCents: 0, currency: 'EUR', createdAt: NOW,
  });
});

describe('a proposal whose target kind this release does not know', () => {
  it('stays listed, counted and readable for the owner and its key', async () => {
    const id = await plant({ id: 'later-course', operation: 'course.update', targetKind: 'course', targetId: 'course-1' });

    const page = changeProposalOwnerPageSchema.parse(unwrap(await listChangeProposals(ownerSession, {}, deps())));
    expect(page.proposals.map((proposal) => [proposal.id, proposal.target, proposal.targetLabel])).toEqual([[id, { kind: 'course', id: 'course-1' }, null]]);
    expect(changeProposalOwnerDetailSchema.parse(unwrap(await getChangeProposal(ownerSession, { id }, deps()))).target.kind).toBe('course');
    expect(await getChangeProposalSummary(ownerSession, deps())).toEqual({ ok: true, value: { pending: 1, pendingGroups: 0, hasProposals: true } });
    expect(changeProposalKeyReceiptPageSchema.parse(unwrap(await listOwnChangeProposals(keyCtx, {}, deps()))).proposals.map((receipt) => receipt.target))
      .toEqual([{ kind: 'course', id: 'course-1' }]);
    expect(changeProposalKeyReceiptSchema.parse(unwrap(await getOwnChangeProposal(keyCtx, { id }, deps()))).target.kind).toBe('course');
  });

  it('cannot be approved: the approval ends stale with the unknown-operation note and writes nothing to any target', async () => {
    const id = await plant({ id: 'later-course', operation: 'course.update', targetKind: 'course', targetId: 'course-1' });

    const approved = changeProposalOwnerViewSchema.parse(unwrap(await approveChangeProposal(ownerSession, { id }, deps())));

    expect(approved).toMatchObject({ status: 'stale', operation: 'course.update', target: { kind: 'course', id: 'course-1' }, appliedResourceId: null });
    expect(await staleNote(id)).toBe(LATER_OPERATION_NOTE);
    expect(await productTitle()).toBe('Mug');
    expect(await productVersions()).toBe(0);
  });

  it('marks a known operation stored with another target kind stale with its note, and changes nothing', async () => {
    const unknownKind = await plant({ id: 'misfiled-course', operation: 'product.update', targetKind: 'course' });
    const otherKind = await plant({ id: 'misfiled-price', operation: 'product.update', targetKind: 'price', createdAt: '2026-02-28T11:00:00.000Z' });

    expect(unwrap(await approveChangeProposal(ownerSession, { id: unknownKind }, deps()))).toMatchObject({ status: 'stale' });
    expect(unwrap(await approveChangeProposal(ownerSession, { id: otherKind }, deps()))).toMatchObject({ status: 'stale' });

    expect(await staleNote(unknownKind)).toBe('This release applies the operation "product.update" only to a product target, not to a "course" target, so the proposal cannot be applied; nothing was changed');
    expect(await staleNote(otherKind)).toBe('This release applies the operation "product.update" only to a product target, not to a "price" target, so the proposal cannot be applied; nothing was changed');
    expect(await productTitle()).toBe('Mug');
    expect(await productVersions()).toBe(0);
  });

  it('is rejected by the owner and withdrawn by its key', async () => {
    const rejected = await plant({ id: 'later-rejected', operation: 'course.update', targetKind: 'course', targetId: 'course-1' });
    const withdrawn = await plant({ id: 'later-withdrawn', operation: 'course.update', targetKind: 'course', targetId: 'course-2', createdAt: '2026-02-28T11:00:00.000Z' });

    expect(changeProposalOwnerViewSchema.parse(unwrap(await rejectChangeProposal(ownerSession, { id: rejected, note: 'Later' }, deps()))))
      .toMatchObject({ status: 'rejected', decisionNote: 'Later', target: { kind: 'course' } });
    expect(unwrap(await withdrawOwnChangeProposal(keyCtx, { id: withdrawn }, deps()))).toMatchObject({ status: 'withdrawn', target: { kind: 'course', id: 'course-2' } });
    expect(await getChangeProposalSummary(ownerSession, deps())).toEqual({ ok: true, value: { pending: 0, pendingGroups: 0, hasProposals: true } });
  });

  it('keeps its place on a page of ordinary proposals, and an ordinary proposal beside it is approved normally', async () => {
    const ordinary = await submitTitle('Big mug');
    const later = await plant({ id: 'later-course', operation: 'course.update', targetKind: 'course', targetId: 'course-1', createdAt: '2026-03-01T09:00:00.000Z' });

    const first = unwrap(await listChangeProposals(ownerSession, { limit: 1 }, deps()));
    expect(first).toMatchObject({ hasMore: true, proposals: [{ id: ordinary }] });
    const second = unwrap(await listChangeProposals(ownerSession, { limit: 1, cursor: first.nextCursor ?? '' }, deps()));
    expect(second).toMatchObject({ hasMore: false, proposals: [{ id: later }] });
    expect(await getChangeProposalSummary(ownerSession, deps())).toEqual({ ok: true, value: { pending: 2, pendingGroups: 0, hasProposals: true } });

    expect(unwrap(await approveChangeProposal(ownerSession, { id: ordinary }, deps()))).toMatchObject({ status: 'applied', appliedResourceId: 'mug' });
    expect(await productTitle()).toBe('Big mug');
    expect(unwrap(await getChangeProposal(ownerSession, { id: later }, deps()))).toMatchObject({ status: 'pending' });
  });

  it('shares one owner page with an ordinary proposal', async () => {
    const ordinary = await submitTitle('Big mug');
    const later = await plant({ id: 'later-course', operation: 'course.update', targetKind: 'course', targetId: 'course-1', createdAt: '2026-03-01T09:00:00.000Z' });

    const page = changeProposalOwnerPageSchema.parse(unwrap(await listChangeProposals(ownerSession, { limit: 10 }, deps())));

    expect(page.hasMore).toBe(false);
    expect(page.proposals.map((proposal) => [proposal.id, proposal.operation, proposal.target])).toEqual([
      [ordinary, 'product.update', { kind: 'product', id: 'mug' }],
      [later, 'course.update', { kind: 'course', id: 'course-1' }],
    ]);
  });

  it('reads a target kind longer than 64 code units that the database counts as fewer characters', async () => {
    const kind = '\u{1D49E}'.repeat(33);
    expect(kind.length).toBe(66);
    const rejected = await plant({ id: 'wide-rejected', operation: 'course.update', targetKind: kind, targetId: 'course-1' });
    const withdrawn = await plant({ id: 'wide-withdrawn', operation: 'course.update', targetKind: kind, targetId: 'course-2', createdAt: '2026-02-28T11:00:00.000Z' });

    const page = changeProposalOwnerPageSchema.parse(unwrap(await listChangeProposals(ownerSession, {}, deps())));
    expect(page.proposals.map((proposal) => proposal.target.kind)).toEqual([kind, kind]);
    expect(changeProposalOwnerDetailSchema.parse(unwrap(await getChangeProposal(ownerSession, { id: rejected }, deps()))).target.kind).toBe(kind);
    expect(changeProposalKeyReceiptSchema.parse(unwrap(await getOwnChangeProposal(keyCtx, { id: rejected }, deps()))).target.kind).toBe(kind);
    expect(unwrap(await rejectChangeProposal(ownerSession, { id: rejected }, deps()))).toMatchObject({ status: 'rejected', target: { kind } });
    expect(unwrap(await withdrawOwnChangeProposal(keyCtx, { id: withdrawn }, deps()))).toMatchObject({ status: 'withdrawn', target: { kind } });
  });
});

describe('a known operation stored with a target kind longer than its stale note can hold', () => {
  const longKind = 'later-kind-'.repeat(40);
  const longKindNote = `This release applies the operation "product.update" only to a product target, not to a "${longKind.slice(0, 64)}..." target, so the proposal cannot be applied; nothing was changed`;

  beforeAll(async () => {
    await database.db.execute(sql`alter table change_proposals drop constraint change_proposals_target_kind_check`);
    await database.db.execute(sql`alter table change_proposals add constraint change_proposals_target_kind_check check (char_length(target_kind) between 1 and 1000)`);
  });

  afterAll(async () => {
    await database.db.delete(changeProposalEvents);
    await database.db.delete(changeProposals);
    await database.db.execute(sql`alter table change_proposals drop constraint change_proposals_target_kind_check`);
    await database.db.execute(sql`alter table change_proposals add constraint change_proposals_target_kind_check check (char_length(target_kind) between 1 and 64)`);
  });

  it('ends stale with a note that holds the start of the kind, and the proposal keeps the whole kind', async () => {
    const id = await plant({ id: 'misfiled-long', operation: 'product.update', targetKind: longKind });

    const approved = changeProposalOwnerViewSchema.parse(unwrap(await approveChangeProposal(ownerSession, { id }, deps())));

    expect(approved).toMatchObject({ status: 'stale', target: { kind: longKind } });
    expect(await staleNote(id)).toBe(longKindNote);
    expect(await productTitle()).toBe('Mug');
    expect(await productVersions()).toBe(0);
  });

  it('ends a group stale with every decision recorded when such an item sits beside an applicable one', async () => {
    await database.db.insert(changeProposalGroups).values({ id: 'group-long', tenantId: TENANT, title: 'Long group', proposedByKeyId: KEY_ID, createdAt: '2026-02-28T10:00:00.000Z' });
    const known = await plant({ id: 'group-long-known', operation: 'product.update', targetKind: 'product', groupId: 'group-long', groupPosition: 1 });
    const misfiled = await plant({ id: 'group-long-misfiled', operation: 'product.update', targetKind: longKind, groupId: 'group-long', groupPosition: 2 });

    const approved = changeProposalGroupOwnerViewSchema.parse(unwrap(await approveChangeProposalGroup(ownerSession, { id: 'group-long', itemIds: [known, misfiled] }, deps())));

    expect(approved.status).toBe('stale');
    expect(approved.items.map((item) => [item.id, item.status, item.events.at(-1)?.note])).toEqual([
      [known, 'stale', `Not applied: item 2 (${misfiled}) of this group could not be applied, so nothing in the group was changed`],
      [misfiled, 'stale', longKindNote],
    ]);
    expect(approved.items[1]?.target.kind).toBe(longKind);
    expect(await productTitle()).toBe('Mug');
    expect(await productVersions()).toBe(0);
  });
});

describe('the writers of this release', () => {
  const draft = (id: string, operation: string, kind: string, overrides: { groupId?: string; groupPosition?: number } = {}) => ({
    id, tenantId: TENANT, groupId: overrides.groupId ?? null, groupPosition: overrides.groupPosition ?? null, operation,
    input: { id: 'mug', title: 'Never stored' }, effect: { title: { before: 'Mug', after: 'Never stored' } }, target: { kind, id: 'mug' },
    status: 'pending' as const, proposedByKeyId: KEY_ID, proposedByKeyName: 'Catalogue agent', proposedByIssuerUserId: ISSUER,
    createdAt: NOW, expiresAt: changeProposalExpiresAt(NOW), decidedByUserId: null, decidedAt: null, decisionNote: null,
    appliedResourceId: null, failureCode: null, failureMessage: null,
  });

  const refused: Array<[string, string, string]> = [
    ['an operation this release does not know', 'course.update', 'product'],
    ['a target kind this release does not know', 'product.update', 'course'],
    ['a known target kind other than the one the operation changes', 'product.update', 'price'],
  ];

  it.each(refused)('refuse a single proposal of %s, which the database would store', async (_label, operation, kind) => {
    const event = { id: 'refused-event', actorUserId: null, apiKeyId: KEY_ID, note: null, at: NOW };
    await expect(createChangeProposalRepository(database.db).create(TENANT, draft('refused-single', operation, kind), event, NOW)).rejects.toThrow();
    expect(await database.db.select().from(changeProposals)).toEqual([]);
  });

  it.each(refused)('refuse a group item of %s, which the database would store', async (_label, operation, kind) => {
    await database.db.insert(changeProposalGroups).values({ id: 'group-writer', tenantId: TENANT, title: 'Writer group', proposedByKeyId: KEY_ID, createdAt: NOW });
    const event = { id: 'refused-item-event', actorUserId: null, apiKeyId: KEY_ID, note: null, at: NOW };
    const item = draft('refused-item', operation, kind, { groupId: 'group-writer', groupPosition: 1 });
    await expect(createChangeProposalGroupRepository(database.db).addItem(TENANT, item, event, { nowIso: () => NOW })).rejects.toThrow();
    expect(await database.db.select().from(changeProposals)).toEqual([]);
  });
});

describe('a group that holds an item of a target kind this release does not know', () => {
  const plantGroup = async (): Promise<{ groupId: string; known: string; later: string }> => {
    await database.db.insert(changeProposalGroups).values({ id: 'group-later', tenantId: TENANT, title: 'Later group', proposedByKeyId: KEY_ID, createdAt: '2026-02-28T10:00:00.000Z' });
    const known = await plant({ id: 'group-known', operation: 'product.update', targetKind: 'product', groupId: 'group-later', groupPosition: 1 });
    const later = await plant({ id: 'group-course', operation: 'course.update', targetKind: 'course', targetId: 'course-1', groupId: 'group-later', groupPosition: 2 });
    return { groupId: 'group-later', known, later };
  };

  it('shows the group to the owner and its key, and its approval applies none of the items', async () => {
    const { groupId, known, later } = await plantGroup();
    expect(changeProposalGroupOwnerViewSchema.parse(unwrap(await getChangeProposalGroup(ownerSession, { id: groupId }, deps()))).items.map((item) => item.target.kind))
      .toEqual(['product', 'course']);
    expect(changeProposalGroupKeyReceiptSchema.parse(unwrap(await getOwnChangeProposalGroup(keyCtx, { id: groupId }, deps()))).items
      .map((item) => [item.id, item.operation, item.target])).toEqual([
      [known, 'product.update', { kind: 'product', id: 'mug' }],
      [later, 'course.update', { kind: 'course', id: 'course-1' }],
    ]);
    expect(unwrap(await listChangeProposals(ownerSession, { groupId }, deps())).proposals.map((proposal) => proposal.id)).toEqual([known, later]);
    expect(await getChangeProposalSummary(ownerSession, deps())).toEqual({ ok: true, value: { pending: 2, pendingGroups: 1, hasProposals: true } });

    const approved = changeProposalGroupOwnerViewSchema.parse(unwrap(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: [known, later] }, deps())));

    expect(approved.status).toBe('stale');
    expect(approved.items.map((item) => [item.id, item.status, item.events.at(-1)?.note])).toEqual([
      [known, 'stale', `Not applied: item 2 (${later}) of this group could not be applied, so nothing in the group was changed`],
      [later, 'stale', LATER_OPERATION_NOTE],
    ]);
    expect(await productTitle()).toBe('Mug');
    expect(await productVersions()).toBe(0);
  });

  it('is rejected as one unit', async () => {
    const { groupId } = await plantGroup();
    expect(unwrap(await rejectChangeProposalGroup(ownerSession, { id: groupId }, deps())).items.map((item) => item.status)).toEqual(['rejected', 'rejected']);
  });
});
