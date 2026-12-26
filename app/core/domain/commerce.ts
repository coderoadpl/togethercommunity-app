import { z } from 'zod';
import { orderAttributionSchema } from './attribution.js';
import { CHECKOUT_RETURN_URL_MAX_LENGTH } from './checkout-return.js';
import { isEarlierMoment } from './grant.js';

import { invoiceSchema } from './invoice.js';
import { orderLinePersonalizationSchema } from './personalization.js';
import { stripeModeSchema } from './integration.js';

import { currencySchema, PRODUCT_TYPES, supportedCurrencySchema } from './product.js';
import { productVatRateSchema } from './product-vat.js';
import { checkoutShippingSnapshotSchema, fulfilmentStatusSchema, orderShippingSchema } from './shipping.js';
import { orderShipmentSchema } from './fulfilment.js';

export const priceKindSchema = z.enum(['one_time', 'recurring']);

export type PriceKind = z.infer<typeof priceKindSchema>;

export const priceIntervalSchema = z.enum(['day', 'week', 'month', 'year']);

export type PriceInterval = z.infer<typeof priceIntervalSchema>;

const requireIntervalMatchesKind = (
  price: { kind: PriceKind; interval?: PriceInterval | null | undefined },
  ctx: z.RefinementCtx,
): void => {
  if (price.kind === 'recurring' && (price.interval === null || price.interval === undefined)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['interval'],
      message: 'A recurring price requires an interval (month or year)',
    });
  }
  if (price.kind === 'one_time' && price.interval != null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['interval'],
      message: 'A one-time price must not have an interval',
    });
  }
};

export const productPriceSchema = z
  .object({
    id: z.string(),
    tenantId: z.string(),
    productId: z.string(),
    kind: priceKindSchema,
    interval: priceIntervalSchema.nullable(),
    amountCents: z.number().int().nonnegative(),
    currency: currencySchema,
    active: z.boolean(),
    providerPriceId: z.string().nullable().optional(),
    imported: z.boolean().optional(),
    intervalCount: z.number().int().positive().optional(),
    createdAt: z.string().datetime(),
  })
  .superRefine(requireIntervalMatchesKind);

export type ProductPrice = z.infer<typeof productPriceSchema>;

export const newProductPriceSchema = z
  .object({
    productId: z.string().min(1),
    kind: priceKindSchema,
    interval: z.enum(['month', 'year']).optional(),
    amountCents: z
      .number()
      .int('Amount must be a whole number of cents')
      .nonnegative('Amount must not be negative'),
    currency: supportedCurrencySchema.default('PLN'),
  })
  .superRefine(requireIntervalMatchesKind);

export type NewProductPriceInput = z.input<typeof newProductPriceSchema>;

const orderStatusSchema = z.enum(['paid', 'pending', 'failed', 'refunded', 'partially_refunded']);

export type OrderStatus = z.infer<typeof orderStatusSchema>;

export const ACCESS_RETAINING_ORDER_STATUSES: readonly OrderStatus[] = ['paid', 'partially_refunded'];

const orderProviderSchema = z.enum(['stripe', 'simulated']);

export type OrderProvider = z.infer<typeof orderProviderSchema>;

const hasValidNipChecksum = (nip: string): boolean => {
  if (!/^\d{10}$/.test(nip)) return false;
  const digits = [...nip].map(Number);
  const checksum = [6, 5, 7, 2, 3, 4, 5, 6, 7]
    .reduce((sum, weight, index) => sum + weight * (digits[index] ?? 0), 0) % 11;
  return checksum !== 10 && checksum === digits[9];
};

export const nipSchema = z.string().refine(hasValidNipChecksum, 'NIP must contain 10 digits and a valid checksum');

export const lookupNipSchema = z.string().max(64).transform((nip) => nip.replace(/[\s-]/gu, '')).pipe(nipSchema);

export const euVatIdSchema = z.string().regex(/^(?!PL)[A-Z]{2}[0-9A-Z+*]{2,12}$/u);

export const billingDataSchema = z.object({
  nip: nipSchema.nullable().default(null),
  companyName: z.string().trim().min(1).max(200),
  address: z.string().trim().min(1).max(300),
  postalCode: z.string().trim().min(1).max(30),
  city: z.string().trim().min(1).max(120),
  country: z.preprocess(
    (value) => value ?? 'PL',
    z.string().trim().transform((value) => value.toUpperCase()).refine(
      (value): boolean => value === 'PL',
      'Only Polish billing addresses are supported',
    ),
  ),
});

export type BillingData = z.output<typeof billingDataSchema>;

export const billingCorrectionSchema = billingDataSchema.refine(
  ({ country, postalCode }) => country !== 'PL' || /^\d{2}-\d{3}$/.test(postalCode),
  { path: ['postalCode'], message: 'Enter a Polish postal code in NN-NNN format' },
);

export const orderBillingDataSchema = billingDataSchema.extend({
  country: z.string().trim().length(2).transform((value) => value.toUpperCase()),
  companyName: z.string().trim().max(200),
  address: z.string().trim().max(300),
  postalCode: z.string().trim().max(30),
  city: z.string().trim().max(120),
  euVatId: euVatIdSchema.optional(),
});

export const SHIPPING_LINE_TYPE = 'shipping';

const orderLineTypeSchema = z.enum([...PRODUCT_TYPES, SHIPPING_LINE_TYPE]);

export type OrderLineType = z.infer<typeof orderLineTypeSchema>;

export const orderLineSchema = z.object({
  priceId: z.string().min(1).optional(),
  productId: z.string().min(1),
  name: z.string().min(1),
  productType: orderLineTypeSchema,
  quantity: z.number().int().min(1).optional(),
  grossCents: z.number().int().nonnegative(),
  discountCents: z.number().int().nonnegative().optional(),
  netCents: z.number().int().nonnegative(),
  vatRate: productVatRateSchema.nullable(),
  vatCents: z.number().int().nonnegative(),
  vatExemptionBasis: z.string().nullable(),
  vatExemptionBasisKind: z.enum(['art_113_1', 'art_113_9', 'art_43_1', 'other_statute', 'other']).nullable().optional(),
  issuedCount: z.number().int().nonnegative().nullable(),
  issuedAt: z.string().datetime().optional(),
  issuedBy: z.string().min(1).optional(),
  personalization: orderLinePersonalizationSchema.optional(),
});

export type OrderLine = z.infer<typeof orderLineSchema>;

export const orderLineQuantity = (line: { quantity?: number | undefined }): number => line.quantity ?? 1;

export const orderLineLabel = (line: { name: string; quantity?: number | undefined }): string =>
  orderLineQuantity(line) > 1 ? `${orderLineQuantity(line)} × ${line.name}` : line.name;

export const allocateOrderLineGross = (lines: { grossCents: number }[], amountCents: number): number[] => {
  const total = lines.reduce((sum, line) => sum + line.grossCents, 0);
  let allocated = 0;
  let cumulative = 0;
  return lines.map((line) => {
    cumulative += line.grossCents;
    const next = total === 0 ? 0 : Math.round(cumulative * amountCents / total);
    const grossCents = next - allocated;
    allocated = next;
    return grossCents;
  });
};

export const isShippingLine = (line: { productType: OrderLineType }): boolean => line.productType === SHIPPING_LINE_TYPE;

export const productLines = <T extends { productType: OrderLineType }>(lines: readonly T[]): T[] =>
  lines.filter((line) => !isShippingLine(line));

export const allocatePaidOrderLineGross = (
  lines: { grossCents: number; discountCents?: number | undefined; productType: OrderLineType }[],
  amountCents: number,
): number[] => {
  const shippingCents = lines.filter(isShippingLine).reduce((sum, line) => sum + line.grossCents, 0);
  const weights = productLines(lines).map((line) => ({ grossCents: Math.max(0, line.grossCents - (line.discountCents ?? 0)) }));
  const allocated = allocateOrderLineGross(weights, Math.max(0, amountCents - shippingCents));
  let index = 0;
  return lines.map((line) => isShippingLine(line) ? line.grossCents : allocated[index++] ?? 0);
};

const CLIENT_REFERENCE_MAX_LENGTH = 200;

export const clientReferenceSchema = z.string().trim().min(1).max(CLIENT_REFERENCE_MAX_LENGTH)
  .regex(/^[\x20-\x7E]+$/, 'clientReference may contain only printable ASCII characters');

export const checkoutSnapshotSchema = z.object({
  attribution: orderAttributionSchema.nullable().optional(),
  clientReference: clientReferenceSchema.nullable().optional(),
  returnUrl: z.string().max(CHECKOUT_RETURN_URL_MAX_LENGTH).nullable().optional(),
  mode: stripeModeSchema.nullable().optional(),
  providerSessionId: z.string().nullable().optional(),
  id: z.string(),
  tenantId: z.string(),
  salesLinkId: z.string().nullable(),
  lines: z.array(orderLineSchema).min(1),
  shipping: checkoutShippingSnapshotSchema.nullable().optional(),
  currency: currencySchema,
  createdAt: z.string().datetime(),
});

export type CheckoutSnapshot = z.infer<typeof checkoutSnapshotSchema>;

export const orderCancelReasonSchema = z.enum(['out_of_stock']);

export const ORDER_REFUND_JOB_STATUSES = [
  'pending',
  'running',
  'submitted',
  'succeeded',
  'failed',
  'blocked_permission',
  'skipped_refunded',
  'resolved_externally',
  'unconfirmed',
] as const;

export const orderRefundJobStatusSchema = z.enum(ORDER_REFUND_JOB_STATUSES);

export const orderSchema = z.object({
  attribution: orderAttributionSchema.nullable().optional(),
  clientReference: clientReferenceSchema.nullable().optional(),
  mode: stripeModeSchema.default('live'),
  id: z.string(),
  tenantId: z.string(),
  memberId: z.string(),
  productId: z.string(),
  priceId: z.string().nullable(),
  kind: priceKindSchema,
  status: orderStatusSchema,
  amountCents: z.number().int().nonnegative(),
  currency: currencySchema,
  provider: orderProviderSchema,
  providerObjectIds: z.record(z.string()),
  couponId: z.string().nullable(),
  discountCents: z.number().int().nonnegative(),
  billing: orderBillingDataSchema.nullable().optional(),
  invoiceRequested: z.boolean().nullable().optional(),
  salesLinkId: z.string().nullable().optional(),
  lines: z.array(orderLineSchema).optional(),
  shipping: orderShippingSchema.nullable().optional(),
  fulfilmentStatus: fulfilmentStatusSchema.nullable().optional(),
  shipment: orderShipmentSchema.nullable().optional(),
  cancelReason: orderCancelReasonSchema.nullable().optional(),
  verificationToken: z.string().regex(/^[A-Za-z0-9_-]{22,}$/).optional(),
  paidAt: z.string().datetime().nullable().optional(),
  createdAt: z.string().datetime(),
});

export type Order = z.infer<typeof orderSchema>;

export const orderSoldAt = (order: Pick<Order, 'paidAt' | 'createdAt'>): string => order.paidAt ?? order.createdAt;

export const ORDER_PAID_PERIOD_END_KEY = 'periodEnd';

export const orderPaidPeriodEnd = (order: Pick<Order, 'providerObjectIds'>): string | undefined =>
  z.string().datetime().safeParse(order.providerObjectIds[ORDER_PAID_PERIOD_END_KEY]).data;

const paidLateForSupersededPeriod = (order: Order, orders: readonly Order[]): boolean => {
  const periodEnd = orderPaidPeriodEnd(order);
  if (periodEnd === undefined || isEarlierMoment(orderSoldAt(order), periodEnd)) return false;
  return orders.some((other) => {
    const otherPeriodEnd = orderPaidPeriodEnd(other);
    return otherPeriodEnd !== undefined && isEarlierMoment(periodEnd, otherPeriodEnd);
  });
};

export const latestOrderForRefund = (newestFirst: readonly Order[]): Order | null =>
  newestFirst.find((order) => !paidLateForSupersededPeriod(order, newestFirst)) ?? null;

const ORDER_PROVIDER_IDENTIFIER_KEYS = ['checkoutSession', 'paymentIntent', 'charge', 'invoice', 'subscription'] as const;

export const orderProviderIdentifiers = (providerObjectIds: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(providerObjectIds)
    .filter(([key]) => ORDER_PROVIDER_IDENTIFIER_KEYS.some((identifier) => identifier === key)));

export const effectiveInvoiceBilling = (order: { billing?: BillingData | null | undefined; billingCorrection?: BillingData | null | undefined }): BillingData | null =>
  order.billingCorrection ?? order.billing ?? null;

export const needsInvoiceBillingDetails = (order: Parameters<typeof effectiveInvoiceBilling>[0]): boolean => {
  const billing = effectiveInvoiceBilling(order);
  return billing?.nip != null && !billingDataSchema.safeParse(billing).success;
};

export const orderListItemSchema = orderSchema.extend({
  billingCorrection: billingDataSchema.nullable().optional(),
  hasMultipleInvoices: z.boolean().optional(),
  invoice: invoiceSchema.nullable().optional(),
  lines: z.array(orderLineSchema.extend({
    // Typed as optional so order fixtures written before quantities compile; parsing always fills it.
    quantity: orderLineSchema.shape.quantity.transform((quantity): number | undefined => quantity ?? 1),
    issuedByDisplayName: z.string().min(1).optional(),
  })).optional(),
  shipment: orderShipmentSchema.extend({ shippedByDisplayName: z.string().min(1).optional() }).nullable().optional(),
  label: z.object({ carrier: z.enum(['inpost', 'furgonetka']), trackingNumber: z.string() }).nullable().optional(),
  salesLinkTitle: z.string().optional(),
  memberEmail: z.string(),
  memberName: z.string().nullable(),
  productTitle: z.string(),
  couponCode: z.string().nullable(),
  refundJobStatus: orderRefundJobStatusSchema.nullable().optional(),
  staffRefundStatus: orderRefundJobStatusSchema.optional(),
  staffRefundAmountCents: z.number().int().nonnegative().optional(),
});

export type OrderListItem = z.infer<typeof orderListItemSchema>;

export const orderVerificationReferenceSchema = z.string().trim().min(1).max(256);
export const issueOrderLineInputSchema = z.object({ orderId: z.string().min(1), productId: z.string().min(1), count: z.number().int().min(1).default(1) }).strict();

const orderExportFormatSchema = z.enum(['csv', 'json']);

export type OrderExportFormat = z.infer<typeof orderExportFormatSchema>;

export const orderExportFileSchema = z.object({
  filename: z.string(),
  mimeType: z.string(),
  content: z.string(),
});

export type OrderExportFile = z.infer<typeof orderExportFileSchema>;

export const orderInvoiceFilterSchema = z.enum(['with', 'without']);
export const orderBillingFilterSchema = z.enum(['requested', 'company', 'private', 'none']);
export const orderInvoiceRequestedFilterSchema = z.enum(['yes', 'no', 'unknown']);
export const orderSortFieldSchema = z.enum(['createdAt', 'amountCents']);
export const orderSortDirectionSchema = z.enum(['asc', 'desc']);

export type OrderInvoiceFilter = z.infer<typeof orderInvoiceFilterSchema>;
export type OrderBillingFilter = z.infer<typeof orderBillingFilterSchema>;
export type OrderInvoiceRequestedFilter = z.infer<typeof orderInvoiceRequestedFilterSchema>;
export type OrderSortField = z.infer<typeof orderSortFieldSchema>;
export type OrderSortDirection = z.infer<typeof orderSortDirectionSchema>;

export const ORDER_SOURCE_MAX_LENGTH = 200;
export const ORDER_SOURCE_FILTER_PREFIX = 'value:';
export const ORDER_SEARCH_MAX_LENGTH = 200;

export const listOrdersQuerySchema = z.object({
  source: z.string().trim().min(1).max(ORDER_SOURCE_MAX_LENGTH).optional(),
  sourceMatch: z.literal('exact').optional(),
  mode: stripeModeSchema.optional(),
  status: orderStatusSchema.optional(),
  productId: z.string().min(1).optional(),
  kind: priceKindSchema.optional(),
  couponId: z.string().min(1).optional(),
  fulfilmentStatus: fulfilmentStatusSchema.optional(),
  search: z.string().trim().min(1).max(ORDER_SEARCH_MAX_LENGTH).optional(),
  invoice: orderInvoiceFilterSchema.optional(),
  billing: orderBillingFilterSchema.optional(),
  invoiceRequested: orderInvoiceRequestedFilterSchema.optional(),
  sortBy: orderSortFieldSchema.optional(),
  sortDirection: orderSortDirectionSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const exportOrdersQuerySchema = listOrdersQuerySchema
  .omit({ page: true, pageSize: true })
  .extend({ format: orderExportFormatSchema });

export type OrderListFilters = Omit<z.output<typeof exportOrdersQuerySchema>, 'format'>;

export const paidWithoutGrantRowSchema = z.object({
  orderId: z.string(),
  createdAt: z.string().datetime(),
  memberId: z.string(),
  memberEmail: z.string(),
  productId: z.string(),
  productTitle: z.string(),
  kind: priceKindSchema,
  provider: orderProviderSchema,
  amountCents: z.number().int().nonnegative(),
  currency: currencySchema,
  providerObjectIds: z.record(z.string()),
});

export type PaidWithoutGrantRow = z.infer<typeof paidWithoutGrantRowSchema>;

export const orderReconciliationQuerySchema = z.object({
  minAgeMinutes: z.coerce.number().int().min(0).max(1440).default(15),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const subscriptionStatusSchema = z.enum(['active', 'past_due', 'canceled']);

export type SubscriptionStatus = z.infer<typeof subscriptionStatusSchema>;

export const memberSubscriptionSchema = z.object({
  mode: stripeModeSchema.default('live'),
  id: z.string(),
  tenantId: z.string(),
  memberId: z.string(),
  productId: z.string(),
  priceId: z.string(),
  provider: orderProviderSchema,
  providerSubscriptionId: z.string().nullable(),
  status: subscriptionStatusSchema,
  currentPeriodEnd: z.string().datetime(),
  cancelAtPeriodEnd: z.boolean(),
  couponId: z.string().nullable(),
  couponDiscountCents: z.number().int().nonnegative(),
  couponRecurringDuration: z.enum(['first_invoice', 'forever']).nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type MemberSubscription = z.infer<typeof memberSubscriptionSchema>;

export const memberSubscriptionListItemSchema = memberSubscriptionSchema.extend({
  productTitle: z.string(),
});

export type MemberSubscriptionListItem = z.infer<typeof memberSubscriptionListItemSchema>;

export const memberSubscriptionSummarySchema = z.object({
  id: z.string(),
  status: subscriptionStatusSchema,
  currentPeriodEnd: z.string().datetime(),
  cancelAtPeriodEnd: z.boolean(),
});

export type MemberSubscriptionSummary = z.infer<typeof memberSubscriptionSummarySchema>;

export const salesSummarySchema = z.object({
  revenueLast30Days: z.array(
    z.object({
      currency: currencySchema,
      amountCents: z.number().int().nonnegative(),
    }),
  ),
  ordersLast30Days: z.number().int().nonnegative(),
  activeSubscriptions: z.number().int().nonnegative(),
});

export type SalesSummary = z.infer<typeof salesSummarySchema>;

/** Retry window: a paid period keeps access this many days past its end. */
export const SUBSCRIPTION_GRACE_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

export const graceExpiresAt = (currentPeriodEnd: string): string =>
  new Date(Date.parse(currentPeriodEnd) + SUBSCRIPTION_GRACE_DAYS * DAY_MS).toISOString();

export const nextPeriodEnd = (from: string, interval: PriceInterval, count = 1): string => {
  const date = new Date(from);
  if (interval === 'day' || interval === 'week') date.setUTCDate(date.getUTCDate() + count * (interval === 'week' ? 7 : 1));
  else if (interval === 'month') date.setUTCMonth(date.getUTCMonth() + count);
  else date.setUTCFullYear(date.getUTCFullYear() + count);
  return date.toISOString();
};
