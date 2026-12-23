import type { TenantDomain } from '#core/domain/index.js';
import { ok } from '#core/domain/result.js';
import {
  surfaceRoleSchema,
  validateSurfaceAssignments,
  type SurfaceAssignment,
  type SurfaceAssignmentEvent,
} from '#core/domain/surface-domain.js';

import type { SurfaceAssignmentChange, SurfaceAssignmentRepository } from '../surface-assignment-ports.js';

export type SurfaceAssignmentStore = Map<string, SurfaceAssignment[]>;

export const writeFakeAssignments = (
  store: SurfaceAssignmentStore,
  events: SurfaceAssignmentEvent[],
  tenantId: string,
  next: readonly SurfaceAssignment[],
  change: SurfaceAssignmentChange,
): void => {
  const previous = store.get(tenantId) ?? [];
  for (const role of surfaceRoleSchema.options) {
    const previousDomainId = previous.find((entry) => entry.role === role)?.domainId ?? null;
    const newDomainId = next.find((entry) => entry.role === role)?.domainId ?? null;
    if (previousDomainId === newDomainId) continue;
    events.push({ id: `${change.id}:${role}`, sequence: events.length + 1, tenantId, role, previousDomainId, newDomainId, actorUserId: change.actorUserId, at: change.at });
  }
  store.set(tenantId, [...next]);
};

export const createInMemorySurfaceAssignmentRepository = (
  domains: readonly TenantDomain[],
  store: SurfaceAssignmentStore = new Map(),
  events: SurfaceAssignmentEvent[] = [],
): SurfaceAssignmentRepository => {
  const replace = async (tenantId: string, next: readonly SurfaceAssignment[], change: SurfaceAssignmentChange) => {
    const validated = validateSurfaceAssignments(tenantId, next, domains);
    if (!validated.ok) return validated;
    writeFakeAssignments(store, events, tenantId, next, change);
    return ok(undefined);
  };
  return {
    listByTenant: async (tenantId) => [...store.get(tenantId) ?? []],
    replace,
    assign: async (tenantId, role, domainId, change) => replace(tenantId, [
      ...(store.get(tenantId) ?? []).filter((entry) => entry.role !== role),
      ...(domainId === null ? [] : [{ role, domainId }]),
    ], change),
    listEvents: async (tenantId) => events.filter((event) => event.tenantId === tenantId),
  };
};
