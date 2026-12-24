import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { API_PATHS, envelopeSchema, publicSurfacesOutputSchema } from '#core/contract/index.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const fixedTime = '2026-12-23T10:00:00.000Z';
const platformHost = 'acme.localhost:48730';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
let app: ReturnType<typeof buildApp>;

const providerAnswer = (url: string): Response => {
  const { pathname } = new URL(url);
  if (pathname.endsWith('/domains/example.net')) return Response.json({ verified: true, verification: [] });
  if (pathname.endsWith('/domains/example.net/config')) return Response.json({ misconfigured: false });
  return Response.json({ error: { code: 'not_found' } }, { status: 404 });
};

const publicMap = async (host: string) => {
  const response = await app.request(`http://${host}${API_PATHS.publicSurfaces}`, { headers: { host } });
  expect(response.status).toBe(200);
  const body = envelopeSchema(publicSurfacesOutputSchema).parse(await response.json());
  if (!body.ok) throw new Error('Expected a public surface map');
  return body.data;
};

beforeAll(async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => providerAnswer(input instanceof Request ? input.url : String(input))));
  database = await createTestDatabase('together_surface_origins_it', z.string().url().parse(process.env['DATABASE_URL']));
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: 'http://localhost:48730',
    APP_BASE_DOMAIN: 'localhost', DOMAIN_PROVISIONER_TOKEN: 'synthetic-provider-token', DOMAIN_PROVISIONER_PROJECT_ID: 'synthetic-project',
  }), { db: database.db, clock: { nowIso: () => fixedTime } });
  app = buildApp(deps);
  await database.db.insert(tenants).values([{ id: 'acme', slug: 'acme', name: 'Workspace', createdAt: fixedTime }]);
  await deps.tenantDomains.insert('acme', tenantDomainFixture({
    id: 'd-studio', tenantId: 'acme', domain: 'studio.example.net', verified: true, providerVerified: true, verifiedAt: fixedTime, createdAt: fixedTime,
  }));
  await deps.tenantDomains.insert('acme', tenantDomainFixture({ id: 'd-main', tenantId: 'acme', domain: 'example.net', provider: 'vercel', createdAt: fixedTime }));
  await deps.surfaceAssignments.replace('acme', [{ role: 'studio', domainId: 'd-studio' }], { id: 'seed-acme', actorUserId: null, at: fixedTime });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await database?.close();
});

describe('surface origins in the composed server', () => {
  it('answers documents and the public map from the state the scheduled domain check refreshed', async () => {
    expect((await publicMap(platformHost)).origins.studio).toBe('https://studio.example.net');

    expect(await deps.checkTenantDomains()).toEqual({
      ok: true, value: { checked: 1, verified: 1, failed: 0, alerted: 0, studioOverrides: { checked: 0, unreachable: 0 } },
    });

    expect((await publicMap('example.net')).surfaces).toEqual(['member', 'storefront', 'checkout']);
    const panel = await app.request('http://example.net/panel', { headers: { host: 'example.net' } });
    expect(panel.status).toBe(302);
    expect(panel.headers.get('location')).toBe('https://studio.example.net/panel');
  });
});
