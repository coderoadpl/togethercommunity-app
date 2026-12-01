import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createContentHash } from '#adapters/crypto/content-hash.js';
import { createSecretCrypto } from '#adapters/crypto/secret-crypto.js';
import { createTenantSecretResolver } from '#adapters/crypto/tenant-secret-resolver.js';
import { COUPON_PROPOSAL_CODE_TAKEN, type Identity, type ShopManagementKey } from '#core/domain/index.js';
import {
  approveChangeProposal,
  listChangeProposals,
  shopManagementKeyCapabilities,
  submitChangeProposal,
  updateProduct,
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
import { createCouponRedemptionRepository } from './coupon-repositories.js';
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

const insertLiveCoupon = async (code: string, id = 'coupon-live') => {
  const writer = await connectedClient();
  try {
    await writer.query(INSERT_LIVE_COUPON, [id, TENANT, code, NOW]);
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

const claimOnOtherCoupon = (couponId: string, productId: string) => database.db.transaction(async (tx) => {
  await tx.execute(sql`set local lock_timeout = '10s'`);
  return createCouponRedemptionRepository(tx).createOrderAndClaim(TENANT, {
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
  it.each([
    ['a one-time percent coupon', PERCENT, { code: 'SPRING10', currency: null, recurringDuration: 'first_invoice' }],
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
