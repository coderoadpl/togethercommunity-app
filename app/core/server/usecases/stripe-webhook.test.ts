import type { CheckoutConsentCapture, CheckoutShippingSnapshot, OrderLine, CheckoutSnapshot } from '#core/domain/index.js';
import { m2mAdoptStripeSubscription } from './stripe-subscription-adoption.js';
import { memberSchema } from '#core/domain/index.js';
import { describe, expect, it, vi } from 'vitest';

import {
  ACCESS_RETAINING_ORDER_STATUSES,
  appError,
  allocateOrderLineGross,
  checkoutShippingFromStripe,
  err,
  internal,
  isSameMoment,
  newOrderStaffRefund,
  ok,
  refundCoverage,
  renderEmailOutboxPayload,
  stockCheckoutExpiry,
  tenantSettingsSchema,
  validation,
  type Member,
  type TermsConsent,
  type MemberSubscription,
  type Order,
  type OrderStaffRefund,
  type PaymentRefundCoverage,
  type ProcessedPaymentEvent,
  type Product,
  type ProductGrant,
  type ProductPrice,
  type Coupon,
  type CouponRedemption,
  type EmailOutboxPayload,
} from '#core/domain/index.js';

import { InMemoryConsentDefinitionRepository, InMemoryMarketingConsentRepository, InMemoryConsentConfirmationTokenRepository } from '../testing/marketing-fakes.js';
import { NO_CUSTOM_DOMAIN, SURFACE_SCENARIOS, type SurfaceScenario } from '../testing/surface-origin-fakes.js';
import { createOrderRefundJobFake } from '../testing/order-refund-job-fake.js';
import { createStockRepositoryFake } from '../testing/stock-fake.js';
import { createStripeWebhookSourceFake, workspaceOnlyConfigSources, workspaceOnlyPaymentSource } from '../testing/payment-source-fake.js';

import type { CheckoutConsentJob, AutoInvoiceJob, PaymentEventRejectionRepository, PaymentProvider, PaymentWebhookEvent, StripeWebhookSourcePort, StripeWebhookSourceState } from '../ports.js';
import { createLegacyCheckoutHarness, legacyTenant } from '../testing/legacy-checkout-harness.js';
import { applyStripeWebhookDelivery } from './stripe-webhook-delivery.js';
import { type StripeWebhookAdmission } from './stripe-webhook-source.js';
import { m2mEnroll } from './m2m-enroll.js';
import { fulfillEnrollment, queueEnrollmentWelcome } from './fulfill-enrollment.js';
import { FREE_CHECKOUT_FULFILMENT_CLOSED, fulfillStripeWebhook, validateStripeInvoiceTenant, type StripeWebhookDeps } from './stripe-webhook.js';
import { simulateSubscriptionCycle, simulateSubscriptionFailure } from './subscription-simulate.js';

/** Mirrors the partial unique index on processed_events: one fulfilment per object. */
const FULFILLMENT_EVENT_TYPES = new Set<string>(['checkout.session.completed', 'invoice.paid']);

const now = '1998-07-14T10:00:00.000Z';
const tenantA = {
  id: 'tenant-a', slug: 'alpha', name: 'Alpha', status: 'active', plan: 'hosted', contentVersion: 1,
} as const;

const product = (tenantId: string, overrides: Partial<Product> = {}): Product => ({
  id: 'product-1',
  tenantId,
  type: 'course',
  slug: 'course-one',
  title: 'Course One',
  description: 'Learn.',
  coverUrl: null,
  priceCents: 4900,
  currency: 'PLN',
  visibility: 'listed',
  salesChannel: 'any',
  deliveryMethod: 'pickup',
  published: true,
  accessItems: [],
  legacyId: null,
  createdAt: now,
  ...overrides,
});

const monthlyPrice = (tenantId: string): ProductPrice => ({
  id: 'price-monthly',
  tenantId,
  productId: 'product-1',
  kind: 'recurring',
  interval: 'month',
  amountCents: 2900,
  currency: 'PLN',
  active: true,
  createdAt: now,
});

const completedEvent = (overrides?: {
  id?: string;
  type?: string;
  paymentStatus?: 'paid' | 'unpaid' | 'no_payment_required';
  objectId?: string;
  tenantId?: string;
  productId?: string;
  priceId?: string;
  subscriptionId?: string;
  email?: string;
  paymentIntentId?: string | null;
  chargeId?: string;
  invoiceId?: string;
  amountTotalCents?: number;
  discountTotalCents?: number;
  couponCheckoutSessionId?: string;
  checkoutConsentCaptureId?: string;
}): PaymentWebhookEvent => ({
  id: overrides?.id ?? 'evt_1',
  type: overrides?.type ?? 'checkout.session.completed',
  objectId: overrides?.objectId ?? 'cs-1',
  checkoutSession: {
    email: overrides?.email ?? 'buyer@example.com',
    paymentStatus: overrides?.paymentStatus ?? 'paid',
    subscriptionId: overrides?.subscriptionId ?? null,
    paymentIntentId: overrides?.paymentIntentId === undefined ? 'pi-1' : overrides.paymentIntentId,
    ...(overrides?.chargeId === undefined ? {} : { chargeId: overrides.chargeId }),
    invoiceId: overrides?.invoiceId ?? null,
    amountTotalCents: overrides?.amountTotalCents ?? (overrides?.priceId === 'price-monthly' ? 2900 : 4900),
    discountTotalCents: overrides?.discountTotalCents ?? null,
    metadata: {
      tenantId: overrides?.tenantId ?? 'tenant-a',
      productId: overrides?.productId ?? 'product-1',
      priceId: overrides?.priceId ?? null,
      memberEmail: null,
      language: 'pl',
      ...(overrides?.couponCheckoutSessionId === undefined
        ? {}
        : { couponCheckoutSessionId: overrides.couponCheckoutSessionId }),
      ...(overrides?.checkoutConsentCaptureId === undefined
        ? {}
        : { checkoutConsentCaptureId: overrides.checkoutConsentCaptureId }),
    },
  },
});

const invoiceEvent = (input: {
  id: string;
  type: 'invoice.paid' | 'invoice.payment_failed';
  invoiceId: string;
  subscriptionId: string;
  periodEnd?: string;
}): PaymentWebhookEvent => ({
  id: input.id,
  type: input.type,
  objectId: input.invoiceId,
  checkoutSession: null,
  invoice: {
    subscriptionId: input.subscriptionId,
    chargeId: `ch-${input.invoiceId}`,
    paymentIntentId: `pi-${input.invoiceId}`,
    amountCents: null,
    currency: null,
    periodEnd: input.periodEnd ?? null,
  },
});

const adjustmentEvent = (input: {
  id?: string;
  type?: 'charge.refunded' | 'charge.dispute.created';
  paymentIntentId?: string;
  refund?: PaymentRefundCoverage;
} = {}): PaymentWebhookEvent => ({
  id: input.id ?? 'evt_refund',
  type: input.type ?? 'charge.refunded',
  objectId: input.id ?? 'ch-refund',
  checkoutSession: null,
  adjustment: {
    chargeId: 'ch-refund',
    paymentIntentId: input.paymentIntentId ?? 'pi-1',
    invoiceId: null,
    ...(input.refund === undefined ? {} : { refund: input.refund }),
  },
});

const subscriptionEvent = (input: {
  id: string;
  type: 'customer.subscription.updated' | 'customer.subscription.deleted';
  subscriptionId: string;
  cancelAtPeriodEnd?: boolean;
  status?: string;
  currentPeriodEnd?: string | null;
  endedAt?: string | null;
  createdAt?: string;
}): PaymentWebhookEvent => ({
  id: input.id,
  type: input.type,
  objectId: input.subscriptionId,
  ...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
  checkoutSession: null,
  subscription: {
    id: input.subscriptionId,
    status: input.status ?? null,
    cancelAtPeriodEnd: input.cancelAtPeriodEnd ?? false,
    currentPeriodEnd: input.currentPeriodEnd ?? null,
    endedAt: input.endedAt ?? null,
  },
});

const harness = (
  options: { prices?: ProductPrice[]; productType?: Product['type']; rejectPaymentCommit?: boolean; surfaces?: SurfaceScenario } = {},
) => {
  const members = new Map<string, Member>();
  const grants = new Map<string, ProductGrant>();
  const events = new Map<string, ProcessedPaymentEvent>();
  const eventClaims = new Map<string, {
    workerId: string;
    leaseExpiresAt: string;
    status: 'processing' | 'processed';
  }>();
  const orders: Order[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  const subscriptions = new Map<string, MemberSubscription>();
  const prices = options.prices ?? [{ ...monthlyPrice(tenantA.id), id: 'price-one-time', kind: 'one_time' as const, interval: null, amountCents: 4900 }];
  const sent: string[] = [];
  const enrollmentEmails: { id: string; tenantId: string | null; to: string; payload: EmailOutboxPayload }[] = [];
  const queued: { to: string; payload: EmailOutboxPayload }[] = [];
  const autoInvoiceJobs: AutoInvoiceJob[] = [];
  const refundJobs = createOrderRefundJobFake();
  const staffRefundNotes: string[] = [];
  const waitingStaffRefunds: OrderStaffRefund[] = [];
  const carrierRefundOutcomes = new Map<string, 'label_bought' | 'shipment_in_progress'>();
  const externalRefundApplied = new Set<string>();
  const refundStockReturns: { tenantId: string; orderId: string; providerEventId: string }[] = [];
  let refundKicks = 0;
  const consents: TermsConsent[] = [];
  const consentJobs: CheckoutConsentJob[] = [];
  const confirmations = new InMemoryConsentConfirmationTokenRepository();
  const marketingConsents = new InMemoryMarketingConsentRepository(confirmations);
  let sequence = 0;
  let clockNow = now;
  let refundTransitions = 0;
  const transferredRevocations: (Parameters<StripeWebhookDeps['paymentRefunds']['revokeTransferredAccess']>[1] & { tenantId: string })[] = [];
  const providerCancellations: Parameters<PaymentProvider['cancelSubscription']>[0][] = [];

  const deps: StripeWebhookDeps = {
    stripeWebhookOwnership: {
      hasForeignOwner: async (tenantId, ids) =>
        Array.from(subscriptions.values()).some((subscription) => subscription.tenantId !== tenantId &&
          subscription.providerSubscriptionId === ids.subscription) ||
        Array.from(members.values()).some((member) => member.tenantId !== tenantId &&
          ids.customer !== undefined && member.externalCustomerIds['stripe'] === ids.customer) ||
        orders.some((order) => order.tenantId !== tenantId &&
          Object.entries(ids).some(([key, value]) => order.providerObjectIds[key] === value)),
    },
    authPort: {
      initialize: async () => undefined,
      getAuthenticatedUser: async () => null,
      listSessions: async () => [],
      revokeSessions: async () => undefined,
      findUserByEmail: async () => null,
      ensureUser: async (email) => ({ userId: `user-${email}`, created: true }),
      requestMagicLink: async () => undefined,
      createEnrollmentMagicLink: async (input) => ({ url: `https://alpha.example.com/magic/${input.email}` }),
    },
    tenants: {
      findById: async () => null,
      findBySlug: async () => null,
      findSole: async () => null,
      hasAny: async () => false,
      findSettings: async () => null,
      changeSettings: async () => null,
      createTenantWithOwnerGrant: async () => {
        throw new Error('not used');
      },
    },
    members: {
      findById: async (tenantId, memberId) => {
        const member = members.get(`${tenantId}:${memberId}`);
        return member ?? null;
      },
      findByEmail: async (tenantId, email) =>
        Array.from(members.values()).find((member) => member.tenantId === tenantId && member.email === email) ?? null,
      listWithProductIds: async () => [],
      create: async (tenantId, member) => {
        members.set(`${tenantId}:${member.id}`, member);
      },
      updateEmail: async () => null,
      updateLanguage: async () => null,
      updateVideoAutoplay: async () => null,
      updateDisplayName: async () => null,
      updateDmOptOut: async () => null,
    setBanned: async () => null,
    },
    products: {
      listByTenant: async () => [],
      listPublishedByTenant: async () => [],
      findById: async (tenantId, productId) =>
        (productId === 'product-1' ? product(tenantId, { type: options.productType ?? 'course' }) : null),
      create: async () => 'created',
      updateAccessItems: async () => null,
      setPublished: async () => undefined,
      bumpContentVersion: async () => undefined,
    },
    prices: {
      listByProduct: async (tenantId, productId) =>
        prices.filter((price) => price.tenantId === tenantId && price.productId === productId),
      listActiveByProducts: async () => prices,
      findById: async (tenantId, id) =>
        prices.find((price) => price.tenantId === tenantId && price.id === id) ?? null,
      create: async () => undefined,
      setActive: async () => null,
    },
    orders: {
      completeTestCheckout: async (tenantId, order) => {
        const index = orders.findIndex((candidate) => candidate.tenantId === tenantId && candidate.id === order.id && candidate.mode === 'test' && candidate.status === 'pending');
        if (index < 0) return null;
        const completed: Order = { ...order, status: 'paid' };
        orders[index] = completed;
        return completed;
      },
      create: async (_tenantId, order) => {
        orders.push({ ...order, verificationToken: 'b'.repeat(64) });
      },
      list: async () => ({ orders: [], total: 0 }),
      revenueSince: async () => [],
      countSince: async () => 0,
      listPaidWithoutGrant: async () => [],
    },
    paymentRefunds: {
      findOrderByProviderObjectIds: async (tenantId, providerObjectIds, mode, provider) =>
        orders.find(
          (order) =>
            order.tenantId === tenantId &&
            (mode === undefined || order.mode === mode) &&
            (provider === undefined || order.provider === provider) &&
            Object.entries(providerObjectIds).some(
              ([key, value]) => order.providerObjectIds[key] === value,
            ),
        ) ?? null,
      findLatestSubscriptionOrder: async (tenantId, providerSubscriptionId, mode, exceptInvoiceId) =>
        [...orders]
          .reverse()
          .find(
            (order) =>
              order.tenantId === tenantId &&
              order.providerObjectIds['subscription'] === providerSubscriptionId &&
              (mode === undefined || order.mode === mode) &&
              (exceptInvoiceId === undefined || order.providerObjectIds['invoice'] !== exceptInvoiceId),
          ) ?? null,
      hasOtherFailedSubscriptionInvoice: async (tenantId, providerSubscriptionId, mode, paidInvoiceId) =>
        orders.some((order) => order.tenantId === tenantId && order.providerObjectIds.subscription === providerSubscriptionId &&
          order.mode === mode && order.provider === 'stripe' && order.status === 'failed' && order.providerObjectIds.invoice !== paidInvoiceId),
      listAccessRetainingOrdersForMemberProduct: async (tenantId, memberId, productId) =>
        orders.filter(
          (order) =>
            order.tenantId === tenantId &&
            order.memberId === memberId &&
            order.productId === productId &&
            ACCESS_RETAINING_ORDER_STATUSES.includes(order.status) &&
            order.cancelReason == null,
        ),
      markOrderRefunded: async (tenantId, orderId) => {
        const index = orders.findIndex(
          (order) => order.tenantId === tenantId && order.id === orderId && order.status !== 'refunded',
        );
        if (index < 0) return null;
        const current = orders[index];
        if (!current) return null;
        const refunded: Order = { ...current, status: 'refunded' };
        orders[index] = refunded;
        refundTransitions += 1;
        return refunded;
      },
      markOrderPartiallyRefunded: async (tenantId, orderId) => {
        const index = orders.findIndex(
          (order) => order.tenantId === tenantId && order.id === orderId && order.status === 'paid',
        );
        if (index < 0) return null;
        const current = orders[index];
        if (!current) return null;
        const partiallyRefunded: Order = { ...current, status: 'partially_refunded' };
        orders[index] = partiallyRefunded;
        return partiallyRefunded;
      },
      markOrderPaid: async (tenantId, orderId, references, paidAt, settlement) => {
        const index = orders.findIndex(
          (order) => order.tenantId === tenantId && order.id === orderId && order.status === 'failed',
        );
        if (index < 0) return null;
        const current = orders[index];
        if (!current) return null;
        const providerObjectIds = { ...current.providerObjectIds };
        delete providerObjectIds.paymentIntent;
        delete providerObjectIds.charge;
        const paid: Order = { ...current, ...settlement, status: 'paid', paidAt, providerObjectIds: { ...providerObjectIds, ...references } };
        orders[index] = paid;
        return paid;
      },
      attachPaymentReferences: async (tenantId, orderId, references) => {
        const index = orders.findIndex((order) => order.tenantId === tenantId && order.id === orderId);
        const current = orders[index];
        if (!current) return;
        orders[index] = { ...current, providerObjectIds: { ...references, ...current.providerObjectIds } };
      },
      revokeTransferredAccess: async (tenantId, input) => {
        transferredRevocations.push({ tenantId, ...input });
        return 0;
      },
    },
    payment: {
      cancelSubscription: async (input) => {
        providerCancellations.push(input);
        return ok({ canceled: true, alreadySettled: false });
      },
    },
    subscriptions: {
      findById: async (tenantId, id) => {
        const subscription = subscriptions.get(id);
        return subscription?.tenantId === tenantId ? subscription : null;
      },
      findByProviderSubscriptionId: async (tenantId, providerSubscriptionId) =>
        Array.from(subscriptions.values()).find(
          (subscription) =>
            subscription.tenantId === tenantId &&
            subscription.providerSubscriptionId === providerSubscriptionId,
        ) ?? null,
      listKnownProviderSubscriptionIds: async () => [],
      listForMember: async (tenantId, memberId) =>
        Array.from(subscriptions.values()).filter(
          (subscription) => subscription.tenantId === tenantId && subscription.memberId === memberId,
        ),
      create: async (_tenantId, subscription) => {
        subscriptions.set(subscription.id, subscription);
      },
      update: async (_tenantId, subscription) => {
        subscriptions.set(subscription.id, subscription);
        return subscription;
      },
      countActive: async () => 0,
    },
    grants: {
      findById: async (tenantId, grantId) => grants.get(`${tenantId}:${grantId}`) ?? null,
      findGrant: async (tenantId, memberId, productId, mode = 'live') =>
        Array.from(grants.values()).find(
          (grant) => grant.tenantId === tenantId && grant.memberId === memberId && grant.productId === productId && grant.mode === mode,
        ) ?? null,
      createGrant: async (tenantId, grant) => {
        const taken = Array.from(grants.values()).some((stored) => stored.tenantId === tenantId
          && stored.memberId === grant.memberId && stored.productId === grant.productId && stored.mode === grant.mode);
        if (taken) return false;
        grants.set(`${tenantId}:${grant.id}`, grant);
        return true;
      },
      setGrantWindow: async (tenantId, grantId, { startsAt, expiresAt, expected }) => {
        const existing = grants.get(`${tenantId}:${grantId}`);
        if (!existing) return null;
        if (expected !== undefined && (existing.memberId !== expected.memberId
          || !isSameMoment(existing.startsAt, expected.startsAt) || !isSameMoment(existing.expiresAt, expected.expiresAt))) return 'changed';
        const updated = { ...existing, startsAt, expiresAt };
        grants.set(`${tenantId}:${grantId}`, updated);
        return updated;
      },
      revokeGrant: async (tenantId, grantId, expiresAt) => {
        const existing = grants.get(`${tenantId}:${grantId}`);
        if (!existing) return null;
        const revoked = { ...existing, expiresAt };
        grants.set(`${tenantId}:${grantId}`, revoked);
        return revoked;
      },
      listForMemberWithProductNames: async () => [],
      listActiveForMember: async () => [],
      listGrantedProducts: async () => [],
    },
    processedPaymentEvents: {
      claim: async (tenantId, event, lease) => {
        const existingClaim = eventClaims.get(event.id);
        if (existingClaim?.status === 'processed') return 'processed';
        if (
          existingClaim !== undefined
          && Date.parse(existingClaim.leaseExpiresAt) > Date.parse(lease.now)
        ) {
          return 'in_progress';
        }
        for (const existing of events.values()) {
          if (
            existing.id !== event.id
            && existing.tenantId === tenantId
            && existing.objectId === event.objectId
            && existing.type === event.type
            && FULFILLMENT_EVENT_TYPES.has(event.type)
          ) {
            return eventClaims.get(existing.id)?.status === 'processed'
              ? 'processed'
              : 'in_progress';
          }
        }
        events.set(event.id, { ...event, tenantId });
        eventClaims.set(event.id, {
          workerId: lease.workerId,
          leaseExpiresAt: lease.leaseExpiresAt,
          status: 'processing',
        });
        return 'claimed';
      },
      finalize: async (_tenantId, eventId, workerId, readNow) => {
        const claim = eventClaims.get(eventId);
        if (claim?.workerId !== workerId || claim.status !== 'processing' || Date.parse(claim.leaseExpiresAt) <= Date.parse(readNow())) {
          throw new Error('Payment event claim is no longer held');
        }
        eventClaims.set(eventId, { ...claim, status: 'processed' });
      },
      release: async (_tenantId, eventId, workerId) => {
        if (eventClaims.get(eventId)?.workerId !== workerId) return;
        eventClaims.delete(eventId);
        events.delete(eventId);
      },
    },
    paymentTransaction: {
      run: async (operation) => {
        const memberSnapshot = new Map(members);
        const grantSnapshot = new Map(grants);
        const eventSnapshot = new Map(events);
        const claimSnapshot = new Map(eventClaims);
        const orderSnapshot = [...orders];
        const refundStockReturnsSnapshot = [...refundStockReturns];
        const externalRefundAppliedSnapshot = new Set(externalRefundApplied);
        const subscriptionSnapshot = new Map(subscriptions);
        const sentSnapshot = [...sent];
        const enrollmentEmailSnapshot = [...enrollmentEmails];
        const queuedSnapshot = [...queued];
        const autoInvoiceJobsSnapshot = [...autoInvoiceJobs];
        const refundJobsSnapshot = structuredClone(refundJobs.jobs);
        const refundSnapshot = refundTransitions;
        const transferredRevocationSnapshot = [...transferredRevocations];
        const consentSnapshot = [...consents];
        const marketingSnapshot = marketingConsents.snapshot();
        const confirmationSnapshot = structuredClone(confirmations.rows);
        const jobSnapshot = structuredClone(consentJobs);
        const result = await operation({
          members: deps.members,
          grants: deps.grants,
          orders: deps.orders,
          subscriptions: deps.subscriptions,
          paymentRefunds: deps.paymentRefunds,
          couponRedemptions: deps.couponRedemptions ?? {
            counts: async () => ({ total: 0, member: 0 }),
            createOrderAndClaim: async () => false,
          },
          emailOutbox: deps.emailOutbox,
          autoInvoiceJobs: {
            enqueue: async (_tenantId, job) => {
              if (autoInvoiceJobs.some((candidate) => candidate.webhookEventId === job.webhookEventId)) {
                return false;
              }
              autoInvoiceJobs.push(job);
              return true;
            },
            claimDue: async () => null,
            reschedule: async () => false,
            complete: async () => false,
          },
          orderRefundJobs: refundJobs.repository,
          orderStaffRefunds: {
            noteChargeRefunded: async (tenantId, orderId, at) => {
              staffRefundNotes.push(`${tenantId}:${orderId}:${at}`);
              return waitingStaffRefunds.filter((refund) => refund.tenantId === tenantId && refund.orderId === orderId && refund.status === 'pending');
            },
            applyExternalRefundFulfilment: async (tenantId, { orderId, providerEventId, refundSucceeded }) => {
              const index = orders.findIndex((order) => order.tenantId === tenantId && order.id === orderId);
              const current = orders[index];
              if (current === undefined) return 'order_missing';
              if (externalRefundApplied.has(orderId)) return 'already_applied';
              if (current.cancelReason != null) return 'cancelled_order';
              if (current.fulfilmentStatus !== 'to_pack') return 'not_to_pack';
              if (waitingStaffRefunds.some((refund) => refund.tenantId === tenantId && refund.orderId === orderId)) return 'staff_refund_exists';
              const carrierOutcome = carrierRefundOutcomes.get(orderId);
              if (carrierOutcome !== undefined) return carrierOutcome;
              orders[index] = { ...current, fulfilmentStatus: null };
              externalRefundApplied.add(orderId);
              if (current.mode === 'test') return 'applied';
              if (!refundSucceeded) return 'refund_success_unconfirmed';
              refundStockReturns.push({ tenantId, orderId, providerEventId });
              return 'applied';
            },
          },
          consents: {
            record: async (_tenantId, consent) => { consents.push(consent); },
            listByEmail: async (tenantId, email) => consents.filter((row) => row.tenantId === tenantId && row.email === email),
          },
          marketingConsents,
          confirmations,
          consentTransaction: { run: (nested) => deps.paymentTransaction.run(nested) },
          checkoutConsentJobs: {
            enqueue: async (tenantId, job) => {
              if (!consentJobs.some((row) => row.tenantId === tenantId && row.checkoutSessionId === job.checkoutSessionId)) consentJobs.push(job);
            },
            lockPending: async (tenantId, sessionId) => consentJobs.find((row) => row.tenantId === tenantId && row.checkoutSessionId === sessionId && row.completedAt === null) ?? null,
            complete: async (tenantId, sessionId, completedAt) => {
              const job = consentJobs.find((row) => row.tenantId === tenantId && row.checkoutSessionId === sessionId);
              if (job !== undefined) job.completedAt = completedAt;
            },
          },
          processedPaymentEvents: deps.processedPaymentEvents,
          enrollmentTransaction: deps.enrollmentTransaction,
          freeCheckoutFulfilments: { lockStatus: async () => null },
        }).catch((cause: unknown) => err(internal(String(cause))));
        if (result.ok && !options.rejectPaymentCommit) return result;
        members.clear();
        memberSnapshot.forEach((value, key) => members.set(key, value));
        grants.clear();
        grantSnapshot.forEach((value, key) => grants.set(key, value));
        events.clear();
        eventSnapshot.forEach((value, key) => events.set(key, value));
        eventClaims.clear();
        claimSnapshot.forEach((value, key) => eventClaims.set(key, value));
        orders.splice(0, orders.length, ...orderSnapshot);
        refundStockReturns.splice(0, refundStockReturns.length, ...refundStockReturnsSnapshot);
        externalRefundApplied.clear();
        externalRefundAppliedSnapshot.forEach((value) => externalRefundApplied.add(value));
        subscriptions.clear();
        subscriptionSnapshot.forEach((value, key) => subscriptions.set(key, value));
        sent.splice(0, sent.length, ...sentSnapshot);
        enrollmentEmails.splice(0, enrollmentEmails.length, ...enrollmentEmailSnapshot);
        queued.splice(0, queued.length, ...queuedSnapshot);
        autoInvoiceJobs.splice(0, autoInvoiceJobs.length, ...autoInvoiceJobsSnapshot);
        refundJobs.jobs.splice(0, refundJobs.jobs.length, ...refundJobsSnapshot);
        refundTransitions = refundSnapshot;
        transferredRevocations.splice(0, transferredRevocations.length, ...transferredRevocationSnapshot);
        consents.splice(0, consents.length, ...consentSnapshot);
        marketingConsents.restore(marketingSnapshot);
        confirmations.rows.splice(0, confirmations.rows.length, ...confirmationSnapshot);
        consentJobs.splice(0, consentJobs.length, ...jobSnapshot);
        return options.rejectPaymentCommit ? err(internal('commit rejected')) : result;
      },
    },
    enrollmentTransaction: {
      run: async (operation) => operation({
        members: deps.members,
        grants: deps.grants,
        emailOutbox: {
          hasPurchaseConfirmation: async (tenantId, { outboxId }) => enrollmentEmails.some((message) => message.tenantId === tenantId && message.id === outboxId),
          enqueue: async (message) => {
            sent.push(message.to);
            enrollmentEmails.push(message);
            return ok({ id: message.id });
          },
          deferTenant: async () => undefined,
          claimBatch: async () => ok([]),
          markSent: async () => ok(undefined),
          markFailed: async () => ok({ applied: true, redacted: false }),
        },
      }),
    },
    emailOutbox: {
      enqueue: async (message) => {
        queued.push({ to: message.to, payload: message.payload });
        return ok({ id: message.id });
      },
      deferTenant: async () => undefined,
      claimBatch: async () => ok([]),
      markSent: async () => ok(undefined),
      markFailed: async () => ok({ applied: true, redacted: false }),
    },
    dispatchEmail: () => undefined,
    dispatchOrderRefunds: () => { refundKicks += 1; },
    devMagicLinks: { findByEmail: async () => null },
    ids: { nextId: () => `id-${++sequence}` },
    consentTokens: { nextToken: () => `confirmation-${++sequence}` },
    clock: { nowIso: () => clockNow },
    surfaceOrigins: (options.surfaces ?? NO_CUSTOM_DOMAIN).origins(tenantA.id, { appBaseUrl: 'https://alpha.example.com', baseDomain: 'example.com', singleTenantMode: false }),
    exposeMagicLinks: false,
    logger: {
      error: (message: string) => { errors.push(message); },
      warn: (message: string) => {
        warnings.push(message);
      },
    },
  };

  return {
    deps,
    consents,
    consentJobs,
    errors,
    marketingConsents,
    confirmations,
    members,
    grants,
    events,
    orders,
    subscriptions,
    sent,
    enrollmentEmails,
    queued,
    autoInvoiceJobs,
    refundJobs: refundJobs.jobs,
    providerCancellations,
    warnings,
    refundTransitions: () => refundTransitions,
    transferredRevocations,
    staffRefundNotes,
    waitingStaffRefunds,
    carrierRefundOutcomes,
    refundStockReturns,
    refundKicks: () => refundKicks,
    setNow: (iso: string) => {
      clockNow = iso;
    },
  };
};

const subscribedHarness = async (surfaces?: SurfaceScenario) => {
  const h = harness({ prices: [monthlyPrice('tenant-a')], ...(surfaces === undefined ? {} : { surfaces }) });
  const checkout = await fulfillStripeWebhook(
    tenantA,
    completedEvent({ priceId: 'price-monthly', subscriptionId: 'sub-1' }),
    h.deps,
  );
  expect(checkout).toEqual({ ok: true, value: { processed: true } });
  const subscription = Array.from(h.subscriptions.values())[0];
  if (!subscription) throw new Error('checkout did not create a subscription');
  return { ...h, subscription };
};

const couponHarness = (
  options: {
    coupon?: Partial<Coupon>;
    price?: ProductPrice;
    claim?: boolean;
    session?: Partial<{
      memberEmail: string | null;
      originalCents: number;
      discountCents: number;
      finalCents: number;
      providerSessionId: string | null;
    }>;
  } = {},
) => {
  const price = options.price;
  const h = harness(price === undefined ? {} : { prices: [price] });
  const coupon: Coupon = {
    id: 'coupon-1',
    tenantId: tenantA.id,
    code: 'SAVE50',
    kind: 'percent',
    value: 50,
    scope: { kind: 'all' },
    appliesTo: 'both',
    recurringDuration: 'first_invoice',
    startsAt: null,
    endsAt: null,
    maxRedemptions: null,
    maxRedemptionsPerMember: null,
    status: 'active',
    partnerLabel: null,
    stripeCouponId: null,
    stripePromotionCodeId: null,
    createdAt: '1998-07-01T00:00:00.000Z',
    ...options.coupon,
  };
  const redemptions: CouponRedemption[] = [];
  h.deps.coupons = {
    findByCode: async () => coupon,
    findById: async () => coupon,
    cacheStripeIds: async () => coupon,
  };
  h.deps.couponCheckoutSessions = {
    create: async () => undefined,
    attachProviderSession: async () => undefined,
    findById: async () => ({
      id: 'coupon-session-1',
      tenantId: tenantA.id,
      couponId: coupon.id,
      providerSessionId:
        options.session?.providerSessionId === undefined
          ? 'cs-coupon'
          : options.session.providerSessionId,
      memberEmail: options.session?.memberEmail === undefined ? 'buyer@example.com' : options.session.memberEmail,
      productId: 'product-1',
      priceId: price?.id ?? null,
      originalCents: options.session?.originalCents ?? 4900,
      discountCents: options.session?.discountCents ?? 2450,
      finalCents: options.session?.finalCents ?? 2450,
      currency: 'PLN',
      startedAt: now,
    }),
  };
  h.deps.priceHistory = { lowestSince: async () => 4900 };
  h.deps.couponRedemptions = {
    counts: async (_tenantId, couponId, email) => ({
      total: redemptions.filter((row) => row.couponId === couponId).length,
      member: redemptions.filter(
        (row) => row.couponId === couponId && row.email === email,
      ).length,
    }),
    createOrderAndClaim: async (_tenantId, input) => {
      if (options.claim === false) return false;
      const claimed = redemptions.filter((row) => row.couponId === input.redemption.couponId);
      if (input.maxRedemptions !== null && claimed.length >= input.maxRedemptions) return false;
      const perMember = claimed.filter((row) => row.email === input.redemption.email).length;
      if (
        input.maxRedemptionsPerMember !== null
        && perMember >= input.maxRedemptionsPerMember
      ) {
        return false;
      }
      if (h.orders.some((order) => order.id === input.order.id)) return false;
      h.orders.push({ ...input.order, verificationToken: 'b'.repeat(64) });
      redemptions.push(input.redemption);
      return true;
    },
  };
  const transaction = h.deps.paymentTransaction;
  h.deps.paymentTransaction = {
    run: async (operation) => {
      const snapshot = structuredClone(redemptions);
      const result = await transaction.run(operation);
      if (!result.ok) redemptions.splice(0, redemptions.length, ...snapshot);
      return result;
    },
  };
  return { ...h, coupon, redemptions };
};

const fullDiscountCheckout = (input: { legacySnapshot?: boolean; replacedPrice?: boolean; oneTime?: boolean } = {}) => {
  const price: ProductPrice = { ...monthlyPrice(tenantA.id), active: input.replacedPrice !== true,
    ...(input.oneTime === true ? { kind: 'one_time', interval: null } : {}) };
  const h = couponHarness({
    price,
    coupon: { value: 100, appliesTo: price.kind === 'recurring' ? 'recurring' : 'one_time', recurringDuration: 'first_invoice' },
    session: { originalCents: 2900, discountCents: 2900, finalCents: 0 },
  });
  const line: OrderLine = {
    productId: 'product-1', name: 'Membership', productType: 'membership',
    grossCents: 2900, netCents: 2900, vatRate: 'exempt', vatCents: 0, vatExemptionBasis: null, issuedCount: null,
    ...(input.legacySnapshot === true ? {} : { priceId: price.id }),
  };
  h.deps.checkoutSnapshots = {
    create: async () => undefined,
    attachProviderSession: async () => undefined, findByProviderSession: async () => null,
    findById: async () => ({ id: 'snapshot-subscription', tenantId: tenantA.id, salesLinkId: null,
      lines: [line], currency: 'PLN', createdAt: now, providerSessionId: 'cs-coupon' }),
  };
  const event = completedEvent({ objectId: 'cs-coupon', priceId: price.id,
    ...(input.oneTime === true ? {} : { subscriptionId: 'sub-full-discount' }),
    invoiceId: 'in-free-first', paymentStatus: 'no_payment_required', amountTotalCents: 0,
    discountTotalCents: 2900, couponCheckoutSessionId: 'coupon-session-1' });
  if (event.checkoutSession === null) throw new Error('Missing checkout session fixture');
  event.checkoutSession.metadata.checkoutSnapshotId = 'snapshot-subscription';
  return { ...h, event, line, price };
};

const consentHarness = async () => {
  const h = harness({ prices: [monthlyPrice(tenantA.id)] });
  h.deps.tenants.findSettings = async () => ({
    name: 'Acme', socialLinks: [], signInNotice: { enabled: false, text: '' }, billingPortalUrl: null,
    bunnyStreamLibraryId: null, bunnyStreamCdnHostname: null,
    logoUrl: null, logoDarkUrl: null, accentColor: null, accentLight: null, faviconUrl: null,
    ogTitle: null, ogDescription: null, ogImageUrl: null,
    supportEmail: null, supportUrl: null, defaultHomeSpaceId: null,
    termsUrl: 'https://acme.example/terms', privacyUrl: 'https://acme.example/privacy',
  });
  const definitions = new InMemoryConsentDefinitionRepository();
  await definitions.create(tenantA.id, {
    id: 'news', tenantId: tenantA.id, key: 'news', kind: 'optional_marketing',
    channel: 'email', doubleOptIn: true, status: 'active',
    documentRef: { mode: 'url', url: 'https://acme.example/news' },
    createdAt: now, updatedAt: now,
  }, {
    id: 'news-v1', tenantId: tenantA.id, definitionId: 'news', version: 1,
    label: 'News', documentVersionRef: { mode: 'url', url: 'https://acme.example/news' },
    createdAt: now, createdBy: null,
  });
  h.deps.marketing = { definitions };
  h.deps.checkoutConsentCaptures = {
    create: async () => undefined,
    findById: async () => ({
      termsAccepted: true, selectedDefinitionIds: ['news'], attachedDefinitionIds: ['news'],
      collectedAt: now, confirmationBaseUrl: 'https://acme.example/marketing/confirm',
    }),
  };
  return { ...h, definitions };
};

const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const expectIgnoredLog = (h: { warnings: string[]; errors: string[] }, eventId: string, conflict: boolean): void => {
  const line = `[stripe-webhook] ignored tenant=${tenantA.id} event=${eventId} reason=${conflict ? 'ownership conflict' : 'foreign tenant'}`;
  expect(conflict ? h.errors : h.warnings).toEqual([line]);
  expect(conflict ? h.warnings : h.errors).toEqual([]);
};

describe('fulfillStripeWebhook', () => {
  it('dispatches once after the checkout payment transaction resolves', async () => {
    const h = await consentHarness();
    const calls: string[] = [];
    const transaction = h.deps.paymentTransaction;
    const commitReached = deferred();
    const allowCommit = deferred();
    let depth = 0;
    h.deps.paymentTransaction = {
      run: async (operation) => {
        depth += 1;
        const result = await transaction.run(operation);
        depth -= 1;
        if (depth === 0) {
          commitReached.resolve();
          await allowCommit.promise;
          calls.push('committed');
        }
        return result;
      },
    };
    const dispatch = vi.spyOn(h.deps, 'dispatchEmail').mockImplementation(() => {
      calls.push('dispatch');
    });
    const fulfilled = fulfillStripeWebhook(tenantA,
      completedEvent({ checkoutConsentCaptureId: 'capture-consent' }), h.deps);

    await commitReached.promise;
    expect(h.enrollmentEmails).toHaveLength(1);
    expect(h.queued).toHaveLength(1);
    expect(dispatch).not.toHaveBeenCalled();
    allowCommit.resolve();
    expect(await fulfilled).toEqual(ok({ processed: true }));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['committed', 'dispatch']);

    expect(await fulfillStripeWebhook(tenantA,
      completedEvent({ checkoutConsentCaptureId: 'capture-consent' }), h.deps)).toEqual(ok({ processed: false }));
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('fails and leaves a paid checkout retryable when its persisted order is missing', async () => {
    const h = await consentHarness();
    const event = completedEvent({ checkoutConsentCaptureId: 'capture-consent' });
    const findOrder = vi.spyOn(h.deps.paymentRefunds, 'findOrderByProviderObjectIds').mockResolvedValue(null);
    const enqueue = vi.spyOn(h.deps.emailOutbox, 'enqueue');
    const enqueueEnrollmentEmail = vi.fn();
    const enrollmentTransaction = h.deps.enrollmentTransaction;
    h.deps.enrollmentTransaction = {
      run: (operation) => enrollmentTransaction.run((repositories) => operation({
        ...repositories,
        emailOutbox: {
          ...repositories.emailOutbox,
          enqueue: (message) => {
            enqueueEnrollmentEmail(message);
            return repositories.emailOutbox.enqueue(message);
          },
        },
      })),
    };
    const dispatch = vi.spyOn(h.deps, 'dispatchEmail');
    const finalize = vi.spyOn(h.deps.processedPaymentEvents, 'finalize');

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(err(internal('Paid checkout order is missing')));
    expect(findOrder).toHaveBeenCalledWith(tenantA.id, { checkoutSession: event.objectId }, 'live', 'stripe');
    expect(enqueueEnrollmentEmail).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(finalize).not.toHaveBeenCalled();
    expect(h.autoInvoiceJobs).toHaveLength(0);
    expect(h.orders).toHaveLength(0);
    expect(h.events.size).toBe(0);

    findOrder.mockRestore();
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
  });

  it('does not dispatch when the payment transaction rejects after queuing email', async () => {
    const h = harness();
    const transaction = h.deps.paymentTransaction;
    h.deps.paymentTransaction = {
      run: async (operation) => {
        await transaction.run(operation);
        expect(h.enrollmentEmails).toHaveLength(1);
        throw new Error('Payment commit failed');
      },
    };
    const dispatch = vi.spyOn(h.deps, 'dispatchEmail');

    expect(await fulfillStripeWebhook(tenantA, completedEvent(), h.deps)).toMatchObject({
      ok: false, error: { code: 'internal' },
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each(['invoice.payment_failed', 'customer.subscription.deleted'] as const)(
    'dispatches the %s notice after the payment transaction resolves', async (type) => {
      const h = await subscribedHarness();
      const calls: string[] = [];
      const transaction = h.deps.paymentTransaction;
      h.deps.paymentTransaction = {
        run: async (operation) => {
          const result = await transaction.run(operation);
          calls.push('committed');
          return result;
        },
      };
      const dispatch = vi.spyOn(h.deps, 'dispatchEmail').mockImplementation(() => {
        calls.push('dispatch');
      });
      const event = type === 'invoice.payment_failed'
        ? invoiceEvent({ id: 'evt-notice', type, invoiceId: 'in-notice', subscriptionId: 'sub-1' })
        : subscriptionEvent({ id: 'evt-notice', type, subscriptionId: 'sub-1' });

      expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
      expect(h.queued).toHaveLength(1);
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(calls).toEqual(['committed', 'dispatch']);
    },
  );

  it.each(['none', 'terms', 'confirmation-email'] as const)('records checkout consent exactly once after duplicate delivery (failure: %s)', async (failurePoint) => {
    const h = await consentHarness();
    const transaction = h.deps.paymentTransaction;
    let shouldFail = failurePoint !== 'none';
    let finalized = false;
    h.deps.paymentTransaction = {
      run: (operation) => transaction.run((repositories) => operation({
        ...repositories,
        processedPaymentEvents: {
          ...repositories.processedPaymentEvents,
          finalize: async (...args) => {
            await repositories.processedPaymentEvents.finalize(...args);
            finalized = true;
          },
        },
        emailOutbox: {
          ...repositories.emailOutbox,
          enqueue: async (message) => {
            const result = await repositories.emailOutbox.enqueue(message);
            if (shouldFail && failurePoint === 'confirmation-email' && message.payload.kind === 'marketing-consent-confirmation') {
              expect(h.marketingConsents.snapshot()).toHaveLength(1);
              expect(h.confirmations.rows).toHaveLength(1);
              return err(internal('Confirmation outbox unavailable'));
            }
            return result;
          },
        },
        consents: {
          ...repositories.consents,
          record: async (tenantId, consent) => {
            expect(finalized).toBe(true);
            if (shouldFail && failurePoint === 'terms') throw new Error('Consent storage unavailable after finalization');
            await repositories.consents.record(tenantId, consent);
          },
        },
      }).catch(() => err(internal('Consent transaction failed')))),
    };
    const event = completedEvent({ id: 'evt_consent', checkoutConsentCaptureId: 'capture-consent' });
    if (failurePoint !== 'none') {
      expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toMatchObject({ ok: false });
      expect(h.events.size).toBe(0);
      expect(h.orders).toHaveLength(0);
      expect(h.consents).toHaveLength(0);
      expect(h.marketingConsents.snapshot()).toHaveLength(0);
      expect(h.confirmations.rows).toHaveLength(0);
      expect(h.queued).toHaveLength(0);
      expect(h.consentJobs).toHaveLength(0);
      expect(h.errors).toEqual([expect.stringContaining('tenant=tenant-a event=evt_consent capture=capture-consent')]);
      expect(h.autoInvoiceJobs).toHaveLength(0);
      shouldFail = false;
      finalized = false;
    }
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
    expect(h.orders).toHaveLength(1);
    expect(h.consents).toHaveLength(1);
    expect(await h.marketingConsents.listByEmail(tenantA.id, 'buyer@example.com')).toHaveLength(1);
    expect(h.confirmations.rows).toHaveLength(1);
    expect(h.confirmations.rows[0]?.token).toMatch(/^confirmation-/);
    expect(h.queued.filter((message) => message.payload.kind === 'marketing-consent-confirmation')).toHaveLength(1);
  });

  it.each(['legal-config-change', 'missing-capture', 'missing-marketing'] as const)(
    'preserves paid access and pending consent on permanent %s failures', async (failure) => {
      const h = await consentHarness();
      const captures = h.deps.checkoutConsentCaptures;
      if (captures === undefined) throw new Error('Missing capture fixture');
      let repaired = false;
      h.deps.checkoutConsentCaptures = {
        ...captures,
        findById: async (tenantId, captureId) => {
          if (failure === 'missing-capture' && !repaired) return null;
          const capture = await captures.findById(tenantId, captureId);
          if (capture === null) return null;
          return {
            ...capture,
            termsAccepted: failure !== 'legal-config-change',
            selectedDefinitionIds: ['news'],
            attachedDefinitionIds: ['news', 'missing'],
          };
        },
      };
      if (failure === 'missing-marketing') delete h.deps.marketing;
      const event = completedEvent({
        type: 'checkout.session.async_payment_succeeded',
        id: 'evt_pending', checkoutConsentCaptureId: 'capture-pending',
        priceId: 'price-monthly', subscriptionId: 'sub-pending',
      });
      expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
      expect(h.members.size).toBe(1);
      expect(h.grants.size).toBe(1);
      expect(h.orders).toHaveLength(1);
      expect(h.subscriptions.size).toBe(1);
      expect(h.autoInvoiceJobs).toHaveLength(1);
      expect(h.consents).toHaveLength(0);
      expect(h.marketingConsents.snapshot()).toHaveLength(0);
      expect(h.confirmations.rows).toHaveLength(0);
      expect(h.queued.filter((message) => message.payload.kind === 'marketing-consent-confirmation')).toHaveLength(0);
      expect(h.consentJobs).toMatchObject([{ captureId: 'capture-pending', completedAt: null }]);
      expect(h.errors).toEqual([expect.stringContaining('[checkout-consent] pending tenant=tenant-a event=evt_pending capture=capture-pending')]);
      expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
      expect(h.consentJobs).toHaveLength(1);
      if (failure === 'legal-config-change') {
        expect(h.consentJobs[0]?.completedAt).toBeNull();
        return;
      }
      repaired = true;
      h.deps.marketing = { definitions: h.definitions };
      expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
      expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
      expect(h.consentJobs[0]?.completedAt).toBe(now);
      expect(h.consents).toHaveLength(1);
      expect(h.marketingConsents.snapshot()).toHaveLength(1);
      expect(h.confirmations.rows).toHaveLength(1);
      expect(h.queued.filter((message) => message.payload.kind === 'marketing-consent-confirmation')).toHaveLength(1);
      expect(h.orders).toHaveLength(1);
      expect(h.autoInvoiceJobs).toHaveLength(1);
    },
  );

  it('completes paid checkout and valid consents when a selected stored definition is missing', async () => {
    const h = await consentHarness();
    const captures = h.deps.checkoutConsentCaptures;
    if (captures === undefined) throw new Error('Missing capture fixture');
    h.deps.checkoutConsentCaptures = { ...captures, findById: async (tenantId, captureId) => {
      const capture = await captures.findById(tenantId, captureId);
      return capture === null ? null : { ...capture, selectedDefinitionIds: ['missing', 'news'], attachedDefinitionIds: ['missing', 'news'] };
    } };
    const event = completedEvent({
      type: 'checkout.session.async_payment_succeeded', id: 'evt_valid_consent',
      checkoutConsentCaptureId: 'capture-valid', priceId: 'price-monthly', subscriptionId: 'sub-valid',
    });
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.members.size).toBe(1);
    expect(h.grants.size).toBe(1);
    expect(h.orders).toHaveLength(1);
    expect(h.subscriptions.size).toBe(1);
    expect(h.autoInvoiceJobs).toHaveLength(1);
    expect(h.consents).toHaveLength(1);
    expect(h.marketingConsents.snapshot()).toMatchObject([{ definitionId: 'news' }]);
    expect(h.confirmations.rows).toHaveLength(1);
    expect(h.queued.filter((message) => message.payload.kind === 'marketing-consent-confirmation')).toHaveLength(1);
    expect(h.consentJobs).toEqual([]);
    expect(h.errors).toEqual([]);
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
    expect(h.orders).toHaveLength(1);
    expect(h.consents).toHaveLength(1);
    expect(h.marketingConsents.snapshot()).toHaveLength(1);
    expect(h.confirmations.rows).toHaveLength(1);
    expect(h.consentJobs).toEqual([]);
  });

  it('limits unsafe consent marker identifiers without changing stored event ids', async () => {
    const h = await consentHarness();
    delete h.deps.marketing;
    const event = completedEvent({ id: 'evt_bad\n\u001b', checkoutConsentCaptureId: 'capture-pending' });
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.errors).toEqual([expect.stringContaining('[checkout-consent] pending tenant=tenant-a event=invalid capture=capture-pending')]);
    expect(h.errors[0]?.split('\n')).toHaveLength(1);
    expect(h.consentJobs).toMatchObject([{ webhookEventId: event.id }]);
  });

  it.each([['cs_normal', 'cs_normal'], ['cs_bad\n', 'invalid']])('limits unsafe checkout identifiers in the fulfilled test marker (%j)', async (checkoutId, loggedId) => {
    const { h, event } = await testCheckout();
    const pending = h.orders.find((order) => order.id === 'test-order');
    if (pending === undefined) throw new Error('Missing test order fixture');
    pending.providerObjectIds = { checkoutSession: checkoutId };
    event.objectId = checkoutId;
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.warnings).toEqual([`[stripe-test] fulfilled tenant=tenant-a checkout=${loggedId}; member email suppressed`]);
    expect(h.warnings[0]?.split('\n')).toHaveLength(1);
    expect(h.orders.find((row) => row.id === 'test-order')).toMatchObject({ status: 'paid', providerObjectIds: { checkoutSession: checkoutId } });
  });

  it.each([['cs_normal', 'cs_normal'], ['cs_bad\n', 'invalid']])('limits unsafe checkout identifiers in the async failure marker (%j)', async (checkoutId, loggedId) => {
    const h = harness();
    const event = completedEvent({ type: 'checkout.session.async_payment_failed', objectId: checkoutId });
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.warnings).toEqual([`[stripe-webhook] tenant=tenant-a event=evt_1 checkout=${loggedId} async payment failed`]);
    expect(h.warnings[0]?.split('\n')).toHaveLength(1);
  });

  it('limits unsafe pending consent capture identifiers without changing stored captures', async () => {
    const h = await consentHarness();
    delete h.deps.marketing;
    const captureId = 'capture_bad\n\u001b';
    const event = completedEvent({ checkoutConsentCaptureId: captureId });
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.errors).toEqual([expect.stringContaining('[checkout-consent] pending tenant=tenant-a event=evt_1 capture=invalid')]);
    expect(h.errors[0]?.split('\n')).toHaveLength(1);
    expect(h.consentJobs).toMatchObject([{ captureId }]);
  });

  it('limits unsafe failure capture identifiers and keeps error messages inside the serialized chain', async () => {
    const h = await consentHarness();
    const transaction = h.deps.paymentTransaction;
    const failure = internal('Consent unavailable\nforged=field\u001b');
    h.deps.paymentTransaction = {
      run: (operation) => transaction.run((repositories) => operation({
        ...repositories,
        consents: { ...repositories.consents, record: async () => { throw failure; } },
      }).catch(() => err(failure))),
    };
    const event = completedEvent({ checkoutConsentCaptureId: 'capture_bad\n\u001b' });
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(err(failure));
    expect(h.errors).toEqual([expect.stringContaining('[stripe-webhook] tenant=tenant-a event=evt_1 capture=invalid error=internal:failure chain=')]);
    expect(h.errors[0]?.split('\n')).toHaveLength(1);
    expect(h.errors[0]).toContain('Consent unavailable\\nforged=field\\u001b');
  });

  it('keeps pending consent unchanged when the duplicate delivery source is refused', async () => {
    const h = await consentHarness();
    delete h.deps.marketing;
    const event = { ...completedEvent({ id: 'evt_pending_source', checkoutConsentCaptureId: 'capture-pending-source' }), mode: 'live' as const, livemode: true };
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    h.deps.marketing = { definitions: h.definitions };
    const { secretCrypto, tenantSecrets } = createLegacyCheckoutHarness().checkoutDeps;
    if (secretCrypto === undefined) throw new Error('Missing secret crypto fixture');
    const resolve = vi.fn(async () => undefined);
    const deps = { ...h.deps, tenantSecrets, paymentEventRejections: {
      recordSourceRefusal: async () => undefined,
      record: async () => { throw new Error('Unexpected rejection'); }, resolve, listUnresolved: async () => [],
    } };
    const read = vi.fn<StripeWebhookSourcePort['read']>().mockResolvedValue(null).mockResolvedValueOnce({
      organizationId: null, source: 'workspace', latestSwitch: null, credentialDigest: '', observedAt: now,
    });
    const admission: StripeWebhookAdmission = { endpoint: { kind: 'workspace' }, mode: 'live', secretCrypto,
      stripeWebhookSource: createStripeWebhookSourceFake(() => deps, read),
    };
    expect(await applyStripeWebhookDelivery(tenantA, event, admission, deps)).toEqual(ok({ received: true, processed: false }));
    expect(h.consentJobs).toMatchObject([{ completedAt: null }]);
    expect(h.consents).toHaveLength(0);
    expect(resolve).not.toHaveBeenCalled();
    expect(h.errors.at(-1)).toBe(`[stripe-webhook] inherited-source tenant=${tenantA.id} mode=live event=evt_pending_source type=${event.type}`);
  });

  it('retries pending consent after an outbox failure without rolling back paid access or duplicating consent', async () => {
    const h = await consentHarness();
    delete h.deps.marketing;
    const event = completedEvent({ id: 'evt_pending_retry', checkoutConsentCaptureId: 'capture-pending-retry' });
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    const paidOrders = structuredClone(h.orders);
    const invoiceJobs = structuredClone(h.autoInvoiceJobs);
    const paymentEvents = structuredClone(h.events);
    h.deps.marketing = { definitions: h.definitions };
    const transaction = h.deps.paymentTransaction;
    let failEnqueue = true;
    h.deps.paymentTransaction = {
      run: (operation) => transaction.run((repositories) => operation({
        ...repositories,
        emailOutbox: {
          ...repositories.emailOutbox,
          enqueue: async (message) => {
            const queued = await repositories.emailOutbox.enqueue(message);
            if (failEnqueue && message.payload.kind === 'marketing-consent-confirmation') {
              expect(h.marketingConsents.snapshot()).toHaveLength(1);
              expect(h.confirmations.rows).toHaveLength(1);
              return err(internal('Confirmation outbox unavailable during replay'));
            }
            return queued;
          },
        },
      })),
    };
    const dispatch = vi.spyOn(h.deps, 'dispatchEmail');

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(h.orders).toEqual(paidOrders);
    expect(h.autoInvoiceJobs).toEqual(invoiceJobs);
    expect(h.events).toEqual(paymentEvents);
    expect(h.members.size).toBe(1);
    expect(h.grants.size).toBe(1);
    expect(h.consentJobs).toMatchObject([{ completedAt: null }]);
    expect(h.consents).toHaveLength(0);
    expect(h.marketingConsents.snapshot()).toHaveLength(0);
    expect(h.confirmations.rows).toHaveLength(0);
    expect(h.queued.filter((message) => message.payload.kind === 'marketing-consent-confirmation')).toHaveLength(0);
    expect(h.errors.at(-1)).toBe('[stripe-webhook] tenant=tenant-a event=evt_pending_retry capture=capture-pending-retry error=internal:failure chain=[{"name":"Error","message":"Confirmation outbox unavailable during replay","code":"internal"}]');
    expect(dispatch).not.toHaveBeenCalled();

    failEnqueue = false;
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(h.consentJobs).toMatchObject([{ completedAt: now }]);
    expect(h.consents).toHaveLength(1);
    expect(h.marketingConsents.snapshot()).toHaveLength(1);
    expect(h.confirmations.rows).toHaveLength(1);
    expect(h.queued.filter((message) => message.payload.kind === 'marketing-consent-confirmation')).toHaveLength(1);
    expect(h.orders).toEqual(paidOrders);
    expect(h.autoInvoiceJobs).toEqual(invoiceJobs);
    expect(h.events).toEqual(paymentEvents);
  });

  it.each([
    { choice: {}, expected: undefined, withBilling: false },
    { choice: {}, expected: true, withBilling: true },
    { choice: { invoiceRequested: false }, expected: false, withBilling: false },
    { choice: { invoiceRequested: true }, expected: true, withBilling: true },
  ])('records the invoice choice from hosted checkout ($choice, billing $withBilling)', async ({ choice, expected, withBilling }) => {
    const h = harness();
    const billing = {
      nip: '5555555555',
      companyName: 'Acme sp. z o.o.',
      address: 'Prosta 1',
      postalCode: '00-001',
      city: 'Warszawa',
      country: 'PL',
    };
    h.deps.checkoutConsentCaptures = {
      create: async () => undefined,
      findById: async (_tenantId, id) =>
        id === 'capture-1'
          ? {
              termsAccepted: true,
              selectedDefinitionIds: [],
              attachedDefinitionIds: [],
              collectedAt: now,
              confirmationBaseUrl: 'https://alpha.example.com/marketing/confirm',
              ...choice,
              ...(withBilling ? { billing } : {}),
            }
          : null,
    };

    expect(
      await fulfillStripeWebhook(
        tenantA,
        completedEvent({ checkoutConsentCaptureId: 'capture-1' }),
        h.deps,
      ),
    ).toMatchObject({ ok: true, value: { processed: true } });
    expect(h.orders[0]?.billing).toEqual(withBilling ? billing : null);
    if (expected === undefined) expect(h.orders[0]).not.toHaveProperty('invoiceRequested');
    else expect(h.orders[0]).toHaveProperty('invoiceRequested', expected);
  });

  it('waits for the async payment before granting access on an unpaid session', async () => {
    const h = harness();

    const unpaid = await fulfillStripeWebhook(
      tenantA,
      completedEvent({ paymentStatus: 'unpaid' }),
      h.deps,
    );

    expect(unpaid).toEqual({ ok: true, value: { processed: false } });
    expect(h.orders).toEqual([]);
    expect(h.grants.size).toBe(0);
    expect(h.autoInvoiceJobs).toEqual([]);

    const succeeded = await fulfillStripeWebhook(
      tenantA,
      completedEvent({ id: 'evt-async', type: 'checkout.session.async_payment_succeeded' }),
      h.deps,
    );

    expect(succeeded).toEqual({ ok: true, value: { processed: true } });
    expect(h.orders).toMatchObject([{ status: 'paid', paidAt: now }]);
    expect(h.grants.size).toBe(1);
    expect(h.autoInvoiceJobs).toHaveLength(1);
  });

  it('leaves no trace of a failed async payment', async () => {
    const h = harness();

    const failed = await fulfillStripeWebhook(
      tenantA,
      completedEvent({
        id: 'evt_async_failed',
        type: 'checkout.session.async_payment_failed',
        paymentStatus: 'unpaid',
      }),
      h.deps,
    );

    expect(failed).toEqual({ ok: true, value: { processed: true } });
    expect(h.orders).toEqual([]);
    expect(h.grants.size).toBe(0);
    expect(h.autoInvoiceJobs).toEqual([]);
    expect(h.warnings).toEqual([expect.stringContaining('evt_async_failed')]);
  });

  it('refuses a paid checkout without an amount or captured price evidence', async () => {
    const h = harness();
    const event = completedEvent();
    if (event.checkoutSession === null) throw new Error('Missing checkout session fixture');
    event.checkoutSession.amountTotalCents = null;

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual({
      ok: false, error: { code: 'validation', message: 'Checkout total is missing' },
    });
    expect(h.orders).toEqual([]);
    expect(h.grants.size).toBe(0);
    expect(h.sent).toEqual([]);
    expect(h.autoInvoiceJobs).toEqual([]);
  });

  it('fulfills a session that required no payment', async () => {
    const h = harness({ prices: [{ ...monthlyPrice(tenantA.id), kind: 'one_time', interval: null, amountCents: 0 }] });

    const fulfilled = await fulfillStripeWebhook(
      tenantA,
      completedEvent({ paymentStatus: 'no_payment_required', amountTotalCents: 0 }),
      h.deps,
    );

    expect(fulfilled).toEqual({ ok: true, value: { processed: true } });
    expect(h.orders).toMatchObject([{ status: 'paid', amountCents: 0 }]);
    expect(h.grants.size).toBe(1);
  });

  it('honors checkout-time expiry, records one redemption, and stays idempotent', async () => {
    const h = harness();
    const coupon: Coupon = {
      id: 'coupon-1',
      tenantId: tenantA.id,
      code: 'SAVE50',
      kind: 'percent',
      value: 50,
      scope: { kind: 'all' },
      appliesTo: 'both',
      recurringDuration: 'first_invoice',
      startsAt: null,
      endsAt: '1998-07-15T00:00:00.000Z',
      maxRedemptions: 1,
      maxRedemptionsPerMember: 1,
      status: 'active',
      partnerLabel: null,
      stripeCouponId: null,
      stripePromotionCodeId: null,
      createdAt: '1998-07-01T00:00:00.000Z',
    };
    const redemptions: CouponRedemption[] = [];
    h.deps.coupons = {
      findByCode: async () => coupon,
      findById: async () => coupon,
      cacheStripeIds: async () => coupon,
    };
    h.deps.couponCheckoutSessions = {
      create: async () => undefined,
      attachProviderSession: async () => undefined,
      findById: async () => ({
        id: 'coupon-session-1',
        tenantId: tenantA.id,
        couponId: coupon.id,
        providerSessionId: 'cs-coupon',
        memberEmail: 'buyer@example.com',
        productId: 'product-1',
        priceId: null,
        originalCents: 4900,
        discountCents: 2450,
        finalCents: 2450,
        currency: 'PLN',
        startedAt: '1998-07-14T10:00:00.000Z',
      }),
    };
    h.deps.priceHistory = { lowestSince: async () => 4900 };
    h.deps.couponRedemptions = {
      counts: async (_tenantId, couponId, email) => ({
        total: redemptions.filter((row) => row.couponId === couponId).length,
        member: redemptions.filter(
          (row) => row.couponId === couponId && row.email === email,
        ).length,
      }),
      createOrderAndClaim: async (_tenantId, input) => {
        if (redemptions.length >= 1) return false;
        h.orders.push(input.order);
        redemptions.push(input.redemption);
        return true;
      },
    };
    h.setNow('1998-07-16T10:00:00.000Z');
    h.deps.checkoutConsentCaptures = {
      create: async () => undefined,
      findById: async () => ({ invoiceRequested: true, termsAccepted: true, selectedDefinitionIds: [], attachedDefinitionIds: [],
        collectedAt: now, confirmationBaseUrl: 'https://alpha.example.com/marketing/confirm' }),
    };
    const event = completedEvent({
      checkoutConsentCaptureId: 'coupon-capture',
      id: 'event-coupon',
      amountTotalCents: 2450,
      objectId: 'cs-coupon',
      couponCheckoutSessionId: 'coupon-session-1',
    });

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual({
      ok: true,
      value: { processed: true },
    });
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual({
      ok: true,
      value: { processed: false },
    });
    expect(h.orders).toMatchObject([
      { amountCents: 2450, discountCents: 2450, couponId: coupon.id, invoiceRequested: true },
    ]);
    expect(redemptions).toHaveLength(1);
  });

  it('does not commit coupon accounting until enrollment fulfillment succeeds', async () => {
    const h = couponHarness();
    const transaction = h.deps.enrollmentTransaction;
    let attempts = 0;
    h.deps.enrollmentTransaction = {
      run: async (operation) => {
        attempts += 1;
        if (attempts === 1) return err(validation('outbox unavailable'));
        return transaction.run(operation);
      },
    };
    const event = completedEvent({
      id: 'event-coupon-retry',
      objectId: 'cs-coupon',
      couponCheckoutSessionId: 'coupon-session-1',
    });

    expect((await fulfillStripeWebhook(tenantA, event, h.deps)).ok).toBe(false);
    expect(h.orders).toHaveLength(0);
    expect(h.redemptions).toHaveLength(0);
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual({
      ok: true,
      value: { processed: true },
    });
    expect(h.orders).toHaveLength(1);
    expect(h.redemptions).toHaveLength(1);
  });

  it.each([
    { name: 'archived after checkout', coupon: { status: 'archived' as const }, claim: true },
    { name: 'limit consumed during payment', coupon: {}, claim: false },
  ])('fulfills a captured payment without attribution when the coupon is $name', async (scenario) => {
    const h = couponHarness({ coupon: scenario.coupon, claim: scenario.claim });
    const event = completedEvent({
      id: `event-${scenario.name}`,
      objectId: 'cs-coupon',
      couponCheckoutSessionId: 'coupon-session-1',
      amountTotalCents: 2450,
      discountTotalCents: 2450,
    });

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual({
      ok: true,
      value: { processed: true },
    });
    expect(h.grants.size).toBe(1);
    expect(h.orders).toMatchObject([
      { amountCents: 2450, discountCents: 2450, couponId: null },
    ]);
    expect(h.redemptions).toHaveLength(0);
  });

  it('refuses a free coupon checkout once the redemption limit is consumed', async () => {
    const h = couponHarness({
      coupon: { value: 100, maxRedemptions: 1 },
      session: {
        providerSessionId: null,
        originalCents: 4900,
        discountCents: 4900,
        finalCents: 0,
      },
    });
    const freeEvent = (id: string, email: string) => completedEvent({
      id,
      objectId: `cs-${id}`,
      email,
      couponCheckoutSessionId: 'coupon-session-1',
      amountTotalCents: 0,
      discountTotalCents: 4900,
    });

    expect(await fulfillStripeWebhook(tenantA, freeEvent('evt-free-1', 'first@example.com'), h.deps))
      .toEqual({ ok: true, value: { processed: true } });
    expect(h.grants.size).toBe(1);
    expect(h.orders).toHaveLength(1);
    expect(h.redemptions).toHaveLength(1);

    expect(await fulfillStripeWebhook(tenantA, freeEvent('evt-free-2', 'second@example.com'), h.deps))
      .toEqual({
        ok: false,
        error: { code: 'validation', message: 'A payment-free checkout requires a full validated discount or zero configured prices' },
      });
    expect(h.grants.size).toBe(1);
    expect(h.orders).toHaveLength(1);
    expect(h.redemptions).toHaveLength(1);
  });

  it('refuses a free coupon checkout when the coupon was archived after its payment page opened', async () => {
    const h = couponHarness({
      coupon: { value: 100, status: 'archived' },
      session: { providerSessionId: null, originalCents: 4900, discountCents: 4900, finalCents: 0 },
    });
    const event = completedEvent({
      id: 'evt-free-archived', objectId: 'cs-free-archived', couponCheckoutSessionId: 'coupon-session-1', amountTotalCents: 0, discountTotalCents: 4900,
    });

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual({
      ok: false,
      error: { code: 'validation', message: 'A payment-free checkout requires a full validated discount or zero configured prices' },
    });
    expect(h.grants.size).toBe(0);
    expect(h.orders).toHaveLength(0);
    expect(h.redemptions).toHaveLength(0);
  });

  it.each([
    { name: 'a legacy snapshot without a price ID', legacySnapshot: true },
    { name: 'a price replaced while the provider session was open', replacedPrice: true },
    { name: 'a legacy snapshot and a replaced price', legacySnapshot: true, replacedPrice: true },
  ])('fulfills a fully discounted subscription with $name and its subsequent paid renewal', async (scenario) => {
    const h = fullDiscountCheckout(scenario);
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: false }));
    expect(h.orders).toHaveLength(1);
    expect(h.orders).toMatchObject([{ amountCents: 0, discountCents: 2900, priceId: 'price-monthly', kind: 'recurring' }]);
    expect(h.grants.size).toBe(1);
    expect(Array.from(h.subscriptions.values())).toMatchObject([{ priceId: 'price-monthly', providerSubscriptionId: 'sub-full-discount', status: 'active' }]);
    expect(h.redemptions).toHaveLength(1);
    h.setNow('1998-08-14T10:01:00.000Z');
    const event = invoiceEvent({ id: 'evt-paid-renewal', type: 'invoice.paid', invoiceId: 'in-paid-renewal',
      subscriptionId: 'sub-full-discount', periodEnd: '1998-09-14T10:00:00.000Z' });
    if (event.invoice === undefined || event.invoice === null) throw new Error('Missing invoice fixture');
    event.invoice.amountCents = 2900;
    event.invoice.currency = 'PLN';
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
    expect(h.grants.size).toBe(1);
    expect(h.redemptions).toHaveLength(1);
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ amountCents: 2900, kind: 'recurring', status: 'paid' });
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe('1998-09-17T10:00:00.000Z');
  });

  it.each([
    { name: 'a legacy snapshot', legacySnapshot: true },
    { name: 'a replaced price', replacedPrice: true },
    { name: 'a legacy snapshot and replaced price', legacySnapshot: true, replacedPrice: true },
  ])('fulfills a fully discounted one-time purchase with $name without duplicate completion', async (scenario) => {
    const h = fullDiscountCheckout({ ...scenario, oneTime: true });
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: false }));
    expect(h.orders).toHaveLength(1);
    expect(h.orders[0]).toMatchObject({ amountCents: 0, discountCents: 2900, kind: 'one_time' });
    expect(h.grants.size).toBe(1);
    expect(h.redemptions).toHaveLength(1);
    expect(h.subscriptions.size).toBe(0);
  });

  it('refuses a partial-coupon payment below the captured discounted price', async () => {
    const h = fullDiscountCheckout({ legacySnapshot: true, replacedPrice: true, oneTime: true });
    h.coupon.value = 50;
    if (h.deps.couponCheckoutSessions === undefined || h.event.checkoutSession === null) throw new Error('Missing coupon fixture');
    const findSession = h.deps.couponCheckoutSessions.findById;
    h.deps.couponCheckoutSessions.findById = async (...args) => {
      const session = await findSession(...args);
      return session === null ? null : { ...session, discountCents: 1450, finalCents: 1450 };
    };
    h.event.checkoutSession.paymentStatus = 'paid';
    h.event.checkoutSession.amountTotalCents = 1449;
    h.event.checkoutSession.discountTotalCents = 1450;
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(err(validation('Checkout total does not match its lines')));
    expect(h.orders).toEqual([]);
    expect(h.grants.size).toBe(0);
    expect(h.redemptions).toEqual([]);
  });

  it.each(['legacy snapshot', 'price ID', 'quantity', 'partial coupon', 'replaced price'] as const)(
    'refuses a positive snapshot amount that was never configured: %s', async (scenario) => {
      const h = fullDiscountCheckout({ legacySnapshot: scenario === 'legacy snapshot', oneTime: true, replacedPrice: scenario === 'replaced price' });
      if (h.event.checkoutSession === null) throw new Error('Missing checkout session fixture');
      h.line.grossCents = scenario === 'quantity' ? 3300 : 1100;
      h.line.netCents = h.line.grossCents;
      if (scenario === 'quantity') h.line.quantity = 3;
      h.event.checkoutSession.paymentStatus = 'paid';
      h.event.checkoutSession.amountTotalCents = h.line.grossCents;
      h.event.checkoutSession.discountTotalCents = 0;
      h.event.checkoutSession.metadata.couponCheckoutSessionId = null;
      if (scenario === 'legacy snapshot') h.event.checkoutSession.metadata.priceId = null;
      if (scenario === 'partial coupon') {
        h.coupon.value = 50;
        if (h.deps.couponCheckoutSessions === undefined) throw new Error('Missing coupon fixture');
        const find = h.deps.couponCheckoutSessions.findById;
        h.deps.couponCheckoutSessions.findById = async (...args) => {
          const captured = await find(...args);
          return captured === null ? null : { ...captured, originalCents: 1100, discountCents: 550, finalCents: 550 };
        };
        h.event.checkoutSession.metadata.couponCheckoutSessionId = 'coupon-session-1';
        h.event.checkoutSession.amountTotalCents = 550;
        h.event.checkoutSession.discountTotalCents = 550;
      }
      expect(h.price.amountCents).toBe(2900);
      expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(err(validation('Checkout does not match its configured prices')));
      expect(h.orders).toEqual([]);
      expect(h.grants.size).toBe(0);
      expect(h.redemptions).toEqual([]);
    },
  );

  it('honors a paid quote proven by its recorded configured price after that price is replaced', async () => {
    const h = fullDiscountCheckout({ oneTime: true, replacedPrice: true });
    if (h.event.checkoutSession === null) throw new Error('Missing checkout session fixture');
    h.event.checkoutSession.paymentStatus = 'paid';
    h.event.checkoutSession.amountTotalCents = 2900;
    h.event.checkoutSession.discountTotalCents = 0;
    h.event.checkoutSession.metadata.couponCheckoutSessionId = null;
    h.deps.prices.listActiveByProducts = async () => [{ ...h.price, id: 'price-new', active: true, amountCents: 4900 }];
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders).toMatchObject([{ amountCents: 2900, priceId: h.price.id, status: 'paid' }]);
    expect(h.grants.size).toBe(1);
  });

  it('refuses a snapshot price row created only after the quote was captured', async () => {
    const h = fullDiscountCheckout({ oneTime: true });
    if (h.event.checkoutSession === null) throw new Error('Missing checkout session fixture');
    h.price.createdAt = '1998-07-15T10:00:00.000Z';
    h.event.checkoutSession.paymentStatus = 'paid';
    h.event.checkoutSession.amountTotalCents = 2900;
    h.event.checkoutSession.discountTotalCents = 0;
    h.event.checkoutSession.metadata.couponCheckoutSessionId = null;
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(err(validation('Checkout does not match its configured prices')));
    expect(h.orders).toEqual([]);
    expect(h.grants.size).toBe(0);
  });

  it.each(['lower captured amount', 'zero captured amount', 'missing discount', 'wrong currency', 'imported price', 'foreign tenant'] as const)(
    'refuses a replaced subscription price with %s', async (reason) => {
      const h = fullDiscountCheckout({ legacySnapshot: true, replacedPrice: true });
      if (h.event.checkoutSession === null) throw new Error('Missing checkout session fixture');
      if (reason === 'lower captured amount') {
        h.line.grossCents = 1100;
        h.event.checkoutSession.discountTotalCents = 1100;
      }
      if (reason === 'zero captured amount') {
        h.line.grossCents = 0;
        h.event.checkoutSession.discountTotalCents = 0;
      }
      if (reason === 'missing discount') h.event.checkoutSession.discountTotalCents = 0;
      if (reason === 'wrong currency') h.price.currency = 'EUR';
      if (reason === 'imported price') h.price.imported = true;
      if (reason === 'foreign tenant') h.price.tenantId = 'tenant-other';
      expect((await fulfillStripeWebhook(tenantA, h.event, h.deps)).ok).toBe(false);
      expect(h.orders).toEqual([]);
      expect(h.grants.size).toBe(0);
      expect(h.subscriptions.size).toBe(0);
      expect(h.redemptions).toEqual([]);
    },
  );

  it('refuses a replaced subscription price for immediate simulated fulfillment', async () => {
    const h = fullDiscountCheckout({ replacedPrice: true });
    expect((await fulfillStripeWebhook(tenantA, h.event, h.deps, 'simulated')).ok).toBe(false);
    expect(h.orders).toEqual([]);
    expect(h.grants.size).toBe(0);
    expect(h.subscriptions.size).toBe(0);
  });

  it('refuses a subscription checkout whose free first invoice used a coupon archived after its payment page opened', async () => {
    const h = couponHarness({
      price: monthlyPrice('tenant-a'),
      coupon: { status: 'archived', value: 100, appliesTo: 'recurring', recurringDuration: 'forever' },
      session: { originalCents: 2900, discountCents: 2900, finalCents: 0 },
    });
    const event = completedEvent({
      id: 'evt-free-sub-archived', objectId: 'cs-coupon', priceId: 'price-monthly', subscriptionId: 'sub-free-archived',
      invoiceId: 'in-free-archived-1', couponCheckoutSessionId: 'coupon-session-1', amountTotalCents: 0, discountTotalCents: 2900,
    });

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual({
      ok: false,
      error: { code: 'validation', message: 'A payment-free checkout requires a full validated discount or zero configured prices' },
    });
    expect(h.grants.size).toBe(0);
    expect(h.orders).toHaveLength(0);
    expect(h.redemptions).toHaveLength(0);
    expect(h.subscriptions.size).toBe(0);
    expect(await fulfillStripeWebhook(tenantA, invoiceEvent({ id: 'evt-free-sub-archived-2', type: 'invoice.paid', invoiceId: 'in-free-archived-2', subscriptionId: 'sub-free-archived' }), h.deps))
      .toEqual({ ok: true, value: { processed: false } });
    expect(h.orders).toHaveLength(0);
    expect(h.grants.size).toBe(0);
  });

  it.each([
    { claim: 'processed' as const, expected: { ok: true, value: { processed: false } } },
    {
      claim: 'in_progress' as const,
      expected: {
        ok: false,
        error: { code: 'conflict', message: 'Payment event is being processed' },
      },
    },
  ])('maps a $claim claim to its own outcome', async (scenario) => {
    const h = harness();
    h.deps.processedPaymentEvents = {
      ...h.deps.processedPaymentEvents,
      claim: async () => scenario.claim,
    };

    expect(await fulfillStripeWebhook(tenantA, completedEvent(), h.deps)).toEqual(scenario.expected);
    expect(h.orders).toEqual([]);
    expect(h.grants.size).toBe(0);
  });

  it('records the provider charged total and discount without poisoning fulfillment', async () => {
    const h = couponHarness();
    const event = completedEvent({
      id: 'event-provider-total',
      objectId: 'cs-coupon',
      couponCheckoutSessionId: 'coupon-session-1',
      amountTotalCents: 2449,
      discountTotalCents: 2451,
    });

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual({
      ok: true,
      value: { processed: true },
    });
    expect(h.orders).toMatchObject([
      { amountCents: 2449, discountCents: 2451, couponId: h.coupon.id },
    ]);
  });

  it('rolls back coupon accounting and retries when subscription creation fails', async () => {
    const h = couponHarness({ price: monthlyPrice(tenantA.id) });
    const create = h.deps.subscriptions.create;
    let attempts = 0;
    h.deps.subscriptions.create = async (tenantId, subscription) => {
      attempts += 1;
      if (attempts === 1) throw new Error('transient subscription write');
      await create(tenantId, subscription);
    };
    const event = completedEvent({
      id: 'event-recurring-retry',
      objectId: 'cs-coupon',
      priceId: 'price-monthly',
      subscriptionId: 'sub-coupon',
      couponCheckoutSessionId: 'coupon-session-1',
      amountTotalCents: 2450,
      discountTotalCents: 2450,
    });

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toMatchObject({
      ok: false,
      error: { code: 'internal' },
    });
    expect(h.orders).toHaveLength(0);
    expect(h.redemptions).toHaveLength(0);
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual({
      ok: true,
      value: { processed: true },
    });
    expect(h.orders).toHaveLength(1);
    expect(h.redemptions).toHaveLength(1);
  });

  it('fulfills once when Stripe retries the same event', async () => {
    const h = harness();
    const first = await fulfillStripeWebhook(tenantA, completedEvent(), h.deps);
    const second = await fulfillStripeWebhook(tenantA, completedEvent(), h.deps);

    expect(first).toEqual({ ok: true, value: { processed: true } });
    expect(second).toEqual({ ok: true, value: { processed: false } });
    expect(h.members.size).toBe(1);
    expect(h.grants.size).toBe(1);
    expect(h.events.size).toBe(1);
    expect(h.orders).toHaveLength(1);
    expect(h.autoInvoiceJobs).toMatchObject([
      {
        tenantId: tenantA.id,
        webhookEventId: 'evt_1',
        orderId: h.orders[0]?.id,
        status: 'queued',
        attempts: 0,
      },
    ]);
    expect(h.sent).toEqual(['buyer@example.com']);
    expect(Array.from(h.grants.values())[0]?.source).toBe('stripe');
    expect(h.orders[0]).toMatchObject({
      kind: 'one_time',
      status: 'paid',
      amountCents: 4900,
      provider: 'stripe',
      providerObjectIds: { checkoutSession: 'cs-1' },
    });
  });

  it('notifies staff of a new paid checkout order once, after the payment is recorded', async () => {
    const h = harness();
    const notified: Array<{ tenantId: string; orderId: string; ordersAtCall: number }> = [];
    h.deps.notifyOrderPaid = (tenantId, order) => {
      notified.push({ tenantId, orderId: order.id, ordersAtCall: h.orders.length });
    };

    expect(await fulfillStripeWebhook(tenantA, completedEvent(), h.deps)).toEqual(ok({ processed: true }));
    expect(await fulfillStripeWebhook(tenantA, completedEvent(), h.deps)).toEqual(ok({ processed: false }));

    expect(notified).toEqual([{ tenantId: tenantA.id, orderId: h.orders[0]?.id, ordersAtCall: 1 }]);
  });

  it('does not notify staff again when another event reports an already recorded checkout order', async () => {
    const h = harness();
    const createOrder = h.deps.orders.create;
    h.deps.orders.create = async (tenantId, order) => {
      const recorded = h.orders.some((existing) => existing.tenantId === tenantId && existing.provider === order.provider
        && existing.providerObjectIds['checkoutSession'] === order.providerObjectIds['checkoutSession']);
      if (!recorded) await createOrder(tenantId, order);
    };
    const notify = vi.fn();
    h.deps.notifyOrderPaid = notify;

    expect(await fulfillStripeWebhook(tenantA, completedEvent(), h.deps)).toEqual(ok({ processed: true }));
    await fulfillStripeWebhook(tenantA, completedEvent({ id: 'evt-async', type: 'checkout.session.async_payment_succeeded' }), h.deps);

    expect(h.orders).toHaveLength(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('queues the digital download welcome action for digital download purchases', async () => {
    const h = harness({ productType: 'digital_download' });

    expect(await fulfillStripeWebhook(tenantA, completedEvent(), h.deps)).toEqual({
      ok: true,
      value: { processed: true },
    });

    expect(h.enrollmentEmails).toHaveLength(1);
    expect(h.enrollmentEmails[0]?.payload).toMatchObject({
      kind: 'welcome-sign-in',
      productType: 'digital_download',
    });
    const payload = h.enrollmentEmails[0]?.payload;
    const rendered = renderEmailOutboxPayload(
      payload?.kind === 'welcome-sign-in' ? { ...payload, language: 'en' } : payload,
    );
    expect(rendered.success).toBe(true);
    if (rendered.success) {
      expect(rendered.data.text).toContain('Sign in and download your files: https://alpha.example.com/magic/buyer@example.com');
    }
  });

  it('leaves no payment projections or claim when the transaction commit is rejected', async () => {
    const h = harness({
      prices: [monthlyPrice(tenantA.id)],
      rejectPaymentCommit: true,
    });
    const dispatch = vi.spyOn(h.deps, 'dispatchEmail');
    const result = await fulfillStripeWebhook(
      tenantA,
      completedEvent({ priceId: 'price-monthly', subscriptionId: 'sub-1' }),
      h.deps,
    );

    expect(result).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(h.orders).toEqual([]);
    expect(h.subscriptions.size).toBe(0);
    expect(h.grants.size).toBe(0);
    expect(h.members.size).toBe(0);
    expect(h.events.size).toBe(0);
    expect(h.sent).toEqual([]);
    expect(h.autoInvoiceJobs).toEqual([]);
    expect(h.queued).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('reprocesses an expired claim and creates exactly one order', async () => {
    const h = harness();
    const event = completedEvent({ id: 'evt-expired', objectId: 'cs-expired' });
    const processedEvent: ProcessedPaymentEvent = {
      id: event.id,
      tenantId: tenantA.id,
      type: event.type,
      objectId: event.objectId ?? '',
      processedAt: now,
    };
    await h.deps.processedPaymentEvents.claim(tenantA.id, processedEvent, {
      workerId: 'stalled-worker',
      now,
      leaseExpiresAt: '1998-07-14T10:05:00.000Z',
    });
    h.setNow('1998-07-14T10:06:00.000Z');

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual({
      ok: true,
      value: { processed: true },
    });
    expect(h.orders).toHaveLength(1);
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual({
      ok: true,
      value: { processed: false },
    });
    expect(h.orders).toHaveLength(1);
  });

  it('appends exactly one order and asks the loser to retry when two deliveries race', async () => {
    const h = harness();
    const [first, second] = await Promise.all([
      fulfillStripeWebhook(tenantA, completedEvent(), h.deps),
      fulfillStripeWebhook(tenantA, completedEvent(), h.deps),
    ]);

    const outcomes = [first, second];
    expect(outcomes).toContainEqual({ ok: true, value: { processed: true } });
    expect(outcomes).toContainEqual({
      ok: false,
      error: { code: 'conflict', message: 'Payment event is being processed' },
    });
    expect(h.orders).toHaveLength(1);
    expect(h.members.size).toBe(1);
    expect(h.grants.size).toBe(1);
    expect(h.events.size).toBe(1);
    expect(h.sent).toEqual(['buyer@example.com']);
  });

  it.each(['invoice.paid', 'invoice.payment_failed'] as const)('acknowledges foreign %s metadata before initializing auth or opening a transaction', async (type) => {
    const h = harness();
    const initialize = vi.spyOn(h.deps.authPort, 'initialize');
    const transaction = vi.spyOn(h.deps.paymentTransaction, 'run');
    const claim = vi.spyOn(h.deps.processedPaymentEvents, 'claim');
    const event = { ...invoiceEvent({ id: 'evt_foreign', type, invoiceId: 'in-foreign', subscriptionId: 'sub-foreign' }), tenantIds: ['tenant-b'] };
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
    expect(h.warnings).toEqual([`[stripe-webhook] ignored tenant=${tenantA.id} event=${event.id} reason=foreign tenant`]);
    expect(initialize).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
  });

  it.each(['live', 'test'] as const)('acknowledges an adapter-marked foreign event before any ownership or fulfillment lookup in %s mode', async (mode) => {
    const h = harness();
    const ownership = vi.spyOn(h.deps.stripeWebhookOwnership, 'hasForeignOwner');
    const subscription = vi.spyOn(h.deps.subscriptions, 'findByProviderSubscriptionId');
    const order = vi.spyOn(h.deps.paymentRefunds, 'findOrderByProviderObjectIds');
    const initialize = vi.spyOn(h.deps.authPort, 'initialize');
    const claim = vi.spyOn(h.deps.processedPaymentEvents, 'claim');
    const transaction = vi.spyOn(h.deps.paymentTransaction, 'run');
    expect(await fulfillStripeWebhook(tenantA, {
      id: 'evt_foreign', type: 'invoice.paid', objectId: 'in-foreign', checkoutSession: null,
      foreignTenant: true, mode, livemode: mode === 'live',
    }, h.deps)).toEqual(ok({ processed: false }));
    expect(h.warnings).toEqual([`[stripe-webhook] ignored tenant=${tenantA.id} event=evt_foreign reason=foreign tenant`]);
    expect(ownership).not.toHaveBeenCalled();
    expect(subscription).not.toHaveBeenCalled();
    expect(order).not.toHaveBeenCalled();
    expect(initialize).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it.each([
    { type: 'checkout.session.completed', metadata: true },
    { type: 'charge.refunded', metadata: true },
    { type: 'charge.refunded', metadata: false },
    { type: 'charge.dispute.created', metadata: true },
    { type: 'charge.dispute.created', metadata: false },
  ] as const)('acknowledges $type with a stored foreign payment intent and tenant metadata $metadata before fulfillment', async ({ type, metadata }) => {
    const h = harness();
    const event = type === 'checkout.session.completed'
      ? completedEvent({ paymentIntentId: 'pi-foreign' })
      : { ...adjustmentEvent({ type, paymentIntentId: 'pi-foreign' }), ...(metadata ? { tenantIds: [tenantA.id] } : {}) };
    const ownership = vi.spyOn(h.deps.stripeWebhookOwnership, 'hasForeignOwner')
      .mockImplementation(async (_tenantId, ids) => ids.paymentIntent === 'pi-foreign');
    const initialize = vi.spyOn(h.deps.authPort, 'initialize');
    const claim = vi.spyOn(h.deps.processedPaymentEvents, 'claim');
    const transaction = vi.spyOn(h.deps.paymentTransaction, 'run');
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
    expect(ownership).toHaveBeenCalledWith(tenantA.id, expect.objectContaining({ paymentIntent: 'pi-foreign' }));
    expectIgnoredLog(h, event.id, metadata);
    expect(initialize).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it.each(['live', 'test'] as const)('skips lookup for a metadata-free invoice without a tenant-local subscription or order in %s mode', async (mode) => {
    const h = harness();
    const findOrder = vi.spyOn(h.deps.paymentRefunds, 'findOrderByProviderObjectIds');
    expect(await validateStripeInvoiceTenant(tenantA.id, { ...invoiceEvent({ id: 'evt-unknown', type: 'invoice.paid', invoiceId: 'in-unknown', subscriptionId: 'sub-unknown' }), mode }, h.deps))
      .toEqual(ok('unknown'));
    expect(findOrder).toHaveBeenCalledWith(tenantA.id, { invoice: 'in-unknown' }, mode);
  });

  it.each([false, true].flatMap((metadata) => (
    ['invoice.paid', 'customer.subscription.updated', 'customer.subscription.deleted'] as const
  ).map((type) => ({ type, metadata }))))(
    'acknowledges $type belonging to a stored foreign subscription with tenant metadata $metadata before claiming it',
    async ({ type, metadata }) => {
      const h = await subscribedHarness();
      h.subscriptions.set(h.subscription.id, { ...h.subscription, tenantId: 'tenant-b' });
      const event = {
        ...(type === 'invoice.paid'
          ? invoiceEvent({ id: 'evt_foreign_record', type, invoiceId: 'in-foreign', subscriptionId: 'sub-1' })
          : subscriptionEvent({ id: 'evt_foreign_record', type, subscriptionId: 'sub-1' })),
        ...(metadata ? { tenantIds: [tenantA.id] } : {}),
      };
      const initialize = vi.spyOn(h.deps.authPort, 'initialize');
      const claim = vi.spyOn(h.deps.processedPaymentEvents, 'claim');
      const transaction = vi.spyOn(h.deps.paymentTransaction, 'run');
      if (type === 'invoice.paid') {
        expect(await validateStripeInvoiceTenant(tenantA.id, event, h.deps))
          .toEqual(ok(metadata ? 'conflict' : 'foreign'));
      }
      expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
      expectIgnoredLog(h, event.id, metadata);
      expect(initialize).not.toHaveBeenCalled();
      expect(claim).not.toHaveBeenCalled();
      expect(transaction).not.toHaveBeenCalled();
    },
  );

  it.each(['invoice.paid', 'invoice.payment_failed'] as const)('refuses an unparseable %s of an owned subscription as retryable without changing it', async (type) => {
    const h = await subscribedHarness();
    const orders = [...h.orders];
    const event = { ...invoiceEvent({ id: 'evt_unparseable', type, invoiceId: 'in-unparseable', subscriptionId: 'sub-1' }), invoiceUnparseable: true as const };

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(err(internal('Stripe invoice could not be parsed')));

    expect(h.subscriptions.get(h.subscription.id)).toEqual(h.subscription);
    expect(h.orders).toEqual(orders);
  });

  it.each(['invoice.paid', 'invoice.payment_failed'] as const)('acknowledges an unparseable %s of a stored subscription of the other payment mode', async (type) => {
    const h = await subscribedHarness();
    const subscription = { ...h.subscription, mode: 'test' as const };
    h.subscriptions.set(h.subscription.id, subscription);
    const orders = [...h.orders];
    const event = { ...invoiceEvent({ id: 'evt_unparseable_other_mode', type, invoiceId: 'in-unparseable', subscriptionId: 'sub-1' }), mode: 'live' as const, invoiceUnparseable: true as const };

    expect(await validateStripeInvoiceTenant(tenantA.id, event, h.deps)).toEqual(ok('other-mode'));
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));

    expect(h.subscriptions.get(h.subscription.id)).toEqual(subscription);
    expect(h.orders).toEqual(orders);
  });

  it.each([false, true].flatMap((metadata) => (['customer', 'invoice'] as const).map((record) => ({ record, metadata }))))(
    'acknowledges a stored foreign $record with tenant metadata $metadata even when the invoice subscription is local', async ({ record, metadata }) => {
    const h = await subscribedHarness();
    const event = {
      ...invoiceEvent({ id: 'evt_conflicting_owner', type: 'invoice.paid', invoiceId: 'in-foreign', subscriptionId: 'sub-1' }),
      customerId: 'cus-foreign',
      ...(metadata ? { tenantIds: [tenantA.id] } : {}),
    };
    if (record === 'customer') {
      const member = Array.from(h.members.values())[0];
      if (member === undefined) throw new Error('Expected enrolled member');
      h.members.set('foreign-member', { ...member, id: 'foreign-member', tenantId: 'tenant-b', externalCustomerIds: { stripe: 'cus-foreign' } });
    } else {
      const order = h.orders[0];
      if (order === undefined) throw new Error('Expected paid order');
      h.orders.push({ ...order, id: 'foreign-order', tenantId: 'tenant-b', providerObjectIds: { invoice: 'in-foreign' } });
    }
    expect(await validateStripeInvoiceTenant(tenantA.id, event, h.deps))
      .toEqual(ok(metadata ? 'conflict' : 'foreign'));
    const initialize = vi.spyOn(h.deps.authPort, 'initialize');
    const claim = vi.spyOn(h.deps.processedPaymentEvents, 'claim');
    const transaction = vi.spyOn(h.deps.paymentTransaction, 'run');
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
    expectIgnoredLog(h, event.id, metadata);
    expect(initialize).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it('accepts a tenant-local subscription invoice when checkout created a new customer for an existing member', async () => {
    const h = await subscribedHarness();
    const member = [...h.members.values()][0];
    if (member === undefined) throw new Error('Expected enrolled member');
    member.externalCustomerIds = { stripe: 'cus-historical' };
    const event = invoiceEvent({ id: 'evt-local', type: 'invoice.paid', invoiceId: 'in-local', subscriptionId: 'sub-1' });
    expect(await validateStripeInvoiceTenant(tenantA.id, { ...event, customerId: 'cus-new-checkout' }, h.deps)).toEqual(ok('owned'));
  });

  it('identifies explicit foreign ownership even when the subscription exists locally', async () => {
    const h = await subscribedHarness();
    const event = invoiceEvent({ id: 'evt_foreign', type: 'invoice.paid', invoiceId: 'in-foreign', subscriptionId: 'sub-1' });
    expect(await validateStripeInvoiceTenant(tenantA.id, { ...event, tenantIds: ['tenant-b'] }, h.deps))
      .toEqual(ok('foreign'));
  });

  it.each(['customer.subscription.updated', 'customer.subscription.deleted'] as const)(
    'ignores metadata-free unknown %s before claiming the event or opening a transaction',
    async (type) => {
      const h = harness();
      const initialize = vi.spyOn(h.deps.authPort, 'initialize');
      const transaction = vi.spyOn(h.deps.paymentTransaction, 'run');
      const claim = vi.spyOn(h.deps.processedPaymentEvents, 'claim');
      const findSubscription = vi.spyOn(h.deps.subscriptions, 'findByProviderSubscriptionId');
      const event = {
        ...subscriptionEvent({ id: 'evt-unknown-subscription', type, subscriptionId: 'sub-unknown' }),
        customerId: 'cus-unknown',
      };
      for (const mode of ['live', 'test'] as const) {
        expect(await fulfillStripeWebhook(tenantA, { ...event, mode, livemode: mode === 'live' }, h.deps))
          .toEqual(ok({ processed: false }));
      }
      expect(findSubscription).toHaveBeenCalledWith(tenantA.id, 'sub-unknown');
      expect(initialize).not.toHaveBeenCalled();
      expect(transaction).not.toHaveBeenCalled();
      expect(claim).not.toHaveBeenCalled();
    },
  );

  it.each(['customer.subscription.updated', 'customer.subscription.deleted'] as const)(
    'accepts metadata-free tenant-local %s with a new checkout customer',
    async (type) => {
      const h = await subscribedHarness();
      const member = [...h.members.values()][0];
      if (member === undefined) throw new Error('Expected enrolled member');
      member.externalCustomerIds = { stripe: 'cus-historical' };
      const event = {
        ...subscriptionEvent({ id: 'evt-local-subscription', type, subscriptionId: 'sub-1' }),
        customerId: 'cus-new-checkout',
      };
      expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    },
  );

  it('accepts an untracked subscription with explicit tenant ownership', async () => {
    const h = harness();
    const event = {
      ...subscriptionEvent({ id: 'evt-untracked', type: 'customer.subscription.updated', subscriptionId: 'sub-untracked' }),
      customerId: 'cus-new', tenantIds: [tenantA.id],
    };
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
  });

  it('acknowledges foreign subscription metadata even when the subscription exists locally', async () => {
    const h = await subscribedHarness();
    const event = {
      ...subscriptionEvent({ id: 'evt_conflicting', type: 'customer.subscription.updated', subscriptionId: 'sub-1' }),
      tenantIds: ['tenant-b'],
    };
    const initialize = vi.spyOn(h.deps.authPort, 'initialize');
    const claim = vi.spyOn(h.deps.processedPaymentEvents, 'claim');
    const transaction = vi.spyOn(h.deps.paymentTransaction, 'run');
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
    expect(h.warnings).toEqual([`[stripe-webhook] ignored tenant=${tenantA.id} event=${event.id} reason=foreign tenant`]);
    expect(initialize).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it('keeps an invoice ignored when checkout commits after its enrichment was skipped', async () => {
    const h = await subscribedHarness();
    const event = {
      ...invoiceEvent({ id: 'evt-unenriched', type: 'invoice.paid', invoiceId: 'in-initial', subscriptionId: 'sub-1' }),
      invoice: null,
    };
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
    expect(h.orders).toHaveLength(1);
    expect(h.events.has(event.id)).toBe(false);
  });

  describe.each([false, true])('initial subscription events with tenant metadata: %s', (withMetadata) => {
    const initialEvents = (): PaymentWebhookEvent[] => [
      invoiceEvent({ id: 'evt-initial-paid', type: 'invoice.paid', invoiceId: 'in-initial', subscriptionId: 'sub-1' }),
      invoiceEvent({ id: 'evt-initial-failed', type: 'invoice.payment_failed', invoiceId: 'in-initial', subscriptionId: 'sub-1' }),
      subscriptionEvent({ id: 'evt-initial-updated', type: 'customer.subscription.updated', subscriptionId: 'sub-1', status: 'incomplete' }),
      subscriptionEvent({ id: 'evt-initial-deleted', type: 'customer.subscription.deleted', subscriptionId: 'sub-1', status: 'incomplete_expired' }),
    ].map((event) => ({ ...event, ...(withMetadata ? { tenantIds: [tenantA.id] } : {}) }));

    it.each([0, 1, 2])('ignores event %s arriving before checkout and allows delivery after enrollment', async (index) => {
      const h = harness({ prices: [monthlyPrice(tenantA.id)] });
      const event = initialEvents()[index];
      if (event === undefined) throw new Error('Expected initial event');
      if (event.invoice != null) {
        expect(await validateStripeInvoiceTenant(tenantA.id, event, h.deps)).toEqual(ok('unknown'));
      }
      expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
      expect(h.events.size).toBe(0);
      expect(h.orders).toHaveLength(0);
      expect(h.members.size).toBe(0);
      expect(h.grants.size).toBe(0);
      expect(h.sent).toEqual([]);

      expect(await fulfillStripeWebhook(tenantA, completedEvent({
        priceId: 'price-monthly', subscriptionId: 'sub-1', invoiceId: 'in-initial',
      }), h.deps)).toEqual(ok({ processed: true }));
      expect(h.orders).toHaveLength(1);
      expect(h.members.size).toBe(1);
      expect(h.grants.size).toBe(1);
      expect(h.sent).toEqual(['buyer@example.com']);
      if (event.invoice != null) {
        expect(await validateStripeInvoiceTenant(tenantA.id, event, h.deps)).toEqual(ok('owned'));
      }
      expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
      expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
      expect(h.members.size).toBe(1);
      expect(h.grants.size).toBe(1);
    });

    it('keeps abandoned and failed initial subscriptions ignored across repeated deliveries without checkout', async () => {
      const h = harness();
      for (const event of initialEvents().slice(1)) {
        for (let delivery = 0; delivery < 2; delivery += 1) {
          if (event.invoice != null) {
            expect(await validateStripeInvoiceTenant(tenantA.id, event, h.deps)).toEqual(ok('unknown'));
          }
          expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
        }
      }
      expect(h.events.size).toBe(0);
      expect(h.orders).toHaveLength(0);
      expect(h.subscriptions.size).toBe(0);
      expect(h.members.size).toBe(0);
      expect(h.grants.size).toBe(0);
      expect(h.sent).toEqual([]);
    });
  });

  it('awaits auth initialization before the payment transaction and ensureUser', async () => {
    const h = harness();
    let start: () => void = () => undefined;
    const started = new Promise<void>((resolve) => { start = resolve; });
    let finish: () => void = () => undefined;
    const initialized = new Promise<void>((resolve) => { finish = resolve; });
    const initialize = vi.spyOn(h.deps.authPort, 'initialize').mockImplementation(async () => {
      start();
      await initialized;
    });
    const transaction = vi.spyOn(h.deps.paymentTransaction, 'run');
    const ensureUser = vi.spyOn(h.deps.authPort, 'ensureUser');
    const fulfillment = fulfillStripeWebhook(tenantA, completedEvent(), h.deps);
    await started;
    expect(transaction).not.toHaveBeenCalled();
    expect(ensureUser).not.toHaveBeenCalled();
    finish();
    expect(await fulfillment).toEqual(ok({ processed: true }));
    expect(initialize.mock.invocationCallOrder[0]).toBeLessThan(transaction.mock.invocationCallOrder[0] ?? 0);
    expect(transaction.mock.invocationCallOrder[0]).toBeLessThan(ensureUser.mock.invocationCallOrder[0] ?? 0);
  });

  it.each(['stripe', 'simulated'] as const)('does not fulfill a %s event with mismatched tenant metadata', async (provider) => {
    const h = harness();
    const initialize = vi.spyOn(h.deps.authPort, 'initialize');
    const claim = vi.spyOn(h.deps.processedPaymentEvents, 'claim');
    const transaction = vi.spyOn(h.deps.paymentTransaction, 'run');
    const result = await fulfillStripeWebhook(tenantA, completedEvent({ tenantId: 'tenant-b' }), h.deps, provider);

    expect(result).toEqual(provider === 'stripe'
      ? ok({ processed: false })
      : err(validation('Stripe event metadata does not match the webhook tenant')));
    expect(h.warnings).toEqual(provider === 'stripe'
      ? [`[stripe-webhook] ignored tenant=${tenantA.id} event=evt_1 reason=foreign tenant`]
      : []);
    expect(initialize).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(h.members.size).toBe(0);
    expect(h.grants.size).toBe(0);
    expect(h.orders).toHaveLength(0);
    expect(h.sent).toEqual([]);
  });

  it('uses the same member, grant, magic-link, and welcome-email fulfillment path as m2m enrollment', async () => {
    const stripe = harness();
    const m2m = harness();
    const stripeResult = await fulfillStripeWebhook(tenantA, completedEvent(), stripe.deps);
    const m2mResult = await m2mEnroll(
      tenantA,
      { email: 'buyer@example.com', productId: 'product-1', language: 'pl' },
      m2m.deps,
    );

    expect(stripeResult.ok).toBe(true);
    expect(m2mResult.ok).toBe(true);
    expect(stripe.members.size).toBe(m2m.members.size);
    expect(stripe.grants.size).toBe(m2m.grants.size);
    expect(stripe.sent).toEqual(m2m.sent);
  });

  it('creates a subscription with a grace-buffered grant on a recurring checkout', async () => {
    const h = await subscribedHarness();

    expect(h.subscription).toMatchObject({
      status: 'active',
      priceId: 'price-monthly',
      providerSubscriptionId: 'sub-1',
      currentPeriodEnd: '1998-08-14T10:00:00.000Z',
      cancelAtPeriodEnd: false,
    });
    expect(h.orders).toHaveLength(1);
    expect(h.orders[0]).toMatchObject({ kind: 'recurring', status: 'paid', paidAt: now, amountCents: 2900 });
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe('1998-08-17T10:00:00.000Z');
  });

  it('renews the grant to the new period end plus grace on invoice.paid', async () => {
    const h = await subscribedHarness();
    const billing = {
      nip: '5555555555',
      companyName: 'Acme sp. z o.o.',
      address: 'Prosta 1',
      postalCode: '00-001',
      city: 'Warszawa',
      country: 'PL',
    };
    const initialOrder = h.orders[0];
    if (initialOrder === undefined) throw new Error('checkout did not create an order');
    h.orders[0] = { ...initialOrder, billing, invoiceRequested: true };
    const paidAt = '1998-08-14T10:01:00.000Z';
    h.setNow(paidAt);
    const notifyOrderPaid = vi.fn();
    h.deps.notifyOrderPaid = notifyOrderPaid;

    const renewal = await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({
        id: 'evt-2',
        type: 'invoice.paid',
        invoiceId: 'in-1',
        subscriptionId: 'sub-1',
        periodEnd: '1998-09-14T10:00:00.000Z',
      }),
      h.deps,
    );

    expect(renewal).toEqual({ ok: true, value: { processed: true } });
    expect(notifyOrderPaid).not.toHaveBeenCalled();
    const subscription = h.subscriptions.get(h.subscription.id);
    expect(subscription).toMatchObject({
      status: 'active',
      currentPeriodEnd: '1998-09-14T10:00:00.000Z',
    });
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe('1998-09-17T10:00:00.000Z');
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({
      kind: 'recurring',
      status: 'paid',
      paidAt,
      amountCents: 2900,
      providerObjectIds: { invoice: 'in-1', subscription: 'sub-1' },
      billing,
      invoiceRequested: true,
    });
  });

  it.each([
    { given: 'lifetime access', staffExpiry: null, kept: null },
    { given: 'access that ends later', staffExpiry: '1999-01-01T00:00:00.000Z', kept: '1999-01-01T00:00:00.000Z' },
    { given: 'access that ends sooner', staffExpiry: '1998-08-20T00:00:00.000Z', kept: '1998-09-17T10:00:00.000Z' },
  ])('keeps the longer access when staff first gave $given while a renewal was creating its grant', async ({ staffExpiry, kept }) => {
    const h = await subscribedHarness();
    const [stored] = h.grants.values();
    if (stored === undefined) throw new Error('checkout did not create a grant');
    h.grants.clear();
    const { createGrant } = h.deps.grants;
    vi.spyOn(h.deps.grants, 'createGrant').mockImplementationOnce(async (tenantId, grant) => {
      await createGrant(tenantId, { ...stored, id: 'grant-staff', source: 'manual', expiresAt: staffExpiry });
      return createGrant(tenantId, grant);
    });

    expect(await fulfillStripeWebhook(tenantA, invoiceEvent({
      id: 'evt-overlap', type: 'invoice.paid', invoiceId: 'in-overlap', subscriptionId: 'sub-1', periodEnd: '1998-09-14T10:00:00.000Z',
    }), h.deps)).toEqual({ ok: true, value: { processed: true } });

    expect(Array.from(h.grants.values())).toEqual([expect.objectContaining({ id: 'grant-staff', expiresAt: kept })]);
  });

  it('leaves a renewal unknown if its initial order has no invoice choice', async () => {
    const h = await subscribedHarness();
    const result = await fulfillStripeWebhook(tenantA, invoiceEvent({ id: 'evt-renew', type: 'invoice.paid', invoiceId: 'in-renew', subscriptionId: 'sub-1' }), h.deps);
    expect(result.ok).toBe(true);
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).not.toHaveProperty('invoiceRequested');
  });

  it('does not append the first subscription order again when invoice.paid follows checkout', async () => {
    const h = couponHarness({
      price: monthlyPrice('tenant-a'),
      coupon: { recurringDuration: 'forever' },
    });
    await fulfillStripeWebhook(
      tenantA,
      completedEvent({
        objectId: 'cs-coupon',
        priceId: 'price-monthly',
        subscriptionId: 'sub-first-invoice',
        invoiceId: 'in-first',
        amountTotalCents: 2900,
        couponCheckoutSessionId: 'coupon-session-1',
      }),
      h.deps,
    );

    const result = await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({
        id: 'evt-first-invoice',
        type: 'invoice.paid',
        invoiceId: 'in-first',
        subscriptionId: 'sub-first-invoice',
        periodEnd: '1998-09-14T10:00:00.000Z',
      }),
      h.deps,
    );

    expect(result).toEqual({ ok: true, value: { processed: true } });
    expect(h.orders).toHaveLength(1);
    expect(h.redemptions).toHaveLength(1);
    expect(Array.from(h.subscriptions.values())[0]?.currentPeriodEnd).toBe(
      '1998-09-14T10:00:00.000Z',
    );
  });

  it('keeps the discount on a forever renewal order after the coupon was archived and records no further use', async () => {
    const h = couponHarness({ price: monthlyPrice('tenant-a'), coupon: { recurringDuration: 'forever' } });
    await fulfillStripeWebhook(tenantA, completedEvent({
      objectId: 'cs-coupon', priceId: 'price-monthly', subscriptionId: 'sub-forever', invoiceId: 'in-forever-1', amountTotalCents: 2900, couponCheckoutSessionId: 'coupon-session-1',
    }), h.deps);
    h.coupon.status = 'archived';

    const renewal = await fulfillStripeWebhook(tenantA, invoiceEvent({ id: 'evt-forever-2', type: 'invoice.paid', invoiceId: 'in-forever-2', subscriptionId: 'sub-forever' }), h.deps);

    expect(renewal).toEqual({ ok: true, value: { processed: true } });
    const subscription = Array.from(h.subscriptions.values())[0];
    const renewed = h.orders.find((order) => order.providerObjectIds.invoice === 'in-forever-2');
    expect(h.orders).toHaveLength(2);
    expect(new Set(h.orders.map((order) => order.id)).size).toBe(2);
    expect(subscription?.couponDiscountCents).toBe(2450);
    expect(renewed).toMatchObject({ couponId: 'coupon-1', discountCents: 2450 });
    expect(h.redemptions.map((row) => [row.couponId, row.orderId])).toEqual([['coupon-1', h.orders[0]?.id]]);
  });

  it('appends exactly one order when the same invoice.paid event is retried', async () => {
    const h = await subscribedHarness();
    const event = invoiceEvent({ id: 'evt-2', type: 'invoice.paid', invoiceId: 'in-1', subscriptionId: 'sub-1' });

    const first = await fulfillStripeWebhook(tenantA, event, h.deps);
    const second = await fulfillStripeWebhook(tenantA, event, h.deps);

    expect(first).toEqual({ ok: true, value: { processed: true } });
    expect(second).toEqual({ ok: true, value: { processed: false } });
    expect(h.orders).toHaveLength(2);
  });

  it('marks past_due on invoice.payment_failed and keeps access until the period end', async () => {
    const h = await subscribedHarness();
    const [initial] = h.orders;
    if (initial === undefined) throw new Error('Missing initial subscription order');
    h.orders[0] = { ...initial, invoiceRequested: true };
    const grantBefore = Array.from(h.grants.values())[0];

    const failure = await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({ id: 'evt-3', type: 'invoice.payment_failed', invoiceId: 'in-2', subscriptionId: 'sub-1' }),
      h.deps,
    );

    expect(failure).toEqual({ ok: true, value: { processed: true } });
    expect(h.subscriptions.get(h.subscription.id)?.status).toBe('past_due');
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(grantBefore?.expiresAt);
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ kind: 'recurring', status: 'failed', amountCents: 2900, invoiceRequested: true });
    expect(h.queued).toEqual([
      {
        to: 'buyer@example.com',
        payload: expect.objectContaining({
          kind: 'subscription-payment-failed',
          accessEndsAt: '1998-08-17T10:00:00.000Z',
          contactUrl: null,
          workspaceUrl: 'https://alpha.example.com/',
        }),
      },
    ]);
  });

  it('records a paid proration without renewing a past-due subscription or its grant', async () => {
    const h = await subscribedHarness();
    await fulfillStripeWebhook(tenantA, invoiceEvent({
      id: 'evt-unpaid-cycle', type: 'invoice.payment_failed', invoiceId: 'in-unpaid-cycle', subscriptionId: 'sub-1',
    }), h.deps);
    const subscriptionBefore = h.subscriptions.get(h.subscription.id);
    const grantBefore = structuredClone([...h.grants.values()]);
    const event: PaymentWebhookEvent = {
      ...invoiceEvent({ id: 'evt-proration', type: 'invoice.paid', invoiceId: 'in-proration', subscriptionId: 'sub-1' }),
      invoice: { subscriptionId: 'sub-1', periodEnd: null, renewsSubscription: false, amountCents: 500, currency: 'PLN', paymentIntentId: 'pi-proration' },
    };

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));

    expect(h.subscriptions.get(h.subscription.id)).toEqual(subscriptionBefore);
    expect([...h.grants.values()]).toEqual(grantBefore);
    expect(h.orders).toHaveLength(3);
    expect(h.orders[2]).toMatchObject({ status: 'paid', amountCents: 500, providerObjectIds: { invoice: 'in-proration', paymentIntent: 'pi-proration' } });
  });

  it.each(['none', 'older renewal', 'newer renewal'] as const)('settles a failed proration without extending access and preserves an independent %s', async (unpaid) => {
    const h = await subscribedHarness();
    const initial = h.orders[0];
    if (initial === undefined) throw new Error('Missing subscription order');
    h.orders[0] = { ...initial, invoiceRequested: true };
    const failRenewal = () => fulfillStripeWebhook(tenantA, invoiceEvent({
      id: 'evt-independent-failure', type: 'invoice.payment_failed', invoiceId: 'in-independent', subscriptionId: 'sub-1',
    }), h.deps);
    if (unpaid === 'older renewal') expect(await failRenewal()).toEqual(ok({ processed: true }));
    const failed = invoiceEvent({ id: 'evt-proration-failed', type: 'invoice.payment_failed', invoiceId: 'in-proration-recovery', subscriptionId: 'sub-1' });
    expect(await fulfillStripeWebhook(tenantA, { ...failed, invoice: { ...failed.invoice, subscriptionId: 'sub-1', periodEnd: null, amountCents: 500, currency: 'PLN' } }, h.deps))
      .toEqual(ok({ processed: true }));
    const failedOrder = h.orders.find((order) => order.providerObjectIds.invoice === 'in-proration-recovery');
    expect(failedOrder).toMatchObject({ status: 'failed', invoiceRequested: true });
    if (unpaid === 'newer renewal') expect(await failRenewal()).toEqual(ok({ processed: true }));
    const subscriptionBefore = h.subscriptions.get(h.subscription.id);
    const grantsBefore = structuredClone([...h.grants.values()]);
    const orderCount = h.orders.length;
    const paidAt = '1998-07-15T10:00:00.000Z';
    h.setNow(paidAt);
    const paid: PaymentWebhookEvent = {
      ...invoiceEvent({ id: 'evt-proration-recovered', type: 'invoice.paid', invoiceId: 'in-proration-recovery', subscriptionId: 'sub-1' }),
      invoice: { subscriptionId: 'sub-1', periodEnd: null, renewsSubscription: false, amountCents: 500, currency: 'PLN',
        paymentIntentId: 'pi-successful-attempt', chargeId: 'ch-successful-attempt' },
    };
    expect(await fulfillStripeWebhook(tenantA, paid, h.deps)).toEqual(ok({ processed: true }));
    const restored = h.subscriptions.get(h.subscription.id);
    expect(restored).toEqual({ ...subscriptionBefore, status: unpaid === 'none' ? 'active' : 'past_due',
      updatedAt: unpaid === 'none' ? paidAt : subscriptionBefore?.updatedAt });
    expect([...h.grants.values()]).toEqual(grantsBefore);
    expect(h.orders.find((order) => order.id === failedOrder?.id)).toMatchObject({ status: 'paid', paidAt, amountCents: 500, invoiceRequested: true,
      providerObjectIds: { invoice: 'in-proration-recovery', subscription: 'sub-1', paymentIntent: 'pi-successful-attempt', charge: 'ch-successful-attempt' } });
    const ordersBeforeReplay = structuredClone(h.orders);
    h.setNow('1998-07-16T10:00:00.000Z');
    expect(await fulfillStripeWebhook(tenantA, paid, h.deps)).toEqual(ok({ processed: false }));
    expect(await fulfillStripeWebhook(tenantA, { ...paid, id: 'evt-proration-another-paid' }, h.deps)).toEqual(ok({ processed: false }));
    expect(h.orders).toHaveLength(orderCount);
    expect(h.orders).toEqual(ordersBeforeReplay);
    expect(h.subscriptions.get(h.subscription.id)).toEqual(restored);
    expect([...h.grants.values()]).toEqual(grantsBefore);
  });

  it.each(['past_due', 'unpaid', 'active'])(
    'keeps the paid period and access when an unpaid renewal is reported as %s',
    async (status) => {
      const h = await subscribedHarness();
      const rolled = await fulfillStripeWebhook(
        tenantA,
        subscriptionEvent({
          id: 'evt-unpaid-roll',
          type: 'customer.subscription.updated',
          subscriptionId: 'sub-1',
          status,
          currentPeriodEnd: '1998-09-14T10:00:00.000Z',
        }),
        h.deps,
      );
      const failed = await fulfillStripeWebhook(
        tenantA,
        invoiceEvent({ id: 'evt-unpaid-renewal', type: 'invoice.payment_failed', invoiceId: 'in-2', subscriptionId: 'sub-1' }),
        h.deps,
      );

      expect(rolled).toEqual(ok({ processed: true }));
      expect(failed).toEqual(ok({ processed: true }));
      expect(h.subscriptions.get(h.subscription.id)).toMatchObject({
        status: 'past_due',
        currentPeriodEnd: '1998-08-14T10:00:00.000Z',
      });
      expect(Array.from(h.grants.values())[0]?.expiresAt).toBe('1998-08-17T10:00:00.000Z');
      expect(h.queued.map((message) => message.payload)).toEqual([
        expect.objectContaining({ kind: 'subscription-payment-failed', accessEndsAt: '1998-08-17T10:00:00.000Z' }),
      ]);

      const ended = await fulfillStripeWebhook(
        tenantA,
        subscriptionEvent({
          id: 'evt-unpaid-deleted',
          type: 'customer.subscription.deleted',
          subscriptionId: 'sub-1',
          status: 'canceled',
          currentPeriodEnd: '1998-09-14T10:00:00.000Z',
        }),
        h.deps,
      );

      expect(ended).toEqual(ok({ processed: true }));
      expect(h.subscriptions.get(h.subscription.id)).toMatchObject({
        status: 'canceled',
        currentPeriodEnd: '1998-08-14T10:00:00.000Z',
      });
      expect(Array.from(h.grants.values())[0]?.expiresAt).toBe('1998-08-14T10:00:00.000Z');
      expect(h.queued.at(-1)?.payload).toMatchObject({ kind: 'subscription-ended', accessEndsAt: '1998-08-14T10:00:00.000Z' });
    },
  );

  it('extends the period and access once the renewal of a past_due subscription is paid', async () => {
    const h = await subscribedHarness();
    await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({ id: 'evt-renewal-failed', type: 'invoice.payment_failed', invoiceId: 'in-2', subscriptionId: 'sub-1' }),
      h.deps,
    );
    await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: 'evt-renewal-past-due',
        type: 'customer.subscription.updated',
        subscriptionId: 'sub-1',
        status: 'past_due',
        currentPeriodEnd: '1998-09-14T10:00:00.000Z',
      }),
      h.deps,
    );

    const paid = await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({
        id: 'evt-renewal-paid',
        type: 'invoice.paid',
        invoiceId: 'in-2',
        subscriptionId: 'sub-1',
        periodEnd: '1998-09-14T10:00:00.000Z',
      }),
      h.deps,
    );

    expect(paid).toEqual(ok({ processed: true }));
    expect(h.subscriptions.get(h.subscription.id)).toMatchObject({
      status: 'active',
      currentPeriodEnd: '1998-09-14T10:00:00.000Z',
    });
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe('1998-09-17T10:00:00.000Z');
  });

  it('does not inherit an invoice request from a subscription order in another mode', async () => {
    const h = await subscribedHarness();
    const [initial] = h.orders;
    if (initial === undefined) throw new Error('Missing initial subscription order');
    h.orders[0] = { ...initial, mode: 'test', invoiceRequested: true };

    const failure = await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({ id: 'evt-3', type: 'invoice.payment_failed', invoiceId: 'in-2', subscriptionId: 'sub-1' }),
      h.deps,
    );

    expect(failure).toEqual({ ok: true, value: { processed: true } });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ mode: 'live', status: 'failed' });
    expect(h.orders[1]).not.toHaveProperty('invoiceRequested');
  });

  it('points the payment-failed notice at the account support form when the workspace has a support address', async () => {
    const h = await subscribedHarness();
    h.deps.tenants.findSettings = async () => tenantSettingsSchema.parse({ name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null, supportEmail: 'help@example.com' });

    await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({ id: 'evt-3', type: 'invoice.payment_failed', invoiceId: 'in-2', subscriptionId: 'sub-1' }),
      h.deps,
    );

    expect(h.queued[0]?.payload).toMatchObject({
      kind: 'subscription-payment-failed',
      billingPortalUrl: null,
      contactUrl: 'https://alpha.example.com/account?support=open',
      workspaceUrl: 'https://alpha.example.com/',
    });
  });

  it('sends the subscription notice in the stored member language', async () => {
    const h = await subscribedHarness();
    for (const [id, member] of h.members) h.members.set(id, { ...member, language: 'en' });

    await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({ id: 'evt-3', type: 'invoice.payment_failed', invoiceId: 'in-2', subscriptionId: 'sub-1' }),
      h.deps,
    );

    expect(h.queued[0]?.payload).toMatchObject({ kind: 'subscription-payment-failed', language: 'en' });
  });

  it('does not notify twice for a redelivered failed invoice', async () => {
    const h = await subscribedHarness();
    const event = invoiceEvent({
      id: 'evt-3',
      type: 'invoice.payment_failed',
      invoiceId: 'in-2',
      subscriptionId: 'sub-1',
    });

    await fulfillStripeWebhook(tenantA, event, h.deps);
    await fulfillStripeWebhook(tenantA, event, h.deps);

    expect(h.queued).toHaveLength(1);
  });

  it('skips a deleted member payment notification', async () => {
    const h = await subscribedHarness();
    const member = Array.from(h.members.values())[0];
    if (member === undefined) throw new Error('checkout did not create a member');
    h.members.set(`${member.tenantId}:${member.id}`, { ...member, deletedAt: now });

    await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({
        id: 'evt-3',
        type: 'invoice.payment_failed',
        invoiceId: 'in-2',
        subscriptionId: 'sub-1',
      }),
      h.deps,
    );

    expect(h.queued).toEqual([]);
  });

  it.each(SURFACE_SCENARIOS)('links the payment-failed notice to the member origin: $name', async (surfaces) => {
    const h = await subscribedHarness(surfaces);
    h.deps.tenants.findSettings = async () => tenantSettingsSchema.parse({ name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null, supportEmail: 'help@example.com' });
    await fulfillStripeWebhook(tenantA, invoiceEvent({ id: 'evt-3', type: 'invoice.payment_failed', invoiceId: 'in-2', subscriptionId: 'sub-1' }), h.deps);
    const member = `https://${surfaces.host('member', 'alpha.example.com')}`;
    expect(h.queued.at(-1)?.payload).toMatchObject({ contactUrl: `${member}/account?support=open`, workspaceUrl: `${member}/` });
  });

  it.each(SURFACE_SCENARIOS)('expires the grant at the paid period end when cancellation is scheduled: $name', async (surfaces) => {
    const h = await subscribedHarness(surfaces);

    await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: 'evt-4',
        type: 'customer.subscription.updated',
        subscriptionId: 'sub-1',
        cancelAtPeriodEnd: true,
        status: 'active',
        currentPeriodEnd: '1998-08-14T10:00:00.000Z',
      }),
      h.deps,
    );
    expect(h.subscriptions.get(h.subscription.id)).toMatchObject({
      status: 'active',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: '1998-08-14T10:00:00.000Z',
    });
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe('1998-08-14T10:00:00.000Z');

    await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: 'evt-5',
        type: 'customer.subscription.deleted',
        subscriptionId: 'sub-1',
        currentPeriodEnd: '1998-08-14T10:00:00.000Z',
      }),
      h.deps,
    );
    expect(h.subscriptions.get(h.subscription.id)).toMatchObject({
      status: 'canceled',
      currentPeriodEnd: '1998-08-14T10:00:00.000Z',
    });
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe('1998-08-14T10:00:00.000Z');
    expect(h.orders).toHaveLength(1);
    expect(h.queued).toEqual([
      {
        to: 'buyer@example.com',
        payload: expect.objectContaining({
          kind: 'subscription-ended',
          offerUrl: `https://${surfaces.host('storefront', 'alpha.example.com')}/`,
          accessEndsAt: '1998-08-14T10:00:00.000Z',
        }),
      },
    ]);
  });

  it('restores the grace window when a later update lifts the scheduled cancellation', async () => {
    const h = await subscribedHarness();

    const scheduled = await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: 'evt-cancel-scheduled',
        type: 'customer.subscription.updated',
        subscriptionId: 'sub-1',
        cancelAtPeriodEnd: true,
        status: 'active',
        currentPeriodEnd: '1998-08-14T10:00:00.000Z',
      }),
      h.deps,
    );
    const lifted = await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: 'evt-cancel-lifted',
        type: 'customer.subscription.updated',
        subscriptionId: 'sub-1',
        cancelAtPeriodEnd: false,
        status: 'active',
        currentPeriodEnd: '1998-08-14T10:00:00.000Z',
      }),
      h.deps,
    );

    expect(scheduled).toEqual({ ok: true, value: { processed: true } });
    expect(lifted).toEqual({ ok: true, value: { processed: true } });
    expect(h.subscriptions.get(h.subscription.id)).toMatchObject({
      status: 'active',
      cancelAtPeriodEnd: false,
      currentPeriodEnd: '1998-08-14T10:00:00.000Z',
    });
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe('1998-08-17T10:00:00.000Z');
  });

  it('ignores a subscription update created before the last applied one', async () => {
    const h = await subscribedHarness();

    await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: 'evt-latest',
        type: 'customer.subscription.updated',
        subscriptionId: 'sub-1',
        cancelAtPeriodEnd: true,
        status: 'active',
        currentPeriodEnd: '1998-08-14T10:00:00.000Z',
        createdAt: '1998-07-14T10:05:00.000Z',
      }),
      h.deps,
    );
    const stale = await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: 'evt-stale',
        type: 'customer.subscription.updated',
        subscriptionId: 'sub-1',
        cancelAtPeriodEnd: false,
        status: 'active',
        currentPeriodEnd: '1998-09-20T10:00:00.000Z',
        createdAt: '1998-07-14T09:00:00.000Z',
      }),
      h.deps,
    );

    expect(stale).toEqual({ ok: true, value: { processed: false } });
    expect(h.subscriptions.get(h.subscription.id)).toMatchObject({
      cancelAtPeriodEnd: true,
      currentPeriodEnd: '1998-08-14T10:00:00.000Z',
    });
  });

  it('revokes the grant at ended_at for an immediate cancellation with a future period end', async () => {
    const h = await subscribedHarness();

    await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: 'evt-immediate-cancel',
        type: 'customer.subscription.deleted',
        subscriptionId: 'sub-1',
        status: 'canceled',
        currentPeriodEnd: '1998-08-20T10:00:00.000Z',
        endedAt: now,
      }),
      h.deps,
    );

    expect(h.subscriptions.get(h.subscription.id)).toMatchObject({
      status: 'canceled',
      currentPeriodEnd: now,
    });
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(now);
    expect(h.queued).toEqual([
      {
        to: 'buyer@example.com',
        payload: expect.objectContaining({
          kind: 'subscription-ended',
          accessEndsAt: now,
        }),
      },
    ]);
  });

  it('uses the stored period end when a canceled event omits current_period_end', async () => {
    const h = await subscribedHarness();

    await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: 'evt-cancel-without-period',
        type: 'customer.subscription.deleted',
        subscriptionId: 'sub-1',
        status: 'canceled',
        currentPeriodEnd: null,
      }),
      h.deps,
    );

    expect(h.subscriptions.get(h.subscription.id)?.currentPeriodEnd).toBe(
      h.subscription.currentPeriodEnd,
    );
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(h.subscription.currentPeriodEnd);
  });

  it('does not send an ended notice when a lifetime grant is unchanged', async () => {
    const h = await subscribedHarness();
    const grant = Array.from(h.grants.values())[0];
    if (grant === undefined) throw new Error('checkout did not create a grant');
    h.grants.set(`${tenantA.id}:${grant.id}`, { ...grant, expiresAt: null });

    await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: 'evt-cancel-lifetime-grant',
        type: 'customer.subscription.deleted',
        subscriptionId: 'sub-1',
        status: 'canceled',
        currentPeriodEnd: '1998-08-20T10:00:00.000Z',
        endedAt: now,
      }),
      h.deps,
    );

    expect(Array.from(h.grants.values())[0]?.expiresAt).toBeNull();
    expect(h.queued).toEqual([]);
  });

  it.each([
    ['missing', null, now],
    ['expired', '1998-07-01T10:00:00.000Z', '1998-07-01T10:00:00.000Z'],
  ] as const)('sends an ended notice when the grant is %s', async (kind, expiresAt, expectedDate) => {
    const h = await subscribedHarness();
    const grant = Array.from(h.grants.values())[0];
    if (grant === undefined) throw new Error('checkout did not create a grant');
    if (expiresAt === null) h.grants.clear();
    else h.grants.set(`${tenantA.id}:${grant.id}`, { ...grant, expiresAt });

    await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: `evt-cancel-${kind}-grant`,
        type: 'customer.subscription.deleted',
        subscriptionId: 'sub-1',
        status: 'canceled',
        currentPeriodEnd: '1998-08-20T10:00:00.000Z',
        endedAt: now,
      }),
      h.deps,
    );

    expect(h.queued).toEqual([
      {
        to: 'buyer@example.com',
        payload: expect.objectContaining({
          kind: 'subscription-ended',
          accessEndsAt: expectedDate,
        }),
      },
    ]);
  });

  it('does not let invoice.paid revive a canceled subscription', async () => {
    const h = await subscribedHarness();
    await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: 'evt-cancel-before-invoice',
        type: 'customer.subscription.deleted',
        subscriptionId: 'sub-1',
        status: 'canceled',
        currentPeriodEnd: '1998-08-20T10:00:00.000Z',
        endedAt: now,
      }),
      h.deps,
    );

    const result = await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({
        id: 'evt-final-invoice',
        type: 'invoice.paid',
        invoiceId: 'in-final',
        subscriptionId: 'sub-1',
        periodEnd: '1998-09-20T10:00:00.000Z',
      }),
      h.deps,
    );

    expect(result).toEqual({ ok: true, value: { processed: true } });
    expect(h.subscriptions.get(h.subscription.id)?.status).toBe('canceled');
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(now);
    expect(h.orders).toHaveLength(1);
  });

  it('does not let a failed invoice reopen a provider-canceled subscription', async () => {
    const h = await subscribedHarness();
    await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: 'evt-cancel-before-failure',
        type: 'customer.subscription.deleted',
        subscriptionId: 'sub-1',
        status: 'canceled',
        currentPeriodEnd: '1998-08-20T10:00:00.000Z',
        endedAt: now,
      }),
      h.deps,
    );

    const failure = await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({
        id: 'evt-failure-after-cancel',
        type: 'invoice.payment_failed',
        invoiceId: 'in-failed-after-cancel',
        subscriptionId: 'sub-1',
      }),
      h.deps,
    );
    const paid = await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({
        id: 'evt-paid-after-cancel',
        type: 'invoice.paid',
        invoiceId: 'in-paid-after-cancel',
        subscriptionId: 'sub-1',
        periodEnd: '1998-09-20T10:00:00.000Z',
      }),
      h.deps,
    );

    expect(failure).toEqual({ ok: true, value: { processed: true } });
    expect(paid).toEqual({ ok: true, value: { processed: true } });
    expect(h.subscriptions.get(h.subscription.id)).toMatchObject({
      status: 'canceled',
      currentPeriodEnd: now,
    });
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(now);
    expect(h.orders).toHaveLength(1);
    expect(h.queued).toHaveLength(1);
    expect(h.queued[0]?.payload.kind).toBe('subscription-ended');
  });

  it('marks a refunded order and revokes its grant', async () => {
    const h = harness();
    await fulfillStripeWebhook(tenantA, completedEvent(), h.deps);

    const result = await fulfillStripeWebhook(tenantA, adjustmentEvent(), h.deps, 'simulated');

    expect(result).toEqual({ ok: true, value: { processed: true } });
    expect(h.orders[0]?.status).toBe('refunded');
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(now);
    expect(h.refundTransitions()).toBe(1);
    expect(h.transferredRevocations).toEqual([{
      tenantId: tenantA.id,
      originMemberId: h.orders[0]?.memberId,
      productId: h.orders[0]?.productId,
      mode: h.orders[0]?.mode,
      at: now,
      keep: 0,
    }]);
  });

  it('cancels Stripe before locally canceling a refunded recurring subscription', async () => {
    const h = await subscribedHarness();
    await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({
        id: 'evt-renew-before-refund',
        type: 'invoice.paid',
        invoiceId: 'in-renew-before-refund',
        subscriptionId: 'sub-1',
        periodEnd: '1998-09-14T10:00:00.000Z',
      }),
      h.deps,
    );

    const refunded = await fulfillStripeWebhook(
      tenantA,
      adjustmentEvent({
        id: 'evt_refund-recurring',
        paymentIntentId: 'pi-in-renew-before-refund',
      }),
      h.deps,
    );
    const latePaid = await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({
        id: 'evt-late-paid-after-refund',
        type: 'invoice.paid',
        invoiceId: 'in-late-after-refund',
        subscriptionId: 'sub-1',
        periodEnd: '1998-10-14T10:00:00.000Z',
      }),
      h.deps,
    );

    expect(refunded).toEqual({ ok: true, value: { processed: true } });
    expect(latePaid).toEqual({ ok: true, value: { processed: true } });
    expect(h.providerCancellations).toEqual([
      {
        tenantId: tenantA.id,
        providerSubscriptionId: 'sub-1',
        mode: 'live',
        idempotencyKey: `payment-adjustment-evt_refund-recurring-${h.subscription.id}`,
      },
    ]);
    expect(h.subscriptions.get(h.subscription.id)).toMatchObject({
      status: 'canceled',
      currentPeriodEnd: '1998-09-14T10:00:00.000Z',
    });
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(now);
    expect(h.orders.map((order) => order.status)).toEqual(['paid', 'refunded']);
  });

  it.each([
    ['charge.refunded', 'paymentIntent'],
    ['charge.refunded', 'charge'],
    ['charge.dispute.created', 'paymentIntent'],
    ['charge.dispute.created', 'charge'],
  ] as const)(
    'handles %s for a renewal correlated only by %s and revokes access',
    async (type, correlation) => {
      const h = await subscribedHarness();
      const chargeId = correlation === 'charge' ? 'ch-renewal' : null;
      const paymentIntentId = correlation === 'paymentIntent' ? 'pi-renewal' : null;
      const renewal: PaymentWebhookEvent = {
        id: 'evt-renewal-correlation',
        type: 'invoice.paid',
        objectId: 'in-renewal',
        checkoutSession: null,
        invoice: {
          subscriptionId: 'sub-1',
          chargeId,
          paymentIntentId,
          amountCents: 2900,
          currency: 'PLN',
          periodEnd: '1998-09-14T10:00:00.000Z',
        },
      };

      expect(await fulfillStripeWebhook(tenantA, renewal, h.deps)).toEqual(ok({ processed: true }));
      expect(h.orders).toHaveLength(2);
      expect(h.orders[1]?.status).toBe('paid');
      expect(h.orders[1]?.providerObjectIds).toEqual({
        invoice: 'in-renewal',
        subscription: 'sub-1',
        [correlation]: chargeId ?? paymentIntentId,
      });
      expect(Array.from(h.grants.values())[0]?.expiresAt).toBe('1998-09-17T10:00:00.000Z');

      const adjustment: PaymentWebhookEvent = {
        id: 'evt-renewal-adjustment',
        type,
        objectId: type === 'charge.refunded' ? 'ch-renewal' : 'dp-renewal',
        checkoutSession: null,
        adjustment: {
          chargeId,
          paymentIntentId,
          invoiceId: null,
          ...(type === 'charge.refunded'
            ? { refund: { full: true, amountRefundedCents: 2900, amountCents: 2900 } }
            : {}),
        },
      };

      expect(await fulfillStripeWebhook(tenantA, adjustment, h.deps)).toEqual(ok({ processed: true }));
      expect(h.orders.map((order) => order.status)).toEqual(['paid', 'refunded']);
      expect(h.subscriptions.get(h.subscription.id)?.status).toBe('canceled');
      expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(now);
      expect(h.refundTransitions()).toBe(1);
      expect(h.providerCancellations).toEqual([{
        tenantId: tenantA.id,
        providerSubscriptionId: 'sub-1',
        mode: 'live',
        idempotencyKey: `payment-adjustment-evt-renewal-adjustment-${h.subscription.id}`,
      }]);
    },
  );

  const firstInvoiceHarness = async (checkout: { paymentIntentId?: string | null; chargeId?: string } = {}) => {
    const h = harness({ prices: [monthlyPrice('tenant-a')] });
    const completed = await fulfillStripeWebhook(
      tenantA,
      completedEvent({
        priceId: 'price-monthly',
        subscriptionId: 'sub-1',
        invoiceId: 'in-first',
        paymentIntentId: checkout.paymentIntentId ?? null,
        ...(checkout.chargeId === undefined ? {} : { chargeId: checkout.chargeId }),
      }),
      h.deps,
    );
    expect(completed).toEqual(ok({ processed: true }));
    return h;
  };
  const firstInvoicePaid = (id: string) => invoiceEvent({
    id,
    type: 'invoice.paid',
    invoiceId: 'in-first',
    subscriptionId: 'sub-1',
    periodEnd: '1998-08-14T10:00:00.000Z',
  });

  it.each([
    ['charge.refunded', 'paymentIntent'],
    ['charge.refunded', 'charge'],
    ['charge.dispute.created', 'paymentIntent'],
    ['charge.dispute.created', 'charge'],
  ] as const)(
    'handles %s for the first subscription payment correlated only by %s after invoice.paid stores it',
    async (type, correlation) => {
      const h = await firstInvoiceHarness();
      expect(h.orders[0]?.providerObjectIds).not.toHaveProperty('paymentIntent');
      expect(h.orders[0]?.providerObjectIds).not.toHaveProperty('charge');

      expect(await fulfillStripeWebhook(tenantA, firstInvoicePaid('evt-first-paid'), h.deps)).toEqual(ok({ processed: true }));
      expect(await fulfillStripeWebhook(tenantA, firstInvoicePaid('evt-first-paid-again'), h.deps)).toEqual(ok({ processed: false }));

      expect(h.orders).toHaveLength(1);
      expect(h.orders[0]?.providerObjectIds).toMatchObject({
        checkoutSession: 'cs-1',
        invoice: 'in-first',
        subscription: 'sub-1',
        paymentIntent: 'pi-in-first',
        charge: 'ch-in-first',
      });
      expect(h.grants.size).toBe(1);
      expect(new Set(h.autoInvoiceJobs.map((job) => job.orderId))).toEqual(new Set([h.orders[0]?.id]));

      const chargeId = correlation === 'charge' ? 'ch-in-first' : null;
      const paymentIntentId = correlation === 'paymentIntent' ? 'pi-in-first' : null;
      const adjustment: PaymentWebhookEvent = {
        id: 'evt-first-adjustment',
        type,
        objectId: type === 'charge.refunded' ? 'ch-in-first' : 'dp-first',
        checkoutSession: null,
        adjustment: {
          chargeId,
          paymentIntentId,
          invoiceId: null,
          ...(type === 'charge.refunded'
            ? { refund: { full: true, amountRefundedCents: 2900, amountCents: 2900 } }
            : {}),
        },
      };

      expect(await fulfillStripeWebhook(tenantA, adjustment, h.deps)).toEqual(ok({ processed: true }));
      expect(h.orders.map((order) => order.status)).toEqual(['refunded']);
      expect(h.subscriptions.get(Array.from(h.subscriptions.keys())[0] ?? '')?.status).toBe('canceled');
      expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(now);
      expect(h.refundTransitions()).toBe(1);
      expect(h.providerCancellations).toHaveLength(1);
    },
  );

  it('keeps payment references the first order already holds when invoice.paid reports others', async () => {
    const h = await firstInvoiceHarness({ paymentIntentId: 'pi-checkout' });

    expect(await fulfillStripeWebhook(tenantA, firstInvoicePaid('evt-first-paid'), h.deps)).toEqual(ok({ processed: true }));

    expect(h.orders).toHaveLength(1);
    expect(h.orders[0]?.providerObjectIds).toMatchObject({ paymentIntent: 'pi-checkout', charge: 'ch-in-first' });
  });

  it('matches a dispute of the first payment when invoice.paid arrived before the checkout', async () => {
    const h = harness({ prices: [monthlyPrice('tenant-a')] });
    expect(await fulfillStripeWebhook(tenantA, firstInvoicePaid('evt-early-paid'), h.deps)).toEqual(ok({ processed: false }));
    expect(await fulfillStripeWebhook(
      tenantA,
      completedEvent({
        priceId: 'price-monthly',
        subscriptionId: 'sub-1',
        invoiceId: 'in-first',
        paymentIntentId: 'pi-in-first',
        chargeId: 'ch-in-first',
      }),
      h.deps,
    )).toEqual(ok({ processed: true }));
    expect(h.orders[0]?.providerObjectIds).toMatchObject({ paymentIntent: 'pi-in-first', charge: 'ch-in-first' });

    const dispute: PaymentWebhookEvent = {
      id: 'evt-early-dispute',
      type: 'charge.dispute.created',
      objectId: 'dp-early',
      checkoutSession: null,
      adjustment: { chargeId: 'ch-in-first', paymentIntentId: null, invoiceId: null },
    };

    expect(await fulfillStripeWebhook(tenantA, dispute, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders.map((order) => order.status)).toEqual(['refunded']);
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(now);
  });

  it('applies a subscription deletion that lands after a refund-driven cancellation', async () => {
    const h = await subscribedHarness();
    await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({
        id: 'evt-renew-before-deletion',
        type: 'invoice.paid',
        invoiceId: 'in-renew-before-deletion',
        subscriptionId: 'sub-1',
        periodEnd: '1998-09-14T10:00:00.000Z',
      }),
      h.deps,
    );
    await fulfillStripeWebhook(
      tenantA,
      adjustmentEvent({
        id: 'evt_refund-before-deletion',
        paymentIntentId: 'pi-in-renew-before-deletion',
      }),
      h.deps,
    );

    const deleted = await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: 'evt-deletion-after-refund',
        type: 'customer.subscription.deleted',
        subscriptionId: 'sub-1',
        status: 'canceled',
        currentPeriodEnd: '1998-09-14T10:00:00.000Z',
        endedAt: '1998-07-14T09:59:59.000Z',
        createdAt: '1998-07-14T09:59:59.000Z',
      }),
      h.deps,
    );

    expect(deleted).toEqual({ ok: true, value: { processed: true } });
    expect(h.subscriptions.get(h.subscription.id)).toMatchObject({
      status: 'canceled',
      currentPeriodEnd: '1998-07-14T09:59:59.000Z',
    });
    expect(h.queued).toEqual([
      {
        to: 'buyer@example.com',
        payload: expect.objectContaining({
          kind: 'subscription-ended',
          accessEndsAt: '1998-07-14T09:59:59.000Z',
        }),
      },
    ]);
  });

  it.each(['grace expiry', 'credential change', 'claim takeover', 'credential refresh'] as const)('settles an admitted provider cancellation according to its claim after %s', async (scenario) => {
    const h = await subscribedHarness();
    await fulfillStripeWebhook(tenantA, invoiceEvent({
      id: 'evt-renew-before-grace', type: 'invoice.paid', invoiceId: 'in-renew-before-grace', subscriptionId: 'sub-1',
    }), h.deps);
    const credentialDigest = 'a'.repeat(64);
    const switchRow = {
      id: 'switch-original', organizationId: 'org-fixture', at: now,
      change: { to: 'workspace' as const, sameAccountProof: true, credentialDigest },
    };
    let state: StripeWebhookSourceState = {
      source: 'workspace', organizationId: switchRow.organizationId, latestSwitch: switchRow,
      credentialDigest, observedAt: '1998-07-14T10:59:00.000Z',
    };
    h.setNow(state.observedAt);
    const event = { ...adjustmentEvent({ id: 'evt_refund-at-grace', paymentIntentId: 'pi-in-renew-before-grace' }),
      mode: 'live' as const, livemode: true };
    const finalize = vi.spyOn(h.deps.processedPaymentEvents, 'finalize');
    const cancelSubscription = vi.fn<PaymentProvider['cancelSubscription']>(async () => {
      const observedAt = '1998-07-14T11:01:00.000Z';
      h.setNow(observedAt);
      state = scenario === 'grace expiry' ? { ...state, observedAt } : {
        ...state, observedAt, credentialDigest: 'b'.repeat(64),
        latestSwitch: { ...switchRow, id: 'switch-later', at: '1998-07-14T11:00:00.000Z' },
      };
      if (scenario === 'claim takeover') finalize.mockRejectedValueOnce(new Error('Payment event claim is no longer held'));
      return ok({ canceled: true, alreadySettled: false });
    });
    h.deps.payment.cancelSubscription = cancelSubscription;
    const { secretCrypto, tenantSecrets } = createLegacyCheckoutHarness().checkoutDeps;
    if (secretCrypto === undefined) throw new Error('Missing secret crypto fixture');
    let envelope = secretCrypto.encrypt('rk_live_golden');
    const record = vi.fn(async () => { throw new Error('Unexpected rejection'); });
    const deps = { ...h.deps, tenantSecrets,
      paymentEventRejections: { recordSourceRefusal: async () => undefined, record, resolve: async () => undefined, listUnresolved: async () => [] },
    };
    const read = vi.fn(async () => state);
    const stripeWebhookSource = createStripeWebhookSourceFake(() => deps, read, () => envelope);
    if (scenario === 'credential refresh') {
      state = { ...state, source: 'workspace', latestSwitch: null };
      deps.payment.enrichWebhookInvoice = async (enriched) => {
        envelope = secretCrypto.encrypt('rk_live_refreshed');
        return ok(enriched);
      };
    }
    const admission: StripeWebhookAdmission = { endpoint: scenario === 'credential refresh' ? { kind: 'workspace' } : { kind: 'organization', organizationId: 'org-fixture' }, mode: 'live', stripeWebhookSource,
      secretCrypto: { ...secretCrypto, decrypt: ({ ciphertext }) => ok(ciphertext) },
    };
    const outcome = await applyStripeWebhookDelivery(tenantA, event, admission, deps);
    if (scenario === 'claim takeover') {
      expect(outcome).toMatchObject({ ok: false, error: { code: 'internal' } });
      expect(h.subscriptions.get(h.subscription.id)?.status).toBe('active');
      expect(h.orders.map((order) => order.status)).toEqual(['paid', 'paid']);
      expect(h.refundTransitions()).toBe(0);
    } else {
      expect(outcome).toEqual(ok({ received: true, processed: true }));
      expect(h.subscriptions.get(h.subscription.id)?.status).toBe('canceled');
      expect(h.orders.map((order) => order.status)).toEqual(['paid', 'refunded']);
      expect(h.refundTransitions()).toBe(1);
    }
    expect(finalize).toHaveBeenCalledWith(tenantA.id, event.id, expect.any(String), expect.any(Function));
    expect(finalize.mock.calls[0]?.[3]()).toBe(state.observedAt);
    expect(cancelSubscription).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ providerSubscriptionId: 'sub-1' }), { restrictedKey: scenario === 'credential refresh' ? 'rk_live_refreshed' : 'rk_live_golden' });
    expect(read).toHaveBeenCalledTimes(2);
    expect(record).not.toHaveBeenCalled();
    expect(h.errors.join(' ')).not.toContain('inherited-source');
    if (scenario === 'grace expiry') {
      expect(await applyStripeWebhookDelivery(tenantA, { ...event, id: 'evt_refund_after_grace' }, admission, deps))
        .toEqual(ok({ received: true, processed: false }));
      expect(read).toHaveBeenCalledTimes(4);
      expect(cancelSubscription).toHaveBeenCalledOnce();
      expect(h.errors).toEqual([`[organization-stripe-webhook] inactive-source tenant=${tenantA.id} mode=live event=evt_refund_after_grace type=${event.type}`]);
    }
  });

  it('keeps local recurring access intact when Stripe cancellation fails', async () => {
    const h = await subscribedHarness();
    await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({
        id: 'evt-renew-before-failed-refund',
        type: 'invoice.paid',
        invoiceId: 'in-renew-before-failed-refund',
        subscriptionId: 'sub-1',
        periodEnd: '1998-09-14T10:00:00.000Z',
      }),
      h.deps,
    );
    h.deps.payment.cancelSubscription = async () => err(validation('Stripe is unavailable'));
    const grantBefore = Array.from(h.grants.values())[0]?.expiresAt;

    const refunded = await fulfillStripeWebhook(
      tenantA,
      adjustmentEvent({
        id: 'evt_refund-provider-failure',
        paymentIntentId: 'pi-in-renew-before-failed-refund',
      }),
      h.deps,
    );

    expect(refunded).toMatchObject({
      ok: false,
      error: { code: 'validation', message: 'Stripe is unavailable' },
    });
    expect(h.subscriptions.get(h.subscription.id)?.status).toBe('active');
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(grantBefore);
    expect(h.orders.map((order) => order.status)).toEqual(['paid', 'paid']);
  });

  it('applies a duplicate refund delivery exactly once', async () => {
    const h = harness();
    await fulfillStripeWebhook(tenantA, completedEvent(), h.deps);
    const event = adjustmentEvent();

    const first = await fulfillStripeWebhook(tenantA, event, h.deps);
    const second = await fulfillStripeWebhook(tenantA, event, h.deps);

    expect(first).toEqual({ ok: true, value: { processed: true } });
    expect(second).toEqual({ ok: true, value: { processed: false } });
    expect(h.orders[0]?.status).toBe('refunded');
    expect(h.refundTransitions()).toBe(1);
  });

  it('keeps the grant when an older order is refunded and a newer paid order remains', async () => {
    const h = harness();
    await fulfillStripeWebhook(tenantA, completedEvent(), h.deps);
    await fulfillStripeWebhook(
      tenantA,
      completedEvent({ id: 'evt-2', objectId: 'cs-2', paymentIntentId: 'pi-2' }),
      h.deps,
    );

    const result = await fulfillStripeWebhook(tenantA, adjustmentEvent(), h.deps);

    expect(result).toEqual({ ok: true, value: { processed: true } });
    expect(h.orders.map((order) => order.status)).toEqual(['refunded', 'paid']);
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBeNull();
    expect(h.transferredRevocations).toEqual([{
      tenantId: tenantA.id,
      originMemberId: h.orders[0]?.memberId,
      productId: h.orders[0]?.productId,
      mode: h.orders[0]?.mode,
      at: now,
      keep: 0,
    }]);
  });

  it('keeps the grant and the subscription when only part of the charge is refunded', async () => {
    const h = await subscribedHarness();
    const grantBefore = Array.from(h.grants.values())[0]?.expiresAt;

    const result = await fulfillStripeWebhook(
      tenantA,
      adjustmentEvent({
        refund: { full: false, amountRefundedCents: 1000, amountCents: 2900 },
      }),
      h.deps,
    );

    expect(result).toEqual({ ok: true, value: { processed: true } });
    expect(h.orders.map((order) => order.status)).toEqual(['partially_refunded']);
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(grantBefore);
    expect(h.subscriptions.get(h.subscription.id)?.status).toBe('active');
    expect(h.providerCancellations).toEqual([]);
  });

  it('keeps the grant when the remaining order of the subscription is partially refunded', async () => {
    const h = await subscribedHarness();
    await fulfillStripeWebhook(
      tenantA,
      invoiceEvent({
        id: 'evt-renew-before-partial',
        type: 'invoice.paid',
        invoiceId: 'in-renew-before-partial',
        subscriptionId: 'sub-1',
        periodEnd: '1998-09-14T10:00:00.000Z',
      }),
      h.deps,
    );
    await fulfillStripeWebhook(
      tenantA,
      adjustmentEvent({
        id: 'evt-partial-on-renewal',
        paymentIntentId: 'pi-in-renew-before-partial',
        refund: { full: false, amountRefundedCents: 1000, amountCents: 2900 },
      }),
      h.deps,
    );
    const grantBefore = Array.from(h.grants.values())[0]?.expiresAt;

    const refunded = await fulfillStripeWebhook(
      tenantA,
      adjustmentEvent({ id: 'evt-full-on-first-order', paymentIntentId: 'pi-1' }),
      h.deps,
    );

    expect(refunded).toEqual({ ok: true, value: { processed: true } });
    expect(h.orders.map((order) => order.status)).toEqual(['refunded', 'partially_refunded']);
    expect(h.subscriptions.get(h.subscription.id)?.status).toBe('active');
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(grantBefore);
  });

  it.each(['charge.refunded', 'charge.dispute.created'] as const)(
    'revokes the grant when %s removes the last paid order',
    async (type) => {
      const h = harness();
      await fulfillStripeWebhook(
        tenantA,
        completedEvent({ paymentIntentId: 'pi-last' }),
        h.deps,
      );

      const result = await fulfillStripeWebhook(
        tenantA,
        adjustmentEvent({ id: `evt-${type}`, type, paymentIntentId: 'pi-last' }),
        h.deps,
      );

      expect(result).toEqual({ ok: true, value: { processed: true } });
      expect(h.orders[0]?.status).toBe('refunded');
      expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(now);
    },
  );
});

describe('staff refunds on charge.refunded', () => {
  it.each([
    ['a partial', { full: false, amountRefundedCents: 1000, amountCents: 4900 }, 'partially_refunded'],
    ['a full', { full: true, amountRefundedCents: 4900, amountCents: 4900 }, 'refunded'],
  ] as const)('makes the waiting staff refunds of the order due after %s refund and kicks the dispatcher', async (_label, refund, status) => {
    const h = harness();
    await fulfillStripeWebhook(tenantA, completedEvent({ paymentIntentId: 'pi-staff' }), h.deps);
    const order = h.orders[0];
    if (order === undefined) throw new Error('Order missing');
    h.waitingStaffRefunds.push(newOrderStaffRefund({
      id: 'refund-1', tenantId: tenantA.id, orderId: order.id, paymentIntentId: 'pi-staff', currency: 'PLN', kind: 'amount', amountCents: 1000,
      requestKey: 'req-1', requestedByUserId: 'owner', requestedByEmail: 'owner@example.com', note: null, restocked: false, removedFromPackingList: false, now,
    }));

    expect(await fulfillStripeWebhook(tenantA, adjustmentEvent({ id: `evt_${status}`, paymentIntentId: 'pi-staff', refund }), h.deps)).toEqual({ ok: true, value: { processed: true } });
    expect(h.orders[0]?.status).toBe(status);
    expect(h.staffRefundNotes).toStrictEqual([`${tenantA.id}:${order.id}:${now}`]);
    expect(h.refundKicks()).toBe(1);
    expect(h.warnings).toContain(`[order-refund] staff refund due again after charge.refunded tenant=${tenantA.id} order=${order.id} refund=refund-1`);
    expect(h.warnings.filter((warning) => warning.includes('evt_'))).toStrictEqual(refund.full
      ? [`[order-refund] external refund fulfilment skipped tenant=${tenantA.id} order=${order.id} event=evt_${status} reason=not_to_pack`]
      : []);
  });

  it('notes no staff refund for a dispute and does not kick the dispatcher without a waiting refund', async () => {
    const h = harness();
    await fulfillStripeWebhook(tenantA, completedEvent({ paymentIntentId: 'pi-staff' }), h.deps);
    await fulfillStripeWebhook(tenantA, adjustmentEvent({ id: 'evt-dispute', type: 'charge.dispute.created', paymentIntentId: 'pi-staff' }), h.deps);
    expect(h.staffRefundNotes).toStrictEqual([]);
    await fulfillStripeWebhook(tenantA, adjustmentEvent({ id: 'evt-partial', paymentIntentId: 'pi-staff', refund: { full: false, amountRefundedCents: 100, amountCents: 4900 } }), h.deps);
    expect(h.staffRefundNotes).toHaveLength(1);
    expect(h.refundKicks()).toBe(0);
  });
});

describe('simulated subscription lifecycle', () => {
  it('drives invoice.paid through the webhook path on simulate-cycle', async () => {
    const h = await subscribedHarness();

    const cycled = await simulateSubscriptionCycle(tenantA, h.subscription.id, h.deps);

    expect(cycled).toMatchObject({
      ok: true,
      value: { processed: true, subscription: { status: 'active' } },
    });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ kind: 'recurring', status: 'paid' });
    if (cycled.ok) {
      expect(cycled.value.subscription.currentPeriodEnd > h.subscription.currentPeriodEnd).toBe(true);
      expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(
        '1998-09-17T10:00:00.000Z',
      );
    }
  });

  it('marks past_due on simulate-failure without touching the grant', async () => {
    const h = await subscribedHarness();
    const expiresBefore = Array.from(h.grants.values())[0]?.expiresAt;

    const failed = await simulateSubscriptionFailure(tenantA, h.subscription.id, h.deps);

    expect(failed).toMatchObject({
      ok: true,
      value: { processed: true, subscription: { status: 'past_due' } },
    });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ status: 'failed' });
    expect(Array.from(h.grants.values())[0]?.expiresAt).toBe(expiresBefore);
  });

  it('is not found when simulating a cycle for an unknown subscription', async () => {
    const h = harness({ prices: [monthlyPrice('tenant-a')] });
    const result = await simulateSubscriptionCycle(tenantA, 'missing-sub', h.deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('rejects simulating a subscription that has no provider subscription id', async () => {
    const h = await subscribedHarness();
    h.subscriptions.set(h.subscription.id, { ...h.subscription, providerSubscriptionId: null });
    const result = await simulateSubscriptionCycle(tenantA, h.subscription.id, h.deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('rejects simulating a failure on an already-canceled subscription', async () => {
    const h = await subscribedHarness();
    h.subscriptions.set(h.subscription.id, { ...h.subscription, status: 'canceled' });
    const result = await simulateSubscriptionFailure(tenantA, h.subscription.id, h.deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('cancels instead of renewing when cancelAtPeriodEnd is set', async () => {
    const h = await subscribedHarness();
    await fulfillStripeWebhook(
      tenantA,
      subscriptionEvent({
        id: 'evt-4',
        type: 'customer.subscription.updated',
        subscriptionId: 'sub-1',
        cancelAtPeriodEnd: true,
        status: 'active',
      }),
      h.deps,
    );

    const cycled = await simulateSubscriptionCycle(tenantA, h.subscription.id, h.deps);

    expect(cycled).toMatchObject({
      ok: true,
      value: { processed: true, subscription: { status: 'canceled' } },
    });
    expect(h.orders).toHaveLength(1);
    expect(h.subscriptions.get(h.subscription.id)?.currentPeriodEnd).toBe(
      h.subscription.currentPeriodEnd,
    );
  });
});

const testCheckout = async (recurring = false) => {
  const h = harness({ prices: recurring ? [monthlyPrice(tenantA.id)] : [] });
  await fulfillStripeWebhook(tenantA, completedEvent(), h.deps);
  const liveOrder = h.orders[0];
  if (liveOrder === undefined) throw new Error('Missing live order fixture');
  h.orders.push({ ...liveOrder, id: 'test-order', mode: 'test', status: 'pending',
    priceId: recurring ? 'price-monthly' : null, kind: recurring ? 'recurring' : 'one_time',
    providerObjectIds: { checkoutSession: 'cs-test' } });
  const event: PaymentWebhookEvent = { ...completedEvent({ id: 'evt-test', objectId: 'cs-test', paymentIntentId: 'pi-test',
    ...(recurring ? { priceId: 'price-monthly', subscriptionId: 'sub-test' } : {}) }), mode: 'test', livemode: false };
  return { h, event, liveOrder };
};

it('releases the claim without applying or recording a delivery refused by the transactional source check', async () => {
  const h = createLegacyCheckoutHarness();
  const claim = h.webhookDeps.processedPaymentEvents;
  const acquire = claim.claim.bind(claim);
  const release = vi.spyOn(claim, 'release');
  const resolve = vi.fn(async () => undefined);
  const record = vi.fn(async () => { throw new Error('Unexpected rejection'); });
  const { secretCrypto, tenantSecrets } = h.checkoutDeps;
  if (secretCrypto === undefined) throw new Error('Missing secret crypto fixture');
  const deps = { ...h.webhookDeps, tenantSecrets, paymentEventRejections: { recordSourceRefusal: async () => undefined, record, resolve, listUnresolved: async () => [] } };
  const digest = 'a'.repeat(64);
  let observedAt = '2026-01-01T00:59:59.999Z';
  const stripeWebhookSource = createStripeWebhookSourceFake(() => deps, async () => ({
    source: 'workspace', organizationId: 'org-fixture', credentialDigest: digest, observedAt,
    latestSwitch: { id: 'switch', organizationId: 'org-fixture', at: '2026-01-01T00:00:00.000Z',
      change: { to: 'workspace', sameAccountProof: true, credentialDigest: digest } },
  }));
  const acquireSpy = vi.spyOn(claim, 'claim').mockImplementation(async (...input) => {
    const status = await acquire(...input);
    observedAt = '2026-01-01T01:00:00.000Z';
    return status;
  });
  const admission: StripeWebhookAdmission = { endpoint: { kind: 'organization', organizationId: 'org-fixture' }, mode: 'live', secretCrypto, stripeWebhookSource };
  const event = { ...completedEvent({ tenantId: legacyTenant.id, productId: 'course-1' }), mode: 'live' as const, livemode: true };
  expect(await applyStripeWebhookDelivery(legacyTenant, event, admission, deps)).toEqual(ok({ received: true, processed: false }));
  expect(acquireSpy).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledExactlyOnceWith(legacyTenant.id, event.id, expect.any(String));
  expect(h.orders).toEqual([]);
  expect(h.refundJobs).toEqual([]);
  expect(record).not.toHaveBeenCalled();
  expect(resolve).not.toHaveBeenCalled();
  expect(h.errors).toEqual([`[organization-stripe-webhook] inactive-source tenant=${legacyTenant.id} mode=live event=evt_1 type=${event.type}`]);
});

it.each(['lock', 'receipt'] as const)('keeps the accepted delivery answer when outcome %s fails', async (failure) => {
  const setup = async (fail: boolean) => {
    const { h, event } = await testCheckout();
    event.id = 'evt_outcome_ok';
    const { secretCrypto, tenantSecrets } = createLegacyCheckoutHarness().checkoutDeps;
    if (secretCrypto === undefined) throw new Error('Missing secret crypto fixture');
    const upsert = vi.fn(tenantSecrets.upsert);
    if (fail && failure === 'receipt') upsert.mockRejectedValueOnce(new Error('Receipt write details'));
    const deps = { ...h.deps, tenantSecrets: { ...tenantSecrets, upsert }, paymentEventRejections: {
      recordSourceRefusal: async () => undefined,
      record: async () => { throw new Error('Unexpected rejection'); }, resolve: async () => undefined, listUnresolved: async () => [],
    } };
    const source = createStripeWebhookSourceFake(() => deps);
    let guards = 0;
    const admission: StripeWebhookAdmission = {
      endpoint: { kind: 'workspace' }, mode: 'test', secretCrypto,
      stripeWebhookSource: {
        ...source,
        run: (tenantId, mode, action) => {
          if (++guards === 2 && fail && failure === 'lock') throw new Error('Lock failure details');
          return source.run(tenantId, mode, action);
        },
      },
    };
    const deliver = () => applyStripeWebhookDelivery(tenantA, event, admission, deps);
    return { h, event, upsert, deliver };
  };
  const baseline = await setup(false);
  const expected = await baseline.deliver();
  expect(expected).toEqual(ok({ received: true, processed: true }));
  expect(baseline.h.errors).toEqual([]);
  const { h, event, upsert, deliver } = await setup(true);
  expect(await deliver()).toEqual(expected);
  expect(h.errors).toEqual([`[stripe-webhook] could not record outcome tenant=${tenantA.id} event=evt_outcome_ok`]);
  expect(h.orders.filter((order) => order.mode === 'test')).toEqual([expect.objectContaining({ status: 'paid' })]);
  expect(h.events.has(`test:${event.id}`)).toBe(true);
  expect(await deliver()).toEqual(ok({ received: true, processed: false }));
  expect(h.orders).toHaveLength(2);
  expect(h.autoInvoiceJobs).toHaveLength(2);
  expect(upsert).toHaveBeenLastCalledWith(tenantA.id, expect.objectContaining({ key: 'stripe.testLastEventAt' }));
});

it.each(['lock', 'record'] as const)('keeps the refused delivery answer when outcome %s fails', async (failure) => {
  const h = createLegacyCheckoutHarness();
  const { secretCrypto, tenantSecrets } = h.checkoutDeps;
  if (secretCrypto === undefined) throw new Error('Missing secret crypto fixture');
  const record = vi.fn<PaymentEventRejectionRepository['record']>(async (tenantId, { seenAt, ...input }) => ({
    ...input, tenantId, firstSeenAt: seenAt, lastSeenAt: seenAt, attempts: 1, resolvedAt: null,
  }));
  const deps = { ...h.webhookDeps, tenantSecrets, paymentEventRejections: { recordSourceRefusal: async () => undefined, record, resolve: async () => undefined, listUnresolved: async () => [] } };
  const source = createStripeWebhookSourceFake(() => deps);
  let guards = 0;
  const admission: StripeWebhookAdmission = {
    endpoint: { kind: 'workspace' }, mode: 'live', secretCrypto,
    stripeWebhookSource: {
      ...source,
      run: (tenantId, mode, action) => {
        if (++guards === 4 && failure === 'lock') throw new Error('Lock failure details');
        return source.run(tenantId, mode, action);
      },
    },
  };
  const event = { ...completedEvent({ tenantId: legacyTenant.id, productId: '' }), mode: 'live' as const, livemode: true };
  const expected = await applyStripeWebhookDelivery(legacyTenant, event, admission, deps);
  expect(expected).toMatchObject({ ok: false, error: { code: 'validation' } });
  expect(record).toHaveBeenCalledOnce();
  if (failure === 'record') record.mockRejectedValueOnce(new Error('Refusal write details'));
  expect(await applyStripeWebhookDelivery(legacyTenant, event, admission, deps)).toEqual(expected);
  expect(record).toHaveBeenCalledTimes(failure === 'record' ? 2 : 1);
  expect(h.errors.at(-1)).toBe(`[stripe-webhook] could not record outcome tenant=${legacyTenant.id} event=evt_1`);
});

describe('checkout stock commit in the payment webhook', () => {
  it('decrements a tracked product once for a paid live checkout and ignores the retried event', async () => {
    const h = harness({ productType: 'physical' });
    const stock = createStockRepositoryFake();
    stock.track(tenantA.id, 'product-1', 2);
    h.deps.stock = stock.repository;
    expect(await fulfillStripeWebhook(tenantA, completedEvent(), h.deps)).toEqual(ok({ processed: true }));
    expect(await fulfillStripeWebhook(tenantA, completedEvent(), h.deps)).toEqual(ok({ processed: false }));
    expect(stock.levels.get(tenantA.id, 'product-1')).toMatchObject({ onHand: 1, reserved: 0 });
    expect(stock.events).toEqual([expect.objectContaining({ type: 'committed_late', quantity: -1, reference: { orderId: h.orders[0]?.id } })]);
  });

  it('does not commit stock while the checkout session is still unpaid', async () => {
    const h = harness({ productType: 'physical' });
    const stock = createStockRepositoryFake();
    stock.track(tenantA.id, 'product-1', 2);
    h.deps.stock = stock.repository;
    await fulfillStripeWebhook(tenantA, completedEvent({ paymentStatus: 'unpaid' }), h.deps);
    expect(stock.events).toEqual([]);
  });

  it('cancels a delayed payment that succeeds after the stock ran out and queues one refund instead of fulfilling it', async () => {
    const h = harness({ productType: 'physical' });
    const stock = createStockRepositoryFake();
    stock.track(tenantA.id, 'product-1', 0);
    h.deps.stock = stock.repository;
    h.deps.tenantAccess = { listStaffForTenant: async () => [{ userId: 'owner', email: 'owner@example.com', staffRole: 'owner', language: 'en' }] };
    const event = completedEvent({ id: 'evt-async', type: 'checkout.session.async_payment_succeeded', paymentIntentId: 'pi-async', amountTotalCents: 4900 });

    const notifyOrderPaid = vi.fn();
    h.deps.notifyOrderPaid = notifyOrderPaid;
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));

    expect(h.orders).toEqual([expect.objectContaining({ status: 'paid', cancelReason: 'out_of_stock', amountCents: 4900 })]);
    expect(notifyOrderPaid).not.toHaveBeenCalled();
    expect(h.orders[0]).not.toHaveProperty('fulfilmentStatus');
    const orderId = h.orders[0]?.id ?? '';
    expect(h.refundJobs).toEqual([expect.objectContaining({ orderId, paymentIntentId: 'pi-async', amountCents: 4900, idempotencyKey: `oos-refund-${orderId}`, status: 'pending' })]);
    expect(h.autoInvoiceJobs).toEqual([]);
    expect([...h.grants.values()]).toEqual([]);
    expect(h.enrollmentEmails).toEqual([]);
    expect(h.queued).toEqual([
      { to: 'buyer@example.com', payload: expect.objectContaining({ kind: 'order-sold-out-refund', orderId, amountCents: 4900, currency: 'PLN', productTitles: [expect.any(String)] }) },
      { to: 'owner@example.com', payload: expect.objectContaining({ kind: 'order-out-of-stock', orderId, amountCents: 4900, productTitles: [expect.any(String)] }) },
    ]);
    expect(stock.events).toEqual([]);
    expect(stock.levels.get(tenantA.id, 'product-1')).toMatchObject({ onHand: 0, reserved: 0 });
  });

  it('queues one sold-out refund e-mail for the buyer under an order-scoped id that a repeated enqueue keeps', async () => {
    const h = harness({ productType: 'physical' });
    const stock = createStockRepositoryFake();
    stock.track(tenantA.id, 'product-1', 0);
    h.deps.stock = stock.repository;
    const enqueued: Parameters<typeof h.deps.emailOutbox.enqueue>[0][] = [];
    const enqueue = h.deps.emailOutbox.enqueue;
    h.deps.emailOutbox = { ...h.deps.emailOutbox, enqueue: async (message) => { enqueued.push(message); return enqueue(message); } };

    expect(await fulfillStripeWebhook(tenantA, completedEvent({ amountTotalCents: 4900 }), h.deps)).toEqual(ok({ processed: true }));
    expect(await fulfillStripeWebhook(tenantA, completedEvent({ id: 'evt-redelivered', amountTotalCents: 4900 }), h.deps)).toEqual(ok({ processed: false }));

    const orderId = h.orders[0]?.id ?? '';
    const buyerEmails = enqueued.filter((message) => message.payload.kind === 'order-sold-out-refund');
    expect(buyerEmails).toEqual([expect.objectContaining({
      id: `order-sold-out-refund:${tenantA.id}:${orderId}`, tenantId: tenantA.id, to: 'buyer@example.com', onConflict: 'keep-existing',
      payload: expect.objectContaining({ language: 'pl', tenantName: tenantA.name, shopUrl: expect.stringMatching(/^https?:\/\/.+\/$/) }),
    })]);
    expect(h.refundJobs).toHaveLength(1);
  });

  it('records a cancelled order paid with zero without a refund job', async () => {
    const h = harness({ productType: 'physical', prices: [{ ...monthlyPrice(tenantA.id), kind: 'one_time', interval: null, amountCents: 0 }] });
    const stock = createStockRepositoryFake();
    stock.track(tenantA.id, 'product-1', 0);
    h.deps.stock = stock.repository;
    expect(await fulfillStripeWebhook(tenantA, completedEvent({ amountTotalCents: 0 }), h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders).toEqual([expect.objectContaining({ cancelReason: 'out_of_stock', amountCents: 0 })]);
    expect(h.refundJobs).toEqual([]);
    expect(stock.events).toEqual([]);
  });

  it('never touches live stock for a test-mode order', async () => {
    const { h, event } = await testCheckout();
    const stock = createStockRepositoryFake();
    stock.track(tenantA.id, 'product-1', 2);
    h.deps.stock = stock.repository;
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(stock.levels.get(tenantA.id, 'product-1')).toMatchObject({ onHand: 2, reserved: 0 });
    expect(stock.events).toEqual([]);
  });

  it('completes a test-mode order whose product is sold out in live stock without cancelling or refunding it', async () => {
    const { h, event } = await testCheckout();
    const stock = createStockRepositoryFake();
    stock.track(tenantA.id, 'product-1', 0);
    h.deps.stock = stock.repository;
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders.find((order) => order.id === 'test-order')).toMatchObject({ mode: 'test', status: 'paid' });
    expect(h.orders.find((order) => order.id === 'test-order')?.cancelReason ?? null).toBeNull();
    expect(h.refundJobs).toEqual([]);
    expect(h.queued.map((message) => message.payload.kind)).not.toContain('order-sold-out-refund');
    expect(stock.events).toEqual([]);
  });
});

describe('Stripe payment mode isolation', () => {
  it.each([
    ['test', false, 'cs-1'],
    ['live', true, 'cs-test'],
    ['test', true, 'cs-test'],
    ['live', false, 'cs-1'],
    ['test', false, 'cs-unknown'],
  ] as const)('ignores mode=%s livemode=%s checkout=%s without effects', async (mode, livemode, objectId) => {
    const { h } = await testCheckout();
    const ordersBefore = structuredClone(h.orders);
    const grantsBefore = structuredClone([...h.grants.values()]);
    const eventsBefore = h.events.size;
    const result = await fulfillStripeWebhook(tenantA, {
      ...completedEvent({ id: 'evt-isolation', objectId }), mode, livemode,
    }, h.deps);
    expect(result).toEqual(ok({ processed: false }));
    expect(h.orders).toEqual(ordersBefore);
    expect([...h.grants.values()]).toEqual(grantsBefore);
    expect(h.events.size).toBe(eventsBefore);
    expect(h.sent).toHaveLength(1);
    expect(h.warnings.some((message) => message.includes('ignored'))).toBe(true);
  });

  it.each([
    ['without a recorded order', undefined],
    ['against a staff test order', 'cs-test'],
  ] as const)('never provisions an anonymous buyer from a test-mode checkout %s', async (_case, objectId) => {
    const { h } = await testCheckout();
    const ensureUser = vi.spyOn(h.deps.authPort, 'ensureUser');
    const membersBefore = structuredClone([...h.members.values()]);
    const grantsBefore = structuredClone([...h.grants.values()]);
    const ordersBefore = structuredClone(h.orders);
    const event = completedEvent({ id: 'evt-anonymous-test', objectId: objectId ?? 'cs-anonymous-test', paymentIntentId: 'pi-anonymous-test', email: 'anonymous@example.com' });
    if (event.checkoutSession === null) throw new Error('Missing checkout');

    expect(await fulfillStripeWebhook(tenantA, {
      ...event, mode: 'test', livemode: false,
      checkoutSession: { ...event.checkoutSession, metadata: { ...event.checkoutSession.metadata, memberEmail: 'anonymous@example.com' } },
    }, h.deps)).toEqual(ok({ processed: false }));

    expect(ensureUser).not.toHaveBeenCalled();
    expect([...h.members.values()]).toEqual(membersBefore);
    expect([...h.grants.values()]).toEqual(grantsBefore);
    expect(h.orders).toEqual(ordersBefore);
    expect(h.queued).toEqual([]);
  });

  it('refuses to provision the buyer of a matching staff test order whose member row is gone at fulfilment', async () => {
    const { h, event, liveOrder } = await testCheckout();
    const staffMember = h.members.get(`${tenantA.id}:${liveOrder.memberId}`);
    if (staffMember === undefined) throw new Error('Missing staff member fixture');
    h.members.delete(`${tenantA.id}:${liveOrder.memberId}`);
    const findById = vi.spyOn(h.deps.members, 'findById').mockResolvedValueOnce(staffMember);
    const ensureUser = vi.spyOn(h.deps.authPort, 'ensureUser');
    const membersBefore = structuredClone([...h.members.values()]);
    const grantsBefore = structuredClone([...h.grants.values()]);
    const ordersBefore = structuredClone(h.orders);

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    expect(findById).toHaveBeenCalledWith(tenantA.id, liveOrder.memberId);
    expect(ensureUser).not.toHaveBeenCalled();
    expect([...h.members.values()]).toEqual(membersBefore);
    expect([...h.grants.values()]).toEqual(grantsBefore);
    expect(h.orders).toEqual(ordersBefore);
    expect(h.queued).toEqual([]);
  });

  it('refuses to create a member or account when test-mode fulfilment meets an unknown buyer', async () => {
    const h = harness();
    const ensureUser = vi.spyOn(h.deps.authPort, 'ensureUser');

    expect(await fulfillEnrollment(tenantA, {
      mode: 'test', email: 'anonymous@example.com', productId: 'product-1', expiresAt: null,
      language: null, source: 'stripe', sendEmail: true, allowUnpublished: true,
    }, h.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    expect(ensureUser).not.toHaveBeenCalled();
    expect(h.members.size).toBe(0);
    expect(h.grants.size).toBe(0);
    expect(h.queued).toEqual([]);
  });

  it('fulfills a recorded test checkout and queues one invoice job without email or consent', async () => {
    const { h, event, liveOrder } = await testCheckout();
    const dispatch = vi.spyOn(h.deps, 'dispatchEmail');
    const liveGrant = structuredClone([...h.grants.values()][0]);
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders).toHaveLength(2);
    expect(h.orders[0]).toEqual(liveOrder);
    expect(h.orders[1]).toMatchObject({ mode: 'test', status: 'paid' });
    expect([...h.grants.values()].filter((grant) => grant.mode === 'live')).toEqual([liveGrant]);
    expect([...h.grants.values()].filter((grant) => grant.mode === 'test')).toHaveLength(1);
    expect(h.sent).toHaveLength(1);
    expect(dispatch).not.toHaveBeenCalled();
    expect(h.queued).toEqual([]);
    expect(h.consents).toEqual([]);
    expect(h.autoInvoiceJobs).toHaveLength(2);
    expect(h.autoInvoiceJobs[1]).toMatchObject({ orderId: 'test-order', webhookEventId: `test:${event.id}`, status: 'queued' });
    expect(await fulfillStripeWebhook(tenantA, { ...event, id: 'evt-test-repeat' }, h.deps)).toEqual(ok({ processed: false }));
    expect(h.orders).toHaveLength(2);
    expect(h.autoInvoiceJobs).toHaveLength(2);
    expect(h.sent).toHaveLength(1);
  });

  it('rejects a test checkout with a live payment identifier even when its session matches', async () => {
    const { h, event } = await testCheckout();
    const liveOrder = h.orders[0];
    if (liveOrder === undefined || event.checkoutSession === null) throw new Error('Missing fixtures');
    liveOrder.providerObjectIds['paymentIntent'] = 'pi-live';
    expect(await fulfillStripeWebhook(tenantA, { ...event,
      checkoutSession: { ...event.checkoutSession, paymentIntentId: 'pi-live' },
    }, h.deps)).toEqual(ok({ processed: false }));
    expect(h.orders[1]?.status).toBe('pending');
  });

  it('fulfills a live checkout when a test order from the same country exists', async () => {
    const h = harness();
    const live = completedEvent({ objectId: 'cs-live-country', paymentIntentId: 'pi-live-country' });
    if (live.checkoutSession === null) throw new Error('Missing checkout');
    await fulfillStripeWebhook(tenantA, { ...completedEvent({ id: 'evt-prior', objectId: 'cs-test-country', paymentIntentId: 'pi-test-country' }),
      checkoutSession: { ...live.checkoutSession, customerCountry: 'PL' } }, h.deps);
    const prior = h.orders[0];
    if (prior === undefined) throw new Error('Missing prior order');
    h.orders[0] = { ...prior, mode: 'test', providerObjectIds: { checkoutSession: 'cs-test-country', paymentIntent: 'pi-test-country', customerCountry: 'PL' } };
    expect(await fulfillStripeWebhook(tenantA, { ...live, mode: 'live', livemode: true,
      checkoutSession: { ...live.checkoutSession, customerCountry: 'PL' } }, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders.find((order) => order.providerObjectIds['checkoutSession'] === 'cs-live-country'))
      .toMatchObject({ mode: 'live', status: 'paid', providerObjectIds: { customerCountry: 'PL' } });
    expect(h.warnings.some((message) => message.includes('order mode mismatch'))).toBe(false);
  });

  it('fulfills a test checkout when a live order from the same country exists', async () => {
    const { h, event, liveOrder } = await testCheckout();
    if (event.checkoutSession === null) throw new Error('Missing checkout');
    liveOrder.providerObjectIds['customerCountry'] = 'PL';
    expect(await fulfillStripeWebhook(tenantA, { ...event,
      checkoutSession: { ...event.checkoutSession, customerCountry: 'PL' } }, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders[1]).toMatchObject({ id: 'test-order', mode: 'test', status: 'paid' });
    expect(h.warnings.some((message) => message.includes('order mode mismatch'))).toBe(false);
  });

  it.each([
    ['DE', { customerCountry: 'DE' }],
    [null, {}],
    [undefined, {}],
  ] as const)('stores the customer country %s only when the checkout carries it and finds the order by Stripe identifiers', async (country, stored) => {
    const h = harness();
    const base = completedEvent({ objectId: 'cs-country-stored', paymentIntentId: 'pi-country-stored' });
    if (base.checkoutSession === null) throw new Error('Missing checkout');
    const event = { ...base, checkoutSession: { ...base.checkoutSession, ...(country === undefined ? {} : { customerCountry: country }) } };
    const lookup = vi.spyOn(h.deps.paymentRefunds, 'findOrderByProviderObjectIds');
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders).toHaveLength(1);
    expect(h.orders[0]?.providerObjectIds).toEqual({ checkoutSession: 'cs-country-stored', paymentIntent: 'pi-country-stored', ...stored });
    expect(await fulfillStripeWebhook(tenantA, adjustmentEvent({ paymentIntentId: 'pi-country-stored' }), h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders).toMatchObject([{ status: 'refunded' }]);
    expect(lookup).toHaveBeenCalled();
    for (const [, ids] of lookup.mock.calls) expect(ids).not.toHaveProperty('customerCountry');
  });

  it.each(['invoice.paid','invoice.payment_failed', 'customer.subscription.updated', 'customer.subscription.deleted'])(
    'isolates subscription event %s in both directions', async (type) => {
      const { h, event } = await testCheckout(true);
      expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
      const subscription = [...h.subscriptions.values()][0];
      if (subscription === undefined) throw new Error('Missing test subscription');
      expect(subscription.mode).toBe('test');
      const next: PaymentWebhookEvent = { id: `evt-${type}`, type,
        objectId: type.startsWith('invoice.') ? 'in-test' : 'sub-test', checkoutSession: null,
        invoice: type.startsWith('invoice.') ? { subscriptionId: 'sub-test', amountCents: 2900, currency: 'PLN', periodEnd: null } : null,
        subscription: type.startsWith('customer.') ? { id: 'sub-test', status: 'active', cancelAtPeriodEnd: false, currentPeriodEnd: null, endedAt: null } : null,
        mode: 'live', livemode: true };
      expect(await fulfillStripeWebhook(tenantA, next, h.deps)).toEqual(ok({ processed: false }));
      h.subscriptions.set(subscription.id, { ...subscription, mode: 'live' });
      expect(await fulfillStripeWebhook(tenantA, { ...next, mode: 'test', livemode: false }, h.deps)).toEqual(ok({ processed: false }));
      h.subscriptions.set(subscription.id, subscription);
      expect(await fulfillStripeWebhook(tenantA, { ...next, mode: 'test', livemode: false }, h.deps)).toEqual(ok({ processed: true }));
      expect(h.orders.filter((order) => order.id !== h.orders[0]?.id).every((order) => order.mode === 'test')).toBe(true);
      if (type === 'invoice.paid') {
        const renewalOrder = h.orders.find((order) => order.providerObjectIds['invoice'] === 'in-test');
        expect(renewalOrder).toBeDefined();
        expect(h.autoInvoiceJobs).toHaveLength(3);
        expect(h.autoInvoiceJobs[2]).toMatchObject({ orderId: renewalOrder?.id, webhookEventId: `test:${next.id}`, status: 'queued' });
      } else {
        expect(h.autoInvoiceJobs).toHaveLength(2);
      }
      expect(h.sent).toHaveLength(1);
      expect(h.queued).toEqual([]);
    },
  );

  it.each(['charge.refunded', 'charge.dispute.created'])('isolates %s and never revokes live access', async (type) => {
    const { h, event } = await testCheckout();
    if (event.checkoutSession === null) throw new Error('Missing checkout');
    await fulfillStripeWebhook(tenantA, { ...event, checkoutSession: { ...event.checkoutSession, paymentIntentId: 'pi-test' } }, h.deps);
    const liveGrant = structuredClone([...h.grants.values()].find((grant) => grant.mode === 'live'));
    const adjustment: PaymentWebhookEvent = { id: 'evt_refund-test', type, objectId: 'ch-test', checkoutSession: null,
      adjustment: { chargeId: 'ch-test', paymentIntentId: 'pi-test', invoiceId: null }, mode: 'live', livemode: true };
    expect(await fulfillStripeWebhook(tenantA, adjustment, h.deps)).toEqual(ok({ processed: false }));
    expect(await fulfillStripeWebhook(tenantA, { ...adjustment, mode: 'test', livemode: false }, h.deps)).toEqual(ok({ processed: true }));
    expect([...h.grants.values()].find((grant) => grant.mode === 'live')).toEqual(liveGrant);
    expect(h.orders[1]?.status).toBe('refunded');
  });
});

it('offers smoke evidence for the partial transition and its cumulative advance, but not after full refund', async () => {
  const { h, event } = await testCheckout();
  expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
  const recordAppliedEvent = vi.fn(async () => undefined);
  const transaction = h.deps.paymentTransaction;
  h.deps.paymentTransaction = { run: (operation) => transaction.run((repositories) => operation({
    ...repositories, purchaseSmoke: { hasCheckout: async () => true, recordAppliedEvent },
  })) };
  const adjust = (id: string, amountRefundedCents: number) => fulfillStripeWebhook(tenantA, {
    ...adjustmentEvent({ id, paymentIntentId: 'pi-test', refund: { full: amountRefundedCents === 4900, amountRefundedCents, amountCents: 4900 } }),
    mode: 'test', livemode: false,
  }, h.deps);
  for (const [id, amount] of [['evt-first', 100], ['evt-advance', 300], ['evt-full', 4900], ['evt-late', 500]] as const) {
    expect(await adjust(id, amount)).toEqual(ok({ processed: true }));
  }
  expect(recordAppliedEvent.mock.calls).toEqual([
    [tenantA.id, 'cs-test', expect.objectContaining({ eventId: 'evt-first', refundedAmountCents: 100 }), undefined, undefined],
    [tenantA.id, 'cs-test', expect.objectContaining({ eventId: 'evt-advance', refundedAmountCents: 300 }), { orderId: 'test-order', status: 'partially_refunded' }, undefined],
    [tenantA.id, 'cs-test', expect.objectContaining({ eventId: 'evt-full', refundedAmountCents: 4900 }), undefined, undefined],
  ]);
});

it('rechecks the selected adjustment order at the mutation boundary', async () => {
  const { h, event, liveOrder } = await testCheckout();
  await fulfillStripeWebhook(tenantA, event, h.deps);
  const find = h.deps.paymentRefunds.findOrderByProviderObjectIds;
  h.deps.paymentRefunds.findOrderByProviderObjectIds = async (tenantId, ids, mode) =>
    Object.keys(ids).length > 1 && mode === undefined ? liveOrder : find(tenantId, ids, mode);
  expect(await fulfillStripeWebhook(tenantA, {
    id: 'evt-adjustment-race', type: 'charge.refunded', objectId: 'ch-race', checkoutSession: null,
    adjustment: { chargeId: 'ch-race', paymentIntentId: 'pi-test', invoiceId: null }, mode: 'test', livemode: false,
  }, h.deps)).toEqual(ok({ processed: false }));
  expect(h.orders[0]).toEqual(liveOrder);
  expect(h.orders[0]?.status).toBe('paid');
});

it('rechecks the selected subscription before applying a lifecycle update', async () => {
  const { h, event } = await testCheckout(true);
  await fulfillStripeWebhook(tenantA, event, h.deps);
  const subscription = [...h.subscriptions.values()][0];
  if (subscription === undefined) throw new Error('Missing subscription');
  let calls = 0;
  h.deps.subscriptions.findByProviderSubscriptionId = async () => {
    calls += 1;
    return calls === 1 ? subscription : { ...subscription, mode: 'live' };
  };
  expect(await fulfillStripeWebhook(tenantA, {
    ...subscriptionEvent({ id: 'evt-subscription-race', type: 'customer.subscription.deleted', subscriptionId: 'sub-test' }),
    mode: 'test', livemode: false,
  }, h.deps)).toEqual(ok({ processed: false }));
  expect(h.subscriptions.get(subscription.id)).toEqual(subscription);
  expect(h.queued).toEqual([]);
});

it.each(['live', 'test'] as const)('ignores a signed %s endpoint event without livemode', async (mode) => {
  const { h } = await testCheckout();
  expect(await fulfillStripeWebhook(tenantA, { ...completedEvent({ objectId: mode === 'test' ? 'cs-test' : 'cs-1' }), mode }, h.deps))
    .toEqual(ok({ processed: false }));
  expect(h.orders[1]?.status).toBe('pending');
  expect(h.warnings.at(-1)).toContain('livemode mismatch');
});

it('renews and cancels an adopted subscription without Together checkout metadata', async () => {
  const price = { ...monthlyPrice(tenantA.id), providerPriceId: 'price_existing', imported: true, active: false };
  const h = harness({ prices: [price] });
  const member = memberSchema.parse({ id: 'member-adopted', tenantId: tenantA.id, userId: 'user-adopted',
    email: 'buyer@example.com', displayName: null, tags: [], marketingConsents: {}, externalCustomerIds: {}, createdAt: now, deletedAt: null });
  h.members.set(`${member.tenantId}:${member.id}`, member);
  const adopted = await m2mAdoptStripeSubscription(tenantA.id, { subscriptionId: 'sub_existing', email: member.email, productId: price.productId }, {
    clock: h.deps.clock, ids: h.deps.ids, stripeWebhookOwnership: h.deps.stripeWebhookOwnership, paymentSource: workspaceOnlyPaymentSource,
    subscriptions: h.deps.subscriptions,
    payment: { retrieveStripeSubscription: async () => ok({ id: 'sub_existing', status: 'active',
      customerId: 'cus_existing', customerEmail: member.email, metadataTenantId: null, currentPeriodEnd: '1998-08-14T10:00:00.000Z', cancelAtPeriodEnd: false,
      price: { id: 'price_existing', amountCents: price.amountCents, currency: price.currency, interval: 'month', intervalCount: 1 } }) },
    subscriptionAdoptionTransaction: { run: async (_tenantId, _stripe, operation) => operation({ ...h.deps, customerOwners: { claimStripeCustomer: async () => 'this-workspace' },
      members: { ...h.deps.members, findByIdForShare: (tenantId, memberId) => h.deps.members.findById(tenantId, memberId) },
      memberEvents: { append: async () => undefined }, configSources: workspaceOnlyConfigSources }) },
  });
  expect(adopted.ok).toBe(true);
  if (!adopted.ok) throw new Error('Adoption failed');
  expect(h.orders).toHaveLength(0);
  const paid = invoiceEvent({ id: 'evt-adopted-paid', type: 'invoice.paid', invoiceId: 'in-existing', subscriptionId: 'sub_existing', periodEnd: '1998-09-14T10:00:00.000Z' });
  expect(await fulfillStripeWebhook(tenantA, paid, h.deps)).toEqual(ok({ processed: true }));
  expect(Array.from(h.grants.values())[0]?.expiresAt).toBe('1998-09-17T10:00:00.000Z');
  expect(h.orders).toHaveLength(1);
  expect(await fulfillStripeWebhook(tenantA, invoiceEvent({ id: 'evt-adopted-failed', type: 'invoice.payment_failed', invoiceId: 'in-failed', subscriptionId: 'sub_existing' }), h.deps)).toEqual(ok({ processed: true }));
  expect(h.subscriptions.get(adopted.value.subscription.id)?.status).toBe('past_due');
  expect(await fulfillStripeWebhook(tenantA, subscriptionEvent({ id: 'evt-adopted-updated', type: 'customer.subscription.updated', subscriptionId: 'sub_existing', cancelAtPeriodEnd: true, currentPeriodEnd: '1998-09-14T10:00:00.000Z' }), h.deps)).toEqual(ok({ processed: true }));
  expect(h.subscriptions.get(adopted.value.subscription.id)?.cancelAtPeriodEnd).toBe(true);
  expect(await fulfillStripeWebhook(tenantA, subscriptionEvent({ id: 'evt-adopted-deleted', type: 'customer.subscription.deleted', subscriptionId: 'sub_existing', status: 'canceled', currentPeriodEnd: '1998-09-14T10:00:00.000Z' }), h.deps)).toEqual(ok({ processed: true }));
  expect(h.subscriptions.get(adopted.value.subscription.id)?.status).toBe('canceled');
  expect(h.errors).toEqual([]);
});

const configureSnapshotPrices = (deps: Pick<StripeWebhookDeps, 'prices'>, items: readonly { productId: string; amountCents: number }[], currency = 'PLN') => {
  const configured: ProductPrice[] = items.map((item) => ({
    id: `price-${item.productId}`, tenantId: tenantA.id, productId: item.productId,
    kind: 'one_time', interval: null, amountCents: item.amountCents, currency, active: true, createdAt: now,
  }));
  const find = deps.prices.findById;
  deps.prices.listActiveByProducts = async (tenantId, ids) => configured.filter((price) => price.tenantId === tenantId && ids.includes(price.productId));
  deps.prices.findById = async (tenantId, id) => configured.find((price) => price.tenantId === tenantId && price.id === id) ?? find(tenantId, id);
};

const bundlePayment = (currency = 'PLN') => {
  const h = harness();
  const lines: OrderLine[] = [
    { productId: 'product-1', name: 'Digital item', productType: 'digital_download', grossCents: 4900, netCents: 3984, vatRate: 23, vatCents: 916, vatExemptionBasis: null, issuedCount: null },
    { productId: 'product-2', name: 'Course item', productType: 'course', grossCents: 5400, netCents: 5000, vatRate: 8, vatCents: 400, vatExemptionBasis: null, issuedCount: null },
    { productId: 'product-3', name: 'Printed item', productType: 'physical', grossCents: 2100, netCents: 2000, vatRate: 5, vatCents: 100, vatExemptionBasis: null, issuedCount: 0 },
  ];
  configureSnapshotPrices(h.deps, lines.map((line) => ({ productId: line.productId, amountCents: line.grossCents })), currency);
  h.deps.products.findById = async (tenantId, id) => {
    const line = lines.find((item) => item.productId === id);
    return line === undefined || line.productType === 'shipping' ? null : product(tenantId, { id, type: line.productType, title: 'Edited after checkout', priceCents: 1 });
  };
  h.deps.checkoutSnapshots = {
    findByProviderSession: async () => null,
    create: async () => undefined,
    attachProviderSession: async () => undefined,
    findById: async (tenantId, id) => tenantId === tenantA.id && id === 'snapshot-1' ? {
      id, tenantId, salesLinkId: 'link-1', lines, currency, createdAt: now,
    } : null,
  };
  const event = completedEvent({ amountTotalCents: 12400 });
  if (event.checkoutSession !== null) {
    event.checkoutSession.metadata.checkoutSnapshotId = 'snapshot-1';
    event.checkoutSession.metadata.salesLinkId = 'link-1';
  }
  return { ...h, event, lines };
};

it('refuses a positive cart line below its configured price even when the paid snapshot total matches', async () => {
  const h = bundlePayment();
  const line = h.lines[1];
  if (line === undefined || h.event.checkoutSession === null) throw new Error('Missing cart fixture');
  line.grossCents = 1100;
  line.netCents = 1100;
  h.event.checkoutSession.amountTotalCents = 8100;
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(err(validation('Checkout does not match its configured prices')));
  expect(h.orders).toEqual([]);
  expect(h.grants.size).toBe(0);
});

it('fulfills and refunds a EUR snapshot while keeping EUR amounts in the confirmation', async () => {
  const h = bundlePayment('EUR');
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders[0]).toMatchObject({ status: 'paid', currency: 'EUR', amountCents: 12400, lines: h.lines });
  expect(h.enrollmentEmails[0]?.payload).toMatchObject({ purchase: { currency: 'EUR', totalCents: 12400, lines: [
    { name: 'Digital item', grossCents: 4900 }, { name: 'Course item', grossCents: 5400 }, { name: 'Printed item', grossCents: 2100 },
  ] } });
  expect((await fulfillStripeWebhook(tenantA, {
    id: 'eur-refund', type: 'charge.refunded', objectId: 'charge-1', checkoutSession: null,
    adjustment: { chargeId: 'charge-1', paymentIntentId: 'pi-1', invoiceId: null,
      refund: { full: true, amountRefundedCents: 12400, amountCents: 12400 } },
  }, h.deps)).ok).toBe(true);
  expect(h.orders[0]).toMatchObject({ status: 'refunded', currency: 'EUR', amountCents: 12400 });
});

it.each(['missing', 'for a different product'] as const)('rejects a checkout price that is %s', async (kind) => {
  const price = monthlyPrice(tenantA.id);
  const h = harness({ prices: kind === 'missing' ? [] : [{ ...price, productId: 'product-2' }] });
  const event = completedEvent({ priceId: price.id });
  expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(err(validation('Stripe checkout metadata references an unknown price')));
  expect(h.orders).toHaveLength(0);
});

it('rejects a checkout without either buyer email source', async () => {
  const h = harness();
  const event = completedEvent();
  if (event.checkoutSession === null) throw new Error('Missing checkout fixture');
  event.checkoutSession.email = null;
  expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(err(validation('Stripe checkout session is missing the member email')));
  expect(h.orders).toHaveLength(0);
});

it('rolls back an applied checkout when its purchased member cannot be loaded', async () => {
  const h = harness();
  const createOrder = vi.spyOn(h.deps.orders, 'create');
  vi.spyOn(h.deps.members, 'findById').mockResolvedValue(null);
  expect(await fulfillStripeWebhook(tenantA, completedEvent(), h.deps)).toEqual(err(internal('Purchased order member is missing')));
  expect(createOrder).toHaveBeenCalledTimes(1);
  expect(h.orders).toHaveLength(0);
  expect(h.grants.size).toBe(0);
  expect(h.enrollmentEmails).toHaveLength(0);
});

it('rejects a checkout whose snapshot starts with a different product', async () => {
  const h = bundlePayment();
  if (h.event.checkoutSession === null) throw new Error('Missing checkout fixture');
  h.event.checkoutSession.metadata.productId = 'product-2';
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(err(validation('Checkout snapshot product does not match')));
  expect(h.orders).toHaveLength(0);
});

it('rejects a checkout whose snapshot belongs to a different sales link', async () => {
  const h = bundlePayment();
  if (h.event.checkoutSession === null) throw new Error('Missing checkout fixture');
  h.event.checkoutSession.metadata.salesLinkId = 'different-link';
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(err(validation('Sales link checkout snapshot does not match')));
  expect(h.orders).toHaveLength(0);
});

it.each([
  [{ kind: 'all' as const }, 'coupon-1'],
  [{ kind: 'products' as const, productIds: ['product-1'] }, null],
])('re-checks a cart coupon against every cart product at its unit price and quantity (scope %o)', async (scope, couponId) => {
  const h = couponHarness({ coupon: { scope }, session: { originalCents: 15200, discountCents: 7600, finalCents: 7600 } });
  const lines: OrderLine[] = [
    { productId: 'product-1', name: 'Poster', productType: 'physical', quantity: 2, grossCents: 9800, netCents: 9074, vatRate: 8, vatCents: 726, vatExemptionBasis: null, issuedCount: 0 },
    { productId: 'product-2', name: 'Course item', productType: 'course', quantity: 1, grossCents: 5400, netCents: 5000, vatRate: 8, vatCents: 400, vatExemptionBasis: null, issuedCount: null },
  ];
  configureSnapshotPrices(h.deps, [{ productId: 'product-1', amountCents: 4900 }, { productId: 'product-2', amountCents: 5400 }]);
  h.deps.products.findById = async (tenantId, id) => {
    const line = lines.find((item) => item.productId === id);
    return line === undefined || line.productType === 'shipping' ? null : product(tenantId, { id, type: line.productType, title: line.name, priceCents: 1 });
  };
  h.deps.checkoutSnapshots = {
    findByProviderSession: async () => null,
    create: async () => undefined,
    attachProviderSession: async () => undefined,
    findById: async (tenantId, id) => tenantId === tenantA.id && id === 'snapshot-1' ? { id, tenantId, salesLinkId: null, lines, currency: 'PLN', createdAt: now } : null,
  };
  const lowestSince = vi.fn(async (_tenantId: string, input: { currentAmountCents: number }) => input.currentAmountCents);
  h.deps.priceHistory = { lowestSince };
  const event = completedEvent({ objectId: 'cs-coupon', amountTotalCents: 7600, discountTotalCents: 7600, couponCheckoutSessionId: 'coupon-session-1' });
  if (event.checkoutSession !== null) event.checkoutSession.metadata.checkoutSnapshotId = 'snapshot-1';
  expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders).toHaveLength(1);
  expect(h.orders[0]).toMatchObject({ amountCents: 7600, couponId, lines });
  if (couponId !== null) {
    expect(lowestSince.mock.calls.map(([, input]) => input.currentAmountCents)).toEqual([4900, 5400]);
  }
});

it.each([false, true])('keeps coupon totals and its recorded use after a per-unit refund (full %s)', async (full) => {
  const h = couponHarness({
    coupon: { kind: 'amount', value: 1000, currency: 'PLN', appliesTo: 'one_time', scope: { kind: 'all', mode: 'per_unit' } },
    session: { originalCents: 4900, discountCents: 1000, finalCents: 3900 },
  });
  const event = completedEvent({ objectId: 'cs-coupon', amountTotalCents: 3900, discountTotalCents: 1000, couponCheckoutSessionId: 'coupon-session-1' });
  expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.redemptions).toHaveLength(1);
  expect(await fulfillStripeWebhook(tenantA, adjustmentEvent({ refund: { full, amountRefundedCents: full ? 3900 : 500, amountCents: 3900, allRefundsSucceeded: true } }), h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders[0]).toMatchObject({ status: full ? 'refunded' : 'partially_refunded', amountCents: 3900, discountCents: 1000, couponId: h.coupon.id });
  expect(h.redemptions).toHaveLength(1);
});

it('fulfills a bundle as one payment with immutable VAT lines and no physical grant', async () => {
  const h = bundlePayment();
  const result = await fulfillStripeWebhook(tenantA, h.event, h.deps);
  expect(result.ok).toBe(true);
  expect(h.orders).toHaveLength(1);
  expect(h.orders[0]).toMatchObject({ salesLinkId: 'link-1', amountCents: 12400, lines: h.lines });
  expect(h.enrollmentEmails[0]?.payload).toMatchObject({
    purchase: {
      orderNumber: h.orders[0]?.id,
      verificationUrl: `https://alpha.example.com/panel/orders/verify/${'b'.repeat(64)}`,
      qrImageUrl: `https://alpha.example.com/api/public/orders/qr/${'b'.repeat(64)}`,
      lines: h.lines.map(({ name, grossCents, vatRate }) => ({ name, grossCents, vatRate })),
      currency: 'PLN',
      totalCents: 12400,
      productTypes: ['digital_download', 'course', 'physical'],
      signInPageUrl: 'https://alpha.example.com/login',
      contactUrl: null,
    },
  });
  expect([...h.grants.values()].map((grant) => grant.productId).sort()).toEqual(['product-1', 'product-2']);
  expect(h.enrollmentEmails).toHaveLength(1);
  const replay = await fulfillStripeWebhook(tenantA, h.event, h.deps);
  expect(replay.ok).toBe(true);
  expect(h.orders).toHaveLength(1);
  expect(h.grants.size).toBe(2);
});

it('fulfils a sales-link payment for products sold only through sales links', async () => {
  const h = bundlePayment();
  const findById = h.deps.products.findById;
  h.deps.products.findById = async (tenantId, id) => {
    const found = await findById(tenantId, id);
    return found === null ? null : { ...found, salesChannel: 'sales_links_only' };
  };
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders).toMatchObject([{ salesLinkId: 'link-1', amountCents: 12400 }]);
  expect([...h.grants.values()].map((grant) => grant.productId).sort()).toEqual(['product-1', 'product-2']);
});

it('carries a line quantity above one into the purchase confirmation only for that line', async () => {
  const h = bundlePayment();
  h.lines[2] = { productId: 'product-3', name: 'Printed item', productType: 'physical', quantity: 2, grossCents: 2100, netCents: 2000, vatRate: 5, vatCents: 100, vatExemptionBasis: null, issuedCount: 0 };
  configureSnapshotPrices(h.deps, [{ productId: 'product-1', amountCents: 4900 }, { productId: 'product-2', amountCents: 5400 }, { productId: 'product-3', amountCents: 1050 }]);
  expect((await fulfillStripeWebhook(tenantA, h.event, h.deps)).ok).toBe(true);
  const payload = h.enrollmentEmails[0]?.payload;
  if (payload?.kind !== 'welcome-sign-in' || payload.purchase === undefined) throw new Error('Expected a purchase confirmation');
  expect(payload.purchase.lines).toEqual([
    { name: 'Digital item', grossCents: 4900, vatRate: 23 },
    { name: 'Course item', grossCents: 5400, vatRate: 8 },
    { name: 'Printed item', quantity: 2, grossCents: 2100, vatRate: 5 },
  ]);
});

const defaultVatSettings = tenantSettingsSchema.parse({
  name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null,
  invoiceVatMode: 'rate', invoiceVatRatePercent: 23,
});

it('queues the paid per-unit line amounts without discounting an ineligible product', async () => {
  const h = bundlePayment();
  h.lines.splice(0, h.lines.length,
    { productId: 'product-1', name: 'Eligible item', productType: 'physical', quantity: 3, grossCents: 7500, discountCents: 3000, netCents: 6944, vatCents: 556, vatRate: 8, vatExemptionBasis: null, issuedCount: 0 },
    { productId: 'product-2', name: 'Other item', productType: 'course', grossCents: 3500, netCents: 2846, vatCents: 654, vatRate: 23, vatExemptionBasis: null, issuedCount: null },
  );
  if (h.event.checkoutSession === null) throw new Error('Missing checkout fixture');
  configureSnapshotPrices(h.deps, [{ productId: 'product-1', amountCents: 2500 }, { productId: 'product-2', amountCents: 3500 }]);
  h.event.checkoutSession.amountTotalCents = 8000;
  h.event.checkoutSession.discountTotalCents = 3000;
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders[0]?.lines).toEqual(h.lines);
  const payload = h.enrollmentEmails[0]?.payload;
  if (payload?.kind !== 'welcome-sign-in' || payload.purchase === undefined) throw new Error('Expected a purchase confirmation');
  expect(payload.purchase.lines).toEqual([
    { name: 'Eligible item', quantity: 3, grossCents: 4500, vatRate: 8 },
    { name: 'Other item', grossCents: 3500, vatRate: 23 },
  ]);
  expect(payload.purchase.totalCents).toBe(8000);
});

it('honors configured cart prices when a coupon zeroes only one paid product line', async () => {
  const bundle = bundlePayment();
  const lines = bundle.lines.slice(0, 2);
  const h = couponHarness({
    coupon: { kind: 'amount', value: 4900, currency: 'PLN', appliesTo: 'one_time', scope: { kind: 'products', productIds: ['product-1'], mode: 'per_unit' } },
    session: { originalCents: 10300, discountCents: 4900, finalCents: 5400 },
  });
  h.deps.products = bundle.deps.products;
  h.deps.prices = bundle.deps.prices;
  h.deps.checkoutSnapshots = {
    create: async () => undefined, attachProviderSession: async () => undefined, findByProviderSession: async () => null,
    findById: async () => ({ id: 'snapshot-1', tenantId: tenantA.id, salesLinkId: null, lines, currency: 'PLN', createdAt: now }),
  };
  const event = completedEvent({ objectId: 'cs-coupon', couponCheckoutSessionId: 'coupon-session-1', amountTotalCents: 5400, discountTotalCents: 4900 });
  if (event.checkoutSession === null) throw new Error('Missing checkout session');
  event.checkoutSession.metadata.checkoutSnapshotId = 'snapshot-1';
  expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders).toMatchObject([{ amountCents: 5400, discountCents: 4900 }]);
  expect(h.grants.size).toBe(2);
  expect(h.redemptions).toHaveLength(1);
});

it('queues allocated amounts for a coupon-discounted two-line order', async () => {
  const bundle = bundlePayment();
  const lines = bundle.lines.slice(0, 2);
  const h = couponHarness({ session: { originalCents: 10300, discountCents: 5151, finalCents: 5149 } });
  h.deps.products = bundle.deps.products;
  h.deps.prices = bundle.deps.prices;
  h.deps.checkoutSnapshots = {
    findByProviderSession: async () => null,
    create: async () => undefined,
    attachProviderSession: async () => undefined,
    findById: async () => ({ id: 'snapshot-1', tenantId: tenantA.id, salesLinkId: 'link-1', lines, currency: 'PLN', createdAt: now }),
  };
  const event = completedEvent({ objectId: 'cs-coupon', couponCheckoutSessionId: 'coupon-session-1', amountTotalCents: 5149, discountTotalCents: 5151 });
  if (event.checkoutSession !== null) {
    event.checkoutSession.metadata.checkoutSnapshotId = 'snapshot-1';
    event.checkoutSession.metadata.salesLinkId = 'link-1';
  }
  expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders[0]).toMatchObject({ couponId: h.coupon.id, paidAt: now, amountCents: 5149, discountCents: 5151, lines });
  const payload = h.enrollmentEmails[0]?.payload;
  if (payload?.kind !== 'welcome-sign-in' || payload.purchase === undefined) throw new Error('Expected a purchase confirmation');
  const amounts = payload.purchase.lines.map((line) => {
    if (typeof line === 'string') throw new Error('Expected a structured purchase line');
    return line.grossCents;
  });
  expect(amounts).toEqual([2450, 2699]);
  expect(amounts).toEqual(allocateOrderLineGross(lines, 5149));
  expect(amounts.reduce((sum, amount) => sum + amount, 0)).toBe(h.orders[0]?.amountCents);
  expect(payload.purchase.totalCents).toBe(5149);
  expect(h.enrollmentEmails).toHaveLength(1);
});

it.each([null, { ...defaultVatSettings, invoiceVatMode: null }, defaultVatSettings])('resolves only null structured VAT rates with settings %j', async (settings) => {
  const h = bundlePayment();
  h.deps.tenants.findSettings = async () => settings;
  const first = h.lines[0];
  const second = h.lines[1];
  if (first === undefined || second === undefined) throw new Error('Expected bundle lines');
  first.vatRate = null;
  second.vatRate = 'exempt';
  second.netCents = second.grossCents;
  second.vatCents = 0;
  second.vatExemptionBasis = 'Statutory exemption';
  second.vatExemptionBasisKind = 'other';
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.enrollmentEmails[0]?.payload).toMatchObject({ purchase: { lines: [
    { name: first.name, grossCents: 4900, vatRate: settings?.invoiceVatMode === 'rate' ? 23 : null },
    { name: second.name, grossCents: 5400, vatRate: 'exempt' },
    { name: 'Printed item', grossCents: 2100, vatRate: 5 },
  ] } });
});

it.each([8, 'exempt'] as const)('uses the first line VAT treatment %s for later null lines instead of the tenant default', async (vatRate) => {
  const h = bundlePayment();
  h.deps.tenants.findSettings = async () => defaultVatSettings;
  const first = h.lines[0];
  const second = h.lines[1];
  if (first === undefined || second === undefined) throw new Error('Expected bundle lines');
  first.vatRate = vatRate;
  first.vatExemptionBasis = vatRate === 'exempt' ? 'Statutory exemption' : null;
  first.vatExemptionBasisKind = vatRate === 'exempt' ? 'other' : null;
  second.vatRate = null;
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.enrollmentEmails[0]?.payload).toMatchObject({ purchase: { lines: [
    { name: first.name, grossCents: 4900, vatRate },
    { name: second.name, grossCents: 5400, vatRate },
    { name: 'Printed item', grossCents: 2100, vatRate: 5 },
  ] } });
});

it.each([undefined, []])('queues the paid amount and resolved product VAT when order lines are %j', async (lines) => {
  const h = bundlePayment();
  expect((await fulfillStripeWebhook(tenantA, h.event, h.deps)).ok).toBe(true);
  const order = h.orders[0];
  const member = [...h.members.values()][0];
  if (order === undefined || member === undefined) throw new Error('Expected a fulfilled order and member');
  for (const settings of [null, { ...defaultVatSettings, invoiceVatMode: null }, defaultVatSettings]) {
    h.deps.tenants.findSettings = async () => settings;
    for (const vatRate of [5, undefined, 'exempt'] as const) {
      expect((await queueEnrollmentWelcome(tenantA, member, product(tenantA.id, { vatRate, vatExemptionBasis: vatRate === 'exempt' ? 'Statutory exemption' : null }), 'en', h.deps.emailOutbox, h.deps, {
        ...order, lines, currency: 'EUR', amountCents: 9900,
      })).ok).toBe(true);
      expect(h.queued.at(-1)?.payload).toMatchObject({
        kind: 'welcome-sign-in',
        purchase: {
          lines: [{ name: 'Course One', grossCents: 9900, vatRate: vatRate ?? (settings?.invoiceVatMode === 'rate' ? 23 : null) }],
          currency: 'EUR', totalCents: 9900,
        },
      });
    }
  }
});

it.each(['wrong-tenant', 'wrong-total', 'wrong-link', 'missing-snapshot'])(
  'does not fulfill a mismatched bundle payment: %s', async (reason) => {
    const h = bundlePayment();
    if (h.event.checkoutSession !== null) {
      if (reason === 'wrong-tenant') h.event.checkoutSession.metadata.tenantId = 'tenant-b';
      if (reason === 'wrong-total') h.event.checkoutSession.amountTotalCents = 12399;
      if (reason === 'wrong-link') h.event.checkoutSession.metadata.salesLinkId = 'link-other';
      if (reason === 'missing-snapshot') h.event.checkoutSession.metadata.checkoutSnapshotId = 'snapshot-other';
    }
    const result = await fulfillStripeWebhook(tenantA, h.event, h.deps);
    if (reason === 'wrong-tenant') expect(result).toEqual(ok({ processed: false }));
    else expect(result.ok).toBe(false);
    expect(h.orders).toHaveLength(0);
    expect(h.grants.size).toBe(0);
  },
);

it('revokes all nonphysical bundle grants after one full payment refund', async () => {
  const h = bundlePayment();
  expect((await fulfillStripeWebhook(tenantA, h.event, h.deps)).ok).toBe(true);
  const result = await fulfillStripeWebhook(tenantA, {
    id: 'bundle-refund', type: 'charge.refunded', objectId: 'charge-1', checkoutSession: null,
    adjustment: { chargeId: 'charge-1', paymentIntentId: 'pi-1', invoiceId: null,
      refund: { full: true, amountRefundedCents: 12400, amountCents: 12400 } },
  }, h.deps);
  expect(result.ok).toBe(true);
  expect(h.orders[0]?.status).toBe('refunded');
  expect([...h.grants.values()].every((grant) => grant.expiresAt === now)).toBe(true);
});

const directBundlePayment = async () => {
  const h = bundlePayment();
  h.deps.checkoutSnapshots = {
    findByProviderSession: async () => null,
    create: async () => undefined,
    attachProviderSession: async () => undefined,
    findById: async () => ({ id: 'snapshot-1', tenantId: tenantA.id, salesLinkId: 'link-1', lines: h.lines,
      currency: 'PLN', createdAt: now, mode: 'live', providerSessionId: 'cs-1' }),
  };
  const captures = new Map<string, CheckoutConsentCapture>();
  h.deps.checkoutConsentCaptures = {
    create: async (_tenantId, input) => { captures.set(input.id, input.capture); },
    findById: async (_tenantId, id) => captures.get(id) ?? null,
  };
  if (h.event.checkoutSession === null) throw new Error('Missing session');
  h.event.checkoutSession.metadata.directCheckout = true;
  h.event.checkoutSession.metadata.termsUrl = 'https://example.com/terms-at-checkout';
  h.event.checkoutSession.metadata.privacyUrl = 'https://example.com/privacy-at-checkout';
  h.event.checkoutSession.termsAccepted = true;
  h.event.checkoutSession.customerName = 'Buyer Name';
  h.event.checkoutSession.billing = { companyName: 'Buyer Company', nip: '5260250274', address: 'Main 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' };
  return { ...h, captures };
};

it.each(['one_time', 'recurring'] as const)('preserves the existing %s member name default when Stripe provides a billing name', async (kind) => {
  const h = harness({ prices: kind === 'recurring' ? [monthlyPrice(tenantA.id)] : [] });
  const event = completedEvent(kind === 'recurring' ? { priceId: 'price-monthly', subscriptionId: 'sub-1' } : undefined);
  if (event.checkoutSession === null) throw new Error('Missing session');
  event.checkoutSession.customerName = 'Stripe Billing Name';
  expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
  expect([...h.members.values()][0]?.displayName).toBeNull();
});

it('preserves the direct checkout NIP on the order and invoice job with an incomplete optional address', async () => {
  const h = await directBundlePayment();
  if (h.event.checkoutSession === null) throw new Error('Missing session');
  h.event.checkoutSession.billing = { companyName: 'Buyer Company', nip: '5260250274', address: '', postalCode: '00-001', city: '', country: 'PL' };
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders[0]?.billing).toEqual(h.event.checkoutSession.billing);
  expect(h.autoInvoiceJobs).toHaveLength(1);
});

it('records a direct checkout invoice request only with a Polish NIP and otherwise leaves it unknown', async () => {
  const cases = [
    { billing: { companyName: 'Buyer Company', nip: '5260250274', address: 'Main 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' }, invoiceRequested: true },
    { billing: { companyName: 'Buyer Name', nip: null, address: '', postalCode: '00-001', city: '', country: 'PL' }, invoiceRequested: null },
    { billing: { companyName: 'Buyer Name', nip: null, address: 'Main 1', postalCode: '10115', city: 'Berlin', country: 'DE' }, invoiceRequested: null },
    { billing: null, invoiceRequested: null },
  ];
  for (const { billing, invoiceRequested } of cases) {
    const h = await directBundlePayment();
    if (h.event.checkoutSession === null) throw new Error('Missing session');
    h.event.checkoutSession.metadata.checkoutConsentCaptureId = null;
    h.event.checkoutSession.billing = billing;
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders[0]?.billing).toEqual(billing);
    expect(h.orders[0]?.invoiceRequested ?? null).toBe(invoiceRequested);
    expect(h.enrollmentEmails).toHaveLength(1);
  }
});

it('fulfills direct checkout with buyer details and consent URLs from checkout, once', async () => {
  const h = await directBundlePayment();
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders[0]).toMatchObject({ billing: { nip: '5260250274' } });
  expect([...h.members.values()][0]?.displayName).toBe('Buyer Name');
  expect(h.consents).toMatchObject([{ source: 'checkout', email: 'buyer@example.com',
    termsUrl: 'https://example.com/terms-at-checkout', privacyUrl: 'https://example.com/privacy-at-checkout' }]);
  expect([...h.captures.values()]).toMatchObject([{ termsAccepted: true, termsUrl: 'https://example.com/terms-at-checkout', privacyUrl: 'https://example.com/privacy-at-checkout' }]);
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: false }));
  expect(h.consents).toHaveLength(1);
  expect(h.captures.size).toBe(1);
});

it('rejects direct checkout without accepted consent and rolls back fulfillment', async () => {
  const h = await directBundlePayment();
  if (h.event.checkoutSession !== null) h.event.checkoutSession.termsAccepted = false;
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
  expect(h.orders).toHaveLength(0);
  expect(h.grants.size).toBe(0);
  expect(h.consents).toHaveLength(0);
});

it('rejects a direct checkout when the snapshot recorded a different provider session', async () => {
  const h = await directBundlePayment();
  h.event.objectId = 'different-session';
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(err(validation('Direct checkout does not match its recorded session')));
  expect(h.orders).toHaveLength(0);
  expect(h.captures.size).toBe(0);
});

it.each(['termsUrl', 'privacyUrl'] as const)('rejects direct consent evidence without %s before creating the order', async (field) => {
  const h = await directBundlePayment();
  if (h.event.checkoutSession === null) throw new Error('Missing checkout fixture');
  h.event.checkoutSession.metadata[field] = null;
  const createOrder = vi.spyOn(h.deps.orders, 'create');
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(err(validation('Direct checkout consent evidence is missing')));
  expect(createOrder).not.toHaveBeenCalled();
  expect(h.captures.size).toBe(0);
});

const stripeTermsPayment = async () => {
  const h = await consentHarness();
  const billing = { companyName: 'Buyer Company', nip: '5260250274', address: 'Main 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' };
  const captures = new Map<string, CheckoutConsentCapture>([['capture-page', {
    termsAccepted: false, selectedDefinitionIds: ['news'], attachedDefinitionIds: ['news'],
    collectedAt: '1998-07-14T09:55:00.000Z', confirmationBaseUrl: 'https://acme.example/marketing/confirm', billing,
  }]]);
  h.deps.checkoutConsentCaptures = {
    create: async (_tenantId, input) => { captures.set(input.id, input.capture); },
    findById: async (_tenantId, id) => captures.get(id) ?? null,
  };
  const transaction = h.deps.paymentTransaction;
  let uncommitted: Map<string, CheckoutConsentCapture> | null = null;
  h.deps.paymentTransaction = {
    run: async (operation) => {
      const outer = uncommitted === null;
      const open = uncommitted ?? new Map<string, CheckoutConsentCapture>();
      uncommitted = open;
      try {
        const result = await transaction.run((repositories) => operation({
          ...repositories,
          checkoutConsentCaptures: {
            create: async (_tenantId, input) => { open.set(input.id, input.capture); },
            findById: async (_tenantId, id) => open.get(id) ?? captures.get(id) ?? null,
          },
        }));
        if (outer && result.ok) open.forEach((capture, id) => captures.set(id, capture));
        return result;
      } finally {
        if (outer) uncommitted = null;
      }
    },
  };
  const event = completedEvent({ id: 'evt-stripe-terms', checkoutConsentCaptureId: 'capture-page' });
  if (event.checkoutSession === null) throw new Error('Missing session');
  event.checkoutSession.termsAccepted = true;
  event.checkoutSession.metadata.stripeTerms = true;
  event.checkoutSession.metadata.termsUrl = 'https://acme.example/terms-at-stripe';
  event.checkoutSession.metadata.privacyUrl = 'https://acme.example/privacy-at-stripe';
  return { ...h, billing, captures, event };
};

it('fulfills a workspace checkout with the Stripe terms evidence and the page capture marketing consents and billing, once', async () => {
  const h = await stripeTermsPayment();
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders).toMatchObject([{ status: 'paid', billing: h.billing }]);
  expect(h.consents).toMatchObject([{ source: 'checkout', email: 'buyer@example.com',
    termsUrl: 'https://acme.example/terms-at-stripe', privacyUrl: 'https://acme.example/privacy-at-stripe' }]);
  expect(await h.marketingConsents.listByEmail(tenantA.id, 'buyer@example.com')).toHaveLength(1);
  expect(h.captures.get('capture-page')?.termsAccepted).toBe(false);
  expect(h.captures.get('stripe:cs-1')).toEqual({ ...h.captures.get('capture-page'), termsAccepted: true,
    termsUrl: 'https://acme.example/terms-at-stripe', privacyUrl: 'https://acme.example/privacy-at-stripe' });
  expect(h.consentJobs).toEqual([]);
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: false }));
  expect(h.consents).toHaveLength(1);
  expect(h.captures.size).toBe(2);
});

it('retries a pending marketing consent of a workspace checkout without the Stripe event', async () => {
  const h = await stripeTermsPayment();
  const marketing = h.deps.marketing;
  if (marketing === undefined) throw new Error('Missing marketing deps');
  delete h.deps.marketing;
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.consents).toHaveLength(0);
  expect(h.consentJobs).toMatchObject([{ captureId: 'stripe:cs-1', completedAt: null }]);
  h.deps.marketing = marketing;
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: false }));
  expect(h.consentJobs[0]?.completedAt).toBe(now);
  expect(h.consents).toMatchObject([{ termsUrl: 'https://acme.example/terms-at-stripe', privacyUrl: 'https://acme.example/privacy-at-stripe' }]);
  expect(await h.marketingConsents.listByEmail(tenantA.id, 'buyer@example.com')).toHaveLength(1);
});

it.each(['not-accepted', 'terms-url', 'privacy-url'] as const)('refuses a workspace checkout without Stripe terms evidence like a direct one: %s', async (missing) => {
  const h = await stripeTermsPayment();
  if (h.event.checkoutSession === null) throw new Error('Missing session');
  if (missing === 'not-accepted') h.event.checkoutSession.termsAccepted = false;
  if (missing === 'terms-url') h.event.checkoutSession.metadata.termsUrl = null;
  if (missing === 'privacy-url') delete h.event.checkoutSession.metadata.privacyUrl;
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
  expect(h.orders).toHaveLength(0);
  expect(h.grants.size).toBe(0);
  expect(h.consents).toHaveLength(0);
  expect(h.marketingConsents.snapshot()).toHaveLength(0);
  expect(h.captures.size).toBe(1);
  expect(h.events.size).toBe(0);
});

const pageTermsFallbackPayment = async () => {
  const h = await stripeTermsPayment();
  const capture = h.captures.get('capture-page');
  if (h.event.checkoutSession === null || capture === undefined) throw new Error('Missing session');
  h.captures.set('capture-page', { ...capture, termsAccepted: true });
  h.event.checkoutSession.termsAccepted = false;
  delete h.event.checkoutSession.metadata.stripeTerms;
  delete h.event.checkoutSession.metadata.termsUrl;
  delete h.event.checkoutSession.metadata.privacyUrl;
  return h;
};

it('fulfills the page-terms fallback of a workspace checkout from the terms accepted on the page', async () => {
  const h = await pageTermsFallbackPayment();
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders).toMatchObject([{ status: 'paid', billing: h.billing }]);
  expect(h.consents).toMatchObject([{ source: 'checkout', email: 'buyer@example.com' }]);
  expect(await h.marketingConsents.listByEmail(tenantA.id, 'buyer@example.com')).toHaveLength(1);
  expect(h.captures.has('stripe:cs-1')).toBe(false);
});

const stripeTermsTestPayment = async (salesLink = true) => {
  const h = await stripeTermsPayment();
  configureSnapshotPrices(h.deps, [{ productId: 'product-1', amountCents: 4900 }]);
  h.event.mode = 'test';
  h.event.livemode = false;
  if (h.event.checkoutSession === null) throw new Error('Missing session');
  const lines: OrderLine[] = [{ productId: 'product-1', name: 'Course One', productType: 'course',
    quantity: 1, grossCents: 4900, netCents: 4900, vatRate: null, vatCents: 0, vatExemptionBasis: null, issuedCount: null }];
  if (salesLink) {
    h.event.checkoutSession.metadata.salesLinkId = 'link-1';
    h.event.checkoutSession.metadata.checkoutSnapshotId = 'snapshot-1';
    h.deps.checkoutSnapshots = {
      findByProviderSession: async () => null,
      create: async () => undefined,
      attachProviderSession: async () => undefined,
      findById: async (tenantId, id) => tenantId === tenantA.id && id === 'snapshot-1'
        ? { id, tenantId, salesLinkId: 'link-1', lines, currency: 'PLN', createdAt: now,
          mode: 'test', providerSessionId: 'cs-1' } : null,
    };
  }
  const member = memberSchema.parse({ id: 'staff-member', tenantId: tenantA.id, userId: 'staff-user',
    email: 'buyer@example.com', displayName: 'Staff', createdAt: now, tags: [], marketingConsents: {}, externalCustomerIds: {}, deletedAt: null });
  await h.deps.members.create(tenantA.id, member);
  h.orders.push({ id: 'staff-test-order', tenantId: tenantA.id, mode: 'test', memberId: member.id,
    productId: 'product-1', priceId: null, kind: 'one_time', status: 'pending', amountCents: 4900,
    currency: 'PLN', provider: 'stripe', providerObjectIds: { checkoutSession: 'cs-1' },
    couponId: null, discountCents: 0, billing: null, invoiceRequested: false, lines,
    salesLinkId: salesLink ? 'link-1' : null, createdAt: now, verificationToken: 'b'.repeat(64) });
  return h;
};

it('records Stripe terms for a staff test-mode sales-link checkout despite unaccepted page terms', async () => {
  const h = await stripeTermsTestPayment();
  expect(h.captures.get('capture-page')?.termsAccepted).toBe(false);
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders).toHaveLength(1);
  expect(h.orders[0]).toMatchObject({ id: 'staff-test-order', mode: 'test', status: 'paid', salesLinkId: 'link-1' });
  expect(h.consents).toHaveLength(1);
  expect(h.consents[0]).toMatchObject({ source: 'checkout', email: 'buyer@example.com',
    termsUrl: 'https://acme.example/terms-at-stripe', privacyUrl: 'https://acme.example/privacy-at-stripe' });
});

it('fulfills a staff test-mode checkout with Stripe terms but no sales link without recording consent', async () => {
  const h = await stripeTermsTestPayment(false);
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders).toHaveLength(1);
  expect(h.orders[0]).toMatchObject({ id: 'staff-test-order', mode: 'test', status: 'paid', salesLinkId: null, invoiceRequested: false });
  expect(h.consents).toHaveLength(0);
});

it.each(['not-accepted', 'terms-url', 'privacy-url'] as const)('refuses a staff test-mode Stripe-terms checkout without evidence: %s', async (missing) => {
  const h = await stripeTermsTestPayment();
  if (h.event.checkoutSession === null) throw new Error('Missing session');
  if (missing === 'not-accepted') h.event.checkoutSession.termsAccepted = false;
  if (missing === 'terms-url') h.event.checkoutSession.metadata.termsUrl = null;
  if (missing === 'privacy-url') delete h.event.checkoutSession.metadata.privacyUrl;
  const pending = structuredClone(h.orders);
  const createOrder = vi.spyOn(h.deps.orders, 'create');
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(err(validation('Stripe checkout terms consent evidence is missing')));
  expect(createOrder).not.toHaveBeenCalled();
  expect(h.orders).toEqual(pending);
  expect(h.orders.filter((order) => order.status === 'paid')).toHaveLength(0);
  expect(h.grants.size).toBe(0);
  expect(h.consents).toHaveLength(0);
});

const directTestPayment = async () => {
  const h = await directBundlePayment();
  h.event.mode = 'test';
  h.event.livemode = false;
  h.deps.checkoutSnapshots = {
    findByProviderSession: async () => null,
    create: async () => undefined,
    attachProviderSession: async () => undefined,
    findById: async (tenantId, id) => tenantId === tenantA.id && id === 'snapshot-1'
      ? { id, tenantId, salesLinkId: 'link-1', lines: h.lines, currency: 'PLN', createdAt: now,
        mode: 'test', providerSessionId: 'cs-1' } : null,
  };
  return h;
};

it.each(['direct', 'fallback'])('fulfills a staff %s test pending order with test grants and no purchase email', async (flow) => {
  const h = await directTestPayment();
  const dispatch = vi.spyOn(h.deps, 'dispatchEmail');
  const magicLink = vi.spyOn(h.deps.authPort, 'createEnrollmentMagicLink');
  if (flow === 'fallback') {
    if (h.event.checkoutSession === null) throw new Error('Missing session');
    delete h.event.checkoutSession.metadata.directCheckout;
    h.event.checkoutSession.metadata.checkoutConsentCaptureId = 'staff-fallback';
    h.captures.set('staff-fallback', {
      termsAccepted: true, termsUrl: 'https://example.com/terms', privacyUrl: 'https://example.com/privacy',
      selectedDefinitionIds: [], attachedDefinitionIds: [], collectedAt: now, confirmationBaseUrl: 'https://example.com',
      ...(h.event.checkoutSession.billing == null ? {} : { billing: h.event.checkoutSession.billing }),
    });
  }
  const member = memberSchema.parse({ id: 'staff-member', tenantId: tenantA.id, userId: 'staff-user',
    email: 'buyer@example.com', displayName: 'Staff', createdAt: now, tags: [], marketingConsents: {}, externalCustomerIds: {}, deletedAt: null });
  await h.deps.members.create(tenantA.id, member);
  h.orders.push({ id: 'staff-test-order', tenantId: tenantA.id, mode: 'test', memberId: member.id,
    productId: 'product-1', priceId: null, kind: 'one_time', status: 'pending', amountCents: 12400,
    currency: 'PLN', provider: 'stripe', providerObjectIds: { checkoutSession: 'cs-1' },
    couponId: null, discountCents: 0, billing: null, lines: h.lines, salesLinkId: 'link-1', createdAt: now,
    verificationToken: 'b'.repeat(64) });
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.members.size).toBe(1);
  expect(h.orders).toHaveLength(1);
  expect(h.orders[0]).toMatchObject({ id: 'staff-test-order', memberId: member.id, mode: 'test', status: 'paid', paidAt: now, billing: { nip: '5260250274' } });
  expect([...h.grants.values()].map((grant) => grant.mode)).toEqual(['test', 'test']);
  expect(h.enrollmentEmails).toEqual([]);
  expect(h.queued).toEqual([]);
  expect(h.sent).toEqual([]);
  expect(dispatch).not.toHaveBeenCalled();
  expect(magicLink).not.toHaveBeenCalled();
  expect(h.autoInvoiceJobs).toHaveLength(1);
  expect(h.consents).toHaveLength(1);
  expect(await fulfillStripeWebhook(tenantA, { ...h.event, id: 'staff-retry' }, h.deps)).toEqual(ok({ processed: false }));
  expect(h.enrollmentEmails).toEqual([]);
  expect(dispatch).not.toHaveBeenCalled();
  expect(magicLink).not.toHaveBeenCalled();
});

it.each(['checkout.session.completed', 'checkout.session.async_payment_succeeded'])('ignores %s test checkout without a staff pending order', async (type) => {
  const h = await directTestPayment();
  h.event.type = type;
  const ensureUser = vi.spyOn(h.deps.authPort, 'ensureUser');
  const createOrder = vi.spyOn(h.deps.orders, 'create');
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: false }));
  expect(ensureUser).not.toHaveBeenCalled();
  expect(createOrder).not.toHaveBeenCalled();
  expect(h.orders).toEqual([]);
  expect(h.members.size).toBe(0);
  expect(h.grants.size).toBe(0);
  expect(h.consents).toEqual([]);
  expect(h.autoInvoiceJobs).toEqual([]);
});

it('copies snapshot attribution to the paid order before metadata fallback', async () => {
  const h = bundlePayment();
  const attribution = { utmSource: 'meta', utmMedium: 'paid', fbclid: 'X', capturedAt: now };
  const repository = h.deps.checkoutSnapshots;
  if (repository === undefined || h.event.checkoutSession === null) throw new Error('Missing checkout fixture');
  const findById = repository.findById;
  repository.findById = async (tenantId, id) => {
    const snapshot = await findById(tenantId, id);
    return snapshot === null ? null : { ...snapshot, attribution };
  };
  h.event.checkoutSession.metadata.attribution = { utmSource: 'other', capturedAt: now };
  expect((await fulfillStripeWebhook(tenantA, h.event, h.deps)).ok).toBe(true);
  expect(h.orders[0]?.attribution).toEqual(attribution);
});

it('keeps the explicit snapshotless paid historical path at the provider amount with metadata attribution', async () => {
  const h = harness();
  const event = completedEvent({ amountTotalCents: 1100 });
  if (event.checkoutSession === null) throw new Error('Missing checkout fixture');
  const attribution = { utmSource: 'meta', fbclid: 'X', capturedAt: now };
  event.checkoutSession.metadata.attribution = attribution;
  expect((await fulfillStripeWebhook(tenantA, event, h.deps)).ok).toBe(true);
  expect(h.orders[0]).toMatchObject({ amountCents: 1100, attribution });
  expect(h.grants.size).toBe(1);
});

it.each(['stripe', 'simulated'] as const)('binds an unbound checkout snapshot to the %s session for member erasure', async (provider) => {
  const h = bundlePayment();
  if (h.deps.checkoutSnapshots === undefined) throw new Error('Missing snapshot fixture');
  const attach = vi.spyOn(h.deps.checkoutSnapshots, 'attachProviderSession');
  h.event.objectId = provider === 'simulated' ? 'free_session' : 'cs-1';
  expect((await fulfillStripeWebhook(tenantA, h.event, h.deps, provider)).ok).toBe(true);
  expect(attach).toHaveBeenCalledExactlyOnceWith(tenantA.id, 'snapshot-1', h.event.objectId);
  expect(h.orders[0]?.providerObjectIds.checkoutSession).toBe(h.event.objectId);
});

it('refuses a zero-value event whose fulfilment intent is closed and applies it only while the intent is open', async () => {
  const h = harness({ prices: [{ ...monthlyPrice(tenantA.id), kind: 'one_time', interval: null, amountCents: 0 }] });
  const event = completedEvent({ id: 'event_free_capture-closed', objectId: 'free_capture-closed', paymentStatus: 'no_payment_required', amountTotalCents: 0, paymentIntentId: '' });
  const lockStatus = vi.fn(async (): Promise<'pending' | 'failed'> => 'failed');
  const transaction = h.deps.paymentTransaction;
  h.deps.paymentTransaction = {
    run: (operation, tenantId) => transaction.run((repositories) => operation({ ...repositories, freeCheckoutFulfilments: { lockStatus } }), tenantId),
  };
  const closed = err(appError('conflict', FREE_CHECKOUT_FULFILMENT_CLOSED));
  expect(await fulfillStripeWebhook(tenantA, event, h.deps, 'simulated')).toEqual(closed);
  expect(lockStatus).toHaveBeenCalledWith(tenantA.id, 'event_free_capture-closed');
  expect(h.members.size).toBe(0);
  expect(h.grants.size).toBe(0);
  expect(h.orders).toEqual([]);
  lockStatus.mockResolvedValue('pending');
  expect(await fulfillStripeWebhook(tenantA, event, h.deps, 'simulated')).toEqual(ok({ processed: true }));
  expect(h.members.size).toBe(1);
  expect(h.grants.size).toBe(1);
  lockStatus.mockResolvedValue('failed');
  expect(await fulfillStripeWebhook(tenantA, event, h.deps, 'simulated')).toEqual(closed);
  expect(h.members.size).toBe(1);
  expect(h.grants.size).toBe(1);
});

it('records a direct coupon redemption for the email collected by Stripe', async () => {
  const h = couponHarness({ session: { memberEmail: null } });
  const event = completedEvent({ amountTotalCents: 2450, id: 'event-direct-coupon', objectId: 'cs-coupon', couponCheckoutSessionId: 'coupon-session-1', email: 'direct-buyer@example.com' });
  expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders).toMatchObject([{ couponId: h.coupon.id, amountCents: 2450, discountCents: 2450 }]);
  expect(h.redemptions).toMatchObject([{ couponId: h.coupon.id, email: 'direct-buyer@example.com', discountCents: 2450 }]);
  expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
  expect(h.redemptions).toHaveLength(1);
});

const shippingLine: OrderLine = { productId: 'shipping:locker', name: 'Parcel locker', productType: 'shipping', grossCents: 1499, netCents: 1219, vatRate: 23, vatCents: 280, vatExemptionBasis: null, vatExemptionBasisKind: null, issuedCount: null };
const lockerShipping = {
  rateId: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23 as const, carrier: 'inpost' as const,
  pickupPoint: { provider: 'inpost' as const, code: 'WAW01M', name: 'Locker WAW01M', address: 'Main Street 1, Warsaw' },
  allowedCountries: ['PL'],
};
const collectedShipping = {
  name: 'Jane Buyer', phone: '+48600100200',
  address: { line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL', state: null },
};

const shippedPayment = (productLinesFor: (lines: OrderLine[]) => OrderLine[] = (lines) => lines, shipping: CheckoutShippingSnapshot = lockerShipping) => {
  const bundle = bundlePayment();
  const lines = [...productLinesFor(bundle.lines), { ...shippingLine, productId: `shipping:${shipping.rateId}`, name: shipping.label }];
  const snapshot: CheckoutSnapshot = { id: 'snapshot-1', tenantId: tenantA.id, salesLinkId: 'link-1', lines, shipping, currency: 'PLN', createdAt: now };
  bundle.deps.checkoutSnapshots = {
    findByProviderSession: async () => null,
    create: async () => undefined,
    attachProviderSession: async () => undefined,
    findById: async (tenantId, id) => tenantId === tenantA.id && id === 'snapshot-1' ? snapshot : null,
  };
  if (bundle.event.checkoutSession === null) throw new Error('Missing checkout fixture');
  bundle.event.checkoutSession.amountTotalCents = 13899;
  bundle.event.checkoutSession.shippingCostCents = 1499;
  bundle.event.checkoutSession.shipping = collectedShipping;
  return { ...bundle, lines, snapshot, session: bundle.event.checkoutSession };
};

describe('external refund fulfilment', () => {
  const fullRefund = adjustmentEvent({ refund: { full: true, amountRefundedCents: 13899, amountCents: 13899, allRefundsSucceeded: true } });

  const physicalOrder = async () => {
    const h = shippedPayment();
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
    const order = h.orders[0];
    if (order === undefined) throw new Error('Order missing');
    expect(order.fulfilmentStatus).toBe('to_pack');
    return { h, order };
  };

  it('holds a fully covered order off the packing list without returning unconfirmed stock', async () => {
    const { h, order } = await physicalOrder();
    h.deps.tenantAccess = { listStaffForTenant: async () => [{ userId: 'owner', email: 'owner@example.test', staffRole: 'owner', language: 'en' }] };
    const unconfirmed = adjustmentEvent({ refund: { full: true, amountRefundedCents: 13899, amountCents: 13899 } });
    expect(await fulfillStripeWebhook(tenantA, unconfirmed, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders[0]).toMatchObject({ status: 'refunded', fulfilmentStatus: null });
    expect(h.refundStockReturns).toEqual([]);
    expect(h.warnings).toContain(`[order-refund] external refund needs a stock decision tenant=${tenantA.id} order=${order.id} event=${unconfirmed.id} reason=refund_success_unconfirmed`);
    expect(await fulfillStripeWebhook(tenantA, unconfirmed, h.deps)).toEqual(ok({ processed: false }));
    expect(await fulfillStripeWebhook(tenantA, { ...fullRefund, id: 'evt-later-succeeded' }, h.deps)).toEqual(ok({ processed: true }));
    expect(h.queued.filter(({ to }) => to === 'owner@example.test')).toEqual([{ to: 'owner@example.test', payload: expect.objectContaining({
      kind: 'm2m-transactional', text: expect.stringContaining('No stock was returned'),
    }) }]);
    expect(h.refundStockReturns).toEqual([]);
  });

  it('takes an unpacked order off the list and returns stock only once', async () => {
    const { h, order } = await physicalOrder();
    expect(await fulfillStripeWebhook(tenantA, fullRefund, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders[0]).toMatchObject({ status: 'refunded', fulfilmentStatus: null });
    expect(await fulfillStripeWebhook(tenantA, fullRefund, h.deps)).toEqual(ok({ processed: false }));
    const secondEvent = { ...fullRefund, id: 'evt_refund-2' };
    expect(await fulfillStripeWebhook(tenantA, secondEvent, h.deps)).toEqual(ok({ processed: true }));
    expect(h.refundStockReturns).toEqual([{ tenantId: tenantA.id, orderId: order.id, providerEventId: fullRefund.id }]);
  });

  it('does not write the refund while the carrier is still creating a shipment', async () => {
    const { h, order } = await physicalOrder();
    h.carrierRefundOutcomes.set(order.id, 'shipment_in_progress');
    const markRefunded = vi.spyOn(h.deps.paymentRefunds, 'markOrderRefunded');
    expect(await fulfillStripeWebhook(tenantA, fullRefund, h.deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(markRefunded).not.toHaveBeenCalled();
  });

  it('warns without queuing a packing warning when support and staff recipients are absent', async () => {
    const { h, order } = await physicalOrder();
    h.deps.tenantAccess = { listStaffForTenant: async () => [] };
    h.carrierRefundOutcomes.set(order.id, 'label_bought');
    const emailsBeforeRefund = h.queued.length;
    expect(await fulfillStripeWebhook(tenantA, fullRefund, h.deps)).toEqual(ok({ processed: true }));
    expect(h.warnings).toContain(`[order-refund] external refund review has no recipient tenant=${tenantA.id} order=${order.id} event=${fullRefund.id}`);
    expect(h.queued).toHaveLength(emailsBeforeRefund);
  });

  it.each(['not_to_pack', 'staff_refund_exists', 'cancelled_order'] as const)('leaves fulfilment and stock unchanged and warns on %s', async (reason) => {
    const { h, order } = await physicalOrder();
    if (reason === 'not_to_pack') h.orders[0] = { ...order, fulfilmentStatus: 'shipped' };
    if (reason === 'cancelled_order') h.orders[0] = { ...order, cancelReason: 'out_of_stock', fulfilmentStatus: null };
    if (reason === 'staff_refund_exists') {
      h.waitingStaffRefunds.push({
        ...newOrderStaffRefund({
          id: 'refund-record', tenantId: tenantA.id, orderId: order.id, paymentIntentId: 'pi-1', currency: 'PLN', kind: 'remainder',
          amountCents: 13899, requestKey: 'refund-request', requestedByUserId: 'staff', requestedByEmail: 'staff@example.com',
          note: null, restocked: false, removedFromPackingList: false, now,
        }),
        status: 'succeeded',
      });
    }
    const fulfilmentStatus = h.orders[0]?.fulfilmentStatus;
    expect(await fulfillStripeWebhook(tenantA, fullRefund, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders[0]).toMatchObject({ status: 'refunded', fulfilmentStatus });
    expect(h.refundStockReturns).toEqual([]);
    expect(h.warnings).toContain(`[order-refund] external refund fulfilment skipped tenant=${tenantA.id} order=${order.id} event=${fullRefund.id} reason=${reason}`);
  });

  it.each(['partial refund', 'dispute', 'refund without coverage'] as const)('does not change physical fulfilment for a %s', async (scenario) => {
    const { h } = await physicalOrder();
    const event = scenario === 'partial refund'
      ? adjustmentEvent({ refund: { full: false, amountRefundedCents: 100, amountCents: 13899 } })
      : adjustmentEvent(scenario === 'dispute' ? { type: 'charge.dispute.created' } : {});
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders[0]?.fulfilmentStatus).toBe('to_pack');
    expect(h.refundStockReturns).toEqual([]);
    expect(h.warnings).toEqual([]);
  });

  it('does not use missing refund amounts as evidence for restocking', async () => {
    const { h } = await physicalOrder();
    const incompleteRefund = adjustmentEvent({ refund: refundCoverage({ refunded: false, amount: 13899 }) });
    expect(await fulfillStripeWebhook(tenantA, incompleteRefund, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders[0]?.fulfilmentStatus).toBe('to_pack');
    expect(h.refundStockReturns).toEqual([]);

    const verifiedRefund = adjustmentEvent({ id: 'evt_refund-confirmed', refund: { ...refundCoverage({ refunded: true, amount: 13899 }), allRefundsSucceeded: true } });
    expect(await fulfillStripeWebhook(tenantA, verifiedRefund, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders[0]).toMatchObject({ status: 'refunded', fulfilmentStatus: null });
    expect(h.refundStockReturns).toHaveLength(1);
  });

  it('takes a test order off the list without returning live stock', async () => {
    const { h, order } = await physicalOrder();
    h.orders[0] = { ...order, mode: 'test' };
    expect(await fulfillStripeWebhook(tenantA, { ...fullRefund, mode: 'test', livemode: false }, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders[0]).toMatchObject({ status: 'refunded', fulfilmentStatus: null });
    expect(h.refundStockReturns).toEqual([]);
  });
});

describe('shipped checkout fulfilment', () => {
  const zeroProductShipping = () => {
    const h = shippedPayment((lines) => lines.slice(0, 1));
    const productLine = h.snapshot.lines[0];
    const shipping = h.snapshot.lines[1];
    if (productLine === undefined || shipping === undefined) throw new Error('Missing shipped checkout lines');
    h.snapshot.lines = [{ ...productLine, grossCents: 0, netCents: 0, vatCents: 0 }, shipping];
    h.session.amountTotalCents = shipping.grossCents;
    h.session.discountTotalCents = 0;
    h.session.metadata.priceId = null;
    return h;
  };

  it('rejects a shipped historical checkout with a zero product line when the configured price is positive', async () => {
    const h = zeroProductShipping();
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(err(validation('Checkout does not match its configured prices')));
    expect(h.orders).toHaveLength(0);
    expect(h.grants.size).toBe(0);
  });

  it('accepts a shipped checkout with a zero product line when the configured price is explicitly free', async () => {
    const h = zeroProductShipping();
    h.deps.prices.listActiveByProducts = async () => [{
      id: 'price-free-shipped', tenantId: tenantA.id, productId: 'product-1', kind: 'one_time', interval: null,
      amountCents: 0, currency: 'PLN', active: true, createdAt: now,
    }];
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders).toMatchObject([{ amountCents: 1499 }]);
    expect(h.orders[0]?.lines?.[0]).toMatchObject({ productId: 'product-1', grossCents: 0 });
    expect(h.grants.size).toBe(1);
  });

  it.each([true, false])('accepts a foreign paid address only when the snapshot allows it: %s', async (allowed) => {
    const h = shippedPayment(undefined, { ...lockerShipping, carrier: 'other', pickupPoint: null, allowedCountries: allowed ? ['GB'] : ['PL'] });
    h.session.shipping = { ...collectedShipping, phone: '+44 7700 900000', address: { ...collectedShipping.address, country: 'GB', postalCode: 'SW1A 1AA' } };
    const result = await fulfillStripeWebhook(tenantA, h.event, h.deps);
    expect(result.ok).toBe(allowed);
    if (allowed) {
      expect(h.orders[0]?.shipping).toMatchObject({ phone: '+44 7700 900000', address: { country: 'GB', postalCode: 'SW1A 1AA' } });
      expect(h.enrollmentEmails[0]?.payload).toMatchObject({ purchase: { delivery: { address: { country: 'GB', postalCode: 'SW1A 1AA' }, pickupPoint: null } } });
    } else {
      expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
      expect(h.orders).toHaveLength(0);
      expect(h.grants.size).toBe(0);
    }
  });

  it('preserves a foreign state in the stored city and refuses foreign addresses for integrated carriers', async () => {
    const foreign = shippedPayment(undefined, { ...lockerShipping, carrier: 'other', pickupPoint: null, allowedCountries: ['US'] });
    foreign.session.shipping = { ...collectedShipping, phone: '+12025550143', address: { ...collectedShipping.address, city: 'Springfield', state: 'IL', country: 'US', postalCode: '62704' } };
    expect(await fulfillStripeWebhook(tenantA, foreign.event, foreign.deps)).toEqual(ok({ processed: true }));
    expect(foreign.orders[0]?.shipping?.address).toMatchObject({ city: 'Springfield, IL', country: 'US', postalCode: '62704' });

    const malformedIntegrated = shippedPayment(undefined, { ...lockerShipping, carrier: 'inpost', pickupPoint: null, allowedCountries: ['GB'] });
    malformedIntegrated.session.shipping = { ...collectedShipping, phone: '+44 7700 900000', address: { ...collectedShipping.address, country: 'GB', postalCode: 'SW1A 1AA' } };
    expect(await fulfillStripeWebhook(tenantA, malformedIntegrated.event, malformedIntegrated.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(malformedIntegrated.orders).toHaveLength(0);
    expect(malformedIntegrated.grants.size).toBe(0);
  });

  it('stores the delivery address, marks the order to pack and grants only purchased products', async () => {
    const h = shippedPayment();
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders).toHaveLength(1);
    expect(h.orders[0]).toMatchObject({
      amountCents: 13899, lines: h.lines, fulfilmentStatus: 'to_pack',
      shipping: {
        rateId: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost', pickupPoint: lockerShipping.pickupPoint,
        address: { name: 'Jane Buyer', line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' },
        phone: '+48600100200',
      },
    });
    expect([...h.grants.values()].map((grant) => grant.productId).sort()).toEqual(['product-1', 'product-2']);
    expect(h.enrollmentEmails[0]?.payload).toMatchObject({ purchase: {
      lines: [
        { name: 'Digital item', grossCents: 4900, vatRate: 23 },
        { name: 'Course item', grossCents: 5400, vatRate: 8 },
        { name: 'Printed item', grossCents: 2100, vatRate: 5 },
        { name: 'Parcel locker', grossCents: 1499, vatRate: 23 },
      ],
      totalCents: 13899,
      delivery: { method: 'Parcel locker', pickupPoint: { code: 'WAW01M', name: 'Locker WAW01M', address: 'Main Street 1, Warsaw' }, address: null },
    } });
  });

  it('carries Furgonetka’s immutable binding through a discounted paid sales-link checkout without exposing it to the buyer', async () => {
    const shipping: CheckoutShippingSnapshot = { ...lockerShipping, rateId: 'dpd', label: 'DPD pickup', carrier: 'furgonetka', phone: '+48500000000',
      furgonetka: { carrierCode: 'dpd', carrierLabel: 'DPD', serviceId: 32, companyId: 33, pointType: 'parcel_machine' },
      pickupPoint: { provider: 'furgonetka', carrierCode: 'dpd', code: '001 DpD-1', name: 'Example point', address: 'Example Street 2' },
    };
    const bundle = shippedPayment((lines) => lines.slice(0, 2), shipping);
    const h = couponHarness({ session: { originalCents: 10300, discountCents: 5151, finalCents: 5149 } });
    h.deps.products = bundle.deps.products;
    h.deps.prices = bundle.deps.prices;
    if (bundle.deps.checkoutSnapshots === undefined) throw new Error('Missing snapshot fixture');
    h.deps.checkoutSnapshots = bundle.deps.checkoutSnapshots;
    const event = completedEvent({ objectId: 'cs-coupon', couponCheckoutSessionId: 'coupon-session-1', amountTotalCents: 6648, discountTotalCents: 5151 });
    if (event.checkoutSession === null) throw new Error('Missing checkout fixture');
    event.checkoutSession.metadata.checkoutSnapshotId = 'snapshot-1';
    event.checkoutSession.metadata.salesLinkId = 'link-1';
    event.checkoutSession.shippingCostCents = 1499;
    event.checkoutSession.shipping = collectedShipping;
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders[0]).toMatchObject({ couponId: h.coupon.id, amountCents: 6648, fulfilmentStatus: 'to_pack', shipping: {
      phone: shipping.phone, carrier: 'furgonetka', furgonetka: shipping.furgonetka, pickupPoint: shipping.pickupPoint,
    } });
    expect(h.enrollmentEmails[0]?.payload).toHaveProperty('purchase.delivery', {
      method: 'DPD pickup', address: null, pickupPoint: { code: '001 DpD-1', name: 'Example point', address: 'Example Street 2' },
    });
  });

  it('commits stock for the product lines only, never for the shipping line', async () => {
    const h = shippedPayment();
    const stock = createStockRepositoryFake();
    stock.track(tenantA.id, 'product-3', 2);
    const commit = vi.spyOn(stock.repository, 'commit');
    h.deps.stock = stock.repository;
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
    expect(commit).toHaveBeenCalledExactlyOnceWith(tenantA.id, expect.objectContaining({
      checkoutSnapshotId: 'snapshot-1',
      items: [{ productId: 'product-1', quantity: 1 }, { productId: 'product-2', quantity: 1 }, { productId: 'product-3', quantity: 1 }],
    }));
    expect(stock.levels.get(tenantA.id, 'product-3')).toMatchObject({ onHand: 1, reserved: 0 });
  });

  it('commits the quantity of a snapshot line late when the snapshot held no stock', async () => {
    const h = shippedPayment();
    h.snapshot.lines = h.lines.map((line) => line.productId === 'product-3' ? { ...line, quantity: 3 } : line);
    configureSnapshotPrices(h.deps, [{ productId: 'product-1', amountCents: 4900 }, { productId: 'product-2', amountCents: 5400 }, { productId: 'product-3', amountCents: 700 }]);
    const stock = createStockRepositoryFake();
    stock.track(tenantA.id, 'product-3', 5);
    h.deps.stock = stock.repository;
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
    expect(stock.levels.get(tenantA.id, 'product-3')).toMatchObject({ onHand: 2, reserved: 0 });
    expect(stock.reservations).toEqual([expect.objectContaining({ productId: 'product-3', checkoutSnapshotId: 'snapshot-1', quantity: 3, status: 'committed' })]);
    expect(stock.events).toEqual([expect.objectContaining({ type: 'committed_late', quantity: -3 })]);
  });

  it.each([
    ['no shipping cost and no total to check it against', (session: ReturnType<typeof shippedPayment>['session']) => { session.shippingCostCents = null; session.amountTotalCents = null; }],
    ['no shipping cost and a total that leaves out the shipping line', (session: ReturnType<typeof shippedPayment>['session']) => { session.shippingCostCents = null; session.amountTotalCents = 12400; }],
    ['no shipping cost and a total above the lines', (session: ReturnType<typeof shippedPayment>['session']) => { session.shippingCostCents = null; session.amountTotalCents = 13900; }],
    ['a missing address', (session: ReturnType<typeof shippedPayment>['session']) => { session.shipping = null; }],
    ['an address outside the allowed countries', (session: ReturnType<typeof shippedPayment>['session']) => { session.shipping = { ...collectedShipping, address: { ...collectedShipping.address, country: 'DE' } }; }],
  ])('rejects a shipped payment with %s before fulfilment', async (_case, mutate) => {
    const h = shippedPayment();
    mutate(h.session);
    expect((await fulfillStripeWebhook(tenantA, h.event, h.deps)).ok).toBe(false);
    expect(h.orders).toHaveLength(0);
    expect(h.grants.size).toBe(0);
  });

  it('rejects a shipping cost that differs from its shipping line', async () => {
    const h = shippedPayment();
    h.session.shippingCostCents = 999;
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(err(validation('Checkout shipping cost does not match its shipping line')));
    expect(h.orders).toHaveLength(0);
    expect(h.grants.size).toBe(0);
  });

  it('rejects a total that differs from the checkout lines', async () => {
    const h = shippedPayment();
    h.session.amountTotalCents = 12400;
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(err(validation('Checkout total does not match its lines')));
    expect(h.orders).toHaveLength(0);
    expect(h.grants.size).toBe(0);
  });

  it('rejects a shipping line with no shipping selection in its snapshot', async () => {
    const h = shippedPayment();
    h.snapshot.shipping = null;
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(err(validation('Checkout snapshot is missing its shipping selection')));
    expect(h.orders).toHaveLength(0);
  });

  it('rejects a shipped payment that reports neither a shipping cost nor a session total', async () => {
    const h = shippedPayment();
    h.session.shippingCostCents = null;
    h.session.amountTotalCents = null;
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(
      err(validation('Checkout shipping cost is missing and the session total does not confirm its shipping line')),
    );
    expect(h.orders).toHaveLength(0);
  });

  it('accepts a shipped payment whose event carries no shipping amount when the session total matches every line', async () => {
    const h = shippedPayment();
    h.session.shippingCostCents = null;
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders).toHaveLength(1);
    expect(h.orders[0]).toMatchObject({ amountCents: 13899, fulfilmentStatus: 'to_pack', shipping: { rateId: 'locker', amountCents: 1499, phone: '+48600100200' } });
  });

  it('accepts a coupon that discounts products while shipping stays at face value', async () => {
    const bundle = shippedPayment((lines) => lines.slice(0, 2));
    const h = couponHarness({ session: { originalCents: 10300, discountCents: 5151, finalCents: 5149 } });
    h.deps.products = bundle.deps.products;
    h.deps.prices = bundle.deps.prices;
    if (bundle.deps.checkoutSnapshots === undefined) throw new Error('Missing snapshot fixture');
    h.deps.checkoutSnapshots = bundle.deps.checkoutSnapshots;
    const event = completedEvent({ objectId: 'cs-coupon', couponCheckoutSessionId: 'coupon-session-1', amountTotalCents: 6648, discountTotalCents: 5151 });
    if (event.checkoutSession === null) throw new Error('Missing checkout fixture');
    event.checkoutSession.metadata.checkoutSnapshotId = 'snapshot-1';
    event.checkoutSession.metadata.salesLinkId = 'link-1';
    event.checkoutSession.shippingCostCents = 1499;
    event.checkoutSession.shipping = collectedShipping;
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders[0]).toMatchObject({ couponId: h.coupon.id, amountCents: 6648, discountCents: 5151, fulfilmentStatus: 'to_pack', shipping: { rateId: 'locker' } });
    const payload = h.enrollmentEmails[0]?.payload;
    if (payload?.kind !== 'welcome-sign-in' || payload.purchase === undefined) throw new Error('Expected a purchase confirmation');
    const amounts = payload.purchase.lines.map((line) => typeof line === 'string' ? 0 : line.grossCents);
    expect(amounts).toEqual([2450, 2699, 1499]);
    expect(amounts.reduce((sum, amount) => sum + amount, 0)).toBe(6648);
  });

  it('refuses a shipping-only payment when its positive product gross was never a configured price', async () => {
    const bundle = shippedPayment((lines) => lines.slice(0, 1));
    const line = bundle.snapshot.lines[0];
    if (line === undefined) throw new Error('Missing product line');
    line.grossCents = 1100;
    line.netCents = 1100;
    const h = couponHarness({ coupon: { value: 100 }, session: { originalCents: 1100, discountCents: 1100, finalCents: 0 } });
    h.deps.products = bundle.deps.products;
    h.deps.prices = bundle.deps.prices;
    if (bundle.deps.checkoutSnapshots === undefined) throw new Error('Missing snapshot fixture');
    h.deps.checkoutSnapshots = bundle.deps.checkoutSnapshots;
    const event = completedEvent({ objectId: 'cs-coupon', couponCheckoutSessionId: 'coupon-session-1', amountTotalCents: 1499, discountTotalCents: 1100 });
    if (event.checkoutSession === null) throw new Error('Missing checkout session');
    event.checkoutSession.metadata.checkoutSnapshotId = 'snapshot-1';
    event.checkoutSession.metadata.salesLinkId = 'link-1';
    event.checkoutSession.shippingCostCents = 1499;
    event.checkoutSession.shipping = collectedShipping;
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(err(validation('Checkout does not match its configured prices')));
    expect(h.orders).toEqual([]);
    expect(h.grants.size).toBe(0);
    expect(h.redemptions).toEqual([]);
  });

  it('records a fully discounted shipped product at the shipping fee and claims the coupon redemption', async () => {
    const bundle = shippedPayment((lines) => lines.slice(0, 2));
    const h = couponHarness({ coupon: { kind: 'percent', value: 100, maxRedemptions: 1 }, session: { originalCents: 10300, discountCents: 10300, finalCents: 0 } });
    h.deps.products = bundle.deps.products;
    h.deps.prices = bundle.deps.prices;
    if (bundle.deps.checkoutSnapshots === undefined) throw new Error('Missing snapshot fixture');
    h.deps.checkoutSnapshots = bundle.deps.checkoutSnapshots;
    const event = completedEvent({ objectId: 'cs-coupon', couponCheckoutSessionId: 'coupon-session-1', amountTotalCents: 1499, discountTotalCents: 10300 });
    if (event.checkoutSession === null) throw new Error('Missing checkout fixture');
    event.checkoutSession.metadata.checkoutSnapshotId = 'snapshot-1';
    event.checkoutSession.metadata.salesLinkId = 'link-1';
    event.checkoutSession.shippingCostCents = 1499;
    event.checkoutSession.shipping = collectedShipping;
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders).toHaveLength(1);
    expect(h.orders[0]).toMatchObject({ couponId: h.coupon.id, amountCents: 1499, discountCents: 10300, fulfilmentStatus: 'to_pack', shipping: { amountCents: 1499 } });
    expect(h.redemptions).toHaveLength(1);
  });

  it('records a paid shipped order without a redemption when the coupon limit is consumed after Stripe collected the fee', async () => {
    const bundle = shippedPayment((lines) => lines.slice(0, 2));
    const h = couponHarness({ claim: false, session: { originalCents: 10300, discountCents: 10300, finalCents: 0 } });
    h.deps.products = bundle.deps.products;
    h.deps.prices = bundle.deps.prices;
    if (bundle.deps.checkoutSnapshots === undefined) throw new Error('Missing snapshot fixture');
    h.deps.checkoutSnapshots = bundle.deps.checkoutSnapshots;
    const event = completedEvent({ id: 'evt_over_redeemed', objectId: 'cs-coupon', couponCheckoutSessionId: 'coupon-session-1', amountTotalCents: 1499, discountTotalCents: 10300 });
    if (event.checkoutSession === null) throw new Error('Missing checkout fixture');
    event.checkoutSession.metadata.checkoutSnapshotId = 'snapshot-1';
    event.checkoutSession.metadata.salesLinkId = 'link-1';
    event.checkoutSession.shippingCostCents = 1499;
    event.checkoutSession.shipping = collectedShipping;
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders).toHaveLength(1);
    const order = h.orders[0];
    expect(order).toMatchObject({
      status: 'paid', couponId: h.coupon.id, amountCents: 1499, discountCents: 10300, fulfilmentStatus: 'to_pack',
      lines: bundle.lines, providerObjectIds: { checkoutSession: 'cs-coupon' },
      shipping: { rateId: 'locker', amountCents: 1499, address: { name: 'Jane Buyer', line1: 'Garden Street 5' }, phone: '+48600100200' },
    });
    expect(h.redemptions).toHaveLength(0);
    expect(h.warnings).toEqual([
      `[stripe-webhook] recorded tenant=${tenantA.id} event=evt_over_redeemed session=cs-coupon order=${order?.id} coupon=${h.coupon.id} reason=coupon_over_redeemed`,
    ]);
    expect(h.enrollmentEmails).toHaveLength(1);
    expect(h.autoInvoiceJobs).toHaveLength(1);

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
    expect(await fulfillStripeWebhook(tenantA, { ...event, id: 'evt_over_redeemed-redelivered' }, h.deps)).toEqual(ok({ processed: false }));
    expect(await fulfillStripeWebhook(tenantA, { ...event, id: 'evt_over_redeemed-async', type: 'checkout.session.async_payment_succeeded' }, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders).toHaveLength(1);
    expect(h.redemptions).toHaveLength(0);
    expect(h.warnings).toHaveLength(1);
  });

  it('limits unsafe session identifiers in the paid coupon limit marker without changing the order', async () => {
    const bundle = shippedPayment((lines) => lines.slice(0, 2));
    const objectId = 'cs_bad\n\u001b';
    const h = couponHarness({ claim: false, session: { providerSessionId: objectId, originalCents: 10300, discountCents: 10300, finalCents: 0 } });
    h.deps.products = bundle.deps.products;
    h.deps.prices = bundle.deps.prices;
    if (bundle.deps.checkoutSnapshots === undefined) throw new Error('Missing snapshot fixture');
    h.deps.checkoutSnapshots = bundle.deps.checkoutSnapshots;
    const event = completedEvent({ objectId, couponCheckoutSessionId: 'coupon-session-1', amountTotalCents: 1499, discountTotalCents: 10300 });
    if (event.checkoutSession === null) throw new Error('Missing checkout fixture');
    event.checkoutSession.metadata.checkoutSnapshotId = 'snapshot-1';
    event.checkoutSession.metadata.salesLinkId = 'link-1';
    event.checkoutSession.shippingCostCents = 1499;
    event.checkoutSession.shipping = collectedShipping;
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.warnings).toEqual([
      `[stripe-webhook] recorded tenant=${tenantA.id} event=evt_1 session=invalid order=${h.orders[0]?.id} coupon=${h.coupon.id} reason=coupon_over_redeemed`,
    ]);
    expect(h.warnings[0]?.split('\n')).toHaveLength(1);
    expect(h.orders).toMatchObject([{ providerObjectIds: { checkoutSession: objectId } }]);
  });

  it('keeps the coupon on a paid shipped order whose event carries no shipping amount when the coupon limit is consumed after Stripe collected the fee', async () => {
    const bundle = shippedPayment((lines) => lines.slice(0, 2));
    const h = couponHarness({ claim: false, session: { originalCents: 10300, discountCents: 10300, finalCents: 0 } });
    h.deps.products = bundle.deps.products;
    h.deps.prices = bundle.deps.prices;
    if (bundle.deps.checkoutSnapshots === undefined) throw new Error('Missing snapshot fixture');
    h.deps.checkoutSnapshots = bundle.deps.checkoutSnapshots;
    const event = completedEvent({ id: 'evt_over_redeemed_old_api', objectId: 'cs-coupon', couponCheckoutSessionId: 'coupon-session-1', amountTotalCents: 1499, discountTotalCents: 10300 });
    if (event.checkoutSession === null) throw new Error('Missing checkout fixture');
    event.checkoutSession.metadata.checkoutSnapshotId = 'snapshot-1';
    event.checkoutSession.metadata.salesLinkId = 'link-1';
    event.checkoutSession.shippingCostCents = null;
    event.checkoutSession.shipping = collectedShipping;
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    expect(h.orders).toHaveLength(1);
    const order = h.orders[0];
    expect(order).toMatchObject({ status: 'paid', couponId: h.coupon.id, amountCents: 1499, discountCents: 10300, fulfilmentStatus: 'to_pack', shipping: { amountCents: 1499 } });
    expect(h.redemptions).toHaveLength(0);
    expect(h.warnings).toEqual([
      `[stripe-webhook] recorded tenant=${tenantA.id} event=evt_over_redeemed_old_api session=cs-coupon order=${order?.id} coupon=${h.coupon.id} reason=coupon_over_redeemed`,
    ]);
  });

  it('records the same delivery data from a pre-2022-08-01, a pre-basil and a basil checkout session', async () => {
    const stripeAddress = { name: 'Jane Buyer', address: { line1: 'Garden Street 5', line2: null, postal_code: '00-950', city: 'Warsaw', state: null, country: 'PL' } };
    const recorded = await Promise.all([
      { collected_information: { shipping_details: stripeAddress }, shipping_cost: { amount_total: 1499 } },
      { shipping_details: stripeAddress, shipping_cost: { amount_total: 1499 } },
      { shipping: stripeAddress, shipping_rate: 'shr_1', total_details: { amount_discount: 0, amount_shipping: 1499, amount_tax: 0 } },
    ].map(async (session) => {
      const h = shippedPayment();
      const delivery = checkoutShippingFromStripe({ ...session, customer_details: { phone: '+48600100200' } });
      h.session.shipping = delivery.shipping;
      h.session.shippingCostCents = delivery.shippingCostCents;
      expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
      return h.orders[0]?.shipping;
    }));
    expect(recorded[0]).toMatchObject({ address: { name: 'Jane Buyer', line1: 'Garden Street 5', postalCode: '00-950', city: 'Warsaw', country: 'PL' }, phone: '+48600100200' });
    expect(recorded[1]).toEqual(recorded[0]);
    expect(recorded[2]).toEqual(recorded[0]);
  });

  it('never revokes a grant for the shipping line after a full refund', async () => {
    const h = shippedPayment();
    expect((await fulfillStripeWebhook(tenantA, h.event, h.deps)).ok).toBe(true);
    const lookups = vi.spyOn(h.deps.paymentRefunds, 'listAccessRetainingOrdersForMemberProduct');
    expect((await fulfillStripeWebhook(tenantA, {
      id: 'shipped-refund', type: 'charge.refunded', objectId: 'charge-1', checkoutSession: null,
      adjustment: { chargeId: 'charge-1', paymentIntentId: 'pi-1', invoiceId: null, refund: { full: true, amountRefundedCents: 13899, amountCents: 13899 } },
    }, h.deps)).ok).toBe(true);
    expect(lookups.mock.calls.map(([, , productId]) => productId).sort()).toEqual(['product-1', 'product-2']);
  });
});

describe('an old-API sales-link delivery that arrives after its stock hold', () => {
  const sessionId = 'cs_test_old_api_locker';
  const snapshotId = 'snapshot-old-api-locker';
  const lines: OrderLine[] = [
    { productId: 'product-course', name: 'Course item', productType: 'course', grossCents: 4900, netCents: 4537, vatRate: 8, vatCents: 363, vatExemptionBasis: null, issuedCount: null },
    { productId: 'product-book', name: 'Printed book', productType: 'physical', grossCents: 3900, netCents: 3714, vatRate: 5, vatCents: 186, vatExemptionBasis: null, issuedCount: 0 },
    { productId: 'shipping:locker', name: 'Parcel locker', productType: 'shipping', grossCents: 0, netCents: 0, vatRate: 23, vatCents: 0, vatExemptionBasis: null, vatExemptionBasisKind: null, issuedCount: null },
  ];
  const freeLocker = {
    rateId: 'locker', label: 'Parcel locker', amountCents: 0, vatRatePercent: 23 as const, carrier: 'inpost' as const,
    pickupPoint: { provider: 'inpost' as const, code: 'WAW01M', name: null, address: null },
    allowedCountries: ['PL'],
  };
  const oldApiEvent = (shippingCostCents: number | null): PaymentWebhookEvent => ({
    id: 'evt_test_old_api_locker',
    type: 'checkout.session.completed',
    objectId: sessionId,
    checkoutSession: {
      email: 'test.buyer@example.com', customerName: null, customerCountry: null, billing: null, termsAccepted: true, paymentStatus: 'paid',
      subscriptionId: null, paymentIntentId: 'pi_test_old_api_locker', invoiceId: null, amountTotalCents: 8800, discountTotalCents: 0,
      shipping: { name: 'Test Buyer', phone: '+48500100200', address: { line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL', state: null } },
      shippingCostCents,
      metadata: {
        attribution: null, tenantId: tenantA.id, productId: 'product-course', priceId: null, memberEmail: null, language: 'pl',
        checkoutConsentCaptureId: null, couponCheckoutSessionId: null, directCheckout: true,
        termsUrl: 'https://acme.example.com/terms', privacyUrl: 'https://acme.example.com/privacy',
        checkoutSnapshotId: snapshotId, salesLinkId: 'link-book-bundle',
      },
    },
  });
  const pendingDelivery = async (hold: 'expired' | 'active') => {
    const h = harness();
    configureSnapshotPrices(h.deps, [{ productId: 'product-course', amountCents: 4900 }, { productId: 'product-book', amountCents: 3900 }]);
    h.deps.products.findById = async (tenantId, id) => {
      const line = lines.find((item) => item.productId === id);
      return line === undefined || line.productType === 'shipping' ? null : product(tenantId, { id, type: line.productType, title: line.name });
    };
    h.deps.checkoutSnapshots = {
      findByProviderSession: async () => null,
      create: async () => undefined,
      attachProviderSession: async () => undefined,
      findById: async (tenantId, id) => tenantId === tenantA.id && id === snapshotId
        ? { id, tenantId, salesLinkId: 'link-book-bundle', lines, shipping: freeLocker, currency: 'PLN', createdAt: now, mode: 'live', providerSessionId: sessionId }
        : null,
    };
    const captures = new Map<string, CheckoutConsentCapture>();
    h.deps.checkoutConsentCaptures = {
      create: async (_tenantId, input) => { captures.set(input.id, input.capture); },
      findById: async (_tenantId, id) => captures.get(id) ?? null,
    };
    const stock = createStockRepositoryFake();
    stock.track(tenantA.id, 'product-book', 49);
    h.deps.stock = stock.repository;
    const expiry = stockCheckoutExpiry(now);
    expect(await stock.repository.reserve(tenantA.id, { checkoutSnapshotId: snapshotId, items: [{ productId: 'product-book', quantity: 1 }], expiresAt: expiry.reservationExpiresAt, now })).toMatchObject({ ok: true });
    expect(stock.levels.get(tenantA.id, 'product-book')).toMatchObject({ onHand: 49, reserved: 1 });
    if (hold === 'expired') {
      const swept = new Date(Date.parse(expiry.reservationExpiresAt) + 60_000).toISOString();
      expect(await stock.repository.releaseExpired(swept, 100)).toBe(1);
      expect(stock.levels.get(tenantA.id, 'product-book')).toMatchObject({ onHand: 49, reserved: 0 });
      h.setNow(new Date(Date.parse(now) + 3 * 60 * 60_000).toISOString());
    } else {
      h.setNow(expiry.sessionExpiresAt);
    }
    return { ...h, stock };
  };

  it.each([
    ['expired' as const, 'committed_late', 0],
    ['active' as const, 'committed', 0],
    ['expired' as const, 'committed_late', null],
    ['active' as const, 'committed', null],
  ])('records the paid order once when its hold is %s, commits it as %s and the event shipping amount is %s', async (hold, committedAs, shippingCostCents) => {
    const h = await pendingDelivery(hold);
    const event = oldApiEvent(shippingCostCents);

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));

    expect(h.orders).toHaveLength(1);
    const order = h.orders[0];
    expect(order).toMatchObject({
      status: 'paid', mode: 'live', amountCents: 8800, discountCents: 0, currency: 'PLN', salesLinkId: 'link-book-bundle', lines,
      fulfilmentStatus: 'to_pack', providerObjectIds: { checkoutSession: sessionId, paymentIntent: 'pi_test_old_api_locker' },
      shipping: {
        rateId: 'locker', label: 'Parcel locker', amountCents: 0, carrier: 'inpost',
        pickupPoint: { provider: 'inpost', code: 'WAW01M', name: null, address: null },
        address: { name: 'Test Buyer', line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' },
        phone: '+48500100200',
      },
    });
    expect(order?.cancelReason ?? null).toBeNull();
    expect(h.stock.levels.get(tenantA.id, 'product-book')).toMatchObject({ onHand: 48, reserved: 0 });
    expect(h.stock.reservations).toEqual([expect.objectContaining({ productId: 'product-book', checkoutSnapshotId: snapshotId, status: 'committed' })]);
    expect(h.stock.events.filter((stockEvent) => stockEvent.type === 'committed' || stockEvent.type === 'committed_late'))
      .toEqual([expect.objectContaining({ productId: 'product-book', type: committedAs, quantity: -1 })]);
    expect(h.refundJobs).toEqual([]);
    expect(h.queued.map((message) => message.payload.kind)).not.toContain('order-sold-out-refund');
    expect(h.enrollmentEmails).toHaveLength(1);
    expect(h.enrollmentEmails[0]).toMatchObject({ to: 'test.buyer@example.com', payload: { purchase: {
      totalCents: 8800,
      delivery: { method: 'Parcel locker', pickupPoint: { code: 'WAW01M' }, address: null },
    } } });
    expect([...h.grants.values()].map((grant) => grant.productId)).toEqual(['product-course']);

    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: false }));
    expect(h.orders).toHaveLength(1);
    expect(h.stock.levels.get(tenantA.id, 'product-book')).toMatchObject({ onHand: 48, reserved: 0 });
    expect(h.stock.events.filter((stockEvent) => stockEvent.type === 'committed' || stockEvent.type === 'committed_late')).toHaveLength(1);
    expect(h.enrollmentEmails).toHaveLength(1);
    expect(h.refundJobs).toEqual([]);
  });
});

it('copies the personalisation of a snapshot line onto the paid order and its purchase confirmation, never into logs', async () => {
  const h = bundlePayment();
  const personalization = {
    text: 'For Alex <3', label: 'Add an engraving', description: '', inputLabel: 'Engraving text',
    condition: 'I understand a personalised item is made to my order.', maxLength: 200,
    requestedAt: now, conditionAcceptedAt: now,
  };
  const printed = h.lines[2];
  if (printed === undefined) throw new Error('Missing printed line');
  h.lines[2] = { ...printed, personalization };
  const logged: string[] = [];
  h.deps.logger = { warn: (message) => { logged.push(message); }, error: (message) => { logged.push(message); } };
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.orders[0]?.lines?.[2]).toEqual({ ...printed, personalization });
  expect(h.enrollmentEmails[0]?.payload).toMatchObject({
    purchase: { personalizations: [{ name: 'Printed item', text: 'For Alex <3', condition: personalization.condition }] },
  });
  expect(logged.join('\n')).not.toContain('For Alex');
});

it('sends no personalisation block when no line is personalised', async () => {
  const h = bundlePayment();
  expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
  expect(h.enrollmentEmails[0]?.payload).not.toHaveProperty('purchase.personalizations');
});

it.each(['workspace', 'organization'] as const)('keeps the %s refusal marker single-line with bounded event identifiers', async (route) => {
  for (const invalid of ['evt_bad\nforged', 'evt_bad\u0001forged', 'x'.repeat(129)]) {
    const h = createLegacyCheckoutHarness();
    const { secretCrypto, tenantSecrets } = h.checkoutDeps;
    if (secretCrypto === undefined) throw new Error('Missing secret crypto fixture');
    const recordSourceRefusal = vi.fn(async () => undefined);
    const deps = { ...h.webhookDeps, tenantSecrets, paymentEventRejections: {
      recordSourceRefusal, record: async () => { throw new Error('Unexpected outcome'); },
      resolve: async () => undefined, listUnresolved: async () => [],
    } };
    const state: StripeWebhookSourceState = { source: route === 'workspace' ? 'organization' : 'workspace',
      organizationId: 'org-fixture', latestSwitch: null, credentialDigest: '', observedAt: now };
    const admission: StripeWebhookAdmission = { endpoint: route === 'workspace' ? { kind: 'workspace' }
      : { kind: 'organization', organizationId: 'org-fixture' }, mode: 'live', secretCrypto,
      stripeWebhookSource: createStripeWebhookSourceFake(() => deps, async () => state) };
    const event = { ...completedEvent({ tenantId: legacyTenant.id, productId: 'course-1' }), id: invalid, type: invalid, livemode: true };
    expect(await applyStripeWebhookDelivery(legacyTenant, event, admission, deps)).toEqual(ok({ received: true, processed: false }));
    expect(h.errors).toEqual([`[${route === 'workspace' ? 'stripe-webhook] inherited-source' : 'organization-stripe-webhook] inactive-source'} tenant=${legacyTenant.id} mode=live event=invalid type=invalid`]);
    expect(h.errors.join('')).not.toMatch(/[\r\n\u0000-\u001f]/);
    expect(recordSourceRefusal).not.toHaveBeenCalled();
  }
});

it('records invoice enrichment failure for retry and fulfills after the permission is corrected', async () => {
  const h = createLegacyCheckoutHarness();
  const { secretCrypto, tenantSecrets } = h.checkoutDeps;
  if (secretCrypto === undefined) throw new Error('Missing secret crypto fixture');
  let permissionCorrected = false;
  const enrichWebhookInvoice = vi.fn<NonNullable<PaymentProvider['enrichWebhookInvoice']>>(async (event) => {
    if (!permissionCorrected) return err(internal('Stripe invoice enrichment failed'));
    if (event.checkoutSession === null) return err(internal('Stripe invoice enrichment failed'));
    return ok({ ...event, checkoutSession: { ...event.checkoutSession, paymentIntentId: 'pi_first', chargeId: 'ch_first' } });
  });
  const record = vi.fn<PaymentEventRejectionRepository['record']>(async (tenantId, input) => ({
    tenantId, ...input, firstSeenAt: input.seenAt, lastSeenAt: input.seenAt, attempts: 1, resolvedAt: null,
  }));
  const resolve = vi.fn<PaymentEventRejectionRepository['resolve']>(async () => undefined);
  const deps = { ...h.webhookDeps, tenantSecrets,
    payment: { ...h.webhookDeps.payment, enrichWebhookInvoice },
    paymentEventRejections: {
      recordSourceRefusal: async () => undefined, record, resolve, listUnresolved: async () => [],
    },
  };
  const state: StripeWebhookSourceState = {
    organizationId: null, source: 'workspace', latestSwitch: null, credentialDigest: '', observedAt: now,
  };
  const admission: StripeWebhookAdmission = {
    endpoint: { kind: 'workspace' }, mode: 'live', secretCrypto,
    stripeWebhookSource: createStripeWebhookSourceFake(() => deps, async () => state),
  };
  const event = { ...completedEvent({
    id: 'evt_enrichment_retry', tenantId: legacyTenant.id, productId: 'course-1', paymentIntentId: null, invoiceId: 'in_first',
  }), mode: 'live' as const, livemode: true };
  const claim = vi.spyOn(h.webhookDeps.processedPaymentEvents, 'claim');

  expect(await applyStripeWebhookDelivery(legacyTenant, event, admission, deps))
    .toEqual(err(internal('Stripe invoice enrichment failed')));
  expect(record).toHaveBeenCalledWith(legacyTenant.id, expect.objectContaining({
    eventId: event.id, eventType: event.type, checkoutSessionId: event.objectId,
    reasonCode: 'internal', reasonMessage: 'Stripe invoice lookup failed',
  }));
  expect(claim).not.toHaveBeenCalled();

  permissionCorrected = true;
  expect(await applyStripeWebhookDelivery(legacyTenant, event, admission, deps))
    .toEqual(ok({ received: true, processed: true }));
  expect(h.orders).toHaveLength(1);
  expect(resolve).toHaveBeenCalledWith(legacyTenant.id, event.id, expect.any(String));
});

it('refuses an expired grace delivery before contacting the provider or claiming the event', async () => {
  const h = await subscribedHarness();
  const claim = vi.spyOn(h.deps.processedPaymentEvents, 'claim');
  const cancelSubscription = vi.spyOn(h.deps.payment, 'cancelSubscription');
  const enrichWebhookInvoice = vi.fn<NonNullable<PaymentProvider['enrichWebhookInvoice']>>(async (event) => ok(event));
  h.setNow('1998-07-14T10:59:00.000Z');
  const credentialDigest = 'a'.repeat(64);
  const state: StripeWebhookSourceState = {
    source: 'workspace', organizationId: 'org-fixture', observedAt: '1998-07-14T11:00:00.000Z', credentialDigest,
    latestSwitch: {
      id: 'switch', organizationId: 'org-fixture', at: now,
      change: { to: 'workspace', sameAccountProof: true, credentialDigest },
    },
  };
  const { secretCrypto, tenantSecrets } = createLegacyCheckoutHarness().checkoutDeps;
  if (secretCrypto === undefined) throw new Error('Missing secret crypto fixture');
  const record = vi.fn(async () => { throw new Error('Unexpected rejection'); });
  const deps = { ...h.deps, tenantSecrets, payment: { ...h.deps.payment, enrichWebhookInvoice },
    paymentEventRejections: { recordSourceRefusal: async () => undefined, record, resolve: async () => undefined, listUnresolved: async () => [] },
  };
  const admission: StripeWebhookAdmission = {
    endpoint: { kind: 'organization', organizationId: 'org-fixture' }, mode: 'live', secretCrypto,
    stripeWebhookSource: createStripeWebhookSourceFake(() => deps, async () => state),
  };
  const event = { ...adjustmentEvent({ id: 'evt_expired_grace' }), mode: 'live' as const, livemode: true };
  const ownership = vi.spyOn(h.deps.stripeWebhookOwnership, 'hasForeignOwner');
  expect(await applyStripeWebhookDelivery(tenantA, event, admission, deps)).toEqual(ok({ received: true, processed: false }));
  expect(ownership).toHaveBeenCalledOnce();
  expect(claim).not.toHaveBeenCalled();
  expect(enrichWebhookInvoice).not.toHaveBeenCalled();
  expect(cancelSubscription).not.toHaveBeenCalled();
  expect(record).not.toHaveBeenCalled();
  expect(h.subscriptions.get(h.subscription.id)?.status).toBe('active');
  expect(h.errors).toEqual([`[organization-stripe-webhook] inactive-source tenant=${tenantA.id} mode=live event=evt_expired_grace type=${event.type}`]);
});

describe('Studio links built by the payment webhook', () => {
  const routing = { appBaseUrl: 'https://alpha.example.com', baseDomain: 'example.com', singleTenantMode: false };
  const owner = { userId: 'owner', email: 'owner@example.test', staffRole: 'owner' as const, language: 'en' as const };
  const originOf = (surfaces: SurfaceScenario, surface: 'studio' | 'member') => `https://${surfaces.host(surface, 'alpha.example.com')}`;

  it.each(SURFACE_SCENARIOS)('links the out-of-stock staff alert to the Studio order page: $name', async (surfaces) => {
    const h = harness({ productType: 'physical', surfaces });
    const stock = createStockRepositoryFake();
    stock.track(tenantA.id, 'product-1', 0);
    h.deps.stock = stock.repository;
    h.deps.tenantAccess = { listStaffForTenant: async () => [owner] };
    const event = completedEvent({ id: 'evt-async', type: 'checkout.session.async_payment_succeeded', paymentIntentId: 'pi-async', amountTotalCents: 4900 });
    expect(await fulfillStripeWebhook(tenantA, event, h.deps)).toEqual(ok({ processed: true }));
    const orderId = h.orders[0]?.id ?? '';
    expect(h.queued.find(({ to }) => to === owner.email)?.payload)
      .toMatchObject({ kind: 'order-out-of-stock', orderUrl: `${originOf(surfaces, 'studio')}/panel/sales/${encodeURIComponent(orderId)}` });
  });

  it.each(SURFACE_SCENARIOS)('links the external refund review to the Studio order page: $name', async (surfaces) => {
    const h = shippedPayment();
    h.deps.surfaceOrigins = surfaces.origins(tenantA.id, routing);
    expect(await fulfillStripeWebhook(tenantA, h.event, h.deps)).toEqual(ok({ processed: true }));
    const orderId = h.orders[0]?.id ?? '';
    h.deps.tenantAccess = { listStaffForTenant: async () => [owner] };
    expect(await fulfillStripeWebhook(tenantA, adjustmentEvent({ refund: { full: true, amountRefundedCents: 13899, amountCents: 13899 } }), h.deps)).toEqual(ok({ processed: true }));
    expect(await fulfillStripeWebhook(tenantA, adjustmentEvent({ id: 'evt-later-succeeded', refund: { full: true, amountRefundedCents: 13899, amountCents: 13899, allRefundsSucceeded: true } }), h.deps)).toEqual(ok({ processed: true }));
    const review = h.queued.find(({ to }) => to === owner.email)?.payload;
    expect(review).toMatchObject({ kind: 'm2m-transactional', text: expect.stringContaining(`${originOf(surfaces, 'studio')}/panel/sales/${encodeURIComponent(orderId)}`) });
  });

  it.each(SURFACE_SCENARIOS)('puts the order verification address on Studio and the QR image on the member origin: $name', async (surfaces) => {
    const h = bundlePayment();
    h.deps.surfaceOrigins = surfaces.origins(tenantA.id, routing);
    expect((await fulfillStripeWebhook(tenantA, h.event, h.deps)).ok).toBe(true);
    expect(h.enrollmentEmails[0]?.payload).toMatchObject({ purchase: {
      verificationUrl: `${originOf(surfaces, 'studio')}/panel/orders/verify/${'b'.repeat(64)}`,
      qrImageUrl: `${originOf(surfaces, 'member')}/api/public/orders/qr/${'b'.repeat(64)}`,
    } });
  });
});
