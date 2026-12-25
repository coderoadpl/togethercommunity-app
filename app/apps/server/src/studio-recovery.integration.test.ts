import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { BETTER_AUTH_MAGIC_LINK_PATH, BETTER_AUTH_PASSWORD_SIGN_IN_PATH, BETTER_AUTH_SIGN_UP_PATH } from '#adapters/auth/create-auth.js';
import { tenantAdmins, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { createDnsDomainProvisioner } from '#adapters/domains/dns.js';
import { API_PATHS, envelopeSchema, publicSurfacesOutputSchema, surfaceAssignmentsOutputSchema } from '#core/contract/index.js';
import { DOMAIN_ROUTING_CHECK_PATH } from '#core/domain/domain-routing-challenge.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';
import { createPendingWork } from './graceful-shutdown.js';

const base = 'http://localhost:48730';
const platformHost = 'acme.localhost:48730';
const studioHost = 'studio.example.net';
const memberHost = 'learn.example.net';
const ownerEmail = 'owner@example.net';
const outsiderEmail = 'outsider@example.net';
const routingKey = 'synthetic-routing-key-'.repeat(2);
const cronKey = 'synthetic-scheduler-key-'.repeat(2);
const start = Date.parse('2026-12-24T00:00:00.000Z');
const pendingWork = createPendingWork();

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
const openDocument = (host: string, path: string) => app.request(`http://${host}${path}`, { headers: { host } });
const openPanel = (host: string) => openDocument(host, '/panel');
const surfaceMapText = async (host: string) =>
  (await app.request(`http://${host}${API_PATHS.publicSurfaces}`, { headers: { host } })).text();
const surfacesOn = async (host: string) => {
  const body = envelopeSchema(publicSurfacesOutputSchema).parse(JSON.parse(await surfaceMapText(host)));
  if (!body.ok) throw new Error('Expected a surface map');
  return body.data.surfaces;
};

const platformHeaders = { host: platformHost, origin: `http://${platformHost}`, 'content-type': 'application/json', 'x-test-client-ip': '192.0.2.1' };
const postToPlatform = (path: string, body: object, headers: Record<string, string> = {}) =>
  app.request(`http://${platformHost}${path}`, { method: 'POST', headers: { ...platformHeaders, ...headers }, body: JSON.stringify(body) });
const password = 'synthetic-account-password';
const registerVerified = async (email: string) => {
  const signUp = await postToPlatform(BETTER_AUTH_SIGN_UP_PATH, { email, password, name: 'Person' });
  const { user } = z.object({ user: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]+$/) }) }).parse(await signUp.json());
  await pendingWork.settled();
  await database.db.execute(`update "user" set email_verified = true where id = '${user.id}'`);
  return user.id;
};
const signInOnPlatform = async (email: string) => {
  const signIn = await postToPlatform(BETTER_AUTH_PASSWORD_SIGN_IN_PATH, { email, password });
  expect(signIn.status).toBe(200);
  const { token } = z.object({ token: z.string().min(1) }).parse(await signIn.json());
  return { authorization: `Bearer ${token}` };
};
const magicLinkOriginFor = async (email: string) => {
  expect((await postToPlatform(BETTER_AUTH_MAGIC_LINK_PATH, { email, callbackURL: '/' })).status).toBe(200);
  await pendingWork.settled();
  const link = /https?:\/\/\S+\/magic-link\/verify\S*/u.exec((await deps.devEmails.findByRecipient(email))?.text ?? '');
  if (link === null) throw new Error('Expected a magic link in the latest e-mail');
  return new URL(link[0]).origin;
};
const readAssignments = (session: Record<string, string> = {}) =>
  app.request(`http://${platformHost}${API_PATHS.surfaceAssignments}`, { headers: { host: platformHost, ...session } });
const unreachableStudioHostFor = async (session: Record<string, string>) => {
  const body = envelopeSchema(surfaceAssignmentsOutputSchema).parse(await (await readAssignments(session)).json());
  if (!body.ok) throw new Error('Expected the surface assignments');
  const { unreachableStudioOrigin } = body.data.surfaces;
  return unreachableStudioOrigin === undefined ? null : new URL(unreachableStudioOrigin).hostname;
};

beforeAll(async () => {
  database = await createTestDatabase('together_studio_recovery_it', z.string().url().parse(process.env['DATABASE_URL']));
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: base,
    APP_BASE_DOMAIN: 'localhost', AUTH_TRUSTED_PROXY_HEADER: 'x-test-client-ip',
    DOMAIN_PROVISIONER: 'dns', DOMAIN_CHECK_SECRET: routingKey, APP_CUSTOM_DOMAIN_TARGET: 'edge.example.org', CRON_SECRET: cronKey,
  }), { db: database.db, clock: { nowIso: () => new Date(now).toISOString() }, keepAlive: pendingWork.track });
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
  for (const [id, host] of [['d-studio', studioHost], ['d-member', memberHost]] as const) {
    await deps.tenantDomains.insert('acme', tenantDomainFixture({
      id, tenantId: 'acme', domain: host, provider: 'dns', ownershipToken: `example-token-${id}`, verified: true, providerVerified: true,
      ownershipVerifiedAt: verifiedAt, routingVerifiedAt: verifiedAt, verifiedAt, createdAt: verifiedAt,
    }));
  }
  await deps.surfaceAssignments.replace('acme', [{ role: 'studio', domainId: 'd-studio' }], { id: 'seed', actorUserId: null, at: verifiedAt });
  await database.db.insert(tenantAdmins).values({ id: 'acme-owner', tenantId: 'acme', userId: await registerVerified(ownerEmail), role: 'owner' });
  await registerVerified(outsiderEmail);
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
    const owner = await signInOnPlatform(ownerEmail);
    expect(await unreachableStudioHostFor(owner)).toBeNull();

    studioAnswers = false;
    expect(await runScheduledCheck()).toEqual({ checked: 1, unreachable: 1 });
    expect((await openPanel(platformHost)).headers.get('location')).toBeNull();
    expect(await surfacesOn(platformHost)).toContain('studio');
    expect(await unreachableStudioHostFor(owner)).toBe(studioHost);
    expect(await deps.tenantDomains.findAnyByDomain(studioHost)).toEqual(domainRow);

    studioAnswers = true;
    expect(await runScheduledCheck()).toEqual({ checked: 1, unreachable: 0 });
    expect((await openPanel(platformHost)).status).toBe(302);
    expect(await unreachableStudioHostFor(owner)).toBeNull();
  });

  it('lets the owner sign in on the platform subdomain and move Studio off the failing host', async () => {
    studioAnswers = false;
    await runScheduledCheck();

    const owner = await signInOnPlatform(ownerEmail);
    const cleared = await postToPlatform(API_PATHS.surfaceAssignmentClear, { role: 'studio' }, owner);

    expect(cleared.status).toBe(200);
    expect((await openPanel(platformHost)).headers.get('location')).toBeNull();
    expect(await unreachableStudioHostFor(owner)).toBeNull();
  });

  it('names the failing address only to staff when Studio and the Member area each have their own domain', async () => {
    const setup = await signInOnPlatform(ownerEmail);
    for (const [role, domain] of [['studio', studioHost], ['member', memberHost]]) {
      expect((await postToPlatform(API_PATHS.surfaceAssignments, { role, domain }, setup)).status).toBe(200);
    }
    studioAnswers = true;
    await runScheduledCheck();
    expect(await surfacesOn(platformHost)).toEqual(['storefront', 'checkout']);
    expect(await surfaceMapText(platformHost)).not.toContain(studioHost);
    expect((await openPanel(platformHost)).status).toBe(404);
    expect(new URL((await openDocument(platformHost, '/login')).headers.get('location') ?? '').hostname).toBe(memberHost);
    expect(new URL(await magicLinkOriginFor(ownerEmail)).hostname).toBe(memberHost);

    studioAnswers = false;
    expect(await runScheduledCheck()).toEqual({ checked: 1, unreachable: 1 });
    expect(await surfacesOn(platformHost)).toEqual(['studio', 'storefront', 'checkout']);
    expect(await surfaceMapText(platformHost)).not.toContain(studioHost);

    for (const path of ['/login', '/panel']) {
      const served = await openDocument(platformHost, path);
      expect(served.headers.get('cache-control')).not.toBe('no-store');
      expect(served.headers.get('location')).toBeNull();
    }
    expect(await magicLinkOriginFor(ownerEmail)).toBe(`http://${platformHost}`);

    const anonymous = await readAssignments();
    expect(anonymous.status).toBe(401);
    expect(await anonymous.text()).not.toContain(studioHost);
    const outsider = await readAssignments(await signInOnPlatform(outsiderEmail));
    expect(outsider.status).toBe(403);
    expect(await outsider.text()).not.toContain(studioHost);
    expect(await unreachableStudioHostFor(await signInOnPlatform(ownerEmail))).toBe(studioHost);
  });
});
