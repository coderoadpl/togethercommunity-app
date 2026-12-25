import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DELETED_MEMBER_DISPLAY, memberTombstone, type PushDevice } from '#core/domain/index.js';

import { createEmailHmac } from '../crypto/email-hmac.js';
import { createLockWaitWatch } from './lock-wait-test-helpers.js';
import { createPushDeviceRepository } from './push-devices.js';
import { createMemberErasureRepository } from './repositories.js';
import { members, pushDevices, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
const { takeAfterHolderCommits } = createLockWaitWatch(beforeEach);

const tokenOf = (seed: number): string => seed.toString(16).padStart(64, '0');

const deviceFor = (userId: string, tenantId: string, seed: number, minute = 0): PushDevice => {
  const at = new Date(Date.UTC(2026, 11, 1, 12, minute)).toISOString();
  return {
    token: tokenOf(seed),
    userId,
    tenantId,
    platform: 'ios',
    environment: 'sandbox',
    bundleId: 'app.example.together',
    createdAt: at,
    lastSeenAt: at,
  };
};

beforeAll(async () => {
  database = await createTestDatabase('together_push_devices', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(user).values(['user-1', 'user-2', 'user-3', 'user-4'].map((id) => ({ id, email: `${id}@example.test`, name: id })));
  await database.db.insert(tenants).values(['workspace', 'other', 'removed'].map((id) => ({ id, slug: id, name: id, createdAt: '2026-11-01T12:00:00.000Z' })));
});
afterAll(async () => { await database?.close(); });

describe('push device repository', () => {
  it('registers a device and refreshes it on a repeated registration', async () => {
    const repository = createPushDeviceRepository(database.db);
    const first = deviceFor('user-1', 'workspace', 1);
    await repository.register('workspace', first, 20);
    await repository.register('workspace', { ...deviceFor('user-1', 'workspace', 1, 5), environment: 'production' }, 20);
    const [stored] = await repository.listForTenant('workspace');
    expect(stored).toEqual({ ...first, environment: 'production', lastSeenAt: deviceFor('user-1', 'workspace', 1, 5).lastSeenAt });
  });

  it('moves a token of the same person to the workspace of their latest registration', async () => {
    const repository = createPushDeviceRepository(database.db);
    expect(await repository.register('workspace', deviceFor('user-2', 'workspace', 2), 20)).toBe('registered');
    expect(await repository.register('other', deviceFor('user-2', 'other', 2, 1), 20)).toBe('registered');
    expect((await repository.listForTenant('workspace')).map((device) => device.token)).not.toContain(tokenOf(2));
    expect(await repository.listForTenant('other')).toEqual([
      expect.objectContaining({ token: tokenOf(2), userId: 'user-2', tenantId: 'other' }),
    ]);
  });

  it.each([
    ['in another workspace', 'other'],
    ['in the same workspace', 'workspace'],
  ])('leaves the token of another person untouched %s', async (_label, tenantId) => {
    const repository = createPushDeviceRepository(database.db);
    const seed = tenantId === 'other' ? 3 : 4;
    expect(await repository.register('workspace', deviceFor('user-1', 'workspace', seed), 20)).toBe('registered');
    expect(await repository.register(tenantId, deviceFor('user-3', tenantId, seed, 1), 20)).toBe('held_by_another_person');
    expect((await repository.listForTenant('workspace')).filter((device) => device.token === tokenOf(seed))).toEqual([
      expect.objectContaining({ userId: 'user-1', tenantId: 'workspace', lastSeenAt: deviceFor('user-1', 'workspace', seed).lastSeenAt }),
    ]);
    expect((await repository.listForTenant('other')).map((device) => device.token)).not.toContain(tokenOf(seed));
  });

  it.each([
    ['refreshes', 'user-1', 700, 'registered'],
    ['refuses', 'user-3', 701, 'held_by_another_person'],
  ] as const)('%s a token first registered during the wait when the session default is repeatable read', async (_label, userId, seed, outcome) => {
    expect(await takeAfterHolderCommits({
      databaseUrl: database.url,
      sessionDefault: 'repeatable read',
      hold: (tx) => createPushDeviceRepository(tx).register('workspace', deviceFor('user-1', 'workspace', seed), 20),
      take: (session) => createPushDeviceRepository(session).register('workspace', deviceFor(userId, 'workspace', seed, 1), 20),
    })).toBe(outcome);
  });

  it('keeps only the most recently seen devices of a user in a workspace', async () => {
    const repository = createPushDeviceRepository(database.db);
    for (let seed = 100; seed < 104; seed++) {
      await repository.register('workspace', deviceFor('user-4', 'workspace', seed, seed - 100), 3);
    }
    await repository.register('other', deviceFor('user-4', 'other', 200), 3);
    const kept = (await repository.listForTenant('workspace')).filter((device) => device.userId === 'user-4').map((device) => device.token);
    expect(kept.toSorted()).toEqual([tokenOf(101), tokenOf(102), tokenOf(103)]);
    expect((await repository.listForTenant('other')).map((device) => device.token)).toContain(tokenOf(200));
  });

  it('removes a token only for the user who owns it', async () => {
    const repository = createPushDeviceRepository(database.db);
    await repository.register('workspace', deviceFor('user-1', 'workspace', 300), 20);
    await repository.removeForUser('user-2', tokenOf(300));
    expect((await repository.listForTenant('workspace')).map((device) => device.token)).toContain(tokenOf(300));
    await repository.removeForUser('user-1', tokenOf(300));
    await repository.removeForUser('user-1', tokenOf(300));
    expect((await repository.listForTenant('workspace')).map((device) => device.token)).not.toContain(tokenOf(300));
  });

  it('deletes a stale token only within the workspace that sent to it', async () => {
    const repository = createPushDeviceRepository(database.db);
    await repository.register('workspace', deviceFor('user-1', 'workspace', 400), 20);
    await repository.deleteStale('other', tokenOf(400));
    expect((await repository.listForTenant('workspace')).map((device) => device.token)).toContain(tokenOf(400));
    await repository.deleteStale('workspace', tokenOf(400));
    expect((await repository.listForTenant('workspace')).map((device) => device.token)).not.toContain(tokenOf(400));
  });

  it('drops the devices of a deleted auth user or workspace', async () => {
    const repository = createPushDeviceRepository(database.db);
    await repository.register('removed', deviceFor('user-2', 'removed', 500), 20);
    await repository.register('workspace', deviceFor('user-2', 'workspace', 501), 20);
    await database.db.delete(tenants).where(eq(tenants.id, 'removed'));
    expect(await database.db.select().from(pushDevices).where(eq(pushDevices.tenantId, 'removed'))).toEqual([]);
    await database.db.delete(user).where(eq(user.id, 'user-2'));
    expect(await database.db.select().from(pushDevices).where(eq(pushDevices.userId, 'user-2'))).toEqual([]);
  });

  it('deletes the devices of an erased member in that workspace only', async () => {
    const repository = createPushDeviceRepository(database.db);
    await database.db.insert(members).values([
      { id: 'member-3', tenantId: 'workspace', userId: 'user-3', email: 'user-3@example.test', createdAt: '2026-11-01T12:00:00.000Z' },
      { id: 'member-3-other', tenantId: 'other', userId: 'user-3', email: 'user-3@example.test', createdAt: '2026-11-01T12:00:00.000Z' },
    ]);
    await repository.register('workspace', deviceFor('user-3', 'workspace', 600), 20);
    await repository.register('other', deviceFor('user-3', 'other', 601), 20);
    const erased = await createMemberErasureRepository(database.db, createEmailHmac(Buffer.alloc(32, 7).toString('base64'))).pseudonymize('workspace', {
      memberId: 'member-3',
      deletedAt: '2026-12-01T13:00:00.000Z',
      severedUserId: memberTombstone('member-3').userId,
      tombstoneEmail: memberTombstone('member-3').email,
      postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    });
    expect(erased).toMatchObject({ authUserErased: false });
    const tokensOfUser3 = async (tenantId: string) => (await repository.listForTenant(tenantId))
      .filter((device) => device.userId === 'user-3')
      .map((device) => device.token);
    expect(await tokensOfUser3('workspace')).toEqual([]);
    expect(await tokensOfUser3('other')).toContain(tokenOf(601));
  });
});
