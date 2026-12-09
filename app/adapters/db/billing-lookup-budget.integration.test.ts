import { afterAll, beforeAll, expect, it } from 'vitest';

import { ok } from '#core/domain/index.js';
import { lookupCheckoutBilling } from '#core/server/index.js';

import { createPublicRateLimitRepository } from './repositories.js';
import { rateLimitBuckets } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
  database = await createTestDatabase('together_billing_lookup_budget', baseUrl);
});

afterAll(async () => { await database?.close(); });

it('keeps Warsaw daily counts separate when an old-day claim lands after midnight', async () => {
  const budgets = createPublicRateLimitRepository(database.db);
  const lookup = (now: string) => lookupCheckoutBilling({ nip: '0000000000', clientAddress: '192.0.2.1' }, {
    buckets: budgets, clock: { nowIso: () => now }, register: { lookup: async () => ok({ name: 'Example Company' }) },
  });
  const beforeMidnight = '2026-12-08T22:59:59.000Z';
  const afterMidnight = '2026-12-08T23:00:01.000Z';
  for (const now of [afterMidnight, beforeMidnight, afterMidnight]) {
    expect(await lookup(now)).toMatchObject({ ok: true });
  }
  const rows = await database.db.select({ scope: rateLimitBuckets.scope, key: rateLimitBuckets.key, count: rateLimitBuckets.count }).from(rateLimitBuckets);
  const counts = Object.fromEntries(rows.map(({ scope, key, count }) => [`${scope}:${key}`, count]));
  expect(counts).toEqual({
    'billing-lookup:ip:daily:192.0.2.1:2026-12-08': 1,
    'billing-lookup:ip:daily:192.0.2.1:2026-12-09': 2,
    'vat-register:public:daily:platform:2026-12-08': 1,
    'vat-register:public:daily:platform:2026-12-09': 2,
    'vat-register:daily:platform:2026-12-08': 1,
    'vat-register:daily:platform:2026-12-09': 2,
  });
  await expect(budgets.purgeExpired(afterMidnight)).resolves.toBe(3);
});
