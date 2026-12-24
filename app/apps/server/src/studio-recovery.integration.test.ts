import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { BETTER_AUTH_PASSWORD_SIGN_IN_PATH, BETTER_AUTH_SIGN_UP_PATH } from '#adapters/auth/create-auth.js';
import { tenantAdmins, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { createDnsDomainProvisioner } from '#adapters/domains/dns.js';
import { API_PATHS, envelopeSchema, publicSurfacesOutputSchema } from '#core/contract/index.js';
import { DOMAIN_ROUTING_CHECK_PATH } from '#core/domain/domain-routing-challenge.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const base = 'http://localhost:48730';
const platformHost = 'acme.localhost:48730';
const studioHost = 'studio.example.net';
const routingKey = 'synthetic-routing-key-'.repeat(2);
const cronKey = 'synthetic-scheduler-key-'.repeat(2);
const start = Date.parse('2026-12-24T00:00:00.000Z');

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
let app: ReturnType<typeof buildApp>;
let now = start;
let studioAnswers = true;

const runScheduledCheck = async () => {
  now += 15 * 60_000;
  const response = await app.request(API_PATHS.tenantDomainDispatch, { headers: { authorization: `Bearer ${cronKey}` } });
  expect(response.status).toBe(200);
  return z.object({ data: z.object({ studioOverrides: z.unknown() }) }).parse(await response.json()).data.studioOverrides;
};
const openPanel = (host: string) => app.request(`http://${host}/panel`, { headers: { host } });
const surfaceMap = async (host: string) => {
  const body = envelopeSchema(publicSurfacesOutputSchema).parse(
    await (await app.request(`http://${host}${API_PATHS.publicSurfaces}`, { headers: { host } })).json(),
  );
  if (!body.ok) throw new Error('Expected a surface map');
  return body.data;
};

beforeAll(async () => {
  database = await createTestDatabase('together_studio_recovery_it', z.string().url().parse(process.env['DATABASE_URL']));
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: base,
    APP_BASE_DOMAIN: 'localhost', AUTH_TRUSTED_PROXY_HEADER: 'x-test-client-ip',
    DOMAIN_PROVISIONER: 'dns', DOMAIN_CHECK_SECRET: routingKey, APP_CUSTOM_DOMAIN_TARGET: 'edge.example.org', CRON_SECRET: cronKey,
  }), { db: database.db, clock: { nowIso: () => new Date(now).toISOString() } });
  app = buildApp(deps);
  const fakeDns = createDnsDomainProvisioner({
    target: 'edge.example.org', secret: routingKey,
    dns: { apex: async () => false, ownership: async () => 'missing', routingAddress: async () => ({ kind: 'address', address: '192.0.2.1' }) },
    http: async (_address, authority, nonce) => {
      if (!studioAnswers) return null;
      const response = await app.request(`${DOMAIN_ROUTING_CHECK_PATH}?nonce=${nonce}`, { headers: { host: authority, 'x-test-client-ip': '192.0.2.1' } });
      return Buffer.from(await response.text());
    },
  });
  if (fakeDns.reaches === undefined) throw new Error('Expected the DNS provisioner to check reachability');
  vi.spyOn(deps.domainProvisioner, 'reaches').mockImplementation(fakeDns.reaches);
  const verifiedAt = new Date(start).toISOString();
  await database.db.insert(tenants).values({ id: 'acme', slug: 'acme', name: 'Workspace', createdAt: verifiedAt });
  await deps.tenantDomains.insert('acme', tenantDomainFixture({
    id: 'd-studio', tenantId: 'acme', domain: studioHost, provider: 'dns', ownershipToken: 'example-token', verified: true, providerVerified: true,
    ownershipVerifiedAt: verifiedAt, routingVerifiedAt: verifiedAt, verifiedAt, createdAt: verifiedAt,
  }));
  await deps.surfaceAssignments.replace('acme', [{ role: 'studio', domainId: 'd-studio' }], { id: 'seed', actorUserId: null, at: verifiedAt });
});

afterAll(async () => {
  vi.restoreAllMocks();
  await database?.close();
});

describe('Studio recovery in the composed server', () => {
  it('serves the panel on the platform subdomain while the Studio host fails and redirects again once it answers', async () => {
    const domainRow = await deps.tenantDomains.findAnyByDomain(studioHost);
    expect(await runScheduledCheck()).toEqual({ checked: 1, unreachable: 0 });
    const healthy = await openPanel(platformHost);
    expect(healthy.status).toBe(302);
    expect(new URL(healthy.headers.get('location') ?? '').hostname).toBe(studioHost);
    expect(await surfaceMap(platformHost)).not.toHaveProperty('unreachableStudioOrigin');

    studioAnswers = false;
    expect(await runScheduledCheck()).toEqual({ checked: 1, unreachable: 1 });
    expect((await openPanel(platformHost)).headers.get('location')).toBeNull();
    const recovering = await surfaceMap(platformHost);
    expect(recovering.surfaces).toContain('studio');
    expect(new URL(recovering.unreachableStudioOrigin ?? '').hostname).toBe(studioHost);
    expect(await deps.tenantDomains.findAnyByDomain(studioHost)).toEqual(domainRow);

    studioAnswers = true;
    expect(await runScheduledCheck()).toEqual({ checked: 1, unreachable: 0 });
    expect((await openPanel(platformHost)).status).toBe(302);
    expect(await surfaceMap(platformHost)).not.toHaveProperty('unreachableStudioOrigin');
  });

  it('lets the owner sign in on the platform subdomain and move Studio off the failing host', async () => {
    const headers = { host: platformHost, origin: `http://${platformHost}`, 'content-type': 'application/json', 'x-test-client-ip': '192.0.2.1' };
    const credentials = { email: 'owner@example.net', password: 'synthetic-owner-password' };
    const signUp = await app.request(`http://${platformHost}${BETTER_AUTH_SIGN_UP_PATH}`, { method: 'POST', headers, body: JSON.stringify({ ...credentials, name: 'Owner' }) });
    const { user } = z.object({ user: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]+$/) }) }).parse(await signUp.json());
    await database.db.execute(`update "user" set email_verified = true where id = '${user.id}'`);
    await database.db.insert(tenantAdmins).values({ id: 'acme-owner', tenantId: 'acme', userId: user.id, role: 'owner' });
    studioAnswers = false;
    await runScheduledCheck();

    const signIn = await app.request(`http://${platformHost}${BETTER_AUTH_PASSWORD_SIGN_IN_PATH}`, { method: 'POST', headers, body: JSON.stringify(credentials) });
    expect(signIn.status).toBe(200);
    const { token } = z.object({ token: z.string().min(1) }).parse(await signIn.json());
    const cleared = await app.request(`http://${platformHost}${API_PATHS.surfaceAssignmentClear}`, {
      method: 'POST', headers: { ...headers, authorization: `Bearer ${token}` }, body: JSON.stringify({ role: 'studio' }),
    });

    expect(cleared.status).toBe(200);
    expect((await openPanel(platformHost)).headers.get('location')).toBeNull();
    expect(await surfaceMap(platformHost)).not.toHaveProperty('unreachableStudioOrigin');
  });
});
