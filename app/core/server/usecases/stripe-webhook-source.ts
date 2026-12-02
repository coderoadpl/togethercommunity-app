import { PAYMENT_SOURCE_WEBHOOK_GRACE_MINUTES, type StripeMode } from '#core/domain/index.js';

import type { Clock, SecretCrypto, StripeWebhookSourcePort, StripeWebhookSourceState, StripeWebhookSourceTransaction } from '../ports.js';

type StripeWebhookEndpoint = { kind: 'workspace' } | { kind: 'organization'; organizationId: string };

export interface StripeWebhookAdmission {
  endpoint: StripeWebhookEndpoint;
  mode: StripeMode;
  stripeWebhookSource: StripeWebhookSourcePort;
  secretCrypto: SecretCrypto;
}

const stripeWebhookSourceAllows = (state: StripeWebhookSourceState | null, endpoint: StripeWebhookEndpoint, now: string): boolean => {
  if (state === null) return false;
  if (endpoint.kind === 'organization' && state.organizationId !== endpoint.organizationId) return false;
  if (state.source === endpoint.kind) return true;
  const latest = state.latestSwitch;
  if (latest === null || latest.organizationId !== state.organizationId || latest.to !== state.source) return false;
  const elapsed = Date.parse(now) - Date.parse(latest.at);
  if (!(elapsed >= 0 && elapsed < PAYMENT_SOURCE_WEBHOOK_GRACE_MINUTES * 60_000)) return false;
  if (endpoint.kind === 'organization') return true;
  return latest.sameAccountProof && !state.workspaceSigningSecretChangedAfterSwitch && state.workspaceSigningSecretUpdatedAt !== null
    && Date.parse(state.workspaceSigningSecretUpdatedAt) <= Date.parse(latest.at);
};

export const checkStripeWebhookSource = async (tenantId: string, admission: StripeWebhookAdmission, clock: Clock): Promise<boolean> => {
  const state = await admission.stripeWebhookSource.read(tenantId, admission.mode);
  return stripeWebhookSourceAllows(state, admission.endpoint, clock.nowIso());
};

export const withStripeWebhookSource = <T>(
  tenantId: string,
  admission: StripeWebhookAdmission,
  clock: Clock,
  operation: (transaction: StripeWebhookSourceTransaction) => Promise<T>,
): Promise<{ allowed: false } | { allowed: true; value: T }> => admission.stripeWebhookSource.run(tenantId, admission.mode, async (transaction) => {
  if (!stripeWebhookSourceAllows(transaction.state, admission.endpoint, clock.nowIso())) return { allowed: false };
  return { allowed: true, value: await operation(transaction) };
});
