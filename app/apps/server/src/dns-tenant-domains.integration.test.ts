import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { BETTER_AUTH_PASSWORD_SIGN_IN_PATH, BETTER_AUTH_SIGN_UP_PATH } from '#adapters/auth/create-auth.js';
import { createDnsDomainProvisioner } from '#adapters/domains/dns.js';
import { createPublicRateLimitRepository } from '#adapters/db/repositories.js';
import { tenantAdmins, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { API_PATHS, TENANT_HEADER, envelopeSchema, tenantRoutingOutputSchema } from '#core/contract/index.js';
import { DOMAIN_ROUTING_CHECK_PATH } from '#core/domain/domain-routing-challenge.js';
import { ok } from '#core/domain/result.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';
import { buildApp } from './app.js';
import { buildCaddyDomainCheckApp } from './caddy-domain-check.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const base = 'http://localhost:48730';
const ownerOrigin = 'http://acme.localhost:48730';
const foreignOrigin = 'http://studio.localhost:48730';
const host = 'shop.example.net';
const routingKey = 'synthetic-routing-key-'.repeat(2);
const cronKey = 'synthetic-scheduler-key-'.repeat(2);
const fixedTime = '2026-09-10T12:00:00.000Z';
const retiredTime = '2026-09-09T12:00:00.000Z';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
let app: ReturnType<typeof buildApp>;
let ownerBearer: string;
let foreignBearer: string;

const createSession = async (slug: string, address: string): Promise<string> => {
  const email = `${slug}@example.net`;
  const password = 'synthetic-domain-session-password';
  const headers = { host: 'localhost:48730', origin: base, 'content-type': 'application/json', 'x-test-client-ip': address };
  const signup = await app.request(`${base}${BETTER_AUTH_SIGN_UP_PATH}`, { method: 'POST', headers, body: JSON.stringify({ email, password, name: slug }) });
  expect(signup.status).toBe(200);
  const { user: { id } } = z.object({ user: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]+$/) }) }).parse(await signup.json());
  await database.db.execute(`update "user" set email_verified = true where id = '${id}'`);
  await database.db.insert(tenantAdmins).values({ id: `${slug}-owner`, tenantId: slug, userId: id, role: 'owner' });
  const signin = await app.request(`${base}${BETTER_AUTH_PASSWORD_SIGN_IN_PATH}`, { method: 'POST', headers, body: JSON.stringify({ email, password }) });
  expect(signin.status).toBe(200);
  return z.object({ token: z.string().min(1) }).parse(await signin.json()).token;
};

const ownerAction = (path: string, domain = host, origin = ownerOrigin, bearer = ownerBearer) => app.request(`${origin}${path}`, {
  method: 'POST', headers: { host: new URL(origin).host, origin, authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
  body: JSON.stringify({ domain }),
});
const readRouting = (target: ReturnType<typeof buildApp>, domain: string, header?: string) => target.request(API_PATHS.tenantRouting, {
  headers: { host: domain, authorization: `Bearer ${ownerBearer}`, ...(header === undefined ? {} : { [TENANT_HEADER]: header }) },
});
const getRouting = async (response: Response) => {
  expect(response.status).toBe(200);
  const body = envelopeSchema(tenantRoutingOutputSchema).parse(await response.json());
  if (!body.ok) throw new Error('Expected successful tenant routing');
  return body.data.routing;
};
const caddyAsk = (domain: string) => buildCaddyDomainCheckApp(deps.tenantDomains, deps.tenants, {
  appBaseUrl: base, baseDomain: 'localhost', singleTenantMode: false,
}, { clock: deps.clock, buckets: deps.rateLimitBuckets, directory: deps.certificateAdmission.directory, logger: deps.logger }).request(`/internal/domain-check?domain=${domain}`);
const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((settle) => { resolve = settle; });
  return { promise, resolve };
};

beforeAll(async () => {
  database = await createTestDatabase('together_dns_adapter_it', z.string().url().parse(process.env['DATABASE_URL']));
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: base,
    APP_BASE_DOMAIN: 'localhost', AUTH_TRUSTED_PROXY_HEADER: 'x-test-client-ip',
    DOMAIN_PROVISIONER: 'dns', DOMAIN_CHECK_SECRET: routingKey, APP_CUSTOM_DOMAIN_TARGET: 'EDGE.EXAMPLE.ORG.', CRON_SECRET: cronKey,
  }), { db: database.db, clock: { nowIso: () => fixedTime } });
  app = buildApp(deps);
  await database.db.insert(tenants).values([
    { id: 'acme', slug: 'acme', name: 'Workspace', createdAt: fixedTime },
    { id: 'studio', slug: 'studio', name: 'Other workspace', createdAt: fixedTime },
  ]);
  ownerBearer = await createSession('acme', '192.0.2.1');
  foreignBearer = await createSession('studio', '192.0.2.2');
});

afterAll(async () => {
  vi.restoreAllMocks();
  await database?.close();
});

describe('DNS domain lifecycle at the server boundary', () => {
  it('offers renewal through GET routing with six expired reservations', async () => {
    await database.db.insert(tenants).values({ id: 'capacity', slug: 'capacity', name: 'Capacity workspace', createdAt: fixedTime });
    const bearer = await createSession('capacity', '192.0.2.3');
    for (let index = 0; index < 6; index += 1) {
      await deps.tenantDomains.insert('capacity', tenantDomainFixture({ id: `capacity-${String(index)}`, tenantId: 'capacity',
        domain: `capacity-${String(index)}.example.net`, createdAt: '2026-08-01T00:00:00.000Z' }));
    }
    const response = await app.request(`http://capacity.localhost:48730${API_PATHS.tenantRouting}`, {
      headers: { host: 'capacity.localhost:48730', authorization: `Bearer ${bearer}` },
    });
    expect((await getRouting(response)).canAddCustomDomain).toBe(true);
    await database.db.execute("delete from tenants where id = 'capacity'");
  });

  it('keeps the public signer independent of tenant, session and scheduler state', async () => {
    expect(deps.domainRoutingCheckSecret).toBe(routingKey);
    expect(deps.domainCheckSecret).toBe(cronKey);
    const tenantRead = vi.spyOn(deps.tenantDomains, 'findAnyByDomain');
    const lookup = vi.spyOn(deps.tenants, 'findBySlug');
    const path = `${DOMAIN_ROUTING_CHECK_PATH}?nonce=${'ab'.repeat(16)}`;
    const headers = { host: 'unknown.example.net', 'x-test-client-ip': '192.0.2.1', [TENANT_HEADER]: 'studio',
      'x-forwarded-host': 'ignored.example.net', cookie: 'together.impersonation=synthetic-cookie' };
    const response = await app.request(path, { headers });
    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/^[a-f0-9]{64}$/);
    expect(tenantRead).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
    const withoutSigner = { ...deps, domainRoutingCheckSecret: undefined };
    expect((await buildApp({ ...withoutSigner, domainProvisioner: { ...deps.domainProvisioner, provider: 'manual' } })
      .request(path, { headers })).status).toBe(404);
    expect((await buildApp({ ...deps, domainProvisioner: { ...deps.domainProvisioner, provider: 'vercel' } })
      .request(path, { headers })).status).toBe(404);
    tenantRead.mockRestore();
    lookup.mockRestore();
  });

  it('requires both fresh proofs, commits one winner, keeps other provider rows, and removes only the owned row', async () => {
    let publishTxt = false;
    let reachesEdge = false;
    const fakeDns = createDnsDomainProvisioner({ target: deps.customDomainTarget, secret: routingKey,
      dns: { apex: async () => false, ownership: async () => publishTxt ? 'match' : 'missing',
        routingAddress: async () => ({ kind: 'address', address: '192.0.2.1' }) },
      http: async (_address, authority, nonce) => {
        if (!reachesEdge) return Buffer.from('synthetic-ownership-token');
        const response = await app.request(`${DOMAIN_ROUTING_CHECK_PATH}?nonce=${nonce}`, { headers: {
          host: authority, 'x-test-client-ip': '192.0.2.1',
        } });
        return response.status === 200 ? Buffer.from(await response.text()) : null;
      },
    });
    vi.spyOn(deps.domainProvisioner, 'add').mockImplementation(fakeDns.add);
    const verify = vi.spyOn(deps.domainProvisioner, 'verify').mockImplementation(fakeDns.verify);
    const status = vi.spyOn(deps.domainProvisioner, 'status');
    const remove = vi.spyOn(deps.domainProvisioner, 'remove');
    const legacy = tenantDomainFixture({ id: 'older-manual', domain: 'legacy.example.net', tenantId: 'acme', createdAt: retiredTime });
    const second = tenantDomainFixture({ id: 'other-dns', domain: 'other.example.net', tenantId: 'studio', provider: 'dns', ownershipToken: 'example-other-token' });
    await deps.tenantDomains.insert('acme', legacy);
    await deps.tenantDomains.insert('studio', second);
    const added = await getRouting(await ownerAction(API_PATHS.tenantDomainAdd, ' HTTPS://SHOP.EXAMPLE.NET.:80/settings '));
    expect(added.customDomains.find((row) => row.domain === host)).toMatchObject({ verified: false, status: 'pending-dns',
      records: [{ type: 'CNAME', value: 'edge.example.org' }, { type: 'TXT', name: `_together.${host}` }],
    });
    const original = await deps.tenantDomains.findAnyByDomain(host);
    if (original?.ownershipToken === null || original === null) throw new Error('Expected the persisted DNS row');
    expect(original.ownershipToken).toMatch(/^[a-zA-Z0-9_-]{43}$/);
    expect(JSON.stringify(added)).not.toContain('ownershipToken');
    expect(original.ownershipVerifiedAt).toBeNull();
    expect((await deps.tenantDomains.listOldestPendingPerTenant(25, ['dns'])).map((row) => row.id).sort()).toEqual([original.id, second.id].sort());
    expect((await deps.tenantDomains.listOldestPendingPerTenant(25, ['manual', 'vercel'])).map((row) => row.id)).toEqual([legacy.id]);
    expect(await deps.tenantDomains.patch('acme', original.id, { lastError: 'ignored' })).toBeNull();
    expect(await deps.tenantDomains.patch('acme', original.id, { lastError: 'ignored' }, { provider: 'dns', ownershipToken: 'wrong-token' })).toBeNull();
    await expect(database.db.execute(`update tenant_domains set routing_verified_at = '${fixedTime}' where domain = '${host}'`))
      .rejects.toMatchObject({ cause: { constraint: 'tenant_domains_dns_proofs_check' } });
    expect((await ownerAction(API_PATHS.tenantDomainCheck, host, foreignOrigin, foreignBearer)).status).toBe(404);
    expect((await ownerAction(API_PATHS.tenantDomainRemove, host, foreignOrigin, foreignBearer)).status).toBe(404);
    expect(verify).not.toHaveBeenCalled();
    expect((await readRouting(app, host, 'acme')).status).toBe(404);
    expect((await caddyAsk(host)).status).toBe(404);

    const empty = await getRouting(await ownerAction(API_PATHS.tenantDomainCheck));
    expect(empty.customDomains.find((row) => row.domain === host)).toMatchObject({ verified: false, lastError: 'Publish the TXT record shown below.' });
    publishTxt = true;
    const partial = await getRouting(await ownerAction(API_PATHS.tenantDomainCheck));
    expect(partial.customDomains.find((row) => row.domain === host)).toMatchObject({ verified: false, status: 'pending-dns',
      records: [{ status: 'pending' }, { status: 'verified' }], lastError: expect.stringContaining('HTTP routing check'),
    });
    expect(await deps.tenantDomains.findAnyByDomain(host)).toMatchObject({ ownershipVerifiedAt: fixedTime, routingVerifiedAt: null, providerVerified: false });
    expect((await readRouting(app, host, 'acme')).status).toBe(404);
    expect((await caddyAsk(host)).status).toBe(404);

    await deps.tenantDomains.remove('studio', second.id);
    const lateEntered = deferred();
    const lateReleased = deferred();
    verify.mockImplementationOnce(async () => {
      lateEntered.resolve();
      await lateReleased.promise;
      return ok({ records: [], verification: original.verification, verified: false, misconfigured: true,
        dnsProof: { ownership: false, routing: false, pendingMessage: 'Publish the TXT record shown below.' } });
    });
    const late = ownerAction(API_PATHS.tenantDomainCheck);
    await lateEntered.promise;
    reachesEdge = true;
    try {
      expect((await app.request(API_PATHS.tenantDomainDispatch, { headers: { authorization: `Bearer ${routingKey}` } })).status).toBe(401);
      const cron = await app.request(API_PATHS.tenantDomainDispatch, { headers: { authorization: `Bearer ${cronKey}` } });
      expect(cron.status).toBe(200);
      expect(await cron.json()).toMatchObject({ ok: true, data: { checked: 1, verified: 1, failed: 0 } });
    } finally {
      lateReleased.resolve();
    }
    const active = await getRouting(await late);
    expect(active.customDomains.find((row) => row.domain === host)).toMatchObject({ verified: true, lastError: null,
      records: [{ status: 'verified' }, { status: 'verified' }],
    });
    expect(active.storageCorsOrigins).toContain(`https://${host}`);
    expect(await deps.tenantDomains.findByDomain(host)).toMatchObject({ records: original.records, ownershipVerifiedAt: fixedTime,
      routingVerifiedAt: fixedTime, verifiedAt: fixedTime, lastCheckedAt: fixedTime, providerVerified: true, lastError: null });
    expect(await database.db.query.tenantDomainEvents.findMany({ where: (event, { eq }) => eq(event.kind, 'domain_verified') })).toHaveLength(1);
    expect(await database.db.query.notifications.findMany({ where: (notice, { eq }) => eq(notice.kind, 'tenant-domain-verified') })).toHaveLength(1);
    expect(await deps.tenantDomains.findAnyByDomain(legacy.domain)).toMatchObject({ verified: false, lastCheckedAt: null });
    expect(status).not.toHaveBeenCalled();
    const count = verify.mock.calls.length;
    await getRouting(await ownerAction(API_PATHS.tenantDomainCheck));
    expect(verify).toHaveBeenCalledTimes(count);
    expect((await readRouting(app, host)).status).toBe(200);
    expect((await caddyAsk(host)).status).toBe(204);
    await database.db.execute("update tenants set status = 'suspended' where id = 'acme'");
    expect((await readRouting(app, host)).status).toBe(404);
    expect((await caddyAsk(host)).status).toBe(204);
    await database.db.execute("update tenants set status = 'active' where id = 'acme'");

    expect((await ownerAction(API_PATHS.tenantDomainRemove)).status).toBe(200);
    expect(remove).not.toHaveBeenCalled();
    expect(await deps.tenantDomains.findAnyByDomain(host)).toBeNull();
    expect((await caddyAsk(host)).status).toBe(404);
    expect((await readRouting(app, host)).status).toBe(403);
    await getRouting(await ownerAction(API_PATHS.tenantDomainAdd));
    const replacement = await deps.tenantDomains.findAnyByDomain(host);
    expect(replacement?.ownershipToken).not.toBe(original.ownershipToken);
    expect(await deps.tenantDomains.patch('acme', original.id, { lastCheckedAt: fixedTime },
      { provider: 'dns', ownershipToken: original.ownershipToken })).toBeNull();
    expect(replacement?.lastCheckedAt).toBeNull();
  }, 30_000);

  it('shares the PostgreSQL unknown allowance while refreshing new and removed admissible names on both replicas', async () => {
    let time = Date.parse('2026-09-11T12:00:00.000Z');
    const clock = { nowIso: () => new Date(time).toISOString() };
    const domain = tenantDomainFixture({ id: 'shared-admission', tenantId: 'studio', domain: 'cached.example.net', verified: true, verifiedAt: fixedTime });
    const newlyVerified = tenantDomainFixture({ id: 'new-admission', tenantId: 'studio', domain: 'new.example.net', verified: true, verifiedAt: fixedTime });
    await deps.tenantDomains.insert('studio', domain);
    const domains = { findByDomain: vi.fn(deps.tenantDomains.findByDomain) };
    const config = { appBaseUrl: base, baseDomain: 'localhost', singleTenantMode: false };
    const common = { clock, directory: deps.certificateAdmission.directory, logger: deps.logger };
    const first = buildCaddyDomainCheckApp(domains, deps.tenants, config, { ...common, buckets: deps.rateLimitBuckets });
    const second = buildCaddyDomainCheckApp(domains, deps.tenants, config, { ...common, buckets: createPublicRateLimitRepository(database.db) });
    const ask = (replica: typeof first, name: string) => replica.request(`/internal/domain-check?domain=${name}`);
    for (let index = 0; index < 124; index += 1) {
      expect((await ask(index % 2 === 0 ? first : second, `unknown-${index}.example.net`)).status).toBe(404);
    }
    expect(domains.findByDomain).toHaveBeenCalledTimes(120);
    for (const replica of [first, second]) {
      expect((await ask(replica, domain.domain)).status).toBe(204);
      expect((await ask(replica, 'acme.localhost')).status).toBe(204);
      expect((await ask(replica, 'localhost')).status).toBe(204);
      expect((await ask(replica, newlyVerified.domain)).status).toBe(404);
    }
    await deps.tenantDomains.insert('studio', newlyVerified);
    await deps.tenantDomains.remove('studio', domain.id);
    time += 30_000;
    for (const replica of [first, second]) {
      expect((await ask(replica, newlyVerified.domain)).status).toBe(204);
      expect((await ask(replica, domain.domain)).status).toBe(404);
    }
    expect(domains.findByDomain).toHaveBeenCalledTimes(120);
    await database.db.execute("update tenant_domains set verified = false where id = 'new-admission'");
    time += 60_000;
    for (const replica of [first, second]) {
      expect((await ask(replica, newlyVerified.domain)).status).toBe(404);
      expect((await ask(replica, domain.domain)).status).toBe(404);
    }
    expect(domains.findByDomain).toHaveBeenCalledTimes(124);
  });

  it('completes three different domain additions through two host-operation slots', async () => {
    const names = ['first.parallel.example.net', 'second.parallel.example.net', 'third.parallel.example.net'];
    const entered: string[] = [];
    const firstTwoEntered = deferred();
    const thirdRequested = deferred();
    const release = deferred();
    const requests: ReturnType<typeof ownerAction>[] = [];
    const originalAdd = deps.domainProvisioner.add;
    const originalLock = deps.tenantDomains.withHostLock;
    const OriginalClient = pg.Client;
    let connections = 0;
    let locks = 0;
    class CountingClient extends OriginalClient {
      constructor(config?: pg.ClientConfig | string) { super(config); connections += 1; }
    }
    pg.Client = CountingClient;
    deps.domainProvisioner.add = async (name) => {
      entered.push(name);
      if (entered.length === 2) firstTwoEntered.resolve();
      await release.promise;
      return ok({ verified: false, ownershipToken: `synthetic-token-${name}`, verification: [], records: [] });
    };
    deps.tenantDomains.withHostLock = async (name, operation, commit) => {
      if (++locks === 3) thirdRequested.resolve();
      return originalLock(name, operation, commit);
    };
    try {
      for (const name of names.slice(0, 2)) requests.push(ownerAction(API_PATHS.tenantDomainAdd, name));
      await Promise.race([firstTwoEntered.promise, Promise.all(requests).then(() => { throw new Error('Host operations did not reach their barrier'); })]);
      requests.push(ownerAction(API_PATHS.tenantDomainAdd, names[2]));
      await thirdRequested.promise;
      expect(connections).toBe(2);
      expect(entered).toHaveLength(2);
      expect(entered).not.toContain(names[2]);
      release.resolve();
      for (const response of await Promise.all(requests)) expect(response.status).toBe(200);
      expect(connections).toBe(3);
      expect(entered.toSorted()).toEqual(names.toSorted());
      for (const name of names) expect(await deps.tenantDomains.findAnyByDomain(name)).toMatchObject({ tenantId: 'acme', verified: false });
    } finally {
      release.resolve();
      await Promise.allSettled(requests);
      deps.domainProvisioner.add = originalAdd;
      deps.tenantDomains.withHostLock = originalLock;
      pg.Client = OriginalClient;
    }
  });
});
