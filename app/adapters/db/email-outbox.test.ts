import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { err, internal, ok, type Member, type ProductGrant } from '#core/domain/index.js';
import { dispatchEmailBatch } from '#core/server/index.js';

import type { Db } from './client.js';
import { createEmailOutboxRepository, createEnrollmentTransactionPort, createPlatformAuthSendLog, createPlatformTransactionalPool } from './email-outbox.js';
import { createEmailEventRepository } from './email-events.js';
import { createEmailSendRepository } from './email-sends.js';
import { createLockWaitWatch } from './lock-wait-test-helpers.js';
import { appendEmailSentMemberEvents, createMemberEventRepository } from './member-events.js';
import { createSchedulerRunRepository } from './scheduler-runs.js';
import { emailEvents, emailOutbox, memberEvents, members, productGrants, products, schedulerRuns, tenantTransactionalEmailPools, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';

const NOW = '2026-07-21T12:00:00.000Z';
let db: Db;
let databaseUrl: string;
let closeTestDatabase: () => Promise<void>;
const { takeAfterHolderCommits } = createLockWaitWatch(beforeEach);

afterAll(async () => {
  await closeTestDatabase();
});

beforeAll(async () => {
  const testDatabase = await createTestDatabase('together_email_outbox_test', baseDatabaseUrl);
  db = testDatabase.db;
  databaseUrl = testDatabase.url;
  closeTestDatabase = testDatabase.close;
  await db.insert(tenants).values({ id: 'tenant-outbox', slug: 'outbox', name: 'Outbox', createdAt: NOW });
  await db.insert(products).values({ id: 'product-outbox', tenantId: 'tenant-outbox', type: 'course', slug: 'course', title: 'Course', description: '', priceCents: 0, currency: 'PLN', published: true, accessItems: [], createdAt: NOW });
}, 60000);

beforeEach(async () => {
  await db.delete(emailOutbox);
  await db.delete(tenantTransactionalEmailPools);
  await db.delete(schedulerRuns);
  await db.delete(productGrants);
  await db.delete(memberEvents);
  await db.delete(members);
});

let schedulerRunId = 0;
const instrumentation = () => ({
  ids: { nextId: () => `scheduler-run-${String(++schedulerRunId)}` },
  runs: createSchedulerRunRepository(db),
  trigger: 'manual' as const,
});

const payload = (url = 'https://example.test/sign-in') => ({
  kind: 'magic-link' as const,
  language: 'en',
  tenantName: 'Together',
  url,
});

const enqueue = async (id: string, now = NOW, tenantId: string | null = null, memberId: string | null = null) => {
  const result = await createEmailOutboxRepository(db).enqueue({ owner: { memberId, contactId: null }, id, tenantId, to: `${id}@example.test`, payload: payload(`https://example.test/${id}`), now });
  expect(result.ok).toBe(true);
};

describe('email outbox database adapter', () => {
  it('atomically deduplicates concurrent notification enqueues and their queued events', async () => {
    const repo = createEmailOutboxRepository(db);
    const input = { owner: { memberId: null, contactId: null }, id: 'notification:retry-1', tenantId: 'tenant-outbox', to: 'recipient@example.test', payload: payload(), now: NOW, onConflict: 'keep-existing' as const };
    const results = await Promise.all(Array.from({ length: 4 }, () => repo.enqueue(input)));
    expect(results.every((result) => result.ok)).toBe(true);
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.id, input.id))).toHaveLength(1);
    expect(await db.select().from(emailEvents).where(eq(emailEvents.id, `${input.id}:queued`))).toHaveLength(1);
    await db.update(emailOutbox).set({ status: 'sent', sentAt: NOW }).where(eq(emailOutbox.id, input.id));
    expect((await repo.enqueue(input)).ok).toBe(true);
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.id, input.id))).toEqual([
      expect.objectContaining({ status: 'sent', to: input.to }),
    ]);
    expect(await db.select().from(emailEvents).where(eq(emailEvents.id, `${input.id}:queued`))).toHaveLength(1);
  });

  it('keeps the message queued under the same id during the wait when the session default is repeatable read', async () => {
    const input = { owner: { memberId: null, contactId: null }, id: 'notification:waited', tenantId: 'tenant-outbox', to: 'recipient@example.test', payload: payload(), now: NOW, onConflict: 'keep-existing' as const };
    const enqueueOn = (session: Db) => createEmailOutboxRepository(session).enqueue(input);
    expect(await takeAfterHolderCommits({ databaseUrl, sessionDefault: 'repeatable read', hold: enqueueOn, take: enqueueOn })).toEqual(ok({ id: input.id }));
    expect(await db.select().from(emailEvents).where(eq(emailEvents.id, `${input.id}:queued`))).toHaveLength(1);
  });

  it('keeps an existing message after recipient and payload changes only when explicitly requested', async () => {
    const repo = createEmailOutboxRepository(db);
    const input = { owner: { memberId: null, contactId: null }, id: 'notification:context-change', tenantId: 'tenant-outbox', to: 'recipient@example.test', payload: payload(), now: NOW };
    expect((await repo.enqueue(input)).ok).toBe(true);
    await db.update(emailOutbox).set({ status: 'sent', sentAt: NOW }).where(eq(emailOutbox.id, input.id));
    const original = await db.select().from(emailOutbox).where(eq(emailOutbox.id, input.id));
    const changed = { ...input, to: 'changed@example.test', payload: { ...payload('https://example.test/changed'), language: 'pl' } };
    expect(await repo.enqueue(changed)).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(await repo.enqueue({ ...changed, onConflict: 'keep-existing' })).toEqual(ok({ id: input.id }));
    expect(await repo.enqueue({ ...changed, tenantId: null, onConflict: 'keep-existing' }))
      .toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.id, input.id))).toEqual(original);
    expect(await db.select().from(emailEvents).where(eq(emailEvents.refId, input.id))).toEqual([
      expect.objectContaining({ type: 'queued' }),
    ]);
  });

  it.each([
    { field: 'tenant', replacement: { tenantId: null } },
    { field: 'recipient', replacement: { to: 'another@example.test' } },
    { field: 'payload', replacement: { payload: payload('https://example.test/another') } },
    { field: 'source app', replacement: { sourceApp: 'another-app' } },
    { field: 'transport requirement', replacement: { tenantTransportRequired: true } },
  ])('rejects a conflicting $field without changing the existing message', async ({ field, replacement }) => {
    const repo = createEmailOutboxRepository(db);
    const input = { owner: { memberId: null, contactId: null }, id: 'collision-' + field, tenantId: 'tenant-outbox', to: 'recipient@example.test', payload: payload(), now: NOW };
    expect((await repo.enqueue(input)).ok).toBe(true);
    expect(await repo.enqueue({ ...input, ...replacement })).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.id, input.id)))
      .toEqual([expect.objectContaining({ tenantId: input.tenantId, to: input.to, payload: input.payload, sourceApp: null, tenantTransportRequired: false })]);
    expect(await db.select().from(emailEvents).where(eq(emailEvents.id, input.id + ':queued'))).toHaveLength(1);
  });

  it('emits a typed member event when a transactional email is sent', async () => {
    await db.insert(members).values({
      id: 'member-email-sent',
      tenantId: 'tenant-outbox',
      userId: 'user-email-sent',
      email: 'email-sent@example.test',
      createdAt: NOW,
    });
    await enqueue('email-sent', NOW, 'tenant-outbox', 'member-email-sent');
    await createEmailOutboxRepository(db).markSent({
      id: 'email-sent',
      sentAt: NOW,
      sesMessageId: 'ses-email-sent',
      transport: 'platform',
      runId: 'run-email-sent',
    });

    expect(await createMemberEventRepository(db).listForMember(
      'tenant-outbox',
      'member-email-sent',
    )).toContainEqual(expect.objectContaining({
      type: 'email-sent',
      payload: expect.objectContaining({
        sendId: 'email-sent',
        mailKind: 'transactional',
        source: 'magic-link',
        transport: 'platform',
      }),
    }));
  });

  it('records platform auth mail as redacted sent metadata', async () => {
    const token = 'auth-token-never-store';
    await db.insert(members).values({
      id: 'member-auth-log',
      tenantId: 'tenant-outbox',
      userId: 'user-auth-log',
      email: 'auth-log@example.test',
      createdAt: NOW,
    });

    const authSendLog = createPlatformAuthSendLog(db);
    expect(await authSendLog.queue({
      id: 'auth-log-send',
      tenantId: 'tenant-outbox',
      to: 'auth-log@example.test',
      kind: 'auth-magic-link',
      authUserId: 'user-auth-log',
      now: NOW,
    })).toEqual(ok(undefined));
    expect(await authSendLog.settle({
      id: 'auth-log-send',
      tenantId: 'tenant-outbox',
      at: NOW,
      outcome: ok({ messageId: 'ses-auth-log', transport: 'platform' }),
    })).toEqual(ok(undefined));

    const [stored] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, 'auth-log-send'));
    expect(stored).toMatchObject({
      kind: 'auth-magic-link',
      status: 'sent',
      sesMessageId: 'ses-auth-log',
      transport: 'platform',
      ownerMemberId: 'member-auth-log',
      ownerContactId: null,
      ownerRecordedAt: expect.any(String),
    });
    const serializedRow = JSON.stringify(stored);
    expect(serializedRow).not.toContain('http');
    expect(serializedRow).not.toContain(token);

    const page = await createEmailSendRepository(db, { compute: (tenantId, email) => tenantId + ':' + email }).listPage('tenant-outbox', { limit: 10 });
    expect(page.sends).toContainEqual(expect.objectContaining({
      id: 'auth-log-send',
      source: 'auth-magic-link',
      sourceKind: 'auth-magic-link',
      subject: 'auth-magic-link',
      recipient: 'auth-log@example.test',
      status: 'sent',
      transport: 'platform',
    }));

    const events = await createEmailEventRepository(db).listByRef('tenant-outbox', 'transactional', 'auth-log-send');
    expect(events.map((event) => event.type)).toEqual(['queued', 'accepted']);
    for (const event of events) {
      const serializedPayload = JSON.stringify(event.meta);
      expect(serializedPayload).not.toContain('http');
      expect(serializedPayload).not.toContain(token);
    }

    const memberHistory = await createMemberEventRepository(db).listForMember('tenant-outbox', 'member-auth-log');
    expect(memberHistory).toContainEqual(expect.objectContaining({
      type: 'email-sent',
      payload: expect.objectContaining({
        sendId: 'auth-log-send',
        source: 'auth-magic-link',
        subject: 'auth-magic-link',
        transport: 'platform',
      }),
    }));
    expect(JSON.stringify(memberHistory)).not.toContain('http');
    expect(JSON.stringify(memberHistory)).not.toContain(token);

    expect(await authSendLog.queue({
      id: 'auth-log-failed',
      tenantId: 'tenant-outbox',
      to: 'auth-log@example.test',
      kind: 'auth-password-reset',
      authUserId: 'unmapped-auth-user',
      now: NOW,
    })).toEqual(ok(undefined));
    expect(await authSendLog.settle({
      id: 'auth-log-failed',
      tenantId: 'tenant-outbox',
      at: NOW,
      outcome: err(internal(`https://example.test/reset?token=${token}&code=123456`)),
    })).toEqual(ok(undefined));
    const [failed] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, 'auth-log-failed'));
    const failedEvents = await createEmailEventRepository(db).listByRef('tenant-outbox', 'transactional', 'auth-log-failed');
    expect(failed).toMatchObject({
      kind: 'auth-password-reset',
      status: 'failed',
      transport: 'platform',
      lastError: null,
      lastErrorCode: 'internal',
      ownerMemberId: null,
      ownerContactId: null,
      ownerRecordedAt: expect.any(String),
    });
    expect(failedEvents.map((event) => event.type)).toEqual(['queued', 'failed']);
    expect(JSON.stringify({ failed, failedEvents })).not.toContain('http');
    expect(JSON.stringify({ failed, failedEvents })).not.toContain(token);
    expect(JSON.stringify({ failed, failedEvents })).not.toContain('123456');
  });

  it('finalizes a reclaimed send when its member event already has an earlier sent time', async () => {
    const tenantId = 'tenant-outbox';
    const memberId = 'member-reclaimed';
    const sentAt = '2026-07-21T12:16:00.000Z';
    await db.insert(members).values({
      id: memberId, tenantId, userId: 'user-reclaimed',
      email: 'reclaimed@example.test', createdAt: NOW,
    });
    await enqueue('reclaimed', NOW, tenantId, memberId);
    const repository = createEmailOutboxRepository(db);
    const claim = { limit: 10, now: NOW, attemptsCap: 5, runId: 'run-reclaimed' };
    await repository.claimBatch(claim);
    await appendEmailSentMemberEvents(db, {
      tenantId, ownerMemberId: memberId, sendId: 'reclaimed',
      mailKind: 'transactional', subject: 'Original subject', source: 'magic-link',
      transport: 'platform', occurredAt: NOW,
    });
    const reclaimed = await repository.claimBatch({ ...claim, now: sentAt });
    expect(reclaimed).toMatchObject({ ok: true, value: [expect.objectContaining({ id: 'reclaimed' })] });
    expect(await repository.markSent({
      id: 'reclaimed', sentAt, sesMessageId: 'ses-reclaimed',
      transport: 'platform', runId: 'run-reclaimed',
    })).toEqual(ok(undefined));
    const [row] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, 'reclaimed'));
    expect(row).toMatchObject({ status: 'sent' });
    expect(new Date(row?.sentAt ?? '').toISOString()).toBe(sentAt);
    expect(await createMemberEventRepository(db).listForMember(tenantId, memberId)).toEqual([
      expect.objectContaining({ type: 'email-sent', occurredAt: NOW }),
    ]);
    expect(await repository.claimBatch({ ...claim, now: sentAt })).toEqual(ok([]));
  });

  it('atomically reserves only the remaining platform pool capacity', async () => {
    await db.insert(tenantTransactionalEmailPools).values({
      tenantId: 'tenant-outbox',
      sent: 998,
      reserved: 0,
    });
    const pool = createPlatformTransactionalPool(db);

    const reservations = await Promise.all(
      Array.from({ length: 5 }, () => pool.reserve('tenant-outbox', 1000)),
    );

    expect(reservations.filter(Boolean)).toHaveLength(2);
    expect(await pool.usage('tenant-outbox')).toEqual({ sent: 998, reserved: 2 });
    await Promise.all([pool.settle('tenant-outbox', true), pool.settle('tenant-outbox', false)]);
    expect(await pool.usage('tenant-outbox')).toEqual({ sent: 999, reserved: 0 });
  });

  it('counts cap-exempt sends past the platform limit without a reservation', async () => {
    const pool = createPlatformTransactionalPool(db);

    await pool.recordCapExemptSend('tenant-outbox');
    expect(await pool.usage('tenant-outbox')).toEqual({ sent: 1, reserved: 0 });

    await db.update(tenantTransactionalEmailPools)
      .set({ sent: 1000 })
      .where(eq(tenantTransactionalEmailPools.tenantId, 'tenant-outbox'));
    await pool.recordCapExemptSend('tenant-outbox');

    expect(await pool.usage('tenant-outbox')).toEqual({ sent: 1001, reserved: 0 });
    expect(await pool.reserve('tenant-outbox', 1000)).toBe(false);
  });

  it('reclaims platform reservations abandoned by a crashed dispatcher', async () => {
    await db.insert(tenantTransactionalEmailPools).values({
      tenantId: 'tenant-outbox',
      sent: 999,
      reserved: 1,
      reservedAt: new Date(Date.now() - 16 * 60 * 1000).toISOString(),
    });
    const pool = createPlatformTransactionalPool(db);

    expect(await pool.usage('tenant-outbox')).toEqual({ sent: 999, reserved: 0 });
    expect(await pool.reserve('tenant-outbox', 1000)).toBe(true);
    expect(await pool.reserve('tenant-outbox', 1000)).toBe(false);
  });

  it('keeps an abandoned reservation ageing while later sends reserve and settle', async () => {
    await db.insert(tenantTransactionalEmailPools).values({
      tenantId: 'tenant-outbox',
      sent: 0,
      reserved: 1,
      reservedAt: new Date(Date.now() - 14 * 60 * 1000).toISOString(),
    });
    const pool = createPlatformTransactionalPool(db);

    expect(await pool.reserve('tenant-outbox', 1000)).toBe(true);
    await pool.settle('tenant-outbox', true);

    const [row] = await db.select({
      stillAgeing: sql<boolean>`${tenantTransactionalEmailPools.reservedAt} < now() - interval '13 minutes'`,
    }).from(tenantTransactionalEmailPools)
      .where(eq(tenantTransactionalEmailPools.tenantId, 'tenant-outbox'));

    expect(row?.stillAgeing).toBe(true);
    expect(await pool.usage('tenant-outbox')).toEqual({ sent: 1, reserved: 1 });
  });

  it('rolls member, grant, and outbox writes back together', async () => {
    const member: Member = { id: 'member-rollback', tenantId: 'tenant-outbox', userId: 'user-rollback', email: 'rollback@example.test', displayName: null, tags: [], marketingConsents: {}, externalCustomerIds: {}, createdAt: NOW, deletedAt: null, bannedAt: null, bannedReason: null, bannedByUserId: null, dmOptOutAt: null };
    const grant: ProductGrant = {
      mode: 'live', id: 'grant-rollback', tenantId: 'tenant-outbox', memberId: member.id, productId: 'product-outbox', source: 'manual', startsAt: NOW, expiresAt: null, legacyId: null, createdAt: NOW };
    const result = await createEnrollmentTransactionPort(db).run(async (transaction) => {
      await transaction.members.create('tenant-outbox', member);
      await transaction.grants.createGrant('tenant-outbox', grant);
      await transaction.emailOutbox.enqueue({ owner: { memberId: null, contactId: null }, id: 'email-rollback', tenantId: 'tenant-outbox', to: member.email, payload: payload(), now: NOW });
      return err(internal('forced rollback'));
    });
    expect(result).toEqual(err(internal('forced rollback')));
    expect(await db.select().from(members).where(eq(members.id, member.id))).toEqual([]);
    expect(await db.select().from(productGrants).where(eq(productGrants.id, grant.id))).toEqual([]);
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.id, 'email-rollback'))).toEqual([]);
  });

  it.each(['sent', 'sending'] as const)('ignores a late failure from a worker whose lease another worker recovered and left %s', async (status) => {
    const repo = createEmailOutboxRepository(db);
    const id = `late-failure-${status}`;
    const recoveredAt = new Date(Date.parse(NOW) + 16 * 60 * 1000).toISOString();
    const claim = (runId: string, now: string) => repo.claimBatch({ now, limit: 10, attemptsCap: 5, runId });
    await enqueue(id, NOW, 'tenant-outbox');
    expect(await claim('worker-a', NOW)).toMatchObject({ ok: true, value: [{ id, attempts: 0 }] });
    expect(await claim('worker-b', recoveredAt)).toMatchObject({ ok: true, value: [{ id, attempts: 1 }] });
    if (status === 'sent') {
      expect(await repo.markSent({ id, sentAt: recoveredAt, sesMessageId: 'accepted-b', transport: 'platform', runId: 'worker-b' })).toEqual(ok(undefined));
    }
    const readRow = async () => (await db.select().from(emailOutbox).where(eq(emailOutbox.id, id)))[0];
    const held = await readRow();

    const lateFailure = await repo.markFailed({
      id, attempts: 1, nextAttemptAt: recoveredAt, failedAt: recoveredAt, error: 'Provider unavailable', errorCode: 'unavailable', transport: 'platform', runId: 'worker-a',
    });

    expect(held).toMatchObject({ status, attempts: 1, sesMessageId: status === 'sent' ? 'accepted-b' : null });
    expect(await readRow()).toEqual(held);
    expect((await db.select({ type: emailEvents.type }).from(emailEvents).where(eq(emailEvents.refId, id))).map((event) => event.type)).not.toContain('failed');
    expect(await claim('worker-c', recoveredAt)).toEqual(ok([]));
    expect(lateFailure).toEqual(ok({ applied: false, redacted: true }));
  });

  it('does not send a platform message again after a late failure', async () => {
    const repo = createEmailOutboxRepository(db);
    const id = 'late-platform-failure';
    const recoveredAt = new Date(Date.parse(NOW) + 16 * 60 * 1000).toISOString();
    const claim = (runId: string, now: string) => repo.claimBatch({ now, limit: 10, attemptsCap: 5, runId });
    await enqueue(id);
    expect(await claim('worker-a', NOW)).toMatchObject({ ok: true, value: [{ id, tenantId: null, attempts: 0 }] });
    expect(await claim('worker-b', recoveredAt)).toMatchObject({ ok: true, value: [{ id, attempts: 1 }] });
    expect(await repo.markSent({ id, sentAt: recoveredAt, sesMessageId: 'accepted-b', transport: 'platform', runId: 'worker-b' })).toEqual(ok(undefined));
    expect(await repo.markFailed({ id, attempts: 1, nextAttemptAt: recoveredAt, failedAt: recoveredAt, error: 'Provider unavailable', errorCode: 'unavailable', transport: 'platform', runId: 'worker-a' })).toMatchObject({ ok: true });

    expect(await claim('worker-c', recoveredAt)).toEqual(ok([]));
    expect(await db.select({ status: emailOutbox.status, sesMessageId: emailOutbox.sesMessageId }).from(emailOutbox)).toEqual([{ status: 'sent', sesMessageId: 'accepted-b' }]);
  });

  it('ends a recovered lease at a lowered cap without reusing its attempt or reviving it at a higher cap', async () => {
    const repo = createEmailOutboxRepository(db);
    const id = 'mixed-attempts-caps';
    const later = (minutes: number) => new Date(Date.parse(NOW) + minutes * 60 * 1000).toISOString();
    const claim = (runId: string, now: string, attemptsCap: number) => repo.claimBatch({ now, limit: 10, attemptsCap, runId });
    const fail = (runId: string, now: string, attempts: number) => repo.markFailed({
      id, attempts, nextAttemptAt: now, failedAt: now, error: 'Provider unavailable', errorCode: 'unavailable', transport: 'platform', runId,
    });
    const readRow = async () => (await db.select().from(emailOutbox).where(eq(emailOutbox.id, id)))[0];
    await enqueue(id);
    expect(await claim('first', NOW, 5)).toMatchObject({ ok: true, value: [{ id, attempts: 0 }] });
    await fail('first', NOW, 1);
    expect(await claim('worker-a', NOW, 5)).toMatchObject({ ok: true, value: [{ id, attempts: 1 }] });
    expect(await claim('lower-cap', later(16), 1)).toEqual(ok([]));
    expect.soft(await readRow()).toMatchObject({ status: 'failed', attempts: 2 });
    expect.soft(await claim('worker-b', later(16), 5)).toEqual(ok([]));
    const held = await readRow();

    await fail('worker-a', later(16), 2);

    expect(await readRow()).toEqual(held);
    expect(held).toMatchObject({ status: 'failed', attempts: 2, nextAttemptAt: expect.stringContaining('9999-12-31') });
    expect(await claim('worker-c', later(16), 5)).toEqual(ok([]));
  });

  it('reclaims stale sending rows without touching fresh leases or exceeding the attempts cap', async () => {
    await Promise.all([
      enqueue('stale-sending'),
      enqueue('fresh-sending'),
      enqueue('exhausted-sending', NOW, 'tenant-outbox'),
    ]);
    const staleAt = new Date(Date.parse(NOW) - 16 * 60 * 1000).toISOString();
    await db
      .update(emailOutbox)
      .set({ status: 'sending', nextAttemptAt: staleAt })
      .where(eq(emailOutbox.id, 'stale-sending'));
    await db
      .update(emailOutbox)
      .set({ status: 'sending', nextAttemptAt: NOW })
      .where(eq(emailOutbox.id, 'fresh-sending'));
    await db
      .update(emailOutbox)
      .set({ status: 'sending', attempts: 2, nextAttemptAt: staleAt })
      .where(eq(emailOutbox.id, 'exhausted-sending'));

    const sent: string[] = [];
    const result = await dispatchEmailBatch({
      emailOutbox: createEmailOutboxRepository(db, 3),
      events: createEmailEventRepository(db),
      email: {
        send: async (message) => {
          sent.push(message.to);
          return ok({ messageId: message.to, transport: 'platform' as const });
        },
      },
      clock: { nowIso: () => NOW },
      logger: console,
      batchSize: 10,
      attemptsCap: 3,
      backoffBaseMs: 1000,
      backoffCapMs: 10000,
      ...instrumentation(),
    });

    expect(result).toEqual(ok({ attemptsMade: 1, sentCount: 1, failedCount: 1 }));
    expect(sent).toEqual(['stale-sending@example.test']);
    const rows = await db.select().from(emailOutbox);
    expect(rows.find((row) => row.id === 'stale-sending')).toMatchObject({
      status: 'sent',
      attempts: 1,
    });
    const fresh = rows.find((row) => row.id === 'fresh-sending');
    expect(fresh).toMatchObject({
      status: 'sending',
      attempts: 0,
    });
    expect(new Date(fresh?.nextAttemptAt ?? '').toISOString()).toBe(NOW);
    expect(rows.find((row) => row.id === 'exhausted-sending')).toMatchObject({
      status: 'failed',
      attempts: 3,
    });
    await expect(
      createEmailOutboxRepository(db, 3).hasPendingForTenant?.('tenant-outbox'),
    ).resolves.toBe(false);
  });

  it('excludes redacted auth rows from marketing dispatcher claims and tenant pending checks', async () => {
    const authSendLog = createPlatformAuthSendLog(db);
    expect(await authSendLog.queue({
      id: 'auth-queued',
      tenantId: 'tenant-outbox',
      to: 'auth-queued@example.test',
      kind: 'auth-magic-link',
      now: NOW,
    })).toEqual(ok(undefined));
    expect(await authSendLog.queue({
      id: 'auth-failed',
      tenantId: 'tenant-outbox',
      to: 'auth-failed@example.test',
      kind: 'auth-password-reset',
      now: NOW,
    })).toEqual(ok(undefined));
    expect(await authSendLog.settle({
      id: 'auth-failed',
      tenantId: 'tenant-outbox',
      at: NOW,
      outcome: err(internal('platform transport failed')),
    })).toEqual(ok(undefined));

    const repository = createEmailOutboxRepository(db);
    await expect(repository.hasPendingForTenant?.('tenant-outbox')).resolves.toBe(false);

    await enqueue('regular-pending', NOW, 'tenant-outbox');
    await expect(repository.hasPendingForTenant?.('tenant-outbox')).resolves.toBe(true);

    const sent: string[] = [];
    const result = await dispatchEmailBatch({
      emailOutbox: repository,
      events: createEmailEventRepository(db),
      email: {
        send: async (message) => {
          sent.push(message.to);
          return ok({ messageId: message.to, transport: 'platform' as const });
        },
      },
      clock: { nowIso: () => NOW },
      logger: console,
      batchSize: 10,
      attemptsCap: 3,
      backoffBaseMs: 1000,
      backoffCapMs: 10000,
      ...instrumentation(),
    });

    expect(result).toEqual(ok({ attemptsMade: 1, sentCount: 1, failedCount: 0 }));
    expect(sent).toEqual(['regular-pending@example.test']);
    expect(await repository.hasPendingForTenant?.('tenant-outbox')).toBe(false);

    const rows = await db.select().from(emailOutbox);
    expect(rows.find((row) => row.id === 'auth-queued')).toMatchObject({
      status: 'queued',
      attempts: 1,
      transport: 'platform',
    });
    expect(rows.find((row) => row.id === 'auth-failed')).toMatchObject({
      status: 'failed',
      attempts: 1,
      transport: 'platform',
    });
    expect(rows.find((row) => row.id === 'regular-pending')).toMatchObject({
      status: 'sent',
      attempts: 0,
    });
  });

  it('never sends a row twice when dispatchers race', async () => {
    await enqueue('race-one');
    const sent: string[] = [];
    const deps = {
      emailOutbox: createEmailOutboxRepository(db),
      events: createEmailEventRepository(db),
      email: { send: async (message: { to: string }) => { sent.push(message.to); return ok({ messageId: message.to, transport: 'platform' as const }); } },
      clock: { nowIso: () => NOW },
      logger: console,
      batchSize: 10,
      attemptsCap: 3,
      backoffBaseMs: 1000,
      backoffCapMs: 10000,
      ...instrumentation(),
    };
    await Promise.all([dispatchEmailBatch(deps), dispatchEmailBatch(deps)]);
    expect(sent.filter((to) => to === 'race-one@example.test')).toHaveLength(1);
  });

  it('limits a claim to the configured batch size', async () => {
    await Promise.all(Array.from({ length: 5 }, (_, index) => enqueue(`rate-${String(index)}`)));
    const result = await dispatchEmailBatch({
      emailOutbox: createEmailOutboxRepository(db),
      events: createEmailEventRepository(db),
      email: { send: async (message: { to: string }) => ok({ messageId: message.to, transport: 'platform' as const }) },
      clock: { nowIso: () => NOW },
      logger: console,
      batchSize: 2,
      attemptsCap: 3,
      backoffBaseMs: 1000,
      backoffCapMs: 10000,
      ...instrumentation(),
    });
    expect(result).toEqual(ok({ attemptsMade: 2, sentCount: 2, failedCount: 0 }));
  });

  it('backs off exponentially and logs a terminal failure at the attempts cap', async () => {
    const id = 'terminal-failure';
    await enqueue(id);
    let now = NOW;
    const logger = { error: vi.fn() };
    const deps = {
      emailOutbox: createEmailOutboxRepository(db),
      events: createEmailEventRepository(db),
      email: { send: async () => err(internal('sender unavailable')) },
      clock: { nowIso: () => now },
      logger,
      batchSize: 1,
      attemptsCap: 3,
      backoffBaseMs: 1000,
      backoffCapMs: 10000,
      ...instrumentation(),
    };
    const nextTimes: string[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await dispatchEmailBatch(deps);
      const row = (await db.select().from(emailOutbox).where(eq(emailOutbox.id, id)))[0];
      expect(row).toBeDefined();
      nextTimes.push(row?.nextAttemptAt ?? '');
      now = row === undefined ? now : new Date(row.nextAttemptAt).toISOString();
    }
    expect(Date.parse(nextTimes[1] ?? '') - Date.parse(nextTimes[0] ?? '')).toBe(2000);
    const row = (await db.select().from(emailOutbox).where(eq(emailOutbox.id, id)))[0];
    expect(row).toMatchObject({ status: 'failed', attempts: 3, lastError: 'sender unavailable' });
    expect(logger.error).toHaveBeenCalledOnce();
  });
});
