import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => { database = await createTestDatabase('together_outbox_uncertain_migration', baseDatabaseUrl); });
afterAll(async () => { await database?.close(); });

describe('marketing outbox uncertain resolution migration', () => {
  it('backfills legacy uncertain rows from their last update and leaves every other row unresolved', async () => {
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      await client.query(`
        CREATE TEMP TABLE marketing_outbox (id text PRIMARY KEY, tenant_id text NOT NULL, status text NOT NULL, updated_at timestamptz NOT NULL);
        INSERT INTO marketing_outbox VALUES
          ('legacy-uncertain', 'tenant', 'uncertain', '2026-09-01T08:00:00Z'),
          ('sent', 'tenant', 'sent', '2026-09-01T09:00:00Z'),
          ('pending', 'tenant', 'pending', '2026-09-01T10:00:00Z');
      `);
      await client.query(readFileSync('drizzle/0197_marketing_outbox_uncertain_resolution.sql', 'utf8'));
      const rows = await client.query(`SELECT id, uncertain_at, uncertain_cause, transient_failures, resolution, resolved_at, resolved_by, operator_retries
        FROM marketing_outbox ORDER BY id`);
      expect(rows.rows).toEqual([
        { id: 'legacy-uncertain', uncertain_at: new Date('2026-09-01T08:00:00Z'), uncertain_cause: 'legacy', transient_failures: 0, resolution: null, resolved_at: null, resolved_by: null, operator_retries: 0 },
        { id: 'pending', uncertain_at: null, uncertain_cause: null, transient_failures: 0, resolution: null, resolved_at: null, resolved_by: null, operator_retries: 0 },
        { id: 'sent', uncertain_at: null, uncertain_cause: null, transient_failures: 0, resolution: null, resolved_at: null, resolved_by: null, operator_retries: 0 },
      ]);
      const indexes = await client.query(`SELECT indexname FROM pg_indexes
        WHERE schemaname = (SELECT nspname FROM pg_namespace WHERE oid = pg_my_temp_schema()) AND indexname LIKE 'marketing_outbox_%' ORDER BY indexname`);
      expect(indexes.rows.map((row: { indexname: string }) => row.indexname)).toEqual(['marketing_outbox_pkey', 'marketing_outbox_resolution_idx', 'marketing_outbox_uncertain_idx']);
    } finally {
      await client.end();
    }
  });
});
