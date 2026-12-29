import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Order } from '#core/domain/index.js';

import type { Db } from './client.js';
import { createCouponRedemptionRepository } from './coupon-repositories.js';
import { createOrderRepository } from './repositories.js';
import { couponRedemptionEvents, couponRedemptions, coupons, memberEvents, members, orders, products, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const ACME = 'tenant-acme';
const STUDIO = 'tenant-studio';
const NOW = '2026-12-01T10:00:00.000Z';
const MEMBER = 'member';
const EMAIL = 'buyer@example.test';
const PRODUCT = 'product';
const ACME_COUPON = 'coupon-acme';
const STUDIO_COUPON = 'coupon-studio';
const UNLIMITED = { maxRedemptions: null, maxRedemptionsPerMember: null };
const UNREACHED_LIMITS = { maxRedemptions: 5, maxRedemptionsPerMember: 5 };

let database: Awaited<ReturnType<typeof createTestDatabase>>;

const paidOrder = (id: string, couponId: string | null): Order => ({
  id, tenantId: ACME, mode: 'live', memberId: MEMBER, productId: PRODUCT, priceId: null, kind: 'one_time', status: 'paid', paidAt: NOW,
  amountCents: 900, currency: 'PLN', provider: 'stripe', providerObjectIds: { checkoutSession: 'cs-paid' },
  couponId, discountCents: 100, createdAt: NOW,
});

const claimForAcme = (db: Db, couponId: string, limits: typeof UNLIMITED | typeof UNREACHED_LIMITS) =>
  createCouponRedemptionRepository(db).createOrderAndClaim(ACME, {
    order: paidOrder('order-claimed', couponId),
    redemption: { id: 'redemption', tenantId: ACME, couponId, orderId: 'order-claimed', memberId: MEMBER, email: EMAIL, discountCents: 100, createdAt: NOW },
    event: { id: 'redemption-event', tenantId: ACME, redemptionId: 'redemption', couponId, orderId: 'order-claimed', type: 'redeemed', occurredAt: NOW },
    ...limits,
  });

const storedRows = async () => ({
  orders: await database.db.select({ id: orders.id, tenantId: orders.tenantId, couponId: orders.couponId }).from(orders),
  purchases: await database.db.select({ id: memberEvents.id, tenantId: memberEvents.tenantId }).from(memberEvents),
  redemptions: await database.db.select({ tenantId: couponRedemptions.tenantId, couponId: couponRedemptions.couponId }).from(couponRedemptions),
  redemptionEvents: await database.db.select({ tenantId: couponRedemptionEvents.tenantId, couponId: couponRedemptionEvents.couponId }).from(couponRedemptionEvents),
});

beforeAll(async () => {
  database = await createTestDatabase('together_coupon_claim_row', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values([ACME, STUDIO].map((id) => ({ id, slug: id, name: id, createdAt: NOW })));
  await database.db.insert(members).values({ id: MEMBER, tenantId: ACME, userId: 'user', email: EMAIL, createdAt: NOW });
  await database.db.insert(products).values({
    id: PRODUCT, tenantId: ACME, slug: PRODUCT, type: 'course', title: 'Course', description: '', priceCents: 1000, currency: 'PLN', createdAt: NOW,
  });
  await database.db.insert(coupons).values([[ACME, ACME_COUPON], [STUDIO, STUDIO_COUPON]].map(([tenantId = '', id = '']) => ({
    id, tenantId, code: 'SHARED', kind: 'percent' as const, value: 10, scope: { kind: 'all' as const }, appliesTo: 'both' as const,
    recurringDuration: 'first_invoice' as const, createdAt: NOW,
  })));
});

afterAll(async () => { await database?.close(); });

beforeEach(async () => {
  for (const table of [couponRedemptionEvents, couponRedemptions, memberEvents, orders]) await database.db.delete(table);
});

describe('a coupon claim that finds no coupon in the calling workspace', () => {
  it.each([
    ['a coupon of the other workspace without limits', STUDIO_COUPON, UNLIMITED],
    ['a coupon of the other workspace below its limits', STUDIO_COUPON, UNREACHED_LIMITS],
    ['a coupon that does not exist', 'coupon-missing', UNLIMITED],
  ])('claims and stores nothing for %s', async (_label, couponId, limits) => {
    const claimed = await claimForAcme(database.db, couponId, limits);

    expect({ claimed, ...await storedRows() }).toEqual({ claimed: false, orders: [], purchases: [], redemptions: [], redemptionEvents: [] });
  });

  it('leaves the surrounding payment transaction able to store the paid order without the coupon', async () => {
    const claimed = await database.db.transaction(async (payment) => {
      const result = await claimForAcme(payment, STUDIO_COUPON, UNLIMITED);
      await createOrderRepository(payment).create(ACME, paidOrder('order-without-coupon', null));
      return result;
    });

    expect({ claimed, ...await storedRows() }).toEqual({
      claimed: false,
      orders: [{ id: 'order-without-coupon', tenantId: ACME, couponId: null }],
      purchases: [{ id: 'purchase:order-without-coupon', tenantId: ACME }],
      redemptions: [],
      redemptionEvents: [],
    });
  });

  it('still claims a coupon of the calling workspace', async () => {
    expect({ claimed: await claimForAcme(database.db, ACME_COUPON, UNREACHED_LIMITS), ...await storedRows() }).toEqual({
      claimed: true,
      orders: [{ id: 'order-claimed', tenantId: ACME, couponId: ACME_COUPON }],
      purchases: [{ id: 'purchase:order-claimed', tenantId: ACME }],
      redemptions: [{ tenantId: ACME, couponId: ACME_COUPON }],
      redemptionEvents: [{ tenantId: ACME, couponId: ACME_COUPON }],
    });
  });
});
