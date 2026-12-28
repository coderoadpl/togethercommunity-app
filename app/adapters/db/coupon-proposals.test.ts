import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createContentHash } from '#adapters/crypto/content-hash.js';
import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createTenantSecretResolver } from '#adapters/crypto/tenant-secret-resolver.js';
import { buildCouponCreation, COUPON_PROPOSAL_CODE_TAKEN, couponCreateInputSchema, type Identity, type ShopManagementKey } from '#core/domain/index.js';
import {
  approveChangeProposal,
  archiveCoupon,
  createCoupon,
  listChangeProposals,
  shopManagementKeyCapabilities,
  submitChangeProposal,
  updateProduct,
  type ChangeProposalTransaction,
  type ChangeProposalTransactionScope,
  type Ctx,
  type StorageProvider,
} from '#core/server/index.js';

import { createChangeProposalGroupRepository } from './change-proposal-groups.js';
import { createQuarantinedImageRepository } from './change-proposal-images.js';
import { createChangeProposalOwnerNotifier, createChangeProposalPeopleReader } from './change-proposal-people.js';
import { createChangeProposalTransaction } from './change-proposal-transaction.js';
import {
  createChangeProposalEventRepository,
  createChangeProposalRepository,
  createChangeProposalTargetLabelReader,
} from './change-proposals.js';
import type { Db } from './client.js';
import { createCouponProposalRepository } from './coupon-proposals.js';
import { createCouponRedemptionRepository, createCouponRepository } from './coupon-repositories.js';
import { createKeyDownloadFileRepository } from './key-download-files.js';
import { createProductRepository, createTenantSecretRepository } from './repositories.js';
import {
  changeProposalEvents,
  changeProposals,
  couponEvents,
  couponRedemptionEvents,
  couponRedemptions,
  coupons,
  entityVersions,
  memberEvents,
  members,
  orders,
  products,
  shopManagementKeyEvents,
  shopManagementKeys,
  tenants,
} from './schema.js';
import { createShopManagementKeyRepository } from './shop-management-keys.js';
import { createTestDatabase } from './test-database-name.js';

const TENANT = 't-coupon-proposals';
const NOW = '2026-03-01T10:00:00.000Z';
const OWNER = 'user-owner';
const ISSUER = 'user-issuer';
const KEY_ID = 'key-coupons';
const BUYER = 'member-buyer';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;

const identity = (userId: string): Identity => ({
  userId, email: `${userId}@example.test`, name: userId, emailVerified: true, tenantAccess: 'staff',
  tenantId: TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null, image: null,
  memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
});

const key: ShopManagementKey = {
  id: KEY_ID, tenantId: TENANT, name: 'Coupon agent', keyHash: 'hash-coupons',
  scopes: ['shop:catalog:read', 'shop:coupons:read', 'shop:coupons:write'],
  mode: 'propose', issuedByUserId: ISSUER, createdAt: '2026-02-25T00:00:00.000Z', expiresAt: '2026-03-20T00:00:00.000Z', revokedAt: null,
};

const keyCtx: Ctx = {
  identity: identity(ISSUER),
  capabilities: shopManagementKeyCapabilities(key),
  machineActor: { kind: 'shop_management_key', apiKeyId: KEY_ID, mode: 'propose' },
};

const ownerSession: Ctx = { identity: identity(OWNER) };

const secretCrypto = createSecretCrypto(Buffer.alloc(32, 9).toString('base64'));

const storage: StorageProvider = (() => {
  const refuse = () => { throw new Error('No storage call is expected'); };
  return {
    objectUrl: (_configuration, objectKey) => new URL(`https://storage.example.test/${objectKey}`),
    delete: refuse, list: refuse, getObject: refuse, putObject: refuse, probe: refuse, copyObject: refuse, digestObject: refuse, probeCors: refuse,
    presignPut: refuse, presignGet: refuse, head: refuse, healthcheck: refuse, test: refuse,
  };
})();

const deps = (lockWait: { lockWaitMs?: number } = {}, db: Db = database.db) => {
  const logger = { error: vi.fn<(message: string) => void>() };
  return {
    changeProposalTransaction: createChangeProposalTransaction(db, logger, (connection) =>
      createTenantSecretResolver(createTenantSecretRepository(connection), secretCrypto), lockWait),
    changeProposals: createChangeProposalRepository(db, lockWait),
    changeProposalGroups: createChangeProposalGroupRepository(db, lockWait),
    changeProposalEvents: createChangeProposalEventRepository(db),
    shopManagementKeys: createShopManagementKeyRepository(db),
    changeProposalTargetLabels: createChangeProposalTargetLabelReader(db),
    changeProposalPeople: createChangeProposalPeopleReader(db),
    changeProposalOwnerNotifier: createChangeProposalOwnerNotifier(db, lockWait),
    realtimeBus: { publish: () => undefined },
    quarantinedImages: createQuarantinedImageRepository(db, lockWait),
    keyDownloadFiles: createKeyDownloadFileRepository(db, lockWait),
    secretResolver: createTenantSecretResolver(createTenantSecretRepository(db), secretCrypto),
    contentHash: createContentHash(),
    storage,
    logger,
    ids: { nextId: () => `coupon-proposal-${String(++sequence)}` },
    clock: { nowIso: () => NOW },
  };
};

const brief = { lockWaitMs: 300 };
const waiting = { lockWaitMs: 10_000 };
const busy = { ok: false, error: { code: 'unavailable', details: { retryAfterSeconds: 5 } } };

const PERCENT = { code: 'spring10', kind: 'percent', value: 10, scope: { kind: 'all' }, appliesTo: 'one_time' };
const AMOUNT = { code: 'SAVE-50', kind: 'amount', value: 5_000, currency: 'PLN', scope: { kind: 'products', productIds: ['mug', 'bowl'] }, appliesTo: 'one_time' };
const FIRST_INVOICE = { code: 'FIRST_1', kind: 'percent', value: 50, scope: { kind: 'all' }, appliesTo: 'recurring', recurringDuration: 'first_invoice', maxRedemptions: 10, maxRedemptionsPerMember: 1 };
const FOREVER = { code: 'ALWAYS', kind: 'amount', value: 100, currency: 'EUR', scope: { kind: 'all' }, appliesTo: 'both', recurringDuration: 'forever', startsAt: '2026-04-01T00:00:00Z', endsAt: '2026-05-01T00:00:00Z' };

const propose = (input: unknown, lockWait: { lockWaitMs?: number } = {}) => submitChangeProposal(keyCtx, { operation: 'coupon.create', input }, deps(lockWait));

const submitted = async (input: unknown): Promise<string> => {
  const result = await propose(input);
  if (!result.ok) throw new Error(result.error.message);
  return result.value.id;
};

const approve = (id: string, lockWait: { lockWaitMs?: number } = {}) => approveChangeProposal(ownerSession, { id }, deps(lockWait));

const statusOf = async (id: string) =>
  (await database.db.select({ status: changeProposals.status }).from(changeProposals).where(eq(changeProposals.id, id)))[0]?.status;

const liveCoupons = () => database.db.select().from(coupons).where(eq(coupons.tenantId, TENANT)).orderBy(asc(coupons.code));
const liveCouponEvents = () => database.db.select().from(couponEvents).where(eq(couponEvents.tenantId, TENANT));

const connectedClient = async (): Promise<pg.Client> => {
  const client = new pg.Client({ connectionString: database.url, connectionTimeoutMillis: 10_000 });
  await client.connect();
  return client;
};

const untilLockWaiters = async (observer: pg.Client, count: number): Promise<void> => {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const waiters = await observer.query<{ count: number }>(
      "select count(*)::int as count from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
    );
    if ((waiters.rows[0]?.count ?? 0) >= count) return;
    if (Date.now() > deadline) throw new Error(`Fewer than ${String(count)} sessions started waiting on a lock`);
  }
};

const INSERT_LIVE_COUPON = `insert into coupons (id, tenant_id, code, kind, value, scope, applies_to, created_at)
  values ($1, $2, $3, 'percent', 5, '{"kind":"all"}'::jsonb, 'one_time', $4)`;

const insertLiveCoupon = async (code: string, id = 'coupon-live', tenantId = TENANT) => {
  const writer = await connectedClient();
  try {
    await writer.query(INSERT_LIVE_COUPON, [id, tenantId, code, NOW]);
  } finally {
    await writer.end();
  }
};

const holding = async <T>(statement: string, values: unknown[], work: (observer: pg.Client, blocker: pg.Client) => Promise<T>): Promise<T> => {
  const blocker = await connectedClient();
  const observer = await connectedClient();
  try {
    await blocker.query('begin');
    await blocker.query(statement, values);
    return await work(observer, blocker);
  } finally {
    await blocker.query('rollback');
    await blocker.end();
    await observer.end();
  }
};

const ADVISORY_TRANSACTION_LOCK = 'select pg_advisory_xact_lock(hashtextextended($1, 0))';

const claimOnOtherCoupon = (couponId: string, productId: string, pause = async (): Promise<void> => undefined) => database.db.transaction(async (tx) => {
  await tx.execute(sql`set local lock_timeout = '10s'`);
  const claimed = await createCouponRedemptionRepository(tx).createOrderAndClaim(TENANT, {
    order: {
      mode: 'live', id: 'order-other', tenantId: TENANT, memberId: BUYER, productId, priceId: null, kind: 'one_time', status: 'paid',
      amountCents: 950, currency: 'PLN', provider: 'stripe', providerObjectIds: { checkoutSession: 'provider-other' },
      couponId, discountCents: 50, createdAt: NOW,
    },
    redemption: { id: 'redemption-other', tenantId: TENANT, couponId, orderId: 'order-other', memberId: BUYER, email: 'buyer@example.test', discountCents: 50, createdAt: NOW },
    event: { id: 'redemption-event-other', tenantId: TENANT, redemptionId: 'redemption-other', couponId, orderId: 'order-other', type: 'redeemed', occurredAt: NOW },
    maxRedemptions: 5,
    maxRedemptionsPerMember: 1,
  });
  await pause();
  return claimed;
});

const staffProductEdit = (productId: string, code: string) => database.db.transaction(async (tx) => {
  await tx.execute(sql`set local lock_timeout = '10s'`);
  const edited = await updateProduct(ownerSession, { id: productId, title: 'Edited by staff' }, {
    products: createProductRepository(tx), ids: { nextId: () => `product-version-${String(++sequence)}` }, clock: { nowIso: () => NOW },
  });
  const found = await tx.select({ id: coupons.id }).from(coupons).where(and(eq(coupons.tenantId, TENANT), sql`upper(${coupons.code}) = upper(${code})`));
  return { edited: edited.ok ? edited.value.title : edited.error.code, couponsWithCode: found.length };
});

const insertProduct = async (id: string) => {
  await database.db.insert(products).values({
    id, tenantId: TENANT, slug: id, title: `Title of ${id}`, type: 'physical', published: false, everPublished: false,
    description: '', priceCents: 0, currency: 'EUR', createdAt: NOW,
  });
};

beforeAll(async () => {
  database = await createTestDatabase('together_coupon_proposals', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values({ id: TENANT, slug: 'acme', name: 'Acme', createdAt: NOW });
  await database.db.insert(members).values({ id: BUYER, tenantId: TENANT, userId: 'user-buyer', email: 'buyer@example.test', createdAt: NOW });
});

afterAll(async () => { await database?.close(); });

beforeEach(async () => {
  for (const table of [
    couponRedemptionEvents, couponRedemptions, memberEvents, orders,
    changeProposalEvents, changeProposals, shopManagementKeyEvents, shopManagementKeys, couponEvents, coupons, entityVersions, products,
  ]) {
    await database.db.delete(table);
  }
  await insertProduct('mug');
  await insertProduct('bowl');
  await createShopManagementKeyRepository(database.db).create(TENANT, key, {
    id: `key-event-${String(++sequence)}`, tenantId: TENANT, apiKeyId: KEY_ID, kind: 'created', actorUserId: ISSUER,
    method: null, route: null, resourceId: null, at: key.createdAt,
  });
});

describe('a coupon proposal over the database', () => {
  it.each(['whole_order', 'per_unit'] as const)('rejects a percent coupon carrying %s before either writer inserts a row', async (mode) => {
    const { coupon, event } = buildCouponCreation(TENANT, couponCreateInputSchema.parse(PERCENT), { couponId: 'invalid-mode', eventId: 'invalid-mode-event' }, NOW);
    const invalid = { ...coupon, scope: { kind: 'all' as const, mode } };
    await expect(createCouponRepository(database.db).create(TENANT, invalid, event)).rejects.toThrow('Only fixed-amount coupons can declare a mode');
    await expect(createCouponProposalRepository(database.db).insert(TENANT, invalid, event)).rejects.toThrow('Only fixed-amount coupons can declare a mode');
    expect(await liveCoupons()).toEqual([]);
    expect(await liveCouponEvents()).toEqual([]);
  });

  it.each([
    ['a one-time percent coupon', PERCENT, { code: 'SPRING10', currency: null, recurringDuration: 'first_invoice' }],
    ['a per-unit coupon', { ...AMOUNT, scope: { kind: 'products', productIds: ['bowl', 'mug'], mode: 'per_unit' } }, { currency: 'PLN', scope: { kind: 'products', productIds: ['bowl', 'mug'], mode: 'per_unit' } }],
    ['an explicit whole-order coupon', { ...AMOUNT, scope: { kind: 'all', mode: 'whole_order' } }, { currency: 'PLN', scope: { kind: 'all', mode: 'whole_order' } }],
    ['a one-time amount coupon for two products', AMOUNT, { currency: 'PLN', scope: { kind: 'products', productIds: ['bowl', 'mug'] } }],
    ['a first-invoice subscription coupon', FIRST_INVOICE, { appliesTo: 'recurring', maxRedemptions: 10, maxRedemptionsPerMember: 1 }],
    ['a coupon on every renewal', FOREVER, { recurringDuration: 'forever', startsAt: '2026-04-01T00:00:00.000Z', endsAt: '2026-05-01T00:00:00.000Z' }],
  ])('leaves nothing live for %s at submission and creates the row and its created event on approval', async (_label, input, row) => {
    const id = await submitted(input);
    expect(await liveCoupons()).toEqual([]);
    expect(await liveCouponEvents()).toEqual([]);

    const approved = await approve(id);

    expect(approved).toMatchObject({ ok: true, value: { status: 'applied' } });
    const couponId = approved.ok ? approved.value.appliedResourceId : null;
    expect(await liveCoupons()).toEqual([expect.objectContaining({
      ...row, id: couponId, status: 'active', partnerLabel: null, stripeCouponId: null, stripePromotionCodeId: null, createdAt: NOW,
    })]);
    expect(await liveCouponEvents()).toEqual([expect.objectContaining({ couponId, type: 'created' })]);
  });

  it('refuses a code already used in another case at submission, storing nothing', async () => {
    await insertLiveCoupon('Spring10');
    expect(await propose(PERCENT)).toEqual({ ok: false, error: expect.objectContaining({ code: 'validation', message: COUPON_PROPOSAL_CODE_TAKEN }) });
    expect(await database.db.select().from(changeProposals)).toEqual([]);
    expect((await liveCoupons()).map((coupon) => coupon.code)).toEqual(['Spring10']);
  });

  it('answers a missing scope product as not found at submission and a product gone by approval as stale', async () => {
    expect(await propose({ ...AMOUNT, scope: { kind: 'products', productIds: ['mug', 'missing'] } }))
      .toMatchObject({ ok: false, error: { code: 'not_found', message: 'Product not found' } });
    expect(await database.db.select().from(changeProposals)).toEqual([]);

    const id = await submitted(AMOUNT);
    await database.db.delete(products).where(eq(products.id, 'bowl'));

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await liveCoupons()).toEqual([]);
    expect(await liveCouponEvents()).toEqual([]);
  });

  it('closes the proposal as stale when the code was taken after submission, creating no coupon and no event', async () => {
    const id = await submitted(AMOUNT);
    await insertLiveCoupon('save-50');

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect((await liveCoupons()).map((coupon) => coupon.id)).toEqual(['coupon-live']);
    expect(await liveCouponEvents()).toEqual([]);
  });

  it('closes a stored row with an empty effect as stale when its code is taken, whatever the effect says', async () => {
    const id = await submitted(AMOUNT);
    await database.db.update(changeProposals).set({ effect: {} }).where(eq(changeProposals.id, id));
    await insertLiveCoupon('save-50');

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect(await database.db.select({ status: changeProposals.status, appliedResourceId: changeProposals.appliedResourceId })
      .from(changeProposals).where(eq(changeProposals.id, id))).toEqual([{ status: 'stale', appliedResourceId: null }]);
    expect((await liveCoupons()).map((coupon) => coupon.id)).toEqual(['coupon-live']);
    expect(await liveCouponEvents()).toEqual([]);
  });
});

describe('the scope products an owner reads beside a proposed coupon', () => {
  it('reads the current titles in one workspace-filtered batch and names a removed product by its id', async () => {
    await insertProduct('cup');
    await database.db.update(products).set({ title: 'Same title' }).where(inArray(products.id, ['mug', 'bowl']));
    await submitted({ ...AMOUNT, scope: { kind: 'products', productIds: ['mug', 'bowl', 'cup'] } });
    await submitted({ ...PERCENT, scope: { kind: 'products', productIds: ['mug'] } });
    await database.db.update(products).set({ title: 'Renamed mug' }).where(eq(products.id, 'mug'));
    await database.db.delete(products).where(eq(products.id, 'cup'));
    await database.db.insert(tenants).values({ id: 't-coupon-other', slug: 'studio', name: 'Studio', createdAt: NOW }).onConflictDoNothing();
    await database.db.insert(products).values({
      id: 'cup', tenantId: 't-coupon-other', slug: 'cup', title: 'Another workspace cup', type: 'physical', description: '', priceCents: 0, currency: 'EUR', createdAt: NOW,
    }).onConflictDoNothing();
    const reader = createChangeProposalTargetLabelReader(database.db);
    const labels = vi.fn(reader.labels);

    const listed = await listChangeProposals(ownerSession, {}, { ...deps(), changeProposalTargetLabels: { ...reader, labels } });

    expect(labels).toHaveBeenCalledTimes(1);
    expect(listed.ok ? listed.value.proposals.map((proposal) => proposal.scopeProducts) : listed.error).toEqual(expect.arrayContaining([
      [{ id: 'bowl', title: 'Same title' }, { id: 'cup', title: null }, { id: 'mug', title: 'Renamed mug' }],
      [{ id: 'mug', title: 'Renamed mug' }],
    ]));
  });
});

describe('a coupon proposal racing a coupon with the same code', () => {
  it('refuses the submission with the fixed message when the competing coupon commits while it waits', async () => {
    const result = await holding(INSERT_LIVE_COUPON, ['coupon-race', TENANT, 'save-50', NOW], async (observer, blocker) => {
      const submission = propose(AMOUNT, waiting);
      await untilLockWaiters(observer, 1);
      await blocker.query('commit');
      await blocker.query('begin');
      return submission;
    });

    expect(result).toEqual({ ok: false, error: expect.objectContaining({ code: 'validation', message: COUPON_PROPOSAL_CODE_TAKEN }) });
    expect(await database.db.select().from(changeProposals)).toEqual([]);
    expect((await liveCoupons()).map((coupon) => coupon.id)).toEqual(['coupon-race']);
  }, 30_000);

  it('answers busy when the competing coupon is held past the bound at submission, storing nothing', async () => {
    const result = await holding(INSERT_LIVE_COUPON, ['coupon-race', TENANT, 'save-50', NOW], () => propose(AMOUNT, brief));

    expect(result).toMatchObject(busy);
    expect(await database.db.select().from(changeProposals)).toEqual([]);
    expect(await liveCoupons()).toEqual([]);
  }, 30_000);

  it('closes the proposal as stale when the competing coupon commits while the approval waits', async () => {
    const id = await submitted(AMOUNT);

    const result = await holding(INSERT_LIVE_COUPON, ['coupon-race', TENANT, 'save-50', NOW], async (observer, blocker) => {
      const approval = approve(id, waiting);
      await untilLockWaiters(observer, 1);
      await blocker.query('commit');
      await blocker.query('begin');
      return approval;
    });

    expect(result).toMatchObject({ ok: true, value: { status: 'stale' } });
    expect((await liveCoupons()).map((coupon) => coupon.id)).toEqual(['coupon-race']);
    expect(await liveCouponEvents()).toEqual([]);
  }, 30_000);

  it('answers busy and keeps the proposal pending when the competing coupon is held past the bound at approval, then applies once it is gone', async () => {
    const id = await submitted(AMOUNT);

    expect(await holding(INSERT_LIVE_COUPON, ['coupon-race', TENANT, 'save-50', NOW], () => approve(id, brief))).toMatchObject(busy);
    expect(await statusOf(id)).toBe('pending');
    expect(await liveCoupons()).toEqual([]);

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'applied' } });
    expect((await liveCoupons()).map((coupon) => coupon.code)).toEqual(['SAVE-50']);
  }, 30_000);
});

describe('two approvals of proposals for one code', () => {
  it('apply exactly one and close the other as stale, with one coupon and one creation event', async () => {
    const first = await submitted(AMOUNT);
    const second = await submitted({ ...AMOUNT, code: 'save-50' });

    const decided = await holding(ADVISORY_TRANSACTION_LOCK, [`change-proposal-transaction:${TENANT}`], async (observer, blocker) => {
      const approvals = Promise.all([approve(first, waiting), approve(second, waiting)]);
      await untilLockWaiters(observer, 2);
      await blocker.query('commit');
      await blocker.query('begin');
      return approvals;
    });

    expect(decided.map((result) => result.ok ? result.value.status : result.error.code).sort()).toEqual(['applied', 'stale']);
    expect([await statusOf(first), await statusOf(second)].sort()).toEqual(['applied', 'stale']);
    expect((await liveCoupons()).map((coupon) => coupon.code)).toHaveLength(1);
    expect(await liveCouponEvents()).toHaveLength(1);
  }, 30_000);
});

describe('the scope products of a coupon proposal', () => {
  it.each([
    ['a product row locked for an update', 'select id from products where tenant_id = $1 and id = $2 for update'],
    ['a product row locked for a non-key update', 'select id from products where tenant_id = $1 and id = $2 for no key update'],
  ])('are locked for share, so %s makes the submission and the approval answer busy', async (_label, statement) => {
    expect(await holding(statement, [TENANT, 'bowl'], () => propose(AMOUNT, brief))).toMatchObject(busy);
    expect(await database.db.select().from(changeProposals)).toEqual([]);

    const id = await submitted(AMOUNT);
    expect(await holding(statement, [TENANT, 'bowl'], () => approve(id, brief))).toMatchObject(busy);
    expect(await statusOf(id)).toBe('pending');
    expect(await liveCoupons()).toEqual([]);
  }, 30_000);

  it('keep the staff product update, with its version, waiting until the approval commits while a claim on another coupon finishes', async () => {
    const id = await submitted(AMOUNT);
    await insertLiveCoupon('OTHER-5', 'coupon-other');

    const outcome = await holding(INSERT_LIVE_COUPON, ['coupon-race', TENANT, 'save-50', NOW], async (observer, blocker) => {
      const approval = approve(id, waiting);
      await untilLockWaiters(observer, 1);
      const edit = staffProductEdit('bowl', 'save-50');
      await untilLockWaiters(observer, 2);
      const claimed = await claimOnOtherCoupon('coupon-other', 'mug');
      await blocker.query('rollback');
      await blocker.query('begin');
      return { claimed, approved: await approval, edited: await edit };
    });

    expect(outcome).toEqual({
      claimed: true,
      approved: expect.objectContaining({ ok: true, value: expect.objectContaining({ status: 'applied' }) }),
      edited: { edited: 'Edited by staff', couponsWithCode: 1 },
    });
    expect((await liveCoupons()).map((coupon) => coupon.code)).toEqual(['OTHER-5', 'SAVE-50']);
    expect(await database.db.select({ tenantId: products.tenantId, title: products.title }).from(products).where(eq(products.id, 'bowl')))
      .toEqual([{ tenantId: TENANT, title: 'Edited by staff' }]);
    expect(await database.db.select({ tenantId: entityVersions.tenantId, entityKind: entityVersions.entityKind, entityId: entityVersions.entityId, payload: entityVersions.payload }).from(entityVersions))
      .toEqual([{ tenantId: TENANT, entityKind: 'product', entityId: 'bowl', payload: expect.objectContaining({ title: 'Title of bowl' }) }]);
    expect(await database.db.select({ tenantId: couponRedemptions.tenantId, id: couponRedemptions.id }).from(couponRedemptions)).toEqual([{ tenantId: TENANT, id: 'redemption-other' }]);
  }, 30_000);

  it('lets another share lock on the same products through, so two proposals naming them both apply', async () => {
    const first = await submitted(AMOUNT);
    const second = await submitted({ ...AMOUNT, code: 'SAVE-60' });
    const result = await holding('select id from products where tenant_id = $1 and id in ($2, $3) for share', [TENANT, 'bowl', 'mug'], async () => [
      await approve(first, brief),
      await approve(second, brief),
    ]);
    expect(result).toEqual([
      expect.objectContaining({ ok: true, value: expect.objectContaining({ status: 'applied' }) }),
      expect.objectContaining({ ok: true, value: expect.objectContaining({ status: 'applied' }) }),
    ]);
    expect((await liveCoupons()).map((coupon) => coupon.code)).toEqual(['SAVE-50', 'SAVE-60']);
  }, 30_000);
});

describe('a coupon archive proposal over the database', () => {
  const OTHER_TENANT = 't-coupon-other';
  const LOCK_COUPON = 'select id from coupons where tenant_id = $1 and id = $2 for update';
  const applied = { ok: true, value: { status: 'applied', appliedResourceId: 'coupon-live' } };

  const proposeArchive = (lockWait: { lockWaitMs?: number } = {}, couponId = 'coupon-live') =>
    submitChangeProposal(keyCtx, { operation: 'coupon.archive', input: { couponId } }, deps(lockWait));

  const submittedArchive = async (): Promise<string> => {
    const result = await proposeArchive();
    if (!result.ok) throw new Error(result.error.message);
    return result.value.id;
  };

  const couponRow = (tenantId: string, id: string) =>
    database.db.select().from(coupons).where(and(eq(coupons.tenantId, tenantId), eq(coupons.id, id)));

  const couponEventsOf = (tenantId: string, couponId: string) => database.db
    .select({ tenantId: couponEvents.tenantId, couponId: couponEvents.couponId, type: couponEvents.type })
    .from(couponEvents).where(and(eq(couponEvents.tenantId, tenantId), eq(couponEvents.couponId, couponId)));

  const redemptionsOf = (tenantId: string, couponId: string) => database.db
    .select({ tenantId: couponRedemptions.tenantId, id: couponRedemptions.id })
    .from(couponRedemptions).where(and(eq(couponRedemptions.tenantId, tenantId), eq(couponRedemptions.couponId, couponId)));

  const latch = () => {
    let arrive = (): void => undefined;
    let release = (): void => undefined;
    const arrived = new Promise<void>((resolve) => { arrive = () => resolve(); });
    const released = new Promise<void>((resolve) => { release = () => resolve(); });
    return { arrived, release: () => release(), pause: async () => { arrive(); await released; } };
  };

  const pausingArchive = (pause: () => Promise<void>) => {
    const real = deps(waiting);
    const pausing = (scope: ChangeProposalTransactionScope): ChangeProposalTransactionScope => ({
      ...scope,
      repositories: {
        ...scope.repositories,
        coupons: {
          ...scope.repositories.coupons,
          archive: async (tenantId, couponId, event) => {
            await pause();
            return scope.repositories.coupons.archive(tenantId, couponId, event);
          },
        },
      },
      savepoint: (operation) => scope.savepoint((nested) => operation(pausing(nested))),
    });
    const transaction = real.changeProposalTransaction;
    const paused: ChangeProposalTransaction = { ...transaction, run: (tenantId, operation, options) => transaction.run(tenantId, (scope) => operation(pausing(scope)), options) };
    return { ...real, changeProposalTransaction: paused };
  };

  beforeEach(async () => {
    await insertLiveCoupon('SPRING10');
    await database.db.update(coupons).set({ stripeCouponId: 'stripe-coupon-1', stripePromotionCodeId: 'stripe-promo-1' })
      .where(and(eq(coupons.tenantId, TENANT), eq(coupons.id, 'coupon-live')));
    await database.db.insert(tenants).values({ id: OTHER_TENANT, slug: 'studio', name: 'Studio', createdAt: NOW }).onConflictDoNothing();
    await insertLiveCoupon('SPRING10', 'coupon-neighbour', OTHER_TENANT);
  });

  it('changes only the status of the coupon of its own workspace on approval, with one archived event and no use', async () => {
    const [before] = await couponRow(TENANT, 'coupon-live');
    const neighbour = await couponRow(OTHER_TENANT, 'coupon-neighbour');
    const id = await submittedArchive();
    expect(await couponRow(TENANT, 'coupon-live')).toEqual([before]);

    expect(await approve(id)).toMatchObject(applied);

    expect(await couponRow(TENANT, 'coupon-live')).toEqual([{ ...before, status: 'archived' }]);
    expect(await couponRow(OTHER_TENANT, 'coupon-neighbour')).toEqual(neighbour);
    expect(await couponEventsOf(TENANT, 'coupon-live')).toEqual([{ tenantId: TENANT, couponId: 'coupon-live', type: 'archived' }]);
    expect(await couponEventsOf(OTHER_TENANT, 'coupon-neighbour')).toEqual([]);
    expect(await redemptionsOf(TENANT, 'coupon-live')).toEqual([]);
  });

  it.each([
    ['coupon.create', 'a group alone', 'group-spring', null],
    ['coupon.create', 'a position alone', null, 1],
    ['coupon.create', 'a group and a position', 'group-spring', 1],
    ['coupon.archive', 'a group alone', 'group-spring', null],
    ['coupon.archive', 'a position alone', null, 1],
    ['coupon.archive', 'a group and a position', 'group-spring', 1],
  ] as const)('refuses a %s proposal carrying %s at the single-proposal store, writing no proposal and no event', async (operation, _label, groupId, groupPosition) => {
    const repository = createChangeProposalRepository(database.db);
    const stored = await repository.findById(TENANT, operation === 'coupon.create' ? await submitted({ ...PERCENT, code: 'GROUPED10' }) : await submittedArchive());
    if (stored === null) throw new Error('No stored proposal');
    const proposalsBefore = await database.db.select().from(changeProposals);
    const eventsBefore = await database.db.select().from(changeProposalEvents);
    const event = { id: 'event-grouped', actorUserId: null, apiKeyId: KEY_ID, note: null, at: NOW };

    expect(await repository.create(TENANT, { ...stored, id: 'grouped-coupon', groupId, groupPosition }, event, NOW))
      .toEqual({ kind: 'coupon_in_group' });

    expect(await database.db.select().from(changeProposals)).toEqual(proposalsBefore);
    expect(await database.db.select().from(changeProposalEvents)).toEqual(eventsBefore);
  });

  it('closes as stale once staff archived the coupon first, then refuses a new archive, and the code stays taken', async () => {
    const id = await submittedArchive();
    const staff = { coupons: createCouponRepository(database.db), products: createProductRepository(database.db), ids: { nextId: () => `staff-${String(++sequence)}` }, clock: { nowIso: () => NOW } };
    expect(await archiveCoupon(ownerSession, { id: 'coupon-live' }, staff)).toMatchObject({ ok: true });

    expect(await approve(id)).toMatchObject({ ok: true, value: { status: 'stale', appliedResourceId: null } });
    expect(await couponEventsOf(TENANT, 'coupon-live')).toEqual([{ tenantId: TENANT, couponId: 'coupon-live', type: 'archived' }]);
    expect(await proposeArchive()).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid coupon archive: it would change nothing the owner can see' } });
    expect(await proposeArchive({}, 'coupon-neighbour')).toMatchObject({ ok: false, error: { code: 'not_found', message: 'Coupon not found' } });
    expect(await createCoupon(ownerSession, couponCreateInputSchema.parse({ code: 'spring10', kind: 'percent', value: 5, scope: { kind: 'all' }, appliesTo: 'one_time' }), staff))
      .toMatchObject({ ok: false, error: { code: 'validation', message: 'A coupon with this code already exists' } });
    expect(await propose(PERCENT)).toMatchObject({ ok: false, error: { code: 'validation', message: COUPON_PROPOSAL_CODE_TAKEN } });
    expect(Object.keys(createCouponRepository(database.db)).sort()).toEqual(['archive', 'cacheStripeIds', 'create', 'findByCode', 'findById']);
    expect((await couponRow(TENANT, 'coupon-live')).map((row) => row.status)).toEqual(['archived']);
  });

  it('answers busy at submission and keeps the proposal pending at approval while the coupon is held past the bound', async () => {
    expect(await holding(LOCK_COUPON, [TENANT, 'coupon-live'], () => proposeArchive(brief))).toMatchObject(busy);
    expect(await database.db.select().from(changeProposals).where(eq(changeProposals.tenantId, TENANT))).toEqual([]);

    const id = await submittedArchive();
    expect(await holding(LOCK_COUPON, [TENANT, 'coupon-live'], () => approve(id, brief))).toMatchObject(busy);
    expect(await statusOf(id)).toBe('pending');
    expect((await couponRow(TENANT, 'coupon-live')).map((row) => row.status)).toEqual(['active']);
    expect(await couponEventsOf(TENANT, 'coupon-live')).toEqual([]);
  }, 30_000);

  it.each([
    ['a claim holds the coupon first', 'claim'],
    ['the approval holds the coupon first', 'approval'],
  ])('lets both finish without a deadlock when %s, archiving the coupon and keeping the use the claim recorded', async (_label, first) => {
    const id = await submittedArchive();
    const observer = await connectedClient();
    const gate = latch();
    try {
      const outcome = first === 'claim'
        ? await (async () => {
          const claim = claimOnOtherCoupon('coupon-live', 'mug', gate.pause);
          await gate.arrived;
          const approval = approve(id, waiting);
          await untilLockWaiters(observer, 1);
          gate.release();
          return { claimed: await claim, approved: await approval };
        })()
        : await (async () => {
          const approval = approveChangeProposal(ownerSession, { id }, pausingArchive(gate.pause));
          await gate.arrived;
          const claim = claimOnOtherCoupon('coupon-live', 'mug');
          await untilLockWaiters(observer, 1);
          gate.release();
          return { approved: await approval, claimed: await claim };
        })();
      expect(outcome).toMatchObject({ claimed: true, approved: applied });
    } finally {
      gate.release();
      await observer.end();
    }
    expect((await couponRow(TENANT, 'coupon-live')).map((row) => row.status)).toEqual(['archived']);
    expect(await couponEventsOf(TENANT, 'coupon-live')).toEqual([{ tenantId: TENANT, couponId: 'coupon-live', type: 'archived' }]);
    expect(await redemptionsOf(TENANT, 'coupon-live')).toEqual([{ tenantId: TENANT, id: 'redemption-other' }]);
  }, 30_000);
});
