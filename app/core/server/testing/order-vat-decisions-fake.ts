import type { OrderListItem } from '#core/domain/index.js';
import { registrationImpliesDestinationChoice } from '#core/domain/cross-border-settings.js';
import { countriesRuleOutThresholdSale, OSS_THRESHOLD_PLN_CENTS, type OrderVatDecision } from '#core/domain/cross-border-vat.js';

import { emptyOssThresholdTotals, type DecisionLockedOrder, type LedgerPosition, type OrderVatDecisionRepository, type OssThresholdTotals } from '../cross-border-ports.js';

type LockableOrder = Pick<OrderListItem, 'status' | 'mode' | 'paidAt' | 'billing' | 'billingCorrection' | 'shipping'>;

export const EMPTY_THRESHOLD_TOTALS = emptyOssThresholdTotals();

const lockedOrderOf = (order: LockableOrder | null): DecisionLockedOrder | null => order === null ? null : {
  status: order.status,
  mode: order.mode ?? 'live',
  paidAt: order.paidAt ?? null,
  billing: order.billing ?? null,
  billingCorrection: order.billingCorrection ?? null,
  shippingCountry: order.shipping?.address.country.toUpperCase() ?? null,
};

const countedOrAmountUnknown = (row: OrderVatDecision): boolean => row.thresholdNetPlnCents !== 0;

const pendingTowardThreshold = (row: OrderVatDecision): boolean => row.status === 'pending' && countedOrAmountUnknown(row);

const ledgerTotals = (rows: readonly OrderVatDecision[]) => ({
  net: rows.reduce((sum, row) => sum + (row.status === 'pending' ? 0 : row.thresholdNetPlnCents ?? 0), 0),
  exceeded: rows.some((row) => row.status !== 'pending' && (row.thresholdNetPlnCents ?? 0) > 0 && row.thresholdExceeded),
  pending: rows.filter(pendingTowardThreshold).length,
  manual: rows.filter((row) => row.status === 'manual').length,
});

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const comparePosition = (a: LedgerPosition, b: LedgerPosition): number =>
  compareText(a.taxPointDate, b.taxPointDate) || compareText(a.orderId, b.orderId);

const precedingRows = (ledger: readonly OrderVatDecision[], position: LedgerPosition | null) =>
  position === null ? ledger : ledger.filter((row) => row.orderId !== position.orderId && comparePosition(row, position) < 0);

const laterFinalSalesReach = (ledger: readonly OrderVatDecision[], position: LedgerPosition): number | null => {
  const final = ledger
    .filter((row) => row.status !== 'pending' && row.orderId !== position.orderId)
    .toSorted(comparePosition);
  const reaches = final.flatMap((row, index) => {
    const before = ledgerTotals(final.slice(0, index));
    const settledBefore = before.exceeded || before.net > OSS_THRESHOLD_PLN_CENTS;
    const reach = before.net + (row.thresholdNetPlnCents ?? 0);
    const unchangedUpTo = reach > OSS_THRESHOLD_PLN_CENTS ? before.net : reach;
    return comparePosition(row, position) > 0 && !settledBefore ? [unchangedUpTo] : [];
  });
  return reaches.length === 0 ? null : Math.max(...reaches);
};

const countsTowardThreshold = (row: OrderVatDecision): boolean => pendingTowardThreshold(row)
  || (row.thresholdNetPlnCents ?? 0) > 0
  || (row.status === 'manual' && row.thresholdNetPlnCents === null && !countriesRuleOutThresholdSale(row));

const firstDestinationChoiceSale = (rows: readonly OrderVatDecision[]): string | null => rows
  .filter((row) => row.mode === 'live' && row.settings.destinationTaxationChosen && countsTowardThreshold(row))
  .map((row) => row.taxPointDate)
  .toSorted(compareText)[0] ?? null;

const amountUnknownOutsideThreshold = (row: OrderVatDecision): boolean =>
  row.thresholdNetPlnCents === null && countriesRuleOutThresholdSale(row);

const coveredByOssRegistration = (row: OrderVatDecision): boolean =>
  countedOrAmountUnknown(row) && !amountUnknownOutsideThreshold(row) && registrationImpliesDestinationChoice(row.settings, row.taxPointDate);

const keptPolishVat = (row: OrderVatDecision): boolean =>
  row.lines.some((line) => line.treatment.kind === 'domestic' && line.treatment.procedure === 'WSTO_EE');

const laterPolishVatOrderIds = (ledger: readonly OrderVatDecision[], position: LedgerPosition): string[] => {
  const reported = new Set(ledger.flatMap((row) => row.manualReasons.flatMap((item) => item.laterOrderIds ?? [])));
  return ledger
    .filter((row) => row.orderId !== position.orderId && row.taxPointDate >= position.taxPointDate && keptPolishVat(row) && !reported.has(row.orderId))
    .toSorted(comparePosition)
    .map((row) => row.orderId);
};

const isElectionReservation = (row: OrderVatDecision): boolean => row.status === 'pending' && row.pendingReason === null;

const reservedUnderOssRegistration = (row: OrderVatDecision): boolean =>
  isElectionReservation(row) && row.thresholdNetPlnCents === 0
  && registrationImpliesDestinationChoice(row.settings, row.taxPointDate) && !countriesRuleOutThresholdSale(row);

export const createOrderVatDecisionsFake = (options: {
  totals?: Partial<OssThresholdTotals>;
  findOrder: (orderId: string) => Promise<LockableOrder | null>;
  firstDestinationChoiceSaleDate?: string | null;
}) => {
  const stored = new Map<string, OrderVatDecision>();
  const writes: OrderVatDecision[] = [];
  const base = { ...emptyOssThresholdTotals(), ...options.totals };
  const totalsFor = (mode: 'live' | 'test', taxYear: number, position: LedgerPosition | null): OssThresholdTotals => {
    const ledger = [...stored.values()].filter((row) => row.mode === mode);
    const year = ledger.filter((row) => row.taxYear === taxYear);
    const current = ledgerTotals(precedingRows(year, position));
    const previous = ledgerTotals(ledger.filter((row) => row.taxYear === taxYear - 1));
    const pendingRegistrationOrders = (base.pendingRegistrationOrders ?? 0)
      + ledger.filter((row) => row.orderId !== position?.orderId && reservedUnderOssRegistration(row)).length;
    return {
      currentYearNetPlnCents: base.currentYearNetPlnCents + current.net,
      previousYearNetPlnCents: base.previousYearNetPlnCents + previous.net,
      currentYearExceeded: base.currentYearExceeded || current.exceeded,
      previousYearExceeded: base.previousYearExceeded || previous.exceeded,
      pendingOrders: base.pendingOrders + current.pending + previous.pending,
      ...(pendingRegistrationOrders === 0 ? {} : { pendingRegistrationOrders }),
      manualOrders: base.manualOrders + current.manual + previous.manual,
      laterFinalSalesReachPlnCents: position === null ? null : laterFinalSalesReach(year, position),
      soldUnderOssRegistration: base.soldUnderOssRegistration || ledger.some(coveredByOssRegistration),
      laterPolishVatOrderIds: [...base.laterPolishVatOrderIds, ...(position === null ? [] : laterPolishVatOrderIds(ledger, position))],
    };
  };
  const repository: OrderVatDecisionRepository = {
    findByOrder: async (_tenantId, orderId) => stored.get(orderId) ?? null,
    thresholdTotals: async (_tenantId, mode, taxYear, position) => totalsFor(mode, taxYear, position),
    hasOssRegistrationExposure: async (_tenantId, mode) => base.soldUnderOssRegistration
      || [...stored.values()].some((row) => row.mode === mode && (coveredByOssRegistration(row) || reservedUnderOssRegistration(row))),
    withOssThresholdLock: async (_tenantId, _mode, work) => work(),
    firstDestinationChoiceSaleDate: async () => options.firstDestinationChoiceSaleDate === undefined
      ? firstDestinationChoiceSale([...stored.values()])
      : options.firstDestinationChoiceSaleDate,
    decide: async (_tenantId, input, compute) => {
      const previous = stored.get(input.orderId) ?? null;
      const result = compute({ order: lockedOrderOf(await options.findOrder(input.orderId)), stored: previous, totals: input.readThresholdTotals === false ? emptyOssThresholdTotals() : totalsFor(input.mode, input.taxYear, input) });
      if (result.ok && result.value !== previous) {
        stored.set(input.orderId, result.value);
        writes.push(result.value);
      }
      return result;
    },
  };
  return { repository, stored, writes, outcomes: () => writes.filter((row) => !isElectionReservation(row)) };
};
