import {
  err,
  integrationNotConfigured,
  invoicingProviderConfigured,
  nipSchema,
  ok,
  validation,
  withOrganizationInvoicing,
  type AppError,
  type InvoicingSecretKey,
  type InvoicingSource,
  type Result,
} from '#core/domain/index.js';

import { organizationSuspendedError } from './authorize.js';
import type {
  EffectiveTenantConfigReader,
  InvoicingWorkspaceSettings,
  KsefCredentialResolver,
  KsefCredentials,
  SecretCrypto,
  StoredSecretEnvelope,
} from './ports.js';

export interface EffectiveInvoicing {
  source: InvoicingSource;
  organizationSuspended: boolean;
  settings: InvoicingWorkspaceSettings | null;
  secrets: Partial<Record<InvoicingSecretKey, StoredSecretEnvelope>>;
}

export const readEffectiveInvoicing = async (
  deps: { configSources: Pick<EffectiveTenantConfigReader, 'readInvoicing'> },
  tenantId: string,
): Promise<EffectiveInvoicing> => {
  const snapshot = await deps.configSources.readInvoicing(tenantId);
  if (snapshot.source === 'workspace') {
    return {
      source: 'workspace',
      organizationSuspended: false,
      settings: snapshot.workspaceSettings,
      secrets: snapshot.secrets,
    };
  }
  const active = snapshot.organizationStatus === 'active';
  return {
    source: 'organization',
    organizationSuspended: snapshot.organizationStatus === 'suspended',
    settings: withOrganizationInvoicing(snapshot.workspaceSettings, active ? snapshot.organizationSettings : null),
    secrets: active ? snapshot.secrets : {},
  };
};

export const resolveIfirmaConfigFromSnapshot = (
  effective: EffectiveInvoicing,
  secretCrypto: Pick<SecretCrypto, 'decrypt'>,
): Result<{ invoiceApiKey: string; username: string }, AppError> => {
  if (effective.organizationSuspended) return err(organizationSuspendedError());
  const keyEnvelope = effective.secrets['ifirma.invoiceApiKey'];
  const usernameEnvelope = effective.secrets['ifirma.username'];
  if (keyEnvelope === undefined || usernameEnvelope === undefined) {
    return err(integrationNotConfigured('Connect iFirma in Integrations → Invoices before issuing invoices'));
  }
  const invoiceApiKey = secretCrypto.decrypt(keyEnvelope);
  if (!invoiceApiKey.ok) return invoiceApiKey;
  const username = secretCrypto.decrypt(usernameEnvelope);
  return username.ok
    ? ok({ invoiceApiKey: invoiceApiKey.value, username: username.value })
    : username;
};

export const resolveKsefCredentialsFromSnapshot = (
  tenantId: string,
  mode: 'live' | 'test',
  effective: EffectiveInvoicing,
  secretCrypto: Pick<SecretCrypto, 'decrypt'>,
): Result<KsefCredentials, AppError> => {
  if (effective.organizationSuspended) return err(organizationSuspendedError());
  const tokenEnvelope = effective.secrets[mode === 'test' ? 'ksef.test.token' : 'ksef.token'];
  const nipEnvelope = effective.secrets[mode === 'test' ? 'ksef.test.contextNip' : 'ksef.contextNip'];
  if (tokenEnvelope === undefined || nipEnvelope === undefined) {
    return err(integrationNotConfigured('Save the KSeF token and context NIP in Integrations → Invoices'));
  }
  const token = secretCrypto.decrypt(tokenEnvelope);
  const contextNip = secretCrypto.decrypt(nipEnvelope);
  if (!token.ok || !contextNip.ok) {
    return err(integrationNotConfigured('Save the KSeF token and context NIP in Integrations → Invoices'));
  }
  const parsedNip = nipSchema.safeParse(contextNip.value);
  if (!parsedNip.success) return err(validation('The KSeF context NIP is invalid'));
  return ok({ tenantId, credentialSlot: mode, token: token.value, contextNip: parsedNip.data });
};

export const createEffectiveKsefCredentialResolver = (
  configSources: Pick<EffectiveTenantConfigReader, 'readInvoicing'>,
  secretCrypto: Pick<SecretCrypto, 'decrypt'>,
): KsefCredentialResolver => ({
  resolve: async (tenantId, mode = 'live') =>
    resolveKsefCredentialsFromSnapshot(tenantId, mode, await readEffectiveInvoicing({ configSources }, tenantId), secretCrypto),
});

export const effectiveInvoicingConfigured = async (
  deps: { configSources: Pick<EffectiveTenantConfigReader, 'readInvoicing'> },
  tenantId: string,
): Promise<boolean> => {
  const effective = await readEffectiveInvoicing(deps, tenantId);
  if (effective.organizationSuspended) return false;
  return invoicingProviderConfigured(
    effective.settings?.invoicingProvider ?? null,
    (key) => effective.secrets[key] !== undefined,
  );
};
