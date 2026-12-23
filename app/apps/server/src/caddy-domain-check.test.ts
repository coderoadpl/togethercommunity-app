import { afterEach, describe, expect, it, vi } from 'vitest';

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
    if (window === undefined || window < input.windowStartedAt) {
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
  directoryTenants = [tenant],
) => {
  let time = Date.parse(proofTime);
  const clock = { nowIso: () => new Date(time).toISOString() };
  const domains = { findByDomain: vi.fn(repository.findByDomain) };
  const workspace = { findBySlug: vi.fn(tenants.findBySlug) };
  const directory = { readSnapshot: vi.fn(async () => ({
    workspaceSlugs: directoryTenants.map((row) => row.slug),
    verifiedDomains: (await repository.listVerifiedDomains()).map((row) => row.domain),
  })) };
  const logger = { error: vi.fn<(message: string) => void>() };
  const replica = () => buildCaddyDomainCheckApp(domains, workspace, config, { clock, buckets, directory, logger });
  const app = replica();
  return {
    app, replica, domains, workspace, buckets, directory, logger,
    advance: (milliseconds: number) => { time += milliseconds; },
    ask: (host: string) => app.request(`/internal/domain-check?domain=${encodeURIComponent(host)}`),
  };
};
const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
};
const flush = async () => { await vi.advanceTimersByTimeAsync(0); };

afterEach(() => { vi.useRealTimers(); });

describe('Caddy domain check', () => {
  it.each(['manual', 'vercel', 'dns'] as const)('expires a removed verified %s snapshot name within 60 seconds without extending it on hits', async (provider) => {
    const domain = tenantDomainFixture({
      ...verifiedDomain(), provider,
      ...(provider === 'dns' ? { ownershipToken: 'example-ownership-token', ownershipVerifiedAt: proofTime, routingVerifiedAt: proofTime } : {}),
    });
    const repository = createInMemoryTenantDomainRepository([domain]);
    const test = harness(repository);
    expect((await test.ask('SHOP.EXAMPLE.NET')).status).toBe(204);
    await repository.remove(tenant.id, domain.id);
    test.directory.readSnapshot.mockRejectedValue(new Error('unavailable'));
    test.advance(59_999);
    expect((await test.ask(domain.domain)).status).toBe(204);
    test.advance(1);
    expect((await test.ask(domain.domain)).status).toBe(404);
    expect(test.buckets.claim).toHaveBeenCalledTimes(1);
  });

  it.each(['manual', 'vercel', 'dns'] as const)('rejects a pending %s domain', async (provider) => {
    const domain = tenantDomainFixture({ ...verifiedDomain(), verified: false, provider });
    expect((await harness(createInMemoryTenantDomainRepository([domain])).ask(domain.domain)).status).toBe(404);
  });

  it('rejects an unverified single-name result even with a routing timestamp', async () => {
    const test = harness();
    test.domains.findByDomain.mockResolvedValue(tenantDomainFixture({ ...verifiedDomain(), verified: false, routingVerifiedAt: proofTime }));
    expect((await test.ask('shop.example.net')).status).toBe(404);
  });

  it.each([
    ['shop.example.net', singleTenantConfig, 'custom'],
    ['acme.example.com', multiTenantConfig, 'workspace'],
  ] as const)('keeps the absolute expiry of a single-name positive for %s', async (host, config, kind) => {
    const test = harness(undefined, config, budget(), []);
    if (kind === 'custom') test.domains.findByDomain.mockResolvedValue(verifiedDomain());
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
    test.advance(1);
    expect((await test.ask(host)).status).toBe(404);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('admits previously unasked known names and configured hosts after hostile traffic exhausts the shared allowance', async () => {
    const test = harness(createInMemoryTenantDomainRepository([verifiedDomain()]), multiTenantConfig);
    for (let index = 0; index < 140; index += 1) await test.ask(`unknown-${index}.example.net`);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(120);
    expect(test.buckets.claim).toHaveBeenCalledTimes(121);
    for (const host of ['shop.example.net', 'acme.example.com', 'together.example.com', 'example.com']) {
      expect((await test.ask(host)).status).toBe(204);
    }
    expect(test.workspace.findBySlug).not.toHaveBeenCalled();
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(120);
    expect(test.buckets.claim).toHaveBeenCalledTimes(121);
  });

  it('refreshes brand-new admissible names despite exhausted allowance and a cached negative', async () => {
    const repository = createInMemoryTenantDomainRepository();
    const workspaceRows: Tenant[] = [];
    const test = harness(repository, multiTenantConfig, budget(), workspaceRows);
    expect((await test.ask('shop.example.net')).status).toBe(404);
    for (let index = 0; index < 120; index += 1) await test.ask(`unknown-${index}.example.net`);
    await repository.insert(tenant.id, verifiedDomain());
    workspaceRows.push(tenant);
    expect((await test.ask('shop.example.net')).status).toBe(404);
    expect((await test.ask('acme.example.com')).status).toBe(404);
    test.advance(30_000);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    expect((await test.ask('acme.example.com')).status).toBe(204);
    expect(test.directory.readSnapshot).toHaveBeenCalledTimes(2);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(120);
  });

  it('admits a newly verified name through the single-name lookup before the next snapshot', async () => {
    const repository = createInMemoryTenantDomainRepository();
    const test = harness(repository);
    await test.ask('warm.example.net');
    await repository.insert(tenant.id, verifiedDomain());
    expect((await test.ask('shop.example.net')).status).toBe(204);
    expect(test.directory.readSnapshot).toHaveBeenCalledTimes(1);
  });

  it('rejects an older single-name answer that a newer snapshot without the name supersedes', async () => {
    vi.useFakeTimers();
    const test = harness();
    expect((await test.ask('warm.example.net')).status).toBe(404);
    test.advance(29_500);
    const read = deferred<ReturnType<typeof verifiedDomain> | null>();
    test.domains.findByDomain.mockImplementationOnce(() => read.promise);
    const answer = test.ask('shop.example.net');
    await flush();
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(2);
    test.advance(500);
    expect((await test.ask('other.example.net')).status).toBe(404);
    expect(test.directory.readSnapshot).toHaveBeenCalledTimes(2);
    test.advance(100);
    read.resolve(verifiedDomain());
    expect((await answer).status).toBe(404);
    expect((await test.ask('shop.example.net')).status).toBe(404);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(4);
  });

  it('admits a single-name answer that started after the newest snapshot read', async () => {
    vi.useFakeTimers();
    const test = harness();
    expect((await test.ask('warm.example.net')).status).toBe(404);
    test.advance(30_000);
    const snapshot = deferred<{ workspaceSlugs: string[]; verifiedDomains: string[] }>();
    test.directory.readSnapshot.mockImplementationOnce(() => snapshot.promise);
    test.domains.findByDomain.mockResolvedValue(verifiedDomain());
    const answer = test.ask('shop.example.net');
    await flush();
    test.advance(100);
    snapshot.resolve({ workspaceSlugs: [], verifiedDomains: [] });
    expect((await answer).status).toBe(204);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(2);
  });

  it('drops a cached positive observed before a newer snapshot that lacks the name', async () => {
    const test = harness();
    expect((await test.ask('warm.example.net')).status).toBe(404);
    test.advance(10_000);
    test.domains.findByDomain.mockResolvedValueOnce(verifiedDomain());
    expect((await test.ask('shop.example.net')).status).toBe(204);
    test.advance(19_999);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(2);
    test.advance(1);
    await test.ask('other.example.net');
    expect(test.directory.readSnapshot).toHaveBeenCalledTimes(2);
    expect((await test.ask('shop.example.net')).status).toBe(404);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['single-name', 'after', 404, 404],
    ['single-name', 'before', 204, 404],
    ['snapshot', 'after', 204, 204],
    ['snapshot', 'before', 204, 204],
  ] as const)('orders a %s read that starts first in the same millisecond and completes %s the snapshot installs', async (first, completes, answerStatus, nextStatus) => {
    vi.useFakeTimers();
    const test = harness();
    expect((await test.ask('warm.example.net')).status).toBe(404);
    test.advance(29_500);
    const claim = deferred<boolean>();
    test.buckets.claim.mockImplementationOnce(() => claim.promise);
    const answer = test.ask('shop.example.net');
    await flush();
    test.advance(500);
    const read = deferred<ReturnType<typeof verifiedDomain> | null>();
    test.domains.findByDomain.mockImplementationOnce(() => read.promise);
    const snapshot = deferred<{ workspaceSlugs: string[]; verifiedDomains: string[] }>();
    test.directory.readSnapshot.mockImplementationOnce(() => snapshot.promise);
    const startSingleName = async () => {
      claim.resolve(true);
      await flush();
      expect(test.domains.findByDomain).toHaveBeenLastCalledWith('shop.example.net');
    };
    const startSnapshot = async () => {
      const other = test.ask('other.example.net');
      await flush();
      expect(test.directory.readSnapshot).toHaveBeenCalledTimes(2);
      return { other };
    };
    if (first === 'single-name') await startSingleName();
    const { other } = await startSnapshot();
    if (first === 'snapshot') await startSingleName();
    const finishSingleName = async () => { read.resolve(verifiedDomain()); await flush(); };
    const install = async () => { snapshot.resolve({ workspaceSlugs: [], verifiedDomains: [] }); await flush(); };
    if (completes === 'before') await finishSingleName();
    await install();
    if (completes === 'after') await finishSingleName();
    expect((await answer).status).toBe(answerStatus);
    expect((await other).status).toBe(404);
    expect((await test.ask('shop.example.net')).status).toBe(nextStatus);
    const shopReads = test.domains.findByDomain.mock.calls.filter(([host]) => host === 'shop.example.net');
    expect(shopReads).toHaveLength(nextStatus === 404 ? 2 : 1);
    expect(test.logger.error).not.toHaveBeenCalled();
  });

  it('shares the unknown allowance across replicas without spending it on snapshot names', async () => {
    const test = harness(createInMemoryTenantDomainRepository([verifiedDomain()]));
    const second = test.replica();
    const askSecond = (host: string) => second.request(`/internal/domain-check?domain=${host}`);
    for (let index = 0; index < 124; index += 1) {
      await (index % 2 === 0 ? test.ask(`unknown-${index}.example.net`) : askSecond(`unknown-${index}.example.net`));
    }
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(120);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    expect((await askSecond('shop.example.net')).status).toBe(204);
    test.advance(60_000);
    await test.ask('fresh.example.net');
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(121);
  });

  it('reports limiter failures without hostnames and fails closed without poisoning known names', async () => {
    const test = harness(createInMemoryTenantDomainRepository([verifiedDomain()]));
    test.buckets.claim.mockRejectedValueOnce(new Error('database connection to private.example.net failed'));
    expect((await test.ask('unknown.example.net')).status).toBe(404);
    expect((await test.ask('another.example.net')).status).toBe(404);
    expect(test.buckets.claim).toHaveBeenCalledTimes(1);
    expect(test.logger.error.mock.calls).toEqual([['[certificate-admission] limiter claim failed']]);
    expect(test.domains.findByDomain).not.toHaveBeenCalled();
    expect((await test.ask('shop.example.net')).status).toBe(204);
  });

  it('reports lookup failures without hostnames and does not cache the failure', async () => {
    const test = harness();
    test.domains.findByDomain.mockRejectedValueOnce(new Error('failed for private.example.net'));
    expect((await test.ask('shop.example.net')).status).toBe(404);
    expect(test.logger.error.mock.calls).toEqual([['[certificate-admission] admission lookup failed']]);
    test.domains.findByDomain.mockResolvedValue(verifiedDomain());
    expect((await test.ask('shop.example.net')).status).toBe(204);
  });

  it('runs different misses concurrently and coalesces normalized requests for the same name', async () => {
    vi.useFakeTimers();
    const test = harness();
    const result = deferred<ReturnType<typeof verifiedDomain> | null>();
    test.domains.findByDomain.mockImplementationOnce(() => result.promise);
    const first = test.ask('SHOP.EXAMPLE.NET');
    const joined = test.ask('shop.example.net');
    await flush();
    test.domains.findByDomain.mockResolvedValue(tenantDomainFixture({ ...verifiedDomain(), domain: 'other.example.net' }));
    expect((await test.ask('other.example.net')).status).toBe(204);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(2);
    result.resolve(verifiedDomain());
    expect((await first).status).toBe(204);
    expect((await joined).status).toBe(204);
  });

  it('bounds four active and 32 queued names, releases slots at deadline, and discards late answers', async () => {
    vi.useFakeTimers();
    const test = harness();
    const late = deferred<ReturnType<typeof verifiedDomain> | null>();
    test.domains.findByDomain.mockImplementation(() => late.promise);
    const requests = Array.from({ length: 36 }, (_, index) => test.ask(`host-${index}.example.net`));
    await flush();
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(4);
    expect((await test.ask('overflow.example.net')).status).toBe(404);
    test.advance(2_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await Promise.all(requests)).every((response) => response.status === 404)).toBe(true);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(4);
    late.resolve(verifiedDomain());
    await flush();
    expect(test.logger.error).toHaveBeenCalledTimes(36);
    test.domains.findByDomain.mockResolvedValue(null);
    expect((await test.ask('host-0.example.net')).status).toBe(404);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(5);
  });

  it('bounds cold-snapshot waiters before any lookup and coalesces their same-name requests', async () => {
    vi.useFakeTimers();
    const test = harness();
    const snapshot = deferred<{ workspaceSlugs: string[]; verifiedDomains: string[] }>();
    test.directory.readSnapshot.mockImplementationOnce(() => snapshot.promise);
    const requests = Array.from({ length: 36 }, (_, index) => test.ask(`known-${index}.example.net`));
    const joined = test.ask('KNOWN-0.EXAMPLE.NET');
    await flush();
    expect((await test.ask('overflow.example.net')).status).toBe(404);
    expect(test.directory.readSnapshot).toHaveBeenCalledTimes(1);
    expect(test.buckets.claim).not.toHaveBeenCalled();
    snapshot.resolve({ workspaceSlugs: [], verifiedDomains: [
      ...Array.from({ length: 36 }, (_, index) => `known-${index}.example.net`), 'overflow.example.net',
    ] });
    expect((await Promise.all(requests)).every((response) => response.status === 204)).toBe(true);
    expect((await joined).status).toBe(204);
    expect((await test.ask('overflow.example.net')).status).toBe(204);
    expect(test.domains.findByDomain).not.toHaveBeenCalled();
    expect(test.buckets.claim).not.toHaveBeenCalled();
  });

  it('starts a queued name when a different active lookup finishes', async () => {
    vi.useFakeTimers();
    const test = harness();
    const release = deferred<ReturnType<typeof verifiedDomain> | null>();
    for (let index = 0; index < 4; index += 1) test.domains.findByDomain.mockImplementationOnce(() => release.promise);
    const requests = Array.from({ length: 4 }, (_, index) => test.ask(`host-${index}.example.net`));
    const queued = test.ask('shop.example.net');
    await flush();
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(4);
    test.domains.findByDomain.mockResolvedValue(verifiedDomain());
    release.resolve(null);
    await Promise.all(requests);
    expect((await queued).status).toBe(204);
  });

  it('rejects a lookup that resolves after its clock deadline before the timer callback runs', async () => {
    vi.useFakeTimers();
    const test = harness();
    const late = deferred<ReturnType<typeof verifiedDomain> | null>();
    test.domains.findByDomain.mockImplementationOnce(() => late.promise);
    const answer = test.ask('shop.example.net');
    await flush();
    test.advance(2_000);
    late.resolve(verifiedDomain());
    expect((await answer).status).toBe(404);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(test.logger.error.mock.calls).toEqual([['[certificate-admission] admission request timed out during lookup']]);
    expect((await test.ask('shop.example.net')).status).toBe(404);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(2);
  });

  it('deadlines a stalled limiter with one report, suppresses its window and never starts its late lookup', async () => {
    vi.useFakeTimers();
    const test = harness();
    const claim = deferred<boolean>();
    test.buckets.claim.mockImplementationOnce(() => claim.promise);
    const answer = test.ask('shop.example.net');
    await flush();
    test.advance(2_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await answer).status).toBe(404);
    claim.resolve(true);
    await flush();
    expect(test.domains.findByDomain).not.toHaveBeenCalled();
    expect(test.logger.error.mock.calls).toEqual([['[certificate-admission] admission request timed out during claim']]);
    expect((await test.ask('another.example.net')).status).toBe(404);
    expect(test.buckets.claim).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['before', 1_999, false, []],
    ['at', 2_000, false, ['[certificate-admission] admission request timed out during claim']],
    ['after', 2_000, true, ['[certificate-admission] admission request timed out during claim']],
  ] as const)('suppresses the window for a denied claim that completes %s the deadline', async (_, elapsed, timerFires, logs) => {
    vi.useFakeTimers();
    const test = harness();
    const claim = deferred<boolean>();
    test.buckets.claim.mockImplementationOnce(() => claim.promise);
    const answer = test.ask('shop.example.net');
    await flush();
    test.advance(elapsed);
    if (timerFires) await vi.advanceTimersByTimeAsync(2_000);
    claim.resolve(false);
    expect((await answer).status).toBe(404);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(test.logger.error.mock.calls).toEqual(logs.map((line) => [line]));
    expect((await test.ask('another.example.net')).status).toBe(404);
    expect(test.buckets.claim).toHaveBeenCalledTimes(1);
    test.advance(60_000);
    await test.ask('fresh.example.net');
    expect(test.buckets.claim).toHaveBeenCalledTimes(2);
  });

  it('expires stale snapshots after refresh failure, reports it, and rate-bounds retries', async () => {
    const test = harness(createInMemoryTenantDomainRepository([verifiedDomain()]));
    expect((await test.ask('shop.example.net')).status).toBe(204);
    test.directory.readSnapshot.mockRejectedValue(new Error('private.example.net'));
    test.buckets.claim.mockResolvedValue(false);
    test.advance(30_000);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    await test.ask('another.example.net');
    expect(test.directory.readSnapshot).toHaveBeenCalledTimes(2);
    test.advance(30_000);
    expect((await test.ask('shop.example.net')).status).toBe(404);
    expect(test.logger.error.mock.calls).toEqual([
      ['[certificate-admission] snapshot refresh failed'], ['[certificate-admission] snapshot refresh failed'],
    ]);
  });

  it('deadlines a snapshot read, rejects its late result, and anchors freshness to the read start', async () => {
    vi.useFakeTimers();
    const test = harness();
    const late = deferred<{ workspaceSlugs: string[]; verifiedDomains: string[] }>();
    test.directory.readSnapshot.mockImplementationOnce(() => late.promise);
    test.buckets.claim.mockResolvedValue(false);
    const request = test.ask('shop.example.net');
    await flush();
    test.advance(2_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await request).status).toBe(404);
    late.resolve({ workspaceSlugs: [], verifiedDomains: ['shop.example.net'] });
    await flush();
    expect((await test.ask('shop.example.net')).status).toBe(404);
    expect(test.directory.readSnapshot).toHaveBeenCalledTimes(1);
  });

  it('never extends snapshot freshness by its read duration', async () => {
    vi.useFakeTimers();
    const test = harness();
    const result = deferred<{ workspaceSlugs: string[]; verifiedDomains: string[] }>();
    test.directory.readSnapshot.mockImplementationOnce(() => result.promise);
    const request = test.ask('shop.example.net');
    await flush();
    test.advance(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    result.resolve({ workspaceSlugs: [], verifiedDomains: ['shop.example.net'] });
    expect((await request).status).toBe(204);
    test.directory.readSnapshot.mockRejectedValue(new Error('unavailable'));
    test.buckets.claim.mockResolvedValue(false);
    test.advance(59_000);
    expect((await test.ask('shop.example.net')).status).toBe(404);
  });

  it.each([false, true])('bounds the %s-answer cache to 512 entries independently', async (verified) => {
    const test = harness();
    test.buckets.claim.mockResolvedValue(true);
    test.domains.findByDomain.mockImplementation(async (domain) => tenantDomainFixture({ ...verifiedDomain(), domain, verified }));
    for (let index = 0; index < 513; index += 1) await test.ask(`host-${index}.example.net`);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(513);
    await test.ask('host-512.example.net');
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(513);
    await test.ask('host-0.example.net');
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(514);
  });

  it('keeps a single-name positive when negative traffic fills its independent cache', async () => {
    const test = harness();
    test.buckets.claim.mockResolvedValue(true);
    test.domains.findByDomain.mockResolvedValueOnce(verifiedDomain());
    expect((await test.ask('shop.example.net')).status).toBe(204);
    for (let index = 0; index < 513; index += 1) await test.ask(`unknown-${index}.example.net`);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(514);
  });

  it('keeps a negative when positive names fill their independent cache', async () => {
    const test = harness();
    test.buckets.claim.mockResolvedValue(true);
    expect((await test.ask('missing.example.net')).status).toBe(404);
    test.domains.findByDomain.mockImplementation(async (domain) => tenantDomainFixture({ ...verifiedDomain(), domain }));
    for (let index = 0; index < 513; index += 1) await test.ask(`known-${index}.example.net`);
    expect((await test.ask('missing.example.net')).status).toBe(404);
    expect(test.domains.findByDomain).toHaveBeenCalledTimes(514);
  });

  it('retries a synchronously failed snapshot after the refresh interval', async () => {
    const test = harness();
    test.directory.readSnapshot.mockImplementationOnce(() => { throw new Error('unavailable'); });
    test.buckets.claim.mockResolvedValue(false);
    expect((await test.ask('shop.example.net')).status).toBe(404);
    test.directory.readSnapshot.mockResolvedValue({ workspaceSlugs: [], verifiedDomains: ['shop.example.net'] });
    test.advance(30_000);
    expect((await test.ask('shop.example.net')).status).toBe(204);
    expect(test.directory.readSnapshot).toHaveBeenCalledTimes(2);
    expect(test.logger.error).toHaveBeenCalledWith('[certificate-admission] snapshot refresh failed');
  });

  it('does not admit workspace names in single-tenant mode', async () => {
    const test = harness();
    expect((await test.ask('acme.community.example.com')).status).toBe(404);
    expect(test.workspace.findBySlug).not.toHaveBeenCalled();
  });

  it('keeps configured hosts independent of every database read', async () => {
    const test = harness(undefined, multiTenantConfig);
    expect((await test.ask('example.com')).status).toBe(204);
    expect((await test.ask('together.example.com')).status).toBe(204);
    expect(test.directory.readSnapshot).not.toHaveBeenCalled();
    expect(test.buckets.claim).not.toHaveBeenCalled();
  });

  it('allows only existing one-level workspace subdomains', async () => {
    const test = harness(undefined, multiTenantConfig);
    expect((await test.ask('acme.example.com')).status).toBe(204);
    expect((await test.ask('unknown.example.com')).status).toBe(404);
    expect((await test.ask('nested.acme.example.com')).status).toBe(404);
  });

  it('does not expose the ask response on other paths', async () => {
    expect((await harness().app.request('/.well-known/together-domain-check?domain=community.example.com')).status).toBe(404);
  });

  it.each([undefined, 'https://courses.example.com', 'a'.repeat(254)])('rejects missing and malformed hostnames: %s', async (host) => {
    const test = harness();
    const response = host === undefined ? await test.app.request('/internal/domain-check') : await test.ask(host);
    expect(response.status).toBe(400);
    expect(test.directory.readSnapshot).not.toHaveBeenCalled();
    expect(test.domains.findByDomain).not.toHaveBeenCalled();
    expect(test.buckets.claim).not.toHaveBeenCalled();
  });
});
