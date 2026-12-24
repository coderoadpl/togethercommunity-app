import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const fixedTime = '2026-12-23T10:00:00.000Z';
const host = 'example.net';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
let app: ReturnType<typeof buildApp>;

const answerOf = async (path: string) => {
  const response = await app.request(`https://${host}${path}`, { headers: { host } });
  return {
    status: response.status,
    contentType: response.headers.get('content-type'),
    cacheControl: response.headers.get('cache-control'),
    body: (await response.text()).replaceAll(/nonce="[^"]*"/gu, ''),
  };
};

beforeAll(async () => {
  database = await createTestDatabase('together_storefront_images_it', z.string().url().parse(process.env['DATABASE_URL']));
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: 'http://localhost:48730',
    APP_BASE_DOMAIN: 'localhost', BUILTIN_STOREFRONT: 'enabled',
  }), { db: database.db, clock: { nowIso: () => fixedTime } });
  app = buildApp(deps);
  await database.db.insert(tenants).values({ id: 'acme', slug: 'acme', name: 'Workspace', createdAt: fixedTime });
  await deps.tenantDomains.insert('acme', tenantDomainFixture({
    id: 'd-main', tenantId: 'acme', domain: host, verified: true, providerVerified: true, verifiedAt: fixedTime, createdAt: fixedTime,
  }));
  await deps.surfaceAssignments.replace('acme', [{ role: 'main', domainId: 'd-main' }], { id: 'seed-acme', actorUserId: null, at: fixedTime });
});

afterAll(async () => {
  await database?.close();
});

describe('storefront image routes over a real database', () => {
  it.each(['', '/0'])('answers a product identifier that cannot be stored like a missing product at position "%s"', async (position) => {
    const missing = await answerOf(`/shop/images/products/missing${position}`);

    expect(missing).toMatchObject({ status: 404, contentType: 'text/html; charset=UTF-8', cacheControl: 'no-store' });
    for (const productId of ['%00', 'poster%00', '%00poster', 'a'.repeat(201)]) {
      expect(await answerOf(`/shop/images/products/${productId}${position}`), productId).toEqual(missing);
    }
  });
});
