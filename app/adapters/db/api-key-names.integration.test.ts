import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { createTenantApiKey, type ApiKeyDeps, type Ctx } from '#core/server/index.js';

import { createTenantApiKeyRepository } from './repositories.js';
import * as schema from './schema.js';
import { tenantApiKeys, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const NOW = '2026-06-01T00:00:00.000Z';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;
const owner = (tenantId: string): Ctx => ({ identity: {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null,
  tenantAccess: 'staff', tenantId, tenantSlug: tenantId, tenantName: tenantId,
  staffRole: 'owner', staffGrantSource: 'direct', memberId: null, memberDisplayName: null,
  memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: false,
} });
const deps = (db = database.db): ApiKeyDeps => ({
  tenantApiKeys: createTenantApiKeyRepository(db),
  apiKeyCrypto: { generateSecret: () => `example-secret-${String(++sequence)}`, hash: (secret) => `hash:${secret}` },
  ids: { nextId: () => `key-${String(++sequence)}` }, clock: { nowIso: () => NOW },
});
const barrier = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
};

beforeAll(async () => {
  database = await createTestDatabase('together_api_key_names', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values(['workspace', 'other'].map((id) => ({ id, slug: id, name: id, createdAt: NOW })));
});
afterAll(async () => { await database.close(); });

it('serializes competing creations across warmed connections and multiple rounds', async () => {
  const clients = Array.from({ length: 10 }, () => new pg.Client({ connectionString: database.url }));
  try {
    await Promise.all(clients.map((client) => client.connect()));
    await Promise.all(clients.map((client) => client.query('select 1')));
    for (const round of [1, 2, 3, 4, 5]) {
      const name = `example-round-${String(round)}`;
      const { promise: entered, resolve: enter } = barrier();
      const { promise: released, resolve: release } = barrier();
      let arrivals = 0;
      const requests = Promise.all(clients.map((client) => {
        const repositories = deps(drizzle(client, { schema }));
        const create = repositories.tenantApiKeys.create;
        repositories.tenantApiKeys.create = async (tenantId, key) => {
          arrivals += 1;
          if (arrivals === clients.length) enter();
          await released;
          return create(tenantId, key);
        };
        return createTenantApiKey(owner('workspace'), { name }, repositories);
      }));
      await entered;
      release();
      const results = await requests;
      expect.soft(results.filter((result) => result.ok), name).toHaveLength(1);
      expect.soft(results.filter((result) => !result.ok), name).toEqual(Array.from({ length: clients.length - 1 }, () => ({
        ok: false, error: { code: 'validation', message: 'An active API key already uses this name', details: { reason: 'api_key_name_in_use' } },
      })));
      expect.soft((await deps().tenantApiKeys.listByTenant('workspace')).filter((key) => key.name === name), name).toHaveLength(1);
      expect((await createTenantApiKey(owner('other'), { name }, deps())).ok).toBe(true);
    }
    expect(await deps().tenantApiKeys.listByTenant('other')).toHaveLength(5);
  } finally {
    await Promise.all(clients.map((client) => client.end()));
  }
});

it('keeps existing duplicate names readable by their distinct hashes', async () => {
  const keys = [1, 2].map((number) => ({
    id: `existing-${String(number)}`, tenantId: 'workspace', name: 'Existing duplicate', keyHash: `existing-hash-${String(number)}`,
    scopes: null, createdAt: NOW, expiresAt: null, revokedAt: null,
  }));
  await database.db.insert(tenantApiKeys).values(keys);
  for (const key of keys) expect(await deps().tenantApiKeys.findActiveByHash('workspace', key.keyHash)).toEqual(key);
  expect(await createTenantApiKey(owner('workspace'), { name: 'Existing duplicate' }, deps())).toMatchObject({ ok: false, error: { code: 'validation' } });
});

it('frees names after revocation and expiry without changing existing key rows', async () => {
  const repositories = deps();
  const created = await createTenantApiKey(owner('workspace'), { name: 'revocable' }, repositories);
  if (!created.ok) throw new Error('Expected key');
  await repositories.tenantApiKeys.revoke('workspace', created.value.apiKey.id, NOW);
  expect((await createTenantApiKey(owner('workspace'), { name: 'revocable' }, repositories)).ok).toBe(true);
  expect((await createTenantApiKey(owner('workspace'), { name: 'expiring', expiresAt: '2026-06-01T00:01:00.000Z' }, repositories)).ok).toBe(true);
  expect((await createTenantApiKey(owner('workspace'), { name: 'expiring' }, {
    ...repositories, clock: { nowIso: () => '2026-06-01T00:02:00.000Z' },
  })).ok).toBe(true);
  expect((await repositories.tenantApiKeys.listByTenant('workspace')).filter((key) => key.name === 'revocable')).toHaveLength(2);
  expect((await repositories.tenantApiKeys.listByTenant('workspace')).filter((key) => key.name === 'expiring')).toHaveLength(2);
});
