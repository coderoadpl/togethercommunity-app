import { describe, expect, it } from 'vitest';

import { memberSubscriptionSchema, ok, orderListItemSchema, type Identity, type MemberSubscription, type Order, type OrderListItem, type ProviderRefund } from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type { OrderStaffRefundRepository } from '../ports.js';
import { previewStaffRefund } from './staff-refunds.js';

const createdAt = '2026-11-22T10:00:00.000Z';

const owner: Ctx = {
  identity: {
    userId: 'staff-a', email: 'owner@tenant-a.example.com', name: 'Owner', emailVerified: true, tenantAccess: 'staff', tenantId: 'tenant-a',
    tenantSlug: 'tenant-a', tenantName: 'tenant-a', staffRole: 'owner', memberId: null, image: null, memberDisplayName: null, memberBannedAt: null,
    memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
  } satisfies Identity,
};

const recurringOrder = (overrides: Partial<OrderListItem> = {}): OrderListItem => orderListItemSchema.parse({
  id: 'order-2', tenantId: 'tenant-a', memberId: 'member-1', productId: 'club', priceId: 'price-1', kind: 'recurring', status: 'paid',
  amountCents: 4900, currency: 'PLN', provider: 'stripe', providerObjectIds: { paymentIntent: 'pi_2', invoice: 'in_2', subscription: 'sub_1' }, couponId: null,
  discountCents: 0, cancelReason: null, createdAt, memberEmail: 'buyer@example.com', memberName: null, productTitle: 'Club', couponCode: null, mode: 'live',
  ...overrides,
});

const subscription = (overrides: Partial<MemberSubscription> = {}): MemberSubscription => memberSubscriptionSchema.parse({
  mode: 'live', id: 'subscription-1', tenantId: 'tenant-a', memberId: 'member-1', productId: 'club', priceId: 'price-1', provider: 'stripe',
  providerSubscriptionId: 'sub_1', status: 'active', currentPeriodEnd: '2026-12-22T10:00:00.000Z', cancelAtPeriodEnd: false, couponId: null,
  couponDiscountCents: 0, couponRecurringDuration: null, createdAt, updatedAt: createdAt, ...overrides,
});

const staffRefunds: Pick<OrderStaffRefundRepository, 'platformCommittedCents' | 'platformRefundedCents' | 'hasLabel' | 'returnableStock' | 'listByOrder'> = {
  platformCommittedCents: async () => 0,
  platformRefundedCents: async () => 0,
  hasLabel: async () => false,
  returnableStock: async () => [],
  listByOrder: async () => [],
};

const laterOrder = recurringOrder({ id: 'order-3' });

type PreviewInput = { latest?: Order | null; current?: MemberSubscription | null; listed?: ProviderRefund[]; missingReader?: 'orders' | 'subscriptions' | 'both' };

const previewWithLookups = async (order: OrderListItem, input: PreviewInput = {}) => {
  const lookups: [string, string][] = [];
  const latest = input.latest === undefined ? order : input.latest;
  const current = input.current === undefined ? subscription() : input.current;
  const result = await previewStaffRefund(owner, order.id, {
    orderDetails: { findById: async (tenantId, orderId) => (tenantId === order.tenantId && orderId === order.id ? order : null) },
    staffRefunds: {
      ...staffRefunds,
      create: async () => { throw new Error('Not used'); },
      refundedCentsByOrder: async () => new Map(),
      activeRefundByOrder: async () => new Map(),
      noteChargeRefunded: async () => [],
      applyExternalRefundFulfilment: async () => { throw new Error('Not used'); },
      shipAnyway: async () => { throw new Error('Not used'); },
    },
    payment: { listRefunds: async () => ok(input.listed ?? []) },
    ...(input.missingReader === 'orders' || input.missingReader === 'both' ? {} : {
      subscriptionOrders: {
        findLatestSubscriptionOrder: async (tenantId: string, providerSubscriptionId: string) => {
          lookups.push([tenantId, providerSubscriptionId]);
          return latest?.tenantId === tenantId ? latest : null;
        },
      },
    }),
    ...(input.missingReader === 'subscriptions' || input.missingReader === 'both' ? {} : {
      subscriptions: {
        findByProviderSubscriptionId: async (tenantId: string, providerSubscriptionId: string) => {
          lookups.push([tenantId, providerSubscriptionId]);
          return current?.tenantId === tenantId ? current : null;
        },
      },
    }),
  });
  if (!result.ok) throw new Error(result.error.message);
  return { value: result.value, lookups };
};

const preview = async (order: OrderListItem, input: PreviewInput = {}) => (await previewWithLookups(order, input)).value;

it('keeps the fixed EUR order currency and minor-unit remainder in a refund preview', async () => {
  expect(await preview(recurringOrder({ kind: 'one_time', currency: 'EUR', amountCents: 1500 }), {
    listed: [{ refundId: 're_eur', paymentIntentId: 'pi_2', amountCents: 300, status: 'succeeded', failureReason: null, orderId: null, reason: null }],
  })).toMatchObject({ currency: 'EUR', refundedCents: 300, remainderCents: 1200 });
});

describe('staff refund preview', () => {
  it('says a full refund of the latest invoice of a running subscription also cancels the subscription, as the refund webhook does', async () => {
    expect(await preview(recurringOrder())).toMatchObject({ refundable: true, cancelsSubscription: true, leavesSubscriptionRunning: false });
  });

  it.each([
    ['an earlier invoice of an active subscription', recurringOrder(), { latest: laterOrder }],
    ['an earlier invoice of a past due subscription', recurringOrder(), { latest: laterOrder, current: subscription({ status: 'past_due' }) }],
    ['an order without an invoice id, which the refund webhook never cancels for', recurringOrder({ providerObjectIds: { paymentIntent: 'pi_2', subscription: 'sub_1' } }), {}],
    ['no latest order', recurringOrder(), { latest: null }],
    ['a failed latest payment', recurringOrder(), { latest: recurringOrder({ id: 'order-3', status: 'failed' }), current: subscription({ status: 'past_due' }) }],
    ['an already refunded latest payment', recurringOrder(), { latest: recurringOrder({ id: 'order-3', status: 'refunded' }) }],
    ['a latest payment without an invoice id', recurringOrder(), { latest: recurringOrder({ id: 'order-3', providerObjectIds: { subscription: 'sub_1' } }) }],
    ['a past due subscription set to cancel at period end', recurringOrder(), { latest: laterOrder, current: subscription({ status: 'past_due', cancelAtPeriodEnd: true }) }],
  ] as const)('says a full refund leaves the subscription running for %s', async (_name, order, input) => {
    expect(await preview(order, input)).toMatchObject({ refundable: true, cancelsSubscription: false, leavesSubscriptionRunning: true, subscriptionUnverified: false });
  });

  it('still says a full refund of the latest invoice cancels a subscription set to end at its period end', async () => {
    expect(await preview(recurringOrder(), { current: subscription({ cancelAtPeriodEnd: true }) })).toMatchObject({ cancelsSubscription: true, leavesSubscriptionRunning: false });
  });

  it('never reads or reports the subscription of another workspace', async () => {
    const foreignTenants = { latest: recurringOrder({ id: 'order-3', tenantId: 'tenant-b' }), current: subscription({ tenantId: 'tenant-b' }) };
    const { lookups, value } = await previewWithLookups(recurringOrder(), foreignTenants);
    expect(value).toMatchObject({ cancelsSubscription: false, leavesSubscriptionRunning: false, subscriptionUnverified: true, orderStatusUnverified: true });
    expect(lookups).toStrictEqual([['tenant-a', 'sub_1'], ['tenant-a', 'sub_1']]);
  });

  it.each([
    ['a one-time order', recurringOrder({ kind: 'one_time' }), {}],
    ['a one-time order that is not the latest', recurringOrder({ kind: 'one_time' }), { latest: laterOrder }],
    ['a recurring order without a subscription id', recurringOrder({ providerObjectIds: { paymentIntent: 'pi_2', invoice: 'in_2' } }), { latest: laterOrder }],
    ['a subscription already canceled', recurringOrder(), { current: subscription({ status: 'canceled' }) }],
    ['an earlier invoice of a canceled subscription', recurringOrder(), { latest: laterOrder, current: subscription({ status: 'canceled' }) }],
    ['an earlier invoice of a subscription that ends at its period end', recurringOrder(), { latest: laterOrder, current: subscription({ cancelAtPeriodEnd: true }) }],
  ] as const)('says nothing about the subscription for %s', async (_name, order, input) => {
    expect(await preview(order, input)).toMatchObject({ cancelsSubscription: false, leavesSubscriptionRunning: false, subscriptionUnverified: false });
  });

  it.each([
    ['an unknown subscription', { current: null }],
    ['a subscription stored in the other mode', { current: subscription({ mode: 'test' }) }],
    ['an earlier invoice of a subscription stored in the other mode', { latest: laterOrder, current: subscription({ mode: 'test' }) }],
    ['a missing order reader', { missingReader: 'orders' }],
    ['a missing subscription reader', { missingReader: 'subscriptions' }],
    ['both missing readers', { missingReader: 'both' }],
  ] as const)('reports an unchecked subscription, never a known running one, for %s', async (_name, input) => {
    expect(await preview(recurringOrder(), input)).toMatchObject({ cancelsSubscription: false, leavesSubscriptionRunning: false, subscriptionUnverified: true, orderStatusUnverified: true });
  });

  it.each([
    { status: 'active', cancelAtPeriodEnd: false },
    { status: 'active', cancelAtPeriodEnd: true },
    { status: 'past_due', cancelAtPeriodEnd: false },
    { status: 'past_due', cancelAtPeriodEnd: true },
  ] as const)('preserves the legacy running warning with an other-mode latest order for $status / period-end $cancelAtPeriodEnd', async ({ status, cancelAtPeriodEnd }) => {
    const { cancelsSubscription, leavesSubscriptionRunning, subscriptionUnverified, orderStatusUnverified } = await preview(recurringOrder(), {
      current: subscription({ status, cancelAtPeriodEnd }), latest: recurringOrder({ id: 'order-3', mode: 'test' }),
    });
    expect({ cancelsSubscription, leavesSubscriptionRunning, subscriptionUnverified, orderStatusUnverified }).toStrictEqual({
      cancelsSubscription: false, leavesSubscriptionRunning: !cancelAtPeriodEnd, subscriptionUnverified: true, orderStatusUnverified: true,
    });
  });

  it('never loses a legacy warning or adds a cancellation promise across preview branches', async () => {
    const orders = [recurringOrder(), recurringOrder({ kind: 'one_time' }), recurringOrder({ providerObjectIds: { paymentIntent: 'pi_2' } }),
      recurringOrder({ providerObjectIds: { paymentIntent: 'pi_2', subscription: 'sub_1' } }), recurringOrder({ mode: 'test' })];
    const currents = [null, ...(['active', 'past_due', 'canceled'] as const).flatMap((status) =>
      (['live', 'test'] as const).flatMap((mode) => [false, true].map((cancelAtPeriodEnd) => subscription({ status, mode, cancelAtPeriodEnd }))))];
    const readers = [undefined, 'orders', 'subscriptions', 'both'] as const;
    let checked = 0;
    for (const order of orders) {
      for (const latest of [null, order, laterOrder, recurringOrder({ id: 'order-3', mode: 'test' })]) {
        for (const current of currents) {
          for (const missingReader of readers) {
            const knowsSubscription = order.kind === 'recurring' && order.providerObjectIds['subscription'] !== undefined && missingReader === undefined
              && current !== null && current.mode === order.mode && current.status !== 'canceled';
            const legacyCancels = knowsSubscription && order.providerObjectIds['invoice'] !== undefined && latest?.id === order.id;
            const legacyWarns = knowsSubscription && !legacyCancels && current?.cancelAtPeriodEnd === false;
            const actual = await preview(order, { latest, current, ...(missingReader === undefined ? {} : { missingReader }) });
            expect(actual.cancelsSubscription && !legacyCancels).toBe(false);
            expect(legacyWarns && !actual.leavesSubscriptionRunning).toBe(false);
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBe(1040);
  });

  it('keeps a known canceled subscription separate from an unchecked order status when the latest order has another mode', async () => {
    expect(await preview(recurringOrder(), { current: subscription({ status: 'canceled' }), latest: recurringOrder({ mode: 'test' }) })).toMatchObject({
      cancelsSubscription: false, leavesSubscriptionRunning: false, subscriptionUnverified: false, orderStatusUnverified: true,
    });
  });

  it.each([
    ['pending', 4900],
    ['requires_action', 4900],
    ['succeeded', 0],
    [null, 4900],
  ] as const)('returns the amount of a full dashboard refund with no staff refund that Stripe lists as %s and has not finished', async (status, notFinalCents) => {
    const dashboardRefund: ProviderRefund = { refundId: 're_dashboard', paymentIntentId: 'pi_2', amountCents: 4900, status, failureReason: null, orderId: null, reason: null };
    expect(await preview(recurringOrder({ kind: 'one_time', status: 'refunded' }), { listed: [dashboardRefund] })).toMatchObject({
      remainderSource: 'provider', refundedCents: 4900, remainderCents: 0, providerListedRefundIds: [], providerNotFinalCents: notFinalCents,
    });
  });
});
