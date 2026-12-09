import Stripe from 'stripe';

import {
  checkoutBillingFromStripe, err, internal, ok, stripeCheckoutSessionBillingSchema, stripeKeyModeConflicts, validation, type AppError, type Result,
} from '#core/domain/index.js';
import type { TenantSecretResolver } from '#core/server/index.js';

export interface StripeCheckoutBilling {
  directCheckout: boolean;
  billing: ReturnType<typeof checkoutBillingFromStripe>;
}

export interface StripeCheckoutBillingReaderConfig {
  resolver: TenantSecretResolver;
  clientFactory?: (restrictedKey: string) => Stripe;
}

export const createStripeCheckoutBillingReader = (config: StripeCheckoutBillingReaderConfig) => {
  const createClient = config.clientFactory ?? ((restrictedKey: string) => new Stripe(restrictedKey, { maxNetworkRetries: 2 }));
  return {
    read: async (tenantId: string, mode: 'live' | 'test', checkoutSessionId: string): Promise<Result<StripeCheckoutBilling, AppError>> => {
      const key = await config.resolver.resolve(tenantId, mode === 'test' ? 'stripe.testRestrictedKey' : 'stripe.restrictedKey');
      if (!key.ok) return key;
      if (stripeKeyModeConflicts(key.value, mode)) return err(validation('Stripe key mode does not match the order mode'));
      let response: unknown;
      try {
        response = await createClient(key.value).checkout.sessions.retrieve(checkoutSessionId);
      } catch {
        return err(internal('Stripe checkout session could not be read'));
      }
      const session = stripeCheckoutSessionBillingSchema.safeParse(response);
      if (!session.success) return err(validation('Stripe checkout session is incomplete'));
      if (session.data.id !== checkoutSessionId || session.data.metadata['tenantId'] !== tenantId) {
        return err(validation('Stripe checkout session does not belong to this order'));
      }
      return ok({
        directCheckout: session.data.metadata['directCheckout'] === 'true',
        billing: checkoutBillingFromStripe(session.data.customer_details),
      });
    },
  };
};
