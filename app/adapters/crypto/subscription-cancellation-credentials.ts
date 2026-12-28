import { appError, err, ok, stripeModeFromKey } from '#core/domain/index.js';
import type { SecretCrypto, StripeWebhookSourcePort } from '#core/server/ports.js';
import type { SubscriptionCancellationCredentials } from '#core/server/subscription-cancellation-ports.js';

export const createSubscriptionCancellationCredentials = (
  source: Pick<StripeWebhookSourcePort, 'inspect'>, crypto: SecretCrypto,
): SubscriptionCancellationCredentials => ({
  resolve: async (tenantId, mode) => {
    const snapshot = await source.inspect(tenantId, mode, (value) => value);
    if (snapshot.state === null || snapshot.restrictedKey === null) return err(appError('integration_unavailable', 'The payment credential could not be resolved'));
    const key = crypto.decrypt(snapshot.restrictedKey);
    if (!key.ok || stripeModeFromKey(key.value) !== mode) return err(appError('integration_unavailable', 'The payment credential could not be resolved'));
    const state = snapshot.state;
    const reference = state.source === 'organization' ? state.organizationId : tenantId;
    if (reference === null) return err(appError('integration_unavailable', 'The payment source could not be resolved'));
    return ok({ source: { kind: state.source, reference, version: state.credentialDigest }, restrictedKey: key.value });
  },
});
