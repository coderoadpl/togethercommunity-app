import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';

import { err, integrationUnavailable, ok } from '#core/domain/index.js';

import { createStripePaymentCountryReader } from './stripe-payment-country.js';

const stripeJson = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'request-id': 'req_country' } });

const readerOverFetch = (respond: (request: Request) => Response, storedKey: 'per-mode' | 'live-only' | 'missing' = 'per-mode') => {
  const urls: string[] = [];
  const reader = createStripePaymentCountryReader({
    resolver: {
      resolve: async (_tenantId, key) => {
        if (storedKey === 'missing') return err(integrationUnavailable('Stripe is not configured'));
        return ok(storedKey === 'per-mode' && key === 'stripe.testRestrictedKey' ? 'rk_test_country' : 'rk_live_country');
      },
    },
    clientFactory: (key) => new Stripe(key, {
      maxNetworkRetries: 0,
      httpClient: Stripe.createFetchHttpClient(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const request = new Request(input, init);
        urls.push(request.url);
        return respond(request);
      }),
    }),
  });
  return { reader, urls };
};

const intent = (country: unknown) => ({
  id: 'pi_1', object: 'payment_intent', latest_charge: { id: 'ch_1', object: 'charge', payment_method_details: { type: 'card', card: { country } } },
});

describe('Stripe payment card country', () => {
  it('reads the card issuing country from the latest charge', async () => {
    const { reader, urls } = readerOverFetch(() => stripeJson(intent('DE')));

    expect(await reader.cardCountry('tenant-1', 'live', 'pi_1')).toBe('DE');
    expect(urls).toEqual(['https://api.stripe.com/v1/payment_intents/pi_1?expand[0]=latest_charge']);
  });

  it.each([
    ['a payment without a card', stripeJson({ ...intent('DE'), latest_charge: { id: 'ch_1', object: 'charge', payment_method_details: { type: 'blik' } } })],
    ['an unreadable country', stripeJson(intent(null))],
    ['a Stripe error', stripeJson({ error: { type: 'invalid_request_error', message: 'No such payment_intent' } }, 404)],
  ])('returns no evidence for %s', async (_name, response) => {
    const { reader } = readerOverFetch(() => response.clone());

    expect(await reader.cardCountry('tenant-1', 'live', 'pi_1')).toBeNull();
  });

  it('returns no evidence without a key or with a key of the other mode', async () => {
    const missing = readerOverFetch(() => stripeJson(intent('DE')), 'missing');
    const otherMode = readerOverFetch(() => stripeJson(intent('DE')), 'live-only');

    expect(await missing.reader.cardCountry('tenant-1', 'live', 'pi_1')).toBeNull();
    expect(await otherMode.reader.cardCountry('tenant-1', 'test', 'pi_1')).toBeNull();
    expect([...missing.urls, ...otherMode.urls]).toEqual([]);
  });
});
