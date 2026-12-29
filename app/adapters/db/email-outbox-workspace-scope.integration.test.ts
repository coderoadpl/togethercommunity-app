import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { createEmailOutboxRepository, createPlatformAuthSendLog, createPlatformTransactionalPool } from './email-outbox.js';
import { emailEvents, emailOutbox, tenants, tenantTransactionalEmailPools } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const at = '2026-11-28T00:00:00.000Z';
const later = '2026-11-28T01:00:00.000Z';
const to = 'recipient@example.org';
const payload = { kind: 'm2m-transactional', subject: 'Your receipt', text: 'Receipt details' } as const;
const statements: { query: string; params: unknown[] }[] = [];
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase(
    'together_outbox_workspace_scope',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together',
    undefined,
    { logQuery: (query, params) => { statements.push({ query, params }); } },
  );
});

afterAll(async () => { await database?.close(); });

const workspacePair = async (name: string) => {
  const pair = { first: `${name}-a`, second: `${name}-b` };
  await database.db.insert(tenants).values(Object.values(pair).map((id) => ({ id, slug: id, name: 'Workspace', createdAt: at })));
  return pair;
};

const storeMessage = async (tenantId: string, id: string, values: Partial<typeof emailOutbox.$inferInsert> = {}) => {
  await database.db.insert(emailOutbox).values({
    id, tenantId, to, kind: payload.kind, payload, nextAttemptAt: at, createdAt: at, ownerRecordedAt: at, ...values,
  });
};

const storedMessage = async (id: string) => {
  const [row] = await database.db.select().from(emailOutbox).where(eq(emailOutbox.id, id));
  return row;
};

const storedPool = async (tenantId: string) => {
  const [row] = await database.db.select({ sent: tenantTransactionalEmailPools.sent, reserved: tenantTransactionalEmailPools.reserved })
    .from(tenantTransactionalEmailPools).where(eq(tenantTransactionalEmailPools.tenantId, tenantId));
  return row;
};

it('releases abandoned pool reservations only in the workspace whose usage is read', async () => {
  const { first, second } = await workspacePair('pool-release');
  await database.db.insert(tenantTransactionalEmailPools).values([
    { tenantId: first, sent: 1, reserved: 2, reservedAt: at },
    { tenantId: second, sent: 1, reserved: 2, reservedAt: at },
  ]);

  await createPlatformTransactionalPool(database.db).usage(first);

  expect(await storedPool(first)).toEqual({ sent: 1, reserved: 0 });
  expect(await storedPool(second)).toEqual({ sent: 1, reserved: 2 });
});

it('reads the pool usage of the requested workspace', async () => {
  const { first, second } = await workspacePair('pool-usage');
  await database.db.insert(tenantTransactionalEmailPools).values([
    { tenantId: first, sent: 11, reserved: 0 },
    { tenantId: second, sent: 12, reserved: 0 },
  ]);
  const pool = createPlatformTransactionalPool(database.db);

  expect(await pool.usage(first)).toEqual({ sent: 11, reserved: 0 });
  expect(await pool.usage(second)).toEqual({ sent: 12, reserved: 0 });
});

it('settles a pool reservation only in the sending workspace', async () => {
  const { first, second } = await workspacePair('pool-settle');
  await database.db.insert(tenantTransactionalEmailPools).values([
    { tenantId: first, sent: 0, reserved: 2, reservedAt: at },
    { tenantId: second, sent: 0, reserved: 2, reservedAt: at },
  ]);

  await createPlatformTransactionalPool(database.db).settle(first, true);

  expect(await storedPool(first)).toEqual({ sent: 1, reserved: 1 });
  expect(await storedPool(second)).toEqual({ sent: 0, reserved: 2 });
});

it('does not settle an auth message of another workspace', async () => {
  const { first, second } = await workspacePair('auth-settle');
  const log = createPlatformAuthSendLog(database.db);
  const id = 'auth-settle-message';
  expect(await log.queue({ id, tenantId: second, kind: 'auth-magic-link', to, now: at })).toEqual({ ok: true, value: undefined });
  const outcome = { ok: true, value: { messageId: 'auth-settle-provider-id' } } as const;

  expect(await log.settle({ id, tenantId: first, at: later, outcome })).toEqual({ ok: true, value: undefined });
  expect(await storedMessage(id)).toMatchObject({ tenantId: second, status: 'queued', sentAt: null, sesMessageId: null });

  expect(await log.settle({ id, tenantId: second, at: later, outcome })).toEqual({ ok: true, value: undefined });
  expect(await storedMessage(id)).toMatchObject({ tenantId: second, status: 'sent', sesMessageId: outcome.value.messageId });
});

it('limits the redaction of a newly queued message to its workspace', async () => {
  const { first } = await workspacePair('enqueue-redaction');
  const id = 'enqueue-redaction-message';
  statements.length = 0;

  expect(await createEmailOutboxRepository(database.db).enqueue({
    id, tenantId: first, to, payload, now: at, owner: { memberId: null, contactId: null },
  })).toEqual({ ok: true, value: { id } });

  const redactions = statements.filter(({ query }) => query.startsWith('update "email_outbox" set "redacted_at"'));
  expect(redactions).toHaveLength(1);
  expect(redactions[0]?.query).toContain('where ("email_outbox"."tenant_id" = $2 and "email_outbox"."id" = $3 and ');
  expect(redactions[0]?.params.slice(1, 3)).toEqual([first, id]);
});

it('correlates a provider message id only in the workspace that sent it', async () => {
  const { first, second } = await workspacePair('correlation');
  const id = 'correlation-message';
  const sesMessageId = 'correlation-provider-id';
  await storeMessage(second, id, { status: 'sent', sentAt: at, sesMessageId });
  const outbox = createEmailOutboxRepository(database.db);

  expect(await outbox.correlateBySesMessageId?.(first, sesMessageId)).toBeNull();
  expect(await outbox.correlateBySesMessageId?.(second, sesMessageId)).toMatchObject({ id, tenantId: second });
});

it('does not record a delivery on a message of another workspace', async () => {
  const { first, second } = await workspacePair('delivery');
  const id = 'delivery-message';
  await storeMessage(second, id, { status: 'sent', sentAt: at });
  const outbox = createEmailOutboxRepository(database.db);
  const deliver = (tenantId: string) => outbox.markDelivery?.({
    id, tenantId, status: 'delivered', occurredAt: later,
    event: { id: `${tenantId}:delivered`, tenantId, mailKind: 'transactional', refId: id, type: 'delivered', occurredAt: later, meta: null, createdAt: later },
  });

  expect(await deliver(first)).toEqual({ ok: true, value: undefined });
  expect(await storedMessage(id)).toMatchObject({ deliveryStatus: null, deliveryOccurredAt: null });
  expect(await database.db.select({ id: emailEvents.id }).from(emailEvents)
    .where(and(eq(emailEvents.tenantId, second), eq(emailEvents.refId, id)))).toEqual([]);

  expect(await deliver(second)).toEqual({ ok: true, value: undefined });
  expect(await storedMessage(id)).toMatchObject({ deliveryStatus: 'delivered' });
});
