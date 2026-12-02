import { PAYMENT_SOURCE_WEBHOOK_GRACE_MINUTES, type StripeMode } from '#core/domain/index.js';

import type { SecretCrypto, StoredSecretEnvelope, StripeWebhookSourcePort, StripeWebhookSourceState, StripeWebhookSourceTransaction } from '../ports.js';

type StripeWebhookEndpoint = { kind: 'workspace' } | { kind: 'organization'; organizationId: string };

export interface StripeWebhookAdmission {
  endpoint: StripeWebhookEndpoint;
  mode: StripeMode;
  stripeWebhookSource: StripeWebhookSourcePort;
  secretCrypto: SecretCrypto;
}

const stripeWebhookSourceAllows = (
  state: StripeWebhookSourceState | null,
  endpoint: StripeWebhookEndpoint,
): boolean => {
  if (state === null) return false;
  if (endpoint.kind === 'organization' && state.organizationId !== endpoint.organizationId) return false;
  if (state.source === endpoint.kind) return true;
  const latest = state.latestSwitch;
  if (latest === null || latest.organizationId !== state.organizationId || latest.change?.to !== state.source) return false;
  const elapsed = Date.parse(state.observedAt) - Date.parse(latest.at);
  if (!(elapsed >= 0 && elapsed < PAYMENT_SOURCE_WEBHOOK_GRACE_MINUTES * 60_000)) return false;
  return latest.change.credentialDigest !== undefined && latest.change.credentialDigest === state.credentialDigest
    && (endpoint.kind === 'organization' || latest.change.sameAccountProof);
};

export const checkStripeWebhookSource = async (tenantId: string, admission: StripeWebhookAdmission): Promise<boolean> => {
  const state = await admission.stripeWebhookSource.read(tenantId, admission.mode);
  return stripeWebhookSourceAllows(state, admission.endpoint);
};

export interface AdmittedStripeWebhookSource {
  runAdmitted<T>(tenantId: string, operation: (transaction: StripeWebhookSourceTransaction) => Promise<T>): Promise<T>;
  restrictedKey: StoredSecretEnvelope | null;
  secretCrypto: SecretCrypto;
}

export const admitStripeWebhookSource = (tenantId: string, admission: StripeWebhookAdmission): Promise<AdmittedStripeWebhookSource | null> =>
  admission.stripeWebhookSource.inspect(tenantId, admission.mode, ({ state, restrictedKey }) => {
    if (!stripeWebhookSourceAllows(state, admission.endpoint)) return null;
    return {
      runAdmitted: (requestedTenantId, operation) => {
        if (requestedTenantId !== tenantId) throw new Error('Stripe webhook admission belongs to another workspace');
        return admission.stripeWebhookSource.run(tenantId, admission.mode, operation);
      },
      restrictedKey,
      secretCrypto: admission.secretCrypto,
    };
  });
