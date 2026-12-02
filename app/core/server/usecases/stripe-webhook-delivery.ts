import { err, internal, ok, type AppError, type Result, type StripeMode, type Tenant } from '#core/domain/index.js';

import type { PaymentProvider, PaymentWebhookEvent, TenantSecretResolver } from '../ports.js';
import { recordStripeWebhookOutcome, type PaymentEventRejectionDeps } from './payment-event-rejections.js';
import { fulfillStripeWebhook, validateStripeInvoiceTenant, type StripeWebhookDeps } from './stripe-webhook.js';
import { checkStripeWebhookSource, withStripeWebhookSource, type StripeWebhookAdmission } from './stripe-webhook-source.js';

type DeliveryOutcome = Result<{ received: true; processed: boolean }, AppError>;

export const rejectStripeWebhookSource = (tenantId: string, admission: StripeWebhookAdmission, logger: StripeWebhookDeps['logger']): DeliveryOutcome => {
  const { endpoint, mode } = admission;
  logger.error(endpoint.kind === 'workspace'
    ? `[stripe-webhook] inherited-source tenant=${tenantId} mode=${mode}`
    : `[organization-stripe-webhook] inactive-source tenant=${tenantId} mode=${mode}`);
  return ok({ received: true, processed: false });
};

export const enrichStripeWebhookDelivery = (
  tenantId: string,
  event: PaymentWebhookEvent,
  deps: StripeWebhookDeps & { payment: PaymentProvider },
  organizationCredential?: { restrictedKey: string },
): Promise<Result<PaymentWebhookEvent, AppError>> => event.mode === undefined || deps.payment.enrichWebhookInvoice === undefined
  ? Promise.resolve(ok(event))
  : deps.payment.enrichWebhookInvoice(event, {
    tenantId, mode: event.mode,
    ...(organizationCredential === undefined ? {} : { organizationCredential }),
    validateInvoiceTenant: (invoice) => validateStripeInvoiceTenant(tenantId, invoice, deps),
  });

export const applyStripeWebhookDelivery = async (
  tenant: Tenant,
  event: PaymentWebhookEvent,
  admission: StripeWebhookAdmission,
  deps: StripeWebhookDeps & PaymentEventRejectionDeps,
): Promise<DeliveryOutcome> => {
  const deliveryGuard = withStripeWebhookSource(tenant.id, admission);
  const recordOutcome = async (outcome: Result<{ processed: boolean }, AppError>): Promise<Result<void, AppError>> => {
    try {
      const recorded = await deliveryGuard.run(async (tx) => {
        if (admission.mode === 'test' && event.livemode === false) {
          const now = deps.clock.nowIso();
          await tx.tenantSecrets.upsert(tenant.id, {
            id: deps.ids.nextId(), tenantId: tenant.id, key: 'stripe.testLastEventAt',
            ...admission.secretCrypto.encrypt(now), maskedPreview: '', updatedAt: now,
          });
        }
        let emailsQueued = false;
        await recordStripeWebhookOutcome(tenant, event, outcome, {
          ...deps, ...tx, ...tx.tenantReaders, dispatchEmail: () => { emailsQueued = true; },
        });
        return emailsQueued;
      });
      if (recorded.allowed && recorded.value) deps.dispatchEmail();
      return ok(undefined);
    } catch {
      deps.logger.error(`[stripe-webhook] could not record outcome tenant=${tenant.id} event=${event.id}`);
      return err(internal());
    }
  };
  const outcome = await fulfillStripeWebhook(tenant, event, deps, 'stripe', deliveryGuard).catch(async (cause: unknown) => {
    await recordOutcome(err(internal()));
    throw cause;
  });
  if (outcome.ok && outcome.value.sourceRefused === true) return rejectStripeWebhookSource(tenant.id, admission, deps.logger);
  const recorded = await recordOutcome(outcome);
  if (!recorded.ok) return recorded;
  return outcome.ok ? ok({ received: true, processed: outcome.value.processed }) : outcome;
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
  const event = await deps.payment.verifyWebhookEvent({ ...input, tenantId: tenant.id, webhookSecret: webhookSecret.value });
  if (!event.ok) return event;
  const admission: StripeWebhookAdmission = { endpoint: { kind: 'workspace' }, mode, ...deps };
  if (!await checkStripeWebhookSource(tenant.id, admission)) return rejectStripeWebhookSource(tenant.id, admission, deps.logger);
  const enriched = await enrichStripeWebhookDelivery(tenant.id, { ...event.value, mode }, deps);
  if (!enriched.ok) return enriched;
  return applyStripeWebhookDelivery(tenant, enriched.value, admission, deps);
};
