import type { OrderListItem } from '#core/domain/index.js';
import type { OrderVatDecision } from '#core/domain/cross-border-vat.js';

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

const ledgerTotals = (rows: readonly OrderVatDecision[]) => ({
  net: rows.reduce((sum, row) => sum + (row.status === 'pending' ? 0 : row.thresholdNetPlnCents ?? 0), 0),
  exceeded: rows.some((row) => row.status !== 'pending' && (row.thresholdNetPlnCents ?? 0) > 0 && row.thresholdExceeded),
  pending: rows.filter((row) => row.status === 'pending').length,
  manual: rows.filter((row) => row.status === 'manual').length,
});

const precedingRows = (ledger: readonly OrderVatDecision[], orderId: string | null) => {
  const position = ledger.findIndex((row) => row.orderId === orderId);
  return position === -1 ? ledger : ledger.slice(0, position);
};

export const createOrderVatDecisionsFake = (options: {
  totals?: Partial<OssThresholdTotals>;
  findOrder: (orderId: string) => Promise<LockableOrder | null>;
  firstDestinationChoiceSaleDate?: string | null;
}) => {
  const stored = new Map<string, OrderVatDecision>();
  const writes: OrderVatDecision[] = [];
  const base = { ...EMPTY_THRESHOLD_TOTALS, ...options.totals };
  const totalsFor = (mode: 'live' | 'test', taxYear: number, orderId: string | null): OssThresholdTotals => {
    const ledger = [...stored.values()].filter((row) => row.mode === mode);
    const current = ledgerTotals(precedingRows(ledger.filter((row) => row.taxYear === taxYear), orderId));
    const previous = ledgerTotals(ledger.filter((row) => row.taxYear === taxYear - 1));
    return {
      currentYearNetPlnCents: base.currentYearNetPlnCents + current.net,
      previousYearNetPlnCents: base.previousYearNetPlnCents + previous.net,
      currentYearExceeded: base.currentYearExceeded || current.exceeded,
      previousYearExceeded: base.previousYearExceeded || previous.exceeded,
      pendingOrders: base.pendingOrders + current.pending + previous.pending,
      manualOrders: base.manualOrders + current.manual + previous.manual,
    };
  };
  const repository: OrderVatDecisionRepository = {
    findByOrder: async (_tenantId, orderId) => stored.get(orderId) ?? null,
    thresholdTotals: async (_tenantId, mode, taxYear, orderId) => totalsFor(mode, taxYear, orderId),
    firstDestinationChoiceSaleDate: async () => options.firstDestinationChoiceSaleDate ?? null,
    decide: async (_tenantId, input, compute) => {
      const previous = stored.get(input.orderId) ?? null;
      const result = compute({ order: lockedOrderOf(await options.findOrder(input.orderId)), stored: previous, totals: totalsFor(input.mode, input.taxYear, input.orderId) });
      if (result.ok && result.value !== previous) {
        stored.set(input.orderId, result.value);
        writes.push(result.value);
      }
      return result;
    },
  };
  return { repository, stored, writes };
};
