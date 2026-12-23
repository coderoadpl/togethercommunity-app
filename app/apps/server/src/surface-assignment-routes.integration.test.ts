import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BETTER_AUTH_PASSWORD_SIGN_IN_PATH, BETTER_AUTH_SIGN_UP_PATH } from '#adapters/auth/create-auth.js';
import { tenantAdmins, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { API_PATHS, envelopeSchema, surfaceAssignmentsOutputSchema } from '#core/contract/index.js';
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

const createSession = async (tenantId: string, name: string, role: 'owner' | 'admin', address: string): Promise<string> => {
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
  return z.object({ token: z.string().min(1) }).parse(await signin.json()).token;
};

const call = (path: string, bearer: string, origin = acmeOrigin, body?: unknown) => app.request(`${origin}${path}`, {
  method: body === undefined ? 'GET' : 'POST',
  headers: { host: new URL(origin).host, origin, authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const surfaces = async (response: Response) => {
  expect(response.status).toBe(200);
  const body = envelopeSchema(surfaceAssignmentsOutputSchema).parse(await response.json());
  if (!body.ok) throw new Error('Expected surface assignments');
  return body.data.surfaces;
};

const verified = (id: string, tenantId: string, domain: string, verifiedAt: string) =>
  tenantDomainFixture({ id, tenantId, domain, verified: true, providerVerified: true, verifiedAt, createdAt: verifiedAt });

beforeAll(async () => {
  database = await createTestDatabase('together_surface_routes_it', z.string().url().parse(process.env['DATABASE_URL']));
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: base,
    APP_BASE_DOMAIN: 'localhost', AUTH_TRUSTED_PROXY_HEADER: 'x-test-client-ip',
  }), { db: database.db, clock: { nowIso: () => fixedTime } });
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
