import { describe, expect, it } from 'vitest';

import { surfaceKeySchema, type SurfaceAssignment, type SurfaceKey } from '#core/domain/surface-domain.js';

import { createServerSurfaceLinks, createSurfaceLinkResolver, marketingConfirmationBaseUrl, signInLinkOrigin, surfaceUrl, type RequestTenant } from './surface-links.js';
import { invalidateSurfaceOrigins } from './surface-origin.js';
import {
  FOUR_SURFACE_HOSTS,
  fourSurfaceOrigins,
  mainDomainSurfaceOrigins,
  SURFACE_SCENARIOS,
  surfaceOriginsFixture,
} from './testing/surface-origin-fakes.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from './testing/tenant-domain-fakes.js';

const tenant = { id: 'tenant-1', slug: 'acme' };
const routing = { appBaseUrl: 'https://start.example.org', baseDomain: 'example.org', singleTenantMode: false };
const platform = 'https://acme.example.org';
const tenants = { findById: async (id: string) => (id === tenant.id ? { id, slug: tenant.slug, name: 'Acme', status: 'active' as const, plan: 'hosted' as const, contentVersion: 1 } : null) };
const customRequest = (domain: string, verified = true): RequestTenant => ({
  tenant, source: 'custom-domain', domain: { kind: 'custom', verified, domain },
});
const subdomainRequest: RequestTenant = { tenant, source: 'subdomain' };

describe('surface links', () => {
  it.each(SURFACE_SCENARIOS.flatMap((scenario) => surfaceKeySchema.options.map((surface) => ({ scenario, surface }))))(
    'builds a $surface link with $scenario.name',
    async ({ scenario, surface }) => {
      expect(await surfaceUrl(tenant, surface, '/path?x=1', scenario.origins(tenant.id, routing)))
        .toBe(`https://${scenario.host(surface, 'acme.example.org')}/path?x=1`);
    },
  );

  it('resolves surfaces and the main domain for a workspace id', async () => {
    const link = createSurfaceLinkResolver(tenants, fourSurfaceOrigins(tenant.id, routing));
    for (const surface of surfaceKeySchema.options) expect(await link(tenant.id, surface)).toBe(`https://${FOUR_SURFACE_HOSTS[surface]}`);
    expect(await link(tenant.id, 'main')).toBe('https://example.net');
    expect(await createSurfaceLinkResolver(tenants, surfaceOriginsFixture(routing))(tenant.id, 'main')).toBe(platform);
    expect(await createSurfaceLinkResolver(tenants, mainDomainSurfaceOrigins(tenant.id, 'courses.example.org', routing))(tenant.id, 'main'))
      .toBe('https://courses.example.org');
    expect(await createSurfaceLinkResolver(tenants, surfaceOriginsFixture(routing))('missing', 'member')).toBe(routing.appBaseUrl);
  });

  it('serves the cached origin until the same dependency object is invalidated or the cache expires', async () => {
    let now = '2026-12-01T10:00:00.000Z';
    const row = tenantDomainFixture({ id: 'pay', tenantId: tenant.id, domain: 'pay.example.net', verified: true });
    const assignments = new Map<string, SurfaceAssignment[]>([[tenant.id, []]]);
    const deps = {
      ...surfaceOriginsFixture(routing, createInMemoryTenantDomainRepository([row]), assignments),
      clock: { nowIso: () => now },
    };
    const link = createSurfaceLinkResolver(tenants, deps);
    expect(await link(tenant.id, 'checkout')).toBe(platform);
    assignments.set(tenant.id, [{ role: 'checkout', domainId: 'pay' }]);
    expect(await link(tenant.id, 'checkout')).toBe(platform);
    invalidateSurfaceOrigins(tenant.id, deps);
    expect(await link(tenant.id, 'checkout')).toBe('https://pay.example.net');
    assignments.set(tenant.id, []);
    now = '2026-12-01T10:00:59.000Z';
    expect(await link(tenant.id, 'checkout')).toBe('https://pay.example.net');
    now = '2026-12-01T10:01:01.000Z';
    expect(await link(tenant.id, 'checkout')).toBe(platform);
  });
});

describe('server-built surface links', () => {
  it.each(SURFACE_SCENARIOS)('builds unsubscribe, marketing dashboard, notification and Furgonetka origins with $name', async (scenario) => {
    const links = createServerSurfaceLinks(tenants, scenario.origins(tenant.id, routing));
    const host = (surface: SurfaceKey) => scenario.host(surface, 'acme.example.org');
    expect(await links.unsubscribeBaseUrl(tenant.id)).toBe(`https://${host('member')}/u`);
    expect(await links.marketingDashboardUrl(tenant.id)).toBe(`https://${host('studio')}/panel/marketing`);
    expect(await links.memberUrl(tenant.id, tenant.slug, '/community/space-1/posts/post-1')).toBe(`https://${host('member')}/community/space-1/posts/post-1`);
    expect(await links.origin(tenant.id, 'studio')).toBe(`https://${host('studio')}`);
    expect(await links.origin(tenant.id, 'checkout')).toBe(`https://${host('checkout')}`);
  });
});

describe('marketing confirmation links', () => {
  it.each(SURFACE_SCENARIOS)('confirms on the member surface with $name', async (scenario) => {
    const deps = scenario.origins(tenant.id, routing);
    expect(await marketingConfirmationBaseUrl(tenant, deps)).toBe(`https://${scenario.host('member', 'acme.example.org')}/marketing/confirm`);
  });
});

describe('sign-in link origin', () => {
  it('keeps today\u2019s origins without assignments', async () => {
    const plain = surfaceOriginsFixture(routing);
    expect(await signInLinkOrigin(null, plain)).toBe(routing.appBaseUrl);
    expect(await signInLinkOrigin(subdomainRequest, plain)).toBe(platform);
    expect(await signInLinkOrigin({ tenant, source: 'tenant-header' }, plain)).toBe(platform);
    expect(await signInLinkOrigin(subdomainRequest, { ...plain, singleTenantMode: true })).toBe(routing.appBaseUrl);
    const oneDomain = mainDomainSurfaceOrigins(tenant.id, 'courses.example.org', routing);
    expect(await signInLinkOrigin(customRequest('courses.example.org'), oneDomain)).toBe('https://courses.example.org');
    expect(await signInLinkOrigin(customRequest('courses.example.org'), { ...oneDomain, appBaseUrl: 'https://start.example.org:8443' }))
      .toBe('https://courses.example.org:8443');
  });

  it('uses the requesting account host and otherwise the member surface', async () => {
    const four = fourSurfaceOrigins(tenant.id, routing);
    expect(await signInLinkOrigin(customRequest(FOUR_SURFACE_HOSTS.member), four)).toBe(`https://${FOUR_SURFACE_HOSTS.member}`);
    expect(await signInLinkOrigin(customRequest(FOUR_SURFACE_HOSTS.studio), four)).toBe(`https://${FOUR_SURFACE_HOSTS.studio}`);
    for (const request of [customRequest(FOUR_SURFACE_HOSTS.checkout), customRequest(FOUR_SURFACE_HOSTS.storefront), subdomainRequest, customRequest('example.net')]) {
      expect(await signInLinkOrigin(request, four)).toBe(`https://${FOUR_SURFACE_HOSTS.member}`);
    }
    expect(await signInLinkOrigin(customRequest('pending.example.net', false), four)).toBe(`https://${FOUR_SURFACE_HOSTS.member}`);
  });

  it.each([
    { result: 'a failure', stored: { reachability: { reachable: false, checkedAt: '2026-12-24T00:00:00.000Z' } }, expected: platform },
    { result: 'a success', stored: { reachability: { reachable: true, checkedAt: '2026-12-24T00:00:00.000Z' } }, expected: `https://${FOUR_SURFACE_HOSTS.member}` },
    { result: 'absent', stored: {}, expected: `https://${FOUR_SURFACE_HOSTS.member}` },
  ])('links a platform subdomain request to $expected when the Studio check result is $result', async ({ stored, expected }) => {
    const rows = (['studio', 'member'] as const).map((id) =>
      tenantDomainFixture({ id, tenantId: tenant.id, domain: FOUR_SURFACE_HOSTS[id], verified: true }));
    const assignments: SurfaceAssignment[] = [{ role: 'studio', domainId: 'studio', ...stored }, { role: 'member', domainId: 'member' }];
    const origins = surfaceOriginsFixture(routing, createInMemoryTenantDomainRepository(rows), new Map([[tenant.id, assignments]]));
    expect(await signInLinkOrigin(subdomainRequest, origins)).toBe(expected);
  });
});
