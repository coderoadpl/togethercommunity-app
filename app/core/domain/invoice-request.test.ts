import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { exportOrdersQuerySchema, hasInvoiceRequestConflict, invoiceRequestedFromCheckout, listOrdersQuerySchema, orderListItemSchema, orderSchema } from './commerce.js';
import { checkoutCartInputSchema } from './payment.js';

// Freeze 0241773ec so rollback coverage never follows the live schemas.
const productionRelease = (() => {
  const stripeModeSchema = z.enum(['test', 'live']);

  const orderStatusSchema = z.enum(['paid', 'pending', 'failed', 'refunded', 'partially_refunded']);

  const priceKindSchema = z.enum(['one_time', 'recurring']);

  const fulfilmentStatusSchema = z.enum(['to_pack', 'shipped']);

  const listOrdersQuerySchema = z.object({
    source: z.string().trim().min(1).max(200).optional(),
    sourceMatch: z.literal('exact').optional(),
    mode: stripeModeSchema.optional(),
    status: orderStatusSchema.optional(),
    productId: z.string().min(1).optional(),
    kind: priceKindSchema.optional(),
    couponId: z.string().min(1).optional(),
    fulfilmentStatus: fulfilmentStatusSchema.optional(),
    search: z.string().trim().min(1).max(200).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  });

  const field = (pattern: RegExp) => z.string().trim().min(1).max(200).regex(pattern).optional().catch(undefined);

  const utm = field(/^[A-Za-z0-9._~:/+=@ -]+$/);

  const clickId = field(/^[A-Za-z0-9._-]+$/);

  const fields = { utmSource: utm, utmMedium: utm, utmCampaign: utm, utmContent: utm, utmTerm: utm, fbclid: clickId, gclid: clickId };

  const orderAttributionSchema = z.object({ ...fields, capturedAt: z.string().datetime() });

  const CLIENT_REFERENCE_MAX_LENGTH = 200;

  const clientReferenceSchema = z.string().trim().min(1).max(CLIENT_REFERENCE_MAX_LENGTH)
    .regex(/^[\x20-\x7E]+$/, 'clientReference may contain only printable ASCII characters');

  const currencySchema = z.string().regex(/^[A-Z]{3}$/, 'Currency must be a 3-letter uppercase code');

  const orderProviderSchema = z.enum(['stripe', 'simulated']);

  const hasValidNipChecksum = (nip: string): boolean => {
    if (!/^\d{10}$/.test(nip)) return false;
    const digits = [...nip].map(Number);
    const checksum = [6, 5, 7, 2, 3, 4, 5, 6, 7]
      .reduce((sum, weight, index) => sum + weight * (digits[index] ?? 0), 0) % 11;
    return checksum !== 10 && checksum === digits[9];
  };

  const nipSchema = z.string().refine(hasValidNipChecksum, 'NIP must contain 10 digits and a valid checksum');

  const billingDataSchema = z.object({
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

  const orderBillingDataSchema = billingDataSchema.extend({
    country: z.string().trim().length(2).transform((value) => value.toUpperCase()),
    companyName: z.string().trim().max(200),
    address: z.string().trim().max(300),
    postalCode: z.string().trim().max(30),
    city: z.string().trim().max(120),
  });

  const PRODUCT_TYPES = ['course', 'digital_download', 'membership', 'physical'] as const;

  const SHIPPING_LINE_TYPE = 'shipping';

  const orderLineTypeSchema = z.enum([...PRODUCT_TYPES, SHIPPING_LINE_TYPE]);

  const productVatRateSchema = z.union([z.literal(5), z.literal(8), z.literal(23), z.literal('exempt')]);

  const orderLinePersonalizationSchema = z.object({
    text: z.string(),
    label: z.string(),
    description: z.string(),
    inputLabel: z.string(),
    condition: z.string().nullable(),
    maxLength: z.number().int().positive(),
    requestedAt: z.string().datetime(),
    conditionAcceptedAt: z.string().datetime().nullable(),
    originalText: z.string().optional(),
    editedAt: z.string().datetime().optional(),
    editedBy: z.string().min(1).optional(),
  });

  const orderLineSchema = z.object({
    priceId: z.string().min(1).optional(),
    productId: z.string().min(1),
    name: z.string().min(1),
    productType: orderLineTypeSchema,
    quantity: z.number().int().min(1).optional(),
    grossCents: z.number().int().nonnegative(),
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

  const shippingVatRateSchema = z.union([z.literal(5), z.literal(8), z.literal(23)]);

  const shippingCarrierSchema = z.enum(['inpost', 'other']);

  const storedPickupPointSchema = z.object({
    provider: z.literal('inpost'),
    code: z.string().min(1),
    name: z.string().nullable(),
    address: z.string().nullable(),
    verified: z.literal(false).optional(),
  });

  const shippingSelectionFields = {
    rateId: z.string().min(1),
    label: z.string().min(1),
    amountCents: z.number().int().nonnegative(),
    vatRatePercent: shippingVatRateSchema,
    carrier: shippingCarrierSchema,
    pickupPoint: storedPickupPointSchema.nullable(),
  };

  const SHIPPING_FIELD_MAX_LENGTH = { name: 200, line1: 300, line2: 300, postalCode: 30, city: 120, phone: 40 } as const;

  const shippingAddressSchema = z.object({
    name: z.string().max(SHIPPING_FIELD_MAX_LENGTH.name),
    line1: z.string().max(SHIPPING_FIELD_MAX_LENGTH.line1),
    line2: z.string().max(SHIPPING_FIELD_MAX_LENGTH.line2).nullable(),
    postalCode: z.string().max(SHIPPING_FIELD_MAX_LENGTH.postalCode),
    city: z.string().max(SHIPPING_FIELD_MAX_LENGTH.city),
    country: z.string().length(2),
  });

  const orderShippingSchema = z.object({
    ...shippingSelectionFields,
    address: shippingAddressSchema,
    phone: z.string().max(SHIPPING_FIELD_MAX_LENGTH.phone).nullable(),
  });

  const TRACKING_NUMBER_MIN_LENGTH = 4;

  const TRACKING_NUMBER_MAX_LENGTH = 64;

  const orderShipmentSchema = z.object({
    carrier: shippingCarrierSchema,
    trackingNumber: z.string().min(TRACKING_NUMBER_MIN_LENGTH).max(TRACKING_NUMBER_MAX_LENGTH),
    shippedAt: z.string().datetime(),
    shippedBy: z.string().min(1),
  });

  const orderCancelReasonSchema = z.enum(['out_of_stock']);

  const orderSchema = z.object({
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

  const invoiceStatusSchema = z.enum([
    'requested',
    'queued',
    'submitting',
    'processing',
    'issued',
    'delivered',
    'failed',
    'conflict',
  ]);

  const ksefEnvironmentSchema = z.enum(['test', 'production']);

  const ksefSubmissionStateSchema = z.enum([
    'queued',
    'session_opened',
    'submitting',
    'processing',
    'awaiting_upo',
    'succeeded',
    'rejected',
    'numbering_conflict',
  ]);

  const frozenKsefInvoiceDataSchema = z.object({
    environment: ksefEnvironmentSchema,
    credentialMode: z.enum(['live', 'test']).optional(),
    schemaSystemCode: z.literal('FA (3)'),
    schemaVersion: z.literal('1-0E'),
    contextNip: z.string(),
    sellerName: z.string(),
    sellerAddress: z.string(),
    p2: z.string(),
    invoiceType: z.literal('VAT'),
    issueDate: z.string(),
    xmlArtifactKey: z.string(),
    xmlByteSize: z.number().int().positive(),
    xmlSha256: z.string().regex(/^[a-f0-9]{64}$/),
    state: ksefSubmissionStateSchema,
    authConfigVersion: z.number().int().positive(),
    sessionReference: z.string().nullable(),
    invoiceReference: z.string().nullable(),
    ksefNumber: z.string().nullable(),
    lastStatusCode: z.number().int().nullable(),
    lastStatusDescription: z.string().nullable(),
    lastStatusDetails: z.array(z.string()),
    lastStatusExtensions: z.record(z.unknown()),
    lastPolledAt: z.string().datetime().nullable(),
    acquisitionAt: z.string().datetime().nullable(),
    invoicingAt: z.string().datetime().nullable(),
    permanentStorageAt: z.string().datetime().nullable(),
    upoArtifactKey: z.string().nullable(),
    upoSha256: z.string().nullable(),
    upoRetrievedAt: z.string().datetime().nullable(),
    originalSessionReference: z.string().nullable(),
    originalKsefNumber: z.string().nullable(),
    lastTransportError: z.string().nullable(),
    retryAt: z.string().datetime().nullable(),
    attempt: z.number().int().nonnegative(),
    correlationChecks: z.number().int().nonnegative(),
    version: z.number().int().nonnegative(),
  });

  const heldKsefInvoiceDataSchema = frozenKsefInvoiceDataSchema.extend({
    state: z.literal('held'),
    p2: z.null(),
    issueDate: z.null(),
    xmlArtifactKey: z.null(),
    xmlByteSize: z.null(),
    xmlSha256: z.null(),
  });

  const ksefInvoiceDataSchema = z.union([frozenKsefInvoiceDataSchema, heldKsefInvoiceDataSchema]);

  const invoiceSchema = z.object({
    id: z.string(),
    tenantId: z.string(),
    orderId: z.string(),
    status: invoiceStatusSchema,
    provider: z.string(),
    providerInvoiceId: z.string().nullable(),
    invoiceNumber: z.string().nullable(),
    pdfUrl: z.string().url().nullable(),
    error: z.string().nullable(),
    issuedAt: z.string().datetime().nullable(),
    createdAt: z.string().datetime(),
    ksef: ksefInvoiceDataSchema.nullable().optional(),
  });

  const ORDER_REFUND_JOB_STATUSES = [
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

  const orderRefundJobStatusSchema = z.enum(ORDER_REFUND_JOB_STATUSES);

  const orderListItemSchema = orderSchema.extend({
    invoice: invoiceSchema.nullable().optional(),
    lines: z.array(orderLineSchema.extend({
      quantity: orderLineSchema.shape.quantity.transform((quantity): number | undefined => quantity ?? 1),
      issuedByDisplayName: z.string().min(1).optional(),
    })).optional(),
    shipment: orderShipmentSchema.extend({ shippedByDisplayName: z.string().min(1).optional() }).nullable().optional(),
    salesLinkTitle: z.string().optional(),
    memberEmail: z.string(),
    memberName: z.string().nullable(),
    productTitle: z.string(),
    couponCode: z.string().nullable(),
    refundJobStatus: orderRefundJobStatusSchema.nullable().optional(),
    staffRefundStatus: orderRefundJobStatusSchema.optional(),
    staffRefundAmountCents: z.number().int().nonnegative().optional(),
  });

  const attributionSchema = z.object(fields).catch({}).optional().transform((value) => {
    if (value === undefined) return undefined;
    const present = Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));
    return Object.keys(present).length === 0 ? undefined : z.object(fields).parse(present);
  });

  const salesLinkVariantSelectionSchema = z.object({
    productId: z.string().min(1),
    variantProductId: z.string().min(1),
  }).strict();

  const languageSchema = z.enum(['pl', 'en']);

  const COUPON_CODE_MAX_LENGTH = 100;

  const normalizePickupPointCode = (code: string): string => code.trim().toUpperCase();

  const PICKUP_POINT_CODE_PATTERN = /^[A-Z0-9]{4,12}$/;

  const pickupPointCodeSchema = z
    .string()
    .transform(normalizePickupPointCode)
    .pipe(z.string().regex(PICKUP_POINT_CODE_PATTERN, 'Parcel locker code must be 4–12 letters or digits'));

  const UNPAIRED_SURROGATE = /[\uD800-\uDFFF]/u;

  const storableText = (value: string): boolean => !value.includes('\u0000') && !UNPAIRED_SURROGATE.test(value);

  const storableOrDropped = (value: string): string | undefined => (storableText(value) ? value : undefined);

  const checkoutPickupPointSchema = z.object({
    provider: z.literal('inpost'),
    code: pickupPointCodeSchema,
    name: z.string().trim().min(1).max(200).transform(storableOrDropped).optional(),
    address: z.string().trim().min(1).max(300).transform(storableOrDropped).optional(),
  });

  const checkoutShippingInputSchema = z.object({
    rateId: z.string().trim().min(1).max(40),
    pickupPoint: checkoutPickupPointSchema.optional(),
  });

  const CHECKOUT_RETURN_URL_MAX_LENGTH = 2000;

  const parseUrl = (value: string): URL | null => {
    try {
      return new URL(value);
    } catch {
      return null;
    }
  };

  const CHECKOUT_RETURN_URL_MESSAGE = 'must be an absolute https URL';

  const CHECKOUT_RETURN_URL_CREDENTIALS_MESSAGE = 'must not contain a user name or password';

  const checkoutReturnUrlSchema = z.string()
    .max(CHECKOUT_RETURN_URL_MAX_LENGTH, `must be at most ${String(CHECKOUT_RETURN_URL_MAX_LENGTH)} characters`)
    .superRefine((value, context) => {
      const url = parseUrl(value);
      if (url === null || url.protocol !== 'https:') {
        context.addIssue({ code: z.ZodIssueCode.custom, message: CHECKOUT_RETURN_URL_MESSAGE });
        return;
      }
      if (url.username !== '' || url.password !== '') {
        context.addIssue({ code: z.ZodIssueCode.custom, message: CHECKOUT_RETURN_URL_CREDENTIALS_MESSAGE });
      }
    });

  const checkoutPersonalizationRequestSchema = z.object({
    productId: z.string().min(1),
    text: z.string().max(4000),
    conditionAccepted: z.boolean(),
  }).strict();

  const MAX_CHECKOUT_PERSONALIZATIONS = 20;

  const checkoutPersonalizationsSchema = z.array(checkoutPersonalizationRequestSchema).max(MAX_CHECKOUT_PERSONALIZATIONS);

  const checkoutSessionInputSchema = z.object({
    attribution: attributionSchema,
    productId: z.string().min(1),
    salesLinkId: z.string().min(1).optional(),
    salesLinkSlug: z.string().min(1).optional(),
    variantSelections: z.array(salesLinkVariantSelectionSchema).max(50).default([]),
    priceId: z.string().min(1).optional(),
    email: z.string().email().optional(),
    language: languageSchema.optional(),
    termsAccepted: z.boolean().optional(),
    marketingConsentDefinitionIds: z.array(z.string().min(1)).default([]),
    couponCode: z.string().trim().min(1).max(COUPON_CODE_MAX_LENGTH).optional(),
    billing: billingDataSchema.optional(),
    shipping: checkoutShippingInputSchema.optional(),
    clientReference: clientReferenceSchema.optional(),
    returnUrl: checkoutReturnUrlSchema.optional(),
    cancelUrl: checkoutReturnUrlSchema.optional(),
    personalizations: checkoutPersonalizationsSchema.optional(),
    termsOnPage: z.literal(true).optional(),
  });

  const CART_PHYSICAL_LINE_MAX_QUANTITY = 99;

  const cartLineSchema = z.object({
    productId: z.string().uuid(),
    priceId: z.string().min(1).optional(),
    quantity: z.number().int().min(1).max(CART_PHYSICAL_LINE_MAX_QUANTITY),
  }).strict();

  const CART_MAX_LINES = 20;

  const cartUnitCount = (lines: readonly { quantity: number }[]): number =>
    lines.reduce((total, line) => total + line.quantity, 0);

  const CART_MAX_UNITS = 200;

  const cartLinesSchema = z.array(cartLineSchema).min(1).max(CART_MAX_LINES).superRefine((lines, context) => {
    if (new Set(lines.map((line) => line.productId)).size !== lines.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Each product may appear in one cart line only' });
    }
    if (cartUnitCount(lines) > CART_MAX_UNITS) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: `A cart may hold at most ${String(CART_MAX_UNITS)} units` });
    }
  });

  const checkoutCartInputSchema = checkoutSessionInputSchema.omit({
    productId: true,
    priceId: true,
    salesLinkId: true,
    salesLinkSlug: true,
    variantSelections: true,
    personalizations: true,
    termsOnPage: true,
  }).extend({ lines: cartLinesSchema }).strict();

  return { listOrdersQuerySchema, orderSchema, orderListItemSchema, checkoutSessionInputSchema, checkoutCartInputSchema };
})();
// Freeze defcb65f so rollback coverage never follows the live schemas.
const stagingRelease = (() => {
  const ORDER_SOURCE_MAX_LENGTH = 200;

  const stripeModeSchema = z.enum(['test', 'live']);

  const orderStatusSchema = z.enum(['paid', 'pending', 'failed', 'refunded', 'partially_refunded']);

  const priceKindSchema = z.enum(['one_time', 'recurring']);

  const fulfilmentStatusSchema = z.enum(['to_pack', 'shipped']);

  const ORDER_SEARCH_MAX_LENGTH = 200;

  const orderInvoiceFilterSchema = z.enum(['with', 'without']);

  const orderBillingFilterSchema = z.enum(['requested', 'company', 'private', 'none']);

  const orderSortFieldSchema = z.enum(['createdAt', 'amountCents']);

  const orderSortDirectionSchema = z.enum(['asc', 'desc']);

  const listOrdersQuerySchema = z.object({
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
    sortBy: orderSortFieldSchema.optional(),
    sortDirection: orderSortDirectionSchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  });

  const field = (pattern: RegExp) => z.string().trim().min(1).max(200).regex(pattern).optional().catch(undefined);

  const utm = field(/^[A-Za-z0-9._~:/+=@ -]+$/);

  const clickId = field(/^[A-Za-z0-9._-]+$/);

  const fields = { utmSource: utm, utmMedium: utm, utmCampaign: utm, utmContent: utm, utmTerm: utm, fbclid: clickId, gclid: clickId };

  const orderAttributionSchema = z.object({ ...fields, capturedAt: z.string().datetime() });

  const CLIENT_REFERENCE_MAX_LENGTH = 200;

  const clientReferenceSchema = z.string().trim().min(1).max(CLIENT_REFERENCE_MAX_LENGTH)
    .regex(/^[\x20-\x7E]+$/, 'clientReference may contain only printable ASCII characters');

  const currencySchema = z.string().regex(/^[A-Z]{3}$/, 'Currency must be a 3-letter uppercase code');

  const orderProviderSchema = z.enum(['stripe', 'simulated']);

  const hasValidNipChecksum = (nip: string): boolean => {
    if (!/^\d{10}$/.test(nip)) return false;
    const digits = [...nip].map(Number);
    const checksum = [6, 5, 7, 2, 3, 4, 5, 6, 7]
      .reduce((sum, weight, index) => sum + weight * (digits[index] ?? 0), 0) % 11;
    return checksum !== 10 && checksum === digits[9];
  };

  const nipSchema = z.string().refine(hasValidNipChecksum, 'NIP must contain 10 digits and a valid checksum');

  const billingDataSchema = z.object({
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

  const orderBillingDataSchema = billingDataSchema.extend({
    country: z.string().trim().length(2).transform((value) => value.toUpperCase()),
    companyName: z.string().trim().max(200),
    address: z.string().trim().max(300),
    postalCode: z.string().trim().max(30),
    city: z.string().trim().max(120),
  });

  const PRODUCT_TYPES = ['course', 'digital_download', 'membership', 'physical'] as const;

  const SHIPPING_LINE_TYPE = 'shipping';

  const orderLineTypeSchema = z.enum([...PRODUCT_TYPES, SHIPPING_LINE_TYPE]);

  const productVatRateSchema = z.union([z.literal(5), z.literal(8), z.literal(23), z.literal('exempt')]);

  const orderLinePersonalizationSchema = z.object({
    text: z.string(),
    label: z.string(),
    description: z.string(),
    inputLabel: z.string(),
    condition: z.string().nullable(),
    maxLength: z.number().int().positive(),
    requestedAt: z.string().datetime(),
    conditionAcceptedAt: z.string().datetime().nullable(),
    originalText: z.string().optional(),
    editedAt: z.string().datetime().optional(),
    editedBy: z.string().min(1).optional(),
  });

  const orderLineSchema = z.object({
    priceId: z.string().min(1).optional(),
    productId: z.string().min(1),
    name: z.string().min(1),
    productType: orderLineTypeSchema,
    quantity: z.number().int().min(1).optional(),
    grossCents: z.number().int().nonnegative(),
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

  const shippingVatRateSchema = z.union([z.literal(5), z.literal(8), z.literal(23)]);

  const shippingCarrierSchema = z.enum(['inpost', 'other']);

  const storedPickupPointSchema = z.object({
    provider: z.literal('inpost'),
    code: z.string().min(1),
    name: z.string().nullable(),
    address: z.string().nullable(),
    verified: z.literal(false).optional(),
  });

  const shippingSelectionFields = {
    rateId: z.string().min(1),
    label: z.string().min(1),
    amountCents: z.number().int().nonnegative(),
    vatRatePercent: shippingVatRateSchema,
    carrier: shippingCarrierSchema,
    pickupPoint: storedPickupPointSchema.nullable(),
  };

  const SHIPPING_FIELD_MAX_LENGTH = { name: 200, line1: 300, line2: 300, postalCode: 30, city: 120, phone: 40 } as const;

  const shippingAddressSchema = z.object({
    name: z.string().max(SHIPPING_FIELD_MAX_LENGTH.name),
    line1: z.string().max(SHIPPING_FIELD_MAX_LENGTH.line1),
    line2: z.string().max(SHIPPING_FIELD_MAX_LENGTH.line2).nullable(),
    postalCode: z.string().max(SHIPPING_FIELD_MAX_LENGTH.postalCode),
    city: z.string().max(SHIPPING_FIELD_MAX_LENGTH.city),
    country: z.string().length(2),
  });

  const orderShippingSchema = z.object({
    ...shippingSelectionFields,
    address: shippingAddressSchema,
    phone: z.string().max(SHIPPING_FIELD_MAX_LENGTH.phone).nullable(),
    corrections: z.array(z.object({
      field: z.enum(['phone', 'recipient_name', 'address', 'pickup_point']),
      from: z.string().nullable(),
      to: z.string(),
      at: z.string().datetime(),
      byUserId: z.string().min(1),
      byEmail: z.string().nullable(),
    })).max(50).optional(),
  });

  const TRACKING_NUMBER_MIN_LENGTH = 4;

  const TRACKING_NUMBER_MAX_LENGTH = 64;

  const orderShipmentSchema = z.object({
    carrier: shippingCarrierSchema,
    trackingNumber: z.string().min(TRACKING_NUMBER_MIN_LENGTH).max(TRACKING_NUMBER_MAX_LENGTH),
    shippedAt: z.string().datetime(),
    shippedBy: z.string().min(1),
  });

  const orderCancelReasonSchema = z.enum(['out_of_stock']);

  const orderSchema = z.object({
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

  const invoiceStatusSchema = z.enum([
    'requested',
    'queued',
    'submitting',
    'processing',
    'issued',
    'delivered',
    'failed',
    'conflict',
  ]);

  const ksefEnvironmentSchema = z.enum(['test', 'production']);

  const ksefSubmissionStateSchema = z.enum([
    'queued',
    'session_opened',
    'submitting',
    'processing',
    'awaiting_upo',
    'succeeded',
    'rejected',
    'numbering_conflict',
  ]);

  const frozenKsefInvoiceDataSchema = z.object({
    environment: ksefEnvironmentSchema,
    credentialMode: z.enum(['live', 'test']).optional(),
    schemaSystemCode: z.literal('FA (3)'),
    schemaVersion: z.literal('1-0E'),
    contextNip: z.string(),
    sellerName: z.string(),
    sellerAddress: z.string(),
    p2: z.string(),
    invoiceType: z.literal('VAT'),
    issueDate: z.string(),
    xmlArtifactKey: z.string(),
    xmlByteSize: z.number().int().positive(),
    xmlSha256: z.string().regex(/^[a-f0-9]{64}$/),
    state: ksefSubmissionStateSchema,
    authConfigVersion: z.number().int().positive(),
    sessionReference: z.string().nullable(),
    invoiceReference: z.string().nullable(),
    ksefNumber: z.string().nullable(),
    lastStatusCode: z.number().int().nullable(),
    lastStatusDescription: z.string().nullable(),
    lastStatusDetails: z.array(z.string()),
    lastStatusExtensions: z.record(z.unknown()),
    lastPolledAt: z.string().datetime().nullable(),
    acquisitionAt: z.string().datetime().nullable(),
    invoicingAt: z.string().datetime().nullable(),
    permanentStorageAt: z.string().datetime().nullable(),
    upoArtifactKey: z.string().nullable(),
    upoSha256: z.string().nullable(),
    upoRetrievedAt: z.string().datetime().nullable(),
    originalSessionReference: z.string().nullable(),
    originalKsefNumber: z.string().nullable(),
    lastTransportError: z.string().nullable(),
    retryAt: z.string().datetime().nullable(),
    attempt: z.number().int().nonnegative(),
    correlationChecks: z.number().int().nonnegative(),
    version: z.number().int().nonnegative(),
  });

  const heldKsefInvoiceDataSchema = frozenKsefInvoiceDataSchema.extend({
    state: z.literal('held'),
    p2: z.null(),
    issueDate: z.null(),
    xmlArtifactKey: z.null(),
    xmlByteSize: z.null(),
    xmlSha256: z.null(),
  });

  const ksefInvoiceDataSchema = z.union([frozenKsefInvoiceDataSchema, heldKsefInvoiceDataSchema]);

  const invoiceSchema = z.object({
    id: z.string(),
    tenantId: z.string(),
    orderId: z.string(),
    status: invoiceStatusSchema,
    provider: z.string(),
    providerInvoiceId: z.string().nullable(),
    invoiceNumber: z.string().nullable(),
    pdfUrl: z.string().url().nullable(),
    error: z.string().nullable(),
    issuedAt: z.string().datetime().nullable(),
    createdAt: z.string().datetime(),
    ksef: ksefInvoiceDataSchema.nullable().optional(),
  });

  const ORDER_REFUND_JOB_STATUSES = [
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

  const orderRefundJobStatusSchema = z.enum(ORDER_REFUND_JOB_STATUSES);

  const orderListItemSchema = orderSchema.extend({
    invoice: invoiceSchema.nullable().optional(),
    lines: z.array(orderLineSchema.extend({
      quantity: orderLineSchema.shape.quantity.transform((quantity): number | undefined => quantity ?? 1),
      issuedByDisplayName: z.string().min(1).optional(),
    })).optional(),
    shipment: orderShipmentSchema.extend({ shippedByDisplayName: z.string().min(1).optional() }).nullable().optional(),
    label: z.object({ carrier: z.literal('inpost'), trackingNumber: z.string() }).nullable().optional(),
    salesLinkTitle: z.string().optional(),
    memberEmail: z.string(),
    memberName: z.string().nullable(),
    productTitle: z.string(),
    couponCode: z.string().nullable(),
    refundJobStatus: orderRefundJobStatusSchema.nullable().optional(),
    staffRefundStatus: orderRefundJobStatusSchema.optional(),
    staffRefundAmountCents: z.number().int().nonnegative().optional(),
  });

  const attributionSchema = z.object(fields).catch({}).optional().transform((value) => {
    if (value === undefined) return undefined;
    const present = Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));
    return Object.keys(present).length === 0 ? undefined : z.object(fields).parse(present);
  });

  const salesLinkVariantSelectionSchema = z.object({
    productId: z.string().min(1),
    variantProductId: z.string().min(1),
  }).strict();

  const languageSchema = z.enum(['pl', 'en']);

  const COUPON_CODE_MAX_LENGTH = 100;

  const normalizePickupPointCode = (code: string): string => code.trim().toUpperCase();

  const PICKUP_POINT_CODE_PATTERN = /^[A-Z0-9]{4,12}$/;

  const pickupPointCodeSchema = z
    .string()
    .transform(normalizePickupPointCode)
    .pipe(z.string().regex(PICKUP_POINT_CODE_PATTERN, 'Parcel locker code must be 4–12 letters or digits'));

  const UNPAIRED_SURROGATE = /[\uD800-\uDFFF]/u;

  const storableText = (value: string): boolean => !value.includes('\u0000') && !UNPAIRED_SURROGATE.test(value);

  const storableOrDropped = (value: string): string | undefined => (storableText(value) ? value : undefined);

  const checkoutPickupPointSchema = z.object({
    provider: z.literal('inpost'),
    code: pickupPointCodeSchema,
    name: z.string().trim().min(1).max(200).transform(storableOrDropped).optional(),
    address: z.string().trim().min(1).max(300).transform(storableOrDropped).optional(),
  });

  const checkoutShippingInputSchema = z.object({
    rateId: z.string().trim().min(1).max(40),
    pickupPoint: checkoutPickupPointSchema.optional(),
    phone: z.string().trim().max(40).optional(),
  });

  const CHECKOUT_RETURN_URL_MAX_LENGTH = 2000;

  const parseUrl = (value: string): URL | null => {
    try {
      return new URL(value);
    } catch {
      return null;
    }
  };

  const CHECKOUT_RETURN_URL_MESSAGE = 'must be an absolute https URL';

  const CHECKOUT_RETURN_URL_CREDENTIALS_MESSAGE = 'must not contain a user name or password';

  const checkoutReturnUrlSchema = z.string()
    .max(CHECKOUT_RETURN_URL_MAX_LENGTH, `must be at most ${String(CHECKOUT_RETURN_URL_MAX_LENGTH)} characters`)
    .superRefine((value, context) => {
      const url = parseUrl(value);
      if (url === null || url.protocol !== 'https:') {
        context.addIssue({ code: z.ZodIssueCode.custom, message: CHECKOUT_RETURN_URL_MESSAGE });
        return;
      }
      if (url.username !== '' || url.password !== '') {
        context.addIssue({ code: z.ZodIssueCode.custom, message: CHECKOUT_RETURN_URL_CREDENTIALS_MESSAGE });
      }
    });

  const checkoutPersonalizationRequestSchema = z.object({
    productId: z.string().min(1),
    text: z.string().max(4000),
    conditionAccepted: z.boolean(),
  }).strict();

  const MAX_CHECKOUT_PERSONALIZATIONS = 20;

  const checkoutPersonalizationsSchema = z.array(checkoutPersonalizationRequestSchema).max(MAX_CHECKOUT_PERSONALIZATIONS);

  const checkoutSessionInputSchema = z.object({
    attribution: attributionSchema,
    productId: z.string().min(1),
    salesLinkId: z.string().min(1).optional(),
    salesLinkSlug: z.string().min(1).optional(),
    variantSelections: z.array(salesLinkVariantSelectionSchema).max(50).default([]),
    priceId: z.string().min(1).optional(),
    email: z.string().email().optional(),
    language: languageSchema.optional(),
    termsAccepted: z.boolean().optional(),
    marketingConsentDefinitionIds: z.array(z.string().min(1)).default([]),
    couponCode: z.string().trim().min(1).max(COUPON_CODE_MAX_LENGTH).optional(),
    billing: billingDataSchema.optional(),
    shipping: checkoutShippingInputSchema.optional(),
    clientReference: clientReferenceSchema.optional(),
    returnUrl: checkoutReturnUrlSchema.optional(),
    cancelUrl: checkoutReturnUrlSchema.optional(),
    personalizations: checkoutPersonalizationsSchema.optional(),
    termsOnPage: z.literal(true).optional(),
  });

  const CART_PHYSICAL_LINE_MAX_QUANTITY = 99;

  const cartLineSchema = z.object({
    productId: z.string().uuid(),
    priceId: z.string().min(1).optional(),
    quantity: z.number().int().min(1).max(CART_PHYSICAL_LINE_MAX_QUANTITY),
  }).strict();

  const CART_MAX_LINES = 20;

  const cartUnitCount = (lines: readonly { quantity: number }[]): number =>
    lines.reduce((total, line) => total + line.quantity, 0);

  const CART_MAX_UNITS = 200;

  const cartLinesSchema = z.array(cartLineSchema).min(1).max(CART_MAX_LINES).superRefine((lines, context) => {
    if (new Set(lines.map((line) => line.productId)).size !== lines.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Each product may appear in one cart line only' });
    }
    if (cartUnitCount(lines) > CART_MAX_UNITS) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: `A cart may hold at most ${String(CART_MAX_UNITS)} units` });
    }
  });

  const checkoutCartInputSchema = checkoutSessionInputSchema.omit({
    productId: true,
    priceId: true,
    salesLinkId: true,
    salesLinkSlug: true,
    variantSelections: true,
    personalizations: true,
    termsOnPage: true,
  }).extend({ lines: cartLinesSchema }).strict();

  return { listOrdersQuerySchema, orderSchema, orderListItemSchema, checkoutSessionInputSchema, checkoutCartInputSchema };
})();

const billing = { nip: null, companyName: 'Jane Example', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' };
const order = {
  id: 'order-1', tenantId: 'workspace', memberId: 'member-1', productId: 'product-1', priceId: null,
  kind: 'one_time', status: 'paid', amountCents: 100, currency: 'PLN', provider: 'stripe', providerObjectIds: {},
  couponId: null, discountCents: 0, createdAt: '2026-11-21T09:00:00.000Z', billing,
};
const cart = { lines: [{ productId: '00000000-0000-4000-8000-000000000001', quantity: 1 }], invoiceRequested: true };

describe('invoice requested across releases', () => {
  describe.each([
    { name: 'production', release: productionRelease },
    { name: 'staging', release: stagingRelease },
  ])('$name release', ({ release }) => {
    it('ignores the new session list query parameter', () => {
      expect(release.listOrdersQuerySchema.parse({ status: 'paid', invoiceRequested: 'yes', page: '2' }))
        .toEqual({ status: 'paid', page: 2, pageSize: 20 });
    });

    it.each([true, false, null])('reads a current order list item without the invoice choice (%s)', (invoiceRequested) => {
      const item = orderListItemSchema.parse({ ...order, invoiceRequested,
        memberEmail: 'buyer@example.com', memberName: null, productTitle: 'Workshop', couponCode: null,
      });
      expect(release.orderListItemSchema.parse(item)).toMatchObject({ id: order.id, billing });
      expect(release.orderListItemSchema.parse(item)).not.toHaveProperty('invoiceRequested');
    });

    it('reads a current order without the invoice choice', () => {
      const row = orderSchema.parse({ ...order, invoiceRequested: true });
      expect(release.orderSchema.parse(row)).not.toHaveProperty('invoiceRequested');
    });

    it('ignores the choice for a product checkout but rejects it for a strict cart', () => {
      expect(release.checkoutSessionInputSchema.parse({ productId: 'product-1', invoiceRequested: false })).not.toHaveProperty('invoiceRequested');
      const { invoiceRequested, ...previousCart } = cart;
      expect(release.checkoutCartInputSchema.safeParse(previousCart).success).toBe(true);
      expect(release.checkoutCartInputSchema.safeParse({ ...previousCart, invoiceRequested }).success).toBe(false);
    });
  });
});

describe('invoice requested at checkout', () => {
  it.each(['yes', 'no', 'unknown'])('accepts the list filter %s', (invoiceRequested) => {
    expect(listOrdersQuerySchema.parse({ invoiceRequested })).toHaveProperty('invoiceRequested', invoiceRequested);
  });

  it('rejects an unrecognized filter and keeps the value in export queries', () => {
    expect(listOrdersQuerySchema.safeParse({ invoiceRequested: 'maybe' }).success).toBe(false);
    expect(exportOrdersQuerySchema.parse({ format: 'csv', invoiceRequested: 'unknown' })).toEqual({ format: 'csv', invoiceRequested: 'unknown' });
  });

  it.each([
    { input: {}, value: null, conflict: false },
    { input: { invoiceRequested: true }, value: true, conflict: false },
    { input: { invoiceRequested: false }, value: false, conflict: false },
    { input: { billing }, value: true, conflict: false },
    { input: { invoiceRequested: true, billing }, value: true, conflict: false },
    { input: { invoiceRequested: false, billing }, value: false, conflict: true },
    { input: { billing: null }, value: null, conflict: false },
  ])('resolves $input to $value (conflict: $conflict)', ({ input, value, conflict }) => {
    expect(invoiceRequestedFromCheckout(input)).toBe(value);
    expect(hasInvoiceRequestConflict(input)).toBe(conflict);
  });

  it('accepts an invoice choice on the current strict cart checkout', () => {
    expect(checkoutCartInputSchema.parse(cart)).toHaveProperty('invoiceRequested', true);
  });
});
