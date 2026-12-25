import { and, eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { err, internal, memberSubscriptionSchema, ok, orderSchema, type Identity } from '#core/domain/index.js';
import {
  createOrRenewGrant, fulfillStripeWebhook, m2mAdoptStripeSubscription, previewStaffRefund, type PaymentProvider, type PaymentTransactionPort, type PaymentWebhookEvent, type ProductGrantRepository, type StripeWebhookDeps,
} from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyNow, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';
import { workspaceOnlyPaymentSource } from '#core/server/testing/payment-source-fake.js';

import type { Db } from './client.js';
import { createCouponRedemptionRepository } from './coupon-repositories.js';
import { createConsumerSalesRepository } from './consumer-sales.js';
import { createLockWaitWatch } from './lock-wait-test-helpers.js';
import { createMemberEventRepository } from './member-events.js';
import { createPaymentTransactionPort } from './payment-transaction.js';
import {
  createMemberSubscriptionRepository,
  createOrderRepository,
  createPaymentRefundRepository,
  createProcessedPaymentEventRepository,
  createProductGrantRepository,
} from './repositories.js';
import { coupons, emailOutbox, members, memberSubscriptions, orders, processedPaymentEvents, productGrants, productPrices, products, tenants, user } from './schema.js';
import { createStripeWebhookOwnershipReader } from './stripe-webhook-ownership.js';
import { createSubscriptionAdoptionTransaction } from './subscription-adoption.js';
import { createTestDatabase } from './test-database-name.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
const tenantId = legacyTenant.id;
const { commitWhileBlocking } = createLockWaitWatch(beforeEach);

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

const settlement = { amountCents: 500, currency: 'PLN', couponId: null, discountCents: 0, billing: null, invoiceRequested: true } as const;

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
  expect(await paymentRefunds.markOrderPaid('another-tenant', 'order-failed-proration', { paymentIntent: 'pi_foreign' }, paidAt, settlement)).toBeNull();
  expect(await paymentRefunds.markOrderPaid(tenantId, 'order-failed-proration', { paymentIntent: 'pi_paid', charge: 'ch_paid' }, paidAt, settlement))
    .toMatchObject({ status: 'paid', paidAt, createdAt: legacyNow, amountCents: 500, invoiceRequested: true,
      providerObjectIds: { invoice: 'in_failed_proration', subscription: 'sub_proration', paymentIntent: 'pi_paid', charge: 'ch_paid' } });
  expect(await paymentRefunds.markOrderPaid(tenantId, 'order-failed-proration', { charge: 'ch_replay' }, '2026-12-16T12:00:00.000Z', settlement)).toBeNull();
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
  const paid = await paymentRefunds.markOrderPaid(tenantId, id, references, legacyNow, settlement);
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
  await paymentRefunds.markOrderPaid(tenantId, 'independent-unpaid', {}, legacyNow, settlement);
  expect(await paymentRefunds.hasOtherFailedSubscriptionInvoice(tenantId, 'sub_query', 'live', 'in_settled')).toBe(false);
});

it('finds the order paid for a period only in the same tenant, mode and subscription, with the same end and a later start', async () => {
  const { db } = database;
  const paymentRefunds = createPaymentRefundRepository(db);
  const providerObjectIds = { invoice: 'in_period', subscription: 'sub_period' };
  for (const id of ['order-period', 'order-held-back', 'order-earlier-start']) await createOrderRepository(db).create(tenantId, orderSchema.parse({
    id, tenantId, memberId: 'buyer', productId: 'course', priceId: 'monthly', kind: 'recurring', status: 'paid', mode: 'live',
    amountCents: 2900, currency: 'PLN', provider: 'stripe', providerObjectIds: id === 'order-period' ? providerObjectIds : { ...providerObjectIds, invoice: `in_${id}` },
    couponId: null, discountCents: 0, createdAt: legacyNow, paidAt: legacyNow,
  }));
  const january = { start: '2026-12-15T10:00:00.000Z', end: '2027-01-15T10:00:00.000Z' };
  const february = { start: '2027-01-15T10:00:00.000Z', end: '2027-02-15T10:00:00.000Z' };
  const paidFor = (end: string, over: { startsAfter?: string | null; tenant?: string; subscription?: string; mode?: 'live' | 'test' } = {}) =>
    paymentRefunds.findOrderPaidForPeriod(over.tenant ?? tenantId, over.subscription ?? 'sub_period', over.mode ?? 'live', { end, startsAfter: over.startsAfter === undefined ? january.start : over.startsAfter });
  expect(await paidFor(february.end)).toBeNull();

  await paymentRefunds.recordPaidPeriod('another-tenant', 'order-period', february, null);
  expect(await paidFor(february.end)).toBeNull();
  await paymentRefunds.recordPaidPeriod(tenantId, 'order-period', january, null);
  await paymentRefunds.recordPaidPeriod(tenantId, 'order-period', february, null);

  expect((await paymentRefunds.findOrderByProviderObjectIds(tenantId, { invoice: 'in_period' }, 'live'))?.providerObjectIds)
    .toEqual({ ...providerObjectIds, paidPeriodStart: february.start, paidPeriodEnd: february.end });
  expect(await paidFor(february.end)).toBe('order-period');
  expect(await paidFor('2027-02-15T11:00:00+01:00')).toBe('order-period');
  expect(await paidFor(january.end)).toBeNull();
  expect(await paidFor('2027-02-15T10:00:00.001Z')).toBeNull();
  expect(await paidFor(february.end, { startsAfter: february.start })).toBeNull();
  expect(await paidFor(february.end, { tenant: 'another-tenant' })).toBeNull();
  expect(await paidFor(february.end, { subscription: 'sub_elsewhere' })).toBeNull();
  expect(await paidFor(february.end, { mode: 'test' })).toBeNull();

  await paymentRefunds.recordPaidPeriod(tenantId, 'order-earlier-start', { start: '2027-01-01T10:00:00.000Z', end: february.end }, null);
  expect(await paidFor(february.end)).toBe('order-period');
  expect(await paidFor(february.end, { startsAfter: null })).toBe('order-period');
  await paymentRefunds.markOrderRefunded(tenantId, 'order-earlier-start');

  const laterStart = { start: '2027-02-01T10:00:00.000Z', end: january.end };
  const foreignTenant = 'tenant-other-periods';
  await db.insert(tenants).values({ id: foreignTenant, slug: 'other-periods', name: 'Other', createdAt: legacyNow });
  await db.insert(members).values({ id: 'buyer-other-periods', tenantId: foreignTenant, userId: 'buyer', email: 'buyer@example.test', createdAt: legacyNow });
  await db.insert(products).values({ id: 'course-other-periods', tenantId: foreignTenant, type: 'course', slug: 'course', title: 'Course', description: '', priceCents: 2900, currency: 'PLN', createdAt: legacyNow });
  for (const [index, unrelated] of ([
    { tenantId: foreignTenant, memberId: 'buyer-other-periods', productId: 'course-other-periods', subscription: 'sub_period', mode: 'live' },
    { tenantId, memberId: 'buyer', productId: 'course', subscription: 'sub_elsewhere', mode: 'live' },
    { tenantId, memberId: 'buyer', productId: 'course', subscription: 'sub_period', mode: 'test' },
  ] as const).entries()) {
    const { subscription, ...owner } = unrelated;
    await createOrderRepository(db).create(owner.tenantId, orderSchema.parse({
      ...owner, id: `order-unrelated-${index}`, priceId: null, kind: 'recurring', status: 'paid', amountCents: 2900, currency: 'PLN', provider: 'stripe',
      providerObjectIds: { invoice: `in_unrelated_${index}`, subscription, paidPeriodStart: laterStart.start, paidPeriodEnd: laterStart.end },
      couponId: null, discountCents: 0, createdAt: legacyNow, paidAt: legacyNow,
    }));
  }
  expect(await paidFor(february.end, { startsAfter: null })).toBe('order-period');
  await paymentRefunds.recordPaidPeriod(tenantId, 'order-earlier-start', laterStart, null);
  expect(await paidFor(february.end)).toBeNull();
  expect(await paidFor(february.end, { startsAfter: null })).toBeNull();
  await paymentRefunds.recordPaidPeriod(tenantId, 'order-earlier-start', january, null);

  await paymentRefunds.recordPaidPeriod(tenantId, 'order-held-back', january, 'order-period');
  expect(await paymentRefunds.findPeriodEndHeldBackBy(tenantId, 'order-period')).toBe(january.end);
  expect(await paymentRefunds.findPeriodEndHeldBackBy('another-tenant', 'order-period')).toBeNull();
  await paymentRefunds.reassignHeldBackPeriods('another-tenant', 'order-period', 'order-earlier-start');
  expect(await paymentRefunds.findPeriodEndHeldBackBy(tenantId, 'order-period')).toBe(january.end);
  await paymentRefunds.reassignHeldBackPeriods(tenantId, 'order-period', 'order-earlier-start');
  expect(await paymentRefunds.findPeriodEndHeldBackBy(tenantId, 'order-period')).toBeNull();
  expect(await paymentRefunds.findPeriodEndHeldBackBy(tenantId, 'order-earlier-start')).toBe(january.end);
  await paymentRefunds.reassignHeldBackPeriods(tenantId, 'order-earlier-start', null);
  expect(await paymentRefunds.findPeriodEndHeldBackBy(tenantId, 'order-earlier-start')).toBeNull();
  await paymentRefunds.recordPaidPeriod(tenantId, 'order-held-back', january, 'order-period');
  await paymentRefunds.recordPaidPeriod(tenantId, 'order-held-back', january, null);
  expect(await paymentRefunds.findPeriodEndHeldBackBy(tenantId, 'order-period')).toBeNull();

  const shortened = '2027-02-10T10:00:00.000Z';
  await paymentRefunds.shortenPaidPeriods('another-tenant', 'sub_period', 'live', { from: february.end, to: shortened });
  await paymentRefunds.shortenPaidPeriods(tenantId, 'sub_elsewhere', 'live', { from: february.end, to: shortened });
  await paymentRefunds.shortenPaidPeriods(tenantId, 'sub_period', 'test', { from: february.end, to: shortened });
  expect(await paidFor(february.end)).toBe('order-period');
  await paymentRefunds.shortenPaidPeriods(tenantId, 'sub_period', 'live', { from: february.end, to: shortened });
  expect(await paidFor(shortened)).toBe('order-period');
  expect((await paymentRefunds.findOrderByProviderObjectIds(tenantId, { invoice: 'in_order-held-back' }, 'live'))?.providerObjectIds['paidPeriodEnd']).toBe(january.end);

  await paymentRefunds.markOrderPartiallyRefunded(tenantId, 'order-period');
  expect(await paidFor(shortened)).toBe('order-period');
  await paymentRefunds.markOrderRefunded(tenantId, 'order-period');
  expect(await paidFor(shortened)).toBeNull();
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

const PERIOD_END = '2026-12-15T10:00:00.000Z';
const NEXT_PERIOD_END = '2027-01-15T10:00:00.000Z';

const invoiceFixture = async (
  name: string,
  coupon: Partial<{ couponId: string; couponDiscountCents: number; couponRecurringDuration: 'forever' }> = {},
  owner = { memberId: 'buyer', productId: 'course', priceId: 'monthly' },
) => {
  const { db } = database;
  const subscriptions = createMemberSubscriptionRepository(db);
  const subscriptionId = `subscription-${name}`;
  const providerSubscriptionId = `sub_${name}`;
  await subscriptions.create(tenantId, memberSubscriptionSchema.parse({
    id: subscriptionId, tenantId, ...owner, mode: 'live', provider: 'stripe',
    providerSubscriptionId, status: 'active', currentPeriodEnd: PERIOD_END, cancelAtPeriodEnd: false,
    couponId: null, couponDiscountCents: 0, couponRecurringDuration: null, createdAt: legacyNow, updatedAt: legacyNow, ...coupon,
  }));
  const h = createLegacyCheckoutHarness();
  const deps = { ...h.webhookDeps, ids: { nextId: () => crypto.randomUUID() }, subscriptions, paymentRefunds: createPaymentRefundRepository(db),
    paymentTransaction: createPaymentTransactionPort(db), processedPaymentEvents: createProcessedPaymentEventRepository(db) };
  const event = (
    id: string,
    type: 'invoice.paid' | 'invoice.payment_failed',
    invoiceId: string,
    invoice: Partial<NonNullable<PaymentWebhookEvent['invoice']>> = {},
  ): PaymentWebhookEvent => ({
    id, type, objectId: invoiceId, mode: 'live', livemode: true, checkoutSession: null,
    invoice: { subscriptionId: providerSubscriptionId, periodEnd: null, amountCents: 2900, currency: 'PLN', ...invoice },
  });
  const state = async (invoiceId: string) => ({
    subscription: await subscriptions.findById(tenantId, subscriptionId),
    orders: await db.select({ id: orders.id, status: orders.status, providerObjectIds: orders.providerObjectIds }).from(orders).where(sql`${orders.tenantId} = ${tenantId} and ${orders.providerObjectIds}->>'invoice' = ${invoiceId}`),
    notices: (await db.select({ id: emailOutbox.id }).from(emailOutbox).where(eq(emailOutbox.tenantId, tenantId))).length,
  });
  const deliver = (input: PaymentWebhookEvent, paymentTransaction = deps.paymentTransaction, overrides: Partial<StripeWebhookDeps> = {}) =>
    fulfillStripeWebhook(legacyTenant, input, { ...deps, paymentTransaction, ...overrides });
  return { h, deps, deliver, event, state, providerSubscriptionId, subscriptionId };
};

const eventStatus = async (eventId: string) => (await database.db.select({ status: processedPaymentEvents.status }).from(processedPaymentEvents)
  .where(eq(processedPaymentEvents.id, eventId)))[0]?.status;

it('settles a failed renewal on payment, extends the period once and lets a later failed proration restore access', async () => {
  const f = await invoiceFixture('renewal-retry');
  const renewalFailed = f.event('evt_renewal_retry_failed', 'invoice.payment_failed', 'in_renewal_retry', { paymentIntentId: 'pi_failed', chargeId: 'ch_failed' });
  expect(await f.deliver(renewalFailed)).toEqual(ok({ processed: true }));
  const failed = await f.state('in_renewal_retry');
  expect(failed).toMatchObject({ subscription: { status: 'past_due', currentPeriodEnd: PERIOD_END }, orders: [{ status: 'failed' }] });

  const paidAt = '2026-11-17T10:00:00.000Z';
  f.h.setNow(paidAt);
  const renewalPaid = f.event('evt_renewal_retry_paid', 'invoice.paid', 'in_renewal_retry', { paymentIntentId: 'pi_paid', chargeId: 'ch_paid' });
  expect(await f.deliver(renewalPaid)).toEqual(ok({ processed: true }));
  expect(await f.deliver(renewalPaid)).toEqual(ok({ processed: false }));
  expect(await f.state('in_renewal_retry')).toMatchObject({
    subscription: { status: 'active', currentPeriodEnd: NEXT_PERIOD_END },
    orders: [{ id: failed.orders[0]?.id, status: 'paid',
      providerObjectIds: { invoice: 'in_renewal_retry', subscription: 'sub_renewal-retry', paymentIntent: 'pi_paid', charge: 'ch_paid' } }],
  });

  expect(await createPaymentRefundRepository(database.db).findOrderByProviderObjectIds(tenantId, { invoice: 'in_renewal_retry' }, 'live'))
    .toMatchObject({ paidAt });

  expect(await f.deliver(f.event('evt_renewal_retry_proration_failed', 'invoice.payment_failed', 'in_renewal_retry_proration')))
    .toEqual(ok({ processed: true }));
  expect((await f.state('in_renewal_retry_proration')).subscription).toMatchObject({ status: 'past_due' });
  expect(await f.deliver(f.event('evt_renewal_retry_proration_paid', 'invoice.paid', 'in_renewal_retry_proration', { renewsSubscription: false })))
    .toEqual(ok({ processed: true }));
  expect(await f.state('in_renewal_retry_proration')).toMatchObject({
    subscription: { status: 'active', currentPeriodEnd: NEXT_PERIOD_END }, orders: [{ status: 'paid' }],
  });
});

it.each([
  { renewal: true, paidFirst: true }, { renewal: true, paidFirst: false },
  { renewal: false, paidFirst: true }, { renewal: false, paidFirst: false },
])('ends with one paid order whichever invoice event arrives first (renewal: $renewal, paid first: $paidFirst)', async ({ renewal, paidFirst }) => {
  const name = `order-${renewal ? 'renewal' : 'proration'}-${paidFirst ? 'paid' : 'failed'}-first`;
  const f = await invoiceFixture(name);
  const invoiceId = `in_${name}`;
  const failure = f.event(`evt_${name}_failed`, 'invoice.payment_failed', invoiceId, { paymentIntentId: 'pi_failed' });
  const payment = f.event(`evt_${name}_paid`, 'invoice.paid', invoiceId, {
    paymentIntentId: 'pi_paid', chargeId: 'ch_paid', ...(renewal ? { periodEnd: NEXT_PERIOD_END } : { renewsSubscription: false }),
  });
  const { notices } = await f.state(invoiceId);

  if (paidFirst) {
    expect(await f.deliver(payment)).toEqual(ok({ processed: true }));
    const paid = await f.state(invoiceId);
    expect(await f.deliver(failure)).toEqual(ok({ processed: true }));
    expect(await eventStatus(failure.id)).toBe('processed');
    expect(await f.state(invoiceId)).toEqual(paid);
  } else {
    expect(await f.deliver(failure)).toEqual(ok({ processed: true }));
    expect(await f.state(invoiceId)).toMatchObject({ subscription: { status: 'past_due' }, orders: [{ status: 'failed' }], notices: notices + 1 });
    expect(await f.deliver(payment)).toEqual(ok({ processed: true }));
  }
  expect(await f.state(invoiceId)).toMatchObject({
    subscription: { status: 'active', currentPeriodEnd: renewal ? NEXT_PERIOD_END : PERIOD_END },
    orders: [{ status: 'paid', providerObjectIds: { paymentIntent: 'pi_paid', charge: 'ch_paid' } }],
    notices: paidFirst ? notices : notices + 1,
  });
});

it.each(['refunded', 'partially_refunded'] as const)('keeps a %s order and its subscription when the invoice failure arrives late', async (status) => {
  const name = `late-failure-${status}`;
  const f = await invoiceFixture(name);
  const invoiceId = `in_${name}`;
  expect(await f.deliver(f.event(`evt_${name}_paid`, 'invoice.paid', invoiceId, {
    paymentIntentId: 'pi_paid', chargeId: 'ch_paid', periodEnd: NEXT_PERIOD_END,
  }))).toEqual(ok({ processed: true }));
  await database.db.update(orders).set({ status }).where(sql`${orders.providerObjectIds} ->> 'invoice' = ${invoiceId}`);
  const refunded = await f.state(invoiceId);
  expect(refunded).toMatchObject({ subscription: { status: 'active', currentPeriodEnd: NEXT_PERIOD_END }, orders: [{ status }] });

  const failure = f.event(`evt_${name}_failed`, 'invoice.payment_failed', invoiceId, { paymentIntentId: 'pi_failed' });
  expect(await f.deliver(failure)).toEqual(ok({ processed: true }));

  expect(await eventStatus(failure.id)).toBe('processed');
  expect(await f.state(invoiceId)).toEqual(refunded);
});

it.each([{ renewal: true }, { renewal: false }])('records the same order for a failed then paid invoice as for one paid at once (renewal: $renewal)', async ({ renewal }) => {
  const { db } = database;
  await db.insert(coupons).values({
    id: 'forever-coupon', tenantId, code: 'FOREVER', kind: 'amount', value: 1000, scope: { kind: 'all' }, appliesTo: 'recurring',
    recurringDuration: 'forever', createdAt: legacyNow,
  }).onConflictDoNothing();
  const billing = { nip: null, companyName: 'Consumer', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' };
  const failedAt = '2026-11-15T10:00:00.000Z';
  const paidAt = '2026-12-01T10:00:00.000Z';
  const settle = async (path: 'direct' | 'retry') => {
    const name = `parity-${renewal ? 'renewal' : 'proration'}-${path}`;
    const f = await invoiceFixture(name, { couponId: 'forever-coupon', couponDiscountCents: 1000, couponRecurringDuration: 'forever' });
    await createOrderRepository(db).create(tenantId, orderSchema.parse({
      id: `${name}-previous`, tenantId, memberId: 'buyer', productId: 'course', priceId: 'monthly', kind: 'recurring', status: 'paid', mode: 'live',
      amountCents: 1900, currency: 'PLN', provider: 'stripe', providerObjectIds: { invoice: `in_${name}_previous`, subscription: f.providerSubscriptionId },
      couponId: 'forever-coupon', discountCents: 1000, billing, invoiceRequested: false, createdAt: '2026-10-15T10:00:00.000Z', paidAt: '2026-10-15T10:00:00.000Z',
    }));
    const invoiceId = `in_${name}`;
    const invoiceOrder = sql`${orders.tenantId} = ${tenantId} and ${orders.providerObjectIds}->>'invoice' = ${invoiceId}`;
    if (path === 'retry') {
      f.h.setNow(failedAt);
      expect(await f.deliver(f.event(`evt_${name}_failed`, 'invoice.payment_failed', invoiceId, { amountCents: 2900, currency: 'eur', paymentIntentId: 'pi_failed' })))
        .toEqual(ok({ processed: true }));
      await db.update(orders).set({ billing: null, invoiceRequested: true }).where(invoiceOrder);
    }
    f.h.setNow(paidAt);
    const paid = (eventId: string) => f.event(eventId, 'invoice.paid', invoiceId, {
      amountCents: 1500, currency: 'pln', paymentIntentId: 'pi_paid', chargeId: 'ch_paid', ...(renewal ? {} : { renewsSubscription: false }),
    });
    expect(await f.deliver(paid(`evt_${name}_paid`))).toEqual(ok({ processed: true }));
    const record = async () => {
      const [row] = await db.select().from(orders).where(invoiceOrder);
      const order = row ?? expect.fail('order missing');
      const identityColumns = new Set(['id', 'verificationToken', 'providerObjectIds', 'createdAt']);
      const consumerSalesIn = async (from: string, to: string) =>
        (await createConsumerSalesRepository(db).listUninvoicedConsumers(tenantId, { from, to })).some((sale) => sale.id === order.id);
      return {
        ...Object.fromEntries(Object.entries(order).filter(([column]) => !identityColumns.has(column))),
        consumerSales: { november: await consumerSalesIn('2026-11-01', '2026-11-30'), december: await consumerSalesIn('2026-12-01', '2026-12-31') },
        paidAt: order.paidAt === null ? null : new Date(order.paidAt).toISOString(),
        paymentIntent: order.providerObjectIds['paymentIntent'], charge: order.providerObjectIds['charge'],
        currentPeriodEnd: (await f.state(invoiceId)).subscription?.currentPeriodEnd,
      };
    };
    const settled = await record();
    expect(await f.deliver(paid(`evt_${name}_paid`))).toEqual(ok({ processed: false }));
    expect(await record()).toEqual(settled);
    f.h.setNow('2026-12-02T10:00:00.000Z');
    expect(await f.deliver(paid(`evt_${name}_paid_again`))).toEqual(ok({ processed: false }));
    expect(await record()).toEqual(settled);
    expect(await eventStatus(`evt_${name}_paid_again`)).toBeUndefined();
    const [created] = await db.select({ createdAt: orders.createdAt }).from(orders).where(invoiceOrder);
    return { settled, createdAt: created?.createdAt === undefined ? undefined : new Date(created.createdAt).toISOString() };
  };
  const { settled: direct, createdAt: directCreatedAt } = await settle('direct');
  expect(directCreatedAt).toBe(paidAt);
  expect(direct).toMatchObject({
    status: 'paid', paidAt, consumerSales: { november: false, december: true }, amountCents: 1500, currency: 'PLN', billing, invoiceRequested: false,
    couponId: renewal ? 'forever-coupon' : null, discountCents: renewal ? 1000 : 0,
    lines: [expect.objectContaining({ grossCents: renewal ? 2500 : 1500 })],
    currentPeriodEnd: renewal ? NEXT_PERIOD_END : PERIOD_END,
  });
  expect(await settle('retry')).toEqual({ settled: direct, createdAt: failedAt });
});

it('serializes the settlement of two failed invoices of one subscription on the payment settlement lock', async () => {
  const { db } = database;
  const port = createPaymentTransactionPort(db);
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let notifySettled: () => void = () => undefined;
  const firstSettled = new Promise<void>((resolve) => { notifySettled = resolve; });
  const held: PaymentTransactionPort = {
    run: (operation, id) => port.run(async (transaction) => {
      const result = await operation(transaction);
      notifySettled();
      await released;
      return result;
    }, id),
  };
  const f = await invoiceFixture('concurrent-settlement');
  const settlement = (invoiceId: string, type: 'invoice.paid' | 'invoice.payment_failed') =>
    f.event(`evt_${invoiceId}_${type}`, type, invoiceId, { renewsSubscription: false });
  for (const invoiceId of ['in_concurrent_first', 'in_concurrent_second']) {
    expect(await f.deliver(settlement(invoiceId, 'invoice.payment_failed'))).toEqual(ok({ processed: true }));
  }
  expect((await f.state('in_concurrent_first')).subscription).toMatchObject({ status: 'past_due' });

  const settlementLockKey = sql`hashtextextended(${`payment-settlement:${tenantId}`}, 0)`;
  const firstPaid = f.deliver(settlement('in_concurrent_first', 'invoice.paid'), held);
  let secondPaid: ReturnType<typeof f.deliver> | undefined;
  try {
    await firstSettled;
    expect(await db.execute(sql`select pg_try_advisory_xact_lock(${settlementLockKey}) as free`)).toMatchObject({ rows: [{ free: false }] });
    secondPaid = f.deliver(settlement('in_concurrent_second', 'invoice.paid'));
    await vi.waitFor(async () => {
      expect(await db.execute(sql`select exists (
        select 1 from pg_locks where database = (select oid from pg_database where datname = current_database())
        and locktype = 'advisory' and not granted and objsubid = 1
        and ((classid::bigint << 32) | objid::bigint) = ${settlementLockKey}
      ) as waiting`)).toMatchObject({ rows: [{ waiting: true }] });
    }, { timeout: 4_000, interval: 20 });
  } finally {
    release();
  }
  expect(await Promise.all([firstPaid, secondPaid])).toEqual([ok({ processed: true }), ok({ processed: true })]);
  expect(await f.state('in_concurrent_first')).toMatchObject({ subscription: { status: 'active' }, orders: [{ status: 'paid' }] });
  expect((await f.state('in_concurrent_second')).orders).toMatchObject([{ status: 'paid' }]);
});

it.each([
  { first: 'newer', second: 'older' },
  { first: 'older', second: 'newer' },
] as const)('ends at the newer paid period when the $second renewal invoice waits for the $first one to commit', async ({ first, second }) => {
  const name = `renewals-${first}-first`;
  const owner = { memberId: `${name}-buyer`, productId: 'course', priceId: 'monthly' };
  await database.db.insert(user).values({ id: owner.memberId, email: `${owner.memberId}@example.test`, name: 'Buyer' });
  await database.db.insert(members).values({ id: owner.memberId, tenantId, userId: owner.memberId, email: `${owner.memberId}@example.test`, createdAt: legacyNow });
  const f = await invoiceFixture(name, {}, owner);
  const paid = {
    older: f.event(`evt_${name}_older`, 'invoice.paid', `in_${name}_older`, { periodStart: PERIOD_END, periodEnd: NEXT_PERIOD_END }),
    newer: f.event(`evt_${name}_newer`, 'invoice.paid', `in_${name}_newer`, { periodStart: NEXT_PERIOD_END, periodEnd: '2027-02-15T10:00:00.000Z' }),
  };
  f.h.setNow('2027-01-16T10:00:00.000Z');

  const outcome = await commitWhileBlocking(
    database,
    async (tx) => { expect(await f.deliver(paid[first], createPaymentTransactionPort(tx))).toEqual(ok({ processed: true })); },
    () => f.deliver(paid[second]),
  );

  expect(outcome).toEqual(ok({ processed: true }));
  expect((await f.state(`in_${name}_${second}`))).toMatchObject({
    subscription: { status: 'active', currentPeriodEnd: '2027-02-15T10:00:00.000Z' }, orders: [{ status: 'paid' }],
  });
  expect(await database.db.select({ expiresAt: productGrants.expiresAt }).from(productGrants).where(eq(productGrants.memberId, owner.memberId)))
    .toEqual([{ expiresAt: '2027-02-18T10:00:00.000Z' }]);
});

const STORED_START = '2026-01-01T00:00:00.000Z';

const accessOwner = async (name: string, storedExpiry: string | null | undefined) => {
  const { db } = database;
  const owner = { memberId: `${name}-buyer`, productId: 'course', priceId: 'monthly' };
  await db.insert(user).values({ id: owner.memberId, email: `${owner.memberId}@example.test`, name: 'Buyer' });
  await db.insert(members).values({ id: owner.memberId, tenantId, userId: owner.memberId, email: `${owner.memberId}@example.test`, createdAt: legacyNow });
  if (storedExpiry !== undefined) await db.insert(productGrants).values({
    id: `grant-${name}`, tenantId, memberId: owner.memberId, productId: owner.productId, source: 'stripe', startsAt: STORED_START, expiresAt: storedExpiry, createdAt: STORED_START,
  });
  const grantUntil = (executor: Db, expiresAt: string | null, now = legacyNow) => createOrRenewGrant(tenantId, { ...owner, expiresAt },
    { grants: createProductGrantRepository(executor), ids: { nextId: () => crypto.randomUUID() }, clock: { nowIso: () => now } });
  const grants = () => db.select({ id: productGrants.id, startsAt: productGrants.startsAt, expiresAt: productGrants.expiresAt }).from(productGrants)
    .where(eq(productGrants.memberId, owner.memberId));
  return { owner, grantUntil, grants };
};

it.each(['customer.subscription.updated', 'customer.subscription.deleted'] as const)('keeps a lifetime grant staff gave while %s waited for the grant', async (type) => {
  const name = `lifetime-${type.endsWith('deleted') ? 'deleted' : 'updated'}`;
  const { owner, grantUntil, grants } = await accessOwner(name, PERIOD_END);
  const f = await invoiceFixture(name, {}, owner);
  const { notices } = await f.state('');
  const event: PaymentWebhookEvent = {
    id: `evt_${name}`, type, objectId: f.providerSubscriptionId, mode: 'live', livemode: true, checkoutSession: null,
    subscription: { id: f.providerSubscriptionId, status: type.endsWith('deleted') ? 'canceled' : 'active', cancelAtPeriodEnd: true, currentPeriodEnd: PERIOD_END, endedAt: null },
  };

  expect(await commitWhileBlocking(database, (tx) => grantUntil(tx, null), () => f.deliver(event))).toEqual(ok({ processed: true }));

  expect(await grants()).toEqual([{ id: `grant-${name}`, startsAt: STORED_START, expiresAt: null }]);
  expect((await f.state('')).notices).toBe(notices);
});

it('keeps the later of two first grants of one product given at the same time', async () => {
  const { grantUntil, grants } = await accessOwner('first-grants', undefined);

  const later = await commitWhileBlocking(database, (tx) => grantUntil(tx, PERIOD_END), () => grantUntil(database.db, null));

  expect(await grants()).toEqual([{ id: later.grantId, startsAt: legacyNow, expiresAt: null }]);
  expect(later.renewed).toBe(true);
});

it.each([
  { name: 'staff-lifetime', kind: 'lifetime access', staffExpiry: null },
  { name: 'staff-longer', kind: 'longer access', staffExpiry: '2027-06-15T10:00:00.000Z' },
])('keeps $kind staff first gave while a paid renewal waited to give its own first grant', async ({ name, staffExpiry }) => {
  const { owner, grantUntil, grants } = await accessOwner(name, undefined);
  const f = await invoiceFixture(name, {}, owner);
  const renewal = f.event(`evt_${name}`, 'invoice.paid', `in_${name}`, { periodEnd: NEXT_PERIOD_END });

  expect(await commitWhileBlocking(database, (tx) => grantUntil(tx, staffExpiry), () => f.deliver(renewal))).toEqual(ok({ processed: true }));

  expect(await grants()).toMatchObject([{ startsAt: legacyNow, expiresAt: staffExpiry }]);
  expect((await f.state(`in_${name}`)).subscription).toMatchObject({ status: 'active', currentPeriodEnd: NEXT_PERIOD_END });
});

it.each([
  { name: 'staff-extends-after-read', moment: 'after a renewal read it' },
  { name: 'staff-extends-during-wait', moment: 'while a renewal waited to write it' },
])('keeps lifetime access staff gave $moment, when the renewal had lost its first grant to a shorter one', async ({ name, moment }) => {
  const { owner, grantUntil, grants } = await accessOwner(name, undefined);
  const f = await invoiceFixture(name, {}, owner);
  const overlapped = (stored: ProductGrantRepository): ProductGrantRepository => {
    const findGrant = vi.fn(stored.findGrant);
    const setGrantWindow = vi.fn(stored.setGrantWindow);
    if (moment === 'after a renewal read it') findGrant.mockImplementationOnce(stored.findGrant).mockImplementationOnce(async (...args) => {
      const shorter = await stored.findGrant(...args);
      await grantUntil(database.db, null);
      return shorter;
    });
    else setGrantWindow.mockImplementationOnce((...args) =>
      commitWhileBlocking(database, (tx) => grantUntil(tx, null), () => stored.setGrantWindow(...args)));
    return { ...stored, findGrant, setGrantWindow, createGrant: async (...args) => {
      await grantUntil(database.db, PERIOD_END);
      return stored.createGrant(...args);
    } };
  };
  const paymentTransaction: PaymentTransactionPort = {
    run: (operation, lockedTenantId) => f.deps.paymentTransaction.run((tx) => operation({ ...tx, grants: overlapped(tx.grants) }), lockedTenantId),
  };

  expect(await f.deliver(f.event(`evt_${name}`, 'invoice.paid', `in_${name}`, { periodEnd: NEXT_PERIOD_END }), paymentTransaction)).toEqual(ok({ processed: true }));

  expect(await grants()).toMatchObject([{ startsAt: legacyNow, expiresAt: null }]);
  expect((await f.state(`in_${name}`)).subscription).toMatchObject({ status: 'active', currentPeriodEnd: NEXT_PERIOD_END });
});

const PERIOD_END_WITH_SECONDS = '2027-01-15T10:00:59.000Z';
const RENEWED_ACCESS_END = '2027-01-18T10:00:59.000Z';
const SAME_MINUTE_WITHOUT_SECONDS = '2027-01-18T10:00Z';

it('keeps the later end of a renewal when a grant that lost its insert ends earlier in the same minute without seconds', async () => {
  const { owner, grantUntil, grants } = await accessOwner('minute-loses', undefined);
  const f = await invoiceFixture('minute-loses', {}, owner);
  const renewal = f.event('evt_minute-loses', 'invoice.paid', 'in_minute-loses', { periodEnd: PERIOD_END_WITH_SECONDS });

  await commitWhileBlocking(database, async (tx) => {
    expect(await f.deliver(renewal, createPaymentTransactionPort(tx))).toEqual(ok({ processed: true }));
  }, () => grantUntil(database.db, SAME_MINUTE_WITHOUT_SECONDS));

  expect(await grants()).toMatchObject([{ startsAt: legacyNow, expiresAt: RENEWED_ACCESS_END }]);
});

it('gives the whole paid period when the grant a renewal lost its insert to was shortened to the same minute without seconds', async () => {
  const { owner, grantUntil, grants } = await accessOwner('minute-shortened', undefined);
  const f = await invoiceFixture('minute-shortened', {}, owner);
  const lostToShortenedGrant = (stored: ProductGrantRepository): ProductGrantRepository => ({ ...stored, createGrant: async (...args) => {
    await grantUntil(database.db, null);
    const created = await stored.createGrant(...args);
    await grantUntil(database.db, SAME_MINUTE_WITHOUT_SECONDS);
    return created;
  } });
  const paymentTransaction: PaymentTransactionPort = {
    run: (operation, lockedTenantId) => f.deps.paymentTransaction.run((tx) => operation({ ...tx, grants: lostToShortenedGrant(tx.grants) }), lockedTenantId),
  };

  expect(await f.deliver(f.event('evt_minute-shortened', 'invoice.paid', 'in_minute-shortened', { periodEnd: PERIOD_END_WITH_SECONDS }), paymentTransaction))
    .toEqual(ok({ processed: true }));

  expect(await grants()).toMatchObject([{ startsAt: legacyNow, expiresAt: RENEWED_ACCESS_END }]);
});

it.each([
  { name: 'minute-extended', outcome: 'extends a grant that ends before the paid access', now: legacyNow, storedExpiry: '2026-12-18T09:59Z', expected: '2026-12-18T09:59:59.000Z' },
  { name: 'minute-ended', outcome: 'does not reopen a grant that has ended', now: '2026-11-15T10:00:30.000Z', storedExpiry: '2026-11-15T10:00Z', expected: '2026-11-15T10:00Z' },
])('$outcome in the same minute, stored without seconds, on a subscription update', async ({ name, now, storedExpiry, expected }) => {
  const { owner, grants } = await accessOwner(name, storedExpiry);
  const f = await invoiceFixture(name, {}, owner);
  f.h.setNow(now);

  expect(await f.deliver({
    id: `evt_${name}`, type: 'customer.subscription.updated', objectId: f.providerSubscriptionId, mode: 'live', livemode: true, checkoutSession: null,
    subscription: { id: f.providerSubscriptionId, status: 'active', cancelAtPeriodEnd: false, currentPeriodEnd: '2026-12-15T09:59:59.000Z', endedAt: null },
  })).toEqual(ok({ processed: true }));

  expect(await grants()).toEqual([{ id: `grant-${name}`, startsAt: STORED_START, expiresAt: expected }]);
});

it('starts access anew when the stored grant ended earlier in the same minute without seconds', async () => {
  const { grantUntil, grants } = await accessOwner('minute-restarted', '2026-11-15T10:00Z');
  const restartedAt = '2026-11-15T10:00:30.000Z';

  expect(await grantUntil(database.db, PERIOD_END, restartedAt)).toEqual({ grantId: 'grant-minute-restarted', renewed: false });

  expect(await grants()).toEqual([{ id: 'grant-minute-restarted', startsAt: restartedAt, expiresAt: PERIOD_END }]);
});

it('keeps the start of access that another renewal restored while this one waited for the grant', async () => {
  const restoredAt = '2026-11-01T00:00:00.000Z';
  const { grantUntil, grants } = await accessOwner('restored', '2026-02-01T00:00:00.000Z');

  const later = await commitWhileBlocking(database, (tx) => grantUntil(tx, PERIOD_END, restoredAt),
    () => grantUntil(database.db, NEXT_PERIOD_END, '2026-11-02T00:00:00.000Z'));

  expect(await grants()).toEqual([{ id: 'grant-restored', startsAt: restoredAt, expiresAt: NEXT_PERIOD_END }]);
  expect(later).toEqual({ grantId: 'grant-restored', renewed: true });
});

it('keeps the period a renewal paid for while an adoption held an older provider snapshot', async () => {
  const { owner, grants } = await accessOwner('adoptedrenewal', PERIOD_END);
  await database.db.update(products).set({ published: true }).where(eq(products.id, owner.productId));
  const f = await invoiceFixture('adoptedrenewal', {}, owner);
  const renewal = f.event('evt_adoptedrenewal', 'invoice.paid', 'in_adoptedrenewal', { periodEnd: NEXT_PERIOD_END });
  const renewed = { status: 'active', currentPeriodEnd: NEXT_PERIOD_END };
  const providerStates = [{ status: 'past_due', currentPeriodEnd: PERIOD_END }];
  const adopt = () => m2mAdoptStripeSubscription(tenantId, { subscriptionId: f.providerSubscriptionId, memberId: owner.memberId, productId: owner.productId }, {
    subscriptions: createMemberSubscriptionRepository(database.db),
    subscriptionAdoptionTransaction: createSubscriptionAdoptionTransaction(database.db),
    paymentSource: workspaceOnlyPaymentSource, clock: { nowIso: () => legacyNow }, ids: { nextId: () => crypto.randomUUID() },
    stripeWebhookOwnership: createStripeWebhookOwnershipReader(database.db),
    payment: { retrieveStripeSubscription: async () => ok({
      id: f.providerSubscriptionId, ...(providerStates.shift() ?? renewed), cancelAtPeriodEnd: false, customerId: 'cus_adoptedrenewal',
      customerEmail: null, metadataTenantId: null, price: { id: 'price_monthly', amountCents: 2900, currency: 'PLN', interval: 'month', intervalCount: 1 },
    }) },
  });

  const adopted = await commitWhileBlocking(database, async (tx) => {
    expect(await f.deliver(renewal, createPaymentTransactionPort(tx))).toEqual(ok({ processed: true }));
  }, adopt);

  expect(adopted).toMatchObject({ ok: true, value: { subscriptionCreated: false, grantExtended: false, subscription: renewed } });
  expect((await f.state('in_adoptedrenewal')).subscription).toMatchObject(renewed);
  const [grant] = await grants();
  expect(grant?.expiresAt).not.toBe(PERIOD_END);
});

const adoptionFixture = async (name: string, options: { stored: boolean; answeredAt: string; savedAt: string }) => {
  const { owner } = await accessOwner(name, PERIOD_END);
  await database.db.update(products).set({ published: true }).where(eq(products.id, owner.productId));
  const f = await invoiceFixture(name, {}, owner);
  const ofProvider = eq(memberSubscriptions.providerSubscriptionId, f.providerSubscriptionId);
  if (!options.stored) await database.db.delete(memberSubscriptions).where(ofProvider);
  let clockNow = legacyNow;
  const transaction = createSubscriptionAdoptionTransaction(database.db);
  const adopt = (cancelAtPeriodEnd = false) => m2mAdoptStripeSubscription(tenantId, {
    subscriptionId: f.providerSubscriptionId, memberId: owner.memberId, productId: owner.productId, allowEmailMismatch: true,
  }, {
    subscriptions: createMemberSubscriptionRepository(database.db),
    subscriptionAdoptionTransaction: { run: (...args) => { clockNow = options.savedAt; return transaction.run(...args); } },
    paymentSource: workspaceOnlyPaymentSource, clock: { nowIso: () => clockNow }, ids: { nextId: () => crypto.randomUUID() },
    stripeWebhookOwnership: createStripeWebhookOwnershipReader(database.db),
    payment: { retrieveStripeSubscription: async () => {
      clockNow = options.answeredAt;
      return ok({
        id: f.providerSubscriptionId, status: 'past_due', currentPeriodEnd: PERIOD_END, cancelAtPeriodEnd, customerId: `cus_${name}`,
        customerEmail: null, metadataTenantId: null, price: { id: `price_${name}`, amountCents: 2900, currency: 'PLN', interval: 'month', intervalCount: 1 },
      });
    } },
  });
  const deliverCancelAtPeriodEnd = (createdAt: string) => f.deliver({
    id: `evt_${name}_${createdAt}`, type: 'customer.subscription.updated', objectId: f.providerSubscriptionId, createdAt,
    mode: 'live', livemode: true, checkoutSession: null,
    subscription: { id: f.providerSubscriptionId, status: 'past_due', cancelAtPeriodEnd: true, currentPeriodEnd: PERIOD_END, endedAt: null },
  });
  const storeUpdatedAt = (updatedAt: string) => database.db.update(memberSubscriptions).set({ updatedAt }).where(ofProvider);
  const stored = () => createMemberSubscriptionRepository(database.db).findByProviderSubscriptionId(tenantId, f.providerSubscriptionId);
  const historyAt = async (occurredAt: string) =>
    (await createMemberEventRepository(database.db).listForMember(tenantId, owner.memberId))
      .flatMap((event) => event.type === 'subscription-change' && event.occurredAt === occurredAt ? [event.payload] : []);
  return { adopt, deliverCancelAtPeriodEnd, storeUpdatedAt, stored, historyAt };
};

const adoptionTimes = { answeredAt: '2026-11-15T10:00:02.500Z', savedAt: '2026-11-15T10:00:09.000Z' };

it.each([{ stored: true }, { stored: false }])('applies a change the provider made after answering an adoption that saved later (stored before: $stored)', async ({ stored }) => {
  const f = await adoptionFixture(`adoptedlatechange${String(stored)}`, { stored, ...adoptionTimes });
  expect(await f.adopt()).toMatchObject({ ok: true, value: { subscriptionCreated: !stored, subscription: { cancelAtPeriodEnd: false } } });

  expect(await f.deliverCancelAtPeriodEnd('2026-11-15T10:00:03.000Z')).toEqual(ok({ processed: true }));

  expect(await f.stored()).toMatchObject({ status: 'past_due', cancelAtPeriodEnd: true });
});

it.each([{ stored: true }, { stored: false }])('keeps the state an adoption fetched when an event from before the provider answered arrives later (stored before: $stored)', async ({ stored }) => {
  const f = await adoptionFixture(`adoptedearlierevent${String(stored)}`, { stored, ...adoptionTimes });
  expect(await f.adopt()).toMatchObject({ ok: true, value: { subscriptionCreated: !stored } });
  const adopted = await f.stored();

  expect(await f.deliverCancelAtPeriodEnd('2026-11-15T10:00:02.000Z')).toEqual(ok({ processed: false }));

  expect(await f.stored()).toEqual(adopted);
  expect(adopted).toMatchObject({ status: 'past_due', cancelAtPeriodEnd: false });
});

const aheadOfSave = '2026-11-15T10:00:12.000Z';

it('never moves the stored update time back when the provider clock runs ahead of an adoption', async () => {
  const f = await adoptionFixture('adoptedaheadclock', { stored: true, ...adoptionTimes });
  await f.storeUpdatedAt(aheadOfSave);

  expect(await f.adopt()).toMatchObject({ ok: true, value: { subscription: { status: 'past_due', updatedAt: aheadOfSave } } });

  expect(await f.deliverCancelAtPeriodEnd('2026-11-15T10:00:10.000Z')).toEqual(ok({ processed: false }));
  expect(await f.stored()).toMatchObject({ status: 'past_due', cancelAtPeriodEnd: false, updatedAt: aheadOfSave });
});

it('records an adoption that changes only the cancellation flag and keeps the stored update time', async () => {
  const f = await adoptionFixture('adoptedhistory', { stored: true, ...adoptionTimes });
  await f.storeUpdatedAt(aheadOfSave);
  expect(await f.adopt()).toMatchObject({ ok: true });
  expect(await f.historyAt(aheadOfSave)).toHaveLength(1);

  expect(await f.adopt(true)).toMatchObject({ ok: true, value: { subscription: { cancelAtPeriodEnd: true, updatedAt: aheadOfSave } } });

  expect(await f.stored()).toMatchObject({ cancelAtPeriodEnd: true, updatedAt: aheadOfSave });
  const recorded = await f.historyAt(aheadOfSave);
  expect(recorded.map((entry) => entry.cancelAtPeriodEnd)).toEqual([true, false]);

  expect(await f.adopt(true)).toMatchObject({ ok: true });
  expect(await f.historyAt(aheadOfSave)).toEqual(recorded);
});

const staffOwner = {
  identity: {
    userId: 'staff-owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantAccess: 'staff', tenantId,
    tenantSlug: legacyTenant.slug, tenantName: legacyTenant.name, staffRole: 'owner', memberId: null, image: null, memberDisplayName: null,
    memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  } satisfies Identity,
};

it.each(['earlier', 'later'] as const)('keeps the later invoice as the latest subscription order after an earlier failed invoice is settled (refund of the %s invoice)', async (refunded) => {
  const { db } = database;
  const owner = { memberId: `latest-${refunded}-buyer`, productId: `latest-${refunded}-course`, priceId: `latest-${refunded}-monthly` };
  await db.insert(user).values({ id: owner.memberId, email: `${owner.memberId}@example.test`, name: 'Buyer' });
  await db.insert(members).values({ id: owner.memberId, tenantId, userId: owner.memberId, email: `${owner.memberId}@example.test`, createdAt: legacyNow });
  await db.insert(products).values({ id: owner.productId, tenantId, type: 'course', slug: owner.productId, title: 'Course', description: '', priceCents: 2900, currency: 'PLN', createdAt: legacyNow });
  await db.insert(productPrices).values({ id: owner.priceId, tenantId, productId: owner.productId, kind: 'recurring', interval: 'month', amountCents: 2900, currency: 'PLN', createdAt: legacyNow });
  await db.insert(productGrants).values({
    id: `grant-${owner.memberId}`, tenantId, memberId: owner.memberId, productId: owner.productId, source: 'stripe', startsAt: legacyNow,
    expiresAt: null, createdAt: legacyNow,
  });
  const grantExpiry = async () => (await db.select({ expiresAt: productGrants.expiresAt }).from(productGrants)
    .where(eq(productGrants.id, `grant-${owner.memberId}`)))[0]?.expiresAt;
  const f = await invoiceFixture(`latest-${refunded}`, {}, owner);
  const earlier = `in_latest_${refunded}_earlier`;
  const later = `in_latest_${refunded}_later`;
  const failedAt = '2026-11-15T10:00:00.000Z';
  const settledAt = '2026-12-05T10:00:00.000Z';
  f.h.setNow(failedAt);
  expect(await f.deliver(f.event(`evt_${earlier}_failed`, 'invoice.payment_failed', earlier, { paymentIntentId: `pi_${earlier}_failed` }))).toEqual(ok({ processed: true }));
  f.h.setNow('2026-12-01T10:00:00.000Z');
  expect(await f.deliver(f.event(`evt_${later}_paid`, 'invoice.paid', later, { periodEnd: NEXT_PERIOD_END, paymentIntentId: `pi_${later}`, chargeId: `ch_${later}` })))
    .toEqual(ok({ processed: true }));
  f.h.setNow(settledAt);
  expect(await f.deliver(f.event(`evt_${earlier}_paid`, 'invoice.paid', earlier, { renewsSubscription: false, paymentIntentId: `pi_${earlier}`, chargeId: `ch_${earlier}` })))
    .toEqual(ok({ processed: true }));

  const paymentRefunds = createPaymentRefundRepository(db);
  const subscriptions = createMemberSubscriptionRepository(db);
  const earlierOrder = await paymentRefunds.findOrderByProviderObjectIds(tenantId, { invoice: earlier }, 'live');
  const laterOrder = await paymentRefunds.findOrderByProviderObjectIds(tenantId, { invoice: later }, 'live');
  expect(earlierOrder).toMatchObject({ status: 'paid', paidAt: settledAt });
  expect(laterOrder).toMatchObject({ status: 'paid' });
  expect((await paymentRefunds.findLatestSubscriptionOrder(tenantId, f.providerSubscriptionId))?.id).toBe(laterOrder?.id);

  const cancelsSubscription = async (orderId: string | undefined) => {
    const preview = await previewStaffRefund(staffOwner, orderId ?? expect.fail('order missing'), {
      orderDetails: createOrderRepository(db),
      staffRefunds: {
        platformCommittedCents: async () => 0, platformRefundedCents: async () => 0, hasLabel: async () => false, returnableStock: async () => [],
        listByOrder: async () => [], refundedCentsByOrder: async () => new Map(), activeRefundByOrder: async () => new Map(), noteChargeRefunded: async () => [],
        create: async () => { throw new Error('Not used'); },
        applyExternalRefundFulfilment: async () => { throw new Error('Not used'); },
        shipAnyway: async () => { throw new Error('Not used'); },
      },
      payment: { listRefunds: async () => ok([]) },
      subscriptionOrders: paymentRefunds,
      subscriptions,
    });
    return preview.ok ? preview.value.cancelsSubscription : expect.fail(preview.error.message);
  };
  expect({ earlier: await cancelsSubscription(earlierOrder?.id), later: await cancelsSubscription(laterOrder?.id) }).toEqual({ earlier: false, later: true });

  const target = refunded === 'earlier' ? { invoiceId: earlier, chargeId: `ch_${earlier}` } : { invoiceId: later, chargeId: `ch_${later}` };
  const cancellations: Parameters<PaymentProvider['cancelSubscription']>[0][] = [];
  const expiryBeforeRefund = await grantExpiry();
  expect(expiryBeforeRefund === null || (expiryBeforeRefund ?? '') > settledAt).toBe(true);
  const refund: PaymentWebhookEvent = {
    id: `evt_refund_${target.invoiceId}`, type: 'charge.refunded', objectId: target.chargeId, mode: 'live', livemode: true, checkoutSession: null,
    adjustment: { ...target, paymentIntentId: null, refund: { full: true, amountRefundedCents: 2900, amountCents: 2900 } },
  };
  expect(await f.deliver(refund, undefined, {
    payment: { ...f.deps.payment, cancelSubscription: async (input) => { cancellations.push(input); return ok({ canceled: true, alreadySettled: false }); } },
  })).toEqual(ok({ processed: true }));

  expect(await paymentRefunds.findOrderByProviderObjectIds(tenantId, { invoice: target.invoiceId }, 'live')).toMatchObject({ status: 'refunded' });
  expect({ cancellations: cancellations.length, grantExpiresAt: await grantExpiry(), subscription: (await subscriptions.findById(tenantId, f.subscriptionId))?.status === 'canceled' })
    .toEqual(refunded === 'earlier'
      ? { cancellations: 0, grantExpiresAt: expiryBeforeRefund, subscription: false }
      : { cancellations: 1, grantExpiresAt: settledAt, subscription: true });
  expect(await paymentRefunds.findOrderByProviderObjectIds(tenantId, { invoice: earlier }, 'live')).toMatchObject({ createdAt: failedAt });
});

it('returns the most recently created order of a subscription whose orders are created within one millisecond', async () => {
  const { db } = database;
  await db.insert(coupons).values({
    id: 'same-instant-coupon', tenantId, code: 'SAMEINSTANT', kind: 'amount', value: 500, scope: { kind: 'all' }, appliesTo: 'recurring',
    recurringDuration: 'forever', createdAt: legacyNow,
  }).onConflictDoNothing();
  const providerSubscriptionId = 'sub_same_instant';
  const order = (id: string, providerObjectIds: Record<string, string>) => orderSchema.parse({
    id, tenantId, memberId: 'buyer', productId: 'course', priceId: 'monthly', kind: 'recurring', status: 'paid', mode: 'live',
    amountCents: 2900, currency: 'PLN', provider: 'stripe', providerObjectIds, couponId: null, discountCents: 0, createdAt: legacyNow, paidAt: legacyNow,
  });
  const ids = ['ffffffff-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '77777777-0000-4000-8000-000000000003'];
  for (const [index, id] of ids.entries()) {
    const created = order(id, { invoice: `in_same_instant_${index}`, subscription: providerSubscriptionId });
    if (index === 1) {
      expect(await createCouponRedemptionRepository(db).createOrderAndClaim(tenantId, {
        order: { ...created, couponId: 'same-instant-coupon', discountCents: 500 },
        redemption: { id: `redemption-${id}`, tenantId, couponId: 'same-instant-coupon', orderId: id, memberId: 'buyer', email: 'buyer@example.test', discountCents: 500, createdAt: legacyNow },
        event: { id: `redemption-event-${id}`, tenantId, redemptionId: `redemption-${id}`, couponId: 'same-instant-coupon', orderId: id, type: 'redeemed', occurredAt: legacyNow },
        maxRedemptions: null, maxRedemptionsPerMember: null,
      })).toBe(true);
    } else {
      await createOrderRepository(db).create(tenantId, created);
    }
  }
  await createOrderRepository(db).create(tenantId, order('same-instant-other', { invoice: 'in_same_instant_other' }));
  const paymentRefunds = createPaymentRefundRepository(db);
  const stored = await db.select({ id: orders.id, createdAt: orders.createdAt }).from(orders)
    .where(sql`${orders.tenantId} = ${tenantId} and ${orders.id} in ${[...ids, 'same-instant-other']}`);
  const createdAtOf = (id: string) => stored.find((row) => row.id === id)?.createdAt;

  expect((await paymentRefunds.findLatestSubscriptionOrder(tenantId, providerSubscriptionId, 'live'))?.id).toBe(ids[2]);
  expect((await paymentRefunds.findLatestSubscriptionOrder(tenantId, providerSubscriptionId, 'live', 'in_same_instant_2'))?.id).toBe(ids[1]);
  expect(ids.map(createdAtOf)).toEqual([legacyNow, new Date(Date.parse(legacyNow) + 1).toISOString(), new Date(Date.parse(legacyNow) + 2).toISOString()]);
  expect(createdAtOf('same-instant-other')).toBe(legacyNow);
});

it('revokes access moved away from the refunded buyer and nothing the buyer never held', async () => {
  const { db } = database;
  await db.insert(user).values([
    { id: 'refunded-buyer', email: 'refunded-buyer@example.test', name: 'Refunded buyer' },
    { id: 'receiver', email: 'receiver@example.test', name: 'Receiver' },
    { id: 'bystander', email: 'bystander@example.test', name: 'Bystander' },
  ]);
  await db.insert(members).values([
    { id: 'refunded-buyer', tenantId, userId: 'refunded-buyer', email: 'refunded-buyer@example.test', createdAt: legacyNow },
    { id: 'receiver', tenantId, userId: 'receiver', email: 'receiver@example.test', createdAt: legacyNow },
    { id: 'bystander', tenantId, userId: 'bystander', email: 'bystander@example.test', createdAt: legacyNow },
  ]);
  await db.insert(products).values({ id: 'guide', tenantId, type: 'course', slug: 'guide', title: 'Guide', description: '', priceCents: 900, currency: 'PLN', createdAt: legacyNow });
  const window = { tenantId, mode: 'live', startsAt: legacyNow, createdAt: legacyNow } as const;
  await db.insert(productGrants).values([
    { ...window, id: 'grant-buyer-course', memberId: 'refunded-buyer', productId: 'course', source: 'stripe', expiresAt: legacyNow },
    { ...window, id: 'grant-receiver-course', memberId: 'receiver', productId: 'course', source: 'manual', expiresAt: null, transferredFromMemberId: 'refunded-buyer' },
    { ...window, id: 'grant-receiver-guide', memberId: 'receiver', productId: 'guide', source: 'manual', expiresAt: null, transferredFromMemberId: 'refunded-buyer' },
    { ...window, id: 'grant-bystander-course', memberId: 'bystander', productId: 'course', source: 'stripe', expiresAt: null },
  ]);
  await createOrderRepository(db).create(tenantId, orderSchema.parse({
    id: 'order-transferred', tenantId, memberId: 'refunded-buyer', productId: 'course', priceId: null, kind: 'one_time', status: 'paid',
    mode: 'live', amountCents: 2900, currency: 'PLN', provider: 'stripe', providerObjectIds: { paymentIntent: 'pi_transferred' },
    couponId: null, discountCents: 0, createdAt: legacyNow, paidAt: legacyNow,
  }));
  const { webhookDeps } = createLegacyCheckoutHarness();

  const result = await fulfillStripeWebhook(legacyTenant, {
    id: 'evt_refund_transferred', type: 'charge.refunded', objectId: 'ch_transferred', mode: 'live', livemode: true, checkoutSession: null,
    adjustment: { invoiceId: null, chargeId: 'ch_transferred', paymentIntentId: 'pi_transferred', refund: { full: true, amountRefundedCents: 2900, amountCents: 2900 } },
  }, {
    ...webhookDeps,
    paymentRefunds: createPaymentRefundRepository(db),
    paymentTransaction: createPaymentTransactionPort(db),
    processedPaymentEvents: createProcessedPaymentEventRepository(db),
  });

  expect(result).toEqual(ok({ processed: true }));
  const expiries = await db.select({ id: productGrants.id, expiresAt: productGrants.expiresAt }).from(productGrants)
    .where(and(eq(productGrants.tenantId, tenantId), sql`${productGrants.memberId} in ('receiver', 'bystander')`))
    .orderBy(productGrants.id);
  expect(expiries).toEqual([
    { id: 'grant-bystander-course', expiresAt: null },
    { id: 'grant-receiver-course', expiresAt: legacyNow },
    { id: 'grant-receiver-guide', expiresAt: null },
  ]);
});

it('ends access moved to a member when that member is refunded for the same product', async () => {
  const { db } = database;
  await db.insert(user).values({ id: 'second-holder', email: 'second-holder@example.test', name: 'Second holder' });
  await db.insert(members).values({ id: 'second-holder', tenantId, userId: 'second-holder', email: 'second-holder@example.test', createdAt: legacyNow });
  await db.insert(productGrants).values({
    id: 'grant-second-holder-course', tenantId, mode: 'live', memberId: 'second-holder', productId: 'course', source: 'manual',
    startsAt: legacyNow, expiresAt: null, transferredFromMemberId: 'buyer', createdAt: legacyNow,
  });
  await createOrderRepository(db).create(tenantId, orderSchema.parse({
    id: 'order-second-holder', tenantId, memberId: 'second-holder', productId: 'course', priceId: null, kind: 'one_time', status: 'paid',
    mode: 'live', amountCents: 2900, currency: 'PLN', provider: 'stripe', providerObjectIds: { paymentIntent: 'pi_second_holder' },
    couponId: null, discountCents: 0, createdAt: legacyNow, paidAt: legacyNow,
  }));
  const { webhookDeps } = createLegacyCheckoutHarness();

  const result = await fulfillStripeWebhook(legacyTenant, {
    id: 'evt_refund_second_holder', type: 'charge.refunded', objectId: 'ch_second_holder', mode: 'live', livemode: true, checkoutSession: null,
    adjustment: { invoiceId: null, chargeId: 'ch_second_holder', paymentIntentId: 'pi_second_holder', refund: { full: true, amountRefundedCents: 2900, amountCents: 2900 } },
  }, {
    ...webhookDeps,
    grants: createProductGrantRepository(db),
    paymentRefunds: createPaymentRefundRepository(db),
    paymentTransaction: createPaymentTransactionPort(db),
    processedPaymentEvents: createProcessedPaymentEventRepository(db),
  });

  expect(result).toEqual(ok({ processed: true }));
  expect(await db.select({ expiresAt: productGrants.expiresAt }).from(productGrants)
    .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.id, 'grant-second-holder-course')))).toEqual([{ expiresAt: legacyNow }]);
});

const seedHolders = async (...ids: string[]) => {
  const { db } = database;
  await db.insert(user).values(ids.map((id) => ({ id, email: `${id}@example.test`, name: id })));
  await db.insert(members).values(ids.map((id) => ({ id, tenantId, userId: id, email: `${id}@example.test`, createdAt: legacyNow })));
};

const paidOrder = (id: string, memberId: string) => createOrderRepository(database.db).create(tenantId, orderSchema.parse({
  id, tenantId, memberId, productId: 'course', priceId: null, kind: 'one_time', status: 'paid',
  mode: 'live', amountCents: 2900, currency: 'PLN', provider: 'stripe', providerObjectIds: { paymentIntent: `pi_${id}` },
  couponId: null, discountCents: 0, createdAt: legacyNow, paidAt: legacyNow,
}));

const courseGrant = (id: string, memberId: string, transferredFromMemberId: string | null) => database.db.insert(productGrants).values({
  id, tenantId, mode: 'live', memberId, productId: 'course', source: transferredFromMemberId === null ? 'stripe' : 'manual',
  startsAt: legacyNow, expiresAt: null, transferredFromMemberId, createdAt: legacyNow,
});

const refundOrder = (orderId: string) => {
  const { db } = database;
  const { webhookDeps } = createLegacyCheckoutHarness();
  return fulfillStripeWebhook(legacyTenant, {
    id: `evt_refund_${orderId}`, type: 'charge.refunded', objectId: `ch_${orderId}`, mode: 'live', livemode: true, checkoutSession: null,
    adjustment: { invoiceId: null, chargeId: `ch_${orderId}`, paymentIntentId: `pi_${orderId}`, refund: { full: true, amountRefundedCents: 2900, amountCents: 2900 } },
  }, {
    ...webhookDeps,
    grants: createProductGrantRepository(db),
    paymentRefunds: createPaymentRefundRepository(db),
    paymentTransaction: createPaymentTransactionPort(db),
    processedPaymentEvents: createProcessedPaymentEventRepository(db),
  });
};

const expiriesOf = async (...grantIds: string[]) => Object.fromEntries((await database.db
  .select({ id: productGrants.id, expiresAt: productGrants.expiresAt })
  .from(productGrants)
  .where(and(eq(productGrants.tenantId, tenantId), sql`${productGrants.id} in ${grantIds}`)))
  .map(({ id, expiresAt }) => [id, expiresAt]));

it.each([['first', 'second'], ['second', 'first']] as const)('ends the moved access first when the %s of two orders is refunded', async (refundedFirst, refundedLast) => {
  const origin = `two-orders-${refundedFirst}`;
  const receiver = `two-orders-${refundedFirst}-receiver`;
  await seedHolders(origin, receiver);
  await paidOrder(`${origin}-first`, origin);
  await paidOrder(`${origin}-second`, origin);
  await courseGrant(`grant-${origin}`, origin, null);
  await courseGrant(`grant-${receiver}`, receiver, origin);

  expect(await refundOrder(`${origin}-${refundedFirst}`)).toEqual(ok({ processed: true }));
  expect(await expiriesOf(`grant-${origin}`, `grant-${receiver}`)).toEqual({ [`grant-${origin}`]: null, [`grant-${receiver}`]: legacyNow });

  expect(await refundOrder(`${origin}-${refundedLast}`)).toEqual(ok({ processed: true }));
  expect(await expiriesOf(`grant-${origin}`, `grant-${receiver}`)).toEqual({ [`grant-${origin}`]: legacyNow, [`grant-${receiver}`]: legacyNow });
});

it('keeps moved access a remaining order pays for when the buyer holds no access of their own', async () => {
  await seedHolders('moved-away', 'moved-to');
  await paidOrder('moved-away-first', 'moved-away');
  await paidOrder('moved-away-second', 'moved-away');
  await courseGrant('grant-moved-to', 'moved-to', 'moved-away');

  expect(await refundOrder('moved-away-first')).toEqual(ok({ processed: true }));
  expect(await expiriesOf('grant-moved-to')).toEqual({ 'grant-moved-to': null });

  expect(await refundOrder('moved-away-second')).toEqual(ok({ processed: true }));
  expect(await expiriesOf('grant-moved-to')).toEqual({ 'grant-moved-to': legacyNow });
});

const ADOPTED_PERIOD_END = '2027-11-15T10:00:00.000Z';
const PREVIOUS_PERIOD_END = '2026-11-15T10:00:00.000Z';

it.each([
  { name: 'adoptedunpaid', given: 'was adopted unpaid', annualPaid: false, otherFails: false, ends: PREVIOUS_PERIOD_END, access: '2026-11-18T10:00:00.000Z' },
  { name: 'adoptedthenpaid', given: 'was adopted unpaid and paid since', annualPaid: true, otherFails: false, ends: ADOPTED_PERIOD_END, access: '2027-11-18T10:00:00.000Z' },
  { name: 'adoptedpaidotherfailed', given: 'was paid before an independent invoice failed', annualPaid: true, otherFails: true, ends: ADOPTED_PERIOD_END, access: '2027-11-18T10:00:00.000Z' },
])('ends paid access at the right date when an ended period is paid and the later stored one $given', async ({ name, annualPaid, otherFails, ends, access }) => {
  const { owner, grants } = await accessOwner(name, undefined);
  await database.db.update(products).set({ published: true }).where(eq(products.id, owner.productId));
  const f = await invoiceFixture(name, {}, owner);
  await database.db.delete(memberSubscriptions).where(eq(memberSubscriptions.providerSubscriptionId, f.providerSubscriptionId));
  const subscriptions = createMemberSubscriptionRepository(database.db);
  const stored = () => subscriptions.findByProviderSubscriptionId(tenantId, f.providerSubscriptionId);
  f.h.setNow('2026-11-15T11:00:00.000Z');
  expect(await m2mAdoptStripeSubscription(tenantId, {
    subscriptionId: f.providerSubscriptionId, memberId: owner.memberId, productId: owner.productId, allowEmailMismatch: true,
  }, {
    subscriptions, subscriptionAdoptionTransaction: createSubscriptionAdoptionTransaction(database.db),
    paymentSource: workspaceOnlyPaymentSource, clock: f.deps.clock, ids: f.deps.ids,
    stripeWebhookOwnership: createStripeWebhookOwnershipReader(database.db),
    payment: { retrieveStripeSubscription: async () => ok({
      id: f.providerSubscriptionId, status: 'past_due', currentPeriodEnd: ADOPTED_PERIOD_END, cancelAtPeriodEnd: false, customerId: `cus_${name}`,
      customerEmail: null, metadataTenantId: null, price: { id: `price_${name}`, amountCents: 29000, currency: 'PLN', interval: 'year', intervalCount: 1 },
    }) },
  })).toMatchObject({ ok: true, value: { subscriptionCreated: true, subscription: { status: 'past_due', currentPeriodEnd: ADOPTED_PERIOD_END } } });
  const annualPeriod = { periodStart: PREVIOUS_PERIOD_END, periodEnd: ADOPTED_PERIOD_END };
  const deliver = async (type: 'invoice.paid' | 'invoice.payment_failed', invoice: string, period: { periodStart?: string; periodEnd: string | null }) =>
    expect(await f.deliver(f.event(`evt_${name}_${invoice}_${type}`, type, `in_${name}_${invoice}`, period))).toEqual(ok({ processed: true }));
  await deliver('invoice.payment_failed', 'annual', annualPeriod);
  if (annualPaid) await deliver('invoice.paid', 'annual', annualPeriod);
  if (otherFails) await deliver('invoice.payment_failed', 'other', { periodEnd: null });
  expect((await stored())?.status).toBe(annualPaid && !otherFails ? 'active' : 'past_due');

  f.h.setNow('2026-11-16T10:00:00.000Z');
  await deliver('invoice.paid', 'previous', { periodStart: '2025-11-15T10:00:00.000Z', periodEnd: PREVIOUS_PERIOD_END });

  expect(await stored()).toMatchObject({ status: 'active', currentPeriodEnd: ends });
  expect(await grants()).toMatchObject([{ expiresAt: access }]);
});
