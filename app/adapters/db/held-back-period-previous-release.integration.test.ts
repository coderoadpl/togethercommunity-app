import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  memberSubscriptionSchema, ok, ORDER_HELD_BACK_GRANT_REVISION_KEY, ORDER_HELD_BACK_PERIOD_END_KEY, ORDER_PAID_PERIOD_END_KEY, ORDER_PAID_PERIOD_START_KEY, type Order,
} from '#core/domain/index.js';
import { fulfillStripeWebhook, type PaymentTransactionPort, type PaymentWebhookEvent } from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyNow, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';

import { createPaymentTransactionPort } from './payment-transaction.js';
import {
  createMemberSubscriptionRepository, createPaymentRefundRepository, createProcessedPaymentEventRepository,
} from './repositories.js';
import { members, memberSubscriptions, orderChanges, orders, productGrants, productPrices, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const { readFileSync } = process.getBuiltinModule('node:fs');
const { join } = process.getBuiltinModule('node:path');

const tenantId = legacyTenant.id;
const productId = 'course';
const day = (date: string) => `${date}T00:00:00.000Z`;
const january = { periodStart: day('2026-12-15'), periodEnd: day('2027-01-15') };
const february = { periodStart: day('2027-01-15'), periodEnd: day('2027-02-15') };
const KEPT_PERIOD_WITH_GRACE = day('2027-02-18');

const documentedStatement = (start: string): string => readFileSync(join(process.cwd(), 'docs/migration-release-classes.md'), 'utf8')
  .split('```sql\n').slice(1).map((block) => block.split('```')[0] ?? '')
  .find((block) => block.startsWith(start) && block.includes(ORDER_HELD_BACK_PERIOD_END_KEY)) ?? '';

const PAID_PERIOD_KEYS: readonly string[] = [ORDER_PAID_PERIOD_START_KEY, ORDER_PAID_PERIOD_END_KEY, ORDER_HELD_BACK_PERIOD_END_KEY, ORDER_HELD_BACK_GRANT_REVISION_KEY];

const withoutPaidPeriod = <Row extends Pick<Order, 'providerObjectIds'>>(order: Row): Row => ({
  ...order,
  providerObjectIds: Object.fromEntries(Object.entries(order.providerObjectIds).filter(([key]) => !PAID_PERIOD_KEYS.includes(key))),
});

const previousReleaseTransaction = (current: PaymentTransactionPort): PaymentTransactionPort => ({
  run: (operation, settledTenantId) => current.run((deps) => operation({
    ...deps,
    paymentRefunds: {
      ...deps.paymentRefunds,
      findOrderWithPaidPeriod: async () => null,
      recordPaidPeriod: async () => {},
    },
  }), settledTenantId),
});

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_held_back_previous', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  const { db } = database;
  await db.insert(tenants).values({ id: tenantId, slug: legacyTenant.slug, name: legacyTenant.name, createdAt: legacyNow });
  await db.insert(products).values({ id: productId, tenantId, type: 'course', slug: 'course', title: 'Course', description: '', published: true, priceCents: 2900, currency: 'PLN', createdAt: legacyNow });
  await db.insert(productPrices).values({ id: 'monthly', tenantId, productId, kind: 'recurring', interval: 'month', amountCents: 2900, currency: 'PLN', createdAt: legacyNow });
}, 60_000);
afterAll(async () => { await database?.close(); });

const paid = (subscriptionId: string, invoice: string, period: typeof january): Omit<PaymentWebhookEvent, 'id'> => ({
  type: 'invoice.paid', objectId: `in_${subscriptionId}_${invoice}`, checkoutSession: null,
  invoice: { subscriptionId, chargeId: `ch_${subscriptionId}_${invoice}`, paymentIntentId: null, amountCents: 2900, currency: 'PLN', ...period },
});

const withdrawn = (type: 'charge.refunded' | 'charge.dispute.created', subscriptionId: string, invoice: string): Omit<PaymentWebhookEvent, 'id'> => ({
  type, objectId: `ch_${subscriptionId}_${invoice}`, checkoutSession: null,
  adjustment: {
    invoiceId: `in_${subscriptionId}_${invoice}`, chargeId: `ch_${subscriptionId}_${invoice}`, paymentIntentId: null,
    refund: type === 'charge.refunded' ? { full: true, amountRefundedCents: 2900, amountCents: 2900 } : null,
  },
});

const providerUpdate = (subscriptionId: string, at: string, currentPeriodEnd: string): Omit<PaymentWebhookEvent, 'id'> => ({
  type: 'customer.subscription.updated', objectId: subscriptionId, checkoutSession: null, createdAt: at,
  subscription: { id: subscriptionId, status: 'active', cancelAtPeriodEnd: false, currentPeriodEnd, endedAt: null },
});

const holdJanuaryBack = async (key: string) => {
  const { db } = database;
  const memberId = `buyer-${key}`;
  const subscriptionId = `sub_${key}`;
  await db.insert(user).values({ id: memberId, email: `${memberId}@example.test`, name: 'Buyer' });
  await db.insert(members).values({ id: memberId, tenantId, userId: memberId, email: `${memberId}@example.test`, createdAt: legacyNow });
  const subscriptions = createMemberSubscriptionRepository(db);
  await subscriptions.create(tenantId, memberSubscriptionSchema.parse({
    id: `subscription-${key}`, tenantId, memberId, productId, priceId: 'monthly', mode: 'live', provider: 'stripe', providerSubscriptionId: subscriptionId,
    status: 'active', currentPeriodEnd: day('2026-12-15'), cancelAtPeriodEnd: false, couponId: null, couponDiscountCents: 0, couponRecurringDuration: null,
    createdAt: legacyNow, updatedAt: legacyNow,
  }));
  const harness = createLegacyCheckoutHarness();
  const currentTransaction = createPaymentTransactionPort(db);
  const processed = async (on: string, id: string, event: Omit<PaymentWebhookEvent, 'id'>, paymentTransaction: PaymentTransactionPort) => {
    harness.setNow(on);
    return fulfillStripeWebhook(legacyTenant, { ...event, id: `evt_${key}_${id}`, mode: 'live', livemode: true }, {
      ...harness.webhookDeps, ids: { nextId: () => crypto.randomUUID() }, subscriptions, paymentRefunds: createPaymentRefundRepository(db),
      paymentTransaction, processedPaymentEvents: createProcessedPaymentEventRepository(db),
    });
  };
  const current = (on: string, id: string, event: Omit<PaymentWebhookEvent, 'id'>) => processed(on, id, event, currentTransaction);
  const previous = (on: string, id: string, event: Omit<PaymentWebhookEvent, 'id'>) => processed(on, id, event, previousReleaseTransaction(currentTransaction));

  expect(await current(day('2027-01-15'), 'february', paid(subscriptionId, 'february', february))).toEqual(ok({ processed: true }));
  expect(await current(day('2027-01-20'), 'january', paid(subscriptionId, 'january', january))).toEqual(ok({ processed: true }));

  const accessEnds = async () => {
    const [grant] = await db.select({ expiresAt: productGrants.expiresAt }).from(productGrants)
      .where(eq(productGrants.memberId, memberId));
    return grant?.expiresAt;
  };
  return { memberId, subscriptionId, current, previous, accessEnds };
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const listed = async (): Promise<unknown[]> => {
  const result: unknown = await database.db.execute(sql.raw(documentedStatement('SELECT')));
  if (!isRecord(result) || !Array.isArray(result['rows'])) throw new Error('Missing query rows');
  return result['rows'];
};

const storedRows = async () => ({
  subscriptions: await database.db.select().from(memberSubscriptions).orderBy(memberSubscriptions.id),
  grants: await database.db.select().from(productGrants).orderBy(productGrants.id),
  orders: await database.db.select().from(orders).orderBy(orders.id),
});

describe('the previous release on an order that holds an older period back', () => {
  it.each([
    { event: 'a full refund', key: 'refunded', orderStatus: 'refunded', handled: withdrawn('charge.refunded', 'sub_refunded', 'february') },
    { event: 'a dispute', key: 'disputed', orderStatus: 'refunded', handled: withdrawn('charge.dispute.created', 'sub_disputed', 'february') },
    { event: 'an earlier end from the provider', key: 'shortened', orderStatus: 'paid', handled: providerUpdate('sub_shortened', day('2027-01-25'), day('2027-02-01')) },
  ])('leaves the access until the kept period and its grace days end after $event', async ({ key, orderStatus, handled }) => {
    const { memberId, current, previous, accessEnds } = await holdJanuaryBack(key);

    expect(await previous(day('2027-01-25'), 'handled', handled)).toEqual(ok({ processed: true }));
    expect(await current(day('2027-01-26'), 'handled', handled)).toEqual(ok({ processed: false }));

    expect(await accessEnds()).toBe(KEPT_PERIOD_WITH_GRACE);
    expect(await listed()).toContainEqual({
      workspace: legacyTenant.slug, mode: 'live', member: memberId, product: productId, order_id: expect.any(String), order_status: orderStatus,
      held_back_end: january.periodEnd, kept_end: february.periodEnd, access_end: KEPT_PERIOD_WITH_GRACE,
    });
  });

  it('lists an order whose held back end is not a date', async () => {
    const { memberId } = await holdJanuaryBack('malformed');
    await database.db.update(orders)
      .set({ providerObjectIds: sql`jsonb_set(${orders.providerObjectIds}, '{heldBackPeriodEnd}', '"unknown"')` })
      .where(sql`${orders.memberId} = ${memberId} AND ${orders.providerObjectIds} ? 'heldBackPeriodEnd'`);

    expect(await listed()).toContainEqual(expect.objectContaining({ member: memberId, held_back_end: 'unknown' }));
  });

  it.each(['null', '1'])('cannot read an order whose held back end is the JSON value %s', async (value) => {
    const { memberId, subscriptionId, current } = await holdJanuaryBack(`json-${value}`);
    await database.db.update(orders)
      .set({ providerObjectIds: sql`jsonb_set(${orders.providerObjectIds}, '{heldBackPeriodEnd}', ${value}::jsonb)` })
      .where(sql`${orders.memberId} = ${memberId} AND ${orders.providerObjectIds} ? 'heldBackPeriodEnd'`);
    expect(await current(day('2027-01-25'), 'refunded', withdrawn('charge.refunded', subscriptionId, 'february')))
      .toMatchObject({ ok: false, error: { code: 'internal', message: expect.stringContaining('heldBackPeriodEnd') } });
  });

  it('leaves no record that ends paid access once the four keys are removed', async () => {
    const { subscriptionId, current, previous, accessEnds } = await holdJanuaryBack('removed');
    expect(await previous(day('2027-01-22'), 'replacement', paid(subscriptionId, 'replacement', february))).toEqual(ok({ processed: true }));
    const before = await storedRows();
    const recorded = before.orders.filter((order) => Object.keys(order.providerObjectIds).some((key) => PAID_PERIOD_KEYS.includes(key)));
    const changesBefore = await database.db.$count(orderChanges);

    await database.db.execute(sql.raw(documentedStatement('UPDATE')));

    expect(await storedRows()).toEqual({ ...before, orders: before.orders.map(withoutPaidPeriod) });
    expect(await listed()).toEqual([]);
    expect(await database.db.$count(orderChanges) - changesBefore).toBe(recorded.length);
    expect(await current(day('2027-01-25'), 'refunded', withdrawn('charge.refunded', subscriptionId, 'february'))).toEqual(ok({ processed: true }));
    expect(await accessEnds()).toBe(KEPT_PERIOD_WITH_GRACE);
  });
});
