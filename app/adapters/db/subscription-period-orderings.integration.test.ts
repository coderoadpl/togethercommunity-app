import { afterAll, beforeAll, expect, it } from 'vitest';

import { day, openSubscriptionHistories, type Step } from './subscription-history-test-helpers.js';

let histories: Awaited<ReturnType<typeof openSubscriptionHistories>>;
beforeAll(async () => { histories = await openSubscriptionHistories('together_period_orderings'); }, 60_000);
afterAll(async () => { await histories?.close(); });

const januaryEnd = '2027-01-15';
const februaryEnd = '2027-02-15';
const yearlyEnd = '2027-12-15';
const februaryPaid = { on: '2027-01-15', paid: 'february', through: februaryEnd };
const januaryFailed = { on: '2027-01-16', failed: 'january' };
const januaryPaid = { on: '2027-01-20', paid: 'january', through: januaryEnd };
const prorationPaid = { on: '2027-01-21', prorationPaid: 'proration' };
const februaryRefunded = { on: '2027-01-25', refunded: 'february' };
const februaryKept = { status: 'active', periodEnds: '2027-02-15', accessEnds: '2027-02-18' };
const canceledByRefund = { status: 'canceled', periodEnds: '2027-02-15', accessEnds: '2027-01-25', cancellationRequests: ['first'] };
const canceledWhileOthersPay = { ...canceledByRefund, accessEnds: '2027-02-18' };

const yearlyShortenedToFirstMonth: Step[] = [
  { on: '2026-12-15', paid: 'yearly', through: yearlyEnd },
  { on: '2026-12-20', paid: 'older', through: '2026-12-15' },
  { on: '2027-01-01', providerPeriodEnds: '2027-02-01' },
  { on: '2027-01-01', paid: 'first-month', through: '2027-02-01' },
];
const firstMonthKept = { status: 'active', periodEnds: '2027-02-01', accessEnds: '2027-02-04' };
const februaryPaidAgain = { on: '2027-01-21', paid: 'february-again', through: februaryEnd };

const proratedOn = (on: string): Step => ({ on, prorationPaid: 'proration' });
const refundedOn = (on: string, refunded: string): Step => ({ on, refunded });
const olderThanYearlyPaid = (on: string): Step => ({ on, paid: 'older', through: '2026-12-15' });
const firstMonthPaidLate = (on: string): Step => ({ on, paid: 'first-month', through: '2027-02-01' });
const yearlyShortenedToSecondMonth: Step[] = [
  { on: '2026-12-15', paid: 'yearly', through: yearlyEnd },
  { on: '2027-01-01', failed: 'first-month' },
  { on: '2027-02-01', providerPeriodEnds: '2027-03-01' },
  { on: '2027-02-01', paid: 'second-month', through: '2027-03-01' },
];
const lastMonthOfYearPaid: Step[] = [
  { on: '2026-12-15', paid: 'yearly', through: yearlyEnd },
  { on: '2027-10-15', failed: 'october' },
  { on: '2027-11-15', paid: 'november', through: '2027-12-15' },
];
const octoberPaidLate = (on: string): Step => ({ on, paid: 'october', through: '2027-11-15' });
const yearlyReplacedByFirstMonth: Step[] = [
  { on: '2026-12-15', paid: 'yearly', through: yearlyEnd },
  { on: '2027-01-01', providerPeriodEnds: '2027-02-01' },
  firstMonthPaidLate('2027-01-01'),
  proratedOn('2027-01-02'),
];

const calendarJanuaryEnd = '2027-02-01';
const calendarDecemberEnd = '2027-01-01';
const calendarNovemberEnd = '2026-12-01';
const yearFromJanuary1: Step = { on: '2027-01-01', paid: 'year', through: '2028-01-01' };
const december1Paid = (on: string): Step => ({ on, paid: 'december', through: calendarDecemberEnd });

const januaryPaidAfterFebruary: Step[] = [februaryPaid, januaryPaid];
const lateFebruary: Step[] = [
  { on: '2026-12-15', paid: 'january', through: januaryEnd }, { on: '2027-01-15', failed: 'february' },
  { on: '2027-02-15', paid: 'march', through: '2027-03-15' }, { on: '2027-02-20', paid: 'february', through: februaryEnd },
];
const secondPaidThroughJanuary: Step[] = [
  { on: '2026-12-15', subscription: 'second', adoptedPaidUntil: '2027-01-15' },
  { on: '2026-12-15', subscription: 'second', paid: 'second-december', through: januaryEnd },
];
const secondPastDue: Step[] = [
  { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-02-02' },
  { on: '2027-01-02', subscription: 'second', paid: 'second-january', through: '2027-02-02' },
  { on: '2027-01-03', subscription: 'second', failed: 'second-february' },
];
const shorterStaffWindow: Step = { on: '2027-01-21', staffGrantsUntil: '2027-01-27' };
const secondRenewed: Step = { on: '2027-01-22', subscription: 'second', paid: 'second-january', through: '2027-02-10' };
const secondStarts = { on: '2027-01-21', subscription: 'second' } as const;

interface Ordering { ordering: string; steps: Step[]; ends: { status: string; periodEnds: string; accessEnds: string | null; accessStarts?: string; cancellationRequests?: string[] } }
const orderings: Ordering[] = [
  { ordering: 'an older renewal paid after a newer one', steps: [februaryPaid, januaryPaid], ends: februaryKept },
  { ordering: 'an older renewal that failed first, paid after a newer one', steps: [{ ...januaryFailed, on: '2027-01-14' }, februaryPaid, januaryPaid], ends: februaryKept },
  { ordering: 'an older renewal whose failure arrives after the newer payment', steps: [februaryPaid, januaryFailed, januaryPaid], ends: februaryKept },
  { ordering: 'an older renewal after a partial refund of the newer one', steps: [februaryPaid, { on: '2027-01-18', partiallyRefunded: 'february' }, januaryPaid], ends: februaryKept },
  { ordering: 'a partial refund of the newer renewal after the older one', steps: [februaryPaid, januaryPaid, { on: '2027-01-25', partiallyRefunded: 'february' }], ends: februaryKept },

  { ordering: 'a full refund of the newer renewal', steps: [februaryPaid, januaryPaid, februaryRefunded], ends: canceledByRefund },
  { ordering: 'a dispute of the newer renewal', steps: [februaryPaid, januaryPaid, { on: '2027-01-25', disputed: 'february' }], ends: canceledByRefund },
  { ordering: 'a full refund of the newer renewal when the older failure arrived after its payment', steps: [februaryPaid, januaryFailed, januaryPaid, februaryRefunded], ends: canceledByRefund },
  { ordering: 'a dispute of the newer renewal when the older failure arrived after its payment', steps: [februaryPaid, januaryFailed, januaryPaid, { on: '2027-01-25', disputed: 'february' }], ends: canceledByRefund },
  { ordering: 'a full refund of the newer renewal when the older failure came first', steps: [{ ...januaryFailed, on: '2027-01-14' }, februaryPaid, januaryPaid, februaryRefunded], ends: canceledByRefund },
  { ordering: 'accepted limit, another payment covers the product: a full refund of the newer renewal after a paid proration', steps: [februaryPaid, januaryPaid, prorationPaid, februaryRefunded], ends: februaryKept },
  { ordering: 'accepted limit, another payment covers the product: a dispute of the newer renewal after a paid proration', steps: [februaryPaid, januaryPaid, prorationPaid, { on: '2027-01-25', disputed: 'february' }], ends: februaryKept },
  { ordering: 'a full refund of the newer renewal before the older one is paid', steps: [februaryPaid, januaryFailed, { on: '2027-01-18', refunded: 'february' }, januaryPaid], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-01-18' } },
  { ordering: 'a full refund of the older renewal that failed first', steps: [{ ...januaryFailed, on: '2027-01-14' }, februaryPaid, januaryPaid, { on: '2027-01-25', refunded: 'january' }], ends: februaryKept },
  { ordering: 'a full refund of the newer renewal after the next one is paid', steps: [februaryPaid, januaryPaid, { on: '2027-02-15', paid: 'march', through: '2027-03-15' }, { on: '2027-02-20', refunded: 'february' }], ends: { status: 'active', periodEnds: '2027-03-15', accessEnds: '2027-03-18' } },
  { ordering: 'a full refund of the newer renewal after two older ones', steps: [februaryPaid, { on: '2027-01-18', paid: 'december', through: '2026-12-15' }, januaryPaid, februaryRefunded], ends: canceledByRefund },

  { ordering: 'a full refund of a yearly payment shortened to the paid month', steps: [...yearlyShortenedToFirstMonth, { on: '2027-01-05', refunded: 'yearly' }], ends: firstMonthKept },
  { ordering: 'a dispute of a yearly payment shortened to the paid month', steps: [...yearlyShortenedToFirstMonth, { on: '2027-01-05', disputed: 'yearly' }], ends: firstMonthKept },
  { ordering: 'full refunds of the shortened yearly payment and then of the paid month', steps: [...yearlyShortenedToFirstMonth, { on: '2027-01-05', refunded: 'yearly' }, { on: '2027-01-06', refunded: 'first-month' }], ends: { status: 'canceled', periodEnds: '2027-02-01', accessEnds: '2027-01-06', cancellationRequests: ['first'] } },
  { ordering: 'full refunds of the paid month and then of the shortened yearly payment', steps: [...yearlyShortenedToFirstMonth, { on: '2027-01-04', prorationPaid: 'proration' }, { on: '2027-01-05', refunded: 'first-month' }, { on: '2027-01-06', refunded: 'yearly' }], ends: firstMonthKept },
  { ordering: 'a full refund of the earlier of two payments for one period, when the later one is the newest payment', steps: [februaryPaid, januaryPaid, februaryPaidAgain, februaryRefunded], ends: februaryKept },
  { ordering: 'accepted limit, another payment covers the product: full refunds of both payments for one period, the earlier payment first', steps: [februaryPaid, januaryPaid, februaryPaidAgain, prorationPaid, { on: '2027-01-24', refunded: 'february' }, { on: '2027-01-25', refunded: 'february-again' }], ends: februaryKept },
  { ordering: 'accepted limit, another payment covers the product: full refunds of both payments for one period, the later payment first', steps: [februaryPaid, januaryPaid, februaryPaidAgain, prorationPaid, { on: '2027-01-24', refunded: 'february-again' }, { on: '2027-01-25', refunded: 'february' }], ends: februaryKept },
  { ordering: 'a dispute of a refunded renewal whose period was paid again', steps: [februaryPaid, januaryPaid, { on: '2027-01-20', refunded: 'february' }, februaryPaidAgain, { on: '2027-01-25', disputed: 'february' }], ends: canceledByRefund },

  { ordering: 'a full refund of the newer month while the replaced yearly payment shares its shortened end', steps: [...yearlyShortenedToSecondMonth, firstMonthPaidLate('2027-02-05'), proratedOn('2027-02-06'), refundedOn('2027-02-10', 'second-month')], ends: { status: 'active', periodEnds: '2027-03-01', accessEnds: '2027-03-04' } },
  { ordering: 'an older month paid after the refund of the newer one, with a replaced yearly payment through the shortened end', steps: [...yearlyShortenedToSecondMonth, proratedOn('2027-02-06'), refundedOn('2027-02-10', 'second-month'), firstMonthPaidLate('2027-02-11')], ends: firstMonthKept },
  { ordering: 'a full refund of the last month that ends with the replaced yearly payment', steps: [...lastMonthOfYearPaid, octoberPaidLate('2027-11-20'), proratedOn('2027-11-21'), refundedOn('2027-11-25', 'november')], ends: { status: 'active', periodEnds: '2027-12-15', accessEnds: '2027-12-18' } },
  { ordering: 'accepted limit, plan change to a shorter period: an older month paid after the refund of the last one that ends with the replaced yearly payment', steps: [...lastMonthOfYearPaid, proratedOn('2027-11-21'), refundedOn('2027-11-25', 'november'), octoberPaidLate('2027-11-26')], ends: { status: 'active', periodEnds: '2027-12-15', accessEnds: '2027-12-18' } },
  { ordering: 'a full refund of the month that replaced a yearly payment, after a renewal older than both', steps: [...yearlyReplacedByFirstMonth, olderThanYearlyPaid('2027-01-05'), refundedOn('2027-01-07', 'first-month')], ends: firstMonthKept },
  { ordering: 'a renewal older than a yearly payment, after a full refund of the month that replaced it', steps: [...yearlyReplacedByFirstMonth, refundedOn('2027-01-05', 'first-month'), olderThanYearlyPaid('2027-01-07')], ends: { status: 'active', periodEnds: '2026-12-15', accessEnds: '2026-12-18' } },

  {
    ordering: 'an ended monthly renewal after a change from yearly billing and a repeated unpaid adoption', steps: [
      { on: '2026-12-15', paid: 'yearly', through: yearlyEnd },
      { on: '2027-01-01', paid: 'first-month', through: '2027-02-01' },
      { on: '2027-02-01', failed: 'second-month' }, { on: '2027-03-01', failed: 'third-month' },
      { on: '2027-03-01', adoptedUnpaidUntil: '2027-04-01' },
      { on: '2027-03-02', paid: 'second-month', through: '2027-03-01' },
    ], ends: { status: 'active', periodEnds: '2027-03-01', accessEnds: '2027-03-04' },
  },
  {
    ordering: 'accepted limit, plan change to a shorter period: a first monthly payment processed after its period ended', steps: [
      { on: '2026-12-15', paid: 'yearly', through: yearlyEnd },
      { on: '2027-02-02', paid: 'first-month', through: '2027-02-01' },
    ], ends: { status: 'active', periodEnds: '2027-12-15', accessEnds: '2027-12-18' },
  },
  {
    ordering: 'an older monthly renewal after a change to yearly billing', steps: [
      { on: '2027-01-15', paid: 'yearly', through: '2028-01-15' }, januaryPaid,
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
    ], ends: { status: 'canceled', periodEnds: '2027-01-15', accessEnds: '2027-01-25', cancellationRequests: ['first'] },
  },

  { ordering: 'an older renewal after an unpaid adoption', steps: [{ on: '2027-01-15', adoptedUnpaidUntil: '2027-02-15' }, januaryPaid], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-01-18' } },
  { ordering: 'an older renewal after a paid period and a repeated unpaid adoption', steps: [februaryPaid, { on: '2027-02-15', adoptedUnpaidUntil: '2027-03-15' }, { ...januaryPaid, on: '2027-02-16' }], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-01-18' } },

  {
    ordering: 'a refund of a renewal that kept its period, after a change to yearly billing and a second payment for that period', steps: [
      februaryPaid, { ...januaryPaid, on: '2027-01-16' },
      { on: '2027-01-17', paid: 'yearly', through: '2028-01-17' },
      { ...februaryPaidAgain, on: '2027-01-18' }, refundedOn('2027-01-20', 'february'),
    ], ends: februaryKept,
  },
  {
    ordering: 'a refund of a yearly payment that kept its period, after the provider shortened it and other invoices were paid', steps: [
      { on: '2026-12-15', paid: 'yearly', through: yearlyEnd }, olderThanYearlyPaid('2026-12-20'),
      { on: '2027-01-01', providerPeriodEnds: '2027-02-01' }, { on: '2027-01-01', failed: 'first-month' },
      { on: '2027-01-05', paid: 'new-yearly', through: '2028-01-05' },
      firstMonthPaidLate('2027-01-10'), refundedOn('2027-01-12', 'yearly'),
    ], ends: firstMonthKept,
  },
  {
    ordering: 'a refund of a yearly payment that kept its period, after the provider shortened it', steps: [
      yearFromJanuary1, december1Paid('2027-01-05'), { on: '2027-01-06', providerPeriodEnds: '2027-02-01' }, refundedOn('2027-01-07', 'year'),
    ], ends: { status: 'canceled', periodEnds: '2027-02-01', accessEnds: '2027-01-07', cancellationRequests: ['first'] },
  },
  {
    ordering: 'an unpaid adoption with an earlier end, after a yearly payment kept its period', steps: [
      yearFromJanuary1, december1Paid('2027-01-05'), { on: '2027-01-06', adoptedUnpaidUntil: '2027-02-06' },
    ], ends: { status: 'past_due', periodEnds: '2027-02-06', accessEnds: '2028-01-04' },
  },
  {
    ordering: 'a refund of the yearly payment after an unpaid adoption with an earlier end', steps: [
      yearFromJanuary1, december1Paid('2027-01-05'), { on: '2027-01-06', adoptedUnpaidUntil: '2027-02-06' }, refundedOn('2027-01-09', 'year'),
    ], ends: { status: 'canceled', periodEnds: '2027-02-06', accessEnds: '2027-01-09', cancellationRequests: ['first'] },
  },
  {
    ordering: 'an older renewal paid after a refund revoked the automatic access', steps: [
      { on: '2026-11-15', paid: 'november', through: calendarNovemberEnd }, { on: '2027-01-01', paid: 'january', through: calendarJanuaryEnd },
      { on: '2027-01-02', failed: 'december' }, refundedOn('2027-01-02', 'november'), december1Paid('2027-01-03'),
    ], ends: { status: 'active', periodEnds: '2027-02-01', accessEnds: '2027-01-04' },
  },
  {
    ordering: 'a refund of the first of two payments for a period, after a refund of a prepaid one', steps: [
      { on: '2027-01-01', paid: 'january', through: calendarJanuaryEnd }, december1Paid('2027-01-02'),
      { on: '2027-01-03', paid: 'february', through: '2027-03-01' }, proratedOn('2027-01-04'),
      refundedOn('2027-01-05', 'february'), { on: '2027-01-06', paid: 'january-again', through: calendarJanuaryEnd }, refundedOn('2027-01-10', 'january'),
    ], ends: firstMonthKept,
  },
  {
    ordering: 'an older renewal after the provider ended the paid period at its start', steps: [
      { on: '2027-01-01', paid: 'january', through: calendarJanuaryEnd }, { on: '2027-01-02', providerPeriodEnds: '2027-01-01' },
      { on: '2027-01-05', paid: 'november', through: calendarNovemberEnd },
    ], ends: { status: 'active', periodEnds: '2026-12-01', accessEnds: '2026-12-04' },
  },
  {
    ordering: 'a full refund of a partially refunded renewal that kept its period', steps: [
      februaryPaid, { on: '2027-01-18', partiallyRefunded: 'february' }, januaryPaid, februaryRefunded,
    ], ends: canceledByRefund,
  },
  {
    ordering: 'a refund of a renewal that kept its period for three older ones', steps: [
      { on: '2027-02-15', paid: 'march', through: '2027-03-15' }, olderThanYearlyPaid('2027-02-16'),
      { ...februaryPaid, on: '2027-02-17' }, { ...januaryPaid, on: '2027-02-18' }, refundedOn('2027-02-20', 'march'),
    ], ends: { status: 'canceled', periodEnds: '2027-03-15', accessEnds: '2027-02-20', cancellationRequests: ['first'] },
  },

  {
    ordering: 'a refund of a renewal that kept its period, while a later second subscription is paid through the same end', steps: [
      februaryPaid, januaryPaid, { on: '2027-01-21', subscription: 'second', adoptedPaidUntil: '2027-02-15' },
      { ...februaryPaid, on: '2027-01-21', subscription: 'second' }, februaryRefunded,
    ], ends: canceledWhileOthersPay,
  },
  {
    ordering: 'an earlier period end from the provider after a renewal kept its period, while a later second subscription covers a shorter time', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-01-16' }, februaryPaid, januaryPaid,
      { on: '2027-01-21', subscription: 'second', adoptedPaidUntil: '2027-02-02' }, { on: '2027-01-22', providerPeriodEnds: '2027-02-01' },
    ], ends: { status: 'active', periodEnds: '2027-02-01', accessEnds: '2027-02-18' },
  },
  {
    ordering: 'accepted limit, another payment covers the product: an older renewal while a second subscription for the product runs, and a refund of the newer one', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-02-02' },
      { on: '2027-01-02', subscription: 'second', paid: 'second-january', through: '2027-02-02' },
      februaryPaid, januaryPaid, { on: '2027-01-21', subscription: 'second', adoptedPaidUntil: '2027-02-02' }, februaryRefunded,
    ], ends: canceledWhileOthersPay,
  },
  {
    ordering: 'refunds of a renewal that kept its period and of a later one without a period', steps: [
      februaryPaid, januaryPaid, { on: '2027-01-22', paid: 'unknown-period' }, proratedOn('2027-01-23'),
      februaryRefunded, refundedOn('2027-01-26', 'unknown-period'),
    ], ends: { status: 'active', periodEnds: '2027-03-15', accessEnds: '2027-03-18' },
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
      ordering: `accepted limit, another payment covers the product: ${withdrawal} of a renewal that kept its period, after the provider shortened a second subscription paid through the same end`, steps: [
        ...januaryPaidAfterFebruary, { ...secondStarts, bought: 'second' }, { on: '2027-01-22', subscription: 'second', paid: 'second-february', through: februaryEnd },
        { on: '2027-01-23', subscription: 'second', providerPeriodEnds: '2027-02-01' }, step,
      ], ends: canceledWhileOthersPay,
    },
    {
      ordering: `accepted limit, another payment covers the product: ${withdrawal} of a renewal that kept its period, after an unpaid adoption of a second subscription`, steps: [
        { on: '2026-12-15', subscription: 'second', adoptedPaidUntil: '2027-01-15' },
        { on: '2026-12-15', subscription: 'second', paid: 'second-december', through: januaryEnd }, ...januaryPaidAfterFebruary,
        { ...secondStarts, adoptedUnpaidUntil: '2027-02-02' }, step,
      ], ends: canceledWhileOthersPay,
    },
  ] satisfies Ordering[]),
  {
    ordering: 'accepted limit, another payment covers the product: a refund of a renewal that kept its period, after a second and a third subscription took over the access', steps: [
      ...januaryPaidAfterFebruary, { ...secondStarts, adoptedPaidUntil: '2027-01-30' }, { on: '2027-01-22', subscription: 'third', bought: 'third' },
      { on: '2027-01-22', subscription: 'third', paid: 'third-february', through: februaryEnd },
      { on: '2027-01-23', subscription: 'third', providerPeriodEnds: '2027-02-01' }, februaryRefunded,
    ], ends: canceledWhileOthersPay,
  },
  {
    ordering: 'a refund of a renewal that kept its period, after a purchase of a second subscription', steps: [
      ...januaryPaidAfterFebruary, { ...secondStarts, bought: 'second' }, februaryRefunded,
    ], ends: { status: 'canceled', periodEnds: '2027-02-15', accessEnds: '2027-02-24', cancellationRequests: ['first'] },
  },
  ...[
    { expiry: 'the kept period end', staffGrantsUntil: '2027-02-15' },
    { expiry: 'the automatic expiry of the kept period', staffGrantsUntil: '2027-02-18' },
  ].flatMap(({ expiry, staffGrantsUntil }) => [
    {
      ordering: `an earlier period end from the provider, after staff set ${expiry}`, steps: [
        ...januaryPaidAfterFebruary, { on: '2027-01-21', staffGrantsUntil }, { on: '2027-01-25', providerPeriodEnds: '2027-02-01' },
      ], ends: { status: 'active', periodEnds: '2027-02-01', accessEnds: staffGrantsUntil },
    },
    {
      ordering: `an adoption with an earlier end, after staff set ${expiry}`, steps: [
        ...januaryPaidAfterFebruary, { on: '2027-01-21', staffGrantsUntil }, { on: '2027-01-25', adoptedPaidUntil: '2027-02-01' },
      ], ends: { status: 'active', periodEnds: '2027-02-01', accessEnds: staffGrantsUntil },
    },
  ] satisfies Ordering[]),
  {
    ordering: 'a renewal without a period, after the subscription ended early and was adopted with the kept end', steps: [
      ...januaryPaidAfterFebruary, { on: '2027-01-22', endedOn: '2027-02-01' }, { on: '2027-01-24', adoptedPaidUntil: '2027-02-15' }, { on: '2027-01-26', paid: 'unknown-period' },
    ], ends: { status: 'active', periodEnds: '2027-03-15', accessEnds: '2027-03-18' },
  },
  {
    ordering: 'an older renewal while a past-due second subscription for the product runs', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-02-02' }, { on: '2027-01-03', subscription: 'second', failed: 'second-january' },
      februaryPaid, januaryPaid,
    ], ends: { status: 'active', periodEnds: '2027-02-15', accessEnds: '2027-02-18' },
  },
  {
    ordering: 'a refund of a renewal that kept its period, after a scheduled cancellation shortened the automatic access', steps: [
      ...januaryPaidAfterFebruary, { on: '2027-01-21', cancelsAtPeriodEnd: '2027-02-15' }, proratedOn('2027-01-22'), februaryRefunded,
    ], ends: { status: 'active', periodEnds: '2027-02-15', accessEnds: '2027-02-15' },
  },
  {
    ordering: 'an earlier period end from the provider, after a scheduled cancellation shortened the automatic access', steps: [
      ...januaryPaidAfterFebruary, { on: '2027-01-21', cancelsAtPeriodEnd: '2027-02-15' }, { on: '2027-01-25', providerPeriodEnds: '2027-02-01' },
    ], ends: { status: 'active', periodEnds: '2027-02-01', accessEnds: '2027-02-15' },
  },
  {
    ordering: 'an earlier period end from the provider, after staff set an expiry and a scheduled cancellation shortened it', steps: [
      ...januaryPaidAfterFebruary, { on: '2027-01-21', staffGrantsUntil: '2027-02-18' }, { on: '2027-01-22', cancelsAtPeriodEnd: '2027-02-15' },
      { on: '2027-01-25', providerPeriodEnds: '2027-02-01' },
    ], ends: { status: 'active', periodEnds: '2027-02-01', accessEnds: '2027-02-15' },
  },
  {
    ordering: 'an earlier period end from the provider, after an event of an expired second subscription left the access as it was', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-01-10' }, ...januaryPaidAfterFebruary,
      { on: '2027-01-21', subscription: 'second', providerPeriodEnds: '2027-01-10' }, { on: '2027-01-25', providerPeriodEnds: '2027-02-01' },
    ], ends: { status: 'active', periodEnds: '2027-02-01', accessEnds: '2027-02-18' },
  },
  {
    ordering: 'an early end of the subscription after a renewal kept its period', steps: [
      ...januaryPaidAfterFebruary, { on: '2027-01-22', endedOn: '2027-02-01' },
    ], ends: { status: 'canceled', periodEnds: '2027-02-01', accessEnds: '2027-02-01' },
  },
  {
    ordering: 'a purchase of a second subscription after a renewal kept its period', steps: [
      ...januaryPaidAfterFebruary, { ...secondStarts, bought: 'second' },
    ], ends: { status: 'active', periodEnds: '2027-02-15', accessEnds: '2027-02-24' },
  },
  {
    ordering: 'a renewal of an expired second subscription after a renewal kept its period', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-01-10' }, ...januaryPaidAfterFebruary,
      { on: '2027-01-22', subscription: 'second', paid: 'second-january', through: '2027-02-10' },
    ], ends: { status: 'active', periodEnds: '2027-02-15', accessEnds: '2027-02-13' },
  },
  {
    ordering: 'an adoption of an ended second subscription after a renewal kept its period', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-01-10' }, { on: '2027-01-11', subscription: 'second', endedOn: '2027-01-10' },
      ...januaryPaidAfterFebruary, { ...secondStarts, adoptedAfterEnding: '2027-01-10' },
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
    ], ends: { status: 'active', periodEnds: '2027-02-15', accessEnds: '2027-02-18' },
  },
  { ordering: 'a failed renewal paid after the next one, when its own period has ended', steps: [...lateFebruary], ends: { status: 'active', periodEnds: '2027-03-15', accessEnds: '2027-03-18' } },
  ...[
    { withdrawal: 'a refund', step: februaryRefunded },
    { withdrawal: 'a dispute', step: { on: '2027-01-25', disputed: 'february' } },
  ].flatMap(({ withdrawal, step }) => [
    {
      ordering: `${withdrawal} of a renewal that kept its period, after a shorter staff window, an ordinary update and an unpaid adoption`, steps: [
        ...januaryPaidAfterFebruary, shorterStaffWindow, { on: '2027-01-22', providerPeriodEnds: '2027-02-15' }, { on: '2027-01-23', adoptedUnpaidUntil: '2027-02-01' }, step,
      ], ends: { status: 'canceled', periodEnds: '2027-02-01', accessEnds: '2027-01-25', cancellationRequests: ['first'] },
    },
  ] satisfies Ordering[]),
  {
    ordering: 'a refund of a renewal that kept its period, after a shorter staff window, a scheduled cancellation and an unpaid adoption', steps: [
      ...januaryPaidAfterFebruary, shorterStaffWindow, { on: '2027-01-22', cancelsAtPeriodEnd: '2027-02-15' }, { on: '2027-01-23', adoptedUnpaidUntil: '2027-02-01' }, februaryRefunded,
    ], ends: { status: 'canceled', periodEnds: '2027-02-01', accessEnds: '2027-01-25', cancellationRequests: ['first'] },
  },
  {
    ordering: 'accepted limit, another payment covers the product: a refund of a renewal that kept its period, after a shorter staff window, an ordinary update and an unpaid adoption of a second subscription', steps: [
      ...secondPaidThroughJanuary, ...januaryPaidAfterFebruary, shorterStaffWindow, { on: '2027-01-22', providerPeriodEnds: '2027-02-15' },
      { on: '2027-01-23', subscription: 'second', adoptedUnpaidUntil: '2027-02-01' }, februaryRefunded,
    ], ends: canceledWhileOthersPay,
  },
  {
    ordering: 'an older renewal after an import moved the start of the access', steps: [
      { on: '2027-01-10', importedUntil: '2027-02-18' }, februaryPaid, { on: '2027-01-16', importMovesStartTo: '2027-01-24' }, { ...januaryPaid, on: '2027-01-17' },
    ], ends: { status: 'active', periodEnds: '2027-02-15', accessEnds: '2027-02-18', accessStarts: '2027-01-17' },
  },
  { ordering: 'an older renewal while a second subscription has a failed newer invoice', steps: [...secondPastDue, ...januaryPaidAfterFebruary], ends: februaryKept },
  { ordering: 'a refund of a renewal that kept its period, while a second subscription has a failed newer invoice', steps: [...secondPastDue, ...januaryPaidAfterFebruary, februaryRefunded], ends: canceledByRefund },

  { ordering: 'a refund of the newest renewal, after a failed older one was paid late', steps: [...lateFebruary, refundedOn('2027-02-22', 'march')], ends: { status: 'canceled', periodEnds: '2027-03-15', accessEnds: '2027-02-22', cancellationRequests: ['first'] } },
  { ordering: 'a refund of the older renewal that was paid late', steps: [...lateFebruary, refundedOn('2027-02-22', 'february')], ends: { status: 'active', periodEnds: '2027-03-15', accessEnds: '2027-03-18' } },
  { ordering: 'a refund of a renewal that kept its period after an adoption read an earlier paid end', steps: [...januaryPaidAfterFebruary, { on: '2027-01-21', adoptedPaidUntil: '2027-02-01' }, februaryRefunded], ends: { status: 'canceled', periodEnds: '2027-02-01', accessEnds: '2027-01-25', cancellationRequests: ['first'] } },
  { ordering: 'a dispute of a renewal that kept its period, after the provider shortened it', steps: [...januaryPaidAfterFebruary, { on: '2027-01-21', providerPeriodEnds: '2027-02-10' }, { on: '2027-01-25', disputed: 'february' }], ends: { status: 'canceled', periodEnds: '2027-02-10', accessEnds: '2027-01-25', cancellationRequests: ['first'] } },
  { ordering: 'a refund of a renewal that kept its period after staff set a longer window', steps: [...januaryPaidAfterFebruary, { on: '2027-01-21', staffGrantsUntil: '2027-03-31' }, februaryRefunded], ends: canceledByRefund },
  { ordering: 'a dispute of a renewal that kept its period after staff revoked the access', steps: [...januaryPaidAfterFebruary, { on: '2027-01-21', staffRevokes: true }, { on: '2027-01-25', disputed: 'february' }], ends: canceledByRefund },
  { ordering: 'an older renewal after staff granted lifetime access', steps: [februaryPaid, { on: '2027-01-16', staffGrantsLifetime: true }, januaryPaid], ends: { status: 'active', periodEnds: '2027-02-15', accessEnds: null } },
  { ordering: 'an older renewal after staff revoked the access', steps: [februaryPaid, { on: '2027-01-16', staffRevokes: true }, januaryPaid], ends: { status: 'active', periodEnds: '2027-02-15', accessEnds: '2027-01-18' } },
  { ordering: 'an older renewal after staff set a shorter window', steps: [februaryPaid, { on: '2027-01-16', staffGrantsUntil: '2027-01-17' }, januaryPaid], ends: { status: 'active', periodEnds: '2027-02-15', accessEnds: '2027-01-18' } },
  {
    ordering: 'refunds of a renewal that kept its period and then of the renewal of a second subscription', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-01-10' }, ...januaryPaidAfterFebruary, secondRenewed, februaryRefunded,
      { on: '2027-01-26', subscription: 'second', refunded: 'second-january' },
    ], ends: { status: 'canceled', periodEnds: '2027-02-15', accessEnds: '2027-01-26', cancellationRequests: ['first', 'second'] },
  },
  {
    ordering: 'a dispute of the renewal of a second subscription and then a refund of a renewal that kept its period', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2027-01-10' }, ...januaryPaidAfterFebruary, secondRenewed,
      { on: '2027-01-24', subscription: 'second', disputed: 'second-january' }, februaryRefunded,
    ], ends: { status: 'canceled', periodEnds: '2027-02-15', accessEnds: '2027-01-25', cancellationRequests: ['second', 'first'] },
  },
  {
    ordering: 'a refund of a renewal that kept its period while a second subscription without orders is adopted unpaid', steps: [
      ...januaryPaidAfterFebruary, { ...secondStarts, adoptedUnpaidUntil: '2027-02-02' }, februaryRefunded,
    ], ends: canceledByRefund,
  },
  {
    ordering: 'a refund of a renewal that kept its period after staff set its automatic expiry, while a second subscription is paid through the same end', steps: [
      ...januaryPaidAfterFebruary, { ...secondStarts, adoptedPaidUntil: '2027-02-15' }, { ...februaryPaid, on: '2027-01-21', subscription: 'second' },
      { on: '2027-01-22', staffGrantsUntil: '2027-02-18' }, februaryRefunded,
    ], ends: canceledWhileOthersPay,
  },
  {
    ordering: 'accepted limit, another payment covers the product: a refund of a renewal that kept its period after staff set its automatic expiry, while a second subscription is adopted unpaid', steps: [
      ...secondPaidThroughJanuary, ...januaryPaidAfterFebruary, { ...secondStarts, adoptedUnpaidUntil: '2027-02-02' }, { on: '2027-01-22', staffGrantsUntil: '2027-02-18' }, februaryRefunded,
    ], ends: canceledWhileOthersPay,
  },
  {
    ordering: 'a dispute of a renewal that kept its period after a paid adoption confirmed it and staff set a shorter window', steps: [
      februaryPaid, { on: '2027-01-16', adoptedPaidUntil: '2027-02-15' }, januaryPaid, shorterStaffWindow, { on: '2027-01-25', disputed: 'february' },
    ], ends: canceledByRefund,
  },
  { ordering: 'an older renewal paid after a dispute of the newer one ended the subscription', steps: [februaryPaid, { on: '2027-01-18', disputed: 'february' }, januaryPaid], ends: { status: 'canceled', periodEnds: '2027-02-15', accessEnds: '2027-01-18', cancellationRequests: ['first'] } },
  ...[
    { value: 'no', becomes: null }, { value: 'an unreadable', becomes: 'next month' }, { value: 'an empty', becomes: '' },
  ].flatMap(({ value, becomes }) => [
    {
      ordering: `accepted limit, order with ${value} recorded period end: an older renewal paid after a newer one`,
      steps: [februaryPaid, { on: '2027-01-16', recordedEndOf: 'february', becomes }, januaryPaid], ends: { status: 'active', periodEnds: '2027-01-15', accessEnds: '2027-01-18' },
    },
    {
      ordering: `accepted limit, order with ${value} recorded period end: a refund of the newer renewal, after it kept its period`,
      steps: [...januaryPaidAfterFebruary, { on: '2027-01-22', recordedEndOf: 'february', becomes }, februaryRefunded], ends: februaryKept,
    },
  ] satisfies Ordering[]),
  {
    ordering: 'accepted limit, plan change to a shorter period: a full refund of the newest month, paid after its own period ended', steps: [
      { on: '2026-12-15', paid: 'yearly', through: '2027-12-15' }, { on: '2027-02-01', providerPeriodEnds: '2027-03-01' },
      { on: '2027-03-05', paid: 'month', through: '2027-03-01' }, refundedOn('2027-03-06', 'month'),
    ], ends: { status: 'active', periodEnds: '2027-03-01', accessEnds: '2027-03-06' },
  },
  {
    ordering: 'accepted limit, older period still running: an older renewal paid after a newer one', steps: [
      februaryPaid, { ...januaryPaid, through: '2027-01-25' },
    ], ends: { status: 'active', periodEnds: '2027-01-25', accessEnds: '2027-01-28' },
  },
  {
    ordering: 'a refund of the first of two payments for a period, after an older renewal was paid', steps: [
      februaryPaid, { ...februaryPaidAgain, on: '2027-01-16' }, januaryPaid, februaryRefunded,
    ], ends: februaryKept,
  },
  { ordering: 'refunds of the newer renewal and then of the older one that was paid late', steps: [...januaryPaidAfterFebruary, februaryRefunded, refundedOn('2027-01-26', 'january')], ends: { ...canceledByRefund, accessEnds: '2027-01-26' } },
  { ordering: 'an older renewal paid after the next one failed', steps: [februaryPaid, { on: '2027-02-15', failed: 'march' }, { ...januaryPaid, on: '2027-02-16' }], ends: februaryKept },
];

it.each(orderings.map((entry) => [entry.ordering, entry] as const))('%s', async (_ordering, { steps, ends }) => {
  const { status, periodEnds, accessEnds, accessStarts, cancellationRequests = [] } = ends;
  expect(await histories.accessAfter(steps)).toMatchObject({
    status, cancellationRequests, periodEnds: day(periodEnds), accessEnds: accessEnds === null ? null : day(accessEnds),
    ...(accessStarts === undefined ? {} : { accessStarts: day(accessStarts) }),
  });
});
