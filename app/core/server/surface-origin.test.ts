import { describe, expect, it, vi } from 'vitest';

import { surfaceKeySchema, type SurfaceAssignment } from '#core/domain/surface-domain.js';
import type { TenantDomain } from '#core/domain/tenant.js';

import {
  createSurfaceOriginResolver,
  invalidateSurfaceOrigins,
  resolveSurfaceOrigin,
  surfacesServedBy,
} from './surface-origin.js';
import { resolveTenantOrigin } from './tenant-url.js';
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

  it('preserves the current canonical origin for every surface when no assignment exists', async () => {
    const { deps } = fixture([], [
      domain('later.example.net', { verifiedAt: '2026-12-22T00:00:00.000Z' }),
      domain('legacy.example.net', { verifiedAt: null, createdAt: '2026-01-01T00:00:00.000Z' }),
      domain('pending.example.net', { verified: false }),
    ]);
    const previous = await resolveTenantOrigin(tenant, deps);
    expect(previous).toBe('https://legacy.example.net');
    for (const surface of allSurfaces) expect(await resolveSurfaceOrigin(tenant, surface, deps)).toBe(previous);
    for (const host of ['legacy.example.net', 'later.example.net', platform]) {
      expect(await surfacesServedBy(tenant, host, deps)).toEqual(allSurfaces);
    }
  });

  it.each<{
    name: string;
    remainingAssignments: SurfaceAssignment[];
    expected: [string, string, string, string];
  }>([
    { name: 'no assignment remains', remainingAssignments: [], expected: ['alias.example.net', 'alias.example.net', 'alias.example.net', 'alias.example.net'] },
    { name: 'a checkout assignment remains', remainingAssignments: [assignment('checkout', 'pay.example.net')], expected: [platform, platform, platform, 'pay.example.net'] },
  ])('keeps the temporary post-removal fallback when $name', async ({ remainingAssignments, expected }) => {
    const { state, deps, resolver } = fixture([assignment('main', 'main.example.net'), ...remainingAssignments], [
      domain('main.example.net', { verifiedAt: '2026-01-01T00:00:00.000Z' }),
      domain('alias.example.net', { verifiedAt: '2026-02-01T00:00:00.000Z' }),
      domain('pay.example.net', { verifiedAt: '2026-03-01T00:00:00.000Z' }),
    ]);
    expect(await resolver.resolveSurfaceOrigin(tenant, 'studio')).toBe('https://main.example.net');
    state.domains = state.domains.filter((entry) => entry.id !== 'main.example.net');
    state.assignments = remainingAssignments;
    invalidateSurfaceOrigins(tenant.id, deps);
    expect(await Promise.all(allSurfaces.map((surface) => resolver.resolveSurfaceOrigin(tenant, surface))))
      .toEqual(expected.map((host) => `https://${host}`));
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
    const first = fixture([], [domain('first.example.net')]);
    const second = fixture([], [domain('second.example.net')]);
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
    expect(await resolver.resolveSurfaceOrigin(tenant, 'checkout')).toBe('https://example.net');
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
    const { deps, state, resolver } = fixture();
    const old = deferred<TenantDomain[]>();
    deps.tenantDomains.listByTenant.mockReturnValueOnce(old.promise);
    const pending = resolver.resolveSurfaceOrigin(tenant, 'studio');
    state.now = 60_000;
    state.domains = [domain('fresh.example.net')];
    expect(await resolver.resolveSurfaceOrigin(tenant, 'studio')).toBe('https://fresh.example.net');
    old.resolve([domain('old.example.net')]);
    expect(await pending).toBe('https://old.example.net');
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
