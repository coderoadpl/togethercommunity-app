import { describe, expect, it } from 'vitest';

import { resolveCancelReturnUrl, resolveCheckoutReturnUrl, type Tenant, type TenantDomain, type TenantSettings } from '#core/domain/index.js';
import type { SurfaceAssignment } from '#core/domain/surface-domain.js';

import { acceptedCheckoutReturnOrigins, checkStorefrontExternalOrigin, workspaceReturnOrigins } from './checkout-return-origins.js';
import type { SurfaceOriginDeps } from './surface-origin.js';
import { tenantDomainFixture } from './testing/tenant-domain-fakes.js';

type ReturnSettings = Pick<TenantSettings, 'storefront' | 'checkoutReturnOrigins'>;

const tenant = (id: string): Tenant => ({ id, slug: id, name: id, status: 'active', plan: 'hosted', contentVersion: 1 });
const domain = (tenantId: string, host: string, verified = true): TenantDomain =>
  tenantDomainFixture({ id: host, tenantId, domain: host, verified, verifiedAt: verified ? '2026-12-01T00:00:00.000Z' : null });

const domains: TenantDomain[] = [
  domain('acme', 'shop.acme.example.com'),
  domain('acme', 'pay.acme.example.com'),
  domain('studio', 'shop.studio.example.org'),
  domain('studio', 'pending.studio.example.org', false),
];
const assignments: Record<string, SurfaceAssignment[]> = {
  acme: [{ role: 'storefront', domainId: 'shop.acme.example.com' }, { role: 'checkout', domainId: 'pay.acme.example.com' }],
  studio: [{ role: 'storefront', domainId: 'shop.studio.example.org' }],
};
const settings: Record<string, ReturnSettings> = {
  acme: { storefront: { mode: 'external', externalOrigin: 'https://site.acme.example.com' }, checkoutReturnOrigins: ['https://listed.acme.example.com'] },
  studio: { storefront: { mode: 'external', externalOrigin: 'https://site.studio.example.org' }, checkoutReturnOrigins: [] },
};

const surfaceOrigins = (): SurfaceOriginDeps => ({
  appBaseUrl: 'https://togethercommunity.app',
  baseDomain: 'togethercommunity.app',
  singleTenantMode: false,
  tenantDomains: { listByTenant: async (tenantId) => domains.filter((entry) => entry.tenantId === tenantId) },
  surfaceAssignments: { listByTenant: async (tenantId) => assignments[tenantId] ?? [] },
});
const findAnyByDomain = async (host: string): Promise<TenantDomain | null> => domains.find((entry) => entry.domain === host) ?? null;
const deps = () => ({ tenants: { findById: async (id: string) => tenant(id) }, surfaceOrigins: surfaceOrigins(), tenantDomains: { findAnyByDomain } });

const ownOrigins: Record<string, string[]> = {
  acme: ['https://listed.acme.example.com', 'https://shop.acme.example.com', 'https://pay.acme.example.com', 'https://site.acme.example.com'],
  studio: ['https://shop.studio.example.org', 'https://studio.togethercommunity.app', 'https://site.studio.example.org'],
};

describe('accepted checkout return origins', () => {
  it('accepts the listed origins, the Storefront and Checkout origins and the external address of the workspace', async () => {
    expect(await acceptedCheckoutReturnOrigins('acme', settings.acme ?? null, deps())).toEqual(ownOrigins.acme);
    expect(await acceptedCheckoutReturnOrigins('studio', settings.studio ?? null, deps())).toEqual(ownOrigins.studio);
  });

  it.each([['acme', 'studio'], ['studio', 'acme']])('rejects every origin %s controls as a return origin for %s', async (owner, other) => {
    const accepted = await acceptedCheckoutReturnOrigins(other, settings[other] ?? null, deps());
    for (const origin of ownOrigins[owner] ?? []) {
      expect(resolveCheckoutReturnUrl(`${origin}/thanks`, accepted)).toBeNull();
      expect(resolveCancelReturnUrl(`https://${other}.togethercommunity.app/offer/cancelled`, `${origin}/thanks`, await workspaceReturnOrigins(other, settings[other] ?? null, deps())))
        .toBe(`https://${other}.togethercommunity.app/offer/cancelled`);
    }
  });

  it.each([
    ['a suffix look-alike', 'https://site.acme.example.com.attacker.example/thanks'],
    ['a prefix look-alike', 'https://evilsite.acme.example.com/thanks'],
    ['a sibling host of the platform origin', 'https://acme-shop.togethercommunity.app/thanks'],
    ['user info before the host', 'https://site.acme.example.com@attacker.example/thanks'],
    ['user info on the right host', 'https://buyer@site.acme.example.com/thanks'],
    ['an explicit port', 'https://site.acme.example.com:8443/thanks'],
    ['a scheme downgrade', 'http://site.acme.example.com/thanks'],
    ['a trailing dot', 'https://site.acme.example.com./thanks'],
    ['a pending domain of another workspace', 'https://pending.studio.example.org/thanks'],
  ])('rejects %s', async (_name, requested) => {
    const accepted = await acceptedCheckoutReturnOrigins('acme', settings.acme ?? null, deps());
    expect(resolveCheckoutReturnUrl(requested, accepted)).toBeNull();
    expect(resolveCancelReturnUrl('https://acme.togethercommunity.app/offer/cancelled', requested, await workspaceReturnOrigins('acme', settings.acme ?? null, deps())))
      .toBe('https://acme.togethercommunity.app/offer/cancelled');
  });

  it('treats an upper-case host as the same origin and an upper-case foreign host as foreign', async () => {
    const accepted = await acceptedCheckoutReturnOrigins('acme', settings.acme ?? null, deps());
    expect(resolveCheckoutReturnUrl('https://SITE.ACME.EXAMPLE.COM/thanks', accepted)).toBe('https://site.acme.example.com/thanks');
    expect(resolveCheckoutReturnUrl('https://SITE.STUDIO.EXAMPLE.ORG/thanks', accepted)).toBeNull();
  });

  it('accepts the Storefront, Checkout and external origins on /offer without listing them', async () => {
    const workspace = await workspaceReturnOrigins('acme', settings.acme ?? null, deps());
    for (const origin of ['https://shop.acme.example.com', 'https://pay.acme.example.com', 'https://site.acme.example.com']) {
      expect(resolveCancelReturnUrl('https://acme.togethercommunity.app/offer/cancelled', `${origin}/basket`, workspace)).toBe(`${origin}/basket`);
    }
    expect(resolveCancelReturnUrl('https://acme.togethercommunity.app/offer/cancelled', 'https://listed.acme.example.com/basket', workspace))
      .toBe('https://acme.togethercommunity.app/offer/cancelled');
  });

  it('keeps a workspace that never touched the setting on its listed origins and its own surfaces', async () => {
    const untouched: ReturnSettings = { checkoutReturnOrigins: ['https://listed.acme.example.com'] };
    expect(await acceptedCheckoutReturnOrigins('acme', untouched, {})).toEqual(['https://listed.acme.example.com']);
    expect(await acceptedCheckoutReturnOrigins('acme', untouched, deps()))
      .toEqual(['https://listed.acme.example.com', 'https://shop.acme.example.com', 'https://pay.acme.example.com']);
    expect(await acceptedCheckoutReturnOrigins('acme', null, {})).toEqual([]);
  });

  it('ignores the address of a workspace on the built-in storefront', async () => {
    const builtin: ReturnSettings = { storefront: { mode: 'builtin', externalOrigin: null }, checkoutReturnOrigins: [] };
    expect(await workspaceReturnOrigins('acme', builtin, {})).toEqual([]);
  });

  it('neither accepts nor lists an address still stored on a workspace on the built-in storefront', async () => {
    const stale: ReturnSettings = { storefront: { mode: 'builtin', externalOrigin: 'https://site.acme.example.com' }, checkoutReturnOrigins: ['https://listed.acme.example.com'] };
    const accepted = await acceptedCheckoutReturnOrigins('acme', stale, deps());
    expect(accepted).toEqual(['https://listed.acme.example.com', 'https://shop.acme.example.com', 'https://pay.acme.example.com']);
    expect(resolveCheckoutReturnUrl('https://site.acme.example.com/thanks', accepted)).toBeNull();
    expect(resolveCancelReturnUrl('https://acme.togethercommunity.app/offer/cancelled', 'https://site.acme.example.com/basket', await workspaceReturnOrigins('acme', stale, deps())))
      .toBe('https://acme.togethercommunity.app/offer/cancelled');
  });

  it('drops the external address once another workspace registers its host and accepts it again when that row is gone', async () => {
    expect((await checkStorefrontExternalOrigin('acme', 'https://site.acme.example.com', { appBaseUrl: 'https://app.example.net', baseDomain: 'togethercommunity.app', tenantDomains: { findAnyByDomain } })).ok).toBe(true);
    domains.push(domain('studio', 'site.acme.example.com', false));
    try {
      const accepted = await acceptedCheckoutReturnOrigins('acme', settings.acme ?? null, deps());
      expect(accepted).toEqual(['https://listed.acme.example.com', 'https://shop.acme.example.com', 'https://pay.acme.example.com']);
      expect(resolveCheckoutReturnUrl('https://site.acme.example.com/thanks', accepted)).toBeNull();
      expect(resolveCancelReturnUrl('https://acme.togethercommunity.app/offer/cancelled', 'https://site.acme.example.com/basket', await workspaceReturnOrigins('acme', settings.acme ?? null, deps())))
        .toBe('https://acme.togethercommunity.app/offer/cancelled');
    } finally {
      domains.pop();
    }
    expect(await acceptedCheckoutReturnOrigins('acme', settings.acme ?? null, deps())).toEqual(ownOrigins.acme);
  });

  it('keeps an external address on a custom domain of the same workspace', async () => {
    const own: ReturnSettings = { storefront: { mode: 'external', externalOrigin: 'https://shop.acme.example.com' }, checkoutReturnOrigins: [] };
    const custom: ReturnSettings = { storefront: { mode: 'external', externalOrigin: 'https://pending.acme.example.com' }, checkoutReturnOrigins: [] };
    domains.push(domain('acme', 'pending.acme.example.com', false));
    try {
      expect(await workspaceReturnOrigins('acme', own, deps())).toEqual(['https://shop.acme.example.com', 'https://pay.acme.example.com']);
      expect(await workspaceReturnOrigins('acme', custom, deps())).toContain('https://pending.acme.example.com');
    } finally {
      domains.pop();
    }
  });

  it('leaves the external address out when no domain repository is wired', async () => {
    const withoutDomains = { tenants: { findById: async (id: string) => tenant(id) }, surfaceOrigins: surfaceOrigins() };
    expect(await workspaceReturnOrigins('acme', settings.acme ?? null, withoutDomains)).toEqual(['https://shop.acme.example.com', 'https://pay.acme.example.com']);
  });

  it('propagates a failed domain lookup', async () => {
    const failing = { ...deps(), tenantDomains: { findAnyByDomain: async () => Promise.reject(new Error('lookup failed')) } };
    await expect(acceptedCheckoutReturnOrigins('acme', settings.acme ?? null, failing)).rejects.toThrow('lookup failed');
  });

  it('resolves no surface origin when the tenant lookup returns another workspace', async () => {
    const mismatched = { tenants: { findById: async () => tenant('studio') }, surfaceOrigins: surfaceOrigins() };
    expect(await workspaceReturnOrigins('acme', null, mismatched)).toEqual([]);
  });

  it('drops surface origins that are not https', async () => {
    const local = { tenants: { findById: async (id: string) => tenant(id) }, surfaceOrigins: { ...surfaceOrigins(), appBaseUrl: 'http://localhost:48730', baseDomain: 'localhost' } };
    expect(await workspaceReturnOrigins('studio', null, local)).toEqual(['https://shop.studio.example.org']);
  });
});

describe('external storefront address check', () => {
  const check = (origin: string | null, tenantId = 'acme') => checkStorefrontExternalOrigin(tenantId, origin, {
    appBaseUrl: 'https://app.example.net',
    baseDomain: 'togethercommunity.app',
    tenantDomains: { findAnyByDomain },
  });

  it.each([
    'https://togethercommunity.app',
    'https://acme.togethercommunity.app',
    'https://studio.togethercommunity.app',
    'https://app.example.net',
  ])('refuses the platform host %s', async (origin) => {
    expect((await check(origin)).ok).toBe(false);
  });

  it('refuses a host registered to another workspace, verified or not', async () => {
    expect(await check('https://shop.studio.example.org')).toMatchObject({ ok: false, error: { message: 'The external storefront address is registered to another workspace' } });
    expect((await check('https://pending.studio.example.org')).ok).toBe(false);
  });

  it('accepts the workspace own domain, an unregistered host and a cleared address', async () => {
    expect((await check('https://shop.acme.example.com')).ok).toBe(true);
    expect((await check('https://site.acme.example.com')).ok).toBe(true);
    expect((await check(null)).ok).toBe(true);
  });

  it('fails closed when the platform settings are not available', async () => {
    expect((await checkStorefrontExternalOrigin('acme', 'https://site.acme.example.com', {})).ok).toBe(false);
    expect((await checkStorefrontExternalOrigin('acme', null, {})).ok).toBe(true);
  });
});
