import { describe, expect, it } from 'vitest';

import type { MemberSubscription, Order, ProductGrant, ProductPrice } from '#core/domain/index.js';

import type { PaidPeriod } from '../ports.js';
import type { RenewSubscriptionPeriodDeps } from './subscription-lifecycle.js';
import {
  appendOrder,
  failSubscriptionPayment,
  releasePeriodHeldBackByRefundedOrder,
  renewSubscriptionPeriod,
  restoreSubscriptionAfterPayment,
  startSubscription,
  syncGrantToSubscription,
  updateSubscriptionFromProvider,
} from './subscription-lifecycle.js';

const NOW = '1998-07-14T10:00:00.000Z';

const price = (over: Partial<ProductPrice> = {}): ProductPrice => ({
  id: 'price-1',
  tenantId: 't1',
  productId: 'prod-1',
  kind: 'recurring',
  interval: 'month',
  amountCents: 2900,
  currency: 'PLN',
  active: true,
  createdAt: NOW,
  ...over,
});

const subscription = (over: Partial<MemberSubscription> = {}): MemberSubscription => ({
  mode: 'live',
  id: 'sub-1',
  tenantId: 't1',
  memberId: 'mem-1',
  productId: 'prod-1',
  priceId: 'price-1',
  provider: 'stripe',
  providerSubscriptionId: 'psub-1',
  status: 'active',
  currentPeriodEnd: '1998-08-14T10:00:00.000Z',
  cancelAtPeriodEnd: false,
  couponId: null,
  couponDiscountCents: 0,
  couponRecurringDuration: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

const RUNNING_PERIOD = { start: '1998-07-10T10:00:00.000Z', end: '1998-08-14T10:00:00.000Z' };
const AUTOMATIC_EXPIRY = '1998-08-17T10:00:00.000Z';

const orderPaidFor = (period: { start: string; end: string }, over: Partial<Order> = {}, heldBackPeriodEnd?: string): Order => ({
  id: 'order-keeping', tenantId: 't1', memberId: 'mem-1', productId: 'prod-1', priceId: 'price-1', kind: 'recurring', status: 'paid', mode: 'live',
  amountCents: 2900, currency: 'PLN', provider: 'stripe', couponId: null, discountCents: 0, createdAt: NOW,
  providerObjectIds: {
    subscription: 'psub-1', invoice: 'in-keeping', paidPeriodStart: period.start, paidPeriodEnd: period.end,
    ...(heldBackPeriodEnd === undefined ? {} : { heldBackPeriodEnd, heldBackGrantRevision: 'grant-1:0' }),
  },
  ...over,
});

const grantUntil = (expiresAt: string | null): ProductGrant => ({
  id: 'grant-1', tenantId: 't1', memberId: 'mem-1', productId: 'prod-1', mode: 'live', source: 'stripe', startsAt: NOW, expiresAt, legacyId: null, createdAt: NOW,
});

const harness = (prices: ProductPrice[] = [], recordedOrder: Order | null = null) => {
  const recordedPeriods: (PaidPeriod | null)[] = [];
  const heldBackPeriods: { keepingOrderId: string; periodEnd: string; grantRevision: string }[] = [];
  const orders: Order[] = [];
  const grants = new Map<string, ProductGrant>();
  const subs = new Map<string, MemberSubscription>();
  let seq = 0;
  const deps: RenewSubscriptionPeriodDeps = {
    paymentRefunds: {
      recordPaidPeriod: async (_t, _subscriptionId, _mode, paid) => { recordedPeriods.push(paid); },
      findOrderWithPaidPeriod: async () => recordedOrder,
      holdBackPeriodEnd: async (_t, keepingOrderId, periodEnd, grantRevision) => { heldBackPeriods.push({ keepingOrderId, periodEnd, grantRevision }); },
    },
    prices: {
      listByProduct: async () => prices,
      listActiveByProducts: async () => prices,
      findById: async (tenantId, id) => prices.find((p) => p.tenantId === tenantId && p.id === id) ?? null,
      create: async () => undefined,
      setActive: async () => null,
    },
    orders: {
      completeTestCheckout: async () => null,
      create: async (_t, order) => {
        orders.push(order);
      },
      list: async () => ({ orders: [], total: 0 }),
      revenueSince: async () => [],
      countSince: async () => 0,
      listPaidWithoutGrant: async () => [],
    },
    subscriptions: {
      findById: async (_t, id) => subs.get(id) ?? null,
      findByProviderSubscriptionId: async () => null,
      listKnownProviderSubscriptionIds: async () => [],
      listForMember: async (tenantId, memberId) => [...subs.values()].filter((sub) => sub.tenantId === tenantId && sub.memberId === memberId),
      create: async (_t, sub) => {
        subs.set(sub.id, sub);
      },
      update: async (_t, sub) => {
        subs.set(sub.id, sub);
        return sub;
      },
      countActive: async () => 0,
    },
    grants: {
      findById: async () => null,
      findGrant: async (tenantId, memberId, productId) =>
        [...grants.values()].find(
          (g) => g.tenantId === tenantId && g.memberId === memberId && g.productId === productId,
        ) ?? null,
      createGrant: async (_t, grant) => {
        grants.set(grant.id, grant);
        return true;
      },
      setGrantWindow: async (_t, grantId, { startsAt, expiresAt, expected }) => {
        const existing = [...grants.values()].find((g) => g.id === grantId);
        if (!existing) return null;
        if (expected !== undefined && (existing.eventRevision !== expected.eventRevision || existing.expiresAt !== expected.expiresAt)) return 'changed';
        const updated = { ...existing, startsAt, expiresAt, eventRevision: (existing.eventRevision ?? 0) + 1 };
        grants.set(grantId, updated);
        return updated;
      },
      revokeGrant: async () => null,
      listForMemberWithProductNames: async () => [],
      listActiveForMember: async () => [],
      listGrantedProducts: async () => [],
    },
    ids: { nextId: () => `id-${(seq += 1)}` },
    clock: { nowIso: () => NOW },
  };
  return { deps, orders, grants, subs, recordedPeriods, heldBackPeriods };
};

describe('restoreSubscriptionAfterPayment', () => {
  it('restores active status without changing the paid period, cancellation or grants', async () => {
    const h = harness();
    const before = subscription({ status: 'past_due', cancelAtPeriodEnd: true, updatedAt: '1998-07-13T10:00:00.000Z' });
    const restored = await restoreSubscriptionAfterPayment('t1', before, h.deps);
    expect(restored).toEqual({ ...before, status: 'active', updatedAt: NOW });
    expect(h.subs.get(before.id)).toEqual(restored);
    expect(h.grants.size).toBe(0);
    expect(h.orders).toEqual([]);
  });
});

describe('releasePeriodHeldBackByRefundedOrder', () => {
  const HELD_BACK_END = '1998-07-10T10:00:00.000Z';

  const release = async (order: Order, over: { stored?: Partial<MemberSubscription>; others?: readonly Partial<MemberSubscription>[]; grant?: Partial<ProductGrant>; changedOnce?: ProductGrant } = {}) => {
    const h = harness([], order);
    over.others?.forEach((other, index) => h.subs.set(`other-${index}`, subscription({ id: `other-${index}`, providerSubscriptionId: `other-${index}`, ...other })));
    const stored = subscription(over.stored);
    h.subs.set(stored.id, stored);
    const grant = { ...grantUntil(AUTOMATIC_EXPIRY), ...over.grant };
    h.grants.set(grant.id, grant);
    let changed = over.changedOnce;
    await releasePeriodHeldBackByRefundedOrder('t1', order, {
      ...h.deps,
      subscriptions: { ...h.deps.subscriptions, findByProviderSubscriptionId: async () => stored },
      grants: { ...h.deps.grants, setGrantWindow: async (...args) => {
        if (changed !== undefined) h.grants.set(changed.id, changed);
        changed = undefined;
        return h.deps.grants.setGrantWindow(...args);
      } },
    });
    return { periodEnds: h.subs.get(stored.id)?.currentPeriodEnd, accessEnds: h.grants.get(grant.id)?.expiresAt, recordedPeriods: h.recordedPeriods };
  };
  const unchanged = { periodEnds: RUNNING_PERIOD.end, accessEnds: AUTOMATIC_EXPIRY, recordedPeriods: [] };

  it.each([
    { heldBack: 'whose grace days are over', heldBackEnd: HELD_BACK_END, accessEnds: NOW },
    { heldBack: 'whose grace days still run', heldBackEnd: '1998-07-13T10:00:00.000Z', accessEnds: '1998-07-16T10:00:00.000Z' },
  ])('returns to the held back period $heldBack', async ({ heldBackEnd, accessEnds }) => {
    expect(await release(orderPaidFor(RUNNING_PERIOD, {}, heldBackEnd))).toEqual({ periodEnds: heldBackEnd, accessEnds, recordedPeriods: [null] });
  });

  it.each([
    { reason: 'it held nothing back', order: orderPaidFor(RUNNING_PERIOD), stored: {} },
    { reason: 'the stored period is another one', order: orderPaidFor({ ...RUNNING_PERIOD, end: '1998-08-10T10:00:00.000Z' }, {}, HELD_BACK_END), stored: {} },
    { reason: 'it belongs to the other payment mode', order: orderPaidFor(RUNNING_PERIOD, { mode: 'test' }, HELD_BACK_END), stored: {} },
    { reason: 'the subscription has no provider id', order: orderPaidFor(RUNNING_PERIOD, {}, HELD_BACK_END), stored: { providerSubscriptionId: null } },
    { reason: 'the held back end cannot be read', order: orderPaidFor(RUNNING_PERIOD, {}, 'unknown'), stored: {} },
  ])('changes nothing when $reason', async ({ order, stored }) => {
    expect(await release(order, { stored })).toEqual(unchanged);
  });

  it('ends the access with the held back period also while another subscription runs', async () => {
    const others = [{ currentPeriodEnd: '1998-07-20T10:00:00.000Z' }, { currentPeriodEnd: '1998-09-14T10:00:00.000Z', status: 'past_due' as const }];
    expect(await release(orderPaidFor(RUNNING_PERIOD, {}, HELD_BACK_END), { others })).toEqual({ periodEnds: HELD_BACK_END, accessEnds: NOW, recordedPeriods: [null] });
  });

  it.each([
    { given: 'lifetime access', grant: { expiresAt: null } },
    { given: 'an expiry of its own', grant: { expiresAt: '1999-01-01T00:00:00.000Z', eventRevision: 1 } },
    { given: 'an expiry equal to the automatic one', grant: { eventRevision: 1 } },
    { given: 'a new grant with an expiry equal to the automatic one', grant: { id: 'grant-2' } },
    { given: 'access that has already ended', grant: { expiresAt: '1998-07-14T09:59:59.999Z' } },
  ])('leaves $given', async ({ grant }) => {
    const expected = { ...grantUntil(AUTOMATIC_EXPIRY), ...grant }.expiresAt;
    expect(await release(orderPaidFor(RUNNING_PERIOD, {}, HELD_BACK_END), { grant })).toEqual({ periodEnds: HELD_BACK_END, accessEnds: expected, recordedPeriods: [null] });
  });

  it('leaves access of an order that carries no grant revision', async () => {
    const order = orderPaidFor(RUNNING_PERIOD, {}, HELD_BACK_END);
    const providerObjectIds = Object.fromEntries(Object.entries(order.providerObjectIds).filter(([key]) => key !== 'heldBackGrantRevision'));
    expect(await release({ ...order, providerObjectIds })).toEqual({ periodEnds: HELD_BACK_END, accessEnds: AUTOMATIC_EXPIRY, recordedPeriods: [null] });
  });

  it.each([
    { change: 'an expiry equal to the automatic one', expiresAt: AUTOMATIC_EXPIRY },
    { change: 'a later expiry', expiresAt: '1999-01-01T00:00:00.000Z' },
  ])('keeps $change that staff write between the read and the write of the release', async ({ expiresAt }) => {
    const changedOnce = { ...grantUntil(expiresAt), eventRevision: 1 };
    expect(await release(orderPaidFor(RUNNING_PERIOD, {}, HELD_BACK_END), { changedOnce })).toEqual({ periodEnds: HELD_BACK_END, accessEnds: expiresAt, recordedPeriods: [null] });
  });
});

describe('startSubscription', () => {
  it('computes the first period from the price interval and grace-buffers the grant', async () => {
    const h = harness();
    const { subscription: sub, order } = await startSubscription(
      't1',
      {
        memberId: 'mem-1',
        price: price(),
        provider: 'stripe',
        providerSubscriptionId: 'psub-1',
        providerObjectIds: { checkoutSession: 'cs-1' },
      },
      h.deps,
    );
    expect(sub).toMatchObject({ status: 'active', currentPeriodEnd: '1998-08-14T10:00:00.000Z', cancelAtPeriodEnd: false });
    expect(order).toMatchObject({ kind: 'recurring', status: 'paid', amountCents: 2900, provider: 'stripe' });
    expect([...h.grants.values()][0]?.expiresAt).toBe('1998-08-17T10:00:00.000Z');
    expect([...h.grants.values()][0]?.source).toBe('stripe');
  });

  it('honours an explicit period end and amount, and maps a simulated provider to a simulated grant', async () => {
    const h = harness();
    const { order } = await startSubscription(
      't1',
      {
        memberId: 'mem-1',
        price: price(),
        provider: 'simulated',
        providerSubscriptionId: null,
        providerObjectIds: {},
        currentPeriodEnd: '1998-12-01T00:00:00.000Z',
        amountCents: 1000,
      },
      h.deps,
    );
    expect(order.amountCents).toBe(1000);
    expect([...h.grants.values()][0]?.source).toBe('simulated');
    expect([...h.grants.values()][0]?.expiresAt).toBe('1998-12-04T00:00:00.000Z');
  });
});

describe('renewSubscriptionPeriod', () => {
  const ENDED_PERIOD = { start: '1998-06-01T10:00:00.000Z', end: '1998-07-01T10:00:00.000Z' };

  const payEndedPeriod = async (over: {
    keeping?: Order | null; stored?: Partial<MemberSubscription>; other?: Partial<MemberSubscription>; expiresAt?: string | null; periodStart?: string | undefined; periodEnd?: string;
  } = {}) => {
    const h = harness([price()], over.keeping === undefined ? orderPaidFor(RUNNING_PERIOD) : over.keeping);
    const grant = grantUntil(over.expiresAt === undefined ? AUTOMATIC_EXPIRY : over.expiresAt);
    h.grants.set(grant.id, grant);
    if (over.other !== undefined) h.subs.set('sub-2', subscription({ id: 'sub-2', providerSubscriptionId: 'psub-2', ...over.other }));
    const periodStart = 'periodStart' in over ? over.periodStart : ENDED_PERIOD.start;
    const { subscription: renewed, order } = await renewSubscriptionPeriod('t1', {
      subscription: subscription({ status: 'past_due', ...over.stored }), providerObjectIds: { invoice: 'in-1' },
      periodEnd: over.periodEnd ?? ENDED_PERIOD.end, ...(periodStart === undefined ? {} : { periodStart }),
    }, h.deps);
    expect(h.subs.get(renewed.id)).toEqual(renewed);
    expect(order).toMatchObject({ status: 'paid', amountCents: 2900 });
    return { h, order, status: renewed.status, periodEnds: renewed.currentPeriodEnd, accessEnds: h.grants.get(grant.id)?.expiresAt };
  };

  it.each([
    { keeper: 'a paid order', over: {} },
    { keeper: 'a partially refunded order', over: { keeping: orderPaidFor(RUNNING_PERIOD, { status: 'partially_refunded' }) } },
    { keeper: 'a paid order while the access ends without grace days', over: { expiresAt: RUNNING_PERIOD.end } },
    { keeper: 'a period that starts at this moment', over: { keeping: orderPaidFor({ ...RUNNING_PERIOD, start: NOW }) } },
    { keeper: 'a paid order while the invoiced period ends at this moment', over: { periodEnd: NOW } },
    { keeper: 'a paid order after a scheduled cancellation', over: { stored: { cancelAtPeriodEnd: true }, expiresAt: RUNNING_PERIOD.end } },
    { keeper: 'a paid order while another subscription has ended', over: { other: { currentPeriodEnd: NOW } } },
    { keeper: 'a paid order while another subscription is canceled before its end', over: { other: { status: 'canceled' } } },
    { keeper: 'a paid order while a subscription for another product runs', over: { other: { productId: 'prod-2' } } },
    { keeper: 'a paid order while a test-mode subscription runs', over: { other: { mode: 'test' } } },
  ] as const)('holds back an older invoice for $keeper', async ({ over }) => {
    const { h, ...result } = await payEndedPeriod(over);
    expect(result).toMatchObject({ status: 'active', periodEnds: RUNNING_PERIOD.end, accessEnds: 'expiresAt' in over ? over.expiresAt : AUTOMATIC_EXPIRY });
    expect(h.heldBackPeriods).toEqual([{ keepingOrderId: 'order-keeping', periodEnd: 'periodEnd' in over ? over.periodEnd : ENDED_PERIOD.end, grantRevision: 'grant-1:0' }]);
    expect(h.recordedPeriods).toEqual([]);
  });

  it.each([
    { state: 'no order recorded the stored period', over: { keeping: null } },
    { state: 'the recording order is refunded', over: { keeping: orderPaidFor(RUNNING_PERIOD, { status: 'refunded' }) } },
    { state: 'the recorded end is not the stored one', over: { keeping: orderPaidFor({ ...RUNNING_PERIOD, end: '1998-08-13T10:00:00.000Z' }) } },
    { state: 'the recorded period has not started', over: { keeping: orderPaidFor({ ...RUNNING_PERIOD, start: '1998-07-14T10:00:00.001Z' }) } },
    { state: 'the recorded period has ended', over: { keeping: orderPaidFor({ start: '1998-06-10T10:00:00.000Z', end: NOW }), stored: { currentPeriodEnd: NOW }, expiresAt: '1998-07-17T10:00:00.000Z' } },
    { state: 'the recorded period is empty', over: { keeping: orderPaidFor({ start: NOW, end: NOW }), stored: { currentPeriodEnd: NOW }, expiresAt: '1998-07-17T10:00:00.000Z' } },
    { state: 'the recorded dates cannot be read', over: { keeping: orderPaidFor({ start: 'unknown', end: 'unknown' }) } },
    { state: 'the subscription has no provider id', over: { stored: { providerSubscriptionId: null } } },
    { state: 'the invoice has no period start', over: { periodStart: undefined } },
    { state: 'both periods start together', over: { periodStart: RUNNING_PERIOD.start } },
    { state: 'the invoiced period starts later', over: { periodStart: '1998-07-10T10:00:00.001Z' } },
    { state: 'the invoiced period is still running', over: { periodEnd: '1998-07-14T10:00:00.001Z' } },
    { state: 'the automatic access was revoked', over: { expiresAt: '1998-07-12T10:00:00.000Z' } },
    { state: 'another subscription of the member for the product runs', over: { other: { currentPeriodEnd: '1998-07-20T10:00:00.000Z' } } },
    { state: 'a past-due subscription of the member for the product runs', over: { other: { currentPeriodEnd: '1998-07-20T10:00:00.000Z', status: 'past_due' as const } } },
    { state: 'staff granted lifetime access', over: { expiresAt: null } },
    { state: 'staff set a later expiry', over: { expiresAt: '1999-01-01T00:00:00.000Z' } },
  ])('applies the invoiced period when $state', async ({ over }) => {
    const { h, order, ...result } = await payEndedPeriod(over);
    const periodEnd = 'periodEnd' in over && over.periodEnd !== undefined ? over.periodEnd : ENDED_PERIOD.end;
    expect(result).toEqual({ status: 'active', periodEnds: periodEnd, accessEnds: periodEnd === ENDED_PERIOD.end ? '1998-07-04T10:00:00.000Z' : '1998-07-17T10:00:00.001Z' });
    expect(h.heldBackPeriods).toEqual([]);
    const periodStart = 'periodStart' in over ? over.periodStart : ENDED_PERIOD.start;
    const hasProviderId = !('stored' in over && over.stored !== undefined && 'providerSubscriptionId' in over.stored);
    expect(h.recordedPeriods).toEqual(hasProviderId ? [periodStart === undefined ? null : { orderId: order.id, start: periodStart, end: periodEnd }] : []);
  });

  it('carries the original billing snapshot onto renewal orders', async () => {
    const h = harness([price()]);
    const billing = {
      nip: '5555555555',
      companyName: 'Acme sp. z o.o.',
      address: 'Prosta 1',
      postalCode: '00-001',
      city: 'Warszawa',
      country: 'PL',
    };
    const { order } = await renewSubscriptionPeriod(
      't1',
      { subscription: subscription(), providerObjectIds: { invoice: 'in-1' }, billing },
      h.deps,
    );
    expect(order.billing).toEqual(billing);
  });

  it('keeps forever coupon attribution on renewal orders', async () => {
    const h = harness([price()]);
    const { order } = await renewSubscriptionPeriod(
      't1',
      {
        subscription: subscription({
          couponId: 'coupon-1',
          couponDiscountCents: 1000,
          couponRecurringDuration: 'forever',
        }),
        providerObjectIds: { invoice: 'in-coupon' },
      },
      h.deps,
    );
    expect(order).toMatchObject({
      amountCents: 1900,
      couponId: 'coupon-1',
      discountCents: 1000,
    });
  });

  it('extends from the current period end when it is still in the future, using the price interval', async () => {
    const h = harness([price({ interval: 'year' })]);
    const { subscription: sub, order } = await renewSubscriptionPeriod(
      't1',
      { subscription: subscription(), providerObjectIds: { invoice: 'in-1' } },
      h.deps,
    );
    expect(sub.currentPeriodEnd).toBe('1999-08-14T10:00:00.000Z');
    expect(order).toMatchObject({ status: 'paid', amountCents: 2900 });
  });

  it('extends a grant that a withdrawn cancellation had cut back to the period end', async () => {
    const h = harness([price()]);
    const started = await startSubscription(
      't1',
      {
        memberId: 'mem-1',
        price: price(),
        provider: 'stripe',
        providerSubscriptionId: 'psub-1',
        providerObjectIds: {},
      },
      h.deps,
    );
    await syncGrantToSubscription(
      't1',
      { ...started.subscription, cancelAtPeriodEnd: true },
      null,
      h.deps,
    );
    expect([...h.grants.values()][0]?.expiresAt).toBe('1998-08-14T10:00:00.000Z');

    await renewSubscriptionPeriod(
      't1',
      { subscription: started.subscription, providerObjectIds: { invoice: 'in-renew' } },
      h.deps,
    );
    expect([...h.grants.values()][0]?.expiresAt).toBe('1998-09-17T10:00:00.000Z');
  });

  it('extends from now when the current period already lapsed', async () => {
    const h = harness([price()]);
    const { subscription: sub } = await renewSubscriptionPeriod(
      't1',
      { subscription: subscription({ currentPeriodEnd: '1998-01-01T00:00:00.000Z' }), providerObjectIds: {} },
      h.deps,
    );
    expect(sub.currentPeriodEnd).toBe('1998-08-14T10:00:00.000Z');
  });

  it('falls back to a monthly period, zero amount and PLN when the price row is gone', async () => {
    const h = harness([]);
    const { order } = await renewSubscriptionPeriod(
      't1',
      { subscription: subscription(), providerObjectIds: {} },
      h.deps,
    );
    expect(order).toMatchObject({ amountCents: 0, currency: 'PLN' });
  });

  it('honours an explicit period end and amount/currency override', async () => {
    const h = harness([price()]);
    const { subscription: sub, order } = await renewSubscriptionPeriod(
      't1',
      {
        subscription: subscription(),
        providerObjectIds: {},
        periodEnd: '1998-09-30T00:00:00.000Z',
        amountCents: 500,
        currency: 'EUR',
      },
      h.deps,
    );
    expect(sub.currentPeriodEnd).toBe('1998-09-30T00:00:00.000Z');
    expect(order).toMatchObject({ amountCents: 500, currency: 'EUR' });
  });
});

describe('failSubscriptionPayment', () => {
  it('flips the subscription to past_due and records a failed order without touching the grant', async () => {
    const h = harness([]);
    const { subscription: sub, order } = await failSubscriptionPayment(
      't1',
      { subscription: subscription(), providerObjectIds: { invoice: 'in-2' } },
      h.deps,
    );
    expect(sub.status).toBe('past_due');
    expect(order).toMatchObject({ status: 'failed', amountCents: 0, currency: 'PLN' });
    expect(h.grants.size).toBe(0);
  });
});

describe('updateSubscriptionFromProvider', () => {
  it('sets cancelAtPeriodEnd while keeping the status and period when not canceled', async () => {
    const h = harness();
    const sub = await updateSubscriptionFromProvider(
      't1',
      { subscription: subscription(), cancelAtPeriodEnd: true },
      h.deps,
    );
    expect(sub).toMatchObject({ cancelAtPeriodEnd: true, status: 'active', currentPeriodEnd: '1998-08-14T10:00:00.000Z' });
  });

  it('marks canceled and adopts an earlier period end when the provider reports one', async () => {
    const h = harness();
    const sub = await updateSubscriptionFromProvider(
      't1',
      {
        subscription: subscription(),
        cancelAtPeriodEnd: true,
        canceled: true,
        currentPeriodEnd: '1998-08-01T00:00:00.000Z',
      },
      h.deps,
    );
    expect(sub).toMatchObject({ status: 'canceled', currentPeriodEnd: '1998-08-01T00:00:00.000Z' });
  });

  it.each(['active', 'past_due'] as const)('never moves the paid period forward for a %s subscription', async (status) => {
    const h = harness();
    const sub = await updateSubscriptionFromProvider(
      't1',
      { subscription: subscription({ status }), cancelAtPeriodEnd: false, currentPeriodEnd: '1998-09-14T10:00:00.000Z' },
      h.deps,
    );
    expect(sub).toMatchObject({ status, currentPeriodEnd: '1998-08-14T10:00:00.000Z' });
  });
});

describe('syncGrantToSubscription', () => {
  const subscribed = async () => {
    const h = harness();
    const started = await startSubscription(
      't1',
      {
        memberId: 'mem-1',
        price: price(),
        provider: 'stripe',
        providerSubscriptionId: 'psub-1',
        providerObjectIds: {},
      },
      h.deps,
    );
    return { ...h, subscription: started.subscription };
  };
  const grantExpiry = (h: { grants: Map<string, ProductGrant> }) =>
    [...h.grants.values()][0]?.expiresAt;

  it('drops the grace buffer and ends the grant at the paid period end when cancellation is scheduled', async () => {
    const h = await subscribed();
    await syncGrantToSubscription(
      't1',
      { ...h.subscription, cancelAtPeriodEnd: true, currentPeriodEnd: '1998-08-20T10:00:00.000Z' },
      '1998-08-20T10:00:00.000Z',
      h.deps,
    );
    expect(grantExpiry(h)).toBe('1998-08-20T10:00:00.000Z');
  });

  it('keeps the paid period the provider reports on a cancelled subscription', async () => {
    const h = await subscribed();
    await syncGrantToSubscription(
      't1',
      { ...h.subscription, status: 'canceled' },
      '1998-08-10T10:00:00.000Z',
      h.deps,
    );
    expect(grantExpiry(h)).toBe('1998-08-10T10:00:00.000Z');
  });

  it('never ends a cancelled subscription after its paid period', async () => {
    const h = await subscribed();
    await syncGrantToSubscription(
      't1',
      { ...h.subscription, status: 'canceled' },
      '1998-09-14T10:00:00.000Z',
      h.deps,
    );
    expect(grantExpiry(h)).toBe(h.subscription.currentPeriodEnd);
  });

  it('ends access at the provider termination time for an immediate cancellation', async () => {
    const h = await subscribed();
    await syncGrantToSubscription('t1', { ...h.subscription, status: 'canceled' }, NOW, h.deps);
    expect(grantExpiry(h)).toBe(NOW);
  });

  it('falls back to the stored period end when a canceled event omits it', async () => {
    const h = await subscribed();
    await syncGrantToSubscription('t1', { ...h.subscription, status: 'canceled' }, null, h.deps);
    expect(grantExpiry(h)).toBe(h.subscription.currentPeriodEnd);
  });

  it('restores the grace buffer when a scheduled cancellation is withdrawn', async () => {
    const h = await subscribed();
    await syncGrantToSubscription(
      't1',
      { ...h.subscription, cancelAtPeriodEnd: true },
      null,
      h.deps,
    );
    expect(grantExpiry(h)).toBe('1998-08-14T10:00:00.000Z');

    await syncGrantToSubscription('t1', h.subscription, null, h.deps);
    expect(grantExpiry(h)).toBe('1998-08-17T10:00:00.000Z');
  });

  it('does not shorten a longer grant on an ordinary subscription update', async () => {
    const h = await subscribed();
    const grant = [...h.grants.values()][0];
    if (grant === undefined) throw new Error('missing grant');
    h.grants.set(grant.id, { ...grant, expiresAt: '1998-12-01T00:00:00.000Z' });

    const applied = await syncGrantToSubscription('t1', h.subscription, null, h.deps);

    expect(applied).toBe('1998-12-01T00:00:00.000Z');
    expect(grantExpiry(h)).toBe('1998-12-01T00:00:00.000Z');
  });

  it('leaves a lifetime grant alone', async () => {
    const h = await subscribed();
    const grant = [...h.grants.values()][0];
    if (grant === undefined) throw new Error('missing grant');
    h.grants.set(grant.id, { ...grant, expiresAt: null });

    await syncGrantToSubscription('t1', { ...h.subscription, status: 'canceled' }, null, h.deps);
    expect(grantExpiry(h)).toBeNull();
  });

  it('does not resurrect an already expired grant', async () => {
    const h = await subscribed();
    const grant = [...h.grants.values()][0];
    if (grant === undefined) throw new Error('missing grant');
    h.grants.set(grant.id, { ...grant, expiresAt: '1998-07-01T10:00:00.000Z' });

    await syncGrantToSubscription('t1', h.subscription, null, h.deps);
    expect(grantExpiry(h)).toBe('1998-07-01T10:00:00.000Z');

    await syncGrantToSubscription(
      't1',
      { ...h.subscription, status: 'canceled' },
      '1998-09-01T10:00:00.000Z',
      h.deps,
    );
    expect(grantExpiry(h)).toBe('1998-07-01T10:00:00.000Z');
  });
});

it.each([undefined, null, true, false])('writes only explicit invoice choices (%s)', async (invoiceRequested) => {
  const h = harness();
  const order = await appendOrder('t1', { memberId: 'mem-1', productId: 'prod-1', priceId: null,
    kind: 'one_time', status: 'paid', amountCents: 100, currency: 'PLN', provider: 'simulated', providerObjectIds: {},
    ...(invoiceRequested === undefined ? {} : { invoiceRequested }),
  }, h.deps);
  if (invoiceRequested == null) expect(order).not.toHaveProperty('invoiceRequested');
  else expect(order).toHaveProperty('invoiceRequested', invoiceRequested);
});
