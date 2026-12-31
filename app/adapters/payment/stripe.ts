import { attributionFromMetadata, attributionMetadata, CANCELLATION_PROVIDER_OPTIONS } from '#core/domain/index.js';
import { cancellationFailure, cancellationObservation } from './stripe-cancellation.js';
import { checkoutProductIdsMetadata } from './metadata.js';
import Stripe from 'stripe';
import { randomInt } from 'node:crypto';

import {
  adoptionRefusal,
  appError,
  internal,
  checkoutShippingFromStripe,
  checkoutBillingFromStripe,
  err,
  ok,
  orderLineQuantity,
  refundCoverage,
  SUPPORTED_SHIPPING_COUNTRIES,
  redactProviderCredentials,
  refundFailure,
  stripeCancelErrorSchema,
  stripeRequestErrorSchema,
  stripeTermsUrlMissing,
  stripePermissionMissing,
  stripeRefundFailure,
  stripeRefundObjectSchema,
  REFUND_REQUEST_MAX_NETWORK_RETRIES,
  REFUND_REQUEST_TIMEOUT_MS,
  REFUND_REQUEST_WORST_CASE_MS,
  stripeAdoptionObjectSchema,
  stripeSubscriptionListEntrySchema,
  stripeSubscriptionSnapshotSchema,
  stripeChargeObjectSchema,
  stripeChargeRefundListSchema,
  type PaymentRefundCoverage,
  stripeDisputeObjectSchema,
  stripeInvoiceObjectSchema,
  stripeWebhookEndpointProofSchema,
  stripeWebhookOwnershipSchema,
  organizationStripeMetadataTenantIds,
  stripeSubscriptionObjectSchema,
  validation,
  stripeKeyModeConflicts,
  stripeModeFromKey,
  stripePublishableKeyMode,
  checkoutSessionInputSchema,
  type AppError,
  type CheckoutBranding,
  type ProviderRefund,
  type Result,
  type StripePermissionCheck,
} from '#core/domain/index.js';
import {
  STRIPE_WEBHOOK_EVENT_TYPES,
  validateStripeWebhookTenant,
  type PaymentProvider,
  type PaymentWebhookEvent,
  type TenantSecretResolver,
  type WorkspaceTenantSecretResolver,
} from '#core/server/index.js';

/**
 * Turns any thrown Stripe SDK error into a readable, non-leaky diagnostic (Z-3):
 * the owner sees "Stripe rejected the request: <reason>", never a raw stack.
 */
const asDiagnostic = (prefix: string, cause: unknown): AppError =>
  validation(`${prefix}: ${redactProviderCredentials(cause instanceof Error ? cause.message : String(cause))}`);

const alreadySettledCancelSchema = stripeCancelErrorSchema;

export const stripeCancelAlreadySettled = (cause: unknown): boolean => {
  const parsed = alreadySettledCancelSchema.safeParse(cause);
  if (!parsed.success) return false;
  return (
    parsed.data.code === 'resource_missing' ||
    parsed.data.statusCode === 404 ||
    /already canceled|canceled subscription/i.test(parsed.data.message ?? '')
  );
};

const stripeRefusedTermsWithoutUrl = (cause: unknown): boolean => {
  const parsed = stripeRequestErrorSchema.safeParse(cause);
  if (!parsed.success || parsed.data.rawType !== 'invalid_request_error') return false;
  const { message, param } = parsed.data;
  return /terms of service/i.test(message) &&
    (param === 'consent_collection[terms_of_service]' || /dashboard|public (business )?details|settings\/public/i.test(message));
};

const localeFor = (language: string | undefined): Stripe.Checkout.SessionCreateParams.Locale | undefined =>
  language === 'pl' ? 'pl' : language === 'en' ? 'en' : undefined;

export interface StripePaymentProviderConfig {
  resolver: TenantSecretResolver;
  workspaceResolver: WorkspaceTenantSecretResolver;
  clientFactory?: (restrictedKey: string) => Stripe;
}

export const STRIPE_WEBHOOK_EVENTS = STRIPE_WEBHOOK_EVENT_TYPES satisfies readonly Stripe.WebhookEndpointCreateParams.EnabledEvent[];

export const STRIPE_WEBHOOK_API_VERSION: Stripe.LatestApiVersion = '2025-09-30.clover';

const workspaceWebhookProofUnavailable = () => err(validation('Stripe rejected workspace webhook proof'));

type CreateCheckoutSessionRequest = Parameters<PaymentProvider['createCheckoutSession']>[0];
type EnsureCouponRequest = Parameters<NonNullable<PaymentProvider['ensureCouponPromotion']>>[0];

const STRIPE_SHIPPING_COUNTRIES = SUPPORTED_SHIPPING_COUNTRIES satisfies readonly Stripe.Checkout.SessionCreateParams.ShippingAddressCollection.AllowedCountry[];

const stripeShippingCountry = (country: string): Stripe.Checkout.SessionCreateParams.ShippingAddressCollection.AllowedCountry => {
  const allowed = STRIPE_SHIPPING_COUNTRIES.find((candidate) => candidate === country);
  if (allowed === undefined) throw new Error(`Unsupported Stripe shipping country: ${country}`);
  return allowed;
};

const checkoutShippingParams = (
  shipping: CreateCheckoutSessionRequest['shipping'],
): Stripe.Checkout.SessionCreateParams => {
  if (shipping === undefined) return {};
  const estimate = shipping.option.deliveryEstimateDays;
  return {
    shipping_address_collection: {
      allowed_countries: shipping.allowedCountries.map(stripeShippingCountry),
    },
    phone_number_collection: { enabled: shipping.phone },
    shipping_options: [{
      shipping_rate_data: {
        type: 'fixed_amount',
        fixed_amount: { amount: shipping.option.amountCents, currency: shipping.option.currency.toLowerCase() },
        display_name: shipping.option.label,
        tax_behavior: 'inclusive',
        ...(estimate === undefined ? {} : {
          delivery_estimate: {
            minimum: { unit: 'business_day', value: estimate.min },
            maximum: { unit: 'business_day', value: estimate.max },
          },
        }),
      },
    }],
  };
};

const checkoutBrandingParams = (branding: CheckoutBranding | undefined): Stripe.Checkout.SessionCreateParams => {
  if (branding === undefined || Object.keys(branding).length === 0) return {};
  return {
    branding_settings: {
      ...(branding.displayName === undefined ? {} : { display_name: branding.displayName }),
      ...(branding.logoUrl === undefined ? {} : { logo: { type: 'url', url: branding.logoUrl } }),
      ...(branding.iconUrl === undefined ? {} : { icon: { type: 'url', url: branding.iconUrl } }),
      ...(branding.backgroundColor === undefined ? {} : { background_color: branding.backgroundColor }),
      ...(branding.buttonColor === undefined ? {} : { button_color: branding.buttonColor }),
      ...(branding.fontFamily === undefined ? {} : { font_family: branding.fontFamily }),
      ...(branding.borderStyle === undefined ? {} : { border_style: branding.borderStyle }),
    },
  };
};

export const stripeCouponParams = (
  input: EnsureCouponRequest,
): Stripe.CouponCreateParams => ({
  duration: input.recurringDuration === 'forever' ? 'forever' : 'once',
  name: input.code.slice(0, 40),
  metadata: { tenantId: input.tenantId, couponId: input.couponId },
  ...(input.kind === 'percent'
    ? { percent_off: input.value }
    : { amount_off: input.value, currency: input.currency.toLowerCase() }),
});

const legalUrlMetadata = (key: string, value: string): Record<string, string> => {
  if (value.length <= 500) return { [key]: value };
  const chunks: Record<string, string> = {};
  for (let offset = 0; offset < value.length; offset += 500) chunks[`${key}_${offset / 500}`] = value.slice(offset, offset + 500);
  return chunks;
};

const legalUrlFromMetadata = (metadata: Record<string, string>, key: string): string | null => {
  if (metadata[key] !== undefined) return metadata[key];
  const chunks: string[] = [];
  for (let index = 0; metadata[`${key}_${index}`] !== undefined; index += 1) chunks.push(metadata[`${key}_${index}`] ?? '');
  return chunks.length === 0 ? null : chunks.join('');
};

const stripePromotionCode = (code: string): string => {
  const mapped = code.replace(/[^A-Za-z0-9-]/g, '');
  return /[A-Za-z0-9]/.test(mapped) ? mapped : '';
};

const stripePromotionCodeTaken = (cause: unknown): boolean => {
  const parsed = stripeCancelErrorSchema.safeParse(cause);
  return parsed.success &&
    (parsed.data.code === 'resource_already_exists' || /already exists/i.test(parsed.data.message ?? ''));
};

const orderLineUnitGrossCents = (line: { grossCents: number; quantity?: number | undefined }): number => {
  const quantity = orderLineQuantity(line);
  if (line.grossCents % quantity !== 0) throw new Error('Checkout line total is not a whole unit price times its quantity');
  return line.grossCents / quantity;
};

export const stripeCheckoutSessionParams = (
  input: CreateCheckoutSessionRequest,
  perUnitCouponId?: string,
): Stripe.Checkout.SessionCreateParams => {
  if (input.inline === true && (input.shipping !== undefined || input.stripeTerms !== undefined || input.directCheckout !== undefined ||
    !checkoutSessionInputSchema.shape.email.unwrap().safeParse(input.customerEmail).success ||
    !input.successUrl.includes('session_id={CHECKOUT_SESSION_ID}'))) {
    throw new Error('Unsupported inline checkout parameters');
  }
  const attribution = attributionMetadata(input.attribution);
  const locale = localeFor(input.language);
  const productList = input.lines === undefined ? undefined : JSON.stringify(input.lines.map((line) => line.productId));
  const productMetadata: Record<string, string> = {};
  if (productList !== undefined) {
    if (productList.length <= 500) productMetadata['productIds'] = productList;
    else for (let offset = 0; offset < productList.length; offset += 500) productMetadata[`productIds_${offset / 500}`] = productList.slice(offset, offset + 500);
  }
  const terms = input.directCheckout ?? input.stripeTerms;
  const metadata = {
    ...attribution,
    ...(input.directCheckout === undefined ? {} : { directCheckout: 'true' }),
    ...(input.directCheckout !== undefined || input.stripeTerms === undefined ? {} : { stripeTerms: 'true' }),
    ...(terms === undefined ? {} : {
      ...legalUrlMetadata('termsUrl', terms.termsUrl),
      ...legalUrlMetadata('privacyUrl', terms.privacyUrl),
    }),
    ...(input.salesLinkId === undefined ? {} : { salesLinkId: input.salesLinkId }),
    ...(input.checkoutSnapshotId === undefined ? {} : { checkoutSnapshotId: input.checkoutSnapshotId }),
    ...(input.purchaseSmokeReference === undefined ? {} : { purchaseSmokeReference: input.purchaseSmokeReference }),
    ...productMetadata,
    tenantId: input.tenantId,
    productId: input.productId,
    priceId: input.priceId ?? '',
    memberEmail: input.customerEmail ?? '',
    language: input.language ?? '',
    ...(input.checkoutConsentCaptureId === undefined
      ? {}
      : { checkoutConsentCaptureId: input.checkoutConsentCaptureId }),
    ...(input.couponCheckoutSessionId === undefined
      ? {}
      : { couponCheckoutSessionId: input.couponCheckoutSessionId }),
    ...(input.inlineAttempt === undefined ? {} : {
      inlineAttemptId: input.inlineAttempt.id,
      inlineAttemptGeneration: String(input.inlineAttempt.generation),
    }),
  };
  if (Object.keys(metadata).length > 50 || Object.values(metadata).some((value) => value.length > 500)) {
    throw new Error('Checkout metadata exceeds Stripe limits');
  }
  return {
    ...(input.inline === true ? {} : checkoutBrandingParams(input.checkoutBranding)),
    ...checkoutShippingParams(input.shipping),
    mode: input.recurringInterval === undefined ? 'payment' : 'subscription',
    ...(input.recurringInterval === undefined ? {
      payment_intent_data: { metadata: { tenantId: input.tenantId, ...attribution } },
    } : {
      subscription_data: { billing_mode: { type: 'classic' as const }, metadata: { tenantId: input.tenantId } },
    }),
    ...(terms === undefined ? {} : {
      consent_collection: { terms_of_service: 'required' as const },
      custom_text: {
        terms_of_service_acceptance: { message: terms.termsAcceptanceMessage },
        ...((input.promotionCodeId === undefined && perUnitCouponId === undefined) || input.directCheckout?.disclosureMessage === undefined
          ? {} : { submit: { message: input.directCheckout.disclosureMessage } }),
      },
    }),
    ...(input.directCheckout === undefined ? {} : {
      tax_id_collection: { enabled: true },
      billing_address_collection: 'required' as const,
      ...(input.promotionCodeId === undefined && perUnitCouponId === undefined ? { allow_promotion_codes: false } : {}),
    }),
    ...(input.inline === true
      ? { ui_mode: 'custom' as const, return_url: input.successUrl }
      : { success_url: input.successUrl, cancel_url: input.cancelUrl }),
    ...(input.expiresAt === undefined ? {} : { expires_at: Math.floor(Date.parse(input.expiresAt) / 1000) }),
    ...(input.customerEmail === undefined ? {} : { customer_email: input.customerEmail }),
    ...(locale === undefined ? {} : { locale }),
    line_items: (input.lines ?? [{ productId: input.productId, name: input.productName, grossCents: input.priceCents }]).map((line) => ({
      quantity: orderLineQuantity(line),
      price_data: {
        currency: input.currency.toLowerCase(),
        unit_amount: orderLineUnitGrossCents(line),
        product_data: { name: line.name },
        ...(input.recurringInterval === undefined ? {} : { recurring: { interval: input.recurringInterval } }),
      },
    })),
    metadata,
    ...(perUnitCouponId !== undefined ? { discounts: [{ coupon: perUnitCouponId }] }
      : input.promotionCodeId === undefined ? {}
        : { discounts: [{ promotion_code: input.promotionCodeId }] }),
  };
};

const epochToIso = (seconds: number | null | undefined): string | null =>
  seconds == null ? null : new Date(seconds * 1000).toISOString();

const metadataTenantId = (metadata: Record<string, string> | null | undefined): string | null => {
  const tenantId = metadata?.['tenantId'];
  return tenantId === undefined || tenantId.length === 0 ? null : tenantId;
};

const idOrNull = (value: unknown): string | null => {
  if (typeof value === 'string') return value;
  if (value !== null && typeof value === 'object' && 'id' in value && typeof value.id === 'string') {
    return value.id;
  }
  return null;
};

const toCheckoutSessionEvent = (
  eventId: string,
  type: string,
  session: Stripe.Checkout.Session,
): PaymentWebhookEvent => ({
  id: eventId,
  type,
  objectId: session.id,
  checkoutSession: {
    email: session.customer_details?.email ?? session.customer_email ?? null,
    customerName: session.customer_details?.name ?? null,
    customerCountry: session.customer_details?.address?.country ?? null,
    billing: checkoutBillingFromStripe(session.customer_details),
    termsAccepted: session.consent?.terms_of_service === 'accepted',
    paymentStatus: session.payment_status,
    subscriptionId: idOrNull(session.subscription),
    paymentIntentId: idOrNull(session.payment_intent),
    invoiceId: idOrNull(session.invoice),
    amountTotalCents: session.amount_total,
    discountTotalCents: session.total_details?.amount_discount ?? null,
    ...checkoutShippingFromStripe(session),
    metadata: {
      attribution: attributionFromMetadata(session.metadata),
      tenantId: session.metadata?.tenantId ?? null,
      ...(session.metadata == null || (session.metadata.directCheckout !== 'true' && session.metadata.stripeTerms !== 'true') ? {} : {
        ...(session.metadata.directCheckout === 'true' ? { directCheckout: true } : { stripeTerms: true }),
        termsUrl: legalUrlFromMetadata(session.metadata, 'termsUrl'),
        privacyUrl: legalUrlFromMetadata(session.metadata, 'privacyUrl'),
      }),
      productId: session.metadata?.productId ?? null,
      priceId: session.metadata?.priceId || null,
      memberEmail: session.metadata?.memberEmail || null,
      language: session.metadata?.language || null,
      checkoutConsentCaptureId: session.metadata?.checkoutConsentCaptureId || null,
      couponCheckoutSessionId: session.metadata?.couponCheckoutSessionId || null,
      ...(session.metadata?.checkoutSnapshotId ? { checkoutSnapshotId: session.metadata.checkoutSnapshotId } : {}),
      ...(session.metadata?.salesLinkId ? { salesLinkId: session.metadata.salesLinkId } : {}),
      ...checkoutProductIdsMetadata(session.metadata),
    },
  },
});

type StripeInvoice = ReturnType<typeof stripeInvoiceObjectSchema.parse>;
const INVOICE_ENRICHMENT_FAILED = 'Stripe invoice enrichment failed';
type InvoiceEnrichmentInput = Parameters<NonNullable<PaymentProvider['enrichWebhookInvoice']>>[1];

const checkoutNeedsInvoicePayment = (session: PaymentWebhookEvent['checkoutSession']): boolean =>
  session !== null && session.subscriptionId !== null && session.invoiceId != null && session.paymentIntentId == null &&
  session.paymentStatus === 'paid';

const mostRecentInvoicePayment = (payments: StripeInvoice['payments']) =>
  payments?.data.toSorted((left, right) => Number(right.status === 'paid') - Number(left.status === 'paid')
    || (right.created ?? 0) - (left.created ?? 0))[0]?.payment;

type StripeInvoiceLine = NonNullable<StripeInvoice['lines']>['data'][number];
type InvoiceSubscriptionPeriod = Pick<NonNullable<PaymentWebhookEvent['invoice']>, 'periodEnd' | 'renewsSubscription'>;

const isSubscriptionLine = (line: StripeInvoiceLine): boolean => line.parent != null
  ? line.parent.type === 'subscription_item_details' && line.parent.subscription_item_details?.proration === false
  : line.type === 'subscription' && line.proration !== true;

const isUnclassifiedLine = (line: StripeInvoiceLine): boolean => line.parent == null && line.type === undefined && line.proration !== true;

const invoiceSubscriptionLines = (invoice: StripeInvoice) => (invoice.lines?.data ?? []).filter(isSubscriptionLine);

const invoiceLinesDecideRenewal = (invoice: StripeInvoice): boolean => invoice.lines?.has_more === false
  && !invoice.lines.data.some(isUnclassifiedLine);

const linesPeriodEnd = (lines: StripeInvoiceLine[], invoice: StripeInvoice): InvoiceSubscriptionPeriod => ({
  periodEnd: epochToIso(lines.map((line) => line.period?.end).filter((value): value is number => value !== undefined)
    .toSorted((left, right) => right - left)[0] ?? invoice.period_end),
});

const invoiceSubscriptionPeriod = (invoice: StripeInvoice): InvoiceSubscriptionPeriod => {
  const candidates = invoiceSubscriptionLines(invoice);
  if (candidates.length === 0) return invoiceLinesDecideRenewal(invoice) ? { periodEnd: null, renewsSubscription: false } : { periodEnd: null };
  return linesPeriodEnd(candidates, invoice);
};

const fetchedInvoiceSubscriptionPeriod = (invoice: StripeInvoice): Result<InvoiceSubscriptionPeriod, AppError> => {
  const lines = invoice.lines?.data ?? [];
  const subscriptionLines = lines.filter(isSubscriptionLine);
  if (subscriptionLines.length > 0) return ok(linesPeriodEnd(subscriptionLines, invoice));
  if (lines.some(isUnclassifiedLine)) return err(internal(INVOICE_ENRICHMENT_FAILED));
  return ok({ periodEnd: null, renewsSubscription: false });
};

const invoiceNeedsLineLookup = (invoice: StripeInvoice): boolean => !invoiceLinesDecideRenewal(invoice) && invoiceSubscriptionLines(invoice).length === 0;

const toInvoiceEvent = (eventId: string, type: string, object: unknown): PaymentWebhookEvent | null => {
  const invoice = stripeInvoiceObjectSchema.safeParse(object);
  if (!invoice.success) return null;
  const subscriptionId =
    idOrNull(invoice.data.subscription) ??
    idOrNull(invoice.data.parent?.subscription_details?.subscription);
  const amount = type === 'invoice.paid' ? invoice.data.amount_paid : invoice.data.amount_due;
  const payment = mostRecentInvoicePayment(invoice.data.payments);
  return {
    id: eventId,
    type,
    objectId: invoice.data.id,
    checkoutSession: null,
    invoice: {
      subscriptionId,
      chargeId: idOrNull(payment?.charge) ?? idOrNull(invoice.data.charge),
      paymentIntentId: idOrNull(payment?.payment_intent) ?? idOrNull(invoice.data.payment_intent),
      amountCents: amount ?? null,
      currency: invoice.data.currency?.toUpperCase() ?? null,
      ...invoiceSubscriptionPeriod(invoice.data),
    },
  };
};

type StripeCharge = ReturnType<typeof stripeChargeObjectSchema.parse>;

const legacyRefundSnapshotDoesNotConflict = (snapshot: unknown, refunds: ReadonlyMap<string, number>, amountCents: number): boolean => {
  const parsed = stripeChargeRefundListSchema.safeParse(snapshot);
  if (!parsed.success) return true;
  const entries = parsed.data.data;
  if (new Set(entries.map(({ id }) => id)).size !== entries.length ||
    entries.reduce((sum, { amount }) => sum + amount, 0) !== amountCents) return true;
  return entries.length === refunds.size && entries.every(({ id, amount }) => refunds.get(id) === amount);
};

const hasSuccessfulChargeRefunds = (charge: StripeCharge, refunds: readonly ProviderRefund[], amountCents: number): boolean => {
  const amounts = new Map<string, number>();
  let total = 0;
  for (const refund of refunds) {
    if (refund.status !== 'succeeded' || !Number.isSafeInteger(refund.amountCents) || refund.amountCents <= 0 || amounts.has(refund.refundId)) return false;
    amounts.set(refund.refundId, refund.amountCents);
    total += refund.amountCents;
  }
  return total === amountCents && legacyRefundSnapshotDoesNotConflict(charge.refunds, amounts, amountCents);
};

const toDisputeEvent = (eventId: string, object: unknown): PaymentWebhookEvent | null => {
  const dispute = stripeDisputeObjectSchema.safeParse(object);
  if (!dispute.success) return null;
  return {
    id: eventId,
    type: 'charge.dispute.created',
    objectId: dispute.data.id,
    checkoutSession: null,
    adjustment: {
      chargeId: idOrNull(dispute.data.charge),
      paymentIntentId: idOrNull(dispute.data.payment_intent),
      invoiceId: null,
    },
  };
};

const toSubscriptionEvent = (
  eventId: string,
  type: string,
  object: unknown,
  createdAt: string | null,
): PaymentWebhookEvent | null => {
  const subscription = stripeSubscriptionObjectSchema.safeParse(object);
  if (!subscription.success) return null;
  const periodEnd =
    subscription.data.current_period_end ?? subscription.data.items?.data[0]?.current_period_end;
  return {
    id: eventId,
    type,
    objectId: subscription.data.id,
    createdAt,
    checkoutSession: null,
    subscription: {
      id: subscription.data.id,
      status: subscription.data.status ?? null,
      cancelAtPeriodEnd: subscription.data.cancel_at_period_end ?? false,
      currentPeriodEnd: epochToIso(periodEnd),
      endedAt: epochToIso(subscription.data.ended_at),
    },
  };
};

const webhookSlotOf = (webhookUrl: string): string | null => {
  try {
    return new URL(webhookUrl).searchParams.get('mode');
  } catch {
    return null;
  }
};

const REFUND_LIST_LIMIT = 100;
const REFUND_LIST_MAX_PAGES = 10;
const ORGANIZATION_ENDPOINT_LIST_LIMIT = 100;
const ORGANIZATION_ENDPOINT_LIST_MAX_PAGES = 100;
const REFUND_LIST_INCOMPLETE = 'refund_list_incomplete';
const REFUND_LIST_REQUEST_FAILED = 'Stripe could not list the refunds';
const REFUND_REQUEST_OPTIONS = { timeout: REFUND_REQUEST_TIMEOUT_MS, maxNetworkRetries: REFUND_REQUEST_MAX_NETWORK_RETRIES } as const;
const SAFE_REFUND_LOOKUP_CODES: ReadonlySet<string> = new Set([
  'api_key_expired', 'lock_timeout', 'permission_denied', 'rate_limit', 'resource_missing',
]);

type RefundLookupDiagnostic = { errorClass: string; errorCode: string; message: string };

const logSafeId = (value: string): string => /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : 'invalid';

const refundLookupDiagnostic = (cause: unknown, fallbackCode: AppError['code'], message: string): RefundLookupDiagnostic => {
  if (!(cause instanceof Stripe.errors.StripeError)) return { errorClass: 'Error', errorCode: fallbackCode, message };
  const { code, statusCode } = cause;
  const errorCode = typeof code === 'string' && SAFE_REFUND_LOOKUP_CODES.has(code) ? code
    : typeof statusCode === 'number' && Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599
      ? `http_${String(statusCode)}` : fallbackCode;
  return { errorClass: cause.type, errorCode, message };
};

const providerRefund = (raw: unknown, redact: (message: string) => string = redactProviderCredentials): Result<ProviderRefund, AppError> => {
  const parsed = stripeRefundObjectSchema.safeParse(raw);
  if (!parsed.success) return err(refundFailure('transient', 'Stripe returned a refund in an unexpected shape', null, true));
  return ok({
    refundId: parsed.data.id,
    paymentIntentId: idOrNull(parsed.data.payment_intent),
    amountCents: parsed.data.amount,
    status: parsed.data.status,
    failureReason: parsed.data.failure_reason == null ? null : redact(parsed.data.failure_reason),
    orderId: parsed.data.metadata?.['orderId'] ?? null,
    reason: parsed.data.metadata?.['reason'] ?? null,
    ...(parsed.data.metadata?.['refundJobId'] === undefined ? {} : { refundJobId: parsed.data.metadata['refundJobId'] }),
  });
};

const withoutCredential = (cause: unknown, credential: string): string => {
  const message = cause instanceof Error ? cause.message : String(cause);
  return credential.length === 0 ? message : message.replaceAll(credential, '[credential]');
};

const PROBE_ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

// Several times every published minimum charge, including after conversion to the account's settlement currency.
const PROBE_CHECKOUT_PRICE = { currency: 'pln', unitAmount: 1000 } as const;

const REFUND_PROBE_CHECK = { resource: 'Charges and Refunds', permission: 'write' } as const;

const refundProbePermissionMissing = (failure: { code?: string | undefined; message?: string | undefined }): boolean =>
  failure.code === 'more_permissions_required' || stripePermissionMissing({ code: failure.code, message: failure.message });

const webhookEndpointMissing = (cause: unknown): boolean =>
  cause instanceof Stripe.errors.StripeInvalidRequestError && cause.statusCode === 404 && cause.code === 'resource_missing';

const probeRefundPermission = async (client: Stripe, metadata: Record<string, string>, redact: (cause: unknown) => string): Promise<StripePermissionCheck> => {
  const suffix = Array.from({ length: 24 }, () => PROBE_ID_ALPHABET[randomInt(PROBE_ID_ALPHABET.length)]).join('');
  try {
    await client.refunds.update(`re_togetherprobe${suffix}`, { metadata: { togetherProbe: '1', ...metadata } });
  } catch (cause) {
    const parsed = stripeCancelErrorSchema.safeParse(cause);
    const failure = parsed.success ? parsed.data : {};
    if (refundProbePermissionMissing(failure)) {
      return { ...REFUND_PROBE_CHECK, status: 'missing', detail: redact(failure.message ?? 'Stripe refused the refund permission') };
    }
    if (failure.statusCode === 404 && failure.code === 'resource_missing') return { ...REFUND_PROBE_CHECK, status: 'ok' };
    const detail = failure.message ?? (cause instanceof Error ? cause.message : String(cause));
    return { ...REFUND_PROBE_CHECK, status: 'error', detail: redact(detail) };
  }
  return { ...REFUND_PROBE_CHECK, status: 'error', detail: 'Stripe updated a refund that should not exist' };
};

const OPEN_INLINE_SESSION_SCAN_LIMIT = 1000;

const attemptGenerationOf = (metadata: Stripe.Metadata | null): number => {
  const generation = metadata?.['inlineAttemptGeneration'] ?? '';
  return /^[1-9]\d{0,9}$/.test(generation) ? Number(generation) : 0;
};

const expireOpenSession = async (client: Stripe, sessionId: string): Promise<{ expired: true } | { expired: false; cause: unknown }> => {
  try {
    await client.checkout.sessions.expire(sessionId);
    return { expired: true };
  } catch (cause) {
    const current = await client.checkout.sessions.retrieve(sessionId).catch(() => null);
    return current?.status === 'expired' ? { expired: true } : { expired: false, cause };
  }
};

export const createStripePaymentProvider = (config: StripePaymentProviderConfig): PaymentProvider => {
  const createClient = config.clientFactory ?? ((restrictedKey: string) => new Stripe(restrictedKey));
  const clientFor = async (
    tenantId: string,
    mode: 'live' | 'test' = 'live',
    source: TenantSecretResolver | { restrictedKey: string } = config.resolver,
  ): Promise<Result<{ client: Stripe; redact: (cause: unknown) => string }, AppError>> => {
    const key = 'restrictedKey' in source
      ? ok(source.restrictedKey)
      : await source.resolve(tenantId, mode === 'test' ? 'stripe.testRestrictedKey' : 'stripe.restrictedKey');
    if (!key.ok) return key;
    if (stripeKeyModeConflicts(key.value, mode)) return err(validation('Stripe key mode does not match the requested mode'));
    return ok({ client: createClient(key.value), redact: (cause) => redactProviderCredentials(withoutCredential(cause, key.value)) });
  };

  const webhookClientFor = (
    tenantId: string, mode: 'live' | 'test', credentialSource: Parameters<PaymentProvider['verifyWebhookEvent']>[0]['credentialSource'],
  ) => clientFor(tenantId, mode, credentialSource?.kind === 'organization' ? credentialSource : config.workspaceResolver);

  const listRefundPages = async (
    client: Stripe,
    filter: { payment_intent: string } | { charge: string },
    requestOptions: Stripe.RequestOptions,
    redact: (cause: unknown) => string,
    deadlineAt?: number,
  ): Promise<Result<ProviderRefund[], AppError> & { diagnostic?: RefundLookupDiagnostic }> => {
    const refunds: ProviderRefund[] = [];
    const cursors = new Set<string>();
    let startingAfter: string | undefined;
    for (let pageCount = 0; pageCount < REFUND_LIST_MAX_PAGES; pageCount += 1) {
      if (pageCount > 0 && deadlineAt !== undefined && Date.now() + REFUND_REQUEST_WORST_CASE_MS > deadlineAt) {
        return err(refundFailure('transient', 'The refund list of the payment could not be read in full before the run deadline', null, false, false, { token: REFUND_LIST_INCOMPLETE }));
      }
      let page: { data: unknown[]; has_more: boolean };
      try {
        page = await client.refunds.list({
          ...filter,
          limit: REFUND_LIST_LIMIT,
          ...(startingAfter === undefined ? {} : { starting_after: startingAfter }),
        }, requestOptions);
      } catch (cause) {
        const error = stripeRefundFailure(REFUND_LIST_REQUEST_FAILED, cause, redact);
        return { ...err(error), diagnostic: refundLookupDiagnostic(cause, error.code, REFUND_LIST_REQUEST_FAILED) };
      }
      if (!Array.isArray(page.data) || typeof page.has_more !== 'boolean') {
        return err(refundFailure('transient', 'Stripe returned a refund page in an unexpected shape'));
      }
      const pageStart = refunds.length;
      for (const raw of page.data) {
        const refund = providerRefund(raw, redact);
        if (!refund.ok) return refund;
        refunds.push(refund.value);
      }
      if (!page.has_more) return ok(refunds);
      startingAfter = refunds.at(-1)?.refundId;
      if (refunds.length === pageStart || startingAfter === undefined || cursors.has(startingAfter)) {
        return err(refundFailure('transient', 'The refund list did not advance to the next page', null, false, false, { token: REFUND_LIST_INCOMPLETE }));
      }
      cursors.add(startingAfter);
    }
    return err(refundFailure('transient', `The refund list of the payment is longer than ${String(REFUND_LIST_MAX_PAGES * REFUND_LIST_LIMIT)} refunds and could not be read in full`, null, false, false, { token: REFUND_LIST_INCOMPLETE }));
  };

  const confirmChargeRefund = async (
    charge: StripeCharge, event: Stripe.Event, input: Parameters<PaymentProvider['verifyWebhookEvent']>[0],
  ): Promise<PaymentRefundCoverage | 'source_refused'> => {
    const coverage = refundCoverage({ refunded: charge.refunded ?? null, amount: charge.amount ?? null, amountRefunded: charge.amount_refunded ?? null });
    const { amountCents, amountRefundedCents } = coverage;
    const { tenantId, mode, credentialSource } = input;
    if (tenantId === null || mode !== 'live' || event.livemode !== true || !coverage.full ||
      charge.id.length === 0 || amountCents === null || !Number.isSafeInteger(amountCents) || amountCents <= 0 || amountRefundedCents !== amountCents) return coverage;
    if ((event.account !== undefined && (typeof event.account !== 'string' || event.account.length === 0)) ||
      (event.context !== undefined && (typeof event.context !== 'string' || event.context.length === 0))) return coverage;
    if (input.admitProviderLookup !== undefined && !await input.admitProviderLookup()) return 'source_refused';
    const warn = ({ errorClass, errorCode, message }: RefundLookupDiagnostic): PaymentRefundCoverage => {
      console.warn(`[stripe-refund-lookup] tenant=${logSafeId(tenantId)} event=${logSafeId(event.id)} charge=${logSafeId(charge.id)} errorClass=${errorClass} errorCode=${errorCode} message=${message}`);
      return coverage;
    };
    try {
      const client = await webhookClientFor(tenantId, mode, credentialSource);
      if (!client.ok) return warn({ errorClass: 'AppError', errorCode: client.error.code, message: 'Could not resolve Stripe webhook credentials' });
      const accountOptions = event.account !== undefined ? { stripeAccount: event.account }
        : event.context !== undefined ? { stripeContext: event.context } : {};
      const refunds = await listRefundPages(client.value.client, { charge: charge.id }, { ...REFUND_REQUEST_OPTIONS, ...accountOptions }, client.value.redact);
      if (!refunds.ok) return warn(refunds.diagnostic ?? {
        errorClass: 'AppError', errorCode: refunds.error.code, message: 'Stripe returned an invalid or incomplete refund list',
      });
      return hasSuccessfulChargeRefunds(charge, refunds.value, amountCents)
        ? { ...coverage, allRefundsSucceeded: true }
        : coverage;
    } catch (cause) {
      return warn(refundLookupDiagnostic(cause, 'internal', 'Unexpected error while confirming Stripe refund coverage'));
    }
  };

  const probePermissions = async (client: Stripe, redact: (cause: unknown) => string, input: {
    metadata: Record<string, string>;
    origin: string;
    checkoutBranding?: CheckoutBranding;
  }): Promise<Result<StripePermissionCheck[], AppError>> => {
      const checks: StripePermissionCheck[] = [];
      const failure = (resource: StripePermissionCheck['resource'], permission: StripePermissionCheck['permission'], cause: unknown): StripePermissionCheck => {
        const parsed = stripeCancelErrorSchema.safeParse(cause);
        const detail = parsed.success && parsed.data.message !== undefined
          ? parsed.data.message : cause instanceof Error ? cause.message : String(cause);
        const missing = stripePermissionMissing({ ...(parsed.success ? parsed.data : {}), message: detail });
        return { resource, permission, status: missing ? 'missing' : 'error', detail: redact(detail) };
      };
      const probe = async (resource: StripePermissionCheck['resource'], permission: StripePermissionCheck['permission'], operation: () => Promise<void>): Promise<void> => {
        try {
          await operation();
          checks.push({ resource, permission, status: 'ok' });
        } catch (cause) {
          checks.push(failure(resource, permission, cause));
        }
      };
      await probe('Webhook Endpoints', 'write', async () => { await client.webhookEndpoints.list({ limit: 1 }); });
      await probe('Subscriptions', 'read', async () => { await client.subscriptions.list({ limit: 1 }); });
      await probe('Invoices', 'read', async () => { await client.invoices.list({ limit: 1 }); });
      let couponId: string | undefined;
      try {
        await probe('Coupons', 'write', async () => {
          const coupon = await client.coupons.create({
            percent_off: 1, duration: 'once', max_redemptions: 1, name: 'Together permission probe',
            metadata: { togetherProbe: '1', ...input.metadata },
          });
          couponId = coupon.id;
        });
        if (couponId === undefined) {
          checks.push({ resource: 'Promotion Codes', permission: 'write', status: 'error', reason: 'coupon-probe-failed' });
        } else {
          const coupon = couponId;
          await probe('Promotion Codes', 'write', async () => {
            const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
            const suffix = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
            const promotion = await client.promotionCodes.create({
              promotion: { type: 'coupon', coupon }, code: `TOGETHER-PROBE-${suffix}`, max_redemptions: 1, active: true,
              metadata: { togetherProbe: '1', ...input.metadata },
            });
            await client.promotionCodes.update(promotion.id, { active: false });
          });
        }
      } finally {
        if (couponId !== undefined) {
          try {
            await client.coupons.del(couponId);
          } catch (cause) {
            const index = checks.findIndex((check) => check.resource === 'Coupons');
            checks[index] = failure('Coupons', 'write', cause);
          }
        }
      }
      await probe('Checkout Sessions', 'write', async () => {
        let sessionId: string | undefined;
        try {
          const session = await client.checkout.sessions.create({
            ...checkoutBrandingParams(input.checkoutBranding),
            mode: 'payment',
            line_items: [{ price_data: { currency: PROBE_CHECKOUT_PRICE.currency, unit_amount: PROBE_CHECKOUT_PRICE.unitAmount, product_data: { name: 'Together permission probe' } }, quantity: 1 }],
            success_url: `${input.origin}/`, cancel_url: `${input.origin}/`,
            expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
            metadata: { togetherProbe: '1', ...input.metadata },
          });
          sessionId = session.id;
        } finally {
          if (sessionId !== undefined) await client.checkout.sessions.expire(sessionId);
        }
      });
      checks.push(await probeRefundPermission(client, input.metadata, redact));
      return ok(checks);
  };

  const organizationEndpointOwned = (endpoint: Stripe.WebhookEndpoint, input: {
    organizationId: string;
    mode: 'live' | 'test';
  }): boolean => endpoint.metadata.organizationId === input.organizationId &&
    endpoint.metadata.tenantId === undefined && endpoint.livemode === (input.mode === 'live');
  const organizationEndpointMatches = (endpoint: Stripe.WebhookEndpoint, input: {
    organizationId: string;
    mode: 'live' | 'test';
    webhookEndpointId: string;
  }): boolean => endpoint.id === input.webhookEndpointId && organizationEndpointOwned(endpoint, input);

  const retrieveInvoicePayments = async (invoiceId: string, input: InvoiceEnrichmentInput, loadLines = false): Promise<Result<StripeInvoice, AppError>> => {
    const message = INVOICE_ENRICHMENT_FAILED;
    try {
      const client = await clientFor(input.tenantId, input.mode, input.organizationCredential ?? config.workspaceResolver);
      if (!client.ok) return err(appError(client.error.code, message));
      const retrieved = stripeInvoiceObjectSchema.safeParse(await client.value.client.invoices.retrieve(invoiceId, { expand: ['payments'] }));
      if (!retrieved.success || retrieved.data.id !== invoiceId || retrieved.data.payments == null) return err(internal(message));
      if (!loadLines) return ok(retrieved.data);
      let lines: NonNullable<StripeInvoice['lines']>['data'] = [];
      let startingAfter: string | undefined;
      for (let pageCount = 0; pageCount < 100; pageCount += 1) {
        const page = stripeInvoiceObjectSchema.safeParse({ id: invoiceId, lines: await client.value.client.invoices.listLineItems(invoiceId, {
          limit: 100,
          ...(startingAfter === undefined ? {} : { starting_after: startingAfter }),
        }) });
        if (!page.success || page.data.lines?.has_more === undefined) return err(internal(message));
        lines = [...lines, ...page.data.lines.data];
        if (page.data.lines.has_more !== true) {
          return ok({ ...retrieved.data, lines: { data: lines, has_more: false } });
        }
        startingAfter = page.data.lines.data.at(-1)?.id;
        if (startingAfter === undefined) return err(internal(message));
      }
      return err(internal(message));
    } catch {
      return err(internal(message));
    }
  };

  const enrichCheckoutInvoicePayment = async (
    event: PaymentWebhookEvent,
    session: NonNullable<PaymentWebhookEvent['checkoutSession']>,
    input: InvoiceEnrichmentInput,
  ): Promise<Result<PaymentWebhookEvent, AppError>> => {
    if (session.invoiceId == null || event.foreignTenant === true ||
      (session.metadata.tenantId !== null && session.metadata.tenantId !== input.tenantId) ||
      event.livemode !== (input.mode === 'live')) return ok(event);
    if (input.validateCheckoutTenant !== undefined) {
      const ownership = await input.validateCheckoutTenant(event);
      if (!ownership.ok) return ownership;
      if (ownership.value === 'foreign') return ok({ ...event, foreignTenant: true });
      if (ownership.value === 'conflict') return ok(event);
    }
    const retrieved = await retrieveInvoicePayments(session.invoiceId, input);
    if (!retrieved.ok) return retrieved;
    const invoiceSubscription = idOrNull(retrieved.value.subscription) ?? idOrNull(retrieved.value.parent?.subscription_details?.subscription);
    const paid = retrieved.value.payments?.data.some((entry) => entry.status === 'paid') === true;
    if (!paid || invoiceSubscription !== session.subscriptionId) return ok(event);
    const payment = mostRecentInvoicePayment(retrieved.value.payments);
    return ok({ ...event, checkoutSession: {
      ...session,
      paymentIntentId: idOrNull(payment?.payment_intent),
      chargeId: idOrNull(payment?.charge),
    } });
  };

  return {
    probeStripePermissions: async (input) => {
      const resolved = await clientFor(input.tenantId, input.mode);
      if (!resolved.ok) return resolved;
      return probePermissions(resolved.value.client, resolved.value.redact, { ...input, metadata: { tenantId: input.tenantId } });
    },
    probeOrganizationStripePermissions: async (input) => {
      if (stripeModeFromKey(input.restrictedKey) !== input.mode) return err(validation('Stripe key mode does not match the requested mode'));
      const client = createClient(input.restrictedKey);
      const result = await probePermissions(client, (cause) => redactProviderCredentials(withoutCredential(cause, input.restrictedKey)), {
        origin: input.origin, metadata: { organizationId: input.organizationId },
      });
      if (!result.ok) return err(validation('Stripe permission probe failed'));
      const checks = result.value.map(({ resource, permission, status, reason }) => ({
        resource, permission, status, ...(reason === undefined ? {} : { reason }),
      }));
      return ok(checks);
    },
    configureOrganizationWebhook: async (input) => {
      if (stripeModeFromKey(input.restrictedKey) !== input.mode) return err(validation('Stripe key mode does not match the requested mode'));
      try {
        const webhookEndpoints = createClient(input.restrictedKey).webhookEndpoints;
        const endpoint = await webhookEndpoints.create({
          api_version: STRIPE_WEBHOOK_API_VERSION,
          url: input.webhookUrl,
          enabled_events: [...STRIPE_WEBHOOK_EVENTS],
          description: 'Together organization payment fulfillment',
          metadata: { organizationId: input.organizationId },
        });
        if (endpoint.secret === undefined || endpoint.secret === '') {
          if (organizationEndpointMatches(endpoint, { ...input, webhookEndpointId: endpoint.id })) await webhookEndpoints.del(endpoint.id);
          return err(validation('Stripe did not return a webhook signing secret'));
        }
        return ok({ webhookEndpointId: endpoint.id, webhookSecret: endpoint.secret, apiVersion: STRIPE_WEBHOOK_API_VERSION });
      } catch {
        return err(validation('Stripe rejected organization webhook registration'));
      }
    },
    checkOrganizationWebhookEndpoint: async (input) => {
      if (stripeModeFromKey(input.restrictedKey) !== input.mode) return err(validation('Stripe key mode does not match the requested mode'));
      try {
        const endpoint = await createClient(input.restrictedKey).webhookEndpoints.retrieve(input.webhookEndpointId);
        if (input.webhookUrl === undefined) return ok({ accessible: organizationEndpointMatches(endpoint, input) });
        const parsed = stripeWebhookEndpointProofSchema.safeParse(endpoint);
        if (!parsed.success) return err(validation('Stripe rejected organization webhook proof'));
        return ok({ accessible: organizationEndpointMatches(endpoint, input)
          && parsed.data.status === 'enabled' && parsed.data.url === input.webhookUrl
          && STRIPE_WEBHOOK_EVENTS.every((type) => parsed.data.enabled_events.includes(type)) });
      } catch (cause) {
        return webhookEndpointMissing(cause)
          ? ok({ accessible: false })
          : err(validation('Stripe rejected organization webhook proof'));
      }
    },
    checkWorkspaceWebhookEndpoint: async (input) => {
      if (stripeModeFromKey(input.restrictedKey) !== input.mode) return err(validation('Stripe key mode does not match the requested mode'));
      try {
        const parsed = stripeWebhookEndpointProofSchema.safeParse(
          await createClient(input.restrictedKey).webhookEndpoints.retrieve(input.webhookEndpointId),
        );
        if (!parsed.success) return workspaceWebhookProofUnavailable();
        const endpoint = parsed.data;
        return ok({ accessible: endpoint.id === input.webhookEndpointId && endpoint.metadata['tenantId'] === input.tenantId
          && endpoint.metadata['organizationId'] === undefined && endpoint.livemode === (input.mode === 'live')
          && endpoint.status === 'enabled' && endpoint.url === input.webhookUrl
          && STRIPE_WEBHOOK_EVENTS.every((type) => endpoint.enabled_events.includes(type)) });
      } catch (cause) {
        return webhookEndpointMissing(cause)
          ? ok({ accessible: false })
          : workspaceWebhookProofUnavailable();
      }
    },
    deleteOrganizationWebhookEndpoint: async (input) => {
      if (stripeModeFromKey(input.restrictedKey) !== input.mode) return err(validation('Stripe key mode does not match the requested mode'));
      const webhookEndpoints = createClient(input.restrictedKey).webhookEndpoints;
      let endpoint: Stripe.WebhookEndpoint;
      try {
        endpoint = await webhookEndpoints.retrieve(input.webhookEndpointId);
      } catch (cause) {
        return webhookEndpointMissing(cause)
          ? ok({ deleted: true, absent: true })
          : err(validation('Stripe rejected organization webhook cleanup'));
      }
      if (!organizationEndpointMatches(endpoint, input)) return ok({ deleted: false });
      try {
        await webhookEndpoints.del(input.webhookEndpointId);
        return ok({ deleted: true });
      } catch (cause) {
        return webhookEndpointMissing(cause) ? ok({ deleted: true }) : err(validation('Stripe rejected organization webhook cleanup'));
      }
    },
    listOrganizationWebhookEndpoints: async (input) => {
      if (stripeModeFromKey(input.restrictedKey) !== input.mode) return err(validation('Stripe key mode does not match the requested mode'));
      try {
        const webhookEndpoints = createClient(input.restrictedKey).webhookEndpoints;
        const owned: Array<{ webhookEndpointId: string; createdAt: string }> = [];
        let startingAfter: string | undefined;
        for (let pageCount = 0; pageCount < ORGANIZATION_ENDPOINT_LIST_MAX_PAGES; pageCount += 1) {
          const page = await webhookEndpoints.list({
            limit: ORGANIZATION_ENDPOINT_LIST_LIMIT,
            ...(startingAfter === undefined ? {} : { starting_after: startingAfter }),
          });
          for (const endpoint of page.data) {
            if (organizationEndpointOwned(endpoint, input)) {
              owned.push({ webhookEndpointId: endpoint.id, createdAt: new Date(endpoint.created * 1000).toISOString() });
            }
          }
          if (!page.has_more) return ok(owned);
          startingAfter = page.data.at(-1)?.id;
          if (startingAfter === undefined) break;
        }
        return err(validation('Stripe organization webhook listing is incomplete'));
      } catch {
        return err(validation('Stripe rejected organization webhook listing'));
      }
    },
    retrieveStripeSubscription: async (tenantId, subscriptionId) => {
      const client = await clientFor(tenantId, 'live', config.workspaceResolver);
      if (!client.ok) return client;
      let raw: unknown;
      try {
        raw = await client.value.client.subscriptions.retrieve(subscriptionId, { expand: ['customer'] });
      } catch (cause) {
        const failure = stripeCancelErrorSchema.safeParse(cause);
        if (failure.success && failure.data.code === 'resource_missing') {
          return err(adoptionRefusal('validation', 'not-found', 'Stripe subscription was not found in this account'));
        }
        return err(asDiagnostic('Stripe rejected the subscription lookup', client.value.redact(cause)));
      }
      const parsed = stripeAdoptionObjectSchema.safeParse(raw);
      if (!parsed.success) return err(adoptionRefusal('validation', 'unsupported', 'Stripe subscription requires one fixed recurring price and an accessible customer'));
      const item = parsed.data.items.data[0];
      const periodEnd = parsed.data.current_period_end ?? item?.current_period_end;
      if (item === undefined || periodEnd === undefined || parsed.data.customer.deleted === true) {
        return err(adoptionRefusal('validation', 'unsupported', 'Stripe subscription has no current period or customer'));
      }
      return ok(stripeSubscriptionSnapshotSchema.parse({
        id: parsed.data.id, status: parsed.data.status,
        currentPeriodEnd: epochToIso(periodEnd), cancelAtPeriodEnd: parsed.data.cancel_at_period_end,
        customerId: parsed.data.customer.id,
        customerEmail: parsed.data.customer.email ?? null,
        metadataTenantId: metadataTenantId(parsed.data.metadata),
        price: { id: item.price.id, amountCents: item.price.unit_amount,
          currency: item.price.currency.toUpperCase(), interval: item.price.recurring.interval,
          intervalCount: item.price.recurring.interval_count },
      }));
    },
    listStripeSubscriptions: async (tenantId, input) => {
      const client = await clientFor(tenantId, 'live', config.workspaceResolver);
      if (!client.ok) return client;
      try {
        const page = await client.value.client.subscriptions.list({
          status: input.status ?? 'all', limit: 100,
          ...(input.startingAfter === undefined ? {} : { starting_after: input.startingAfter }),
        });
        return ok({ subscriptions: page.data.map((subscription) => stripeSubscriptionListEntrySchema.parse({
          id: subscription.id, status: subscription.status,
          providerPriceId: subscription.items.data[0]?.price.id ?? null,
          customerId: typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id,
          metadataTenantId: metadataTenantId(subscription.metadata),
        })), nextCursor: page.has_more ? page.data.at(-1)?.id ?? null : null });
      } catch (cause) {
        return err(asDiagnostic('Stripe rejected the subscription listing', client.value.redact(cause)));
      }
    },
    verifyStripeKeyPair: async ({ restrictedKey, publishableKey, mode }) => {
      const mismatch = validation('Cannot verify the Stripe key pair. Check the account, mode and SetupIntent permissions.');
      if (stripeModeFromKey(restrictedKey) !== mode || stripePublishableKeyMode(publishableKey) !== mode) return err(mismatch);
      try {
        const intents = createClient(restrictedKey).setupIntents;
        const probe = await intents.create({ payment_method_types: ['card'] });
        try {
          if (!probe.client_secret || probe.livemode !== (mode === 'live')) return err(mismatch);
          const read = await createClient(publishableKey).setupIntents.retrieve(probe.id, { client_secret: probe.client_secret });
          return read.id === probe.id && read.livemode === probe.livemode ? ok(true as const) : err(mismatch);
        } finally {
          await intents.cancel(probe.id);
        }
      } catch {
        return err(mismatch);
      }
    },
    configureWebhook: async (input) => {
      try {
        const webhookEndpoints = createClient(input.restrictedKey).webhookEndpoints;
        const registered = await webhookEndpoints.list({ limit: 100 });
        const slot = webhookSlotOf(input.webhookUrl);
        const stale = registered.data.filter(
          (endpoint) =>
            endpoint.metadata?.organizationId === undefined &&
            (endpoint.url === input.webhookUrl ||
              (endpoint.metadata?.tenantId === input.tenantId && webhookSlotOf(endpoint.url) === slot)),
        );
        for (const endpoint of stale) await webhookEndpoints.del(endpoint.id);
        const endpoint = await webhookEndpoints.create({
          api_version: STRIPE_WEBHOOK_API_VERSION,
          url: input.webhookUrl,
          enabled_events: [...STRIPE_WEBHOOK_EVENTS],
          description: 'Together payment fulfillment',
          metadata: { tenantId: input.tenantId },
        });
        if (endpoint.secret === undefined || endpoint.secret === '') {
          await webhookEndpoints.del(endpoint.id);
          return err(validation('Stripe did not return a webhook signing secret'));
        }
        return ok({ webhookEndpointId: endpoint.id, webhookSecret: endpoint.secret });
      } catch (cause) {
        return err(asDiagnostic('Stripe rejected webhook registration', withoutCredential(cause, input.restrictedKey)));
      }
    },
    deleteWebhookEndpoint: async (input) => {
      try {
        await createClient(input.restrictedKey).webhookEndpoints.del(input.webhookEndpointId);
        return ok({ deleted: true });
      } catch (cause) {
        return err(asDiagnostic('Stripe rejected webhook cleanup', withoutCredential(cause, input.restrictedKey)));
      }
    },
    test: async (input) => {
      const client = await clientFor(input.tenantId);
      if (!client.ok) return client;
      try {
        const session = await client.value.client.checkout.sessions.create(
          stripeCheckoutSessionParams({
            tenantId: input.tenantId,
            ...(input.checkoutBranding === undefined ? {} : { checkoutBranding: input.checkoutBranding }),
            productId: 'connection-test',
            productName: 'Stripe connection test',
            priceCents: 100,
            currency: 'USD',
            successUrl: `${input.appBaseUrl}/integrations/stripe/test/success`,
            cancelUrl: `${input.appBaseUrl}/integrations/stripe/test/cancel`,
          }),
        );
        await client.value.client.checkout.sessions.expire(session.id);
        return ok({
          code: 'payment.available',
          message: 'Stripe accepted the credentials and the test session was expired.',
        });
      } catch (cause) {
        return err(asDiagnostic('Stripe rejected the connection test', client.value.redact(cause)));
      }
    },
    ensureCouponPromotion: async (input) => {
      const client = await clientFor(input.tenantId);
      if (!client.ok) return client;
      try {
        let stripeCouponId = input.stripeCouponId;
        if (stripeCouponId === null) {
          const created = await client.value.client.coupons.create(stripeCouponParams(input));
          stripeCouponId = created.id;
        }
        let stripePromotionCodeId = input.stripePromotionCodeId;
        if (stripePromotionCodeId === null) {
          const code = stripePromotionCode(input.code);
          const params: Stripe.PromotionCodeCreateParams = {
            promotion: { type: 'coupon', coupon: stripeCouponId },
            metadata: { tenantId: input.tenantId, couponId: input.couponId },
          };
          let created: Stripe.PromotionCode;
          try {
            created = await client.value.client.promotionCodes.create(code === '' ? params : { ...params, code });
          } catch (cause) {
            if (code === '' || !stripePromotionCodeTaken(cause)) throw cause;
            created = await client.value.client.promotionCodes.create(params);
          }
          stripePromotionCodeId = created.id;
        }
        return ok({ stripeCouponId, stripePromotionCodeId });
      } catch (cause) {
        return err(asDiagnostic('Stripe rejected the coupon request', client.value.redact(cause)));
      }
    },
    createCheckoutSession: async (input, credential) => {
      const client = await clientFor(input.tenantId, input.mode, credential ?? config.resolver);
      if (!client.ok) return client;
      try {
        let discountCouponId: string | undefined;
        let sessionRequestOptions: Stripe.RequestOptions | undefined;
        if (input.perUnitCoupon !== undefined) {
          if (input.recurringInterval !== undefined || input.promotionCodeId !== undefined) {
            return err(validation('Per-unit fixed coupons require a one-time checkout without a promotion code'));
          }
          if (input.couponCheckoutSessionId === undefined) {
            return err(validation('Per-unit fixed coupons require a recorded coupon checkout'));
          }
          const coupon = await client.value.client.coupons.create({
            amount_off: input.perUnitCoupon.discountCents,
            currency: input.currency.toLowerCase(),
            duration: 'once',
            max_redemptions: 1,
            redeem_by: Math.floor(Date.parse(input.perUnitCoupon.redeemBy) / 1000),
            name: input.perUnitCoupon.code.slice(0, 40),
            metadata: { tenantId: input.tenantId, couponId: input.perUnitCoupon.couponId },
          } satisfies Stripe.CouponCreateParams, { idempotencyKey: `per-unit-coupon:${input.couponCheckoutSessionId}` });
          discountCouponId = coupon.id;
          sessionRequestOptions = { idempotencyKey: `per-unit-checkout:${input.couponCheckoutSessionId}` };
        }
        const session = await client.value.client.checkout.sessions.create(
          stripeCheckoutSessionParams(input, discountCouponId),
          input.idempotencyKey === undefined ? sessionRequestOptions : { idempotencyKey: input.idempotencyKey },
        );
        if (input.inline === true) return ok({ sessionId: session.id, ...(session.client_secret ? { clientSecret: session.client_secret } : {}) });
        return ok({ sessionId: session.id, ...(session.url ? { url: session.url } : {}) });
      } catch (cause) {
        if ((input.stripeTerms !== undefined || input.directCheckout !== undefined) && stripeRefusedTermsWithoutUrl(cause)) {
          return err(stripeTermsUrlMissing());
        }
        return err(asDiagnostic('Stripe rejected the checkout request', client.value.redact(cause)));
      }
    },
    expireCheckoutSession: async (input, credential) => {
      const client = await clientFor(input.tenantId, input.mode, credential ?? config.resolver);
      if (!client.ok) return client;
      const expired = await expireOpenSession(client.value.client, input.sessionId);
      return expired.expired ? ok({ expired: true }) : err(asDiagnostic('Stripe could not expire the session', client.value.redact(expired.cause)));
    },
    expireOpenInlineSessions: async (input, credential) => {
      const client = await clientFor(input.tenantId, input.mode, credential);
      if (!client.ok) return client;
      try {
        const open = client.value.client.checkout.sessions.list({
          status: 'open',
          created: { gte: Math.floor(Date.parse(input.createdSince) / 1000) },
          limit: 100,
        });
        let scanned = 0;
        let expired = 0;
        for await (const session of open) {
          scanned += 1;
          if (scanned > OPEN_INLINE_SESSION_SCAN_LIMIT) return err(validation('Too many open checkout sessions to search'));
          if (session.metadata?.['tenantId'] !== input.tenantId || session.metadata['inlineAttemptId'] !== input.inlineAttemptId) continue;
          if (attemptGenerationOf(session.metadata) >= input.beforeGeneration) continue;
          const outcome = await expireOpenSession(client.value.client, session.id);
          if (!outcome.expired) return err(asDiagnostic('Stripe could not expire an open inline session', client.value.redact(outcome.cause)));
          expired += 1;
        }
        return ok({ expired });
      } catch (cause) {
        return err(asDiagnostic('Stripe could not expire the open inline sessions', client.value.redact(cause)));
      }
    },
    readSubscriptionForCancellation: async (input, credential) => {
      const client = await clientFor(input.tenantId, input.mode, credential);
      if (!client.ok) return { kind: 'unknown', diagnostic: 'provider_unavailable' };
      try {
        return cancellationObservation(await client.value.client.subscriptions.retrieve(input.providerSubscriptionId, {}, CANCELLATION_PROVIDER_OPTIONS));
      } catch (cause) {
        return cancellationFailure(cause);
      }
    },
    cancelSubscription: async (input, credential) => {
      if (input.timing !== undefined && credential === undefined) return err(validation('Staff cancellation requires an explicit credential'));
      const client = await clientFor(input.tenantId, input.mode, credential ?? config.resolver);
      if (!client.ok) return client;
      try {
        const options = { ...(input.timing === undefined ? {} : CANCELLATION_PROVIDER_OPTIONS), idempotencyKey: input.idempotencyKey };
        const raw = input.timing === 'period_end'
          ? await client.value.client.subscriptions.update(input.providerSubscriptionId, { cancel_at_period_end: true }, options)
          : await client.value.client.subscriptions.cancel(input.providerSubscriptionId, {}, options);
        if (input.timing === undefined) return ok({ canceled: true, alreadySettled: false });
        const outcome = cancellationObservation(raw);
        return ok({ canceled: outcome.kind === 'observed' && ['canceled', 'incomplete_expired'].includes(outcome.state.status), alreadySettled: false, outcome });
      } catch (cause) {
        if (input.timing !== undefined) return ok({ canceled: false, alreadySettled: false, outcome: cancellationFailure(cause) });
        if (stripeCancelAlreadySettled(cause)) return ok({ canceled: true, alreadySettled: true });
        return err(asDiagnostic('Stripe could not cancel the subscription', client.value.redact(cause)));
      }
    },
    createRefund: async (input) => {
      if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
        return err(refundFailure('refund_failed', 'Refund amount must be a positive whole number of minor units'));
      }
      if (input.idempotencyKey.trim() === '') return err(refundFailure('refund_failed', 'Refund idempotency key is required'));
      const client = await clientFor(input.tenantId, input.mode);
      if (!client.ok) return err(refundFailure('credentials_unavailable', client.error.message));
      let raw: unknown;
      try {
        raw = await client.value.client.refunds.create(
          {
            payment_intent: input.paymentIntentId,
            amount: input.amountCents,
            metadata: {
              tenantId: input.tenantId,
              orderId: input.metadata.orderId,
              reason: input.metadata.reason,
              ...(input.metadata.reason === 'staff' ? { refundJobId: input.metadata.refundJobId } : {}),
            },
          },
          { ...REFUND_REQUEST_OPTIONS, idempotencyKey: input.idempotencyKey },
        );
      } catch (cause) {
        return err(stripeRefundFailure('Stripe rejected the refund', cause, client.value.redact));
      }
      return providerRefund(raw, client.value.redact);
    },
    getRefund: async (input) => {
      const client = await clientFor(input.tenantId, input.mode);
      if (!client.ok) return err(refundFailure('credentials_unavailable', client.error.message));
      let raw: unknown;
      try {
        raw = await client.value.client.refunds.retrieve(input.refundId, {}, REFUND_REQUEST_OPTIONS);
      } catch (cause) {
        return err(stripeRefundFailure('Stripe could not read the refund', cause, client.value.redact));
      }
      return providerRefund(raw, client.value.redact);
    },
    listRefunds: async (input) => {
      const client = await clientFor(input.tenantId, input.mode);
      if (!client.ok) return err(refundFailure('credentials_unavailable', client.error.message));
      const refunds = await listRefundPages(client.value.client, { payment_intent: input.paymentIntentId }, REFUND_REQUEST_OPTIONS, client.value.redact, input.deadlineAt);
      return refunds.ok ? ok(refunds.value) : err(refunds.error);
    },
    verifyWebhookEvent: async (input): Promise<Result<PaymentWebhookEvent, AppError>> => {
      // constructEvent verifies the HMAC locally and never calls the API, so a
      // throwaway key is enough to build the instance for signature checking.
      const client = new Stripe('sk_webhook_verifier_unused');
      let event: Stripe.Event;
      try {
        event = await client.webhooks.constructEventAsync(
          input.payloadRaw,
          input.signatureHeader,
          input.webhookSecret,
        );
      } catch (cause) {
        return err(asDiagnostic('Stripe webhook signature verification failed', withoutCredential(cause, input.webhookSecret)));
      }
      const ownership = stripeWebhookOwnershipSchema.safeParse(event.data.object);
      if (!ownership.success) return err(validation('Stripe event ownership metadata is invalid'));
      const objectOwnership = ownership.data;
      const tenantIds = organizationStripeMetadataTenantIds(event.data.object);
      const tenantCheck = input.tenantId === null ? 'owned' :
        validateStripeWebhookTenant(input.tenantId, { tenantIds, checkoutSession: null });
      const customerId = typeof objectOwnership.customer === 'string' ? objectOwnership.customer : objectOwnership.customer?.id;
      const tenantMetadata = {
        apiVersion: event.api_version ?? null,
        ...(tenantIds.length === 0 ? {} : { tenantIds }),
        ...(customerId === undefined ? {} : { customerId }),
      };
      const object = event.data.object;
      const bareEvent = {
        ...tenantMetadata,
        livemode: event.livemode,
        id: event.id,
        type: event.type,
        objectId: 'id' in object && typeof object.id === 'string' ? object.id : null,
        checkoutSession: null,
      };
      if (tenantCheck === 'foreign') return ok({ ...bareEvent, foreignTenant: true });
      if (
        event.type === 'checkout.session.completed' ||
        event.type === 'checkout.session.async_payment_succeeded' ||
        event.type === 'checkout.session.async_payment_failed'
      ) {
        const mapped = toCheckoutSessionEvent(event.id, event.type, event.data.object);
        return ok({
          ...mapped, ...tenantMetadata, livemode: event.livemode,
          ...(event.type !== 'checkout.session.async_payment_failed' && checkoutNeedsInvoicePayment(mapped.checkoutSession)
            ? { invoiceNeedsPaymentLookup: true as const } : {}),
        });
      }
      if (event.type === 'invoice.paid' || event.type === 'invoice.payment_failed') {
        const invoice = stripeInvoiceObjectSchema.safeParse(object);
        if (!invoice.success) {
          const owner = stripeInvoiceObjectSchema.pick({ subscription: true, parent: true }).safeParse(object);
          const subscriptionId = owner.success
            ? idOrNull(owner.data.subscription) ?? idOrNull(owner.data.parent?.subscription_details?.subscription)
            : null;
          if (subscriptionId !== null) return ok({
            ...bareEvent, invoiceUnparseable: true, invoice: { subscriptionId, amountCents: null, currency: null, periodEnd: null },
          });
        }
        if (invoice.success) {
          const mapped = toInvoiceEvent(event.id, event.type, invoice.data);
          if (mapped !== null) return ok({
            ...mapped, ...tenantMetadata, livemode: event.livemode,
            ...(event.type === 'invoice.paid' && ((invoice.data.payments?.data.length ?? 0) === 0 || invoiceNeedsLineLookup(invoice.data))
              ? { invoiceNeedsPaymentLookup: true as const } : {}),
            ...(event.type === 'invoice.paid' && invoiceNeedsLineLookup(invoice.data) ? { invoiceNeedsLineLookup: true as const } : {}),
          });
        }
      }
      if (event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
        const mapped = toSubscriptionEvent(
          event.id,
          event.type,
          event.data.object,
          epochToIso(event.created),
        );
        if (mapped) return ok({ ...mapped, ...tenantMetadata, livemode: event.livemode });
      }
      if (event.type === 'charge.refunded') {
        const charge = stripeChargeObjectSchema.safeParse(object);
        if (charge.success) {
          const refund = await confirmChargeRefund(charge.data, event, input);
          if (refund === 'source_refused') return ok({ ...bareEvent, providerLookupRefused: true, adjustment: {
            chargeId: charge.data.id, paymentIntentId: idOrNull(charge.data.payment_intent), invoiceId: idOrNull(charge.data.invoice),
          } });
          return ok({
            ...bareEvent,
            adjustment: {
              chargeId: charge.data.id,
              paymentIntentId: idOrNull(charge.data.payment_intent),
              invoiceId: idOrNull(charge.data.invoice),
              refund,
            },
          });
        }
      }
      if (event.type === 'charge.dispute.created') {
        const mapped = toDisputeEvent(event.id, object);
        if (mapped) return ok({ ...mapped, ...tenantMetadata, livemode: event.livemode });
      }
      return ok(bareEvent);
    },
    enrichWebhookInvoice: async ({ invoiceNeedsPaymentLookup, invoiceNeedsLineLookup: loadLines, invoice, ...bare }, input) => {
      const event = invoice === undefined ? bare : { ...bare, invoice };
      if (event.checkoutSession !== null) {
        return invoiceNeedsPaymentLookup === true ? enrichCheckoutInvoicePayment(event, event.checkoutSession, input) : ok(event);
      }
      if (invoice == null || event.objectId === null || event.foreignTenant === true) return ok(event);
      if (input.validateInvoiceTenant !== undefined) {
        const ownership = await input.validateInvoiceTenant(event);
        if (!ownership.ok) return ownership;
        if (ownership.value === 'foreign') return ok({ ...bare, foreignTenant: true });
        if (ownership.value === 'conflict' || ownership.value === 'other-mode') return ok(event);
        if (ownership.value === 'unknown') return ok({ ...event, invoice: null });
      }
      if (event.livemode !== (input.mode === 'live')) return ok(event);
      if (event.invoiceUnparseable === true) return err(internal(INVOICE_ENRICHMENT_FAILED));
      if (event.type !== 'invoice.paid' || invoiceNeedsPaymentLookup !== true) return ok(event);
      const retrieved = await retrieveInvoicePayments(event.objectId, input, loadLines === true);
      if (!retrieved.ok) return retrieved;
      const payment = mostRecentInvoicePayment(retrieved.value.payments);
      const period = loadLines === true ? fetchedInvoiceSubscriptionPeriod(retrieved.value) : ok({});
      if (!period.ok) return period;
      return ok({ ...event, invoiceLookupSucceeded: true, invoice: {
        ...invoice,
        ...period.value,
        chargeId: idOrNull(payment?.charge) ?? invoice.chargeId ?? null,
        paymentIntentId: idOrNull(payment?.payment_intent) ?? invoice.paymentIntentId ?? null,
      } });
    },
  };
};
