import {
  buildCouponCreation,
  couponCreateInputSchema,
  couponEventSchema,
  err,
  notFound,
  ok,
  validation,
  type AppError,
  type Coupon,
  type CouponCreateInput,
  type Result,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import { authorizeTenant } from '../authorize.js';
import type { Clock, CouponManagementRepository, IdGenerator, ProductRepository } from '../ports.js';

interface CouponManagementDeps {
  coupons: CouponManagementRepository;
  ids: IdGenerator;
  clock: Clock;
}

export const createCoupon = async (
  ctx: Ctx,
  input: CouponCreateInput,
  deps: CouponManagementDeps & { products: Pick<ProductRepository, 'findById'> },
): Promise<Result<{ coupon: Coupon }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'coupon:write');
  if (!tenant.ok) return tenant;
  const parsed = couponCreateInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid coupon payload', parsed.error.flatten()));
  if (parsed.data.scope.kind === 'products') {
    for (const id of new Set(parsed.data.scope.productIds)) {
      const product = await deps.products.findById(tenant.value, id);
      if (product?.tenantId !== tenant.value) return err(notFound('Product not found'));
    }
  }
  const { coupon, event } = buildCouponCreation(
    tenant.value,
    parsed.data,
    { couponId: deps.ids.nextId(), eventId: deps.ids.nextId() },
    deps.clock.nowIso(),
  );
  const created = await deps.coupons.create(tenant.value, coupon, event);
  return created === null
    ? err(validation('A coupon with this code already exists'))
    : ok({ coupon: created });
};

export const archiveCoupon = async (
  ctx: Ctx,
  input: { id: string },
  deps: CouponManagementDeps,
): Promise<Result<{ coupon: Coupon }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'coupon:write');
  if (!tenant.ok) return tenant;
  const occurredAt = deps.clock.nowIso();
  const archived = await deps.coupons.archive(
    tenant.value,
    input.id,
    couponEventSchema.parse({
      id: deps.ids.nextId(),
      tenantId: tenant.value,
      couponId: input.id,
      type: 'archived',
      occurredAt,
    }),
  );
  return archived === null ? err(notFound('Coupon was not found')) : ok({ coupon: archived });
};
