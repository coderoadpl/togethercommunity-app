import { describe, expect, it, vi } from 'vitest';
import { createVercelDomainProvisioner } from '#adapters/domains/vercel.js';
import { err, integrationUnavailable, PENDING_CUSTOM_DOMAIN_TTL_MS, type Identity, type TenantDomain } from '#core/domain/index.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';
import { createInMemorySurfaceAssignmentRepository } from '#core/server/testing/surface-assignment-fakes.js';
import { addTenantDomain, checkTenantDomain, runTenantDomainChecks, type TenantDomainDeps } from '#core/server/usecases/tenant-domains.js';

const domain = 'courses.example.net';
const createdAt = '2026-09-01T00:00:00.000Z';
const now = new Date(Date.parse(createdAt) + PENDING_CUSTOM_DOMAIN_TTL_MS).toISOString();
const identity: Identity = {
  userId: 'owner', email: 'owner@example.net', name: 'Owner', emailVerified: true, image: null,
  tenantId: 'acme', tenantSlug: 'acme', tenantName: 'Workspace', tenantAccess: 'staff', staffRole: 'owner',
  memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null,
  memberLanguage: null, memberVideoAutoplay: false,
};
const unused = (): never => { throw new Error('Unexpected dependency call'); };

const setup = (rows: TenantDomain[] = [], projectDomain?: unknown) => {
  const requests: string[] = [];
  let attached = true;
  const provisioner = createVercelDomainProvisioner({ token: 'synthetic-provider-token', projectId: 'prj_example',
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      requests.push(`${method} ${url.pathname}`);
      if (method === 'DELETE') { attached = false; return Response.json({}); }
      if (method === 'POST') {
        if (attached) return Response.json({ error: { message: 'Domain already exists' } }, { status: 409 });
        attached = true;
        return Response.json({ verified: false, verification: [] });
      }
      if (url.pathname === `/v9/projects/prj_example/domains/${domain}`) {
        return Response.json(projectDomain ?? { name: domain, projectId: 'prj_example', verified: rows.length === 0, verification: [] });
      }
      if (url.pathname === `/v6/domains/${domain}/config`) return Response.json({ misconfigured: true });
      throw new Error(`Unexpected provider request: ${method} ${url.pathname}`);
    },
  });
  const tenantDomains = createInMemoryTenantDomainRepository(rows);
  const routing = { appBaseUrl: 'https://start.example.org', baseDomain: 'example.org', singleTenantMode: false };
  let nextId = 0;
  const deps: TenantDomainDeps = {
    tenantDomains, provisioner, domainEvents: { append: async () => undefined },
    routing, customDomainTarget: 'edge.example.org', clock: { nowIso: () => now },
    ids: { nextId: () => `new-${String(++nextId)}` },
    rateLimit: { claim: async () => true, purgeExpired: async () => 0 },
    surfaceOrigins: { ...routing, tenantDomains, surfaceAssignments: createInMemorySurfaceAssignmentRepository(rows) },
    realtimeBus: { publish: unused, subscribe: unused },
    tenantAccess: { listTenantsForStaff: unused, listStaffForTenant: unused, findStaffGrant: unused, findMember: unused },
    notifications: { insert: unused, insertMany: unused, listForRecipient: unused, markRead: unused,
      markAllRead: unused, unreadCount: unused, hasUnreadDmNotification: unused, markDmConversationRead: unused },
    secretResolver: { resolve: unused },
    storage: { putObject: unused, list: unused, getObject: unused, objectUrl: unused, probe: unused,
      copyObject: unused, digestObject: unused, probeCors: unused, presignPut: unused, presignGet: unused,
      delete: unused, head: unused, healthcheck: unused, test: unused },
  };
  return { deps, rows, requests, add: vi.spyOn(provisioner, 'add') };
};

describe('Vercel reuse at the domain use-case boundary', () => {
  it.each(['scheduled', 'owner'] as const)('permits a new attachment after standalone %s expiry', async (path) => {
    const { deps, rows, requests } = setup([tenantDomainFixture({ id: 'expired', tenantId: 'acme', domain, provider: 'vercel', createdAt })]);
    if (path === 'scheduled') expect(await runTenantDomainChecks(deps)).toMatchObject({ ok: true });
    else expect(await checkTenantDomain({ identity }, { domain }, deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(rows).toEqual([]);
    expect(requests).toContain(`DELETE /v9/projects/prj_example/domains/${domain}`);
    expect(await addTenantDomain({ identity }, { domain }, deps)).toMatchObject({ ok: true });
    expect(rows).toMatchObject([{ tenantId: 'acme', verified: false }]);
  });

  it('retains the reservation and its history when provider retirement is deferred', async () => {
    const { deps, rows } = setup([tenantDomainFixture({ id: 'expired', tenantId: 'acme', domain, provider: 'vercel', createdAt })]);
    vi.spyOn(deps.provisioner, 'remove').mockResolvedValue(err(integrationUnavailable('Retirement is unavailable')));
    expect(await runTenantDomainChecks(deps)).toMatchObject({ ok: true, value: { failed: 1 } });
    expect(rows).toMatchObject([{ id: 'expired', tenantId: 'acme', lastCheckedAt: now }]);
    expect(await deps.tenantDomains.listExpiredDomains('acme', 6)).toEqual([]);
  });

  it('retains a reservation after an incomplete final provider observation', async () => {
    const { deps, rows, requests } = setup([tenantDomainFixture({ id: 'expired', tenantId: 'acme', domain, provider: 'vercel', createdAt })], {});
    expect(await runTenantDomainChecks(deps)).toMatchObject({ ok: true, value: { failed: 1 } });
    expect(rows).toMatchObject([{ id: 'expired', lastCheckedAt: now }]);
    expect(requests.some((request) => request.startsWith('DELETE'))).toBe(false);
  });

  it('refuses a fresh add after a same-project conflict without a recorded reservation', async () => {
    const { deps, rows, requests } = setup();
    expect(await addTenantDomain({ identity }, { domain }, deps)).toMatchObject({ ok: false,
      error: { code: 'integration_unavailable', message: 'Vercel: Domain already exists' } });
    expect(rows).toEqual([]);
    expect(requests).toEqual(['POST /v10/projects/prj_example/domains']);
  });

  it('explicitly authorizes reuse while reclaiming an expired Vercel reservation', async () => {
    const { deps, rows, add } = setup([tenantDomainFixture({ id: 'expired', tenantId: 'studio', domain,
      provider: 'vercel', createdAt })]);
    expect(await addTenantDomain({ identity }, { domain }, deps)).toMatchObject({ ok: true });
    expect(add).toHaveBeenCalledWith(domain, expect.objectContaining({ reuseExpiredAttachment: true }));
    expect(rows).toMatchObject([{ tenantId: 'acme', provider: 'vercel', verified: false, ownershipVerifiedAt: null }]);
  });

  it('does not authorize Vercel reuse for an expired reservation recorded with another provider', async () => {
    const { deps, rows } = setup([tenantDomainFixture({ id: 'expired', tenantId: 'studio', domain,
      provider: 'manual', createdAt })]);
    expect(await addTenantDomain({ identity }, { domain }, deps)).toMatchObject({ ok: false,
      error: { code: 'integration_unavailable' } });
    expect(rows).toMatchObject([{ id: 'expired', tenantId: 'studio', provider: 'manual' }]);
  });
});
