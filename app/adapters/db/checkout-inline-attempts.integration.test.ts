import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createCheckoutInlineAttemptRepository } from './checkout-inline-attempts.js';
import * as dbSchema from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const NOW = '2026-12-22T10:00:00.000Z';
const TENANT = 'tenant-inline-attempts';
const NEIGHBOUR = 'tenant-inline-attempts-neighbour';
const ATTEMPT = '0b6f7d8e-2f43-4a51-9c1d-6a2e5b7c8d90';

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_checkout_inline_attempts_test', baseDatabaseUrl);
  for (const id of [TENANT, NEIGHBOUR]) await database.db.insert(dbSchema.tenants).values({ id, slug: id, name: id, createdAt: NOW });
}, 120_000);

afterAll(async () => {
  await database.close();
});

const LATER = '2026-12-22T10:05:00.000Z';
const ATTEMPT_B = '5a9c3e21-7b4d-4f80-8e6a-2c1d0f9b3a47';
const live = (sessionId: string) => ({ sessionId, mode: 'live' as const });

describe('checkout inline attempts', () => {
  it('advances the generation on every claim, marks it unrecorded and records only for the current generation', async () => {
    const attempts = createCheckoutInlineAttemptRepository(database.db);
    expect(await attempts.claim(TENANT, ATTEMPT, NOW)).toEqual({ generation: 1, session: null, unrecordedSince: null });
    expect(await attempts.record(TENANT, ATTEMPT, 1, live('cs_live_1'), NOW)).toBe(true);
    expect(await attempts.claim(TENANT, ATTEMPT, LATER)).toEqual({ generation: 2, session: live('cs_live_1'), unrecordedSince: null });
    expect(await attempts.record(TENANT, ATTEMPT, 1, live('cs_live_stale'), NOW)).toBe(false);
    expect(await attempts.settle(TENANT, ATTEMPT, 2, LATER, LATER)).toBe(true);
    expect(await attempts.retire(TENANT, ATTEMPT, null, LATER)).toEqual({ generation: 3, session: null, unrecordedSince: LATER });
  });

  it('keeps the first unrecorded instant until a session is recorded', async () => {
    const attempts = createCheckoutInlineAttemptRepository(database.db);
    await attempts.claim(TENANT, ATTEMPT_B, NOW);
    expect(await attempts.claim(TENANT, ATTEMPT_B, LATER)).toEqual({ generation: 2, session: null, unrecordedSince: NOW });
    expect(await attempts.record(TENANT, ATTEMPT_B, 2, live('cs_live_b'), LATER)).toBe(true);
    expect(await attempts.claim(TENANT, ATTEMPT_B, LATER)).toEqual({ generation: 3, session: live('cs_live_b'), unrecordedSince: null });
  });

  it('ignores a late retire of an older generation once a newer session is recorded', async () => {
    const attempts = createCheckoutInlineAttemptRepository(database.db);
    const attempt = '3e8d1f60-9a2b-4c75-b1e4-7f0a6d2c5b18';
    await attempts.claim(TENANT, attempt, NOW);
    await attempts.record(TENANT, attempt, 1, live('cs_live_a'), NOW);
    await attempts.claim(TENANT, attempt, LATER);
    expect(await attempts.record(TENANT, attempt, 2, live('cs_live_b'), LATER)).toBe(true);
    expect(await attempts.retire(TENANT, attempt, 1, LATER)).toBeNull();
    expect(await attempts.retire(TENANT, attempt, 2, LATER)).toEqual({ generation: 3, session: live('cs_live_b'), unrecordedSince: null });
  });

  it('keeps attempts apart per workspace and never creates one on retire', async () => {
    const attempts = createCheckoutInlineAttemptRepository(database.db);
    expect(await attempts.retire(NEIGHBOUR, ATTEMPT, null, NOW)).toBeNull();
    expect(await attempts.record(NEIGHBOUR, ATTEMPT, 1, { sessionId: 'cs_test_x', mode: 'test' }, NOW)).toBe(false);
    expect(await attempts.claim(NEIGHBOUR, ATTEMPT, NOW)).toEqual({ generation: 1, session: null, unrecordedSince: null });
  });

  it('refuses a session id without its mode', async () => {
    await expect(database.db.execute(sql`insert into checkout_inline_attempts (tenant_id, attempt_id, generation, provider_session_id, updated_at)
      values (${TENANT}, 'half-recorded', 1, 'cs_live_x', ${NOW})`)).rejects.toThrow();
  });
});
