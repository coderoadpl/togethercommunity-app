import type { OrganizationAuditEvent } from '#core/domain/index.js';
import type { OrganizationStripeModeState, OrganizationStripeRepository } from '../ports.js';

export const createOrganizationStripeFake = () => {
  const states = new Map<string, OrganizationStripeModeState>();
  const audits: OrganizationAuditEvent[] = [];
  const repository: OrganizationStripeRepository = {
    readMode: async (organizationId, mode) => states.get(`${organizationId}:${mode}`) ?? { key: null, endpoint: null, inherited: false },
    configure: async (organizationId, input) => {
      const current = await repository.readMode(organizationId, input.mode);
      states.set(`${organizationId}:${input.mode}`, {
        key: { ...input.key, organizationId },
        endpoint: { ...input.endpoint, organizationId }, inherited: current.inherited,
      });
      audits.push({ ...input.audit, organizationId });
      return { status: 'configured' };
    },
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
