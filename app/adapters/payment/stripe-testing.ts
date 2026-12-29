import Stripe from 'stripe';
import type { PaymentProvider } from '#core/server/ports.js';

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

export const verifyAndEnrichStripeFixture = async (
  provider: PaymentProvider,
  input: Parameters<PaymentProvider['verifyWebhookEvent']>[0] & {
    validateInvoiceTenant?: NonNullable<Parameters<NonNullable<PaymentProvider['enrichWebhookInvoice']>>[1]['validateInvoiceTenant']>;
    validateCheckoutTenant?: NonNullable<Parameters<NonNullable<PaymentProvider['enrichWebhookInvoice']>>[1]['validateCheckoutTenant']>;
  },
) => {
  const { validateInvoiceTenant, validateCheckoutTenant, ...verification } = input;
  const verified = await provider.verifyWebhookEvent(verification);
  if (!verified.ok || input.tenantId === null) return verified;
  if (provider.enrichWebhookInvoice === undefined) throw new Error('Stripe invoice enrichment is unavailable');
  return provider.enrichWebhookInvoice(verified.value, {
    tenantId: input.tenantId, mode: input.mode,
    ...(input.credentialSource?.kind !== 'organization' ? {} : { organizationCredential: input.credentialSource }),
    ...(validateInvoiceTenant === undefined ? {} : { validateInvoiceTenant }),
    ...(validateCheckoutTenant === undefined ? {} : { validateCheckoutTenant }),
  });
};
