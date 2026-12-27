import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { isoDateTimeSchema } from '#core/domain/marketing-email.js';
import type { MarketingThrottleRepository } from '#core/server/ports.js';
import { InMemoryMarketingThrottleRepository } from '#core/server/testing/marketing-fakes.js';

import type { Db } from './client.js';
import { createMarketingThrottleRepository } from './marketing-repositories.js';
import { marketingThrottleBuckets, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const TENANT = 'quota-acme';
const OLDER = '1998-07-22T10:00:00.000Z';
const NEWER = '1998-07-22T10:01:00.000Z';
const EARLIER_MICROSECOND = isoDateTimeSchema.parse('1998-07-22T10:01:00.123100Z');
const LATER_MICROSECOND = isoDateTimeSchema.parse('1998-07-22T10:01:00.123900Z');
const input = {
  requested: 1, now: NEWER, ratePerSecond: 10, dailyQuota: 100,
  sentLast24Hours: 99, quotaSnapshotAt: NEWER,
};
let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  const database = await createTestDatabase('together_marketing_throttle_test', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  db = database.db;
  close = database.close;
  await db.insert(tenants).values({ id: TENANT, slug: TENANT, name: 'Acme', createdAt: OLDER });
}, 60_000);

afterAll(async () => { await close(); });

describe.each(['PostgreSQL', 'in-memory'] as const)('marketing throttle snapshot order (%s)', (implementation) => {
  let repository: MarketingThrottleRepository;

  beforeEach(async () => {
    await db.delete(marketingThrottleBuckets).where(eq(marketingThrottleBuckets.tenantId, TENANT));
    repository = implementation === 'PostgreSQL' ? createMarketingThrottleRepository(db) : new InMemoryMarketingThrottleRepository();
  });

  it('accepts exactly one of two claims in reverse snapshot order with one daily place left', async () => {
    expect(await repository.claim(TENANT, input)).toBe(true);
    expect(await repository.claim(TENANT, { ...input, quotaSnapshotAt: OLDER })).toBe(false);
    expect(await repository.claim(TENANT, input)).toBe(false);
  });

  it('keeps the initial snapshot when the first claim is refused for daily capacity', async () => {
    expect(await repository.claim(TENANT, { ...input, sentLast24Hours: 100 })).toBe(false);
    expect(await repository.claim(TENANT, { ...input, quotaSnapshotAt: OLDER, sentLast24Hours: 0 })).toBe(false);
    expect(await repository.claim(TENANT, input)).toBe(true);
  });

  it('refuses an older snapshot within the same millisecond', async () => {
    expect(await repository.claim(TENANT, { ...input, quotaSnapshotAt: LATER_MICROSECOND, sentLast24Hours: 0 })).toBe(true);
    expect(await repository.claim(TENANT, { ...input, quotaSnapshotAt: EARLIER_MICROSECOND, sentLast24Hours: 0 })).toBe(false);
  });

  it('resets reservations for a newer snapshot within the same millisecond', async () => {
    expect(await repository.claim(TENANT, { ...input, quotaSnapshotAt: EARLIER_MICROSECOND })).toBe(true);
    expect(await repository.claim(TENANT, { ...input, quotaSnapshotAt: LATER_MICROSECOND })).toBe(true);
    expect(await repository.claim(TENANT, { ...input, quotaSnapshotAt: LATER_MICROSECOND })).toBe(false);
  });

  it.each([
    ['1998-07-22T10:01:00.1234005Z', '1998-07-22T10:01:00.123400Z'],
    ['1998-07-22T10:01:00.1234015Z', '1998-07-22T10:01:00.123402Z'],
    ['1998-07-22T10:01:00.9999999Z', '1998-07-22T10:01:01.000000Z'],
  ])('shares reservations after PostgreSQL rounds %s to %s', async (unrounded, rounded) => {
    expect(await repository.claim(TENANT, { ...input, quotaSnapshotAt: isoDateTimeSchema.parse(unrounded) })).toBe(true);
    expect(await repository.claim(TENANT, { ...input, quotaSnapshotAt: isoDateTimeSchema.parse(rounded) })).toBe(false);
  });

  it('refuses an older sent count even when retaining reservations would leave room', async () => {
    expect(await repository.claim(TENANT, { ...input, sentLast24Hours: 90 })).toBe(true);
    expect(await repository.claim(TENANT, { ...input, sentLast24Hours: 0, quotaSnapshotAt: OLDER })).toBe(false);
    expect(await repository.claim(TENANT, { ...input, requested: 9, sentLast24Hours: 90 })).toBe(true);
    expect(await repository.claim(TENANT, { ...input, sentLast24Hours: 90 })).toBe(false);
  });

  it('compares snapshot instants rather than timestamp spellings', async () => {
    expect(await repository.claim(TENANT, input)).toBe(true);
    expect(await repository.claim(TENANT, { ...input, quotaSnapshotAt: '1998-07-22T12:01:00+02:00' })).toBe(false);
  });

  it('does not consume rate tokens or advance the snapshot on a refused claim', async () => {
    expect(await repository.claim(TENANT, { ...input, sentLast24Hours: 0 })).toBe(true);
    expect(await repository.claim(TENANT, { ...input, requested: 9, sentLast24Hours: 0, quotaSnapshotAt: OLDER })).toBe(false);
    expect(await repository.claim(TENANT, { ...input, quotaSnapshotAt: '1998-07-22T10:02:00.000Z', sentLast24Hours: 100 })).toBe(false);
    expect(await repository.claim(TENANT, { ...input, requested: 9, sentLast24Hours: 0 })).toBe(true);
  });

  it('keeps rate and same-snapshot daily reservations shared across concurrent claims', async () => {
    const claims = await Promise.all([
      repository.claim(TENANT, input),
      repository.claim(TENANT, input),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it('still resets reservations for a newer snapshot that omits an earlier reservation', async () => {
    expect(await repository.claim(TENANT, { ...input, quotaSnapshotAt: OLDER })).toBe(true);
    expect(await repository.claim(TENANT, input)).toBe(true);
    expect(await repository.claim(TENANT, input)).toBe(false);
  });
});

it('leaves every stored bucket field unchanged after a late older claim', async () => {
  await db.delete(marketingThrottleBuckets).where(eq(marketingThrottleBuckets.tenantId, TENANT));
  const repository = createMarketingThrottleRepository(db);
  expect(await repository.claim(TENANT, input)).toBe(true);
  const before = await db.select().from(marketingThrottleBuckets).where(eq(marketingThrottleBuckets.tenantId, TENANT));
  expect(await repository.claim(TENANT, { ...input, now: '1998-07-22T10:02:00.000Z', quotaSnapshotAt: OLDER })).toBe(false);
  expect(await db.select().from(marketingThrottleBuckets).where(eq(marketingThrottleBuckets.tenantId, TENANT))).toEqual(before);
});
