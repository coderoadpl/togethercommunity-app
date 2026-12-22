import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { couponSchema, type Coupon } from '#core/domain/index.js';
import type { CouponProposalRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { createCouponRepository } from './coupon-repositories.js';
import { couponEvents, coupons, products } from './schema.js';

const insertedRowCount = (result: unknown): number => {
  if (typeof result !== 'object' || result === null || !('rows' in result) || !Array.isArray(result.rows)) {
    throw new Error('The coupon insert did not return its rows');
  }
  return result.rows.length;
};

const findCoupon = async (db: Db, tenantId: string, id: string): Promise<Coupon | null> => {
  const [row] = await db.select().from(coupons).where(and(eq(coupons.tenantId, tenantId), eq(coupons.id, id))).limit(1);
  return row === undefined ? null : couponSchema.parse(row);
};

export const createCouponProposalRepository = (db: Db): CouponProposalRepository => ({
  lockProducts: async (tenantId, productIds) => {
    const rows = await db.select({ id: products.id }).from(products)
      .where(and(eq(products.tenantId, tenantId), inArray(products.id, [...productIds])))
      .orderBy(asc(products.id))
      .for('share');
    return rows.map((row) => row.id);
  },
  codeFree: async (tenantId, code) => {
    const [row] = await db.select({ id: coupons.id }).from(coupons)
      .where(and(eq(coupons.tenantId, tenantId), sql`upper(${coupons.code}) = upper(${code})`))
      .limit(1);
    return row === undefined;
  },
  insert: async (tenantId, input, event) => {
    const coupon = couponSchema.parse(input);
    const inserted = insertedRowCount(await db.execute(sql`
      insert into coupons (
        id, tenant_id, code, kind, value, currency, scope, applies_to, recurring_duration, starts_at, ends_at,
        max_redemptions, max_redemptions_per_member, status, partner_label, stripe_coupon_id, stripe_promotion_code_id,
        created_at
      ) values (
        ${coupon.id}, ${tenantId}, ${coupon.code}, ${coupon.kind}, ${coupon.value}, ${coupon.currency ?? null},
        ${JSON.stringify(coupon.scope)}::jsonb, ${coupon.appliesTo}, ${coupon.recurringDuration}, ${coupon.startsAt},
        ${coupon.endsAt}, ${coupon.maxRedemptions}, ${coupon.maxRedemptionsPerMember}, ${coupon.status},
        ${coupon.partnerLabel}, ${coupon.stripeCouponId}, ${coupon.stripePromotionCodeId}, ${coupon.createdAt}
      )
      on conflict (tenant_id, upper(code)) do nothing
      returning id
    `));
    if (inserted === 0) return { kind: 'code_taken' };
    await db.insert(couponEvents).values({ ...event, tenantId });
    const created = await findCoupon(db, tenantId, coupon.id);
    if (created === null) throw new Error(`Coupon ${coupon.id} was inserted but cannot be read back`);
    return { kind: 'created', coupon: created };
  },
  findById: (tenantId, id) => findCoupon(db, tenantId, id),
  archive: (tenantId, id, event) => createCouponRepository(db).archive(tenantId, id, event),
});
