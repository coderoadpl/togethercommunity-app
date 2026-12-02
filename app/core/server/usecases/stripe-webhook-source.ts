import { PAYMENT_SOURCE_WEBHOOK_GRACE_MINUTES, type StripeMode } from '#core/domain/index.js';

import type { SecretCrypto, StripeWebhookSourcePort, StripeWebhookSourceState, StripeWebhookSourceTransaction } from '../ports.js';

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
  admittedSwitchId?: string | null,
): boolean => {
  if (state === null) return false;
  if (endpoint.kind === 'organization' && state.organizationId !== endpoint.organizationId) return false;
  if (state.source === endpoint.kind) return true;
  const latest = state.latestSwitch;
  if ((latest?.id ?? null) === admittedSwitchId) return true;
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

export const withStripeWebhookSource = (tenantId: string, admission: StripeWebhookAdmission) => {
  let admittedSwitchId: string | null | undefined;
  const run = <T>(
    operation: (transaction: StripeWebhookSourceTransaction) => Promise<T>,
  ): Promise<{ allowed: false } | { allowed: true; value: T }> => admission.stripeWebhookSource.run(tenantId, admission.mode, async (transaction) => {
    if (!stripeWebhookSourceAllows(transaction.state, admission.endpoint, admittedSwitchId)) return { allowed: false };
    if (admittedSwitchId === undefined) admittedSwitchId = transaction.state?.latestSwitch?.id ?? null;
    return { allowed: true, value: await operation(transaction) };
  });
  return { run, secretCrypto: admission.secretCrypto };
};
