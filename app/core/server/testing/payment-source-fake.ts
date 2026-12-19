import type {
  EffectiveTenantConfigReader, PaymentSourceReader, TenantSecretResolver, WorkspaceInvoicingSourceRepository, WorkspacePaymentModeSnapshot, WorkspacePaymentSourceRepository,
  WorkspaceTenantSecretResolver, StoredSecretEnvelope, StripeWebhookSourcePort, StripeWebhookSourceTransaction,
} from '../ports.js';

export const workspaceOnlyPaymentSource: PaymentSourceReader = { read: async () => ({ source: 'workspace' }) };

export const workspaceOnlyConfigSources: Pick<EffectiveTenantConfigReader, 'findInheritedSecret' | 'findInheritedSettings'> = {
  findInheritedSecret: async () => ({ source: 'workspace' }),
  findInheritedSettings: async () => ({ source: 'workspace' }),
};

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
