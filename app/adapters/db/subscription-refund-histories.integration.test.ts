import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { day, openSubscriptionHistories, type Step, type StripeKeyOwner } from './subscription-history-test-helpers.js';

const januaryEnd = '2027-01-15';
const februaryEnd = '2027-02-15';
const secondEnd = '2027-02-02';
const decemberPaid: Step = { on: '2026-12-15', paid: 'december', through: januaryEnd };
const februaryPaid: Step = { on: '2027-01-15', paid: 'february', through: februaryEnd };
const januaryPaidLate: Step = { on: '2027-01-20', paid: 'january', through: januaryEnd };
const proratedOn = (on: string): Step => ({ on, prorationPaid: 'proration' });
const refundedOn = (on: string, refunded: string): Step => ({ on, refunded });
const disputedOn = (on: string, disputed: string): Step => ({ on, disputed });
const januaryPaidAfterFebruary: Step[] = [februaryPaid, januaryPaidLate];
const februaryRefunded = refundedOn('2027-01-25', 'february');
const secondPaidThrough = (end: string): Step[] => [
  { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: end },
  { on: '2027-01-02', subscription: 'second', paid: 'second-january', through: end },
];
const adoptedAgainWithStaffAccess: Step[] = [{ on: '2027-01-26', adoptedPaidUntil: februaryEnd }, { on: '2027-01-26', staffGrantsUntil: '2027-03-01' }];

interface Ends { status: 'active' | 'past_due' | 'canceled'; periodEnds: string; accessEnds: string | null; cancellationRequests: string[] }
const active = (periodEnds: string, accessEnds: string | null): Ends => ({ status: 'active', periodEnds, accessEnds, cancellationRequests: [] });
const pastDue = (periodEnds: string, accessEnds: string): Ends => ({ ...active(periodEnds, accessEnds), status: 'past_due' });
const canceled = (periodEnds: string, accessEnds: string | null, cancellationRequests = ['first']): Ends => ({ status: 'canceled', periodEnds, accessEnds, cancellationRequests });
const februaryKept = active(februaryEnd, '2027-02-18');
const stored = ({ status, periodEnds, accessEnds, cancellationRequests }: Ends) => ({
  status, cancellationRequests, periodEnds: day(periodEnds), accessEnds: accessEnds === null ? null : day(accessEnds),
});

const refundsAfterLateInvoice: { history: string; steps: Step[]; ends: Ends }[] = [
  { history: 'both invoices settled at the same instant', steps: [februaryPaid, { ...januaryPaidLate, on: '2027-01-15' }, februaryRefunded], ends: februaryKept },
  { history: 'both invoices settled at the same instant with a failure in between', steps: [februaryPaid, { on: '2027-01-15', failed: 'january' }, { ...januaryPaidLate, on: '2027-01-15' }, februaryRefunded], ends: februaryKept },
  { history: 'the older renewal refunded first', steps: [...januaryPaidAfterFebruary, refundedOn('2027-01-23', 'january'), februaryRefunded], ends: canceled('2027-01-23', '2027-01-25') },
  { history: 'the older renewal refunded first, after a paid proration', steps: [...januaryPaidAfterFebruary, proratedOn('2027-01-21'), refundedOn('2027-01-23', 'january'), februaryRefunded], ends: februaryKept },
  { history: 'the older renewal refunded first, while a second subscription pays', steps: [...secondPaidThrough(secondEnd), ...januaryPaidAfterFebruary, refundedOn('2027-01-23', 'january'), februaryRefunded], ends: canceled('2027-01-23', '2027-01-23') },
  { history: 'a third subscription adopted without orders', steps: [...secondPaidThrough(secondEnd), ...januaryPaidAfterFebruary, { on: '2027-01-21', subscription: 'third', adoptedPaidUntil: '2027-02-12' }, februaryRefunded], ends: februaryKept },
  {
    history: 'a third subscription paid through the same end with a failed next invoice', steps: [
      ...secondPaidThrough(secondEnd), ...januaryPaidAfterFebruary, { on: '2027-01-21', subscription: 'third', adoptedPaidUntil: februaryEnd },
      { on: '2027-01-21', subscription: 'third', paid: 'third-february', through: februaryEnd }, { on: '2027-01-22', subscription: 'third', failed: 'third-march' }, februaryRefunded,
    ], ends: februaryKept,
  },
  { history: 'a second subscription adopted unpaid', steps: [...secondPaidThrough('2027-01-14'), ...januaryPaidAfterFebruary, { on: '2027-01-21', subscription: 'second', adoptedUnpaidUntil: secondEnd }, februaryRefunded], ends: februaryKept },
  { history: 'a second subscription scheduled to cancel', steps: [...secondPaidThrough(secondEnd), ...januaryPaidAfterFebruary, { on: '2027-01-21', subscription: 'second', cancelsAtPeriodEnd: secondEnd }, februaryRefunded], ends: active(februaryEnd, secondEnd) },
  {
    history: 'a second subscription changed from yearly to monthly', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2028-01-02' }, { on: '2027-01-02', subscription: 'second', paid: 'second-yearly', through: '2028-01-02' },
      { on: '2027-01-03', subscription: 'second', paid: 'second-monthly', through: secondEnd }, ...januaryPaidAfterFebruary, februaryRefunded,
    ], ends: februaryKept,
  },
  ...[refundedOn('2027-01-27', 'february'), disputedOn('2027-01-27', 'february')].flatMap((second) => [
    { history: `a second ${'disputed' in second ? 'withdrawal as a dispute' : 'refund'} after a new adoption and staff access`, steps: [...januaryPaidAfterFebruary, februaryRefunded, ...adoptedAgainWithStaffAccess, second], ends: active(februaryEnd, '2027-03-01') },
    { history: `a second ${'disputed' in second ? 'withdrawal as a dispute' : 'refund'} after a new adoption and staff access, while a second subscription pays`, steps: [...secondPaidThrough(secondEnd), ...januaryPaidAfterFebruary, februaryRefunded, ...adoptedAgainWithStaffAccess, second], ends: active(februaryEnd, '2027-03-01') },
  ]),
  { history: 'a scheduled cancellation dated before the refund and delivered after it', steps: [...januaryPaidAfterFebruary, proratedOn('2027-01-21'), februaryRefunded, { on: '2027-01-26', cancelsAtPeriodEnd: februaryEnd, dated: '2027-01-23' }], ends: active(februaryEnd, februaryEnd) },
  { history: 'the older renewal refunded while the newer one stays paid', steps: [...januaryPaidAfterFebruary, refundedOn('2027-01-23', 'january')], ends: canceled('2027-01-23', '2027-01-23') },
  { history: 'the older renewal disputed while the newer one stays paid', steps: [...januaryPaidAfterFebruary, disputedOn('2027-01-23', 'january')], ends: canceled('2027-01-23', '2027-01-23') },
];

const newestRenewalPaidAfterItsPeriod: Step[] = [decemberPaid, { on: '2027-02-20', paid: 'january', through: februaryEnd }];
const planChangedToShorterPeriod: Step[] = [
  februaryPaid, { on: '2027-01-16', paid: 'shorter', through: secondEnd }, { on: '2027-01-17', subscription: 'second', adoptedPaidUntil: februaryEnd },
];
const refundsWithoutLateInvoice: { history: string; steps: Step[]; ends: Ends }[] = [
  ...[{ withdrawal: 'refund', on: refundedOn }, { withdrawal: 'dispute', on: disputedOn }].flatMap(({ withdrawal, on }) => [
    { history: `a ${withdrawal} of the only payment`, steps: [februaryPaid, on('2027-01-25', 'february')], ends: canceled('2027-01-25', '2027-01-25') },
    { history: `a ${withdrawal} of the latest payment`, steps: [decemberPaid, februaryPaid, on('2027-01-25', 'february')], ends: canceled('2027-01-25', '2027-01-25') },
    { history: `a ${withdrawal} of an earlier payment`, steps: [decemberPaid, februaryPaid, on('2027-01-25', 'december')], ends: februaryKept },
    { history: `a ${withdrawal} of the latest payment after a failed next invoice`, steps: [decemberPaid, februaryPaid, { on: '2027-01-20', failed: 'march' }, on('2027-01-25', 'february')], ends: pastDue(februaryEnd, '2027-01-25') },
    { history: `a ${withdrawal} of the latest renewal after a paid proration`, steps: [decemberPaid, februaryPaid, proratedOn('2027-01-21'), on('2027-01-25', 'february')], ends: februaryKept },
    { history: `a ${withdrawal} of the latest payment while a second subscription pays`, steps: [...secondPaidThrough(secondEnd), februaryPaid, on('2027-01-25', 'february')], ends: canceled('2027-01-25', '2027-01-25') },
    { history: `a ${withdrawal} of an earlier payment while a second subscription pays`, steps: [decemberPaid, ...secondPaidThrough(secondEnd), februaryPaid, on('2027-01-25', 'december')], ends: februaryKept },
    { history: `a ${withdrawal} of the latest payment after its period ended`, steps: [februaryPaid, on('2027-02-20', 'february')], ends: canceled(februaryEnd, februaryEnd) },
    { history: `a ${withdrawal} of the newest renewal paid after its own period ended`, steps: [...newestRenewalPaidAfterItsPeriod, on('2027-02-21', 'january')], ends: canceled(februaryEnd, februaryEnd) },
    { history: `a ${withdrawal} of an earlier payment after the newest renewal was paid after its own period ended`, steps: [...newestRenewalPaidAfterItsPeriod, on('2027-02-21', 'december')], ends: active(februaryEnd, '2027-02-21') },
    { history: `a ${withdrawal} of the first renewal after a plan change to a shorter period`, steps: [...planChangedToShorterPeriod, on('2027-01-25', 'february')], ends: active(secondEnd, februaryEnd) },
  ]),
  { history: 'a full refund after a partial one', steps: [decemberPaid, februaryPaid, { on: '2027-01-18', partiallyRefunded: 'february' }, februaryRefunded], ends: canceled('2027-01-25', '2027-01-25') },
  { history: 'refunds of both payments', steps: [decemberPaid, februaryPaid, februaryRefunded, refundedOn('2027-01-26', 'december')], ends: canceled('2027-01-25', '2027-01-26') },
];

const withdrawalsAfterLateInvoice: { history: string; steps: Step[]; ends: Ends }[] = [
  { withdrawal: 'refund', on: refundedOn }, { withdrawal: 'dispute', on: disputedOn },
].flatMap(({ withdrawal, on }) => {
  const februaryWithdrawn = [...januaryPaidAfterFebruary, on('2027-01-25', 'february')];
  const marchPaid: Step = { on: '2027-02-15', paid: 'march', through: '2027-03-15' };
  const staffRevokes: Step = { on: '2027-01-26', staffRevokes: true };
  return [
    { history: `a ${withdrawal} of the kept period`, steps: februaryWithdrawn, ends: februaryKept },
    {
      history: `a ${withdrawal} of the kept period, after a second subscription was paid through an earlier end`, steps: [
        ...januaryPaidAfterFebruary, { on: '2027-01-21', subscription: 'second', adoptedPaidUntil: secondEnd },
        { on: '2027-01-21', subscription: 'second', paid: 'second-january', through: secondEnd }, on('2027-01-25', 'february'),
      ], ends: active(februaryEnd, '2027-02-05'),
    },
    {
      history: `a ${withdrawal} of the second of two payments for the kept period, after an adoption confirmed it`, steps: [
        februaryPaid, { on: '2027-01-16', paid: 'february-again', through: februaryEnd }, januaryPaidLate,
        { on: '2027-01-22', adoptedPaidUntil: februaryEnd }, on('2027-01-25', 'february-again'),
      ], ends: februaryKept,
    },
    {
      history: `a ${withdrawal} of the newer renewal and then of the older one, paid late after the next one failed`, steps: [
        februaryPaid, { on: '2027-02-15', failed: 'march' }, on('2027-02-18', 'february'), { ...januaryPaidLate, on: '2027-02-20' }, on('2027-02-25', 'january'),
      ], ends: canceled(januaryEnd, januaryEnd),
    },
    { history: `a ${withdrawal} of the kept period and then of the late older renewal`, steps: [...februaryWithdrawn, on('2027-01-26', 'january')], ends: canceled('2027-01-26', '2027-01-26') },
    { history: `a ${withdrawal} of the newer renewal whose recorded end the provider corrected before the late payment`, steps: [februaryPaid, { on: '2027-01-16', providerPeriodEnds: '2027-02-10' }, januaryPaidLate, on('2027-01-25', 'february')], ends: active(januaryEnd, '2027-01-25') },
    { history: `a ${withdrawal} of the kept period and then the next payment`, steps: [...februaryWithdrawn, marchPaid], ends: active('2027-03-15', '2027-03-18') },
    { history: `a ${withdrawal} of the kept period and then a staff revocation, which leaves the subscription active`, steps: [...februaryWithdrawn, staffRevokes], ends: active(februaryEnd, '2027-01-26') },
    { history: `a ${withdrawal} of the kept period, a staff revocation and then the next payment, which restores the access`, steps: [...februaryWithdrawn, staffRevokes, marchPaid], ends: active('2027-03-15', '2027-03-18') },
    { history: `a ${withdrawal} of the kept period and then a cancellation at the provider, which ends the access`, steps: [...februaryWithdrawn, { on: '2027-01-26', providerDeletes: true }], ends: canceled('2027-01-26', '2027-01-26', []) },
  ];
});

const staffLifetime: Step = { on: '2027-01-16', staffGrantsLifetime: true };
const longestAccessAfterRefund: { history: string; steps: Step[]; ends: Ends }[] = [
  { history: 'the kept period end and three days of grace, while a second subscription pays', steps: [...secondPaidThrough(secondEnd), ...januaryPaidAfterFebruary, februaryRefunded], ends: februaryKept },
  { history: 'the kept period end and three days of grace, after a paid proration', steps: [...januaryPaidAfterFebruary, proratedOn('2027-01-21'), februaryRefunded], ends: februaryKept },
  { history: 'a later date staff set before the late payment, while a second subscription pays', steps: [...secondPaidThrough(secondEnd), februaryPaid, { on: '2027-01-16', staffGrantsUntil: '2027-06-01' }, januaryPaidLate, februaryRefunded], ends: active(februaryEnd, '2027-06-01') },
  { history: 'no end for lifetime access staff granted before the late payment, while a second subscription pays', steps: [...secondPaidThrough(secondEnd), februaryPaid, staffLifetime, januaryPaidLate, februaryRefunded], ends: active(februaryEnd, null) },
  { history: 'no end for lifetime access from a one-time purchase before the late payment', steps: [februaryPaid, { on: '2027-01-16', boughtOnce: 'once' }, januaryPaidLate, februaryRefunded], ends: active(februaryEnd, null) },
  { history: 'no end for lifetime access when nothing else pays', steps: [februaryPaid, staffLifetime, januaryPaidLate, februaryRefunded], ends: active(februaryEnd, null) },
];

describe.each(['workspace', 'organization'] satisfies StripeKeyOwner[])('refunds and disputes of subscription payments with the %s key', (keyOwner) => {
  let histories: Awaited<ReturnType<typeof openSubscriptionHistories>>;
  beforeAll(async () => { histories = await openSubscriptionHistories(`together_period_refunds_${keyOwner}`, keyOwner); }, 60_000);
  afterAll(async () => { await histories?.close(); });

  it.each(refundsAfterLateInvoice)('settles a withdrawal after a late older invoice: $history', async ({ steps, ends }) => {
    expect(await histories.accessAfter(steps)).toMatchObject(stored(ends));
  });

  it.each(withdrawalsAfterLateInvoice)('settles $history', async ({ steps, ends }) => {
    expect(await histories.accessAfter(steps)).toMatchObject(stored(ends));
  });

  it.each(refundsWithoutLateInvoice)('ends an ordinary withdrawal: $history', async ({ steps, ends }) => {
    expect(await histories.accessAfter(steps)).toMatchObject(stored(ends));
  });

  it.each(longestAccessAfterRefund)('keeps access after the refund of a kept period until $history', async ({ steps, ends }) => {
    expect(await histories.accessAfter(steps)).toMatchObject(stored(ends));
  });
});
