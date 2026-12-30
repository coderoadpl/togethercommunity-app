import { afterAll, beforeAll, expect, it } from 'vitest';

import type { StaffGrantSource } from '#core/domain/index.js';
import { listShopManagementKeyEvents, type Ctx } from '#core/server/index.js';

import { applicationKeys, shopManagementKeyEvents, shopManagementKeys, tenants } from './schema.js';
import { createShopManagementKeyEventRepository } from './shop-management-key-events.js';
import { createTestDatabase } from './test-database-name.js';

const NOW = '2026-06-01T00:00:00.000Z';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
const owner = (staffGrantSource?: StaffGrantSource): Ctx => ({ identity: {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, image: null,
  tenantAccess: 'staff', tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace',
  staffRole: 'owner', ...(staffGrantSource === undefined ? {} : { staffGrantSource }),
  memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null,
  memberLanguage: null, memberVideoAutoplay: false,
} });

beforeAll(async () => {
  database = await createTestDatabase('together_key_history', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values(['workspace', 'other'].map((id) => ({ id, slug: id, name: id, createdAt: NOW })));
  await database.db.insert(shopManagementKeys).values(['workspace', 'other'].map((tenantId) => ({
    id: `${tenantId}-shop`, tenantId, name: 'Shop', keyHash: `${tenantId}-hash`, scopes: ['shop:orders:read'],
    issuedByUserId: 'owner', createdAt: NOW, expiresAt: '2026-06-08T00:00:00.000Z',
  })));
  await database.db.insert(applicationKeys).values({
    id: 'application', tenantId: 'workspace', name: 'Example', keyHash: 'application-hash', scopes: ['entitlements:check'],
    issuedByUserId: 'owner', createdAt: new Date(NOW), expiresAt: new Date('2026-06-08T00:00:00.000Z'),
  });
  await database.db.insert(shopManagementKeyEvents).values([
    { id: 'event-shop', tenantId: 'workspace', apiKeyId: 'workspace-shop' },
    { id: 'event-app', tenantId: 'workspace', apiKeyId: 'application' },
    { id: 'event-purged', tenantId: 'workspace', apiKeyId: 'purged-shop' },
    { id: 'event-foreign-key', tenantId: 'workspace', apiKeyId: 'other-shop' },
    { id: 'event-other', tenantId: 'other', apiKeyId: 'other-shop' },
  ].map((event, index) => ({ ...event, kind: 'created' as const, actorUserId: 'owner', at: new Date(Date.parse(NOW) + index * 1000).toISOString() })));
});

afterAll(async () => { await database.close(); });

it.each(['organization', undefined] as const)('lists only retained shop keys without a direct grant (%s)', async (source) => {
  const deps = { shopManagementKeyEvents: createShopManagementKeyEventRepository(database.db) };
  expect(await listShopManagementKeyEvents(owner(source), { limit: 1 }, deps)).toMatchObject({
    ok: true, value: { events: [{ id: 'event-shop' }], nextCursor: null },
  });
  for (const cursor of ['event-app', 'event-purged', 'event-foreign-key', 'event-other']) {
    expect(await listShopManagementKeyEvents(owner(source), { cursor, limit: 10 }, deps)).toEqual({ ok: true, value: { events: [], nextCursor: null } });
  }
  expect(await listShopManagementKeyEvents(owner(source), { apiKeyId: 'application', limit: 10 }, deps)).toEqual({ ok: true, value: { events: [], nextCursor: null } });
});

it('keeps the complete workspace history for a direct owner', async () => {
  const deps = { shopManagementKeyEvents: createShopManagementKeyEventRepository(database.db) };
  expect(await listShopManagementKeyEvents(owner('direct'), { limit: 10 }, deps)).toMatchObject({
    ok: true, value: { events: [{ id: 'event-foreign-key' }, { id: 'event-purged' }, { id: 'event-app' }, { id: 'event-shop' }], nextCursor: null },
  });
  expect(await listShopManagementKeyEvents(owner('direct'), { cursor: 'event-purged', limit: 1 }, deps)).toMatchObject({
    ok: true, value: { events: [{ id: 'event-app' }], nextCursor: 'event-app' },
  });
});
