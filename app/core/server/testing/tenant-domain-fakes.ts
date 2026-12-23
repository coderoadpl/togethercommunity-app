import { mergeDomainRecords, type TenantDomain } from '#core/domain/index.js';
import { assignmentsAfterRemoval, assignmentsAfterVerification, type SurfaceAssignmentEvent } from '#core/domain/surface-domain.js';

import type { TenantDomainEventInput, TenantDomainRepository } from '../ports.js';
import { writeFakeAssignments, type SurfaceAssignmentStore } from './surface-assignment-fakes.js';

export const tenantDomainFixture = (
  overrides: Partial<TenantDomain> & Pick<TenantDomain, 'id' | 'tenantId' | 'domain'>,
): TenantDomain => ({
  kind: 'custom',
  verified: false,
  provider: 'manual',
  providerVerified: false,
  verification: [],
  records: [],
  ownershipToken: null,
  ownershipVerifiedAt: null,
  routingVerifiedAt: null,
  createdAt: '2026-09-01T00:00:00.000Z',
  verifiedAt: null,
  lastCheckedAt: null,
  lastError: null,
  ...overrides,
});

const canWriteDomain = (row: TenantDomain, expected: Parameters<TenantDomainRepository['patch']>[3]): boolean =>
  expected === undefined ? row.provider !== 'dns'
    : !row.verified && row.provider === expected.provider && row.ownershipToken === expected.ownershipToken;

export const createInMemoryTenantDomainRepository = (
  rows: TenantDomain[] = [],
  events: TenantDomainEventInput[] = [],
  surfaces: { store: SurfaceAssignmentStore; events: SurfaceAssignmentEvent[] } | undefined = undefined,
): TenantDomainRepository => ({
  findByDomain: async (domain) => rows.find((row) => row.domain === domain && row.verified) ?? null,
  findAnyByDomain: async (domain) => rows.find((row) => row.domain === domain) ?? null,
  listVerifiedDomains: async () => rows.filter((row) => row.verified),
  listByTenant: async (tenantId) =>
    rows
      .filter((row) => row.tenantId === tenantId)
      .toSorted((left, right) => left.domain.localeCompare(right.domain)),
  insert: async (tenantId, domain) => {
    if (rows.some((row) => row.domain === domain.domain)) return null;
    const row = { ...domain, tenantId };
    rows.push(row);
    return row;
  },
  patch: async (tenantId, id, { records, ...patch }, expected) => {
    const index = rows.findIndex((row) => row.tenantId === tenantId && row.id === id);
    const existing = rows[index];
    if (existing === undefined || !canWriteDomain(existing, expected)) return null;
    const next = { ...existing, ...patch, records: expected === undefined ? mergeDomainRecords(existing.records, records ?? []) : existing.records };
    rows[index] = next;
    return next;
  },
  markVerified: async (tenantId, id, { records, ...patch }, event, expected) => {
    const index = rows.findIndex(
      (row) => row.tenantId === tenantId && row.id === id && !row.verified,
    );
    const existing = rows[index];
    if (existing === undefined || !canWriteDomain(existing, expected)) return null;
    const next = { ...existing, ...patch, records: expected === undefined ? mergeDomainRecords(existing.records, records) : existing.records, verified: true };
    events.push({ ...event, tenantId, domain: existing.domain, kind: 'domain_verified', detail: null, at: patch.verifiedAt });
    rows[index] = next;
    if (surfaces !== undefined) {
      const planned = assignmentsAfterVerification(tenantId, surfaces.store.get(tenantId) ?? [], rows, id);
      writeFakeAssignments(surfaces.store, surfaces.events, tenantId, planned, { id: event.id, actorUserId: event.actorUserId, at: patch.verifiedAt });
    }
    return next;
  },
  remove: async (tenantId, id, change) => {
    const index = rows.findIndex((row) => row.tenantId === tenantId && row.id === id);
    if (index === -1) return false;
    if (surfaces !== undefined) {
      const planned = assignmentsAfterRemoval(tenantId, surfaces.store.get(tenantId) ?? [], rows, id);
      writeFakeAssignments(surfaces.store, surfaces.events, tenantId, planned, change ?? { id: `removal-${id}`, actorUserId: null, at: new Date(0).toISOString() });
    }
    rows.splice(index, 1);
    return true;
  },
  listOldestPendingPerTenant: async (limit, providers) => {
    const seen = new Set<string>();
    return rows
      .filter((row) => row.kind === 'custom' && !row.verified && (providers === undefined || providers.includes(row.provider)))
      .toSorted((left, right) => (left.lastCheckedAt ?? '').localeCompare(right.lastCheckedAt ?? '') || left.createdAt.localeCompare(right.createdAt))
      .filter((row) => {
        if (seen.has(row.tenantId)) return false;
        seen.add(row.tenantId);
        return true;
      })
      .slice(0, limit);
  },
});

export const tenantDomainRepositoryStub = (
  overrides: Partial<TenantDomainRepository>,
): TenantDomainRepository => ({ ...createInMemoryTenantDomainRepository(), ...overrides });
