import { and, count, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { DELETED_MEMBER_DISPLAY, memberTombstone } from '#core/domain/index.js';

import { createEmailHmac } from '../crypto/email-hmac.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { createEmailSendRepository } from './email-sends.js';
import { createMemberErasureRepository } from './repositories.js';
import { emailEvents, emailOutbox, marketingContacts, members, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const queuedAt = '2026-11-28T00:00:00.000Z';
const deletedAt = '2026-11-28T01:00:00.000Z';
const supportEmail = 'support@example.org';
const hmac = createEmailHmac(Buffer.alloc(32, 7).toString('base64'));
const payload = { kind: 'm2m-transactional', subject: 'Your receipt', text: 'Receipt details' } as const;
const terminal = { status: 'failed', attempts: 2147483647, lastErrorCode: 'suppressed', lastError: 'Recipient erased' };
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  const url = process.env['DATABASE_URL'];
  if (url === undefined) throw new Error('DATABASE_URL is required');
  database = await createTestDatabase('together_cancel_owned_outbox', url);
});
afterAll(async () => { await database?.close(); });

const seedWorkspace = async (id: string) => {
  await database.db.insert(tenants).values({ id, slug: id, name: 'Workspace', createdAt: queuedAt, supportEmail });
  return id;
};

const seedMember = async (tenantId: string, memberId: string) => {
  const userId = `${tenantId}-${memberId}`;
  const email = `${userId}@example.org`;
  await database.db.insert(user).values({ id: userId, name: 'Member', email });
  await database.db.insert(members).values({ id: memberId, tenantId, userId, email, createdAt: queuedAt });
  return { email, userId };
};

const ownedRow = (id: string, tenantId: string, memberId: string, to: string) => ({
  id, tenantId, to, kind: payload.kind, payload, ownerMemberId: memberId, ownerRecordedAt: queuedAt,
  createdAt: queuedAt, nextAttemptAt: queuedAt,
});

const setup = async (id: string) => {
  const tenantId = await seedWorkspace(`workspace-${id}`);
  const memberId = id;
  const { email } = await seedMember(tenantId, memberId);
  return { tenantId, memberId, email, row: ownedRow(id, tenantId, memberId, email) };
};

const erase = (tenantId: string, memberId: string, severedUserId = memberTombstone(memberId).userId) =>
  createMemberErasureRepository(database.db, hmac).pseudonymize(tenantId, {
    memberId, deletedAt, severedUserId, tombstoneEmail: memberTombstone(memberId).email, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
  });

const send = (id: string) => database.db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, id) });
const skippedEvents = (tenantId: string, id: string) => database.db.select().from(emailEvents).where(and(
  eq(emailEvents.tenantId, tenantId), eq(emailEvents.refId, id), eq(emailEvents.type, 'skipped'),
));
const claim = async (attemptsCap: number) => {
  const result = await createEmailOutboxRepository(database.db).claimBatch({ attemptsCap, now: deletedAt, limit: 100, runId: 'worker' });
  if (!result.ok) throw new Error(result.error.message);
  return result.value.map(({ id }) => id);
};

const markFailed = async (id: string, attempts: number, error = 'Provider unavailable') => {
  const result = await createEmailOutboxRepository(database.db).markFailed({
    id, attempts, nextAttemptAt: deletedAt, failedAt: deletedAt, error, errorCode: 'unavailable',
    transport: 'platform', runId: 'worker',
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value.redacted;
};

it('cancels a queued owned send and records one address-free skipped event', async () => {
  const { tenantId, memberId, row } = await setup('queued');
  const { db } = database;
  const supportPayload = {
    kind: 'support-message', language: 'en', tenantName: 'Workspace', memberEmail: row.to,
    memberDisplay: 'Member', subject: 'Private message subject', body: 'Message details',
  } as const;
  await db.insert(emailOutbox).values([row, { ...row, id: 'member-support-message', kind: supportPayload.kind, payload: supportPayload }]);
  expect(await erase(tenantId, memberId)).toMatchObject({ alreadyDeleted: false });
  expect(await erase(tenantId, memberId)).toMatchObject({ alreadyDeleted: true });

  const cancelled = { ...terminal, redactedAt: expect.any(String) };
  expect.soft(await send(row.id)).toMatchObject({ ...cancelled, payload: { ...payload, subject: payload.kind } });
  expect.soft(await send('member-support-message')).toMatchObject({ ...cancelled, payload: { ...supportPayload, subject: supportPayload.kind } });
  const events = await skippedEvents(tenantId, row.id);
  expect(events).toEqual([expect.objectContaining({
    id: `${row.id}:skipped:erasure`, mailKind: 'transactional', type: 'skipped', meta: { reason: 'erasure' },
  })]);
  expect(new Date(events[0]?.occurredAt ?? '').toISOString()).toBe(deletedAt);
  expect(await createEmailSendRepository(db, hmac).findById(tenantId, 'transactional', row.id))
    .toMatchObject({ status: 'failed', failureCode: 'suppressed', failureMessage: null });
});

it('cancels a backlog larger than one event insert can bind', async () => {
  const { tenantId, memberId, row } = await setup('backlog');
  const { db } = database;
  const size = 8200;
  await db.execute(sql`insert into ${emailOutbox}
    (id, tenant_id, kind, "to", payload, owner_member_id, owner_recorded_at, created_at, next_attempt_at)
    select ${row.id} || '-' || n, ${tenantId}, ${row.kind}, ${row.to}, ${JSON.stringify(row.payload)}::jsonb,
      ${memberId}, ${queuedAt}::timestamptz, ${queuedAt}::timestamptz, ${queuedAt}::timestamptz
    from generate_series(1, ${size}::int) as backlog(n)`);

  expect(await erase(tenantId, memberId)).toMatchObject({ alreadyDeleted: false });

  expect(await db.select({ total: count() }).from(emailOutbox).innerJoin(emailEvents, and(
    eq(emailEvents.id, sql`${emailOutbox.id} || ':skipped:erasure'`), eq(emailEvents.tenantId, emailOutbox.tenantId),
    eq(emailEvents.refId, emailOutbox.id), eq(emailEvents.mailKind, 'transactional'), eq(emailEvents.type, 'skipped'),
    eq(emailEvents.occurredAt, deletedAt), eq(emailEvents.createdAt, deletedAt), sql`${emailEvents.meta} = '{"reason":"erasure"}'::jsonb`,
  )).where(and(
    eq(emailOutbox.tenantId, tenantId), eq(emailOutbox.status, 'failed'), eq(emailOutbox.attempts, terminal.attempts),
    eq(emailOutbox.lastErrorCode, terminal.lastErrorCode), eq(emailOutbox.lastError, terminal.lastError),
  ))).toEqual([{ total: size }]);
});

it('removes the cancelled send from pending and dispatchable mail', async () => {
  const { tenantId, memberId, row } = await setup('dispatch');
  const { db } = database;
  const { hasPendingForTenant } = createEmailOutboxRepository(db);
  if (hasPendingForTenant === undefined) throw new Error('Missing pending mail lookup');
  await db.insert(emailOutbox).values(row);
  expect(await hasPendingForTenant(tenantId)).toBe(true);
  await erase(tenantId, memberId);

  expect.soft(await hasPendingForTenant(tenantId)).toBe(false);
  expect(await claim(5)).not.toContain(row.id);
});

it('cancels retryable and exhausted failures even when the attempt cap is raised', async () => {
  const { tenantId, memberId, row } = await setup('failures');
  const { db } = database;
  await db.insert(emailOutbox).values([
    { ...row, status: 'failed', attempts: 2 },
    { ...row, id: 'exhausted', status: 'failed', attempts: 5 },
  ]);
  await erase(tenantId, memberId);

  expect.soft(await send(row.id)).toMatchObject(terminal);
  expect.soft(await send('exhausted')).toMatchObject(terminal);
  expect((await claim(6)).filter((id) => id === row.id || id === 'exhausted')).toEqual([]);
});

it('cancels a send recorded to an unlinked contact with the erased address HMAC', async () => {
  const { tenantId, memberId, row, email } = await setup('contact');
  const { db } = database;
  const contactId = 'address-contact';
  await db.insert(marketingContacts).values({
    id: contactId, tenantId, email, emailHmac: hmac.compute(tenantId, email), createdAt: queuedAt, updatedAt: queuedAt,
  });
  await db.insert(emailOutbox).values({ ...row, ownerMemberId: null, ownerContactId: contactId });
  await erase(tenantId, memberId);

  expect(await send(row.id)).toMatchObject({ ...terminal, ownerContactId: contactId });
});

it('leaves a send owned by another member queued even if its contact was erased', async () => {
  const { tenantId, memberId, row, email } = await setup('conflicting-owner');
  const { db } = database;
  const otherMemberId = 'other-member';
  const otherMember = await seedMember(tenantId, otherMemberId);
  const contactId = 'conflicting-owner-contact';
  await db.insert(marketingContacts).values({
    id: contactId, tenantId, email, emailHmac: hmac.compute(tenantId, email), createdAt: queuedAt, updatedAt: queuedAt,
  });
  await db.insert(emailOutbox).values({ ...row, to: otherMember.email, ownerMemberId: otherMemberId, ownerContactId: contactId });
  await erase(tenantId, memberId);

  expect(await send(row.id)).toMatchObject({ status: 'queued', attempts: 0, lastErrorCode: null });
  expect(await skippedEvents(tenantId, row.id)).toEqual([]);

  expect(await claim(5)).toContain(row.id);
  await markFailed(row.id, 1);
  expect(await send(row.id)).toMatchObject({ status: 'failed', attempts: 1, lastErrorCode: 'unavailable' });
  expect(await claim(5)).toContain(row.id);
  expect(await skippedEvents(tenantId, row.id)).toEqual([]);
});

it('cancels the owned send but excludes support, sending, ownerless, legacy, auth and other owners', async () => {
  const { tenantId, memberId, row, email } = await setup('exclusions');
  const { db } = database;
  const otherTenantId = await seedWorkspace('workspace-other');
  await seedMember(otherTenantId, memberId);
  await seedMember(tenantId, 'other-member');
  const authPayload = { kind: 'auth-magic-link' } as const;
  await db.insert(emailOutbox).values([
    row,
    { ...row, id: 'support', to: ` ${supportEmail.toUpperCase()} ` },
    { ...row, id: 'sending', status: 'sending', attempts: 1 },
    { ...row, id: 'ownerless', ownerMemberId: null },
    { ...row, id: 'legacy', ownerRecordedAt: null },
    { ...row, id: 'auth', kind: authPayload.kind, payload: authPayload },
    { ...row, id: 'other-owner', ownerMemberId: 'other-member' },
    ownedRow('other-workspace', otherTenantId, memberId, email),
  ]);
  await erase(tenantId, memberId);

  expect.soft(await send(row.id)).toMatchObject(terminal);
  expect(await send('sending')).toMatchObject({ status: 'sending', attempts: 1, lastErrorCode: null });
  const excludedIds = ['support', 'ownerless', 'legacy', 'auth', 'other-owner', 'other-workspace'];
  const excluded = await db.select().from(emailOutbox).where(inArray(emailOutbox.id, excludedIds));
  expect(excluded).toHaveLength(excludedIds.length);
  for (const item of excluded) expect(item).toMatchObject({ status: 'queued', attempts: 0, lastErrorCode: null });
  expect(await db.select().from(emailEvents).where(inArray(emailEvents.refId, [...excludedIds, 'sending']))).toEqual([]);
});

it('rolls back the queued-send cancellation and skipped event when a later erasure update fails', async () => {
  const { tenantId, memberId, row } = await setup('rollback');
  const { db } = database;
  const conflicting = await seedMember(tenantId, 'other-member');
  await db.insert(emailOutbox).values(row);

  await expect(erase(tenantId, memberId, conflicting.userId)).rejects.toMatchObject({ cause: { constraint: 'members_tenant_user_uidx' } });
  expect(await send(row.id)).toMatchObject({ status: 'queued', attempts: 0, lastErrorCode: null, redactedAt: null });
  expect(await skippedEvents(tenantId, row.id)).toEqual([]);

  expect(await erase(tenantId, memberId)).toMatchObject({ alreadyDeleted: false });
  expect(await send(row.id)).toMatchObject(terminal);
  expect(await skippedEvents(tenantId, row.id)).toHaveLength(1);
});

it('cancels a send that was handed to the dispatcher before erasure once it returns to the queue', async () => {
  const { tenantId, memberId, row } = await setup('stale-sending');
  const { db } = database;
  await db.insert(emailOutbox).values({ ...row, status: 'sending', attempts: 1 });
  await erase(tenantId, memberId);

  expect(await claim(5)).not.toContain(row.id);
  expect(await send(row.id)).toMatchObject({ ...terminal, payload: { ...payload, subject: payload.kind } });
  expect(await skippedEvents(tenantId, row.id)).toHaveLength(1);
  expect(await claim(5)).not.toContain(row.id);
});

it('cancels a recovered send on its final attempt', async () => {
  const { tenantId, memberId, row } = await setup('stale-final-attempt');
  await database.db.insert(emailOutbox).values({ ...row, status: 'sending', attempts: 4 });
  await erase(tenantId, memberId);

  expect(await claim(5)).not.toContain(row.id);
  expect(await send(row.id)).toMatchObject({ ...terminal, payload: { ...payload, subject: payload.kind } });
  expect(await skippedEvents(tenantId, row.id)).toHaveLength(1);
});

it('cancels a send whose dispatch fails after erasure instead of scheduling a retry', async () => {
  const { tenantId, memberId, row } = await setup('failed-after-erasure');
  const { db } = database;
  await db.insert(emailOutbox).values([
    { ...row, status: 'sending', attempts: 0, nextAttemptAt: deletedAt },
    { ...row, id: 'ownerless-after-erasure', ownerMemberId: null, status: 'sending', attempts: 0, nextAttemptAt: deletedAt },
  ]);
  await erase(tenantId, memberId);
  await markFailed(row.id, 1, `Mailbox ${row.to} rejected the message`);
  await markFailed('ownerless-after-erasure', 1);

  expect(await send(row.id)).toMatchObject({ ...terminal, payload: { ...payload, subject: payload.kind } });
  expect(await skippedEvents(tenantId, row.id)).toHaveLength(1);
  const [failed] = await database.db.select().from(emailEvents).where(eq(emailEvents.id, `${row.id}:failed:1`));
  expect(failed?.meta).toMatchObject({ error: '[erased]' });
  expect(JSON.stringify(failed?.meta)).not.toContain(row.to);
  expect(await send('ownerless-after-erasure')).toMatchObject({ status: 'failed', attempts: 1, lastErrorCode: 'unavailable' });
  const claimed = await claim(5);
  expect(claimed).not.toContain(row.id);
  expect(claimed).toContain('ownerless-after-erasure');
});

it('keeps scheduling retries for a failed send whose owner is not erased', async () => {
  const { row } = await setup('failed-live-owner');
  await database.db.insert(emailOutbox).values({ ...row, status: 'sending', attempts: 0, nextAttemptAt: deletedAt });
  expect(await markFailed(row.id, 1)).toBe(false);

  expect(await send(row.id)).toMatchObject({ status: 'failed', attempts: 1, lastErrorCode: 'unavailable' });
  expect(await claim(5)).toContain(row.id);
});

it('treats a failure of a send that no longer exists as redacted', async () => {
  expect(await markFailed('missing-send', 1, 'Mailbox someone@example.org rejected the message')).toBe(true);
});

it('applies the erasure exclusions when the dispatcher recovers interrupted sends', async () => {
  const { tenantId, memberId, row, email } = await setup('stale-exclusions');
  const { db } = database;
  const contactId = 'stale-exclusions-contact';
  await db.insert(marketingContacts).values({
    id: contactId, tenantId, email, emailHmac: hmac.compute(tenantId, email), createdAt: queuedAt, updatedAt: queuedAt,
  });
  const authPayload = { kind: 'auth-magic-link' } as const;
  const interrupted = { ...row, status: 'sending' as const, attempts: 1 };
  await db.insert(emailOutbox).values([
    { ...interrupted, id: 'stale-contact', ownerMemberId: null, ownerContactId: contactId },
    { ...interrupted, id: 'stale-support', to: supportEmail },
    { ...interrupted, id: 'stale-auth', kind: authPayload.kind, payload: authPayload },
  ]);
  await erase(tenantId, memberId);

  const claimed = await claim(5);
  expect(claimed).not.toContain('stale-contact');
  expect(await send('stale-contact')).toMatchObject(terminal);
  expect(await skippedEvents(tenantId, 'stale-contact')).toHaveLength(1);
  expect(claimed).toContain('stale-support');
  expect(await skippedEvents(tenantId, 'stale-support')).toEqual([]);
  expect(await send('stale-auth')).toMatchObject({ status: 'queued', attempts: 2, lastErrorCode: null });
  expect(await skippedEvents(tenantId, 'stale-auth')).toEqual([]);
});

it('keeps an exempt send of an erased owner retryable without storing the provider error text', async () => {
  const { tenantId, memberId, row } = await setup('failed-exempt-marked');
  await database.db.insert(emailOutbox).values({ ...row, to: supportEmail, status: 'sending', attempts: 0, nextAttemptAt: deletedAt });
  await erase(tenantId, memberId);
  expect(await markFailed(row.id, 1, `Mailbox ${row.to} rejected the message`)).toBe(true);

  expect(await send(row.id)).toMatchObject({ status: 'failed', attempts: 1, lastErrorCode: 'unavailable', lastError: null });
  const [failed] = await database.db.select().from(emailEvents).where(eq(emailEvents.id, `${row.id}:failed:1`));
  expect(failed?.meta).toMatchObject({ error: '[erased]' });
  expect(JSON.stringify(failed?.meta)).not.toContain(row.to);
  expect(await skippedEvents(tenantId, row.id)).toEqual([]);
  expect(await claim(5)).toContain(row.id);
});

it('keeps the cancellation when a recovered send settles late with a failure', async () => {
  const { tenantId, memberId, row } = await setup('late-settlement');
  await database.db.insert(emailOutbox).values({ ...row, status: 'sending', attempts: 1 });
  await erase(tenantId, memberId);
  expect(await claim(5)).not.toContain(row.id);
  await database.db.update(tenants).set({ supportEmail: row.to }).where(eq(tenants.id, tenantId));
  expect(await markFailed(row.id, 2, `Mailbox ${row.to} rejected the message`)).toBe(true);

  expect(await send(row.id)).toMatchObject({ ...terminal, transport: null, payload: { ...payload, subject: payload.kind } });
  expect((await database.db.select().from(emailEvents).where(eq(emailEvents.refId, row.id))).map((event) => event.type)).toEqual(['skipped']);
  expect(await skippedEvents(tenantId, row.id)).toHaveLength(1);
  expect(await claim(5)).not.toContain(row.id);
});

it('cancels a provider-deferred queued send above the attempt cap without restoring it', async () => {
  const { tenantId, memberId, row } = await setup('provider-deferred');
  await database.db.insert(emailOutbox).values({ ...row, attempts: 8, hadAmbiguousSend: false });
  const repo = createEmailOutboxRepository(database.db);
  expect(await repo.claimBatch({ now: queuedAt, limit: 100, attemptsCap: 5, runId: 'provider-worker' }))
    .toMatchObject({ ok: true, value: expect.arrayContaining([expect.objectContaining({ id: row.id, attempts: 8 })]) });
  expect((await repo.markFailed({ id: row.id, attempts: 9, nextAttemptAt: '2026-11-28T02:00:00.000Z', failedAt: queuedAt,
    error: 'Daily message quota exceeded.', errorCode: 'rate_limited', transport: 'tenant-ses', runId: 'provider-worker', retryable: true, hadAmbiguousSend: false })).ok).toBe(true);
  expect(await send(row.id)).toMatchObject({ status: 'queued', attempts: 9, hadAmbiguousSend: false });
  expect(await erase(tenantId, memberId)).toMatchObject({ alreadyDeleted: false });
  expect(await send(row.id)).toMatchObject(terminal);
  expect(await repo.hasPendingForTenant?.(tenantId)).toBe(false);
  expect(await claim(20)).not.toContain(row.id);
  expect(await skippedEvents(tenantId, row.id)).toHaveLength(1);
});
