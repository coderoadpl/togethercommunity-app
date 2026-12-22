import { describe, expect, it, vi } from 'vitest';

import type { Tenant } from '#core/domain/index.js';
import type { PublicRateLimitRepository, TenantRepository } from '#core/server/index.js';
import { createInMemoryTenantDomainRepository, tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';

import { buildCaddyDomainCheckApp } from './caddy-domain-check.js';

const proofTime = '2026-09-10T00:00:00.000Z';
const tenant: Tenant = {
  id: 'tenant-1', slug: 'acme', name: 'Acme', status: 'active', plan: 'self_hosted', contentVersion: 1,
};
const tenants: Pick<TenantRepository, 'findBySlug'> = {
  findBySlug: async (slug) => slug === tenant.slug ? tenant : null,
};
const singleTenantConfig = {
  appBaseUrl: 'https://community.example.com', baseDomain: 'community.example.com', singleTenantMode: true,
};
const multiTenantConfig = {
  appBaseUrl: 'https://together.example.com', baseDomain: 'example.com', singleTenantMode: false,
};
const verifiedDomain = () => tenantDomainFixture({
  id: 'domain-1', tenantId: tenant.id, domain: 'shop.example.net', verified: true, verifiedAt: proofTime,
});
const budget = () => {
  let window: string | undefined;
  let count = 0;
  return { claim: vi.fn<PublicRateLimitRepository['claim']>(async (input) => {
    if (window !== input.windowStartedAt) {
      window = input.windowStartedAt;
      count = 0;
    }
    if (count >= input.limit) return false;
    count += 1;
    return true;
  }) };
};
const harness = (
  repository = createInMemoryTenantDomainRepository(),
  config = singleTenantConfig,
  buckets = budget(),
) => {
  let time = Date.parse(proofTime);
  const clock = { nowIso: () => new Date(time).toISOString() };
  const domains = { ...repository, findByDomain: vi.fn(repository.findByDomain) };
  const workspace = { findBySlug: vi.fn(tenants.findBySlug) };
  const replica = () => buildCaddyDomainCheckApp(domains, workspace, config, { clock, buckets });
  const app = replica();
  return {
    app, replica, domains, workspace, buckets,
    advance: (milliseconds: number) => { time += milliseconds; },
    ask: (host: string) => app.request(`/internal/domain-check?domain=${encodeURIComponent(host)}`),
  };
};
const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
};

describe('Caddy domain check', () => {
  it.each(['manual', 'vercel', 'dns'] as const)('admits a verified %s domain only inside the cached removal window', async (provider) => {
    const domain = tenantDomainFixture({
      ...verifiedDomain(), provider,
      ...(provider === 'dns' ? { ownershipToken: 'example-ownership-token', ownershipVerifiedAt: proofTime, routingVerifiedAt: proofTime } : {}),
    });
    const repository = createInMemoryTenantDomainRepository([domain]);
    const test = harness(repository);
    expect((await test.ask('SHOP.EXAMPLE.NET')).status).toBe(204);
    expect(await repository.remove(tenant.id, domain.id)).toBe(true);
    test.advance(59_999);
    expect((await test.ask(domain.domain)).status).toBe(204);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(1);
    test.advance(1);
    expect((await test.ask(domain.domain)).status).toBe(404);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(2);
  });

  it.each(['manual', 'vercel', 'dns'] as const)('rejects a pending %s domain', async (provider) => {
    const domain = tenantDomainFixture({
      id: 'domain-1', tenantId: tenant.id, domain: 'shop.example.net', provider,
      ...(provider === 'dns' ? { ownershipToken: 'example-ownership-token', ownershipVerifiedAt: proofTime } : {}),
    });
    expect((await harness(createInMemoryTenantDomainRepository([domain])).ask(domain.domain)).status).toBe(404);
  });

  it.each([null, proofTime])('rejects an unverified repository result with routing timestamp %s', async (routingVerifiedAt) => {
    const domain = tenantDomainFixture({
      id: 'defensive-row', tenantId: tenant.id, domain: 'shop.example.net', provider: 'dns',
      ownershipToken: 'example-ownership-token', routingVerifiedAt,
    });
    const repository = { ...createInMemoryTenantDomainRepository(), findByDomain: async () => domain };
    expect((await harness(repository).ask(domain.domain)).status).toBe(404);
  });

  it.each([
    ['shop.example.net', singleTenantConfig, 'custom'],
    ['acme.example.com', multiTenantConfig, 'workspace'],
  ] as const)('caches the positive %s miss and hit until the absolute expiry', async (host, config, kind) => {
    const test = harness(createInMemoryTenantDomainRepository([verifiedDomain()]), config);
    const lookup = kind === 'custom' ? test.domains.findByDomain : test.workspace.findBySlug;
    for (const elapsed of [0, 30_000, 29_999]) {
      test.advance(elapsed);
      expect((await test.ask(host)).status).toBe(204);
      expect(lookup).toHaveBeenCalledTimes(1);
    }
    test.advance(1);
    expect((await test.ask(host)).status).toBe(204);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it.each(['missing.example.net', 'unknown.example.com'])('caches a negative %s for exactly 30 seconds', async (host) => {
    const test = harness(undefined, multiTenantConfig);
    const lookup = host.endsWith('.example.com') ? test.workspace.findBySlug : test.domains.findByDomain;
    expect((await test.ask(host)).status).toBe(404);
    test.advance(29_999);
    expect((await test.ask(host)).status).toBe(404);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(test.buckets.claim).toHaveBeenCalledTimes(1);
    test.advance(1);
    expect((await test.ask(host)).status).toBe(404);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it.each([singleTenantConfig, multiTenantConfig])('protects configured hosts and positive answers after the shared limit is exhausted: %j', async (config) => {
    const test = harness(createInMemoryTenantDomainRepository([verifiedDomain()]), config);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    for (let index = 0; index < 119; index += 1) {
      expect((await test.ask(`unknown-${index}.example.net`)).status).toBe(404);
    }
    expect((await test.ask('exhausted.example.net')).status).toBe(404);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(120);
    expect(test.buckets.claim).toHaveBeenCalledTimes(121);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    expect((await test.ask(new URL(config.appBaseUrl).hostname)).status).toBe(204);
    if (!config.singleTenantMode) expect((await test.ask(config.baseDomain)).status).toBe(204);
    for (let index = 0; index < 150; index += 1) await test.ask(`blocked-${index}.example.net`);
    expect(test.buckets.claim).toHaveBeenCalledTimes(121);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(120);
    test.advance(60_000);
    expect((await test.ask('fresh.example.net')).status).toBe(404);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(121);
  });

  it('shares one unknown-name allowance across replicas while each cache meets the removal deadline', async () => {
    const repository = createInMemoryTenantDomainRepository([verifiedDomain()]);
    const test = harness(repository);
    const second = test.replica();
    const askSecond = (host: string) => second.request(`/internal/domain-check?domain=${host}`);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    test.advance(20_000);
    expect((await askSecond('shop.example.net')).status).toBe(204);
    await repository.remove(tenant.id, 'domain-1');
    for (let index = 0; index < 118; index += 1) {
      await (index % 2 === 0 ? test.ask(`unknown-${index}.example.net`) : askSecond(`unknown-${index}.example.net`));
    }
    await test.ask('exhausted-first.example.net');
    await askSecond('exhausted-second.example.net');
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(120);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    expect((await askSecond('shop.example.net')).status).toBe(204);
    test.advance(40_000);
    expect((await test.ask('shop.example.net')).status).toBe(404);
    test.advance(19_999);
    expect((await askSecond('shop.example.net')).status).toBe(204);
    test.advance(1);
    expect((await askSecond('shop.example.net')).status).toBe(404);
  });

  it('fails closed on limiter errors without poisoning positive answers or querying until the next window', async () => {
    const test = harness(createInMemoryTenantDomainRepository([verifiedDomain()]));
    expect((await test.ask('shop.example.net')).status).toBe(204);
    test.buckets.claim.mockRejectedValueOnce(new Error('unavailable'));
    expect((await test.ask('unknown.example.net')).status).toBe(404);
    expect((await test.ask('another.example.net')).status).toBe(404);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    expect((await test.ask('community.example.com')).status).toBe(204);
    expect(test.buckets.claim).toHaveBeenCalledTimes(2);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(1);
    test.advance(60_000);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    expect(test.buckets.claim).toHaveBeenCalledTimes(3);
  });

  it('bounds pending work, coalesces normalized names and never caches a late positive beyond its original deadline', async () => {
    const test = harness(createInMemoryTenantDomainRepository([verifiedDomain()]));
    const result = deferred<ReturnType<typeof verifiedDomain> | null>();
    test.domains.findByDomain.mockImplementationOnce(() => result.promise);
    const pending = test.ask('SHOP.EXAMPLE.NET');
    const joined = test.ask('shop.example.net');
    expect((await test.ask('another.example.net')).status).toBe(404);
    expect((await test.ask('community.example.com')).status).toBe(204);
    test.advance(60_000);
    result.resolve(verifiedDomain());
    expect((await pending).status).toBe(404);
    expect((await joined).status).toBe(404);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(1);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])('bounds the %s-answer cache independently of the other answer class', async (verified) => {
    const test = harness();
    test.buckets.claim.mockResolvedValue(true);
    test.domains.findByDomain.mockImplementation(async (domain) => tenantDomainFixture({ ...verifiedDomain(), domain, verified }));
    for (let index = 0; index < 513; index += 1) {
      await test.ask(`host-${index}.example.net`);
    }
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(513);
    await test.ask('host-512.example.net');
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(513);
    await test.ask('host-0.example.net');
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(514);
  });

  it('keeps a positive answer when more than 512 negative names are cached', async () => {
    const test = harness(createInMemoryTenantDomainRepository([verifiedDomain()]));
    test.buckets.claim.mockResolvedValue(true);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    for (let index = 0; index < 513; index += 1) {
      expect((await test.ask(`unknown-${index}.example.net`)).status).toBe(404);
    }
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(514);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(514);
  });

  it('does not expose the ask response on other paths', async () => {
    expect((await harness().app.request('/.well-known/together-domain-check?domain=community.example.com')).status).toBe(404);
  });

  it('allows only configured public hosts and existing one-level tenant subdomains', async () => {
    const single = harness();
    const multi = harness(undefined, multiTenantConfig);
    expect((await single.ask('community.example.com')).status).toBe(204);
    expect((await multi.ask('example.com')).status).toBe(204);
    expect((await multi.ask('acme.example.com')).status).toBe(204);
    expect((await multi.ask('unknown.example.com')).status).toBe(404);
    expect((await multi.ask('nested.acme.example.com')).status).toBe(404);
  });

  it.each([undefined, 'https://courses.example.com', 'a'.repeat(254)])('rejects missing and malformed hostnames: %s', async (host) => {
    const test = harness();
    const response = host === undefined ? await test.app.request('/internal/domain-check') : await test.ask(host);
    expect(response.status).toBe(400);
    expect(test.domains.findByDomain).not.toHaveBeenCalled();
    expect(test.buckets.claim).not.toHaveBeenCalled();
  });
});
