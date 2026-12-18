import { z } from 'zod';

import { couponDiscountModeSchema, couponRecurringDurationSchema } from './coupon.js';
import { shopCourseCatalogListQuerySchema } from './shop-course-catalog.js';

const shopCouponStatusSchema = z.enum(['active', 'archived']);

export type ShopCouponStatus = z.output<typeof shopCouponStatusSchema>;

export const storedShopCouponScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all'), mode: couponDiscountModeSchema.optional() }),
  z.object({ kind: z.literal('products'), productIds: z.array(z.string()), mode: couponDiscountModeSchema.optional() }),
]);

export const shopCouponSchema = z.object({
  id: z.string().min(1),
  code: z.string(),
  kind: z.enum(['percent', 'amount']),
  value: z.number().int(),
  currency: z.string().nullable(),
  scope: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('all'), mode: couponDiscountModeSchema.optional() }).strict(),
    z.object({ kind: z.literal('products'), productIds: z.array(z.string()), mode: couponDiscountModeSchema.optional() }).strict(),
  ]),
  appliesTo: z.enum(['one_time', 'recurring', 'both']),
  recurringDuration: couponRecurringDurationSchema,
  startsAt: z.string().nullable(),
  endsAt: z.string().nullable(),
  maxRedemptions: z.number().int().nullable(),
  maxRedemptionsPerMember: z.number().int().nullable(),
  status: shopCouponStatusSchema,
  createdAt: z.string(),
}).strict();

export type ShopCoupon = z.output<typeof shopCouponSchema>;

export const shopCouponListQuerySchema = shopCourseCatalogListQuerySchema.extend({
  status: shopCouponStatusSchema.optional(),
}).strict();

export type ShopCouponListQuery = z.input<typeof shopCouponListQuerySchema>;

export const shopCouponsPageSchema = z.object({
  coupons: z.array(shopCouponSchema),
  nextCursor: z.string().nullable(),
}).strict();

export const shopCouponAnswerSchema = z.object({ coupon: shopCouponSchema }).strict();
