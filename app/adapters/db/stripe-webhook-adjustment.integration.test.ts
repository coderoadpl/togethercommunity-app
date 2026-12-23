import { and, eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { err, internal, memberSubscriptionSchema, ok, orderSchema } from '#core/domain/index.js';
import { fulfillStripeWebhook, type PaymentProvider, type PaymentWebhookEvent } from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyNow, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';

import { createPaymentTransactionPort } from './payment-transaction.js';
import {
  createMemberSubscriptionRepository,
  createOrderRepository,
  createPaymentRefundRepository,
  createProcessedPaymentEventRepository,
  createProductGrantRepository,
} from './repositories.js';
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

it('revokes access moved away from the refunded buyer and nothing the buyer never held', async () => {
  const { db } = database;
  await db.insert(user).values([
    { id: 'receiver', email: 'receiver@example.test', name: 'Receiver' },
    { id: 'bystander', email: 'bystander@example.test', name: 'Bystander' },
  ]);
  await db.insert(members).values([
    { id: 'receiver', tenantId, userId: 'receiver', email: 'receiver@example.test', createdAt: legacyNow },
    { id: 'bystander', tenantId, userId: 'bystander', email: 'bystander@example.test', createdAt: legacyNow },
  ]);
  await db.insert(products).values({ id: 'guide', tenantId, type: 'course', slug: 'guide', title: 'Guide', description: '', priceCents: 900, currency: 'PLN', createdAt: legacyNow });
  const window = { tenantId, mode: 'live', startsAt: legacyNow, createdAt: legacyNow } as const;
  await db.insert(productGrants).values([
    { ...window, id: 'grant-buyer-course', memberId: 'buyer', productId: 'course', source: 'stripe', expiresAt: legacyNow },
    { ...window, id: 'grant-receiver-course', memberId: 'receiver', productId: 'course', source: 'manual', expiresAt: null, transferredFromMemberId: 'buyer' },
    { ...window, id: 'grant-receiver-guide', memberId: 'receiver', productId: 'guide', source: 'manual', expiresAt: null, transferredFromMemberId: 'buyer' },
    { ...window, id: 'grant-bystander-course', memberId: 'bystander', productId: 'course', source: 'stripe', expiresAt: null },
  ]);
  await createOrderRepository(db).create(tenantId, orderSchema.parse({
    id: 'order-transferred', tenantId, memberId: 'buyer', productId: 'course', priceId: null, kind: 'one_time', status: 'paid',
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
