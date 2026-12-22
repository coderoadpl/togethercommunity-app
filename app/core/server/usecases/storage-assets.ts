import {
  err,
  integrationNotConfigured,
  ok,
  resolvedStorageConfigurationSchema,
  type AppError,
  type ResolvedStorageConfiguration,
  type Result,
} from '#core/domain/index.js';

import type { EffectiveTenantConfigReader, TenantSecretResolver } from '../ports.js';

export const resolveStorageConfiguration = async (
  tenantId: string,
  secretResolver: TenantSecretResolver,
): Promise<Result<ResolvedStorageConfiguration, AppError>> => {
  const stored = await secretResolver.resolve(tenantId, 's3.configuration');
  if (!stored.ok) {
    return stored.error.code === 'not_found'
      ? err(integrationNotConfigured('Storage is not configured.'))
      : stored;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(stored.value);
  } catch {
    return err(integrationNotConfigured('The stored storage configuration is invalid.'));
  }
  const parsed = resolvedStorageConfigurationSchema.safeParse(decoded);
  return parsed.success
    ? ok(parsed.data)
    : err(integrationNotConfigured('The stored storage configuration is invalid.'));
};

export const effectiveStorageConfiguredAt = async (
  tenantId: string,
  workspaceConfiguredAt: string | null,
  configSources: Pick<EffectiveTenantConfigReader, 'findInheritedStorage'>,
): Promise<string | null> => {
  const inherited = await configSources.findInheritedStorage(tenantId);
  if (inherited.source === 'workspace') return workspaceConfiguredAt;
  if (inherited.secret === null) return null;
  return Date.parse(inherited.secret.updatedAt) > Date.parse(inherited.switchedAt) ? inherited.secret.updatedAt : inherited.switchedAt;
};

export const storageFileName = (fileName: string, fallback: string): string => {
  const normalized = fileName
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(-120);
  return normalized.length > 0 && !/^\.+$/.test(normalized) ? normalized : fallback;
};

export const storageAssetExpiresAt = (nowIso: string, ttlSeconds: number): string =>
  new Date(Date.parse(nowIso) + ttlSeconds * 1000).toISOString();
