import { and, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';

import { appError, emailEventSchema, emailOutboxPayloadSchema, err, internal, ok, renderEmailOutboxPayload, type AppError, type Result } from '#core/domain/index.js';
import type { DispatchEmailOutboxRepository, EmailHmac, EmailOutboxItem, EnrollmentTransactionPort, PlatformAuthSendLog, PlatformTransactionalPool } from '#core/server/index.js';
import { safeErrorMessage, serializeErrorChain } from '#core/server/log-safety.js';

import type { Db } from './client.js';
import { belowTerminalOutboxAttempts, claimableOutboxRows, DEFAULT_OUTBOX_ATTEMPTS_CAP, dispatchableOutboxKinds, findTransactionalSuppression, platformAuthOutboxKinds, skipSuppressedOutboxRows } from './email-outbox-suppression.js';
import { lockEmailSuppression } from './email-suppression-lock.js';
import { appendEmailSentMemberEvents } from './member-events.js';
import { lockNotAvailable } from './pg-errors.js';
import { createMemberRepository, createProductGrantRepository } from './repositories.js';
import { emailEvents, emailOutbox, tenantTransactionalEmailPools } from './schema.js';

const reservationAbandoned = sql`${tenantTransactionalEmailPools.reservedAt} < now() - interval '15 minutes'`;

export const createPlatformTransactionalPool = (db: Db): PlatformTransactionalPool => ({
  usage: async (tenantId) => {
    await db.update(tenantTransactionalEmailPools)
      .set({ reserved: 0, reservedAt: null })
      .where(and(eq(tenantTransactionalEmailPools.tenantId, tenantId), reservationAbandoned));
    const [row] = await db.select({
      sent: tenantTransactionalEmailPools.sent,
      reserved: tenantTransactionalEmailPools.reserved,
    }).from(tenantTransactionalEmailPools)
      .where(eq(tenantTransactionalEmailPools.tenantId, tenantId))
      .limit(1);
    return row ?? { sent: 0, reserved: 0 };
  },
  reserve: async (tenantId, limit) => {
    const [row] = await db.insert(tenantTransactionalEmailPools)
      .values({ tenantId, sent: 0, reserved: 1, reservedAt: sql`now()` })
      .onConflictDoUpdate({
        target: tenantTransactionalEmailPools.tenantId,
        set: {
          reserved: sql`case when ${reservationAbandoned} then 1 else ${tenantTransactionalEmailPools.reserved} + 1 end`,
          reservedAt: sql`case when ${reservationAbandoned} or ${tenantTransactionalEmailPools.reserved} = 0 then now() else ${tenantTransactionalEmailPools.reservedAt} end`,
        },
        setWhere: sql`${tenantTransactionalEmailPools.sent} + case when ${reservationAbandoned} then 0 else ${tenantTransactionalEmailPools.reserved} end < ${limit}`,
      })
      .returning({ tenantId: tenantTransactionalEmailPools.tenantId });
    return row !== undefined;
  },
  settle: async (tenantId, successful) => {
    await db.update(tenantTransactionalEmailPools).set({
      reserved: sql`greatest(0, ${tenantTransactionalEmailPools.reserved} - 1)`,
      reservedAt: sql`case when ${tenantTransactionalEmailPools.reserved} <= 1 then null else ${tenantTransactionalEmailPools.reservedAt} end`,
      ...(successful ? { sent: sql`${tenantTransactionalEmailPools.sent} + 1` } : {}),
    }).where(eq(tenantTransactionalEmailPools.tenantId, tenantId));
  },
  recordCapExemptSend: async (tenantId) => {
    await db.insert(tenantTransactionalEmailPools)
      .values({ tenantId, sent: 1, reserved: 0 })
      .onConflictDoUpdate({
        target: tenantTransactionalEmailPools.tenantId,
        set: { sent: sql`${tenantTransactionalEmailPools.sent} + 1` },
      });
  },
});

const outboxClaim = (id: string, attempts: number) => and(
  eq(emailOutbox.id, id), eq(emailOutbox.status, 'sending'), eq(emailOutbox.attempts, attempts),
  belowTerminalOutboxAttempts,
);
const limitPrepareLockWait = (tx: Db) => tx.execute(sql`set local lock_timeout = '1500ms'`);
const PREPARE_DEFERRAL_MS = 10_000;

export const createPlatformAuthSendLog = (db: Db): PlatformAuthSendLog => ({
  queue: async (input) => {
    try {
      await db.transaction(async (tx) => {
        await tx.insert(emailOutbox).values({
          id: input.id,
          tenantId: input.tenantId,
          kind: input.kind,
          to: input.to,
          payload: emailOutboxPayloadSchema.parse({ kind: input.kind }),
          status: 'queued',
          attempts: 1,
          nextAttemptAt: input.now,
          transport: 'platform',
          createdAt: input.now,
        });
        await tx.insert(emailEvents).values(emailEventSchema.parse({
          id: `${input.id}:queued`,
          tenantId: input.tenantId,
          mailKind: 'transactional',
          refId: input.id,
          type: 'queued',
          occurredAt: input.now,
          meta: null,
          createdAt: input.now,
        }));
      });
      return ok(undefined);
    } catch (cause) {
      return { ok: false, error: internal(`Could not queue platform auth email: ${safeErrorMessage(cause)}`) };
    }
  },
  settle: async (input) => {
    try {
      await db.transaction(async (tx) => {
        const [row] = await tx.update(emailOutbox).set(input.outcome.ok
          ? {
              status: 'sent',
              sentAt: input.at,
              sesMessageId: input.outcome.value.messageId,
              lastError: null,
              lastErrorCode: null,
            }
          : {
              status: 'failed',
              lastErrorCode: input.outcome.error.code,
            })
          .where(and(eq(emailOutbox.tenantId, input.tenantId), eq(emailOutbox.id, input.id), inArray(emailOutbox.kind, platformAuthOutboxKinds)))
          .returning({
            tenantId: emailOutbox.tenantId,
            recipient: emailOutbox.to,
            kind: emailOutbox.kind,
          });
        if (row === undefined || row.tenantId === null) return;
        await tx.insert(emailEvents).values(emailEventSchema.parse({
          id: input.outcome.ok ? `${input.id}:accepted` : `${input.id}:failed`,
          tenantId: row.tenantId,
          mailKind: 'transactional',
          refId: input.id,
          type: input.outcome.ok ? 'accepted' : 'failed',
          occurredAt: input.at,
          meta: input.outcome.ok
            ? { sesMessageId: input.outcome.value.messageId, transport: 'platform' }
            : { error: 'Platform transport failed', errorCode: input.outcome.error.code, transport: 'platform' },
          createdAt: input.at,
        }));
        if (!input.outcome.ok) return;
        await appendEmailSentMemberEvents(tx, {
          tenantId: row.tenantId,
          recipient: row.recipient,
          sendId: input.id,
          mailKind: 'transactional',
          subject: row.kind,
          source: row.kind,
          transport: 'platform',
          occurredAt: input.at,
        });
      });
      return ok(undefined);
    } catch (cause) {
      return { ok: false, error: internal(`Could not settle platform auth email: ${safeErrorMessage(cause)}`) };
    }
  },
});

export const createEmailOutboxRepository = (
  db: Db,
  attemptsCap = DEFAULT_OUTBOX_ATTEMPTS_CAP,
): DispatchEmailOutboxRepository => ({
  enqueue: async (input) => {
    try {
      const payload = emailOutboxPayloadSchema.parse(input.payload);
      const { id, now, recipientSuppressionHmac, tenantId } = input;
      if (payload.kind === 'm2m-transactional' && input.tenantTransportRequired === true && recipientSuppressionHmac === undefined) {
        return err(internal('Transactional API email requires a recipient suppression key'));
      }
      return await db.transaction(async (tx) => {
        if (recipientSuppressionHmac !== undefined) {
          if (tenantId === null) return err(internal('Recipient suppression requires a tenant'));
          await lockEmailSuppression(tx, tenantId, recipientSuppressionHmac);
          const [existing] = await tx.select({ createdAt: emailOutbox.createdAt }).from(emailOutbox).where(and(
            eq(emailOutbox.id, id), eq(emailOutbox.tenantId, tenantId), eq(emailOutbox.to, input.to),
          ));
          const reason = await findTransactionalSuppression(tx, tenantId, {
            emailHmac: recipientSuppressionHmac, to: input.to, queuedAt: existing?.createdAt ?? now,
          });
          if (reason !== null) {
            await tx.insert(emailEvents).values(emailEventSchema.parse({
              id: `${id}:skipped`, tenantId, mailKind: 'transactional', refId: id, type: 'skipped',
              occurredAt: now, meta: { reason: `suppressed:${reason}` }, createdAt: now,
            })).onConflictDoNothing({ target: emailEvents.id });
            return err(appError('suppressed', 'Recipient is suppressed for transactional e-mail', { reason }));
          }
        }
        const inserted = await tx.insert(emailOutbox).values({
          id: input.id,
          tenantId: input.tenantId,
          kind: payload.kind,
          to: input.to,
          payload,
          nextAttemptAt: input.now,
          createdAt: input.now,
          sourceApp: input.sourceApp ?? null,
          tenantTransportRequired: input.tenantTransportRequired ?? false,
        }).onConflictDoNothing({ target: emailOutbox.id }).returning({ id: emailOutbox.id });
        if (inserted.length === 0) {
          const [existing] = await tx.select({ id: emailOutbox.id }).from(emailOutbox).where(and(
            eq(emailOutbox.id, input.id),
            input.tenantId === null ? isNull(emailOutbox.tenantId) : eq(emailOutbox.tenantId, input.tenantId),
            input.onConflict === 'keep-existing' ? undefined : and(
              eq(emailOutbox.kind, payload.kind), eq(emailOutbox.to, input.to), eq(emailOutbox.payload, payload),
              input.sourceApp == null ? isNull(emailOutbox.sourceApp) : eq(emailOutbox.sourceApp, input.sourceApp),
              eq(emailOutbox.tenantTransportRequired, input.tenantTransportRequired ?? false),
            ),
          )).limit(1);
          if (existing === undefined) throw new Error('Email id is already used for a different message');
        }
        if (inserted.length > 0 && input.tenantId !== null) {
          await tx.insert(emailEvents).values(emailEventSchema.parse({
            id: `${input.id}:queued`,
            tenantId: input.tenantId,
            mailKind: 'transactional',
            refId: input.id,
            type: 'queued',
            occurredAt: input.now,
            meta: null,
            createdAt: input.now,
          }));
        }
        return ok({ id });
      });
    } catch (cause) {
      return { ok: false, error: internal(`Could not enqueue email: ${safeErrorMessage(cause)}`) };
    }
  },
  claimBatch: async (input) => {
    try {
      const rows = await db.transaction(async (tx) => {
        const staleBefore = new Date(Date.parse(input.now) - 15 * 60 * 1000).toISOString();
        await tx
          .update(emailOutbox)
          .set({
            status: sql`case when ${emailOutbox.attempts} + 1 >= ${input.attemptsCap} then 'failed' else 'queued' end`,
            attempts: sql`least(${emailOutbox.attempts} + 1, ${input.attemptsCap})`,
            nextAttemptAt: input.now,
          })
          .where(and(
            eq(emailOutbox.status, 'sending'),
            lt(emailOutbox.nextAttemptAt, staleBefore),
          ));
        const claimed = await tx
          .select({
            id: emailOutbox.id,
            tenantId: emailOutbox.tenantId,
            to: emailOutbox.to,
            payload: emailOutbox.payload,
            attempts: emailOutbox.attempts,
            status: emailOutbox.status,
            sesMessageId: emailOutbox.sesMessageId,
            transport: emailOutbox.transport,
            deliveryStatus: emailOutbox.deliveryStatus,
            deliveryOccurredAt: emailOutbox.deliveryOccurredAt,
            sourceApp: emailOutbox.sourceApp,
            tenantTransportRequired: emailOutbox.tenantTransportRequired,
          })
          .from(emailOutbox)
          .where(
            and(
              claimableOutboxRows(input.attemptsCap),
              lte(emailOutbox.nextAttemptAt, input.now),
              dispatchableOutboxKinds,
            ),
          )
          .orderBy(emailOutbox.nextAttemptAt, emailOutbox.createdAt)
          .limit(input.limit)
          .for('update', { skipLocked: true });
        const ids = claimed.map((row) => row.id);
        if (ids.length > 0) {
          await tx
            .update(emailOutbox)
            .set({ status: 'sending', nextAttemptAt: input.now })
            .where(inArray(emailOutbox.id, ids));
          const lifecycle = claimed.flatMap((row) => row.tenantId === null
            ? []
            : [
                ...(row.status === 'failed' ? [emailEventSchema.parse({
                  id: `${row.id}:retried:${String(row.attempts)}`,
                  tenantId: row.tenantId,
                  mailKind: 'transactional',
                  refId: row.id,
                  type: 'retried',
                  occurredAt: input.now,
                  meta: { attempt: row.attempts + 1, runId: input.runId },
                  createdAt: input.now,
                })] : []),
                emailEventSchema.parse({
                  id: `${row.id}:claimed:${String(row.attempts)}:${input.runId}`,
                  tenantId: row.tenantId,
                  mailKind: 'transactional',
                  refId: row.id,
                  type: 'claimed',
                  occurredAt: input.now,
                  meta: { attempt: row.attempts + 1, runId: input.runId },
                  createdAt: input.now,
                }),
              ]);
          if (lifecycle.length > 0) await tx.insert(emailEvents).values(lifecycle);
        }
        return claimed;
      });
      const items: EmailOutboxItem[] = rows.map((row) => ({
        ...row,
        deliveryOccurredAt: row.deliveryOccurredAt === null
          ? null
          : new Date(row.deliveryOccurredAt).toISOString(),
      }));
      return ok(items);
    } catch (cause) {
      return { ok: false, error: internal(`Could not claim email outbox batch: ${safeErrorMessage(cause)}`) };
    }
  },
  prepareSend: async (tenantId, input) => {
    const claim = and(eq(emailOutbox.tenantId, tenantId), outboxClaim(input.id, input.attempts));
    try {
      try {
        return await db.transaction(async (tx) => {
          await limitPrepareLockWait(tx);
          await lockEmailSuppression(tx, tenantId, input.recipientSuppressionHmac);
          const [row] = await tx.select({
            id: emailOutbox.id, to: emailOutbox.to, createdAt: emailOutbox.createdAt,
          }).from(emailOutbox).where(claim).for('update');
          if (row === undefined) return ok('lost');
          const reason = await findTransactionalSuppression(tx, tenantId, {
            emailHmac: input.recipientSuppressionHmac, to: row.to, queuedAt: row.createdAt,
          });
          if (reason === null) return ok('send');
          await skipSuppressedOutboxRows(tx, tenantId, eq(emailOutbox.id, row.id), reason, input.now);
          return ok('skipped');
        });
      } catch (cause) {
        if (!lockNotAvailable(cause)) throw cause;
        return await db.transaction(async (tx) => {
          await limitPrepareLockWait(tx);
          const [row] = await tx.update(emailOutbox).set({
            status: 'queued', nextAttemptAt: new Date(Date.parse(input.now) + PREPARE_DEFERRAL_MS).toISOString(),
          }).where(claim).returning({ id: emailOutbox.id });
          return ok(row === undefined ? 'lost' : 'deferred');
        });
      }
    } catch (cause) {
      return err(internal(`Could not prepare outbox send: ${safeErrorMessage(cause)}`));
    }
  },
  markSent: async (input) => {
    try {
      return await db.transaction(async (tx) => {
        const [row] = await tx.update(emailOutbox).set({
          status: 'sent',
          sentAt: input.sentAt,
          sesMessageId: input.sesMessageId,
          transport: input.transport,
          lastError: null,
          lastErrorCode: null,
        }).where(outboxClaim(input.id, input.attempts)).returning({
          tenantId: emailOutbox.tenantId,
          recipient: emailOutbox.to,
          source: emailOutbox.kind,
          payload: emailOutbox.payload,
        });
        if (row === undefined) return ok(false);
        if (row.tenantId !== null) {
          await tx.insert(emailEvents).values(emailEventSchema.parse({
            id: `${input.id}:accepted`,
            tenantId: row.tenantId,
            mailKind: 'transactional',
            refId: input.id,
            type: 'accepted',
            occurredAt: input.sentAt,
            meta: { sesMessageId: input.sesMessageId, transport: input.transport, runId: input.runId },
            createdAt: input.sentAt,
          }));
          const rendered = renderEmailOutboxPayload(row.payload);
          if (rendered.success) {
            await appendEmailSentMemberEvents(tx, {
              tenantId: row.tenantId,
              recipient: row.recipient,
              sendId: input.id,
              mailKind: 'transactional',
              subject: rendered.data.subject,
              source: row.source,
              transport: input.transport,
              occurredAt: input.sentAt,
            });
          }
        }
        return ok(true);
      });
    } catch (cause) {
      return { ok: false, error: internal(`Could not mark email sent: ${safeErrorMessage(cause)}`) };
    }
  },
  markFailed: async (input) => {
    try {
      return await db.transaction(async (tx) => {
        const [row] = await tx.update(emailOutbox).set({
          status: 'failed',
          attempts: input.attempts,
          nextAttemptAt: input.nextAttemptAt,
          lastError: input.error,
          lastErrorCode: input.errorCode,
          ...(input.transport === null ? {} : { transport: input.transport }),
        }).where(outboxClaim(input.id, input.attempts - 1)).returning({ tenantId: emailOutbox.tenantId });
        if (row === undefined) return ok(false);
        if (row.tenantId !== null) {
          await tx.insert(emailEvents).values(emailEventSchema.parse({
            id: `${input.id}:failed:${String(input.attempts)}`,
            tenantId: row.tenantId,
            mailKind: 'transactional',
            refId: input.id,
            type: 'failed',
            occurredAt: input.failedAt,
            meta: {
              error: input.error,
              errorCode: input.errorCode,
              attempt: input.attempts,
              ...(input.transport === null ? {} : { transport: input.transport }),
              runId: input.runId,
            },
            createdAt: input.failedAt,
          }));
        }
        return ok(true);
      });
    } catch (cause) {
      return { ok: false, error: internal(`Could not mark email failed: ${safeErrorMessage(cause)}`) };
    }
  },
  correlateBySesMessageId: async (tenantId, sesMessageId) => {
    const [row] = await db.select({
      id: emailOutbox.id,
      tenantId: emailOutbox.tenantId,
      to: emailOutbox.to,
      payload: emailOutbox.payload,
      attempts: emailOutbox.attempts,
      sesMessageId: emailOutbox.sesMessageId,
      transport: emailOutbox.transport,
      deliveryStatus: emailOutbox.deliveryStatus,
      deliveryOccurredAt: emailOutbox.deliveryOccurredAt,
      sourceApp: emailOutbox.sourceApp,
      tenantTransportRequired: emailOutbox.tenantTransportRequired,
    }).from(emailOutbox).where(and(
      eq(emailOutbox.tenantId, tenantId),
      eq(emailOutbox.sesMessageId, sesMessageId),
    )).limit(1);
    return row === undefined ? null : {
      ...row,
      deliveryOccurredAt: row.deliveryOccurredAt === null
        ? null
        : new Date(row.deliveryOccurredAt).toISOString(),
    };
  },
  markDelivery: async (input) => {
    try {
      await db.transaction(async (tx) => {
        await tx.update(emailOutbox).set({
          deliveryStatus: sql`case when ${emailOutbox.deliveryStatus} = 'complained' or (${emailOutbox.deliveryStatus} = 'bounced' and ${input.status} = 'delivered') then ${emailOutbox.deliveryStatus} else ${input.status} end`,
          deliveryOccurredAt: sql`case when ${emailOutbox.deliveryStatus} = 'complained' or (${emailOutbox.deliveryStatus} = 'bounced' and ${input.status} = 'delivered') then ${emailOutbox.deliveryOccurredAt} else ${input.occurredAt}::timestamptz end`,
        }).where(and(eq(emailOutbox.tenantId, input.tenantId), eq(emailOutbox.id, input.id)));
        await tx.insert(emailEvents).values(emailEventSchema.parse(input.event));
      });
      return ok(undefined);
    } catch (cause) {
      return { ok: false, error: internal(`Could not record email delivery: ${safeErrorMessage(cause)}`) };
    }
  },
  hasPendingForTenant: async (tenantId) => {
    const rows = await db
      .select({ id: emailOutbox.id })
      .from(emailOutbox)
      .where(and(
        eq(emailOutbox.tenantId, tenantId),
        or(
          eq(emailOutbox.status, 'sending'),
          claimableOutboxRows(attemptsCap),
        ),
        dispatchableOutboxKinds,
      ))
      .limit(1);
    return rows.length > 0;
  },
});

export const createEnrollmentTransactionPort = (db: Db, emailHmac?: EmailHmac): EnrollmentTransactionPort => ({
  run: async (operation) => {
    let rejected: Result<never, AppError> | null = null;
    try {
      return await db.transaction(async (tx) => {
        const result = await operation({
          members: createMemberRepository(tx, emailHmac),
          grants: createProductGrantRepository(tx),
          emailOutbox: createEmailOutboxRepository(tx),
        });
        if (!result.ok) {
          rejected = result;
          tx.rollback();
        }
        return result;
      });
    } catch (cause) {
      if (rejected !== null) return rejected;
      return { ok: false, error: internal(`Could not complete enrollment transaction: ${serializeErrorChain(cause)}`) };
    }
  },
});
