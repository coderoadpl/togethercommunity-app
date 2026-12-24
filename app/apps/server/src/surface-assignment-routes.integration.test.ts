import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BETTER_AUTH_PASSWORD_SIGN_IN_PATH, BETTER_AUTH_SIGN_UP_PATH } from '#adapters/auth/create-auth.js';
import { closeDb, createDb, type Db } from '#adapters/db/client.js';
import { tenantAdmins, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { FURGONETKA_PATHS, FURGONETKA_WEBHOOK_PREFIX } from '#core/contract/furgonetka.js';
import { API_PATHS, envelopeSchema, SHIPX_ROUTES, SHIPX_WEBHOOK_PREFIX, surfaceAssignmentsOutputSchema } from '#core/contract/index.js';
import { ok } from '#core/domain/index.js';
import { SURFACE_ASSIGNMENT_REFUSALS } from '#core/domain/surface-domain.js';
import { resolveSurfaceOrigin } from '#core/server/surface-origin.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const base = 'http://localhost:48730';
const acmeOrigin = 'http://acme.localhost:48730';
const studioOrigin = 'http://studio.localhost:48730';
const fixedTime = '2026-12-23T10:00:00.000Z';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
let app: ReturnType<typeof buildApp>;
let acmeOwner: string;
let acmeAdmin: string;
let studioOwner: string;

const createSession = async (tenantId: string, name: string, role: 'owner' | 'admin', address: string): Promise<string> =>
  (await createBrowserSession(tenantId, name, role, address)).token;

const createBrowserSession = async (tenantId: string, name: string, role: 'owner' | 'admin', address: string) => {
  const email = `${name}@example.net`;
  const password = 'synthetic-surface-session-password';
  const headers = { host: 'localhost:48730', origin: base, 'content-type': 'application/json', 'x-test-client-ip': address };
  const signup = await app.request(`${base}${BETTER_AUTH_SIGN_UP_PATH}`, { method: 'POST', headers, body: JSON.stringify({ email, password, name }) });
  expect(signup.status).toBe(200);
  const { user: { id } } = z.object({ user: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]+$/) }) }).parse(await signup.json());
  await database.db.execute(`update "user" set email_verified = true where id = '${id}'`);
  await database.db.insert(tenantAdmins).values({ id: `${name}-${role}`, tenantId, userId: id, role });
  const signin = await app.request(`${base}${BETTER_AUTH_PASSWORD_SIGN_IN_PATH}`, { method: 'POST', headers, body: JSON.stringify({ email, password }) });
  expect(signin.status).toBe(200);
  const cookie = signin.headers.getSetCookie().map((entry) => entry.split(';')[0] ?? '').join('; ');
  return { token: z.object({ token: z.string().min(1) }).parse(await signin.json()).token, cookie };
};

const call = (path: string, bearer: string, origin = acmeOrigin, body?: unknown, target = app) => target.request(`${origin}${path}`, {
  method: body === undefined ? 'GET' : 'POST',
  headers: { host: new URL(origin).host, origin, authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const setStorefront = (storefront: { mode: 'builtin' } | { mode: 'external'; externalOrigin: string }, target = app) =>
  call(API_PATHS.tenantSettingsUpdate, acmeOwner, acmeOrigin, { storefront }, target);

const surfaces = async (response: Response) => {
  expect(response.status).toBe(200);
  const body = envelopeSchema(surfaceAssignmentsOutputSchema).parse(await response.json());
  if (!body.ok) throw new Error('Expected surface assignments');
  return body.data.surfaces;
};

const verified = (id: string, tenantId: string, domain: string, verifiedAt: string) =>
  tenantDomainFixture({ id, tenantId, domain, verified: true, providerVerified: true, verifiedAt, createdAt: verifiedAt });

const depsOver = (db: Db) => createDeps(envSchema.parse({
  NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: base,
  APP_BASE_DOMAIN: 'localhost', AUTH_TRUSTED_PROXY_HEADER: 'x-test-client-ip',
}), { db, clock: { nowIso: () => fixedTime } });

const withSingleConnectionApp = async (operation: (singleConnectionApp: typeof app) => Promise<void>): Promise<void> => {
  const singleConnection = createDb('node-postgres', database.url, { max: 1, connectionTimeoutMillis: 2_000 });
  try {
    await operation(buildApp(depsOver(singleConnection)));
  } finally {
    await closeDb(singleConnection);
  }
};

beforeAll(async () => {
  database = await createTestDatabase('together_surface_routes_it', z.string().url().parse(process.env['DATABASE_URL']));
  deps = depsOver(database.db);
  app = buildApp(deps);
  await database.db.insert(tenants).values([
    { id: 'acme', slug: 'acme', name: 'Workspace', createdAt: fixedTime },
    { id: 'studio', slug: 'studio', name: 'Other workspace', createdAt: fixedTime },
  ]);
  for (const row of [
    verified('d-main', 'acme', 'example.net', '2026-01-01T00:00:00.000Z'),
    verified('d-shop', 'acme', 'shop.example.net', '2026-02-01T00:00:00.000Z'),
    verified('d-alias', 'acme', 'alias.example.net', '2026-03-01T00:00:00.000Z'),
    verified('d-studio', 'studio', 'studio-site.example.com', '2026-01-01T00:00:00.000Z'),
  ]) await deps.tenantDomains.insert(row.tenantId, row);
  await deps.surfaceAssignments.replace('acme', [{ role: 'main', domainId: 'd-main' }], { id: 'seed-acme', actorUserId: null, at: fixedTime });
  await deps.surfaceAssignments.replace('studio', [{ role: 'main', domainId: 'd-studio' }], { id: 'seed-studio', actorUserId: null, at: fixedTime });
  acmeOwner = await createSession('acme', 'acme-owner', 'owner', '192.0.2.1');
  acmeAdmin = await createSession('acme', 'acme-admin', 'admin', '192.0.2.2');
  studioOwner = await createSession('studio', 'studio-owner', 'owner', '192.0.2.3');
});

afterAll(async () => {
  await database?.close();
});

describe('surface assignment routes', () => {
  it('builds one resolver dependency object over the same repositories the routes write', () => {
    expect(deps.surfaceOrigins.tenantDomains).toBe(deps.tenantDomains);
    expect(deps.surfaceOrigins.surfaceAssignments).toBe(deps.surfaceAssignments);
  });

  it('lets staff read, only the owner change, and refreshes the shared resolver after each change', async () => {
    const acme = { id: 'acme', slug: 'acme' };
    expect(await resolveSurfaceOrigin(acme, 'checkout', deps.surfaceOrigins)).toBe('https://example.net');
    expect((await surfaces(await call(API_PATHS.surfaceAssignments, acmeAdmin))).assignments[0]).toEqual({ role: 'main', domain: 'example.net' });

    const denied = await call(API_PATHS.surfaceAssignmentSet, acmeAdmin, acmeOrigin, { role: 'checkout', domain: 'shop.example.net' });
    expect(denied.status).toBe(403);
    expect(await resolveSurfaceOrigin(acme, 'checkout', deps.surfaceOrigins)).toBe('https://example.net');

    const set = await surfaces(await call(API_PATHS.surfaceAssignmentSet, acmeOwner, acmeOrigin, { role: 'checkout', domain: 'shop.example.net' }));
    expect(set.origins).toContainEqual({ surface: 'checkout', origin: 'https://shop.example.net' });
    expect(await resolveSurfaceOrigin(acme, 'checkout', deps.surfaceOrigins)).toBe('https://shop.example.net');

    await surfaces(await call(API_PATHS.surfaceAssignmentClear, acmeOwner, acmeOrigin, { role: 'checkout' }));
    expect(await resolveSurfaceOrigin(acme, 'checkout', deps.surfaceOrigins)).toBe('https://example.net');
    expect((await deps.surfaceAssignments.listEvents('acme')).map((event) => [event.role, event.newDomainId, event.actorUserId === null]))
      .toEqual([['main', 'd-main', true], ['checkout', 'd-shop', false], ['checkout', null, false]]);
  });

  it('maps malformed bodies and rejected assignments to validation errors', async () => {
    expect((await call(API_PATHS.surfaceAssignmentSet, acmeOwner, acmeOrigin, { role: 'everything', domain: 'shop.example.net' })).status).toBe(400);
    expect((await call(API_PATHS.surfaceAssignmentClear, acmeOwner, acmeOrigin, { role: 'main', tenantId: 'studio' })).status).toBe(400);
    expect((await call(API_PATHS.surfaceAssignmentSet, acmeOwner, acmeOrigin, { role: 'studio', domain: 'unknown.example.net' })).status).toBe(400);
  });

  it('refuses to assign the storefront to a domain while the workspace uses an external storefront', async () => {
    expect((await setStorefront({ mode: 'external', externalOrigin: 'https://site.example.com' })).status).toBe(200);

    const refused = await call(API_PATHS.surfaceAssignmentSet, acmeOwner, acmeOrigin, { role: 'storefront', domain: 'shop.example.net' });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ ok: false, error: { code: 'validation', message: SURFACE_ASSIGNMENT_REFUSALS.externalStorefront } });
    expect(await deps.surfaceAssignments.listByTenant('acme')).toEqual([{ role: 'main', domainId: 'd-main' }]);

    expect((await setStorefront({ mode: 'builtin' })).status).toBe(200);
  });

  it('refuses to switch to an external storefront while a domain is assigned to the storefront', async () => {
    await surfaces(await call(API_PATHS.surfaceAssignmentSet, acmeOwner, acmeOrigin, { role: 'storefront', domain: 'shop.example.net' }));

    const refused = await setStorefront({ mode: 'external', externalOrigin: 'https://site.example.com' });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ ok: false, error: { code: 'validation', message: SURFACE_ASSIGNMENT_REFUSALS.assignedStorefront } });
    expect((await deps.tenants.findSettings('acme'))?.storefront).toEqual({ mode: 'builtin', externalOrigin: null });
    expect(await deps.surfaceAssignments.listByTenant('acme')).toContainEqual({ role: 'storefront', domainId: 'd-shop' });

    await surfaces(await call(API_PATHS.surfaceAssignmentClear, acmeOwner, acmeOrigin, { role: 'storefront' }));
    expect((await setStorefront({ mode: 'external', externalOrigin: 'https://site.example.com' })).status).toBe(200);
    expect((await setStorefront({ mode: 'builtin' })).status).toBe(200);
  });

  it('keeps the map when an external workspace that already holds a storefront domain saves the same domain again', async () => {
    await surfaces(await call(API_PATHS.surfaceAssignmentSet, acmeOwner, acmeOrigin, { role: 'storefront', domain: 'shop.example.net' }));
    await deps.tenants.changeSettings('acme', async () => ok({ storefront: { mode: 'external', externalOrigin: 'https://site.example.com' } }));
    const before = await surfaces(await call(API_PATHS.surfaceAssignments, acmeOwner));
    const eventsBefore = await deps.surfaceAssignments.listEvents('acme');
    expect(before.assignments).toContainEqual({ role: 'storefront', domain: 'shop.example.net' });
    expect((await call(API_PATHS.surfaceAssignmentSet, acmeOwner, acmeOrigin, { role: 'storefront', domain: 'alias.example.net' })).status).toBe(400);

    const saved = await surfaces(await call(API_PATHS.surfaceAssignmentSet, acmeOwner, acmeOrigin, { role: 'storefront', domain: 'shop.example.net' }));

    expect(saved).toEqual(before);
    expect(await surfaces(await call(API_PATHS.surfaceAssignments, acmeOwner))).toEqual(before);
    expect(await deps.surfaceAssignments.listEvents('acme')).toEqual(eventsBefore);

    await surfaces(await call(API_PATHS.surfaceAssignmentClear, acmeOwner, acmeOrigin, { role: 'storefront' }));
    expect((await setStorefront({ mode: 'builtin' })).status).toBe(200);
  });

  it('switches to an external storefront with a database pool of one connection', async () => {
    await withSingleConnectionApp(async (singleConnectionApp) => {
      expect((await setStorefront({ mode: 'external', externalOrigin: 'https://site.example.com' }, singleConnectionApp)).status).toBe(200);
    });
    expect((await setStorefront({ mode: 'builtin' })).status).toBe(200);
  });

  it('refuses the switch for an assigned storefront with a database pool of one connection', async () => {
    await deps.surfaceAssignments.assign('acme', 'storefront', 'd-shop', { id: 'assign-storefront', actorUserId: null, at: fixedTime });
    try {
      await withSingleConnectionApp(async (singleConnectionApp) => {
        const refused = await setStorefront({ mode: 'external', externalOrigin: 'https://site.example.com' }, singleConnectionApp);
        expect(refused.status).toBe(400);
        expect(await refused.json()).toMatchObject({ ok: false, error: { code: 'validation', message: SURFACE_ASSIGNMENT_REFUSALS.assignedStorefront } });
      });
    } finally {
      await deps.surfaceAssignments.assign('acme', 'storefront', null, { id: 'clear-storefront', actorUserId: null, at: fixedTime });
    }
  });

  it('never lets a member of one workspace read or change another workspace assignments', async () => {
    expect((await call(API_PATHS.surfaceAssignments, studioOwner, acmeOrigin)).status).toBe(403);
    expect((await call(API_PATHS.surfaceAssignmentSet, studioOwner, acmeOrigin, { role: 'checkout', domain: 'shop.example.net' })).status).toBe(403);
    expect((await call(API_PATHS.surfaceAssignmentClear, studioOwner, acmeOrigin, { role: 'main' })).status).toBe(403);
    expect((await call(API_PATHS.surfaceAssignmentSet, studioOwner, studioOrigin, { role: 'checkout', domain: 'shop.example.net' })).status).toBe(400);

    const own = await surfaces(await call(API_PATHS.surfaceAssignments, studioOwner, studioOrigin));
    expect(own.assignments.map((entry) => entry.domain).filter((domain) => domain !== null)).toEqual(['studio-site.example.com']);
    expect(await deps.surfaceAssignments.listByTenant('acme')).toEqual([{ role: 'main', domainId: 'd-main' }]);
  });

  it('moves main to the next alias when the main domain is removed and refreshes the shared resolver', async () => {
    const acme = { id: 'acme', slug: 'acme' };
    await surfaces(await call(API_PATHS.surfaceAssignmentSet, acmeOwner, acmeOrigin, { role: 'checkout', domain: 'shop.example.net' }));
    expect(await resolveSurfaceOrigin(acme, 'member', deps.surfaceOrigins)).toBe('https://example.net');

    const removed = await call(API_PATHS.tenantDomainRemove, acmeOwner, acmeOrigin, { domain: 'example.net' });
    expect(removed.status).toBe(200);

    expect(await deps.surfaceAssignments.listByTenant('acme')).toEqual([
      { role: 'checkout', domainId: 'd-shop' },
      { role: 'main', domainId: 'd-alias' },
    ]);
    expect(await resolveSurfaceOrigin(acme, 'member', deps.surfaceOrigins)).toBe('https://alias.example.net');
    expect(await resolveSurfaceOrigin(acme, 'checkout', deps.surfaceOrigins)).toBe('https://shop.example.net');
  });
});

describe('provider addresses and owner checks of the composed server', () => {
  const hosts = { main: 'example.org', studio: 'studio.example.org', member: 'learn.example.org', checkout: 'pay.example.org', spare: 'staff.example.org' };
  const canonical = `https://${hosts.main}`;
  let owner: { token: string; cookie: string };

  const browserCall = (host: string, path: string, body?: unknown) => app.request(`https://${host}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { host, origin: `https://${host}`, cookie: owner.cookie, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  const webhookUrl = async (response: Response): Promise<string> => {
    expect(response.status).toBe(200);
    return z.object({ ok: z.literal(true), data: z.object({ url: z.string() }) }).parse(await response.json()).data.url;
  };

  const startFurgonetkaOAuth = async (host: string) => {
    const response = await browserCall(host, FURGONETKA_PATHS.start, { slot: 'production' });
    expect(response.status).toBe(200);
    const authorize = new URL(z.object({ ok: z.literal(true), data: z.object({ url: z.string() }) }).parse(await response.json()).data.url);
    return { redirectUri: `${authorize.origin}${authorize.pathname}`, callback: `${authorize.pathname}${authorize.search}` };
  };

  beforeAll(async () => {
    await database.db.insert(tenants).values({ id: 'akademia', slug: 'akademia', name: 'Third workspace', createdAt: fixedTime });
    const domains = Object.entries(hosts).map(([role, host], index) =>
      verified(`d-akademia-${role}`, 'akademia', host, `2026-0${String(index + 1)}-01T00:00:00.000Z`));
    for (const row of domains) await deps.tenantDomains.insert(row.tenantId, row);
    await deps.surfaceAssignments.replace('akademia', (['main', 'studio', 'member', 'checkout'] as const)
      .map((role) => ({ role, domainId: `d-akademia-${role}` })), { id: 'seed-akademia', actorUserId: null, at: fixedTime });
    owner = await createBrowserSession('akademia', 'akademia-owner', 'owner', '192.0.2.4');
  });

  it('keeps the ShipX tracking webhook on the canonical origin and accepts only a Studio browser', async () => {
    const configured = await browserCall(hosts.studio, API_PATHS.shipxConfigure, { sandbox: { organizationId: '12345', token: 'synthetic-shipx-token' } });
    expect(configured.status).toBe(200);

    const url = await webhookUrl(await browserCall(hosts.studio, SHIPX_ROUTES.shipxWebhookRotate.path, { environment: 'sandbox' }));
    expect(url.startsWith(`${canonical}${SHIPX_WEBHOOK_PREFIX}`)).toBe(true);
    for (const host of [hosts.main, hosts.checkout]) {
      expect((await browserCall(host, SHIPX_ROUTES.shipxWebhookRotate.path, { environment: 'sandbox' })).status).toBe(404);
    }
  });

  it('keeps the Furgonetka tracking webhook on the canonical origin and accepts only a Studio browser', async () => {
    const configured = await browserCall(hosts.studio, FURGONETKA_PATHS.configure, {
      slot: 'production',
      app: { clientId: 'synthetic-client-id', clientSecret: 'synthetic-client-secret' },
    });
    expect(configured.status).toBe(200);
    const authorize = await startFurgonetkaOAuth(hosts.studio);
    expect(authorize.redirectUri).toBe(`https://${hosts.studio}${FURGONETKA_PATHS.callback}`);
    expect((await browserCall(hosts.studio, authorize.callback)).status).toBeLessThan(400);

    const url = await webhookUrl(await browserCall(hosts.studio, FURGONETKA_PATHS.webhook, { slot: 'production' }));
    expect(url.startsWith(`${canonical}${FURGONETKA_WEBHOOK_PREFIX}`)).toBe(true);
    for (const host of [hosts.main, hosts.checkout]) {
      expect((await browserCall(host, FURGONETKA_PATHS.webhook, { slot: 'production' })).status).toBe(404);
    }
  });

  it('builds the Furgonetka redirect address on a new Studio domain right after the owner moves Studio', async () => {
    expect((await startFurgonetkaOAuth(hosts.studio)).redirectUri).toBe(`https://${hosts.studio}${FURGONETKA_PATHS.callback}`);

    await surfaces(await call(API_PATHS.surfaceAssignmentSet, owner.token, `https://${hosts.studio}`, { role: 'studio', domain: hosts.spare }));

    expect((await startFurgonetkaOAuth(hosts.spare)).redirectUri).toBe(`https://${hosts.spare}${FURGONETKA_PATHS.callback}`);
    expect((await browserCall(hosts.studio, FURGONETKA_PATHS.start, { slot: 'production' })).status).toBe(404);
  });
});
