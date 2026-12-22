import { DIRECT_CHECKOUT_PROVIDER_FAILURE } from '#core/domain/index.js';

export const directSalesLinkCopyEn = {
  couponUnavailable: 'Coupon cannot be applied.',
  couponApplied: (code: string, discount: string, total: string): string => `Code ${code}: −${discount}, amount to pay ${total}`,
  couponLowestPrice: (price: string): string => `Lowest price in the last 30 days: ${price}`,
  redirecting: 'Redirecting to secure payment…',
  continueToPayment: 'Continue to payment',
  offerUnavailableTitle: 'Offer not available',
  unavailable: 'This offer has ended or is not available right now.',
  soldOut: 'This offer is sold out.',
  invalidCurrency: 'Choose exactly one supported currency: PLN, EUR or USD.',
  temporaryProblem: DIRECT_CHECKOUT_PROVIDER_FAILURE,
  tryAgain: 'Try again',
  homeLink: 'Go to the home page',
  termsAcceptanceMessage: (legal: { termsUrl: string; privacyUrl: string }): string =>
    `I accept the [Terms](${legal.termsUrl}) and the [Privacy policy](${legal.privacyUrl}).`,
};

export type DirectSalesLinkMessages = typeof directSalesLinkCopyEn;
