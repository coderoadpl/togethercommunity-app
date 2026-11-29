import { and, eq, inArray, isNull, lt, lte, notInArray, or, sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { bigserial, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  capabilitiesForApiKey, DELETED_MEMBER_DISPLAY, memberSchema, memberTombstone, ok, renderEmailOutboxPayload,
  type EmailEventMailKind, type EmailEventType, type TenantApiKey,
} from '#core/domain/index.js';
import { previousReleaseEmailSchemas, type PreviousReleaseSuppressionInput } from '#core/domain/testing/previous-release-email-schemas.js';
import { dispatchEmailBatch, getM2mTransactionalMessage, type TransactionalEmailSender } from '#core/server/index.js';

import { createEmailHmac } from '../crypto/email-hmac.js';

import type { Db } from './client.js';
import { createEmailEventRepository } from './email-events.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { createEmailSendRepository } from './email-sends.js';
import { directoryCtx } from './marketing-contact-test-fixture.js';
import { createSuppressionRepository } from './marketing-repositories.js';
import { eraseMarketingMemberContact } from './marketing-contact-erasure.js';
import { eraseMarketingMemberContactIn0490 } from './previous-marketing-contact-erasure.test-fixture.js';
import { createMemberErasureRepository, createMemberRepository } from './repositories.js';
import { createSchedulerRunRepository } from './scheduler-runs.js';
import { emailEvents, emailOutbox, erasedContactAddresses, marketingContacts, marketingDirectoryEvents, members, tenants, user } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const previousEmailOutbox = pgTable(
  'email_outbox',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    to: text('to').notNull(),
    payload: jsonb('payload').notNull(),
    status: text('status', { enum: ['queued', 'sending', 'sent', 'failed'] }).notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, mode: 'string' }).notNull(),
    lastError: text('last_error'),
    lastErrorCode: text('last_error_code'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true, mode: 'string' }),
    sesMessageId: text('ses_message_id'),
    transport: text('transport', { enum: ['tenant-ses', 'smtp', 'resend', 'platform'] }),
    deliveryStatus: text('delivery_status', { enum: ['delivered', 'bounced', 'complained'] }),
    deliveryOccurredAt: timestamp('delivery_occurred_at', { withTimezone: true, mode: 'string' }),
    sourceApp: text('source_app'),
    tenantTransportRequired: boolean('tenant_transport_required').notNull().default(false),
  },
  (table) => [
    index('email_outbox_dispatch_idx').on(table.status, table.nextAttemptAt),
    index('email_outbox_tenant_created_id_idx').on(table.tenantId, table.createdAt, table.id),
    index('email_outbox_tenant_source_app_created_id_idx')
      .on(table.tenantId, table.sourceApp, table.createdAt, table.id)
      .where(sql`${table.sourceApp} is not null`),
    index('email_outbox_tenant_normalized_to_created_id_idx')
      .on(table.tenantId, sql`lower(btrim(${table.to}))`, table.createdAt, table.id),
    uniqueIndex('email_outbox_ses_message_id_uidx')
      .on(table.sesMessageId)
      .where(sql`${table.sesMessageId} is not null`),
  ],
);

const previousEmailEvents = pgTable(
  'email_events',
  {
    id: text('id').primaryKey(),
    sequence: bigserial('sequence', { mode: 'number' }),
    tenantId: text('tenant_id').notNull(),
    mailKind: text('mail_kind').$type<EmailEventMailKind>().notNull(),
    refId: text('ref_id').notNull(),
    type: text('type').$type<EmailEventType>().notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'string' }).notNull(),
    meta: jsonb('meta').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  (table) => [
    index('email_events_tenant_ref_occurred_idx').on(table.tenantId, table.refId, table.occurredAt, table.sequence),
    index('email_events_tenant_occurred_idx').on(table.tenantId, table.occurredAt, table.sequence),
  ],
);

const previousSuppressions = pgTable(
  'suppressions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    email: text('email'),
    emailHmac: text('email_hmac').notNull(),
    reason: text('reason', { enum: ['hard_bounce', 'complaint', 'manual', 'unsubscribe_global', 'erasure'] }).notNull(),
    sourceRef: text('source_ref'),
    meta: jsonb('meta'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    liftedAt: timestamp('lifted_at', { withTimezone: true, mode: 'string' }),
    liftedBy: text('lifted_by'),
  },
  (table) => [
    uniqueIndex('suppressions_tenant_email_hmac_active_uidx')
      .on(table.tenantId, table.emailHmac)
      .where(sql`${table.liftedAt} is null`),
  ],
);

const previousDispatcher = (() => {
  const dispatchableKinds = notInArray(previousEmailOutbox.kind, ['auth-magic-link', 'auth-password-reset', 'auth-email-verification']);
  const claimable = (input: { now: string; attemptsCap: number }) => and(
    or(eq(previousEmailOutbox.status, 'queued'), eq(previousEmailOutbox.status, 'failed')),
    lt(previousEmailOutbox.attempts, input.attemptsCap),
    lte(previousEmailOutbox.nextAttemptAt, input.now),
    dispatchableKinds,
  );
  const claimBatch = (db: Db, input: { now: string; limit: number; attemptsCap: number }) => db.transaction(async (tx) => {
    const staleBefore = new Date(Date.parse(input.now) - 15 * 60 * 1000).toISOString();
    await tx
      .update(previousEmailOutbox)
      .set({
        status: sql`case when ${previousEmailOutbox.attempts} + 1 >= ${input.attemptsCap} then 'failed' else 'queued' end`,
        attempts: sql`least(${previousEmailOutbox.attempts} + 1, ${input.attemptsCap})`,
        nextAttemptAt: input.now,
      })
      .where(and(
        eq(previousEmailOutbox.status, 'sending'),
        lt(previousEmailOutbox.nextAttemptAt, staleBefore),
      ));
    const claimed = await tx
      .select({ id: previousEmailOutbox.id, attempts: previousEmailOutbox.attempts, status: previousEmailOutbox.status })
      .from(previousEmailOutbox)
      .where(claimable(input))
      .orderBy(previousEmailOutbox.nextAttemptAt, previousEmailOutbox.createdAt)
      .limit(input.limit)
      .for('update', { skipLocked: true });
    const ids = claimed.map((row) => row.id);
    if (ids.length > 0) {
      await tx
        .update(previousEmailOutbox)
        .set({ status: 'sending', nextAttemptAt: input.now })
        .where(inArray(previousEmailOutbox.id, ids));
    }
    return claimed;
  });
  const markSent = (db: Db, input: { id: string; sentAt: string; sesMessageId: string; transport: 'tenant-ses' }) =>
    db.update(previousEmailOutbox).set({
      status: 'sent',
      sentAt: input.sentAt,
      sesMessageId: input.sesMessageId,
      transport: input.transport,
      lastError: null,
    }).where(eq(previousEmailOutbox.id, input.id)).returning({ id: previousEmailOutbox.id });
  const markFailed = (db: Db, input: { id: string; attempts: number; nextAttemptAt: string; error: string; errorCode: string }) =>
    db.update(previousEmailOutbox).set({
      status: 'failed',
      attempts: input.attempts,
      nextAttemptAt: input.nextAttemptAt,
      lastError: input.error,
      lastErrorCode: input.errorCode,
    }).where(eq(previousEmailOutbox.id, input.id)).returning({ id: previousEmailOutbox.id });
  return { claimable, claimBatch, markSent, markFailed };
})();

const previousSuppressionRepository = (() => {
  const iso = (value: string): string => new Date(value).toISOString();
  const nullableIso = (value: string | null): string | null => value === null ? null : iso(value);
  const parseSuppression = (row: typeof previousSuppressions.$inferSelect) => previousReleaseEmailSchemas.suppressionSchema.parse({
    ...row, createdAt: iso(row.createdAt), liftedAt: nullableIso(row.liftedAt),
  });
  return (db: Db) => ({
    parseSuppression,
    record: async (tenantId: string, suppression: PreviousReleaseSuppressionInput) => {
      const parsed = previousReleaseEmailSchemas.suppressionSchema.parse({ ...suppression, tenantId });
      return db.transaction(async (tx) => {
        const [inserted] = await tx.insert(previousSuppressions).values(parsed).onConflictDoNothing().returning({ id: previousSuppressions.id });
        const [upgraded] = inserted === undefined && ['hard_bounce', 'complaint', 'erasure'].includes(parsed.reason)
          ? await tx.update(previousSuppressions).set({
              email: parsed.email,
              reason: parsed.reason,
              sourceRef: parsed.sourceRef,
              meta: parsed.meta,
              createdAt: parsed.createdAt,
            }).where(and(
              eq(previousSuppressions.tenantId, tenantId),
              eq(previousSuppressions.emailHmac, parsed.emailHmac),
              isNull(previousSuppressions.liftedAt),
              inArray(previousSuppressions.reason, parsed.reason === 'complaint' ? ['manual', 'unsubscribe_global', 'hard_bounce'] : ['manual', 'unsubscribe_global']),
            )).returning({ id: previousSuppressions.id })
          : [];
        return inserted !== undefined || upgraded !== undefined;
      });
    },
    insertErasure: (tenantId: string, input: { emailHmac: string; memberId: string; deletedAt: string }) =>
      db.insert(previousSuppressions).values({
        id: sql`gen_random_uuid()::text`, tenantId, email: null,
        emailHmac: input.emailHmac, reason: 'erasure',
        sourceRef: input.memberId, createdAt: input.deletedAt,
      }).onConflictDoNothing(),
    findActive: async (tenantId: string, emailHmac: string) => {
      const [row] = await db.select().from(previousSuppressions).where(and(eq(previousSuppressions.tenantId, tenantId), eq(previousSuppressions.emailHmac, emailHmac), isNull(previousSuppressions.liftedAt))).limit(1);
      return row === undefined ? null : parseSuppression(row);
    },
    lift: async (tenantId: string, suppression: PreviousReleaseSuppressionInput) => {
      const parsed = previousReleaseEmailSchemas.suppressionSchema.parse({ ...suppression, tenantId });
      const [row] = await db.update(previousSuppressions).set({ liftedAt: parsed.liftedAt, liftedBy: parsed.liftedBy }).where(and(eq(previousSuppressions.tenantId, tenantId), eq(previousSuppressions.id, parsed.id), isNull(previousSuppressions.liftedAt))).returning();
      return row === undefined ? null : parseSuppression(row);
    },
  });
})();

const previousTransactionalProjection = (tenantId: string, row: typeof previousEmailOutbox.$inferSelect) => {
  const rendered = renderEmailOutboxPayload(row.payload);
  if (!rendered.success) return null;
  return previousReleaseEmailSchemas.emailSendProjectionSchema.parse({
    id: row.id,
    tenantId,
    kind: 'transactional',
    recipient: row.to,
    subject: rendered.data.subject,
    sourceKind: rendered.payload.kind,
    source: row.kind,
    sourceApp: row.sourceApp,
    status: row.status,
    skipReason: null,
    failureCode: row.lastErrorCode,
    failureMessage: row.lastError,
    deliveryStatus: row.deliveryStatus,
    deliveryOccurredAt: row.deliveryOccurredAt === null ? null : new Date(row.deliveryOccurredAt).toISOString(),
    campaignId: null,
    campaignName: null,
    sesMessageId: row.sesMessageId,
    transport: row.transport ?? 'platform',
    createdAt: new Date(row.createdAt).toISOString(),
    sentAt: row.sentAt === null ? null : new Date(row.sentAt).toISOString(),
  });
};

const previousParseEvent = (row: typeof previousEmailEvents.$inferSelect) => previousReleaseEmailSchemas.emailEventSchema.parse({
  ...row,
  occurredAt: new Date(row.occurredAt).toISOString(),
  createdAt: new Date(row.createdAt).toISOString(),
});

const tenantId = 'rollback-workspace';
const NOW = '2026-11-01T12:00:00.000Z';
const at = (minutes: number) => new Date(Date.parse(NOW) + minutes * 60_000).toISOString();
const ATTEMPTS_CAP = 5;
const MAX_INT4 = 2_147_483_647;
const hmac = createEmailHmac(Buffer.alloc(32, 7).toString('base64'));
const terminal = { status: 'failed', attempts: MAX_INT4, lastError: 'suppressed', lastErrorCode: 'suppressed' } as const;
const apiKey: TenantApiKey = { id: 'receipts-key', tenantId, name: 'receipts', keyHash: 'hash', scopes: ['transactional'], createdAt: NOW, expiresAt: null, revokedAt: null };
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let db: Db;

const queue = async (id: string, to: string, overrides: Partial<typeof previousEmailOutbox.$inferInsert> = {}) => {
  await db.insert(previousEmailOutbox).values({
    id, tenantId, kind: 'm2m-transactional', to, payload: { kind: 'm2m-transactional', subject: 'Receipt', text: 'Paid' },
    nextAttemptAt: NOW, createdAt: NOW, sourceApp: apiKey.name, tenantTransportRequired: true, ...overrides,
  });
};
const outboxRow = async (id: string) => {
  const [row] = await db.select().from(previousEmailOutbox).where(eq(previousEmailOutbox.id, id));
  if (row === undefined) throw new Error(`Missing outbox row ${id}`);
  return row;
};
const eraseMember = async (memberId: string, email: string) => {
  await db.insert(user).values({ id: memberId, name: 'Member', email });
  await db.insert(members).values({ id: memberId, tenantId, userId: memberId, email, createdAt: NOW });
  const tombstone = memberTombstone(memberId);
  expect(await createMemberErasureRepository(db, hmac, ATTEMPTS_CAP).pseudonymize(tenantId, {
    memberId, deletedAt: NOW, tombstoneEmail: tombstone.email, severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
  })).toMatchObject({ alreadyDeleted: false });
};
const recordComplaint = async (email: string) => {
  expect(await createSuppressionRepository(db).record(tenantId, {
    id: crypto.randomUUID(), tenantId, email, emailHmac: hmac.compute(tenantId, email), reason: 'complaint',
    sourceRef: null, meta: null, createdAt: NOW, liftedAt: null, liftedBy: null,
  })).toBe(true);
};
const dispatchCurrent = (now: string) => {
  const send = vi.fn<TransactionalEmailSender['send']>(async () => ok({ messageId: crypto.randomUUID(), transport: 'tenant-ses' as const }));
  let run = 0;
  const result = dispatchEmailBatch({
    emailOutbox: createEmailOutboxRepository(db, ATTEMPTS_CAP), events: createEmailEventRepository(db), hmac, email: { send },
    clock: { nowIso: () => now }, logger: { error: () => undefined }, batchSize: 50, attemptsCap: ATTEMPTS_CAP,
    backoffBaseMs: 1000, backoffCapMs: 10_000, ids: { nextId: () => `rollback-run-${String(++run)}-${now}` },
    runs: createSchedulerRunRepository(db), trigger: 'manual',
  });
  return { send, result };
};
const previouslyClaimable = async (id: string, now: string) =>
  (await db.select({ id: previousEmailOutbox.id }).from(previousEmailOutbox)
    .where(and(eq(previousEmailOutbox.id, id), previousDispatcher.claimable({ now, attemptsCap: ATTEMPTS_CAP })))).length === 1;

beforeAll(async () => {
  database = await createTestDatabase('together_erasure_suppression_rollback', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  db = database.db;
  await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Example Studio', createdAt: NOW });
}, 60_000);
afterAll(async () => { await database?.close(); });
beforeEach(async () => { await db.delete(emailOutbox); });

describe('erasure suppression and skipped outbox rows read by the previous release 0.49.0 (883a763a1)', () => {
  it('never claims a row this release skipped at erasure or at dispatch, at the configured cap or the int4 maximum', async () => {
    const erased = 'a-erased@example.test';
    const complained = 'a-complained@example.test';
    await queue('a-erased-queued', erased.toUpperCase());
    await queue('a-erased-retry', erased, { status: 'failed', attempts: 2, lastError: 'unavailable', lastErrorCode: 'unavailable' });
    await queue('a-complained-queued', complained);
    await eraseMember('a-erased-member', erased);
    await recordComplaint(complained);
    const { send, result } = dispatchCurrent(NOW);
    expect(await result).toEqual(ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 }));
    expect(send).not.toHaveBeenCalled();
    const skipped = ['a-erased-queued', 'a-erased-retry', 'a-complained-queued'];
    for (const id of skipped) expect(await outboxRow(id)).toMatchObject(terminal);
    await queue('a-control', 'a-control@example.test');

    for (const attemptsCap of [ATTEMPTS_CAP, MAX_INT4]) {
      await db.update(previousEmailOutbox).set({ status: 'queued', nextAttemptAt: NOW }).where(eq(previousEmailOutbox.id, 'a-control'));
      const claimed = await previousDispatcher.claimBatch(db, { now: at(60 * 24), limit: 100, attemptsCap });
      expect(claimed.map(({ id }) => id)).toEqual(['a-control']);
    }
    for (const id of skipped) expect(await outboxRow(id)).toMatchObject(terminal);
  });

  it('backfills unchanged contacts and leaves 0.49.0 blind to contact-only evidence', async () => {
    const unchanged = 'unchanged-contact@example.test';
    const rewritten = 'rewritten-contact@example.test';
    const keys = [unchanged, rewritten].map((email) => hmac.compute(tenantId, email));
    await db.transaction(async (tx) => {
      await tx.execute(sql`drop trigger if exists marketing_directory_events_record_erased_contact_address on marketing_directory_events`);
      await tx.execute(sql`drop function if exists public.record_erased_contact_address()`);
      await tx.execute(sql`drop table ${erasedContactAddresses}`);
      await tx.execute(sql`drop index members_tenant_live_email_idx`);
      await tx.execute(sql`drop index suppressions_tenant_email_hmac_idx`);
      await tx.insert(marketingContacts).values([
        { id: 'unchanged', tenantId, email: 'deleted-unchanged@anonymized.invalid', emailHmac: hmac.compute(tenantId, unchanged), source: 'erasure', createdAt: at(-2), archivedAt: NOW, updatedAt: NOW },
        { id: 'rewritten', tenantId, email: 'deleted-rewritten@anonymized.invalid', emailHmac: hmac.compute(tenantId, 'deleted-rewritten@anonymized.invalid'), source: 'manual', createdAt: at(-2), archivedAt: null, updatedAt: at(1) },
      ]);
      await tx.insert(marketingDirectoryEvents).values(['unchanged', 'rewritten'].map((subjectId) => ({
        id: `${subjectId}-erased`, tenantId, subjectKind: 'contact', subjectId, sequence: 1, type: 'contact_erased',
        actor: 'member_erasure', payload: {}, occurredAt: NOW, createdAt: NOW,
      })));
      const migration = readMigrationFiles({ migrationsFolder: 'drizzle' })[176];
      if (migration === undefined) throw new Error('Missing erasure boundary migration');
      for (const statement of migration.sql) await tx.execute(sql.raw(statement));
      await tx.insert(marketingDirectoryEvents).values({
        id: 'unchanged-erased-replayed', tenantId, subjectKind: 'contact', subjectId: 'unchanged', sequence: 2, type: 'contact_erased',
        actor: 'member_erasure', payload: {}, occurredAt: NOW, createdAt: NOW,
      });
      await tx.insert(marketingContacts).values({
        id: 'triggered-before-replay', tenantId, email: 'deleted-triggered@anonymized.invalid',
        emailHmac: hmac.compute(tenantId, 'triggered@example.test'), source: 'erasure', createdAt: at(-2), updatedAt: NOW,
      });
      await tx.insert(marketingDirectoryEvents).values({
        id: 'triggered-erased', tenantId, subjectKind: 'contact', subjectId: 'triggered-before-replay', sequence: 1, type: 'contact_erased',
        actor: 'member_erasure', payload: {}, occurredAt: NOW, createdAt: NOW,
      });
      expect(await tx.select().from(erasedContactAddresses).where(eq(erasedContactAddresses.contactId, 'triggered-before-replay'))).toHaveLength(1);
      const backfill = migration.sql.at(-1);
      if (backfill === undefined) throw new Error('Missing erasure address backfill');
      await tx.execute(sql.raw(backfill));
    });
    const readTraces = () => db.select().from(erasedContactAddresses).where(eq(erasedContactAddresses.tenantId, tenantId)).orderBy(erasedContactAddresses.contactId);
    const backfill = await readTraces();
    expect(backfill.map((row) => ({ ...row, erasedAt: new Date(row.erasedAt).toISOString() }))).toEqual([
      { tenantId, contactId: 'triggered-before-replay', emailHmac: hmac.compute(tenantId, 'triggered@example.test'), erasedAt: NOW },
      { tenantId, contactId: 'unchanged', emailHmac: hmac.compute(tenantId, unchanged), erasedAt: NOW },
    ]);
    expect(await db.select().from(previousSuppressions).where(and(eq(previousSuppressions.tenantId, tenantId), inArray(previousSuppressions.emailHmac, keys)))).toEqual([]);

    await queue('backfilled', unchanged, { createdAt: at(-1) });
    await queue('backfill-gap', rewritten, { createdAt: at(-1) });
    expect((await previousDispatcher.claimBatch(db, { now: NOW, limit: 10, attemptsCap: ATTEMPTS_CAP })).map(({ id }) => id).sort())
      .toEqual(['backfill-gap', 'backfilled']);

    const { send, result } = dispatchCurrent(at(20));
    expect(await result).toEqual(ok({ attemptsMade: 1, sentCount: 1, failedCount: 0 }));
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: rewritten }));
    expect(await outboxRow('backfilled')).toMatchObject(terminal);
    expect(await previouslyClaimable('backfilled', at(60))).toBe(false);
    expect(await readTraces()).toEqual(backfill);
  });

  it.each(['0.49.0', 'current'] as const)('records exactly one original alias trace from %s erasure', async (release) => {
    const memberId = `alias-owner-${release}`;
    const contactId = `alias-contact-${release}`;
    const primary = `${memberId}@example.test`;
    const alias = `${contactId}@example.test`;
    const emailHmac = hmac.compute(tenantId, alias);
    await db.insert(user).values({ id: memberId, name: 'Alias owner', email: primary });
    await db.insert(members).values({ id: memberId, tenantId, userId: memberId, email: primary, createdAt: at(-2) });
    await db.insert(marketingContacts).values({ id: contactId, tenantId, memberId, email: alias, emailHmac, createdAt: at(-2), updatedAt: at(-2) });
    const queuedId = `queued-${release}`;
    await queue(queuedId, alias, { createdAt: at(-1) });
    await db.transaction(async (tx) => {
      const input = { memberId, email: primary, deletedAt: NOW };
      if (release === '0.49.0') await eraseMarketingMemberContactIn0490(tx, tenantId, { ...input, tombstoneEmail: memberTombstone(memberId).email }, hmac);
      else await eraseMarketingMemberContact(tx, tenantId, input, hmac);
    });

    const [contact] = await db.select().from(marketingContacts).where(eq(marketingContacts.id, contactId));
    expect(contact).toMatchObject({ emailHmac, memberId: null, source: 'erasure' });
    expect(contact?.email).not.toBe(alias);
    const traces = await db.select().from(erasedContactAddresses).where(and(
      eq(erasedContactAddresses.tenantId, tenantId), eq(erasedContactAddresses.contactId, contactId),
    ));
    expect(traces.map((trace) => ({ ...trace, erasedAt: new Date(trace.erasedAt).toISOString() })))
      .toEqual([{ tenantId, contactId, emailHmac, erasedAt: NOW }]);
    await db.update(marketingContacts).set({ emailHmac: hmac.compute(tenantId, `replacement-${release}@example.test`), updatedAt: at(1) })
      .where(eq(marketingContacts.id, contactId));

    expect(await createEmailOutboxRepository(db).enqueue({
      id: `refused-${release}`, tenantId, to: alias, now: at(1), recipientSuppressionHmac: emailHmac,
      payload: { kind: 'm2m-transactional', subject: 'Receipt', text: 'Paid' },
    })).toMatchObject({ ok: false, error: { code: 'suppressed', details: { reason: 'erasure' } } });
    const { send, result } = dispatchCurrent(at(release === '0.49.0' ? 10 : 11));
    expect(await result).toEqual(ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 }));
    expect(send).not.toHaveBeenCalled();
    expect(await outboxRow(queuedId)).toMatchObject(terminal);
  });

  it('applies a late write only to a row 0.49.0 still holds, because the erasure sweep leaves sending rows alone', async () => {
    const erased = 'b-in-flight@example.test';
    await queue('b-in-flight-sent', erased);
    await queue('b-in-flight-failed', erased);
    expect((await previousDispatcher.claimBatch(db, { now: NOW, limit: 10, attemptsCap: ATTEMPTS_CAP })).map(({ id }) => id).sort())
      .toEqual(['b-in-flight-failed', 'b-in-flight-sent']);
    await eraseMember('b-in-flight-member', erased);
    for (const id of ['b-in-flight-sent', 'b-in-flight-failed']) {
      expect(await outboxRow(id)).toMatchObject({ status: 'sending', attempts: 0, lastErrorCode: null });
    }

    expect(await previousDispatcher.markSent(db, { id: 'b-in-flight-sent', sentAt: at(1), sesMessageId: 'provider-sent', transport: 'tenant-ses' }))
      .toEqual([{ id: 'b-in-flight-sent' }]);
    expect(await outboxRow('b-in-flight-sent')).toMatchObject({ status: 'sent', attempts: 0, sesMessageId: 'provider-sent', lastErrorCode: null });

    expect(await previousDispatcher.markFailed(db, { id: 'b-in-flight-failed', attempts: 1, nextAttemptAt: at(1), error: 'unavailable', errorCode: 'unavailable' }))
      .toEqual([{ id: 'b-in-flight-failed' }]);
    expect(await previouslyClaimable('b-in-flight-failed', at(2))).toBe(true);
    const { send, result } = dispatchCurrent(at(2));
    expect(await result).toEqual(ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 }));
    expect(send).not.toHaveBeenCalled();
    expect(await outboxRow('b-in-flight-failed')).toMatchObject(terminal);
    expect(await previouslyClaimable('b-in-flight-failed', at(60))).toBe(false);
  });

  it('matches a late 0.49.0 write by id, so a lease older than the stale window can overwrite a row skipped after its sweep', async () => {
    const erased = 'b-stale@example.test';
    await queue('b-stale-sent', erased);
    await queue('b-stale-failed', erased);
    await previousDispatcher.claimBatch(db, { now: NOW, limit: 10, attemptsCap: ATTEMPTS_CAP });
    await previousDispatcher.claimBatch(db, { now: at(16), limit: 0, attemptsCap: ATTEMPTS_CAP });
    for (const id of ['b-stale-sent', 'b-stale-failed']) expect(await outboxRow(id)).toMatchObject({ status: 'queued', attempts: 1 });
    await eraseMember('b-stale-member', erased);
    for (const id of ['b-stale-sent', 'b-stale-failed']) expect(await outboxRow(id)).toMatchObject(terminal);

    expect(await previousDispatcher.markSent(db, { id: 'b-stale-sent', sentAt: at(17), sesMessageId: 'provider-late', transport: 'tenant-ses' }))
      .toEqual([{ id: 'b-stale-sent' }]);
    expect(await outboxRow('b-stale-sent')).toMatchObject({
      status: 'sent', attempts: MAX_INT4, lastError: null, lastErrorCode: 'suppressed', sesMessageId: 'provider-late',
    });
    expect(await previouslyClaimable('b-stale-sent', at(60))).toBe(false);

    expect(await previousDispatcher.markFailed(db, { id: 'b-stale-failed', attempts: 1, nextAttemptAt: at(17), error: 'unavailable', errorCode: 'unavailable' }))
      .toEqual([{ id: 'b-stale-failed' }]);
    expect(await outboxRow('b-stale-failed')).toMatchObject({ status: 'failed', attempts: 1, lastErrorCode: 'unavailable' });
    expect(await previouslyClaimable('b-stale-failed', at(18))).toBe(true);
    const { send, result } = dispatchCurrent(at(18));
    expect(await result).toEqual(ok({ attemptsMade: 0, sentCount: 0, failedCount: 0 }));
    expect(send).not.toHaveBeenCalled();
    expect(await outboxRow('b-stale-failed')).toMatchObject(terminal);
    expect((await createEmailEventRepository(db).listByRef(tenantId, 'transactional', 'b-stale-failed')).filter(({ type }) => type === 'skipped'))
      .toEqual([expect.objectContaining({ id: 'b-stale-failed:skipped:outbox', meta: { reason: 'suppressed:erasure' } })]);
  });

  it('parses erasure, complaint-replaced and rejoin-lifted suppressions and keeps them through its record and lift paths', async () => {
    const erased = 'c-erased@example.test';
    const complained = 'c-complained@example.test';
    const rejoined = 'c-rejoined@example.test';
    const key = (email: string) => hmac.compute(tenantId, email);
    await eraseMember('c-erased-member', erased);
    await eraseMember('c-complained-member', complained);
    await recordComplaint(complained);
    await eraseMember('c-rejoined-member', rejoined);
    await createMemberRepository(db, hmac).create(tenantId, memberSchema.parse({
      id: 'c-rejoined-new', tenantId, userId: 'c-rejoined-new', email: rejoined, displayName: null, tags: [],
      marketingConsents: {}, externalCustomerIds: {}, createdAt: NOW, deletedAt: null,
    }));

    const previous = previousSuppressionRepository(db);
    const rows = (await db.select().from(previousSuppressions).where(inArray(previousSuppressions.emailHmac, [erased, complained, rejoined].map(key))))
      .map(previous.parseSuppression);
    const byKey = (email: string) => rows.filter((row) => row.emailHmac === key(email));
    expect(byKey(erased)).toEqual([expect.objectContaining({ reason: 'erasure', email: null, meta: null, liftedAt: null, liftedBy: null })]);
    expect(byKey(complained)).toEqual(expect.arrayContaining([
      expect.objectContaining({ reason: 'erasure', email: null, liftedAt: expect.any(String), liftedBy: null }),
      expect.objectContaining({ reason: 'complaint', email: null, liftedAt: null }),
    ]));
    expect(byKey(complained)).toHaveLength(2);
    expect(byKey(rejoined)).toEqual([expect.objectContaining({ reason: 'erasure', email: null, liftedAt: expect.any(String), liftedBy: 'rejoin' })]);
    expect(previousReleaseEmailSchemas.marketingSuppressionsOutputSchema.parse(await createSuppressionRepository(db).list(tenantId, { limit: 100 })).suppressions.map(({ id }) => id))
      .toEqual(expect.arrayContaining(rows.map(({ id }) => id)));

    const record = (email: string, reason: 'complaint' | 'hard_bounce' | 'erasure') => previous.record(tenantId, {
      id: crypto.randomUUID(), tenantId, email, emailHmac: key(email), reason, sourceRef: null, meta: null, createdAt: at(1), liftedAt: null, liftedBy: null,
    });
    expect(await record(erased, 'complaint')).toBe(false);
    expect(await previous.findActive(tenantId, key(erased))).toMatchObject({ reason: 'erasure' });
    expect(await record(complained, 'hard_bounce')).toBe(false);
    await previous.insertErasure(tenantId, { emailHmac: key(complained), memberId: 'c-complained-new', deletedAt: at(1) });
    expect(await previous.findActive(tenantId, key(complained))).toMatchObject({ reason: 'complaint' });
    const rejoinLifted = byKey(rejoined)[0];
    if (rejoinLifted === undefined) throw new Error('Missing rejoin-lifted suppression');
    expect(await previous.lift(tenantId, { ...rejoinLifted, liftedAt: at(2), liftedBy: 'staff' })).toBeNull();
    expect(await record(rejoined, 'hard_bounce')).toBe(true);
    expect(await previous.findActive(tenantId, key(rejoined))).toMatchObject({ reason: 'hard_bounce', liftedAt: null, email: rejoined });

    const activeComplaint = await previous.findActive(tenantId, key(complained));
    const activeErasure = await previous.findActive(tenantId, key(erased));
    if (activeComplaint === null || activeErasure === null) throw new Error('Missing active suppression');
    expect(await previous.lift(tenantId, { ...activeErasure, liftedAt: at(3), liftedBy: 'staff' })).toMatchObject({ reason: 'erasure', liftedBy: 'staff' });
    expect(await previous.lift(tenantId, { ...activeComplaint, liftedAt: at(3), liftedBy: 'staff' })).toMatchObject({ reason: 'complaint', liftedBy: 'staff' });
  });

  it('parses a skipped row, its skipped events and this release\'s Studio and M2M responses with the 0.49.0 read schemas', async () => {
    const erased = 'd-erased@example.test';
    await queue('d-skipped', erased);
    await eraseMember('d-erased-member', erased);
    expect(await createEmailOutboxRepository(db).enqueue({
      id: 'd-refused', tenantId, to: erased, payload: { kind: 'm2m-transactional', subject: 'Receipt', text: 'Paid' }, now: at(1),
      sourceApp: apiKey.name, tenantTransportRequired: true, recipientSuppressionHmac: hmac.compute(tenantId, erased),
    })).toMatchObject({ ok: false, error: { code: 'suppressed' } });

    const previousSend = previousTransactionalProjection(tenantId, await outboxRow('d-skipped'));
    expect(previousSend).toMatchObject({ status: 'failed', skipReason: null, failureCode: 'suppressed', failureMessage: 'suppressed' });
    const previousEvents = async (refId: string) => (await db.select().from(previousEmailEvents)
      .where(and(eq(previousEmailEvents.tenantId, tenantId), eq(previousEmailEvents.mailKind, 'transactional'), eq(previousEmailEvents.refId, refId)))
      .orderBy(previousEmailEvents.occurredAt, previousEmailEvents.sequence)).map(previousParseEvent);
    const skippedEvents = await previousEvents('d-skipped');
    expect(skippedEvents).toContainEqual(expect.objectContaining({ id: 'd-skipped:skipped:outbox', type: 'skipped', meta: { reason: 'suppressed:erasure' } }));
    expect(previousReleaseEmailSchemas.emailSendDetailOutputSchema.parse({ send: previousSend, events: skippedEvents }).send.status).toBe('failed');
    expect(await previousEvents('d-refused')).toEqual([expect.objectContaining({ id: 'd-refused:skipped', type: 'skipped', meta: { reason: 'suppressed:erasure' } })]);
    expect(await db.select({ id: emailEvents.id }).from(emailEvents).where(eq(emailEvents.refId, 'd-skipped'))).toHaveLength(skippedEvents.length);

    const sends = createEmailSendRepository(db);
    const events = createEmailEventRepository(db);
    const currentSend = await sends.findById(tenantId, 'transactional', 'd-skipped');
    expect(previousReleaseEmailSchemas.emailSendDetailOutputSchema.parse({ send: currentSend, events: await events.listByRef(tenantId, 'transactional', 'd-skipped') }).send)
      .toMatchObject({ status: 'skipped', skipReason: 'suppressed', failureCode: null });
    const status = await getM2mTransactionalMessage({ ...directoryCtx(tenantId), capabilities: capabilitiesForApiKey(apiKey) }, apiKey, { id: 'd-skipped' }, { sends, events });
    if (!status.ok) throw new Error(status.error.message);
    expect(previousReleaseEmailSchemas.m2mTransactionalMessageStatusOutputSchema.parse(status.value)).toMatchObject({
      send: { status: 'failed', skipReason: null, failureCode: 'suppressed' },
      events: expect.arrayContaining([expect.objectContaining({ type: 'skipped' })]),
    });
  });
});
