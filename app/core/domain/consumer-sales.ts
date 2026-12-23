import { z } from 'zod';

import { currencySchema } from './product.js';
import { productVatRateSchema } from './product-vat.js';
import { SALES_LINK_TIME_ZONE } from './sales-link.js';

const calendarDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(
  (value) => Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value,
  'Invalid calendar day',
);

export const consumerSalesQuerySchema = z.object({
  from: calendarDaySchema,
  to: calendarDaySchema,
}).strict().refine((value) => value.from <= value.to, 'Date range is reversed');

export type ConsumerSalesQuery = z.infer<typeof consumerSalesQuerySchema>;

const consumerSalesAmountsSchema = z.object({
  orderCount: z.number().int().nonnegative(),
  lineCount: z.number().int().nonnegative(),
  netCents: z.number().int(),
  vatCents: z.number().int(),
  grossCents: z.number().int(),
});

const consumerSalesRateSchema = consumerSalesAmountsSchema.extend({
  rate: productVatRateSchema,
  orderIds: z.array(z.string()),
});
export type ConsumerSalesRate = z.infer<typeof consumerSalesRateSchema>;

const consumerSalesDetailSchema = z.object({
  orderId: z.string(),
  paidDate: calendarDaySchema,
  paidDateSource: z.enum(['paidAt', 'createdAt']),
  refundDate: calendarDaySchema.nullable(),
  product: z.string(),
  quantity: z.number().int().positive(),
  rate: productVatRateSchema,
  netCents: z.number().int(),
  vatCents: z.number().int(),
  grossCents: z.number().int(),
  currency: currencySchema,
  kind: z.enum(['sale', 'refund']),
});
export type ConsumerSalesDetail = z.infer<typeof consumerSalesDetailSchema>;

const manualRefundSchema = z.object({
  orderId: z.string(),
  refundDate: calendarDaySchema,
  refundedGrossCents: z.number().int().positive(),
  rates: z.array(productVatRateSchema),
});

export const CONSUMER_SALES_FOREIGN_REASONS = ['foreign_currency', 'billing_country_outside_poland'] as const;
export type ConsumerSalesForeignReason = (typeof CONSUMER_SALES_FOREIGN_REASONS)[number];

const foreignOrderSchema = z.object({
  orderId: z.string(),
  paidDate: calendarDaySchema,
  paidDateSource: z.enum(['paidAt', 'createdAt']),
  currency: currencySchema,
  grossCents: z.number().int(),
  reasons: z.array(z.enum(CONSUMER_SALES_FOREIGN_REASONS)),
});

const crossBorderOrderSchema = z.object({
  orderId: z.string(),
  paidDate: calendarDaySchema,
  paidDateSource: z.enum(['paidAt', 'createdAt']),
  status: z.enum(['paid', 'partially_refunded', 'refunded']),
  currency: currencySchema,
  grossCents: z.number().int(),
});

export const CONSUMER_SALES_RECONCILIATION_REASONS = ['full_refund_not_recorded', 'partial_refund_not_recorded', 'provider_refunds_unverified'] as const;
export type ConsumerSalesReconciliationReason = (typeof CONSUMER_SALES_RECONCILIATION_REASONS)[number];

const refundToReconcileSchema = z.object({
  orderId: z.string(),
  paidDate: calendarDaySchema,
  paidDateSource: z.enum(['paidAt', 'createdAt']),
  status: z.enum(['partially_refunded', 'refunded']),
  currency: currencySchema,
  paidGrossCents: z.number().int().positive(),
  recordedRefundCents: z.number().int().nonnegative(),
  unrecordedRefundCents: z.number().int().positive().nullable(),
  reason: z.enum(CONSUMER_SALES_RECONCILIATION_REASONS),
});

const orderNeedingManualHandlingSchema = z.object({
  orderId: z.string(),
  paidDate: calendarDaySchema,
  paidDateSource: z.enum(['paidAt', 'createdAt']),
  paidGrossCents: z.number().int().positive(),
  lineGrossCents: z.number().int(),
  refundedInPeriodCents: z.number().int().nonnegative(),
  reason: z.enum(['line_total_differs_from_payment']),
});

export const CONSUMER_SALES_REFUSAL_REASONS = ['missing_lines_or_rates', 'invalid_refund_records', 'no_line_gross'] as const;
export type ConsumerSalesRefusalReason = (typeof CONSUMER_SALES_REFUSAL_REASONS)[number];

export const consumerSalesRefusalSchema = z.object({
  reason: z.enum(CONSUMER_SALES_REFUSAL_REASONS),
  orderIds: z.array(z.string()).min(1),
});

export const consumerSalesSummarySchema = z.object({
  from: calendarDaySchema,
  to: calendarDaySchema,
  generatedAt: z.string().datetime(),
  timezone: z.literal(SALES_LINK_TIME_ZONE),
  currency: currencySchema,
  rates: z.array(consumerSalesRateSchema),
  totals: consumerSalesAmountsSchema,
  orderIds: z.array(z.string()),
  orders: z.array(z.object({
    id: z.string(),
    date: calendarDaySchema,
    paidDateSource: z.enum(['paidAt', 'createdAt']),
    grossCents: z.number().int(),
    rates: z.array(consumerSalesRateSchema),
  })),
  details: z.array(consumerSalesDetailSchema),
  refundsNeedingManualAllocation: z.object({
    count: z.number().int().nonnegative(),
    grossCents: z.number().int().nonnegative(),
    rows: z.array(manualRefundSchema),
  }),
  foreignOrders: z.array(foreignOrderSchema),
  crossBorderOrders: z.array(crossBorderOrderSchema),
  refundsToReconcile: z.array(refundToReconcileSchema),
  ordersNeedingManualHandling: z.array(orderNeedingManualHandlingSchema),
});

export type ConsumerSalesSummary = z.infer<typeof consumerSalesSummarySchema>;
