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

describe('checkout inline attempts', () => {
  it('advances the generation on every claim and attaches only for the current generation', async () => {
    const attempts = createCheckoutInlineAttemptRepository(database.db);
    expect(await attempts.claim(TENANT, ATTEMPT, NOW)).toEqual({ generation: 1, session: null });
    expect(await attempts.attach(TENANT, ATTEMPT, 1, { sessionId: 'cs_live_1', mode: 'live' }, NOW)).toBe(true);
    expect(await attempts.claim(TENANT, ATTEMPT, NOW)).toEqual({ generation: 2, session: { sessionId: 'cs_live_1', mode: 'live' } });
    expect(await attempts.attach(TENANT, ATTEMPT, 1, { sessionId: 'cs_live_stale', mode: 'live' }, NOW)).toBe(false);
    expect(await attempts.attach(TENANT, ATTEMPT, 2, null, NOW)).toBe(true);
    expect(await attempts.advance(TENANT, ATTEMPT, NOW)).toEqual({ generation: 3, session: null });
  });

  it('keeps attempts apart per workspace and never creates one on advance', async () => {
    const attempts = createCheckoutInlineAttemptRepository(database.db);
    expect(await attempts.advance(NEIGHBOUR, ATTEMPT, NOW)).toBeNull();
    expect(await attempts.attach(NEIGHBOUR, ATTEMPT, 1, { sessionId: 'cs_test_x', mode: 'test' }, NOW)).toBe(false);
    expect(await attempts.claim(NEIGHBOUR, ATTEMPT, NOW)).toEqual({ generation: 1, session: null });
  });

  it('refuses a session id without its mode', async () => {
    await expect(database.db.execute(sql`insert into checkout_inline_attempts (tenant_id, attempt_id, generation, provider_session_id, updated_at)
      values (${TENANT}, 'half-recorded', 1, 'cs_live_x', ${NOW})`)).rejects.toThrow();
  });
});
