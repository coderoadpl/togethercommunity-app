import { appError, err, internal, notFound, ok, stripeSourceRefusalReason, type AppError, type Result, type StripeMode, type Tenant } from '#core/domain/index.js';

import { safeLogMessage, webhookLogIdentifier } from '../log-safety.js';
import { surfaceOriginsReadingFrom } from '../surface-links.js';
import type { PaymentProvider, PaymentWebhookEvent, TenantSecretResolver } from '../ports.js';
import { INVOICE_LOOKUP_FAILURE_REASON, recordStripeWebhookOutcome, type PaymentEventRejectionDeps } from './payment-event-rejections.js';
import { fulfillStripeWebhook, HANDLED_EVENT_TYPES, validateStoredStripeWebhookTenant, validateStripeInvoiceTenant, type StripeWebhookDeps } from './stripe-webhook.js';
import { admitStripeWebhookSource, type StripeWebhookAdmission } from './stripe-webhook-source.js';

type DeliveryOutcome = Result<{ received: true; processed: boolean }, AppError>;

const ownsRefusedStripeEvent = async (tenantId: string, event: PaymentWebhookEvent, mode: StripeMode, deps: StripeWebhookDeps): Promise<boolean> => {
  if (event.tenantIds?.some((id) => id !== tenantId) === true) return false;
  if (await validateStoredStripeWebhookTenant(tenantId, event, deps) !== 'owned') return false;
  if (event.tenantIds?.includes(tenantId) === true || event.checkoutSession?.metadata.tenantId === tenantId) return true;
  const subscriptionId = event.checkoutSession?.subscriptionId ?? event.invoice?.subscriptionId ?? event.subscription?.id ??
    (event.type.startsWith('customer.subscription.') ? event.objectId : null);
  if (subscriptionId != null) {
    const stored = await deps.subscriptions.findByProviderSubscriptionId(tenantId, subscriptionId);
    if (stored?.mode === mode && stored.provider === 'stripe') return true;
  }
  const invoice = event.checkoutSession?.invoiceId ?? event.adjustment?.invoiceId ?? (event.type.startsWith('invoice.') ? event.objectId : null);
  const paymentIntent = event.checkoutSession?.paymentIntentId ?? event.invoice?.paymentIntentId ?? event.adjustment?.paymentIntentId;
  const charge = event.invoice?.chargeId ?? event.adjustment?.chargeId;
  const ids = {
    ...(subscriptionId == null ? {} : { subscription: subscriptionId }),
    ...(invoice == null ? {} : { invoice }),
    ...(paymentIntent == null ? {} : { paymentIntent }),
    ...(charge == null ? {} : { charge }),
    ...(event.checkoutSession === null || event.objectId === null ? {} : { checkoutSession: event.objectId }),
  };
  return Object.keys(ids).length > 0 && await deps.paymentRefunds.findOrderByProviderObjectIds(tenantId, ids, mode, 'stripe') !== null;
};

const rejectStripeWebhookSource = async (tenantId: string, event: PaymentWebhookEvent, admission: StripeWebhookAdmission, deps: StripeWebhookDeps & PaymentEventRejectionDeps, organizationId?: string): Promise<DeliveryOutcome> => {
  const { endpoint, mode } = admission;
  const eventId = webhookLogIdentifier(event.id);
  const eventType = webhookLogIdentifier(event.type, 'type');
  deps.logger.error(safeLogMessage(endpoint.kind === 'workspace'
    ? `[stripe-webhook] inherited-source tenant=${tenantId} mode=${mode} event=${eventId} type=${eventType}`
    : `[organization-stripe-webhook] inactive-source tenant=${tenantId} mode=${mode} event=${eventId} type=${eventType}`));
  const ignored = ok({ received: true as const, processed: false });
  if (!HANDLED_EVENT_TYPES.has(event.type) || event.foreignTenant === true || event.livemode !== (mode === 'live') ||
    !await ownsRefusedStripeEvent(tenantId, event, mode, deps)) return ignored;
  const state = await admission.stripeWebhookSource.read(tenantId, mode, organizationId ?? (endpoint.kind === 'organization' ? endpoint.organizationId : undefined));
  if (state === null || (endpoint.kind === 'organization' && state.source === 'workspace' && state.latestSwitch?.change?.to !== 'workspace')) return ignored;
  try {
    await admission.stripeWebhookSource.run(tenantId, mode, async (tx) => {
      await tx.paymentEventRejections.recordSourceRefusal(tenantId, {
        eventId: event.id, eventType: event.type,
        checkoutSessionId: event.checkoutSession === null ? null : event.objectId,
        ...stripeSourceRefusalReason(mode),
        seenAt: deps.clock.nowIso(),
      }, mode);
    }, state.organizationId ?? undefined);
  } catch {
    return err(internal('Stripe source refusal could not be recorded'));
  }
  return ignored;
};

const enrichStripeWebhookDelivery = (
  tenantId: string,
  event: PaymentWebhookEvent,
  deps: StripeWebhookDeps,
  organizationCredential?: { restrictedKey: string },
): Promise<Result<PaymentWebhookEvent, AppError>> => event.mode === undefined || deps.payment.enrichWebhookInvoice === undefined
  ? Promise.resolve(ok(event))
  : deps.payment.enrichWebhookInvoice(event, {
    tenantId, mode: event.mode,
    ...(organizationCredential === undefined ? {} : { organizationCredential }),
    validateCheckoutTenant: async (checkout) => ok(await validateStoredStripeWebhookTenant(tenantId, checkout, deps)),
    validateInvoiceTenant: (invoice) => validateStripeInvoiceTenant(tenantId, invoice, deps),
  });

export const applyStripeWebhookDelivery = async (
  tenant: Tenant,
  verifiedEvent: PaymentWebhookEvent,
  admission: StripeWebhookAdmission,
  deps: StripeWebhookDeps & PaymentEventRejectionDeps,
  organizationCredential?: { restrictedKey: string },
): Promise<DeliveryOutcome> => {
  const deliveryGuard = await admitStripeWebhookSource(tenant.id, admission);
  if (deliveryGuard === null) return rejectStripeWebhookSource(tenant.id, verifiedEvent, admission, deps);
  if (admission.endpoint.kind === 'organization' && tenant.status !== 'active') return err(notFound());
  if (verifiedEvent.providerLookupRefused === true) return err(internal('Stripe refund verification must be retried'));
  const fulfillmentError = (error: AppError) => admission.endpoint.kind === 'workspace'
    ? err(error)
    : err(appError(error.code, `Organization webhook refused: ${error.code}`));
  let sourceDetached = false;
  let consumed = false;
  let invoiceLookupSucceeded = false;
  const recordOutcome = async (event: PaymentWebhookEvent, outcome: Result<{ processed: boolean }, AppError>): Promise<void> => {
    try {
      await recordStripeWebhookOutcome(tenant, event, outcome.ok ? ok({ ...outcome.value, consumed }) : outcome, deps, async (operation) => {
        const recorded = await deliveryGuard.runAdmitted(tenant.id, async (tx) => {
          if (invoiceLookupSucceeded) await tx.paymentEventRejections.resolve(tenant.id, event.id, deps.clock.nowIso(), {
            reasonMessage: INVOICE_LOOKUP_FAILURE_REASON,
          });
          return operation({
            ...deps, ...tx, ...tx.tenantReaders, surfaceOrigins: surfaceOriginsReadingFrom(deps.surfaceOrigins, tx.tenantReaders),
          });
        });
        if (!recorded.admitted) sourceDetached = true;
        return recorded.admitted ? recorded.value : undefined;
      });
      if (admission.mode === 'test' && event.livemode === false) {
        const receipt = await deliveryGuard.runAdmitted(tenant.id, async (tx) => {
          const now = deps.clock.nowIso();
          await tx.tenantSecrets.upsert(tenant.id, {
            id: deps.ids.nextId(), tenantId: tenant.id, key: 'stripe.testLastEventAt',
            ...admission.secretCrypto.encrypt(now), maskedPreview: '', updatedAt: now,
          });
        });
        if (!receipt.admitted) sourceDetached = true;
      }
    } catch {
      deps.logger.error(safeLogMessage(`[stripe-webhook] could not record outcome tenant=${tenant.id} event=${webhookLogIdentifier(event.id)}`));
    }
  };
  const enriched = await enrichStripeWebhookDelivery(tenant.id, verifiedEvent, deps, organizationCredential);
  if (!enriched.ok) {
    const lookupFailed = enriched.error.message === 'Stripe invoice enrichment failed';
    await recordOutcome(lookupFailed ? { ...verifiedEvent, invoiceLookupFailed: true } : verifiedEvent, enriched);
    return fulfillmentError(enriched.error);
  }
  invoiceLookupSucceeded = enriched.value.invoiceLookupSucceeded === true;
  const event = enriched.value;
  const outcome = await fulfillStripeWebhook(tenant, event, deps, 'stripe', deliveryGuard, () => { consumed = true; }).catch(async (cause: unknown) => {
    await recordOutcome(event, err(internal()));
    throw cause;
  });
  if (outcome.ok && outcome.value.sourceRefused === true) return rejectStripeWebhookSource(tenant.id, event, admission, deps, deliveryGuard.organizationId ?? undefined);
  await recordOutcome(event, outcome);
  if (!outcome.ok) return fulfillmentError(outcome.error);
  if (sourceDetached) return rejectStripeWebhookSource(tenant.id, event, admission, deps, deliveryGuard.organizationId ?? undefined);
  return ok({ received: true, processed: outcome.value.processed });
};

export const routeWorkspaceStripeWebhook = async (
  tenant: Tenant,
  input: { mode: StripeMode; signatureHeader: string; payloadRaw: string },
  deps: StripeWebhookDeps & PaymentEventRejectionDeps & Pick<StripeWebhookAdmission, 'secretCrypto' | 'stripeWebhookSource'> & {
    payment: PaymentProvider;
    secretResolver: TenantSecretResolver;
  },
): Promise<DeliveryOutcome> => {
  await deps.authPort.initialize();
  const { mode } = input;
  const webhookSecret = await deps.secretResolver.resolve(tenant.id, mode === 'test' ? 'stripe.testWebhookSecret' : 'stripe.webhookSecret');
  if (!webhookSecret.ok) return webhookSecret;
  const admission: StripeWebhookAdmission = { endpoint: { kind: 'workspace' }, mode, ...deps };
  const event = await deps.payment.verifyWebhookEvent({
    ...input, tenantId: tenant.id, webhookSecret: webhookSecret.value,
    admitProviderLookup: async () => await admitStripeWebhookSource(tenant.id, admission) !== null,
  });
  if (!event.ok) return event;
  return applyStripeWebhookDelivery(tenant, { ...event.value, mode }, admission, deps);
};
