import { afterAll, beforeAll, expect, it } from 'vitest';

import { memberSubscriptionSchema, orderSchema } from '#core/domain/index.js';
import { fulfillStripeWebhook } from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';

import { createMemberSubscriptionRepository, createOrderRepository, createPaymentRefundRepository, createProductPriceRepository } from './repositories.js';
import { members, productPrices, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const workspace = legacyTenant.id;
const foreignWorkspace = 'other';
const subscriptionId = 'sub-renewal';
const priceId = 'price-monthly';
const createdAt = '2026-11-01T10:00:00.000Z';
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_invoice_request_renewal', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  const workspaces = [workspace, foreignWorkspace];
  await database.db.insert(tenants).values([
    { id: workspace, slug: legacyTenant.slug, name: legacyTenant.name, createdAt },
    { id: foreignWorkspace, slug: 'studio', name: 'Studio', createdAt },
  ]);
  await database.db.insert(user).values({ id: 'buyer', email: 'buyer@example.com', name: 'Buyer' });
  await database.db.insert(members).values(workspaces.map((tenantId) => ({
    id: `${tenantId}-member`, tenantId, userId: 'buyer', email: 'buyer@example.com', createdAt,
  })));
  await database.db.insert(products).values(workspaces.map((tenantId) => ({
    id: `${tenantId}-product`, tenantId, slug: 'monthly-course', type: 'course' as const, title: 'Course',
    description: '', priceCents: 100, currency: 'PLN', published: true, createdAt,
  })));
  await database.db.insert(productPrices).values({
    id: priceId, tenantId: workspace, productId: `${workspace}-product`, kind: 'recurring', interval: 'month',
    amountCents: 100, currency: 'PLN', createdAt,
  });
});
afterAll(async () => { await database?.close(); });

it('inherits the invoice choice on a failed renewal from the latest order in the same workspace, subscription and mode', async () => {
  const orders = createOrderRepository(database.db);
  const paymentRefunds = createPaymentRefundRepository(database.db);
  const subscriptions = createMemberSubscriptionRepository(database.db);
  await subscriptions.create(workspace, memberSubscriptionSchema.parse({
    id: 'subscription', tenantId: workspace, memberId: `${workspace}-member`, productId: `${workspace}-product`, priceId,
    mode: 'live', provider: 'stripe', providerSubscriptionId: subscriptionId, status: 'active',
    currentPeriodEnd: '2026-12-01T10:00:00.000Z', cancelAtPeriodEnd: false,
    couponId: null, couponDiscountCents: 0, couponRecurringDuration: null, createdAt, updatedAt: createdAt,
  }));
  for (const [id, tenantId, subscription, mode, invoiceRequested, orderedAt] of [
    ['older-live', workspace, subscriptionId, 'live', true, '2026-11-01T10:00:00.000Z'],
    ['latest-live', workspace, subscriptionId, 'live', false, '2026-11-02T10:00:00.000Z'],
    ['newer-test', workspace, subscriptionId, 'test', true, '2026-11-03T10:00:00.000Z'],
    ['another-subscription', workspace, 'sub-other', 'live', true, '2026-11-04T10:00:00.000Z'],
    ['another-workspace', foreignWorkspace, subscriptionId, 'live', true, '2026-11-05T10:00:00.000Z'],
  ] as const) {
    await orders.create(tenantId, orderSchema.parse({
      id, tenantId, memberId: `${tenantId}-member`, productId: `${tenantId}-product`, priceId: null,
      kind: 'recurring', status: 'paid', mode, amountCents: 100, currency: 'PLN', provider: 'stripe',
      providerObjectIds: { subscription }, couponId: null, discountCents: 0, createdAt: orderedAt, invoiceRequested,
    }));
  }
  const { webhookDeps } = createLegacyCheckoutHarness();
  const run = webhookDeps.paymentTransaction.run;
  const invoice = 'in-renewal';

  expect(await fulfillStripeWebhook(legacyTenant, {
    id: 'evt-failed-renewal', type: 'invoice.payment_failed', mode: 'live', livemode: true, objectId: invoice, checkoutSession: null,
    invoice: { subscriptionId, chargeId: null, paymentIntentId: null, amountCents: 100, currency: 'PLN', periodEnd: null },
  }, {
    ...webhookDeps,
    orders,
    paymentRefunds,
    subscriptions,
    prices: createProductPriceRepository(database.db),
    paymentTransaction: { run: (operation) => run((transaction) => operation({ ...transaction, orders, paymentRefunds, subscriptions })) },
  })).toEqual({ ok: true, value: { processed: true } });

  expect(await paymentRefunds.findOrderByProviderObjectIds(workspace, { invoice }, 'live'))
    .toMatchObject({ status: 'failed', invoiceRequested: false });
});
