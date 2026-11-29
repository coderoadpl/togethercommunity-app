import { eq } from 'drizzle-orm';
import { createEmailHmac } from '../crypto/email-hmac.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createEmailOutboxRepository } from './email-outbox.js';
import { emailOutbox, marketingContacts, members, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const at = '2026-11-28T00:00:00.000Z';
const hmac = createEmailHmac(Buffer.alloc(32, 7).toString('base64'));
const tenantId = 'workspace-a';
const payload = { kind: 'm2m-transactional', subject: 'Your receipt', text: 'Receipt details' } as const;
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_send_ownership', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values([{ id: tenantId, slug: tenantId, name: 'Workspace A', createdAt: at }]);
  await database.db.insert(members).values([
    { id: 'alice', tenantId, userId: 'u1', email: 'Alice@example.org', createdAt: at },
    { id: 'duplicate-1', tenantId, userId: 'u2', email: 'shared@example.org', createdAt: at },
    { id: 'duplicate-2', tenantId, userId: 'u3', email: 'shared@example.org', createdAt: at },
  ]);
  await database.db.insert(marketingContacts).values([
    { id: 'contact-alice', tenantId, memberId: 'alice', email: 'alice@example.org', emailHmac: 'one', createdAt: at, updatedAt: at },
    { id: 'contact-only', tenantId, email: 'contact@example.org', emailHmac: 'two', createdAt: at, updatedAt: at },
  ]);
});

afterAll(async () => { await database?.close(); });

describe('transactional send ownership at enqueue', () => {
  it.each([
    ['alice@example.org', 'alice', 'contact-alice'],
    ['shared@example.org', null, null],
    ['contact@example.org', null, 'contact-only'],
    ['unknown@example.org', null, null],
  ])('resolves %s to the unambiguous member and the address contact', async (to, ownerMemberId, ownerContactId) => {
    const { db } = database;
    expect(await createEmailOutboxRepository(db).enqueue({ id: to, tenantId, to, payload, now: at, owner: { addressHmac: hmac.compute(tenantId, to) } })).toEqual({ ok: true, value: { id: to } });
    const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, to));
    expect(row).toMatchObject({ ownerMemberId, ownerContactId, ownerRecordedAt: expect.any(String), payload });
  });

  it('does not infer an owner for operator mail or global mail', async () => {
    const { db } = database;
    const outbox = createEmailOutboxRepository(db);
    const to = 'alice@example.org';
    for (const scope of [tenantId, null]) {
      const id = scope ?? 'global';
      expect((await outbox.enqueue({ id, tenantId: scope, to, payload, now: at, owner: { memberId: null, contactId: null } })).ok).toBe(true);
      const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, id));
      expect(row).toMatchObject({ ownerMemberId: null, ownerContactId: null, ownerRecordedAt: scope === null ? null : expect.any(String) });
    }
  });
});
