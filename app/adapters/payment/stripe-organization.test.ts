import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';

import { ok } from '#core/domain/index.js';
import type { OrganizationCtx } from '#core/server/context.js';
import type { OrganizationStripeModeState } from '#core/server/ports.js';
import { withWorkspaceOnlyResolver } from '#core/server/testing/payment-source-fake.js';
import { removeOrganizationStripeMode } from '#core/server/usecases/organization-stripe.js';

import { createStripePaymentProvider, STRIPE_WEBHOOK_API_VERSION, STRIPE_WEBHOOK_EVENTS } from './stripe.js';

const organizationId = 'organization-a';
const restrictedKey = 'rk_test_organization_private';
const webhookEndpointId = 'we_organization';
const webhookUrl = 'https://platform.example.test/api/webhooks/stripe-organization/organization-a?mode=test';
const input = { organizationId, restrictedKey, webhookEndpointId, mode: 'test' as const };
const endpoint = {
  id: webhookEndpointId, object: 'webhook_endpoint', livemode: false,
  metadata: { organizationId }, url: webhookUrl,
  secret: 'whsec_organization_private', api_version: STRIPE_WEBHOOK_API_VERSION,
};

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});

const harness = (respond: (request: Request) => Response | Promise<Response>) => {
  const requests: Request[] = [];
  const provider = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => { throw new Error('Organization operations must not resolve workspace credentials'); } },
    clientFactory: (key) => new Stripe(key, {
      maxNetworkRetries: 0,
      httpClient: Stripe.createFetchHttpClient(async (url: string | URL | Request, init?: RequestInit) => {
        const request = new Request(url, init);
        requests.push(request.clone());
        return respond(request);
      }),
    }),
  }));
  const { configureWebhook, configureOrganizationWebhook, checkOrganizationWebhookEndpoint,
    deleteOrganizationWebhookEndpoint, probeOrganizationStripePermissions, listOrganizationWebhookEndpoints } = provider;
  if (configureWebhook === undefined || configureOrganizationWebhook === undefined ||
    checkOrganizationWebhookEndpoint === undefined || deleteOrganizationWebhookEndpoint === undefined ||
    probeOrganizationStripePermissions === undefined || listOrganizationWebhookEndpoints === undefined) throw new Error('Stripe organization methods missing');
  return { provider, requests, configureWebhook, configureOrganizationWebhook, checkOrganizationWebhookEndpoint,
    deleteOrganizationWebhookEndpoint, probeOrganizationStripePermissions, listOrganizationWebhookEndpoints };
};

describe('organization Stripe provider operations', () => {
  it('registers with the explicit key, organization metadata, pinned version and existing event list without deleting endpoints', async () => {
    const api = harness(() => json(endpoint));
    await expect(api.configureOrganizationWebhook({ ...input, webhookUrl })).resolves.toEqual({
      ok: true, value: { webhookEndpointId, webhookSecret: endpoint.secret, apiVersion: STRIPE_WEBHOOK_API_VERSION },
    });
    expect(api.requests).toHaveLength(1);
    const request = api.requests[0];
    if (request === undefined) throw new Error('Request missing');
    expect(request.method).toBe('POST');
    expect(request.headers.get('authorization')).toBe(`Bearer ${restrictedKey}`);
    const body = new URLSearchParams(await request.text());
    expect(body.get('url')).toBe(webhookUrl);
    expect(body.get('metadata[organizationId]')).toBe(organizationId);
    expect(body.has('metadata[tenantId]')).toBe(false);
    expect(body.get('api_version')).toBe(STRIPE_WEBHOOK_API_VERSION);
    expect([...body.entries()].filter(([key]) => key.startsWith('enabled_events')).map(([, value]) => value)).toEqual([...STRIPE_WEBHOOK_EVENTS]);
  });

  it('leaves organization endpoints alone during workspace stale cleanup, including matching URLs and mixed metadata', async () => {
    const workspaceUrl = 'https://workspace.example.test/api/webhooks/stripe/tenant-a';
    const api = harness((request) => request.method === 'GET' ? json({
      object: 'list', has_more: false, data: [
        { ...endpoint, id: 'we_org_url', url: workspaceUrl },
        { ...endpoint, id: 'we_org_metadata', metadata: { organizationId, tenantId: 'tenant-a' } },
        { ...endpoint, id: 'we_workspace', metadata: { tenantId: 'tenant-a' }, url: workspaceUrl },
      ],
    }) : json(endpoint));
    expect((await api.configureWebhook({ tenantId: 'tenant-a', restrictedKey, webhookUrl: workspaceUrl })).ok).toBe(true);
    expect(api.requests.filter((request) => request.method === 'DELETE').map((request) => new URL(request.url).pathname))
      .toEqual(['/v1/webhook_endpoints/we_workspace']);
  });

  it.each([
    ['workspace', { tenantId: 'tenant-a' }],
    ['mixed ownership', { organizationId, tenantId: 'tenant-a' }],
    ['another organization', { organizationId: 'organization-b' }],
    ['unmarked', {}],
  ])('never deletes a %s endpoint through the organization flow', async (_label, metadata) => {
    const api = harness(() => json({ ...endpoint, metadata }));
    await expect(api.deleteOrganizationWebhookEndpoint(input)).resolves.toEqual({ ok: true, value: { deleted: false } });
    expect(api.requests.map((request) => request.method)).toEqual(['GET']);
  });

  it('deletes only an endpoint whose organization and mode match', async () => {
    const api = harness(() => json(endpoint));
    await expect(api.deleteOrganizationWebhookEndpoint(input)).resolves.toEqual({ ok: true, value: { deleted: true } });
    expect(api.requests.map((request) => request.method)).toEqual(['GET', 'DELETE']);
    expect(api.requests.every((request) => request.headers.get('authorization') === `Bearer ${restrictedKey}`)).toBe(true);
  });

  it.each([
    { method: 'GET', value: { deleted: true, absent: true } },
    { method: 'DELETE', value: { deleted: true } },
  ])('accepts definite absence during $method as already removed and tells absence in the queried account apart', async ({ method, value }) => {
    const api = harness((request) => request.method === method
      ? json({ error: { type: 'invalid_request_error', code: 'resource_missing', message: 'Missing endpoint' } }, 404)
      : json(endpoint));
    expect(await api.deleteOrganizationWebhookEndpoint(input)).toEqual({ ok: true, value });
    expect(api.requests.map((request) => request.method)).toEqual(method === 'GET' ? ['GET'] : ['GET', 'DELETE']);
  });

  it.each([
    { status: 403, code: 'more_permissions_required' },
    { status: 404, code: 'other_error' },
    { status: 403, code: 'resource_missing' },
  ])('does not mistake an unconfirmed provider failure for absence: %j', async ({ status, code }) => {
    const api = harness(() => json({ error: { type: 'invalid_request_error', code, message: 'Private diagnostic' } }, status));
    expect(await api.deleteOrganizationWebhookEndpoint(input)).toEqual({ ok: false, error: { code: 'validation', message: 'Stripe rejected organization webhook cleanup' } });
  });

  it('reports a refused deletion after retrieving a matching endpoint', async () => {
    const api = harness((request) => request.method === 'GET' ? json(endpoint) : json({
      error: { type: 'invalid_request_error', code: 'more_permissions_required', message: 'Private diagnostic' },
    }, 403));
    expect(await api.deleteOrganizationWebhookEndpoint(input)).toEqual({
      ok: false, error: { code: 'validation', message: 'Stripe rejected organization webhook cleanup' },
    });
    expect(api.requests.map((request) => request.method)).toEqual(['GET', 'DELETE']);
  });

  it('does not mistake a network failure for absence', async () => {
    const api = harness(() => { throw new Error('Connection lost'); });
    expect(await api.deleteOrganizationWebhookEndpoint(input)).toMatchObject({ ok: false });
  });

  it('does not delete an endpoint of the other mode', async () => {
    const api = harness(() => json({ ...endpoint, livemode: true }));
    await expect(api.deleteOrganizationWebhookEndpoint(input)).resolves.toEqual({ ok: true, value: { deleted: false } });
    expect(api.requests.map((request) => request.method)).toEqual(['GET']);
  });

  it('proves access to the stored endpoint using the candidate key', async () => {
    const api = harness(() => json(endpoint));
    await expect(api.checkOrganizationWebhookEndpoint(input)).resolves.toEqual({ ok: true, value: { accessible: true } });
    expect(api.requests[0]?.url).toBe(`https://api.stripe.com/v1/webhook_endpoints/${webhookEndpointId}`);
    expect(api.requests[0]?.headers.get('authorization')).toBe(`Bearer ${restrictedKey}`);
  });

  it.each([
    { ...endpoint, id: 'we_other' },
    { ...endpoint, livemode: true },
    { ...endpoint, metadata: { organizationId: 'organization-b' } },
    { ...endpoint, metadata: { tenantId: 'tenant-a' } },
  ])('fails the account proof closed for an endpoint outside its slot', async (stored) => {
    const api = harness(() => json(stored));
    await expect(api.checkOrganizationWebhookEndpoint(input)).resolves.toEqual({ ok: true, value: { accessible: false } });
  });

  it.each([
    ['enabled', { ...endpoint, status: 'enabled', enabled_events: [...STRIPE_WEBHOOK_EVENTS] }, true],
    ['disabled', { ...endpoint, status: 'disabled', enabled_events: [...STRIPE_WEBHOOK_EVENTS] }, false],
    ['wrong URL', { ...endpoint, status: 'enabled', enabled_events: [...STRIPE_WEBHOOK_EVENTS], url: 'https://other.example.test/hook' }, false],
    ['missing events', { ...endpoint, status: 'enabled', enabled_events: STRIPE_WEBHOOK_EVENTS.slice(1) }, false],
  ] as const)('checks destination readiness for an endpoint that is %s', async (_label, stored, accessible) => {
    expect(await harness(() => json(stored)).checkOrganizationWebhookEndpoint({ ...input, webhookUrl }))
      .toEqual({ ok: true, value: { accessible } });
  });

  it('reports a malformed destination endpoint as an unavailable proof', async () => {
    const stored = { ...endpoint, status: 'enabled' };
    expect(await harness(() => json(stored)).checkOrganizationWebhookEndpoint({ ...input, webhookUrl }))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('refuses a missing organization destination endpoint', async () => {
    const api = harness(() => json({ error: { type: 'invalid_request_error', code: 'resource_missing' } }, 404));
    expect(await api.checkOrganizationWebhookEndpoint({ ...input, webhookUrl })).toEqual({ ok: true, value: { accessible: false } });
  });

  it('reports a definitely absent endpoint as inaccessible', async () => {
    const api = harness(() => json({ error: { type: 'invalid_request_error', code: 'resource_missing' } }, 404));
    expect(await api.checkOrganizationWebhookEndpoint(input)).toEqual({ ok: true, value: { accessible: false } });
  });

  it('returns a fixed account proof failure on a network error', async () => {
    const api = harness(() => { throw new Error('Connection lost'); });
    expect(await api.checkOrganizationWebhookEndpoint(input)).toEqual({
      ok: false, error: { code: 'validation', message: 'Stripe rejected organization webhook proof' },
    });
  });

  it('removes a newly created organization endpoint when the provider returns no signing secret', async () => {
    const api = harness(() => json({ ...endpoint, secret: '' }));
    expect((await api.configureOrganizationWebhook({ ...input, webhookUrl })).ok).toBe(false);
    expect(api.requests.map((request) => request.method)).toEqual(['POST', 'DELETE']);
  });

  it('does not clean up a workspace endpoint in an invalid registration response', async () => {
    const api = harness(() => json({ ...endpoint, secret: '', metadata: { tenantId: 'tenant-a' } }));
    expect((await api.configureOrganizationWebhook({ ...input, webhookUrl })).ok).toBe(false);
    expect(api.requests.map((request) => request.method)).toEqual(['POST']);
  });

  it('keeps provider diagnostics out of organization registration, cleanup and proof answers', async () => {
    const api = harness(() => json({ error: { type: 'invalid_request_error', message: `${restrictedKey} ${endpoint.secret} ${webhookEndpointId}` } }, 403));
    const answers = [
      await api.configureOrganizationWebhook({ ...input, webhookUrl }),
      await api.deleteOrganizationWebhookEndpoint(input),
      await api.checkOrganizationWebhookEndpoint(input),
    ];
    for (const value of [restrictedKey, endpoint.secret, webhookEndpointId]) expect(JSON.stringify(answers)).not.toContain(value);
    expect(answers[2]).toEqual({ ok: false, error: { code: 'validation', message: 'Stripe rejected organization webhook proof' } });
  });

  it.each(['rk_live_other', 'invalid-key', 'sk_test_unrestricted'])('rejects invalid or mismatched restricted key %s before any provider request', async (key) => {
    const api = harness(() => { throw new Error('Unexpected request'); });
    const mismatched = { ...input, restrictedKey: key };
    const answers = await Promise.all([
      api.configureOrganizationWebhook({ ...mismatched, webhookUrl }),
      api.checkOrganizationWebhookEndpoint(mismatched),
      api.deleteOrganizationWebhookEndpoint(mismatched),
      api.probeOrganizationStripePermissions({ ...mismatched, origin: 'https://platform.example.test' }),
    ]);
    expect(answers.every((answer) => !answer.ok)).toBe(true);
    expect(api.requests).toEqual([]);
  });

  it('refuses an organization key without invoice_read after every other probe succeeds', async () => {
    const api = harness((request) => {
      const path = new URL(request.url).pathname;
      if (path === '/v1/invoices') return json({ error: { type: 'invalid_request_error', code: 'more_permissions_required', message: 'Private diagnostic' } }, 403);
      if (path === '/v1/coupons' && request.method === 'POST') return json({ id: 'coupon_probe' });
      if (path === '/v1/promotion_codes' && request.method === 'POST') return json({ id: 'promo_probe' });
      if (path === '/v1/checkout/sessions' && request.method === 'POST') return json({ id: 'cs_probe' });
      if (path.startsWith('/v1/refunds/')) return json({ error: { type: 'invalid_request_error', code: 'resource_missing' } }, 404);
      return json({ object: 'list', data: [], has_more: false });
    });
    expect(await api.probeOrganizationStripePermissions({ ...input, origin: 'https://platform.example.test' })).toEqual({ ok: true, value: [
      { resource: 'Webhook Endpoints', permission: 'write', status: 'ok' },
      { resource: 'Subscriptions', permission: 'read', status: 'ok' },
      { resource: 'Invoices', permission: 'read', status: 'missing' },
      { resource: 'Coupons', permission: 'write', status: 'ok' },
      { resource: 'Promotion Codes', permission: 'write', status: 'ok' },
      { resource: 'Checkout Sessions', permission: 'write', status: 'ok' },
      { resource: 'Charges and Refunds', permission: 'write', status: 'ok' },
    ] });
    const invoiceRequests = api.requests.filter((request) => new URL(request.url).pathname === '/v1/invoices');
    expect(invoiceRequests).toHaveLength(1);
    expect(invoiceRequests[0]?.method).toBe('GET');
    expect(new URL(invoiceRequests[0]?.url ?? '').searchParams.get('limit')).toBe('1');
  });

  it('probes the supplied key using organization metadata and hides raw provider diagnostics', async () => {
    const bodies: URLSearchParams[] = [];
    const api = harness(async (request) => {
      if (request.method === 'POST') bodies.push(new URLSearchParams(await request.text()));
      const path = new URL(request.url).pathname;
      if (path === '/v1/coupons' && request.method === 'POST') return json({ id: 'coupon_probe' });
      if (path === '/v1/promotion_codes' && request.method === 'POST') return json({ id: 'promo_probe' });
      if (path === '/v1/checkout/sessions' && request.method === 'POST') return json({ id: 'cs_probe' });
      if (path.startsWith('/v1/refunds/')) return json({ error: {
        type: 'invalid_request_error', code: 'more_permissions_required', message: `${restrictedKey} ${endpoint.secret} ${webhookEndpointId}`,
      } }, 403);
      return json({ object: 'list', data: [], has_more: false });
    });
    const result = await api.probeOrganizationStripePermissions({ ...input, origin: 'https://platform.example.test' });
    expect(result).toMatchObject({ ok: true, value: [
      { resource: 'Webhook Endpoints', status: 'ok' }, { resource: 'Subscriptions', status: 'ok' },
      { resource: 'Invoices', status: 'ok' }, { resource: 'Coupons', status: 'ok' }, { resource: 'Promotion Codes', status: 'ok' },
      { resource: 'Checkout Sessions', status: 'ok' }, { resource: 'Charges and Refunds', status: 'missing' },
    ] });
    expect(api.requests.every((request) => request.headers.get('authorization') === `Bearer ${restrictedKey}`)).toBe(true);
    const marked = bodies.filter((body) => body.has('metadata[togetherProbe]'));
    expect(marked).toHaveLength(4);
    expect(marked.every((body) => body.get('metadata[organizationId]') === organizationId && !body.has('metadata[tenantId]'))).toBe(true);
    for (const value of [restrictedKey, endpoint.secret, webhookEndpointId]) expect(JSON.stringify(result)).not.toContain(value);
  });
});

const now = '2026-11-25T12:00:00.000Z';
const createdMinutesBefore = (minutes: number) => Math.floor(Date.parse(now) / 1000) - minutes * 60;
const listed = (id: string, overrides: Record<string, unknown> = {}) => ({
  ...endpoint, id, secret: undefined, created: createdMinutesBefore(30), ...overrides,
});
const firstPage = [
  listed('we_owned_first'),
  listed('we_workspace', { metadata: { tenantId: 'tenant-a' } }),
  listed('we_mixed', { metadata: { organizationId, tenantId: 'tenant-a' } }),
  listed('we_other_organization', { metadata: { organizationId: 'organization-b' } }),
  listed('we_other_mode', { livemode: true }),
  listed('we_unmarked', { metadata: {} }),
];
const secondPage = [listed('we_owned_recent', { created: createdMinutesBefore(5) }), listed('we_owned_second')];
const pagedList = (request: Request) => {
  const startingAfter = new URL(request.url).searchParams.get('starting_after');
  return startingAfter === null
    ? json({ object: 'list', url: '/v1/webhook_endpoints', has_more: true, data: firstPage })
    : json({ object: 'list', url: '/v1/webhook_endpoints', has_more: false, data: secondPage });
};

describe('organization Stripe endpoint listing', () => {
  it('follows every page and returns only endpoints owned by this organization and mode, without a workspace id', async () => {
    const api = harness(pagedList);
    expect(await api.listOrganizationWebhookEndpoints(input)).toEqual({ ok: true, value: [
      { webhookEndpointId: 'we_owned_first', createdAt: '2026-11-25T11:30:00.000Z' },
      { webhookEndpointId: 'we_owned_recent', createdAt: '2026-11-25T11:55:00.000Z' },
      { webhookEndpointId: 'we_owned_second', createdAt: '2026-11-25T11:30:00.000Z' },
    ] });
    expect(api.requests.map((request) => [request.method, new URL(request.url).pathname, new URL(request.url).searchParams.get('limit'), new URL(request.url).searchParams.get('starting_after')]))
      .toEqual([['GET', '/v1/webhook_endpoints', '100', null], ['GET', '/v1/webhook_endpoints', '100', 'we_unmarked']]);
    expect(api.requests.every((request) => request.headers.get('authorization') === `Bearer ${restrictedKey}`)).toBe(true);
  });

  it('fails without provider diagnostics when a page cannot be read', async () => {
    const api = harness((request) => new URL(request.url).searchParams.get('starting_after') === null
      ? json({ object: 'list', has_more: true, data: firstPage })
      : json({ error: { type: 'invalid_request_error', message: `${restrictedKey} ${endpoint.secret} ${webhookEndpointId}` } }, 403));
    const answer = await api.listOrganizationWebhookEndpoints(input);
    expect(answer).toEqual({ ok: false, error: { code: 'validation', message: 'Stripe rejected organization webhook listing' } });
    for (const value of [restrictedKey, endpoint.secret, webhookEndpointId, 'we_owned_first']) expect(JSON.stringify(answer)).not.toContain(value);
  });

  it('fails when the provider announces more endpoints without a page cursor', async () => {
    const api = harness(() => json({ object: 'list', has_more: true, data: [] }));
    expect(await api.listOrganizationWebhookEndpoints(input)).toEqual({ ok: false, error: { code: 'validation', message: 'Stripe organization webhook listing is incomplete' } });
  });

  it.each(['rk_live_other', 'invalid-key'])('rejects a mismatched key %s before listing', async (key) => {
    const api = harness(() => { throw new Error('Unexpected request'); });
    expect((await api.listOrganizationWebhookEndpoints({ ...input, restrictedKey: key })).ok).toBe(false);
    expect(api.requests).toEqual([]);
  });

  it('deletes, after a committed removal, only aged endpoints of this organization and mode across pages', async () => {
    const api = harness((request) => {
      const path = new URL(request.url).pathname;
      if (request.method === 'GET' && path === '/v1/webhook_endpoints') return pagedList(request);
      const id = path.split('/').at(-1) ?? '';
      const stored = [...firstPage, ...secondPage].find((candidate) => candidate.id === id);
      if (stored === undefined) return json({ error: { type: 'invalid_request_error', code: 'resource_missing' } }, 404);
      return json(request.method === 'DELETE' ? { id, object: 'webhook_endpoint', deleted: true } : stored);
    });
    const state: OrganizationStripeModeState = {
      key: { id: 'secret-1', organizationId, key: 'stripe.testRestrictedKey', ciphertext: restrictedKey, iv: 'iv', authTag: 'tag', maskedPreview: '••••vate', updatedAt: now },
      endpoint: null, inherited: false,
    };
    const errors: string[] = [];
    const ctx: OrganizationCtx = {
      identity: { userId: 'owner', email: 'owner@example.test', emailVerified: true },
      membership: { organizationId, role: 'owner', organizationStatus: 'active' },
    };
    const answer = await removeOrganizationStripeMode(ctx, { organizationId, mode: 'test' }, {
      organizationStripe: {
        readMode: async () => state,
        loadSlot: async () => ({ status: 'loaded', state }),
        configure: async () => { throw new Error('unused'); },
        reconcileConfiguration: async () => { throw new Error('unused'); },
        sweep: async (_org, value) => ({ status: 'swept', complete: await value.removeOrphans(state) }),
        remove: async (_org, value) => {
          const removed = await value.removeEndpoint(state);
          if (!removed.ok) return { status: 'provider_failed', error: removed.error };
          state.key = null;
          return { status: 'removed' };
        },
      },
      payment: api.provider,
      secretCrypto: { encrypt: () => { throw new Error('unused'); }, decrypt: (envelope) => ok(envelope.ciphertext) },
      clock: { nowIso: () => now }, ids: { nextId: () => 'id-1' }, appBaseUrl: 'https://platform.example.test',
      logger: { error: (message) => { errors.push(message); } },
    });
    expect(answer).toEqual({ ok: true, value: { removed: true } });
    expect(api.requests.filter((request) => request.method === 'DELETE').map((request) => new URL(request.url).pathname))
      .toEqual(['/v1/webhook_endpoints/we_owned_first', '/v1/webhook_endpoints/we_owned_second']);
    expect(errors).toEqual([]);
  });
});
