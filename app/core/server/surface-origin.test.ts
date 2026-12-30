import { describe, expect, it, vi } from 'vitest';

import {
  assignmentsAfterRemoval,
  assignmentsAfterVerification,
  surfaceKeySchema,
  type SurfaceAssignment,
} from '#core/domain/surface-domain.js';
import type { TenantDomain } from '#core/domain/tenant.js';

import {
  accountCustomHostsOf,
  accountHostsAmong,
  createSurfaceOriginResolver,
  invalidateSurfaceOrigins,
  resolveSurfaceOrigin,
  studioRecoveryOriginOf,
  surfacesServedBy,
  surfacesServedWithoutRecovery,
  surfaceStateKnowsHost,
} from './surface-origin.js';
import { tenantDomainFixture } from './testing/tenant-domain-fakes.js';

const tenant = { id: 'acme', slug: 'acme' };
const platform = 'acme.togethercommunity.app';
const allSurfaces = surfaceKeySchema.options;
const domain = (host: string, overrides: Partial<TenantDomain> = {}) => tenantDomainFixture({
  id: host, tenantId: tenant.id, domain: host, verified: true, ...overrides,
});
const assignment = (role: SurfaceAssignment['role'], domainId: string): SurfaceAssignment => ({ role, domainId });

const fixture = (assignments: SurfaceAssignment[] = [], domains: TenantDomain[] = []) => {
  const state = { assignments, domains, now: 0 };
  const deps = {
    appBaseUrl: 'https://togethercommunity.app', baseDomain: 'togethercommunity.app', singleTenantMode: false,
    tenantDomains: { listByTenant: vi.fn(async (tenantId: string) => state.domains.filter((entry) => entry.tenantId === tenantId)) },
    surfaceAssignments: { listByTenant: vi.fn(async (tenantId: string) => tenantId === tenant.id ? state.assignments : []) },
    clock: { nowIso: () => new Date(state.now).toISOString() },
  };
  return { state, deps, resolver: createSurfaceOriginResolver(deps) };
};

const deferred = <T>() => {
  let finish: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => { finish = resolve; });
  return { promise, resolve: (value: T) => finish?.(value) };
};

describe('surface origin inheritance', () => {
  it.each<{
    name: string;
    assignments: SurfaceAssignment[];
    expected: [string, string, string, string];
  }>([
    { name: 'no domains', assignments: [], expected: [platform, platform, platform, platform] },
    { name: 'main only', assignments: [assignment('main', 'example.net')], expected: ['example.net', 'example.net', 'example.net', 'example.net'] },
    { name: 'storefront override', assignments: [assignment('main', 'example.net'), assignment('storefront', 'shop.example.net')], expected: ['example.net', 'example.net', 'shop.example.net', 'example.net'] },
    { name: 'account and shared public overrides', assignments: [assignment('main', 'example.net'), assignment('studio', 'studio.example.net'), assignment('storefront', 'shop.example.net'), assignment('checkout', 'shop.example.net')], expected: ['studio.example.net', 'example.net', 'shop.example.net', 'shop.example.net'] },
    { name: 'checkout without main', assignments: [assignment('checkout', 'pay.example.net')], expected: [platform, platform, platform, 'pay.example.net'] },
  ])('matches section 4.2: $name', async ({ assignments, expected }) => {
    const { resolver } = fixture(assignments, [...new Set(assignments.map((entry) => entry.domainId))].map((host) => domain(host)));
    expect(await Promise.all(allSurfaces.map((surface) => resolver.resolveSurfaceOrigin(tenant, surface))))
      .toEqual(expected.map((host) => `https://${host}`));
  });

  it('resolves every surface to the platform subdomain without a main assignment while verified aliases keep serving every surface', async () => {
    const { deps } = fixture([], [
      domain('later.example.net', { verifiedAt: '2026-12-22T00:00:00.000Z' }),
      domain('legacy.example.net', { verifiedAt: null, createdAt: '2026-01-01T00:00:00.000Z' }),
      domain('pending.example.net', { verified: false }),
    ]);
    for (const surface of allSurfaces) expect(await resolveSurfaceOrigin(tenant, surface, deps)).toBe(`https://${platform}`);
    for (const host of ['legacy.example.net', 'later.example.net', platform]) {
      expect(await surfacesServedBy(tenant, host, deps)).toEqual(allSurfaces);
    }
    expect(await surfacesServedBy(tenant, 'pending.example.net', deps)).toEqual([]);
  });

  it.each<{
    name: string;
    before: SurfaceAssignment[];
    expected: [string, string, string, string];
  }>([
    { name: 'aliases remain', before: [assignment('main', 'main.example.net')], expected: ['pay.example.net', 'pay.example.net', 'pay.example.net', 'pay.example.net'] },
    { name: 'an alias and a checkout override remain', before: [assignment('main', 'main.example.net'), assignment('checkout', 'pay.example.net')], expected: ['alias.example.net', 'alias.example.net', 'alias.example.net', 'pay.example.net'] },
    { name: 'only override hosts remain', before: [assignment('main', 'main.example.net'), assignment('checkout', 'pay.example.net'), assignment('studio', 'alias.example.net')], expected: ['alias.example.net', platform, platform, 'pay.example.net'] },
  ])('applies the main-removal policy when $name', async ({ before, expected }) => {
    const domains = [
      domain('main.example.net', { verifiedAt: '2026-01-01T00:00:00.000Z' }),
      domain('pay.example.net', { verifiedAt: '2026-02-01T00:00:00.000Z' }),
      domain('alias.example.net', { verifiedAt: '2026-03-01T00:00:00.000Z' }),
    ];
    const { state, deps, resolver } = fixture(before, domains);
    expect(await resolver.resolveSurfaceOrigin(tenant, 'member')).toBe('https://main.example.net');
    state.assignments = assignmentsAfterRemoval(tenant.id, before, domains, 'main.example.net');
    state.domains = domains.filter((entry) => entry.id !== 'main.example.net');
    invalidateSurfaceOrigins(tenant.id, deps);
    expect(await Promise.all(allSurfaces.map((surface) => resolver.resolveSurfaceOrigin(tenant, surface))))
      .toEqual(expected.map((host) => `https://${host}`));
    expect(state.assignments.filter((entry) => entry.role !== 'main'))
      .toEqual(before.filter((entry) => entry.role !== 'main'));
  });

  it('moves every surface from the platform subdomain to the first verified custom domain', async () => {
    const pending = domain('example.net', { verified: false });
    const { state, deps, resolver } = fixture([], [pending]);
    expect(await resolver.resolveSurfaceOrigin(tenant, 'storefront')).toBe(`https://${platform}`);
    state.domains = [{ ...pending, verified: true, verifiedAt: '2026-12-23T00:00:00.000Z' }];
    state.assignments = assignmentsAfterVerification(tenant.id, [], state.domains, 'example.net');
    invalidateSurfaceOrigins(tenant.id, deps);
    for (const surface of allSurfaces) expect(await resolver.resolveSurfaceOrigin(tenant, surface)).toBe('https://example.net');
  });

  it('ignores missing, unverified, foreign and subdomain assignment targets', async () => {
    const { resolver } = fixture([
      assignment('main', 'main.example.net'), assignment('studio', 'missing.example.net'),
      assignment('member', 'pending.example.net'), assignment('storefront', 'foreign.example.net'),
      assignment('checkout', 'subdomain.example.net'),
    ], [
      domain('main.example.net'), domain('pending.example.net', { verified: false }),
      domain('foreign.example.net', { tenantId: 'other' }), domain('subdomain.example.net', { kind: 'subdomain' }),
    ]);
    for (const surface of allSurfaces) expect(await resolver.resolveSurfaceOrigin(tenant, surface)).toBe('https://main.example.net');
    expect(await resolver.surfacesServedBy(tenant, 'main.example.net')).toEqual(allSurfaces);
    expect(await resolver.surfacesServedBy(tenant, 'foreign.example.net')).toEqual([]);
  });

  it('falls back to the platform rather than a different canonical domain when an assigned main is no longer verified', async () => {
    const { resolver } = fixture([assignment('main', 'pending.example.net')], [
      domain('pending.example.net', { verified: false }), domain('alias.example.net'),
    ]);
    expect(await resolver.resolveSurfaceOrigin(tenant, 'studio')).toBe(`https://${platform}`);
    expect(await resolver.surfacesServedBy(tenant, 'alias.example.net')).toEqual(allSurfaces);
  });

  it.each([
    { appBaseUrl: 'http://localhost:49123/app', expected: 'http://localhost:49123', custom: 'https://main.example.net' },
    { appBaseUrl: 'https://app.example.org:49123/app', expected: 'https://app.example.org:49123', custom: 'https://main.example.net:49123' },
    { appBaseUrl: 'http://[::1]:49123', expected: 'http://[::1]:49123', custom: 'https://main.example.net' },
  ])('uses the configured single-tenant origin: $appBaseUrl', async ({ appBaseUrl, expected, custom }) => {
    const { deps, state } = fixture();
    deps.singleTenantMode = true;
    deps.appBaseUrl = appBaseUrl;
    const resolver = createSurfaceOriginResolver(deps);
    for (const surface of allSurfaces) expect(await resolver.resolveSurfaceOrigin(tenant, surface)).toBe(expected);
    expect(await resolver.surfacesServedBy(tenant, new URL(appBaseUrl).host)).toEqual(allSurfaces);
    expect(await resolver.surfacesServedBy(tenant, platform)).toEqual([]);
    state.domains = [domain('main.example.net'), domain('pay.example.net')];
    state.assignments = [assignment('main', 'main.example.net'), assignment('checkout', 'pay.example.net')];
    resolver.invalidate(tenant.id);
    expect(await resolver.resolveSurfaceOrigin(tenant, 'member')).toBe(custom);
    expect(await resolver.resolveSurfaceOrigin(tenant, 'checkout')).toBe(custom.replace('main.', 'pay.'));
    expect(await resolver.surfacesServedBy(tenant, new URL(appBaseUrl).host)).toEqual(['studio', 'member', 'storefront']);
  });
});

describe('host surface sets', () => {
  const assignments = [
    assignment('main', 'example.net'), assignment('studio', 'studio.example.net'),
    assignment('storefront', 'shop.example.net'), assignment('checkout', 'shop.example.net'),
  ];
  const domains = ['example.net', 'studio.example.net', 'shop.example.net', 'alias.example.net'].map((host) => domain(host));

  it.each([
    { host: 'example.net', expected: ['member'] },
    { host: 'studio.example.net', expected: ['studio'] },
    { host: 'shop.example.net', expected: ['storefront', 'checkout'] },
    { host: 'alias.example.net', expected: ['member'] },
    { host: platform, expected: ['member'] },
    { host: 'SHOP.EXAMPLE.NET.:49123', expected: ['storefront', 'checkout'] },
    { host: 'unknown.example.net', expected: [] },
    { host: 'pending.example.net', expected: [] },
    { host: 'studio.togethercommunity.app', expected: [] },
    { host: 'shop.example.net/path', expected: [] },
    { host: 'owner@shop.example.net', expected: [] },
    { host: 'shop.example.net?ignored=true', expected: [] },
    { host: 'not a host', expected: [] },
  ])('$host serves only $expected', async ({ host, expected }) => {
    const { resolver } = fixture(assignments, [...domains, domain('pending.example.net', { verified: false })]);
    expect(await resolver.surfacesServedBy(tenant, host)).toEqual(expected);
  });

  it('keeps inheritance on a main domain that is also an explicit override', async () => {
    const { resolver } = fixture([assignment('main', 'example.net'), assignment('checkout', 'example.net')], [domain('example.net'), domain('alias.example.net')]);
    expect(await resolver.surfacesServedBy(tenant, 'example.net')).toEqual(allSurfaces);
    expect(await resolver.surfacesServedBy(tenant, 'alias.example.net')).toEqual(['studio', 'member', 'storefront']);
    expect(await resolver.surfacesServedBy(tenant, platform)).toEqual(['studio', 'member', 'storefront']);
  });

  it('lets an account override host serve both account surfaces without inheriting public surfaces', async () => {
    const { resolver } = fixture([assignment('studio', 'account.example.net'), assignment('member', 'account.example.net')], [domain('account.example.net')]);
    expect(await resolver.surfacesServedBy(tenant, 'account.example.net')).toEqual(['studio', 'member']);
    expect(await resolver.surfacesServedBy(tenant, platform)).toEqual(['storefront', 'checkout']);
  });

  it('tells a known host that serves no surface apart from a host the state does not know', async () => {
    const overridden = [
      assignment('main', 'example.net'), assignment('studio', 'studio.example.net'), assignment('member', 'member.example.net'),
      assignment('storefront', 'shop.example.net'), assignment('checkout', 'pay.example.net'),
    ];
    const { deps } = fixture(overridden, [...['example.net', 'alias.example.net', 'studio.example.net', 'member.example.net', 'shop.example.net', 'pay.example.net']
      .map((host) => domain(host)), domain('pending.example.net', { verified: false })]);
    for (const host of ['example.net', 'alias.example.net', platform]) {
      expect(await surfacesServedBy(tenant, host, deps), host).toEqual([]);
      expect(await surfaceStateKnowsHost(tenant, host, deps), host).toBe(true);
    }
    for (const host of ['unknown.example.net', 'pending.example.net', 'studio.togethercommunity.app', 'not a host']) {
      expect(await surfaceStateKnowsHost(tenant, host, deps), host).toBe(false);
    }
  });
});

describe('Studio recovery on the platform subdomain', () => {
  const studioOn = (host: string, reachable?: boolean): SurfaceAssignment => ({
    ...assignment('studio', host),
    ...(reachable === undefined ? {} : { reachability: { reachable, checkedAt: '2026-12-24T00:00:00.000Z' } }),
  });
  const hosts = [domain('example.net'), domain('studio.example.net'), domain('alias.example.net')];

  it('serves Studio there while the latest check of the override failed', async () => {
    const { deps } = fixture([assignment('main', 'example.net'), studioOn('studio.example.net', false)], hosts);
    expect(await surfacesServedBy(tenant, platform, deps)).toEqual(allSurfaces);
    expect(await surfacesServedWithoutRecovery(tenant, platform, deps)).toEqual(['member', 'storefront', 'checkout']);
    expect(await studioRecoveryOriginOf(tenant, platform, deps)).toBe(`https://${platform}`);
  });

  it('keeps every other host and the assigned Studio origin as they were', async () => {
    const { deps } = fixture([assignment('main', 'example.net'), studioOn('studio.example.net', false)], hosts);
    for (const host of ['example.net', 'alias.example.net']) {
      expect(await surfacesServedBy(tenant, host, deps)).toEqual(['member', 'storefront', 'checkout']);
      expect(await studioRecoveryOriginOf(tenant, host, deps)).toBeNull();
    }
    expect(await surfacesServedBy(tenant, 'studio.example.net', deps)).toEqual(['studio']);
    expect(await resolveSurfaceOrigin(tenant, 'studio', deps)).toBe('https://studio.example.net');
  });

  it.each([
    { name: 'was never checked', assigned: studioOn('studio.example.net') },
    { name: 'passed its latest check', assigned: studioOn('studio.example.net', true) },
    { name: 'points at a domain that is no longer verified', assigned: studioOn('pending.example.net', false) },
  ])('does not start when the override $name', async ({ assigned }) => {
    const { deps } = fixture([assignment('main', 'example.net'), assigned], [...hosts, domain('pending.example.net', { verified: false })]);
    expect(await studioRecoveryOriginOf(tenant, platform, deps)).toBeNull();
    expect(await surfacesServedBy(tenant, platform, deps))
      .toEqual(assigned.domainId === 'pending.example.net' ? allSurfaces : ['member', 'storefront', 'checkout']);
  });

  it('follows the latest result after an invalidation and after 60 seconds without one', async () => {
    const { state, deps } = fixture([studioOn('studio.example.net', true)], hosts);
    expect(await surfacesServedBy(tenant, platform, deps)).not.toContain('studio');
    state.assignments = [studioOn('studio.example.net', false)];
    invalidateSurfaceOrigins(tenant.id, deps);
    expect(await surfacesServedBy(tenant, platform, deps)).toContain('studio');
    state.assignments = [studioOn('studio.example.net', true)];
    state.now = 59_999;
    expect(await surfacesServedBy(tenant, platform, deps)).toContain('studio');
    state.now = 60_000;
    expect(await surfacesServedBy(tenant, platform, deps)).not.toContain('studio');
  });
});

describe('account custom hosts', () => {
  it.each<{ name: string; assignments: SurfaceAssignment[]; expected: string[] }>([
    { name: 'no assignments', assignments: [], expected: ['example.net', 'studio.example.net', 'shop.example.net', 'alias.example.net'] },
    {
      name: 'sibling account and public overrides',
      assignments: [assignment('main', 'example.net'), assignment('studio', 'studio.example.net'), assignment('storefront', 'shop.example.net'), assignment('checkout', 'shop.example.net')],
      expected: ['example.net', 'studio.example.net', 'alias.example.net'],
    },
    {
      name: 'both account surfaces overridden',
      assignments: [assignment('main', 'example.net'), assignment('studio', 'studio.example.net'), assignment('member', 'studio.example.net')],
      expected: ['studio.example.net'],
    },
  ])('lists the verified custom hosts that serve Studio or the Member area: $name', async ({ assignments, expected }) => {
    const domains = [
      ...['example.net', 'studio.example.net', 'shop.example.net', 'alias.example.net'].map((host) => domain(host)),
      domain('pending.example.net', { verified: false }),
      domain('foreign.example.net', { tenantId: 'other' }),
    ];
    const { deps } = fixture(assignments, domains);
    expect(await accountCustomHostsOf(tenant, deps)).toEqual(expected);
  });

  it('rejects when the assignment lookup fails instead of listing every verified host', async () => {
    const { deps } = fixture([], [domain('example.net')]);
    deps.surfaceAssignments.listByTenant.mockRejectedValueOnce(new Error('assignment lookup failed'));
    await expect(accountCustomHostsOf(tenant, deps)).rejects.toThrow('assignment lookup failed');
    expect(await accountCustomHostsOf(tenant, deps)).toEqual(['example.net']);
  });
});

describe('account hosts among freshly read domains', () => {
  it('applies the cached assignments to the domain rows it is given', async () => {
    const split = [assignment('main', 'example.net'), assignment('studio', 'studio.example.net'), assignment('member', 'studio.example.net')];
    const { state, deps } = fixture(split, [domain('example.net'), domain('studio.example.net')]);
    expect(await accountHostsAmong(tenant, state.domains, deps)).toEqual(['studio.example.net']);
    state.assignments = [];
    const added = [domain('example.net'), domain('studio.example.net'), domain('new.example.net'), domain('foreign.example.net', { tenantId: 'other' })];
    expect(await accountHostsAmong(tenant, added, deps)).toEqual(['studio.example.net']);
    const unverified = [domain('example.net'), domain('studio.example.net', { verified: false }), domain('new.example.net')];
    expect(await accountHostsAmong(tenant, unverified, deps)).toEqual(['example.net', 'new.example.net']);
    expect(deps.tenantDomains.listByTenant).toHaveBeenCalledOnce();
    expect(deps.surfaceAssignments.listByTenant).toHaveBeenCalledOnce();
  });

  it('rejects when the assignment lookup fails', async () => {
    const { deps } = fixture([], [domain('example.net')]);
    deps.surfaceAssignments.listByTenant.mockRejectedValueOnce(new Error('assignment lookup failed'));
    await expect(accountHostsAmong(tenant, [domain('example.net')], deps)).rejects.toThrow('assignment lookup failed');
  });
});

describe('workspace surface cache', () => {
  it('shares in-flight and completed reads between both functions and every surface', async () => {
    const { deps, resolver } = fixture([assignment('main', 'example.net')], [domain('example.net')]);
    await Promise.all([
      ...allSurfaces.map((surface) => resolver.resolveSurfaceOrigin(tenant, surface)),
      resolver.surfacesServedBy(tenant, 'example.net'),
    ]);
    expect(deps.tenantDomains.listByTenant).toHaveBeenCalledTimes(1);
    expect(deps.surfaceAssignments.listByTenant).toHaveBeenCalledTimes(1);
  });

  it('keys by workspace id even when slugs match and never admits another workspace host', async () => {
    const { deps } = fixture([], [domain('one.example.net'), domain('two.example.net', { tenantId: 'other' })]);
    deps.surfaceAssignments.listByTenant.mockImplementation(async (tenantId: string) => [
      assignment('main', tenantId === tenant.id ? 'one.example.net' : 'two.example.net'),
    ]);
    const other = { id: 'other', slug: tenant.slug };
    const resolver = createSurfaceOriginResolver(deps);
    expect(await resolver.resolveSurfaceOrigin(tenant, 'studio')).toBe('https://one.example.net');
    expect(await resolver.resolveSurfaceOrigin(other, 'studio')).toBe('https://two.example.net');
    expect(await resolver.surfacesServedBy(tenant, 'two.example.net')).toEqual([]);
    expect(await resolver.surfacesServedBy(other, 'one.example.net')).toEqual([]);
    expect(deps.tenantDomains.listByTenant.mock.calls).toEqual([[tenant.id], [other.id]]);
  });

  it('isolates explicit assignments between workspaces sharing a slug', async () => {
    const { deps, resolver } = fixture([], [domain('one.example.net'), domain('two.example.net', { tenantId: 'other' })]);
    deps.surfaceAssignments.listByTenant.mockImplementation(async (tenantId: string) => [
      assignment('checkout', tenantId === tenant.id ? 'one.example.net' : 'two.example.net'),
    ]);
    const other = { id: 'other', slug: tenant.slug };
    expect(await resolver.resolveSurfaceOrigin(tenant, 'checkout')).toBe('https://one.example.net');
    expect(await resolver.resolveSurfaceOrigin(other, 'checkout')).toBe('https://two.example.net');
    expect(await resolver.surfacesServedBy(tenant, 'one.example.net')).toEqual(['checkout']);
    expect(await resolver.surfacesServedBy(other, 'two.example.net')).toEqual(['checkout']);
    expect(deps.surfaceAssignments.listByTenant.mock.calls).toEqual([[tenant.id], [other.id]]);
  });

  it('keeps caches separate for different resolver dependencies', async () => {
    const first = fixture([assignment('main', 'first.example.net')], [domain('first.example.net')]);
    const second = fixture([assignment('main', 'second.example.net')], [domain('second.example.net')]);
    expect(await first.resolver.resolveSurfaceOrigin(tenant, 'studio')).toBe('https://first.example.net');
    expect(await second.resolver.resolveSurfaceOrigin(tenant, 'studio')).toBe('https://second.example.net');
  });

  it('observes assignment changes at the exact 60-second boundary in origins and host sets', async () => {
    const { deps, state, resolver } = fixture([assignment('main', 'example.net')], [domain('example.net'), domain('pay.example.net')]);
    expect(await resolver.resolveSurfaceOrigin(tenant, 'checkout')).toBe('https://example.net');
    state.assignments = [...state.assignments, assignment('checkout', 'pay.example.net')];
    state.now = 59_999;
    expect(await resolver.resolveSurfaceOrigin(tenant, 'checkout')).toBe('https://example.net');
    expect(await resolver.surfacesServedBy(tenant, 'example.net')).toEqual(allSurfaces);
    state.now = 60_000;
    expect(await resolver.resolveSurfaceOrigin(tenant, 'checkout')).toBe('https://pay.example.net');
    expect(await resolver.surfacesServedBy(tenant, 'example.net')).toEqual(['studio', 'member', 'storefront']);
    expect(await resolver.surfacesServedBy(tenant, 'pay.example.net')).toEqual(['checkout']);
    expect(deps.surfaceAssignments.listByTenant).toHaveBeenCalledTimes(2);
  });

  it('bounds previously empty assignments and domain removal by the same TTL', async () => {
    const { state, resolver } = fixture([], [domain('example.net')]);
    expect(await resolver.resolveSurfaceOrigin(tenant, 'checkout')).toBe(`https://${platform}`);
    expect(await resolver.surfacesServedBy(tenant, 'example.net')).toEqual(allSurfaces);
    state.assignments = [assignment('checkout', 'example.net')];
    state.now = 60_000;
    expect(await resolver.surfacesServedBy(tenant, 'example.net')).toEqual(['checkout']);
    state.domains = [];
    state.now = 119_999;
    expect(await resolver.resolveSurfaceOrigin(tenant, 'checkout')).toBe('https://example.net');
    state.now = 120_000;
    expect(await resolver.resolveSurfaceOrigin(tenant, 'checkout')).toBe(`https://${platform}`);
    expect(await resolver.surfacesServedBy(tenant, 'example.net')).toEqual([]);
  });

  it('invalidates only the selected workspace immediately', async () => {
    const { state, deps, resolver } = fixture([], [domain('example.net'), domain('other.example.net', { tenantId: 'other' })]);
    deps.surfaceAssignments.listByTenant.mockImplementation(async (tenantId: string) => [
      assignment('main', tenantId === tenant.id ? 'example.net' : 'other.example.net'),
    ]);
    await resolver.resolveSurfaceOrigin(tenant, 'studio');
    await resolver.resolveSurfaceOrigin({ id: 'other', slug: 'other' }, 'studio');
    state.domains = [];
    invalidateSurfaceOrigins(tenant.id, deps);
    expect(await resolver.resolveSurfaceOrigin(tenant, 'studio')).toBe(`https://${platform}`);
    expect(await resolver.resolveSurfaceOrigin({ id: 'other', slug: 'other' }, 'studio')).toBe('https://other.example.net');
  });

  it('does not cache failed reads', async () => {
    const { deps, resolver } = fixture();
    deps.surfaceAssignments.listByTenant.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(resolver.resolveSurfaceOrigin(tenant, 'studio')).rejects.toThrow('database unavailable');
    expect(await resolver.resolveSurfaceOrigin(tenant, 'studio')).toBe(`https://${platform}`);
    expect(deps.surfaceAssignments.listByTenant).toHaveBeenCalledTimes(2);
  });

  it('starts the TTL when reading begins and does not let an old in-flight read replace a fresh one', async () => {
    const { deps, state, resolver } = fixture([assignment('main', 'fresh.example.net')]);
    const old = deferred<TenantDomain[]>();
    deps.tenantDomains.listByTenant.mockReturnValueOnce(old.promise);
    const pending = resolver.resolveSurfaceOrigin(tenant, 'studio');
    state.now = 60_000;
    state.domains = [domain('fresh.example.net')];
    expect(await resolver.resolveSurfaceOrigin(tenant, 'studio')).toBe('https://fresh.example.net');
    old.resolve([domain('fresh.example.net', { verified: false })]);
    expect(await pending).toBe(`https://${platform}`);
    expect(await resolver.resolveSurfaceOrigin(tenant, 'studio')).toBe('https://fresh.example.net');
    expect(deps.tenantDomains.listByTenant).toHaveBeenCalledTimes(2);
  });

  it('bounds retained workspace entries', async () => {
    const { deps, resolver } = fixture();
    for (let index = 0; index <= 1_000; index += 1) {
      await resolver.resolveSurfaceOrigin({ id: `workspace-${String(index)}`, slug: null }, 'studio');
    }
    await resolver.resolveSurfaceOrigin({ id: 'workspace-0', slug: null }, 'studio');
    expect(deps.surfaceAssignments.listByTenant).toHaveBeenCalledTimes(1_002);
  });
});
