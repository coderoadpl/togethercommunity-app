import { EMAIL_TRANSPORT_KEYS, emailTransportStatus, type EmailTransportBundle } from '#core/domain/index.js';
import type { EffectiveEmailTransport, EffectiveTenantConfigReader, SecretCrypto } from '#core/server/index.js';

export const createEffectiveEmailTransport = (
  reader: Pick<EffectiveTenantConfigReader, 'readEmailTransport'>,
  crypto: SecretCrypto,
): EffectiveEmailTransport => {
  const read = async (tenantId: string): Promise<EmailTransportBundle> => {
    const snapshot = await reader.readEmailTransport(tenantId);
    const secrets: Partial<Record<typeof EMAIL_TRANSPORT_KEYS[number], ReturnType<SecretCrypto['decrypt']>>> = {};
    for (const key of EMAIL_TRANSPORT_KEYS) {
      const envelope = snapshot.secrets[key];
      if (envelope !== undefined) secrets[key] = crypto.decrypt(envelope);
    }
    return {
      source: snapshot.source,
      settings: snapshot.settings,
      secrets,
      claimedSenderIdentities: snapshot.claimedSenderIdentities,
      verifiedWorkspaceDomains: snapshot.verifiedWorkspaceDomains,
      ...(snapshot.sesStateFingerprint === undefined ? {} : { sesStateFingerprint: snapshot.sesStateFingerprint }),
    };
  };
  return { read, status: async (tenantId) => emailTransportStatus(await read(tenantId)) };
};
