import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pg from 'pg';

import { createApiClient, type ApiClient } from '#core/client/index.js';
import { TENANT_HEADER } from '#core/contract/index.js';
import type { AppError, Result } from '#core/domain/index.js';

import { delay } from './server-harness.js';

const value = <T>(result: Result<T, AppError>, label: string): T => {
  if (!result.ok) throw new Error(`${label}: ${result.error.code}: ${result.error.message}`);
  return result.value;
};

const eventually = async <T>(read: () => Promise<T>, ready: (observed: T) => boolean, label: string): Promise<T> => {
  const deadline = Date.now() + 10_000;
  let observed = await read();
  while (!ready(observed) && Date.now() < deadline) {
    await delay(100);
    observed = await read();
  }
  assert(ready(observed), `${label}: ${JSON.stringify(observed)}`);
  return observed;
};

const readCheckoutSnapshot = async (db: pg.Client, tenantId: string, url: URL) => {
  assert.equal(url.origin, 'https://fake.checkout.local', 'checkout should use the fake payment provider');
  const sessionId = url.pathname.slice(1);
  const { rows: [snapshot], rowCount } = await db.query<{ id: string }>(
    'select id from checkout_snapshots where tenant_id = $1 and provider_session_id = $2',
    [tenantId, sessionId],
  );
  assert(rowCount === 1 && snapshot !== undefined, 'the fake checkout should have one persisted snapshot');
  return { sessionId, snapshotId: snapshot.id };
};

const checkStock = async (staff: ApiClient, productId: string, onHand: number, reserved: number) => {
  const { stock } = value(await staff.getProductStock(productId), 'read refund scenario stock');
  assert(stock !== null, 'refund scenario product should track stock');
  assert.deepEqual([stock.onHand, stock.reserved, stock.available], [onHand, reserved, onHand - reserved], 'unexpected stock after checkout or payment');
};

interface SoldOutRefundScenario {
  baseUrl: string;
  databaseUrl: string;
  tenant: { id: string; slug: string };
  staffToken: string;
  courseId: string;
  deliverSignedWebhook: (secret: string, event: string) => Promise<{ processed: boolean }>;
}

export const verifySoldOutRefund = async ({
  baseUrl, databaseUrl, tenant, staffToken, courseId, deliverSignedWebhook,
}: SoldOutRefundScenario): Promise<void> => {
  const staff = createApiClient({ baseUrl, headers: () => ({ [TENANT_HEADER]: tenant.slug, authorization: `Bearer ${staffToken}` }) });
  const buyer = createApiClient({ baseUrl, headers: () => ({ [TENANT_HEADER]: tenant.slug }) });
  const webhookSecret = 'whsec_poc_sold_out';
  const amountCents = 4900;
  const currency = 'PLN';
  value(await staff.setTenantSecret({ key: 'stripe.restrictedKey', value: 'rk_live_poc_sold_out' }), 'configure fake payment key');
  value(await staff.setTenantSecret({ key: 'stripe.webhookSecret', value: webhookSecret }), 'configure fake webhook secret');
  const { product } = value(await staff.createProduct({
    title: 'Limited course seat', priceCents: amountCents, currency, accessItems: [{ level: 'course', courseId }],
  }), 'create limited course');
  const { price } = value(await staff.createProductPrice({ productId: product.id, kind: 'one_time', amountCents, currency }), 'price limited course');
  value(await staff.publishProduct({ id: product.id }), 'publish limited course');
  value(await staff.enableProductStock({ productId: product.id, onHand: 1 }), 'track one course seat');

  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    const startCheckout = async (email: string) => {
      const { url } = value(await buyer.createCheckoutSession({
        productId: product.id, priceId: price.id, email, language: 'en', termsAccepted: true,
      }), `start checkout for ${email}`);
      return { email, ...await readCheckoutSnapshot(db, tenant.id, new URL(url)) };
    };
    const pay = async (checkout: Awaited<ReturnType<typeof startCheckout>>) => {
      const paymentIntentId = `pi_${randomUUID()}`;
      const result = await deliverSignedWebhook(webhookSecret, JSON.stringify({
        id: `evt_${randomUUID()}`,
        type: 'checkout.session.completed',
        livemode: true,
        data: { object: {
          id: checkout.sessionId,
          customer_details: { email: checkout.email },
          payment_status: 'paid',
          payment_intent: paymentIntentId,
          amount_total: amountCents,
          metadata: { tenantId: tenant.id, productId: product.id, priceId: price.id, checkoutSnapshotId: checkout.snapshotId, language: 'en' },
        } },
      }));
      assert(result.processed, `the signed payment for ${checkout.email} should be processed`);
      return paymentIntentId;
    };

    const late = await startCheckout('refund-late@together.dev');
    assert.equal(value(await buyer.publicCheckoutSessionStatus(late.sessionId), 'read pending buyer checkout').status, 'pending');
    await checkStock(staff, product.id, 1, 1);
    const reservationKey = [tenant.id, product.id, late.snapshotId];
    const { rows: [hold], rowCount } = await db.query<{ durationSeconds: number }>(
      `select extract(epoch from (expires_at - created_at))::double precision as "durationSeconds"
       from stock_reservations
       where tenant_id = $1 and product_id = $2 and checkout_snapshot_id = $3 and status = 'active'`,
      reservationKey,
    );
    assert(rowCount === 1 && hold !== undefined, 'the late buyer should have one active hold');
    assert.equal(hold.durationSeconds, 36 * 60, 'the late buyer hold should last 36 minutes from creation');
    const expired = await db.query(
      `update stock_reservations set expires_at = now() - interval '1 second'
       where tenant_id = $1 and product_id = $2 and checkout_snapshot_id = $3 and status = 'active'`,
      reservationKey,
    );
    assert.equal(expired.rowCount, 1, 'the late buyer should have one active hold to expire');
    await eventually(async () => value(await staff.getProductStock(product.id), 'read expired hold').stock,
      (stock) => stock?.available === 1 && stock.reserved === 0, 'the server should release the expired hold');

    const winner = await startCheckout('refund-winner@together.dev');
    await pay(winner);
    await checkStock(staff, product.id, 0, 0);
    assert.equal(value(await buyer.publicCheckoutSessionStatus(winner.sessionId), 'read winning buyer checkout').status, 'paid');
    const latePaymentIntent = await pay(late);

    const { orders } = value(await staff.listOrders({ search: late.email }), 'find the late order');
    const [cancelled] = orders;
    assert(orders.length === 1 && cancelled?.providerObjectIds['paymentIntent'] === latePaymentIntent, 'the late payment should produce one matching order');
    assert.equal(cancelled.cancelReason, 'out_of_stock', 'the late order should be cancelled out of stock');
    const readRefundJob = async () => value(await staff.getOrder(cancelled.id), 'read late order detail').refundJob;
    const queued = await readRefundJob();
    assert(queued !== null, 'the cancelled out-of-stock order should have an automatic refund job');
    const refunded = await eventually(readRefundJob, (job) => job?.status === 'succeeded', 'the automatic refund should succeed');
    assert(refunded !== null && refunded.amountCents === amountCents && refunded.currency === currency
      && refunded.providerRefundStatus === 'succeeded' && refunded.providerRefundId?.startsWith('re_fake_') === true,
    'the refund job should record a completed fake-provider refund for the full charge');

    const { members } = value(await staff.listMembers(), 'read stock checkout grants');
    const winnerMember = members.find((member) => member.email === winner.email);
    const lateMember = members.find((member) => member.id === cancelled.memberId);
    assert(winnerMember?.productIds.includes(product.id) === true, 'the buyer who got the last seat should have access');
    assert(lateMember?.email === late.email && !lateMember.productIds.includes(product.id), 'the cancelled buyer should not receive access');
    await checkStock(staff, product.id, 0, 0);
    assert.deepEqual(value(await buyer.publicCheckoutSessionStatus(late.sessionId), 'read cancelled buyer checkout'),
      { status: 'cancelled', charged: true }, 'the buyer should see a charged but cancelled checkout after the refund');
  } finally {
    await db.end();
  }
};
