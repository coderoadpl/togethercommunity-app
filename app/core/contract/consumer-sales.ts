import { z } from 'zod';

import { appError, consumerSalesQuerySchema, type ConsumerSalesSummary } from '#core/domain/index.js';

export const CONSUMER_SALES_REPORT_VERSION = '3';
export const CONSUMER_SALES_VERSION_HEADER = 'x-consumer-sales-version';
export const consumerSalesUpdateError = () => appError('unavailable', 'This report is unavailable until the update has finished. Reload the page or update the command-line tool, then try again.', { reason: 'report_version_unavailable' });

export const consumerSalesLegacyCompatible = (summary: ConsumerSalesSummary): boolean => {
  const amounts = [summary.totals, ...summary.rates, ...summary.orders.flatMap((order) => [order, ...order.rates])];
  return summary.foreignOrders.length === 0 && summary.crossBorderOrders.length === 0 && summary.refundsToReconcile.length === 0 &&
    summary.ordersNeedingManualHandling.length === 0 && summary.refundsNeedingManualAllocation.count === 0 &&
    summary.details.every((detail) => detail.kind === 'sale') &&
    amounts.every((row) => row.grossCents >= 0 && (!('netCents' in row) || row.netCents >= 0) && (!('vatCents' in row) || row.vatCents >= 0));
};

export const consumerSalesRequestSchema = z.object({
  from: z.string(),
  to: z.string(),
  format: z.enum(['json', 'csv']).default('json'),
  reportVersion: z.string().regex(/^[1-9]\d{0,3}$/).refine((value) => Number(value) >= 2 && Number(value) <= 1000).optional(),
}).strict().superRefine((value, ctx) => {
  const parsed = consumerSalesQuerySchema.safeParse({ from: value.from, to: value.to });
  if (!parsed.success) for (const issue of parsed.error.issues) ctx.addIssue(issue);
});

export { consumerSalesSummarySchema } from '#core/domain/index.js';
