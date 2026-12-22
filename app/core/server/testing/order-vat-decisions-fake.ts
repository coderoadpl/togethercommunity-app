import type { OrderListItem, OrderVatDecision } from '#core/domain/index.js';

import type { DecisionLockedOrder, OrderVatDecisionRepository, OssThresholdTotals } from '../cross-border-ports.js';

type LockableOrder = Pick<OrderListItem, 'status' | 'mode' | 'paidAt' | 'billing' | 'billingCorrection' | 'shipping'>;

export const EMPTY_THRESHOLD_TOTALS: OssThresholdTotals = {
  currentYearNetPlnCents: 0,
  previousYearNetPlnCents: 0,
  currentYearExceeded: false,
  previousYearExceeded: false,
  pendingOrders: 0,
  manualOrders: 0,
};

const lockedOrderOf = (order: LockableOrder | null): DecisionLockedOrder | null => order === null ? null : {
  status: order.status,
  mode: order.mode ?? 'live',
  paidAt: order.paidAt ?? null,
  billing: order.billing ?? null,
  billingCorrection: order.billingCorrection ?? null,
  shippingCountry: order.shipping?.address.country.toUpperCase() ?? null,
};

export const createOrderVatDecisionsFake = (options: {
  totals?: Partial<OssThresholdTotals>;
  findOrder: (orderId: string) => Promise<LockableOrder | null>;
  firstDestinationChoiceSaleDate?: string | null;
}) => {
  const stored = new Map<string, OrderVatDecision>();
  const writes: OrderVatDecision[] = [];
  const totals = { ...EMPTY_THRESHOLD_TOTALS, ...options.totals };
  const repository: OrderVatDecisionRepository = {
    findByOrder: async (_tenantId, orderId) => stored.get(orderId) ?? null,
    thresholdTotals: async () => totals,
    firstDestinationChoiceSaleDate: async () => options.firstDestinationChoiceSaleDate ?? null,
    decide: async (_tenantId, input, compute) => {
      const previous = stored.get(input.orderId) ?? null;
      const result = compute({ order: lockedOrderOf(await options.findOrder(input.orderId)), stored: previous, totals });
      if (result.ok && result.value !== previous) {
        stored.set(input.orderId, result.value);
        writes.push(result.value);
      }
      return result;
    },
  };
  return { repository, stored, writes };
};
