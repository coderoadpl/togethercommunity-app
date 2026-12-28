import { afterAll, beforeAll, expect, it } from 'vitest';

import { createTenantApiKey, type ApiKeyDeps, type Ctx } from '#core/server/index.js';

import { createTenantApiKeyRepository } from './repositories.js';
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
const deps = (): ApiKeyDeps => ({
  tenantApiKeys: createTenantApiKeyRepository(database.db),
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

it('serializes competing creations while allowing the same name in another workspace', async () => {
  const repositories = deps();
  const create = repositories.tenantApiKeys.create;
  const { promise: entered, resolve: enter } = barrier();
  const { promise: released, resolve: release } = barrier();
  let arrivals = 0;
  repositories.tenantApiKeys.create = async (tenantId, key) => {
    arrivals += 1;
    if (arrivals === 2) enter();
    await released;
    return create(tenantId, key);
  };
  const requests = Promise.all([1, 2].map(() => createTenantApiKey(owner('workspace'), { name: 'example' }, repositories)));
  await entered;
  release();
  const results = await requests;
  expect(results.map((result) => result.ok).sort()).toEqual([false, true]);
  expect(results.find((result) => !result.ok)).toMatchObject({
    ok: false, error: { code: 'validation', details: { reason: 'api_key_name_in_use' } },
  });
  expect((await deps().tenantApiKeys.listByTenant('workspace')).filter((key) => key.name === 'example')).toHaveLength(1);
  expect((await createTenantApiKey(owner('other'), { name: 'example' }, deps())).ok).toBe(true);
  expect(await deps().tenantApiKeys.listByTenant('other')).toHaveLength(1);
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
