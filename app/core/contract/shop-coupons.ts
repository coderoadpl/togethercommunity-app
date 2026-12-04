import { z } from 'zod';

import {
  couponCreateProposalInputSchema,
  shopCouponAnswerSchema,
  shopCouponListQuerySchema,
  shopCouponsPageSchema,
  shopCourseCatalogIdSchema,
  type ShopManagementScope,
} from '#core/domain/index.js';

import { changeProposalProposedOutputSchema } from './change-proposals.js';

const READ = 'shop:coupons:read' satisfies ShopManagementScope;

const WRITE = 'shop:coupons:write' satisfies ShopManagementScope;

export const SHOP_COUPON_ROUTES = {
  listCoupons: { method: 'GET', path: '/api/m2m/shop/coupons', scope: READ },
  getCoupon: { method: 'GET', path: '/api/m2m/shop/coupons/:id', scope: READ },
  createCoupon: { method: 'POST', path: '/api/m2m/shop/coupons', scope: WRITE },
  archiveCoupon: { method: 'POST', path: '/api/m2m/shop/coupons/:id/archive', scope: WRITE },
} as const;

export const shopCouponContracts = {
  listCoupons: { input: shopCouponListQuerySchema, output: shopCouponsPageSchema },
  getCoupon: { input: z.object({ id: shopCourseCatalogIdSchema }).strict(), output: shopCouponAnswerSchema },
  createCoupon: { input: couponCreateProposalInputSchema, output: changeProposalProposedOutputSchema },
  archiveCoupon: { input: z.object({}).strict(), output: changeProposalProposedOutputSchema },
} as const;
