import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { MemberSubscription, Order } from '#core/domain/index.js';
import { COUPON_UNAVAILABLE_MESSAGE, evaluateCouponForCheckout, renewSubscriptionPeriod } from '#core/server/index.js';

import { createCouponRedemptionRepository, createCouponRepository, createProductPriceHistoryRepository } from './coupon-repositories.js';
import {
  createMemberSubscriptionRepository,
  createOrderRepository,
  createPaymentRefundRepository,
  createProductGrantRepository,
  createProductPriceRepository,
} from './repositories.js';
import {
  couponRedemptionEvents,
  couponRedemptions,
  coupons,
  memberEvents,
  memberSubscriptions,
  members,
  orders,
  productGrants,
  productPrices,
  products,
  tenants,
} from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const TENANT = 't-coupon-limits';
const NOW = '2026-03-01T10:00:00.000Z';
const BUYER = 'member-buyer';
const BUYER_EMAIL = 'buyer@example.test';
const OTHER_BUYER = 'member-other';
const PRODUCT = 'studio-course';
const MEMBERSHIP = 'studio-membership';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;

const ids = { nextId: () => `limits-${String(++sequence)}` };
const clock = { nowIso: () => NOW };

const insertCoupon = async (id: string, over: { appliesTo: 'one_time' | 'recurring'; recurringDuration: 'first_invoice' | 'forever'; maxRedemptions: number | null; maxRedemptionsPerMember: number | null }) => {
  await database.db.insert(coupons).values({
    id, tenantId: TENANT, code: id.toUpperCase(), kind: 'amount', value: 500, currency: 'PLN', scope: { kind: 'all' },
    startsAt: null, endsAt: null, status: 'active', partnerLabel: null, stripeCouponId: null, stripePromotionCodeId: null, createdAt: NOW, ...over,
  });
};

const paidOrder = (id: string, couponId: string, over: Partial<Order> = {}): Order => ({
  id, tenantId: TENANT, mode: 'live', memberId: BUYER, productId: PRODUCT, priceId: null, kind: 'one_time', status: 'paid',
  amountCents: 4400, currency: 'PLN', provider: 'stripe', providerObjectIds: { checkoutSession: `cs-${id}` },
  couponId, discountCents: 500, createdAt: NOW, ...over,
});

const claim = (order: Order, limits: { maxRedemptions: number | null; maxRedemptionsPerMember: number | null }, email = BUYER_EMAIL) => {
  const couponId = order.couponId ?? 'missing-coupon';
  return createCouponRedemptionRepository(database.db).createOrderAndClaim(TENANT, {
    order,
    redemption: { id: `redemption-${order.id}`, tenantId: TENANT, couponId, orderId: order.id, memberId: order.memberId, email, discountCents: order.discountCents, createdAt: NOW },
    event: { id: `redemption-event-${order.id}`, tenantId: TENANT, redemptionId: `redemption-${order.id}`, couponId, orderId: order.id, type: 'redeemed', occurredAt: NOW },
    ...limits,
  });
};

const checkoutWith = (code: string, email: string) => evaluateCouponForCheckout(
  TENANT,
  { code, email, productId: PRODUCT, priceId: null, priceKind: 'one_time', amountCents: 4900, currency: 'PLN' },
  { coupons: createCouponRepository(database.db), redemptions: createCouponRedemptionRepository(database.db), priceHistory: createProductPriceHistoryRepository(database.db), clock },
);

const redeemedOrders = async (couponId: string) =>
  (await database.db.select({ orderId: couponRedemptions.orderId }).from(couponRedemptions)
    .where(eq(couponRedemptions.couponId, couponId)).orderBy(asc(couponRedemptions.orderId))).map((row) => row.orderId);

beforeAll(async () => {
  database = await createTestDatabase('together_coupon_limits', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values({ id: TENANT, slug: 'studio', name: 'Studio', createdAt: NOW });
  await database.db.insert(members).values([
    { id: BUYER, tenantId: TENANT, userId: 'user-buyer', email: BUYER_EMAIL, createdAt: NOW },
    { id: OTHER_BUYER, tenantId: TENANT, userId: 'user-other', email: 'other-buyer@example.test', createdAt: NOW },
  ]);
  await database.db.insert(products).values([
    { id: PRODUCT, tenantId: TENANT, slug: PRODUCT, title: 'Studio course', type: 'physical', published: true, everPublished: true, description: '', priceCents: 4900, currency: 'PLN', createdAt: NOW },
    { id: MEMBERSHIP, tenantId: TENANT, slug: MEMBERSHIP, title: 'Studio membership', type: 'membership', published: true, everPublished: true, description: '', priceCents: 2900, currency: 'PLN', createdAt: NOW },
  ]);
});

afterAll(async () => { await database?.close(); });

beforeEach(async () => {
  for (const table of [couponRedemptionEvents, couponRedemptions, memberEvents, memberSubscriptions, productGrants, orders, productPrices, coupons]) {
    await database.db.delete(table);
  }
});

describe('coupon limits over the database', () => {
  it.each([
    ['only a total limit', { maxRedemptions: 1, maxRedemptionsPerMember: null }],
    ['only a per-buyer limit', { maxRedemptions: null, maxRedemptionsPerMember: 1 }],
  ])('keep counting a use whose order is afterwards marked refunded, with %s', async (_label, limits) => {
    await insertCoupon('coupon-once', { appliesTo: 'one_time', recurringDuration: 'first_invoice', ...limits });
    const redemptions = createCouponRedemptionRepository(database.db);

    expect(await claim(paidOrder('order-first', 'coupon-once'), limits)).toBe(true);
    expect(await createPaymentRefundRepository(database.db).markOrderRefunded(TENANT, 'order-first')).toMatchObject({ status: 'refunded' });

    expect(await redemptions.counts(TENANT, 'coupon-once', BUYER_EMAIL)).toEqual({ total: 1, member: 1 });
    expect(await claim(paidOrder('order-second', 'coupon-once'), limits)).toBe(false);
    expect(await redeemedOrders('coupon-once')).toEqual(['order-first']);
    expect(await database.db.select({ id: orders.id }).from(orders).where(eq(orders.id, 'order-second'))).toEqual([]);
  });

  it('count the buyer limit by email when a checkout starts and by member when the paid order is claimed', async () => {
    await insertCoupon('coupon-per-buyer', { appliesTo: 'one_time', recurringDuration: 'first_invoice', maxRedemptions: null, maxRedemptionsPerMember: 1 });
    const limits = { maxRedemptions: null, maxRedemptionsPerMember: 1 };

    expect(await claim(paidOrder('order-first', 'coupon-per-buyer'), limits)).toBe(true);

    expect(await checkoutWith('COUPON-PER-BUYER', 'Buyer@Example.TEST')).toEqual({ ok: false, error: expect.objectContaining({ code: 'validation', message: COUPON_UNAVAILABLE_MESSAGE }) });
    expect(await checkoutWith('COUPON-PER-BUYER', 'other@example.test')).toMatchObject({ ok: true, value: { kind: 'valid', breakdown: { discountCents: 500 } } });
    expect(await claim(paidOrder('order-other-email', 'coupon-per-buyer'), limits, 'other@example.test')).toBe(false);
    expect(await claim(paidOrder('order-other-member', 'coupon-per-buyer', { memberId: OTHER_BUYER }), limits)).toBe(true);
    expect(await redeemedOrders('coupon-per-buyer')).toEqual(['order-first', 'order-other-member']);
  });

  it('refuse a buyer with another address after one use of a coupon whose total and per-buyer limits are both one', async () => {
    const limits = { maxRedemptions: 1, maxRedemptionsPerMember: 1 };
    await insertCoupon('coupon-single', { appliesTo: 'one_time', recurringDuration: 'first_invoice', ...limits });

    expect(await claim(paidOrder('order-first', 'coupon-single'), limits)).toBe(true);

    expect(await checkoutWith('COUPON-SINGLE', 'other-buyer@example.test')).toEqual({ ok: false, error: expect.objectContaining({ code: 'validation', message: COUPON_UNAVAILABLE_MESSAGE }) });
    expect(await claim(paidOrder('order-other-member', 'coupon-single', { memberId: OTHER_BUYER }), limits, 'other-buyer@example.test')).toBe(false);
    expect(await redeemedOrders('coupon-single')).toEqual(['order-first']);
  });

  it('record no use for a forever renewal claimed the way the invoice webhook claims it', async () => {
    const limits = { maxRedemptions: 1, maxRedemptionsPerMember: 1 };
    await insertCoupon('coupon-forever', { appliesTo: 'recurring', recurringDuration: 'forever', ...limits });
    await database.db.insert(productPrices).values({
      id: 'price-monthly', tenantId: TENANT, productId: MEMBERSHIP, kind: 'recurring', interval: 'month', amountCents: 2900, currency: 'PLN', createdAt: NOW,
    });
    const subscription: MemberSubscription = {
      id: 'sub-forever', tenantId: TENANT, mode: 'live', memberId: BUYER, productId: MEMBERSHIP, priceId: 'price-monthly', provider: 'stripe',
      providerSubscriptionId: 'psub-forever', status: 'active', currentPeriodEnd: '2026-04-01T10:00:00.000Z', cancelAtPeriodEnd: false,
      couponId: 'coupon-forever', couponDiscountCents: 500, couponRecurringDuration: 'forever', createdAt: NOW, updatedAt: NOW,
    };
    await createMemberSubscriptionRepository(database.db).create(TENANT, subscription);
    expect(await claim(paidOrder('order-checkout', 'coupon-forever', { productId: MEMBERSHIP, kind: 'recurring', priceId: 'price-monthly', amountCents: 2400 }), limits)).toBe(true);
    const redemptions = createCouponRedemptionRepository(database.db);
    const before = await redemptions.counts(TENANT, 'coupon-forever', BUYER_EMAIL);

    const renewed = await renewSubscriptionPeriod(
      TENANT,
      { subscription, providerObjectIds: { invoice: 'in-renewal', subscription: 'psub-forever' } },
      {
        prices: createProductPriceRepository(database.db),
        orders: createOrderRepository(database.db),
        subscriptions: createMemberSubscriptionRepository(database.db),
        grants: createProductGrantRepository(database.db),
        paymentRefunds: createPaymentRefundRepository(database.db),
        ids,
        clock,
      },
    );
    const claimed = await claim(renewed.order, { maxRedemptions: null, maxRedemptionsPerMember: null });

    expect(before).toEqual({ total: 1, member: 1 });
    expect(renewed.order).toMatchObject({ kind: 'recurring', couponId: 'coupon-forever', discountCents: 500, amountCents: 2400 });
    expect(claimed).toBe(false);
    expect(await redemptions.counts(TENANT, 'coupon-forever', BUYER_EMAIL)).toEqual(before);
    expect(await redeemedOrders('coupon-forever')).toEqual(['order-checkout']);
    expect(await database.db.select({ id: orders.id, couponId: orders.couponId }).from(orders).orderBy(asc(orders.id)))
      .toEqual([{ id: renewed.order.id, couponId: 'coupon-forever' }, { id: 'order-checkout', couponId: 'coupon-forever' }]);
  });
});
