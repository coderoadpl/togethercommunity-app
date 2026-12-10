import Stripe from 'stripe';

import { createStripePaymentProvider, type StripePaymentProviderConfig } from './stripe.js';
import { createStripeCheckoutBillingReader, type StripeCheckoutBillingReaderConfig } from './stripe-checkout-billing.js';

type RecordedResponder = (request: Request) => Promise<Response>;

const recordedClient = (respond: RecordedResponder) => (key: string) => new Stripe(key, {
  maxNetworkRetries: 0,
  httpClient: Stripe.createFetchHttpClient(async (input: string | URL | Request, init?: RequestInit) =>
    respond(new Request(input, init))),
});

export const signStripeFixture = (payload: string, secret: string): string =>
  new Stripe('sk_test_unused').webhooks.generateTestHeaderString({ payload, secret });

export const createRecordedStripeProvider = (
  config: Pick<StripePaymentProviderConfig, 'resolver' | 'workspaceResolver'>,
  respond: RecordedResponder,
) => createStripePaymentProvider({ ...config, clientFactory: recordedClient(respond) });

export const createRecordedStripeCheckoutBillingReader = (
  resolver: StripeCheckoutBillingReaderConfig['resolver'],
  respond: RecordedResponder,
) => createStripeCheckoutBillingReader({ resolver, clientFactory: recordedClient(respond) });
