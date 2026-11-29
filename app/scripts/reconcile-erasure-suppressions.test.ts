import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createEmailHmac } from '#adapters/crypto/email-hmac.js';
import { reconcileErasureSuppressions } from '#adapters/db/reconcile-erasure-suppressions.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { erasedMemberImports, marketingContacts, members, suppressions, tenants } from '#adapters/db/schema.js';

const execute = promisify(execFile);
const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const before = '2026-10-31T12:00:00.000Z';
const erasedAt = '2026-11-01T12:00:00.000Z';
const after = '2026-11-02T12:00:00.000Z';
const tenantId = 'reconcile';
const otherTenant = 'other-reconcile';
const masterKey = Buffer.alloc(32, 7).toString('base64');
const hmac = createEmailHmac(masterKey);
const key = (id: string) => hmac.compute(tenantId, `${id}@example.test`);
const addresses = ['manual', 'unsubscribe_global', 'complaint', 'hard_bounce', 'erasure', 'rejoin', 'operator', 'lifted-before-erasure', 'member-only'] as const;
const liveSuppressions = [
  { id: 'manual-live', reason: 'manual', email: 'manual-live@example.test' },
  { id: 'unsubscribe-live', reason: 'unsubscribe_global', email: 'unsubscribe-live@example.test' },
  { id: 'erasure-live', reason: 'erasure', email: null },
] as const;
const liveAddresses = [...liveSuppressions.map(({ id }) => id), 'without-suppression-live'];
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_reconcile_erasure', baseDatabaseUrl);
  const { db } = database;
  await db.insert(tenants).values([tenantId, otherTenant].map((id) => ({ id, slug: id, name: 'Example', createdAt: before })));
  await db.insert(erasedMemberImports).values([
    ...[...addresses, ...liveAddresses].map((id) => ({ memberId: id, tenantId, emailHmac: key(id), erasedAt })),
    { memberId: 'other', tenantId: otherTenant, emailHmac: key('member-only'), erasedAt },
  ]);
  await db.insert(members).values(liveAddresses.map((id) => ({
    id, tenantId, userId: id, email: `${id.toUpperCase()}@EXAMPLE.TEST`, createdAt: after,
  })));
  await db.insert(marketingContacts).values([
    ...['member-only', 'contact-only'].map((id) => ({ id, tenantId, email: `deleted-${id}@anonymized.invalid`, emailHmac: key(id), source: 'erasure', createdAt: before, updatedAt: erasedAt, archivedAt: erasedAt })),
    { id: 'not-erased', tenantId, email: 'not-erased@example.test', emailHmac: key('not-erased'), source: 'import', createdAt: before, updatedAt: erasedAt, archivedAt: erasedAt },
  ]);
  await db.insert(suppressions).values([
    ...(['manual', 'unsubscribe_global', 'complaint', 'hard_bounce', 'erasure'] as const).map((reason) => ({
      id: reason, tenantId, email: ['manual', 'unsubscribe_global'].includes(reason) ? `${reason}@example.test` : null,
      emailHmac: key(reason), reason, createdAt: before,
    })),
    ...liveSuppressions.map((row) => ({ ...row, tenantId, emailHmac: key(row.id), createdAt: before })),
    ...['rejoin', 'operator', 'lifted-before-erasure'].map((id) => ({
      id, tenantId, email: null, emailHmac: key(id), reason: 'erasure' as const, createdAt: before,
      liftedAt: id === 'lifted-before-erasure' ? before : after, liftedBy: id === 'rejoin' ? 'rejoin' : 'operator',
    })),
  ]);
}, 60_000);
afterAll(async () => { await database?.close(); });

const runWithKey = (secret: string, ...args: string[]) => execute(process.execPath, ['--import', 'tsx', 'scripts/reconcile-erasure-suppressions.ts', ...args], {
  env: { ...process.env, DATABASE_URL: database.url, SECRETS_MASTER_KEY: secret },
});

const run = async (...args: string[]) => {
  const result = await runWithKey(masterKey, ...args);
  expect(result.stderr).toBe('');
  return z.object({ tenants: z.number(), candidates: z.number(), protected: z.number(), liveMember: z.number(), liftsHonored: z.number(), toCreate: z.number(), toReplace: z.number(), written: z.number() }).strict().parse(JSON.parse(result.stdout));
};

it('refuses to apply with a mismatched key before writing any tenant and still allows dry runs', async () => {
  const wrongKey = Buffer.alloc(32, 8).toString('base64');
  const snapshot = () => database.db.select().from(suppressions).orderBy(suppressions.id);
  const before = await snapshot();
  const dryRun = await runWithKey(wrongKey);
  expect(dryRun.stderr).toBe('');
  expect(JSON.parse(dryRun.stdout)).toMatchObject({ tenants: 2, liveMember: 0, written: 0 });
  await expect(runWithKey(wrongKey, '--apply')).rejects.toMatchObject({
    code: 1,
    stdout: '',
    stderr: 'Could not reconcile erasure suppressions. Check DATABASE_URL, SECRETS_MASTER_KEY, and tenant selection.\nReason: hmac-key-mismatch\n',
  });
  expect(await snapshot()).toEqual(before);
}, 60_000);

it('defaults to dry run, honors explicit later lifts, and applies missing protections idempotently', async () => {
  const selected = ['--tenant', tenantId];
  const counts = { tenants: 1, candidates: 14, protected: 3, liveMember: 4, liftsHonored: 2, toCreate: 3, toReplace: 2 };
  expect(await run(...selected)).toEqual({ ...counts, written: 0 });
  const snapshot = () => database.db.select().from(suppressions);
  expect(await snapshot()).toHaveLength(11);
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
  for (const expected of liveSuppressions) {
    expect(rows.filter((row) => row.tenantId === tenantId && row.emailHmac === key(expected.id)))
      .toMatchObject([{ ...expected, liftedAt: null, liftedBy: null }]);
  }
  for (const id of ['rejoin', 'operator', 'not-erased', 'without-suppression-live']) expect(active(id)).toBeUndefined();
  expect(rows.some((row) => row.tenantId === otherTenant)).toBe(false);
  expect(await run(...selected, '--apply')).toEqual({ ...counts, protected: 8, toCreate: 0, toReplace: 0, written: 0 });
  expect(await run('--apply')).toEqual({ ...counts, tenants: 2, candidates: 15, protected: 8, toCreate: 1, toReplace: 0, written: 1 });
  expect((await snapshot()).find((row) => row.tenantId === otherTenant)).toMatchObject({ reason: 'erasure', email: null });
}, 60_000);

it('hashes live addresses once even when the tenant has more than one page of erasures', async () => {
  const { db, close } = await createTestDatabase('together_reconcile_pages', baseDatabaseUrl);
  try {
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Example', createdAt: before });
    await db.insert(members).values({ id: 'live', tenantId, userId: 'live', email: 'live@example.test', createdAt: after });
    const ids = Array.from({ length: 501 }, (_, i) => `erasure-${String(i)}`);
    await db.insert(erasedMemberImports).values([...ids, 'live'].map((id) => ({ memberId: id, tenantId, emailHmac: key(id), erasedAt })));
    const compute = vi.fn(hmac.compute);
    expect(await reconcileErasureSuppressions(db, { tenantId, apply: false, hmac: { compute } }))
      .toMatchObject({ tenants: 1, candidates: 502, liveMember: 1, toCreate: 501, written: 0 });
    expect(compute).toHaveBeenCalledExactlyOnceWith(tenantId, 'live@example.test');
  } finally {
    await close();
  }
}, 60_000);
