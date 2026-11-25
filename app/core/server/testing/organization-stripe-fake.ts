import type { OrganizationAuditEvent } from '#core/domain/index.js';
import type { OrganizationStripeModeState, OrganizationStripeRepository } from '../ports.js';

export const createOrganizationStripeFake = () => {
  const states = new Map<string, OrganizationStripeModeState>();
  const audits: OrganizationAuditEvent[] = [];
  const repository: OrganizationStripeRepository = {
    readMode: async (organizationId, mode) => states.get(`${organizationId}:${mode}`) ?? { key: null, endpoint: null, inherited: false },
    loadSlot: async (organizationId, mode) => ({ status: 'loaded', state: await repository.readMode(organizationId, mode) }),
    configure: async (organizationId, input) => {
      const current = await repository.readMode(organizationId, input.mode);
      if (current.endpoint?.endpointId !== input.expectedEndpoint?.endpointId) return { status: 'configuration_changed' };
      const registered = await input.register();
      if (!registered.ok) return { status: 'provider_failed', error: registered.error };
      const state = {
        key: { ...input.key, organizationId },
        endpoint: { ...registered.value, organizationId }, inherited: current.inherited,
      };
      states.set(`${organizationId}:${input.mode}`, state);
      audits.push({ ...input.audit, organizationId });
      return { status: 'configured', state };
    },
    reconcileConfiguration: async (organizationId, input) => {
      const state = await repository.readMode(organizationId, input.mode);
      const unchanged = (state.endpoint?.endpointId ?? null) === input.replacedEndpointId;
      return audits.some((audit) => audit.id === input.auditId && audit.organizationId === organizationId) && !unchanged
        ? { status: 'committed', state }
        : { status: 'rolled_back', endpointRemoved: await input.removeEndpoint() };
    },
    sweep: async (organizationId, input) => ({
      status: 'swept', complete: await input.removeOrphans(await repository.readMode(organizationId, input.mode)),
    }),
    remove: async (organizationId, input) => {
      const current = await repository.readMode(organizationId, input.mode);
      if (current.inherited) return { status: 'config_inherited' };
      const removed = await input.removeEndpoint(current);
      if (!removed.ok) return { status: 'provider_failed', error: removed.error };
      states.delete(`${organizationId}:${input.mode}`);
      audits.push({ ...input.audit, organizationId });
      return { status: 'removed' };
    },
  };
  return { repository, states, audits };
};
