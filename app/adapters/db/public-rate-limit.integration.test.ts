import { afterAll, beforeAll, expect, it } from 'vitest';

import { closeDb, createDb, type Db } from './client.js';
import { createPublicRateLimitRepository } from './repositories.js';
import { createTestDatabase } from './test-database-name.js';

const NOW = '1998-07-14T10:00:00.000Z';
let db: Db;
let close: (() => Promise<void>) | undefined;

beforeAll(async () => {
  const url = process.env['DATABASE_URL'];
  if (url === undefined) throw new Error('DATABASE_URL is required');
  if (process.env['TOGETHER_TEST_DATABASE_TEMPLATE'] === undefined) {
    db = createDb('node-postgres', url);
    close = () => closeDb(db);
  } else {
    const database = await createTestDatabase('together_public_limits', url);
    db = database.db;
    close = database.close;
  }
});
afterAll(async () => { await close?.(); });

const withRollback = async (test: (tx: Db) => Promise<void>) => {
  const rollback = new Error('Discard rate-limit fixtures');
  await db.transaction(async (tx) => {
    await test(tx);
    throw rollback;
  }).catch((error: unknown) => { if (error !== rollback) throw error; });
};

it('counts public rate-limit windows and purges only the expired ones', () => withRollback(async (db) => {
  const buckets = createPublicRateLimitRepository(db);
  const window = {
    scope: 'public-write:ip',
    key: '203.0.113.7',
    windowStartedAt: NOW,
    expiresAt: '1998-07-14T10:01:00.000Z',
    limit: 2,
  };

  expect(await buckets.claim(window)).toBe(true);
  expect(await buckets.claim(window)).toBe(true);
  expect(await buckets.claim(window)).toBe(false);
  expect(await buckets.claim({ ...window, key: '203.0.113.8' })).toBe(true);
  expect(await buckets.claim({
    ...window,
    windowStartedAt: '1998-07-14T10:01:00.000Z',
    expiresAt: '1998-07-14T10:02:00.000Z',
  })).toBe(true);

  expect(await buckets.purgeExpired('1998-07-14T10:01:30.000Z')).toBe(1);
  expect(await buckets.claim({
    ...window,
    windowStartedAt: '1998-07-14T10:01:00.000Z',
    expiresAt: '1998-07-14T10:02:00.000Z',
  })).toBe(true);
  expect(await buckets.purgeExpired('1998-07-14T11:00:00.000Z')).toBe(1);
}));

it('counts an older claim in the current window without moving its start or expiry', () => withRollback(async (db) => {
  const buckets = createPublicRateLimitRepository(db);
  const earlier = { scope: 'public-read:ip', key: '203.0.113.7', windowStartedAt: NOW, expiresAt: '1998-07-14T10:01:00.000Z', limit: 3 };
  const current = { ...earlier, windowStartedAt: earlier.expiresAt, expiresAt: '1998-07-14T10:02:00.000Z' };
  const next = { ...current, windowStartedAt: current.expiresAt, expiresAt: '1998-07-14T10:03:00.000Z' };

  expect(await buckets.claim(current)).toBe(true);
  expect(await buckets.claim(earlier)).toBe(true);
  expect(await buckets.purgeExpired(earlier.expiresAt)).toBe(0);
  expect(await buckets.claim(current)).toBe(true);
  expect(await buckets.claim(earlier)).toBe(false);
  expect(await buckets.hasCapacity(earlier)).toBe(false);
  expect(await buckets.hasCapacity(current)).toBe(false);
  expect(await buckets.hasCapacity(next)).toBe(true);
  expect(await buckets.claim(next)).toBe(true);
  expect(await buckets.hasCapacity(next)).toBe(true);
}));
