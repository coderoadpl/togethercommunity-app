import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { CHANGE_PROPOSAL_GROUP_LIMITS, changeProposalExpiresAt } from '#core/domain/index.js';

import { createChangeProposalGroupRepository, deleteEmptyGroupsOfKey } from './change-proposal-groups.js';
import { PATIENT_BOUNDS } from './lock-wait-test-helpers.js';
import { changeProposalGroups, changeProposals, tenants } from './schema.js';
import { createShopManagementKeyRepository } from './shop-management-keys.js';
import { createTestDatabase } from './test-database-name.js';

const own = 'workspace';
const other = 'other';
const createdAt = '2026-01-01T00:00:00.000Z';
const now = '2026-01-01T12:00:00.000Z';
const keyId = 'shared-key';

const statements: { query: string; parameters: unknown[] }[] = [];
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;
const nextId = (prefix: string): string => `${prefix}-${String(++sequence)}`;

const repository = () => createChangeProposalGroupRepository(database.db, PATIENT_BOUNDS);

const newGroup = (tenantId: string) => ({ id: nextId('group'), tenantId, title: 'Spring launch', proposedByKeyId: keyId, createdAt });

const storeGroup = async (tenantId: string): Promise<string> => {
  const group = newGroup(tenantId);
  await database.db.insert(changeProposalGroups).values(group);
  return group.id;
};

const storeItem = async (tenantId: string, groupId: string): Promise<string> => {
  const id = nextId('proposal');
  await database.db.insert(changeProposals).values({
    id, tenantId, groupId, groupPosition: 1, operation: 'product.update', input: { id: 'product-1' }, effect: {}, targetKind: 'product', targetId: 'product-1',
    status: 'pending', proposedByKeyId: keyId, proposedByKeyName: 'Catalogue agent', proposedByIssuerUserId: 'user-issuer', createdAt,
    expiresAt: changeProposalExpiresAt(createdAt),
  });
  return id;
};

const statementsWith = (...fragments: string[]) => statements.filter(({ query }) => fragments.every((fragment) => query.includes(fragment)));

const sameWorkspace = '"change_proposals"."tenant_id" = "change_proposal_groups"."tenant_id"';

const occurrences = (text: string, fragment: string): number => text.split(fragment).length - 1;

beforeAll(async () => {
  database = await createTestDatabase(
    'together_change_proposal_groups_scope',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together',
    undefined,
    { logQuery: (query, parameters) => { statements.push({ query, parameters }); } },
  );
  await database.db.insert(tenants).values([own, other].map((id) => ({ id, slug: id, name: id, createdAt })));
  await createShopManagementKeyRepository(database.db).create(own, {
    id: keyId, tenantId: own, name: 'Catalogue agent', keyHash: 'hash-shared-key', scopes: ['shop:catalog:read', 'shop:catalog:write'], mode: 'propose',
    issuedByUserId: 'user-issuer', createdAt, expiresAt: '2026-01-20T00:00:00.000Z', revokedAt: null,
  }, {
    id: 'key-event', tenantId: own, apiKeyId: keyId, kind: 'created', actorUserId: 'user-issuer', method: null, route: null, resourceId: null, at: createdAt,
  });
}, 60_000);

afterAll(async () => { await database?.close(); });

beforeEach(async () => {
  await database.db.delete(changeProposals);
  await database.db.delete(changeProposalGroups);
  statements.length = 0;
});

describe('change proposal groups of two workspaces that share a key id', () => {
  it('locks no group of another workspace', async () => {
    const foreignId = await storeGroup(other);

    expect(await repository().lock(own, foreignId)).toBeNull();
    expect(await repository().lock(other, foreignId)).toMatchObject({ group: { id: foreignId } });
  });

  it('counts only the open groups of the calling workspace against the cap of the key', async () => {
    await database.db.insert(changeProposalGroups).values(Array.from({ length: CHANGE_PROPOSAL_GROUP_LIMITS.openGroupsPerKey }, () => newGroup(other)));

    expect(await repository().create(own, newGroup(own), now)).toMatchObject({ kind: 'created' });
  });

  it('lists only the groups of the calling workspace', async () => {
    const foreignId = await storeGroup(other);
    const ownId = await storeGroup(own);

    expect((await repository().listByIds(own, [foreignId, ownId])).map((group) => group.id)).toEqual([ownId]);
  });

  it('locks and deletes only the empty groups of the calling workspace', async () => {
    const foreignId = await storeGroup(other);
    const ownId = await storeGroup(own);

    const unlocked = await database.db.transaction(async (tx) => {
      await deleteEmptyGroupsOfKey(tx, own, keyId);
      return database.db.select({ id: changeProposalGroups.id }).from(changeProposalGroups)
        .where(inArray(changeProposalGroups.id, [foreignId, ownId])).for('update', { skipLocked: true });
    });

    expect(unlocked).toEqual([{ id: foreignId }]);
    expect(await database.db.select({ id: changeProposalGroups.id }).from(changeProposalGroups)).toEqual([{ id: foreignId }]);
  });

  it('names the calling workspace when it reads and locks the items of a group', async () => {
    const groupId = await storeGroup(own);
    const itemId = await storeItem(own, groupId);

    expect((await repository().lock(own, groupId))?.items.map((item) => item.id)).toEqual([itemId]);

    expect(statementsWith('from "change_proposals"', 'for update').map(({ parameters }) => parameters)).toEqual([[own, groupId]]);
    expect(statementsWith('from "change_proposals"', 'order by "change_proposals"."group_position"').map(({ parameters }) => parameters)).toEqual([[own, groupId]]);
  });

  it('names the calling workspace when it deletes groups it has already locked', async () => {
    const emptyId = await storeGroup(own);
    expect(await repository().deleteEmpty(own, keyId, emptyId)).toEqual({ kind: 'written', value: true });
    const leftoverId = await storeGroup(own);
    await deleteEmptyGroupsOfKey(database.db, own, keyId);

    expect(statementsWith('delete from "change_proposal_groups"').map(({ parameters }) => parameters)).toEqual([[own, emptyId, keyId], [own, leftoverId]]);
  });

  it('matches the items of a group within the workspace of that group', async () => {
    await repository().create(own, newGroup(own), now);
    await deleteEmptyGroupsOfKey(database.db, own, keyId);

    expect(statementsWith('select count(*) from "change_proposal_groups"').map(({ query }) => occurrences(query, sameWorkspace))).toEqual([2]);
    expect(statementsWith('select "id" from "change_proposal_groups"', 'not exists').map(({ query }) => occurrences(query, sameWorkspace))).toEqual([1]);
  });
});
