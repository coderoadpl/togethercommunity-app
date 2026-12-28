import { and, eq, gte, ne, inArray, isNotNull, isNull, lt, lte, notInArray, or, sql } from 'drizzle-orm';

import { scrubErasedEmailEvent } from '#core/domain/email-event-erasure.js';
import { appError, emailEventSchema, err, emailOutboxPayloadSchema, internal, isTransactionalSuppressionReason, ok, EMAIL_TERMINAL_NEXT_ATTEMPT, AUTH_BEARING_EMAIL_KINDS, REDACTED_AUTH_EMAIL_KINDS, renderEmailOutboxPayload, type AppError, type Result } from '#core/domain/index.js';
import type { EmailOutboxItem, EnrollmentEmailOutboxRepository, EnrollmentTransactionPort, PlatformAuthSendLog, PlatformTransactionalPool } from '#core/server/index.js';
import { emailDeadline } from '#core/server/usecases/email-outbox-policy.js';
import { safeErrorMessage, serializeErrorChain } from '#core/server/log-safety.js';

import { buyerOrderReference } from './buyer-order-reference.js';
import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { cancelErasedOwnerOutboxSends, redactedOutboxPayload } from './email-send-erasure.js';
import { contactForMember, erasedAddressWithoutNewRelationship, finishSendRedaction, isOwnerlessSend, memberForAuthUser, ownedSendRedaction, resolveAddressOwner, resolveConsentConfirmationOwner, sendRedaction } from './email-send-ownership.js';
import { createSuppressionRepository } from './marketing-repositories.js';
import { appendEmailSentMemberEvents } from './member-events.js';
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

/** Redacted rows keep no renderable body, so the worker could only resend an empty message. */
const dispatchableKinds = notInArray(emailOutbox.kind, [...REDACTED_AUTH_EMAIL_KINDS]);

export const createPlatformAuthSendLog = (db: Db): PlatformAuthSendLog => ({
  queue: async (input) => {
    try {
      await db.transaction(async (tx) => {
        const ownerMemberId = input.authUserId == null ? null : await memberForAuthUser(tx, input.tenantId, input.authUserId);
        await tx.insert(emailOutbox).values({
          ownerMemberId,
          ownerRecordedAt: input.now,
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
        await lockEmailEventErasure(tx, input.tenantId);
        const [row] = await tx.update(emailOutbox).set(input.outcome.ok
          ? {
              status: 'sent',
              sentAt: input.at,
              sesMessageId: input.outcome.value.messageId,
            }
          : {
              status: 'failed',
              lastErrorCode: input.outcome.error.code,
            })
          .where(and(eq(emailOutbox.tenantId, input.tenantId), eq(emailOutbox.id, input.id)))
          .returning({
            tenantId: emailOutbox.tenantId,
            ownerMemberId: emailOutbox.ownerMemberId,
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
          ownerMemberId: row.ownerMemberId,
          sendId: input.id,
          mailKind: 'transactional',
          subject: row.kind,
          source: row.kind,
          transport: 'platform',
          occurredAt: input.at,
        });
      }, { isolationLevel: 'read committed' });
      return ok(undefined);
    } catch (cause) {
      return { ok: false, error: internal(`Could not settle platform auth email: ${safeErrorMessage(cause)}`) };
    }
  },
});

export const createEmailOutboxRepository = (
  db: Db,
  attemptsCap = 5,
): EnrollmentEmailOutboxRepository => ({
  deferTenant: async (tenantId, input) => {
    await db.transaction(async (tx) => {
      const rows = await tx.select({ id: emailOutbox.id, createdAt: emailOutbox.createdAt, payload: emailOutbox.payload,
        status: emailOutbox.status, cleanThroughAttempt: emailOutbox.cleanThroughAttempt,
      }).from(emailOutbox).where(and(
        eq(emailOutbox.tenantId, tenantId), lte(emailOutbox.nextAttemptAt, input.now),
        lt(emailOutbox.attempts, 2_147_483_647), dispatchableKinds,
        notInArray(emailOutbox.kind, AUTH_BEARING_EMAIL_KINDS),
        input.tenantTransportRequired === undefined ? undefined : eq(emailOutbox.tenantTransportRequired, input.tenantTransportRequired),
        or(eq(emailOutbox.status, 'queued'), and(eq(emailOutbox.status, 'failed'), lt(emailOutbox.attempts, input.attemptsCap), lt(emailOutbox.nextAttemptAt, EMAIL_TERMINAL_NEXT_ATTEMPT))),
      )).for('update', { skipLocked: true });
      for (const row of rows) {
        const parsed = emailOutboxPayloadSchema.safeParse(row.payload);
        if (!parsed.success) continue;
        const deadline = emailDeadline({ createdAt: row.createdAt }, parsed.data, input.now);
        if (Date.parse(input.now) >= deadline) continue;
        await tx.update(emailOutbox).set({
          nextAttemptAt: new Date(Math.min(deadline, Date.parse(input.nextAttemptAt))).toISOString(), status: 'queued',
          cleanThroughAttempt: row.status === 'failed' ? null : row.cleanThroughAttempt,
        }).where(and(eq(emailOutbox.tenantId, tenantId), eq(emailOutbox.id, row.id)));
      }
    }, { isolationLevel: 'read committed' });
  },
  hasPurchaseConfirmation: async (tenantId, { orderId, outboxId }) => {
    const [existing] = await db.select({ id: emailOutbox.id }).from(emailOutbox).where(and(
      eq(emailOutbox.tenantId, tenantId),
      eq(emailOutbox.kind, 'welcome-sign-in'),
      or(eq(emailOutbox.id, outboxId), eq(buyerOrderReference(emailOutbox.payload), orderId)),
    )).limit(1);
    return existing !== undefined;
  },
  enqueue: async (input) => {
    try {
      const payload = emailOutboxPayloadSchema.parse(input.payload);
      return await db.transaction(async (tx) => {
        const { tenantId, to } = input;
        const addressHmac = 'addressHmac' in input.owner ? input.owner.addressHmac : null;
        if (tenantId !== null) await lockEmailEventErasure(tx, tenantId);
        if (tenantId !== null && addressHmac !== null) {
          const suppression = await createSuppressionRepository(tx).findActive(tenantId, addressHmac);
          if (suppression !== null && isTransactionalSuppressionReason(suppression.reason)) {
            return err(appError('suppressed', 'Recipient is suppressed for transactional e-mail', { reason: suppression.reason }));
          }
          if (await erasedAddressWithoutNewRelationship(tx, tenantId, { addressHmac, address: to })) {
            return err(appError('suppressed', 'Recipient is suppressed for transactional e-mail', { reason: 'erasure' }));
          }
        }
        const owner = tenantId === null ? null : 'addressHmac' in input.owner
          ? await resolveAddressOwner(tx, tenantId, to)
          : payload.kind === 'marketing-consent-confirmation'
            ? await resolveConsentConfirmationOwner(tx, tenantId, to, input.owner)
            : { memberId: input.owner.memberId, contactId: input.owner.contactId ?? (
              input.owner.memberId === null ? null : await contactForMember(tx, tenantId, input.owner.memberId)
            ) };
        const inserted = await tx.insert(emailOutbox).values({
          id: input.id,
          tenantId: input.tenantId,
          kind: payload.kind,
          to: input.to,
          payload,
          nextAttemptAt: input.now,
          createdAt: input.now,
          ownerMemberId: owner?.memberId ?? null,
          ownerContactId: owner?.contactId ?? null,
          ownerRecordedAt: owner === null ? null : input.now,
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
          await tx.update(emailOutbox).set({ redactedAt: input.now }).where(and(
            eq(emailOutbox.tenantId, input.tenantId), eq(emailOutbox.id, input.id),
            sendRedaction(tx, emailOutbox, addressHmac === null ? undefined : { recipientHmac: addressHmac }),
          ));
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
        return ok({ id: input.id });
      }, { isolationLevel: 'read committed' });
    } catch (cause) {
      return { ok: false, error: internal(`Could not enqueue email: ${safeErrorMessage(cause)}`) };
    }
  },
  claimBatch: async (input) => {
    try {
      const outcome = await db.transaction(async (tx) => {
        const staleBefore = new Date(Date.parse(input.now) - 15 * 60 * 1000).toISOString();
        const stale = await tx.select({ id: emailOutbox.id }).from(emailOutbox).where(and(
          eq(emailOutbox.status, 'sending'), lt(emailOutbox.nextAttemptAt, staleBefore),
        )).orderBy(emailOutbox.nextAttemptAt, emailOutbox.id).limit(input.limit).for('update', { skipLocked: true });
        const recovered = await tx.update(emailOutbox).set({
          status: 'queued', attempts: sql`${emailOutbox.attempts} + 1`, cleanThroughAttempt: null, nextAttemptAt: input.now,
        }).where(inArray(emailOutbox.id, stale.map((row) => row.id)))
          .returning({ id: emailOutbox.id, tenantId: emailOutbox.tenantId, attempts: emailOutbox.attempts });
        const erasedRecovered = await cancelErasedOwnerOutboxSends(tx, recovered.map((row) => row.id), input.now);
        const recoveredCapped = recovered.filter((row) => !erasedRecovered.has(row.id)
          && (row.attempts >= input.attemptsCap || row.attempts >= 2_147_483_646));
        const remaining = input.limit - recoveredCapped.length;
        const capped = [...recoveredCapped, ...(remaining > 0 ? await tx.select({ id: emailOutbox.id, tenantId: emailOutbox.tenantId, attempts: emailOutbox.attempts })
          .from(emailOutbox).where(and(eq(emailOutbox.status, 'queued'), dispatchableKinds,
            lt(emailOutbox.attempts, 2_147_483_647),
            or(gte(emailOutbox.attempts, 2_147_483_646), and(gte(emailOutbox.attempts, input.attemptsCap),
              sql`${emailOutbox.cleanThroughAttempt} is distinct from ${emailOutbox.attempts}`)),
          )).orderBy(emailOutbox.id).limit(remaining).for('update', { skipLocked: true }) : [])];
        const erasedCapped = await cancelErasedOwnerOutboxSends(tx, capped.map((row) => row.id), input.now);
        for (const row of capped) {
          if (erasedCapped.has(row.id)) continue;
          await tx.update(emailOutbox).set({ status: 'failed', nextAttemptAt: EMAIL_TERMINAL_NEXT_ATTEMPT,
            lastError: 'Email outbox ambiguous attempt budget exhausted', lastErrorCode: 'internal', cleanThroughAttempt: null,
          }).where(eq(emailOutbox.id, row.id));
          if (row.tenantId !== null) await tx.insert(emailEvents).values(emailEventSchema.parse({
            id: `${row.id}:failed:${String(row.attempts)}:cap`, tenantId: row.tenantId, mailKind: 'transactional', refId: row.id,
            type: 'failed', occurredAt: input.now, createdAt: input.now,
            meta: { error: 'Email outbox ambiguous attempt budget exhausted', errorCode: 'internal', attempt: row.attempts,
              reason: 'attempts_cap', retryable: false, runId: input.runId },
          })).onConflictDoNothing();
        }
        const candidates = await tx
          .select({
            id: emailOutbox.id,
            tenantId: emailOutbox.tenantId,
            to: emailOutbox.to,
            payload: emailOutbox.payload,
            attempts: emailOutbox.attempts,
            createdAt: emailOutbox.createdAt,
            cleanThroughAttempt: emailOutbox.cleanThroughAttempt,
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
              or(
                and(eq(emailOutbox.status, 'queued'), or(eq(emailOutbox.cleanThroughAttempt, emailOutbox.attempts), lt(emailOutbox.attempts, input.attemptsCap))),
                and(eq(emailOutbox.status, 'failed'), lt(emailOutbox.attempts, input.attemptsCap), lt(emailOutbox.nextAttemptAt, EMAIL_TERMINAL_NEXT_ATTEMPT)),
              ),
              lt(emailOutbox.attempts, 2_147_483_646),
              lte(emailOutbox.nextAttemptAt, input.now),
              dispatchableKinds,
              ...(input.excludedRoutes ?? []).map((route) => or(inArray(emailOutbox.kind, AUTH_BEARING_EMAIL_KINDS), isNull(emailOutbox.tenantId),
                ne(emailOutbox.tenantId, route.tenantId), route.tenantTransportRequired === undefined ? undefined : ne(emailOutbox.tenantTransportRequired, route.tenantTransportRequired))),
              input.excludedIds?.length ? notInArray(emailOutbox.id, input.excludedIds) : undefined,
            ),
          )
          .orderBy(emailOutbox.nextAttemptAt, emailOutbox.createdAt, emailOutbox.id)
          .limit(input.limit)
          .for('update', { skipLocked: true });
        const cancelled = await cancelErasedOwnerOutboxSends(tx, candidates.map((row) => row.id), input.now);
        const claimed = candidates.filter((row) => !cancelled.has(row.id));
        const ids = claimed.map((row) => row.id);
        if (ids.length > 0) {
          await tx
            .update(emailOutbox)
            .set({ status: 'sending', nextAttemptAt: input.now, cleanThroughAttempt: null })
            .where(inArray(emailOutbox.id, ids));
          const lifecycle = claimed.flatMap((row) => row.tenantId === null
            ? []
            : [
                ...(row.attempts > 0 ? [emailEventSchema.parse({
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
                  id: `${row.id}:claimed:${String(row.attempts)}`,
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
        return { claimed, ended: capped.filter((row) => !erasedCapped.has(row.id)) };
      }, { isolationLevel: 'read committed' });
      for (const row of outcome.ended) input.onTerminal?.({ id: row.id, attempts: row.attempts });
      const items: EmailOutboxItem[] = outcome.claimed.map((row) => ({
        ...row,
        createdAt: new Date(row.createdAt).toISOString(),
        cleanThroughAttempt: row.status === 'failed' ? null : row.cleanThroughAttempt,
        deliveryOccurredAt: row.deliveryOccurredAt === null
          ? null
          : new Date(row.deliveryOccurredAt).toISOString(),
      }));
      return ok(items);
    } catch (cause) {
      return { ok: false, error: internal(`Could not claim email outbox batch: ${safeErrorMessage(cause)}`) };
    }
  },
  markSent: async (input) => {
    try {
      await db.transaction(async (tx) => {
        const [scope] = await tx.select({ tenantId: emailOutbox.tenantId }).from(emailOutbox).where(eq(emailOutbox.id, input.id));
        if (scope?.tenantId != null) await lockEmailEventErasure(tx, scope.tenantId);
        const [row] = await tx.update(emailOutbox).set({
          status: 'sent',
          ...(input.claimedAttempts === undefined || input.cleanThroughAttempt === undefined ? {} : {
            cleanThroughAttempt: sql`case when ${emailOutbox.status} = 'sending' and ${emailOutbox.attempts} = ${input.claimedAttempts} then ${input.cleanThroughAttempt} else ${emailOutbox.cleanThroughAttempt} end`,
          }),
          sentAt: input.sentAt,
          sesMessageId: input.sesMessageId,
          transport: input.transport,
          lastError: null,
          payload: redactedOutboxPayload(isNotNull(emailOutbox.redactedAt)),
        }).where(eq(emailOutbox.id, input.id)).returning({
          tenantId: emailOutbox.tenantId,
          ownerMemberId: emailOutbox.ownerMemberId,
          redacted: ownedSendRedaction(tx, emailOutbox),
          source: emailOutbox.kind,
          payload: emailOutbox.payload,
        });
        if (row?.tenantId !== null && row?.tenantId !== undefined) {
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
          if (row.ownerMemberId === null) return;
          const rendered = row.redacted ? null : renderEmailOutboxPayload(row.payload);
          if (row.redacted || rendered?.success) {
            await appendEmailSentMemberEvents(tx, {
              tenantId: row.tenantId,
              ownerMemberId: row.ownerMemberId,
              sendId: input.id,
              mailKind: 'transactional',
              subject: rendered?.success ? rendered.data.subject : row.source,
              source: row.source,
              transport: input.transport,
              occurredAt: input.sentAt,
            });
          }
        }
      }, { isolationLevel: 'read committed' });
      return ok(undefined);
    } catch (cause) {
      return { ok: false, error: internal(`Could not mark email sent: ${safeErrorMessage(cause)}`) };
    }
  },
  markFailed: async (input) => {
    try {
      const outcome = await db.transaction(async (tx) => {
        const [scope] = await tx.select({ tenantId: emailOutbox.tenantId }).from(emailOutbox).where(eq(emailOutbox.id, input.id));
        if (scope?.tenantId != null) await lockEmailEventErasure(tx, scope.tenantId);
        const claimedAttempts = input.attempts - 1;
        const [row] = await tx.update(emailOutbox).set({
          status: input.retryable === true ? 'queued' : 'failed',
          attempts: input.attempts,
          ...(input.cleanThroughAttempt === undefined ? {} : { cleanThroughAttempt: input.cleanThroughAttempt }),
          nextAttemptAt: input.nextAttemptAt,
          lastError: sql`case when ${ownedSendRedaction(tx, emailOutbox)} then null else ${input.error}::text end`,
          lastErrorCode: input.errorCode,
          ...(input.transport === null ? {} : { transport: input.transport }),
        }).where(and(
          eq(emailOutbox.id, input.id), eq(emailOutbox.status, 'sending'), eq(emailOutbox.attempts, claimedAttempts),
        )).returning({
          tenantId: emailOutbox.tenantId,
          redacted: ownedSendRedaction(tx, emailOutbox),
        });
        if (row === undefined) return { applied: false, redacted: true };
        const priorBlocks = input.failureKind === 'blocked' && row.tenantId !== null
          ? await tx.select({ id: emailEvents.id }).from(emailEvents).where(and(eq(emailEvents.tenantId, row.tenantId),
              eq(emailEvents.mailKind, 'transactional'), eq(emailEvents.refId, input.id), eq(emailEvents.type, 'failed'),
              sql`${emailEvents.meta}->>'failureKind' = 'blocked'`,
            )).limit(1) : [];
        const firstBlocked = input.failureKind === 'blocked' && (row.tenantId === null ? input.attempts === 1 : priorBlocks.length === 0);
        const cancelledNow = row.tenantId === null
          ? new Set<string>()
          : await cancelErasedOwnerOutboxSends(tx, [input.id], input.failedAt);
        const scrubbed = row.redacted || cancelledNow.has(input.id);
        if (row.tenantId !== null) {
          const event = emailEventSchema.parse({
            id: `${input.id}:failed:${String(input.attempts)}`,
            tenantId: row.tenantId,
            mailKind: 'transactional',
            refId: input.id,
            type: 'failed',
            occurredAt: input.failedAt,
            meta: {
              error: input.error,
              errorCode: input.errorCode,
              ...(input.failureKind === undefined ? {} : { failureKind: input.failureKind }),
              retryable: input.retryable === true,
              attempt: input.attempts,
              ...(input.transport === null ? {} : { transport: input.transport }),
              runId: input.runId,
            },
            createdAt: input.failedAt,
          });
          await tx.insert(emailEvents).values(scrubbed ? scrubErasedEmailEvent(event) : event);
        }
        return { applied: true, redacted: scrubbed, firstBlocked };
      }, { isolationLevel: 'read committed' });
      return ok(outcome);
    } catch (cause) {
      return { ok: false, error: internal(`Could not mark email failed: ${safeErrorMessage(cause)}`) };
    }
  },
  correlateBySesMessageId: async (tenantId, sesMessageId, hmac) => {
    const [row] = await db.select({
      send: {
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
      },
      redacted: sendRedaction(db, emailOutbox),
      addressErasureEligible: isOwnerlessSend(emailOutbox),
    }).from(emailOutbox).where(and(
      eq(emailOutbox.tenantId, tenantId),
      eq(emailOutbox.sesMessageId, sesMessageId),
    )).limit(1);
    if (row === undefined) return null;
    const { send } = row;
    const addressErased = hmac !== undefined && (await finishSendRedaction(db, hmac, tenantId, [row], (item) => item.to))(send);
    const redacted = row.redacted || addressErased || (row.addressErasureEligible && hmac !== undefined
      && await createSuppressionRepository(db).isErased(tenantId, { email: send.to, emailHmac: hmac.compute(tenantId, send.to) }));
    return {
      ...send,
      redacted,
      deliveryOccurredAt: send.deliveryOccurredAt === null ? null : new Date(send.deliveryOccurredAt).toISOString(),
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
          eq(emailOutbox.status, 'queued'),
          eq(emailOutbox.status, 'sending'),
          and(eq(emailOutbox.status, 'failed'), lt(emailOutbox.attempts, attemptsCap), lt(emailOutbox.nextAttemptAt, EMAIL_TERMINAL_NEXT_ATTEMPT)),
        ),
        dispatchableKinds,
      ))
      .limit(1);
    return rows.length > 0;
  },
});

export const createEnrollmentTransactionPort = (db: Db): EnrollmentTransactionPort => ({
  run: async (operation, tenantId) => {
    let rejected: Result<never, AppError> | null = null;
    try {
      return await db.transaction(async (tx) => {
        if (tenantId !== undefined) await lockEmailEventErasure(tx, tenantId);
        const result = await operation({
          members: createMemberRepository(tx),
          grants: createProductGrantRepository(tx),
          emailOutbox: createEmailOutboxRepository(tx),
        });
        if (!result.ok) {
          rejected = result;
          tx.rollback();
        }
        return result;
      }, { isolationLevel: 'read committed' });
    } catch (cause) {
      if (rejected !== null) return rejected;
      return { ok: false, error: internal(`Could not complete enrollment transaction: ${serializeErrorChain(cause)}`) };
    }
  },
});
