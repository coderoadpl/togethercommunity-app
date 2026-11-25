import Stripe from 'stripe';

import { createStripePaymentProvider, type StripePaymentProviderConfig } from './stripe.js';

export const signStripeFixture = (payload: string, secret: string): string =>
  new Stripe('sk_test_unused').webhooks.generateTestHeaderString({ payload, secret });

export const createRecordedStripeProvider = (
  config: Pick<StripePaymentProviderConfig, 'resolver' | 'workspaceResolver'>,
  respond: (request: Request) => Promise<Response>,
) => createStripePaymentProvider({
  ...config,
  clientFactory: (key) => new Stripe(key, {
    maxNetworkRetries: 0,
    httpClient: Stripe.createFetchHttpClient(async (input: string | URL | Request, init?: RequestInit) =>
      respond(new Request(input, init))),
  }),
});
