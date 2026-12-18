import {
  calculateDiscount,
  couponCheckoutBreakdownSchema,
  err,
  normalizeCouponCode,
  normalizeEmail,
  ok,
  validateCoupon,
  validation,
  type AppError,
  type Coupon,
  type CouponCheckoutBreakdown,
  type PriceKind,
  type Result,
} from '#core/domain/index.js';

import type {
  Clock,
  CouponRedemptionRepository,
  CouponRepository,
  ProductPriceHistoryRepository,
} from '../ports.js';

export interface CouponCheckoutDeps {
  coupons: CouponRepository;
  redemptions: CouponRedemptionRepository;
  priceHistory: ProductPriceHistoryRepository;
  clock: Clock;
}

export interface CouponCheckoutInput {
  code: string;
  coupon?: Coupon;
  email?: string;
  productId: string;
  productIds?: string[];
  products?: { productId: string; priceId?: string | null; amountCents: number; quantity?: number }[];
  priceId: string | null;
  priceKind: PriceKind;
  amountCents: number;
  currency: string;
  sessionStartedAt?: string;
}

/**
 * One message for every rejection so a probe cannot tell an unknown code from an existing one that
 * is expired, out of scope or exhausted.
 */
export const COUPON_UNAVAILABLE_MESSAGE = 'Coupon cannot be applied';

export type CouponCheckoutEvaluation =
  | { kind: 'valid'; coupon: Coupon; breakdown: CouponCheckoutBreakdown }
  | { kind: 'emailRequired' };

export const evaluateCouponForCheckout = async (
  tenantId: string,
  input: CouponCheckoutInput,
  deps: CouponCheckoutDeps,
): Promise<Result<CouponCheckoutEvaluation, AppError>> => {
  const coupon = input.coupon ?? await deps.coupons.findByCode(tenantId, normalizeCouponCode(input.code));
  if (!coupon) return err(validation(COUPON_UNAVAILABLE_MESSAGE));
  const email = input.email === undefined ? '' : normalizeEmail(input.email);
  const counts = await deps.redemptions.counts(tenantId, coupon.id, email);
  const perUnit = coupon.scope.mode === 'per_unit';
  if (perUnit && (coupon.kind !== 'amount' || coupon.appliesTo !== 'one_time')) return err(validation(COUPON_UNAVAILABLE_MESSAGE));
  if (perUnit && input.priceKind === 'recurring') return err(validation('Per-unit fixed coupons are available only for one-time purchases'));
  const eligibleProducts = input.products?.filter((product) =>
    coupon.scope.kind === 'all' || coupon.scope.productIds.includes(product.productId),
  );
  const validationProductId = perUnit && eligibleProducts !== undefined
    ? eligibleProducts[0]?.productId ?? input.productId
    : input.productId;
  const validated = validateCoupon(coupon, {
    now: deps.clock.nowIso(),
    ...(input.sessionStartedAt === undefined ? {} : { sessionStartedAt: input.sessionStartedAt }),
    productId: validationProductId,
    priceKind: input.priceKind,
    currency: input.currency,
    totalRedemptions: counts.total,
    memberRedemptions: input.email === undefined ? 0 : counts.member,
  });
  if (!perUnit && coupon.scope.kind === 'products' && input.productIds?.some((id) => coupon.scope.kind === 'products' && !coupon.scope.productIds.includes(id))) return err(validation(COUPON_UNAVAILABLE_MESSAGE));
  if (!validated.valid) return err(validation(COUPON_UNAVAILABLE_MESSAGE));

  const discountCents = calculateDiscount((input.products ?? [{ productId: input.productId, amountCents: input.amountCents }]).map((product) => ({
    amountCents: product.amountCents,
    quantity: product.quantity ?? 1,
    eligible: coupon.scope.kind === 'all' || coupon.scope.productIds.includes(product.productId),
  })), coupon);
  if (discountCents === 0) return err(validation(COUPON_UNAVAILABLE_MESSAGE));
  if (coupon.maxRedemptionsPerMember !== null && input.email === undefined) return ok({ kind: 'emailRequired' });
  const now = deps.clock.nowIso();
  const since = new Date(Date.parse(now) - 30 * 24 * 60 * 60 * 1000).toISOString();
  const lowestPriceLast30DaysCents = input.products === undefined ? await deps.priceHistory.lowestSince(tenantId, {
    productId: input.productId,
    priceId: input.priceId,
    since,
    through: now,
    currentAmountCents: input.amountCents,
  }) : (await Promise.all(input.products.map(async (product) => (product.quantity ?? 1) * await deps.priceHistory.lowestSince(tenantId, {
    productId: product.productId, priceId: product.priceId ?? null, since, through: now, currentAmountCents: product.amountCents,
  })))).reduce((total, amount) => total + amount, 0);
  const breakdown = couponCheckoutBreakdownSchema.parse({
    couponId: coupon.id,
    code: normalizeCouponCode(coupon.code),
    originalCents: input.amountCents,
    discountCents,
    finalCents: input.amountCents - discountCents,
    lowestPriceLast30DaysCents,
    currency: input.currency,
  });
  return ok({ kind: 'valid', coupon, breakdown });
};

export const requireCouponEmail = (
  evaluated: Result<CouponCheckoutEvaluation, AppError>,
): Result<{ coupon: Coupon; breakdown: CouponCheckoutBreakdown }, AppError> => {
  if (!evaluated.ok) return evaluated;
  if (evaluated.value.kind === 'emailRequired') return err(validation('An email is required to validate this coupon'));
  return ok({ coupon: evaluated.value.coupon, breakdown: evaluated.value.breakdown });
};

export const validateCouponForCheckout = async (
  tenantId: string,
  input: CouponCheckoutInput,
  deps: CouponCheckoutDeps,
): Promise<Result<{ coupon: Coupon; breakdown: CouponCheckoutBreakdown }, AppError>> =>
  requireCouponEmail(await evaluateCouponForCheckout(tenantId, input, deps));
