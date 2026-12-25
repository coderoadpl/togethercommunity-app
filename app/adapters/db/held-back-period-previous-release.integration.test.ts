import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { memberSubscriptionSchema, ok, ORDER_HELD_BACK_PERIOD_END_KEY, type Order } from '#core/domain/index.js';
import { fulfillStripeWebhook, revokeGrant, type Ctx, type PaymentTransactionPort, type PaymentWebhookEvent } from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyNow, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';

import { createPaymentTransactionPort } from './payment-transaction.js';
import {
  createMemberSubscriptionRepository, createPaymentRefundRepository, createProcessedPaymentEventRepository, createProductGrantRepository,
} from './repositories.js';
import { members, productGrants, productPrices, products, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const { readFileSync } = process.getBuiltinModule('node:fs');
const { join } = process.getBuiltinModule('node:path');

const tenantId = legacyTenant.id;
const productId = 'course';
const day = (date: string) => `${date}T00:00:00.000Z`;
const january = { periodStart: day('2026-12-15'), periodEnd: day('2027-01-15') };
const february = { periodStart: day('2027-01-15'), periodEnd: day('2027-02-15') };
const REPAIRED = day('2027-01-26');

const documentedQuery = readFileSync(join(process.cwd(), 'docs/migration-release-classes.md'), 'utf8')
  .split('```sql\n').slice(1).map((block) => block.split('```')[0] ?? '').find((block) => block.includes(ORDER_HELD_BACK_PERIOD_END_KEY)) ?? '';

const staff: Ctx = {
  identity: {
    userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null,
    tenantAccess: 'staff', tenantId, tenantSlug: legacyTenant.slug, tenantName: legacyTenant.name, staffRole: 'owner',
    memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  },
  capabilities: ['member:grant:write'],
};

const withoutHeldBackPeriod = (order: Order | null): Order | null => order === null ? null : {
  ...order,
  providerObjectIds: Object.fromEntries(Object.entries(order.providerObjectIds).filter(([key]) => key !== ORDER_HELD_BACK_PERIOD_END_KEY)),
};

const previousReleaseTransaction = (current: PaymentTransactionPort): PaymentTransactionPort => ({
  run: (operation, settledTenantId) => current.run((deps) => operation({
    ...deps,
    paymentRefunds: {
      ...deps.paymentRefunds,
      findOrderByProviderObjectIds: async (...query) => withoutHeldBackPeriod(await deps.paymentRefunds.findOrderByProviderObjectIds(...query)),
      findOrderWithPaidPeriod: async (...query) => withoutHeldBackPeriod(await deps.paymentRefunds.findOrderWithPaidPeriod(...query)),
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
      .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.memberId, memberId)));
    return grant?.expiresAt;
  };
  return { subscriptionId, current, previous, accessEnds };
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const listedByDocumentedQuery = async (subscriptionId: string, on: string) => {
  const result: unknown = await database.db.execute(sql.raw(documentedQuery.replaceAll('now()', `'${on}'::timestamptz`)));
  if (!isRecord(result) || !Array.isArray(result['rows'])) throw new Error('Missing query rows');
  const rows: unknown[] = result['rows'];
  return rows.filter(isRecord).find((row) => row['subscription'] === subscriptionId);
};

const endAccessAsStaff = async (grantId: unknown) => {
  expect(await revokeGrant(staff, { grantId: String(grantId) }, {
    grants: createProductGrantRepository(database.db), clock: { nowIso: () => REPAIRED },
  })).toEqual(ok({ grantId, expiresAt: REPAIRED }));
};

const heldBack = {
  workspace: legacyTenant.slug, mode: 'live', order_status: 'paid', held_back_end: january.periodEnd,
  recorded_end: february.periodEnd, stored_end: february.periodEnd, access_end: day('2027-02-18'), needs_repair: false,
};

describe('the previous release on an order that holds an older period back', () => {
  it.each([
    { event: 'full refund', type: 'charge.refunded', key: 'refunded' },
    { event: 'dispute', type: 'charge.dispute.created', key: 'disputed' },
  ] as const)('leaves the access after a $event until staff end it', async ({ type, key }) => {
    const { subscriptionId, current, previous, accessEnds } = await holdJanuaryBack(key);
    expect(await listedByDocumentedQuery(subscriptionId, day('2027-01-24'))).toMatchObject(heldBack);

    const event = withdrawn(type, subscriptionId, 'february');
    expect(await previous(day('2027-01-25'), 'withdrawn', event)).toEqual(ok({ processed: true }));
    expect(await current(REPAIRED, 'withdrawn', event)).toEqual(ok({ processed: false }));
    expect(await accessEnds()).toBe(day('2027-02-18'));

    const listed = await listedByDocumentedQuery(subscriptionId, REPAIRED);
    expect(listed).toMatchObject({ ...heldBack, order_status: 'refunded', needs_repair: true });
    await endAccessAsStaff(listed?.['grant_id']);

    expect(await accessEnds()).toBe(REPAIRED);
    expect(await listedByDocumentedQuery(subscriptionId, day('2027-01-27'))).toMatchObject({ needs_repair: false });
    expect(await current(day('2027-01-27'), 'updated', providerUpdate(subscriptionId, day('2027-01-27'), february.periodEnd))).toEqual(ok({ processed: true }));
    expect(await accessEnds()).toBe(REPAIRED);
  });

  it('leaves the access after an earlier period end from the provider until staff end it', async () => {
    const { subscriptionId, previous, accessEnds } = await holdJanuaryBack('shortened');

    expect(await previous(day('2027-01-25'), 'updated', providerUpdate(subscriptionId, day('2027-01-25'), day('2027-02-01')))).toEqual(ok({ processed: true }));
    expect(await accessEnds()).toBe(day('2027-02-18'));

    const listed = await listedByDocumentedQuery(subscriptionId, REPAIRED);
    expect(listed).toMatchObject({ ...heldBack, stored_end: day('2027-02-01'), needs_repair: true });
    await endAccessAsStaff(listed?.['grant_id']);
    expect(await accessEnds()).toBe(REPAIRED);
  });

  it('has nothing to repair when the current release handles the refund', async () => {
    const { subscriptionId, current, accessEnds } = await holdJanuaryBack('current');

    expect(await current(day('2027-01-25'), 'refunded', withdrawn('charge.refunded', subscriptionId, 'february'))).toEqual(ok({ processed: true }));

    expect(await accessEnds()).toBe(day('2027-01-25'));
    expect(await listedByDocumentedQuery(subscriptionId, REPAIRED)).toBeUndefined();
  });
});
