import {
  err,
  inheritedStorageConfiguration,
  inheritedStorageUsable,
  integrationUnavailable,
  NEVER_INHERIT_SECRET_KEYS,
  notFound,
  ok,
  organizationSecretKeySchema,
  parseOrganizationStorageConfiguration,
  type AppError,
  type Result,
  type TenantSecretKey,
} from '#core/domain/index.js';
import type { EffectiveTenantConfigReader, SecretCrypto, TenantSecretResolver } from '#core/server/index.js';

const neverInherited: ReadonlySet<TenantSecretKey> = new Set(NEVER_INHERIT_SECRET_KEYS);

const STORAGE_UNAVAILABLE = "No usable storage is configured for this tenant's organization";
const STORAGE_SWITCHING = "This tenant's storage is being switched; retry in a moment";

const resolveStorage = async (
  tenantId: string,
  workspaceSecrets: TenantSecretResolver,
  config: Pick<EffectiveTenantConfigReader, 'findStorageInEffect'>,
  crypto: SecretCrypto,
): Promise<Result<string, AppError>> => {
  const inherited = await config.findStorageInEffect(tenantId);
  if (inherited.source === 'switching') return err(integrationUnavailable(STORAGE_SWITCHING));
  if (inherited.source === 'workspace') return workspaceSecrets.resolve(tenantId, 's3.configuration');
  if (inherited.secret === null) return err(notFound(STORAGE_UNAVAILABLE));
  const { ciphertext, iv, authTag } = inherited.secret;
  const decrypted = crypto.decrypt({ ciphertext, iv, authTag });
  if (!decrypted.ok) return decrypted;
  const organization = parseOrganizationStorageConfiguration(decrypted.value);
  const workspace = { workspaceId: tenantId, subfolder: inherited.subfolder };
  if (organization === null || !inheritedStorageUsable(organization, workspace)) return err(notFound(STORAGE_UNAVAILABLE));
  return ok(JSON.stringify(inheritedStorageConfiguration(organization, workspace)));
};

export const createEffectiveTenantSecretResolver = (
  workspaceSecrets: TenantSecretResolver,
  config: Pick<EffectiveTenantConfigReader, 'findInheritedSecret' | 'findStorageInEffect'>,
  crypto: SecretCrypto,
): TenantSecretResolver => ({
  resolve: async (tenantId, key): Promise<Result<string, AppError>> => {
    if (key === 's3.configuration') return resolveStorage(tenantId, workspaceSecrets, config, crypto);
    const organizationKey = organizationSecretKeySchema.safeParse(key);
    if (neverInherited.has(key) || !organizationKey.success) return workspaceSecrets.resolve(tenantId, key);
    const inherited = await config.findInheritedSecret(tenantId, organizationKey.data);
    if (inherited.source === 'workspace') return workspaceSecrets.resolve(tenantId, key);
    if (key.startsWith('ses.')) return err(notFound('Inherited SES is not available'));
    if (key.startsWith('furgonetka.')) return err(notFound('Inherited Furgonetka secret is not available'));
    if (key === 'shipx.organizationId' || key === 'shipx.token') {
      return err(notFound('Inherited single-connection ShipX secret is not available'));
    }
    // The retained workspace row may belong to another account, so a switched group never falls back to it.
    if (inherited.value === null) return err(notFound(`No "${key}" secret is configured for this tenant's organization`));
    const { ciphertext, iv, authTag } = inherited.value;
    return crypto.decrypt({ ciphertext, iv, authTag });
  },
});
