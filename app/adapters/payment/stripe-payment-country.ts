import Stripe from 'stripe';

import { stripeKeyModeConflicts } from '#core/domain/index.js';
import type { PaymentCountryReader, TenantSecretResolver } from '#core/server/index.js';

const COUNTRY_CODE = /^[A-Z]{2}$/u;

export interface StripePaymentCountryReaderConfig {
  resolver: TenantSecretResolver;
  clientFactory?: (restrictedKey: string) => Stripe;
}

export const createStripePaymentCountryReader = (config: StripePaymentCountryReaderConfig): PaymentCountryReader => {
  const createClient = config.clientFactory ?? ((restrictedKey: string) => new Stripe(restrictedKey, { maxNetworkRetries: 2 }));
  return {
    cardCountry: async (tenantId, mode, paymentIntentId) => {
      const key = await config.resolver.resolve(tenantId, mode === 'test' ? 'stripe.testRestrictedKey' : 'stripe.restrictedKey');
      if (!key.ok || stripeKeyModeConflicts(key.value, mode)) return null;
      let intent: Stripe.PaymentIntent;
      try {
        intent = await createClient(key.value).paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
      } catch {
        return null;
      }
      const charge = intent.latest_charge;
      if (intent.id !== paymentIntentId || charge === null || typeof charge === 'string') return null;
      const country = charge.payment_method_details?.card?.country ?? null;
      return country !== null && COUNTRY_CODE.test(country) ? country : null;
    },
  };
};
