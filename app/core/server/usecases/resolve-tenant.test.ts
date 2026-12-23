import { describe, expect, it } from 'vitest';

import type { Tenant, TenantDomain } from '#core/domain/index.js';
import type { SurfaceAssignment } from '#core/domain/surface-domain.js';

import type { TenantRepository } from '../ports.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from '../testing/tenant-domain-fakes.js';
import { customAccountDomainAddedAt, resolveTenant } from './resolve-tenant.js';

const acme: Tenant = {
  id: 't-acme',
  slug: 'acme',
  name: 'Acme',
  status: 'active',
  plan: 'self_hosted',
  contentVersion: 3,
};
const globex: Tenant = {
  id: 't-globex',
  slug: 'globex',
  name: 'Globex',
  status: 'active',
  plan: 'hosted',
  contentVersion: 5,
};

const fakeTenants = (tenantList: Tenant[]): TenantRepository => ({
  findById: async (tenantId) => tenantList.find((tenant) => tenant.id === tenantId) ?? null,
  findBySlug: async (slug) => tenantList.find((tenant) => tenant.slug === slug) ?? null,
  findSole: async () => tenantList.length === 1 ? tenantList[0] ?? null : null,
  hasAny: async () => tenantList.length > 0,
  findSettings: async () => ({
    name: 'Acme', socialLinks: [],
    signInNotice: { enabled: false, text: '' },
    billingPortalUrl: null, bunnyStreamLibraryId: null, bunnyStreamCdnHostname: null, logoUrl: null, logoDarkUrl: null,
    accentColor: null,
    accentLight: null, faviconUrl: null, ogTitle: null, ogDescription: null,
    ogImageUrl: null, supportEmail: null, supportUrl: null, termsUrl: null,
    privacyUrl: null,
    defaultHomeSpaceId: null,
  }),
  changeSettings: async () => null,
  createTenantWithOwnerGrant: async (input) => ({
    id: input.tenant.id,
    slug: input.tenant.slug,
    name: input.tenant.name,
    status: 'active',
    plan: 'self_hosted',
    contentVersion: 1,
  }),
});

const proofTime = '2026-09-10T00:00:00.000Z';

const dnsProofs = {
  ownershipToken: 'example-ownership-token',
  ownershipVerifiedAt: proofTime,
  routingVerifiedAt: proofTime,
  verifiedAt: proofTime,
};

describe('resolveTenant', () => {
  it.each(['manual', 'vercel', 'dns'] as const)('prefers a verified %s custom domain', async (provider) => {
    const domain: TenantDomain = tenantDomainFixture({
      id: 'domain-acme',
      tenantId: 't-acme',
      domain: 'offer.example.com',
      kind: 'custom',
      verified: true,
      provider,
      ...(provider === 'dns' ? dnsProofs : {}),
    });

    const result = await resolveTenant('offer.example.com:48730', 'globex', {
      tenantDomains: createInMemoryTenantDomainRepository([domain]),
      tenants: fakeTenants([acme, globex]),
      baseDomain: 'localhost',
      platformHost: 'start.localhost',
      singleTenantMode: false,
    });

    expect(result).toMatchObject({
      ok: true,
      value: { tenant: { id: 't-acme' }, source: 'custom-domain' },
    });
  });

  it.each([
    { proof: 'neither proof', ownershipVerifiedAt: null, routingVerifiedAt: null },
    { proof: 'only ownership', ownershipVerifiedAt: proofTime, routingVerifiedAt: null },
    { proof: 'only routing', ownershipVerifiedAt: null, routingVerifiedAt: proofTime },
  ])('refuses a pending DNS host with $proof despite a tenant header', async ({ ownershipVerifiedAt, routingVerifiedAt }) => {
    const domain = tenantDomainFixture({
      id: 'domain-acme', tenantId: acme.id, domain: 'shop.example.net', provider: 'dns',
      ownershipToken: dnsProofs.ownershipToken, ownershipVerifiedAt, routingVerifiedAt,
    });
    await expect(resolveTenant(domain.domain, globex.slug, {
      tenantDomains: createInMemoryTenantDomainRepository([domain]),
      tenants: fakeTenants([acme, globex]),
      baseDomain: 'localhost',
      platformHost: null,
      singleTenantMode: false,
    })).resolves.toMatchObject({ ok: false, error: { code: 'tenant_not_found' } });
  });

  it('does not use single-workspace fallback for a pending manual domain', async () => {
    const domain = tenantDomainFixture({ id: 'domain-acme', tenantId: acme.id, domain: 'shop.example.net' });
    const deps = {
      tenantDomains: createInMemoryTenantDomainRepository([domain]),
      tenants: fakeTenants([acme]),
      baseDomain: 'localhost',
      platformHost: null,
      singleTenantMode: true,
    };
    await expect(resolveTenant(domain.domain, null, deps))
      .resolves.toMatchObject({ ok: false, error: { code: 'tenant_not_found' } });
    await expect(resolveTenant('other.example.net', null, deps))
      .resolves.toEqual({ ok: true, value: { tenant: acme, source: 'single-tenant' } });
  });

  it('resolves an unverified subdomain row by the actual slug', async () => {
    const domain = tenantDomainFixture({
      id: 'domain-globex', tenantId: globex.id, domain: 'acme.localhost', kind: 'subdomain',
    });
    await expect(resolveTenant(domain.domain, globex.slug, {
      tenantDomains: createInMemoryTenantDomainRepository([domain]),
      tenants: fakeTenants([acme, globex]),
      baseDomain: 'localhost',
      platformHost: null,
      singleTenantMode: false,
    })).resolves.toEqual({ ok: true, value: { tenant: acme, source: 'subdomain' } });
  });

  it('uses only an independent tenant selector after domain removal', async () => {
    const domain = tenantDomainFixture({
      id: 'domain-acme', tenantId: acme.id, domain: 'shop.example.net', provider: 'dns', verified: true, ...dnsProofs,
    });
    const tenantDomains = createInMemoryTenantDomainRepository([domain]);
    const deps = { tenantDomains, tenants: fakeTenants([acme, globex]), baseDomain: 'localhost', platformHost: null, singleTenantMode: false };
    expect(await tenantDomains.remove(acme.id, domain.id)).toBe(true);
    await expect(resolveTenant(domain.domain, null, deps)).resolves.toEqual({ ok: true, value: null });
    await expect(resolveTenant(domain.domain, globex.slug, deps))
      .resolves.toEqual({ ok: true, value: { tenant: globex, source: 'tenant-header' } });
  });

  it('matches a fully qualified host that carries the root dot', async () => {
    const domain: TenantDomain = tenantDomainFixture({
      id: 'domain-acme',
      tenantId: 't-acme',
      domain: 'offer.example.com',
      kind: 'custom',
      verified: true,
    });

    const result = await resolveTenant('Offer.Example.com.:48730', null, {
      tenantDomains: createInMemoryTenantDomainRepository([domain]),
      tenants: fakeTenants([acme]),
      baseDomain: 'localhost',
      platformHost: 'start.localhost',
      singleTenantMode: false,
    });

    expect(result).toMatchObject({
      ok: true,
      value: { tenant: { id: 't-acme' }, source: 'custom-domain' },
    });
  });

  it('exposes the matched custom domain so link generation can gate on verification', async () => {
    const domain: TenantDomain = tenantDomainFixture({
      id: 'domain-acme',
      tenantId: 't-acme',
      domain: 'offer.example.com',
      kind: 'custom',
      verified: true,
    });

    const result = await resolveTenant('offer.example.com:48730', null, {
      tenantDomains: createInMemoryTenantDomainRepository([domain]),
      tenants: fakeTenants([acme]),
      baseDomain: 'localhost',
      platformHost: 'start.localhost',
      singleTenantMode: false,
    });

    expect(result).toEqual({ ok: true, value: { tenant: acme, source: 'custom-domain', domain } });
  });

  it('resolves subdomain and tenant header slugs', async () => {
    const deps = {
      tenantDomains: createInMemoryTenantDomainRepository([]),
      tenants: fakeTenants([acme, globex]),
      baseDomain: 'localhost',
      platformHost: 'start.localhost',
      singleTenantMode: false,
    };

    await expect(resolveTenant('acme.localhost:48730', null, deps)).resolves.toMatchObject({
      ok: true,
      value: { tenant: { id: 't-acme' }, source: 'subdomain' },
    });
    await expect(resolveTenant('localhost:48730', 'globex', deps)).resolves.toMatchObject({
      ok: true,
      value: { tenant: { id: 't-globex' }, source: 'tenant-header' },
    });
  });

  it('returns a tenant_not_found error for unknown slug tenants', async () => {
    const result = await resolveTenant('missing.localhost', null, {
      tenantDomains: createInMemoryTenantDomainRepository([]),
      tenants: fakeTenants([acme]),
      baseDomain: 'localhost',
      platformHost: 'start.localhost',
      singleTenantMode: false,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'tenant_not_found', message: 'No tenant "missing" or you do not have access to it' },
    });
  });

  it('resolves the sole tenant on localhost in single-tenant mode', async () => {
    const result = await resolveTenant('localhost:48730', null, {
      tenantDomains: createInMemoryTenantDomainRepository([]),
      tenants: fakeTenants([acme]),
      baseDomain: 'localhost',
      platformHost: null,
      singleTenantMode: true,
    });

    expect(result).toEqual({
      ok: true,
      value: { tenant: acme, source: 'single-tenant' },
    });
  });

  it('does not guess a tenant when single-tenant mode has multiple tenants', async () => {
    const result = await resolveTenant('localhost:48730', null, {
      tenantDomains: createInMemoryTenantDomainRepository([]),
      tenants: fakeTenants([acme, globex]),
      baseDomain: 'localhost',
      platformHost: null,
      singleTenantMode: true,
    });

    expect(result).toEqual({ ok: true, value: null });
  });

  it.each([
    ['subdomain', 'missing.localhost', null],
    ['tenant header', 'localhost', 'missing'],
  ])('rejects an unknown %s instead of using the sole tenant', async (_source, host, header) => {
    const result = await resolveTenant(host, header, {
      tenantDomains: createInMemoryTenantDomainRepository([]),
      tenants: fakeTenants([acme]),
      baseDomain: 'localhost',
      platformHost: null,
      singleTenantMode: true,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'tenant_not_found' },
    });
  });

  it('refuses suspended tenants during resolution', async () => {
    const suspended: Tenant = { ...acme, status: 'suspended' };
    const result = await resolveTenant('acme.localhost', null, {
      tenantDomains: createInMemoryTenantDomainRepository([]),
      tenants: fakeTenants([suspended]),
      baseDomain: 'localhost',
      platformHost: 'start.localhost',
      singleTenantMode: false,
    });

    expect(result).toEqual({
      ok: false,
      error: { code: 'tenant_not_found', message: 'Unknown tenant' },
    });
  });

  it('refuses a suspended tenant resolved through a custom domain', async () => {
    const suspended: Tenant = { ...acme, status: 'suspended' };
    const result = await resolveTenant('learn.example.com', null, {
      tenantDomains: createInMemoryTenantDomainRepository([tenantDomainFixture({
        id: 'domain-acme',
        tenantId: acme.id,
        domain: 'learn.example.com',
        kind: 'custom',
        verified: true,
      })]),
      tenants: fakeTenants([suspended]),
      baseDomain: 'localhost',
      platformHost: 'start.localhost',
      singleTenantMode: false,
    });

    expect(result).toEqual({
      ok: false,
      error: { code: 'tenant_not_found', message: 'Unknown tenant' },
    });
  });

  it('returns the no-tenant platform result on the derived start host', async () => {
    const result = await resolveTenant('START.EXAMPLE.COM:443', 'acme', {
      tenantDomains: createInMemoryTenantDomainRepository([tenantDomainFixture({
        id: 'domain-acme',
        tenantId: acme.id,
        domain: 'start.example.com',
        kind: 'custom',
        verified: true,
      })]),
      tenants: fakeTenants([acme]),
      baseDomain: 'example.com',
      platformHost: 'start.example.com',
      singleTenantMode: false,
    });

    expect(result).toEqual({ ok: true, value: null });
  });

  it('keeps tenant subdomain resolution unchanged beside the platform host', async () => {
    const result = await resolveTenant('acme.example.com', null, {
      tenantDomains: createInMemoryTenantDomainRepository([]),
      tenants: fakeTenants([acme]),
      baseDomain: 'example.com',
      platformHost: 'start.example.com',
      singleTenantMode: false,
    });

    expect(result).toMatchObject({
      ok: true,
      value: { tenant: { id: 't-acme' }, source: 'subdomain' },
    });
  });

  it('keeps the staging base host as a no-tenant platform surface', async () => {
    const result = await resolveTenant('staging.example.com', null, {
      tenantDomains: createInMemoryTenantDomainRepository([]),
      tenants: fakeTenants([acme]),
      baseDomain: 'staging.example.com',
      platformHost: 'start.staging.example.com',
      singleTenantMode: false,
    });

    expect(result).toEqual({ ok: true, value: null });
  });
});

describe('customAccountDomainAddedAt', () => {
  const domains = [
    tenantDomainFixture({ id: 'domain-verified', tenantId: acme.id, domain: 'learn.example.com', verified: true, createdAt: '2026-10-02T08:30:00.000Z' }),
    tenantDomainFixture({ id: 'domain-other', tenantId: acme.id, domain: 'studio.example.com', verified: true }),
    tenantDomainFixture({ id: 'domain-pending', tenantId: acme.id, domain: 'pending.example.com' }),
    tenantDomainFixture({ id: 'domain-suspended', tenantId: 't-suspended', domain: 'paused.example.com', verified: true }),
    tenantDomainFixture({ id: 'domain-subdomain', tenantId: acme.id, domain: 'acme.localhost', kind: 'subdomain', verified: true }),
  ];
  const tenantDomains = createInMemoryTenantDomainRepository(domains);
  const routing = { appBaseUrl: 'http://localhost:48730', baseDomain: 'localhost', singleTenantMode: false };
  const withAssignments = (assignments: SurfaceAssignment[]) => ({
    tenantDomains,
    tenants: fakeTenants([acme, { ...globex, id: 't-suspended', slug: 'paused', status: 'suspended' }]),
    baseDomain: 'localhost',
    platformHost: 'start.localhost',
    singleTenantMode: false,
    surfaceOrigins: { ...routing, tenantDomains, surfaceAssignments: { listByTenant: async () => assignments } },
  });
  const deps = withAssignments([]);

  it.each([
    ['an account override', [{ role: 'studio', domainId: 'domain-verified' }], '2026-10-02T08:30:00.000Z'],
    ['a public override', [{ role: 'storefront', domainId: 'domain-verified' }], null],
    ['a main domain whose account surfaces are overridden elsewhere', [
      { role: 'main', domainId: 'domain-verified' },
      { role: 'studio', domainId: 'domain-other' },
      { role: 'member', domainId: 'domain-other' },
    ], null],
  ] satisfies [string, SurfaceAssignment[], string | null][])('answers a verified custom domain that is %s with %s', async (_case, assignments, expected) => {
    await expect(customAccountDomainAddedAt('learn.example.com', withAssignments(assignments))).resolves.toBe(expected);
  });

  it('rejects when the assignment lookup fails', async () => {
    const failing = withAssignments([]);
    failing.surfaceOrigins = { ...failing.surfaceOrigins, surfaceAssignments: { listByTenant: async () => { throw new Error('assignment lookup failed'); } } };
    await expect(customAccountDomainAddedAt('learn.example.com', failing)).rejects.toThrow('assignment lookup failed');
  });

  it.each([
    ['a verified custom domain of an active workspace without assignments', 'learn.example.com', '2026-10-02T08:30:00.000Z'],
    ['a pending custom domain', 'pending.example.com', null],
    ['a verified custom domain of a suspended workspace', 'paused.example.com', null],
    ['a verified subdomain record', 'acme.localhost', null],
    ['the platform host', 'start.localhost', null],
    ['an unknown host', 'unknown.example.com', null],
  ])('answers %s with %s', async (_case, host, expected) => {
    await expect(customAccountDomainAddedAt(host, deps)).resolves.toBe(expected);
  });
});
