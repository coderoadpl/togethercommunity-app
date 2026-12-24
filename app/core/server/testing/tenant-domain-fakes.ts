import { mergeDomainRecords, pendingDomainExpired, type TenantDomain } from '#core/domain/index.js';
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

const expiredClaim = (row: TenantDomain, createdBefore: string): boolean =>
  row.kind === 'custom' && !row.verified && Date.parse(row.createdAt) <= Date.parse(createdBefore);

const expiredEvent = (row: TenantDomain, at: string): TenantDomainEventInput => ({
  id: `expired:${row.id}`, tenantId: row.tenantId, domain: row.domain, kind: 'domain_expired', actorUserId: null, detail: null, at,
});

const rotationKey = (id: string, seed: string): number => {
  let hash = 0x811c9dc5;
  for (const char of `${id}${seed}`) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return hash;
};

const hostLocks = () => {
  const held = new Map<string, Promise<void>>();
  return async <T>(domain: string, waitMs: number, work: () => Promise<T>): Promise<{ value: T } | null> => {
    const deadline = Date.now() + waitMs;
    for (let holder = held.get(domain); holder !== undefined; holder = held.get(domain)) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([holder, new Promise((resolve) => { timer = setTimeout(resolve, remaining); })]);
      clearTimeout(timer);
    }
    let release = () => {};
    held.set(domain, new Promise((resolve) => { release = resolve; }));
    try {
      return { value: await work() };
    } finally {
      held.delete(domain);
      release();
    }
  };
};

export const createInMemoryTenantDomainRepository = (
  rows: TenantDomain[] = [],
  events: TenantDomainEventInput[] = [],
  surfaces: { store: SurfaceAssignmentStore; events: SurfaceAssignmentEvent[] } | undefined = undefined,
): TenantDomainRepository => {
  const lockHost = hostLocks();
  const repository: TenantDomainRepository = {
    withHostLock: async (domain, waitMs, work) => lockHost(domain, waitMs, () => work(repository)),
    findByDomain: async (domain) => rows.find((row) => row.domain === domain && row.verified) ?? null,
    findAnyByDomain: async (domain) => rows.find((row) => row.domain === domain) ?? null,
    listVerifiedDomains: async () => rows.filter((row) => row.verified),
    listByTenant: async (tenantId) =>
      rows
        .filter((row) => row.tenantId === tenantId)
        .toSorted((left, right) => left.domain.localeCompare(right.domain)),
    insert: async (tenantId, domain, replacedClaimTrace) => {
      const expired = rows.filter((row) => row.domain === domain.domain &&
        row.kind === 'custom' && pendingDomainExpired(row, domain.createdAt));
      events.push(...expired.map((row) => ({
        ...expiredEvent(row, domain.createdAt),
        detail: replacedClaimTrace?.providers.includes(row.provider) ? replacedClaimTrace.detail : null,
      })));
      for (const row of expired) rows.splice(rows.indexOf(row), 1);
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
      if (existing === undefined || !canWriteDomain(existing, expected) || pendingDomainExpired(existing, patch.verifiedAt)) return null;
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
    expirePending: async (createdBefore, at, limit, providers, eventDetail) => {
      const expired = rows.filter((row) => expiredClaim(row, createdBefore) && providers.includes(row.provider))
        .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
        .slice(0, limit);
      events.push(...expired.map((row) => ({ ...expiredEvent(row, at), detail: eventDetail ?? null })));
      for (const row of expired) rows.splice(rows.indexOf(row), 1);
      return expired;
    },
    listExpiredPending: async (createdBefore, limit, providers, rotationSeed) => rows
      .filter((row) => expiredClaim(row, createdBefore) && providers.includes(row.provider))
      .toSorted((left, right) => rotationKey(left.id, rotationSeed) - rotationKey(right.id, rotationSeed) ||
        left.id.localeCompare(right.id))
      .slice(0, limit),
    lockExpiredClaim: async (tenantId, id, createdBefore) => rows.find((row) =>
      row.tenantId === tenantId && row.id === id && expiredClaim(row, createdBefore)) ?? null,
    expire: async (tenantId, id, createdBefore, at) => {
      const row = rows.find((candidate) => candidate.tenantId === tenantId && candidate.id === id && expiredClaim(candidate, createdBefore));
      if (row === undefined) return false;
      rows.splice(rows.indexOf(row), 1);
      events.push(expiredEvent(row, at));
      return true;
    },
    listOldestPendingPerTenant: async (limit, createdAfter, providers) => {
      const seen = new Set<string>();
      return rows
        .filter((row) => row.kind === 'custom' && !row.verified && Date.parse(row.createdAt) > Date.parse(createdAfter) &&
          (providers === undefined || providers.includes(row.provider)))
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
  base: TenantDomainRepository = createInMemoryTenantDomainRepository(),
): TenantDomainRepository => {
  const stub: TenantDomainRepository = {
    ...base,
    withHostLock: (domain, waitMs, work) => base.withHostLock(domain, waitMs, () => work(stub)),
    ...overrides,
  };
  return stub;
};
