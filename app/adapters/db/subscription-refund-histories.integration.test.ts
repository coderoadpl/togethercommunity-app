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
const stored = ({ status, periodEnds, accessEnds, cancellationRequests }: Ends) => ({
  status, cancellationRequests, periodEnds: day(periodEnds), accessEnds: accessEnds === null ? null : day(accessEnds),
});

const randomFrom = (seed: number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
};

const lateInvoice = 'january';
const withoutLateInvoice = (steps: readonly Step[]): Step[] => steps.filter((step) => !(step.subscription === undefined
  && (('paid' in step && step.paid === lateInvoice) || ('failed' in step && step.failed === lateInvoice) || ('refunded' in step && step.refunded === lateInvoice) || ('disputed' in step && step.disputed === lateInvoice))));

const refundAfterLateInvoice = (seed: number): Step[] => {
  const random = randomFrom(seed);
  const oneOf = <Value>(values: readonly [Value, ...Value[]]): Value => values[Math.floor(random() * values.length)] ?? values[0];
  const sometimes = (chance: number, make: () => Step[]): Step[] => random() < chance ? make() : [];
  const dayBetween = (first: number, last: number): string => `2027-01-${String(first + Math.floor(random() * (last - first + 1))).padStart(2, '0')}`;
  const keptEnd = oneOf([februaryEnd, februaryEnd, '2028-01-15']);
  const withdrawalOf = (on: string, invoice: string): Step => random() < 0.5 ? { on, refunded: invoice } : { on, disputed: invoice };
  const otherSubscription = (subscription: 'second' | 'third'): Step[] => {
    const on = dayBetween(2, 20);
    const end = oneOf(['2027-02-02', '2027-02-12', februaryEnd]);
    return [
      oneOf<Step>([{ on, subscription, adoptedPaidUntil: end }, { on, subscription, adoptedUnpaidUntil: end }, { on, subscription, bought: subscription }]),
      ...sometimes(0.6, () => [
        { on, subscription, paid: `${subscription}-first`, through: end },
        ...sometimes(0.3, () => [{ ...withdrawalOf(dayBetween(21, 28), `${subscription}-first`), subscription }]),
      ]),
      ...sometimes(0.3, () => [{ on: dayBetween(21, 24), subscription, failed: `${subscription}-next` }]),
      ...sometimes(0.3, () => [{ on: dayBetween(21, 24), subscription, cancelsAtPeriodEnd: end }]),
    ];
  };
  const before: Step[] = [
    ...sometimes(0.3, () => [{ on: '2026-12-15', paid: 'december', through: januaryEnd }]),
    ...sometimes(0.15, () => [{ on: '2026-12-20', boughtOnce: 'once' }]),
    ...sometimes(0.4, () => otherSubscription('second')),
    ...sometimes(0.2, () => otherSubscription('third')),
  ];
  const latePaidOn = oneOf(['2027-01-15', '2027-01-16', '2027-01-20']);
  const renewals: Step[] = [
    ...sometimes(0.3, () => [{ on: '2027-01-14', failed: lateInvoice }]),
    { on: '2027-01-15', paid: 'february', through: keptEnd },
    ...sometimes(0.3, () => [{ on: '2027-01-15', failed: lateInvoice }]),
    { on: latePaidOn, paid: lateInvoice, through: januaryEnd },
  ];
  const between: Step[] = [
    ...sometimes(0.25, () => [proratedOn(dayBetween(15, 24))]),
    ...sometimes(0.25, () => [{ on: dayBetween(16, 24), providerPeriodEnds: keptEnd }]),
    ...sometimes(0.15, () => [{ on: dayBetween(16, 24), cancelsAtPeriodEnd: keptEnd }]),
    ...sometimes(0.15, () => [{ on: dayBetween(16, 24), adoptedPaidUntil: keptEnd }]),
    ...sometimes(0.15, () => [{ on: dayBetween(16, 24), partiallyRefunded: 'february' }]),
    ...sometimes(0.15, () => [{ on: dayBetween(16, 24), staffGrantsUntil: oneOf(['2027-01-27', '2027-02-18', '2027-03-01']) }]),
    ...sometimes(0.05, () => [{ on: dayBetween(21, 24), staffRevokes: true }]),
    ...sometimes(0.05, () => [{ on: dayBetween(16, 24), staffGrantsLifetime: true }]),
    ...sometimes(0.15, () => [{ on: dayBetween(21, 24), paid: 'yearly', through: '2028-01-20' }]),
    ...sometimes(0.15, () => [{ on: dayBetween(21, 24), refunded: lateInvoice }]),
  ];
  const after: Step[] = [
    withdrawalOf('2027-01-25', 'february'),
    ...sometimes(0.2, () => [{ on: '2027-01-26', adoptedPaidUntil: keptEnd }]),
    ...sometimes(0.2, () => [{ on: '2027-01-26', staffGrantsUntil: '2027-03-01' }]),
    ...sometimes(0.4, () => [withdrawalOf('2027-01-27', 'february')]),
  ];
  return [...before, ...renewals, ...between, ...after]
    .map((step, position) => ({ step, position })).sort((a, b) => a.step.on.localeCompare(b.step.on) || a.position - b.position).map(({ step }) => step);
};

const refundsAfterLateInvoice: { history: string; steps: Step[]; ends: Ends }[] = [
  { history: 'both invoices settled at the same instant', steps: [februaryPaid, { ...januaryPaidLate, on: '2027-01-15' }, februaryRefunded], ends: canceled(februaryEnd, '2027-01-25') },
  { history: 'both invoices settled at the same instant with a failure in between', steps: [februaryPaid, { on: '2027-01-15', failed: 'january' }, { ...januaryPaidLate, on: '2027-01-15' }, februaryRefunded], ends: canceled(februaryEnd, '2027-01-25') },
  { history: 'the older renewal refunded first', steps: [...januaryPaidAfterFebruary, refundedOn('2027-01-23', 'january'), februaryRefunded], ends: canceled(februaryEnd, '2027-01-25') },
  { history: 'the older renewal refunded first, after a paid proration', steps: [...januaryPaidAfterFebruary, proratedOn('2027-01-21'), refundedOn('2027-01-23', 'january'), februaryRefunded], ends: active(februaryEnd, '2027-02-18') },
  { history: 'the older renewal refunded first, while a second subscription pays', steps: [...secondPaidThrough(secondEnd), ...januaryPaidAfterFebruary, refundedOn('2027-01-23', 'january'), februaryRefunded], ends: canceled(februaryEnd, '2027-02-18') },
  { history: 'a third subscription adopted without orders', steps: [...secondPaidThrough(secondEnd), ...januaryPaidAfterFebruary, { on: '2027-01-21', subscription: 'third', adoptedPaidUntil: '2027-02-12' }, februaryRefunded], ends: canceled(februaryEnd, '2027-02-18') },
  {
    history: 'a third subscription paid through the same end with a failed next invoice', steps: [
      ...secondPaidThrough(secondEnd), ...januaryPaidAfterFebruary, { on: '2027-01-21', subscription: 'third', adoptedPaidUntil: februaryEnd },
      { on: '2027-01-21', subscription: 'third', paid: 'third-february', through: februaryEnd }, { on: '2027-01-22', subscription: 'third', failed: 'third-march' }, februaryRefunded,
    ], ends: canceled(februaryEnd, '2027-02-18'),
  },
  { history: 'a second subscription adopted unpaid', steps: [...secondPaidThrough('2027-01-14'), ...januaryPaidAfterFebruary, { on: '2027-01-21', subscription: 'second', adoptedUnpaidUntil: secondEnd }, februaryRefunded], ends: canceled(februaryEnd, '2027-02-18') },
  { history: 'a second subscription scheduled to cancel', steps: [...secondPaidThrough(secondEnd), ...januaryPaidAfterFebruary, { on: '2027-01-21', subscription: 'second', cancelsAtPeriodEnd: secondEnd }, februaryRefunded], ends: canceled(februaryEnd, secondEnd) },
  {
    history: 'a second subscription changed from yearly to monthly', steps: [
      { on: '2027-01-02', subscription: 'second', adoptedPaidUntil: '2028-01-02' }, { on: '2027-01-02', subscription: 'second', paid: 'second-yearly', through: '2028-01-02' },
      { on: '2027-01-03', subscription: 'second', paid: 'second-monthly', through: secondEnd }, ...januaryPaidAfterFebruary, februaryRefunded,
    ], ends: canceled(februaryEnd, '2027-02-18'),
  },
  ...[refundedOn('2027-01-27', 'february'), disputedOn('2027-01-27', 'february')].flatMap((second) => [
    { history: `a second ${'disputed' in second ? 'withdrawal as a dispute' : 'refund'} after a new adoption and staff access`, steps: [...januaryPaidAfterFebruary, februaryRefunded, ...adoptedAgainWithStaffAccess, second], ends: canceled(februaryEnd, '2027-01-27', ['first', 'first']) },
    { history: `a second ${'disputed' in second ? 'withdrawal as a dispute' : 'refund'} after a new adoption and staff access, while a second subscription pays`, steps: [...secondPaidThrough(secondEnd), ...januaryPaidAfterFebruary, februaryRefunded, ...adoptedAgainWithStaffAccess, second], ends: canceled(februaryEnd, '2027-03-01', ['first', 'first']) },
  ]),
  { history: 'a scheduled cancellation dated before the refund and delivered after it', steps: [...januaryPaidAfterFebruary, proratedOn('2027-01-21'), februaryRefunded, { on: '2027-01-26', cancelsAtPeriodEnd: februaryEnd, dated: '2027-01-23' }], ends: active(februaryEnd, februaryEnd) },
  { history: 'the older renewal refunded while the newer one stays paid', steps: [...januaryPaidAfterFebruary, refundedOn('2027-01-23', 'january')], ends: active(februaryEnd, '2027-02-18') },
  { history: 'the older renewal disputed while the newer one stays paid', steps: [...januaryPaidAfterFebruary, disputedOn('2027-01-23', 'january')], ends: active(februaryEnd, '2027-02-18') },
];

const newestRenewalPaidAfterItsPeriod: Step[] = [decemberPaid, { on: '2027-02-20', paid: 'january', through: februaryEnd }];
const planChangedToShorterPeriod: Step[] = [
  februaryPaid, { on: '2027-01-16', paid: 'shorter', through: secondEnd }, { on: '2027-01-17', subscription: 'second', adoptedPaidUntil: februaryEnd },
];
const refundsWithoutLateInvoice: { history: string; steps: Step[]; ends: Ends }[] = [
  ...[{ withdrawal: 'refund', on: refundedOn }, { withdrawal: 'dispute', on: disputedOn }].flatMap(({ withdrawal, on }) => [
    { history: `a ${withdrawal} of the only payment`, steps: [februaryPaid, on('2027-01-25', 'february')], ends: canceled(februaryEnd, '2027-01-25') },
    { history: `a ${withdrawal} of the latest payment`, steps: [decemberPaid, februaryPaid, on('2027-01-25', 'february')], ends: canceled(februaryEnd, '2027-01-25') },
    { history: `a ${withdrawal} of an earlier payment`, steps: [decemberPaid, februaryPaid, on('2027-01-25', 'december')], ends: active(februaryEnd, '2027-02-18') },
    { history: `a ${withdrawal} of the latest payment after a failed next invoice`, steps: [decemberPaid, februaryPaid, { on: '2027-01-20', failed: 'march' }, on('2027-01-25', 'february')], ends: pastDue(februaryEnd, '2027-01-25') },
    { history: `a ${withdrawal} of the latest renewal after a paid proration`, steps: [decemberPaid, februaryPaid, proratedOn('2027-01-21'), on('2027-01-25', 'february')], ends: active(februaryEnd, '2027-02-18') },
    { history: `a ${withdrawal} of the latest payment while a second subscription pays`, steps: [...secondPaidThrough(secondEnd), februaryPaid, on('2027-01-25', 'february')], ends: canceled(februaryEnd, '2027-02-18') },
    { history: `a ${withdrawal} of an earlier payment while a second subscription pays`, steps: [decemberPaid, ...secondPaidThrough(secondEnd), februaryPaid, on('2027-01-25', 'december')], ends: active(februaryEnd, '2027-02-18') },
    { history: `a ${withdrawal} of the latest payment after its period ended`, steps: [februaryPaid, on('2027-02-20', 'february')], ends: canceled(februaryEnd, '2027-02-20') },
    { history: `a ${withdrawal} of the newest renewal paid after its own period ended`, steps: [...newestRenewalPaidAfterItsPeriod, on('2027-02-21', 'january')], ends: canceled(februaryEnd, '2027-02-21') },
    { history: `a ${withdrawal} of an earlier payment after the newest renewal was paid after its own period ended`, steps: [...newestRenewalPaidAfterItsPeriod, on('2027-02-21', 'december')], ends: active(februaryEnd, '2027-02-21') },
    { history: `a ${withdrawal} of the first renewal after a plan change to a shorter period`, steps: [...planChangedToShorterPeriod, on('2027-01-25', 'february')], ends: active(secondEnd, februaryEnd) },
  ]),
  { history: 'a full refund after a partial one', steps: [decemberPaid, februaryPaid, { on: '2027-01-18', partiallyRefunded: 'february' }, februaryRefunded], ends: canceled(februaryEnd, '2027-01-25') },
  { history: 'refunds of both payments', steps: [decemberPaid, februaryPaid, februaryRefunded, refundedOn('2027-01-26', 'december')], ends: canceled(februaryEnd, '2027-01-26') },
];

const staffLifetime: Step = { on: '2027-01-16', staffGrantsLifetime: true };
const longestAccessAfterRefund: { history: string; steps: Step[]; ends: Ends }[] = [
  { history: 'the kept period end and three days of grace, while a second subscription pays', steps: [...secondPaidThrough(secondEnd), ...januaryPaidAfterFebruary, februaryRefunded], ends: canceled(februaryEnd, '2027-02-18') },
  { history: 'the kept period end and three days of grace, after a paid proration', steps: [...januaryPaidAfterFebruary, proratedOn('2027-01-21'), februaryRefunded], ends: active(februaryEnd, '2027-02-18') },
  { history: 'a later date staff set before the late payment, while a second subscription pays', steps: [...secondPaidThrough(secondEnd), februaryPaid, { on: '2027-01-16', staffGrantsUntil: '2027-06-01' }, januaryPaidLate, februaryRefunded], ends: canceled(februaryEnd, '2027-06-01') },
  { history: 'no end for lifetime access staff granted before the late payment, while a second subscription pays', steps: [...secondPaidThrough(secondEnd), februaryPaid, staffLifetime, januaryPaidLate, februaryRefunded], ends: canceled(februaryEnd, null) },
  { history: 'no end for lifetime access from a one-time purchase before the late payment', steps: [februaryPaid, { on: '2027-01-16', boughtOnce: 'once' }, januaryPaidLate, februaryRefunded], ends: canceled(februaryEnd, null) },
  { history: 'the refund time for lifetime access when nothing else pays', steps: [februaryPaid, staffLifetime, januaryPaidLate, februaryRefunded], ends: canceled(februaryEnd, '2027-01-25') },
];

const firstSeed = 1;
const seedsPerKey = 60;

describe.each(['workspace', 'organization'] satisfies StripeKeyOwner[])('refunds and disputes of subscription payments with the %s key', (keyOwner) => {
  let histories: Awaited<ReturnType<typeof openSubscriptionHistories>>;
  beforeAll(async () => { histories = await openSubscriptionHistories(`together_period_refunds_${keyOwner}`, keyOwner); }, 60_000);
  afterAll(async () => { await histories?.close(); });

  it.each(refundsAfterLateInvoice)('ends as without the late older invoice: $history', async ({ steps, ends }) => {
    const withLateInvoice = await histories.accessAfter(steps);
    expect(withLateInvoice).toMatchObject(stored(ends));
    expect(withLateInvoice).toEqual(await histories.accessAfter(withoutLateInvoice(steps)));
  });

  it.each(refundsWithoutLateInvoice)('ends an ordinary withdrawal as before the late invoice rule: $history', async ({ steps, ends }) => {
    expect(await histories.accessAfter(steps)).toMatchObject(stored(ends));
  });

  it.each(longestAccessAfterRefund)('keeps access after the refund of a kept period until $history', async ({ steps, ends }) => {
    expect(await histories.accessAfter(steps)).toMatchObject(stored(ends));
  });

  it(`ends ${seedsPerKey} generated histories as without their late older invoice`, async () => {
    const from = keyOwner === 'workspace' ? firstSeed : firstSeed + seedsPerKey;
    for (let seed = from; seed < from + seedsPerKey; seed += 1) {
      const steps = refundAfterLateInvoice(seed);
      expect({ seed, ends: await histories.accessAfter(steps) }, JSON.stringify(steps))
        .toEqual({ seed, ends: await histories.accessAfter(withoutLateInvoice(steps)) });
    }
  }, 60_000);
});
