import type {
  EffectiveTenantConfigReader, PaymentSourceReader, TenantSecretResolver, WorkspacePaymentModeSnapshot, WorkspacePaymentSourceRepository,
  WorkspaceTenantSecretResolver,
} from '../ports.js';

export const workspaceOnlyPaymentSource: PaymentSourceReader = { read: async () => ({ source: 'workspace' }) };

export const workspaceOnlyConfigSources: Pick<EffectiveTenantConfigReader, 'findInheritedSecret'> = { findInheritedSecret: async () => ({ source: 'workspace' }) };

const unlinkedMode: WorkspacePaymentModeSnapshot = {
  source: 'workspace',
  organizationEndpointReadable: false,
  evidence: { organizationKey: null, organizationEndpoint: null, workspaceKey: null, workspaceWebhookSecret: null, workspaceEndpointId: null },
};

export const unlinkedWorkspacePaymentSources: WorkspacePaymentSourceRepository = {
  read: async () => ({ workspaceSlug: null, organization: null, modes: { live: unlinkedMode, test: unlinkedMode } }),
  readInOrganization: async () => null,
  change: async (_tenantId, input) => ({ status: input.source === 'workspace' ? 'unchanged' : 'not_in_organization' }),
};

const workspaceOnlySecretResolver = (resolver: TenantSecretResolver): WorkspaceTenantSecretResolver => ({
  scope: 'workspace',
  resolve: (tenantId, key) => resolver.resolve(tenantId, key),
});

export const withWorkspaceOnlyResolver = <Config extends { resolver: TenantSecretResolver; clientFactory?: (restrictedKey: string) => unknown }>(
  config: Config,
): NoInfer<Config> & { workspaceResolver: WorkspaceTenantSecretResolver } => ({ ...config, workspaceResolver: workspaceOnlySecretResolver(config.resolver) });
