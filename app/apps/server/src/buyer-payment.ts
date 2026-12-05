import { checkoutPaymentUnavailable, err, isStripeTermsUrlMissing, redactProviderCredentials, type AppError, type Result } from '#core/domain/index.js';
import type { PaymentProvider } from '#core/server/index.js';

const LINE_BREAKING_CHARACTERS = /[\p{Cc}\u2028\u2029]+/gu;

const singleLogLine = (text: string): string => text.replace(LINE_BREAKING_CHARACTERS, ' ');

const buyerAnswer = <T>(
  operation: string,
  tenantId: string,
  result: Result<T, AppError>,
  logger: { warn(message: string): void },
): Result<T, AppError> => {
  if (result.ok || isStripeTermsUrlMissing(result.error)) return result;
  logger.warn(`[checkout] Payment provider failed the ${operation} tenant=${tenantId} code=${result.error.code}: ${singleLogLine(redactProviderCredentials(result.error.message))}`);
  return err(checkoutPaymentUnavailable());
};

export const buyerFacingPayment = (payment: PaymentProvider, logger: { warn(message: string): void }): PaymentProvider => {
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
