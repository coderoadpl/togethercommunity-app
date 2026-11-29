import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { z } from 'zod';

import { createEmailHmac } from '#adapters/crypto/email-hmac.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { erasedMemberImports, marketingContacts, suppressions, tenants } from '#adapters/db/schema.js';

const execute = promisify(execFile);
const before = '2026-10-31T12:00:00.000Z';
const erasedAt = '2026-11-01T12:00:00.000Z';
const after = '2026-11-02T12:00:00.000Z';
const tenantId = 'reconcile';
const otherTenant = 'other-reconcile';
const hmac = createEmailHmac(Buffer.alloc(32, 7).toString('base64'));
const key = (id: string) => hmac.compute(tenantId, `${id}@example.test`);
const addresses = ['manual', 'unsubscribe_global', 'complaint', 'hard_bounce', 'erasure', 'rejoin', 'operator', 'lifted-before-erasure', 'member-only'] as const;
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_reconcile_erasure', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  const { db } = database;
  await db.insert(tenants).values([tenantId, otherTenant].map((id) => ({ id, slug: id, name: 'Example', createdAt: before })));
  await db.insert(erasedMemberImports).values([
    ...addresses.map((id) => ({ memberId: id, tenantId, emailHmac: key(id), erasedAt })),
    { memberId: 'other', tenantId: otherTenant, emailHmac: key('member-only'), erasedAt },
  ]);
  await db.insert(marketingContacts).values([
    ...['member-only', 'contact-only'].map((id) => ({ id, tenantId, email: `deleted-${id}@anonymized.invalid`, emailHmac: key(id), source: 'erasure', createdAt: before, updatedAt: erasedAt, archivedAt: erasedAt })),
    { id: 'not-erased', tenantId, email: 'not-erased@example.test', emailHmac: key('not-erased'), source: 'import', createdAt: before, updatedAt: erasedAt, archivedAt: erasedAt },
  ]);
  await db.insert(suppressions).values([
    ...(['manual', 'unsubscribe_global', 'complaint', 'hard_bounce', 'erasure'] as const).map((reason) => ({
      id: reason, tenantId, email: ['manual', 'unsubscribe_global'].includes(reason) ? `${reason}@example.test` : null,
      emailHmac: key(reason), reason, createdAt: before,
    })),
    ...['rejoin', 'operator', 'lifted-before-erasure'].map((id) => ({
      id, tenantId, email: null, emailHmac: key(id), reason: 'erasure' as const, createdAt: before,
      liftedAt: id === 'lifted-before-erasure' ? before : after, liftedBy: id === 'rejoin' ? 'rejoin' : 'operator',
    })),
  ]);
}, 60_000);
afterAll(async () => { await database?.close(); });

const run = async (...args: string[]) => {
  const result = await execute(process.execPath, ['--import', 'tsx', 'scripts/reconcile-erasure-suppressions.ts', ...args], {
    env: { ...process.env, DATABASE_URL: database.url },
  });
  expect(result.stderr).toBe('');
  return z.object({ tenants: z.number(), candidates: z.number(), protected: z.number(), liftsHonored: z.number(), toCreate: z.number(), toReplace: z.number(), written: z.number() }).strict().parse(JSON.parse(result.stdout));
};

it('defaults to dry run, honors explicit later lifts, and applies missing protections idempotently', async () => {
  const selected = ['--tenant', tenantId];
  const counts = { tenants: 1, candidates: 10, protected: 3, liftsHonored: 2, toCreate: 3, toReplace: 2 };
  expect(await run(...selected)).toEqual({ ...counts, written: 0 });
  const snapshot = () => database.db.select().from(suppressions);
  expect(await snapshot()).toHaveLength(8);
  expect(await run(...selected, '--apply')).toEqual({ ...counts, written: 5 });
  const rows = await snapshot();
  const active = (id: string) => rows.find((row) => row.tenantId === tenantId && row.emailHmac === key(id) && row.liftedAt === null);
  for (const id of ['manual', 'unsubscribe_global', 'member-only', 'contact-only', 'lifted-before-erasure']) {
    expect(active(id)).toMatchObject({ reason: 'erasure', email: null, meta: null });
  }
  for (const id of ['manual', 'unsubscribe_global']) {
    expect(rows.find((row) => row.id === id)).toMatchObject({ email: null, liftedAt: expect.any(String), liftedBy: null });
  }
  for (const id of ['complaint', 'hard_bounce', 'erasure']) expect(active(id)).toMatchObject({ id, reason: id });
  for (const id of ['rejoin', 'operator', 'not-erased']) expect(active(id)).toBeUndefined();
  expect(rows.some((row) => row.tenantId === otherTenant)).toBe(false);
  expect(await run(...selected, '--apply')).toEqual({ ...counts, protected: 8, toCreate: 0, toReplace: 0, written: 0 });
  expect(await run('--apply')).toEqual({ ...counts, tenants: 2, candidates: 11, protected: 8, toCreate: 1, toReplace: 0, written: 1 });
  expect((await snapshot()).find((row) => row.tenantId === otherTenant)).toMatchObject({ reason: 'erasure', email: null });
}, 60_000);
