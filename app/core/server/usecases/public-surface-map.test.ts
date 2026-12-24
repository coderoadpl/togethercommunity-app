import { describe, expect, it } from 'vitest';

import type { StorefrontSetting } from '#core/domain/storefront-setting.js';
import type { SurfaceAssignment } from '#core/domain/surface-domain.js';
import type { Tenant, TenantDomain } from '#core/domain/tenant.js';

import type { SurfaceOriginDeps } from '../surface-origin.js';
import { tenantDomainFixture } from '../testing/tenant-domain-fakes.js';
import { getPublicSurfaceMap, type PublicStorefrontDeps } from './public-surface-map.js';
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

const storefrontDeps = (input: {
  builtinStorefront?: PublicStorefrontDeps['builtinStorefront'];
  setting?: StorefrontSetting;
  domains?: TenantDomain[];
} = {}): PublicStorefrontDeps => ({
  builtinStorefront: input.builtinStorefront ?? 'disabled',
  tenants: { findSettings: async () => input.setting === undefined ? null : { storefront: input.setting } },
  tenantDomains: { findAnyByDomain: async (host) => (input.domains ?? []).find((entry) => entry.domain === host) ?? null },
});

const surfaceMap = (resolved: ResolvedTenant, deps: SurfaceOriginDeps) => getPublicSurfaceMap(resolved, deps, storefrontDeps());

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
    expect(await surfaceMap(resolved, surfaceDeps())).toEqual({ surfaces, origins });
  });

  it('serves every surface on every host of a workspace without assignments', async () => {
    const deps = surfaceDeps({ domains: [domain(acme, 'example.net'), domain(acme, 'alias.example.net')], assignments: {} });
    const platform = 'https://acme.togethercommunity.app';

    expect(await surfaceMap({ tenant: acme, source: 'subdomain' }, deps)).toEqual({
      surfaces: ['studio', 'member', 'storefront', 'checkout'],
      origins: { studio: platform, member: platform, storefront: platform, checkout: platform },
    });
    expect((await surfaceMap(viaDomain(acme, 'alias.example.net'), deps)).surfaces)
      .toEqual(['studio', 'member', 'storefront', 'checkout']);
    expect(await surfaceMap({ tenant: acme, source: 'subdomain' }, surfaceDeps({ domains: [], assignments: {} })))
      .toEqual({
        surfaces: ['studio', 'member', 'storefront', 'checkout'],
        origins: { studio: platform, member: platform, storefront: platform, checkout: platform },
      });
  });

  it('answers each workspace with only its own domains', async () => {
    const deps = surfaceDeps({ assignments: { [acme.id]: acmeAssignments, [studio.id]: [{ role: 'main', domainId: 'studio.example.test' }] } });

    const acmeMap = await surfaceMap({ tenant: acme, source: 'subdomain' }, deps);
    const studioMap = await surfaceMap(viaDomain(studio, 'studio.example.test'), deps);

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

    const body = JSON.stringify(await surfaceMap({ tenant: acme, source: 'subdomain' }, deps));

    expect(body).not.toContain('pending.example.net');
    expect(body).not.toContain('domain-');
  });

  it('serves every surface on a host the surface state does not know yet, as the document guard does', async () => {
    const deps = surfaceDeps({ domains: acmeDomains.filter((entry) => entry.domain !== 'shop.example.net') });

    expect(await surfaceMap(viaDomain(acme, 'shop.example.net'), deps)).toEqual({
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
      expect(await surfaceMap(resolved, deps)).toEqual({ surfaces: [], origins });
    }
  });

  const studioOn = (host: string, reachable: boolean): SurfaceAssignment =>
    ({ role: 'studio', domainId: host, reachability: { reachable, checkedAt: '2026-12-24T00:00:00.000Z' } });

  it.each([
    { reachable: false, surfaces: ['studio', 'member'] },
    { reachable: true, surfaces: ['member'] },
  ])('answers a Member area host with the same origins whether or not the Studio override is reachable: $reachable', async ({ reachable, surfaces }) => {
    const deps = surfaceDeps({ assignments: { [acme.id]: [...acmeAssignments, studioOn('alias.example.net', reachable)] } });
    const origins = { ...accountOrigins, studio: 'https://alias.example.net' };

    expect(await surfaceMap({ tenant: acme, source: 'subdomain' }, deps)).toEqual({ surfaces, origins });
    expect(await surfaceMap(viaDomain(acme, 'example.net'), deps)).toEqual({ surfaces: ['member'], origins });
  });

  it.each<{ name: string; publicRoles: SurfaceAssignment[]; surfaces: string[] }>([
    { name: 'the shop', publicRoles: [], surfaces: ['studio', 'storefront', 'checkout'] },
    {
      name: 'no surface',
      publicRoles: [{ role: 'storefront', domainId: 'shop.example.net' }, { role: 'checkout', domainId: 'shop.example.net' }],
      surfaces: ['studio'],
    },
  ])('never names the unreachable Studio address on a platform subdomain that otherwise serves $name', async ({ publicRoles, surfaces }) => {
    const deps = surfaceDeps({ assignments: { [acme.id]: [
      studioOn('alias.example.net', false), { role: 'member', domainId: 'example.net' }, ...publicRoles,
    ] } });

    const map = await surfaceMap({ tenant: acme, source: 'subdomain' }, deps);

    expect(map.surfaces).toEqual(surfaces);
    expect(JSON.stringify(map)).not.toContain('alias.example.net');
  });

  it('serves every surface from the instance origin in single-tenant mode', async () => {
    const deps = { ...surfaceDeps({ domains: [], assignments: {}, singleTenantMode: true }), appBaseUrl: 'https://courses.example.test' };
    const origin = 'https://courses.example.test';

    expect(await surfaceMap({ tenant: acme, source: 'single-tenant' }, deps)).toEqual({
      surfaces: ['studio', 'member', 'storefront', 'checkout'],
      origins: { studio: origin, member: origin, storefront: origin, checkout: origin },
    });
  });
});

describe('the storefront of the public surface map', () => {
  const external: StorefrontSetting = { mode: 'external', externalOrigin: 'https://store.example.org' };
  const mapWith = (input: Parameters<typeof storefrontDeps>[0]) =>
    getPublicSurfaceMap({ tenant: acme, source: 'subdomain' }, surfaceDeps(), storefrontDeps(input));

  it.each<{ name: string; setting?: StorefrontSetting; storefront: StorefrontSetting }>([
    { name: 'a workspace that never chose a mode', storefront: { mode: 'builtin', externalOrigin: null } },
    { name: 'the built-in storefront', setting: { mode: 'builtin', externalOrigin: null }, storefront: { mode: 'builtin', externalOrigin: null } },
    { name: 'an external storefront with an address', setting: external, storefront: external },
    { name: 'an external storefront without an address', setting: { mode: 'external', externalOrigin: null }, storefront: { mode: 'external', externalOrigin: null } },
  ])('adds only the mode and the external address for $name', async ({ setting, storefront }) => {
    const withoutStorefront = await mapWith({ builtinStorefront: 'disabled' });

    expect(await mapWith({ builtinStorefront: 'enabled', ...(setting === undefined ? {} : { setting }) }))
      .toEqual({ ...withoutStorefront, storefront });
  });

  it('names no storefront while the deployment keeps the built-in storefront switched off', async () => {
    expect(await mapWith({ builtinStorefront: 'disabled', setting: external })).not.toHaveProperty('storefront');
  });

  it('withholds an external address whose host another workspace has registered since', async () => {
    const domains = [domain(studio, 'store.example.org')];

    expect((await mapWith({ builtinStorefront: 'enabled', setting: external, domains })).storefront)
      .toEqual({ mode: 'external', externalOrigin: null });
  });

  it.each(['javascript:alert(1)', 'http://store.example.org'])('withholds the stored address %s', async (externalOrigin) => {
    expect((await mapWith({ builtinStorefront: 'enabled', setting: { mode: 'external', externalOrigin } })).storefront)
      .toEqual({ mode: 'external', externalOrigin: null });
  });
});
