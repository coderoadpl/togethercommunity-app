import { mergeDomainRecords, pendingDomainExpired, type TenantDomain } from '#core/domain/index.js';

import type { TenantDomainEventInput, TenantDomainRepository } from '../ports.js';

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
): TenantDomainRepository => ({
  findByDomain: async (domain) => rows.find((row) => row.domain === domain && row.verified) ?? null,
  findAnyByDomain: async (domain) => rows.find((row) => row.domain === domain) ?? null,
  listVerifiedDomains: async () => rows.filter((row) => row.verified),
  listByTenant: async (tenantId) =>
    rows
      .filter((row) => row.tenantId === tenantId)
      .toSorted((left, right) => left.domain.localeCompare(right.domain)),
  insert: async (tenantId, domain) => {
    const expired = rows.filter((row) => row.domain === domain.domain &&
      row.kind === 'custom' && pendingDomainExpired(row, domain.createdAt));
    events.push(...expired.map((row) => ({
      id: `expired:${row.id}`, tenantId: row.tenantId, domain: row.domain, kind: 'domain_expired' as const,
      actorUserId: null, detail: null, at: domain.createdAt,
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
    return next;
  },
  remove: async (tenantId, id) => {
    const index = rows.findIndex((row) => row.tenantId === tenantId && row.id === id);
    if (index === -1) return false;
    rows.splice(index, 1);
    return true;
  },
  expirePending: async (createdBefore, at, limit) => {
    const expired = rows.filter((row) => row.kind === 'custom' && !row.verified &&
      Date.parse(row.createdAt) <= Date.parse(createdBefore))
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
      .slice(0, limit);
    events.push(...expired.map((row) => ({
      id: `expired:${row.id}`, tenantId: row.tenantId, domain: row.domain, kind: 'domain_expired' as const,
      actorUserId: null, detail: null, at,
    })));
    for (const row of expired) rows.splice(rows.indexOf(row), 1);
    return expired;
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
});

export const tenantDomainRepositoryStub = (
  overrides: Partial<TenantDomainRepository>,
): TenantDomainRepository => ({ ...createInMemoryTenantDomainRepository(), ...overrides });
