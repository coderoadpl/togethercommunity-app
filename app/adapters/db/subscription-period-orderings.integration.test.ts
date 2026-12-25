import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { memberSubscriptionSchema, ok } from '#core/domain/index.js';
import { fulfillStripeWebhook, grantProductToMember, m2mAdoptStripeSubscription, type Ctx, type PaymentWebhookEvent } from '#core/server/index.js';
import { createLegacyCheckoutHarness, legacyNow, legacyTenant } from '#core/server/testing/legacy-checkout-harness.js';
import { workspaceOnlyPaymentSource } from '#core/server/testing/payment-source-fake.js';

import { createPaymentTransactionPort } from './payment-transaction.js';
import {
  createMemberRepository, createMemberSubscriptionRepository, createPaymentRefundRepository, createProcessedPaymentEventRepository,
  createProductGrantRepository, createProductPriceRepository, createProductRepository,
} from './repositories.js';
import { members, productGrants, productPrices, products, tenants, user } from './schema.js';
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

const staff: Ctx = {
  identity: {
    userId: 'staff', email: 'staff@example.test', name: 'Staff', emailVerified: true, image: null,
    tenantAccess: 'staff', tenantId, tenantSlug: legacyTenant.slug, tenantName: legacyTenant.name, staffRole: 'owner',
    memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  },
  capabilities: ['member:grant:write'],
};

const day = (date: string): string => `${date}T10:00:00.000Z`;

interface Period { from?: string; to: string }
type Step = { on: string; subscription?: 'second' | 'third' } & (
  | { paid: string; period?: Period }
  | { failed: string }
  | { prorationPaid: string }
  | { partiallyRefunded: string }
  | { refunded: string }
  | { disputed: string }
  | { providerPeriodEnds: string }
  | { cancelsAtPeriodEnd: string }
  | { adoptedUnpaidUntil: string }
  | { adoptedPaidUntil: string }
  | { adoptedAfterEnding: string }
  | { storedHeldBackEnd: string }
  | { bought: string }
  | { endedOn: string }
  | { staffGrantsUntil: string }
);
type WebhookStep = Exclude<Step, { adoptedUnpaidUntil: string } | { adoptedPaidUntil: string } | { adoptedAfterEnding: string } | { storedHeldBackEnd: string } | { staffGrantsUntil: string }>;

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

const eventFor = (step: WebhookStep, subscriptionId: string, email: string): Omit<PaymentWebhookEvent, 'id'> => {
  if ('bought' in step) return {
    type: 'checkout.session.completed', objectId: `cs_${subscriptionId}_${step.bought}`,
    checkoutSession: {
      email, subscriptionId, paymentStatus: 'paid', amountTotalCents: 2900,
      metadata: { tenantId, productId, priceId: 'monthly', memberEmail: null, language: 'en' },
    },
  };
  if ('endedOn' in step) return {
    type: 'customer.subscription.updated', objectId: subscriptionId, checkoutSession: null, createdAt: day(step.on),
    subscription: { id: subscriptionId, status: 'canceled', cancelAtPeriodEnd: false, currentPeriodEnd: null, endedAt: day(step.endedOn) },
  };
  if ('paid' in step) return invoiceEvent('invoice.paid', subscriptionId, step.paid, {
    periodEnd: step.period === undefined ? null : day(step.period.to),
    ...(step.period?.from === undefined ? {} : { periodStart: day(step.period.from) }),
  });
  if ('failed' in step) return invoiceEvent('invoice.payment_failed', subscriptionId, step.failed);
  if ('prorationPaid' in step) return invoiceEvent('invoice.paid', subscriptionId, step.prorationPaid, { renewsSubscription: false });
  if ('partiallyRefunded' in step) return adjustmentEvent('charge.refunded', subscriptionId, step.partiallyRefunded, 900);
  if ('refunded' in step) return adjustmentEvent('charge.refunded', subscriptionId, step.refunded, 2900);
  if ('disputed' in step) return adjustmentEvent('charge.dispute.created', subscriptionId, step.disputed, 2900);
  const cancelAtPeriodEnd = 'cancelsAtPeriodEnd' in step;
  return {
    type: 'customer.subscription.updated', objectId: subscriptionId, checkoutSession: null, createdAt: day(step.on),
    subscription: {
      id: subscriptionId, status: 'active', cancelAtPeriodEnd, endedAt: null,
      currentPeriodEnd: day(cancelAtPeriodEnd ? step.cancelsAtPeriodEnd : step.providerPeriodEnds),
    },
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
  const deps = { ...h.webhookDeps, ids: { nextId: () => crypto.randomUUID() }, subscriptions, prices: createProductPriceRepository(db), paymentRefunds: createPaymentRefundRepository(db),
    paymentTransaction: createPaymentTransactionPort(db), processedPaymentEvents: createProcessedPaymentEventRepository(db) };
  const adopt = (adoptedId: string, status: 'active' | 'past_due' | 'canceled', currentPeriodEnd: string) => m2mAdoptStripeSubscription(tenantId, { subscriptionId: adoptedId, memberId, productId, allowEmailMismatch: true }, {
    subscriptions, subscriptionAdoptionTransaction: createSubscriptionAdoptionTransaction(db),
    paymentSource: workspaceOnlyPaymentSource, clock: deps.clock, ids: deps.ids, stripeWebhookOwnership: createStripeWebhookOwnershipReader(db),
    payment: { retrieveStripeSubscription: async () => ok({
      id: adoptedId, status, currentPeriodEnd, cancelAtPeriodEnd: false, customerId: `cus_${sequence}`,
      customerEmail: null, metadataTenantId: null, price: { id: 'price_monthly', amountCents: 2900, currency: 'PLN', interval: 'month', intervalCount: 1 },
    }) },
  });
  for (const [index, step] of steps.entries()) {
    h.setNow(day(step.on));
    const steppedId = `${subscriptionId}${step.subscription ?? ''}`;
    if ('adoptedUnpaidUntil' in step) {
      expect(await adopt(steppedId, 'past_due', day(step.adoptedUnpaidUntil))).toMatchObject({ ok: true });
      continue;
    }
    if ('adoptedPaidUntil' in step) {
      expect(await adopt(steppedId, 'active', day(step.adoptedPaidUntil))).toMatchObject({ ok: true });
      continue;
    }
    if ('adoptedAfterEnding' in step) {
      expect(await adopt(steppedId, 'canceled', day(step.adoptedAfterEnding))).toMatchObject({ ok: true });
      continue;
    }
    if ('staffGrantsUntil' in step) {
      expect(await grantProductToMember(staff, { memberId, productId, expiresAt: day(step.staffGrantsUntil) }, {
        members: createMemberRepository(db), products: createProductRepository(db), grants: createProductGrantRepository(db), ids: deps.ids, clock: deps.clock,
      })).toMatchObject({ ok: true });
      continue;
    }
    if ('storedHeldBackEnd' in step) {
      const keepingOrder = await deps.paymentRefunds.findOrderWithPaidPeriod(tenantId, steppedId, 'live');
      expect(keepingOrder).not.toBeNull();
      await deps.paymentRefunds.holdBackPeriodEnd(tenantId, keepingOrder?.id ?? '', step.storedHeldBackEnd, '');
      continue;
    }
    const event = { ...eventFor(step, steppedId, `${memberId}@example.test`), id: `evt_${subscriptionId}_${index}`, mode: 'live', livemode: true } as const;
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

const january1 = { from: '2027-01-01', to: '2027-02-01' };
const december1 = { from: '2026-12-01', to: '2027-01-01' };
const november1 = { from: '2026-11-01', to: '2026-12-01' };
const yearFromJanuary1: Step = { on: '2027-01-01', paid: 'year', period: { from: '2027-01-01', to: '2028-01-01' } };
const december1Paid = (on: string): Step => ({ on, paid: 'december', period: december1 });

const heldBack: Step[] = [februaryPaid, januaryPaid];
const secondStarts = { on: '2027-01-21', subscription: 'second' } as const;

interface Ordering { ordering: string; steps: Step[]; ends: { status: string; periodEnds: string; accessEnds: string } }
const orderings: Ordering[] = [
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
  { ordering: 'full refunds of the shortened yearly payment and then of the paid month', steps: [...yearlyShortenedToFirstMonth, { on: '2027-01-05', refunded: 'yearly' }, { on: '2027-01-06', refunded: 'first-month' }], ends: { status: 'canceled', periodEnds: '2027-02-01', accessEnds: '2027-01-06' } },
  { ordering: 'full refunds of the paid month and then of the shortened yearly payment', steps: [...yearlyShortenedToFirstMonth, { on: '2027-01-04', prorationPaid: 'proration' }, { on: '2027-01-05', refunded: 'first-month' }, { on: '2027-01-06', refunded: 'yearly' }], ends: firstMonthKept },
  { ordering: 'a full refund of the keeper of a period paid twice', steps: [februaryPaid, januaryPaid, februaryPaidAgain, februaryRefunded], ends: februaryKept },
  { ordering: 'full refunds of a period paid twice, keeper first', steps: [februaryPaid, januaryPaid, februaryPaidAgain, prorationPaid, { on: '2027-01-24', refunded: 'february' }, { on: '2027-01-25', refunded: 'february-again' }], ends: februaryKept },
  { ordering: 'full refunds of a period paid twice, keeper last', steps: [februaryPaid, januaryPaid, februaryPaidAgain, prorationPaid, { on: '2027-01-24', refunded: 'february-again' }, { on: '2027-01-25', refunded: 'february' }], ends: februaryKept },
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
    ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-01-18' },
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

  {
    ordering: 'a refund of a renewal that kept its period, after a change to yearly billing and a second payment for that period', steps: [
      februaryPaid, { ...januaryPaid, on: '2027-01-16' },
      { on: '2027-01-17', paid: 'yearly', period: { from: '2027-01-17', to: '2028-01-17' } },
      { ...februaryPaidAgain, on: '2027-01-18' }, refundedOn('2027-01-20', 'february'),
    ], ends: februaryKept,
  },
  {
    ordering: 'a refund of a yearly payment that kept its period, after the provider shortened it and other invoices were paid', steps: [
      { on: '2026-12-15', paid: 'yearly', period: yearly }, olderThanYearlyPaid('2026-12-20'),
      { on: '2027-01-01', providerPeriodEnds: '2027-02-01' }, { on: '2027-01-01', failed: 'first-month' },
      { on: '2027-01-05', paid: 'new-yearly', period: { from: '2027-01-05', to: '2028-01-05' } },
      firstMonthPaidLate('2027-01-10'), refundedOn('2027-01-12', 'yearly'),
    ], ends: firstMonthKept,
  },
  {
    ordering: 'a refund of a yearly payment that kept its period, after the provider shortened it', steps: [
      yearFromJanuary1, december1Paid('2027-01-05'), { on: '2027-01-06', providerPeriodEnds: '2027-02-01' }, refundedOn('2027-01-07', 'year'),
    ], ends: { status: 'active', periodEnds: '2027-01-01', accessEnds: '2027-01-07' },
  },
  {
    ordering: 'an adoption with an earlier end after an older renewal was held back', steps: [
      yearFromJanuary1, december1Paid('2027-01-05'), { on: '2027-01-06', adoptedUnpaidUntil: '2027-02-06' },
    ], ends: { status: 'past_due', periodEnds: '2027-02-06', accessEnds: '2027-02-06' },
  },
  {
    ordering: 'a refund of the yearly payment after such an adoption', steps: [
      yearFromJanuary1, december1Paid('2027-01-05'), { on: '2027-01-06', adoptedUnpaidUntil: '2027-02-06' }, refundedOn('2027-01-09', 'year'),
    ], ends: { status: 'past_due', periodEnds: '2027-02-06', accessEnds: '2027-02-06' },
  },
  {
    ordering: 'an older renewal paid after a refund revoked the automatic access', steps: [
      { on: '2026-11-15', paid: 'november', period: november1 }, { on: '2027-01-01', paid: 'january', period: january1 },
      { on: '2027-01-02', failed: 'december' }, refundedOn('2027-01-02', 'november'), december1Paid('2027-01-03'),
    ], ends: { status: 'active', periodEnds: '2027-01-01', accessEnds: '2027-01-04' },
  },
  {
    ordering: 'a refund of the first of two payments for a period, after a refund of a prepaid one', steps: [
      { on: '2027-01-01', paid: 'january', period: january1 }, december1Paid('2027-01-02'),
      { on: '2027-01-03', paid: 'february', period: { from: '2027-02-01', to: '2027-03-01' } }, proratedOn('2027-01-04'),
      refundedOn('2027-01-05', 'february'), { on: '2027-01-06', paid: 'january-again', period: january1 }, refundedOn('2027-01-10', 'january'),
    ], ends: { status: 'active', periodEnds: '2027-02-01', accessEnds: '2027-02-04' },
  },
  {
    ordering: 'an older renewal after the provider ended the paid period at its start', steps: [
      { on: '2027-01-01', paid: 'january', period: january1 }, { on: '2027-01-02', providerPeriodEnds: '2027-01-01' },
      { on: '2027-01-05', paid: 'november', period: november1 },
    ], ends: { status: 'active', periodEnds: '2026-12-01', accessEnds: '2026-12-04' },
  },
  {
    ordering: 'a refund of a renewal that kept its period, after a newer one without a period start', steps: [
      februaryPaid, januaryPaid, { on: '2027-02-15', paid: 'march', period: { to: '2027-03-15' } }, refundedOn('2027-02-16', 'february'),
    ], ends: { status: 'active', periodEnds: '2027-03-15', accessEnds: '2027-03-18' },
  },
  {
    ordering: 'a full refund of a partially refunded renewal that kept its period', steps: [
      februaryPaid, { on: '2027-01-18', partiallyRefunded: 'february' }, januaryPaid, februaryRefunded,
    ], ends: { status: 'active', ...endedByRefund },
  },
  {
    ordering: 'a refund of a renewal that kept its period for three older ones', steps: [
      { on: '2027-02-15', paid: 'march', period: { from: '2027-02-15', to: '2027-03-15' } }, olderThanYearlyPaid('2027-02-16'),
      { ...februaryPaid, on: '2027-02-17' }, { ...januaryPaid, on: '2027-02-18' }, refundedOn('2027-02-20', 'march'),
    ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-02-20' },
  },

  {
    ordering: 'a refund of a renewal that kept its period, while a later second subscription is paid through the same end', steps: [
      februaryPaid, januaryPaid, { on: '2027-01-21', subscription: 'second', adoptedPaidUntil: '2027-02-15' },
      { ...februaryPaid, on: '2027-01-21', subscription: 'second' }, februaryRefunded,
    ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-02-18' },
  },
  {
    ordering: 'an earlier period end from the provider after a hold, while a later second subscription covers a shorter time', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-01-16' }, februaryPaid, januaryPaid,
      { on: '2027-01-21', subscription: 'second', adoptedPaidUntil: '2027-02-02' }, { on: '2027-01-22', providerPeriodEnds: '2027-02-01' },
    ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-02-02' },
  },
  {
    ordering: 'an older renewal while a second subscription for the product runs, and a refund of the newer one', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-02-02' },
      { on: '2027-01-02', subscription: 'second', paid: 'second-january', period: { from: '2027-01-02', to: '2027-02-02' } },
      februaryPaid, januaryPaid, { on: '2027-01-21', subscription: 'second', adoptedPaidUntil: '2027-02-02' }, februaryRefunded,
    ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-02-02' },
  },
  {
    ordering: 'refunds of a held-back pair after a renewal without a period', steps: [
      februaryPaid, januaryPaid, { on: '2027-01-22', paid: 'unknown-period' }, proratedOn('2027-01-23'),
      februaryRefunded, refundedOn('2027-01-26', 'unknown-period'),
    ], ends: { status: 'active', periodEnds: '2027-02-22', accessEnds: '2027-02-25' },
  },
  {
    ordering: 'a refund of a renewal whose held-back end cannot be read', steps: [
      februaryPaid, januaryPaid, { on: '2027-01-21', storedHeldBackEnd: 'bad' }, februaryRefunded,
    ], ends: februaryKept,
  },
  {
    ordering: 'an older renewal after a scheduled cancellation of the newer one', steps: [
      februaryPaid, { on: '2027-01-17', cancelsAtPeriodEnd: '2027-02-15' }, januaryPaid,
    ], ends: { status: 'active', periodEnds: '2027-02-15', accessEnds: '2027-02-15' },
  },
  ...[
    { withdrawal: 'a refund', step: februaryRefunded },
    { withdrawal: 'a dispute', step: { on: '2027-01-25', disputed: 'february' } },
  ].flatMap(({ withdrawal, step }) => [
    {
      ordering: `${withdrawal} of a renewal that kept its period, after the provider shortened a second subscription paid through the same end`, steps: [
        ...heldBack, { ...secondStarts, bought: 'second' }, { on: '2027-01-22', subscription: 'second', paid: 'second-february', period: february },
        { on: '2027-01-23', subscription: 'second', providerPeriodEnds: '2027-02-01' }, step,
      ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-02-18' },
    },
    {
      ordering: `${withdrawal} of a renewal that kept its period, after an unpaid adoption of a second subscription`, steps: [
        { on: '2026-12-15', subscription: 'second', adoptedPaidUntil: '2027-01-15' },
        { on: '2026-12-15', subscription: 'second', paid: 'second-december', period: january }, ...heldBack,
        { ...secondStarts, adoptedUnpaidUntil: '2027-02-02' }, step,
      ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-02-02' },
    },
  ] satisfies Ordering[]),
  {
    ordering: 'a refund of a renewal that kept its period, after a second and a third subscription took over the access', steps: [
      ...heldBack, { ...secondStarts, adoptedPaidUntil: '2027-01-30' }, { on: '2027-01-22', subscription: 'third', bought: 'third' },
      { on: '2027-01-22', subscription: 'third', paid: 'third-february', period: february },
      { on: '2027-01-23', subscription: 'third', providerPeriodEnds: '2027-02-01' }, februaryRefunded,
    ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-02-18' },
  },
  {
    ordering: 'a refund of a renewal that kept its period, after a purchase of a second subscription', steps: [
      ...heldBack, { ...secondStarts, bought: 'second' }, februaryRefunded,
    ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-02-24' },
  },
  ...[
    { expiry: 'the kept period end', staffGrantsUntil: '2027-02-15' },
    { expiry: 'the automatic expiry of the kept period', staffGrantsUntil: '2027-02-18' },
  ].flatMap(({ expiry, staffGrantsUntil }) => [
    {
      ordering: `an earlier period end from the provider, after staff set ${expiry}`, steps: [
        ...heldBack, { on: '2027-01-21', staffGrantsUntil }, { on: '2027-01-25', providerPeriodEnds: '2027-02-01' },
      ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: staffGrantsUntil },
    },
    {
      ordering: `an adoption with an earlier end, after staff set ${expiry}`, steps: [
        ...heldBack, { on: '2027-01-21', staffGrantsUntil }, { on: '2027-01-25', adoptedPaidUntil: '2027-02-01' },
      ], ends: { status: 'active', periodEnds: '2027-02-01', accessEnds: staffGrantsUntil },
    },
  ] satisfies Ordering[]),
  {
    ordering: 'a renewal without a period, after the subscription ended early and was adopted with the kept end', steps: [
      ...heldBack, { on: '2027-01-22', endedOn: '2027-02-01' }, { on: '2027-01-24', adoptedPaidUntil: '2027-02-15' }, { on: '2027-01-26', paid: 'unknown-period' },
    ], ends: { status: 'active', periodEnds: '2027-03-15', accessEnds: '2027-03-18' },
  },
  {
    ordering: 'an older renewal while a past-due second subscription for the product runs', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-02-02' }, { on: '2027-01-03', subscription: 'second', failed: 'second-january' },
      februaryPaid, januaryPaid,
    ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-01-18' },
  },
  {
    ordering: 'a refund of a renewal that kept its period, after a scheduled cancellation shortened the automatic access', steps: [
      ...heldBack, { on: '2027-01-21', cancelsAtPeriodEnd: '2027-02-15' }, proratedOn('2027-01-22'), februaryRefunded,
    ], ends: { status: 'active', ...endedByRefund },
  },
  {
    ordering: 'an earlier period end from the provider, after a scheduled cancellation shortened the automatic access', steps: [
      ...heldBack, { on: '2027-01-21', cancelsAtPeriodEnd: '2027-02-15' }, { on: '2027-01-25', providerPeriodEnds: '2027-02-01' },
    ], ends: { status: 'active', ...endedByRefund },
  },
  {
    ordering: 'an earlier period end from the provider, after staff set an expiry and a scheduled cancellation shortened it', steps: [
      ...heldBack, { on: '2027-01-21', staffGrantsUntil: '2027-02-18' }, { on: '2027-01-22', cancelsAtPeriodEnd: '2027-02-15' },
      { on: '2027-01-25', providerPeriodEnds: '2027-02-01' },
    ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-02-15' },
  },
  {
    ordering: 'an earlier period end from the provider, after an event of an expired second subscription left the access as it was', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-01-10' }, ...heldBack,
      { on: '2027-01-21', subscription: 'second', providerPeriodEnds: '2027-01-10' }, { on: '2027-01-25', providerPeriodEnds: '2027-02-01' },
    ], ends: { status: 'active', ...endedByRefund },
  },
  {
    ordering: 'an early end of the subscription while an older renewal is held back', steps: [
      ...heldBack, { on: '2027-01-22', endedOn: '2027-02-01' },
    ], ends: { status: 'canceled', periodEnds: '2027-01-15', accessEnds: '2027-01-15' },
  },
  {
    ordering: 'a purchase of a second subscription while an older renewal is held back', steps: [
      ...heldBack, { ...secondStarts, bought: 'second' },
    ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-02-24' },
  },
  {
    ordering: 'a renewal of an expired second subscription while an older renewal is held back', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-01-10' }, ...heldBack,
      { on: '2027-01-22', subscription: 'second', paid: 'second-january', period: { from: '2027-01-10', to: '2027-02-10' } },
    ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-02-13' },
  },
  {
    ordering: 'an adoption of an ended second subscription while an older renewal is held back', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-01-10' }, { on: '2027-01-11', subscription: 'second', endedOn: '2027-01-10' },
      ...heldBack, { ...secondStarts, adoptedAfterEnding: '2027-01-10' },
    ], ends: februaryKept,
  },
  {
    ordering: 'an older renewal after an adoption that confirmed the paid period', steps: [
      februaryPaid, { on: '2027-01-16', adoptedPaidUntil: '2027-02-15' }, januaryPaid,
    ], ends: februaryKept,
  },
  {
    ordering: 'an older renewal after one adoption moved the paid period and another one moved it back', steps: [
      februaryPaid, { on: '2027-01-16', adoptedPaidUntil: '2027-02-01' }, { on: '2027-01-17', adoptedPaidUntil: '2027-02-15' }, januaryPaid,
    ], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-01-18' },
  },
];

it.each(orderings)('ends the paid period and the access at the right date after $ordering', async ({ steps, ends }) => {
  expect(await accessAfter(steps)).toEqual({ status: ends.status, periodEnds: day(ends.periodEnds), accessEnds: day(ends.accessEnds) });
});
