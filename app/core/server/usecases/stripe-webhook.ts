import {
  ACCESS_RETAINING_ORDER_STATUSES,
  ORDER_PAID_PERIOD_END_KEY,
  SMOKE_TENANT_MEMBER_EMAIL,
  appError,
  emailBrandingFrom,
  emailContactUrl,
  err,
  externalRefundStockReviewEmail,
  graceExpiresAt,
  hasConfirmedFullRefund,
  internal,
  integrationNotConfigured,
  isEarlierMoment,
  isSameMoment,
  laterMoment,
  nextPeriodEnd,
  normalizeEmail,
  ok,
  outOfStockRefundJob,
  isShippingLine,
  orderLineQuantity,
  orderPaidPeriodEnd,
  orderProviderIdentifiers,
  orderSoldAt,
  orderShippingFrom,
  productLines,
  prerenderedTransactionalPayload,
  resolveEmailLanguage,
  stockQuantitiesFromLines,
  validation,
  type AppError,
  type ExternalRefundStockReviewReason,
  type ProcessedPaymentEvent,
  type Result,
  type Tenant,
  type Coupon,
  type CouponCheckoutSession,
  type Order,
  type OrderRefundJob,
  type ProductGrant,
  type OrderShipping,
  type CheckoutSnapshot,
  type ProductPrice,
  type StockQuantity,
  type StripeMode,
  type MemberSubscription,
} from '#core/domain/index.js';

import type {
  OrderSettlement,
  PaymentRefundRepository,
  PaymentWebhookEvent,
  ProcessedPaymentEventRepository,
  CouponCheckoutSessionRepository,
  CouponRedemptionRepository,
  CouponRepository,
  ProductPriceHistoryRepository,
  EmailOutboxRepository,
  PaymentProvider,
  PaymentTransactionPort,
  PurchaseSmokeRefundAdvance,
  StripeWebhookOwnershipReader,
  StripeWebhookSourceDecision,
  TenantAccessReader,
} from '../ports.js';
import type { StockRepository } from '../stock-ports.js';
import type { CheckoutSnapshotRepository } from '../checkout-snapshot-ports.js';
import { readCheckoutInvoiceRequest } from '../checkout-consent-capture.js';
import { serializeErrorChain, webhookLogIdentifier } from '../log-safety.js';
import type { AdmittedStripeWebhookSource } from './stripe-webhook-source.js';
import { recordFulfilledCheckoutConsents, type FulfilledCheckoutConsentDeps } from './fulfilled-checkout-consents.js';
import { surfaceOriginsReadingFrom, surfaceUrl } from '../surface-links.js';
import { resolveSurfaceOrigin } from '../surface-origin.js';
import { ensureMember } from './ensure-member.js';
import { fulfillEnrollment, queueCheckoutConfirmation, type FulfillEnrollmentDeps } from './fulfill-enrollment.js';
import { tenantStaffRecipients } from './tenant-staff-recipients.js';
import { validateCouponForCheckout } from './coupon-checkout.js';
import { commitCheckoutStock } from './stock.js';
import {
  appendOrder,
  failSubscriptionPayment,
  renewSubscriptionPeriod,
  restoreSubscriptionAfterPayment,
  startSubscription,
  paidPeriodEnd,
  syncGrantToSubscription,
  updateSubscriptionFromProvider,
  type SubscriptionLifecycleDeps,
} from './subscription-lifecycle.js';

interface OrderRefundDispatchTrigger {
  dispatchOrderRefunds?(): void;
  notifyOrderPaid?(tenantId: string, order: Order): void;
}

export interface StripeWebhookDeps extends FulfillEnrollmentDeps, SubscriptionLifecycleDeps, FulfilledCheckoutConsentDeps, OrderRefundDispatchTrigger {
  stripeWebhookOwnership: StripeWebhookOwnershipReader;
  checkoutSnapshots?: Omit<CheckoutSnapshotRepository, 'markProviderPending'>;
  emailOutbox: EmailOutboxRepository;
  processedPaymentEvents: ProcessedPaymentEventRepository;
  paymentRefunds: PaymentRefundRepository;
  coupons?: CouponRepository;
  couponRedemptions?: CouponRedemptionRepository;
  couponCheckoutSessions?: CouponCheckoutSessionRepository;
  priceHistory?: ProductPriceHistoryRepository;
  payment: Pick<PaymentProvider, 'cancelSubscription' | 'enrichWebhookInvoice'>;
  paymentTransaction: PaymentTransactionPort;
  stock?: StockRepository;
  tenantAccess?: Pick<TenantAccessReader, 'listStaffForTenant'>;
  logger: { warn(message: string): void; error(message: string): void };
}

const WEBHOOK_CLAIM_LEASE_MS = 5 * 60 * 1000;

export const PAYMENT_EVENT_IN_PROGRESS = 'Payment event is being processed';
export const FREE_CHECKOUT_FULFILMENT_CLOSED = 'Zero-value checkout fulfilment is closed';

export const CHECKOUT_SESSION_EVENT_TYPES = new Set<string>([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
]);

interface PaymentAdjustmentCancellation {
  orderId: string;
  input: Parameters<PaymentProvider['cancelSubscription']>[0];
}

interface EventApplication {
  processed: boolean;
  emailsQueued?: boolean;
  consumed?: boolean;
  paidOrder?: Order;
  newPaidOrder?: Order;
  refundEvidence?: { order: Order; advanceInState?: PurchaseSmokeRefundAdvance['status'] };
  pendingConsent?: string;
  refundQueued?: boolean;
  cancellationIntent?: PaymentAdjustmentCancellation;
}

const ignorePaymentMode = (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  deps: StripeWebhookDeps,
  reason: string,
): Result<EventApplication, AppError> => {
  deps.logger.warn(`[stripe-webhook] ignored tenant=${tenant.id} event=${webhookLogIdentifier(event.id)} mode=${event.mode ?? 'live'} reason=${reason}`);
  return ok({ processed: false });
};

const ignoreForeignTenant = (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  deps: StripeWebhookDeps,
): Result<{ processed: boolean }, AppError> => {
  deps.logger.warn(`[stripe-webhook] ignored tenant=${tenant.id} event=${webhookLogIdentifier(event.id)} reason=foreign tenant`);
  return ok({ processed: false });
};

const ignoreOwnershipConflict = (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  deps: StripeWebhookDeps,
): Result<{ processed: boolean }, AppError> => {
  deps.logger.error(`[stripe-webhook] ignored tenant=${tenant.id} event=${webhookLogIdentifier(event.id)} reason=ownership conflict`);
  return ok({ processed: false });
};

const enqueueAutoInvoice = async (
  tenantId: string,
  event: PaymentWebhookEvent,
  deps: StripeWebhookDeps,
  transactionDeps: Parameters<Parameters<PaymentTransactionPort['run']>[0]>[0],
): Promise<void> => {
  if (event.objectId === null) return;
  const providerObjectIds =
    event.type === 'invoice.paid'
      ? { invoice: event.objectId }
      : event.type === 'checkout.session.completed' ||
          event.type === 'checkout.session.async_payment_succeeded'
        ? { checkoutSession: event.objectId }
        : null;
  if (providerObjectIds === null) return;
  const order = await transactionDeps.paymentRefunds.findOrderByProviderObjectIds(
    tenantId,
    providerObjectIds,
  );
  if (order === null || order.cancelReason != null) return;
  const now = deps.clock.nowIso();
  await transactionDeps.autoInvoiceJobs.enqueue(tenantId, {
    id: deps.ids.nextId(),
    tenantId,
    webhookEventId: event.id,
    orderId: order.id,
    status: 'queued',
    attempts: 0,
    nextAttemptAt: now,
    lockedAt: null,
    lastError: null,
    createdAt: now,
  });
};

const enqueueSubscriptionNotice = async (
  tenant: Tenant,
  subscription: MemberSubscription | null,
  kind: 'subscription-payment-failed' | 'subscription-ended',
  accessEndsAt: string,
  deps: StripeWebhookDeps,
): Promise<Result<boolean, AppError>> => {
  if (subscription === null) return ok(false);
  if (subscription.mode === 'test') {
    deps.logger.warn(`[stripe-test] suppressed ${kind} tenant=${tenant.id} subscription=${subscription.id}`);
    return ok(false);
  }
  const [member, product, settings] = await Promise.all([
    deps.members.findById(tenant.id, subscription.memberId),
    deps.products.findById(tenant.id, subscription.productId),
    deps.tenants.findSettings(tenant.id),
  ]);
  if (member === null || member.deletedAt !== null || product === null) return ok(false);
  const tenantBaseUrl = await surfaceUrl(tenant, 'member', '/', deps.surfaceOrigins);
  const branding = settings === null ? undefined : emailBrandingFrom(settings, tenantBaseUrl);
  const language = resolveEmailLanguage(member.language, settings?.defaultLanguage);
  const payload =
    kind === 'subscription-payment-failed'
      ? {
          kind,
          language,
          tenantName: tenant.name,
          productTitle: product.title,
          accessEndsAt,
          billingPortalUrl: settings?.billingPortalUrl ?? null,
          contactUrl: emailContactUrl(settings, tenantBaseUrl),
          workspaceUrl: tenantBaseUrl,
          ...(branding === undefined ? {} : { branding }),
        }
      : {
          kind,
          language,
          tenantName: tenant.name,
          productTitle: product.title,
          accessEndsAt,
          offerUrl: await surfaceUrl(tenant, 'storefront', '/', deps.surfaceOrigins),
          ...(branding === undefined ? {} : { branding }),
        };
  const queued = await deps.emailOutbox.enqueue({
    id: deps.ids.nextId(),
    tenantId: tenant.id,
    to: member.email,
    owner: { memberId: member.id, contactId: null },
    payload,
    now: deps.clock.nowIso(),
  });
  if (!queued.ok) return queued;
  return ok(true);
};

export const STRIPE_WEBHOOK_EVENT_TYPES = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'invoice.paid',
  'invoice.payment_failed',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'charge.refunded',
  'charge.dispute.created',
] as const;

export const HANDLED_EVENT_TYPES = new Set<string>(STRIPE_WEBHOOK_EVENT_TYPES);

interface CouponPaymentContext {
  coupon: Coupon;
  session: CouponCheckoutSession;
  memberEmail: string;
  price: ProductPrice | null;
}

const couponPaymentContext = async (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  deps: StripeWebhookDeps,
): Promise<CouponPaymentContext | null> => {
  const sessionId = event.checkoutSession?.metadata.couponCheckoutSessionId;
  if (sessionId === undefined || sessionId === null) return null;
  if (
    deps.coupons === undefined ||
    deps.couponRedemptions === undefined ||
    deps.couponCheckoutSessions === undefined ||
    deps.priceHistory === undefined
  ) {
    return null;
  }
  const session = await deps.couponCheckoutSessions.findById(tenant.id, sessionId);
  if (
    session === null ||
    session.productId !== event.checkoutSession?.metadata.productId ||
    (session.providerSessionId !== null && session.providerSessionId !== event.objectId)
  ) {
    return null;
  }
  const coupon = await deps.coupons.findById(tenant.id, session.couponId);
  if (coupon === null) return null;
  const price = session.priceId === null ? null : await deps.prices.findById(tenant.id, session.priceId);
  const memberEmail = session.memberEmail ?? event.checkoutSession?.email;
  if (memberEmail == null) return null;
  return { coupon, session, price, memberEmail };
};

const snapshotClientReference = (snapshot: CheckoutSnapshot | null): Pick<Order, 'clientReference'> =>
  snapshot?.clientReference == null ? {} : { clientReference: snapshot.clientReference };

const snapshotCouponProducts = (snapshot: CheckoutSnapshot | null) => {
  const lines = snapshot === null ? [] : productLines(snapshot.lines);
  if (snapshot?.salesLinkId == null && lines.every((line) => line.quantity === undefined)) return {};
  return {
    productIds: lines.map((line) => line.productId),
    products: lines.map((line) => ({
      productId: line.productId, priceId: line.priceId ?? null, amountCents: line.grossCents / orderLineQuantity(line),
      ...(line.quantity === undefined ? {} : { quantity: line.quantity }),
    })),
  };
};

const couponStillAttributable = async (
  tenant: Tenant,
  context: CouponPaymentContext,
  snapshot: CheckoutSnapshot | null,
  deps: StripeWebhookDeps,
): Promise<boolean> => {
  if (
    deps.coupons === undefined ||
    deps.couponRedemptions === undefined ||
    deps.priceHistory === undefined
  ) {
    return false;
  }
  const validated = await validateCouponForCheckout(
    tenant.id,
    {
      code: context.coupon.code,
      email: context.memberEmail,
      productId: context.session.productId,
      ...snapshotCouponProducts(snapshot),
      priceId: context.session.priceId,
      priceKind: context.price?.kind ?? 'one_time',
      amountCents: context.session.originalCents,
      currency: context.session.currency,
      sessionStartedAt: context.session.startedAt,
    },
    {
      coupons: deps.coupons,
      redemptions: deps.couponRedemptions,
      priceHistory: deps.priceHistory,
      clock: deps.clock,
    },
  );
  return validated.ok;
};

const providerObjectIdsForCheckout = (
  event: PaymentWebhookEvent,
): Record<string, string> => ({
  checkoutSession: event.objectId ?? '',
  ...(event.checkoutSession?.customerCountry ? { customerCountry: event.checkoutSession.customerCountry } : {}),
  ...(event.checkoutSession?.paymentIntentId == null
    ? {}
    : { paymentIntent: event.checkoutSession.paymentIntentId }),
  ...(event.checkoutSession?.chargeId == null ? {} : { charge: event.checkoutSession.chargeId }),
  ...(event.checkoutSession?.subscriptionId == null
    ? {}
    : { subscription: event.checkoutSession.subscriptionId }),
  ...(event.checkoutSession?.invoiceId == null
    ? {}
    : { invoice: event.checkoutSession.invoiceId }),
});

const STRIPE_TERMS_EVIDENCE_MISSING = 'Stripe checkout terms consent evidence is missing';

type CheckoutSessionEvent = NonNullable<PaymentWebhookEvent['checkoutSession']>;
type PaymentTransactionDeps = Parameters<Parameters<PaymentTransactionPort['run']>[0]>[0];

const stripeTermsEvidence = (
  checkout: CheckoutSessionEvent,
): { termsUrl: string; privacyUrl: string } | null =>
  checkout.termsAccepted === true && checkout.metadata.termsUrl && checkout.metadata.privacyUrl
    ? { termsUrl: checkout.metadata.termsUrl, privacyUrl: checkout.metadata.privacyUrl }
    : null;

const checkoutInvoiceChoice = async (
  tenantId: string,
  event: PaymentWebhookEvent,
  deps: StripeWebhookDeps,
): Promise<{ billing: NonNullable<Order['billing']> | null; invoiceRequested: boolean | null }> => {
  if (event.checkoutSession?.metadata.directCheckout === true) {
    const billing = event.checkoutSession.billing ?? null;
    return { billing, invoiceRequested: billing?.nip != null ? true : null };
  }
  const captureId = event.checkoutSession?.metadata.checkoutConsentCaptureId;
  if (captureId === undefined || captureId === null || deps.checkoutConsentCaptures === undefined) return { billing: null, invoiceRequested: null };
  const capture = await deps.checkoutConsentCaptures.findById(tenantId, captureId);
  return { billing: capture?.billing ?? null, invoiceRequested: capture === null ? null : readCheckoutInvoiceRequest(capture) };
};

const claimDiscountedOrder = async (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  provider: 'stripe' | 'simulated',
  memberId: string,
  context: CouponPaymentContext,
  billing: Order['billing'],
  invoiceRequested: boolean | null,
  snapshot: CheckoutSnapshot | null,
  fulfilment: CheckoutOrderFulfilment,
  deps: StripeWebhookDeps,
): Promise<{ order: Order; coupon: Coupon; created: boolean } | null> => {
  if (deps.couponRedemptions === undefined) return null;
  const existing = await deps.paymentRefunds.findOrderByProviderObjectIds(tenant.id, {
    checkoutSession: event.objectId ?? '',
  });
  if (existing !== null) {
    return existing.couponId === context.coupon.id
      ? { order: existing, coupon: context.coupon, created: false }
      : null;
  }
  if (!(await couponStillAttributable(tenant, context, snapshot, deps))) return null;
  const amountCents =
    event.checkoutSession?.amountTotalCents ?? context.session.finalCents;
  const discountCents =
    event.checkoutSession?.discountTotalCents ?? context.session.discountCents;
  const order: Order = {
    mode: 'live',
    id: deps.ids.nextId(),
    tenantId: tenant.id,
    memberId,
    productId: context.session.productId,
    priceId: context.session.priceId,
    kind: context.price?.kind ?? 'one_time',
    status: 'paid',
    paidAt: deps.clock.nowIso(),
    amountCents,
    currency: context.session.currency,
    provider,
    providerObjectIds: providerObjectIdsForCheckout(event),
    couponId: context.coupon.id,
    discountCents,
    billing: billing ?? null,
    ...(invoiceRequested === null ? {} : { invoiceRequested }),
    attribution: snapshot?.attribution ?? event.checkoutSession?.metadata.attribution ?? null,
    ...(snapshot === null ? {} : { lines: snapshot.lines, salesLinkId: snapshot.salesLinkId }),
    ...snapshotClientReference(snapshot),
    ...fulfilment,
    createdAt: deps.clock.nowIso(),
  };
  const redemptionId = deps.ids.nextId();
  const claimed = await deps.couponRedemptions.createOrderAndClaim(tenant.id, {
    order,
    redemption: {
      id: redemptionId,
      tenantId: tenant.id,
      couponId: context.coupon.id,
      orderId: order.id,
      memberId,
      email: normalizeEmail(context.memberEmail),
      discountCents,
      createdAt: order.createdAt,
    },
    event: {
      id: deps.ids.nextId(),
      tenantId: tenant.id,
      redemptionId,
      couponId: context.coupon.id,
      orderId: order.id,
      type: 'redeemed',
      occurredAt: order.createdAt,
    },
    maxRedemptions: context.coupon.maxRedemptions,
    maxRedemptionsPerMember: context.coupon.maxRedemptionsPerMember,
  });
  return claimed ? { order, coupon: context.coupon, created: true } : null;
};

type CheckoutOrderFulfilment = Pick<Order, 'shipping' | 'fulfilmentStatus' | 'cancelReason'>;

const shippingFields = (shipping: OrderShipping | null): CheckoutOrderFulfilment =>
  shipping === null ? {} : { shipping, fulfilmentStatus: 'to_pack' };

const outOfStockFields = (shipping: OrderShipping | null): CheckoutOrderFulfilment =>
  ({ ...(shipping === null ? {} : { shipping }), cancelReason: 'out_of_stock' });

type CheckoutCompletionDeps = StripeWebhookDeps & Pick<PaymentTransactionDeps, 'orderRefundJobs' | 'orderStaffRefunds' | 'externalRefundReviewReaders'>;

const lockStockAndFindShortProductIds = async (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  input: { checkoutSession: string; checkoutSnapshotId: string | null; items: readonly StockQuantity[]; recurring: boolean },
  deps: CheckoutCompletionDeps,
): Promise<string[] | 'already_cancelled'> => {
  if (event.mode === 'test' || deps.stock === undefined) return [];
  const checked = await deps.stock.lockForCommit(tenant.id, { checkoutSnapshotId: input.checkoutSnapshotId, items: input.items });
  if (input.recurring || checked.trackedProductIds.length === 0) return [];
  const existing = await deps.paymentRefunds.findOrderByProviderObjectIds(tenant.id, { checkoutSession: input.checkoutSession });
  if (existing?.cancelReason != null) return 'already_cancelled';
  return existing === null ? checked.shortProductIds : [];
};

const enqueueSoldOutRefundEmail = async (
  tenant: Tenant,
  order: Order,
  input: { buyerEmail: string; buyerLanguage: string | null; productTitles: string[]; now: string },
  deps: CheckoutCompletionDeps,
): Promise<Result<unknown, AppError>> => {
  const [member, settings] = await Promise.all([
    deps.members.findById(tenant.id, order.memberId),
    deps.tenants.findSettings(tenant.id),
  ]);
  const shopUrl = await surfaceUrl(tenant, 'storefront', '/', deps.surfaceOrigins);
  const memberUrl = await surfaceUrl(tenant, 'member', '/', deps.surfaceOrigins);
  return deps.emailOutbox.enqueue({
    id: `order-sold-out-refund:${tenant.id}:${order.id}`,
    tenantId: tenant.id,
    to: member?.email ?? input.buyerEmail,
    owner: { memberId: order.memberId, contactId: null },
    payload: {
      kind: 'order-sold-out-refund',
      language: resolveEmailLanguage(member?.language, input.buyerLanguage, settings?.defaultLanguage),
      tenantName: tenant.name,
      orderId: order.id,
      amountCents: order.amountCents,
      currency: order.currency,
      productTitles: input.productTitles,
      shopUrl,
      ...(settings === null ? {} : { branding: emailBrandingFrom(settings, memberUrl) }),
    },
    now: input.now,
    onConflict: 'keep-existing',
  });
};

const recordOutOfStockCancellation = async (
  tenant: Tenant,
  order: Order,
  input: { buyerEmail: string; buyerLanguage: string | null; shortProductIds: readonly string[] },
  deps: CheckoutCompletionDeps,
): Promise<Result<{ job: OrderRefundJob | null; refundQueued: boolean; emailsQueued: boolean }, AppError>> => {
  const now = deps.clock.nowIso();
  const job = order.amountCents > 0 ? outOfStockRefundJob(order, { id: deps.ids.nextId(), now }) : null;
  const refundQueued = job !== null && await deps.orderRefundJobs.enqueue(tenant.id, job);
  deps.logger.warn(`[stock] out of stock tenant=${tenant.id} order=${order.id} products=${input.shortProductIds.join(',')} refund=${job === null ? 'none' : job.idempotencyKey}`);
  const recipients = deps.tenantAccess === undefined ? [] : await tenantStaffRecipients(tenant.id, { tenants: deps.tenants, tenantAccess: deps.tenantAccess });
  const productTitles = await Promise.all(input.shortProductIds.map(async (productId) => (await deps.products.findById(tenant.id, productId))?.title ?? productId));
  const orderUrl = await surfaceUrl(tenant, 'studio', `/panel/sales/${encodeURIComponent(order.id)}`, deps.surfaceOrigins);
  const buyerQueued = await enqueueSoldOutRefundEmail(tenant, order, { ...input, productTitles, now }, deps);
  if (!buyerQueued.ok) return buyerQueued;
  for (const recipient of recipients) {
    const queued = await deps.emailOutbox.enqueue({
      id: deps.ids.nextId(),
      tenantId: tenant.id,
      to: recipient.email,
      owner: { memberId: null, contactId: null },
      payload: {
        kind: 'order-out-of-stock', language: recipient.language, tenantName: tenant.name, orderId: order.id,
        buyerEmail: input.buyerEmail, amountCents: order.amountCents, currency: order.currency, productTitles, orderUrl,
      },
      now,
    });
    if (!queued.ok) return queued;
  }
  return ok({ job, refundQueued, emailsQueued: true });
};

const checkoutTotalMatchesLines = (snapshot: CheckoutSnapshot, checkout: CheckoutSessionEvent): boolean =>
  checkout.amountTotalCents != null &&
  checkout.amountTotalCents + (checkout.discountTotalCents ?? 0) === snapshot.lines.reduce((sum, line) => sum + line.grossCents, 0);

const checkoutShipping = (
  snapshot: CheckoutSnapshot | null,
  checkout: CheckoutSessionEvent,
): Result<{ shipping: OrderShipping | null; shippingCents: number }, AppError> => {
  const line = snapshot?.lines.find(isShippingLine);
  if (snapshot === null || line === undefined) return ok({ shipping: null, shippingCents: checkout.shippingCostCents ?? 0 });
  if (snapshot.shipping == null) return err(validation('Checkout snapshot is missing its shipping selection'));
  const shippingCostCents = checkout.shippingCostCents ?? null;
  if (shippingCostCents !== null && shippingCostCents !== line.grossCents) return err(validation('Checkout shipping cost does not match its shipping line'));
  if (shippingCostCents === null && !checkoutTotalMatchesLines(snapshot, checkout)) {
    return err(validation('Checkout shipping cost is missing and the session total does not confirm its shipping line'));
  }
  const shipping = orderShippingFrom(snapshot.shipping, checkout.shipping);
  return shipping.ok ? ok({ shipping: shipping.value, shippingCents: line.grossCents }) : shipping;
};

const applyCheckoutCompleted = async (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  provider: 'stripe' | 'simulated',
  deps: CheckoutCompletionDeps,
): Promise<Result<EventApplication, AppError>> => {
  if (!event.objectId || !event.checkoutSession) {
    return err(validation('Stripe checkout event is missing session data'));
  }
  const metadata = event.checkoutSession.metadata;
  if (metadata.tenantId !== tenant.id) {
    return err(validation('Stripe checkout metadata does not match the webhook tenant'));
  }
  if (!metadata.productId) return err(validation('Stripe checkout metadata is missing productId'));
  const snapshot = metadata.checkoutSnapshotId == null ? null : await deps.checkoutSnapshots?.findById(tenant.id, metadata.checkoutSnapshotId) ?? null;
  if (metadata.checkoutSnapshotId != null && snapshot === null) return err(validation('Checkout snapshot not found'));
  if (metadata.salesLinkId != null && (snapshot === null || snapshot.salesLinkId !== metadata.salesLinkId)) return err(validation('Sales link checkout snapshot does not match'));
  if (snapshot !== null && snapshot.lines[0]?.productId !== metadata.productId) return err(validation('Checkout snapshot product does not match'));
  if (metadata.directCheckout === true && (snapshot === null || snapshot.mode !== (event.mode ?? 'live') ||
      snapshot.providerSessionId !== event.objectId || !metadata.salesLinkId)) {
    return err(validation('Direct checkout does not match its recorded session'));
  }
  if (metadata.directCheckout === true &&
      (event.checkoutSession.termsAccepted !== true || !metadata.termsUrl || !metadata.privacyUrl)) {
    return err(validation('Direct checkout consent evidence is missing'));
  }
  if (metadata.stripeTerms === true && !stripeTermsEvidence(event.checkoutSession)) {
    return err(validation(STRIPE_TERMS_EVIDENCE_MISSING));
  }
  if (snapshot !== null && event.checkoutSession.amountTotalCents != null &&
      !checkoutTotalMatchesLines(snapshot, event.checkoutSession)) return err(validation('Checkout total does not match its lines'));
  const delivery = checkoutShipping(snapshot, event.checkoutSession);
  if (!delivery.ok) return delivery;
  const shipping = delivery.value.shipping;
  const email = event.checkoutSession.email ?? metadata.memberEmail;
  if (!email) return err(validation('Stripe checkout session is missing the member email'));

  const price = metadata.priceId ? await deps.prices.findById(tenant.id, metadata.priceId) : null;
  if (metadata.priceId && (!price || price.productId !== metadata.productId)) {
    return err(validation('Stripe checkout metadata references an unknown price'));
  }
  if (event.checkoutSession.paymentStatus === 'unpaid') {
    return ok({ processed: false, consumed: true });
  }
  if (snapshot !== null && snapshot.providerSessionId == null) {
    await deps.checkoutSnapshots?.attachProviderSession(tenant.id, snapshot.id, event.objectId);
  }
  const periodEnd =
    price?.kind === 'recurring'
      ? nextPeriodEnd(deps.clock.nowIso(), price.interval ?? 'month')
      : null;
  const couponContext = event.mode === 'test' ? null : await couponPaymentContext(tenant, event, deps);
  const choice = await checkoutInvoiceChoice(tenant.id, event, deps);
  const { billing } = choice;
  const invoiceRequestedField = choice.invoiceRequested === null ? {} : { invoiceRequested: choice.invoiceRequested };
  const couponCoversFullPrice =
    couponContext !== null && (event.checkoutSession.amountTotalCents ?? 0) === delivery.value.shippingCents;

  const pending = event.mode === 'test'
    ? await deps.paymentRefunds.findOrderByProviderObjectIds(tenant.id, { checkoutSession: event.objectId })
    : null;
  if (pending !== null && pending.mode !== 'test') return ignorePaymentMode(tenant, event, deps, 'order mode mismatch');
  if (pending !== null && pending.status !== 'pending') return ok({ processed: false, consumed: true });
  const completedTestOrder = pending === null ? null : await deps.orders.completeTestCheckout(tenant.id, {
    ...pending, attribution: snapshot?.attribution ?? metadata.attribution ?? pending.attribution ?? null, paidAt: deps.clock.nowIso(), providerObjectIds: providerObjectIdsForCheckout(event),
    ...(metadata.salesLinkId != null ? { billing, ...invoiceRequestedField } : {}),
    ...shippingFields(shipping),
  });
  if (event.mode === 'test' && completedTestOrder === null) return ignorePaymentMode(tenant, event, deps, 'no pending test checkout');
  const stockItems = snapshot === null ? [{ productId: metadata.productId, quantity: 1 }] : stockQuantitiesFromLines(snapshot.lines);
  const shortProductIds = await lockStockAndFindShortProductIds(tenant, event, {
    checkoutSession: event.objectId, checkoutSnapshotId: snapshot?.id ?? null, items: stockItems, recurring: price?.kind === 'recurring',
  }, deps);
  if (shortProductIds === 'already_cancelled') return ok({ processed: false, consumed: true });
  const outOfStock = shortProductIds.length > 0;
  const memberName = metadata.directCheckout === true ? event.checkoutSession.customerName ?? null : null;
  let memberId: string;
  if (outOfStock) {
    const member = await ensureMember(tenant.id, email, deps, memberName, { requireExisting: event.mode === 'test' });
    if (!member.ok) return member;
    memberId = member.value.id;
  } else {
    const fulfilled = await fulfillEnrollment(
      tenant,
      {
        email,
        name: memberName,
        productId: metadata.productId,
        expiresAt: periodEnd === null ? null : graceExpiresAt(periodEnd),
        language: metadata.language ?? null,
        source: provider,
        mode: event.mode ?? 'live',
        sendEmail: false,
        allowUnpublished: true,
      },
      deps,
    );
    if (!fulfilled.ok) return fulfilled;
    for (const line of productLines(snapshot?.lines ?? []).slice(1)) {
      const additional = await fulfillEnrollment(tenant, {
        email, productId: line.productId, expiresAt: null, language: metadata.language ?? null,
        source: provider, mode: event.mode ?? 'live', sendEmail: false, allowUnpublished: true,
      }, deps);
      if (!additional.ok) return additional;
    }
    memberId = fulfilled.value.memberId;
  }
  const fulfilment = outOfStock ? outOfStockFields(shipping) : shippingFields(shipping);
  const discounted =
    couponContext === null
      ? null
      : await claimDiscountedOrder(
          tenant,
          event,
          provider,
          memberId,
          couponContext,
          billing,
          choice.invoiceRequested,
          snapshot,
          fulfilment,
          deps,
        );
  const couponOverRedeemed = couponCoversFullPrice && discounted === null ? couponContext.coupon : null;
  if (couponOverRedeemed !== null && (event.checkoutSession.amountTotalCents ?? 0) === 0) {
    return err(validation('Coupon redemption limit reached'));
  }
  const product = await deps.products.findById(tenant.id, metadata.productId);
  if (event.mode === 'test') deps.logger.warn(`[stripe-test] fulfilled tenant=${tenant.id} checkout=${webhookLogIdentifier(event.objectId ?? 'unknown')}; member email suppressed`);
  const appendedOrder = completedTestOrder === null && discounted === null
    ? await appendOrder(
      tenant.id,
      {
        mode: event.mode ?? 'live',
        memberId,
        productId: metadata.productId,
        priceId: price?.id ?? null,
        kind: price?.kind ?? 'one_time',
        status: 'paid',
        amountCents:
          event.checkoutSession.amountTotalCents ??
          couponContext?.session.finalCents ??
          price?.amountCents ??
          product?.priceCents ??
          0,
        currency:
          snapshot?.currency ??
          couponContext?.session.currency ??
          price?.currency ??
          product?.currency ??
          'PLN',
        provider,
        providerObjectIds: providerObjectIdsForCheckout(event),
        ...(couponOverRedeemed === null ? {} : { couponId: couponOverRedeemed.id }),
        discountCents:
          event.checkoutSession.discountTotalCents ??
          couponContext?.session.discountCents ??
          0,
        billing,
        ...invoiceRequestedField,
        attribution: snapshot?.attribution ?? metadata.attribution ?? null,
        ...(snapshot === null ? {} : { lines: snapshot.lines, salesLinkId: snapshot.salesLinkId }),
        ...snapshotClientReference(snapshot),
        ...fulfilment,
      },
      deps,
    )
    : null;
  const paidOrder = completedTestOrder ?? await deps.paymentRefunds.findOrderByProviderObjectIds(
    tenant.id, { checkoutSession: event.objectId }, 'live', provider,
  );
  if (paidOrder === null) return err(internal('Paid checkout order is missing'));
  const paidByThisEvent = completedTestOrder !== null || discounted?.created === true || appendedOrder?.id === paidOrder.id;
  const newPaidOrderField = paidByThisEvent ? { newPaidOrder: paidOrder } : {};
  if (couponOverRedeemed !== null) {
    deps.logger.warn(`[stripe-webhook] recorded tenant=${tenant.id} event=${webhookLogIdentifier(event.id)} session=${webhookLogIdentifier(event.objectId, 'type')} order=${paidOrder.id} coupon=${couponOverRedeemed.id} reason=coupon_over_redeemed`);
  }
  if (outOfStock) {
    if (snapshot !== null && deps.stock !== undefined) {
      await deps.stock.release(tenant.id, { checkoutSnapshotId: snapshot.id, reason: 'out_of_stock', now: deps.clock.nowIso() });
    }
    const cancelled = await recordOutOfStockCancellation(tenant, paidOrder, { buyerEmail: normalizeEmail(email), buyerLanguage: metadata.language ?? null, shortProductIds }, deps);
    if (!cancelled.ok) return cancelled;
    return ok({ processed: true, paidOrder, emailsQueued: cancelled.value.emailsQueued, refundQueued: cancelled.value.refundQueued });
  }

  const stockCommit = event.mode === 'test'
    ? { alertsQueued: false }
    : await commitCheckoutStock(tenant, {
      checkoutSnapshotId: snapshot?.id ?? null,
      orderId: paidOrder.id,
      items: stockItems,
    }, deps);
  let emailsQueued = stockCommit.alertsQueued;
  if (event.mode !== 'test' && product !== null) {
    const member = await deps.members.findById(tenant.id, memberId);
    if (member === null) return err(internal('Purchased order member is missing'));
    const queued = await deps.enrollmentTransaction.run(
      (transaction) => queueCheckoutConfirmation(tenant, member, product, metadata.language ?? null, transaction.emailOutbox, deps, paidOrder),
      tenant.id,
    );
    if (!queued.ok) return queued;
    emailsQueued ||= queued.value;
  }

  if (price?.kind === 'recurring') {
    await startSubscription(
      tenant.id,
      {
        mode: event.mode ?? 'live',
        memberId,
        price,
        provider,
        providerSubscriptionId: event.checkoutSession.subscriptionId,
        providerObjectIds: {
          checkoutSession: event.objectId,
          ...(event.checkoutSession.paymentIntentId == null
            ? {}
            : { paymentIntent: event.checkoutSession.paymentIntentId }),
          ...(event.checkoutSession.subscriptionId === null
            ? {}
            : { subscription: event.checkoutSession.subscriptionId }),
        },
        ...(periodEnd === null ? {} : { currentPeriodEnd: periodEnd }),
        paidOrder,
        ...(discounted === null
          ? {}
          : {
              couponId: discounted.coupon.id,
              couponDiscountCents: discounted.order.discountCents,
              couponRecurringDuration: discounted.coupon.recurringDuration,
            }),
      },
      deps,
    );
    return ok({ processed: true, paidOrder, ...newPaidOrderField, emailsQueued });
  }

  return ok({ processed: true, paidOrder, ...newPaidOrderField, emailsQueued });
};

const attachMissingPaymentReferences = async (
  tenantId: string,
  order: Order,
  payment: { chargeId?: string | null; paymentIntentId?: string | null },
  deps: StripeWebhookDeps,
): Promise<void> => {
  const stored = order.providerObjectIds;
  const missing = {
    ...(payment.paymentIntentId == null || stored['paymentIntent'] !== undefined ? {} : { paymentIntent: payment.paymentIntentId }),
    ...(payment.chargeId == null || stored['charge'] !== undefined ? {} : { charge: payment.chargeId }),
  };
  if (Object.keys(missing).length > 0) await deps.paymentRefunds.attachPaymentReferences(tenantId, order.id, missing);
};

const settleFailedInvoiceOrder = (
  order: Order,
  invoice: NonNullable<PaymentWebhookEvent['invoice']>,
  deps: StripeWebhookDeps,
) => async (tenantId: string, settlement: OrderSettlement, periodEnd?: string): Promise<Order> => await deps.paymentRefunds.markOrderPaid(tenantId, order.id, {
  ...(invoice.paymentIntentId == null ? {} : { paymentIntent: invoice.paymentIntentId }),
  ...(invoice.chargeId == null ? {} : { charge: invoice.chargeId }),
  ...(periodEnd === undefined ? {} : { [ORDER_PAID_PERIOD_END_KEY]: periodEnd }),
}, deps.clock.nowIso(), settlement) ?? order;

interface PaidPeriod { end: string; paidAt: string }

const paidPeriodsOf = (
  paidOrders: readonly Order[],
  subscription: Pick<MemberSubscription, 'providerSubscriptionId' | 'mode'>,
): PaidPeriod[] => paidOrders
  .filter((order) => order.mode === subscription.mode && order.providerObjectIds['subscription'] === subscription.providerSubscriptionId)
  .flatMap((order) => {
    const end = orderPaidPeriodEnd(order);
    return end === undefined ? [] : [{ end, paidAt: orderSoldAt(order) }];
  });

const lastPaidPeriod = (periods: readonly PaidPeriod[]): PaidPeriod | undefined =>
  periods.reduce<PaidPeriod | undefined>((last, period) => (last === undefined || isEarlierMoment(last.paidAt, period.paidAt) ? period : last), undefined);

const INVOICE_PAID_ORDER_STATUSES: readonly Order['status'][] = ['paid', 'partially_refunded', 'refunded'];

const applyInvoiceEvent = async (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  deps: StripeWebhookDeps,
): Promise<Result<EventApplication, AppError>> => {
  const invoice = event.invoice;
  const providerSubscriptionId = invoice?.subscriptionId ?? null;
  if (!invoice || !providerSubscriptionId || !event.objectId) return ok({ processed: false });
  const subscription = await deps.subscriptions.findByProviderSubscriptionId(
    tenant.id,
    providerSubscriptionId,
  );
  if (!subscription) return ok({ processed: false });
  if (subscription.mode !== (event.mode ?? 'live')) return ignorePaymentMode(tenant, event, deps, 'subscription mode mismatch');
  if (event.invoiceUnparseable === true) return err(internal('Stripe invoice could not be parsed'));

  const cycle = {
    subscription,
    providerObjectIds: {
      invoice: event.objectId,
      subscription: providerSubscriptionId,
      ...(event.invoice?.chargeId == null ? {} : { charge: event.invoice.chargeId }),
      ...(event.invoice?.paymentIntentId == null
        ? {}
        : { paymentIntent: event.invoice.paymentIntentId }),
    },
    ...(event.invoice?.amountCents == null ? {} : { amountCents: event.invoice.amountCents }),
    ...(event.invoice?.currency == null ? {} : { currency: event.invoice.currency.toUpperCase() }),
  };
  if (event.type === 'invoice.paid') {
    if (subscription.status === 'canceled') return ok({ processed: true });
    const existingOrder = await deps.paymentRefunds.findOrderByProviderObjectIds(tenant.id, {
      invoice: event.objectId,
    });
    const previousOrder = existingOrder ?? await deps.paymentRefunds.findLatestSubscriptionOrder(
      tenant.id,
      providerSubscriptionId,
    );
    if (previousOrder !== null && previousOrder.mode !== subscription.mode) return ignorePaymentMode(tenant, event, deps, 'invoice order mode mismatch');
    if (existingOrder !== null) await attachMissingPaymentReferences(tenant.id, existingOrder, invoice, deps);
    const failedOrder = existingOrder?.status === 'failed' ? existingOrder : null;
    const snapshotOrder = failedOrder === null
      ? previousOrder
      : await deps.paymentRefunds.findLatestSubscriptionOrder(tenant.id, providerSubscriptionId, undefined, event.objectId);
    const billing = snapshotOrder?.billing ?? null;
    const invoiceRequested = snapshotOrder?.invoiceRequested ?? null;
    if (invoice.renewsSubscription === false) {
      const settlement: OrderSettlement = {
        amountCents: invoice.amountCents ?? 0,
        currency: invoice.currency?.toUpperCase() ?? snapshotOrder?.currency ?? 'PLN',
        couponId: null,
        discountCents: 0,
        billing,
        invoiceRequested,
      };
      if (existingOrder === null) await appendOrder(tenant.id, {
        mode: subscription.mode, memberId: subscription.memberId, productId: subscription.productId,
        priceId: subscription.priceId, kind: 'recurring', status: 'paid', provider: subscription.provider,
        providerObjectIds: cycle.providerObjectIds, ...settlement,
      }, deps);
      if (failedOrder !== null) {
        await settleFailedInvoiceOrder(failedOrder, invoice, deps)(tenant.id, settlement);
        if (subscription.status === 'past_due') {
          const otherInvoiceFailed = await deps.paymentRefunds.hasOtherFailedSubscriptionInvoice(tenant.id, providerSubscriptionId, subscription.mode, event.objectId);
          if (!otherInvoiceFailed) await restoreSubscriptionAfterPayment(tenant.id, subscription, deps);
        }
      }
      return ok({ processed: true });
    }
    const storedPeriodIsPaid = paidPeriodsOf(
      await deps.paymentRefunds.listAccessRetainingOrdersForMemberProduct(tenant.id, subscription.memberId, subscription.productId),
      subscription,
    ).some((period) => isSameMoment(period.end, subscription.currentPeriodEnd));
    const renewed = await renewSubscriptionPeriod(
      tenant.id,
      {
        ...cycle,
        storedPeriodIsPaid,
        ...(failedOrder !== null
          ? { settleFailedOrder: settleFailedInvoiceOrder(failedOrder, invoice, deps) }
          : existingOrder === null ? {} : { paidOrder: existingOrder }),
        billing,
        invoiceRequested,
        ...(invoice.periodEnd == null ? {} : { periodEnd: invoice.periodEnd }),
      },
      deps,
    );
    if (
      subscription.mode === 'live' &&
      existingOrder === null &&
      subscription.couponId !== null &&
      subscription.couponRecurringDuration === 'forever' &&
      deps.couponRedemptions !== undefined
    ) {
      const member = await deps.members.findById(tenant.id, subscription.memberId);
      if (member !== null) {
        const redemptionId = deps.ids.nextId();
        await deps.couponRedemptions.createOrderAndClaim(tenant.id, {
          order: renewed.order,
          redemption: {
            id: redemptionId,
            tenantId: tenant.id,
            couponId: subscription.couponId,
            orderId: renewed.order.id,
            memberId: subscription.memberId,
            email: member.email,
            discountCents: renewed.order.discountCents,
            createdAt: renewed.order.createdAt,
          },
          event: {
            id: deps.ids.nextId(),
            tenantId: tenant.id,
            redemptionId,
            couponId: subscription.couponId,
            orderId: renewed.order.id,
            type: 'redeemed',
            occurredAt: renewed.order.createdAt,
          },
          maxRedemptions: null,
          maxRedemptionsPerMember: null,
        });
      }
    }
  } else {
    if (subscription.status === 'canceled') return ok({ processed: true });
    const invoiceOrder = await deps.paymentRefunds.findOrderByProviderObjectIds(tenant.id, { invoice: event.objectId });
    if (invoiceOrder !== null && INVOICE_PAID_ORDER_STATUSES.includes(invoiceOrder.status)) return ok({ processed: true });
    const previousOrder = await deps.paymentRefunds.findLatestSubscriptionOrder(tenant.id, providerSubscriptionId, subscription.mode);
    await failSubscriptionPayment(tenant.id, { ...cycle, billing: previousOrder?.billing ?? null, invoiceRequested: previousOrder?.invoiceRequested ?? null }, deps);
    const notified = await enqueueSubscriptionNotice(
      tenant,
      subscription,
      'subscription-payment-failed',
      graceExpiresAt(subscription.currentPeriodEnd),
      deps,
    );
    if (!notified.ok) return notified;
    return ok({ processed: true, emailsQueued: notified.value });
  }
  return ok({ processed: true });
};

const subscriptionsRetainingAccess = async (
  tenant: Tenant,
  order: Order,
  productId: string,
  remainingOrders: readonly Order[],
  deps: StripeWebhookDeps,
): Promise<MemberSubscription[]> => {
  const retaining: MemberSubscription[] = [];
  const providerSubscriptionIds = new Set(
    remainingOrders
      .filter((candidate) => candidate.mode === order.mode)
      .map((candidate) => candidate.providerObjectIds['subscription'])
      .filter((id): id is string => id !== undefined),
  );
  for (const providerSubscriptionId of providerSubscriptionIds) {
    const [latest, subscription] = await Promise.all([
      deps.paymentRefunds.findLatestSubscriptionOrder(tenant.id, providerSubscriptionId),
      deps.subscriptions.findByProviderSubscriptionId(tenant.id, providerSubscriptionId),
    ]);
    if (
      latest !== null && latest.mode === order.mode && subscription?.mode === order.mode &&
      ACCESS_RETAINING_ORDER_STATUSES.includes(latest.status) &&
      subscription?.productId === productId &&
      subscription.currentPeriodEnd >= deps.clock.nowIso()
    ) retaining.push(subscription);
  }
  return retaining;
};

interface ReleasedPeriod { end: string; subscription: MemberSubscription }

const releasePeriodKeptOverLaterPayment = async (
  tenant: Tenant,
  refundedOrder: Order,
  deps: StripeWebhookDeps,
): Promise<ReleasedPeriod | null> => {
  const refundedEnd = orderPaidPeriodEnd(refundedOrder);
  const providerSubscriptionId = refundedOrder.providerObjectIds['subscription'];
  if (refundedEnd === undefined || providerSubscriptionId === undefined) return null;
  const subscription = await deps.subscriptions.findByProviderSubscriptionId(tenant.id, providerSubscriptionId);
  if (subscription === null) return null;
  const remainingOrders = await deps.paymentRefunds.listAccessRetainingOrdersForMemberProduct(tenant.id, refundedOrder.memberId, refundedOrder.productId);
  const lastPaid = lastPaidPeriod(paidPeriodsOf(remainingOrders, subscription));
  const wasKeptOverLastPaid = lastPaid !== undefined && isEarlierMoment(lastPaid.end, refundedEnd) && isEarlierMoment(orderSoldAt(refundedOrder), lastPaid.paidAt);
  if (!wasKeptOverLastPaid) return null;
  if (!isSameMoment(subscription.currentPeriodEnd, refundedEnd)) return { end: refundedEnd, subscription };
  return {
    end: refundedEnd,
    subscription: await updateSubscriptionFromProvider(
      tenant.id,
      { subscription, cancelAtPeriodEnd: subscription.cancelAtPeriodEnd, currentPeriodEnd: lastPaid.end },
      deps,
    ),
  };
};

const accessEndFundedBy = (subscription: MemberSubscription, remainingOrders: readonly Order[]): string => {
  const paidPeriods = paidPeriodsOf(remainingOrders, subscription);
  return paidPeriods.length === 0
    ? graceExpiresAt(subscription.currentPeriodEnd)
    : paidPeriods.map(({ end }) => graceExpiresAt(end)).reduce(laterMoment, subscription.currentPeriodEnd);
};

const shortenAutomaticAccess = async (
  tenant: Tenant,
  grant: ProductGrant,
  refundedEnd: string,
  fundedEnds: readonly string[],
  deps: StripeWebhookDeps,
): Promise<void> => {
  const { expiresAt } = grant;
  const isAutomaticExpiry = isSameMoment(expiresAt, refundedEnd) || isSameMoment(expiresAt, graceExpiresAt(refundedEnd));
  if (expiresAt === null || !isAutomaticExpiry || fundedEnds.length === 0) return;
  const lastFundedEnd = fundedEnds.reduce(laterMoment);
  if (!isEarlierMoment(lastFundedEnd, expiresAt)) return;
  await deps.grants.setGrantWindow(tenant.id, grant.id, {
    startsAt: grant.startsAt, expiresAt: lastFundedEnd, occurredAt: deps.clock.nowIso(), expected: grant,
  });
};

const revokeRefundedAccess = async (tenant: Tenant, order: Order, deps: StripeWebhookDeps, releasedPeriodEnd: string | null): Promise<void> => {
  const refundedProductIds = order.lines === undefined ? [order.productId] : productLines(order.lines).filter((line) => line.productType !== 'physical').map((line) => line.productId);
  for (const productId of refundedProductIds) {
    const remainingOrders = await deps.paymentRefunds.listAccessRetainingOrdersForMemberProduct(
      tenant.id,
      order.memberId,
      productId,
    );
    const paidOnce = remainingOrders.filter((candidate) => candidate.mode === order.mode && candidate.kind === 'one_time').length;
    const retaining = await subscriptionsRetainingAccess(tenant, order, productId, remainingOrders, deps);
    const funded = paidOnce + (retaining.length > 0 ? 1 : 0);
    const at = deps.clock.nowIso();
    const grant = await deps.grants.findGrant(tenant.id, order.memberId, productId, order.mode);
    const ownAccess = grant !== null && (grant.expiresAt === null || grant.expiresAt > at) ? 1 : 0;
    if (funded === 0 && grant !== null) await deps.grants.revokeGrant(tenant.id, grant.id, at);
    if (paidOnce === 0 && grant !== null && releasedPeriodEnd !== null) {
      await shortenAutomaticAccess(tenant, grant, releasedPeriodEnd, retaining.map((subscription) => accessEndFundedBy(subscription, remainingOrders)), deps);
    }
    await deps.paymentRefunds.revokeTransferredAccess(tenant.id, {
      originMemberId: order.memberId,
      productId,
      mode: order.mode,
      at,
      keep: Math.max(0, funded - ownAccess),
    });
  }
};

const noteStaffRefundsDue = async (tenant: Tenant, order: Order, event: PaymentWebhookEvent, deps: CheckoutCompletionDeps): Promise<boolean> => {
  if (event.type !== 'charge.refunded' || deps.orderStaffRefunds === undefined) return false;
  const due = await deps.orderStaffRefunds.noteChargeRefunded(tenant.id, order.id, deps.clock.nowIso());
  for (const refund of due) {
    deps.logger.warn(`[order-refund] staff refund due again after charge.refunded tenant=${tenant.id} order=${order.id} refund=${refund.id}`);
  }
  return due.length > 0;
};

const refundReviewRecipientKey = async (email: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizeEmail(email)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
};

const queueExternalRefundStockReview = async (
  tenant: Tenant, order: Order, eventId: string, reason: ExternalRefundStockReviewReason, deps: CheckoutCompletionDeps,
): Promise<Result<boolean, AppError>> => {
  if (order.mode === 'test') return ok(false);
  const readers = deps.externalRefundReviewReaders ?? deps;
  const recipients = readers.tenantAccess === undefined ? []
    : await tenantStaffRecipients(tenant.id, { tenants: readers.tenants, tenantAccess: readers.tenantAccess });
  if (recipients.length === 0) {
    deps.logger.warn(`[order-refund] external refund review has no recipient tenant=${tenant.id} order=${order.id} event=${webhookLogIdentifier(eventId)}`);
    return ok(false);
  }
  const origins = surfaceOriginsReadingFrom(deps.surfaceOrigins, deps.externalRefundReviewReaders);
  const orderUrl = await surfaceUrl(tenant, 'studio', `/panel/sales/${encodeURIComponent(order.id)}`, origins);
  const now = deps.clock.nowIso();
  for (const recipient of recipients) {
    const queued = await deps.emailOutbox.enqueue({
      id: `external-refund-stock-review:${tenant.id}:${order.id}:${reason}:${await refundReviewRecipientKey(recipient.email)}`,
      tenantId: tenant.id,
      to: recipient.email,
      owner: { memberId: null, contactId: null },
      payload: prerenderedTransactionalPayload(externalRefundStockReviewEmail(recipient.language, {
        tenantName: tenant.name, orderId: order.id, orderUrl, reason,
      })),
      sourceApp: 'staff-refunds',
      tenantTransportRequired: false,
      now,
      onConflict: 'keep-existing',
    });
    if (!queued.ok) return queued;
  }
  return ok(true);
};

const applyExternalRefundFulfilment = async (tenant: Tenant, order: Order, event: PaymentWebhookEvent, deps: CheckoutCompletionDeps): Promise<Result<boolean, AppError>> => {
  const refund = event.adjustment?.refund;
  if (event.type !== 'charge.refunded' || refund == null || !hasConfirmedFullRefund(refund) || deps.orderStaffRefunds === undefined) return ok(false);
  const outcome = await deps.orderStaffRefunds.applyExternalRefundFulfilment(tenant.id, {
    orderId: order.id, providerEventId: event.id, now: deps.clock.nowIso(), refundSucceeded: refund.allRefundsSucceeded === true,
  });
  if (outcome === 'shipment_in_progress') return err(appError('conflict', 'Carrier shipment creation is in progress; retry this refund event'));
  const reviewReason = outcome === 'label_bought' ? 'shipment_exists' : outcome;
  if (reviewReason === 'refund_success_unconfirmed' || reviewReason === 'issued_stock_unmapped' || reviewReason === 'shipment_exists') {
    deps.logger.warn(`[order-refund] external refund needs a stock decision tenant=${tenant.id} order=${order.id} event=${webhookLogIdentifier(event.id)} reason=${outcome}`);
    return queueExternalRefundStockReview(tenant, order, event.id, reviewReason, deps);
  }
  if (outcome !== 'applied' && outcome !== 'already_applied') {
    deps.logger.warn(`[order-refund] external refund fulfilment skipped tenant=${tenant.id} order=${order.id} event=${webhookLogIdentifier(event.id)} reason=${outcome}`);
  }
  return ok(false);
};

const applyPaymentAdjustment = async (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  deps: CheckoutCompletionDeps,
  settledCancellation?: PaymentAdjustmentCancellation,
): Promise<Result<EventApplication, AppError>> => {
  const adjustment = event.adjustment;
  if (!adjustment) return ok({ processed: false });
  const providerObjectIds = {
    ...(adjustment.invoiceId === null ? {} : { invoice: adjustment.invoiceId }),
    ...(adjustment.paymentIntentId === null ? {} : { paymentIntent: adjustment.paymentIntentId }),
    ...(adjustment.chargeId === null ? {} : { charge: adjustment.chargeId }),
  };
  const order = await deps.paymentRefunds.findOrderByProviderObjectIds(tenant.id, providerObjectIds);
  if (!order) return ok({ processed: false });
  if (order.mode !== (event.mode ?? 'live')) return ignorePaymentMode(tenant, event, deps, 'order mode mismatch');

  if (adjustment.refund != null && !adjustment.refund.full) {
    const refundedOrder = order.status === 'paid'
      ? await deps.paymentRefunds.markOrderPartiallyRefunded(tenant.id, order.id) : null;
    const staffRefundsDue = await noteStaffRefundsDue(tenant, order, event, deps);
    const refundEvidence: EventApplication['refundEvidence'] = refundedOrder !== null
      ? { order: refundedOrder }
      : order.status === 'paid' || order.status === 'partially_refunded'
        ? { order, advanceInState: 'partially_refunded' }
        : undefined;
    return ok({ processed: true, ...(refundEvidence === undefined ? {} : { refundEvidence }), ...(staffRefundsDue ? { refundQueued: true } : {}) });
  }

  const providerSubscriptionId = order.providerObjectIds['subscription'];
  const invoiceId = order.providerObjectIds['invoice'];
  let subscriptionToCancel: MemberSubscription | null = null;
  if (settledCancellation !== undefined &&
      (settledCancellation.orderId !== order.id || settledCancellation.input.providerSubscriptionId !== providerSubscriptionId)) {
    return err(appError('conflict', 'The refund no longer matches the canceled subscription'));
  }
  if (order.kind === 'recurring' && providerSubscriptionId && invoiceId) {
    const latest = settledCancellation === undefined
      ? await deps.paymentRefunds.findLatestSubscriptionOrder(tenant.id, providerSubscriptionId)
      : null;
    if (latest !== null && latest.mode !== order.mode) return ignorePaymentMode(tenant, event, deps, 'latest order mode mismatch');
    if (settledCancellation !== undefined || latest?.id === order.id) {
      subscriptionToCancel = await deps.subscriptions.findByProviderSubscriptionId(tenant.id, providerSubscriptionId);
      if (subscriptionToCancel !== null && subscriptionToCancel.mode !== order.mode) return ignorePaymentMode(tenant, event, deps, 'adjustment subscription mode mismatch');
      if (settledCancellation === undefined && subscriptionToCancel !== null && subscriptionToCancel.status !== 'canceled') {
        return ok({
          processed: false,
          cancellationIntent: {
            orderId: order.id,
            input: {
              tenantId: tenant.id,
              providerSubscriptionId,
              mode: order.mode,
              idempotencyKey: `payment-adjustment-${event.id}-${subscriptionToCancel.id}`,
            },
          },
        });
      }
    }
  }

  const fulfilment = await applyExternalRefundFulfilment(tenant, order, event, deps);
  if (!fulfilment.ok) return fulfilment;
  const refundedOrder = order.status !== 'refunded'
    ? await deps.paymentRefunds.markOrderRefunded(tenant.id, order.id) : null;
  if (order.status !== 'refunded' && refundedOrder === null) return ok({ processed: false });
  let refundQueued = false;
  const releasedPeriod = await releasePeriodKeptOverLaterPayment(tenant, order, deps);
  if (order.cancelReason == null) {
    await revokeRefundedAccess(tenant, order, deps, releasedPeriod?.end ?? null);
    refundQueued = await noteStaffRefundsDue(tenant, order, event, deps);
  } else if (event.type === 'charge.refunded') {
    const noted = await deps.orderRefundJobs.noteChargeRefunded(tenant.id, order.id, deps.clock.nowIso());
    if (noted?.status === 'resolved_externally') {
      deps.logger.warn(`[order-refund] resolved externally tenant=${tenant.id} order=${order.id} job=${noted.id} event=${webhookLogIdentifier(event.id)}`);
    } else if (noted !== null) {
      refundQueued = true;
      deps.logger.warn(`[order-refund] refund list due again after charge.refunded tenant=${tenant.id} order=${order.id} job=${noted.id} event=${webhookLogIdentifier(event.id)}`);
    }
  }

  if (subscriptionToCancel !== null) {
    await updateSubscriptionFromProvider(
      tenant.id,
      { subscription: releasedPeriod?.subscription ?? subscriptionToCancel, cancelAtPeriodEnd: false, canceled: true },
      deps,
    );
  }
  const refundEvidence: EventApplication['refundEvidence'] = refundedOrder !== null
    ? { order: refundedOrder }
    : { order, advanceInState: 'refunded' };
  return ok({ processed: true, refundEvidence, ...(refundQueued ? { refundQueued } : {}), ...(fulfilment.value ? { emailsQueued: true } : {}) });
};

const asyncPaymentFailed = (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  deps: StripeWebhookDeps,
): Result<EventApplication, AppError> => {
  deps.logger.warn(
    `[stripe-webhook] tenant=${tenant.id} event=${webhookLogIdentifier(event.id)} checkout=${webhookLogIdentifier(event.objectId ?? 'unknown')} async payment failed`,
  );
  return ok({ processed: true });
};

const applySubscriptionEvent = async (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  deps: StripeWebhookDeps,
): Promise<Result<EventApplication, AppError>> => {
  if (!event.objectId) return ok({ processed: false });
  const subscription = await deps.subscriptions.findByProviderSubscriptionId(tenant.id, event.objectId);
  if (!subscription) return ok({ processed: false });
  if (subscription.mode !== (event.mode ?? 'live')) return ignorePaymentMode(tenant, event, deps, 'subscription mode mismatch');
  const deleted = event.type === 'customer.subscription.deleted';
  const providerEventAt = event.createdAt ?? null;
  if (!deleted && providerEventAt !== null && providerEventAt < subscription.updatedAt) {
    return ok({ processed: false, consumed: true });
  }

  const canceled = deleted || event.subscription?.status === 'canceled';
  const periodEnd = paidPeriodEnd(subscription, event.subscription?.currentPeriodEnd ?? null);
  const endedAt = event.subscription?.endedAt ?? null;
  const paidThrough = canceled && endedAt !== null && endedAt < periodEnd ? endedAt : periodEnd;
  const updated = await updateSubscriptionFromProvider(
    tenant.id,
    {
      subscription,
      cancelAtPeriodEnd: event.subscription?.cancelAtPeriodEnd ?? subscription.cancelAtPeriodEnd,
      currentPeriodEnd: canceled ? paidThrough : periodEnd,
      canceled,
      ...(providerEventAt !== null && providerEventAt > subscription.updatedAt
        ? { updatedAt: providerEventAt }
        : {}),
    },
    deps,
  );
  const accessEndsAt = await syncGrantToSubscription(tenant.id, updated, paidThrough, deps);
  if (!deleted) return ok({ processed: true });
  const grant = await deps.grants.findGrant(tenant.id, subscription.memberId, subscription.productId, subscription.mode);
  if (grant === null || grant.expiresAt !== null) {
    const notified = await enqueueSubscriptionNotice(
      tenant,
      updated,
      'subscription-ended',
      accessEndsAt ?? grant?.expiresAt ?? paidThrough,
      deps,
    );
    if (!notified.ok) return notified;
    return ok({ processed: true, emailsQueued: notified.value });
  }
  return ok({ processed: true });
};

const logPaymentFailure = (tenant: Tenant, event: PaymentWebhookEvent, deps: StripeWebhookDeps, error: AppError): void => {
  deps.logger.error(`[stripe-webhook] tenant=${tenant.id} event=${webhookLogIdentifier(event.id)} capture=${webhookLogIdentifier(event.checkoutSession?.metadata.checkoutConsentCaptureId ?? 'none', 'type')} error=${error.code}:failure chain=${serializeErrorChain(error)}`);
};

const processCapturedCheckoutConsent = async (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  order: Pick<Order, 'id' | 'productId'>,
  deps: StripeWebhookDeps,
  transaction: PaymentTransactionDeps,
): Promise<Result<{ pendingConsent: string | null; emailsQueued: boolean }, AppError>> => {
  if (!event.checkoutSession?.metadata.checkoutConsentCaptureId) return ok({ pendingConsent: null, emailsQueued: false });
  const consent = await transaction.consentTransaction.run((repositories) =>
    recordFulfilledCheckoutConsents(tenant, event, order, deps, repositories));
  if (consent.ok) return ok({ pendingConsent: null, emailsQueued: consent.value });
  if (consent.error.code !== 'validation' && consent.error.code !== 'not_found' && consent.error.code !== 'forbidden') return consent;
  const checkout = event.checkoutSession;
  const captureId = checkout?.metadata.checkoutConsentCaptureId;
  const email = checkout?.email ?? checkout?.metadata.memberEmail;
  if (!event.objectId || !captureId || !email) return consent;
  const reason = `${consent.error.code}:${consent.error.message}`;
  await transaction.checkoutConsentJobs.enqueue(tenant.id, {
    tenantId: tenant.id, checkoutSessionId: event.objectId, webhookEventId: event.id,
    captureId, email, orderId: order.id, productId: order.productId,
    reason, createdAt: deps.clock.nowIso(), completedAt: null,
  });
  return ok({ pendingConsent: reason, emailsQueued: false });
};

/**
 * The page captured the marketing choices and billing before the buyer accepted
 * the terms in Stripe, so the accepted terms are folded into a capture of their
 * own; a consent job retried later then needs nothing from the Stripe event.
 */
const withStripeTermsCapture = async (
  tenant: Tenant,
  event: PaymentWebhookEvent & { checkoutSession: CheckoutSessionEvent },
  evidence: { termsUrl: string; privacyUrl: string },
  deps: StripeWebhookDeps,
  transaction: PaymentTransactionDeps,
): Promise<PaymentWebhookEvent> => {
  const checkout = event.checkoutSession;
  const captures = transaction.checkoutConsentCaptures ?? deps.checkoutConsentCaptures;
  const captureId = checkout.metadata.checkoutConsentCaptureId;
  const captured = captureId == null || captures === undefined ? null : await captures.findById(tenant.id, captureId);
  if (captures === undefined || captured === null || event.objectId === null) return event;
  const stripeCaptureId = `stripe:${event.objectId}`;
  if (await captures.findById(tenant.id, stripeCaptureId) === null) {
    await captures.create(tenant.id, {
      id: stripeCaptureId, createdAt: deps.clock.nowIso(),
      capture: { ...captured, termsAccepted: true, ...evidence },
    });
  }
  return { ...event, checkoutSession: { ...checkout, metadata: { ...checkout.metadata, checkoutConsentCaptureId: stripeCaptureId } } };
};

const processCheckoutConsent = async (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  order: Pick<Order, 'id' | 'productId'>,
  deps: StripeWebhookDeps,
  transaction: PaymentTransactionDeps,
): Promise<Result<{ pendingConsent: string | null; emailsQueued: boolean }, AppError>> => {
  const direct = event.checkoutSession;
  if (direct?.metadata.directCheckout === true) {
    if (direct.termsAccepted !== true || !direct.metadata.termsUrl || !direct.metadata.privacyUrl) {
      return err(validation('Direct checkout consent evidence is missing'));
    }
    const captures = transaction.checkoutConsentCaptures ?? deps.checkoutConsentCaptures;
    if (captures === undefined) return err(internal('Checkout consent capture repository is missing'));
    const captureId = `stripe:${event.objectId}`;
    if (await captures.findById(tenant.id, captureId) === null) {
      await captures.create(tenant.id, {
        id: captureId, createdAt: deps.clock.nowIso(),
        capture: {
          termsAccepted: true, termsUrl: direct.metadata.termsUrl, privacyUrl: direct.metadata.privacyUrl,
          selectedDefinitionIds: [], attachedDefinitionIds: [], collectedAt: deps.clock.nowIso(),
          confirmationBaseUrl: await resolveSurfaceOrigin(tenant, 'member', deps.surfaceOrigins),
          ...(direct.billing == null ? {} : { billing: direct.billing }),
        },
      });
    }
    await transaction.consents.record(tenant.id, {
      id: deps.ids.nextId(), tenantId: tenant.id, userId: null,
      email: direct.email, source: 'checkout',
      termsUrl: direct.metadata.termsUrl, privacyUrl: direct.metadata.privacyUrl,
      acceptedAt: deps.clock.nowIso(),
    });
    return ok({ pendingConsent: null, emailsQueued: false });
  }
  if (direct?.metadata.stripeTerms === true) {
    const evidence = stripeTermsEvidence(direct);
    if (evidence === null) return err(validation(STRIPE_TERMS_EVIDENCE_MISSING));
    if (event.mode !== 'test') {
      return processCapturedCheckoutConsent(tenant, await withStripeTermsCapture(tenant, { ...event, checkoutSession: direct }, evidence, deps, transaction), order, deps, transaction);
    }
    if (direct.metadata.salesLinkId == null) return ok({ pendingConsent: null, emailsQueued: false });
    await transaction.consents.record(tenant.id, {
      id: deps.ids.nextId(), tenantId: tenant.id, userId: null,
      email: direct.email ?? direct.metadata.memberEmail, source: 'checkout',
      ...evidence, acceptedAt: deps.clock.nowIso(),
    });
    return ok({ pendingConsent: null, emailsQueued: false });
  }
  if (event.mode === 'test') {
    const checkout = event.checkoutSession;
    if (checkout?.metadata.salesLinkId == null) return ok({ pendingConsent: null, emailsQueued: false });
    const captureId = checkout.metadata.checkoutConsentCaptureId;
    const captures = transaction.checkoutConsentCaptures ?? deps.checkoutConsentCaptures;
    const capture = captureId == null ? null : await captures?.findById(tenant.id, captureId);
    if (capture?.termsAccepted !== true || !capture.termsUrl || !capture.privacyUrl) {
      return err(validation('Test sales link checkout consent evidence is missing'));
    }
    await transaction.consents.record(tenant.id, {
      id: deps.ids.nextId(), tenantId: tenant.id, userId: null,
      email: checkout.email ?? checkout.metadata.memberEmail, source: 'checkout',
      termsUrl: capture.termsUrl, privacyUrl: capture.privacyUrl, acceptedAt: capture.collectedAt,
    });
    return ok({ pendingConsent: null, emailsQueued: false });
  }
  return processCapturedCheckoutConsent(tenant, event, order, deps, transaction);
};

const paymentModeMismatch = async (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  deps: StripeWebhookDeps,
): Promise<string | null> => {
  const mode = event.mode ?? 'live';
  if ((event.mode !== undefined || event.livemode !== undefined) && event.livemode !== (mode === 'live')) return 'livemode mismatch';
  const ids = event.checkoutSession !== null ? providerObjectIdsForCheckout(event) : {
    ...(event.invoice !== undefined && event.invoice !== null && event.objectId !== null ? { invoice: event.objectId } : {}),
    ...(event.invoice?.paymentIntentId == null ? {} : { paymentIntent: event.invoice.paymentIntentId }),
    ...(event.invoice?.chargeId == null ? {} : { charge: event.invoice.chargeId }),
    ...(event.adjustment?.invoiceId == null ? {} : { invoice: event.adjustment.invoiceId }),
    ...(event.adjustment?.paymentIntentId == null ? {} : { paymentIntent: event.adjustment.paymentIntentId }),
    ...(event.adjustment?.chargeId == null ? {} : { charge: event.adjustment.chargeId }),
  };
  const correlated = Object.fromEntries(Object.entries(orderProviderIdentifiers(ids)).filter(([key]) => key !== 'subscription'));
  const findOrder = async (searched: StripeMode): Promise<Order | null> =>
    Object.keys(correlated).length === 0
      ? null
      : deps.paymentRefunds.findOrderByProviderObjectIds(tenant.id, correlated, searched);
  if (await findOrder(mode === 'live' ? 'test' : 'live') !== null) return 'order mode mismatch';
  const order = mode === 'test' ? await findOrder('test') : null;
  let matched = order !== null;
  if (mode === 'test' && event.checkoutSession !== null && event.checkoutSession.metadata.tenantId !== tenant.id) return 'checkout tenant mismatch';
  if (order !== null && event.checkoutSession !== null) {
    const member = await deps.members.findById(tenant.id, order.memberId);
    if (order.productId !== event.checkoutSession.metadata.productId ||
      order.priceId !== event.checkoutSession.metadata.priceId ||
      member?.email !== normalizeEmail(event.checkoutSession.email ?? event.checkoutSession.metadata.memberEmail ?? '')) {
      return 'checkout does not match the recorded order';
    }
  }
  const subscriptionId = event.checkoutSession?.subscriptionId ?? event.invoice?.subscriptionId ?? event.subscription?.id ??
    (event.type.startsWith('customer.subscription.') ? event.objectId : null);
  if (subscriptionId != null) {
    const subscription = await deps.subscriptions.findByProviderSubscriptionId(tenant.id, subscriptionId);
    if (subscription !== null) {
      if (subscription.mode !== mode) return 'subscription mode mismatch';
      matched = true;
    }
  }
  if (mode === 'live') return null;
  if (!matched) return 'no matching test record';
  if (event.checkoutSession !== null && order?.providerObjectIds.checkoutSession !== event.objectId) {
    return 'no matching test checkout';
  }
  return null;
};

export const validateStripeWebhookTenant = (
  tenantId: string,
  event: Pick<PaymentWebhookEvent, 'tenantIds' | 'checkoutSession'>,
): 'owned' | 'foreign' => {
  if (event.tenantIds?.some((id) => id !== tenantId) ||
      (event.checkoutSession !== null && event.checkoutSession.metadata.tenantId !== tenantId)) {
    return 'foreign';
  }
  return 'owned';
};

export const validateStripeInvoiceTenant = async (
  tenantId: string,
  event: PaymentWebhookEvent,
  deps: Pick<StripeWebhookDeps, 'subscriptions' | 'paymentRefunds' | 'stripeWebhookOwnership'>,
): Promise<Result<'owned' | 'unknown' | 'foreign' | 'conflict' | 'other-mode', AppError>> => {
  const ownership = await validateStoredStripeWebhookTenant(tenantId, event, deps);
  if (ownership !== 'owned') return ok(ownership);
  const subscriptionId = event.invoice?.subscriptionId;
  const subscription = subscriptionId == null ? null :
    await deps.subscriptions.findByProviderSubscriptionId(tenantId, subscriptionId);
  if (subscription !== null && subscription.mode !== (event.mode ?? 'live')) return ok('other-mode');
  const order = subscription !== null || event.objectId === null ? null :
    await deps.paymentRefunds.findOrderByProviderObjectIds(tenantId, { invoice: event.objectId }, event.mode ?? 'live');
  return ok(subscription !== null || order !== null ? 'owned' : 'unknown');
};

export const validateStoredStripeWebhookTenant = async (
  tenantId: string,
  event: PaymentWebhookEvent,
  deps: Pick<StripeWebhookDeps, 'stripeWebhookOwnership'>,
): Promise<'owned' | 'foreign' | 'conflict'> => {
  const metadata = validateStripeWebhookTenant(tenantId, event);
  if (metadata === 'foreign') return metadata;
  const subscription = event.checkoutSession?.subscriptionId ?? event.invoice?.subscriptionId ?? event.subscription?.id ??
    (event.type.startsWith('customer.subscription.') ? event.objectId : null);
  const invoice = event.checkoutSession?.invoiceId ?? event.adjustment?.invoiceId ??
    (event.type.startsWith('invoice.') ? event.objectId : null);
  const paymentIntent = event.checkoutSession?.paymentIntentId ?? event.invoice?.paymentIntentId ?? event.adjustment?.paymentIntentId;
  const charge = event.checkoutSession?.chargeId ?? event.invoice?.chargeId ?? event.adjustment?.chargeId;
  const foreign = await deps.stripeWebhookOwnership.hasForeignOwner(tenantId, {
    ...(event.customerId == null ? {} : { customer: event.customerId }),
    ...(subscription == null ? {} : { subscription }),
    ...(invoice == null ? {} : { invoice }),
    ...(paymentIntent == null ? {} : { paymentIntent }),
    ...(charge == null ? {} : { charge }),
    ...(event.checkoutSession === null || event.objectId === null ? {} : { checkoutSession: event.objectId }),
  });
  if (!foreign) return 'owned';
  return (event.tenantIds?.length ?? 0) > 0 || event.checkoutSession !== null ? 'conflict' : 'foreign';
};

const sourceRefused = () => ok({ processed: false, sourceRefused: true } as const);

type FulfillmentResult = Result<{ processed: boolean; sourceRefused?: true }, AppError>;

export const fulfillStripeWebhook = async (
  tenant: Tenant,
  received: PaymentWebhookEvent,
  deps: StripeWebhookDeps,
  provider: 'stripe' | 'simulated' = 'stripe',
  admission?: AdmittedStripeWebhookSource,
  onConsumed?: () => void,
): Promise<FulfillmentResult> => {
  if (received.providerLookupRefused === true) return err(internal('Stripe refund verification must be retried'));
  const receivedEventId = received.id;
  const event = received.mode === 'test' ? { ...received, id: `test:${received.id}` } : received;
  const prepare = async (): Promise<(repository: ProcessedPaymentEventRepository) => Promise<Result<
    { processed: boolean } | { workerId: string; claim: Awaited<ReturnType<ProcessedPaymentEventRepository['claim']>> }, AppError
  >>> => {
    if (provider === 'stripe' && received.foreignTenant === true) return async () => ignoreForeignTenant(tenant, received, deps);
    const ownership = provider === 'stripe'
      ? await validateStoredStripeWebhookTenant(tenant.id, received, deps)
      : validateStripeWebhookTenant(tenant.id, received);
    if (ownership === 'conflict') return async () => ignoreOwnershipConflict(tenant, received, deps);
    if (ownership === 'foreign') {
      return async () => provider === 'stripe'
        ? ignoreForeignTenant(tenant, received, deps)
        : err(validation('Stripe event metadata does not match the webhook tenant'));
    }
    if (!HANDLED_EVENT_TYPES.has(received.type)) return async () => ok({ processed: false });
    if (received.type.startsWith('customer.subscription.')) {
      const subscription = received.objectId === null ? null :
        await deps.subscriptions.findByProviderSubscriptionId(tenant.id, received.objectId);
      if (subscription === null) return async () => ok({ processed: false });
    }
    const modeMismatch = await paymentModeMismatch(tenant, received, deps);
    if (modeMismatch !== null) return async () => ignorePaymentMode(tenant, received, deps, modeMismatch);
    const objectId = event.objectId;
    if (!objectId) return async () => err(validation('Payment event is missing its object id'));
    await deps.authPort.initialize();
    return async (repository) => {
      const workerId = deps.ids.nextId();
      const claimedAt = deps.clock.nowIso();
      const processedEvent: ProcessedPaymentEvent = {
        id: event.id, tenantId: tenant.id, type: event.type, objectId, processedAt: claimedAt,
      };
      return ok({ workerId, claim: await repository.claim(tenant.id, processedEvent, {
        workerId,
        now: claimedAt,
        leaseExpiresAt: new Date(Date.parse(claimedAt) + WEBHOOK_CLAIM_LEASE_MS).toISOString(),
      }) });
    };
  };
  const completePreparation = await prepare();
  const preparation = admission === undefined
    ? { admitted: true as const, value: await completePreparation(deps.processedPaymentEvents) }
    : await admission.runAdmitted(tenant.id, (tx) => completePreparation(tx.processedPaymentEvents));
  if (!preparation.admitted) return sourceRefused();
  const prepared = preparation.value;
  if (!prepared.ok) return prepared;
  if (!('claim' in prepared.value)) return ok(prepared.value);
  const { claim: claimed, workerId } = prepared.value;

  const closedFreeCheckout = async (transaction: PaymentTransactionDeps): Promise<boolean> =>
    await transaction.freeCheckoutFulfilments.lockStatus(tenant.id, receivedEventId) === 'failed';
  const recheckApplication = async (
    operation: (transaction: PaymentTransactionDeps) => Promise<Result<EventApplication, AppError>>,
  ): Promise<StripeWebhookSourceDecision<Result<EventApplication, AppError>>> => admission === undefined
    ? { admitted: true, value: await deps.paymentTransaction.run(operation, tenant.id), restrictedKey: null }
    : admission.recheckAndRun(tenant.id, (tx) => tx.paymentTransaction.run(operation, tenant.id));
  if (claimed === 'processed') {
    onConsumed?.();
    if (!CHECKOUT_SESSION_EVENT_TYPES.has(event.type)) return ok({ processed: false });
    const retry = await recheckApplication(async (transaction) => {
      if (await closedFreeCheckout(transaction)) return err(appError('conflict', FREE_CHECKOUT_FULFILMENT_CLOSED));
      const job = await transaction.checkoutConsentJobs.lockPending(tenant.id, event.objectId ?? '');
      if (job === null) return ok({ processed: false });
      const consent = await processCheckoutConsent(tenant, {
        ...event,
        checkoutSession: {
          email: job.email, subscriptionId: null, paymentIntentId: null,
          metadata: {
            tenantId: tenant.id, productId: job.productId, priceId: null,
            memberEmail: job.email, language: null, checkoutConsentCaptureId: job.captureId,
          },
        },
      }, { id: job.orderId, productId: job.productId }, {
        ...deps, ...transaction.webhookReads, surfaceOrigins: surfaceOriginsReadingFrom(deps.surfaceOrigins, transaction.webhookReads),
      }, transaction);
      if (!consent.ok) return consent;
      if (consent.value.pendingConsent === null) {
        await transaction.checkoutConsentJobs.complete(tenant.id, job.checkoutSessionId, deps.clock.nowIso());
      }
      return ok({ processed: false, emailsQueued: consent.value.emailsQueued });
    });
    if (!retry.admitted) return sourceRefused();
    const retried = retry.value;
    if (!retried.ok) {
      logPaymentFailure(tenant, event, deps, retried.error);
      return retried;
    }
    if (retried.value.emailsQueued) deps.dispatchEmail();
    return ok({ processed: retried.value.processed });
  }
  if (claimed === 'in_progress') {
    return err(appError('conflict', PAYMENT_EVENT_IN_PROGRESS));
  }

  const applyEvent = (settledCancellation?: PaymentAdjustmentCancellation) =>
    async (transactionDeps: PaymentTransactionDeps) => {
      if (await closedFreeCheckout(transactionDeps)) return err(appError('conflict', FREE_CHECKOUT_FULFILMENT_CLOSED));
      const branchDeps = {
        ...deps, ...transactionDeps.webhookReads, ...transactionDeps,
        surfaceOrigins: surfaceOriginsReadingFrom(deps.surfaceOrigins, transactionDeps.webhookReads),
      };
      if (event.mode === 'test' && event.checkoutSession !== null && event.objectId !== null
        && await transactionDeps.purchaseSmoke?.hasCheckout(tenant.id, event.objectId)
        && (event.checkoutSession.email ?? event.checkoutSession.metadata.memberEmail) !== SMOKE_TENANT_MEMBER_EMAIL) {
        return err(validation('Purchase smoke checkout must retain its synthetic buyer'));
      }
      const result: Result<EventApplication, AppError> =
        event.type === 'checkout.session.async_payment_failed'
          ? asyncPaymentFailed(tenant, event, deps)
          : CHECKOUT_SESSION_EVENT_TYPES.has(event.type)
            ? await applyCheckoutCompleted(tenant, event, provider, branchDeps)
            : event.type === 'invoice.paid' || event.type === 'invoice.payment_failed'
              ? await applyInvoiceEvent(tenant, event, branchDeps)
              : event.type === 'charge.refunded' || event.type === 'charge.dispute.created'
                ? await applyPaymentAdjustment(tenant, event, branchDeps, settledCancellation)
                : await applySubscriptionEvent(tenant, event, branchDeps);
      if (settledCancellation !== undefined && result.ok && !result.value.processed) {
        return err(appError('conflict', 'The provider cancellation could not be recorded'));
      }
      if (result.ok && (result.value.processed || result.value.consumed === true)) {
        if (result.value.processed) {
          await enqueueAutoInvoice(tenant.id, event, deps, transactionDeps);
          if (event.mode === 'test' && provider === 'stripe' && transactionDeps.purchaseSmoke !== undefined
            && (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded'
              || event.type === 'charge.refunded')) {
            const refundEvidence = event.type === 'charge.refunded' ? result.value.refundEvidence : undefined;
            const order = event.type === 'charge.refunded' ? refundEvidence?.order : result.value.paidOrder;
            const sessionId = order?.providerObjectIds['checkoutSession'];
            if (order?.mode === 'test' && sessionId !== undefined) {
              await transactionDeps.purchaseSmoke.recordAppliedEvent(tenant.id, sessionId, {
                eventId: receivedEventId, type: event.type, apiVersion: event.apiVersion ?? null,
                appliedAt: deps.clock.nowIso(),
                refundedAmountCents: event.type === 'charge.refunded' ? event.adjustment?.refund?.amountRefundedCents ?? null : null,
              }, refundEvidence?.advanceInState === undefined ? undefined : { orderId: order.id, status: refundEvidence.advanceInState });
            }
          }
        }
        await transactionDeps.processedPaymentEvents.finalize(
          tenant.id,
          event.id,
          workerId,
          () => deps.clock.nowIso(),
        );
        if (result.value.paidOrder !== undefined) {
          const consent = await processCheckoutConsent(tenant, event, result.value.paidOrder, branchDeps, transactionDeps);
          if (!consent.ok) return consent;
          return ok({
            ...result.value,
            emailsQueued: result.value.emailsQueued === true || consent.value.emailsQueued,
            ...(consent.value.pendingConsent === null ? {} : { pendingConsent: consent.value.pendingConsent }),
          });
        }
      }
      return result;
    };

  let applied: Result<EventApplication, AppError>;
  try {
    const first = await recheckApplication(applyEvent());
    if (!first.admitted) {
      await deps.processedPaymentEvents.release(tenant.id, event.id, workerId);
      return sourceRefused();
    }
    applied = first.value;
    if (applied.ok && applied.value.cancellationIntent !== undefined) {
      const intent = applied.value.cancellationIntent;
      const credential = admission === undefined || first.restrictedKey === null
        ? null : admission.secretCrypto.decrypt(first.restrictedKey);
      const canceled = admission === undefined
        ? await deps.payment.cancelSubscription(intent.input)
        : credential?.ok === true
          ? await deps.payment.cancelSubscription(intent.input, { restrictedKey: credential.value })
          : err(integrationNotConfigured('Stripe credentials are not configured'));
      if (canceled.ok) {
        if (admission === undefined) applied = await deps.paymentTransaction.run(applyEvent(intent), tenant.id);
        else {
          const settled = await admission.runAdmitted(tenant.id, (tx) => tx.paymentTransaction.run(applyEvent(intent), tenant.id), true);
          if (!settled.admitted) throw new Error('Performed Stripe cancellation could not be settled');
          applied = settled.value;
        }
      } else {
        applied = canceled;
      }
    }
  } catch (cause) {
    await deps.processedPaymentEvents.release(tenant.id, event.id, workerId);
    const error = internal(`Payment fulfillment failed: ${serializeErrorChain(cause)}`);
    logPaymentFailure(tenant, event, deps, error);
    return err(error);
  }

  if (!applied.ok) {
    logPaymentFailure(tenant, event, deps, applied.error);
    await deps.processedPaymentEvents.release(tenant.id, event.id, workerId);
    return applied;
  }
  if (applied.value.emailsQueued) deps.dispatchEmail();
  if (applied.value.refundQueued === true) deps.dispatchOrderRefunds?.();
  if (applied.value.processed && applied.value.newPaidOrder !== undefined) deps.notifyOrderPaid?.(tenant.id, applied.value.newPaidOrder);
  if (!applied.value.processed && applied.value.consumed !== true) {
    await deps.processedPaymentEvents.release(tenant.id, event.id, workerId);
  }
  if (applied.value.pendingConsent !== undefined) {
    deps.logger.error(`[checkout-consent] pending tenant=${tenant.id} event=${webhookLogIdentifier(event.id)} capture=${webhookLogIdentifier(event.checkoutSession?.metadata.checkoutConsentCaptureId ?? 'none', 'type')} error=${applied.value.pendingConsent}`);
  }
  if (applied.value.consumed === true) onConsumed?.();
  return ok({ processed: applied.value.processed });
};
