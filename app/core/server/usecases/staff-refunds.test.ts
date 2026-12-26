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

const preview = async (order: OrderListItem, input: { subscriptionOrders?: readonly Order[]; current?: MemberSubscription | null; listed?: ProviderRefund[] } = {}) => {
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
    subscriptionOrders: { listSubscriptionOrdersNewestFirst: async () => [...(input.subscriptionOrders ?? [order])] },
    subscriptions: { findByProviderSubscriptionId: async () => (input.current === undefined ? subscription() : input.current) },
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

it('keeps the fixed EUR order currency and minor-unit remainder in a refund preview', async () => {
  expect(await preview(recurringOrder({ kind: 'one_time', currency: 'EUR', amountCents: 1500 }), {
    listed: [{ refundId: 're_eur', paymentIntentId: 'pi_2', amountCents: 300, status: 'succeeded', failureReason: null, orderId: null, reason: null }],
  })).toMatchObject({ currency: 'EUR', refundedCents: 300, remainderCents: 1200 });
});

describe('staff refund preview', () => {
  it('says a full refund of the latest invoice of a running subscription also cancels the subscription, as the refund webhook does', async () => {
    expect(await preview(recurringOrder())).toMatchObject({ refundable: true, cancelsSubscription: true });
  });

  const olderPaidLate = recurringOrder({
    id: 'order-3', createdAt: '2026-11-27T10:00:00.000Z', paidAt: '2026-11-27T10:00:00.000Z',
    providerObjectIds: { paymentIntent: 'pi_3', invoice: 'in_3', subscription: 'sub_1', periodEnd: '2026-11-22T10:00:00.000Z' },
  });

  const paidInTimeThrough = (periodEnd: string): OrderListItem => recurringOrder({
    providerObjectIds: { paymentIntent: 'pi_2', invoice: 'in_2', subscription: 'sub_1', periodEnd },
  });
  const newerPaidInTime = paidInTimeThrough('2026-12-22T10:00:00.000Z');

  it('says the same when an older invoice of the subscription was paid late in the meantime', async () => {
    expect(await preview(newerPaidInTime, { subscriptionOrders: [olderPaidLate, newerPaidInTime] })).toMatchObject({ cancelsSubscription: true });
  });

  it('says the same for the newest renewal paid after its own period ended', async () => {
    const earlier = paidInTimeThrough('2026-10-22T10:00:00.000Z');
    expect(await preview(olderPaidLate, { subscriptionOrders: [olderPaidLate, earlier] })).toMatchObject({ cancelsSubscription: true });
    expect(await preview(earlier, { subscriptionOrders: [olderPaidLate, earlier] })).toMatchObject({ cancelsSubscription: false });
  });

  it.each([
    ['a one-time order', recurringOrder({ kind: 'one_time' }), {}],
    ['an earlier invoice of the subscription', recurringOrder(), { subscriptionOrders: [recurringOrder({ id: 'order-3' }), recurringOrder()] }],
    ['an older invoice paid after its period ended', olderPaidLate, { subscriptionOrders: [olderPaidLate, newerPaidInTime] }],
    ['a subscription already canceled', recurringOrder(), { current: subscription({ status: 'canceled' }) }],
    ['a subscription the platform does not know', recurringOrder(), { current: null }],
    ['a subscription of the other payment mode', recurringOrder(), { current: subscription({ mode: 'test' }) }],
  ] as const)('says nothing about the subscription for %s', async (_name, order, input) => {
    expect(await preview(order, input)).toMatchObject({ cancelsSubscription: false });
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
