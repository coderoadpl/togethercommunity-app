import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { err, internal, memberSubscriptionSchema, ok, orderSchema } from '#core/domain/index.js';
import { fulfillStripeWebhook, type PaymentProvider, type PaymentWebhookEvent } from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyNow, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';

import { createPaymentTransactionPort } from './payment-transaction.js';
import { createMemberSubscriptionRepository, createOrderRepository, createPaymentRefundRepository, createProcessedPaymentEventRepository } from './repositories.js';
import { members, processedPaymentEvents, productPrices, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
const tenantId = legacyTenant.id;

beforeAll(async () => {
  database = await createTestDatabase('together_stripe_adjustment', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  const { db } = database;
  await db.insert(tenants).values({ id: tenantId, slug: legacyTenant.slug, name: legacyTenant.name, createdAt: legacyNow });
  await db.insert(user).values({ id: 'buyer', email: 'buyer@example.test', name: 'Buyer' });
  await db.insert(members).values({ id: 'buyer', tenantId, userId: 'buyer', email: 'buyer@example.test', createdAt: legacyNow });
  await db.insert(products).values({ id: 'course', tenantId, type: 'course', slug: 'course', title: 'Course', description: '', priceCents: 2900, currency: 'PLN', createdAt: legacyNow });
  await db.insert(productPrices).values({ id: 'monthly', tenantId, productId: 'course', kind: 'recurring', interval: 'month', amountCents: 2900, currency: 'PLN', createdAt: legacyNow });
}, 60_000);
afterAll(async () => { await database?.close(); });

it.each(['success', 'retry'] as const)('cancels outside the payment transaction on %s and settles the event once', async (scenario) => {
  const { db } = database;
  const subscriptionId = `subscription-${scenario}`;
  const providerSubscriptionId = `sub_${scenario}`;
  const invoiceId = `in_${scenario}`;
  const subscriptions = createMemberSubscriptionRepository(db);
  const paymentRefunds = createPaymentRefundRepository(db);
  await subscriptions.create(tenantId, memberSubscriptionSchema.parse({
    id: subscriptionId, tenantId, memberId: 'buyer', productId: 'course', priceId: 'monthly', mode: 'live', provider: 'stripe',
    providerSubscriptionId, status: 'active', currentPeriodEnd: '2026-12-15T10:00:00.000Z', cancelAtPeriodEnd: false,
    couponId: null, couponDiscountCents: 0, couponRecurringDuration: null, createdAt: legacyNow, updatedAt: legacyNow,
  }));
  await createOrderRepository(db).create(tenantId, orderSchema.parse({
    id: `order-${scenario}`, tenantId, memberId: 'buyer', productId: 'course', priceId: 'monthly', kind: 'recurring', status: 'paid',
    mode: 'live', amountCents: 2900, currency: 'PLN', provider: 'stripe', providerObjectIds: { invoice: invoiceId, subscription: providerSubscriptionId },
    couponId: null, discountCents: 0, createdAt: legacyNow, paidAt: legacyNow,
  }));
  const event: PaymentWebhookEvent = {
    id: `evt_refund_${scenario}`, type: 'charge.refunded', objectId: `ch_${scenario}`, mode: 'live', livemode: true, checkoutSession: null,
    adjustment: { invoiceId, chargeId: `ch_${scenario}`, paymentIntentId: null, refund: { full: true, amountRefundedCents: 2900, amountCents: 2900 } },
  };
  const attempts: Parameters<PaymentProvider['cancelSubscription']>[0][] = [];
  const locksAtCancellation: unknown[] = [];
  const providerCancellations = new Set<string>();
  const localSubscription = () => subscriptions.findById(tenantId, subscriptionId);
  const localOrder = () => paymentRefunds.findOrderByProviderObjectIds(tenantId, { invoice: invoiceId }, 'live');
  const eventStatus = async () => (await db.select({ status: processedPaymentEvents.status }).from(processedPaymentEvents)
    .where(eq(processedPaymentEvents.id, event.id)))[0]?.status;
  const { webhookDeps } = createLegacyCheckoutHarness();
  const deliver = () => fulfillStripeWebhook(legacyTenant, event, {
    ...webhookDeps,
    paymentRefunds,
    subscriptions,
    paymentTransaction: createPaymentTransactionPort(db),
    processedPaymentEvents: createProcessedPaymentEventRepository(db),
    payment: {
      cancelSubscription: async (input) => {
        attempts.push(input);
        const state = await db.execute(sql`select exists (
          select 1 from pg_locks where database = (select oid from pg_database where datname = current_database())
          and locktype = 'advisory' and granted
        ) as "erasureLocked", exists (
          select 1 from pg_stat_activity where datname = current_database() and backend_type = 'client backend'
          and pid <> pg_backend_pid() and xact_start is not null
        ) as "transactionOpen"`);
        locksAtCancellation.push(state);
        expect(await eventStatus()).toBe('processing');
        const alreadySettled = providerCancellations.has(input.idempotencyKey);
        if (!alreadySettled) {
          providerCancellations.add(input.idempotencyKey);
          if (scenario === 'retry') return err(internal('Provider response was lost'));
        }
        return ok({ canceled: true, alreadySettled });
      },
    },
  });

  const first = await deliver();
  const unlocked = { rows: [{ erasureLocked: false, transactionOpen: false }] };
  expect(locksAtCancellation).toMatchObject([unlocked]);
  if (scenario === 'retry') {
    expect(first).toEqual(err(internal('Provider response was lost')));
    expect(await eventStatus()).toBeUndefined();
    expect(await localOrder()).toMatchObject({ status: 'paid' });
    expect(await localSubscription()).toMatchObject({ status: 'active' });
    expect(await deliver()).toEqual(ok({ processed: true }));
    expect(locksAtCancellation).toMatchObject([unlocked, unlocked]);
  } else {
    expect(first).toEqual(ok({ processed: true }));
  }
  expect(await deliver()).toEqual(ok({ processed: false }));
  expect(await eventStatus()).toBe('processed');
  expect(await localOrder()).toMatchObject({ status: 'refunded' });
  expect(await localSubscription()).toMatchObject({ status: 'canceled' });
  const idempotencyKey = `payment-adjustment-${event.id}-${subscriptionId}`;
  expect(attempts).toEqual(Array.from({ length: scenario === 'retry' ? 2 : 1 }, () => ({ tenantId, providerSubscriptionId, mode: 'live', idempotencyKey })));
  expect([...providerCancellations]).toEqual([idempotencyKey]);
});
