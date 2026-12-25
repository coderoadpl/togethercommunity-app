import { describe, expect, it, vi } from 'vitest';

import type { SurfaceAssignment } from '#core/domain/surface-domain.js';
import { tenantSettingsSchema, type Tenant, type TenantSettings } from '#core/domain/tenant.js';

import { surfaceOriginsFixture } from '../testing/surface-origin-fakes.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from '../testing/tenant-domain-fakes.js';
import { getPublicSurfaceMap } from './public-surface-map.js';
import type { ResolvedTenant } from './resolve-tenant.js';
import { answerSurfaceDocument, describeCrawlerHost, type SurfaceDocumentDeps } from './surface-document.js';

const tenant: Tenant = { id: 'acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
const routing = { appBaseUrl: 'https://example.com', baseDomain: 'example.com', singleTenantMode: false };
const hosts = { main: 'example.net', studio: 'studio.example.net', shop: 'shop.example.net', pay: 'pay.example.net' } as const;
const roles: Record<keyof typeof hosts, SurfaceAssignment['role']> = { main: 'main', studio: 'studio', shop: 'storefront', pay: 'checkout' };
const kinds = ['main', 'studio', 'shop', 'pay'] as const;
const domains = kinds.map((kind) => tenantDomainFixture({ id: kind, tenantId: tenant.id, domain: hosts[kind], verified: true }));
const settings: TenantSettings = tenantSettingsSchema.parse({ name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null });

const answerWith = async (
  findSettings: SurfaceDocumentDeps['tenants']['findSettings'],
  kind: keyof typeof hosts,
  path: string,
) => {
  const domain = tenantDomainFixture({ id: kind, tenantId: tenant.id, domain: hosts[kind], verified: true });
  return answerSurfaceDocument({ tenant, source: 'custom-domain', domain }, path, {
    builtinStorefront: 'enabled',
    tenants: { findSettings },
    surfaceOrigins: {
      ...routing,
      tenantDomains: { listByTenant: async () => domains },
      surfaceAssignments: { listByTenant: async () => kinds.map((id) => ({ role: roles[id], domainId: id })) },
      clock: { nowIso: () => '2026-12-23T00:00:00.000Z' },
    },
  });
};

describe('storefront settings read of a surface document', () => {
  it.each([
    ['main', '/', { kind: 'serve' }],
    ['studio', '/', { kind: 'redirect', status: 302, location: `https://${hosts.studio}/panel` }],
    ['pay', '/offer/x', { kind: 'serve' }],
    ['pay', '/offer/x?status=success', { kind: 'serve' }],
    ['pay', '/offer/x?status=cancelled', { kind: 'serve' }],
  ] as const)('answers %s %s without the settings the storefront mode cannot change', async (kind, path, expected) => {
    const findSettings = vi.fn(async () => { throw new Error('Settings lookup failed'); });

    expect(await answerWith(findSettings, kind, path)).toEqual(expected);
    expect(findSettings).not.toHaveBeenCalled();
  });

  it.each([
    ['shop', '/', { kind: 'storefront', document: 'catalogue', settings }],
    ['shop', '/shop', { kind: 'redirect', location: `https://${hosts.shop}/` }],
    ['shop', '/p/one', { kind: 'storefront', document: 'product', settings, storefront: { origin: `https://${hosts.shop}`, cataloguePath: '/' }, checkoutOrigin: `https://${hosts.pay}` }],
    ['shop', '/cart', { kind: 'storefront', document: 'cart', settings, storefront: { origin: `https://${hosts.shop}`, cataloguePath: '/' }, checkoutOrigin: `https://${hosts.pay}` }],
    ['shop', '/brand.css', { kind: 'storefront', document: 'stylesheet', settings }],
    ['shop', '/offer/x', { kind: 'storefront', document: 'offer_page', settings }],
    ['main', '/shop', { kind: 'redirect', location: `https://${hosts.shop}/shop` }],
    ['pay', '/', { kind: 'redirect', location: `https://${hosts.shop}/` }],
  ] as const)('reads the settings once for %s %s', async (kind, path, expected) => {
    const findSettings = vi.fn(async () => settings);

    expect(await answerWith(findSettings, kind, path)).toMatchObject(expected);
    expect(findSettings).toHaveBeenCalledExactlyOnceWith(tenant.id);
  });
});

describe('cart return to the host that stores the cart', () => {
  const alias = tenantDomainFixture({ id: 'alias', tenantId: tenant.id, domain: 'alias.example.net', verified: true });
  const pending = tenantDomainFixture({ id: 'pending', tenantId: tenant.id, domain: 'pending.example.net', verified: false });
  const [mainDomain, studioDomain, shopDomain] = domains;
  if (mainDomain === undefined || studioDomain === undefined || shopDomain === undefined) throw new Error('The fixture has no domains');
  const onMain: ResolvedTenant = { tenant, source: 'custom-domain', domain: mainDomain };
  const onAlias: ResolvedTenant = { tenant, source: 'custom-domain', domain: alias };
  const onPlatform: ResolvedTenant = { tenant, source: 'subdomain' };
  const visit = (resolved: ResolvedTenant, path: string, withShop = false) => answerSurfaceDocument(resolved, path, {
    builtinStorefront: 'enabled',
    tenants: { findSettings: async () => settings },
    surfaceOrigins: {
      appBaseUrl: 'https://platform.example', baseDomain: 'platform.example', singleTenantMode: false,
      tenantDomains: { listByTenant: async () => [mainDomain, studioDomain, shopDomain, alias, pending] },
      surfaceAssignments: { listByTenant: async () => [
        { role: 'main', domainId: 'main' }, { role: 'studio', domainId: 'studio' }, ...(withShop ? [{ role: 'storefront' as const, domainId: 'shop' }] : []),
      ] },
      clock: { nowIso: () => '2026-12-23T00:00:00.000Z' },
    },
  });

  it.each([
    ['the main domain', onMain, 'https://example.net'],
    ['an alias', onAlias, 'https://alias.example.net'],
    ['the platform subdomain', onPlatform, 'https://acme.platform.example'],
  ] as const)('names the origin of %s as the one that stores the cart', async (_, resolved, cartOrigin) => {
    expect(await visit(resolved, '/cart')).toMatchObject({ document: 'cart', storefront: { origin: 'https://example.net' }, cartOrigin });
  });

  it.each([
    ['alias.example.net', 'https://alias.example.net'],
    ['ALIAS.example.net', 'https://alias.example.net'],
    ['alias.example.net.', 'https://alias.example.net'],
    ['ALIAS.example.net.:8443', 'https://alias.example.net'],
    ['acme.platform.example', 'https://acme.platform.example'],
  ])('sends the buyer on to %s and keeps the rest of the query', async (host, origin) => {
    expect(await visit(onMain, `/cart?host=${host}`)).toEqual({ kind: 'redirect', status: 302, location: `${origin}/cart` });
    expect(await visit(onMain, `/cart?host=${host}&checkout_ref=ref-1&status=paid`))
      .toEqual({ kind: 'redirect', status: 302, location: `${origin}/cart?checkout_ref=ref-1&status=paid` });
  });

  it('forwards the rest of the query exactly as it arrived', async () => {
    expect(await visit(onMain, '/cart?x=1?y=2&host=alias.example.net&note=a%20b+c&status=paid'))
      .toEqual({ kind: 'redirect', status: 302, location: 'https://alias.example.net/cart?x=1?y=2&note=a%20b+c&status=paid' });
  });

  it.each([
    'alias.example.net..', 'ALIAS.example.net..:8443', 'acme.platform.example..',
    '', 'example.net', 'studio.example.net', 'pending.example.net', 'unknown.example.org', 'alias.example.net/x', 'alias.example.net@unknown.example.org',
    'https://alias.example.net', '//unknown.example.org', 'alias.example.net?x', 'other.platform.example',
  ])('stays on the requested host for the host parameter "%s"', async (host) => {
    expect(await visit(onMain, `/cart?${new URLSearchParams({ host, status: 'paid' }).toString()}`)).toMatchObject({ kind: 'storefront', document: 'cart' });
  });

  it('stays on the assigned Storefront host, the only one that serves a cart then', async () => {
    const onShop: ResolvedTenant = { tenant, source: 'custom-domain', domain: shopDomain };

    expect(await visit(onShop, '/cart?host=alias.example.net', true)).toMatchObject({ document: 'cart', cartOrigin: 'https://shop.example.net' });
    expect(await visit(onAlias, '/cart', true)).toEqual({ kind: 'redirect', status: 302, location: 'https://shop.example.net/cart' });
  });
});

describe('storefront documents by the source of the workspace', () => {
  const surfaceOrigins = surfaceOriginsFixture(routing, createInMemoryTenantDomainRepository([]), new Map());
  const paths = ['/shop', '/p/one', '/cart', '/brand.css', '/shop/images/logo'];
  const visit = async (resolved: ResolvedTenant, path: string, builtinStorefront: SurfaceDocumentDeps['builtinStorefront'] = 'enabled') =>
    answerSurfaceDocument(resolved, path, { builtinStorefront, tenants: { findSettings: async () => settings }, surfaceOrigins });

  it.each(['subdomain', 'single-tenant'] as const)('answers them for a workspace resolved from the %s', async (source) => {
    for (const path of paths) expect((await visit({ tenant, source }, path)).kind, path).toBe('storefront');
  });

  it('answers a workspace named only by the tenant header as a deployment without the storefront', async () => {
    const resolved: ResolvedTenant = { tenant, source: 'tenant-header' };
    for (const path of [...paths, '/', '/offer/x']) {
      const answer = await visit(resolved, path);

      expect(answer.kind, path).not.toBe('storefront');
      expect(answer, path).toEqual(await visit(resolved, path, 'disabled'));
    }
  });
});

const crawlerHost = async (
  kind: keyof typeof hosts | 'platform',
  input: { assigned?: readonly (keyof typeof hosts)[]; builtinStorefront?: SurfaceDocumentDeps['builtinStorefront']; storefront?: TenantSettings['storefront'] } = {},
) => {
  const domain = domains.find(({ id }) => id === kind);
  const findSettings = vi.fn(async () => ({ ...settings, storefront: input.storefront }));
  const host = await describeCrawlerHost(domain === undefined ? { tenant, source: 'subdomain' } : { tenant, source: 'custom-domain', domain }, {
    builtinStorefront: input.builtinStorefront ?? 'enabled',
    tenants: { findSettings },
    surfaceOrigins: surfaceOriginsFixture(routing, createInMemoryTenantDomainRepository(domains), new Map([[
      tenant.id, (input.assigned ?? kinds).map((id) => ({ role: roles[id], domainId: id })),
    ]])),
  });
  return { host, findSettings };
};

describe('Storefront address of a surface document', () => {
  it('names the Storefront origin and its catalogue path on every storefront document', async () => {
    const findSettings = async () => settings;
    for (const path of ['/', '/p/one', '/offer/x']) {
      expect(await answerWith(findSettings, 'shop', path)).toMatchObject({ storefront: { origin: `https://${hosts.shop}`, cataloguePath: '/' } });
    }
  });
});

describe('describeCrawlerHost', () => {
  const nothing = { studioOnly: false, storefront: null };
  const shop = { studioOnly: false, storefront: { origin: `https://${hosts.shop}`, cataloguePath: '/' } };

  it.each([
    ['studio', { studioOnly: true, storefront: null }],
    ['shop', shop],
    ['pay', nothing],
    ['main', nothing],
    ['platform', nothing],
  ] as const)('describes the %s host of a workspace with a domain per surface', async (kind, expected) => {
    expect((await crawlerHost(kind)).host).toEqual(expected);
  });

  it('gives a host shared with the Member area its catalogue at /shop', async () => {
    const shared = { studioOnly: false, storefront: { origin: `https://${hosts.main}`, cataloguePath: '/shop' } };

    expect((await crawlerHost('main', { assigned: ['main'] })).host).toEqual(shared);
    expect((await crawlerHost('platform', { assigned: ['main'] })).host).toEqual(shared);
  });

  it('names no storefront while the switch is off, and reads no settings for it', async () => {
    const { host, findSettings } = await crawlerHost('shop', { builtinStorefront: 'disabled' });

    expect(host).toEqual(nothing);
    expect(findSettings).not.toHaveBeenCalled();
    expect((await crawlerHost('studio', { builtinStorefront: 'disabled' })).host.studioOnly).toBe(true);
  });

  it.each([
    ['subdomain', { origin: 'https://acme.example.com', cataloguePath: '/shop' }],
    ['single-tenant', { origin: 'https://acme.example.com', cataloguePath: '/shop' }],
    ['tenant-header', null],
  ] as const)('names the storefront of a workspace resolved from the %s: %o', async (source, storefront) => {
    const findSettings = vi.fn(async () => settings);
    const surfaceOrigins = surfaceOriginsFixture(routing, createInMemoryTenantDomainRepository([]), new Map());

    expect(await describeCrawlerHost({ tenant, source }, { builtinStorefront: 'enabled', tenants: { findSettings }, surfaceOrigins }))
      .toEqual({ studioOnly: false, storefront });
    expect(findSettings).toHaveBeenCalledTimes(storefront === null ? 0 : 1);
  });

  it('names no storefront in external mode', async () => {
    expect((await crawlerHost('shop', { storefront: { mode: 'external', externalOrigin: 'https://example.org' } })).host).toEqual(nothing);
  });
});

const main = tenantDomainFixture({ id: 'd-main', tenantId: tenant.id, domain: 'example.net', verified: true });
const studio = tenantDomainFixture({ id: 'd-studio', tenantId: tenant.id, domain: 'studio.example.net', verified: true });
const member = tenantDomainFixture({ id: 'd-member', tenantId: tenant.id, domain: 'learn.example.net', verified: true });
const platform: ResolvedTenant = { tenant, source: 'subdomain' };
const withoutStorefront = { builtinStorefront: 'disabled', tenants: { findSettings: async () => settings } } as const;

const answer = (resolved: ResolvedTenant, path: string, reachable: boolean) => {
  const assignments: SurfaceAssignment[] = [
    { role: 'main', domainId: main.id },
    { role: 'studio', domainId: studio.id, reachability: { reachable, checkedAt: '2026-12-24T00:00:00.000Z' } },
  ];
  return answerSurfaceDocument(resolved, path, {
    ...withoutStorefront,
    surfaceOrigins: surfaceOriginsFixture(routing, createInMemoryTenantDomainRepository([main, studio]), new Map([[tenant.id, assignments]])),
  });
};

describe('Studio documents with a Studio override', () => {
  it('serves the panel on the platform subdomain while the override is unreachable', async () => {
    expect(await answer(platform, '/panel/settings', false)).toEqual({ kind: 'serve' });
  });

  it('redirects the panel to a healthy override', async () => {
    expect(await answer(platform, '/panel/settings', true))
      .toEqual({ kind: 'redirect', status: 302, location: 'https://studio.example.net/panel/settings' });
  });

  it('keeps redirecting the panel from the main domain to the assigned host', async () => {
    expect(await answer({ tenant, source: 'custom-domain', domain: main }, '/panel', false))
      .toEqual({ kind: 'redirect', status: 302, location: 'https://studio.example.net/panel' });
  });
});

describe('Studio and Member each on their own domain', () => {
  const visitPlatform = async (reachable: boolean) => {
    const assignments: SurfaceAssignment[] = [
      { role: 'studio', domainId: studio.id, reachability: { reachable, checkedAt: '2026-12-24T00:00:00.000Z' } },
      { role: 'member', domainId: member.id },
    ];
    const surfaceOrigins = surfaceOriginsFixture(routing, createInMemoryTenantDomainRepository([studio, member]), new Map([[tenant.id, assignments]]));
    return {
      panel: await answerSurfaceDocument(platform, '/panel', { ...withoutStorefront, surfaceOrigins }),
      map: await getPublicSurfaceMap(platform, surfaceOrigins, {
        builtinStorefront: 'disabled',
        tenants: { findSettings: async () => null },
        tenantDomains: { findAnyByDomain: async () => null },
      }),
    };
  };

  it('answers not found on the platform subdomain and leaves a healthy Studio address out of its map', async () => {
    const { panel, map } = await visitPlatform(true);
    expect(panel).toEqual({ kind: 'not_found' });
    expect(map.surfaces).toEqual(['storefront', 'checkout']);
    expect(JSON.stringify(map)).not.toContain(studio.domain);
  });

  it('serves Studio on the platform subdomain without naming the unreachable address in its map', async () => {
    const { panel, map } = await visitPlatform(false);
    expect(panel).toEqual({ kind: 'serve' });
    expect(map.surfaces).toEqual(['studio', 'storefront', 'checkout']);
    expect(JSON.stringify(map)).not.toContain(studio.domain);
  });
});
