import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import journal from '../drizzle/meta/_journal.json' with { type: 'json' };
import fingerprint from '../drizzle/meta/schema-fingerprint.json' with { type: 'json' };

const sql = readFileSync(new URL('../drizzle/0173_organization_stripe_endpoints.sql', import.meta.url), 'utf8');

describe('organization Stripe endpoint migration', () => {
  it('adds only the endpoint table without changing existing tables or closed sets', () => {
    expect(sql.match(/CREATE TABLE/g)).toHaveLength(1);
    expect(sql).toContain('CREATE TABLE "organization_stripe_endpoints"');
    expect(sql).not.toMatch(/\b(?:ALTER|DROP|UPDATE|DELETE|INSERT|TRIGGER|FUNCTION|TYPE)\b(?! CASCADE)/);
    expect(sql).toContain('REFERENCES "organizations"("id") ON DELETE CASCADE');
    expect(sql).toContain('PRIMARY KEY ("organization_id", "mode")');
    expect(sql).toContain('CHECK ("mode" IN (\'live\', \'test\'))');
  });

  it('pins the next contiguous journal entry above the previous timestamp', () => {
    const entry = journal.entries.find((row) => row.tag === '0173_organization_stripe_endpoints');
    expect(entry).toEqual({ idx: 173, version: '7', when: 1795564617530, tag: '0173_organization_stripe_endpoints', breakpoints: true });
    expect(journal.entries.find((row) => row.idx === 172)?.when).toBeLessThan(entry?.when ?? 0);
  });

  it('records the encrypted current and previous envelopes in the fingerprint', () => {
    const table = fingerprint.schema.tables.find((row) => row.name === 'organization_stripe_endpoints');
    expect(table?.columns.map((column) => column.name).sort()).toEqual([
      'api_version', 'auth_tag', 'ciphertext', 'endpoint_id', 'iv', 'mode', 'organization_id',
      'previous_auth_tag', 'previous_ciphertext', 'previous_expires_at', 'previous_iv', 'updated_at', 'updated_by_user_id',
    ]);
    expect(table?.columns.filter((column) => !column.notNull).map((column) => column.name).sort()).toEqual([
      'previous_auth_tag', 'previous_ciphertext', 'previous_expires_at', 'previous_iv',
    ]);
    expect(fingerprint.schema.constraints.some((row) => row.table === 'organization_stripe_endpoints' && row.name === 'organization_stripe_endpoints_previous_secret_check')).toBe(true);
  });
});
