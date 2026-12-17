import { TENANT_EMAIL_TRANSPORT_ORDER, EMAIL_TRANSPORT_KEYS, emailTransportStatus, ok, type AppError, type Result, type EmailTransportBundle, type EmailTransportKey } from '#core/domain/index.js';
import type { EmailIntegrationTransportResolver, EffectiveEmailTransport, MarketingSesCredentialResolver, TenantSecretRepository, TenantSecretResolver, TenantSesSettingsRepository } from '../ports.js';

interface WorkspaceEmailFakeInput {
  settings?: Pick<TenantSesSettingsRepository, 'findByTenant'> | null;
  sesSettings?: Pick<TenantSesSettingsRepository, 'findByTenant'> | null;
  secrets?: Pick<TenantSecretRepository, 'listByTenant'>;
  tenantSecrets?: Pick<TenantSecretRepository, 'listByTenant'>;
  credentials?: MarketingSesCredentialResolver;
  resolver?: TenantSecretResolver;
}

export const workspaceEmailTransport = (input: WorkspaceEmailFakeInput = {}): EffectiveEmailTransport => {
  const read = async (tenantId: string): Promise<EmailTransportBundle> => {
    const settings = await (input.sesSettings ?? input.settings)?.findByTenant(tenantId) ?? null;
    const rows = await (input.secrets ?? input.tenantSecrets)?.listByTenant(tenantId) ?? [];
    const secrets: Partial<Record<EmailTransportKey, Result<string, AppError>>> = {};
    for (const key of EMAIL_TRANSPORT_KEYS) {
      if (input.resolver !== undefined) {
        const resolved = await input.resolver.resolve(tenantId, key);
        if (resolved.ok || resolved.error.code !== 'not_found') secrets[key] = resolved;
      } else if (rows.some((row) => row.key === key)) secrets[key] = ok('configured');
    }
    if (input.credentials !== undefined && input.secrets === undefined && input.tenantSecrets === undefined) {
      const credentials = await input.credentials.resolve(tenantId);
      if (credentials.ok) {
        secrets['ses.accessKeyId'] = ok(credentials.value.accessKeyId);
        secrets['ses.secretAccessKey'] = ok(credentials.value.secretAccessKey);
        secrets['ses.region'] = ok(credentials.value.region);
      }
    }
    return { source: 'workspace', settings, secrets };
  };
  return { read, status: async (tenantId) => emailTransportStatus(await read(tenantId)) };
};

export const orderedEmailTransports = (input: Pick<EmailIntegrationTransportResolver, 'resolve'>): EmailIntegrationTransportResolver => ({
  ...input,
  resolveFirst: async (tenantId) => {
    for (const { integration, transactional } of TENANT_EMAIL_TRANSPORT_ORDER) {
      const email = await input.resolve(tenantId, integration);
      if (email !== null) return { outcome: 'selected', transport: transactional, email };
    }
    return { outcome: 'workspace_empty' };
  },
});

export const withWorkspaceEmailTransport = <T extends WorkspaceEmailFakeInput>(input: T): T & { emailTransport: EffectiveEmailTransport } =>
  ({ ...input, emailTransport: workspaceEmailTransport(input) });
