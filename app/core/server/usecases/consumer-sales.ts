import {
  allocatePaidOrderLineGross, consumerSalesQuerySchema, err, ok, SALES_LINK_TIME_ZONE, splitProductGross, validation,
  type AppError, type ConsumerSalesDetail, type ConsumerSalesRate, type ConsumerSalesSummary, type Order, type OrderLine, type Result,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { ConsumerSalesOrder, ConsumerSalesRepository, ConsumerSalesRefund } from '../consumer-sales-ports.js';

const VAT_RATES = [5, 8, 23, 'exempt'] as const;
const DATE_PARTS = new Intl.DateTimeFormat('en-CA', { timeZone: SALES_LINK_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

const dateInRange = (date: string, range: { from: string; to: string }): boolean => date >= range.from && date <= range.to;

const calendarDay = (instant: string): string => {
  const parts = DATE_PARTS.formatToParts(new Date(instant));
  const year = parts.find((part) => part.type === 'year')?.value ?? '';
  const month = parts.find((part) => part.type === 'month')?.value ?? '';
  const day = parts.find((part) => part.type === 'day')?.value ?? '';
  return `${year}-${month}-${day}`;
};

const emptyRates = (): ConsumerSalesRate[] => VAT_RATES.map((rate) => ({
  rate,
  orderCount: 0,
  lineCount: 0,
  netCents: 0,
  vatCents: 0,
  grossCents: 0,
  orderIds: [],
}));

const effectiveLines = (order: Order): OrderLine[] => {
  const lines = order.lines ?? [];
  const allocated = allocatePaidOrderLineGross(lines, order.amountCents);
  return lines.map((line, index) => ({ ...line, ...splitProductGross(allocated[index] ?? 0, line.vatRate ?? 'exempt') }));
};

const sum = (rows: readonly Pick<ConsumerSalesDetail, 'netCents' | 'vatCents' | 'grossCents'>[]) => rows.reduce((total, row) => ({
  netCents: total.netCents + row.netCents,
  vatCents: total.vatCents + row.vatCents,
  grossCents: total.grossCents + row.grossCents,
}), { netCents: 0, vatCents: 0, grossCents: 0 });

const rateRows = (details: readonly ConsumerSalesDetail[]): ConsumerSalesRate[] => emptyRates().map((row) => {
  const matching = details.filter((detail) => detail.rate === row.rate && detail.grossCents !== 0);
  const orderIds = [...new Set(matching.map((detail) => detail.orderId))];
  const amounts = sum(matching);
  return {
    ...row,
    orderCount: orderIds.length,
    lineCount: matching.length,
    ...amounts,
    orderIds,
  };
});

const refundDetails = (
  order: ConsumerSalesOrder,
  lines: readonly OrderLine[],
  refund: ConsumerSalesRefund,
  paidDate: string,
  paidDateSource: 'paidAt' | 'createdAt',
): ConsumerSalesDetail[] => {
  return lines.flatMap((line) => {
    if (line.grossCents === 0) return [];
    const values = { grossCents: -line.grossCents, netCents: -line.netCents, vatCents: -line.vatCents };
    return [{
      orderId: order.id,
      paidDate,
      paidDateSource,
      refundDate: calendarDay(refund.recordedAt),
      product: line.name,
      quantity: line.quantity ?? 1,
      rate: line.vatRate ?? 'exempt',
      ...values,
      currency: order.currency,
      kind: 'refund' as const,
    }];
  });
};

const negativeSplit = (grossCents: number, rate: (typeof VAT_RATES)[number]) => {
  const values = splitProductGross(grossCents, rate);
  return { grossCents: -values.grossCents, netCents: -values.netCents, vatCents: -values.vatCents };
};

const refundDetail = (
  order: ConsumerSalesOrder,
  rate: Exclude<(typeof VAT_RATES)[number], 'exempt'> | 'exempt',
  refund: ConsumerSalesRefund,
  paidDate: string,
  paidDateSource: 'paidAt' | 'createdAt',
): ConsumerSalesDetail => ({
  orderId: order.id,
  paidDate,
  paidDateSource,
  refundDate: calendarDay(refund.recordedAt),
  product: 'Refund',
  quantity: 1,
  rate,
  ...negativeSplit(refund.amountCents, rate),
  currency: order.currency,
  kind: 'refund',
});

const foreignReasons = (order: Order): ('foreign_currency' | 'non_polish_vat')[] => [
  ...(order.currency === 'PLN' ? [] : ['foreign_currency' as const]),
  ...(order.billing?.country === undefined || order.billing.country === 'PL' ? [] : ['non_polish_vat' as const]),
];

const isForeign = (order: Order): boolean => foreignReasons(order).length > 0;

const manualRefundRows = (
  order: ConsumerSalesOrder,
  lines: readonly OrderLine[],
  refunds: readonly ConsumerSalesRefund[],
  paidDate: string,
  paidDateSource: 'paidAt' | 'createdAt',
  range: { from: string; to: string },
): { details: ConsumerSalesDetail[]; rows: ConsumerSalesSummary['refundsNeedingManualAllocation']['rows'] } => {
  const rates = [...new Set(lines.map((line) => line.vatRate).filter((rate): rate is NonNullable<typeof rate> => rate !== null))];
  const totalRefunded = refunds.reduce((total, refund) => total + refund.amountCents, 0);
  const fullRefund = totalRefunded === order.amountCents && new Set(refunds.map((refund) => calendarDay(refund.recordedAt))).size === 1;
  const details: ConsumerSalesDetail[] = [];
  const rows: ConsumerSalesSummary['refundsNeedingManualAllocation']['rows'] = [];
  const firstRefund = refunds[0];
  if (fullRefund && firstRefund !== undefined) {
    if (dateInRange(calendarDay(firstRefund.recordedAt), range)) details.push(...refundDetails(order, lines, firstRefund, paidDate, paidDateSource));
    return { details, rows };
  }
  for (const refund of refunds) {
    const date = calendarDay(refund.recordedAt);
    if (!dateInRange(date, range)) continue;
    if (rates.length === 1) {
      if (rates[0] !== undefined) details.push(refundDetail(order, rates[0], refund, paidDate, paidDateSource));
    } else {
      rows.push({ orderId: order.id, refundDate: date, refundedGrossCents: refund.amountCents, rates });
    }
  }
  return { details, rows };
};

const orderDetails = (order: ConsumerSalesOrder, query: { from: string; to: string }): {
  details: ConsumerSalesDetail[];
  manual: ConsumerSalesSummary['refundsNeedingManualAllocation']['rows'];
  foreign: ConsumerSalesSummary['foreignOrders'][number] | null;
} => {
  const paidDateSource = order.paidAt == null ? 'createdAt' : 'paidAt';
  const paidDate = calendarDay(order.paidAt ?? order.createdAt);
  const lines = effectiveLines(order);
  const refunds = order.refunds ?? [];
  const foreign = isForeign(order);
  if (foreign) {
    const saleGross = dateInRange(paidDate, query) ? order.amountCents : 0;
    const refundGross = refunds.filter((refund) => dateInRange(calendarDay(refund.recordedAt), query)).reduce((total, refund) => total - refund.amountCents, 0);
    return {
      details: [],
      manual: [],
      foreign: { orderId: order.id, paidDate, paidDateSource, currency: order.currency, grossCents: saleGross + refundGross, reasons: foreignReasons(order) },
    };
  }
  const details: ConsumerSalesDetail[] = dateInRange(paidDate, query)
    ? lines.flatMap((line) => line.grossCents === 0 ? [] : [{
      orderId: order.id,
      paidDate,
      paidDateSource,
      refundDate: null,
      product: line.name,
      quantity: line.quantity ?? 1,
      rate: line.vatRate ?? 'exempt',
      netCents: line.netCents,
      vatCents: line.vatCents,
      grossCents: line.grossCents,
      currency: order.currency,
      kind: 'sale' as const,
    }])
    : [];
  const refundsResult = manualRefundRows(order, lines, refunds, paidDate, paidDateSource, query);
  return { details: [...details, ...refundsResult.details], manual: refundsResult.rows, foreign: null };
};

const orderSummary = (details: readonly ConsumerSalesDetail[], order: ConsumerSalesOrder, paidDate: string, paidDateSource: 'paidAt' | 'createdAt') => ({
  id: order.id,
  date: paidDate,
  paidDateSource,
  grossCents: sum(details).grossCents,
  rates: rateRows(details.filter((detail) => detail.orderId === order.id)),
});

export const summarizeUninvoicedConsumerSales = async (
  ctx: Ctx,
  query: unknown,
  deps: { consumerSales: ConsumerSalesRepository },
): Promise<Result<ConsumerSalesSummary, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:export');
  if (!tenant.ok) return tenant;
  const parsed = consumerSalesQuerySchema.safeParse(query);
  if (!parsed.success) return err(validation('Invalid consumer sales date range', parsed.error.flatten()));
  const selected = (await deps.consumerSales.listUninvoicedConsumers(tenant.value, parsed.data)).filter((order) => order.amountCents > 0);
  const incomplete = selected.filter((order) => !isForeign(order) && (!order.lines?.length || order.lines.some((line) => line.vatRate === null)));
  if (incomplete.length > 0) return err(validation('Orders have missing stored VAT rates or lines', { orderIds: incomplete.map((order) => order.id) }));
  const invalidRefunds = selected.filter((order) => {
    const refunds = order.refunds ?? [];
    const refundedCents = refunds.reduce((total, refund) => total + refund.amountCents, 0);
    return refunds.some((refund) => refund.currency !== order.currency || !Number.isSafeInteger(refund.amountCents) || refund.amountCents <= 0)
      || refundedCents > order.amountCents
      || (order.status === 'refunded' && refundedCents !== order.amountCents)
      || (order.status === 'partially_refunded' && refunds.length === 0);
  });
  if (invalidRefunds.length > 0) return err(validation('Refund ledger amounts or currencies do not reconcile with the order', { orderIds: invalidRefunds.map((order) => order.id) }));
  const unallocatable = selected.filter((order) => !isForeign(order) && order.lines?.every((line) => line.grossCents === 0));
  if (unallocatable.length > 0) return err(validation('Orders have no stored gross amount to allocate', { orderIds: unallocatable.map((order) => order.id) }));
  const generatedAt = new Date().toISOString();
  const records = selected.map((order) => ({ order, ...orderDetails(order, parsed.data) }));
  const details = records.flatMap((record) => record.details);
  const rates = rateRows(details);
  const totals = {
    orderCount: new Set(details.map((detail) => detail.orderId)).size,
    lineCount: details.length,
    ...sum(details),
  };
  const orders = records.filter((record) => record.details.length > 0).map((record) => orderSummary(record.details, record.order, calendarDay(record.order.paidAt ?? record.order.createdAt), record.order.paidAt == null ? 'createdAt' : 'paidAt'));
  const manualRows = records.flatMap((record) => record.manual);
  const foreignOrders = records.flatMap((record) => record.foreign === null ? [] : [record.foreign]);
  return ok({
    ...parsed.data,
    generatedAt,
    timezone: SALES_LINK_TIME_ZONE,
    currency: 'PLN',
    rates,
    totals,
    orderIds: [...new Set(details.map((detail) => detail.orderId))],
    orders,
    details,
    refundsNeedingManualAllocation: {
      count: manualRows.length,
      grossCents: manualRows.reduce((total, row) => total + row.refundedGrossCents, 0),
      rows: manualRows,
    },
    foreignOrders,
  });
};

export const consumerSalesToCsv = (summary: ConsumerSalesSummary): string => {
  const quote = (value: string | number) => {
    const text = String(value);
    const safe = typeof value === 'string' && /^[=+\-@]/.test(text) ? `'${text}` : text;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  const row = (values: Array<string | number>) => values.map(quote).join(',');
  return [
    row(['summary', 'rate', 'order_count', 'line_count', 'net_cents', 'vat_cents', 'gross_cents', 'order_numbers', 'currency', 'from', 'to', 'timezone', 'generated_at']),
    ...[...summary.rates, { rate: 'TOTAL', ...summary.totals, orderIds: summary.orderIds }].map((value) => row(['summary', value.rate, value.orderCount, value.lineCount, value.netCents, value.vatCents, value.grossCents, value.orderIds.join('|'), summary.currency, summary.from, summary.to, summary.timezone, summary.generatedAt])),
    '',
    row(['details', 'order_number', 'paid_date', 'paid_date_source', 'refund_date', 'product', 'quantity', 'vat_rate', 'net_cents', 'vat_cents', 'gross_cents', 'currency', 'kind']),
    ...summary.details.map((detail) => row(['details', detail.orderId, detail.paidDate, detail.paidDateSource, detail.refundDate ?? '', detail.product, detail.quantity, detail.rate, detail.netCents, detail.vatCents, detail.grossCents, detail.currency, detail.kind])),
    '',
    row(['refunds_needing_manual_allocation', 'order_number', 'refund_date', 'refunded_gross_cents', 'rates']),
    ...summary.refundsNeedingManualAllocation.rows.map((refund) => row(['refunds_needing_manual_allocation', refund.orderId, refund.refundDate, refund.refundedGrossCents, refund.rates.join('|')])),
    '',
    row(['foreign_currency_or_non_polish_vat', 'order_number', 'paid_date', 'paid_date_source', 'gross_cents', 'currency', 'reasons']),
    ...summary.foreignOrders.map((order) => row(['foreign_currency_or_non_polish_vat', order.orderId, order.paidDate, order.paidDateSource, order.grossCents, order.currency, order.reasons.join('|')])),
  ].join('\n');
};
