import { pendingCustomDomainExpiresAt, mergeDomainRecords, type TenantDomain } from '#core/domain/index.js';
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

const hostLocks = new WeakMap<TenantDomain[], Map<string, Promise<void>>>();

export const createInMemoryTenantDomainRepository = (
  rows: TenantDomain[] = [],
  events: TenantDomainEventInput[] = [],
  surfaces: { store: SurfaceAssignmentStore; events: SurfaceAssignmentEvent[] } | undefined = undefined,
): TenantDomainRepository => {
  const expirePending: TenantDomainRepository['expirePending'] = async (tenantId, id, change) => {
    const index = rows.findIndex((row) => row.tenantId === tenantId && row.id === id);
    const row = rows[index];
    if (row === undefined) return false;
    const expiresAt = pendingCustomDomainExpiresAt(row);
    if (expiresAt === null || Date.parse(expiresAt) > Date.parse(change.at)) return false;
    if (surfaces !== undefined) {
      const planned = assignmentsAfterRemoval(tenantId, surfaces.store.get(tenantId) ?? [], rows, id);
      writeFakeAssignments(surfaces.store, surfaces.events, tenantId, planned, { id: change.eventId, actorUserId: null, at: change.at });
    }
    rows.splice(index, 1);
    events.push({ id: change.eventId, tenantId, domain: row.domain, kind: 'domain_removed', actorUserId: null, detail: 'pending_expired', at: change.at });
    return true;
  };
  const repository: TenantDomainRepository = {
    withHostLock: async (domain, operation, commit) => {
      const locks = hostLocks.get(rows) ?? new Map<string, Promise<void>>();
      hostLocks.set(rows, locks);
      const previous = locks.get(domain) ?? Promise.resolve();
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => { release = resolve; });
      locks.set(domain, previous.then(() => held));
      await previous;
      const savedRows = [...rows];
      const savedEvents = [...events];
      const savedSurfaces = surfaces === undefined ? undefined : new Map(surfaces.store);
      const savedSurfaceEvents = surfaces === undefined ? [] : [...surfaces.events];
      const restore = () => {
        rows.splice(0, rows.length, ...savedRows);
        events.splice(0, events.length, ...savedEvents);
        if (surfaces !== undefined && savedSurfaces !== undefined) {
          surfaces.store.clear();
          for (const [tenantId, assignments] of savedSurfaces) surfaces.store.set(tenantId, assignments);
          surfaces.events.splice(0, surfaces.events.length, ...savedSurfaceEvents);
        }
      };
      try {
        const result = await operation(repository, {
          append: async (_tenantId, event) => { events.push(event); },
        });
        if (commit !== undefined && !commit(result)) restore();
        return result;
      } catch (cause) {
        restore();
        throw cause;
      } finally {
        release();
      }
    },
    findByDomain: async (domain) => rows.find((row) => row.domain === domain && row.verified) ?? null,
    findAnyByDomain: async (domain) => rows.find((row) => row.domain === domain) ?? null,
    listVerifiedDomains: async () => rows.filter((row) => row.verified),
    listByTenant: async (tenantId) =>
      rows
        .filter((row) => row.tenantId === tenantId)
        .toSorted((left, right) => left.domain.localeCompare(right.domain)),
    expirePending,
    listExpiredPending: async (at, limit) => rows.filter((row) => {
      const expiresAt = pendingCustomDomainExpiresAt(row);
      return expiresAt !== null && Date.parse(expiresAt) <= Date.parse(at);
    }).toSorted((left, right) => (left.lastCheckedAt ?? '').localeCompare(right.lastCheckedAt ?? '') || left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)).slice(0, limit),
    listExpiredDomains: async (tenantId, limit) => [...new Set(events.filter((event) =>
      event.tenantId === tenantId && event.kind === 'domain_removed' && event.detail === 'pending_expired' &&
      !events.some((later, index) => later.tenantId === tenantId && later.domain === event.domain &&
        (Date.parse(later.at) > Date.parse(event.at) || (later.at === event.at && index > events.indexOf(event)))),
    ).toReversed().map((event) => event.domain))].slice(0, limit),
    insert: async (tenantId, domain, expiry) => {
      const previous = rows.find((row) => row.domain === domain.domain);
      if (previous !== undefined && expiry !== undefined) await expirePending(previous.tenantId, previous.id, expiry);
      if (rows.some((row) => row.domain === domain.domain)) return null;
      const row = { ...domain, tenantId };
      rows.push(row);
      return row;
    },
    patch: async (tenantId, id, { records, ...patch }, expected) => {
      const index = rows.findIndex((row) => row.tenantId === tenantId && row.id === id);
      const existing = rows[index];
      if (existing === undefined || !canWriteDomain(existing, expected)) return null;
      const next = { ...existing, ...patch, ownershipVerifiedAt: existing.ownershipVerifiedAt ?? (existing.providerVerified ? existing.lastCheckedAt ?? existing.createdAt : null) ?? patch.ownershipVerifiedAt ?? null, records: expected === undefined ? mergeDomainRecords(existing.records, records ?? []) : existing.records };
      rows[index] = next;
      return next;
    },
    markVerified: async (tenantId, id, { records, ...patch }, event, expected) => {
      const index = rows.findIndex(
        (row) => row.tenantId === tenantId && row.id === id && !row.verified,
      );
      const existing = rows[index];
      if (existing === undefined || !canWriteDomain(existing, expected)) return null;
      const next = { ...existing, ...patch, ownershipVerifiedAt: existing.ownershipVerifiedAt ?? (existing.providerVerified ? existing.lastCheckedAt ?? existing.createdAt : null) ?? patch.ownershipVerifiedAt ?? null, records: expected === undefined ? mergeDomainRecords(existing.records, records) : existing.records, verified: true };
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
    listOldestPendingPerTenant: async (limit, providers, at) => {
      const seen = new Set<string>();
      return rows
        .filter((row) => {
          const expiresAt = pendingCustomDomainExpiresAt(row);
          return row.kind === 'custom' && !row.verified && (providers === undefined || providers.includes(row.provider)) &&
            (at === undefined || expiresAt === null || Date.parse(expiresAt) > Date.parse(at));
        })
        .toSorted((left, right) => (left.lastCheckedAt ?? '').localeCompare(right.lastCheckedAt ?? '') || left.createdAt.localeCompare(right.createdAt))
        .filter((row) => {
          if (seen.has(row.tenantId)) return false;
          seen.add(row.tenantId);
          return true;
        })
        .slice(0, limit);
    },
  };
  return repository;
};

export const tenantDomainRepositoryStub = (
  overrides: Partial<TenantDomainRepository>,
): TenantDomainRepository => {
  const base = createInMemoryTenantDomainRepository();
  const repository = { ...base, ...overrides };
  repository.withHostLock = overrides.withHostLock ?? ((domain, operation, commit) => base.withHostLock(domain,
    (_locked, events) => operation(repository, events), commit));
  return repository;
};
