import { err, ok, validation, type AppError, type Coupon, type CouponCheckoutBreakdown, type Result } from '#core/domain/index.js';
import type { Clock, CouponCheckoutSessionRepository, CouponRedemptionRepository, CouponRepository, IdGenerator, PaymentProvider, ProductPriceHistoryRepository } from '../ports.js';
import { selectionLineQuantity, type CheckoutSelection } from './checkout-selection.js';
import { evaluateCouponForCheckout, requireCouponEmail } from './coupon-checkout.js';

interface CheckoutCouponDeps {
  coupons?: CouponRepository;
  couponRedemptions?: CouponRedemptionRepository;
  couponCheckoutSessions?: CouponCheckoutSessionRepository;
  priceHistory?: ProductPriceHistoryRepository;
  clock?: Clock;
  ids?: IdGenerator;
  payment: PaymentProvider;
}

type SelectionCouponInput = { code: string; coupon?: Coupon; email?: string; amountCents: number; currency: string };

export const evaluateSelectionCoupon = async (
  tenantId: string,
  input: SelectionCouponInput,
  selection: CheckoutSelection,
  deps: CheckoutCouponDeps,
) => {
  if (deps.coupons === undefined || deps.couponRedemptions === undefined || deps.priceHistory === undefined || deps.clock === undefined) {
    return err(validation('Coupon checkout is not configured'));
  }
  return evaluateCouponForCheckout(tenantId, {
    ...input,
    productId: selection.product.id,
    ...(selection.productPrices === undefined ? {} : {
      productIds: selection.productPrices.map((item) => item.productId),
      products: selection.productPrices.map((item) => ({ productId: item.productId, priceId: item.id, amountCents: item.amountCents, quantity: selectionLineQuantity(selection, item.productId) })),
    }),
    priceId: selection.price?.id ?? null,
    priceKind: selection.price?.kind ?? 'one_time',
  }, { coupons: deps.coupons, redemptions: deps.couponRedemptions, priceHistory: deps.priceHistory, clock: deps.clock });
};

export const validateSelectionCoupon = async (
  tenantId: string,
  input: SelectionCouponInput,
  selection: CheckoutSelection,
  deps: CheckoutCouponDeps,
) => requireCouponEmail(await evaluateSelectionCoupon(tenantId, input, selection, deps));

export const prepareCouponCheckoutCapture = (
  tenantId: string,
  input: { coupon: Coupon; breakdown: CouponCheckoutBreakdown; memberEmail: string | null },
  selection: CheckoutSelection,
  deps: CheckoutCouponDeps,
): Result<() => Promise<string>, AppError> => {
  const { couponCheckoutSessions, ids, clock } = deps;
  if (couponCheckoutSessions === undefined || ids === undefined || clock === undefined) {
    return err(validation('Coupon checkout is not configured'));
  }
  const id = ids.nextId();
  return ok(async () => {
    await couponCheckoutSessions.create(tenantId, {
      id, tenantId, couponId: input.coupon.id, providerSessionId: null,
      memberEmail: input.memberEmail, productId: selection.product.id, priceId: selection.price?.id ?? null,
      originalCents: input.breakdown.originalCents, discountCents: input.breakdown.discountCents,
      finalCents: input.breakdown.finalCents, currency: input.breakdown.currency, startedAt: clock.nowIso(),
    });
    return id;
  });
};

export type CheckoutCouponDiscount = Pick<Parameters<PaymentProvider['createCheckoutSession']>[0], 'promotionCodeId' | 'perUnitCoupon'>;

export const checkoutSessionExpiry = (
  holdExpiresAt: string | undefined,
  discount: CheckoutCouponDiscount | undefined,
): { expiresAt?: string } => {
  const redeemBy = discount?.perUnitCoupon?.redeemBy;
  const expiresAt = holdExpiresAt !== undefined && redeemBy !== undefined && Date.parse(redeemBy) < Date.parse(holdExpiresAt)
    ? redeemBy
    : holdExpiresAt ?? redeemBy;
  return expiresAt === undefined ? {} : { expiresAt };
};

export const ensureCheckoutCouponPromotion = async (
  tenantId: string,
  input: { coupon: Coupon; breakdown: CouponCheckoutBreakdown },
  deps: CheckoutCouponDeps,
  options: { beforeProvider: () => Promise<void>; mapProviderError?: (error: AppError) => AppError },
): Promise<Result<CheckoutCouponDiscount, AppError>> => {
  if (input.coupon.scope.mode === 'per_unit') {
    if (deps.clock === undefined) return err(validation('Coupon checkout is not configured'));
    await options.beforeProvider();
    return ok({ perUnitCoupon: {
      couponId: input.coupon.id, code: input.breakdown.code, discountCents: input.breakdown.discountCents,
      redeemBy: new Date(Date.parse(deps.clock.nowIso()) + 60 * 60 * 1000).toISOString(),
    } });
  }
  if (deps.payment.ensureCouponPromotion === undefined || deps.coupons === undefined) {
    return err(validation('Coupon checkout is not configured'));
  }
  await options.beforeProvider();
  const promotion = await deps.payment.ensureCouponPromotion({
    tenantId, couponId: input.coupon.id, code: input.breakdown.code,
    kind: input.coupon.kind, value: input.coupon.value, currency: input.breakdown.currency,
    recurringDuration: input.coupon.recurringDuration,
    stripeCouponId: input.coupon.stripeCouponId, stripePromotionCodeId: input.coupon.stripePromotionCodeId,
  });
  if (!promotion.ok) return options.mapProviderError === undefined ? promotion : err(options.mapProviderError(promotion.error));
  await deps.coupons.cacheStripeIds(tenantId, input.coupon.id, promotion.value);
  return ok({ promotionCodeId: promotion.value.stripePromotionCodeId });
};
