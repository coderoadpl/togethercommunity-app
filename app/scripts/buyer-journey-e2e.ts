import assert from 'node:assert/strict';

import pg from 'pg';
import type { Page } from 'playwright-core';
import { z } from 'zod';

import { API_PATHS, TENANT_HEADER, stripeWebhookOutputSchema } from '#core/contract/index.js';
import { SMOKE_TENANT_COURSE_PRODUCT_ID as productId, SMOKE_TENANT_ID as tenantId } from '#core/domain/index.js';

import { en } from '../apps/web/src/i18n/en.js';
import { fillCheckoutEmail, formatPln, waitForText } from './checkout-e2e-helpers.js';
import { webhookSignatureHeader } from './purchase-e2e-provider.js';

const email = 'course-checkout@together.dev';
const couponId = 'coupon-acme-course';
const total = 7920;
const discount = 1980;

const fakeCheckout = 'https://fake.checkout.local/**';

export const openFakeCheckout = async (page: Page): Promise<string> => {
  await page.route(fakeCheckout, (route) => route.fulfill({ contentType: 'text/html', body: '<title>Fake checkout</title>' }), { times: 1 });
  await Promise.all([
    page.waitForURL(fakeCheckout),
    page.getByTestId('checkout-pay-cta').click(),
  ]);
  const id = new URL(page.url()).pathname.slice(1);
  assert.match(id, /^cs_fake_/u);
  return id;
};

const hostedSession = async (page: Page) => {
  const terms = page.getByTestId('terms-consent');
  if (await terms.isVisible()) await terms.click();
  await waitForText(page.getByTestId('checkout-summary-total'), formatPln(total), 'Expected the discounted total');
  const pay = page.getByRole('button', { name: en.checkout.goToPayment({ price: formatPln(total) }), exact: true });
  await pay.waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('checkout-pay-cta').count(), 1, 'Expected exactly one payment action');
  return openFakeCheckout(page);
};

// The local adapter generates cs_fake_<uuid>, which is not a provider return ID.
// Give only the pending captures a provider-shaped ID before delivering any paid event.
const providerReturnId = async (db: pg.Client, fakeId: string): Promise<string> => {
  const id = `cs_live_${fakeId.slice('cs_fake_'.length).replaceAll('-', '')}`;
  const updated = await db.query(`WITH captured AS (
      UPDATE checkout_snapshots SET provider_session_id = $3 WHERE tenant_id = $1 AND provider_session_id = $2
      RETURNING tenant_id
    ) UPDATE coupon_checkout_sessions SET provider_session_id = $3
      WHERE tenant_id IN (SELECT tenant_id FROM captured) AND provider_session_id = $2`, [tenantId, fakeId, id]);
  assert.equal(updated.rowCount, 1, 'Expected one pending coupon checkout');
  return id;
};

const deliver = async (db: pg.Client, connectUrl: string, secret: string, session: string, paid: boolean) => {
  const { rows } = await db.query(`SELECT s.id AS snapshot, c.id AS coupon, c.price_id, c.final_cents, c.discount_cents
    FROM checkout_snapshots s JOIN coupon_checkout_sessions c USING (tenant_id, provider_session_id)
    WHERE s.tenant_id = $1 AND s.provider_session_id = $2 AND c.member_email = $3 AND c.product_id = $4`,
  [tenantId, session, email, productId]);
  const [capture] = z.array(z.object({
    snapshot: z.string(), coupon: z.string(), price_id: z.string().nullable(),
    final_cents: z.literal(total), discount_cents: z.literal(discount),
  })).length(1).parse(rows);
  assert(capture, 'Expected a checkout snapshot and coupon for the hosted session');
  const payload = JSON.stringify({
    id: `evt_${session}`, livemode: true,
    type: paid ? 'checkout.session.completed' : 'checkout.session.async_payment_failed',
    data: { object: {
      id: session, customer_email: email, payment_status: paid ? 'paid' : 'unpaid',
      ...(paid ? { payment_intent: `pi_${session}` } : {}),
      currency: 'pln', amount_total: capture.final_cents, total_details: { amount_discount: capture.discount_cents },
      metadata: { tenantId, productId, language: 'en', checkoutSnapshotId: capture.snapshot,
        couponCheckoutSessionId: capture.coupon, ...(capture.price_id === null ? {} : { priceId: capture.price_id }) },
    } },
  });
  const response = await fetch(new URL(API_PATHS.stripeWebhook.replace(':tenantId', tenantId), connectUrl), {
    method: 'POST', redirect: 'error', body: payload,
    headers: { 'content-type': 'application/json', [TENANT_HEADER]: 'acme',
      'stripe-signature': webhookSignatureHeader(payload, secret, Math.floor(Date.now() / 1000)) },
  });
  assert.equal(response.status, 200, 'Fake payment event failed');
  return z.object({ ok: z.literal(true), data: stripeWebhookOutputSchema }).parse(await response.json()).data.processed;
};

const verifyOrder = async (db: pg.Client, session: string) => {
  const { rows } = await db.query(`SELECT o.provider_object_ids ->> 'checkoutSession' AS session,
      o.provider_object_ids ->> 'paymentIntent' AS charge, o.product_id, o.amount_cents, o.discount_cents, o.coupon_id, o.id
    FROM orders o JOIN members m ON m.tenant_id = o.tenant_id AND m.id = o.member_id
    WHERE o.tenant_id = $1 AND m.email = $2 AND o.status = 'paid'`, [tenantId, email]);
  const [order] = z.array(z.object({ session: z.literal(session), charge: z.literal(`pi_${session}`),
    product_id: z.literal(productId), amount_cents: z.literal(total),
    discount_cents: z.literal(discount), coupon_id: z.literal(couponId), id: z.string() })).length(1).parse(rows);
  assert(order, 'Expected exactly one paid order for the buyer');
  const receipt = await db.query(`SELECT payload ->> 'actionUrl' AS link FROM email_outbox
    WHERE tenant_id = $1 AND "to" = $2 AND kind = 'welcome-sign-in'
    AND payload #>> '{purchase,orderNumber}' = $3 AND payload #>> '{purchase,totalCents}' = $4 AND status <> 'failed'`,
  [tenantId, email, order.id, String(total)]);
  assert.equal(receipt.rowCount, 1, 'Expected one order confirmation in the outbox');
  const invoice = await db.query('SELECT id FROM auto_invoice_jobs WHERE tenant_id = $1 AND order_id = $2', [tenantId, order.id]);
  assert.equal(invoice.rowCount, 1, 'Expected one automatic invoice job');
  const redeemed = await db.query('SELECT id FROM coupon_redemptions WHERE tenant_id = $1 AND order_id = $2 AND coupon_id = $3', [tenantId, order.id, couponId]);
  assert.equal(redeemed.rowCount, 1, 'Expected one redeemed coupon');
  console.log('buyer-journey-e2e: one discounted order, redemption, receipt and invoice job after replay OK');
  return new URL(z.object({ link: z.string().url() }).parse(receipt.rows[0]).link);
};

export const runBuyerJourney = async (page: Page, input: {
  databaseUrl: string; connectUrl: string; storefront: string; checkout: string; secret: string;
}): Promise<URL> => {
  const db = new pg.Client({ connectionString: input.databaseUrl });
  await db.connect();
  try {
    await db.query(`INSERT INTO coupons (id, tenant_id, code, kind, value, scope, applies_to, created_at)
      VALUES ($1, $2, 'COURSE20', 'percent', 20, '{"kind":"all"}', 'one_time', $3)`, [couponId, tenantId, new Date().toISOString()]);
    let submissions = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === API_PATHS.checkoutSession) submissions++;
    });
    const product = await page.context().newPage();
    await product.goto(`${input.storefront}/p/acme-course`);
    const host = new URL(input.checkout).hostname;
    const [handoff] = await Promise.all([
      product.waitForRequest((request) => new URL(request.url()).hostname === host),
      product.getByRole('button', { name: 'Buy now' }).click(),
    ]);
    const target = new URL(handoff.url());
    assert.equal(target.origin, `https://${host}`);
    assert.equal(target.pathname, `/checkout/${productId}`);
    await product.close();
    // The shop redirects to HTTPS on the default port, but the local checkout listens on an ephemeral HTTP port.
    const checkout = new URL(`${target.pathname}${target.search}`, input.checkout);
    await page.goto(checkout.href);
    await fillCheckoutEmail(page, email);
    await page.getByTestId('checkout-coupon-reveal').click();
    await page.getByTestId('checkout-coupon-input').fill('COURSE20');
    const [validation] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === API_PATHS.couponCheckoutValidation),
      page.getByTestId('checkout-coupon-apply').click(),
    ]);
    assert.equal(validation.status(), 200, 'Could not apply the course coupon');
    const failed = await hostedSession(page);
    assert.equal(submissions, 1);
    assert(await deliver(db, input.connectUrl, input.secret, failed, false));
    const granted = await db.query(`SELECT g.id FROM product_grants g JOIN members m ON m.tenant_id = g.tenant_id AND m.id = g.member_id
      WHERE g.tenant_id = $1 AND m.email = $2 AND g.product_id = $3`, [tenantId, email, productId]);
    const charges = await db.query(`SELECT id FROM orders WHERE tenant_id = $1 AND provider_object_ids ->> 'checkoutSession' = $2 AND status = 'paid'`, [tenantId, failed]);
    assert.equal(charges.rowCount, 0, 'Failed checkout should not create a paid order');
    assert.equal(granted.rowCount, 0, 'Failed checkout should not grant access');
    console.log('buyer-journey-e2e: storefront to hosted checkout and failed payment OK');

    checkout.searchParams.set('status', 'cancelled');
    checkout.searchParams.set('code', 'COURSE20');
    await page.goto(checkout.href);
    await page.getByRole('button', { name: en.checkout.retry, exact: true }).click();
    await fillCheckoutEmail(page, email);
    const retry = await hostedSession(page);
    assert.notEqual(retry, failed);
    assert.equal(submissions, 2, 'Expected just one more submission on retry');
    const paid = await providerReturnId(db, retry);
    assert(await deliver(db, input.connectUrl, input.secret, paid, true));
    assert.equal(await deliver(db, input.connectUrl, input.secret, paid, true), false, 'Duplicate event was applied');
    const link = await verifyOrder(db, paid);
    await page.goto(`${input.checkout}${checkout.pathname}?status=success&session_id=${paid}`);
    await page.getByTestId('checkout-return-status').getByRole('heading', { name: en.checkout.successTitle }).waitFor({ state: 'visible' });
    console.log('buyer-journey-e2e: one Pay action on retry and confirmed success page OK');
    return link;
  } finally {
    await db.end();
  }
};
