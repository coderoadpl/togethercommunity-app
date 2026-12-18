import { PAYMENT_SOURCE_WEBHOOK_GRACE_MINUTES, type StripeMode } from '#core/domain/index.js';

import type { SecretCrypto, StripeWebhookSourceDecision, StripeWebhookSourcePort, StripeWebhookSourceState, StripeWebhookSourceTransaction } from '../ports.js';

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
  if (endpoint.kind === 'workspace') return false;
  const latest = state.latestSwitch;
  if (latest === null || latest.organizationId !== state.organizationId || latest.change?.to !== state.source) return false;
  const elapsed = Date.parse(state.observedAt) - Date.parse(latest.at);
  if (!(elapsed >= 0 && elapsed < PAYMENT_SOURCE_WEBHOOK_GRACE_MINUTES * 60_000)) return false;
  return latest.change.sameAccountProof && latest.change.credentialDigest !== undefined && latest.change.credentialDigest === state.credentialDigest;
};

export const checkStripeWebhookSource = async (tenantId: string, admission: StripeWebhookAdmission): Promise<boolean> => {
  const state = await admission.stripeWebhookSource.read(tenantId, admission.mode, admission.endpoint.kind === 'organization' ? admission.endpoint.organizationId : undefined);
  return stripeWebhookSourceAllows(state, admission.endpoint);
};

export interface AdmittedStripeWebhookSource {
  organizationId: string | null;
  runAdmitted<T>(tenantId: string, operation: (transaction: StripeWebhookSourceTransaction) => Promise<T>, performedCancellation?: true): Promise<StripeWebhookSourceDecision<T>>;
  recheckAndRun<T>(tenantId: string, operation: (transaction: StripeWebhookSourceTransaction) => Promise<T>): Promise<StripeWebhookSourceDecision<T>>;
  secretCrypto: SecretCrypto;
}

export const admitStripeWebhookSource = (tenantId: string, admission: StripeWebhookAdmission): Promise<AdmittedStripeWebhookSource | null> =>
  admission.stripeWebhookSource.inspect(tenantId, admission.mode, ({ state }) => {
    const admits = (current: StripeWebhookSourceState | null) => stripeWebhookSourceAllows(current, admission.endpoint);
    if (!admits(state)) return null;
    const linkedOrganization = admission.endpoint.kind === 'organization' ? state?.organizationId ?? undefined : undefined;
    const assertWorkspace = (requestedTenantId: string) => {
      if (requestedTenantId !== tenantId) throw new Error('Stripe webhook admission belongs to another workspace');
    };
    return {
      organizationId: linkedOrganization ?? null,
      runAdmitted: (requestedTenantId, operation, performedCancellation) => {
        assertWorkspace(requestedTenantId);
        return admission.stripeWebhookSource.run(tenantId, admission.mode, operation, performedCancellation === true ? undefined : linkedOrganization);
      },
      recheckAndRun: (requestedTenantId, operation) => {
        assertWorkspace(requestedTenantId);
        return admission.stripeWebhookSource.recheckAndRun(tenantId, admission.mode, admits, operation, linkedOrganization);
      },
      secretCrypto: admission.secretCrypto,
    };
  }, admission.endpoint.kind === 'organization' ? admission.endpoint.organizationId : undefined);
