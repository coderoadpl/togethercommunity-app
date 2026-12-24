import { describe, expect, it } from 'vitest';

import type { SurfaceAssignment } from '#core/domain/surface-domain.js';
import type { Tenant, TenantDomain } from '#core/domain/tenant.js';

import type { SurfaceOriginDeps } from '../surface-origin.js';
import { tenantDomainFixture } from '../testing/tenant-domain-fakes.js';
import { getPublicSurfaceMap } from './public-surface-map.js';
import type { ResolvedTenant } from './resolve-tenant.js';

const acme: Tenant = { id: 't-acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
const studio: Tenant = { id: 't-studio', slug: 'studio', name: 'Studio', status: 'active', plan: 'hosted', contentVersion: 1 };

const domain = (tenant: Tenant, host: string, overrides: Partial<TenantDomain> = {}): TenantDomain =>
  tenantDomainFixture({ id: host, tenantId: tenant.id, domain: host, verified: true, ...overrides });

const acmeDomains = [
  domain(acme, 'example.net'),
  domain(acme, 'alias.example.net'),
  domain(acme, 'shop.example.net'),
  domain(acme, 'pending.example.net', { verified: false }),
];
const studioDomains = [domain(studio, 'studio.example.test')];
const acmeAssignments: SurfaceAssignment[] = [
  { role: 'main', domainId: 'example.net' },
  { role: 'storefront', domainId: 'shop.example.net' },
  { role: 'checkout', domainId: 'shop.example.net' },
];

const surfaceDeps = (input: {
  domains?: TenantDomain[];
  assignments?: Record<string, SurfaceAssignment[]>;
  singleTenantMode?: boolean;
} = {}): SurfaceOriginDeps => {
  const domains = input.domains ?? [...acmeDomains, ...studioDomains];
  const assignments = input.assignments ?? { [acme.id]: acmeAssignments };
  return {
    appBaseUrl: 'https://togethercommunity.app',
    baseDomain: 'togethercommunity.app',
    singleTenantMode: input.singleTenantMode ?? false,
    tenantDomains: { listByTenant: async (tenantId) => domains.filter((entry) => entry.tenantId === tenantId) },
    surfaceAssignments: { listByTenant: async (tenantId) => assignments[tenantId] ?? [] },
  };
};

const viaDomain = (tenant: Tenant, host: string, deps: { domains?: TenantDomain[] } = {}): ResolvedTenant => {
  const match = (deps.domains ?? [...acmeDomains, ...studioDomains]).find((entry) => entry.domain === host);
  if (match === undefined) throw new Error(`No fixture domain ${host}`);
  return { tenant, source: 'custom-domain', domain: match };
};

describe('getPublicSurfaceMap', () => {
  const accountOrigins = {
    studio: 'https://example.net',
    member: 'https://example.net',
    storefront: 'https://shop.example.net',
    checkout: 'https://shop.example.net',
  };

  it.each<{ name: string; resolved: ResolvedTenant; surfaces: string[]; origins: Record<string, string> }>([
    {
      name: 'override host',
      resolved: viaDomain(acme, 'shop.example.net'),
      surfaces: ['storefront', 'checkout'],
      origins: { member: accountOrigins.member, storefront: accountOrigins.storefront, checkout: accountOrigins.checkout },
    },
    { name: 'main host', resolved: viaDomain(acme, 'example.net'), surfaces: ['studio', 'member'], origins: accountOrigins },
    { name: 'alias', resolved: viaDomain(acme, 'alias.example.net'), surfaces: ['studio', 'member'], origins: accountOrigins },
    { name: 'platform subdomain', resolved: { tenant: acme, source: 'subdomain' }, surfaces: ['studio', 'member'], origins: accountOrigins },
    { name: 'tenant header', resolved: { tenant: acme, source: 'tenant-header' }, surfaces: ['studio', 'member'], origins: accountOrigins },
  ])('answers the $name with its surfaces and every resolved origin', async ({ resolved, surfaces, origins }) => {
    expect(await getPublicSurfaceMap(resolved, surfaceDeps())).toEqual({ surfaces, origins });
  });

  it('serves every surface on every host of a workspace without assignments', async () => {
    const deps = surfaceDeps({ domains: [domain(acme, 'example.net'), domain(acme, 'alias.example.net')], assignments: {} });
    const platform = 'https://acme.togethercommunity.app';

    expect(await getPublicSurfaceMap({ tenant: acme, source: 'subdomain' }, deps)).toEqual({
      surfaces: ['studio', 'member', 'storefront', 'checkout'],
      origins: { studio: platform, member: platform, storefront: platform, checkout: platform },
    });
    expect((await getPublicSurfaceMap(viaDomain(acme, 'alias.example.net'), deps)).surfaces)
      .toEqual(['studio', 'member', 'storefront', 'checkout']);
    expect(await getPublicSurfaceMap({ tenant: acme, source: 'subdomain' }, surfaceDeps({ domains: [], assignments: {} })))
      .toEqual({
        surfaces: ['studio', 'member', 'storefront', 'checkout'],
        origins: { studio: platform, member: platform, storefront: platform, checkout: platform },
      });
  });

  it('answers each workspace with only its own domains', async () => {
    const deps = surfaceDeps({ assignments: { [acme.id]: acmeAssignments, [studio.id]: [{ role: 'main', domainId: 'studio.example.test' }] } });

    const acmeMap = await getPublicSurfaceMap({ tenant: acme, source: 'subdomain' }, deps);
    const studioMap = await getPublicSurfaceMap(viaDomain(studio, 'studio.example.test'), deps);

    expect(studioMap).toEqual({
      surfaces: ['studio', 'member', 'storefront', 'checkout'],
      origins: {
        studio: 'https://studio.example.test',
        member: 'https://studio.example.test',
        storefront: 'https://studio.example.test',
        checkout: 'https://studio.example.test',
      },
    });
    expect(JSON.stringify(acmeMap)).not.toContain('studio.example.test');
    expect(JSON.stringify(studioMap)).not.toContain('example.net');
  });

  it('never names a pending domain or a domain id', async () => {
    const deps = surfaceDeps({
      domains: [domain(acme, 'example.net', { id: 'domain-main' }), domain(acme, 'pending.example.net', { id: 'domain-pending', verified: false })],
      assignments: { [acme.id]: [{ role: 'main', domainId: 'domain-main' }, { role: 'storefront', domainId: 'domain-pending' }] },
    });

    const body = JSON.stringify(await getPublicSurfaceMap({ tenant: acme, source: 'subdomain' }, deps));

    expect(body).not.toContain('pending.example.net');
    expect(body).not.toContain('domain-');
  });

  it('serves every surface on a host the surface state does not know yet, as the document guard does', async () => {
    const deps = surfaceDeps({ domains: acmeDomains.filter((entry) => entry.domain !== 'shop.example.net') });

    expect(await getPublicSurfaceMap(viaDomain(acme, 'shop.example.net'), deps)).toEqual({
      surfaces: ['studio', 'member', 'storefront', 'checkout'],
      origins: { studio: 'https://example.net', member: 'https://example.net', storefront: 'https://example.net', checkout: 'https://example.net' },
    });
  });

  it('answers a known host that serves no surface with an empty list and no Studio origin', async () => {
    const hosts = ['example.net', 'alias.example.net', 'studio.example.net', 'member.example.net', 'shop.example.net', 'pay.example.net'];
    const domains = hosts.map((host) => domain(acme, host));
    const deps = surfaceDeps({
      domains,
      assignments: {
        [acme.id]: [
          { role: 'main', domainId: 'example.net' },
          { role: 'studio', domainId: 'studio.example.net' },
          { role: 'member', domainId: 'member.example.net' },
          { role: 'storefront', domainId: 'shop.example.net' },
          { role: 'checkout', domainId: 'pay.example.net' },
        ],
      },
    });
    const origins = { member: 'https://member.example.net', storefront: 'https://shop.example.net', checkout: 'https://pay.example.net' };

    const resolutions: ResolvedTenant[] = [
      viaDomain(acme, 'example.net', { domains }),
      viaDomain(acme, 'alias.example.net', { domains }),
      { tenant: acme, source: 'subdomain' },
    ];
    for (const resolved of resolutions) {
      expect(await getPublicSurfaceMap(resolved, deps)).toEqual({ surfaces: [], origins });
    }
  });

  it.each([
    { reachable: false, surfaces: ['studio', 'member'], unreachable: { unreachableStudioOrigin: 'https://alias.example.net' } },
    { reachable: true, surfaces: ['member'], unreachable: {} },
  ])('names the Studio override to the platform subdomain only while it is unreachable: $reachable', async ({ reachable, surfaces, unreachable }) => {
    const deps = surfaceDeps({ assignments: { [acme.id]: [
      ...acmeAssignments,
      { role: 'studio', domainId: 'alias.example.net', reachability: { reachable, checkedAt: '2026-12-24T00:00:00.000Z' } },
    ] } });
    const origins = { ...accountOrigins, studio: 'https://alias.example.net' };

    expect(await getPublicSurfaceMap({ tenant: acme, source: 'subdomain' }, deps)).toEqual({ surfaces, origins, ...unreachable });
    expect(await getPublicSurfaceMap(viaDomain(acme, 'example.net'), deps)).toEqual({ surfaces: ['member'], origins });
    expect(await getPublicSurfaceMap(viaDomain(acme, 'shop.example.net'), deps)).not.toHaveProperty('unreachableStudioOrigin');
  });

  it('serves every surface from the instance origin in single-tenant mode', async () => {
    const deps = { ...surfaceDeps({ domains: [], assignments: {}, singleTenantMode: true }), appBaseUrl: 'https://courses.example.test' };
    const origin = 'https://courses.example.test';

    expect(await getPublicSurfaceMap({ tenant: acme, source: 'single-tenant' }, deps)).toEqual({
      surfaces: ['studio', 'member', 'storefront', 'checkout'],
      origins: { studio: origin, member: origin, storefront: origin, checkout: origin },
    });
  });
});
