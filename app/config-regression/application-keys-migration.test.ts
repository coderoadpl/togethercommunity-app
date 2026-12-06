import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const migration = join(import.meta.dirname, '..', 'drizzle', '0193_application_keys.sql');

describe('migration 0193', () => {
  it('adds key storage and private proof without changing or backfilling the member event table', () => {
    const sql = readFileSync(migration, 'utf8');
    const statements = sql.split('--> statement-breakpoint').map((statement) => statement.trim());
    expect(statements.map((statement) => statement.startsWith('LOCK TABLE ')
      ? statement
      : statement.match(/^(CREATE TABLE|CREATE (?:UNIQUE )?INDEX|CREATE FUNCTION|CREATE TRIGGER|ALTER TABLE) "([^"]+)"/u)?.slice(1)))
      .toEqual([
        ['CREATE FUNCTION', 'clear_member_sign_in_proofs'],
        ['CREATE FUNCTION', 'clear_account_sign_in_proofs'],
        'LOCK TABLE "tenants" IN SHARE ROW EXCLUSIVE MODE NOWAIT;',
        ['CREATE TABLE', 'application_keys'],
        ['CREATE INDEX', 'application_keys_tenant_created_id_idx'],
        ['CREATE UNIQUE INDEX', 'application_keys_key_hash_uidx'],
        ['CREATE TABLE', 'application_key_rate_limit_buckets'],
        'LOCK TABLE "member_events" IN SHARE ROW EXCLUSIVE MODE NOWAIT;',
        'LOCK TABLE "members", "user" IN ACCESS EXCLUSIVE MODE NOWAIT;',
        ['CREATE TABLE', 'member_sign_in_proofs'],
        ['CREATE INDEX', 'member_sign_in_proofs_member_account_idx'],
        ['CREATE INDEX', 'member_sign_in_proofs_account_idx'],
        ['ALTER TABLE', 'members'],
        ['ALTER TABLE', 'user'],
        ['CREATE TRIGGER', 'clear_member_sign_in_proofs_on_membership_change'],
        ['CREATE TRIGGER', 'clear_account_sign_in_proofs_on_account_id_change'],
      ]);
    expect(sql.match(/^.*"member_events".*$/gmu)).toEqual([
      'LOCK TABLE "member_events" IN SHARE ROW EXCLUSIVE MODE NOWAIT;',
      '    FOREIGN KEY ("tenant_id", "event_id") REFERENCES "member_events"("tenant_id", "id") ON DELETE CASCADE,',
    ]);
    expect(sql).not.toMatch(/\bINSERT\b/iu);
    for (const table of ['members', 'user']) {
      expect(statements).toContain([
        `ALTER TABLE "${table}"`,
        '  ADD COLUMN "sign_in_incarnation" uuid NOT NULL DEFAULT \'00000000-0000-0000-0000-000000000000\'::uuid,',
        '  ALTER COLUMN "sign_in_incarnation" SET DEFAULT gen_random_uuid();',
      ].join('\n'));
    }
    expect(sql.match(/NEW\."sign_in_incarnation" := gen_random_uuid\(\)/gu)).toHaveLength(2);
    for (const column of ['created_at', 'expires_at', 'revoked_at']) {
      expect(sql).toContain(`"${column}" timestamp(3) with time zone`);
    }
  });
});
