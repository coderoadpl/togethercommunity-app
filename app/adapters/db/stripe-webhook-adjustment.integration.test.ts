import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { err, internal, memberSubscriptionSchema, ok, orderSchema } from '#core/domain/index.js';
import { fulfillStripeWebhook, type PaymentProvider, type PaymentWebhookEvent } from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyNow, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';

import { createPaymentTransactionPort } from './payment-transaction.js';
import { createMemberSubscriptionRepository, createOrderRepository, createPaymentRefundRepository, createProcessedPaymentEventRepository } from './repositories.js';
import { members, processedPaymentEvents, productGrants, productPrices, products, tenants, user } from './schema.js';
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

it.each(['success', 'provider retry', 'lease expiry', 'lease expiry while waiting for the row', 'claim takeover'] as const)('cancels outside the payment transaction on %s and settles the event once', async (scenario) => {
  const { db } = database;
  const fixture = scenario.replaceAll(' ', '-');
  const subscriptionId = `subscription-${fixture}`;
  const providerSubscriptionId = `sub_${fixture}`;
  const invoiceId = `in_${fixture}`;
  const subscriptions = createMemberSubscriptionRepository(db);
  const paymentRefunds = createPaymentRefundRepository(db);
  await subscriptions.create(tenantId, memberSubscriptionSchema.parse({
    id: subscriptionId, tenantId, memberId: 'buyer', productId: 'course', priceId: 'monthly', mode: 'live', provider: 'stripe',
    providerSubscriptionId, status: 'active', currentPeriodEnd: '2026-12-15T10:00:00.000Z', cancelAtPeriodEnd: false,
    couponId: null, couponDiscountCents: 0, couponRecurringDuration: null, createdAt: legacyNow, updatedAt: legacyNow,
  }));
  await createOrderRepository(db).create(tenantId, orderSchema.parse({
    id: `order-${fixture}`, tenantId, memberId: 'buyer', productId: 'course', priceId: 'monthly', kind: 'recurring', status: 'paid',
    mode: 'live', amountCents: 2900, currency: 'PLN', provider: 'stripe', providerObjectIds: { invoice: invoiceId, subscription: providerSubscriptionId },
    couponId: null, discountCents: 0, createdAt: legacyNow, paidAt: legacyNow,
  }));
  const event: PaymentWebhookEvent = {
    id: `evt_refund_${fixture}`, type: 'charge.refunded', objectId: `ch_${fixture}`, mode: 'live', livemode: true, checkoutSession: null,
    adjustment: { invoiceId, chargeId: `ch_${fixture}`, paymentIntentId: null, refund: { full: true, amountRefundedCents: 2900, amountCents: 2900 } },
  };
  const attempts: Parameters<PaymentProvider['cancelSubscription']>[0][] = [];
  const locksAtCancellation: unknown[] = [];
  const providerCancellations = new Set<string>();
  const localSubscription = () => subscriptions.findById(tenantId, subscriptionId);
  const localOrder = () => paymentRefunds.findOrderByProviderObjectIds(tenantId, { invoice: invoiceId }, 'live');
  const eventStatus = async () => (await db.select({ status: processedPaymentEvents.status }).from(processedPaymentEvents)
    .where(eq(processedPaymentEvents.id, event.id)))[0]?.status;
  const { webhookDeps, setNow } = createLegacyCheckoutHarness();
  const eventClaims = createProcessedPaymentEventRepository(db);
  const expiredAt = new Date(Date.parse(legacyNow) + 5 * 60_000 + 1).toISOString();
  const blocker = scenario === 'lease expiry while waiting for the row' ? new pg.Client({ connectionString: database.url }) : null;
  if (blocker !== null) await blocker.connect();
  let notifyRowLocked: (pid: number) => void = () => undefined;
  const rowLocked = new Promise<number>((resolve) => { notifyRowLocked = resolve; });
  const deliver = () => fulfillStripeWebhook(legacyTenant, event, {
    ...webhookDeps,
    paymentRefunds,
    subscriptions,
    paymentTransaction: createPaymentTransactionPort(db),
    processedPaymentEvents: eventClaims,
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
          if (scenario === 'provider retry') return err(internal('Provider response was lost'));
          if (blocker !== null) {
            await blocker.query('begin');
            await blocker.query('select id from processed_events where tenant_id = $1 and id = $2 for update', [tenantId, event.id]);
            const pid = (await blocker.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid;
            if (pid === undefined) throw new Error('Missing blocker connection');
            notifyRowLocked(pid);
          }
          if (scenario === 'lease expiry' || scenario === 'claim takeover') {
            setNow(expiredAt);
            if (scenario === 'claim takeover') {
              expect(await eventClaims.claim(tenantId, {
                id: event.id, type: event.type, tenantId, objectId: `ch_${fixture}`, processedAt: legacyNow,
              }, { workerId: 'replacement-worker', now: expiredAt, leaseExpiresAt: expiredAt })).toBe('claimed');
            }
          }
        }
        return ok({ canceled: true, alreadySettled });
      },
    },
  });

  const delivery = deliver();
  try {
    if (blocker !== null) {
      const blockerPid = await Promise.race([rowLocked, delivery.then(() => null)]);
      if (blockerPid === null) throw new Error('Delivery settled before the row was locked');
      await vi.waitFor(async () => {
        expect(await db.execute(sql`select exists (
          select 1 from pg_stat_activity where datname = current_database()
          and wait_event_type = 'Lock' and query like '%processed_events%' and ${blockerPid} = any(pg_blocking_pids(pid))
        ) as waiting`)).toMatchObject({ rows: [{ waiting: true }] });
      }, { timeout: 4_000, interval: 20 });
      setNow(expiredAt);
      await blocker.query('commit');
    }
  } finally {
    await blocker?.end();
  }
  const first = await delivery;
  const unlocked = { rows: [{ erasureLocked: false, transactionOpen: false }] };
  expect(locksAtCancellation).toMatchObject([unlocked]);
  if (scenario !== 'success') {
    if (scenario === 'provider retry') expect(first).toEqual(err(internal('Provider response was lost')));
    else expect(first).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(await eventStatus()).toBe(scenario === 'claim takeover' ? 'processing' : undefined);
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
  expect(attempts).toEqual(Array.from({ length: scenario === 'success' ? 1 : 2 }, () => ({ tenantId, providerSubscriptionId, mode: 'live', idempotencyKey })));
  expect([...providerCancellations]).toEqual([idempotencyKey]);
});

it.each([false, true])('settles a failed non-renewal transaction without extending access (independent unpaid invoice: %s)', async (independent) => {
  const { db } = database;
  const subscriptions = createMemberSubscriptionRepository(db);
  const paymentRefunds = createPaymentRefundRepository(db);
  const subscriptionId = `subscription-proration-${independent}`;
  const providerSubscriptionId = `sub_proration_${independent}`;
  const subscription = memberSubscriptionSchema.parse({
    id: subscriptionId, tenantId, memberId: 'buyer', productId: 'course', priceId: 'monthly', mode: 'live', provider: 'stripe',
    providerSubscriptionId, status: 'active', currentPeriodEnd: '2026-12-15T10:00:00.000Z', cancelAtPeriodEnd: false,
    couponId: null, couponDiscountCents: 0, couponRecurringDuration: null, createdAt: legacyNow, updatedAt: legacyNow,
  });
  await subscriptions.create(tenantId, subscription);
  const h = createLegacyCheckoutHarness();
  const deps = { ...h.webhookDeps, ids: { nextId: () => crypto.randomUUID() }, subscriptions, paymentRefunds, paymentTransaction: createPaymentTransactionPort(db),
    processedPaymentEvents: createProcessedPaymentEventRepository(db) };
  const invoiceId = `in_proration_${independent}`;
  const event: PaymentWebhookEvent = {
    id: `evt_proration_failed_${independent}`, type: 'invoice.payment_failed', objectId: invoiceId, mode: 'live', livemode: true,
    checkoutSession: null, invoice: { subscriptionId: providerSubscriptionId, periodEnd: null, amountCents: 500, currency: 'PLN', paymentIntentId: 'pi_failed' },
  };
  expect(await fulfillStripeWebhook(legacyTenant, event, deps)).toEqual(ok({ processed: true }));
  const failed = await paymentRefunds.findOrderByProviderObjectIds(tenantId, { invoice: invoiceId }, 'live');
  expect(failed).toMatchObject({ status: 'failed' });
  if (independent) expect(await fulfillStripeWebhook(legacyTenant, { ...event, id: 'evt_independent_proration_failure', objectId: 'in_independent_proration' }, deps))
    .toEqual(ok({ processed: true }));
  const grants = await db.select().from(productGrants);
  const paidAt = '2026-11-16T10:00:00.000Z';
  h.setNow(paidAt);
  const paid: PaymentWebhookEvent = { ...event, id: `evt_proration_paid_${independent}`, type: 'invoice.paid',
    invoice: { ...event.invoice, subscriptionId: providerSubscriptionId, amountCents: 500, currency: 'PLN', periodEnd: null,
      renewsSubscription: false, paymentIntentId: 'pi_paid', chargeId: 'ch_paid' } };
  expect(await fulfillStripeWebhook(legacyTenant, paid, deps)).toEqual(ok({ processed: true }));
  expect(await subscriptions.findById(tenantId, subscriptionId)).toMatchObject({
    status: independent ? 'past_due' : 'active', currentPeriodEnd: subscription.currentPeriodEnd,
  });
  expect(await paymentRefunds.findOrderByProviderObjectIds(tenantId, { invoice: invoiceId }, 'live')).toMatchObject({
    id: failed?.id, status: 'paid', paidAt, providerObjectIds: { invoice: invoiceId, paymentIntent: 'pi_paid', charge: 'ch_paid' },
  });
  expect(await fulfillStripeWebhook(legacyTenant, paid, deps)).toEqual(ok({ processed: false }));
  expect(await db.select().from(productGrants)).toEqual(grants);
});

it('settles only a failed order in its tenant with successful payment references and an immutable settlement time', async () => {
  const paymentRefunds = createPaymentRefundRepository(database.db);
  const repository = createOrderRepository(database.db);
  await repository.create(tenantId, orderSchema.parse({
    id: 'order-failed-proration', tenantId, memberId: 'buyer', productId: 'course', priceId: 'monthly', kind: 'recurring', status: 'failed',
    mode: 'live', amountCents: 500, currency: 'PLN', provider: 'stripe', invoiceRequested: true,
    providerObjectIds: { invoice: 'in_failed_proration', subscription: 'sub_proration', paymentIntent: 'pi_failed', charge: 'ch_failed' },
    couponId: null, discountCents: 0, createdAt: legacyNow, paidAt: null,
  }));
  const paidAt = '2026-12-15T12:00:00.000Z';
  expect(await paymentRefunds.markOrderPaid('another-tenant', 'order-failed-proration', { paymentIntent: 'pi_foreign' }, paidAt)).toBeNull();
  expect(await paymentRefunds.markOrderPaid(tenantId, 'order-failed-proration', { paymentIntent: 'pi_paid', charge: 'ch_paid' }, paidAt))
    .toMatchObject({ status: 'paid', paidAt, amountCents: 500, invoiceRequested: true,
      providerObjectIds: { invoice: 'in_failed_proration', subscription: 'sub_proration', paymentIntent: 'pi_paid', charge: 'ch_paid' } });
  expect(await paymentRefunds.markOrderPaid(tenantId, 'order-failed-proration', { charge: 'ch_replay' }, '2026-12-16T12:00:00.000Z')).toBeNull();
  expect(await paymentRefunds.findOrderByProviderObjectIds(tenantId, { invoice: 'in_failed_proration' }, 'live'))
    .toMatchObject({ paidAt, providerObjectIds: { charge: 'ch_paid' } });
});

it.each([{ paymentIntent: 'pi_success' }, { charge: 'ch_success' }, {}])('drops failed-attempt references absent from the paid invoice: %j', async (references) => {
  const paymentRefunds = createPaymentRefundRepository(database.db);
  const id = crypto.randomUUID();
  await createOrderRepository(database.db).create(tenantId, orderSchema.parse({
    id, tenantId, memberId: 'buyer', productId: 'course', priceId: 'monthly', kind: 'recurring', status: 'failed', mode: 'live',
    amountCents: 500, currency: 'PLN', provider: 'stripe', providerObjectIds: { invoice: id, subscription: 'sub_attempts',
      paymentIntent: 'pi_unsuccessful', charge: 'ch_unsuccessful' }, couponId: null, discountCents: 0, createdAt: legacyNow,
  }));
  const paid = await paymentRefunds.markOrderPaid(tenantId, id, references, legacyNow);
  expect(paid?.providerObjectIds).toEqual({ invoice: id, subscription: 'sub_attempts', ...references });
});

it('finds independent failed subscription invoices only within the tenant, mode and provider', async () => {
  const paymentRefunds = createPaymentRefundRepository(database.db);
  const repository = createOrderRepository(database.db);
  const foreignTenant = 'tenant-other-invoices';
  await database.db.insert(tenants).values({ id: foreignTenant, slug: 'other-invoices', name: 'Other', createdAt: legacyNow });
  await database.db.insert(members).values({ id: 'buyer-other', tenantId: foreignTenant, userId: 'buyer', email: 'buyer@example.test', createdAt: legacyNow });
  await database.db.insert(products).values({ id: 'course-other', tenantId: foreignTenant, type: 'course', slug: 'course', title: 'Course', description: '', priceCents: 500, currency: 'PLN', createdAt: legacyNow });
  const fixtures = [
    { id: 'same-invoice' }, { id: 'other-mode', mode: 'test' }, { id: 'other-provider', provider: 'simulated' },
    { id: 'other-subscription', providerObjectIds: { invoice: 'in_other', subscription: 'sub_elsewhere' } },
    { id: 'already-paid', status: 'paid' },
    { id: 'other-tenant', tenantId: foreignTenant, memberId: 'buyer-other', productId: 'course-other' },
  ];
  for (const fixture of fixtures) await repository.create(fixture.tenantId ?? tenantId, orderSchema.parse({
    tenantId, memberId: 'buyer', productId: 'course', priceId: null, kind: 'recurring', status: 'failed', mode: 'live', amountCents: 500,
    currency: 'PLN', provider: 'stripe', providerObjectIds: { invoice: fixture.id === 'same-invoice' ? 'in_settled' : 'in_other', subscription: 'sub_query' },
    couponId: null, discountCents: 0, createdAt: legacyNow, ...fixture,
  }));
  expect(await paymentRefunds.hasOtherFailedSubscriptionInvoice(tenantId, 'sub_query', 'live', 'in_settled')).toBe(false);
  await repository.create(tenantId, orderSchema.parse({
    id: 'independent-unpaid', tenantId, memberId: 'buyer', productId: 'course', priceId: null, kind: 'recurring', status: 'failed', mode: 'live',
    amountCents: 500, currency: 'PLN', provider: 'stripe', providerObjectIds: { invoice: 'in_independent', subscription: 'sub_query' },
    couponId: null, discountCents: 0, createdAt: legacyNow,
  }));
  expect(await paymentRefunds.hasOtherFailedSubscriptionInvoice(tenantId, 'sub_query', 'live', 'in_settled')).toBe(true);
  await paymentRefunds.markOrderPaid(tenantId, 'independent-unpaid', {}, legacyNow);
  expect(await paymentRefunds.hasOtherFailedSubscriptionInvoice(tenantId, 'sub_query', 'live', 'in_settled')).toBe(false);
});

it('adds only missing payment references to a paid order and keeps the stored ones', async () => {
  const { db } = database;
  const paymentRefunds = createPaymentRefundRepository(db);
  await createOrderRepository(db).create(tenantId, orderSchema.parse({
    id: 'order-first-invoice', tenantId, memberId: 'buyer', productId: 'course', priceId: 'monthly', kind: 'recurring', status: 'paid',
    mode: 'live', amountCents: 2900, currency: 'PLN', provider: 'stripe',
    providerObjectIds: { checkoutSession: 'cs_first', invoice: 'in_first', subscription: 'sub_first', paymentIntent: 'pi_checkout' },
    couponId: null, discountCents: 0, createdAt: legacyNow, paidAt: legacyNow,
  }));
  const stored = async () => (await paymentRefunds.findOrderByProviderObjectIds(tenantId, { invoice: 'in_first' }, 'live'))?.providerObjectIds;

  await paymentRefunds.attachPaymentReferences(tenantId, 'order-first-invoice', { paymentIntent: 'pi_other', charge: 'ch_first' });
  await paymentRefunds.attachPaymentReferences(tenantId, 'order-first-invoice', { charge: 'ch_retry' });
  await paymentRefunds.attachPaymentReferences(tenantId, 'order-first-invoice', {});

  expect(await stored()).toEqual({
    checkoutSession: 'cs_first', invoice: 'in_first', subscription: 'sub_first', paymentIntent: 'pi_checkout', charge: 'ch_first',
  });
  expect((await paymentRefunds.findOrderByProviderObjectIds(tenantId, { charge: 'ch_first' }, 'live'))?.id).toBe('order-first-invoice');
  await paymentRefunds.attachPaymentReferences('another-tenant', 'order-first-invoice', { charge: 'ch_foreign' });
  expect((await stored())?.['charge']).toBe('ch_first');
});
