import type { Context } from 'hono';

import { SHOP_COUPON_ROUTES, shopCouponContracts } from '#core/contract/index.js';
import { couponArchiveProposalInputSchema, err, ok, validation, type AppError, type Result } from '#core/domain/index.js';
import { getShopCoupon, listShopCoupons } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import type { AppDeps } from './composition.js';
import { readJson } from './read-json.js';
import { respond } from './respond.js';
import { directModeRefusal, type ShopMachineRoute } from './shop-machine-auth.js';

const couponCreateInput = async (c: Context<AppVars>): Promise<Result<unknown, AppError>> => {
  const parsed = shopCouponContracts.createCoupon.input.safeParse(await readJson(c.req.raw));
  return parsed.success ? ok(parsed.data) : err(validation('Invalid coupon', parsed.error.flatten()));
};

const couponArchiveInput = async (c: Context<AppVars>): Promise<Result<unknown, AppError>> => {
  const parsed = shopCouponContracts.archiveCoupon.input.safeParse(await readJson(c.req.raw));
  if (!parsed.success) return err(validation('Invalid coupon archive', parsed.error.flatten()));
  const input = couponArchiveProposalInputSchema.safeParse({ couponId: c.req.param('id') ?? '' });
  return input.success ? ok(input.data) : err(validation('Invalid coupon archive', input.error.flatten()));
};

export const shopCouponRoutes = (deps: AppDeps): readonly ShopMachineRoute[] => [
  {
    ...SHOP_COUPON_ROUTES.listCoupons,
    handler: async (c, { ctx }) => respond(await listShopCoupons(ctx, c.req.query(), deps)),
  },
  {
    ...SHOP_COUPON_ROUTES.getCoupon,
    handler: async (c, { ctx }) => respond(await getShopCoupon(ctx, c.req.param('id') ?? '', deps)),
  },
  {
    ...SHOP_COUPON_ROUTES.createCoupon,
    recordsResourceId: false,
    proposeMode: { kind: 'proposal', operation: 'coupon.create', toInput: couponCreateInput, directMode: 'refuse' },
    handler: () => respond(err(directModeRefusal())),
  },
  {
    ...SHOP_COUPON_ROUTES.archiveCoupon,
    proposeMode: { kind: 'proposal', operation: 'coupon.archive', toInput: couponArchiveInput, directMode: 'refuse' },
    handler: () => respond(err(directModeRefusal())),
  },
];
