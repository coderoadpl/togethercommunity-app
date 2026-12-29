import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Coupon, CouponCheckoutSession, CouponEvent, CouponRedemption, CouponRedemptionEvent, Order } from '#core/domain/index.js';

import {
  createCouponCheckoutSessionRepository,
  createCouponRedemptionRepository,
  createCouponRepository,
  createCouponStatsRepository,
  createProductPriceHistoryRepository,
} from './coupon-repositories.js';
import {
  couponCheckoutSessions,
  couponEvents,
  couponRedemptionEvents,
  couponRedemptions,
  coupons,
  memberEvents,
  members,
  orders,
  productPriceHistory,
  productPrices,
  products,
  tenants,
} from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const ACME = 'tenant-acme';
const STUDIO = 'tenant-studio';
const WORKSPACES = [STUDIO, ACME] as const;
type Workspace = (typeof WORKSPACES)[number];
const NOW = '2026-12-01T10:00:00.000Z';
const WINDOW = { since: '2026-11-15T00:00:00.000Z', through: '2026-12-15T00:00:00.000Z' };
const SHARED_CODE = 'SHARED';
const MEMBER = 'member';
const EMAIL = 'buyer@example.test';
const PRODUCT = 'product';
const CURRENCY = { [ACME]: 'PLN', [STUDIO]: 'EUR' } as const;

let database: Awaited<ReturnType<typeof createTestDatabase>>;

const coupon = (tenantId: Workspace, over: Partial<Coupon> = {}): Coupon => ({
  id: `coupon-${tenantId}`, tenantId, code: SHARED_CODE, kind: 'percent', value: 10, currency: null, scope: { kind: 'all' },
  appliesTo: 'both', recurringDuration: 'first_invoice', startsAt: null, endsAt: null, maxRedemptions: null, maxRedemptionsPerMember: null,
  status: 'active', partnerLabel: null, stripeCouponId: null, stripePromotionCodeId: null, createdAt: NOW, ...over,
});

const couponEvent = (tenantId: Workspace, couponId: string, type: CouponEvent['type']): CouponEvent => ({
  id: `event-${type}`, tenantId, couponId, type, occurredAt: NOW,
});

const order = (tenantId: Workspace, id: string, over: Partial<Order> = {}): Order => ({
  id, tenantId, mode: 'live', memberId: MEMBER, productId: PRODUCT, priceId: null, kind: 'one_time', status: 'paid', paidAt: NOW,
  amountCents: 900, currency: 'PLN', provider: 'stripe', providerObjectIds: { checkoutSession: `cs-${id}` },
  couponId: `coupon-${ACME}`, discountCents: 100, createdAt: NOW, ...over,
});

const session = (tenantId: Workspace, id: string, over: Partial<CouponCheckoutSession> = {}): CouponCheckoutSession => ({
  id, tenantId, couponId: `coupon-${ACME}`, providerSessionId: null, memberEmail: EMAIL, productId: PRODUCT, priceId: null,
  originalCents: 1000, discountCents: 100, finalCents: 900, currency: 'PLN', startedAt: NOW, ...over,
});

const redemption = (tenantId: Workspace, orderId: string, couponId = `coupon-${ACME}`): CouponRedemption => ({
  id: `redemption-${orderId}`, tenantId, couponId, orderId, memberId: MEMBER, email: EMAIL, discountCents: 100, createdAt: NOW,
});

const redemptionEvent = (tenantId: Workspace, orderId: string, couponId = `coupon-${ACME}`): CouponRedemptionEvent => ({
  id: `redemption-event-${orderId}`, tenantId, redemptionId: `redemption-${orderId}`, couponId, orderId, type: 'redeemed', occurredAt: NOW,
});

const storedCoupon = async (id: string) => (await database.db.select().from(coupons).where(eq(coupons.id, id)))[0];

beforeAll(async () => {
  database = await createTestDatabase('together_coupon_workspace_scope', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values(WORKSPACES.map((id) => ({ id, slug: id, name: id, createdAt: NOW })));
  await database.db.insert(members).values(WORKSPACES.map((tenantId) => ({
    id: MEMBER, tenantId, userId: `user-${tenantId}`, email: EMAIL, createdAt: NOW,
  })));
  await database.db.insert(products).values(WORKSPACES.map((tenantId) => ({
    id: PRODUCT, tenantId, slug: PRODUCT, type: 'course' as const, title: 'Course', description: '', priceCents: 1000, currency: CURRENCY[tenantId], createdAt: NOW,
  })));
});

afterAll(async () => { await database?.close(); });

beforeEach(async () => {
  for (const table of [couponRedemptionEvents, couponRedemptions, couponCheckoutSessions, couponEvents, memberEvents, orders, coupons]) {
    await database.db.delete(table);
  }
  await database.db.insert(coupons).values(WORKSPACES.map((tenantId) => coupon(tenantId)));
});

describe('coupons of two workspaces', () => {
  it.each(WORKSPACES)('resolves a code used by both workspaces to the coupon of %s', async (tenantId) => {
    expect(await createCouponRepository(database.db).findByCode(tenantId, SHARED_CODE)).toMatchObject({ id: `coupon-${tenantId}`, tenantId });
  });

  it('does not find a coupon of the other workspace by id', async () => {
    expect(await createCouponRepository(database.db).findById(ACME, `coupon-${STUDIO}`)).toBeNull();
  });

  it('stores a created coupon and its event in the calling workspace', async () => {
    const created = await createCouponRepository(database.db).create(
      ACME, coupon(STUDIO, { id: 'coupon-new', code: 'NEW' }), couponEvent(STUDIO, 'coupon-new', 'created'),
    );

    expect(created).toMatchObject({ id: 'coupon-new', tenantId: ACME });
    expect(await storedCoupon('coupon-new')).toMatchObject({ tenantId: ACME });
    expect(await database.db.select().from(couponEvents)).toEqual([expect.objectContaining({ id: 'event-created', tenantId: ACME })]);
  });

  it('does not archive a coupon of the other workspace', async () => {
    const id = `coupon-${STUDIO}`;

    expect(await createCouponRepository(database.db).archive(ACME, id, couponEvent(ACME, id, 'archived'))).toBeNull();

    expect(await storedCoupon(id)).toMatchObject({ status: 'active' });
    expect(await database.db.select().from(couponEvents)).toEqual([]);
  });

  it('stores the archive event in the calling workspace', async () => {
    const id = `coupon-${ACME}`;

    expect(await createCouponRepository(database.db).archive(ACME, id, couponEvent(STUDIO, id, 'archived'))).toMatchObject({ status: 'archived' });

    expect(await database.db.select().from(couponEvents)).toEqual([expect.objectContaining({ id: 'event-archived', tenantId: ACME })]);
  });

  it('neither caches provider ids on a coupon of the other workspace nor returns it', async () => {
    const id = `coupon-${STUDIO}`;

    expect(await createCouponRepository(database.db).cacheStripeIds(ACME, id, { stripeCouponId: 'co', stripePromotionCodeId: 'promo' })).toBeNull();

    expect(await storedCoupon(id)).toMatchObject({ stripeCouponId: null, stripePromotionCodeId: null });
  });
});

describe('coupon checkout sessions of two workspaces', () => {
  const storedSessions = () => database.db.select().from(couponCheckoutSessions);

  it('stores a session in the calling workspace', async () => {
    await createCouponCheckoutSessionRepository(database.db).create(ACME, session(STUDIO, 'session'));

    expect(await storedSessions()).toEqual([expect.objectContaining({ id: 'session', tenantId: ACME })]);
  });

  it('does not attach a provider session to a session of the other workspace', async () => {
    await database.db.insert(couponCheckoutSessions).values(session(STUDIO, 'session'));

    await createCouponCheckoutSessionRepository(database.db).attachProviderSession(ACME, 'session', 'cs-attached');

    expect(await storedSessions()).toEqual([expect.objectContaining({ id: 'session', providerSessionId: null })]);
  });
});

describe('coupon redemptions of two workspaces', () => {
  const claimInput = (tenantId: Workspace, orderId: string, couponId = `coupon-${ACME}`) => ({
    order: order(tenantId, orderId, { couponId }),
    redemption: redemption(tenantId, orderId, couponId),
    event: redemptionEvent(tenantId, orderId, couponId),
  });

  const redeemInStudio = async () => {
    await database.db.insert(orders).values(order(STUDIO, 'order-studio'));
    await database.db.insert(couponRedemptions).values(redemption(STUDIO, 'order-studio'));
  };

  it('does not count a use recorded in the other workspace', async () => {
    await redeemInStudio();

    expect(await createCouponRedemptionRepository(database.db).counts(ACME, `coupon-${ACME}`, EMAIL)).toEqual({ total: 0, member: 0 });
  });

  it('does not count a use recorded in the other workspace against the limits of a claim', async () => {
    await redeemInStudio();

    expect(await createCouponRedemptionRepository(database.db).createOrderAndClaim(ACME, {
      ...claimInput(ACME, 'order-acme'), maxRedemptions: 1, maxRedemptionsPerMember: 1,
    })).toBe(true);
  });

  it('stores the order, purchase event, redemption and redemption event of a claim in the calling workspace', async () => {
    expect(await createCouponRedemptionRepository(database.db).createOrderAndClaim(ACME, {
      ...claimInput(STUDIO, 'order-acme'), maxRedemptions: null, maxRedemptionsPerMember: null,
    })).toBe(true);

    expect(await database.db.select().from(orders)).toEqual([expect.objectContaining({ id: 'order-acme', tenantId: ACME })]);
    expect(await database.db.select().from(memberEvents)).toEqual([expect.objectContaining({ id: 'purchase:order-acme', tenantId: ACME })]);
    expect(await database.db.select().from(couponRedemptions)).toEqual([expect.objectContaining({ id: 'redemption-order-acme', tenantId: ACME })]);
    expect(await database.db.select().from(couponRedemptionEvents)).toEqual([
      expect.objectContaining({ id: 'redemption-event-order-acme', tenantId: ACME }),
    ]);
  });

  it('does not wait for a coupon row locked by the other workspace', async () => {
    const couponId = `coupon-${STUDIO}`;
    const claimed = await database.db.transaction(async (holder) => {
      await holder.select({ id: coupons.id }).from(coupons).where(eq(coupons.id, couponId)).for('update');
      return database.db.transaction(async (claimant) => {
        await claimant.execute(sql`set local lock_timeout = '1s'`);
        return createCouponRedemptionRepository(claimant).createOrderAndClaim(ACME, {
          ...claimInput(ACME, 'order-acme', couponId), maxRedemptions: 0, maxRedemptionsPerMember: null,
        });
      });
    });

    expect(claimed).toBe(false);
  });
});

describe('price history of one product id in two workspaces', () => {
  const lowest = (tenantId: Workspace, priceId: string | null) => createProductPriceHistoryRepository(database.db)
    .lowestSince(tenantId, { productId: PRODUCT, priceId, currentAmountCents: 1000, ...WINDOW });

  beforeAll(async () => {
    const price = { productId: PRODUCT, kind: 'one_time' as const, createdAt: NOW };
    await database.db.insert(productPrices).values([
      { ...price, id: 'studio-eur', tenantId: STUDIO, amountCents: 700, currency: 'EUR' },
      { ...price, id: 'acme-pln', tenantId: ACME, amountCents: 500, currency: 'PLN' },
      { ...price, id: 'acme-eur', tenantId: ACME, amountCents: 300, currency: 'EUR' },
    ]);
    await database.db.insert(productPriceHistory).values({
      tenantId: ACME, productId: PRODUCT, priceId: 'studio-eur', amountCents: 100, effectiveFrom: NOW,
    });
  });

  it.each([[ACME, 500], [STUDIO, 700]] as const)('reads the product currency of %s', async (tenantId, amountCents) => {
    expect(await lowest(tenantId, null)).toBe(amountCents);
  });

  it('does not take the currency from a price of the other workspace', async () => {
    expect(await lowest(ACME, 'studio-eur')).toBe(1000);
  });

  it('ignores a history row that names a price of the other workspace', async () => {
    expect(await lowest(ACME, 'acme-eur')).toBe(300);
  });
});

describe('coupon statistics of two workspaces', () => {
  const statistics = () => createCouponStatsRepository(database.db).list(ACME, { ...WINDOW, limit: 10 });

  it('lists only the coupons of the calling workspace', async () => {
    expect(await createCouponStatsRepository(database.db).listOptions(ACME)).toEqual([{ id: `coupon-${ACME}`, code: SHARED_CODE, status: 'active' }]);
    expect((await statistics()).items.map((item) => item.coupon.id)).toEqual([`coupon-${ACME}`]);
  });

  it('leaves out redemptions, sessions and orders of the other workspace that name the same coupon', async () => {
    await database.db.insert(orders).values([order(ACME, 'acme-paid'), order(STUDIO, 'studio-paid', { amountCents: 5000, discountCents: 700 })]);
    await database.db.insert(couponRedemptions).values([redemption(ACME, 'acme-paid'), redemption(STUDIO, 'studio-paid')]);
    await database.db.insert(couponCheckoutSessions).values([
      session(ACME, 'acme-converted', { providerSessionId: 'cs-acme-paid' }),
      session(ACME, 'acme-open', { providerSessionId: 'cs-acme-open' }),
      session(STUDIO, 'studio-converted', { providerSessionId: 'cs-studio-paid' }),
    ]);

    expect((await statistics()).items).toEqual([{
      coupon: coupon(ACME),
      redemptions: 1,
      sessionsWithCode: 2,
      conversionRate: 0.5,
      grossAttributed: [{ currency: 'PLN', amountCents: 900 }],
      discountGiven: [{ currency: 'PLN', amountCents: 100 }],
      timeSeries: [{ date: '2026-12-01', currency: 'PLN', redemptions: 1, grossAttributedCents: 900, discountGivenCents: 100 }],
    }]);
  });

  it('does not convert a session with an order of the other workspace that has the same provider session', async () => {
    await database.db.insert(orders).values(order(STUDIO, 'studio-paid', { providerObjectIds: { checkoutSession: 'cs-shared' } }));
    await database.db.insert(couponCheckoutSessions).values(session(ACME, 'acme-open', { providerSessionId: 'cs-shared' }));

    expect((await statistics()).items).toEqual([expect.objectContaining({ sessionsWithCode: 1, conversionRate: 0 })]);
  });
});
