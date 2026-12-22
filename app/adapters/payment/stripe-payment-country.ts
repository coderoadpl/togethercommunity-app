import Stripe from 'stripe';
import { z } from 'zod';

import { stripeKeyModeConflicts } from '#core/domain/index.js';
import type { PaymentCountryReader, TenantSecretResolver } from '#core/server/index.js';

const paymentIntentCardCountrySchema = z.object({
  id: z.string(),
  latest_charge: z.object({
    payment_method_details: z.object({
      card: z.object({ country: z.string().regex(/^[A-Z]{2}$/u) }),
    }),
  }),
});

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
      let response: unknown;
      try {
        response = await createClient(key.value).paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
      } catch {
        return null;
      }
      const intent = paymentIntentCardCountrySchema.safeParse(response);
      return intent.success && intent.data.id === paymentIntentId ? intent.data.latest_charge.payment_method_details.card.country : null;
    },
  };
};
