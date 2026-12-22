import { afterAll, beforeAll, expect, it } from 'vitest';

import { ok } from '#core/domain/index.js';
import { claimCheckoutBillingMinute, lookupCheckoutBilling } from '#core/server/index.js';

import { createPublicRateLimitRepository } from './repositories.js';
import { rateLimitBuckets } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
  database = await createTestDatabase('together_billing_lookup_budget', baseUrl);
});

afterAll(async () => { await database?.close(); });

const lookupAt = (now: string, tenantId = 't-1', clientAddress = '192.0.2.1') => lookupCheckoutBilling({ nip: '0000000000', tenantId, clientAddress }, {
  buckets: createPublicRateLimitRepository(database.db), clock: { nowIso: () => now }, register: { lookup: async () => ok({ name: 'Example Company' }) },
});

const bucketCounts = async () => {
  const rows = await database.db.select({ scope: rateLimitBuckets.scope, key: rateLimitBuckets.key, count: rateLimitBuckets.count }).from(rateLimitBuckets);
  return Object.fromEntries(rows.map(({ scope, key, count }) => [`${scope}:${key}`, count]));
};

it('keeps Warsaw daily counts separate when an old-day claim lands after midnight', async () => {
  const beforeMidnight = '2026-12-08T22:59:59.000Z';
  const afterMidnight = '2026-12-08T23:00:01.000Z';
  for (const now of [afterMidnight, beforeMidnight, afterMidnight]) {
    expect(await lookupAt(now)).toMatchObject({ ok: true });
  }
  expect(await bucketCounts()).toEqual({
    'billing-lookup:ip:daily:192.0.2.1:2026-12-08': 1,
    'billing-lookup:ip:daily:192.0.2.1:2026-12-09': 2,
    'vat-register:tenant:daily:t-1:2026-12-08': 1,
    'vat-register:tenant:daily:t-1:2026-12-09': 2,
    'vat-register:public:daily:platform:2026-12-08': 1,
    'vat-register:public:daily:platform:2026-12-09': 2,
    'vat-register:daily:platform:2026-12-08': 1,
    'vat-register:daily:platform:2026-12-09': 2,
  });
  await expect(createPublicRateLimitRepository(database.db).purgeExpired(afterMidnight)).resolves.toBe(4);
});

it('keeps the current minute count when a claim of the previous minute lands late', async () => {
  const deps = (now: string) => ({ buckets: createPublicRateLimitRepository(database.db), clock: { nowIso: () => now } });
  const previousMinute = '2026-12-10T10:00:59.900Z';
  const currentMinute = '2026-12-10T10:01:00.100Z';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    expect(await claimCheckoutBillingMinute('192.0.2.50', deps(currentMinute))).toEqual({ ok: true, value: undefined });
  }
  expect(await claimCheckoutBillingMinute('192.0.2.50', deps(previousMinute))).toEqual({ ok: true, value: undefined });
  expect(await claimCheckoutBillingMinute('192.0.2.50', deps(currentMinute))).toMatchObject({
    ok: false, error: { code: 'rate_limited', details: { retryAfterSeconds: 60 } },
  });
  const counts = await bucketCounts();
  expect(counts['billing-lookup:ip:192.0.2.50:2026-12-10T10:00:00.000Z']).toBe(1);
  expect(counts['billing-lookup:ip:192.0.2.50:2026-12-10T10:01:00.000Z']).toBe(5);
});

it('caps each workspace at thirty register lookups per Warsaw day without touching other workspaces', async () => {
  const now = '2026-12-11T12:00:00.000Z';
  for (let attempt = 0; attempt < 30; attempt += 1) {
    expect(await lookupAt(now, 't-capped', `198.51.100.${Math.floor(attempt / 10)}`)).toMatchObject({ ok: true });
  }
  expect(await lookupAt(now, 't-capped', '198.51.100.9')).toMatchObject({ ok: false, error: { code: 'rate_limited', details: { retryAfterSeconds: 39_600 } } });
  expect(await lookupAt(now, 't-other', '198.51.100.9')).toMatchObject({ ok: true });
  const counts = await bucketCounts();
  expect(counts['vat-register:tenant:daily:t-capped:2026-12-11']).toBe(30);
  expect(counts['vat-register:tenant:daily:t-other:2026-12-11']).toBe(1);
  expect(counts['billing-lookup:ip:daily:198.51.100.9:2026-12-11']).toBe(2);
  expect(counts['vat-register:public:daily:platform:2026-12-11']).toBe(31);
  expect(counts['vat-register:daily:platform:2026-12-11']).toBe(31);
});
