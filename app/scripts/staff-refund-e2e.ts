import { deepStrictEqual, equal, ok as assert } from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import pg from 'pg';
import { z } from 'zod';

import { createApiClient } from '#core/client/index.js';
import {
  API_PATHS,
  checkoutSessionOutputSchema,
  EXIT_CODE_BY_ERROR_CODE,
  looseEnvelopeSchema,
  myProductsOutputSchema,
  ordersListOutputSchema,
  staffRefundContracts,
  stripeTestSessionOutputSchema,
  stripeWebhookOutputSchema,
  TENANT_HEADER,
  tenantSecretDeleteOutputSchema,
  tenantSecretSetOutputSchema,
} from '#core/contract/index.js';

import { delay, type RunResult } from './server-harness.js';

interface RefundScenario {
  url: string;
  databaseUrl: string;
  tenant: { id: string; slug: string };
  productId: string;
  price: { id: string; amountCents: number };
  staff: { email: string; token: string; cli: Cli };
  buyer: Cli;
  anonymous: Cli;
  expectOk: <S extends z.ZodTypeAny>(result: RunResult, label: string, schema: S) => z.output<S>;
  expectError: (result: RunResult, label: string, exitCode: number, errorCode: string) => { details?: unknown };
}

type Cli = (args: string[]) => Promise<RunResult>;
type Mode = 'live' | 'test';

const partialCents = 1250;
const buyerEmail = 'staff-refund-buyer@together.dev';
const paymentSecretKeys = ['stripe.restrictedKey', 'stripe.webhookSecret', 'stripe.testRestrictedKey', 'stripe.testWebhookSecret', 'stripe.testLastEventAt'];
const webhookSecrets = { live: 'whsec_staff_refund_live_fixture', test: 'whsec_staff_refund_test_fixture' };
const decimal = (cents: number): string => (cents / 100).toFixed(2);

const expectResponse = async <S extends z.ZodTypeAny>(response: Response, label: string, schema: S): Promise<z.output<S>> => {
  const result = looseEnvelopeSchema.parse(await response.json());
  assert(response.ok && result.ok, `${label}: HTTP ${response.status}${result.ok ? '' : `: ${result.error.message}`}`);
  return schema.parse(result.data);
};

const exerciseStaffRefundScenario = async ({ url, tenant, productId, price, staff, buyer, anonymous, expectOk, expectError }: RefundScenario, db: pg.Client): Promise<void> => {
  const { id: priceId, amountCents: paidCents } = price;
  const headers = { authorization: `Bearer ${staff.token}`, [TENANT_HEADER]: tenant.slug, origin: url };
  const staffApi = createApiClient({ baseUrl: url, headers: () => headers, refuseRedirects: true });
  const setSecret = async (key: string, value: string): Promise<void> => {
    expectOk(await staff.cli(['tenant-secret', 'set', key, value]), `staff refund setup: ${key}`, tenantSecretSetOutputSchema);
  };
  await setSecret('stripe.restrictedKey', 'rk_live_staff_refund_fixture');
  await setSecret('stripe.webhookSecret', webhookSecrets.live);

  const deliver = async (mode: Mode, eventId: string, type: string, object: Record<string, unknown>): Promise<void> => {
    const payload = JSON.stringify({ id: `evt_${eventId}`, livemode: mode === 'live', type, data: { object } });
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', webhookSecrets[mode]).update(`${timestamp}.${payload}`).digest('hex');
    const path = API_PATHS.stripeWebhook.replace(':tenantId', encodeURIComponent(tenant.id));
    const result = await expectResponse(await fetch(`${url}${path}?mode=${mode}`, {
      method: 'POST', body: payload, headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` },
    }), `${mode} ${type}`, stripeWebhookOutputSchema);
    assert(result.processed, `${mode} ${type} should be processed`);
  };
  const completePurchase = async (mode: Mode, email: string, checkoutUrl: string) => {
    const session = new URL(checkoutUrl);
    const sessionId = session.pathname.slice(1);
    assert(session.hostname === 'fake.checkout.local' && sessionId.startsWith('cs_fake_'), `${mode} purchase should use the fake provider`);
    const paymentIntent = `pi_${sessionId}`;
    await deliver(mode, sessionId, 'checkout.session.completed', {
      id: sessionId, payment_intent: paymentIntent, payment_status: 'paid', amount_total: paidCents,
      customer_email: email, currency: 'pln', metadata: { tenantId: tenant.id, productId, ...(mode === 'test' ? { priceId } : {}), language: 'en' },
    });
    const { orders } = expectOk(await staff.cli(['orders', 'list', '--mode', mode, '--product', productId, '--search', email]), `${mode} refund order`, ordersListOutputSchema);
    const order = orders.find((candidate) => candidate.memberEmail === email);
    assert(order, `${mode} purchase must appear on the staff sales ledger`);
    equal(order.mode, mode, `${mode} purchase must have the requested mode`);
    equal(order.status, 'paid', `${mode} purchase must show as paid before a refund`);
    equal(order.amountCents, paidCents, `${mode} purchase must charge the paid price`);
    return { orderId: order.id, paymentIntent, mode };
  };
  const readOrder = async (orderId: string) => {
    const result = await staffApi.getOrder(orderId, AbortSignal.timeout(5000));
    assert(result.ok, `staff refund order detail: ${result.ok ? '' : result.error.message}`);
    return result.value;
  };
  const refund = (orderId: string, requestKey: string, remainderCents: number, amountCents?: number) => staff.cli([
    'order', 'refund', orderId, '--yes', '--request-key', requestKey, '--remainder', decimal(remainderCents),
    ...(amountCents === undefined ? [] : ['--amount', decimal(amountCents)]),
  ]);
  const issueRefund = async (orderId: string, requestKey: string, remainderCents: number, amountCents?: number): Promise<string> => {
    const { created, refund: submitted } = expectOk(await refund(orderId, requestKey, remainderCents, amountCents), requestKey, staffRefundContracts.orderRefundCreate.output);
    assert(created, `${requestKey}: expected a new staff refund`);
    equal(submitted.amountCents, amountCents ?? remainderCents, `${requestKey}: incorrect submitted refund amount`);
    equal(submitted.kind, amountCents === undefined ? 'remainder' : 'amount', `${requestKey}: incorrect refund kind`);
    const deadline = Date.now() + 10_000;
    let latest = submitted;
    do {
      const details = await readOrder(orderId);
      latest = details.staffRefunds.find((job) => job.id === submitted.id) ?? latest;
      if (latest.status === 'succeeded') return latest.id;
      if (latest.status === 'failed' || latest.status === 'blocked_permission') break;
      await delay(150);
    } while (Date.now() < deadline);
    throw new Error(`${requestKey}: fake payment provider did not settle the refund; last status ${latest.status}`);
  };
  const deliverChargeRefunded = ({ mode, paymentIntent }: { mode: Mode; paymentIntent: string }, refundedCents: number) =>
    deliver(mode, `${paymentIntent}_${refundedCents}`, 'charge.refunded', {
      id: `ch_${paymentIntent}`, payment_intent: paymentIntent,
      refunded: refundedCents === paidCents, amount: paidCents, amount_refunded: refundedCents,
    });
  const expectOrder = async (orderId: string, status: 'partially_refunded' | 'refunded', refundedCents: number, refundCount: number): Promise<void> => {
    const details = await readOrder(orderId);
    equal(details.order.status, status, `staff refund: order status should be ${status} after the provider webhook`);
    deepStrictEqual(details.refundTotals, {
      paidCents, refundedCents, remainingCents: paidCents - refundedCents, currency: 'PLN',
    }, `staff refund: incorrect order totals after ${status}`);
    equal(details.staffRefunds.length, refundCount, `staff refund: incorrect refund count after ${status}`);
  };
  const expectAccess = async (status: 'active' | 'expired'): Promise<void> => {
    const { products } = expectOk(await buyer(['my', 'products']), 'refund buyer products', myProductsOutputSchema);
    equal(products.find((product) => product.id === productId)?.grantStatus, status, `staff refund: buyer's course access should be ${status}`);
  };

  const liveCheckout = expectOk(await anonymous([
    'checkout', 'session', '--product', productId, '--email', buyerEmail, '--accept-terms', '--language', 'en',
  ]), 'live refund checkout', checkoutSessionOutputSchema);
  if (liveCheckout.url === undefined) throw new Error('Expected a hosted checkout URL');
  const live = await completePurchase('live', buyerEmail, liveCheckout.url);
  expectOk(await buyer(['login-magic', '--email', buyerEmail]), 'refund buyer sign-in', z.object({ token: z.string().min(1) }));
  await expectAccess('active');

  const partialId = await issueRefund(live.orderId, 'staff-refund-partial', paidCents, partialCents);
  await deliverChargeRefunded(live, partialCents);
  await expectAccess('active');
  const refusedStale = expectError(await refund(live.orderId, 'staff-refund-stale', paidCents), 'stale refund confirmation', EXIT_CODE_BY_ERROR_CODE.conflict, 'conflict');
  const { remainderCents } = z.object({ remainderCents: z.number().int().nonnegative() }).parse(refusedStale.details);
  equal(remainderCents, paidCents - partialCents, 'staff refund: stale confirmation must report the current refundable remainder');
  await expectOrder(live.orderId, 'partially_refunded', partialCents, 1);

  const fullId = await issueRefund(live.orderId, 'staff-refund-full', paidCents - partialCents);
  await deliverChargeRefunded(live, paidCents);
  await expectAccess('expired');
  expectError(await refund(live.orderId, 'staff-refund-again', paidCents - partialCents), 'second full refund', EXIT_CODE_BY_ERROR_CODE.conflict, 'conflict');
  await expectOrder(live.orderId, 'refunded', paidCents, 2);

  expectOk(await staff.cli(['tenant-secret', 'delete', 'stripe.restrictedKey']), 'remove live refund key before sandbox checkout', tenantSecretDeleteOutputSchema);
  await setSecret('stripe.testRestrictedKey', 'rk_test_staff_refund_fixture');
  await setSecret('stripe.testWebhookSecret', webhookSecrets.test);
  const browserSession = `better-auth.session_token=${staff.token}`;
  const browserHeaders = { [TENANT_HEADER]: tenant.slug, origin: url, 'content-type': 'application/json' };
  const testSession = await fetch(`${url}${API_PATHS.stripeTestSession}`, {
    method: 'POST', headers: { ...browserHeaders, cookie: browserSession }, body: JSON.stringify({ enabled: true }), redirect: 'error',
  });
  equal((await expectResponse(testSession, 'enable staff sandbox checkout', stripeTestSessionOutputSchema)).enabled, true);
  const sandboxCookie = testSession.headers.getSetCookie().find((cookie) => cookie.startsWith('together_stripe_test='))?.split(';')[0];
  assert(sandboxCookie, 'staff sandbox checkout should set its session cookie');
  const testCheckout = await expectResponse(await fetch(`${url}${API_PATHS.checkoutSession}`, {
    method: 'POST', headers: { ...browserHeaders, cookie: `${browserSession}; ${sandboxCookie}` },
    body: JSON.stringify({ productId, priceId, termsAccepted: true, language: 'en' }), redirect: 'error',
  }), 'test refund checkout', checkoutSessionOutputSchema);
  if (testCheckout.url === undefined) throw new Error('Expected a hosted checkout URL');
  const test = await completePurchase('test', staff.email, testCheckout.url);
  const testId = await issueRefund(test.orderId, 'staff-refund-sandbox', paidCents);
  await deliverChargeRefunded(test, paidCents);
  await expectOrder(test.orderId, 'refunded', paidCents, 1);

  const { rows } = await db.query<{ id: string; recipient: string }>(
    `select id, "to" as recipient from email_outbox where tenant_id = $1 and id = any($2::text[]) order by id`,
    [tenant.id, [partialId, fullId, testId].map((id) => `order-refund-issued:${id}`)],
  );
  deepStrictEqual(rows, [partialId, fullId].sort().map((id) => ({ id: `order-refund-issued:${id}`, recipient: buyerEmail })),
    'staff refund: buyer outbox must contain both live refund notices and no test-mode refund notice');
};

export const runStaffRefundScenario = async (scenario: RefundScenario): Promise<void> => {
  const db = new pg.Client({ connectionString: scenario.databaseUrl });
  await db.connect();
  try {
    const secretScope = [scenario.tenant.id, paymentSecretKeys];
    const { rowCount } = await db.query('select 1 from tenant_secrets where tenant_id = $1 and key = any($2::text[])', secretScope);
    equal(rowCount, 0, 'staff refund scenario requires a tenant without existing payment secrets');
    try {
      await exerciseStaffRefundScenario(scenario, db);
    } finally {
      await db.query('delete from tenant_secrets where tenant_id = $1 and key = any($2::text[])', secretScope);
    }
  } finally {
    await db.end();
  }
};
