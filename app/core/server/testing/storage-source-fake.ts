import type { OrganizationStorageRepository, WorkspaceStorageSourceRepository } from '../ports.js';

export const unlinkedWorkspaceStorageSources: WorkspaceStorageSourceRepository = {
  read: async () => ({ source: 'workspace', subfolder: null, organization: null }),
  change: async (_tenantId, input) => ({ status: input.target.source === 'workspace' ? 'unchanged' : 'not_in_organization' }),
};

export const unconfiguredOrganizationStorage: OrganizationStorageRepository = {
  read: async () => ({ secret: null, inheritingWorkspaces: 0 }),
  configure: async () => ({ status: 'configured', inheritingWorkspaces: 0 }),
};
