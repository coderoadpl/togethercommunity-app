import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createCheckoutTestTokenRepository } from './checkout-test-tokens.js';
import * as dbSchema from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const NOW = '2026-12-23T10:00:00.000Z';
const EXPIRY = '2026-12-23T10:10:00.000Z';
const AFTER_EXPIRY = '2026-12-23T10:10:00.001Z';
const TENANT = 'tenant-checkout-test-token';
const NEIGHBOUR = 'tenant-checkout-test-token-neighbour';
const HOST = 'pay.example.net';

let database: Awaited<ReturnType<typeof createTestDatabase>>;

const hashOf = (seed: string) => seed.repeat(64).slice(0, 64);

const mint = async (seed: string, expiresAt = EXPIRY) => {
  const tokenHash = hashOf(seed);
  await createCheckoutTestTokenRepository(database.db).create(TENANT, {
    tenantId: TENANT, id: `token-${seed}`, tokenHash, checkoutHost: HOST, userId: 'user-staff', email: 'staff@example.com', createdAt: NOW, expiresAt,
  });
  return tokenHash;
};

const redeem = (tokenHash: string, overrides: { tenantId?: string; checkoutHost?: string; now?: string } = {}) =>
  createCheckoutTestTokenRepository(database.db).redeem(overrides.tenantId ?? TENANT, {
    tokenHash, checkoutHost: overrides.checkoutHost ?? HOST, now: overrides.now ?? NOW,
  });

const rowLockWaiters = async () => {
  const result: unknown = await database.db.execute(sql`select count(*)::int as waiting from pg_stat_activity
    where datname = current_database() and wait_event_type = 'Lock' and wait_event in ('transactionid', 'tuple')`);
  if (typeof result !== 'object' || result === null || !('rows' in result) || !Array.isArray(result.rows)) throw new Error('Missing lock state');
  const [row]: unknown[] = result.rows;
  if (typeof row !== 'object' || row === null || !('waiting' in row) || typeof row.waiting !== 'number') throw new Error('Missing lock state');
  return row.waiting;
};

const untilRowLockWaiter = async () => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await rowLockWaiters() > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('The competing redemption never waited for the row lock');
};

beforeAll(async () => {
  database = await createTestDatabase('together_checkout_test_tokens_test', baseDatabaseUrl);
  await database.db.insert(dbSchema.tenants).values([
    { id: TENANT, slug: 'checkout-test-token', name: 'Checkout test token', createdAt: NOW },
    { id: NEIGHBOUR, slug: 'checkout-test-token-neighbour', name: 'Neighbour', createdAt: NOW },
  ]);
}, 60_000);

afterAll(async () => {
  await database.close();
});

describe('checkout test token repository', () => {
  it('lets exactly one of two interleaved redemptions win', async () => {
    const tokenHash = await mint('a');
    const losers: Array<Promise<unknown>> = [];
    const winner = await database.db.transaction(async (tx) => {
      const won = await createCheckoutTestTokenRepository(tx).redeem(TENANT, { tokenHash, checkoutHost: HOST, now: NOW });
      losers.push(redeem(tokenHash));
      await untilRowLockWaiter();
      return won;
    });
    expect(winner).toEqual({ tenantId: TENANT, checkoutHost: HOST, userId: 'user-staff', email: 'staff@example.com' });
    expect(await Promise.all(losers)).toEqual([null]);
  });

  it('lets exactly one of many simultaneous redemptions win', async () => {
    const tokenHash = await mint('b');
    const results = await Promise.all(Array.from({ length: 8 }, () => redeem(tokenHash)));
    expect(results.filter((result) => result !== null)).toHaveLength(1);
    const [row] = await database.db.select({ redeemedAt: dbSchema.checkoutTestTokens.redeemedAt })
      .from(dbSchema.checkoutTestTokens).where(eq(dbSchema.checkoutTestTokens.tokenHash, tokenHash));
    expect(row?.redeemedAt?.toISOString()).toBe(NOW);
  });

  it('refuses a used, expired, unknown, other-workspace or other-host token alike', async () => {
    const used = await mint('c');
    expect(await redeem(used)).not.toBeNull();
    const expiring = await mint('d');
    const foreign = await mint('e');
    expect(await Promise.all([
      redeem(used),
      redeem(expiring, { now: EXPIRY }),
      redeem(expiring, { now: AFTER_EXPIRY }),
      redeem(hashOf('0')),
      redeem(foreign, { tenantId: NEIGHBOUR }),
      redeem(foreign, { checkoutHost: 'shop.example.net' }),
    ])).toEqual([null, null, null, null, null, null]);
    expect(await redeem(foreign)).not.toBeNull();
  });

  it('stores only the digest and refuses a value that is not one', async () => {
    await expect(createCheckoutTestTokenRepository(database.db).create(TENANT, {
      tenantId: TENANT, id: 'token-plain', tokenHash: 'ctt_plain-token-value', checkoutHost: HOST, userId: 'user-staff', email: 'staff@example.com', createdAt: NOW, expiresAt: EXPIRY,
    })).rejects.toThrow();
  });

  it('purges rows whose expiry is at or before the cutoff', async () => {
    const kept = await mint('9', '2026-12-25T00:00:00.000Z');
    const purged = await createCheckoutTestTokenRepository(database.db).purgeExpiredBefore(EXPIRY);
    expect(purged).toBeGreaterThan(0);
    const remaining = await database.db.select({ tokenHash: dbSchema.checkoutTestTokens.tokenHash, expiresAt: dbSchema.checkoutTestTokens.expiresAt })
      .from(dbSchema.checkoutTestTokens);
    expect(remaining.map((row) => row.tokenHash)).toEqual([kept]);
  });
});
