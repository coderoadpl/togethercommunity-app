import {
  INVOICING_PROVIDER_SECRET_KEYS,
  invoicingProviderConfigured,
  withOrganizationInvoicing,
  type AppError,
  type InvoicingSecretKey,
  type InvoicingSource,
  type Result,
  type TenantSettings,
} from '#core/domain/index.js';

import type { EffectiveTenantConfigReader, SecretCrypto, TenantRepository, TenantSecretRepository } from './ports.js';

export interface EffectiveInvoicingSettings {
  source: InvoicingSource;
  settings: TenantSettings | null;
}

export const readEffectiveInvoicingSettings = async (
  deps: { tenants: Pick<TenantRepository, 'findSettings'>; configSources: Pick<EffectiveTenantConfigReader, 'findInheritedSettings'> },
  tenantId: string,
): Promise<EffectiveInvoicingSettings> => {
  const [settings, inherited] = await Promise.all([
    deps.tenants.findSettings(tenantId),
    deps.configSources.findInheritedSettings(tenantId, 'invoicing'),
  ]);
  return inherited.source === 'workspace'
    ? { source: 'workspace', settings }
    : { source: 'organization', settings: withOrganizationInvoicing(settings, inherited.value) };
};

export const resolveInvoicingSecret = async (
  deps: {
    tenantSecrets: Pick<TenantSecretRepository, 'findByKey'>;
    secretCrypto: Pick<SecretCrypto, 'decrypt'>;
    configSources: Pick<EffectiveTenantConfigReader, 'findInheritedSecret'>;
  },
  tenantId: string,
  key: InvoicingSecretKey,
): Promise<Result<string, AppError> | null> => {
  const inherited = await deps.configSources.findInheritedSecret(tenantId, key);
  const envelope = inherited.source === 'organization' ? inherited.value : await deps.tenantSecrets.findByKey(tenantId, key);
  return envelope === null ? null : deps.secretCrypto.decrypt(envelope);
};

export const effectiveInvoicingConfigured = async (
  deps: { configSources: Pick<EffectiveTenantConfigReader, 'findInheritedSettings' | 'findInheritedSecret'> },
  tenantId: string,
  workspace: { provider: TenantSettings['invoicingProvider']; hasSecret: (key: InvoicingSecretKey) => boolean },
): Promise<boolean> => {
  const inherited = await deps.configSources.findInheritedSettings(tenantId, 'invoicing');
  if (inherited.source === 'workspace') return invoicingProviderConfigured(workspace.provider, workspace.hasSecret);
  const provider = inherited.value?.invoicingProvider ?? null;
  if (provider === null) return false;
  const secrets = await Promise.all(INVOICING_PROVIDER_SECRET_KEYS[provider]
    .map((key) => deps.configSources.findInheritedSecret(tenantId, key)));
  return secrets.every((secret) => secret.source === 'organization' && secret.value !== null);
};
