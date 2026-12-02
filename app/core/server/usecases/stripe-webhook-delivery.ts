import { err, internal, ok, type AppError, type Result, type Tenant } from '#core/domain/index.js';

import type { PaymentProvider, PaymentWebhookEvent } from '../ports.js';
import { recordStripeWebhookOutcome, type PaymentEventRejectionDeps } from './payment-event-rejections.js';
import { fulfillStripeWebhook, validateStripeInvoiceTenant, type StripeWebhookDeps } from './stripe-webhook.js';
import { withStripeWebhookSource, type StripeWebhookAdmission } from './stripe-webhook-source.js';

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
  const recordOutcome = async (outcome: Result<{ processed: boolean }, AppError>): Promise<void> => {
    try {
      const recorded = await withStripeWebhookSource(tenant.id, admission, deps.clock, async (tx) => {
        if (admission.mode === 'test' && event.livemode === false) {
          const now = deps.clock.nowIso();
          await tx.tenantSecrets.upsert(tenant.id, {
            id: deps.ids.nextId(), tenantId: tenant.id, key: 'stripe.testLastEventAt',
            ...admission.secretCrypto.encrypt(now), maskedPreview: '', updatedAt: now,
          });
        }
        let emailsQueued = false;
        await recordStripeWebhookOutcome(tenant, event, outcome, {
          ...deps, ...tx, dispatchEmail: () => { emailsQueued = true; },
        });
        return emailsQueued;
      });
      if (recorded.allowed && recorded.value) deps.dispatchEmail();
    } catch {
      deps.logger.error(`[stripe-webhook] could not record outcome tenant=${tenant.id} event=${event.id}`);
    }
  };
  const outcome = await fulfillStripeWebhook(tenant, event, deps, 'stripe', admission).catch(async (cause: unknown) => {
    await recordOutcome(err(internal()));
    throw cause;
  });
  if (outcome.ok && outcome.value.sourceRefused === true) return rejectStripeWebhookSource(tenant.id, admission, deps.logger);
  await recordOutcome(outcome);
  return outcome.ok ? ok({ received: true, processed: outcome.value.processed }) : outcome;
};
