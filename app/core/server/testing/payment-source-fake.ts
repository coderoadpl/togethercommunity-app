import { INVOICING_SECRET_KEYS, type InvoicingSecretKey } from '#core/domain/index.js';

import type {
  EffectiveTenantConfigReader, InvoicingConfigSnapshot, PaymentSourceReader, TenantRepository, TenantSecretRepository,
  TenantSecretResolver, WorkspaceInvoicingSourceRepository, WorkspacePaymentModeSnapshot, WorkspacePaymentSourceRepository,
  WorkspaceTenantSecretResolver, StoredSecretEnvelope, StripeWebhookSourcePort, StripeWebhookSourceTransaction,
} from '../ports.js';

export const workspaceOnlyPaymentSource: PaymentSourceReader = { read: async () => ({ source: 'workspace' }) };

const emptyInvoicingSnapshot: InvoicingConfigSnapshot = {
  source: 'workspace',
  organizationStatus: null,
  workspaceSettings: null,
  organizationSettings: null,
  secrets: {},
};

export const workspaceOnlyConfigSources: Pick<EffectiveTenantConfigReader, 'readInvoicing' | 'findInheritedSecret' | 'findInheritedSettings' | 'findInheritedStorage' | 'findStorageInEffect'> = {
  readInvoicing: async () => emptyInvoicingSnapshot,
  findInheritedSecret: async () => ({ source: 'workspace' }),
  findInheritedSettings: async () => ({ source: 'workspace' }),
  findInheritedStorage: async () => ({ source: 'workspace' }),
  findStorageInEffect: async () => ({ source: 'workspace' }),
};

export const workspaceInvoicingConfigReader = (deps: {
  tenants: Pick<TenantRepository, 'findSettings'>;
  tenantSecrets: Pick<TenantSecretRepository, 'findByKey'>;
}): Pick<EffectiveTenantConfigReader, 'readInvoicing' | 'findInheritedSecret' | 'findInheritedSettings' | 'findInheritedStorage' | 'findStorageInEffect'> => ({
  ...workspaceOnlyConfigSources,
  readInvoicing: async (tenantId) => {
    const settings = await deps.tenants.findSettings(tenantId);
    const entries = await Promise.all(
      INVOICING_SECRET_KEYS.map(async (key) => [key, await deps.tenantSecrets.findByKey(tenantId, key)] as const),
    );
    const secrets: Partial<Record<InvoicingSecretKey, StoredSecretEnvelope>> = {};
    for (const [key, row] of entries) {
      if (row !== null) secrets[key] = { ciphertext: row.ciphertext, iv: row.iv, authTag: row.authTag };
    }
    return {
      source: 'workspace',
      organizationStatus: null,
      workspaceSettings: settings,
      organizationSettings: null,
      secrets,
    };
  },
});

const unlinkedMode: WorkspacePaymentModeSnapshot = {
  source: 'workspace',
  organizationEndpointReadable: false,
  evidence: { organizationKey: null, organizationEndpoint: null, workspaceKey: null, workspaceWebhookSecret: null, workspaceEndpointId: null },
};

export const unlinkedWorkspacePaymentSources: WorkspacePaymentSourceRepository = {
  freshSwitchRefusal: async () => null,
  read: async () => ({ workspaceSlug: null, organization: null, modes: { live: unlinkedMode, test: unlinkedMode } }),
  readInOrganization: async () => null,
  change: async (_tenantId, input) => ({ status: input.source === 'workspace' ? 'unchanged' : 'not_in_organization' }),
};

export const unlinkedWorkspaceInvoicingSources: WorkspaceInvoicingSourceRepository = {
  read: async () => ({
    workspaceSlug: null, organization: null, source: 'workspace', series: null,
    workspace: { invoicingProvider: null, secretKeys: [] },
    evidence: { organizationSettings: null, organizationSecrets: {} },
  }),
  readInOrganization: async () => null,
  change: async (_tenantId, input) => input.source === 'workspace'
    ? { status: 'unchanged', source: 'workspace', series: null }
    : { status: 'not_in_organization' },
};

const workspaceOnlySecretResolver = (resolver: TenantSecretResolver): WorkspaceTenantSecretResolver => ({
  scope: 'workspace',
  resolve: (tenantId, key) => resolver.resolve(tenantId, key),
});

export const withWorkspaceOnlyResolver = <Config extends { resolver: TenantSecretResolver; clientFactory?: (restrictedKey: string) => unknown }>(
  config: Config,
): NoInfer<Config> & { workspaceResolver: WorkspaceTenantSecretResolver } => ({ ...config, workspaceResolver: workspaceOnlySecretResolver(config.resolver) });

const workspaceWebhookSource = async (): ReturnType<StripeWebhookSourcePort['read']> => ({
  organizationId: null, source: 'workspace', latestSwitch: null, credentialDigest: '', observedAt: '2026-01-01T00:00:00.000Z',
});

export const createStripeWebhookSourceFake = (
  dependencies: () => StripeWebhookSourceTransaction,
  read: StripeWebhookSourcePort['read'] = workspaceWebhookSource,
  restrictedKey: () => StoredSecretEnvelope | null = () => null,
): StripeWebhookSourcePort => ({
  read,
  inspect: async (tenantId, mode, decide, organizationId) => decide({ state: await read(tenantId, mode, organizationId), restrictedKey: restrictedKey() }),
  recheckAndRun: async (tenantId, mode, admits, action, organizationId) => {
    if (!admits(await read(tenantId, mode, organizationId))) return { admitted: false };
    const key = restrictedKey();
    return { admitted: true, value: await action(dependencies()), restrictedKey: key };
  },
  run: async (_tenantId, _mode, action) => ({ admitted: true, value: await action(dependencies()), restrictedKey: null }),
});
