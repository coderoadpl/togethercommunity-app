import { checkoutPaymentUnavailable, err, isStripeTermsUrlMissing, redactProviderCredentials, type AppError, type Result } from '#core/domain/index.js';
import type { PaymentProvider } from '#core/server/index.js';

type BuyerPaymentLogger = { warn(message: string): void };

const buyerAnswer = <T>(
  operation: string,
  tenantId: string,
  result: Result<T, AppError>,
  logger: BuyerPaymentLogger,
): Result<T, AppError> => {
  if (result.ok || isStripeTermsUrlMissing(result.error)) return result;
  logger.warn(`[checkout] Payment provider failed the ${operation} tenant=${tenantId} code=${result.error.code}: ${redactProviderCredentials(result.error.message)}`);
  return err(checkoutPaymentUnavailable());
};

export const buyerFacingPayment = (payment: PaymentProvider, logger: BuyerPaymentLogger): PaymentProvider => {
  const ensureCouponPromotion = payment.ensureCouponPromotion?.bind(payment);
  return {
    ...payment,
    createCheckoutSession: async (...args) =>
      buyerAnswer('checkout session', args[0].tenantId, await payment.createCheckoutSession(...args), logger),
    ...(ensureCouponPromotion === undefined ? {} : {
      ensureCouponPromotion: async (input) =>
        buyerAnswer('coupon promotion', input.tenantId, await ensureCouponPromotion(input), logger),
    }),
  };
};
