import {
  err,
  integrationUnavailable,
  ok,
  type AppError,
  type Result,
  type StripeMode,
} from '#core/domain/index.js';

import type { PaymentProvider } from '../ports.js';
import type { TenantUrlDeps } from '../tenant-url.js';
import { buildTenantSecret, stripeWebhookUrl, type TenantSecretDeps } from './tenant-secrets.js';

export interface ConfigureStripeDeps extends TenantSecretDeps, TenantUrlDeps {
  payment: PaymentProvider;
  stripeElementsEnabled?: boolean;
  logger?: { warn(message: string): void };
}

export interface ConfigureStripeResult {
  mode: StripeMode;
  webhookUrl: string;
}

export const configureStripeSlot = async (
  slot: { tenantId: string; tenantSlug: string | null; mode: StripeMode; restrictedKey: string; publishableKey?: string },
  deps: ConfigureStripeDeps,
): Promise<Result<ConfigureStripeResult, AppError>> => {
  const { tenantId, mode, restrictedKey } = slot;
  if (
    deps.payment.configureWebhook === undefined ||
    deps.payment.deleteWebhookEndpoint === undefined
  ) {
    return err(integrationUnavailable('The payment provider cannot configure Stripe webhooks'));
  }
  if (slot.publishableKey !== undefined) {
    if (!deps.stripeElementsEnabled || deps.payment.verifyStripeKeyPair === undefined) {
      return err(integrationUnavailable('Inline Stripe checkout is unavailable'));
    }
    const verified = await deps.payment.verifyStripeKeyPair({ mode, restrictedKey, publishableKey: slot.publishableKey });
    if (!verified.ok) return verified;
  }
  const deleteWebhookEndpoint = deps.payment.deleteWebhookEndpoint;
  const webhookUrl =
    stripeWebhookUrl(slot.tenantSlug, tenantId, deps) + (mode === 'test' ? '?mode=test' : '');
  const configured = await deps.payment.configureWebhook({
    tenantId,
    restrictedKey,
    webhookUrl,
  });
  if (!configured.ok) return configured;
  const cleanup = async (): Promise<void> => {
    const removed = await deleteWebhookEndpoint({
      restrictedKey,
      webhookEndpointId: configured.value.webhookEndpointId,
    });
    if (!removed.ok) {
      deps.logger?.warn(`[stripe] Could not remove the ${mode} webhook endpoint after its secrets failed to store`);
    }
  };
  try {
    const records = [
      { key: mode === 'test' ? 'stripe.testWebhookSecret' as const : 'stripe.webhookSecret' as const, value: configured.value.webhookSecret },
      { key: mode === 'test' ? 'stripe.testRestrictedKey' as const : 'stripe.restrictedKey' as const, value: restrictedKey },
      { key: mode === 'test' ? 'stripe.testWebhookEndpointId' as const : 'stripe.webhookEndpointId' as const, value: configured.value.webhookEndpointId },
    ].map((secret) => buildTenantSecret(tenantId, secret.key, secret.value, deps));
    const key = mode === 'test' ? 'stripe.testPublishableKey' : 'stripe.publishableKey';
    if (slot.publishableKey === undefined) {
      await deps.tenantSecrets.delete(tenantId, key);
    } else {
      const credential = records.find((record) => record.key === 'stripe.restrictedKey' || record.key === 'stripe.testRestrictedKey');
      if (credential === undefined) throw new Error('Missing Stripe credential');
      records.push(buildTenantSecret(tenantId, key, `${credential.authTag}:${slot.publishableKey}`, deps));
    }
    await deps.tenantSecrets.upsertMany(tenantId, records);
  } catch (cause) {
    await cleanup();
    throw cause;
  }
  return ok({ mode, webhookUrl });
};
