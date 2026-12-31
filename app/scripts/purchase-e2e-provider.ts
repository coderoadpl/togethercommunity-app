import { createHmac, randomBytes } from 'node:crypto';

import { z } from 'zod';

import { createStripePaymentProvider } from '#adapters/payment/stripe.js';
import { err, internal, PURCHASE_SMOKE_BUYER_ADDRESS } from '#core/domain/index.js';

import { PurchaseMeasurementDeadlineError } from './purchase-e2e-app-requests.js';

type Fetch = typeof fetch;

export class PurchaseProviderUnavailable extends Error {}
export class PurchaseProviderPermissionError extends Error {}
export class PurchaseProviderInventoryError extends Error {}

const requiredPermission = ({ key, method, path }: ProviderRequest): string => {
  if (key.startsWith('pk_test_')) return 'sandbox publishable key payment confirmation';
  if (path === '/v1/refunds') return method === 'POST' ? 'Charges and Refunds: Write' : 'Charges and Refunds: Read';
  if (path === '/v1/events') return 'Events: Read';
  if (path === '/v1/webhook_endpoints') return 'Webhook Endpoints: Read';
  return 'Checkout Sessions: Read';
};

export const PROVIDER_API_ORIGIN = 'https://api.stripe.com';

export const LEGACY_ACCOUNT_API_VERSION = '2020-03-02';

const TEST_CARD_TOKEN = 'tok_visa';

const providerErrorSchema = z.object({
  error: z.object({ message: z.string().optional(), param: z.string().optional(), code: z.string().optional() }),
});

const livemodeSchema = z.object({ livemode: z.boolean().optional() });

export type ProviderKeyKind = 'restricted' | 'publishable';

const KEY_PREFIXES: Record<ProviderKeyKind, string> = { restricted: 'rk_test_', publishable: 'pk_test_' };

export const testModeKeyProblem = (name: string, kind: ProviderKeyKind, value: string | null): string | null => {
  if (value === null) return `${name} is not configured`;
  return value.startsWith(KEY_PREFIXES[kind]) ? null : `${name} must be a test-mode key starting with ${KEY_PREFIXES[kind]}`;
};

export const TEST_CHECKOUT_SESSION_PATTERN = /cs_test_[A-Za-z0-9]+/;

export const HOSTED_CHECKOUT_ORIGIN = 'https://checkout.stripe.com';
const HOSTED_CHECKOUT_PATH = /^\/c\/pay\/(cs_test_[A-Za-z0-9]+)$/;

export const checkoutSessionIdFromUrl = (url: string): string => {
  const parsed = new URL(url);
  const match = parsed.origin === HOSTED_CHECKOUT_ORIGIN ? HOSTED_CHECKOUT_PATH.exec(parsed.pathname) : null;
  if (match?.[1] === undefined) {
    throw new Error(`checkout answered ${parsed.origin}${parsed.pathname}, which is not a test-mode payment page`);
  }
  return match[1];
};

interface ProviderRequest {
  key: string;
  method: 'GET' | 'POST';
  path: string;
  params?: Record<string, string>;
  version?: string;
  idempotencyKey?: string;
}

const providerCall = async (request: Fetch, call: ProviderRequest): Promise<unknown> => {
  const url = new URL(call.path, PROVIDER_API_ORIGIN);
  if (call.method === 'GET') {
    for (const [name, value] of Object.entries(call.params ?? {})) url.searchParams.set(name, value);
  }
  let response: Response;
  try {
    response = await request(url, {
      method: call.method,
      redirect: 'error',
      headers: {
        authorization: `Bearer ${call.key}`,
        ...(call.version === undefined ? {} : { 'stripe-version': call.version }),
        ...(call.idempotencyKey === undefined ? {} : { 'idempotency-key': call.idempotencyKey }),
        ...(call.method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: call.method === 'POST' ? new URLSearchParams(call.params ?? {}).toString() : null,
    });
  } catch (cause) {
    if (cause instanceof PurchaseMeasurementDeadlineError) throw cause;
    throw new PurchaseProviderUnavailable('payment provider network unavailable or timed out');
  }
  if (response.status === 429 || response.status >= 500) {
    throw new PurchaseProviderUnavailable('payment provider sandbox unavailable or rate limited');
  }
  if (response.status === 401 || response.status === 403) {
    throw new PurchaseProviderPermissionError(`provider authorization rejected; verify ${requiredPermission(call)} in the dedicated test sandbox`);
  }
  let json: unknown = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  if (!response.ok) {
    const failure = providerErrorSchema.safeParse(json);
    const detail = failure.success
      ? `: ${failure.data.error.code ?? 'no code'}${failure.data.error.param === undefined ? '' : ` (param ${failure.data.error.param})`}`
      : '';
    throw new Error(`provider ${call.method} ${call.path} answered HTTP ${String(response.status)}${detail}`);
  }
  if (livemodeSchema.safeParse(json).data?.livemode === true) {
    throw new Error(`provider ${call.method} ${call.path} answered a live-mode object; the run stops`);
  }
  return json;
};

const providerCheckoutSessionSchema = z.object({
  id: z.string().regex(TEST_CHECKOUT_SESSION_PATTERN),
  livemode: z.literal(false),
  amount_total: z.number().int().nullable(),
  payment_intent: z.union([z.string(), z.object({ id: z.string() })]).nullable().optional(),
  payment_status: z.string(),
  status: z.string().nullable().optional(),
  shipping_address_collection: z.object({ allowed_countries: z.array(z.string()) }).nullable().optional(),
  shipping_options: z.array(z.object({ shipping_rate: z.union([z.string(), z.object({ id: z.string() })]).nullable().optional() })).optional(),
  consent_collection: z.object({ terms_of_service: z.string().nullable().optional() }).nullable().optional(),
});

export type ProviderCheckoutSession = z.output<typeof providerCheckoutSessionSchema>;

const idOf = (value: string | { id: string } | null | undefined): string | null =>
  value == null ? null : typeof value === 'string' ? value : value.id;

export const paymentIntentOf = (session: ProviderCheckoutSession): string | null => idOf(session.payment_intent);

export interface TestBuyerAddress {
  name: string;
  email: string;
  phone: string;
  line1: string;
  city: string;
  postalCode: string;
  country: string;
}

export const TEST_BUYER_ADDRESS: Omit<TestBuyerAddress, 'email'> = {
  ...PURCHASE_SMOKE_BUYER_ADDRESS,
  phone: '+48500100200',
};

export const confirmParams = (
  session: ProviderCheckoutSession,
  paymentMethodId: string,
  buyer: TestBuyerAddress,
): Record<string, string> => {
  if (session.amount_total === null) throw new Error(`checkout session ${session.id} carries no amount_total`);
  const shippingRate = idOf(session.shipping_options?.[0]?.shipping_rate);
  return {
    payment_method: paymentMethodId,
    expected_amount: String(session.amount_total),
    ...(session.shipping_address_collection == null ? {} : {
      'shipping[name]': buyer.name,
      'shipping[address][line1]': buyer.line1,
      'shipping[address][city]': buyer.city,
      'shipping[address][postal_code]': buyer.postalCode,
      'shipping[address][country]': buyer.country,
      'shipping[phone]': buyer.phone,
    }),
    ...(shippingRate === null ? {} : { shipping_rate: shippingRate }),
    ...(session.consent_collection?.terms_of_service === 'required' ? { 'consent[terms_of_service]': 'accepted' } : {}),
  };
};

export const retrieveCheckoutSession = async (
  request: Fetch,
  key: string,
  sessionId: string,
  version?: string,
): Promise<{ parsed: ProviderCheckoutSession; raw: unknown }> => {
  const raw = await providerCall(request, {
    key,
    method: 'GET',
    path: `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
    ...(version === undefined ? {} : { version }),
  });
  const parsed = providerCheckoutSessionSchema.parse(raw);
  if (parsed.id !== sessionId) throw new Error(`the provider did not return checkout session ${sessionId}`);
  return { parsed, raw };
};

const paymentMethodSchema = z.object({ id: z.string().min(1) });

/**
 * The hosted payment page refuses browser automation, so the run completes the
 * session the way the provider's own CLI trigger fixture does: a test card
 * payment method confirmed on the session's payment page.
 */
export const completeTestCheckout = async (
  request: Fetch,
  keys: { restricted: string; publishable: string },
  sessionId: string,
  buyer: TestBuyerAddress,
  expectedAmountCents: number,
): Promise<ProviderCheckoutSession> => {
  const { parsed: session } = await retrieveCheckoutSession(request, keys.restricted, sessionId);
  if (session.amount_total !== expectedAmountCents) {
    throw new Error(`checkout session ${sessionId} charges ${String(session.amount_total)}, the fixture prices add up to ${String(expectedAmountCents)}`);
  }
  const paymentMethod = paymentMethodSchema.parse(await providerCall(request, {
    key: keys.publishable,
    method: 'POST',
    path: '/v1/payment_methods',
    params: {
      type: 'card',
      'card[token]': TEST_CARD_TOKEN,
      'billing_details[name]': buyer.name,
      'billing_details[email]': buyer.email,
    },
  }));
  await providerCall(request, { key: keys.publishable, method: 'GET', path: `/v1/payment_pages/${encodeURIComponent(sessionId)}` });
  await providerCall(request, {
    key: keys.publishable,
    method: 'POST',
    path: `/v1/payment_pages/${encodeURIComponent(sessionId)}/confirm`,
    params: confirmParams(session, paymentMethod.id, buyer),
  });
  return session;
};

const providerRefundListSchema = z.object({
  data: z.array(z.object({
    id: z.string(),
    amount: z.number().int(),
    status: z.string().nullable(),
    payment_intent: z.string().nullable(),
    metadata: z.record(z.string()).nullable().optional(),
  })),
  has_more: z.boolean(),
});

export type ProviderRefund = z.output<typeof providerRefundListSchema>['data'][number];

export const listPaymentRefunds = async (request: Fetch, key: string, paymentIntentId: string): Promise<ProviderRefund[]> => {
  const list = providerRefundListSchema.parse(await providerCall(request, {
    key,
    method: 'GET',
    path: '/v1/refunds',
    params: { payment_intent: paymentIntentId, limit: '100' },
  }));
  if (list.has_more) throw new Error(`payment ${paymentIntentId} lists more than 100 refunds`);
  if (list.data.some((refund) => refund.payment_intent !== paymentIntentId)) throw new Error('provider refund list belongs to another payment');
  return list.data;
};

const createdTestRefundSchema = z.object({
  livemode: z.literal(false).optional(),
  amount: z.number().int().positive(),
  payment_intent: z.string(),
});

export const refundTestCheckout = async (
  request: Fetch,
  key: string,
  sessionId: string,
  expectedPaymentIntent: string,
  expectedTotalCents: number,
  partialAmountCents: number | null,
  idempotencyKey: string,
): Promise<number> => {
  const { parsed: session } = await retrieveCheckoutSession(request, key, sessionId);
  const intent = paymentIntentOf(session);
  if (session.payment_status !== 'paid' || session.amount_total !== expectedTotalCents
    || intent === null || !/^pi_[A-Za-z0-9]+$/.test(intent) || intent !== expectedPaymentIntent) {
    throw new Error(`checkout ${sessionId} is not the paid test session this run confirmed`);
  }
  if (partialAmountCents !== null && (partialAmountCents <= 0 || partialAmountCents >= expectedTotalCents)) {
    throw new Error('the partial refund must be positive and below the checkout total');
  }
  const amount = partialAmountCents ?? expectedTotalCents;
  const refund = createdTestRefundSchema.parse(await providerCall(request, {
    key,
    method: 'POST',
    path: '/v1/refunds',
    params: { payment_intent: intent, amount: String(amount) },
    idempotencyKey,
  }));
  if (refund.payment_intent !== intent || refund.amount !== amount) {
    throw new Error(`the provider did not return the requested refund of checkout ${sessionId}`);
  }
  return refund.amount;
};

const REPLAY_SECRET = 'whsec_purchase_e2e_replay';

export const webhookSignatureHeader = (payloadRaw: string, secret: string, timestamp: number): string => {
  const signature = createHmac('sha256', secret).update(`${String(timestamp)}.${payloadRaw}`).digest('hex');
  return `t=${String(timestamp)},v1=${signature}`;
};

export const generateForwardingSecret = (): string => `whsec_${randomBytes(32).toString('base64url')}`;

export const PAID_CHECKOUT_EVENT_TYPES: readonly string[] = ['checkout.session.completed', 'checkout.session.async_payment_succeeded'];

export const FORWARDED_EVENT_TYPES = [...PAID_CHECKOUT_EVENT_TYPES, 'charge.refunded'];

const providerEventSchema = z.object({
  id: z.string().regex(/^evt_/),
  type: z.string(),
  livemode: z.literal(false),
  pending_webhooks: z.number().int().optional(),
  data: z.object({
    object: z.object({
      id: z.string(),
      payment_intent: z.union([z.string(), z.object({ id: z.string() })]).nullable().optional(),
      payment_status: z.string().optional(),
    }).passthrough(),
  }),
}).passthrough();

export type ProviderEvent = z.output<typeof providerEventSchema>;

const providerEventListSchema = z.object({ data: z.array(z.unknown()), has_more: z.boolean() });

const MAX_EVENT_PAGES = 10;

export const listRecentEvents = async (
  request: Fetch,
  key: string,
  createdSinceSeconds: number,
): Promise<Array<{ event: ProviderEvent; raw: unknown }>> => {
  const params: Record<string, string> = { limit: '100', 'created[gte]': String(createdSinceSeconds) };
  FORWARDED_EVENT_TYPES.forEach((type, index) => { params[`types[${String(index)}]`] = type; });
  const events: Array<{ event: ProviderEvent; raw: unknown }> = [];
  for (let page = 0; page < MAX_EVENT_PAGES; page += 1) {
    const list = providerEventListSchema.parse(await providerCall(request, { key, method: 'GET', path: '/v1/events', params }));
    const listed = list.data.map((raw) => ({ event: providerEventSchema.parse(raw), raw }));
    events.push(...listed);
    const last = listed.at(-1);
    if (!list.has_more || last === undefined) return events;
    params.starting_after = last.event.id;
  }
  throw new Error(`the provider lists more than ${String(MAX_EVENT_PAGES)} pages of events since the run started`);
};

const webhookEndpointListSchema = z.object({
  data: z.array(z.object({ id: z.string(), url: z.string().url(), api_version: z.string().nullable(), livemode: z.literal(false) })),
  has_more: z.boolean(),
});

export const listWebhookEndpoints = async (
  request: Fetch,
  key: string,
): Promise<z.output<typeof webhookEndpointListSchema>['data']> => {
  const list = webhookEndpointListSchema.parse(await providerCall(request, { key, method: 'GET', path: '/v1/webhook_endpoints', params: { limit: '100' } }));
  if (list.has_more) throw new Error('the provider lists more than 100 webhook endpoints, so the fixture endpoint cannot be shown to be unique');
  return list.data;
};

export const eventPaymentIntent = (event: ProviderEvent): string | null => idOf(event.data.object.payment_intent);

export interface ReplayExpectation {
  tenantId: string;
  amountTotalCents: number;
  shippingCostCents: number | null;
  shippingCountry: string | null;
}

export const replayCheckoutSession = async (
  session: unknown,
  apiVersion: string,
  expectation: ReplayExpectation,
  now: () => number = Date.now,
): Promise<string[]> => {
  const noCredentials = { resolve: async () => err(internal('the replay never reads tenant credentials')) };
  const provider = createStripePaymentProvider({ resolver: noCredentials, workspaceResolver: { scope: 'workspace', ...noCredentials } });
  const sessionId = z.object({ id: z.string() }).parse(session).id;
  const timestamp = Math.floor(now() / 1000);
  const payloadRaw = JSON.stringify({
    id: `evt_replay_${sessionId}`,
    object: 'event',
    api_version: apiVersion,
    created: timestamp,
    livemode: false,
    type: 'checkout.session.completed',
    data: { object: session },
  });
  const verified = await provider.verifyWebhookEvent({
    tenantId: expectation.tenantId,
    mode: 'test',
    payloadRaw,
    signatureHeader: webhookSignatureHeader(payloadRaw, REPLAY_SECRET, timestamp),
    webhookSecret: REPLAY_SECRET,
  });
  if (!verified.ok) return [`${apiVersion}: the adapter refused the session: ${verified.error.message}`];
  const checkout = verified.value.checkoutSession;
  if (checkout == null) return [`${apiVersion}: the adapter read no checkout session`];
  const problems: string[] = [];
  if (checkout.metadata.tenantId !== expectation.tenantId) {
    problems.push(`${apiVersion}: tenant ${String(checkout.metadata.tenantId)} instead of ${expectation.tenantId}`);
  }
  if (checkout.amountTotalCents !== expectation.amountTotalCents) {
    problems.push(`${apiVersion}: amount ${String(checkout.amountTotalCents)} instead of ${String(expectation.amountTotalCents)}`);
  }
  if (expectation.shippingCostCents !== null && checkout.shippingCostCents !== expectation.shippingCostCents) {
    problems.push(`${apiVersion}: shipping cost ${String(checkout.shippingCostCents ?? null)} instead of ${String(expectation.shippingCostCents)}`);
  }
  if (expectation.shippingCountry !== null && checkout.shipping?.address.country !== expectation.shippingCountry) {
    problems.push(`${apiVersion}: delivery country ${String(checkout.shipping?.address.country ?? null)} instead of ${expectation.shippingCountry}`);
  }
  return problems;
};

const cleanupSessionSchema = providerCheckoutSessionSchema.extend({
  created: z.number().int().nonnegative(),
  metadata: z.record(z.string()).nullable(),
});

export const listPurchaseTestSessions = async (request: Fetch, key: string, createdSinceSeconds: number): Promise<Array<z.output<typeof cleanupSessionSchema>>> => {
  const sessions: Array<z.output<typeof cleanupSessionSchema>> = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const listed = z.object({ data: z.array(cleanupSessionSchema), has_more: z.boolean() }).parse(await providerCall(request, {
      key, method: 'GET', path: '/v1/checkout/sessions',
      params: { limit: '100', 'created[gte]': String(createdSinceSeconds), ...(cursor === null ? {} : { starting_after: cursor }) },
    }));
    sessions.push(...listed.data.filter(({ created }) => created >= createdSinceSeconds));
    if (!listed.has_more) return sessions;
    cursor = listed.data.at(-1)?.id ?? null;
    if (cursor === null) break;
  }
  throw new PurchaseProviderInventoryError('purchase cleanup history exceeds the bounded session scan; inspect the dedicated fixture sandbox');
};

export const listRecentRefundTotals = async (request: Fetch, key: string, createdSinceSeconds: number): Promise<Map<string, number>> => {
  const totals = new Map<string, number>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 20; page++) {
    const parsed = providerRefundListSchema.safeParse(await providerCall(request, {
      key, method: 'GET', path: '/v1/refunds',
      params: { limit: '100', 'created[gte]': String(createdSinceSeconds), ...(cursor === null ? {} : { starting_after: cursor }) },
    }));
    if (!parsed.success) throw new PurchaseProviderInventoryError('refund inventory is invalid; inspect the fixture sandbox before buying');
    const listed = parsed.data;
    for (const refund of listed.data) {
      if (seen.has(refund.id)) continue;
      seen.add(refund.id);
      if (refund.status === 'succeeded' && refund.payment_intent !== null) {
        totals.set(refund.payment_intent, (totals.get(refund.payment_intent) ?? 0) + refund.amount);
      }
    }
    if (!listed.has_more) return totals;
    cursor = listed.data.at(-1)?.id ?? null;
    if (cursor === null) break;
  }
  throw new PurchaseProviderInventoryError('refund inventory exceeds 2000 sandbox refunds; inspect the fixture sandbox before buying');
};

export const refundTestRemainder = async (
  request: Fetch, key: string, sessionId: string, expectedTotalCents: number,
  expectedPaymentIntent?: string,
): Promise<void> => {
  const { parsed: session } = await retrieveCheckoutSession(request, key, sessionId);
  if (session.payment_status !== 'paid') return;
  const intent = paymentIntentOf(session);
  if (intent === null || !/^pi_[A-Za-z0-9]+$/.test(intent) || session.amount_total !== expectedTotalCents
    || (expectedPaymentIntent !== undefined && intent !== expectedPaymentIntent)) throw new PurchaseProviderInventoryError('cleanup test payment does not match the fixed scenario; inspect the fixture sandbox');
  const refunds = await listPaymentRefunds(request, key, intent);
  if (refunds.some((refund) => refund.status !== 'succeeded' && refund.status !== 'failed' && refund.status !== 'canceled')) {
    throw new PurchaseProviderUnavailable('cleanup is waiting for a provider refund to settle');
  }
  const refunded = refunds.filter((refund) => refund.status === 'succeeded').reduce((total, refund) => total + refund.amount, 0);
  if (refunded === expectedTotalCents) return;
  if (refunded > expectedTotalCents) throw new PurchaseProviderInventoryError('cleanup refund total exceeds the test checkout total; inspect the fixture sandbox');
  const amount = expectedTotalCents - refunded;
  const created = createdTestRefundSchema.parse(await providerCall(request, {
    key, method: 'POST', path: '/v1/refunds',
    params: { payment_intent: intent, amount: String(amount) },
    idempotencyKey: `purchase-cleanup:${sessionId}:${String(refunded)}`,
  }));
  if (created.payment_intent !== intent || created.amount !== amount) throw new Error('cleanup refund does not match the test payment');
  const after = await listPaymentRefunds(request, key, intent);
  if (after.filter((refund) => refund.status === 'succeeded').reduce((total, refund) => total + refund.amount, 0) !== expectedTotalCents) {
    throw new PurchaseProviderUnavailable('cleanup is waiting for the provider refund to settle');
  }
};
