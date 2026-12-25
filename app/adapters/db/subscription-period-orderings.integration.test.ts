import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { memberSubscriptionSchema, ok } from '#core/domain/index.js';
import { fulfillStripeWebhook, m2mAdoptStripeSubscription, type PaymentWebhookEvent } from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyNow, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';
import { workspaceOnlyPaymentSource } from '#core/server/testing/payment-source-fake.js';

import { createPaymentTransactionPort } from './payment-transaction.js';
import { createMemberSubscriptionRepository, createPaymentRefundRepository, createProcessedPaymentEventRepository } from './repositories.js';
import { members, orders, productGrants, productPrices, products, tenants, user } from './schema.js';
import { createStripeWebhookOwnershipReader } from './stripe-webhook-ownership.js';
import { createSubscriptionAdoptionTransaction } from './subscription-adoption.js';
import { createTestDatabase } from './test-database-name.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
const tenantId = legacyTenant.id;
const productId = 'course';

beforeAll(async () => {
  database = await createTestDatabase('together_period_orderings', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  const { db } = database;
  await db.insert(tenants).values({ id: tenantId, slug: legacyTenant.slug, name: legacyTenant.name, createdAt: legacyNow });
  await db.insert(products).values({ id: productId, tenantId, type: 'course', slug: 'course', title: 'Course', description: '', published: true, priceCents: 2900, currency: 'PLN', createdAt: legacyNow });
  await db.insert(productPrices).values({ id: 'monthly', tenantId, productId, kind: 'recurring', interval: 'month', amountCents: 2900, currency: 'PLN', createdAt: legacyNow });
}, 60_000);
afterAll(async () => { await database?.close(); });

const day = (date: string): string => `${date}T10:00:00.000Z`;

interface Period { from?: string; to: string }
type Step = { on: string } & (
  | { paid: string; period: Period }
  | { failed: string }
  | { prorationPaid: string }
  | { partiallyRefunded: string }
  | { refunded: string }
  | { disputed: string }
  | { providerPeriodEnds: string }
  | { adoptedUnpaidUntil: string }
);

const invoiceEvent = (type: 'invoice.paid' | 'invoice.payment_failed', subscriptionId: string, invoice: string, over: Partial<NonNullable<PaymentWebhookEvent['invoice']>> = {}) => ({
  type, objectId: `in_${subscriptionId}_${invoice}`, checkoutSession: null,
  invoice: { subscriptionId, chargeId: `ch_${subscriptionId}_${invoice}`, paymentIntentId: null, amountCents: 2900, currency: 'PLN', periodEnd: null, ...over },
});

const adjustmentEvent = (type: 'charge.refunded' | 'charge.dispute.created', subscriptionId: string, invoice: string, amountRefundedCents: number) => ({
  type, objectId: `ch_${subscriptionId}_${invoice}`, checkoutSession: null,
  adjustment: {
    invoiceId: `in_${subscriptionId}_${invoice}`, chargeId: `ch_${subscriptionId}_${invoice}`, paymentIntentId: null,
    refund: type === 'charge.refunded' ? { full: amountRefundedCents === 2900, amountRefundedCents, amountCents: 2900 } : null,
  },
});

const eventFor = (step: Exclude<Step, { adoptedUnpaidUntil: string }>, subscriptionId: string): Omit<PaymentWebhookEvent, 'id'> => {
  if ('paid' in step) return invoiceEvent('invoice.paid', subscriptionId, step.paid, {
    periodEnd: day(step.period.to), ...(step.period.from === undefined ? {} : { periodStart: day(step.period.from) }),
  });
  if ('failed' in step) return invoiceEvent('invoice.payment_failed', subscriptionId, step.failed);
  if ('prorationPaid' in step) return invoiceEvent('invoice.paid', subscriptionId, step.prorationPaid, { renewsSubscription: false });
  if ('partiallyRefunded' in step) return adjustmentEvent('charge.refunded', subscriptionId, step.partiallyRefunded, 900);
  if ('refunded' in step) return adjustmentEvent('charge.refunded', subscriptionId, step.refunded, 2900);
  if ('disputed' in step) return adjustmentEvent('charge.dispute.created', subscriptionId, step.disputed, 2900);
  return {
    type: 'customer.subscription.updated', objectId: subscriptionId, checkoutSession: null, createdAt: day(step.on),
    subscription: { id: subscriptionId, status: 'active', cancelAtPeriodEnd: false, currentPeriodEnd: day(step.providerPeriodEnds), endedAt: null },
  };
};

let sequence = 0;

const accessAfter = async (steps: readonly Step[]) => {
  const { db } = database;
  sequence += 1;
  const memberId = `buyer-${sequence}`;
  const subscriptionId = `sub_ordering${sequence}`;
  await db.insert(user).values({ id: memberId, email: `${memberId}@example.test`, name: 'Buyer' });
  await db.insert(members).values({ id: memberId, tenantId, userId: memberId, email: `${memberId}@example.test`, createdAt: legacyNow });
  const subscriptions = createMemberSubscriptionRepository(db);
  await subscriptions.create(tenantId, memberSubscriptionSchema.parse({
    id: `subscription-${sequence}`, tenantId, memberId, productId, priceId: 'monthly', mode: 'live', provider: 'stripe', providerSubscriptionId: subscriptionId,
    status: 'active', currentPeriodEnd: day('2026-11-15'), cancelAtPeriodEnd: false, couponId: null, couponDiscountCents: 0, couponRecurringDuration: null,
    createdAt: legacyNow, updatedAt: legacyNow,
  }));
  const h = createLegacyCheckoutHarness();
  const deps = { ...h.webhookDeps, ids: { nextId: () => crypto.randomUUID() }, subscriptions, paymentRefunds: createPaymentRefundRepository(db),
    paymentTransaction: createPaymentTransactionPort(db), processedPaymentEvents: createProcessedPaymentEventRepository(db) };
  const adopt = (currentPeriodEnd: string) => m2mAdoptStripeSubscription(tenantId, { subscriptionId, memberId, productId, allowEmailMismatch: true }, {
    subscriptions, subscriptionAdoptionTransaction: createSubscriptionAdoptionTransaction(db),
    paymentSource: workspaceOnlyPaymentSource, clock: deps.clock, ids: deps.ids, stripeWebhookOwnership: createStripeWebhookOwnershipReader(db),
    payment: { retrieveStripeSubscription: async () => ok({
      id: subscriptionId, status: 'past_due', currentPeriodEnd, cancelAtPeriodEnd: false, customerId: `cus_${sequence}`,
      customerEmail: null, metadataTenantId: null, price: { id: 'price_monthly', amountCents: 2900, currency: 'PLN', interval: 'month', intervalCount: 1 },
    }) },
  });
  for (const [index, step] of steps.entries()) {
    h.setNow(day(step.on));
    if ('adoptedUnpaidUntil' in step) {
      expect(await adopt(day(step.adoptedUnpaidUntil))).toMatchObject({ ok: true });
      continue;
    }
    const event = { ...eventFor(step, subscriptionId), id: `evt_${subscriptionId}_${index}`, mode: 'live', livemode: true } as const;
    expect(await fulfillStripeWebhook(legacyTenant, event, deps)).toEqual(ok({ processed: true }));
    expect(await fulfillStripeWebhook(legacyTenant, event, deps)).toEqual(ok({ processed: false }));
  }
  const subscription = await subscriptions.findByProviderSubscriptionId(tenantId, subscriptionId);
  const [grant] = await db.select({ expiresAt: productGrants.expiresAt }).from(productGrants)
    .where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.memberId, memberId)));
  return { status: subscription?.status, periodEnds: subscription?.currentPeriodEnd, accessEnds: grant?.expiresAt };
};

const january = { from: '2026-12-15', to: '2027-01-15' };
const february = { from: '2027-01-15', to: '2027-02-15' };
const yearly = { from: '2026-12-15', to: '2027-12-15' };
const februaryPaid = { on: '2027-01-15', paid: 'february', period: february };
const januaryFailed = { on: '2027-01-16', failed: 'january' };
const januaryPaid = { on: '2027-01-20', paid: 'january', period: january };
const prorationPaid = { on: '2027-01-21', prorationPaid: 'proration' };
const februaryRefunded = { on: '2027-01-25', refunded: 'february' };
const februaryKept = { status: 'active', periodEnds: '2027-02-15', accessEnds: '2027-02-18' };
const endedByRefund = { periodEnds: '2027-01-15', accessEnds: '2027-01-25' };

const yearlyShortenedToFirstMonth: Step[] = [
  { on: '2026-12-15', paid: 'yearly', period: yearly },
  { on: '2026-12-20', paid: 'older', period: { from: '2026-11-15', to: '2026-12-15' } },
  { on: '2027-01-01', providerPeriodEnds: '2027-02-01' },
  { on: '2027-01-01', paid: 'first-month', period: { from: '2027-01-01', to: '2027-02-01' } },
];
const firstMonthKept = { status: 'active', periodEnds: '2027-02-01', accessEnds: '2027-02-04' };
const februaryPaidAgain = { on: '2027-01-21', paid: 'february-again', period: february };

const proratedOn = (on: string): Step => ({ on, prorationPaid: 'proration' });
const refundedOn = (on: string, refunded: string): Step => ({ on, refunded });
const olderThanYearlyPaid = (on: string): Step => ({ on, paid: 'older', period: { from: '2026-11-15', to: '2026-12-15' } });
const firstMonthPaidLate = (on: string): Step => ({ on, paid: 'first-month', period: { from: '2027-01-01', to: '2027-02-01' } });
const yearlyShortenedToSecondMonth: Step[] = [
  { on: '2026-12-15', paid: 'yearly', period: yearly },
  { on: '2027-01-01', failed: 'first-month' },
  { on: '2027-02-01', providerPeriodEnds: '2027-03-01' },
  { on: '2027-02-01', paid: 'second-month', period: { from: '2027-02-01', to: '2027-03-01' } },
];
const lastMonthOfYearPaid: Step[] = [
  { on: '2026-12-15', paid: 'yearly', period: yearly },
  { on: '2027-10-15', failed: 'october' },
  { on: '2027-11-15', paid: 'november', period: { from: '2027-11-15', to: '2027-12-15' } },
];
const octoberPaidLate = (on: string): Step => ({ on, paid: 'october', period: { from: '2027-10-15', to: '2027-11-15' } });
const yearlyReplacedByFirstMonth: Step[] = [
  { on: '2026-12-15', paid: 'yearly', period: yearly },
  { on: '2027-01-01', providerPeriodEnds: '2027-02-01' },
  firstMonthPaidLate('2027-01-01'),
  proratedOn('2027-01-02'),
];

const orderings: { ordering: string; steps: Step[]; ends: { status: string; periodEnds: string; accessEnds: string } }[] = [
  { ordering: 'an older renewal paid after a newer one', steps: [februaryPaid, januaryPaid], ends: februaryKept },
  { ordering: 'an older renewal that failed first, paid after a newer one', steps: [{ ...januaryFailed, on: '2027-01-14' }, februaryPaid, januaryPaid], ends: februaryKept },
  { ordering: 'an older renewal whose failure arrives after the newer payment', steps: [februaryPaid, januaryFailed, januaryPaid], ends: februaryKept },
  { ordering: 'an older renewal after a partial refund of the newer one', steps: [februaryPaid, { on: '2027-01-18', partiallyRefunded: 'february' }, januaryPaid], ends: februaryKept },
  { ordering: 'a partial refund of the newer renewal after the older one', steps: [februaryPaid, januaryPaid, { on: '2027-01-25', partiallyRefunded: 'february' }], ends: februaryKept },

  { ordering: 'a full refund of the newer renewal', steps: [februaryPaid, januaryPaid, februaryRefunded], ends: { status: 'active', ...endedByRefund } },
  { ordering: 'a dispute of the newer renewal', steps: [februaryPaid, januaryPaid, { on: '2027-01-25', disputed: 'february' }], ends: { status: 'active', ...endedByRefund } },
  { ordering: 'a full refund of the newer renewal when the older failure arrived after its payment', steps: [februaryPaid, januaryFailed, januaryPaid, februaryRefunded], ends: { status: 'active', ...endedByRefund } },
  { ordering: 'a dispute of the newer renewal when the older failure arrived after its payment', steps: [februaryPaid, januaryFailed, januaryPaid, { on: '2027-01-25', disputed: 'february' }], ends: { status: 'active', ...endedByRefund } },
  { ordering: 'a full refund of the newer renewal when the older failure came first', steps: [{ ...januaryFailed, on: '2027-01-14' }, februaryPaid, januaryPaid, februaryRefunded], ends: { status: 'canceled', ...endedByRefund } },
  { ordering: 'a full refund of the newer renewal after a paid proration', steps: [februaryPaid, januaryPaid, prorationPaid, februaryRefunded], ends: { status: 'active', ...endedByRefund } },
  { ordering: 'a dispute of the newer renewal after a paid proration', steps: [februaryPaid, januaryPaid, prorationPaid, { on: '2027-01-25', disputed: 'february' }], ends: { status: 'active', ...endedByRefund } },
  { ordering: 'a full refund of the newer renewal before the older one is paid', steps: [februaryPaid, januaryFailed, { on: '2027-01-18', refunded: 'february' }, januaryPaid], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-01-18' } },
  { ordering: 'a full refund of the older renewal that failed first', steps: [{ ...januaryFailed, on: '2027-01-14' }, februaryPaid, januaryPaid, { on: '2027-01-25', refunded: 'january' }], ends: februaryKept },
  { ordering: 'a full refund of the newer renewal after the next one is paid', steps: [februaryPaid, januaryPaid, { on: '2027-02-15', paid: 'march', period: { from: '2027-02-15', to: '2027-03-15' } }, { on: '2027-02-20', refunded: 'february' }], ends: { status: 'active', periodEnds: '2027-03-15', accessEnds: '2027-03-18' } },
  { ordering: 'a full refund of the newer renewal after two older ones', steps: [februaryPaid, { on: '2027-01-18', paid: 'december', period: { from: '2026-11-15', to: '2026-12-15' } }, januaryPaid, februaryRefunded], ends: { status: 'active', ...endedByRefund } },

  { ordering: 'a full refund of a yearly payment shortened to the paid month', steps: [...yearlyShortenedToFirstMonth, { on: '2027-01-05', refunded: 'yearly' }], ends: firstMonthKept },
  { ordering: 'a dispute of a yearly payment shortened to the paid month', steps: [...yearlyShortenedToFirstMonth, { on: '2027-01-05', disputed: 'yearly' }], ends: firstMonthKept },
  { ordering: 'full refunds of the shortened yearly payment and then of the paid month', steps: [...yearlyShortenedToFirstMonth, { on: '2027-01-05', refunded: 'yearly' }, { on: '2027-01-06', refunded: 'first-month' }], ends: { status: 'canceled', periodEnds: '2026-12-15', accessEnds: '2027-01-06' } },
  { ordering: 'full refunds of the paid month and then of the shortened yearly payment', steps: [...yearlyShortenedToFirstMonth, { on: '2027-01-04', prorationPaid: 'proration' }, { on: '2027-01-05', refunded: 'first-month' }, { on: '2027-01-06', refunded: 'yearly' }], ends: { status: 'active', periodEnds: '2026-12-15', accessEnds: '2027-01-06' } },
  { ordering: 'a full refund of the keeper of a period paid twice', steps: [februaryPaid, januaryPaid, februaryPaidAgain, februaryRefunded], ends: februaryKept },
  { ordering: 'full refunds of a period paid twice, keeper first', steps: [februaryPaid, januaryPaid, februaryPaidAgain, prorationPaid, { on: '2027-01-24', refunded: 'february' }, { on: '2027-01-25', refunded: 'february-again' }], ends: { status: 'active', ...endedByRefund } },
  { ordering: 'full refunds of a period paid twice, keeper last', steps: [februaryPaid, januaryPaid, februaryPaidAgain, prorationPaid, { on: '2027-01-24', refunded: 'february-again' }, { on: '2027-01-25', refunded: 'february' }], ends: { status: 'active', ...endedByRefund } },
  { ordering: 'a dispute of a refunded renewal whose period was paid again', steps: [februaryPaid, januaryPaid, { on: '2027-01-20', refunded: 'february' }, februaryPaidAgain, { on: '2027-01-25', disputed: 'february' }], ends: februaryKept },

  { ordering: 'a full refund of the newer month while the replaced yearly payment shares its shortened end', steps: [...yearlyShortenedToSecondMonth, firstMonthPaidLate('2027-02-05'), proratedOn('2027-02-06'), refundedOn('2027-02-10', 'second-month')], ends: { status: 'active', periodEnds: '2027-02-01', accessEnds: '2027-02-10' } },
  { ordering: 'an older month paid after the refund of the newer one, with a replaced yearly payment through the shortened end', steps: [...yearlyShortenedToSecondMonth, proratedOn('2027-02-06'), refundedOn('2027-02-10', 'second-month'), firstMonthPaidLate('2027-02-11')], ends: { status: 'active', periodEnds: '2027-02-01', accessEnds: '2027-02-04' } },
  { ordering: 'a full refund of the last month that ends with the replaced yearly payment', steps: [...lastMonthOfYearPaid, octoberPaidLate('2027-11-20'), proratedOn('2027-11-21'), refundedOn('2027-11-25', 'november')], ends: { status: 'active', periodEnds: '2027-11-15', accessEnds: '2027-11-25' } },
  { ordering: 'an older month paid after the refund of the last one that ends with the replaced yearly payment', steps: [...lastMonthOfYearPaid, proratedOn('2027-11-21'), refundedOn('2027-11-25', 'november'), octoberPaidLate('2027-11-26')], ends: { status: 'active', periodEnds: '2027-11-15', accessEnds: '2027-11-18' } },
  { ordering: 'a full refund of the month that replaced a yearly payment, after a renewal older than both', steps: [...yearlyReplacedByFirstMonth, olderThanYearlyPaid('2027-01-05'), refundedOn('2027-01-07', 'first-month')], ends: { status: 'active', periodEnds: '2026-12-15', accessEnds: '2027-01-07' } },
  { ordering: 'a renewal older than a yearly payment, after a full refund of the month that replaced it', steps: [...yearlyReplacedByFirstMonth, refundedOn('2027-01-05', 'first-month'), olderThanYearlyPaid('2027-01-07')], ends: { status: 'active', periodEnds: '2026-12-15', accessEnds: '2026-12-18' } },

  {
    ordering: 'an ended monthly renewal after a change from yearly billing and a repeated unpaid adoption', steps: [
      { on: '2026-12-15', paid: 'yearly', period: yearly },
      { on: '2027-01-01', paid: 'first-month', period: { from: '2027-01-01', to: '2027-02-01' } },
      { on: '2027-02-01', failed: 'second-month' }, { on: '2027-03-01', failed: 'third-month' },
      { on: '2027-03-01', adoptedUnpaidUntil: '2027-04-01' },
      { on: '2027-03-02', paid: 'second-month', period: { from: '2027-02-01', to: '2027-03-01' } },
    ], ends: { status: 'active', periodEnds: '2027-03-01', accessEnds: '2027-03-04' },
  },
  {
    ordering: 'a first monthly payment processed after its period ended', steps: [
      { on: '2026-12-15', paid: 'yearly', period: yearly },
      { on: '2027-02-02', paid: 'first-month', period: { from: '2027-01-01', to: '2027-02-01' } },
    ], ends: { status: 'active', periodEnds: '2027-02-01', accessEnds: '2027-02-04' },
  },
  {
    ordering: 'an older monthly renewal after a change to yearly billing', steps: [
      { on: '2027-01-15', paid: 'yearly', period: { from: '2027-01-15', to: '2028-01-15' } }, januaryPaid,
    ], ends: { status: 'active', periodEnds: '2028-01-15', accessEnds: '2028-01-18' },
  },
  {
    ordering: 'an older renewal after the provider shortened the paid period', steps: [
      februaryPaid, { on: '2027-01-16', providerPeriodEnds: '2027-02-10' }, januaryPaid,
    ], ends: { status: 'active', periodEnds: '2027-02-10', accessEnds: '2027-02-18' },
  },
  {
    ordering: 'a full refund of a renewal whose period the provider shortened', steps: [
      februaryPaid, { on: '2027-01-16', providerPeriodEnds: '2027-02-10' }, januaryPaid, februaryRefunded,
    ], ends: { status: 'active', ...endedByRefund },
  },

  { ordering: 'an older renewal after an unpaid adoption', steps: [{ on: '2027-01-15', adoptedUnpaidUntil: '2027-02-15' }, januaryPaid], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-01-18' } },
  { ordering: 'an older renewal after a paid period and a repeated unpaid adoption', steps: [februaryPaid, { on: '2027-02-15', adoptedUnpaidUntil: '2027-03-15' }, { ...januaryPaid, on: '2027-02-16' }], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-01-18' } },
  { ordering: 'a renewal without a period start after a newer one', steps: [februaryPaid, { ...januaryPaid, period: { to: january.to } }], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-01-18' } },
  { ordering: 'an older renewal after a newer one without a period start', steps: [{ ...februaryPaid, period: { to: february.to } }, januaryPaid], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-01-18' } },
  { ordering: 'a shorter period with the same start', steps: [{ ...februaryPaid, period: { from: january.from, to: february.to } }, januaryPaid], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-01-18' } },
];

it.each(orderings)('ends the paid period and the access at the right date after $ordering', async ({ steps, ends }) => {
  expect(await accessAfter(steps)).toEqual({ status: ends.status, periodEnds: day(ends.periodEnds), accessEnds: day(ends.accessEnds) });
});

const heldBackInvoices = async (): Promise<Record<string, string | undefined>> => {
  const rows = await database.db.select({ id: orders.id, references: orders.providerObjectIds }).from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.memberId, `buyer-${sequence}`)));
  const invoiceName = (references: Record<string, string>) => references['invoice']?.split('_').at(-1) ?? '';
  const invoiceByOrder = new Map(rows.map(({ id, references }) => [id, invoiceName(references)]));
  return Object.fromEntries(rows.flatMap(({ references }) => {
    const keeper = references['periodHeldBackBy'];
    return keeper === undefined ? [] : [[invoiceName(references), invoiceByOrder.get(keeper)]];
  }));
};

it('moves three invoices held back by one order together and returns to the one paid last', async () => {
  const march = { from: '2027-02-15', to: '2027-03-15' };
  const marchKept = { status: 'active', periodEnds: day('2027-03-15'), accessEnds: day('2027-03-18') };
  const heldBackByMarch: Step[] = [
    { on: '2027-02-15', paid: 'march', period: march },
    olderThanYearlyPaid('2027-02-16'),
    { on: '2027-02-17', paid: 'february', period: february },
    { on: '2027-02-18', paid: 'january', period: january },
  ];
  expect(await accessAfter(heldBackByMarch)).toEqual(marchKept);
  expect(await heldBackInvoices()).toEqual({ older: 'march', february: 'march', january: 'march' });

  const marchRefundedAfterSecondPayment: Step[] = [
    ...heldBackByMarch, { on: '2027-02-19', paid: 'march-again', period: march }, proratedOn('2027-02-19'), refundedOn('2027-02-20', 'march'),
  ];
  expect(await accessAfter(marchRefundedAfterSecondPayment)).toEqual(marchKept);
  expect(await heldBackInvoices()).toEqual({ older: 'march-again', february: 'march-again', january: 'march-again' });

  expect(await accessAfter([...marchRefundedAfterSecondPayment, refundedOn('2027-02-21', 'march-again')]))
    .toEqual({ status: 'active', periodEnds: day(january.to), accessEnds: day('2027-02-21') });
  expect(await heldBackInvoices()).toEqual({});
});
