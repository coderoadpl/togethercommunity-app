import { describe, expect, it } from 'vitest';

import type { Tenant } from '#core/domain/index.js';
import type { TenantRepository } from '#core/server/index.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';

import { buildCaddyDomainCheckApp } from './caddy-domain-check.js';

const proofTime = '2026-09-10T00:00:00.000Z';

const tenant: Tenant = {
  id: 'tenant-1',
  slug: 'acme',
  name: 'Acme',
  status: 'active',
  plan: 'self_hosted',
  contentVersion: 1,
};

const tenants: Pick<TenantRepository, 'findBySlug'> = {
  findBySlug: async (slug) => slug === tenant.slug ? tenant : null,
};

const singleTenantConfig = {
  appBaseUrl: 'https://community.example.com',
  baseDomain: 'community.example.com',
  singleTenantMode: true,
};

describe('Caddy domain check', () => {
  it.each(['manual', 'vercel', 'dns'] as const)('admits a verified %s domain until removal', async (provider) => {
    const domain = tenantDomainFixture({
      id: 'domain-1', tenantId: tenant.id, domain: 'shop.example.net', provider, verified: true, verifiedAt: proofTime,
      ...(provider === 'dns' ? { ownershipToken: 'example-ownership-token', ownershipVerifiedAt: proofTime, routingVerifiedAt: proofTime } : {}),
    });
    const repository = createInMemoryTenantDomainRepository([domain]);
    const app = buildCaddyDomainCheckApp(repository, tenants, singleTenantConfig);
    const askPath = '/internal/domain-check?domain=SHOP.EXAMPLE.NET';

    expect((await app.request(askPath)).status).toBe(204);
    expect(await repository.remove(tenant.id, domain.id)).toBe(true);
    expect((await app.request(askPath)).status).toBe(404);
  });

  it.each(['manual', 'vercel', 'dns'] as const)('rejects a pending %s domain', async (provider) => {
    const domain = tenantDomainFixture({
      id: 'domain-1', tenantId: tenant.id, domain: 'shop.example.net', provider,
      ...(provider === 'dns' ? { ownershipToken: 'example-ownership-token', ownershipVerifiedAt: proofTime } : {}),
    });
    const app = buildCaddyDomainCheckApp(createInMemoryTenantDomainRepository([domain]), tenants, singleTenantConfig);
    expect((await app.request('/internal/domain-check?domain=shop.example.net')).status).toBe(404);
  });

  it('does not admit an unverified DNS row even if it carries a routing timestamp', async () => {
    const domain = tenantDomainFixture({
      id: 'routing-only', tenantId: tenant.id, domain: 'shop.example.net', provider: 'dns',
      ownershipToken: 'example-ownership-token', routingVerifiedAt: proofTime,
    });
    const app = buildCaddyDomainCheckApp(createInMemoryTenantDomainRepository([domain]), tenants, singleTenantConfig);
    expect((await app.request('/internal/domain-check?domain=shop.example.net')).status).toBe(404);
  });

  it.each([null, proofTime])('rejects an unverified repository result with routing timestamp %s', async (routingVerifiedAt) => {
    const domain = tenantDomainFixture({
      id: 'defensive-row', tenantId: tenant.id, domain: 'shop.example.net', provider: 'dns',
      ownershipToken: 'example-ownership-token', routingVerifiedAt,
    });
    const repository = { ...createInMemoryTenantDomainRepository(), findByDomain: async () => domain };
    const app = buildCaddyDomainCheckApp(repository, tenants, singleTenantConfig);
    expect((await app.request('/internal/domain-check?domain=shop.example.net')).status).toBe(404);
    const unknown = buildCaddyDomainCheckApp(createInMemoryTenantDomainRepository(), tenants, singleTenantConfig);
    expect((await unknown.request('/internal/domain-check?domain=shop.example.net')).status).toBe(404);
  });

  it('does not expose the ask response on other paths', async () => {
    const app = buildCaddyDomainCheckApp(createInMemoryTenantDomainRepository(), tenants, singleTenantConfig);
    expect((await app.request('/.well-known/together-domain-check?domain=community.example.com')).status).toBe(404);
  });

  it('allows the configured public host and one-level tenant subdomains', async () => {
    const singleTenant = buildCaddyDomainCheckApp(createInMemoryTenantDomainRepository(), tenants, singleTenantConfig);
    const multiTenant = buildCaddyDomainCheckApp(createInMemoryTenantDomainRepository(), tenants, {
      appBaseUrl: 'https://together.example.com',
      baseDomain: 'example.com',
      singleTenantMode: false,
    });

    expect((await singleTenant.request('/internal/domain-check?domain=community.example.com')).status).toBe(204);
    expect((await multiTenant.request('/internal/domain-check?domain=example.com')).status).toBe(204);
    expect((await multiTenant.request('/internal/domain-check?domain=acme.example.com')).status).toBe(204);
    expect((await multiTenant.request('/internal/domain-check?domain=unknown.example.com')).status).toBe(404);
    expect((await multiTenant.request('/internal/domain-check?domain=nested.acme.example.com')).status).toBe(404);
  });

  it('rejects missing and malformed hostnames', async () => {
    const app = buildCaddyDomainCheckApp(createInMemoryTenantDomainRepository(), tenants, singleTenantConfig);

    expect((await app.request('/internal/domain-check')).status).toBe(400);
    expect((await app.request('/internal/domain-check?domain=https%3A%2F%2Fcourses.example.com')).status).toBe(400);
  });
});
