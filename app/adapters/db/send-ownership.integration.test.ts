import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createEmailHmac } from '../crypto/email-hmac.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { campaignSends, emailOutbox, marketingContacts, members, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const at = '2026-11-28T00:00:00.000Z';
const hmac = createEmailHmac(Buffer.alloc(32, 7).toString('base64'));
const tenantId = 'workspace-a';
const payload = { kind: 'm2m-transactional', subject: 'Your receipt', text: 'Receipt details' } as const;
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_send_ownership', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values([tenantId, 'workspace-b'].map((id) => ({ id, slug: id, name: 'Workspace', createdAt: at })));
  await database.db.insert(members).values([
    { id: 'alice', tenantId, userId: 'u1', email: 'Alice@example.org', createdAt: at },
    { id: 'bob', tenantId, userId: 'u4', email: 'bob@example.org', createdAt: at },
    { id: 'duplicate-1', tenantId, userId: 'u2', email: 'shared@example.org', createdAt: at },
    { id: 'duplicate-2', tenantId, userId: 'u3', email: 'shared@example.org', createdAt: at },
  ]);
  await database.db.insert(marketingContacts).values([
    { id: 'contact-alice', tenantId, memberId: 'alice', email: 'alice@example.org', emailHmac: 'one', createdAt: at, updatedAt: at },
    { id: 'contact-conflict', tenantId, memberId: 'duplicate-1', email: 'bob@example.org', emailHmac: 'three', createdAt: at, updatedAt: at },
    { id: 'contact-only', tenantId, email: 'contact@example.org', emailHmac: 'two', createdAt: at, updatedAt: at },
  ]);
});

afterAll(async () => { await database?.close(); });

describe('transactional send ownership at enqueue', () => {
  it.each([
    ['alice@example.org', 'alice', 'contact-alice'],
    ['bob@example.org', 'bob', null],
    ['shared@example.org', null, null],
    ['contact@example.org', null, 'contact-only'],
    ['unknown@example.org', null, null],
  ])('resolves %s to the unambiguous member and the address contact', async (to, ownerMemberId, ownerContactId) => {
    const { db } = database;
    expect(await createEmailOutboxRepository(db).enqueue({ id: to, tenantId, to, payload, now: at, owner: { addressHmac: hmac.compute(tenantId, to) } })).toEqual({ ok: true, value: { id: to } });
    const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, to));
    expect(row).toMatchObject({ ownerMemberId, ownerContactId, ownerRecordedAt: expect.any(String), payload });
  });

  it.each([
    [null, 'contact@example.org', null, 'contact-only'],
    ['alice', 'alice@example.org', 'alice', 'contact-alice'],
    ['alice', 'bob@example.org', null, null],
  ])('verifies the consent confirmation owner %s against %s', async (memberId, to, ownerMemberId, ownerContactId) => {
    const { db } = database;
    const id = `consent-confirmation:${to}`;
    expect(await createEmailOutboxRepository(db).enqueue({ id, tenantId, to, now: at, owner: { memberId, contactId: null },
      payload: { kind: 'marketing-consent-confirmation', language: 'en', wording: 'Updates', confirmationUrl: 'https://example.org/confirm' },
    })).toEqual({ ok: true, value: { id } });
    const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, id));
    expect(row).toMatchObject({ ownerMemberId, ownerContactId, ownerRecordedAt: expect.any(String) });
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

it('rejects a recorded owner contact from another tenant for both send tables', async () => {
  const { db } = database;
  const owner = { tenantId: 'workspace-b', ownerContactId: 'contact-alice', ownerRecordedAt: at, createdAt: at };
  await expect(db.insert(emailOutbox).values({ ...owner, id: 'foreign-transactional', to: 'alice@example.org', kind: payload.kind, payload, nextAttemptAt: at })).rejects.toMatchObject({ cause: { code: '23503', constraint: 'email_outbox_tenant_owner_contact_fk' } });
  await expect(db.insert(campaignSends).values({ ...owner, id: 'foreign-marketing', email: 'alice@example.org', source: 'api', subject: 'News', status: 'sent' })).rejects.toMatchObject({ cause: { code: '23503', constraint: 'campaign_sends_tenant_owner_contact_fk' } });
});
