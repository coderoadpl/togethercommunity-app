import { and, asc, eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createContentHash } from '#adapters/crypto/content-hash.js';
import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createTenantSecretResolver } from '#adapters/crypto/tenant-secret-resolver.js';
import {
  appError,
  CHANGE_PROPOSAL_GROUP_LIMITS,
  changeProposalExpiresAt,
  changeProposalReference,
  err,
  ok,
  type AppError,
  type ChangeProposalEffect,
  type ChangeProposalInput,
  type ChangeProposalOperation,
  type Identity,
  type Result,
  type ShopManagementKey,
  type ShopManagementKeyEvent,
} from '#core/domain/index.js';
import {
  approveChangeProposalGroup,
  createChangeProposalGroup,
  getChangeProposalGroup,
  getOwnChangeProposalGroup,
  rejectChangeProposalGroup,
  shopManagementKeyCapabilities,
  submitChangeProposal,
  submitGroupedChangeProposal,
  withdrawOwnChangeProposalGroup,
  type ChangeProposalTransaction,
  type ChangeProposalTransactionScope,
  type Ctx,
  type StorageProvider,
} from '#core/server/index.js';

import type { ChangeProposalBoundOptions } from './change-proposal-bounds.js';
import { createChangeProposalGroupRepository } from './change-proposal-groups.js';
import { createQuarantinedImageRepository } from './change-proposal-images.js';
import { createChangeProposalOwnerNotifier, createChangeProposalPeopleReader } from './change-proposal-people.js';
import { createChangeProposalTransaction } from './change-proposal-transaction.js';
import { createChangeProposalEventRepository, createChangeProposalRepository, createChangeProposalTargetLabelReader } from './change-proposals.js';
import { closeDb, createDb, type Db } from './client.js';
import { createKeyDownloadFileRepository } from './key-download-files.js';
import { createTenantSecretRepository } from './repositories.js';
import {
  changeProposalEvents,
  changeProposalGroups,
  changeProposals,
  courses,
  emailOutbox,
  entityVersions,
  productDownloadAssets,
  productPrices,
  products,
  productStock,
  salesLinkEvents,
  salesLinks,
  shopManagementKeyEvents,
  shopManagementKeys,
  stockEvents,
  tenants,
} from './schema.js';
import { createShopManagementKeyRepository } from './shop-management-keys.js';
import { createTestDatabase } from './test-database-name.js';

const TENANT = 't-change-proposal-groups';
const NEIGHBOUR = 't-change-proposal-groups-neighbour';
const NOW = '2026-03-01T10:00:00.000Z';
const OWNER = 'user-owner';
const ISSUER = 'user-issuer';
const KEY_ID = 'key-propose';
const OTHER_KEY_ID = 'key-other';
const NEIGHBOUR_KEY_ID = 'key-neighbour';
const SCOPES: ShopManagementKey['scopes'] = ['shop:catalog:read', 'shop:catalog:write', 'shop:settings:read', 'shop:settings:write', 'shop:integrations:write'];

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;
let now = NOW;

const identity = (userId: string, tenantId = TENANT): Identity => ({
  userId, email: `${userId}@example.test`, name: userId, emailVerified: true, tenantAccess: 'staff',
  tenantId, tenantSlug: tenantId, tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
});

const shopKey = (id: string, tenantId = TENANT): ShopManagementKey => ({
  id, tenantId, name: `Agent ${id}`, keyHash: `hash-${id}`, scopes: SCOPES, mode: 'propose', issuedByUserId: ISSUER,
  createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-06-20T00:00:00.000Z', revokedAt: null,
});

const keyCtx = (keyId = KEY_ID, tenantId = TENANT): Ctx => ({
  identity: identity(ISSUER, tenantId),
  capabilities: shopManagementKeyCapabilities({ scopes: SCOPES, mode: 'propose' }),
  machineActor: { kind: 'shop_management_key', apiKeyId: keyId, mode: 'propose' },
});

const ownerSession: Ctx = { identity: identity(OWNER) };

const secretCrypto = createSecretCrypto(Buffer.alloc(32, 9).toString('base64'));

const storageCalls: string[] = [];
const storage: StorageProvider = (() => {
  const refuse = (name: string) => () => {
    storageCalls.push(name);
    throw new Error(`storage.${name} is not expected`);
  };
  return {
    objectUrl: (configuration, objectKey) => new URL(`${configuration.endpoint}/${configuration.bucket}/${objectKey}`),
    delete: async (input) => {
      storageCalls.push(`delete ${input.url}`);
      return ok({ deleted: true });
    },
    list: refuse('list'), getObject: refuse('getObject'), putObject: refuse('putObject'), probe: refuse('probe'), copyObject: refuse('copyObject'), digestObject: refuse('digestObject'), probeCors: refuse('probeCors'),
    presignPut: refuse('presignPut'), presignGet: refuse('presignGet'), head: refuse('head'), healthcheck: refuse('healthcheck'), test: refuse('test'),
  };
})();

const QUICK: ChangeProposalBoundOptions = { lockWaitMs: 100, dryRunStatementMs: 2_000, approvalStatementMs: 2_000 };

const deps = (db: Db = database.db, bounds: ChangeProposalBoundOptions = {}) => {
  const logger = { error: vi.fn<(message: string) => void>() };
  return {
    changeProposalTransaction: createChangeProposalTransaction(db, logger, (connection) =>
      createTenantSecretResolver(createTenantSecretRepository(connection), secretCrypto), bounds),
    changeProposals: createChangeProposalRepository(db, bounds),
    changeProposalGroups: createChangeProposalGroupRepository(db, bounds),
    changeProposalEvents: createChangeProposalEventRepository(db),
    shopManagementKeys: createShopManagementKeyRepository(db),
    changeProposalTargetLabels: createChangeProposalTargetLabelReader(db),
    changeProposalPeople: createChangeProposalPeopleReader(db),
    changeProposalOwnerNotifier: createChangeProposalOwnerNotifier(db, bounds),
    realtimeBus: { publish: () => undefined },
    quarantinedImages: createQuarantinedImageRepository(db, bounds),
    keyDownloadFiles: createKeyDownloadFileRepository(db, bounds),
    secretResolver: createTenantSecretResolver(createTenantSecretRepository(db), secretCrypto),
    contentHash: createContentHash(),
    storage,
    logger,
    ids: { nextId: () => `group-${String(++sequence)}` },
    clock: { nowIso: () => now },
  };
};

const unwrap = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
};

const newGroup = async (ctx = keyCtx(), title = 'Spring launch'): Promise<string> =>
  unwrap(await createChangeProposalGroup(ctx, { title }, deps())).id;

const join = (groupId: string, operation: ChangeProposalOperation, input: unknown, ctx = keyCtx(), db: Db = database.db) =>
  submitGroupedChangeProposal(ctx, { groupId, operation, input }, deps(db));

const add = async (groupId: string, operation: ChangeProposalOperation, input: unknown): Promise<string> => {
  const receipt = unwrap(await join(groupId, operation, input));
  const last = receipt.items.at(-1);
  if (last === undefined) throw new Error('The group has no items');
  return last.id;
};

const itemsOf = async (groupId: string) =>
  database.db.select().from(changeProposals).where(eq(changeProposals.groupId, groupId)).orderBy(asc(changeProposals.groupPosition));

const statusesOf = async (groupId: string) => (await itemsOf(groupId)).map((item) => item.status);

const itemIdsOf = async (groupId: string) => (await itemsOf(groupId)).map((item) => item.id);

const approve = async (groupId: string, db: Db = database.db) =>
  approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: await itemIdsOf(groupId) }, deps(db));

const eventsOf = async (id: string) =>
  (await createChangeProposalEventRepository(database.db).listByProposal(TENANT, id)).map(({ sequence: position, kind, note }) => ({ position, kind, note }));

const liveTables = async () => ({
  products: await database.db.select().from(products).where(eq(products.tenantId, TENANT)).orderBy(asc(products.id)),
  prices: await database.db.select().from(productPrices).where(eq(productPrices.tenantId, TENANT)).orderBy(asc(productPrices.id)),
  stock: await database.db.select().from(productStock).where(eq(productStock.tenantId, TENANT)).orderBy(asc(productStock.productId)),
  stockEvents: await database.db.select().from(stockEvents).where(eq(stockEvents.tenantId, TENANT)),
  downloads: await database.db.select().from(productDownloadAssets).where(eq(productDownloadAssets.tenantId, TENANT)),
  versions: await database.db.select().from(entityVersions),
  outbox: await database.db.select().from(emailOutbox),
  tenant: await database.db.select().from(tenants).where(eq(tenants.id, TENANT)),
  salesLinks: await database.db.select().from(salesLinks).where(eq(salesLinks.tenantId, TENANT)).orderBy(asc(salesLinks.id)),
  salesLinkEvents: await database.db.select().from(salesLinkEvents).where(eq(salesLinkEvents.tenantId, TENANT)),
});

const proposalTables = async () => ({
  groups: await database.db.select().from(changeProposalGroups).orderBy(asc(changeProposalGroups.id)),
  proposals: await database.db.select().from(changeProposals).orderBy(asc(changeProposals.id)),
  events: await database.db.select().from(changeProposalEvents).orderBy(asc(changeProposalEvents.id)),
});

const connectedClient = async (): Promise<pg.Client> => {
  const client = new pg.Client({ connectionString: database.url });
  await client.connect();
  return client;
};

const untilLockWaiters = async (observer: pg.Client, count: number): Promise<void> => {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const waiting = await observer.query<{ count: number }>(
      "select count(*)::int as count from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
    );
    if ((waiting.rows[0]?.count ?? 0) >= count) return;
    if (Date.now() > deadline) throw new Error(`Fewer than ${String(count)} sessions started waiting on a lock`);
  }
};

const createKey = async (key: ShopManagementKey) => {
  await createShopManagementKeyRepository(database.db).create(key.tenantId, key, {
    id: `key-event-${String(++sequence)}`, tenantId: key.tenantId, apiKeyId: key.id, kind: 'created', actorUserId: ISSUER,
    method: null, route: null, resourceId: null, at: key.createdAt,
  });
};

const revokeKey = (at = now) => createShopManagementKeyRepository(database.db).revoke(TENANT, KEY_ID, at, {
  id: `key-event-${String(++sequence)}`, tenantId: TENANT, apiKeyId: KEY_ID, kind: 'revoked', actorUserId: OWNER,
  method: null, route: null, resourceId: null, at,
} satisfies ShopManagementKeyEvent, { at, actorUserId: OWNER, nextEventId: () => `withdrawal-${String(++sequence)}` });

const insertProduct = async (id: string, values: { type?: 'physical' | 'digital_download'; published?: boolean } = {}) => {
  await database.db.insert(products).values({
    id, tenantId: TENANT, slug: id, title: `Title of ${id}`, type: values.type ?? 'physical', published: values.published ?? false,
    everPublished: values.published ?? false, description: '', priceCents: 0, currency: 'EUR', createdAt: NOW,
  });
};

const TEAPOT = { title: 'Teapot', slug: 'teapot', type: 'physical', priceCents: 0, currency: 'EUR' } as const;

const launchChain = async () => {
  const groupId = await newGroup();
  const snapshots = [await liveTables()];
  const created = await add(groupId, 'product.create', TEAPOT);
  snapshots.push(await liveTables());
  const teapot = changeProposalReference(created);
  await add(groupId, 'price.create', { productId: teapot, kind: 'one_time', amountCents: 2500, currency: 'EUR' });
  snapshots.push(await liveTables());
  await add(groupId, 'stock.enable', { productId: teapot, onHand: 4, lowStockThreshold: 1 });
  snapshots.push(await liveTables());
  await add(groupId, 'product.publish', { id: teapot });
  snapshots.push(await liveTables());
  await add(groupId, 'sales-link.create', { slug: 'teapot-offer', title: 'Teapot', heading: 'Teapot offer', productIds: [teapot, 'live'] });
  snapshots.push(await liveTables());
  return { groupId, snapshots, teapot };
};

beforeAll(async () => {
  database = await createTestDatabase('together_change_proposal_groups', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values([
    { id: TENANT, slug: 'acme', name: 'Acme', createdAt: NOW },
    { id: NEIGHBOUR, slug: 'studio', name: 'Studio', createdAt: NOW },
  ]);
  await createTenantSecretRepository(database.db).upsert(TENANT, {
    id: 'storage-configuration', tenantId: TENANT, key: 's3.configuration', maskedPreview: 'configured', updatedAt: NOW,
    ...secretCrypto.encrypt(JSON.stringify({
      provider: 'aws_s3', endpoint: 'https://storage.example.test', region: 'auto', bucket: 'downloads', accessKeyId: 'a', secretAccessKey: 's',
    })),
  });
});

afterAll(async () => { await database?.close(); });

beforeEach(async () => {
  now = NOW;
  storageCalls.length = 0;
  for (const table of [changeProposalEvents, changeProposals, changeProposalGroups, shopManagementKeyEvents, shopManagementKeys, stockEvents,
    productStock, productDownloadAssets, productPrices, salesLinkEvents, salesLinks, entityVersions, products]) {
    await database.db.delete(table);
  }
  await createKey(shopKey(KEY_ID));
  await createKey(shopKey(OTHER_KEY_ID));
  await createKey(shopKey(NEIGHBOUR_KEY_ID, NEIGHBOUR));
  await insertProduct('mug');
  await insertProduct('live', { published: true });
  await insertProduct('draft', { type: 'digital_download' });
  await database.db.insert(productPrices).values([
    { id: 'price-mug', tenantId: TENANT, productId: 'mug', kind: 'one_time', amountCents: 900, currency: 'EUR', active: true, createdAt: NOW },
    { id: 'price-live', tenantId: TENANT, productId: 'live', kind: 'one_time', amountCents: 1500, currency: 'EUR', active: true, createdAt: NOW },
  ]);
  await database.db.insert(productStock).values({ tenantId: TENANT, productId: 'live', onHand: 12, reserved: 0, lowStockThreshold: 2, updatedAt: NOW });
  await database.db.insert(productDownloadAssets).values({
    id: 'asset-1', tenantId: TENANT, productId: 'draft', lineageId: 'lineage-1', fileName: 'guide.pdf', contentType: 'application/pdf',
    sizeBytes: 10, storageKey: 'downloads/guide.pdf', status: 'ready', createdAt: NOW,
  });
});

describe('a change proposal group over the database', () => {
  it('previews the chain item by item without a trace, then applies it as one unit with the effects that were stored', async () => {
    const { groupId, snapshots } = await launchChain();

    for (const snapshot of snapshots) expect(snapshot).toEqual(snapshots[0]);
    expect(storageCalls).toEqual([]);
    const stored = await itemsOf(groupId);
    expect(stored.map((item) => item.groupPosition)).toEqual([1, 2, 3, 4, 5]);
    expect(stored[3]?.effect).toEqual({ published: { before: false, after: true } });

    const approved = unwrap(await approve(groupId));

    expect(approved.status).toBe('applied');
    expect(approved.items.map((item) => item.effect)).toEqual(stored.map((item) => item.effect));
    const [teapotRow] = await database.db.select().from(products).where(and(eq(products.tenantId, TENANT), eq(products.slug, 'teapot')));
    if (teapotRow === undefined) throw new Error('The approved product is missing');
    expect(teapotRow).toMatchObject({ published: true, title: 'Teapot' });
    expect(await database.db.select({ amountCents: productPrices.amountCents }).from(productPrices).where(eq(productPrices.productId, teapotRow.id)))
      .toEqual([{ amountCents: 2500 }]);
    expect(await database.db.select({ onHand: productStock.onHand }).from(productStock).where(eq(productStock.productId, teapotRow.id))).toEqual([{ onHand: 4 }]);
    const [link] = await database.db.select().from(salesLinks).where(eq(salesLinks.slug, 'teapot-offer'));
    expect(link?.productIds).toEqual([teapotRow.id, 'live']);
    expect((await itemsOf(groupId)).map((item) => [item.status, item.decidedByUserId])).toEqual(Array.from({ length: 5 }, () => ['applied', OWNER]));
    expect((await itemsOf(groupId))[0]?.appliedResourceId).toBe(teapotRow.id);
    for (const item of stored) expect((await eventsOf(item.id)).map((event) => event.kind)).toEqual(['proposed', 'applied']);
  });

  it('stores nothing and leaves no trace when a later item is refused by its dry run', async () => {
    const groupId = await newGroup();
    const created = await add(groupId, 'product.create', TEAPOT);
    const live = await liveTables();
    const proposals = await proposalTables();

    expect(await join(groupId, 'product.publish', { id: changeProposalReference(created) }))
      .toMatchObject({ ok: false, error: { code: 'validation', message: 'Physical products require an active one-time price' } });
    expect(await join(groupId, 'price.create', { productId: changeProposalReference('group-unknown'), kind: 'one_time', amountCents: 1, currency: 'EUR' }))
      .toMatchObject({ ok: false, error: { code: 'validation' } });

    expect(await liveTables()).toEqual(live);
    expect(await proposalTables()).toEqual(proposals);
  });

  it('answers 409 when an earlier item no longer applies, and stores nothing', async () => {
    const groupId = await newGroup();
    await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' });
    await database.db.update(products).set({ title: 'Owner title' }).where(eq(products.id, 'mug'));
    const proposals = await proposalTables();

    expect(await join(groupId, 'stock.adjust', { productId: 'live', delta: 1, reason: 'Count' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await proposalTables()).toEqual(proposals);
  });

  it('rolls back every item when the third one is stale and records the notes as designed', async () => {
    const groupId = await newGroup();
    const created = await add(groupId, 'product.create', TEAPOT);
    await add(groupId, 'price.create', { productId: changeProposalReference(created), kind: 'one_time', amountCents: 2500, currency: 'EUR' });
    const offending = await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' });
    await add(groupId, 'product.publish', { id: changeProposalReference(created) });
    await database.db.update(products).set({ title: 'Owner title' }).where(eq(products.id, 'mug'));
    const live = await liveTables();

    const decided = unwrap(await approve(groupId));

    expect(decided.status).toBe('stale');
    expect(await liveTables()).toEqual(live);
    expect(await statusesOf(groupId)).toEqual(['stale', 'stale', 'stale', 'stale']);
    const note = `Not applied: item 3 (${offending}) of this group could not be applied, so nothing in the group was changed`;
    for (const item of await itemsOf(groupId)) {
      expect(await eventsOf(item.id)).toEqual([
        { position: 1, kind: 'proposed', note: null },
        { position: 2, kind: 'stale', note: item.id === offending ? null : note },
      ]);
    }
    expect(await approve(groupId)).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'stale' } } });
  });

  it('rolls back every item when the third one fails and records its failure', async () => {
    const groupId = await newGroup();
    const created = await add(groupId, 'product.create', TEAPOT);
    await add(groupId, 'price.create', { productId: changeProposalReference(created), kind: 'one_time', amountCents: 2500, currency: 'EUR' });
    const offending = await add(groupId, 'stock.adjust', { productId: 'live', delta: -10, reason: 'Count' });
    await add(groupId, 'product.publish', { id: changeProposalReference(created) });
    await database.db.update(productStock).set({ onHand: 5 }).where(eq(productStock.productId, 'live'));
    const live = await liveTables();

    expect(unwrap(await approve(groupId)).status).toBe('failed');

    expect(await liveTables()).toEqual(live);
    const rows = await itemsOf(groupId);
    expect(rows.map((item) => item.status)).toEqual(['stale', 'stale', 'failed', 'stale']);
    expect(rows.find((item) => item.id === offending)).toMatchObject({ failureCode: 'validation', appliedResourceId: null });
    expect(rows.every((item) => item.appliedResourceId === null)).toBe(true);
  });

  it('rolls back every written item and keeps the group open when the last item answers a transient error', async () => {
    const { groupId } = await launchChain();
    const live = await liveTables();
    const proposals = await proposalTables();
    const real = deps();
    const transient = appError('unavailable', 'The database is busy');
    const savingThenFailing = (scope: ChangeProposalTransactionScope): ChangeProposalTransactionScope => ({
      ...scope,
      repositories: {
        ...scope.repositories,
        salesLinks: {
          ...scope.repositories.salesLinks,
          save: async (tenantId, link, expectedRevision) => {
            const saved = await scope.repositories.salesLinks.save(tenantId, link, expectedRevision);
            return saved.ok ? err(transient) : saved;
          },
        },
      },
      savepoint: (operation) => scope.savepoint((nested) => operation(savingThenFailing(nested))),
    });
    const failing: ChangeProposalTransaction = {
      ...real.changeProposalTransaction,
      run: (tenantId, operation) => real.changeProposalTransaction.run(tenantId, (scope) => operation(savingThenFailing(scope))),
    };

    expect(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: await itemIdsOf(groupId) }, { ...real, changeProposalTransaction: failing }))
      .toEqual({ ok: false, error: transient });

    expect(await liveTables()).toEqual(live);
    expect(await proposalTables()).toEqual(proposals);
    expect(unwrap(await approve(groupId)).status).toBe('applied');
  });

  it('runs a draft deletion of the group after the commit only', async () => {
    const groupId = await newGroup();
    await add(groupId, 'product.delete-draft', { productId: 'draft' });
    await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' });
    expect(storageCalls).toEqual([]);

    expect(unwrap(await approve(groupId)).status).toBe('applied');
    expect(storageCalls).toEqual(['delete https://storage.example.test/downloads/downloads/guide.pdf']);
  });

  it('applies once under two concurrent group approvals on two connections', async () => {
    const { groupId } = await launchChain();
    const itemIds = await itemIdsOf(groupId);
    const first = createDb('node-postgres', database.url, { max: 1 });
    const second = createDb('node-postgres', database.url, { max: 1 });
    try {
      const results = await Promise.all([
        approveChangeProposalGroup(ownerSession, { id: groupId, itemIds }, deps(first)),
        approveChangeProposalGroup(ownerSession, { id: groupId, itemIds }, deps(second)),
      ]);
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.filter((result) => !result.ok)).toEqual([
        { ok: false, error: expect.objectContaining({ code: 'conflict', details: expect.objectContaining({ changeProposalGroupStatus: 'applied' }) }) },
      ]);
    } finally {
      await closeDb(first);
      await closeDb(second);
    }
    expect(await database.db.select().from(products).where(eq(products.slug, 'teapot'))).toHaveLength(1);
    expect(await database.db.select().from(salesLinks).where(eq(salesLinks.slug, 'teapot-offer'))).toHaveLength(1);
    for (const id of itemIds) expect((await eventsOf(id)).map((event) => event.kind)).toEqual(['proposed', 'applied']);
  }, 30_000);

  it('admits one of two joins that both read the group empty and answers the other 409', async () => {
    const groupId = await newGroup();
    const first = createDb('node-postgres', database.url, { max: 1 });
    const second = createDb('node-postgres', database.url, { max: 1 });
    const blocker = await connectedClient();
    const observer = await connectedClient();
    try {
      await blocker.query('begin');
      await blocker.query('select id from change_proposal_groups where tenant_id = $1 and id = $2 for update', [TENANT, groupId]);
      const joins = Promise.all([
        join(groupId, 'product.update', { id: 'mug', title: 'Big mug' }, keyCtx(), first),
        join(groupId, 'stock.adjust', { productId: 'live', delta: 1, reason: 'Count' }, keyCtx(), second),
      ]);
      await untilLockWaiters(observer, 2);
      await blocker.query('commit');

      const results = await joins;
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, error: expect.objectContaining({ code: 'conflict' }) }]);
    } finally {
      await blocker.end();
      await observer.end();
      await closeDb(first);
      await closeDb(second);
    }
    expect((await itemsOf(groupId)).map((item) => item.groupPosition)).toEqual([1]);
  }, 30_000);
});

describe('group approval races with key revocation', () => {
  it('ends applied when the revocation queues behind the approval', async () => {
    const groupId = await newGroup();
    await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' });
    await add(groupId, 'stock.adjust', { productId: 'live', delta: 2, reason: 'Delivery' });
    const blocker = await connectedClient();
    const observer = await connectedClient();
    try {
      await blocker.query('begin');
      await blocker.query('select id from products where tenant_id = $1 and id = $2 for update', [TENANT, 'mug']);
      const approval = approve(groupId);
      await untilLockWaiters(observer, 1);
      const revocation = revokeKey();
      await untilLockWaiters(observer, 2);
      await blocker.query('commit');

      expect(await approval).toMatchObject({ ok: true, value: { status: 'applied' } });
      await revocation;
    } finally {
      await blocker.end();
      await observer.end();
    }
    expect(await statusesOf(groupId)).toEqual(['applied', 'applied']);
    expect((await database.db.select({ title: products.title }).from(products).where(eq(products.id, 'mug')))[0]?.title).toBe('Big mug');
  }, 30_000);

  it('ends withdrawn and applies nothing when the approval queues behind the revocation', async () => {
    const groupId = await newGroup();
    await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' });
    await add(groupId, 'stock.adjust', { productId: 'live', delta: 2, reason: 'Delivery' });
    const [last] = (await itemsOf(groupId)).slice(-1);
    const blocker = await connectedClient();
    const observer = await connectedClient();
    try {
      await blocker.query('begin');
      await blocker.query('select id from change_proposals where tenant_id = $1 and id = $2 for update', [TENANT, last?.id]);
      const revocation = revokeKey();
      await untilLockWaiters(observer, 1);
      const approval = approve(groupId);
      await untilLockWaiters(observer, 2);
      await blocker.query('commit');

      await revocation;
      expect(await approval).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'withdrawn' } } });
    } finally {
      await blocker.end();
      await observer.end();
    }
    expect(await statusesOf(groupId)).toEqual(['withdrawn', 'withdrawn']);
    expect((await database.db.select({ title: products.title }).from(products).where(eq(products.id, 'mug')))[0]?.title).toBe('Title of mug');
  }, 30_000);
});

describe('group storage rules', () => {
  it('reaches a group only through its own key and workspace', async () => {
    const groupId = await newGroup();
    await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' });
    const repository = createChangeProposalGroupRepository(database.db);

    expect(await repository.findByKey(TENANT, OTHER_KEY_ID, groupId)).toBeNull();
    expect(await repository.findById(NEIGHBOUR, groupId)).toBeNull();
    expect(await join(groupId, 'product.update', { id: 'live', title: 'Other' }, keyCtx(OTHER_KEY_ID))).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await join(groupId, 'product.update', { id: 'live', title: 'Other' }, keyCtx(NEIGHBOUR_KEY_ID, NEIGHBOUR))).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await getOwnChangeProposalGroup(keyCtx(OTHER_KEY_ID), { id: groupId }, deps())).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await withdrawOwnChangeProposalGroup(keyCtx(NEIGHBOUR_KEY_ID, NEIGHBOUR), { id: groupId }, deps())).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await getChangeProposalGroup({ identity: identity(OWNER, NEIGHBOUR) }, { id: groupId }, deps())).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await statusesOf(groupId)).toEqual(['pending']);
  });

  it('answers the group\'s key as for a missing group once the group holds an item of another key, also an unreadable one, and keeps the owner\'s read', async () => {
    const groupId = await newGroup();
    await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' });
    await database.db.update(changeProposals).set({ proposedByKeyId: OTHER_KEY_ID }).where(eq(changeProposals.groupId, groupId));
    const repository = createChangeProposalGroupRepository(database.db);
    const keyAnswers = async (id: string) => [
      await repository.findByKey(TENANT, KEY_ID, id),
      await repository.decide(TENANT, id, { keyId: KEY_ID }, () => { throw new Error('No decision is expected'); }),
      await join(id, 'product.update', { id: 'live', title: 'Other' }),
      await getOwnChangeProposalGroup(keyCtx(), { id }, deps()),
      await withdrawOwnChangeProposalGroup(keyCtx(), { id }, deps()),
    ];
    const missing = (await keyAnswers('group-that-does-not-exist')).map((answer) => JSON.parse(JSON.stringify(answer).replaceAll('group-that-does-not-exist', groupId)));

    expect(missing[3]).toEqual({ ok: false, error: { code: 'not_found', message: `No change proposal group "${groupId}" for this key` } });
    expect(await keyAnswers(groupId)).toEqual(missing);
    expect((await repository.findById(TENANT, groupId))?.items.map((item) => item.proposedByKeyId)).toEqual([OTHER_KEY_ID]);
    await database.db.update(changeProposals).set({ effect: sql`'{"title":{"kept":"Big mug"}}'::jsonb` }).where(eq(changeProposals.groupId, groupId));
    expect(await keyAnswers(groupId)).toEqual(missing);
    expect(await statusesOf(groupId)).toEqual(['pending']);
  });

  it('refuses an item that names another key\'s group at the repository', async () => {
    const groupId = await newGroup();
    const repository = createChangeProposalGroupRepository(database.db);
    const createdAt = NOW;
    const added = await repository.addItem(TENANT, {
      id: 'planted', tenantId: TENANT, groupId, groupPosition: 1, operation: 'product.update', input: { id: 'mug', title: 'X' },
      effect: { title: { before: 'Title of mug', after: 'X' } }, target: { kind: 'product', id: 'mug' }, status: 'pending',
      proposedByKeyId: OTHER_KEY_ID, proposedByKeyName: 'Agent', proposedByIssuerUserId: ISSUER, createdAt,
      expiresAt: changeProposalExpiresAt(createdAt), decidedByUserId: null, decidedAt: null, decisionNote: null, appliedResourceId: null,
      failureCode: null, failureMessage: null,
    }, { id: 'planted-event', actorUserId: null, apiKeyId: OTHER_KEY_ID, note: null, at: createdAt }, { nowIso: () => createdAt });

    expect(added).toEqual({ kind: 'not_found' });
    expect(await itemsOf(groupId)).toEqual([]);
  });

  it('holds at most one sender item per group, also when two joins race and when the repository is called directly', async () => {
    const sender = { name: 'Acme Studio', email: 'parcels@acme.example.test', phone: '600000000', street: 'Main', buildingNumber: '1', city: 'Warsaw', postCode: '00-001' };
    const groupId = await newGroup();
    const raced = await Promise.all([
      join(groupId, 'shipx.set-sender', { sender }),
      join(groupId, 'shipx.set-sender', { sender: { ...sender, city: 'Gdansk' } }),
    ]);
    expect(raced.filter((result) => result.ok)).toHaveLength(1);
    expect(raced.find((result) => !result.ok)).toMatchObject({ ok: false, error: { code: expect.stringMatching(/^(conflict|unavailable)$/u) } });
    const [stored] = await itemsOf(groupId);
    if (stored === undefined) throw new Error('No sender item was stored');
    expect(await join(groupId, 'shipx.set-sender', { sender: { ...sender, city: 'Poznan' } })).toMatchObject({
      ok: false, error: { code: 'conflict', details: { changeProposalGroupItem: stored.id } },
    });
    const createdAt = NOW;
    const repeated = await createChangeProposalGroupRepository(database.db).addItem(TENANT, {
      id: 'second-sender', tenantId: TENANT, groupId, groupPosition: 2, operation: 'shipx.set-sender', input: { sender: { ...sender, company: null } },
      effect: { senderCity: { before: null, after: 'Warsaw' } }, target: { kind: 'settings', id: null }, status: 'pending',
      proposedByKeyId: KEY_ID, proposedByKeyName: 'Agent', proposedByIssuerUserId: ISSUER, createdAt, expiresAt: stored.expiresAt,
      decidedByUserId: null, decidedAt: null, decisionNote: null, appliedResourceId: null, failureCode: null, failureMessage: null,
    }, { id: 'second-sender-event', actorUserId: null, apiKeyId: KEY_ID, note: null, at: createdAt }, { nowIso: () => createdAt });
    expect(repeated).toEqual({ kind: 'repeated_item', existingId: stored.id });
    expect(await itemIdsOf(groupId)).toEqual([stored.id]);
  });

  it('refuses, under the group lock, a second reach item of a course, a reach item sharing a preview lesson with another, a later rename of a reached course and an unreadable reach effect', async () => {
    const groupId = await newGroup();
    const repository = createChangeProposalGroupRepository(database.db);
    const createdAt = NOW;
    const kept = <T>(value: T) => ({ before: value, after: value });
    const item = (id: string, position: number, operation: string, courseId: string, input: Record<string, string | boolean>, effect: ChangeProposalEffect) => ({
      id, tenantId: TENANT, groupId, groupPosition: position, operation, input, effect, target: { kind: 'course', id: courseId }, status: 'pending' as const,
      proposedByKeyId: KEY_ID, proposedByKeyName: 'Agent', proposedByIssuerUserId: ISSUER, createdAt, expiresAt: changeProposalExpiresAt(createdAt),
      decidedByUserId: null, decidedAt: null, decisionNote: null, appliedResourceId: null, failureCode: null, failureMessage: null,
    });
    const archive = (id: string, courseId: string, previews: string[]) => item(id, 2, 'course.archive', courseId, { courseId }, {
      archived: { before: false, after: true }, publiclyVisible: kept(true), previewLessonIds: kept(previews), previewsOpenElsewhere: kept([]),
    });
    const addAt = (proposal: ReturnType<typeof item>) =>
      repository.addItem(TENANT, proposal, { id: `${proposal.id}-event`, actorUserId: null, apiKeyId: KEY_ID, note: null, at: createdAt }, { nowIso: () => createdAt });
    expect(await addAt(item('reach-first', 1, 'course.update', 'course-a', { id: 'course-a', publiclyVisible: false }, {
      publiclyVisible: { before: true, after: false }, archived: kept(false), salesUrl: kept(null),
      placedModuleIds: kept(['module-a']), previewLessonIds: kept(['lesson-shared']), previewsOpenElsewhere: kept([]),
    }))).toMatchObject({ kind: 'created' });

    expect(await addAt(archive('reach-again', 'course-a', []))).toEqual({ kind: 'course_reach_repeated', existingId: 'reach-first' });
    expect(await addAt(archive('reach-shared', 'course-b', ['lesson-shared']))).toEqual({ kind: 'course_reach_shares_preview', existingId: 'reach-first' });
    expect(await addAt(item('reach-rename', 2, 'course.update', 'course-a', { id: 'course-a', name: 'Renamed' }, {
      name: { before: 'A', after: 'Renamed' }, publiclyVisible: kept(true), archived: kept(false),
    }))).toEqual({ kind: 'course_rename_after_reach', existingId: 'reach-first' });
    expect(await addAt({ ...archive('reach-unreadable', 'course-c', []), effect: { archived: { before: false, after: true } } })).toEqual({ kind: 'course_reach_unreadable' });
    const addressOnly = (id: string, courseId: string, previews: string[] | null) => item(id, 2, 'course.update', courseId, { id: courseId, salesUrl: 'https://acme.example.test/buy' }, {
      salesUrl: { before: null, after: 'https://acme.example.test/buy' }, publiclyVisible: kept(true), archived: kept(false), ...(previews === null ? {} : { previewLessonIds: kept(previews) }),
    });
    expect(await addAt(addressOnly('reach-address-shared', 'course-d', ['lesson-shared']))).toEqual({ kind: 'course_reach_shares_preview', existingId: 'reach-first' });
    expect(await addAt(addressOnly('reach-address-unlisted', 'course-d', null))).toEqual({ kind: 'course_reach_unreadable' });
    expect(await itemIdsOf(groupId)).toEqual(['reach-first']);

    expect(await addAt(archive('reach-apart', 'course-c', ['lesson-other']))).toMatchObject({ kind: 'created' });
    expect(await itemIdsOf(groupId)).toEqual(['reach-first', 'reach-apart']);

    const addressFirst = await newGroup(keyCtx(), 'Address first');
    expect(await addAt({ ...addressOnly('reach-address-first', 'course-e', ['lesson-shared']), groupId: addressFirst, groupPosition: 1 })).toMatchObject({ kind: 'created' });
    expect(await addAt({ ...archive('reach-after-address', 'course-f', ['lesson-shared']), groupId: addressFirst }))
      .toEqual({ kind: 'course_reach_shares_preview', existingId: 'reach-address-first' });
    expect(await itemIdsOf(addressFirst)).toEqual(['reach-address-first']);
  });

  it('refuses, under the group lock, a module after a reach or product item of its course, and a reach or product access item after a module of its course', async () => {
    const repository = createChangeProposalGroupRepository(database.db);
    const createdAt = NOW;
    const item = (groupId: string, id: string, position: number, operation: string, target: { kind: string; id: string | null }, input: ChangeProposalInput, effect: ChangeProposalEffect) => ({
      id, tenantId: TENANT, groupId, groupPosition: position, operation, input, effect, target, status: 'pending' as const,
      proposedByKeyId: KEY_ID, proposedByKeyName: 'Agent', proposedByIssuerUserId: ISSUER, createdAt, expiresAt: changeProposalExpiresAt(createdAt),
      decidedByUserId: null, decidedAt: null, decisionNote: null, appliedResourceId: null, failureCode: null, failureMessage: null,
    });
    const addAt = (proposal: ReturnType<typeof item>) =>
      repository.addItem(TENANT, proposal, { id: `${proposal.id}-event`, actorUserId: null, apiKeyId: KEY_ID, note: null, at: createdAt }, { nowIso: () => createdAt });
    const created = { exists: { before: false, after: true } };
    const course = '$proposal:structure-course';
    const moduleAt = (groupId: string, id: string, position: number) =>
      item(groupId, id, position, 'module.create', { kind: 'module', id: null }, { courseId: course, title: 'Basics', chapters: [] }, created);
    const reachAt = (groupId: string, id: string, position: number) =>
      item(groupId, id, position, 'course.update', { kind: 'course', id: course }, { id: course, publiclyVisible: true }, {
        publiclyVisible: { before: false, after: true }, archived: { before: false, after: false }, salesUrl: { before: null, after: null },
        placedModuleIds: { before: [], after: [] }, previewLessonIds: { before: [], after: [] }, previewsOpenElsewhere: { before: [], after: [] },
      });
    const productAt = (groupId: string, id: string, position: number, operation: string) =>
      item(groupId, id, position, operation, { kind: 'product', id: operation === 'product.create' ? null : 'live' }, { id: 'live', accessItems: [{ level: 'course', courseId: course }] }, created);

    const modulesFirst = await newGroup(keyCtx(), 'Modules first');
    expect(await addAt(item(modulesFirst, 'structure-course', 1, 'course.create', { kind: 'course', id: null }, { name: 'Ceramics' }, created))).toMatchObject({ kind: 'created' });
    expect(await addAt(moduleAt(modulesFirst, 'structure-module', 2))).toMatchObject({ kind: 'created' });
    expect(await addAt(reachAt(modulesFirst, 'structure-reach', 3))).toEqual({ kind: 'course_reach_after_structure', existingId: 'structure-module' });
    expect(await addAt(productAt(modulesFirst, 'structure-access', 3, 'product.set-access'))).toEqual({ kind: 'product_access_after_structure', existingId: 'structure-module' });
    expect(await addAt(productAt(modulesFirst, 'structure-product', 3, 'product.create'))).toMatchObject({ kind: 'created' });
    expect(await addAt(moduleAt(modulesFirst, 'structure-late-module', 4))).toEqual({ kind: 'course_structure_after_product', existingId: 'structure-product' });
    expect(await itemIdsOf(modulesFirst)).toEqual(['structure-course', 'structure-module', 'structure-product']);

    const reachFirst = await newGroup(keyCtx(), 'Reach first');
    expect(await addAt(reachAt(reachFirst, 'structure-reach-first', 1))).toMatchObject({ kind: 'created' });
    expect(await addAt(moduleAt(reachFirst, 'structure-module-after-reach', 2))).toEqual({ kind: 'course_structure_after_reach', existingId: 'structure-reach-first' });
    expect(await itemIdsOf(reachFirst)).toEqual(['structure-reach-first']);
  });

  describe('renames', () => {
    const renameItem = (groupId: string, id: string, position: number, operation: string, target: { kind: string; id: string | null }, input: ChangeProposalInput, effect: ChangeProposalEffect) => ({
      id, tenantId: TENANT, groupId, groupPosition: position, operation, input, effect, target, status: 'pending' as const,
      proposedByKeyId: KEY_ID, proposedByKeyName: 'Agent', proposedByIssuerUserId: ISSUER, createdAt: NOW, expiresAt: changeProposalExpiresAt(NOW),
      decidedByUserId: null, decidedAt: null, decisionNote: null, appliedResourceId: null, failureCode: null, failureMessage: null,
    });
    type Build = (groupId: string, id: string, position: number) => ReturnType<typeof renameItem>;
    const lessonGrant = [{ level: 'lessons', courseId: 'course-a', lessonIds: ['lesson-b'] }];
    const moduleGrant = [{ level: 'modules', courseId: 'course-a', moduleIds: ['module-b'] }];
    const renameLesson: Build = (groupId, id, position) =>
      renameItem(groupId, id, position, 'lesson.update', { kind: 'lesson', id: 'lesson-b' }, { id: 'lesson-b', name: 'Wet clay' }, { name: { before: 'Clay', after: 'Wet clay' } });
    const renameModule: Build = (groupId, id, position) => renameItem(groupId, id, position, 'module.update', { kind: 'module', id: 'module-b' }, { id: 'module-b', title: 'Shaping' }, {
      title: { before: 'Basics', after: 'Shaping' }, prefix: { before: null, after: null },
    });
    const reach: Build = (groupId, id, position) => renameItem(groupId, id, position, 'course.update', { kind: 'course', id: 'course-a' }, { id: 'course-a', publiclyVisible: true }, {
      publiclyVisible: { before: false, after: true }, archived: { before: false, after: false }, salesUrl: { before: null, after: null },
      placedModuleIds: { before: [], after: [] }, previewLessonIds: { before: [], after: [] }, previewsOpenElsewhere: { before: [], after: [] },
    });
    const setAccess = (accessItems: ChangeProposalInput[], before: ChangeProposalInput[] = []): Build => (groupId, id, position) =>
      renameItem(groupId, id, position, 'product.set-access', { kind: 'product', id: 'live' }, { id: 'live', accessItems }, { accessItems: { before, after: accessItems } });
    const createProduct = (accessItems: ChangeProposalInput[]): Build => (groupId, id, position) =>
      renameItem(groupId, id, position, 'product.create', { kind: 'product', id: null }, { title: 'Clay kit', accessItems }, { exists: { before: false, after: true } });
    const deleteDraft: Build = (groupId, id, position) => renameItem(groupId, id, position, 'product.delete-draft', { kind: 'product', id: 'draft' }, { productId: 'draft' }, {
      exists: { before: true, after: false }, accessItems: { before: lessonGrant, after: null },
    });
    const content: Build = (groupId, id, position) => renameItem(groupId, id, position, 'lesson.update-content', { kind: 'lesson', id: 'lesson-b' }, { id: 'lesson-b', contents: [{ kept: 0 }] }, {
      contents: { before: [], after: [] }, isPreview: { before: false, after: false }, publicCourseIds: { before: [], after: [] },
    });
    const archiveOrRestore = (operation: 'course.archive' | 'course.restore'): Build => (groupId, id, position) =>
      renameItem(groupId, id, position, operation, { kind: 'course', id: 'course-a' }, { courseId: 'course-a' }, {
        archived: { before: operation === 'course.restore', after: operation === 'course.archive' },
        publiclyVisible: { before: true, after: true }, previewLessonIds: { before: [], after: [] }, previewsOpenElsewhere: { before: [], after: [] },
      });
    const addAt = (proposal: ReturnType<typeof renameItem>, repository = createChangeProposalGroupRepository(database.db, { lockWaitMs: 5_000 })) =>
      repository.addItem(TENANT, proposal, { id: `${proposal.id}-event`, actorUserId: null, apiKeyId: KEY_ID, note: null, at: NOW }, { nowIso: () => NOW });

    it.each([
      ['a second rename of one lesson', 'structure_rename_repeated', renameLesson, renameLesson],
      ['a rename after a course reach item', 'structure_rename_after_reach', reach, renameModule],
      ['a course reach item after a rename', 'course_reach_after_structure_rename', renameLesson, reach],
      ['a rename after a product naming the lesson', 'structure_rename_after_product', setAccess(lessonGrant), renameLesson],
      ['a product naming the module after its rename', 'product_access_after_structure_rename', renameModule, setAccess(moduleGrant)],
      ['a rename after deleting a draft that grants the lesson', 'structure_rename_after_product', deleteDraft, renameLesson],
      ['deleting a draft that grants the lesson after its rename', 'product_access_after_structure_rename', renameLesson, deleteDraft],
      ['a rename after a product whose earlier list alone names the lesson', 'structure_rename_after_product', setAccess([], lessonGrant), renameLesson],
      ['a product whose earlier list alone names the lesson after its rename', 'product_access_after_structure_rename', renameLesson, setAccess([], lessonGrant)],
      ['a rename after a product whose earlier list alone names the module', 'structure_rename_after_product', setAccess([], moduleGrant), renameModule],
      ['a product whose earlier list alone names the module after its rename', 'product_access_after_structure_rename', renameModule, setAccess([], moduleGrant)],
      ['a rename after a new product that grants the lesson', 'structure_rename_after_product', createProduct(lessonGrant), renameLesson],
      ['a new product that grants the lesson after its rename', 'product_access_after_structure_rename', renameLesson, createProduct(lessonGrant)],
      ['a second content change of one lesson', 'lesson_content_repeated', content, content],
      ['a content change after a course reach item', 'lesson_content_with_reach', reach, content],
      ['a course reach item after a content change', 'course_reach_with_lesson_content', content, reach],
      ['a content change after a course archive', 'lesson_content_with_reach', archiveOrRestore('course.archive'), content],
      ['a course restore after a content change', 'course_reach_with_lesson_content', content, archiveOrRestore('course.restore')],
    ] as const)('refuses %s under the group lock, keeping only the earlier row', async (_label, kind, first, second) => {
      const groupId = await newGroup();
      expect(await addAt(first(groupId, `${groupId}-first`, 1))).toMatchObject({ kind: 'created' });

      expect(await addAt(second(groupId, `${groupId}-second`, 2))).toEqual({ kind, existingId: `${groupId}-first` });
      expect(await itemIdsOf(groupId)).toEqual([`${groupId}-first`]);
    });

    it('keeps one of two competing appends after a rename, each in its own transaction', async () => {
      const groupId = await newGroup();
      expect(await addAt(renameModule(groupId, 'race-rename', 1))).toMatchObject({ kind: 'created' });
      const first = createDb('node-postgres', database.url, { max: 1 });
      const second = createDb('node-postgres', database.url, { max: 1 });
      const blocker = await connectedClient();
      const observer = await connectedClient();
      try {
        await blocker.query('begin');
        await blocker.query('select id from change_proposal_groups where tenant_id = $1 and id = $2 for update', [TENANT, groupId]);
        const competitor = addAt(setAccess(lessonGrant)(groupId, 'race-access', 2), createChangeProposalGroupRepository(first, { lockWaitMs: 5_000 }));
        await untilLockWaiters(observer, 1);
        const candidate = addAt(renameLesson(groupId, 'race-lesson', 2), createChangeProposalGroupRepository(second, { lockWaitMs: 5_000 }));
        await untilLockWaiters(observer, 2);
        await blocker.query('commit');

        expect(await competitor).toMatchObject({ kind: 'created' });
        expect(await candidate).toEqual({ kind: 'group_changed' });
      } finally {
        await blocker.end();
        await observer.end();
        await closeDb(first);
        await closeDb(second);
      }
      expect(await itemIdsOf(groupId)).toEqual(['race-rename', 'race-access']);
    }, 30_000);
  });

  it('caps the open groups of a key and stops counting expired, settled and stale empty ones', async () => {
    for (let index = 0; index < CHANGE_PROPOSAL_GROUP_LIMITS.openGroupsPerKey; index += 1) await newGroup(keyCtx(), `Group ${String(index)}`);

    expect(await createChangeProposalGroup(keyCtx(), { title: 'One too many' }, deps()))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalCap: 'key_open_groups' } } });
    expect(await createChangeProposalGroup(keyCtx(OTHER_KEY_ID), { title: 'Another key' }, deps())).toMatchObject({ ok: true });

    const [firstGroup] = await database.db.select().from(changeProposalGroups)
      .where(eq(changeProposalGroups.proposedByKeyId, KEY_ID)).orderBy(asc(changeProposalGroups.id)).limit(1);
    if (firstGroup === undefined) throw new Error('no group');
    await add(firstGroup.id, 'product.update', { id: 'mug', title: 'Big mug' });
    unwrap(await rejectChangeProposalGroup(ownerSession, { id: firstGroup.id }, deps()));
    expect(await createChangeProposalGroup(keyCtx(), { title: 'After a rejection' }, deps())).toMatchObject({ ok: true });
    expect(await createChangeProposalGroup(keyCtx(), { title: 'Over again' }, deps())).toMatchObject({ ok: false });

    now = changeProposalExpiresAt(NOW);
    expect(await createChangeProposalGroup(keyCtx(), { title: 'After expiry' }, deps())).toMatchObject({ ok: true });
  }, 60_000);

  it('withdraws the key\'s open groups on revocation and on purge, and leaves an expired group expired', async () => {
    const open = await newGroup();
    await add(open, 'product.update', { id: 'mug', title: 'Big mug' });
    await add(open, 'stock.adjust', { productId: 'live', delta: 1, reason: 'Count' });
    now = '2026-03-30T10:00:00.000Z';
    expect(await revokeKey(now)).not.toBeNull();
    expect(await statusesOf(open)).toEqual(['withdrawn', 'withdrawn']);
    for (const id of await itemIdsOf(open)) {
      expect(await eventsOf(id)).toEqual([{ position: 1, kind: 'proposed', note: null }, { position: 2, kind: 'withdrawn', note: 'key_revoked' }]);
    }

    now = NOW;
    const purged = await newGroup(keyCtx(OTHER_KEY_ID));
    const purgedItem = unwrap(await join(purged, 'product.update', { id: 'mug', title: 'Other' }, keyCtx(OTHER_KEY_ID))).items[0]?.id;
    const expired = await newGroup(keyCtx(OTHER_KEY_ID), 'Old');
    await database.db.insert(changeProposals).values({
      id: 'expired-item', tenantId: TENANT, groupId: expired, groupPosition: 1, operation: 'product.update', input: { id: 'mug', title: 'Old' },
      effect: { title: { before: 'Title of mug', after: 'Old' } }, targetKind: 'product', targetId: 'mug', status: 'pending',
      proposedByKeyId: OTHER_KEY_ID, proposedByKeyName: 'Agent', proposedByIssuerUserId: ISSUER, createdAt: '2026-01-01T10:00:00.000Z',
      expiresAt: '2026-01-31T10:00:00.000Z',
    });
    await createShopManagementKeyRepository(database.db).purge(TENANT, (apiKeyId) => ({
      id: `purge-${apiKeyId}`, tenantId: TENANT, apiKeyId, kind: 'purged', actorUserId: OWNER, method: null, route: null, resourceId: null, at: NOW,
    }), { at: NOW, actorUserId: OWNER, nextEventId: () => `purge-withdrawal-${String(++sequence)}` });

    expect(await statusesOf(purged)).toEqual(['withdrawn']);
    expect((await eventsOf(purgedItem ?? '')).at(-1)).toMatchObject({ kind: 'withdrawn', note: 'key_purged' });
    expect(await statusesOf(expired)).toEqual(['pending']);
  }, 30_000);

  it('records the expiry on every item of an expired group once', async () => {
    const groupId = await newGroup();
    const items = [await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' }), await add(groupId, 'stock.adjust', { productId: 'live', delta: 1, reason: 'Count' })];
    now = changeProposalExpiresAt(NOW);

    expect(await approve(groupId)).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'expired' } } });
    expect(await rejectChangeProposalGroup(ownerSession, { id: groupId }, deps())).toMatchObject({ ok: false, error: { code: 'conflict' } });
    for (const id of items) expect((await eventsOf(id)).map((event) => event.kind)).toEqual(['proposed', 'expired']);
  });

  it('keeps single proposals outside every group', async () => {
    const single = unwrap(await submitChangeProposal(keyCtx(), { operation: 'product.update', input: { id: 'mug', title: 'Big mug' } }, deps()));
    expect(single.groupId).toBeNull();
    const [row] = await database.db.select().from(changeProposals).where(eq(changeProposals.id, single.id));
    expect(row).toMatchObject({ groupId: null, groupPosition: null });
  });
});

const holdingLocks = async <T>(statements: Array<[string, unknown[]]>, work: (observer: pg.Client) => Promise<T>): Promise<T> => {
  const blocker = await connectedClient();
  const observer = await connectedClient();
  try {
    await blocker.query('begin');
    for (const [text, values] of statements) await blocker.query(text, values);
    return await work(observer);
  } finally {
    await blocker.query('rollback');
    await blocker.end();
    await observer.end();
  }
};

const lockGroupRow = (groupId: string): [string, unknown[]] =>
  ['select id from change_proposal_groups where tenant_id = $1 and id = $2 for update', [TENANT, groupId]];

describe('bounded lock waits of the standalone group writes', () => {
  it('answers busy and stores nothing when a join waits too long for the group row', async () => {
    const groupId = await newGroup();
    await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' });
    const before = await proposalTables();

    const joined = await holdingLocks([lockGroupRow(groupId)], () =>
      submitGroupedChangeProposal(keyCtx(), { groupId, operation: 'stock.adjust', input: { productId: 'live', delta: 1, reason: 'Count' } }, deps(database.db, QUICK)));

    expect(joined).toMatchObject({ ok: false, error: { code: 'unavailable', details: { retryAfterSeconds: 5 } } });
    expect(await proposalTables()).toEqual(before);
  }, 30_000);

  it.each([
    ['reject', (groupId: string) => rejectChangeProposalGroup(ownerSession, { id: groupId }, deps(database.db, QUICK))],
    ['withdraw', (groupId: string) => withdrawOwnChangeProposalGroup(keyCtx(), { id: groupId }, deps(database.db, QUICK))],
  ] as const)('answers busy and moves nothing when a group %s waits too long for the group row', async (_label, decide) => {
    const groupId = await newGroup();
    await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' });
    const before = await proposalTables();

    expect(await holdingLocks([lockGroupRow(groupId)], () => decide(groupId)))
      .toMatchObject({ ok: false, error: { code: 'unavailable', details: { retryAfterSeconds: 5 } } });
    expect(await proposalTables()).toEqual(before);
  }, 30_000);

  it('answers busy when the key withdraws an empty group whose row stays locked', async () => {
    const groupId = await newGroup();

    expect(await holdingLocks([lockGroupRow(groupId)], () => withdrawOwnChangeProposalGroup(keyCtx(), { id: groupId }, deps(database.db, QUICK))))
      .toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect((await proposalTables()).groups.map((group) => group.id)).toContain(groupId);
  }, 30_000);

  it('answers busy when a second dry run of the same group is in flight', async () => {
    const groupId = await newGroup();
    await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' });
    const before = await proposalTables();

    const joined = await holdingLocks([['select pg_advisory_xact_lock(hashtextextended($1, 0))', [`change-proposal-group-dry-run:${TENANT}:${groupId}`]]], () =>
      submitGroupedChangeProposal(keyCtx(), { groupId, operation: 'stock.adjust', input: { productId: 'live', delta: 1, reason: 'Count' } }, deps(database.db, QUICK)));

    expect(joined).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await proposalTables()).toEqual(before);
    const other = await newGroup(keyCtx(), 'Other');
    expect(await holdingLocks([['select pg_advisory_xact_lock(hashtextextended($1, 0))', [`change-proposal-group-dry-run:${TENANT}:${groupId}`]]], () =>
      join(other, 'stock.adjust', { productId: 'live', delta: 1, reason: 'Count' }, keyCtx(), database.db))).toMatchObject({ ok: true });
  }, 30_000);

  it('answers busy and applies nothing when an approval statement runs past its time bound', async () => {
    const groupId = await newGroup();
    await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' });
    const live = await liveTables();
    const slowStatements: ChangeProposalBoundOptions = { lockWaitMs: 10_000, dryRunStatementMs: 100, approvalStatementMs: 100 };

    const approved = await holdingLocks([['select id from products where tenant_id = $1 and id = $2 for update', [TENANT, 'mug']]], async () =>
      approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: await itemIdsOf(groupId) }, deps(database.db, slowStatements)));

    expect(approved).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await liveTables()).toEqual(live);
    expect(await statusesOf(groupId)).toEqual(['pending']);
  }, 30_000);
});

describe('group decisions whose group expires during the lock wait', () => {
  it.each([
    ['reject', (groupId: string) => rejectChangeProposalGroup(ownerSession, { id: groupId }, deps())],
    ['withdraw', (groupId: string) => withdrawOwnChangeProposalGroup(keyCtx(), { id: groupId }, deps())],
  ] as const)('records the expiry on every item instead of the %s', async (_label, decide) => {
    const groupId = await newGroup();
    const items = [await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' }), await add(groupId, 'stock.adjust', { productId: 'live', delta: 1, reason: 'Count' })];
    const blocker = await connectedClient();
    const observer = await connectedClient();
    try {
      await blocker.query('begin');
      await blocker.query(...lockGroupRow(groupId));
      const decision = decide(groupId);
      await untilLockWaiters(observer, 1);
      now = changeProposalExpiresAt(NOW);
      await blocker.query('commit');

      expect(await decision).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'expired' } } });
    } finally {
      await blocker.end();
      await observer.end();
    }
    expect(await statusesOf(groupId)).toEqual(['pending', 'pending']);
    for (const id of items) expect((await eventsOf(id)).map((event) => event.kind)).toEqual(['proposed', 'expired']);
  }, 30_000);

  it('answers the group conflict to a join whose group expired while it waited', async () => {
    const groupId = await newGroup();
    await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' });
    const blocker = await connectedClient();
    const observer = await connectedClient();
    try {
      await blocker.query('begin');
      await blocker.query(...lockGroupRow(groupId));
      const joined = join(groupId, 'stock.adjust', { productId: 'live', delta: 1, reason: 'Count' });
      await untilLockWaiters(observer, 1);
      now = changeProposalExpiresAt(NOW);
      await blocker.query('commit');

      expect(await joined).toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'expired' } } });
    } finally {
      await blocker.end();
      await observer.end();
    }
    expect(await itemIdsOf(groupId)).toHaveLength(1);
  }, 30_000);

  it('records the expiry on every item when its key withdraws an expired group', async () => {
    const groupId = await newGroup();
    const items = [await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' }), await add(groupId, 'stock.adjust', { productId: 'live', delta: 1, reason: 'Count' })];
    now = changeProposalExpiresAt(NOW);

    expect(await withdrawOwnChangeProposalGroup(keyCtx(), { id: groupId }, deps()))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { changeProposalGroupStatus: 'expired' } } });
    for (const id of items) expect((await eventsOf(id)).map((event) => event.kind)).toEqual(['proposed', 'expired']);
  });
});

describe('empty groups of a revoked or purged key', () => {
  it('deletes the key\'s empty groups and withdraws the items of its other groups on revocation', async () => {
    const empty = await newGroup();
    const filled = await newGroup(keyCtx(), 'Filled');
    await add(filled, 'product.update', { id: 'mug', title: 'Big mug' });
    const otherKeysEmpty = await newGroup(keyCtx(OTHER_KEY_ID), 'Other key');

    expect(await revokeKey()).not.toBeNull();

    const groups = (await proposalTables()).groups.map((group) => group.id);
    expect(groups).not.toContain(empty);
    expect(groups).toEqual(expect.arrayContaining([filled, otherKeysEmpty]));
    expect(await statusesOf(filled)).toEqual(['withdrawn']);
    expect(await withdrawOwnChangeProposalGroup(keyCtx(), { id: empty }, deps())).toMatchObject({ ok: false });
  });

  it('deletes every purged key\'s empty groups and withdraws the items of its other groups', async () => {
    const empty = await newGroup(keyCtx(OTHER_KEY_ID), 'Empty');
    const filled = await newGroup();
    await add(filled, 'product.update', { id: 'mug', title: 'Big mug' });
    const neighbourEmpty = await newGroup(keyCtx(NEIGHBOUR_KEY_ID, NEIGHBOUR), 'Neighbour');

    await createShopManagementKeyRepository(database.db).purge(TENANT, (apiKeyId) => ({
      id: `purge-${apiKeyId}`, tenantId: TENANT, apiKeyId, kind: 'purged', actorUserId: OWNER, method: null, route: null, resourceId: null, at: NOW,
    }), { at: NOW, actorUserId: OWNER, nextEventId: () => `purge-withdrawal-${String(++sequence)}` });

    const groups = (await proposalTables()).groups.map((group) => group.id);
    expect(groups).not.toContain(empty);
    expect(groups).toEqual(expect.arrayContaining([filled, neighbourEmpty]));
    expect(await statusesOf(filled)).toEqual(['withdrawn']);
  });
});

describe('sales links created earlier in the same group, over the database', () => {
  const linkFields = { slug: 'grouped-offer', title: 'Grouped offer', heading: 'Grouped offer', productIds: ['live'] };

  it('updates the link through its reference and applies both items', async () => {
    const groupId = await newGroup();
    const created = await add(groupId, 'sales-link.create', linkFields);
    await add(groupId, 'sales-link.update', { ...linkFields, id: changeProposalReference(created), title: 'Renamed offer', expectedRevision: 1 });
    const live = await liveTables();
    expect(live.salesLinks).toEqual([]);

    expect(unwrap(await approve(groupId)).status).toBe('applied');
    const [link] = await database.db.select().from(salesLinks).where(eq(salesLinks.slug, 'grouped-offer'));
    expect(link).toMatchObject({ title: 'Renamed offer', revision: 2 });
    expect((await itemsOf(groupId)).map((item) => item.appliedResourceId)).toEqual([link?.id, link?.id]);
  });

  it('deletes the link through its reference and leaves no live link', async () => {
    const groupId = await newGroup();
    const created = await add(groupId, 'sales-link.create', linkFields);
    await add(groupId, 'sales-link.delete', { id: changeProposalReference(created) });

    expect(unwrap(await approve(groupId)).status).toBe('applied');
    const rows = await database.db.select().from(salesLinks).where(eq(salesLinks.slug, 'grouped-offer'));
    expect(rows.every((row) => row.deletedAt !== null)).toBe(true);
  });
});

describe('stable effects when the ids created at approval sort the other way, over the database', () => {
  it('applies a draft deletion of a product whose two prices the group created', async () => {
    let count = 0;
    let descending = false;
    const ids = { nextId: () => { count += 1; return descending ? `id-${String(9000 - count)}` : `id-${String(1000 + count)}`; } };
    const reversing = { ...deps(), ids };
    const groupId = unwrap(await createChangeProposalGroup(keyCtx(), { title: 'Reversing' }, reversing)).id;
    const step = async (operation: ChangeProposalOperation, input: unknown) =>
      unwrap(await submitGroupedChangeProposal(keyCtx(), { groupId, operation, input }, reversing)).items.at(-1)?.id ?? '';
    const created = await step('product.create', TEAPOT);
    const teapot = changeProposalReference(created);
    await step('price.create', { productId: teapot, kind: 'one_time', amountCents: 2500, currency: 'EUR' });
    await step('price.create', { productId: teapot, kind: 'one_time', amountCents: 3500, currency: 'EUR' });
    await step('product.delete-draft', { productId: teapot });
    descending = true;

    const approved = unwrap(await approveChangeProposalGroup(ownerSession, { id: groupId, itemIds: await itemIdsOf(groupId) }, reversing));

    expect(approved.items.map((item) => item.status)).toEqual(['applied', 'applied', 'applied', 'applied']);
    expect(await database.db.select().from(products).where(eq(products.slug, 'teapot'))).toEqual([]);
  });
});

describe('the courses of a group over the database', () => {
  it('takes every course an item names before any item locks a product, so a held course never waits behind a group-held product', async () => {
    await database.db.insert(courses).values({ id: 'course-intro', tenantId: TENANT, name: 'Intro course', description: '', createdAt: NOW }).onConflictDoNothing();
    const groupId = await newGroup();
    await add(groupId, 'product.update', { id: 'mug', title: 'Big mug' });
    await add(groupId, 'product.set-access', { id: 'draft', accessItems: [{ level: 'course', courseId: 'course-intro' }] });
    const holder = await connectedClient();
    const prober = await connectedClient();
    const observer = await connectedClient();
    try {
      await holder.query('begin');
      await holder.query('select id from courses where tenant_id = $1 and id = $2 for update', [TENANT, 'course-intro']);
      const approval = approve(groupId);
      await untilLockWaiters(observer, 1);
      await prober.query('begin');
      const probed = await prober.query('select id from products where tenant_id = $1 and id = $2 for update nowait', [TENANT, 'mug'])
        .then(() => 'free', (cause: unknown) => cause);
      await prober.query('rollback');
      await holder.query('commit');
      expect(probed).toBe('free');
      expect(unwrap(await approval).items.map((item) => item.status)).toEqual(['applied', 'applied']);
    } finally {
      await holder.end();
      await prober.end();
      await observer.end();
    }
    expect((await database.db.select({ accessItems: products.accessItems }).from(products).where(eq(products.id, 'draft')))[0]?.accessItems)
      .toEqual([{ level: 'course', courseId: 'course-intro' }]);
  }, 30_000);
});
