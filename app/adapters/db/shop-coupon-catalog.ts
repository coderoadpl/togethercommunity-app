import { and, eq } from 'drizzle-orm';

import type { ShopCouponCatalogReader } from '#core/server/index.js';

import type { Db } from './client.js';
import { coupons } from './schema.js';
import { afterPosition, instantOf, pageOrder } from './shop-course-catalog.js';

const couponColumns = {
  id: coupons.id,
  code: coupons.code,
  kind: coupons.kind,
  value: coupons.value,
  currency: coupons.currency,
  storedScope: coupons.scope,
  appliesTo: coupons.appliesTo,
  recurringDuration: coupons.recurringDuration,
  startsAt: coupons.startsAt,
  endsAt: coupons.endsAt,
  maxRedemptions: coupons.maxRedemptions,
  maxRedemptionsPerMember: coupons.maxRedemptionsPerMember,
  status: coupons.status,
  createdAt: coupons.createdAt,
  instant: instantOf(coupons),
};

export const createShopCouponCatalogReader = (db: Db): ShopCouponCatalogReader => ({
  listCoupons: async (tenantId, page) => db
    .select(couponColumns)
    .from(coupons)
    .where(and(
      eq(coupons.tenantId, tenantId),
      page.status === null ? undefined : eq(coupons.status, page.status),
      afterPosition(coupons, page),
    ))
    .orderBy(...pageOrder(coupons))
    .limit(page.limit),
  findCoupon: async (tenantId, id) => {
    const [row] = await db
      .select(couponColumns)
      .from(coupons)
      .where(and(eq(coupons.tenantId, tenantId), eq(coupons.id, id)))
      .limit(1);
    return row ?? null;
  },
});
