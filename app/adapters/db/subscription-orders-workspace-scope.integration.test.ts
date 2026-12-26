import { afterAll, beforeAll, expect, it } from 'vitest';

import { memberSubscriptionSchema, ok, orderSchema, type Order } from '#core/domain/index.js';
import { fulfillStripeWebhook, type PaymentProvider } from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyNow, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';

import { createPaymentTransactionPort } from './payment-transaction.js';
import {
  createMemberSubscriptionRepository, createOrderRepository, createPaymentRefundRepository, createProcessedPaymentEventRepository, createProductGrantRepository,
} from './repositories.js';
import { members, productGrants, productPrices, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const own = legacyTenant.id;
const other = 'other-workspace';
const refundedSubscription = 'sub_refunded';
const payingSubscription = 'sub_paying';
const accessEnd = '2026-12-18T10:00:00.000Z';

let database: Awaited<ReturnType<typeof createTestDatabase>>;

const renewal = (tenantId: string, subscription: string, invoice: string, paidAt: string, status: Order['status'] = 'paid'): Order => orderSchema.parse({
  id: invoice, tenantId, memberId: 'buyer', productId: 'course', priceId: `monthly-${tenantId}`, kind: 'recurring', status, mode: 'live', amountCents: 2900,
  currency: 'PLN', provider: 'stripe', providerObjectIds: { invoice, subscription }, couponId: null, discountCents: 0, createdAt: paidAt, paidAt,
});

const ownRenewals = [
  renewal(own, refundedSubscription, 'own-october', '2026-10-15T10:00:00.000Z'),
  renewal(own, refundedSubscription, 'own-november', '2026-11-10T10:00:00.000Z'),
  renewal(own, payingSubscription, 'own-paying', '2026-11-09T10:00:00.000Z'),
];
const newerRefundedRenewalsOfOtherWorkspace = [
  renewal(other, refundedSubscription, 'other-refunded', '2026-11-14T10:00:00.000Z', 'refunded'),
  renewal(other, payingSubscription, 'other-paying', '2026-11-14T10:00:00.000Z', 'refunded'),
];

beforeAll(async () => {
  database = await createTestDatabase('together_subscription_order_scope', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  const { db } = database;
  const workspaces = [own, other];
  await db.insert(tenants).values(workspaces.map((id) => ({ id, slug: id, name: id, createdAt: legacyNow })));
  await db.insert(user).values(workspaces.map((id) => ({ id: `buyer-${id}`, email: `buyer@${id}.example.test`, name: 'Buyer' })));
  await db.insert(members).values(workspaces.map((tenantId) => ({ id: 'buyer', tenantId, userId: `buyer-${tenantId}`, email: `buyer@${tenantId}.example.test`, createdAt: legacyNow })));
  await db.insert(products).values(workspaces.map((tenantId) => ({
    id: 'course', tenantId, type: 'course' as const, slug: 'course', title: 'Course', description: '', priceCents: 2900, currency: 'PLN' as const, createdAt: legacyNow,
  })));
  await db.insert(productPrices).values(workspaces.map((tenantId) => ({
    id: `monthly-${tenantId}`, tenantId, productId: 'course', kind: 'recurring' as const, interval: 'month' as const, amountCents: 2900, currency: 'PLN' as const, createdAt: legacyNow,
  })));
  for (const order of [...ownRenewals, ...newerRefundedRenewalsOfOtherWorkspace]) await createOrderRepository(db).create(order.tenantId, order);
  for (const providerSubscriptionId of [refundedSubscription, payingSubscription]) {
    await createMemberSubscriptionRepository(db).create(own, memberSubscriptionSchema.parse({
      id: providerSubscriptionId, tenantId: own, memberId: 'buyer', productId: 'course', priceId: `monthly-${own}`, mode: 'live', provider: 'stripe', providerSubscriptionId,
      status: 'active', currentPeriodEnd: '2026-12-15T10:00:00.000Z', cancelAtPeriodEnd: false, couponId: null, couponDiscountCents: 0,
      couponRecurringDuration: null, createdAt: legacyNow, updatedAt: legacyNow,
    }));
  }
  await db.insert(productGrants).values({
    id: 'own-access', tenantId: own, memberId: 'buyer', productId: 'course', source: 'stripe', startsAt: '2026-10-15T10:00:00.000Z', expiresAt: accessEnd, createdAt: legacyNow,
  });
}, 60_000);
afterAll(async () => { await database?.close(); });

it('lists only the subscription orders of its own workspace, newest first', async () => {
  const listed = await createPaymentRefundRepository(database.db).listSubscriptionOrdersNewestFirst(own, refundedSubscription);

  expect(listed.map(({ tenantId, id }) => ({ tenantId, id }))).toEqual([{ tenantId: own, id: 'own-november' }, { tenantId: own, id: 'own-october' }]);
});

it('decides a full refund without the newer orders of another workspace that share the subscription references', async () => {
  const { db } = database;
  const cancellations: string[] = [];
  const cancelSubscription: PaymentProvider['cancelSubscription'] = async ({ providerSubscriptionId }) => {
    cancellations.push(providerSubscriptionId);
    return ok({ canceled: true, alreadySettled: false });
  };
  const subscriptions = createMemberSubscriptionRepository(db);
  const refunded = await fulfillStripeWebhook(legacyTenant, {
    id: 'evt_refund', type: 'charge.refunded', objectId: 'ch_own', mode: 'live', livemode: true, checkoutSession: null,
    adjustment: { invoiceId: 'own-november', chargeId: 'ch_own', paymentIntentId: null, refund: { full: true, amountRefundedCents: 2900, amountCents: 2900 } },
  }, {
    ...createLegacyCheckoutHarness().webhookDeps, subscriptions, payment: { cancelSubscription }, grants: createProductGrantRepository(db),
    paymentRefunds: createPaymentRefundRepository(db), paymentTransaction: createPaymentTransactionPort(db), processedPaymentEvents: createProcessedPaymentEventRepository(db),
  });

  expect(refunded).toEqual(ok({ processed: true }));
  expect.soft(cancellations).toEqual([refundedSubscription]);
  expect.soft(await subscriptions.findByProviderSubscriptionId(own, refundedSubscription)).toMatchObject({ status: 'canceled' });
  expect.soft(await createProductGrantRepository(db).findGrant(own, 'buyer', 'course', 'live')).toMatchObject({ expiresAt: accessEnd });
});
