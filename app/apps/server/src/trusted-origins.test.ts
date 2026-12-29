import { describe, expect, it, vi } from 'vitest';

import type { SurfaceAssignment } from '#core/domain/surface-domain.js';
import type { Tenant } from '#core/domain/index.js';
import { invalidateSurfaceOrigins } from '#core/server/index.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';

import { createTrustedOrigins, type AccountHostDeps } from './trusted-origins.js';

const configuredOrigins = ['https://*.together.test', 'https://together.test'];
const withConfigured = (...origins: string[]) => [...configuredOrigins, ...origins].toSorted();
const acme: Tenant = { id: 'acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
const globex: Tenant = { ...acme, id: 'globex', slug: 'globex', name: 'Globex' };
const domains = [
  tenantDomainFixture({ id: 'main', tenantId: acme.id, domain: 'example.com', verified: true }),
  tenantDomainFixture({ id: 'studio', tenantId: acme.id, domain: 'studio.example.com', verified: true }),
  tenantDomainFixture({ id: 'shop', tenantId: acme.id, domain: 'shop.example.com', verified: true }),
  tenantDomainFixture({ id: 'pending', tenantId: acme.id, domain: 'pending.example.com' }),
  tenantDomainFixture({ id: 'globex', tenantId: globex.id, domain: 'example.net', verified: true }),
];
const split: SurfaceAssignment[] = [
  { role: 'main', domainId: 'main' },
  { role: 'studio', domainId: 'studio' },
  { role: 'member', domainId: 'studio' },
  { role: 'storefront', domainId: 'shop' },
  { role: 'checkout', domainId: 'shop' },
];

const fixture = (assignments: SurfaceAssignment[]) => {
  const tenantDomains = createInMemoryTenantDomainRepository(domains);
  const listAssignments = vi.fn(async (tenantId: string) => tenantId === acme.id ? assignments : []);
  const hosts: AccountHostDeps = {
    tenantDomains,
    tenants: {
      findById: async (id) => [acme, globex].find((tenant) => tenant.id === id) ?? null,
      findBySlug: async (slug) => [acme, globex].find((tenant) => tenant.slug === slug) ?? null,
      findSole: async () => null,
    },
    baseDomain: 'together.test',
    platformHost: 'start.together.test',
    singleTenantMode: false,
    surfaceOrigins: {
      appBaseUrl: 'https://together.test', baseDomain: 'together.test', singleTenantMode: false,
      tenantDomains, surfaceAssignments: { listByTenant: listAssignments },
    },
  };
  const trustedOrigins = createTrustedOrigins({
    configuredOrigins,
    customDomainOrigins: (names) => names.map((name) => `https://${name}`),
    hosts,
  });
  const forHost = async (host: string) =>
    (await trustedOrigins(new Request(`https://${host}/api/me/profile`, { headers: { host } }))).toSorted();
  return { hosts, listAssignments, trustedOrigins, forHost };
};

describe('sign-in trusted origins', () => {
  it('trusts every verified custom domain of the workspace when it has no surface assignments', async () => {
    const { forHost } = fixture([]);
    expect(await forHost('studio.example.com')).toEqual(withConfigured('https://example.com', 'https://studio.example.com', 'https://shop.example.com'));
  });

  it.each(['studio.example.com', 'example.com', 'shop.example.com', 'acme.together.test'])(
    'trusts only the account hosts of the workspace on any of its hosts: %s',
    async (host) => {
      const { forHost } = fixture(split);
      expect(await forHost(host)).toEqual(withConfigured('https://studio.example.com'));
    },
  );

  it.each(['start.together.test', 'together.test', 'unknown.example.org', 'pending.example.com'])(
    'trusts only the configured origins on a host that resolves to no workspace: %s',
    async (host) => {
      const { forHost } = fixture(split);
      expect(await forHost(host)).toEqual(withConfigured());
    },
  );

  it('never trusts the domains of another workspace', async () => {
    const { forHost } = fixture([]);
    expect(await forHost('example.net')).toEqual(withConfigured('https://example.net'));
    expect(await forHost('example.com')).not.toContain('https://example.net');
  });

  it('ignores the tenant header', async () => {
    const { trustedOrigins } = fixture([]);
    const request = new Request('https://together.test/api/me/profile', { headers: { host: 'together.test', 'x-tenant': 'acme' } });
    expect(await trustedOrigins(request)).toEqual(configuredOrigins);
  });

  it('returns only the configured origins without a request', async () => {
    const { trustedOrigins, listAssignments } = fixture(split);
    expect(await trustedOrigins()).toEqual(configuredOrigins);
    expect(listAssignments).not.toHaveBeenCalled();
  });

  it('rejects when the assignment lookup fails and retries on the next request', async () => {
    const { forHost, listAssignments } = fixture(split);
    listAssignments.mockRejectedValueOnce(new Error('assignment lookup failed'));
    await expect(forHost('studio.example.com')).rejects.toThrow('assignment lookup failed');
    expect(await forHost('studio.example.com')).toEqual(withConfigured('https://studio.example.com'));
  });

  it('shares the surface cache and its invalidation with the other host checks', async () => {
    const assignments = [...split];
    const { forHost, hosts, listAssignments } = fixture(assignments);
    expect(await forHost('studio.example.com')).toEqual(withConfigured('https://studio.example.com'));
    assignments.splice(0, assignments.length);
    expect(await forHost('studio.example.com')).toEqual(withConfigured('https://studio.example.com'));
    expect(listAssignments).toHaveBeenCalledTimes(1);
    invalidateSurfaceOrigins(acme.id, hosts.surfaceOrigins);
    expect(await forHost('studio.example.com')).toEqual(withConfigured('https://example.com', 'https://studio.example.com', 'https://shop.example.com'));
  });
});
