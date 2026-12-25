import { configureStripe, probeStripePermissions, INVOICE_LOOKUP_FAILURE_REASON, INVOICE_PARSE_FAILURE_REASON } from '#core/server/index.js';
import { applyStripeWebhookDelivery } from '#core/server/usecases/stripe-webhook-delivery.js';
import { createLegacyCheckoutHarness, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';
import { createTenantSecretRepositoryFake } from '#core/server/testing/tenant-secret-fake.js';
import { surfaceOriginsFixture } from '#core/server/testing/surface-origin-fakes.js';
import { err, hasConfirmedFullRefund, isStripeTermsUrlMissing, stripeTermsUrlMissing, validation, ok, tenantSettingsSchema, memberSubscriptionSchema, stripeSourceRefusalReason, type PaymentEventRejection } from '#core/domain/index.js';
import { describe, expect, it, vi } from 'vitest';
import Stripe from 'stripe';

import {
  STRIPE_WEBHOOK_API_VERSION,
  STRIPE_WEBHOOK_EVENTS,
  createStripePaymentProvider,
  stripeCancelAlreadySettled,
  stripeCheckoutSessionParams,
  stripeCouponParams,
} from './stripe.js';
import type { PaymentEventRejectionRepository, PaymentProvider, TenantSecretResolver } from '#core/server/index.js';
import { HANDLED_EVENT_TYPES } from '#core/server/index.js';
import oldApiAddressPaid from './fixtures/checkout-completed-2020-03-02-address-paid.json' with { type: 'json' };
import oldApiLockerFree from './fixtures/checkout-completed-2020-03-02-locker-free.json' with { type: 'json' };
import cloverAddressPaid from './fixtures/checkout-completed-2025-09-30-address-paid.json' with { type: 'json' };
import cloverLockerFree from './fixtures/checkout-completed-2025-09-30-locker-free.json' with { type: 'json' };
import { verifyAndEnrichStripeFixture } from './stripe-testing.js';
import { createStripeWebhookSourceFake, withWorkspaceOnlyResolver } from '#core/server/testing/payment-source-fake.js';

const webhookSecret = 'whsec_test_secret';
const stripe = new Stripe('sk_test_unused');
const provider = createStripePaymentProvider(withWorkspaceOnlyResolver({
  resolver: { resolve: async () => { throw new Error('unused'); } },
}));

const webhookUrl = 'https://app.example.test/api/webhooks/stripe/tenant-1';

const providerOverHttp = (
  respond: (request: Request) => Response,
  registered: unknown[] = [],
) => {
  const requests: Request[] = [];
  const httpClient = Stripe.createFetchHttpClient(async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const request = new Request(input, init);
    requests.push(request);
    if (request.method === 'GET') {
      return stripeJson({
        object: 'list',
        data: registered,
        has_more: false,
        url: '/v1/webhook_endpoints',
      });
    }
    return respond(request);
  });
  const created = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => { throw new Error('unused'); } },
    clientFactory: (key) => new Stripe(key, { httpClient, maxNetworkRetries: 0 }),
  }));
  if (created.configureWebhook === undefined) throw new Error('configureWebhook missing');
  if (created.deleteWebhookEndpoint === undefined) throw new Error('deleteWebhookEndpoint missing');
  return {
    configureWebhook: created.configureWebhook,
    deleteWebhookEndpoint: created.deleteWebhookEndpoint,
    requests,
  };
};

const stripeJson = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'request-id': 'req_123' },
  });

const subscriptionInvoiceLine = (proration: boolean, end: number) => ({
  parent: {
    type: 'subscription_item_details', invoice_item_details: null,
    subscription_item_details: { invoice_item: null, proration, proration_details: null, subscription: 'sub_1', subscription_item: 'si_1' },
  } satisfies Stripe.InvoiceLineItem.Parent,
  period: { start: 900_000_000, end },
});

const invoiceWebhook = (type: 'invoice.paid' | 'invoice.payment_failed', payments?: unknown, livemode = true, subscriptionMetadata?: Record<string, string>): string =>
  JSON.stringify({
    id: 'evt_clover_renewal', type, api_version: '2025-09-30.clover', livemode,
    data: { object: {
      id: 'in_renewal', payments,
      parent: { subscription_details: { subscription: 'sub_1', ...(subscriptionMetadata === undefined ? {} : { metadata: subscriptionMetadata }) } },
      amount_paid: 4900, amount_due: 5900, currency: 'pln',
      lines: { data: [subscriptionInvoiceLine(false, 916_387_200)], has_more: false },
    } },
  });

const webhookProviderOverHttp = (
  respond: (request: Request) => Response,
  validateInvoiceTenant?: Parameters<NonNullable<PaymentProvider['enrichWebhookInvoice']>>[1]['validateInvoiceTenant'],
  resolveRestrictedKey?: TenantSecretResolver['resolve'],
  validateCheckoutTenant?: Parameters<NonNullable<PaymentProvider['enrichWebhookInvoice']>>[1]['validateCheckoutTenant'],
) => {
  const requests: Request[] = [];
  const resolvedSecrets: Array<{ tenantId: string; key: string }> = [];
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async (tenantId, key) => {
      resolvedSecrets.push({ tenantId, key });
      if (resolveRestrictedKey !== undefined) return resolveRestrictedKey(tenantId, key);
      return ok(key === 'stripe.testRestrictedKey' ? 'rk_test_unused' : 'rk_live_unused');
    } },
    clientFactory: (key) => new Stripe(key, {
      maxNetworkRetries: 0,
      httpClient: Stripe.createFetchHttpClient(async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        requests.push(request);
        return respond(request);
      }),
    }),
  }));
  return {
    payment, requests, resolvedSecrets,
    verify: (payloadRaw: string, mode: 'live' | 'test' = 'live', signedPayload = payloadRaw) =>
      verifyAndEnrichStripeFixture(payment, {
        tenantId: 'tenant-a', mode, payloadRaw, webhookSecret,
        ...(validateInvoiceTenant === undefined ? {} : { validateInvoiceTenant }),
        ...(validateCheckoutTenant === undefined ? {} : { validateCheckoutTenant }),
        signatureHeader: stripe.webhooks.generateTestHeaderString({ payload: signedPayload, secret: webhookSecret }),
      }),
  };
};

const invoiceDeliveryHarness = (
  respond: (request: Request) => Response,
  ownership: 'owned' | 'unknown' | 'conflict' | 'stored' = 'owned',
) => {
  const h = createLegacyCheckoutHarness();
  const api = webhookProviderOverHttp(respond);
  const enrich = api.payment.enrichWebhookInvoice;
  if (enrich === undefined) throw new Error('Missing invoice enrichment');
  const rows = new Map<string, PaymentEventRejection>();
  const record = vi.fn<PaymentEventRejectionRepository['record']>(async (tenantId, { seenAt, ...input }) => {
    const existing = rows.get(input.eventId);
    const row = { ...input, tenantId, firstSeenAt: existing?.firstSeenAt ?? seenAt, lastSeenAt: seenAt,
      attempts: (existing?.attempts ?? 0) + 1, resolvedAt: null };
    rows.set(input.eventId, row);
    return row;
  });
  const resolve = vi.fn<PaymentEventRejectionRepository['resolve']>(async (_tenantId, eventId, resolvedAt, reason) => {
    const row = rows.get(eventId);
    if (row !== undefined && row.resolvedAt === null && (reason === undefined || row.reasonMessage === reason.reasonMessage)) {
      rows.set(eventId, { ...row, resolvedAt });
    }
  });
  const outbox = new Map<string, Parameters<typeof h.webhookDeps.emailOutbox.enqueue>[0]>();
  const dispatchEmail = vi.fn();
  let missingObjectId = false;
  const deps = {
    ...h.webhookDeps,
    dispatchEmail,
    emailOutbox: { ...h.webhookDeps.emailOutbox, enqueue: async (input: Parameters<typeof h.webhookDeps.emailOutbox.enqueue>[0]) => {
      if (!outbox.has(input.id)) outbox.set(input.id, input);
      return ok({ id: input.id });
    } },
    tenantSecrets: h.checkoutDeps.tenantSecrets,
    payment: { ...h.webhookDeps.payment, enrichWebhookInvoice: async (...[event, input]: Parameters<typeof enrich>) => {
      const result = await enrich(event, ownership === 'stored' ? input : { ...input, validateInvoiceTenant: async () => ok(ownership) });
      return result.ok && missingObjectId ? ok({ ...result.value, objectId: null }) : result;
    } },
    tenantAccess: { listStaffForTenant: async () => [{ userId: 'owner', email: 'owner@example.com', staffRole: 'owner' as const, language: 'en' as const }] },
    paymentEventRejections: { recordSourceRefusal: async () => undefined, record, resolve, listUnresolved: async () => [...rows.values()] },
  };
  const { secretCrypto } = h.checkoutDeps;
  if (secretCrypto === undefined) throw new Error('Missing secret crypto fixture');
  const admission = { endpoint: { kind: 'workspace' as const }, mode: 'live' as const, secretCrypto,
    stripeWebhookSource: createStripeWebhookSourceFake(() => deps) };
  const deliver = async (payloadRaw = invoiceWebhook('invoice.paid')) => {
    const verified = await api.payment.verifyWebhookEvent({ tenantId: legacyTenant.id, mode: 'live', payloadRaw, webhookSecret,
      signatureHeader: stripe.webhooks.generateTestHeaderString({ payload: payloadRaw, secret: webhookSecret }) });
    if (!verified.ok) return verified;
    return applyStripeWebhookDelivery(legacyTenant, { ...verified.value, mode: 'live' }, admission, deps);
  };
  return { ...h, deps, rows, record, resolve, api, deliver, outbox, removeObjectId: () => { missingObjectId = true; } };
};

describe('configureWebhook', () => {
  it('creates the endpoint through the Stripe client using a mocked HTTP transport', async () => {
    const stripeApi = providerOverHttp(() => stripeJson({
      id: 'we_123',
      object: 'webhook_endpoint',
      secret: 'whsec_generated',
      status: 'enabled',
      url: webhookUrl,
      enabled_events: STRIPE_WEBHOOK_EVENTS,
    }));

    await expect(stripeApi.configureWebhook({
      tenantId: 'tenant-1',
      restrictedKey: 'rk_test_private',
      webhookUrl,
    })).resolves.toEqual({
      ok: true,
      value: { webhookEndpointId: 'we_123', webhookSecret: 'whsec_generated' },
    });

    expect(stripeApi.requests).toHaveLength(2);
    expect(stripeApi.requests[0]?.method).toBe('GET');
    const request = stripeApi.requests[1];
    if (request === undefined) throw new Error('Stripe request missing');
    expect(request.method).toBe('POST');
    expect(request.url).toBe('https://api.stripe.com/v1/webhook_endpoints');
    expect(request.headers.get('authorization')).toBe('Bearer rk_test_private');
    const body = new URLSearchParams(await request.text());
    expect(body.get('url')).toBe(webhookUrl);
    expect(body.get('metadata[tenantId]')).toBe('tenant-1');
    expect(body.get('api_version')).toBe('2025-09-30.clover');
    expect(STRIPE_WEBHOOK_EVENTS.every((event) => [...body.values()].includes(event))).toBe(true);
  });

  it('pins new endpoints to the API version of the installed Stripe library', () => {
    expect(STRIPE_WEBHOOK_API_VERSION).toBe(Stripe.API_VERSION);
  });

  it('replaces the tenant endpoints of the same slot and preserves the other slot and other tenants', async () => {
    const stripeApi = providerOverHttp((request) => {
      if (request.method === 'DELETE') {
        const id = new URL(request.url).pathname.split('/').at(-1);
        return stripeJson({ id, object: 'webhook_endpoint', deleted: true });
      }
      return stripeJson({
        id: 'we_new',
        object: 'webhook_endpoint',
        secret: 'whsec_new',
        status: 'enabled',
        url: webhookUrl,
        enabled_events: STRIPE_WEBHOOK_EVENTS,
      });
    }, [
      {
        id: 'we_metadata',
        object: 'webhook_endpoint',
        metadata: { tenantId: 'tenant-1' },
        status: 'enabled',
        url: `${webhookUrl}?mode=test`,
      },
      {
        id: 'we_manual',
        object: 'webhook_endpoint',
        status: 'enabled',
        url: webhookUrl,
      },
      {
        id: 'we_renamed',
        object: 'webhook_endpoint',
        metadata: { tenantId: 'tenant-1' },
        status: 'enabled',
        url: 'https://old.example.test/api/webhooks/stripe/tenant-1',
      },
      {
        id: 'we_other',
        object: 'webhook_endpoint',
        metadata: { tenantId: 'tenant-2' },
        status: 'enabled',
        url: 'https://app.example.test/api/webhooks/stripe/tenant-2',
      },
    ]);

    await expect(stripeApi.configureWebhook({
      tenantId: 'tenant-1',
      restrictedKey: 'rk_live_private',
      webhookUrl,
    })).resolves.toEqual({
      ok: true,
      value: { webhookEndpointId: 'we_new', webhookSecret: 'whsec_new' },
    });
    expect(stripeApi.requests.map((request) => `${request.method} ${new URL(request.url).pathname}`))
      .toEqual([
        'GET /v1/webhook_endpoints',
        'DELETE /v1/webhook_endpoints/we_manual',
        'DELETE /v1/webhook_endpoints/we_renamed',
        'POST /v1/webhook_endpoints',
      ]);
  });

  it.each(['live', 'test'] as const)('preserves the neighboring workspace and other slot when reconfiguring %s on a shared account', async (mode) => {
    const registered: Array<{
      id: string; object: 'webhook_endpoint'; url: string;
      metadata: { tenantId: string }; status: 'enabled'; secret: string;
    }> = [];
    const deleted: string[] = [];
    const keys: string[] = [];
    let sequence = 0;
    const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
      resolver: { resolve: async () => { throw new Error('Unexpected secret lookup'); } },
      clientFactory: (key) => {
        keys.push(key);
        return new Stripe(key, {
          maxNetworkRetries: 0,
          httpClient: Stripe.createFetchHttpClient(async (input: string | URL | Request, init?: RequestInit) => {
            const request = new Request(input, init);
            if (request.method === 'GET') return stripeJson({ object: 'list', data: registered, has_more: false });
            if (request.method === 'DELETE') {
              const id = new URL(request.url).pathname.split('/').at(-1);
              if (id === undefined) throw new Error('Missing endpoint ID');
              deleted.push(id);
              const index = registered.findIndex((endpoint) => endpoint.id === id);
              if (index < 0) throw new Error('Unknown endpoint');
              registered.splice(index, 1);
              return stripeJson({ id, object: 'webhook_endpoint', deleted: true });
            }
            const body = new URLSearchParams(await request.text());
            sequence += 1;
            const url = body.get('url');
            const tenantId = body.get('metadata[tenantId]');
            if (url === null || !URL.canParse(url) || tenantId === null) throw new Error('Invalid webhook registration fields');
            const endpoint = {
              id: `we_${sequence}`, object: 'webhook_endpoint' as const, url,
              metadata: { tenantId }, status: 'enabled' as const,
              secret: `whsec_${sequence}`,
            };
            registered.push(endpoint);
            return stripeJson(endpoint);
          }),
        });
      },
    }));
    const secrets = createTenantSecretRepositoryFake();
    const configure = async (tenantId: string, slot: 'live' | 'test') => {
      const result = await configureStripe({ identity: {
        userId: 'owner-1', email: 'owner@example.com', name: 'Owner', emailVerified: true,
        tenantAccess: 'staff', tenantId, tenantSlug: tenantId, tenantName: tenantId, staffRole: 'owner',
        memberId: null, image: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null,
        memberLanguage: null, memberVideoAutoplay: false,
      } }, { restrictedKey: `rk_${slot}_shared_account`, mode: slot }, {
        payment, tenantSecrets: secrets.repository,
        secretCrypto: {
          encrypt: (plaintext) => ({ ciphertext: `encrypted:${plaintext}`, iv: 'iv', authTag: 'tag' }),
          decrypt: () => { throw new Error('Unexpected decryption'); },
        },
        ids: { nextId: () => `secret-${++sequence}` },
        clock: { nowIso: () => '2026-10-01T12:00:00.000Z' },
        appBaseUrl: 'https://example.com', baseDomain: 'example.com', singleTenantMode: false,
      });
      if (!result.ok) throw new Error(result.error.message);
      const endpoint = registered.find((candidate) => candidate.url === result.value.webhookUrl);
      if (endpoint === undefined) throw new Error('Missing registered webhook endpoint');
      const stored = (await secrets.repository.listByTenant(tenantId)).filter((row) => row.key.startsWith(slot === 'test' ? 'stripe.test' : 'stripe.') &&
        (slot === 'test' || !row.key.startsWith('stripe.test')));
      expect(stored.map(({ key, ciphertext }) => ({ key, ciphertext }))).toEqual([
        { key: slot === 'test' ? 'stripe.testWebhookSecret' : 'stripe.webhookSecret', ciphertext: `encrypted:${endpoint.secret}` },
        { key: slot === 'test' ? 'stripe.testRestrictedKey' : 'stripe.restrictedKey', ciphertext: `encrypted:rk_${slot}_shared_account` },
        { key: slot === 'test' ? 'stripe.testWebhookEndpointId' : 'stripe.webhookEndpointId', ciphertext: `encrypted:${endpoint.id}` },
      ]);
      return { webhookEndpointId: endpoint.id, webhookSecret: endpoint.secret };
    };

    const acmeLive = await configure('acme', 'live');
    const acmeTest = await configure('acme', 'test');
    const firstWorkspace = structuredClone(registered);
    const firstWorkspaceSecrets = structuredClone(await secrets.repository.listByTenant('acme'));
    const studioLive = await configure('studio', 'live');
    const studioTest = await configure('studio', 'test');
    expect(deleted).toEqual([]);
    expect(registered.filter((endpoint) => endpoint.metadata.tenantId === 'acme')).toEqual(firstWorkspace);
    const otherSlot = structuredClone(registered.find((endpoint) => endpoint.id ===
      (mode === 'live' ? studioTest.webhookEndpointId : studioLive.webhookEndpointId)));

    const otherSlotSecrets = structuredClone(secrets.rows.filter((row) => row.tenantId === 'studio' &&
      row.key.startsWith('stripe.test') === (mode === 'live')));
    const replacement = await configure('studio', mode);
    expect(await secrets.repository.listByTenant('acme')).toEqual(firstWorkspaceSecrets);
    expect(secrets.rows).toHaveLength(12);
    for (const secret of otherSlotSecrets) expect(secrets.rows).toContainEqual(secret);
    expect(deleted).toEqual([mode === 'live' ? studioLive.webhookEndpointId : studioTest.webhookEndpointId]);
    expect(registered).toHaveLength(4);
    expect(registered.filter((endpoint) => endpoint.metadata.tenantId === 'acme')).toEqual(firstWorkspace);
    expect(registered).toContainEqual(otherSlot);
    expect(new Set([acmeLive.webhookSecret, acmeTest.webhookSecret, studioLive.webhookSecret, studioTest.webhookSecret, replacement.webhookSecret]).size).toBe(5);
    expect(keys).toEqual(['live', 'test', 'live', 'test', mode].map((slot) => `rk_${slot}_shared_account`));
  });

  it('keeps the registered event list equal to the fulfillment handler set', () => {
    expect([...HANDLED_EVENT_TYPES]).toEqual([...STRIPE_WEBHOOK_EVENTS]);
    expect(STRIPE_WEBHOOK_EVENTS).toContain('checkout.session.async_payment_succeeded');
    expect(STRIPE_WEBHOOK_EVENTS).toContain('checkout.session.async_payment_failed');
  });

  it('deletes a newly registered endpoint during persistence cleanup', async () => {
    const stripeApi = providerOverHttp(() => stripeJson({
      id: 'we_created',
      object: 'webhook_endpoint',
      deleted: true,
    }));

    await expect(stripeApi.deleteWebhookEndpoint({
      restrictedKey: 'rk_test_private',
      webhookEndpointId: 'we_created',
    })).resolves.toEqual({ ok: true, value: { deleted: true } });
    expect(stripeApi.requests).toHaveLength(1);
    expect(stripeApi.requests[0]?.method).toBe('DELETE');
    expect(new URL(stripeApi.requests[0]?.url ?? '').pathname)
      .toBe('/v1/webhook_endpoints/we_created');
  });

  it('turns a rejected registration into a readable diagnostic', async () => {
    const stripeApi = providerOverHttp(() => stripeJson({
      error: { type: 'invalid_request_error', message: 'The key lacks webhook_endpoint write access' },
    }, 403));

    await expect(stripeApi.configureWebhook({
      tenantId: 'tenant-1',
      restrictedKey: 'rk_live_private',
      webhookUrl,
    })).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'validation',
        message: 'Stripe rejected webhook registration: The key lacks webhook_endpoint write access',
      },
    });
  });

  it('rejects a registration Stripe answers without a signing secret', async () => {
    const stripeApi = providerOverHttp(() => stripeJson({
      id: 'we_123',
      object: 'webhook_endpoint',
      status: 'enabled',
      url: webhookUrl,
      enabled_events: STRIPE_WEBHOOK_EVENTS,
    }));

    await expect(stripeApi.configureWebhook({
      tenantId: 'tenant-1',
      restrictedKey: 'rk_live_private',
      webhookUrl,
    })).resolves.toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});

const verify = (
  payload: string,
  secret = webhookSecret,
  signedPayload = payload,
  timestamp?: number,
) => provider.verifyWebhookEvent({ tenantId: 'tenant-a', mode: 'live',
  payloadRaw: payload,
  signatureHeader: stripe.webhooks.generateTestHeaderString({
    payload: signedPayload,
    secret: webhookSecret,
    ...(timestamp === undefined ? {} : { timestamp }),
  }),
  webhookSecret: secret,
});

describe('stripeCancelAlreadySettled', () => {
  it.each([
    [{ code: 'resource_missing', statusCode: 404 }, true],
    [
      {
        statusCode: 400,
        message: 'A canceled subscription can only update its cancellation_details.',
      },
      true,
    ],
    [{ statusCode: 500, message: 'Stripe is down' }, false],
    [undefined, false],
    ['resource_missing', false],
  ])('maps %j to %s', (cause, expected) => {
    expect(stripeCancelAlreadySettled(cause)).toBe(expected);
  });
});

describe('stripeCheckoutSessionParams', () => {
  it('maps the checkout expiry to Stripe expires_at in epoch seconds and omits it by default', () => {
    const input = {
      tenantId: 'tenant-a',
      productId: 'product-1',
      productName: 'Printed poster',
      priceCents: 4900,
      currency: 'PLN',
      successUrl: 'https://alpha.example.com/checkout/product-1?status=success',
      cancelUrl: 'https://alpha.example.com/checkout/product-1?status=cancelled',
    };
    expect(stripeCheckoutSessionParams({ ...input, expiresAt: '2026-11-05T10:30:00.000Z' }).expires_at).toBe(1793874600);
    expect('expires_at' in stripeCheckoutSessionParams(input)).toBe(false);
  });

  it('maps checkout intent into hosted payment fields and fulfillment metadata', () => {
    const params = stripeCheckoutSessionParams({
      tenantId: 'tenant-a',
      productId: 'product-1',
      productName: 'Course One',
      priceCents: 4900,
      currency: 'PLN',
      successUrl: 'https://alpha.example.com/checkout/product-1?status=success&session_id={CHECKOUT_SESSION_ID}',
      cancelUrl: 'https://alpha.example.com/checkout/product-1?status=cancelled',
      customerEmail: 'buyer@example.com',
      language: 'pl',
      checkoutConsentCaptureId: 'capture-opaque-1',
    });

    expect(params).toMatchObject({
      mode: 'payment',
      customer_email: 'buyer@example.com',
      locale: 'pl',
      metadata: {
        tenantId: 'tenant-a',
        productId: 'product-1',
        memberEmail: 'buyer@example.com',
        language: 'pl',
        checkoutConsentCaptureId: 'capture-opaque-1',
      },
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'pln',
            unit_amount: 4900,
            product_data: { name: 'Course One' },
          },
        },
      ],
    });
    expect(JSON.stringify(params.metadata)).not.toContain('Acme');
    expect(JSON.stringify(params.metadata)).not.toContain('5555555555');
  });

  it('uses custom UI with a return URL instead of hosted checkout URLs', () => {
    const params = stripeCheckoutSessionParams({
      tenantId: 'tenant-a',
      productId: 'product-1',
      productName: 'Course One',
      priceCents: 4900,
      currency: 'PLN',
      successUrl: 'https://alpha.example.com/checkout/product-1?status=success&test_purchase=1&session_id={CHECKOUT_SESSION_ID}',
      cancelUrl: 'https://alpha.example.com/checkout/product-1?status=cancelled',
      inline: true,
      customerEmail: 'buyer@example.test',
      checkoutBranding: { displayName: 'Example Shop' },
    });
    expect(params).toMatchObject({
      ui_mode: 'custom',
      return_url: 'https://alpha.example.com/checkout/product-1?status=success&test_purchase=1&session_id={CHECKOUT_SESSION_ID}',
    });
    expect(params).not.toHaveProperty('success_url');
    expect(params).not.toHaveProperty('cancel_url');
    expect(params).not.toHaveProperty('branding_settings');
  });

  it('tags a session bound to an attempt with its id and generation', () => {
    const input = { tenantId: 'tenant-a', productId: 'product-1', productName: 'Course One', priceCents: 4900, currency: 'PLN',
      successUrl: 'https://alpha.example.com/success?session_id={CHECKOUT_SESSION_ID}', cancelUrl: 'https://alpha.example.com/cancel',
      customerEmail: 'buyer@example.test' };
    const tags = { inlineAttemptId: 'attempt-1', inlineAttemptGeneration: '3' };
    expect(stripeCheckoutSessionParams({ ...input, inline: true, inlineAttempt: { id: 'attempt-1', generation: 3 } }).metadata).toMatchObject(tags);
    expect(stripeCheckoutSessionParams({ ...input, inlineAttempt: { id: 'attempt-1', generation: 3 } }).metadata).toMatchObject(tags);
    expect(stripeCheckoutSessionParams(input).metadata).not.toHaveProperty('inlineAttemptId');
    expect(stripeCheckoutSessionParams(input).metadata).not.toHaveProperty('inlineAttemptGeneration');
  });

  it('keeps every metadata value inside the Stripe 500-character cap', () => {
    const params = stripeCheckoutSessionParams({
      tenantId: 'tenant-a',
      productId: 'product-1',
      productName: 'Course One',
      priceCents: 4900,
      currency: 'PLN',
      successUrl: 'https://alpha.example.com/checkout/product-1?status=success',
      cancelUrl: 'https://alpha.example.com/checkout/product-1?status=cancelled',
      customerEmail: 'buyer@example.com',
      language: 'pl',
      priceId: 'price-1',
      checkoutConsentCaptureId: 'capture-opaque-1',
    });

    const values = Object.values(params.metadata ?? {});
    expect(values).not.toHaveLength(0);
    for (const value of values) {
      expect(String(value).length).toBeLessThanOrEqual(500);
    }
  });

  it('applies the server-selected promotion code', () => {
    const params = stripeCheckoutSessionParams({
      tenantId: 'tenant-a',
      productId: 'product-1',
      productName: 'Course One',
      priceCents: 4900,
      currency: 'PLN',
      successUrl: 'https://alpha.example.com/success',
      cancelUrl: 'https://alpha.example.com/cancel',
      promotionCodeId: 'promo-1',
      couponCheckoutSessionId: 'coupon-session-1',
    });
    expect(params.discounts).toEqual([{ promotion_code: 'promo-1' }]);
    expect(params.metadata).toMatchObject({ couponCheckoutSessionId: 'coupon-session-1' });
  });
});

describe('stripeCouponParams', () => {
  const input = {
    tenantId: 'tenant-a',
    couponId: 'coupon-1',
    code: 'SAVE',
    kind: 'percent' as const,
    value: 25,
    currency: 'PLN',
    recurringDuration: 'first_invoice' as const,
    stripeCouponId: null,
    stripePromotionCodeId: null,
  };

  it('mirrors a one-minor-unit amount or one-percent discount without scaling or a zero-discount coupon kind', () => {
    expect(stripeCouponParams({ ...input, kind: 'amount', value: 1 })).toMatchObject({ amount_off: 1, currency: 'pln' });
    expect(stripeCouponParams({ ...input, kind: 'percent', value: 1 })).toMatchObject({ percent_off: 1 });
  });

  it('maps first invoice percentage discounts to once', () => {
    expect(stripeCouponParams(input)).toMatchObject({ duration: 'once', percent_off: 25 });
  });

  it('maps forever fixed discounts with minor-unit currency', () => {
    expect(
      stripeCouponParams({
        ...input,
        kind: 'amount',
        value: 1200,
        recurringDuration: 'forever',
      }),
    ).toMatchObject({ duration: 'forever', amount_off: 1200, currency: 'pln' });
  });

  it('truncates the display name to the Stripe coupon name limit', () => {
    const code = `${'A'.repeat(40)}TAIL`;
    expect(stripeCouponParams({ ...input, code })).toMatchObject({ name: 'A'.repeat(40) });
  });
});

it('creates a coupon promotion through the Clover polymorphic promotion field', async () => {
  const requests: Request[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    return stripeJson(new URL(request.url).pathname === '/v1/coupons'
      ? { id: 'coupon_created', object: 'coupon' }
      : { id: 'promo_created', object: 'promotion_code' });
  };
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok('rk_live_unused') },
    clientFactory: (key) => new Stripe(key, {
      maxNetworkRetries: 0,
      httpClient: Stripe.createFetchHttpClient(fetchImpl),
    }),
  }));
  if (payment.ensureCouponPromotion === undefined) throw new Error('Coupon promotion support missing');
  expect(await payment.ensureCouponPromotion({
    tenantId: 'tenant-a', couponId: 'coupon-1', code: 'SAVE', kind: 'percent', value: 25,
    currency: 'PLN', recurringDuration: 'first_invoice', stripeCouponId: null, stripePromotionCodeId: null,
  })).toEqual(ok({ stripeCouponId: 'coupon_created', stripePromotionCodeId: 'promo_created' }));
  expect(requests).toHaveLength(2);
  const request = requests[1];
  if (request === undefined) throw new Error('Promotion request missing');
  expect(new URL(request.url).pathname).toBe('/v1/promotion_codes');
  expect(Object.fromEntries(new URLSearchParams(await request.text()))).toEqual({
    'promotion[type]': 'coupon', 'promotion[coupon]': 'coupon_created', code: 'SAVE',
    'metadata[tenantId]': 'tenant-a', 'metadata[couponId]': 'coupon-1',
  });
});

it.each([
  { code: 'SUMMER-20', expected: { code: 'SUMMER-20' } },
  { code: 'SUMMER_20 %', expected: { code: 'SUMMER20' } },
  { code: '-_-', expected: {} },
])('maps the local coupon code $code to Stripe promotion-code characters', async ({ code, expected }) => {
  const requests: Request[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    return stripeJson({ id: 'promo_created', object: 'promotion_code' });
  };
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok('rk_live_unused') },
    clientFactory: (key) => new Stripe(key, { maxNetworkRetries: 0, httpClient: Stripe.createFetchHttpClient(fetchImpl) }),
  }));
  if (payment.ensureCouponPromotion === undefined) throw new Error('Coupon promotion support missing');
  expect(await payment.ensureCouponPromotion({
    tenantId: 'tenant-a', couponId: 'coupon-1', code, kind: 'percent', value: 25,
    currency: 'PLN', recurringDuration: 'first_invoice', stripeCouponId: 'coupon_existing', stripePromotionCodeId: null,
  })).toEqual(ok({ stripeCouponId: 'coupon_existing', stripePromotionCodeId: 'promo_created' }));
  const request = requests[0];
  if (request === undefined) throw new Error('Promotion request missing');
  expect(requests).toHaveLength(1);
  expect(Object.fromEntries(new URLSearchParams(await request.text()))).toEqual({
    'promotion[type]': 'coupon', 'promotion[coupon]': 'coupon_existing', ...expected,
    'metadata[tenantId]': 'tenant-a', 'metadata[couponId]': 'coupon-1',
  });
});

it('lets Stripe generate the promotion code when the mapped code is already active', async () => {
  const requests: Request[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    return requests.length === 1
      ? stripeJson({ error: {
        type: 'invalid_request_error', code: 'resource_already_exists',
        message: 'An active promotion code with `code: SUMMER-20` already exists.',
      } }, 400)
      : stripeJson({ id: 'promo_generated', object: 'promotion_code' });
  };
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok('rk_live_unused') },
    clientFactory: (key) => new Stripe(key, { maxNetworkRetries: 0, httpClient: Stripe.createFetchHttpClient(fetchImpl) }),
  }));
  if (payment.ensureCouponPromotion === undefined) throw new Error('Coupon promotion support missing');
  expect(await payment.ensureCouponPromotion({
    tenantId: 'tenant-a', couponId: 'coupon-1', code: 'SUMMER-20', kind: 'percent', value: 25,
    currency: 'PLN', recurringDuration: 'first_invoice', stripeCouponId: 'coupon_existing', stripePromotionCodeId: null,
  })).toEqual(ok({ stripeCouponId: 'coupon_existing', stripePromotionCodeId: 'promo_generated' }));
  const bodies = await Promise.all(requests.map(async (request) => Object.fromEntries(new URLSearchParams(await request.text()))));
  const promotion = { 'promotion[type]': 'coupon', 'promotion[coupon]': 'coupon_existing', 'metadata[tenantId]': 'tenant-a', 'metadata[couponId]': 'coupon-1' };
  expect(bodies).toEqual([{ ...promotion, code: 'SUMMER-20' }, promotion]);
});

it('propagates other promotion-code rejections without retrying', async () => {
  const requests: Request[] = [];
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok('rk_live_unused') },
    clientFactory: (key) => new Stripe(key, {
      maxNetworkRetries: 0,
      httpClient: Stripe.createFetchHttpClient(async (input: string | URL | Request, init?: RequestInit) => {
        requests.push(new Request(input, init));
        return stripeJson({ error: { type: 'invalid_request_error', code: 'parameter_invalid_string', message: 'Invalid code' } }, 400);
      }),
    }),
  }));
  if (payment.ensureCouponPromotion === undefined) throw new Error('Coupon promotion support missing');
  expect(await payment.ensureCouponPromotion({
    tenantId: 'tenant-a', couponId: 'coupon-1', code: 'SUMMER-20', kind: 'percent', value: 25,
    currency: 'PLN', recurringDuration: 'first_invoice', stripeCouponId: 'coupon_existing', stripePromotionCodeId: null,
  })).toMatchObject({ ok: false, error: { code: 'validation', message: 'Stripe rejected the coupon request: Invalid code' } });
  expect(requests).toHaveLength(1);
});

describe('verifyWebhookEvent', () => {
  it('accepts a valid signature and rejects payload or secret tampering', async () => {
    const payload = JSON.stringify({
      id: 'evt_checkout',
      api_version: '2025-09-30.clover',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_1',
          customer_details: { email: 'buyer@example.test' },
          subscription: null,
          payment_intent: 'pi_1',
          invoice: 'in_1',
          amount_total: 4900,
          total_details: { amount_discount: 500 },
          metadata: { tenantId: 'tenant-a', productId: 'product-1' },
        },
      },
    });

    await expect(verify(payload)).resolves.toMatchObject({
      ok: true,
      value: {
        id: 'evt_checkout',
        apiVersion: '2025-09-30.clover',
        type: 'checkout.session.completed',
        objectId: 'cs_1',
        checkoutSession: {
          email: 'buyer@example.test',
          paymentIntentId: 'pi_1',
          invoiceId: 'in_1',
        },
      },
    });
    await expect(verify(
      payload.replace('buyer@example.test', 'attacker@example.test'),
      webhookSecret,
      payload,
    )).resolves.toMatchObject({
      ok: false,
      error: { code: 'validation' },
    });
    await expect(verify(payload, 'whsec_wrong')).resolves.toMatchObject({
      ok: false,
      error: { code: 'validation' },
    });
  });

  it('rejects stale signatures and malformed signature headers', async () => {
    const payload = JSON.stringify({
      id: 'evt_ignored',
      type: 'ignored',
      data: { object: { id: 'object_1' } },
    });

    await expect(
      verify(payload, webhookSecret, payload, Math.floor(Date.now() / 1000) - 600),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'validation' },
    });
    await expect(provider.verifyWebhookEvent({ tenantId: 'tenant-a', mode: 'live',
      payloadRaw: payload,
      signatureHeader: 'garbage',
      webhookSecret,
    })).resolves.toMatchObject({
      ok: false,
      error: { code: 'validation' },
    });
  });

  it.each([
    ['invoice.paid', {
      id: 'in_1',
      amount_paid: 4900,
      currency: 'pln',
      subscription: 'sub_1',
      charge: 'ch_1',
      payment_intent: 'pi_1',
      period_end: 916_387_200,
    }, { invoice: { subscriptionId: 'sub_1', chargeId: 'ch_1', paymentIntentId: 'pi_1', amountCents: 4900, currency: 'PLN' } }],
    ['invoice.payment_failed', {
      id: 'in_2',
      amount_due: 4900,
      currency: 'pln',
      subscription: 'sub_1',
    }, { invoice: { subscriptionId: 'sub_1', amountCents: 4900 } }],
    ['customer.subscription.updated', {
      id: 'sub_1',
      status: 'active',
      cancel_at_period_end: false,
      current_period_end: 916_387_200,
    }, { subscription: { id: 'sub_1', status: 'active', cancelAtPeriodEnd: false } }],
    ['customer.subscription.deleted', {
      id: 'sub_2',
      status: 'canceled',
      cancel_at_period_end: true,
      current_period_end: 916_387_200,
      ended_at: 916_387_200,
    }, {
      subscription: {
        id: 'sub_2',
        status: 'canceled',
        cancelAtPeriodEnd: true,
        currentPeriodEnd: '1999-01-15T08:00:00.000Z',
        endedAt: '1999-01-15T08:00:00.000Z',
      },
    }],
    ['charge.refunded', {
      id: 'ch_1',
      payment_intent: 'pi_1',
      invoice: 'in_1',
    }, { adjustment: { chargeId: 'ch_1', paymentIntentId: 'pi_1', invoiceId: 'in_1' } }],
    ['charge.dispute.created', {
      id: 'dp_1',
      charge: 'ch_1',
      payment_intent: 'pi_1',
    }, { adjustment: { chargeId: 'ch_1', paymentIntentId: 'pi_1', invoiceId: null } }],
  ] as const)('maps %s events', async (type, object, expected) => {
    const payload = JSON.stringify({ id: `evt_${type}`, type, data: { object } });
    await expect(verify(payload)).resolves.toMatchObject({
      ok: true,
      value: { type, objectId: object.id, checkoutSession: null, ...expected },
    });
  });

  it.each([
    ['payment intent', { type: 'payment_intent', payment_intent: 'pi_renewal' }, null, 'pi_renewal'],
    ['expanded payment intent', { type: 'payment_intent', payment_intent: { id: 'pi_renewal' } }, null, 'pi_renewal'],
    ['charge', { type: 'charge', charge: 'ch_renewal' }, 'ch_renewal', null],
    ['expanded charge', { type: 'charge', charge: { id: 'ch_renewal' } }, 'ch_renewal', null],
  ] as const)('maps a Clover renewal invoice with a %s', async (_name, payment, chargeId, paymentIntentId) => {
    const payload = JSON.stringify({
      id: 'evt_clover_renewal',
      type: 'invoice.paid',
      api_version: '2025-09-30.clover',
      data: { object: {
        id: 'in_renewal',
        parent: { subscription_details: { subscription: { id: 'sub_1' } } },
        amount_paid: 4900,
        currency: 'pln',
        lines: { data: [subscriptionInvoiceLine(false, 916_387_200)] },
        payments: { data: [{ status: 'paid', created: 916_000_000, payment }] },
      } },
    });
    expect(await verify(payload)).toMatchObject({
      ok: true,
      value: {
        objectId: 'in_renewal',
        invoice: {
          subscriptionId: 'sub_1', chargeId, paymentIntentId,
          amountCents: 4900, currency: 'PLN', periodEnd: '1999-01-15T08:00:00.000Z',
        },
      },
    });
  });

  it('uses the applicable subscription line instead of an irrelevant first invoice line', async () => {
    const payload = JSON.stringify({
      id: 'evt_invoice_line_selection', type: 'invoice.paid',
      data: { object: {
        id: 'in_line_selection', amount_paid: 4900, currency: 'pln', subscription: 'sub_1',
        lines: { data: [
          { type: 'invoiceitem', proration: false, period: { end: 900_000_000 } },
          { type: 'subscription', proration: true, period: { end: 901_000_000 } },
          { type: 'subscription', proration: false, period: { end: 916_387_200 } },
        ] },
      } },
    });
    expect(await verify(payload)).toMatchObject({
      ok: true, value: { invoice: { subscriptionId: 'sub_1', periodEnd: '1999-01-15T08:00:00.000Z' } },
    });
  });

  it.each([
    ['normal renewal', [subscriptionInvoiceLine(false, 916_387_200)], { periodStart: '1998-07-09T16:00:00.000Z', periodEnd: '1999-01-15T08:00:00.000Z' }],
    ['proration only', [subscriptionInvoiceLine(true, 1_900_000_000)], { periodEnd: null, renewsSubscription: false }],
    ['mixed invoice', [
      { parent: {
        type: 'invoice_item_details', subscription_item_details: null,
        invoice_item_details: { invoice_item: 'ii_1', proration: false, proration_details: null, subscription: null },
      } satisfies Stripe.InvoiceLineItem.Parent, period: { start: 900_000_000, end: 2_000_000_000 } },
      subscriptionInvoiceLine(true, 1_900_000_000), subscriptionInvoiceLine(false, 916_387_200),
    ], { periodStart: '1998-07-09T16:00:00.000Z', periodEnd: '1999-01-15T08:00:00.000Z' }],
    ['renewal of two items with one period', [subscriptionInvoiceLine(false, 916_387_200), subscriptionInvoiceLine(false, 916_387_200)],
      { periodStart: '1998-07-09T16:00:00.000Z', periodEnd: '1999-01-15T08:00:00.000Z' }],
    ['renewal of items with periods of different length', [subscriptionInvoiceLine(false, 910_000_000), subscriptionInvoiceLine(false, 916_387_200)],
      { periodStart: '1998-07-09T16:00:00.000Z', periodEnd: '1999-01-15T08:00:00.000Z' }],
  ] as const)('maps the paid subscription period for a Clover %s', async (_label, lines, expected) => {
    const payload = JSON.stringify({
      id: 'evt_clover_period', type: 'invoice.paid', api_version: STRIPE_WEBHOOK_API_VERSION,
      data: { object: {
        id: 'in_clover_period', parent: { subscription_details: { subscription: 'sub_1' } },
        amount_paid: 4900, currency: 'pln', period_end: 2_100_000_000, lines: { data: lines, has_more: false },
      } },
    });

    const result = await verify(payload);

    expect(result).toMatchObject({ ok: true, value: { invoice: expected } });
    if (result.ok && expected.periodEnd !== null) expect(result.value.invoice).not.toHaveProperty('renewsSubscription');
  });

  it.each([
    ['two lines with the latest end start at different times', [subscriptionInvoiceLine(false, 916_387_200),
      { ...subscriptionInvoiceLine(false, 916_387_200), period: { start: 910_000_000, end: 916_387_200 } }]],
    ['one of two lines with the latest end has no start', [subscriptionInvoiceLine(false, 916_387_200),
      { ...subscriptionInvoiceLine(false, 916_387_200), period: { end: 916_387_200 } }]],
    ['the line has no start', [{ ...subscriptionInvoiceLine(false, 916_387_200), period: { end: 916_387_200 } }]],
    ['the line has no period', [{ parent: subscriptionInvoiceLine(false, 0).parent }]],
    ['the payload does not hold every line', [subscriptionInvoiceLine(false, 916_387_200)], true],
  ])('reports no period start when %s', async (_label, lines, hasMore = false) => {
    const result = await verify(JSON.stringify({
      id: 'evt_period_start', type: 'invoice.paid', api_version: STRIPE_WEBHOOK_API_VERSION,
      data: { object: {
        id: 'in_period_start', parent: { subscription_details: { subscription: 'sub_1' } },
        amount_paid: 4900, currency: 'pln', period_end: 916_387_200, lines: { data: lines, has_more: hasMore },
      } },
    }));

    expect(result).toMatchObject({ ok: true, value: { invoice: { periodEnd: '1999-01-15T08:00:00.000Z' } } });
    if (result.ok) expect(result.value.invoice).not.toHaveProperty('periodStart');
  });

  it('does not renew from a replayed legacy proration invoice or its invoice-level period', async () => {
    const payload = JSON.stringify({
      id: 'evt_legacy_proration', type: 'invoice.paid', api_version: '2024-06-20',
      data: { object: {
        id: 'in_legacy_proration', subscription: 'sub_1', period_end: 2_100_000_000,
        lines: { data: [{ type: 'subscription', proration: true, period: { end: 1_900_000_000 } }], has_more: false },
      } },
    });
    expect(await verify(payload)).toMatchObject({ ok: true, value: { invoice: { periodEnd: null, renewsSubscription: false } } });
  });

  describe('invoice line list completeness', () => {
    const lineListWebhook = (lines: unknown) => JSON.stringify({
      id: 'evt_line_list', type: 'invoice.paid', livemode: true,
      data: { object: {
        id: 'in_line_list', subscription: 'sub_1', amount_paid: 500, currency: 'pln', period_end: 2_100_000_000,
        payments: { data: [{ status: 'paid', payment: { payment_intent: 'pi_paid' } }] }, lines,
      } },
    });
    const verifyOnly = (api: ReturnType<typeof webhookProviderOverHttp>, payload: string) => api.payment.verifyWebhookEvent({
      tenantId: 'tenant-a', mode: 'live', payloadRaw: payload, webhookSecret,
      signatureHeader: stripe.webhooks.generateTestHeaderString({ payload, secret: webhookSecret }),
    });

    it.each([
      ['proration lines', [subscriptionInvoiceLine(true, 1_900_000_000)]],
      ['an empty list', []],
    ] as const)('reads the lines of a list with %s and no has_more before deciding the period', async (_label, data) => {
      let linesAvailable = false;
      const api = webhookProviderOverHttp((request) => {
        if (!new URL(request.url).pathname.endsWith('/lines')) return stripeJson({ id: 'in_line_list', payments: { data: [] } });
        return linesAvailable
          ? stripeJson({ data: [{ id: 'il_proration', ...subscriptionInvoiceLine(true, 1_900_000_000) }], has_more: false })
          : stripeJson({ error: { type: 'api_error', message: 'Unavailable' } }, 500);
      });
      const payload = lineListWebhook({ data });

      const verified = await verifyOnly(api, payload);
      expect(verified).toMatchObject({ ok: true, value: { invoiceNeedsLineLookup: true, invoiceNeedsPaymentLookup: true, invoice: { periodEnd: null } } });
      if (verified.ok) expect(verified.value.invoice).not.toHaveProperty('renewsSubscription');
      expect(await api.verify(payload)).toMatchObject({ ok: false, error: { message: 'Stripe invoice enrichment failed' } });
      linesAvailable = true;
      expect(await api.verify(payload)).toMatchObject({
        ok: true, value: { invoiceLookupSucceeded: true, invoice: { periodEnd: null, renewsSubscription: false } },
      });
    });

    const fetchedLinesProvider = (lines: unknown[]) => webhookProviderOverHttp((request) =>
      new URL(request.url).pathname.endsWith('/lines')
        ? stripeJson({ data: lines, has_more: false })
        : stripeJson({ id: 'in_line_list', payments: { data: [] } }));
    const fetchedProration = { id: 'il_proration', ...subscriptionInvoiceLine(true, 1_900_000_000) };
    const unclassifiedLine = { id: 'il_unclassified', parent: null };

    it('rejects a fetched list whose only lines besides prorations cannot be classified', async () => {
      const api = fetchedLinesProvider([fetchedProration, unclassifiedLine]);

      expect(await api.verify(lineListWebhook({ data: [subscriptionInvoiceLine(true, 1_900_000_000)] })))
        .toMatchObject({ ok: false, error: { code: 'internal', message: 'Stripe invoice enrichment failed' } });
    });

    it.each([
      ['a subscription line beside an unclassified one', [fetchedProration, unclassifiedLine,
        { id: 'il_subscription', ...subscriptionInvoiceLine(false, 916_387_200) }], { periodStart: '1998-07-09T16:00:00.000Z', periodEnd: '1999-01-15T08:00:00.000Z' }],
      ['a typed legacy subscription line', [{ id: 'il_typed', type: 'subscription', proration: false, period: { end: 916_387_200 } }],
        { periodEnd: '1999-01-15T08:00:00.000Z' }],
      ['only classified non-renewing lines', [fetchedProration, { id: 'il_item', type: 'invoiceitem', proration: false, period: { end: 2_000_000_000 } }],
        { periodEnd: null, renewsSubscription: false }],
    ] as const)('decides the period of a fetched list with %s from its classified lines', async (_label, lines, expected) => {
      const result = await fetchedLinesProvider([...lines]).verify(lineListWebhook({ data: [subscriptionInvoiceLine(true, 1_900_000_000)] }));

      expect(result).toMatchObject({ ok: true, value: { invoiceLookupSucceeded: true, invoice: expected } });
      if (result.ok && expected.periodEnd !== null) expect(result.value.invoice).not.toHaveProperty('renewsSubscription');
    });

    it.each([
      ['an empty list', [], { periodEnd: null, renewsSubscription: false }],
      ['a regular subscription line', [subscriptionInvoiceLine(false, 916_387_200)], { periodEnd: '1999-01-15T08:00:00.000Z' }],
    ] as const)('trusts a complete list with %s without a lookup', async (_label, data, expected) => {
      const api = webhookProviderOverHttp(() => { throw new Error('Unexpected invoice lookup'); });
      const payload = lineListWebhook({ data, has_more: false });

      const verified = await verifyOnly(api, payload);
      expect(verified).toMatchObject({ ok: true, value: { invoice: expected } });
      if (verified.ok) {
        expect(verified.value).not.toHaveProperty('invoiceNeedsLineLookup');
        if (expected.periodEnd !== null) expect(verified.value.invoice).not.toHaveProperty('renewsSubscription');
      }
      expect(await api.verify(payload)).toMatchObject({ ok: true, value: { invoice: expected } });
      expect(api.requests).toEqual([]);
    });

    it.each([
      ['has_more: false', { has_more: false }], ['has_more: true', { has_more: true }], ['no has_more', {}],
    ] as const)('reads the lines of an embedded list with %s whose only non-proration line cannot be classified', async (_label, completeness) => {
      const api = fetchedLinesProvider([fetchedProration, unclassifiedLine]);
      const payload = lineListWebhook({ data: [subscriptionInvoiceLine(true, 1_900_000_000), { ...unclassifiedLine, period: { end: 2_000_000_000 } }], ...completeness });

      const verified = await verifyOnly(api, payload);
      expect(verified).toMatchObject({ ok: true, value: { invoiceNeedsLineLookup: true, invoiceNeedsPaymentLookup: true, invoice: { periodEnd: null } } });
      if (verified.ok) expect(verified.value.invoice).not.toHaveProperty('renewsSubscription');
      expect(await api.verify(payload)).toMatchObject({ ok: false, error: { code: 'internal', message: 'Stripe invoice enrichment failed' } });
    });

    it.each([
      ['has_more: false', { has_more: false }], ['has_more: true', { has_more: true }], ['no has_more', {}],
    ] as const)('extends access from the recognized subscription line of the read list when an embedded list with %s holds an unclassified line', async (_label, completeness) => {
      const api = fetchedLinesProvider([fetchedProration, unclassifiedLine, { id: 'il_subscription', ...subscriptionInvoiceLine(false, 916_387_200) }]);
      const payload = lineListWebhook({ data: [{ ...unclassifiedLine, period: { end: 2_000_000_000 } }], ...completeness });

      const result = await api.verify(payload);
      expect(result).toMatchObject({ ok: true, value: { invoiceLookupSucceeded: true, invoice: { periodEnd: '1999-01-15T08:00:00.000Z' } } });
      if (result.ok) expect(result.value.invoice).not.toHaveProperty('renewsSubscription');
    });

    it('extends an embedded list only from its recognized subscription line beside an unclassified one', async () => {
      const api = webhookProviderOverHttp(() => { throw new Error('Unexpected invoice lookup'); });
      const payload = lineListWebhook({ data: [
        { ...unclassifiedLine, period: { end: 2_000_000_000 } }, subscriptionInvoiceLine(false, 916_387_200),
      ], has_more: false });

      const verified = await verifyOnly(api, payload);
      expect(verified).toMatchObject({ ok: true, value: { invoice: { periodEnd: '1999-01-15T08:00:00.000Z' } } });
      if (verified.ok) expect(verified.value).not.toHaveProperty('invoiceNeedsLineLookup');
      expect(await api.verify(payload)).toMatchObject({ ok: true, value: { invoice: { periodEnd: '1999-01-15T08:00:00.000Z' } } });
      expect(api.requests).toEqual([]);
    });
  });

  it.each([
    ['invoice.paid', 'paid'],
    ['invoice.payment_failed', 'open'],
  ] as const)('selects the newest %s payment independently of list order', async (type, status) => {
    const payload = JSON.stringify({
      id: 'evt_clover_payment_selection', type,
      data: { object: {
        id: 'in_renewal',
        amount_paid: 4900, amount_due: 4900,
        charge: 'ch_legacy', payment_intent: 'pi_legacy',
        payments: { data: [
          { status, created: 100, payment: { payment_intent: 'pi_older', charge: 'ch_older' } },
          { status: 'canceled', created: 150, payment: { payment_intent: 'pi_canceled' } },
          { status, created: 200, payment: { payment_intent: 'pi_latest', charge: 'ch_latest' } },
          ...(status === 'paid' ? [{ status: 'open', created: 300, payment: { payment_intent: 'pi_unpaid' } }] : []),
        ] },
      } },
    });
    expect(await verify(payload)).toMatchObject({
      ok: true,
      value: { invoice: { chargeId: 'ch_latest', paymentIntentId: 'pi_latest', amountCents: 4900 } },
    });
  });

  it.each([
    ['missing', undefined], ['null', null], ['empty', { data: [] }],
  ] as const)('accepts a failed invoice with %s payments without resolving credentials or looking up payments', async (_label, payments) => {
    const ownership = vi.fn(async () => ok('owned' as const));
    const api = webhookProviderOverHttp(
      () => { throw new Error('Unexpected invoice lookup'); }, ownership,
      async () => err(validation('Stripe credentials are unavailable')),
    );

    const result = await api.verify(invoiceWebhook('invoice.payment_failed', payments));

    expect(result).toMatchObject({ ok: true, value: {
      type: 'invoice.payment_failed', objectId: 'in_renewal',
      invoice: { subscriptionId: 'sub_1', amountCents: 5900, periodEnd: '1999-01-15T08:00:00.000Z' },
    } });
    if (result.ok) expect(result.value).not.toHaveProperty('invoiceNeedsPaymentLookup');
    expect(ownership).toHaveBeenCalledOnce();
    expect(api.resolvedSecrets).toEqual([]);
    expect(api.requests).toEqual([]);
  });

  describe('invoice.paid invoice payment lookup', () => {
    const type = 'invoice.paid';
    it.each([
      ['missing', undefined], ['null', null], ['empty', { data: [] }],
    ] as const)('loads %s payments from a Clover invoice using the tenant key', async (_label, payments) => {
      const payment = { type: 'payment_intent', payment_intent: 'pi_renewal' };
      const api = webhookProviderOverHttp(() => stripeJson({
        id: 'in_renewal', amount_paid: 9900, amount_due: 0, currency: 'usd',
        parent: { subscription_details: { subscription: 'sub_later' } },
        lines: { data: [subscriptionInvoiceLine(false, 1_900_000_000)] },
        payments: { data: [{ status: type === 'invoice.paid' ? 'paid' : 'open', payment }] },
      }));
      expect(await api.verify(invoiceWebhook(type, payments))).toEqual(ok({
        id: 'evt_clover_renewal', apiVersion: '2025-09-30.clover', type, objectId: 'in_renewal', livemode: true, checkoutSession: null,
        invoiceLookupSucceeded: true,
        invoice: {
          subscriptionId: 'sub_1', chargeId: null, paymentIntentId: 'pi_renewal',
          amountCents: type === 'invoice.paid' ? 4900 : 5900,
          currency: 'PLN', periodStart: '1998-07-09T16:00:00.000Z', periodEnd: '1999-01-15T08:00:00.000Z',
        },
      }));
      expect(api.resolvedSecrets).toEqual([{ tenantId: 'tenant-a', key: 'stripe.restrictedKey' }]);
      expect(api.requests).toHaveLength(1);
      const request = api.requests[0];
      expect(request?.method).toBe('GET');
      expect(request?.url).toBe('https://api.stripe.com/v1/invoices/in_renewal?expand[0]=payments');
      expect(request?.headers.get('authorization')).toBe('Bearer rk_live_unused');
      expect(request?.headers.get('stripe-version')).toBe('2025-09-30.clover');
    });

    it('loads charge correlation with the test slot credentials', async () => {
      const api = webhookProviderOverHttp(() => stripeJson({
        id: 'in_renewal', payments: { data: [{
          status: type === 'invoice.paid' ? 'paid' : 'open',
          payment: { type: 'charge', charge: 'ch_renewal' },
        }] },
      }));
      expect(await api.verify(invoiceWebhook(type, undefined, false), 'test')).toMatchObject({
        ok: true, value: { livemode: false, invoice: { chargeId: 'ch_renewal', paymentIntentId: null } },
      });
      expect(api.resolvedSecrets).toEqual([{ tenantId: 'tenant-a', key: 'stripe.testRestrictedKey' }]);
      expect(api.requests).toHaveLength(1);
      expect(api.requests[0]?.headers.get('authorization')).toBe('Bearer rk_test_unused');
    });

    it('returns the workspace credential refusal without contacting Stripe', async () => {
      const workspaceError = validation('Workspace Stripe credentials are unavailable');
      const resolveWorkspace = vi.fn(async () => err(workspaceError));
      const resolveEffective = vi.fn(async () => ok('rk_live_unused'));
      const transport = vi.fn(async () => stripeJson({ id: 'in_renewal', payments: { data: [] } }));
      const clientFactory = vi.fn((key: string) => new Stripe(key, {
        httpClient: Stripe.createFetchHttpClient(transport), maxNetworkRetries: 0,
      }));
      const payment = createStripePaymentProvider({
        resolver: { resolve: resolveEffective },
        workspaceResolver: { scope: 'workspace', resolve: resolveWorkspace },
        clientFactory,
      });
      const payloadRaw = invoiceWebhook(type);
      const result = await verifyAndEnrichStripeFixture(payment, {
        tenantId: 'tenant-a', mode: 'live', payloadRaw, webhookSecret,
        signatureHeader: stripe.webhooks.generateTestHeaderString({ payload: payloadRaw, secret: webhookSecret }),
      });

      expect(result).toStrictEqual(err(validation('Stripe invoice enrichment failed')));
      expect(resolveWorkspace).toHaveBeenCalledExactlyOnceWith('tenant-a', 'stripe.restrictedKey');
      expect(resolveEffective).not.toHaveBeenCalled();
      expect(clientFactory).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    });

    it('does not fetch payments already included in the verified event', async () => {
      const api = webhookProviderOverHttp(() => { throw new Error('Unexpected invoice lookup'); });
      expect(await api.verify(invoiceWebhook(type, { data: [{
        status: 'paid', payment: { payment_intent: 'pi_included' },
      }] }))).toMatchObject({ ok: true, value: { invoice: { paymentIntentId: 'pi_included' } } });
      expect(api.resolvedSecrets).toEqual([]);
      expect(api.requests).toEqual([]);
    });

    it.each([403, 500])('propagates lookup HTTP %i failures for webhook retry', async (status) => {
      const api = webhookProviderOverHttp(() => stripeJson({
        error: { type: 'api_error', message: 'Invoice payment lookup unavailable' },
      }, status));
      expect(await api.verify(invoiceWebhook(type))).toMatchObject({ ok: false, error: { code: 'internal', message: 'Stripe invoice enrichment failed' } });
      expect(api.requests).toHaveLength(1);
    });

    it.each([
      { id: 'in_renewal' },
      { id: 'in_renewal', payments: null },
      { id: 'in_wrong', payments: { data: [] } },
    ])('rejects an unusable lookup response %j', async (response) => {
      const api = webhookProviderOverHttp(() => stripeJson(response));
      expect(await api.verify(invoiceWebhook(type))).toMatchObject({ ok: false, error: { code: 'internal', message: 'Stripe invoice enrichment failed' } });
    });

    it('allows invoices with no associated payment after lookup', async () => {
      const api = webhookProviderOverHttp(() => stripeJson({ id: 'in_renewal', payments: { data: [] } }));
      expect(await api.verify(invoiceWebhook(type))).toMatchObject({
        ok: true, value: { invoice: { chargeId: null, paymentIntentId: null } },
      });
      expect(api.requests).toHaveLength(1);
    });
  });

  describe('invoice line pagination', () => {
    const payload = JSON.stringify({
      id: 'evt_paginated', type: 'invoice.paid', livemode: true,
      data: { object: {
        id: 'in_renewal', subscription: 'sub_1', amount_paid: 4900, currency: 'pln',
        payments: { data: [{ status: 'paid', payment: { payment_intent: 'pi_paid' } }] },
        period_end: 2_100_000_000,
        lines: { data: [{ id: 'il_proration', ...subscriptionInvoiceLine(true, 1_900_000_000) }], has_more: true },
      } },
    });

    it.each([true, false])('classifies the invoice only after reading all pages (renewal: %s)', async (renewal) => {
      const api = webhookProviderOverHttp((request) => {
        const url = new URL(request.url);
        if (!url.pathname.endsWith('/lines')) return stripeJson({ id: 'in_renewal', payments: { data: [] } });
        if (!url.searchParams.has('starting_after')) return stripeJson({
          data: [{ id: 'il_proration', ...subscriptionInvoiceLine(true, 1_900_000_000) }], has_more: true,
        });
        expect(url.searchParams.get('starting_after')).toBe('il_proration');
        return stripeJson({ data: [{ id: 'il_last', ...subscriptionInvoiceLine(!renewal, 916_387_200) }], has_more: false });
      });
      const verified = await api.payment.verifyWebhookEvent({ tenantId: 'tenant-a', mode: 'live', payloadRaw: payload, webhookSecret,
        signatureHeader: stripe.webhooks.generateTestHeaderString({ payload, secret: webhookSecret }) });
      expect(verified).toMatchObject({ ok: true, value: { invoiceNeedsLineLookup: true, invoiceNeedsPaymentLookup: true } });
      if (verified.ok) expect(verified.value.invoice).not.toHaveProperty('renewsSubscription');
      const result = await api.verify(payload);
      expect(result).toMatchObject({ ok: true, value: { invoiceLookupSucceeded: true, invoice: renewal
        ? { periodEnd: '1999-01-15T08:00:00.000Z' }
        : { periodEnd: null, renewsSubscription: false } } });
      if (result.ok && renewal) expect(result.value.invoice).not.toHaveProperty('renewsSubscription');
      expect(api.requests).toHaveLength(3);
    });

    it('does not consume a delivery after pagination failure and renews after the later page is recovered', async () => {
      let available = false;
      const periodEnd = 1_798_761_600;
      const h = invoiceDeliveryHarness((request) => {
        const url = new URL(request.url);
        if (!url.pathname.endsWith('/lines')) return stripeJson({ id: 'in_renewal', payments: { data: [] } });
        if (!url.searchParams.has('starting_after')) return stripeJson({
          data: [{ id: 'il_proration', ...subscriptionInvoiceLine(true, 1_900_000_000) }], has_more: true,
        });
        return available ? stripeJson({ data: [{ id: 'il_renewal', ...subscriptionInvoiceLine(false, periodEnd) }], has_more: false })
          : stripeJson({ error: { type: 'api_error', message: 'Unavailable' } }, 500);
      });
      const subscription = memberSubscriptionSchema.parse({
        id: 'subscription-paginated', tenantId: legacyTenant.id, memberId: 'buyer', productId: 'course-1', priceId: 'price-course-1',
        mode: 'live', provider: 'stripe', providerSubscriptionId: 'sub_1', status: 'active', currentPeriodEnd: '2026-11-15T10:00:00.000Z',
        cancelAtPeriodEnd: false, couponId: null, couponDiscountCents: 0, couponRecurringDuration: null,
        createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z',
      });
      vi.spyOn(h.deps.subscriptions, 'findByProviderSubscriptionId').mockResolvedValue(subscription);
      const update = vi.spyOn(h.deps.subscriptions, 'update');
      expect(await h.deliver(payload)).toMatchObject({ ok: false, error: { code: 'internal' } });
      expect(update).not.toHaveBeenCalled();
      expect(h.orders).toHaveLength(0);
      expect([...h.rows.values()]).toMatchObject([{ resolvedAt: null, reasonMessage: INVOICE_LOOKUP_FAILURE_REASON }]);
      available = true;
      expect(await h.deliver(payload)).toEqual(ok({ received: true, processed: true }));
      expect(update).toHaveBeenCalledExactlyOnceWith(legacyTenant.id, { ...subscription,
        currentPeriodEnd: new Date(periodEnd * 1000).toISOString(), updatedAt: '2026-11-15T10:00:00.000Z' });
      expect(h.orders).toHaveLength(1);
      expect(h.orders[0]).toMatchObject({ status: 'paid', providerObjectIds: { invoice: 'in_renewal' } });
      expect(await h.deliver(payload)).toEqual(ok({ received: true, processed: false }));
      expect(h.orders).toHaveLength(1);
    });

    it.each(['http failure', 'missing cursor', 'malformed page'] as const)('rejects incomplete line lookup on %s', async (failure) => {
      const api = webhookProviderOverHttp((request) => {
        if (!new URL(request.url).pathname.endsWith('/lines')) return stripeJson({ id: 'in_renewal', payments: { data: [] } });
        if (failure === 'http failure') return stripeJson({ error: { type: 'api_error', message: 'Unavailable' } }, 500);
        if (failure === 'missing cursor') return stripeJson({ data: [subscriptionInvoiceLine(true, 1_900_000_000)], has_more: true });
        return stripeJson({ data: [], has_more: 'unknown' });
      });
      expect(await api.verify(payload)).toMatchObject({ ok: false, error: { message: 'Stripe invoice enrichment failed' } });
      expect(api.requests).toHaveLength(2);
    });
  });

  describe('unparseable invoice events', () => {
    const unparseableWebhook = (type: 'invoice.paid' | 'invoice.payment_failed', subscription: string | null, livemode = true) => JSON.stringify({
      id: `evt_unparseable_${type}`, type, livemode,
      data: { object: { id: 'in_unparseable', subscription, amount_paid: 'not a number', amount_due: 'not a number', currency: 'pln' } },
    });

    it.each(['invoice.paid', 'invoice.payment_failed'] as const)('rejects %s of an owned subscription as retryable and visible to staff', async (type) => {
      const h = invoiceDeliveryHarness(() => { throw new Error('Unexpected invoice lookup'); });
      const update = vi.spyOn(h.deps.subscriptions, 'update');

      expect(await h.deliver(unparseableWebhook(type, 'sub_1'))).toMatchObject({ ok: false, error: { code: 'internal' } });
      expect(await h.deliver(unparseableWebhook(type, 'sub_1'))).toMatchObject({ ok: false, error: { code: 'internal' } });

      expect([...h.rows.values()]).toMatchObject([{ eventType: type, attempts: 2, resolvedAt: null, reasonMessage: INVOICE_PARSE_FAILURE_REASON }]);
      expect(h.outbox.size).toBe(1);
      expect(update).not.toHaveBeenCalled();
      expect(h.orders).toHaveLength(0);
      expect(h.api.requests).toEqual([]);
    });

    it.each([
      ['an unknown subscription', 'unknown', 'sub_1', true],
      ['no subscription', 'owned', null, true],
      ['the opposite mode', 'owned', 'sub_1', false],
    ] as const)('acknowledges an unparseable invoice of %s as before', async (_label, ownership, subscription, livemode) => {
      const h = invoiceDeliveryHarness(() => { throw new Error('Unexpected invoice lookup'); }, ownership);

      expect(await h.deliver(unparseableWebhook('invoice.paid', subscription, livemode))).toEqual(ok({ received: true, processed: false }));

      expect(h.rows.size).toBe(0);
      expect(h.outbox.size).toBe(0);
      expect(h.orders).toHaveLength(0);
    });

    it.each(['invoice.paid', 'invoice.payment_failed'] as const)('acknowledges an unparseable %s of a stored subscription of the other payment mode', async (type) => {
      const h = invoiceDeliveryHarness(() => { throw new Error('Unexpected invoice lookup'); }, 'stored');
      vi.spyOn(h.deps.subscriptions, 'findByProviderSubscriptionId').mockResolvedValue(memberSubscriptionSchema.parse({
        id: 'subscription-test-mode', tenantId: legacyTenant.id, memberId: 'buyer', productId: 'course-1', priceId: 'price-course-1',
        mode: 'test', provider: 'stripe', providerSubscriptionId: 'sub_1', status: 'active', currentPeriodEnd: '2026-11-15T10:00:00.000Z',
        cancelAtPeriodEnd: false, couponId: null, couponDiscountCents: 0, couponRecurringDuration: null,
        createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z',
      }));
      const update = vi.spyOn(h.deps.subscriptions, 'update');

      expect(await h.deliver(unparseableWebhook(type, 'sub_1'))).toEqual(ok({ received: true, processed: false }));

      expect(h.rows.size).toBe(0);
      expect(h.outbox.size).toBe(0);
      expect(update).not.toHaveBeenCalled();
      expect(h.orders).toHaveLength(0);
      expect(h.api.requests).toEqual([]);
    });
  });

  describe('invoice lookup rejection recovery', () => {
    it.each(['missing subscription', 'business refusal', 'thrown failure'] as const)('resolves only the recovered lookup after a real adapter request despite %s', async (recovery) => {
      let available = false;
      const h = invoiceDeliveryHarness(() => available
        ? stripeJson({ id: 'in_renewal', payments: { data: [{ status: 'paid', payment: { payment_intent: 'pi_recovered' } }] } })
        : stripeJson({ error: { type: 'api_error', message: 'Unavailable' } }, 500));
      const first = await h.deliver();
      expect(first).toMatchObject({ ok: false, error: { code: 'internal' } });
      expect(await h.deliver()).toEqual(first);
      expect([...h.rows.values()]).toMatchObject([{ attempts: 2, resolvedAt: null, reasonMessage: INVOICE_LOOKUP_FAILURE_REASON }]);
      expect(h.outbox.size).toBe(1);
      available = true;
      const resolvedAt = '2026-11-15T12:00:00.000Z';
      h.setNow(resolvedAt);
      if (recovery === 'business refusal') h.removeObjectId();
      if (recovery === 'thrown failure') vi.spyOn(h.deps.authPort, 'initialize').mockRejectedValue(new Error('Auth unavailable'));
      if (recovery === 'thrown failure') await expect(h.deliver()).rejects.toThrow('Auth unavailable');
      else expect(await h.deliver()).toEqual(recovery === 'business refusal'
        ? err(validation('Payment event is missing its object id')) : ok({ received: true, processed: false }));
      expect(h.api.requests).toHaveLength(3);
      expect(h.resolve).toHaveBeenCalledWith(legacyTenant.id, 'evt_clover_renewal', resolvedAt, { reasonMessage: INVOICE_LOOKUP_FAILURE_REASON });
      expect([...h.rows.values()]).toMatchObject([{ attempts: 2, resolvedAt }]);
      expect(h.record).toHaveBeenCalledTimes(2);
      expect(h.outbox.size).toBe(1);
    });

    it.each(['unknown', 'conflict'] as const)('leaves stored lookup rejections open when %s ownership skips the adapter request', async (ownership) => {
      const h = invoiceDeliveryHarness(() => { throw new Error('Unexpected request'); }, ownership);
      await h.record(legacyTenant.id, { eventId: 'evt_clover_renewal', eventType: 'invoice.paid', checkoutSessionId: null,
        reasonCode: 'internal', reasonMessage: INVOICE_LOOKUP_FAILURE_REASON, seenAt: '2026-11-15T10:00:00.000Z' });
      expect(await h.deliver()).toEqual(ok({ received: true, processed: false }));
      expect(h.api.requests).toHaveLength(0);
      expect([...h.rows.values()]).toMatchObject([{ resolvedAt: null, attempts: 1 }]);
      expect(h.resolve).not.toHaveBeenCalled();
    });

    it.each([stripeSourceRefusalReason('live'), { reasonCode: 'validation' as const, reasonMessage: 'The payment did not pass validation' }])('preserves an unrelated rejection after a successful lookup: $reasonCode', async (reason) => {
      const h = invoiceDeliveryHarness(() => stripeJson({ id: 'in_renewal', payments: { data: [] } }));
      await h.record(legacyTenant.id, { eventId: 'evt_clover_renewal', eventType: 'invoice.paid', checkoutSessionId: null,
        ...reason, seenAt: '2026-11-15T10:00:00.000Z' });
      expect(await h.deliver()).toEqual(ok({ received: true, processed: false }));
      expect(h.api.requests).toHaveLength(1);
      expect([...h.rows.values()]).toMatchObject([{ ...reason, resolvedAt: null, attempts: 1 }]);
    });
  });

  describe('first subscription checkout payment lookup', () => {
    const subscriptionCheckout = (overrides: Record<string, unknown> = {}, type = 'checkout.session.completed', livemode = true): string =>
      JSON.stringify({
        id: 'evt_first_checkout', type, api_version: '2025-09-30.clover', livemode,
        data: { object: {
          id: 'cs_first', customer_details: { email: 'buyer@example.test' },
          subscription: 'sub_1', invoice: 'in_first', payment_intent: null, payment_status: 'paid',
          amount_total: 4900, metadata: { tenantId: 'tenant-a', productId: 'product-1' },
          ...overrides,
        } },
      });
    const firstInvoice = (payments: unknown[], subscription = 'sub_1') => stripeJson({
      id: 'in_first', parent: { subscription_details: { subscription } }, payments: { data: payments },
    });

    it('stores the payment intent and charge of the paid first invoice', async () => {
      const api = webhookProviderOverHttp(() => firstInvoice([
        { status: 'paid', created: 100, payment: { type: 'payment_intent', payment_intent: 'pi_first', charge: 'ch_first' } },
      ]));
      expect(await api.verify(subscriptionCheckout())).toMatchObject({
        ok: true,
        value: { objectId: 'cs_first', checkoutSession: { subscriptionId: 'sub_1', invoiceId: 'in_first', paymentIntentId: 'pi_first', chargeId: 'ch_first' } },
      });
      expect(api.resolvedSecrets).toEqual([{ tenantId: 'tenant-a', key: 'stripe.restrictedKey' }]);
      expect(api.requests.map((request) => request.url)).toEqual(['https://api.stripe.com/v1/invoices/in_first?expand[0]=payments']);
    });

    it.each([
      ['an unpaid first invoice', [{ status: 'open', payment: { payment_intent: 'pi_open' } }], 'sub_1'],
      ['an invoice of another subscription', [{ status: 'paid', payment: { payment_intent: 'pi_other' } }], 'sub_other'],
    ] as const)('keeps the checkout without payment references for %s', async (_label, payments, subscription) => {
      const api = webhookProviderOverHttp(() => firstInvoice([...payments], subscription));
      const result = await api.verify(subscriptionCheckout());
      expect(result).toMatchObject({ ok: true, value: { checkoutSession: { paymentIntentId: null } } });
      expect(result.ok && result.value.checkoutSession).not.toHaveProperty('chargeId');
    });

    it.each([403, 500])('propagates lookup HTTP %i failures for webhook retry', async (status) => {
      const api = webhookProviderOverHttp(() => stripeJson({ error: { type: 'api_error', message: 'unavailable' } }, status));
      expect(await api.verify(subscriptionCheckout())).toMatchObject({ ok: false, error: { code: 'internal', message: 'Stripe invoice enrichment failed' } });
    });

    it.each([
      ['foreign checkout ownership', 'foreign' as const],
      ['checkout ownership conflict', 'conflict' as const],
    ])('does not look up the first invoice for %s', async (_label, ownership) => {
      const preflight = vi.fn(async () => ok(ownership));
      const api = webhookProviderOverHttp(() => { throw new Error('Unexpected invoice lookup'); }, undefined, undefined, preflight);
      const result = await api.verify(subscriptionCheckout());
      expect(result).toMatchObject({ ok: true, value: { checkoutSession: { paymentIntentId: null } } });
      if (ownership === 'foreign' && result.ok) expect(result.value).toHaveProperty('foreignTenant', true);
      if (ownership === 'conflict' && result.ok) expect(result.value).not.toHaveProperty('foreignTenant');
      expect(preflight).toHaveBeenCalledOnce();
      expect(api.resolvedSecrets).toEqual([]);
      expect(api.requests).toEqual([]);
    });

    it.each([
      ['a checkout that already names its payment intent', subscriptionCheckout({ payment_intent: 'pi_checkout' })],
      ['an unpaid checkout', subscriptionCheckout({ payment_status: 'unpaid' })],
      ['a one-time checkout', subscriptionCheckout({ subscription: null })],
      ['a failed async payment', subscriptionCheckout({}, 'checkout.session.async_payment_failed')],
      ['a checkout of another workspace', subscriptionCheckout({ metadata: { tenantId: 'tenant-b', productId: 'product-1' } })],
      ['a checkout from the other payment mode', subscriptionCheckout({}, 'checkout.session.completed', false)],
    ])('does not look up the first invoice for %s', async (_label, payload) => {
      const api = webhookProviderOverHttp(() => { throw new Error('Unexpected invoice lookup'); });
      await api.verify(payload);
      expect(api.requests).toEqual([]);
    });
  });

  it.each([
    { metadata: { tenantId: 'tenant-b' } },
    { customer: { id: 'cus-foreign', metadata: { tenantId: 'tenant-b' } } },
    { subscription_details: { metadata: { tenantId: 'tenant-b' } } },
    { parent: { subscription_details: { subscription: 'sub-foreign', metadata: { tenantId: 'tenant-b' } } } },
  ])('marks foreign invoice ownership before resolving credentials or retrieving payments: %j', async (ownership) => {
    const api = webhookProviderOverHttp(() => { throw new Error('Unexpected invoice lookup'); });
    const payload = JSON.stringify({ id: 'evt-foreign', type: 'invoice.paid', livemode: true,
      data: { object: { id: 'in-foreign', ...ownership } } });
    const result = await api.verify(payload);
    expect(result).toMatchObject({ ok: true, value: { id: 'evt-foreign', type: 'invoice.paid', objectId: 'in-foreign', checkoutSession: null, foreignTenant: true } });
    if (result.ok) expect(result.value.invoice).toBeUndefined();
    expect(api.resolvedSecrets).toEqual([]);
    expect(api.requests).toEqual([]);
  });

  it.each(['customer.subscription.updated', 'customer.subscription.deleted'] as const)(
    'marks explicit foreign ownership on %s without a lookup', async (type) => {
      const api = webhookProviderOverHttp(() => { throw new Error('Unexpected Stripe lookup'); });
      const payload = JSON.stringify({ id: 'evt-foreign-subscription', type, livemode: true,
        data: { object: { id: 'sub-foreign', metadata: { tenantId: 'tenant-b' }, status: 'active' } },
      });
      expect(await api.verify(payload)).toMatchObject({ ok: true, value: { type, objectId: 'sub-foreign', checkoutSession: null, foreignTenant: true } });
      expect(api.resolvedSecrets).toEqual([]);
      expect(api.requests).toEqual([]);
    },
  );

  it('propagates rejected invoice ownership before resolving credentials or retrieving payments', async () => {
    const checked: string[] = [];
    const api = webhookProviderOverHttp(() => { throw new Error('Unexpected invoice lookup'); }, async (event) => {
      checked.push(event.invoice?.subscriptionId ?? 'missing');
      return err(validation('Stripe invoice does not belong to the webhook tenant'));
    });
    expect(await api.verify(invoiceWebhook('invoice.paid'))).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(checked).toEqual(['sub_1']);
    expect(api.resolvedSecrets).toEqual([]);
    expect(api.requests).toEqual([]);
  });

  it.each(['invoice.paid', 'invoice.payment_failed'] as const)('marks stored foreign ownership on metadata-free %s before resolving credentials or retrieving payments', async (type) => {
    const preflight = vi.fn(async () => ok('foreign' as const));
    const api = webhookProviderOverHttp(() => { throw new Error('Unexpected invoice lookup'); }, preflight);
    expect(await api.verify(invoiceWebhook(type))).toEqual(ok({
      id: 'evt_clover_renewal', apiVersion: '2025-09-30.clover', type, livemode: true, objectId: 'in_renewal', checkoutSession: null, foreignTenant: true,
    }));
    expect(preflight).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      invoice: expect.objectContaining({ subscriptionId: 'sub_1' }),
    }));
    expect(api.resolvedSecrets).toEqual([]);
    expect(api.requests).toEqual([]);
  });

  it('keeps the invoice correlation of an explicitly owned ownership conflict without retrieving payments', async () => {
    const preflight = vi.fn(async () => ok('conflict' as const));
    const api = webhookProviderOverHttp(() => { throw new Error('Unexpected invoice lookup'); }, preflight);
    const result = await api.verify(invoiceWebhook('invoice.paid', undefined, true, { tenantId: 'tenant-a' }));
    expect(preflight).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tenantIds: ['tenant-a'] }));
    expect(result).toMatchObject({ ok: true, value: { objectId: 'in_renewal', tenantIds: ['tenant-a'], invoice: { subscriptionId: 'sub_1' } } });
    if (result.ok) expect(result.value).not.toHaveProperty('foreignTenant');
    expect(api.resolvedSecrets).toEqual([]);
    expect(api.requests).toEqual([]);
  });

  it.each([
    ['invoice.paid', undefined], ['invoice.paid', 'tenant-a'],
    ['invoice.payment_failed', undefined], ['invoice.payment_failed', 'tenant-a'],
  ] as const)('accepts an unknown %s before checkout completion without a lookup (tenant metadata: %s)', async (type, tenantId) => {
    const checked: string[] = [];
    const api = webhookProviderOverHttp(() => { throw new Error('Unexpected invoice lookup'); }, async (event) => {
      checked.push(event.invoice?.subscriptionId ?? 'missing');
      return ok('unknown');
    });
    const payload = JSON.stringify({ id: 'evt-initial-invoice', type, livemode: true,
      data: { object: { id: 'in-initial', amount_paid: 4900, amount_due: 4900, currency: 'usd',
        parent: { subscription_details: { subscription: 'sub-initial',
          ...(tenantId === undefined ? {} : { metadata: { tenantId } }),
        } },
      } },
    });
    expect(await api.verify(payload)).toMatchObject({ ok: true, value: {
      type, objectId: 'in-initial', invoice: null,
    } });
    expect(checked).toEqual(['sub-initial']);
    expect(api.resolvedSecrets).toEqual([]);
    expect(api.requests).toEqual([]);
  });

  it('retrieves payments for a metadata-free invoice with a known local subscription', async () => {
    const api = webhookProviderOverHttp(() => stripeJson({ id: 'in_renewal', payments: {
      data: [{ status: 'paid', payment: { payment_intent: 'pi_renewal' } }],
    } }), async () => ok('owned'));
    expect(await api.verify(invoiceWebhook('invoice.paid'))).toMatchObject({
      ok: true, value: { invoice: { subscriptionId: 'sub_1', paymentIntentId: 'pi_renewal' } },
    });
    expect(api.requests).toHaveLength(1);
  });

  it.each(['customer.subscription.updated', 'customer.subscription.deleted'] as const)(
    'accepts metadata-free %s for an abandoned initial subscription without a lookup', async (type) => {
      const api = webhookProviderOverHttp(() => { throw new Error('Unexpected Stripe lookup'); });
      const payload = JSON.stringify({ id: 'evt-abandoned', type, livemode: true,
        data: { object: { id: 'sub-abandoned', status: 'incomplete_expired', cancel_at_period_end: false } },
      });
      expect(await api.verify(payload)).toMatchObject({ ok: true, value: {
        type, objectId: 'sub-abandoned', subscription: { id: 'sub-abandoned', status: 'incomplete_expired' },
      } });
      expect(api.resolvedSecrets).toEqual([]);
      expect(api.requests).toEqual([]);
    },
  );

  it('rejects an invalid invoice signature before resolving credentials or fetching payments', async () => {
    const api = webhookProviderOverHttp(() => { throw new Error('Unexpected invoice lookup'); });
    const payload = invoiceWebhook('invoice.paid');
    expect(await api.verify(payload.replace('in_renewal', 'in_tampered'), 'live', payload))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(api.resolvedSecrets).toEqual([]);
    expect(api.requests).toEqual([]);
  });

  it.each(['live', 'test'] as const)('leaves mismatched events for fulfillment to ignore on the %s slot', async (mode) => {
    const api = webhookProviderOverHttp(() => { throw new Error('Unexpected invoice lookup'); });
    expect(await api.verify(invoiceWebhook('invoice.paid', undefined, mode !== 'live'), mode))
      .toMatchObject({ ok: true, value: { livemode: mode !== 'live' } });
    expect(api.resolvedSecrets).toEqual([]);
    expect(api.requests).toEqual([]);
  });

  it('retains pre-Clover invoice IDs when the expanded payment list is empty', async () => {
    const api = webhookProviderOverHttp(() => stripeJson({ id: 'in_legacy', payments: { data: [] } }));
    const payload = JSON.stringify({
      id: 'evt_legacy_payment', type: 'invoice.paid', api_version: '2024-06-20', livemode: true,
      data: { object: { id: 'in_legacy', charge: { id: 'ch_legacy' }, payment_intent: { id: 'pi_legacy' },
        lines: { data: [{ type: 'subscription', proration: false, period: { end: 916_387_200 } }], has_more: false } } },
    });
    expect(await api.verify(payload)).toMatchObject({
      ok: true, value: { invoice: { chargeId: 'ch_legacy', paymentIntentId: 'pi_legacy' } },
    });
    expect(api.requests).toHaveLength(1);
  });

  it.each([
    ['checkout.session.completed', 'unpaid'],
    ['checkout.session.async_payment_succeeded', 'paid'],
    ['checkout.session.async_payment_failed', 'unpaid'],
  ] as const)('maps %s with payment status %s', async (type, paymentStatus) => {
    const payload = JSON.stringify({
      id: `evt_${type}`,
      type,
      data: {
        object: {
          id: 'cs_async',
          payment_status: paymentStatus,
          amount_total: 4900,
          metadata: { tenantId: 'tenant-a', productId: 'product-1' },
        },
      },
    });
    await expect(verify(payload)).resolves.toMatchObject({
      ok: true,
      value: { type, objectId: 'cs_async', checkoutSession: { paymentStatus } },
    });
  });

  it.each([
    [{ refunded: true, amount: 4900, amount_refunded: 4900 }, true, true],
    [{ refunded: true }, true, true],
    [{ refunded: false, amount: 4900, amount_refunded: 1000 }, false, false],
    [{ refunded: false, amount: 4900, amount_refunded: 4900 }, true, true],
    [{ refunded: false, amount: 4900 }, true, false],
    [{ refunded: false, amount_refunded: 4900 }, true, false],
    [{ refunded: false, amount: 0, amount_refunded: 0 }, true, false],
    [{}, true, false],
  ] as const)('maps refund coverage %j', async (refundFields, full, confirmed) => {
    const payload = JSON.stringify({
      id: 'evt_refund_coverage',
      type: 'charge.refunded',
      data: { object: { id: 'ch_1', payment_intent: 'pi_1', invoice: 'in_1', ...refundFields } },
    });
    const event = await verify(payload);
    expect(event).toMatchObject({ ok: true, value: { adjustment: { refund: { full } } } });
    const coverage = event.ok ? event.value.adjustment?.refund : null;
    expect(coverage == null ? null : hasConfirmedFullRefund(coverage)).toBe(confirmed);
  });

  const succeededRefund = { id: 're_1', amount: 2000, status: 'succeeded' };
  const remainingRefund = { id: 're_2', amount: 2900, status: 'succeeded' };
  const refundWebhook = (eventFields = {}, chargeFields = {}): string => JSON.stringify({
    id: 'evt_refund_status', type: 'charge.refunded', api_version: STRIPE_WEBHOOK_API_VERSION, livemode: true,
    ...eventFields,
    data: { object: { id: 'ch_1', payment_intent: 'pi_1', refunded: true, amount: 4900, amount_refunded: 4900, ...chargeFields } },
  });

  it('checks admission only after verifying the signature and skips a refused refund lookup', async () => {
    const api = webhookProviderOverHttp(() => stripeJson({ has_more: false, data: [succeededRefund, remainingRefund] }));
    const payloadRaw = refundWebhook();
    const admitProviderLookup = vi.fn(async () => false);
    const input = { tenantId: 'tenant-a', mode: 'live' as const, payloadRaw, webhookSecret, admitProviderLookup };
    expect(await api.payment.verifyWebhookEvent({ ...input, signatureHeader: 'invalid' })).toMatchObject({ ok: false });
    expect(admitProviderLookup).not.toHaveBeenCalled();
    expect(await api.payment.verifyWebhookEvent({ ...input,
      signatureHeader: stripe.webhooks.generateTestHeaderString({ payload: payloadRaw, secret: webhookSecret }),
    })).toMatchObject({ ok: true, value: { providerLookupRefused: true } });
    expect(admitProviderLookup).toHaveBeenCalledOnce();
    expect(api.requests).toEqual([]);
  });

  it.each([
    ['all succeeded', [succeededRefund, remainingRefund], true],
    ['pending', [succeededRefund, { ...remainingRefund, status: 'pending' }], false],
    ['failed', [succeededRefund, { ...remainingRefund, status: 'failed' }], false],
    ['duplicate refund', [succeededRefund, { ...remainingRefund, id: succeededRefund.id }], false],
    ['insufficient succeeded amount', [succeededRefund], false],
    ['empty list', [], false],
  ] as const)('checks the API list for a full charge: %s', async (_label, refunds, confirmed) => {
    const api = webhookProviderOverHttp(() => stripeJson({ has_more: false, data: refunds }));
    const event = await api.verify(refundWebhook());
    expect(event).toMatchObject({ ok: true, value: { adjustment: { refund: { full: true } } } });
    const coverage = event.ok ? event.value.adjustment?.refund : null;
    expect(coverage?.allRefundsSucceeded === true).toBe(confirmed);
    expect(api.requests.map(({ url }) => new URL(url).search)).toEqual(['?charge=ch_1&limit=100']);
  });

  it('reads both refund pages on the connected account from the signed event', async () => {
    const api = webhookProviderOverHttp((request) => new URL(request.url).searchParams.has('starting_after')
      ? stripeJson({ has_more: false, data: [remainingRefund] })
      : stripeJson({ has_more: true, data: [succeededRefund] }));
    expect(await api.verify(refundWebhook({ account: 'acct_connected' }))).toMatchObject({
      ok: true, value: { adjustment: { refund: { allRefundsSucceeded: true } } },
    });
    expect(api.requests.map(({ url, headers }) => [new URL(url).search, headers.get('stripe-account')])).toEqual([
      ['?charge=ch_1&limit=100', 'acct_connected'],
      ['?charge=ch_1&limit=100&starting_after=re_1', 'acct_connected'],
    ]);
  });

  it('uses the organization webhook key and Stripe context only after routing to a tenant', async () => {
    const api = webhookProviderOverHttp(() => stripeJson({ has_more: false, data: [succeededRefund, remainingRefund] }));
    const payloadRaw = refundWebhook({ context: 'acct_context' });
    const input = {
      mode: 'live', payloadRaw, webhookSecret,
      credentialSource: { kind: 'organization', restrictedKey: 'rk_live_organization_fixture' },
      signatureHeader: stripe.webhooks.generateTestHeaderString({ payload: payloadRaw, secret: webhookSecret }),
    } as const;
    expect(await api.payment.verifyWebhookEvent({ ...input, tenantId: null })).toMatchObject({ ok: true });
    expect(api.requests).toEqual([]);
    expect(await api.payment.verifyWebhookEvent({ ...input, tenantId: 'tenant-a' })).toMatchObject({
      ok: true, value: { adjustment: { refund: { allRefundsSucceeded: true } } },
    });
    expect(api.resolvedSecrets).toEqual([]);
    expect(api.requests.map(({ headers }) => [headers.get('authorization'), headers.get('stripe-context')])).toEqual([
      ['Bearer rk_live_organization_fixture', 'acct_context'],
    ]);
  });

  it('does not confirm a refund if a complete signed legacy snapshot conflicts with the API list', async () => {
    const api = webhookProviderOverHttp(() => stripeJson({ has_more: false, data: [succeededRefund, remainingRefund] }));
    const event = await api.verify(refundWebhook({ api_version: '2022-08-01' }, {
      refunds: { has_more: false, data: [succeededRefund, { ...remainingRefund, id: 're_other' }] },
    }));
    expect(event).toMatchObject({ ok: true, value: { adjustment: { refund: { full: true } } } });
    if (event.ok) expect(event.value.adjustment?.refund).not.toHaveProperty('allRefundsSucceeded');
    expect(api.requests).toHaveLength(1);
  });

  it('does not confirm a partial list when a later refund page is unavailable', async () => {
    const api = webhookProviderOverHttp((request) => new URL(request.url).searchParams.has('starting_after')
      ? stripeJson({ error: { type: 'api_error', message: 'Unavailable' } }, 500)
      : stripeJson({ has_more: true, data: [{ ...succeededRefund, amount: 4900 }] }));
    const event = await api.verify(refundWebhook());
    expect(event).toMatchObject({ ok: true });
    if (event.ok) expect(event.value.adjustment?.refund).not.toHaveProperty('allRefundsSucceeded');
    expect(api.requests).toHaveLength(2);
  });

  it.each([
    ['resource_missing', 'resource_missing'],
    ['customer@example.test', 'http_404'],
  ])('logs a failed refund lookup with safe diagnostics for code %s', async (code, logCode) => {
    const sensitiveValues = ['sk_live_refundLeakFixture1', 'Bearer', 'customer@example.test', '4242424242424242'];
    const api = webhookProviderOverHttp(() => stripeJson({
      error: { type: 'invalid_request_error', code, message: `Authorization: ${sensitiveValues.join(' ')}` },
    }, 404));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const event = await api.verify(refundWebhook());
      expect(event).toMatchObject({ ok: true, value: { adjustment: { refund: { full: true } } } });
      if (event.ok) expect(event.value.adjustment?.refund).not.toHaveProperty('allRefundsSucceeded');
      expect(warn.mock.calls).toEqual([[
        `[stripe-refund-lookup] tenant=tenant-a event=evt_refund_status charge=ch_1 errorClass=StripeInvalidRequestError errorCode=${logCode} message=Stripe could not list the refunds`,
      ]]);
      for (const value of [...sensitiveValues, 'Authorization', 'rk_live_unused']) {
        expect(JSON.stringify(warn.mock.calls)).not.toContain(value);
      }
    } finally {
      warn.mockRestore();
    }
  });

  const secretLikeValue = 'rk_live_lookupWarningFixture';
  const rawLookupMessage = `Raw refund lookup diagnostic: ${secretLikeValue}`;

  it.each([
    {
      failure: 'credential resolution fails',
      resolveKey: async () => err(validation(rawLookupMessage)),
      errorClass: 'AppError', errorCode: 'validation',
      message: 'Could not resolve Stripe webhook credentials', requests: 0,
    },
    {
      failure: 'the refund list is invalid',
      resolveKey: async () => ok(secretLikeValue),
      errorClass: 'AppError', errorCode: 'integration_unavailable',
      message: 'Stripe returned an invalid or incomplete refund list', requests: 1,
    },
    {
      failure: 'an unexpected error is thrown',
      resolveKey: async () => { throw new Error(rawLookupMessage); },
      errorClass: 'Error', errorCode: 'internal',
      message: 'Unexpected error while confirming Stripe refund coverage', requests: 0,
    },
  ])('logs safe diagnostics when $failure', async ({ resolveKey, errorClass, errorCode, message, requests }) => {
    const api = webhookProviderOverHttp(() => stripeJson({
      has_more: false, data: [{ ...succeededRefund, amount: rawLookupMessage }],
    }), undefined, resolveKey);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const event = await api.verify(refundWebhook());
      expect(event.ok).toBe(true);
      expect(event.ok ? event.value.adjustment?.refund : null).toStrictEqual({
        full: true, amountCents: 4900, amountRefundedCents: 4900, providerMarkedFull: true,
      });
      expect(api.requests).toHaveLength(requests);
      expect(warn.mock.calls).toEqual([[
        `[stripe-refund-lookup] tenant=tenant-a event=evt_refund_status charge=ch_1 errorClass=${errorClass} errorCode=${errorCode} message=${message}`,
      ]]);
      const logged = JSON.stringify(warn.mock.calls);
      for (const value of [secretLikeValue, 'Raw refund lookup diagnostic', webhookSecret]) {
        expect(logged).not.toContain(value);
      }
    } finally {
      warn.mockRestore();
    }
  });

  it('logs event and charge ids that are not provider ids as invalid', async () => {
    const api = webhookProviderOverHttp(() => stripeJson({ error: { type: 'api_error', message: 'Unavailable' } }, 500));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const event = await api.verify(refundWebhook({ id: 'evt customer@example.test' }, { id: 'customer@example.test' }));
      expect(event).toMatchObject({ ok: true, value: { adjustment: { refund: { full: true } } } });
      if (event.ok) expect(event.value.adjustment?.refund).not.toHaveProperty('allRefundsSucceeded');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('event=invalid charge=invalid');
      expect(JSON.stringify(warn.mock.calls)).not.toContain('customer@example.test');
    } finally {
      warn.mockRestore();
    }
  });

  it('does not trust an expanded older event when the refund API cannot be read', async () => {
    const api = webhookProviderOverHttp(() => { throw new Error('Stripe connection failed'); });
    const event = await api.verify(refundWebhook({ api_version: '2022-08-01' }, {
      refunds: { has_more: false, data: [succeededRefund, remainingRefund] },
    }));
    expect(event).toMatchObject({ ok: true, value: { adjustment: { refund: { full: true } } } });
    if (event.ok) expect(event.value.adjustment?.refund).not.toHaveProperty('allRefundsSucceeded');
    expect(api.requests).toHaveLength(1);
  });

  it.each([
    [{ livemode: false }, {}, 'test'],
    [{}, { refunded: false, amount_refunded: 2000 }, 'live'],
    [{}, { metadata: { tenantId: 'other-tenant' } }, 'live'],
    [{}, { amount_refunded: 5000 }, 'live'],
  ] as const)('skips the live refund lookup for event %j and charge %j on the %s slot', async (eventFields, chargeFields, mode) => {
    const api = webhookProviderOverHttp(() => { throw new Error('Unexpected refund lookup'); });
    expect(await api.verify(refundWebhook(eventFields, chargeFields), mode)).toMatchObject({ ok: true });
    expect(api.resolvedSecrets).toEqual([]);
    expect(api.requests).toEqual([]);
  });

  it('carries the event creation time on subscription events', async () => {
    const payload = JSON.stringify({
      id: 'evt_sub_created',
      type: 'customer.subscription.updated',
      created: 916_387_200,
      data: { object: { id: 'sub_1', status: 'active', cancel_at_period_end: false } },
    });
    await expect(verify(payload)).resolves.toMatchObject({
      ok: true,
      value: { createdAt: '1999-01-15T08:00:00.000Z' },
    });
  });

  it('preserves unknown event identity without a handled payload', async () => {
    const payload = JSON.stringify({
      id: 'evt_unknown',
      type: 'payment_intent.created',
      data: { object: { id: 'pi_unknown' } },
    });
    await expect(verify(payload)).resolves.toEqual({
      ok: true,
      value: {
        id: 'evt_unknown',
        apiVersion: null,
        livemode: undefined,
        type: 'payment_intent.created',
        objectId: 'pi_unknown',
        checkoutSession: null,
      },
    });
  });
});

it('returns a custom Checkout Session client secret', async () => {
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok('rk_test_inline') },
    clientFactory: (key) => new Stripe(key, {
      maxNetworkRetries: 0,
      httpClient: Stripe.createFetchHttpClient(async () => stripeJson({
        id: 'cs_test_inline',
        client_secret: 'cs_test_client_secret',
        url: null,
      })),
    }),
  }));
  const result = await payment.createCheckoutSession({
    tenantId: 'tenant-1', mode: 'test', productId: 'product-1', productName: 'Course', priceCents: 1000,
    currency: 'PLN', customerEmail: 'buyer@example.test', successUrl: 'https://example.test/success?session_id={CHECKOUT_SESSION_ID}', cancelUrl: 'https://example.test/cancel', inline: true,
  });
  expect(result).toEqual(ok({ clientSecret: 'cs_test_client_secret', sessionId: 'cs_test_inline' }));
});

it('sends the inline attempt idempotency key with the session request', async () => {
  const keys: (string | null)[] = [];
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok('rk_test_inline') },
    clientFactory: (key) => new Stripe(key, {
      maxNetworkRetries: 0,
      httpClient: Stripe.createFetchHttpClient(async (_input: string | URL | Request, init?: RequestInit) => {
        keys.push(new Headers(init?.headers).get('Idempotency-Key'));
        return stripeJson({ id: 'cs_test_inline', client_secret: 'cs_test_client_secret', url: null });
      }),
    }),
  }));
  await payment.createCheckoutSession({
    tenantId: 'tenant-1', mode: 'test', productId: 'product-1', productName: 'Course', priceCents: 1000, currency: 'PLN',
    customerEmail: 'buyer@example.test', successUrl: 'https://example.test/success?session_id={CHECKOUT_SESSION_ID}', cancelUrl: 'https://example.test/cancel',
    inline: true, idempotencyKey: 'inline-checkout:tenant-1:attempt:3',
  });
  expect(keys).toEqual(['inline-checkout:tenant-1:attempt:3']);
});

it.each([['expired', true], ['complete', false], ['open', false]] as const)(
  'treats a failed expiry of a %s session as expired=%s', async (status, expired) => {
    const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
      resolver: { resolve: async () => ok('rk_test_inline') },
      clientFactory: (key) => new Stripe(key, {
        maxNetworkRetries: 0,
        httpClient: Stripe.createFetchHttpClient(async (input: string | URL | Request) => String(input).endsWith('/expire')
          ? stripeJson({ error: { type: 'invalid_request_error', message: 'Only Checkout Sessions with a status in [open] can be expired.' } }, 400)
          : stripeJson({ id: 'cs_test_inline', object: 'checkout.session', status })),
      }),
    }));
    expect((await payment.expireCheckoutSession({ tenantId: 'tenant-1', mode: 'test', sessionId: 'cs_test_inline' })).ok).toBe(expired);
  },
);

type ListedSession = { id: string; tenantId: string; attemptId: string; generation?: string };

const sweepHarness = (pages: ListedSession[][], refuseExpiry: (id: string) => 'expired' | 'open' | null = () => null) => {
  const requests: string[] = [];
  const asSession = (listed: ListedSession, status: string) => ({
    id: listed.id, object: 'checkout.session', status,
    metadata: { tenantId: listed.tenantId, inlineAttemptId: listed.attemptId, ...(listed.generation === undefined ? {} : { inlineAttemptGeneration: listed.generation }) },
  });
  const all = pages.flat();
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok('rk_test_inline') },
    clientFactory: (key) => new Stripe(key, {
      maxNetworkRetries: 0,
      httpClient: Stripe.createFetchHttpClient(async (input: string | URL | Request) => {
        const url = new URL(String(input));
        requests.push(decodeURIComponent(url.pathname + url.search));
        const expiring = /\/v1\/checkout\/sessions\/([^/]+)\/expire$/.exec(url.pathname)?.[1];
        if (expiring !== undefined) {
          const refusal = refuseExpiry(expiring);
          return refusal === null
            ? stripeJson({ id: expiring, object: 'checkout.session', status: 'expired' })
            : stripeJson({ error: { type: 'invalid_request_error', message: 'Only Checkout Sessions with a status in [open] can be expired.' } }, 400);
        }
        const retrieved = all.find((listed) => url.pathname === `/v1/checkout/sessions/${listed.id}`);
        if (retrieved !== undefined) return stripeJson(asSession(retrieved, refuseExpiry(retrieved.id) ?? 'expired'));
        const after = url.searchParams.get('starting_after');
        const page = after === null ? 0 : pages.findIndex((candidate) => candidate.at(-1)?.id === after) + 1;
        return stripeJson({ object: 'list', url: '/v1/checkout/sessions', has_more: page < pages.length - 1,
          data: (pages[page] ?? []).map((listed) => asSession(listed, 'open')) });
      }),
    }),
  }));
  const sweep = (beforeGeneration: number) => payment.expireOpenInlineSessions?.({
    mode: 'test', tenantId: 'tenant-1', inlineAttemptId: 'attempt-1', createdSince: '2026-12-22T09:45:00.000Z', beforeGeneration,
  }, { restrictedKey: 'rk_test_inline' });
  const expiredIds = () => requests.flatMap((request) => /\/v1\/checkout\/sessions\/([^/]+)\/expire$/.exec(request)?.[1] ?? []);
  return { requests, sweep, expiredIds };
};

it('expires only the open sessions of the named attempt in the workspace', async () => {
  const harness = sweepHarness([[
    { id: 'cs_test_match', tenantId: 'tenant-1', attemptId: 'attempt-1', generation: '1' },
    { id: 'cs_test_other_attempt', tenantId: 'tenant-1', attemptId: 'attempt-2', generation: '1' },
    { id: 'cs_test_neighbour', tenantId: 'tenant-2', attemptId: 'attempt-1', generation: '1' },
  ]]);
  expect(await harness.sweep(2)).toEqual(ok({ expired: 1 }));
  expect(harness.requests[0]).toContain('status=open');
  expect(harness.requests[0]).toContain('created[gte]=1797932700');
  expect(harness.expiredIds()).toEqual(['cs_test_match']);
});

it('follows every page of open sessions', async () => {
  const harness = sweepHarness([
    [{ id: 'cs_test_page_1', tenantId: 'tenant-1', attemptId: 'attempt-1', generation: '1' }, { id: 'cs_test_unrelated', tenantId: 'tenant-1', attemptId: 'attempt-9' }],
    [{ id: 'cs_test_page_2', tenantId: 'tenant-1', attemptId: 'attempt-1', generation: '2' }],
    [{ id: 'cs_test_page_3', tenantId: 'tenant-1', attemptId: 'attempt-1' }],
  ]);
  expect(await harness.sweep(3)).toEqual(ok({ expired: 3 }));
  expect(harness.expiredIds()).toEqual(['cs_test_page_1', 'cs_test_page_2', 'cs_test_page_3']);
  expect(harness.requests.filter((request) => request.includes('starting_after='))).toEqual([
    expect.stringContaining('starting_after=cs_test_unrelated'), expect.stringContaining('starting_after=cs_test_page_2'),
  ]);
});

it('expires only generations older than the caller and treats an unreadable generation as older', async () => {
  const harness = sweepHarness([[
    { id: 'cs_test_untagged', tenantId: 'tenant-1', attemptId: 'attempt-1' },
    { id: 'cs_test_malformed', tenantId: 'tenant-1', attemptId: 'attempt-1', generation: 'two' },
    { id: 'cs_test_older', tenantId: 'tenant-1', attemptId: 'attempt-1', generation: '2' },
    { id: 'cs_test_own', tenantId: 'tenant-1', attemptId: 'attempt-1', generation: '3' },
    { id: 'cs_test_newer', tenantId: 'tenant-1', attemptId: 'attempt-1', generation: '4' },
  ]]);
  expect(await harness.sweep(3)).toEqual(ok({ expired: 3 }));
  expect(harness.expiredIds()).toEqual(['cs_test_untagged', 'cs_test_malformed', 'cs_test_older']);
});

it('counts a session that expired during the sweep as done', async () => {
  const harness = sweepHarness([[
    { id: 'cs_test_gone', tenantId: 'tenant-1', attemptId: 'attempt-1', generation: '1' },
    { id: 'cs_test_open', tenantId: 'tenant-1', attemptId: 'attempt-1', generation: '1' },
  ]], (id) => (id === 'cs_test_gone' ? 'expired' : null));
  expect(await harness.sweep(2)).toEqual(ok({ expired: 2 }));
  expect(harness.expiredIds()).toEqual(['cs_test_gone', 'cs_test_open']);
});

it('fails the sweep when one session cannot be expired', async () => {
  const harness = sweepHarness([[
    { id: 'cs_test_stuck', tenantId: 'tenant-1', attemptId: 'attempt-1', generation: '1' },
    { id: 'cs_test_open', tenantId: 'tenant-1', attemptId: 'attempt-1', generation: '1' },
  ]], (id) => (id === 'cs_test_stuck' ? 'open' : null));
  expect(await harness.sweep(2)).toMatchObject({ ok: false });
  expect(harness.expiredIds()).toEqual(['cs_test_stuck']);
});

it('reports a failed search for open inline sessions', async () => {
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok('rk_test_inline') },
    clientFactory: (key) => new Stripe(key, {
      maxNetworkRetries: 0,
      httpClient: Stripe.createFetchHttpClient(async () => stripeJson({ error: { type: 'api_error', message: 'Unavailable' } }, 500)),
    }),
  }));
  expect(await payment.expireOpenInlineSessions?.({ mode: 'test', tenantId: 'tenant-1', inlineAttemptId: 'attempt-1', createdSince: '2026-12-22T09:45:00.000Z', beforeGeneration: 2 }, { restrictedKey: 'rk_test_inline' }))
    .toMatchObject({ ok: false });
});

it.each([
  ['custom form session without a client secret', true, { id: 'cs_test_inline', status: 'open', client_secret: null, url: null }],
  ['hosted session without a URL', false, { id: 'cs_test_hosted', status: 'open', client_secret: null, url: null }],
] as const)('returns the id of an open %s and leaves its expiry to the caller', async (_case, inline, session) => {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    requests.push(`${init?.method ?? 'GET'} ${new URL(String(url)).pathname}`);
    return stripeJson(session);
  };
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok('rk_test_inline') },
    clientFactory: (key) => new Stripe(key, { maxNetworkRetries: 0, httpClient: Stripe.createFetchHttpClient(fetchImpl) }),
  }));
  const result = await payment.createCheckoutSession({
    tenantId: 'tenant-1', mode: 'test', productId: 'product-1', productName: 'Course', priceCents: 1000,
    currency: 'PLN', customerEmail: 'buyer@example.test', successUrl: 'https://example.test/success?session_id={CHECKOUT_SESSION_ID}', cancelUrl: 'https://example.test/cancel', inline,
  });
  expect(result).toEqual(ok({ sessionId: session.id }));
  expect(requests).toEqual(['POST /v1/checkout/sessions']);
});

it('uses a supplied checkout credential for creation and cleanup without resolving it again', async () => {
  const resolve = vi.fn(async (): Promise<never> => { throw new Error('Unexpected credential lookup'); });
  const clientFactory = vi.fn((key: string) => new Stripe(key, { maxNetworkRetries: 0,
    httpClient: Stripe.createFetchHttpClient(async () => stripeJson({ id: 'cs_test_fixed', url: 'https://checkout.stripe.test/session' })),
  }));
  const payment = createStripePaymentProvider({ resolver: { resolve }, workspaceResolver: { scope: 'workspace', resolve }, clientFactory });
  const input = { tenantId: 'tenant-1', mode: 'test' as const, productId: 'product-1', productName: 'Course', priceCents: 1000,
    currency: 'PLN', successUrl: 'https://example.test/success', cancelUrl: 'https://example.test/cancel' };
  const credential = { restrictedKey: 'rk_test_fixed' };
  expect((await payment.createCheckoutSession(input, credential)).ok).toBe(true);
  expect((await payment.expireCheckoutSession({ tenantId: input.tenantId, mode: 'test', sessionId: 'cs_test_fixed' }, credential)).ok).toBe(true);
  expect(clientFactory.mock.calls).toEqual([['rk_test_fixed'], ['rk_test_fixed']]);
  expect(resolve).not.toHaveBeenCalled();
  expect(await payment.createCheckoutSession(input, { restrictedKey: 'rk_live_wrong' })).toMatchObject({ ok: false, error: { code: 'validation' } });
  expect(await payment.expireCheckoutSession({ tenantId: input.tenantId, mode: 'live', sessionId: 'cs_test_fixed' }, credential)).toMatchObject({ ok: false, error: { code: 'validation' } });
  expect(clientFactory).toHaveBeenCalledTimes(2);
});

it('selects the sandbox key for test checkout and cancellation', async () => {
  const slots: string[] = [];
  const keys: string[] = [];
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async (_tenantId, key) => {
      slots.push(key);
      return { ok: true, value: key === 'stripe.testRestrictedKey' ? 'rk_test_private' : 'rk_live_private' };
    } },
    clientFactory: (key) => {
      keys.push(key);
      return new Stripe(key, { maxNetworkRetries: 0, httpClient: Stripe.createFetchHttpClient(async () =>
        stripeJson({ id: 'cs_test', url: 'https://checkout.stripe.test/session' })) });
    },
  }));
  expect(await payment.createCheckoutSession({ tenantId: 'tenant-1', mode: 'test', productId: 'product-1',
    productName: 'Course', priceCents: 1000, currency: 'PLN', successUrl: 'https://example.test/success', cancelUrl: 'https://example.test/cancel' }))
    .toMatchObject({ ok: true });
  expect(await payment.cancelSubscription({ tenantId: 'tenant-1', mode: 'test', providerSubscriptionId: 'sub_test', idempotencyKey: 'cancel-test' }))
    .toMatchObject({ ok: true });
  expect(slots).toEqual(['stripe.testRestrictedKey', 'stripe.testRestrictedKey']);
  expect(keys).toEqual(['rk_test_private', 'rk_test_private']);
});

it.each(['live', 'test'] as const)('refuses the wrong key mode before making a %s API request', async (mode) => {
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ({ ok: true, value: mode === 'test' ? 'rk_live_wrong' : 'rk_test_wrong' }) },
    clientFactory: () => { throw new Error('Must not construct a client for the wrong mode'); },
  }));
  expect(await payment.cancelSubscription({ tenantId: 'tenant-1', mode, providerSubscriptionId: 'sub', idempotencyKey: 'cancel' }))
    .toMatchObject({ ok: false, error: { code: 'validation' } });
});

it.each([true, false])('preserves the signed event livemode=%s', async (livemode) => {
  const payloadRaw = JSON.stringify({ id: 'evt_mode', object: 'event', type: 'customer.subscription.deleted', livemode,
    data: { object: { id: 'sub_mode', status: 'canceled' } } });
  const signatureHeader = stripe.webhooks.generateTestHeaderString({ payload: payloadRaw, secret: webhookSecret });
  expect(await provider.verifyWebhookEvent({ tenantId: 'tenant-a', mode: 'live', payloadRaw, signatureHeader, webhookSecret }))
    .toMatchObject({ ok: true, value: { livemode } });
});

it('reads adoption state using the workspace key without mutating Stripe', async () => {
  const requests: Request[] = [];
  const resolved: string[] = [];
  const httpClient = Stripe.createFetchHttpClient(async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init); requests.push(request);
    return stripeJson({ id: 'sub_existing', status: 'past_due', cancel_at_period_end: true,
      customer: { id: 'cus_existing', email: 'buyer@example.com' },
      items: { data: [{ current_period_end: 904608000, price: { id: 'price_existing', unit_amount: 3500,
        currency: 'eur', recurring: { interval: 'week', interval_count: 2 } } }] } });
  });
  const clientFactory = vi.fn((key: string) => new Stripe(key, { httpClient, maxNetworkRetries: 0 }));
  const adoptionProvider = createStripePaymentProvider({
    resolver: { resolve: async () => ok('rk_live_organization') },
    workspaceResolver: { scope: 'workspace', resolve: async (tenantId) => { resolved.push(tenantId); return ok('rk_live_tenant'); } },
    clientFactory,
  });
  const result = await adoptionProvider.retrieveStripeSubscription?.('tenant-1', 'sub_existing');
  expect(result).toMatchObject({ ok: true, value: { id: 'sub_existing', status: 'past_due', cancelAtPeriodEnd: true,
    customerId: 'cus_existing', metadataTenantId: null,
    price: { id: 'price_existing', amountCents: 3500, currency: 'EUR', interval: 'week', intervalCount: 2 } } });
  expect(resolved).toEqual(['tenant-1']);
  expect(clientFactory).toHaveBeenCalledExactlyOnceWith('rk_live_tenant');
  expect(requests.map((request) => request.method)).toEqual(['GET']);
  expect(requests[0]?.headers.get('authorization')).toBe('Bearer rk_live_tenant');
  expect(requests[0]?.url).toContain('/v1/subscriptions/sub_existing');
});

it('reads the subscription metadata tenant for adoption', async () => {
  const httpClient = Stripe.createFetchHttpClient(async () => stripeJson({ id: 'sub_owned', status: 'active',
    cancel_at_period_end: false, metadata: { tenantId: 'tenant-2' },
    customer: { id: 'cus_owned', email: 'buyer@example.com' },
    items: { data: [{ current_period_end: 904608000, price: { id: 'price_owned', unit_amount: 3500,
      currency: 'eur', recurring: { interval: 'month', interval_count: 1 } } }] } }));
  const adoptionProvider = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok('rk_live_tenant') },
    clientFactory: (key) => new Stripe(key, { httpClient, maxNetworkRetries: 0 }),
  }));
  expect(await adoptionProvider.retrieveStripeSubscription?.('tenant-1', 'sub_owned'))
    .toMatchObject({ ok: true, value: { customerId: 'cus_owned', metadataTenantId: 'tenant-2' } });
});

it('lists subscriptions with their customer and metadata tenant and the raw page cursor', async () => {
  const requests: Request[] = [];
  const httpClient = Stripe.createFetchHttpClient(async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return stripeJson({ object: 'list', has_more: true, url: '/v1/subscriptions', data: [
      { id: 'sub_owned', object: 'subscription', status: 'active', customer: 'cus_owned', metadata: { tenantId: 'tenant-1' },
        items: { object: 'list', data: [{ price: { id: 'price_owned' } }] } },
      { id: 'sub_legacy', object: 'subscription', status: 'past_due', customer: { id: 'cus_legacy', object: 'customer' }, metadata: {},
        items: { object: 'list', data: [] } },
    ] });
  });
  const clientFactory = vi.fn((key: string) => new Stripe(key, { httpClient, maxNetworkRetries: 0 }));
  const listingProvider = createStripePaymentProvider({
    resolver: { resolve: async () => ok('rk_live_organization') },
    workspaceResolver: { scope: 'workspace', resolve: async () => ok('rk_live_tenant') },
    clientFactory,
  });
  expect(await listingProvider.listStripeSubscriptions?.('tenant-1', { startingAfter: 'sub_previous' })).toEqual(ok({ subscriptions: [
    { id: 'sub_owned', status: 'active', providerPriceId: 'price_owned', customerId: 'cus_owned', metadataTenantId: 'tenant-1' },
    { id: 'sub_legacy', status: 'past_due', providerPriceId: null, customerId: 'cus_legacy', metadataTenantId: null },
  ], nextCursor: 'sub_legacy' }));
  expect(clientFactory).toHaveBeenCalledExactlyOnceWith('rk_live_tenant');
  expect(requests.map((request) => request.method)).toEqual(['GET']);
  expect(requests[0]?.url).toContain('starting_after=sub_previous');
});

it('reports a permission failure as an integration diagnostic instead of throwing', async () => {
  const httpClient = Stripe.createFetchHttpClient(async () => stripeJson({ error: {
    type: 'invalid_request_error', code: 'api_key_expired',
    message: 'This key does not have the required permissions.',
  } }, 403));
  const restrictedProvider = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok('rk_live_tenant') },
    clientFactory: (key) => new Stripe(key, { httpClient, maxNetworkRetries: 0 }),
  }));
  expect(await restrictedProvider.listStripeSubscriptions?.('tenant-1', {}))
    .toMatchObject({ ok: false, error: { code: 'validation', message: expect.stringContaining('required permissions') } });
  expect(await restrictedProvider.retrieveStripeSubscription?.('tenant-1', 'sub_existing'))
    .toMatchObject({ ok: false, error: { code: 'validation', message: expect.stringContaining('required permissions') } });
});

it('maps a legacy invoice.paid without metadata by subscription id', async () => {
  const payload = JSON.stringify({ id: 'evt_legacy', type: 'invoice.paid', created: 904608000,
    data: { object: { id: 'in_legacy', subscription: 'sub_existing', amount_paid: 3500, currency: 'eur', lines: { data: [{ type: 'subscription', proration: false, period: { end: 904608000 } }] } } } });
  const signatureHeader = stripe.webhooks.generateTestHeaderString({ payload, secret: webhookSecret });
  expect(await provider.verifyWebhookEvent({ tenantId: 'tenant-a', mode: 'live', payloadRaw: payload, signatureHeader, webhookSecret }))
    .toMatchObject({ ok: true, value: { checkoutSession: null, invoice: { subscriptionId: 'sub_existing', amountCents: 3500, currency: 'EUR' } } });
});

it('sends one quantity-one Stripe item per bundle product and references its snapshot', () => {
  const params = stripeCheckoutSessionParams({
    tenantId: 'tenant-1', productId: 'product-1', productName: 'Collection', priceCents: 3333,
    currency: 'PLN', successUrl: 'https://example.com/success', cancelUrl: 'https://example.com/cancel',
    salesLinkId: 'link-1', checkoutSnapshotId: 'snapshot-1',
    lines: [{ productId: 'product-1', name: 'Digital item', grossCents: 1233 }, { productId: 'product-2', name: 'Printed item', grossCents: 2100 }],
  });
  expect(params.line_items).toEqual([
    { quantity: 1, price_data: { currency: 'pln', unit_amount: 1233, product_data: { name: 'Digital item' } } },
    { quantity: 1, price_data: { currency: 'pln', unit_amount: 2100, product_data: { name: 'Printed item' } } },
  ]);
  expect(params.metadata).toMatchObject({ salesLinkId: 'link-1', checkoutSnapshotId: 'snapshot-1', productIds: '["product-1","product-2"]' });
});


it('reassembles numerically ordered bundle product metadata chunks in a signed webhook', async () => {
  const productIds = Array.from({ length: 60 }, (_, index) => `product-${index}-identifier`);
  const productList = JSON.stringify(productIds);
  const metadata: Record<string, string> = {};
  for (let offset = productList.length - 1; offset >= 0; offset -= 1) {
    if (offset % 100 === 0) metadata[`productIds_${offset / 100}`] = productList.slice(offset, offset + 100);
  }
  const payload = JSON.stringify({ id: 'evt_bundle_chunks', type: 'checkout.session.completed', data: { object: { id: 'cs_bundle_chunks', metadata } } });
  expect(await verify(payload)).toMatchObject({ ok: true, value: { checkoutSession: { metadata: { productIds: productList } } } });
});

const permissionProbeHarness = (failures: Record<string, { status: number; message: string; code?: string }> = {}) => {
  const requests: Request[] = [];
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async (_tenantId, key) => ok(key === 'stripe.testRestrictedKey' ? 'rk_test_probe' : 'rk_live_probe') },
    clientFactory: (key) => new Stripe(key, {
      maxNetworkRetries: 0,
      httpClient: Stripe.createFetchHttpClient(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const request = new Request(input, init);
        requests.push(request);
        const path = new URL(request.url).pathname;
        const failed = failures[`${request.method} ${path}`];
        if (failed !== undefined) return stripeJson({ error: { type: 'invalid_request_error', message: failed.message, code: failed.code } }, failed.status);
        if (request.method === 'GET') return stripeJson({ object: 'list', data: [], has_more: false });
        if (path === '/v1/coupons') return stripeJson({ id: 'coupon_probe', object: 'coupon' });
        if (path === '/v1/promotion_codes') return stripeJson({ id: 'promo_probe', object: 'promotion_code' });
        if (path === '/v1/checkout/sessions') {
          const body = new URLSearchParams(await request.clone().text());
          const belowPlnMinimum = body.get('line_items[0][price_data][currency]') === 'pln'
            && Number(body.get('line_items[0][price_data][unit_amount]')) < 200;
          return belowPlnMinimum
            ? stripeJson({ error: { type: 'invalid_request_error', message: "The Checkout Session's total amount due must add up to at least PLN 2.00" } }, 400)
            : stripeJson({ id: 'cs_probe', object: 'checkout.session' });
        }
        if (path.startsWith('/v1/refunds/')) return stripeJson({ error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such refund' } }, 404);
        return stripeJson({ id: 'probe_cleanup' });
      }),
    }),
  }));
  const run = (mode: 'live' | 'test' = 'live') => probeStripePermissions({ identity: {
    userId: 'owner-1', email: 'owner@example.test', name: 'Owner', emailVerified: true,
    tenantAccess: 'staff', tenantId: 'tenant-1', tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner',
    memberId: null, image: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null,
    memberLanguage: null, memberVideoAutoplay: false,
  } }, { mode }, {
    payment, clock: { nowIso: () => '2026-10-10T12:00:00.000Z' },
    tenants: { findSettings: async () => tenantSettingsSchema.parse({
      name: 'Studio', billingPortalUrl: null, bunnyStreamLibraryId: null, logoUrl: '/logo.png', accentColor: '#112233',
      checkoutAppearance: { displayName: 'Store', backgroundColor: '#ffffff' },
    }) },
    surfaceOrigins: surfaceOriginsFixture({ appBaseUrl: 'https://app.example.test', baseDomain: 'example.test', singleTenantMode: false }),
  });
  return { run, payment, requests, operations: () => requests.map((request) => `${request.method} ${new URL(request.url).pathname}`) };
};

it('sends tenant checkout branding with connection-test sessions and expires them', async () => {
  const h = permissionProbeHarness();
  expect(await h.payment.test({
    tenantId: 'tenant-1', appBaseUrl: 'https://app.example.test',
    checkoutBranding: { displayName: 'Store', logoUrl: 'https://assets.example.test/logo.png',
      iconUrl: 'https://assets.example.test/icon.png', backgroundColor: '#ffffff',
      buttonColor: '#112233', fontFamily: 'inter', borderStyle: 'rounded' },
  })).toMatchObject({ ok: true });
  expect(h.operations()).toEqual(['POST /v1/checkout/sessions', 'POST /v1/checkout/sessions/cs_probe/expire']);
  const request = h.requests[0];
  if (request === undefined) throw new Error('Checkout request missing');
  expect(Object.fromEntries(new URLSearchParams(await request.text()))).toMatchObject({
    'branding_settings[display_name]': 'Store', 'branding_settings[logo][type]': 'url',
    'branding_settings[logo][url]': 'https://assets.example.test/logo.png',
    'branding_settings[icon][type]': 'url', 'branding_settings[icon][url]': 'https://assets.example.test/icon.png',
    'branding_settings[button_color]': '#112233', 'branding_settings[background_color]': '#ffffff',
    'branding_settings[font_family]': 'inter', 'branding_settings[border_style]': 'rounded',
  });
});

describe('probeStripePermissions with an injected Stripe client', () => {
  it.each(['live', 'test'] as const)('checks every resource, cleans up and selects the %s key', async (mode) => {
    const h = permissionProbeHarness();
    const earliestExpiry = Math.floor(Date.now() / 1000) + 30 * 60;
    const result = await h.run(mode);
    expect(result).toMatchObject({ ok: true, value: { mode, allOk: true, checkedAt: '2026-10-10T12:00:00.000Z', checks: [
      { resource: 'Webhook Endpoints', permission: 'write', status: 'ok' },
      { resource: 'Subscriptions', permission: 'read', status: 'ok' },
      { resource: 'Invoices', permission: 'read', status: 'ok' },
      { resource: 'Coupons', permission: 'write', status: 'ok' },
      { resource: 'Promotion Codes', permission: 'write', status: 'ok' },
      { resource: 'Checkout Sessions', permission: 'write', status: 'ok' },
      { resource: 'Charges and Refunds', permission: 'write', status: 'ok' },
    ] } });
    expect(h.operations()).toEqual([
      'GET /v1/webhook_endpoints', 'GET /v1/subscriptions', 'GET /v1/invoices', 'POST /v1/coupons',
      'POST /v1/promotion_codes', 'POST /v1/promotion_codes/promo_probe',
      'DELETE /v1/coupons/coupon_probe', 'POST /v1/checkout/sessions', 'POST /v1/checkout/sessions/cs_probe/expire',
      expect.stringMatching(/^POST \/v1\/refunds\/re_togetherprobe[A-Za-z0-9]{24}$/),
    ]);
    expect(h.requests.every((request) => request.headers.get('authorization') === `Bearer rk_${mode}_probe`)).toBe(true);
    expect(new URL(h.requests[0]?.url ?? '').searchParams.get('limit')).toBe('1');
    expect(new URL(h.requests[1]?.url ?? '').searchParams.get('limit')).toBe('1');
    const bodies = await Promise.all(h.requests.map(async (request) => new URLSearchParams(await request.text())));
    expect(Object.fromEntries(bodies[3] ?? [])).toMatchObject({
      percent_off: '1', duration: 'once', max_redemptions: '1', name: 'Together permission probe',
      'metadata[togetherProbe]': '1', 'metadata[tenantId]': 'tenant-1',
    });
    expect(bodies[4]?.get('promotion[type]')).toBe('coupon');
    expect(bodies[4]?.get('promotion[coupon]')).toBe('coupon_probe');
    expect(bodies[4]?.has('coupon')).toBe(false);
    expect(bodies[4]?.get('code')).toMatch(/^TOGETHER-PROBE-[A-Z0-9]{8}$/);
    expect(bodies[4]?.get('max_redemptions')).toBe('1');
    expect(bodies[4]?.get('active')).toBe('true');
    expect(bodies[5]?.get('active')).toBe('false');
    const expiresAt = Number(bodies[7]?.get('expires_at'));
    expect(expiresAt).toBeGreaterThanOrEqual(earliestExpiry);
    expect(expiresAt).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 30 * 60);
    expect(Object.fromEntries(bodies[7] ?? [])).toMatchObject({
      mode: 'payment', success_url: 'https://acme.example.test/', cancel_url: 'https://acme.example.test/',
      'branding_settings[display_name]': 'Store', 'branding_settings[logo][type]': 'url',
      'branding_settings[logo][url]': 'https://acme.example.test/logo.png',
      'branding_settings[button_color]': '#112233', 'branding_settings[background_color]': '#ffffff',
      'line_items[0][price_data][currency]': 'pln', 'line_items[0][price_data][unit_amount]': '1000',
      'line_items[0][price_data][product_data][name]': 'Together permission probe', 'line_items[0][quantity]': '1',
      'metadata[togetherProbe]': '1', 'metadata[tenantId]': 'tenant-1',
    });
  });

  it('creates the probe checkout at or above the provider minimum charge for PLN', async () => {
    const h = permissionProbeHarness();
    const result = await h.run();
    expect(result).toMatchObject({ ok: true, value: { checks: expect.arrayContaining([
      { resource: 'Checkout Sessions', permission: 'write', status: 'ok' },
    ]) } });
    const request = h.requests.find((candidate) => new URL(candidate.url).pathname === '/v1/checkout/sessions');
    if (request === undefined) throw new Error('Checkout probe request missing');
    const body = new URLSearchParams(await request.text());
    expect(body.get('line_items[0][price_data][currency]')).toBe('pln');
    expect(Number(body.get('line_items[0][price_data][unit_amount]'))).toBeGreaterThanOrEqual(200);
  });

  it.each([
    [{ status: 403, message: 'Invoice read denied', code: 'more_permissions_required' }, 'missing'],
    [{ status: 500, message: 'Invoice service unavailable' }, 'error'],
  ] as const)('classifies invoice permission failure %j as %s', async (failure, expected) => {
    const h = permissionProbeHarness({ 'GET /v1/invoices': failure });
    const result = await h.run();
    expect(result).toMatchObject({ ok: true, value: { allOk: false } });
    if (!result.ok) throw new Error('Probe failed');
    expect(result.value.checks.find((check) => check.resource === 'Invoices')).toEqual({
      resource: 'Invoices', permission: 'read', status: expected, detail: failure.message,
    });
  });

  it('reports a coupon 403, skips promotion codes and still probes checkout', async () => {
    const h = permissionProbeHarness({ 'POST /v1/coupons': { status: 403, message: 'Coupon write denied' } });
    const result = await h.run();
    expect(result).toMatchObject({ ok: true, value: { allOk: false, checks: [
      { status: 'ok' }, { status: 'ok' }, { resource: 'Invoices', status: 'ok' },
      { resource: 'Coupons', status: 'missing', detail: 'Coupon write denied' },
      { resource: 'Promotion Codes', status: 'error', reason: 'coupon-probe-failed' }, { status: 'ok' }, { resource: 'Charges and Refunds', status: 'ok' },
    ] } });
    if (!result.ok) throw new Error('Probe failed');
    expect(result.value.checks.find((check) => check.resource === 'Promotion Codes')).not.toHaveProperty('detail');
    expect(h.operations()).toContain('POST /v1/checkout/sessions/cs_probe/expire');
    expect(h.operations()).not.toContain('POST /v1/promotion_codes');
  });

  it.each([
    [403, 'Checkout write denied', undefined, 'missing'],
    [400, 'Denied by code', 'permission_denied', 'missing'],
    [400, 'The key does not have the required permissions', undefined, 'missing'],
    [400, 'Invalid request', undefined, 'error'],
  ] as const)('classifies checkout failure %s %s', async (status, message, code, expected) => {
    const h = permissionProbeHarness({ 'POST /v1/checkout/sessions': { status, message, ...(code === undefined ? {} : { code }) } });
    expect(await h.run()).toMatchObject({ ok: true, value: { allOk: false, checks: [
      { status: 'ok' }, { status: 'ok' }, { resource: 'Invoices', status: 'ok' }, { status: 'ok' }, { status: 'ok' },
      { resource: 'Checkout Sessions', status: expected, detail: message }, { resource: 'Charges and Refunds', status: 'ok' },
    ] } });
    expect(h.operations()).toContain('DELETE /v1/coupons/coupon_probe');
    expect(h.operations()).not.toContain('POST /v1/checkout/sessions/cs_probe/expire');
  });

  it.each(['POST /v1/promotion_codes', 'POST /v1/promotion_codes/promo_probe'])('deletes the coupon when %s throws', async (operation) => {
    const h = permissionProbeHarness({ [operation]: { status: 400, message: 'Promotion failed' } });
    expect(await h.run()).toMatchObject({ ok: true, value: { allOk: false, checks: [
      { status: 'ok' }, { status: 'ok' }, { resource: 'Invoices', status: 'ok' }, { status: 'ok' },
      { status: 'error', detail: 'Promotion failed' }, { status: 'ok' }, { resource: 'Charges and Refunds', status: 'ok' },
    ] } });
    expect(h.operations()).toContain('DELETE /v1/coupons/coupon_probe');
    expect(h.operations()).toContain('POST /v1/checkout/sessions/cs_probe/expire');
  });

  it.each(['DELETE /v1/coupons/coupon_probe', 'POST /v1/checkout/sessions/cs_probe/expire'])('reports cleanup failure in %s', async (operation) => {
    const h = permissionProbeHarness({ [operation]: { status: 403, message: 'Cleanup denied' } });
    const result = await h.run();
    expect(result).toMatchObject({ ok: true, value: { allOk: false } });
    if (!result.ok) throw new Error('Probe failed');
    expect(result.value.checks.find((check) => check.resource === (operation.startsWith('DELETE') ? 'Coupons' : 'Checkout Sessions')))
      .toMatchObject({ status: 'missing', detail: 'Cleanup denied' });
  });
});

it.each([undefined, 'month'] as const)('maps branding for payment and subscription sessions (%s)', (recurringInterval) => {
  const params = stripeCheckoutSessionParams({
    tenantId: 'tenant-a', productId: 'product-1', productName: 'Course One', priceCents: 4900,
    currency: 'PLN', successUrl: 'https://alpha.example.com/success', cancelUrl: 'https://alpha.example.com/',
    ...(recurringInterval === undefined ? {} : { recurringInterval }),
    checkoutBranding: { displayName: 'Studio', logoUrl: 'https://assets.example.com/logo.png',
      iconUrl: 'https://assets.example.com/icon.png', backgroundColor: '#FFFFFF', buttonColor: '#123456',
      fontFamily: 'inter', borderStyle: 'pill' },
  });
  expect(params.branding_settings).toEqual({
    display_name: 'Studio', logo: { type: 'url', url: 'https://assets.example.com/logo.png' },
    icon: { type: 'url', url: 'https://assets.example.com/icon.png' }, background_color: '#FFFFFF',
    button_color: '#123456', font_family: 'inter', border_style: 'pill',
  });
  expect(params.subscription_data).toEqual(recurringInterval === undefined ? undefined : {
    billing_mode: { type: 'classic' }, metadata: { tenantId: 'tenant-a' },
  });
  expect(params.payment_intent_data).toEqual(recurringInterval === undefined ? { metadata: { tenantId: 'tenant-a' } } : undefined);
  expect(params.mode).toBe(recurringInterval === undefined ? 'payment' : 'subscription');
  expect(params.consent_collection).toBeUndefined();
});

it.each([undefined, {}])('omits empty checkout branding (%j)', (checkoutBranding) => {
  const params = stripeCheckoutSessionParams({
    tenantId: 'tenant-a', productId: 'product-1', productName: 'Course One', priceCents: 4900,
    currency: 'PLN', successUrl: 'https://example.com/success', cancelUrl: 'https://example.com/',
    ...(checkoutBranding === undefined ? {} : { checkoutBranding }),
  });
  expect(params).not.toHaveProperty('branding_settings');
});

it('creates direct checkout with required consent and billing address, optional tax IDs and exact lines', () => {
  const message = 'I accept the [Terms](https://example.com/terms) and the [Privacy policy](https://example.com/privacy).';
  const params = stripeCheckoutSessionParams({
    tenantId: 'tenant-a', productId: 'product-1', productName: 'Course One', priceCents: 4900,
    currency: 'PLN', language: 'en', successUrl: 'https://alpha.example.com/success', cancelUrl: 'https://alpha.example.com/',
    salesLinkId: 'link-1', checkoutSnapshotId: 'snapshot-1',
    directCheckout: { termsUrl: 'https://example.com/terms', privacyUrl: 'https://example.com/privacy', termsAcceptanceMessage: message,
      disclosureMessage: 'Lowest price in the last 30 days: PLN 70' },
    lines: [{ productId: 'product-1', name: 'Course One', grossCents: 4900 }, { productId: 'product-2', name: 'Book', grossCents: 2100 }],
  });
  expect(params).toEqual({
    mode: 'payment', locale: 'en', success_url: 'https://alpha.example.com/success', cancel_url: 'https://alpha.example.com/',
    payment_intent_data: { metadata: { tenantId: 'tenant-a' } },
    consent_collection: { terms_of_service: 'required' },
    custom_text: { terms_of_service_acceptance: { message } }, tax_id_collection: { enabled: true },
    billing_address_collection: 'required', allow_promotion_codes: false,
    line_items: [
      { quantity: 1, price_data: { currency: 'pln', unit_amount: 4900, product_data: { name: 'Course One' } } },
      { quantity: 1, price_data: { currency: 'pln', unit_amount: 2100, product_data: { name: 'Book' } } },
    ],
    metadata: { tenantId: 'tenant-a', productId: 'product-1', priceId: '', memberEmail: '', language: 'en',
      directCheckout: 'true', termsUrl: 'https://example.com/terms', privacyUrl: 'https://example.com/privacy',
      salesLinkId: 'link-1', checkoutSnapshotId: 'snapshot-1', productIds: '["product-1","product-2"]' },
  });
});

it('maps customer details, Polish VAT ID and accepted consent directly from a signed session', async () => {
  const result = await verify(JSON.stringify({
    id: 'evt_direct', type: 'checkout.session.completed', data: { object: {
      id: 'cs_direct', customer_details: { email: 'buyer@example.test', name: 'Example Company',
        address: { line1: 'Main 1', line2: null, postal_code: '00-001', city: 'Warsaw', state: null, country: 'PL' },
        tax_ids: [{ type: 'eu_vat', value: 'PL5260250274' }] },
      consent: { terms_of_service: 'accepted' }, metadata: { tenantId: 'tenant-a', productId: 'product-1',
        directCheckout: 'true', termsUrl: 'https://example.test/terms', privacyUrl: 'https://example.test/privacy' },
    } },
  }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: {
    email: 'buyer@example.test', customerName: 'Example Company', termsAccepted: true,
    billing: { companyName: 'Example Company', address: 'Main 1', postalCode: '00-001', city: 'Warsaw', country: 'PL', nip: '5260250274' },
    metadata: { directCheckout: true, termsUrl: 'https://example.test/terms', privacyUrl: 'https://example.test/privacy' },
  } } });
});

it.each([undefined, 'month'] as const)('lets Stripe collect the terms for a workspace checkout (%s) without tax IDs, coupons or a prefilled email', (recurringInterval) => {
  const message = 'I accept the [Terms](https://example.com/terms) and the [Privacy policy](https://example.com/privacy).';
  const params = stripeCheckoutSessionParams({
    tenantId: 'tenant-a', productId: 'product-1', productName: 'Course One', priceCents: 4900,
    currency: 'PLN', language: 'en', successUrl: 'https://alpha.example.com/success', cancelUrl: 'https://alpha.example.com/',
    ...(recurringInterval === undefined ? {} : { recurringInterval }),
    checkoutConsentCaptureId: 'capture-1',
    stripeTerms: { termsUrl: 'https://example.com/terms', privacyUrl: 'https://example.com/privacy', termsAcceptanceMessage: message },
  });
  expect(params.consent_collection).toEqual({ terms_of_service: 'required' });
  expect(params.custom_text).toEqual({ terms_of_service_acceptance: { message } });
  expect(params.mode).toBe(recurringInterval === undefined ? 'payment' : 'subscription');
  expect(params).not.toHaveProperty('customer_email');
  expect(params).not.toHaveProperty('tax_id_collection');
  expect(params).not.toHaveProperty('allow_promotion_codes');
  expect(params.metadata).toEqual({ tenantId: 'tenant-a', productId: 'product-1', priceId: '', memberEmail: '', language: 'en',
    stripeTerms: 'true', termsUrl: 'https://example.com/terms', privacyUrl: 'https://example.com/privacy', checkoutConsentCaptureId: 'capture-1' });
});

it('prefills a known buyer email on a workspace checkout that collects the terms in Stripe', () => {
  const params = stripeCheckoutSessionParams({
    tenantId: 'tenant-a', productId: 'product-1', productName: 'Course One', priceCents: 4900,
    currency: 'PLN', successUrl: 'https://alpha.example.com/success', cancelUrl: 'https://alpha.example.com/',
    customerEmail: 'member@example.test',
    stripeTerms: { termsUrl: 'https://example.com/terms', privacyUrl: 'https://example.com/privacy', termsAcceptanceMessage: 'I accept the terms.' },
  });
  expect(params).toMatchObject({ customer_email: 'member@example.test', consent_collection: { terms_of_service: 'required' },
    metadata: { memberEmail: 'member@example.test', stripeTerms: 'true' } });
});

it.each([['accepted', true], [null, false]] as const)('maps the Stripe terms evidence of a workspace checkout (%s)', async (consent, termsAccepted) => {
  const result = await verify(JSON.stringify({
    id: 'evt_workspace', type: 'checkout.session.completed', data: { object: {
      id: 'cs_workspace', customer_details: { email: 'buyer@example.test', name: 'Buyer' },
      consent: { terms_of_service: consent }, metadata: { tenantId: 'tenant-a', productId: 'product-1',
        stripeTerms: 'true', termsUrl: 'https://example.test/terms', privacyUrl: 'https://example.test/privacy', checkoutConsentCaptureId: 'capture-1' },
    } },
  }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: {
    email: 'buyer@example.test', termsAccepted, billing: null,
    metadata: { stripeTerms: true, termsUrl: 'https://example.test/terms', privacyUrl: 'https://example.test/privacy', checkoutConsentCaptureId: 'capture-1' },
  } } });
  if (!result.ok) throw new Error('Expected a parsed event');
  expect(result.value.checkoutSession?.metadata).not.toHaveProperty('directCheckout');
});

it.each([
  { line1: null, line2: null, postal_code: '00-001', city: null, state: null, country: 'PL' },
  null,
])('preserves Polish VAT billing when the optional address is incomplete (%j)', async (address) => {
  const result = await verify(JSON.stringify({ id: 'evt_partial', type: 'checkout.session.completed', data: { object: {
    id: 'cs_partial', customer_details: { email: 'buyer@example.test', name: 'Example Company', address,
      tax_ids: [{ type: 'eu_vat', value: 'PL5260250274' }] },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: {
    billing: { companyName: 'Example Company', nip: '5260250274', address: '',
      postalCode: address?.postal_code ?? '', city: '', country: 'PL' },
  } } });
});

it.each(['5260250274', '526-025-02-74'])('maps a Polish national tax ID (%s) from a signed session', async (value) => {
  const result = await verify(JSON.stringify({ id: 'evt_nip', type: 'checkout.session.completed', data: { object: {
    id: 'cs_nip', customer_details: { name: 'Example Company', address: null,
      tax_ids: [{ type: 'pl_nip', value: '1234567890' }, { type: 'pl_nip', value }] },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: {
    billing: { companyName: 'Example Company', nip: '5260250274', country: 'PL' },
  } } });
});

it('retains a Polish VAT ID with the supplied foreign billing country', async () => {
  const result = await verify(JSON.stringify({ id: 'evt_foreign_pl_vat', type: 'checkout.session.completed', data: { object: {
    id: 'cs_foreign_pl_vat', customer_details: { email: 'buyer@example.test', name: 'Example Company',
      address: { line1: 'Main 1', line2: null, postal_code: '10115', city: 'Berlin', state: null, country: 'DE' },
      tax_ids: [{ type: 'eu_vat', value: 'PL5260250274' }] },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: {
    billing: { nip: '5260250274', country: 'DE', city: 'Berlin' },
  } } });
});

it('ignores invalid VAT IDs without losing a complete billing address or a later valid NIP', async () => {
  const result = await verify(JSON.stringify({ id: 'evt_tax_ids', type: 'checkout.session.completed', data: { object: {
    id: 'cs_tax_ids', customer_details: { email: 'buyer@example.test', name: 'Example Company',
      address: { line1: 'Main 1', line2: null, postal_code: '00-001', city: 'Warsaw', state: null, country: 'PL' },
      tax_ids: [{ type: 'eu_vat', value: 'PL1234567890' }, { type: 'eu_vat', value: 'PL5260250274' }] },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: { billing: { nip: '5260250274' } } } });
});

it.each([
  { line1: 'Main 1', line2: 'Unit 2', postal_code: '10115', city: 'Berlin', state: null, country: 'DE' },
  { line1: 'Main 1', line2: null, postal_code: null, city: null, state: null, country: 'PL' },
])('preserves supplied billing addresses without a Polish NIP (%j)', async (address) => {
  const result = await verify(JSON.stringify({ id: 'evt_foreign', type: 'checkout.session.completed', data: { object: {
    id: 'cs_foreign', customer_details: { email: 'buyer@example.test', name: 'Buyer',
      address,
      tax_ids: [{ type: 'eu_vat', value: 'DE123456789' }] },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: {
    billing: { companyName: 'Buyer', address: [address.line1, address.line2].filter(Boolean).join(', '),
      postalCode: address.postal_code ?? '', city: address.city ?? '', country: address.country, nip: null },
  } } });
});

it.each([
  { line1: null, line2: null, postal_code: null, city: null, state: null, country: 'DE' },
  { line1: '', line2: '  ', postal_code: '', city: null, state: 'Mazovia', country: 'PL' },
])('does not keep country or state alone with a foreign or malformed tax ID (%j)', async (address) => {
  for (const taxId of [{ type: 'eu_vat', value: 'DE123456789' }, { type: 'pl_nip', value: '526/0250274' }]) {
    const result = await verify(JSON.stringify({ id: 'evt_country_only', type: 'checkout.session.completed', data: { object: {
      id: 'cs_country_only', customer_details: { name: 'Buyer', address, tax_ids: [taxId] },
    } } }));
    expect(result).toMatchObject({ ok: true, value: { checkoutSession: { customerCountry: address.country, billing: null } } });
  }
});

it.each([{ tax_ids: [], business_name: ' \t ' }, {}])('keeps a full billing address and falls back to the buyer name without a tax ID (%j)', async (details) => {
  const result = await verify(JSON.stringify({ id: 'evt_consumer', type: 'checkout.session.completed', data: { object: {
    id: 'cs_consumer', customer_details: { email: 'buyer@example.test', name: 'Buyer',
      address: { line1: 'Main 1', line2: null, postal_code: '00-001', city: 'Warsaw', state: null, country: 'PL' },
      ...details },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: {
    customerCountry: 'PL', billing: { companyName: 'Buyer', nip: null, address: 'Main 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' },
  } } });
});

it('prefers the business name for billing and accepts a formatted national NIP', async () => {
  const result = await verify(JSON.stringify({ id: 'evt_business', type: 'checkout.session.completed', data: { object: {
    id: 'cs_business', customer_details: { name: 'Buyer', business_name: ' Example Company ', address: null,
      tax_ids: [{ type: 'pl_nip', value: 'PL 526-025 02-74' }] },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: {
    customerName: 'Buyer', billing: { companyName: 'Example Company', nip: '5260250274' },
  } } });
});

it('ignores a null tax ID value and accepts a later formatted EU VAT ID with a lowercase PL prefix', async () => {
  const result = await verify(JSON.stringify({ id: 'evt_formatted_vat', type: 'checkout.session.completed', data: { object: {
    id: 'cs_formatted_vat', customer_details: { name: 'Buyer', address: null,
      tax_ids: [{ type: 'pl_nip', value: null }, { type: 'eu_vat', value: 'pl 526-025 02-74' }] },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: { billing: { nip: '5260250274', country: 'PL' } } } });
});

it.each(['PL526x0250274', 'PL526/0250274', 'PLPL5260250274'])('keeps only the address when a Polish VAT ID contains invalid characters (%s)', async (value) => {
  const result = await verify(JSON.stringify({ id: 'evt_malformed_vat', type: 'checkout.session.completed', data: { object: {
    id: 'cs_malformed_vat', customer_details: { name: 'Buyer', address: { city: 'Warsaw', country: 'PL' },
      tax_ids: [{ type: 'eu_vat', value }] },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: { billing: { nip: null, city: 'Warsaw', country: 'PL' } } } });
});

it.each([
  null,
  { line1: 'Main 1', line2: null, postal_code: null, city: null, state: null, country: null },
])('does not infer Polish billing without a supplied country or Polish NIP (%j)', async (address) => {
  const result = await verify(JSON.stringify({ id: 'evt_no_country', type: 'checkout.session.completed', data: { object: {
    id: 'cs_no_country', customer_details: { email: 'buyer@example.test', name: 'Buyer', address, tax_ids: [] },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: {
    billing: null,
  } } });
});

it.each([
  {
    label: 'skips a numeric tax ID value before a valid Polish entry',
    details: { tax_ids: [{ type: 'pl_nip', value: 1234563218 }, { type: 'pl_nip', value: '5260250274' }] },
    billing: { nip: '5260250274', country: 'PL' },
  },
  {
    label: 'uses the buyer name when the business name is not a string',
    details: { business_name: 42, address: { line1: 'Main 1', country: 'PL' } },
    billing: { companyName: 'Buyer', address: 'Main 1', country: 'PL', nip: null },
  },
  {
    label: 'uses the buyer name and keeps the NIP when the business name is too long',
    details: { business_name: 'B'.repeat(201), tax_ids: [{ type: 'pl_nip', value: '5260250274' }] },
    billing: { companyName: 'Buyer', nip: '5260250274', country: 'PL' },
  },
  {
    label: 'empties an overlong joined address without losing other billing fields',
    details: {
      address: { line1: 'A'.repeat(150), line2: 'B'.repeat(150), postal_code: '00-001', city: 'Warsaw', country: 'PL' },
      tax_ids: [{ type: 'pl_nip', value: '5260250274' }],
    },
    billing: { address: '', companyName: 'Buyer', postalCode: '00-001', city: 'Warsaw', country: 'PL', nip: '5260250274' },
  },
  {
    label: 'falls back to PL for an empty country when there is a Polish NIP',
    details: { address: { country: '' }, tax_ids: [{ type: 'pl_nip', value: '5260250274' }] },
    billing: { country: 'PL', nip: '5260250274' },
  },
  {
    label: 'discards billing with an address but no two-letter country or Polish NIP',
    details: { address: { line1: 'Main 1', country: 'P1' } },
    billing: null,
  },
  {
    label: 'omits a whitespace-only second address line and its separator',
    details: { address: { line1: 'Main 1', line2: ' \t ', country: 'PL' } },
    billing: { address: 'Main 1', country: 'PL' },
  },
])('normalizes Stripe billing: $label', async ({ details, billing }) => {
  const result = await verify(JSON.stringify({ id: 'evt_normalized_billing', type: 'checkout.session.completed', data: { object: {
    id: 'cs_normalized_billing', customer_details: { name: 'Buyer', ...details },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: { billing } } });
});

it.each([
  [{ email: 'buyer@example.test', address: { line1: null, line2: null, postal_code: null, city: null, state: null, country: 'PL' } }, 'PL'],
  [{ email: 'buyer@example.test', address: { line1: 'Main 1', line2: null, postal_code: null, city: null, state: null, country: null } }, null],
  [{ email: 'buyer@example.test', address: null }, null],
  [null, null],
])('maps the customer address country onto the checkout session (%j)', async (details, country) => {
  const result = await verify(JSON.stringify({ id: 'evt_country', type: 'checkout.session.completed', data: { object: {
    id: 'cs_country', customer_details: details, metadata: { tenantId: 'tenant-a', productId: 'product-1' },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: { customerCountry: country } } });
});

it('does not read a test-purchase flag from session metadata', async () => {
  const result = await verify(JSON.stringify({ id: 'evt_test_flag', type: 'checkout.session.completed', data: { object: {
    id: 'cs_test_flag', customer_details: { email: 'buyer@example.test' },
    metadata: { tenantId: 'tenant-a', productId: 'product-1', test_purchase: '1' },
  } } }));
  if (!result.ok) throw new Error('Expected a verified event');
  expect(result.value.checkoutSession).not.toHaveProperty('testPurchase');
});

it('preserves long legal URLs through bounded metadata values', async () => {
  const termsUrl = `https://example.com/terms?version=${'a'.repeat(510)}`;
  const privacyUrl = 'https://example.com/privacy';
  const params = stripeCheckoutSessionParams({ tenantId: 'tenant-a', productId: 'product-1', productName: 'Course',
    priceCents: 4900, currency: 'PLN', successUrl: 'https://example.com/success', cancelUrl: 'https://example.com/',
    directCheckout: { termsUrl, privacyUrl, termsAcceptanceMessage: `I accept the [Terms](${termsUrl}) and the [Privacy policy](${privacyUrl}).` } });
  expect(Object.values(params.metadata ?? {}).every((value) => String(value).length <= 500)).toBe(true);
  const result = await verify(JSON.stringify({ id: 'evt_legal', type: 'checkout.session.completed',
    data: { object: { id: 'cs_legal', metadata: params.metadata } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: { metadata: { termsUrl, privacyUrl } } } });
});

it.each([
  { mode: 'live', checkout: 'payment' }, { mode: 'test', checkout: 'payment' },
  { mode: 'live', checkout: 'subscription' }, { mode: 'test', checkout: 'subscription' },
  { mode: 'live', checkout: 'direct' }, { mode: 'test', checkout: 'direct' },
  { mode: 'live', checkout: 'direct-coupon' }, { mode: 'test', checkout: 'direct-coupon' },
] as const)('serializes checkout branding for $checkout in $mode mode', async ({ mode, checkout }) => {
  const requests: Request[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    requests.push(new Request(input, init));
    return stripeJson({ id: 'cs_direct', object: 'checkout.session', url: 'https://checkout.stripe.com/c/pay/cs_direct' });
  };
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok(mode === 'test' ? 'rk_test_unused' : 'rk_live_unused') },
    clientFactory: (key) => new Stripe(key, { maxNetworkRetries: 0, httpClient: Stripe.createFetchHttpClient(fetchImpl) }),
  }));
  expect(await payment.createCheckoutSession({ mode, tenantId: 'tenant-a', productId: 'product-1', productName: 'Course',
    priceCents: 4900, currency: 'PLN', successUrl: 'https://example.com/success', cancelUrl: 'https://example.com/',
    ...(checkout === 'subscription' ? { recurringInterval: 'month' as const } : {}),
    ...(checkout.startsWith('direct') ? { directCheckout: { termsUrl: 'https://example.com/terms', privacyUrl: 'https://example.com/privacy', termsAcceptanceMessage: 'I accept the terms.' } } : {}),
    ...(checkout === 'direct-coupon' ? { promotionCodeId: 'promo-1' } : {}),
    checkoutBranding: { displayName: 'Studio', logoUrl: 'https://example.com/logo.png',
      iconUrl: 'https://example.com/icon.png', backgroundColor: '#FFFFFF', buttonColor: '#123456',
      fontFamily: 'inter', borderStyle: 'pill' },
  })).toEqual(ok({ sessionId: 'cs_direct', url: 'https://checkout.stripe.com/c/pay/cs_direct' }));
  expect(requests).toHaveLength(1);
  const request = requests[0];
  if (request === undefined) throw new Error('Missing checkout request');
  const body = new URLSearchParams(await request.text());
  expect(request.headers.get('stripe-version')).toBe(Stripe.API_VERSION);
  expect(Object.fromEntries([...body.entries()].filter(([key]) => key.startsWith('branding_settings')))).toEqual({
    'branding_settings[display_name]': 'Studio',
    'branding_settings[logo][type]': 'url', 'branding_settings[logo][url]': 'https://example.com/logo.png',
    'branding_settings[icon][type]': 'url', 'branding_settings[icon][url]': 'https://example.com/icon.png',
    'branding_settings[background_color]': '#FFFFFF', 'branding_settings[button_color]': '#123456',
    'branding_settings[font_family]': 'inter', 'branding_settings[border_style]': 'pill',
  });
  expect(body.get('subscription_data[billing_mode][type]')).toBe(checkout === 'subscription' ? 'classic' : null);
  expect(body.get('subscription_data[metadata][tenantId]')).toBe(checkout === 'subscription' ? 'tenant-a' : null);
  expect(body.get('payment_intent_data[metadata][tenantId]')).toBe(checkout === 'subscription' ? null : 'tenant-a');
  expect(body.get('mode')).toBe(checkout === 'subscription' ? 'subscription' : 'payment');
  expect(body.get('consent_collection[terms_of_service]')).toBe(checkout.startsWith('direct') ? 'required' : null);
  expect(body.get('tax_id_collection[enabled]')).toBe(checkout.startsWith('direct') ? 'true' : null);
  expect(body.get('allow_promotion_codes')).toBe(checkout === 'direct' ? 'false' : null);
  expect(body.get('discounts[0][promotion_code]')).toBe(checkout === 'direct-coupon' ? 'promo-1' : null);
  expect(body.get('billing_address_collection')).toBe(checkout.startsWith('direct') ? 'required' : null);
});

const STRIPE_TERMS_URL_REFUSAL = 'You cannot collect consent to your terms of service unless a URL is set in the Stripe Dashboard. Update your public business details in the Dashboard https://dashboard.stripe.com/settings/public with a Terms of service URL to collect terms of service consent.';

const refusingCheckoutProvider = (error: { type: string; message: string; param?: string }) => createStripePaymentProvider(withWorkspaceOnlyResolver({
  resolver: { resolve: async () => ok('rk_live_unused') },
  clientFactory: (key) => new Stripe(key, { maxNetworkRetries: 0, httpClient: Stripe.createFetchHttpClient(async () => stripeJson({ error }, 400)) }),
}));

const termsCheckout = {
  tenantId: 'tenant-a', productId: 'product-1', productName: 'Course', priceCents: 4900, currency: 'PLN',
  successUrl: 'https://example.com/success', cancelUrl: 'https://example.com/',
};
it.each(['missing', 'error'] as const)('redacts provider credentials from checkout and %s probe diagnostics', async (status) => {
  const resolvedKey = 'rk_live_resolved_fixture';
  const cause = new Error(`Keys sk_live_FixtureAlpha_next-tail rk_live_candidate_private sk_test_FixtureGamma_end-tail were rejected; embedded=x${resolvedKey}z`);
  const refundFailure = status === 'missing' ? Object.assign(new Error(cause.message), { code: 'permission_denied' }) : cause;
  const detail = 'Keys [credential] [credential] [credential] were rejected; embedded=x[credential]z';
  const client = new Stripe('rk_live_unused', {
    maxNetworkRetries: 0,
    httpClient: Stripe.createFetchHttpClient(async () => stripeJson({ object: 'list', data: [], has_more: false })),
  });
  vi.spyOn(client.checkout.sessions, 'create').mockRejectedValue(cause);
  vi.spyOn(client.webhookEndpoints, 'list').mockRejectedValue(cause);
  vi.spyOn(client.refunds, 'update').mockRejectedValue(refundFailure);
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok(resolvedKey) }, clientFactory: () => client,
  }));

  const checkoutResult = await payment.createCheckoutSession(termsCheckout);
  expect(checkoutResult).toEqual(err(validation(`Stripe rejected the checkout request: ${detail}`)));
  expect(JSON.stringify(checkoutResult)).not.toMatch(/candidate_private|next-tail|end-tail/);
  expect(await payment.probeStripePermissions?.({ tenantId: 'tenant-a', mode: 'live', origin: 'https://example.test' }))
    .toMatchObject({ ok: true, value: expect.arrayContaining([
      { resource: 'Webhook Endpoints', permission: 'write', status: 'error', detail },
      { resource: 'Checkout Sessions', permission: 'write', status: 'error', detail },
      { resource: 'Charges and Refunds', permission: 'write', status, detail },
    ]) });
});

it('redacts an embedded resolver key from promotion and refund diagnostics while retaining provider error codes', async () => {
  const key = 'rk_live_resolved_fixture';
  const cause = Object.assign(new Error(`embedded=x${key}z`), { code: 'balance_insufficient', statusCode: 400 });
  const client = new Stripe('rk_live_unused', { maxNetworkRetries: 0 });
  vi.spyOn(client.promotionCodes, 'create').mockRejectedValue(cause);
  vi.spyOn(client.refunds, 'create').mockRejectedValue(cause);
  vi.spyOn(client.refunds, 'retrieve').mockRejectedValue(cause);
  vi.spyOn(client.refunds, 'list').mockRejectedValue(cause);
  const payment = createStripePaymentProvider(withWorkspaceOnlyResolver({ resolver: { resolve: async () => ok(key) }, clientFactory: () => client }));
  const promotion = await payment.ensureCouponPromotion?.({ tenantId: 'tenant-a', couponId: 'coupon-1', code: 'SAVE', kind: 'percent', value: 10,
    currency: 'PLN', recurringDuration: 'first_invoice', stripeCouponId: 'coupon_existing', stripePromotionCodeId: null });
  expect(promotion).toMatchObject({ ok: false, error: { message: 'Stripe rejected the coupon request: embedded=x[credential]z' } });
  const failures = [
    await payment.createRefund?.({ tenantId: 'tenant-a', mode: 'live', paymentIntentId: 'pi_fixture', amountCents: 100, idempotencyKey: 'refund_fixture', metadata: { orderId: 'order_fixture', reason: 'out_of_stock' } }),
    await payment.getRefund?.({ tenantId: 'tenant-a', mode: 'live', refundId: 're_fixture' }),
    await payment.listRefunds?.({ tenantId: 'tenant-a', mode: 'live', paymentIntentId: 'pi_fixture' }),
  ];
  for (const failure of failures) {
    expect(failure).toMatchObject({ ok: false, error: { code: 'integration_unavailable', details: {
      providerCode: 'balance_insufficient', providerMessage: 'embedded=x[credential]z', outcomeUnknown: false,
    } } });
    expect(JSON.stringify(failure)).not.toContain(key);
  }
});

const legal = { termsUrl: 'https://example.com/terms', privacyUrl: 'https://example.com/privacy', termsAcceptanceMessage: 'I accept the terms.' };

it.each([
  ['workspace', { stripeTerms: legal }],
  ['direct', { directCheckout: legal }],
])('maps the Stripe refusal of a %s terms checkout without a Dashboard terms URL to a typed error', async (_case, terms) => {
  const result = await refusingCheckoutProvider({ type: 'invalid_request_error', message: STRIPE_TERMS_URL_REFUSAL })
    .createCheckoutSession({ ...termsCheckout, ...terms });
  expect(result).toEqual(err(stripeTermsUrlMissing()));
  if (result.ok) throw new Error('Expected a refusal');
  expect(isStripeTermsUrlMissing(result.error)).toBe(true);
});

it('maps a terms refusal that names the consent parameter', async () => {
  const result = await refusingCheckoutProvider({ type: 'invalid_request_error', param: 'consent_collection[terms_of_service]', message: 'A terms of service URL is required.' })
    .createCheckoutSession({ ...termsCheckout, stripeTerms: legal });
  expect(result).toEqual(err(stripeTermsUrlMissing()));
});

it.each([
  ['another invalid request', { type: 'invalid_request_error', param: 'custom_text[terms_of_service_acceptance][message]', message: 'custom_text[terms_of_service_acceptance] can only be set when consent_collection[terms_of_service] is required.' }, { stripeTerms: legal }],
  ['an invalid currency', { type: 'invalid_request_error', param: 'line_items[0][price_data][currency]', message: 'Invalid currency: xyz' }, { stripeTerms: legal }],
  ['an API error with the same wording', { type: 'api_error', message: STRIPE_TERMS_URL_REFUSAL }, { stripeTerms: legal }],
  ['the same wording on a checkout that asked for no terms', { type: 'invalid_request_error', message: STRIPE_TERMS_URL_REFUSAL }, {}],
])('keeps %s as a plain Stripe diagnostic', async (_case, error, terms) => {
  const result = await refusingCheckoutProvider(error).createCheckoutSession({ ...termsCheckout, ...terms });
  expect(result).toEqual(err(validation(`Stripe rejected the checkout request: ${error.message}`)));
  if (result.ok) throw new Error('Expected a refusal');
  expect(isStripeTermsUrlMissing(result.error)).toBe(false);
});

it('pins the Stripe SDK to the Clover API release or later for native checkout branding', () => {
  expect(Stripe.API_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}\.[a-z]+$/);
  expect(Stripe.API_VERSION >= '2025-09-30.clover').toBe(true);
});

it('carries attribution on the session and one-time payment intent within Stripe metadata limits', () => {
  const attribution = { utmSource: 'meta', utmMedium: 'paid', utmCampaign: 'launch', utmContent: 'card', utmTerm: 'guide', fbclid: 'X'.repeat(200), gclid: 'G', capturedAt: '2026-10-15T10:00:00.000Z' };
  const input = { tenantId: 'tenant-a', productId: 'product-1', productName: 'Course', priceCents: 1000, currency: 'PLN', successUrl: 'https://example.test/success', cancelUrl: 'https://example.test/cancel', attribution };
  const expected = { utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'launch', utm_content: 'card', utm_term: 'guide', fbclid: 'X'.repeat(200), gclid: 'G', attribution_at: attribution.capturedAt };
  const params = stripeCheckoutSessionParams(input);
  expect(params.metadata).toMatchObject(expected);
  expect(params.payment_intent_data?.metadata).toMatchObject(expected);
  expect(Object.keys(params.metadata ?? {}).length).toBeLessThanOrEqual(50);
  for (const value of Object.values(params.metadata ?? {})) expect(String(value).length).toBeLessThanOrEqual(500);
  const subscription = stripeCheckoutSessionParams({ ...input, recurringInterval: 'month' });
  expect(subscription.metadata).toMatchObject(expected);
  expect(subscription.payment_intent_data).toBeUndefined();
});

it('decodes validated attribution from Stripe session metadata for webhook fallback', async () => {
  const result = await verify(JSON.stringify({ id: 'evt_attribution', type: 'checkout.session.completed', data: { object: {
    id: 'cs_attribution', metadata: { utm_source: ' meta ', utm_medium: 'paid', fbclid: 'X', gclid: '<invalid>', attribution_at: '2026-10-15T10:00:00.000Z' },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: { metadata: { attribution: {
    utmSource: 'meta', utmMedium: 'paid', fbclid: 'X', capturedAt: '2026-10-15T10:00:00.000Z',
  } } } } });
  if (result.ok) expect(result.value.checkoutSession?.metadata.attribution).not.toHaveProperty('gclid');
});

it('rejects metadata that cannot fit Stripe key and value limits', () => {
  const input = { tenantId: 'tenant-a', productId: 'product-1', productName: 'Course', priceCents: 1000, currency: 'PLN', successUrl: 'https://example.test/success', cancelUrl: 'https://example.test/cancel', attribution: { utmSource: 'meta', capturedAt: '2026-10-15T10:00:00.000Z' } };
  expect(() => stripeCheckoutSessionParams({ ...input, lines: Array.from({ length: 50 }, (_, index) => ({ productId: `${index}-${'x'.repeat(500)}`, name: 'Item', grossCents: 20 })) })).toThrow('Checkout metadata exceeds Stripe limits');
  expect(() => stripeCheckoutSessionParams({ ...input, checkoutSnapshotId: 'x'.repeat(501) })).toThrow('Checkout metadata exceeds Stripe limits');
});


it('applies the direct checkout promotion and redemption metadata with manual codes disabled', () => {
  const params = stripeCheckoutSessionParams({
    tenantId: 'tenant-a', productId: 'product-1', productName: 'Course One', priceCents: 15900,
    currency: 'PLN', successUrl: 'https://example.test/success', cancelUrl: 'https://example.test/cancelled',
    salesLinkId: 'link-1', checkoutSnapshotId: 'snapshot-1',
    promotionCodeId: 'promo-1', couponCheckoutSessionId: 'coupon-session-1',
    directCheckout: { termsUrl: 'https://example.test/terms', privacyUrl: 'https://example.test/privacy', termsAcceptanceMessage: 'I accept the terms and privacy policy.',
      disclosureMessage: 'Lowest price in the last 30 days: PLN 159' },
  });
  expect(params).not.toHaveProperty('allow_promotion_codes');
  expect(params.custom_text).toEqual({
    terms_of_service_acceptance: { message: 'I accept the terms and privacy policy.' },
    submit: { message: 'Lowest price in the last 30 days: PLN 159' },
  });
  expect(params.discounts).toEqual([{ promotion_code: 'promo-1' }]);
  expect(params.metadata).toMatchObject({ directCheckout: 'true', salesLinkId: 'link-1', checkoutSnapshotId: 'snapshot-1', couponCheckoutSessionId: 'coupon-session-1' });
});

it('sends snapshot countries unchanged and rejects any unsupported country instead of narrowing', () => {
  const input = { tenantId: 'tenant-a', productId: 'accessory', productName: 'Printed accessory', priceCents: 4900, currency: 'PLN',
    successUrl: 'https://example.test/success', cancelUrl: 'https://example.test/cancel',
    shipping: { allowedCountries: ['GB', 'DE'], phone: true, option: { label: 'International', amountCents: 1999, currency: 'PLN' } } };
  expect(stripeCheckoutSessionParams(input).shipping_address_collection).toEqual({ allowed_countries: ['GB', 'DE'] });
  expect(() => stripeCheckoutSessionParams({ ...input, shipping: { ...input.shipping, allowedCountries: ['GB', 'XX'] } })).toThrow('Unsupported Stripe shipping country');
});

it('applies a direct per-unit coupon discount without the manual codes field', () => {
  const params = stripeCheckoutSessionParams({
    tenantId: 'tenant-a', productId: 'product-1', productName: 'Course One', priceCents: 15900,
    currency: 'PLN', successUrl: 'https://example.test/success', cancelUrl: 'https://example.test/cancelled',
    salesLinkId: 'link-1', checkoutSnapshotId: 'snapshot-1', couponCheckoutSessionId: 'coupon-session-1',
    perUnitCoupon: { couponId: 'coupon-1', code: 'PERUNIT', discountCents: 1000, redeemBy: '2026-11-01T10:00:00.000Z' },
    directCheckout: { termsUrl: 'https://example.test/terms', privacyUrl: 'https://example.test/privacy', termsAcceptanceMessage: 'I accept the terms and privacy policy.',
      disclosureMessage: 'Lowest price in the last 30 days: PLN 159' },
  }, 'coupon_checkout_once');
  expect(params).not.toHaveProperty('allow_promotion_codes');
  expect(params.custom_text).toEqual({
    terms_of_service_acceptance: { message: 'I accept the terms and privacy policy.' },
    submit: { message: 'Lowest price in the last 30 days: PLN 159' },
  });
  expect(params.discounts).toEqual([{ coupon: 'coupon_checkout_once' }]);
});

it('collects a Polish shipping address with one fixed option and a phone only for couriers', () => {
  const params = stripeCheckoutSessionParams({
    tenantId: 'tenant-a', productId: 'accessory', productName: 'Printed accessory', priceCents: 4900, currency: 'PLN',
    successUrl: 'https://alpha.example.com/success', cancelUrl: 'https://alpha.example.com/cancel', checkoutSnapshotId: 'snapshot-1',
    shipping: { allowedCountries: ['PL'], phone: false, option: { label: 'Parcel locker', amountCents: 1499, currency: 'PLN', deliveryEstimateDays: { min: 1, max: 2 } } },
  });
  expect(params.shipping_address_collection).toEqual({ allowed_countries: ['PL'] });
  expect(params.phone_number_collection).toEqual({ enabled: false });
  expect(params.shipping_options).toEqual([{ shipping_rate_data: {
    type: 'fixed_amount', fixed_amount: { amount: 1499, currency: 'pln' }, display_name: 'Parcel locker', tax_behavior: 'inclusive',
    delivery_estimate: { minimum: { unit: 'business_day', value: 1 }, maximum: { unit: 'business_day', value: 2 } },
  } }]);
  expect(params.line_items).toEqual([{ quantity: 1, price_data: { currency: 'pln', unit_amount: 4900, product_data: { name: 'Printed accessory' } } }]);
  expect(params).not.toHaveProperty('expires_at');
  const withoutEstimate = stripeCheckoutSessionParams({
    tenantId: 'tenant-a', productId: 'accessory', productName: 'Printed accessory', priceCents: 4900, currency: 'PLN',
    successUrl: 'https://alpha.example.com/success', cancelUrl: 'https://alpha.example.com/cancel',
    shipping: { allowedCountries: ['PL'], phone: true, option: { label: 'Courier', amountCents: 1999, currency: 'PLN' } },
  });
  expect(withoutEstimate.phone_number_collection).toEqual({ enabled: true });
  expect(withoutEstimate.shipping_options).toEqual([{ shipping_rate_data: {
    type: 'fixed_amount', fixed_amount: { amount: 1999, currency: 'pln' }, display_name: 'Courier', tax_behavior: 'inclusive',
  } }]);
});

it('leaves shipping collection out of sessions without delivery', () => {
  const params = stripeCheckoutSessionParams({
    tenantId: 'tenant-a', productId: 'course', productName: 'Course', priceCents: 4900, currency: 'PLN',
    successUrl: 'https://alpha.example.com/success', cancelUrl: 'https://alpha.example.com/cancel',
  });
  expect(params).not.toHaveProperty('shipping_address_collection');
  expect(params).not.toHaveProperty('phone_number_collection');
  expect(params).not.toHaveProperty('shipping_options');
});

it('parses the collected shipping address, phone and shipping cost from a signed session', async () => {
  const result = await verify(JSON.stringify({ id: 'evt_shipping', type: 'checkout.session.completed', data: { object: {
    id: 'cs_shipping', amount_total: 6399, customer_details: { email: 'buyer@example.test', name: 'Jane Buyer', phone: '+48600100200', address: null },
    collected_information: { shipping_details: { name: 'Jane Buyer', address: { line1: 'Garden Street 5', line2: null, postal_code: '00-950', city: 'Warsaw', state: null, country: 'PL' } } },
    shipping_cost: { amount_subtotal: 1499, amount_tax: 0, amount_total: 1499, shipping_rate: 'shr_1' },
    metadata: { tenantId: 'tenant-a', productId: 'accessory' },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: {
    amountTotalCents: 6399,
    shippingCostCents: 1499,
    shipping: { name: 'Jane Buyer', phone: '+48600100200', address: { line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL', state: null } },
  } } });
});

it.each([
  ['basil and later', { collected_information: { shipping_details: { name: 'Jane Buyer', address: { line1: 'Garden Street 5', line2: null, postal_code: '00-950', city: 'Warsaw', state: null, country: 'PL' } } } }],
  ['pre-basil', { shipping_details: { name: 'Jane Buyer', address: { line1: 'Garden Street 5', line2: null, postal_code: '00-950', city: 'Warsaw', state: null, country: 'PL' } } }],
  ['both locations', {
    collected_information: { shipping_details: { name: 'Jane Buyer', address: { line1: 'Garden Street 5', line2: null, postal_code: '00-950', city: 'Warsaw', state: null, country: 'PL' } } },
    shipping_details: { name: 'Stale Name', address: { line1: 'Old Street 1', line2: null, postal_code: '00-001', city: 'Cracow', state: null, country: 'PL' } },
  }],
])('reads the delivery address from a %s checkout session', async (_shape, addressFields) => {
  const result = await verify(JSON.stringify({ id: 'evt_shipping_shape', type: 'checkout.session.completed', api_version: '2024-06-20', data: { object: {
    id: 'cs_shipping_shape', amount_total: 6399, customer_details: { email: 'buyer@example.test', name: 'Jane Buyer', phone: '+48600100200', address: null },
    ...addressFields,
    shipping_cost: { amount_subtotal: 1499, amount_tax: 0, amount_total: 1499, shipping_rate: 'shr_1' },
    metadata: { tenantId: 'tenant-a', productId: 'accessory' },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: {
    shippingCostCents: 1499,
    shipping: { name: 'Jane Buyer', phone: '+48600100200', address: { line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL', state: null } },
  } } });
});

const recordedCheckouts: Record<string, unknown> = {
  '2020-03-02-locker-free': oldApiLockerFree,
  '2020-03-02-address-paid': oldApiAddressPaid,
  '2025-09-30-locker-free': cloverLockerFree,
  '2025-09-30-address-paid': cloverAddressPaid,
};
const lockerDelivery = { name: 'Test Buyer', phone: '+48500100200', address: { line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL', state: null } };
const addressDelivery = { name: 'Test Buyer', phone: '+48500100300', address: { line1: 'Market Square 1', line2: 'Flat 2', postalCode: '31-001', city: 'Cracow', country: 'PL', state: null } };
const lockerSession = {
  email: 'test.buyer@example.com', termsAccepted: true, paymentStatus: 'paid', amountTotalCents: 8800, discountTotalCents: 0, shippingCostCents: 0, shipping: lockerDelivery,
  metadata: { tenantId: 'tenant-a', productId: 'product-course', salesLinkId: 'link-book-bundle', directCheckout: true, termsUrl: 'https://acme.example.com/terms', privacyUrl: 'https://acme.example.com/privacy' },
};
const addressSession = {
  email: 'test.buyer@example.com', termsAccepted: true, paymentStatus: 'paid', amountTotalCents: 9519, discountTotalCents: 880, shippingCostCents: 1599, shipping: addressDelivery,
  customerName: 'Test Buyer', customerCountry: 'PL',
  metadata: { tenantId: 'tenant-a', productId: 'product-course', salesLinkId: 'link-book-bundle', checkoutConsentCaptureId: 'capture-old-api-address' },
};

describe('checkout sessions rendered with an old and the current webhook API version', () => {
  it.each([
    ['2020-03-02', 'locker-free', { ...lockerSession, objectId: 'cs_test_old_api_locker', paymentIntentId: 'pi_test_old_api_locker', customerName: null, customerCountry: null, billing: null, checkoutSnapshotId: 'snapshot-old-api-locker' }],
    ['2020-03-02', 'address-paid', { ...addressSession, objectId: 'cs_test_old_api_address', paymentIntentId: 'pi_test_old_api_address', checkoutSnapshotId: 'snapshot-old-api-address' }],
    ['2025-09-30', 'locker-free', { ...lockerSession, objectId: 'cs_test_clover_locker', paymentIntentId: 'pi_test_clover_locker', customerName: 'Test Buyer', customerCountry: 'PL', checkoutSnapshotId: 'snapshot-clover-locker' }],
    ['2025-09-30', 'address-paid', { ...addressSession, objectId: 'cs_test_clover_address', paymentIntentId: 'pi_test_clover_address', metadata: { ...addressSession.metadata, checkoutConsentCaptureId: 'capture-clover-address' }, checkoutSnapshotId: 'snapshot-clover-address' }],
  ])('maps the delivery, its cost and the totals of a %s %s checkout session', async (version, kind, expected) => {
    const { objectId, checkoutSnapshotId, ...session } = expected;
    const result = await verify(JSON.stringify(recordedCheckouts[`${version}-${kind}`]));
    expect(result).toMatchObject({ ok: true, value: {
      type: 'checkout.session.completed', objectId, livemode: true,
      checkoutSession: { ...session, metadata: { ...session.metadata, checkoutSnapshotId } },
    } });
  });
});

it('reports no shipping details for sessions that collected none', async () => {
  const result = await verify(JSON.stringify({ id: 'evt_no_shipping', type: 'checkout.session.completed', data: { object: {
    id: 'cs_no_shipping', customer_details: { email: 'buyer@example.test' }, metadata: { tenantId: 'tenant-a', productId: 'course' },
  } } }));
  expect(result).toMatchObject({ ok: true, value: { checkoutSession: { shipping: null, shippingCostCents: null } } });
});

it('does not send hosted-only fields in a custom subscription or accept missing collection UI', () => {
  const input = {
    tenantId: 'tenant-1', productId: 'product-1', productName: 'Course', priceCents: 1000, currency: 'PLN',
    customerEmail: 'buyer@example.test', successUrl: 'https://example.test/checkout?session_id={CHECKOUT_SESSION_ID}',
    cancelUrl: 'https://example.test/cancel', inline: true, recurringInterval: 'month', checkoutBranding: { displayName: 'Store' },
  } as const;
  const terms = { termsUrl: 'https://example.test/terms', privacyUrl: 'https://example.test/privacy', termsAcceptanceMessage: 'Accept terms' };
  expect(stripeCheckoutSessionParams(input)).not.toHaveProperty('branding_settings');
  expect(stripeCheckoutSessionParams({ ...input, inline: false })).toHaveProperty('branding_settings.display_name', 'Store');
  for (const fields of [{ stripeTerms: terms }, { directCheckout: terms }, { customerEmail: '' }, { successUrl: 'https://example.test/checkout' },
    { shipping: { allowedCountries: ['PL'], phone: true, option: { label: 'Courier', amountCents: 1000, currency: 'PLN' } } }]) {
    expect(() => stripeCheckoutSessionParams({ ...input, ...fields })).toThrow('Unsupported inline checkout parameters');
  }
});

it.each([true, false])('requires the public credential to read the same probe and cancels it (matched: %s)', async (match) => {
  const requests: string[] = [];
  const provider = createStripePaymentProvider(withWorkspaceOnlyResolver({
    resolver: { resolve: async () => ok('rk_test_example') },
    clientFactory: (key) => new Stripe(key, { maxNetworkRetries: 0, httpClient: Stripe.createFetchHttpClient(async (url: string | URL | Request) => {
      requests.push(key + (String(url).includes('/cancel') ? ':cancel' : ''));
      return stripeJson({ id: key.startsWith('pk_') && !match ? 'seti_other' : 'seti_example', client_secret: 'probe', livemode: false });
    }) }),
  }));
  const result = await provider.verifyStripeKeyPair?.({ mode: 'test', restrictedKey: 'rk_test_example', publishableKey: 'pk_test_example' });
  expect(result?.ok).toBe(match);
  expect(requests).toEqual(['rk_test_example', 'pk_test_example', 'rk_test_example:cancel']);
});
