import {
  appError, err, integrationUnavailable, internal, notFound, ok, stripeModeFromKey, validation,
  type AppError, type Result, type StripeMode,
} from '#core/domain/index.js';

import type {
  OrganizationStripeRepository, OrganizationStripeWebhookReader, PaymentEventRejectionRepository, PaymentProvider, PaymentWebhookEvent,
  SecretCrypto, TenantRepository, TenantSecretRepository,
} from '../ports.js';
import { recordStripeWebhookOutcome } from './payment-event-rejections.js';
import { fulfillStripeWebhook, validateStripeInvoiceTenant, type StripeWebhookDeps } from './stripe-webhook.js';

export interface OrganizationStripeWebhookDeps extends StripeWebhookDeps {
  organizationStripe: OrganizationStripeRepository;
  organizationStripeWebhook: OrganizationStripeWebhookReader;
  payment: PaymentProvider;
  paymentEventRejections: PaymentEventRejectionRepository;
  secretCrypto: SecretCrypto;
  tenants: TenantRepository;
  tenantSecrets: TenantSecretRepository;
}

const providerIds = (event: PaymentWebhookEvent) => {
  const subscription = event.checkoutSession?.subscriptionId ?? event.invoice?.subscriptionId ?? event.subscription?.id ??
    (event.type.startsWith('customer.subscription.') ? event.objectId : null);
  const invoice = event.checkoutSession?.invoiceId ?? event.adjustment?.invoiceId ??
    (event.type.startsWith('invoice.') ? event.objectId : null);
  const paymentIntent = event.checkoutSession?.paymentIntentId ?? event.invoice?.paymentIntentId ?? event.adjustment?.paymentIntentId;
  const charge = event.invoice?.chargeId ?? event.adjustment?.chargeId;
  return {
    ...(event.customerId == null ? {} : { customer: event.customerId }),
    ...(subscription == null ? {} : { subscription }),
    ...(invoice == null ? {} : { invoice }),
    ...(paymentIntent == null ? {} : { paymentIntent }),
    ...(charge == null ? {} : { charge }),
    ...(event.checkoutSession === null || event.objectId === null ? {} : { checkoutSession: event.objectId }),
  };
};

const resolveTenant = async (
  organizationId: string, mode: StripeMode, event: PaymentWebhookEvent,
  { organizationStripeWebhook: reader, logger }: Pick<OrganizationStripeWebhookDeps, 'organizationStripeWebhook' | 'logger'>,
): Promise<string | null> => {
  const metadataIds = [...new Set([
    ...(event.tenantIds ?? []), event.checkoutSession?.metadata.tenantId,
  ].filter((id): id is string => typeof id === 'string'))];
  if (metadataIds.length > 0) {
    const tenantId = metadataIds[0];
    return metadataIds.length === 1 && tenantId !== undefined && await reader.isInheriting(tenantId, organizationId, mode)
      ? tenantId : null;
  }
  const owners = await reader.findOwners(organizationId, mode, providerIds(event));
  if (owners.length > 1) logger.error('[organization-stripe-webhook] owner-conflict');
  return owners.length === 1 ? owners[0] ?? null : null;
};

const verify = async (
  payment: PaymentProvider, input: Parameters<PaymentProvider['verifyWebhookEvent']>[0],
): Promise<Result<PaymentWebhookEvent, AppError>> => {
  try {
    const result = await payment.verifyWebhookEvent(input);
    return result.ok ? result : err(validation('Organization webhook verification failed'));
  } catch {
    return err(integrationUnavailable('Organization webhook verification unavailable'));
  }
};

export const routeOrganizationStripeWebhook = async (
  input: { organizationId: string; mode: StripeMode; payloadRaw: string; signatureHeader: string },
  deps: OrganizationStripeWebhookDeps,
): Promise<Result<{ received: true; processed: boolean }, AppError>> => {
  const { organizationId, mode } = input;
  const verificationFailed = () => err(validation('Organization webhook signature verification failed'));
  const slot = await deps.organizationStripe.loadSlot(organizationId, mode);
  if (slot.status === 'unreadable') {
    deps.logger.error('[organization-stripe-webhook] slot-unreadable');
    return verificationFailed();
  }
  const { state } = slot;
  if (state.endpoint === null || state.key === null) return verificationFailed();
  const key = deps.secretCrypto.decrypt(state.key);
  if (!key.ok || stripeModeFromKey(key.value) !== mode) return verificationFailed();
  const secrets: string[] = [];
  const current = deps.secretCrypto.decrypt(state.endpoint);
  if (current.ok) secrets.push(current.value);
  const endpoint = state.endpoint;
  if (endpoint.previousExpiresAt !== null && Date.parse(endpoint.previousExpiresAt) > Date.parse(deps.clock.nowIso()) &&
    endpoint.previousCiphertext !== null && endpoint.previousIv !== null && endpoint.previousAuthTag !== null) {
    const previous = deps.secretCrypto.decrypt({ ciphertext: endpoint.previousCiphertext, iv: endpoint.previousIv, authTag: endpoint.previousAuthTag });
    if (previous.ok) secrets.push(previous.value);
  }
  if (secrets.length === 0) return verificationFailed();
  const credentialSource = { kind: 'organization' as const, restrictedKey: key.value };
  let inspected: { event: PaymentWebhookEvent; secret: string } | null = null;
  for (const webhookSecret of secrets) {
    const result = await verify(deps.payment, { ...input, tenantId: null, credentialSource, webhookSecret });
    if (result.ok) { inspected = { event: result.value, secret: webhookSecret }; break; }
  }
  if (inspected === null) return verificationFailed();
  const ignored = ok({ received: true as const, processed: false });
  if (inspected.event.livemode !== (mode === 'live')) return ignored;
  const tenantId = await resolveTenant(organizationId, mode, inspected.event, deps);
  if (tenantId === null) return ignored;
  const tenant = await deps.tenants.findById(tenantId);
  if (tenant === null) return ignored;
  if (tenant.status !== 'active') return err(notFound());
  const verified = await verify(deps.payment, {
    ...input, tenantId, credentialSource, webhookSecret: inspected.secret,
    validateInvoiceTenant: (event) => validateStripeInvoiceTenant(tenantId, { ...event, mode }, deps),
  });
  if (!verified.ok) return verified;
  const event: PaymentWebhookEvent = { ...verified.value, mode };
  if (!await deps.organizationStripeWebhook.isInheriting(tenantId, organizationId, mode)) return ignored;
  if (mode === 'test' && event.livemode === false) {
    const now = deps.clock.nowIso();
    await deps.tenantSecrets.upsert(tenantId, {
      id: deps.ids.nextId(), tenantId, key: 'stripe.testLastEventAt',
      ...deps.secretCrypto.encrypt(now), maskedPreview: '', updatedAt: now,
    });
  }
  const fulfilled = await fulfillStripeWebhook(tenant, event, deps).catch(async () => {
    await recordStripeWebhookOutcome(tenant, event, err(internal()), deps);
    throw new Error('Organization webhook processing failed');
  });
  await recordStripeWebhookOutcome(tenant, event, fulfilled, deps);
  return fulfilled.ok ? ok({ received: true as const, processed: fulfilled.value.processed })
    : err(appError(fulfilled.error.code, `Organization webhook refused: ${fulfilled.error.code}`));
};
