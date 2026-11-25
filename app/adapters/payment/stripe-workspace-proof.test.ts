import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';

import { withWorkspaceOnlyResolver } from '#core/server/testing/payment-source-fake.js';

import { createStripePaymentProvider, STRIPE_WEBHOOK_EVENTS } from './stripe.js';

const tenantId = 'workspace-a';
const restrictedKey = 'rk_live_candidate_private';
const webhookEndpointId = 'we_workspace_private';
const webhookUrl = 'https://workspace.example.test/api/webhooks/stripe/workspace-a';
const input = { tenantId, restrictedKey, webhookEndpointId, webhookUrl, mode: 'live' as const };
const endpoint = {
  id: webhookEndpointId, object: 'webhook_endpoint', livemode: true, metadata: { tenantId },
  status: 'enabled', url: webhookUrl, enabled_events: [...STRIPE_WEBHOOK_EVENTS],
};
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const harness = (respond: (request: Request) => Response) => {
  const requests: Request[] = [];
  const provider = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => { throw new Error('The proof must not resolve stored credentials'); } },
    clientFactory: (key) => new Stripe(key, {
      maxNetworkRetries: 0,
      httpClient: Stripe.createFetchHttpClient(async (url: string | URL | Request, init?: RequestInit) => {
        const request = new Request(url, init);
        requests.push(request);
        return respond(request);
      }),
    }),
  }));
  const check = provider.checkWorkspaceWebhookEndpoint;
  if (check === undefined) throw new Error('Workspace proof missing');
  return { requests, check };
};

describe('workspace webhook endpoint proof', () => {
  it('retrieves the stored endpoint with the candidate key only', async () => {
    const api = harness(() => json(endpoint));
    expect(await api.check(input)).toEqual({ ok: true, value: { accessible: true } });
    expect(api.requests.map((request) => [request.method, request.url, request.headers.get('authorization')]))
      .toEqual([['GET', `https://api.stripe.com/v1/webhook_endpoints/${webhookEndpointId}`, `Bearer ${restrictedKey}`]]);
  });

  it.each([
    ['another workspace tag', { ...endpoint, metadata: { tenantId: 'workspace-b' } }],
    ['no workspace tag', { ...endpoint, metadata: {} }],
    ['an organization tag', { ...endpoint, metadata: { tenantId, organizationId: 'organization-a' } }],
    ['the other mode', { ...endpoint, livemode: false }],
    ['another endpoint id', { ...endpoint, id: 'we_other' }],
    ['a disabled status', { ...endpoint, status: 'disabled' }],
    ['the address of another workspace', { ...endpoint, url: 'https://workspace.example.test/api/webhooks/stripe/workspace-b' }],
    ['the address of the other mode', { ...endpoint, url: `${webhookUrl}?mode=test` }],
    ['one platform event missing', { ...endpoint, enabled_events: STRIPE_WEBHOOK_EVENTS.slice(1) }],
    ['only the all-events wildcard', { ...endpoint, enabled_events: ['*'] }],
  ])('fails the proof for an endpoint with %s', async (_name, stored) => {
    expect(await harness(() => json(stored)).check(input)).toEqual({ ok: true, value: { accessible: false } });
  });

  it('fails the proof when the key cannot find the endpoint', async () => {
    const api = harness(() => json({ error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such webhook endpoint' } }, 404));
    expect(await api.check(input)).toEqual({ ok: true, value: { accessible: false } });
  });

  it.each([
    ['a successful answer without a status', () => json({ ...endpoint, status: undefined })],
    ['a permission failure', () => json({ error: { type: 'invalid_request_error', code: 'more_permissions_required', message: `private ${restrictedKey}` } }, 403)],
    ['another not found answer', () => json({ error: { type: 'invalid_request_error', code: 'other_error', message: 'private' } }, 404)],
    ['a network failure', () => { throw new Error(`Connection lost ${restrictedKey}`); }],
  ])('reports %s as unavailable without provider text', async (_name, respond) => {
    expect(await harness(respond).check(input)).toEqual({ ok: false, error: { code: 'validation', message: 'Stripe rejected workspace webhook proof' } });
  });

  it('refuses a key of the other mode without a request', async () => {
    const api = harness(() => json(endpoint));
    expect(await api.check({ ...input, restrictedKey: 'rk_test_candidate_private' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(api.requests).toEqual([]);
  });
});
