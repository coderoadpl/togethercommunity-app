import { and, eq, inArray, isNull, lt, lte, max, notInArray, or, sql, type SQL } from 'drizzle-orm';

import { emailEventSchema, normalizeEmail, REDACTED_AUTH_EMAIL_KINDS, type Suppression } from '#core/domain/index.js';

import type { Db } from './client.js';
import { emailEvents, emailOutbox, erasedContactAddresses, erasedMemberImports, members, suppressions } from './schema.js';

// Max int4 keeps the row terminal for dispatchers that only compare attempts to the configured cap.
export const TERMINAL_OUTBOX_ATTEMPTS = 2_147_483_647;
export const DEFAULT_OUTBOX_ATTEMPTS_CAP = 5;
export const platformAuthOutboxKinds = [...REDACTED_AUTH_EMAIL_KINDS];
export const dispatchableOutboxKinds = notInArray(emailOutbox.kind, platformAuthOutboxKinds);
export const belowTerminalOutboxAttempts = lt(emailOutbox.attempts, TERMINAL_OUTBOX_ATTEMPTS);
export const claimableOutboxRows = (attemptsCap: number) => and(
  or(eq(emailOutbox.status, 'queued'), eq(emailOutbox.status, 'failed')),
  lt(emailOutbox.attempts, attemptsCap),
  belowTerminalOutboxAttempts,
);

export const transactionalSuppressionDecision = (
  db: Db,
  tenantId: string,
  input: { emailHmac: string; to: string; queuedAt: string; requirePostErasureOwner?: boolean },
) => {
  const active = db.select({ reason: suppressions.reason }).from(suppressions).where(and(
    eq(suppressions.tenantId, tenantId), eq(suppressions.emailHmac, input.emailHmac), isNull(suppressions.liftedAt),
    inArray(suppressions.reason, ['complaint', 'hard_bounce']),
  ));
  const memberErasure = db.select({ erasedAt: sql`max(${erasedMemberImports.erasedAt}::timestamptz)` })
    .from(erasedMemberImports).where(and(eq(erasedMemberImports.tenantId, tenantId), eq(erasedMemberImports.emailHmac, input.emailHmac)));
  const contactErasure = db.select({ erasedAt: max(erasedContactAddresses.erasedAt) })
    .from(erasedContactAddresses).where(and(eq(erasedContactAddresses.tenantId, tenantId), eq(erasedContactAddresses.emailHmac, input.emailHmac)));
  const suppressionErasure = db.select({ erasedAt: max(suppressions.createdAt) })
    .from(suppressions).where(and(
      eq(suppressions.tenantId, tenantId), eq(suppressions.emailHmac, input.emailHmac), eq(suppressions.reason, 'erasure'),
    ));
  const liveOwner = db.select({ id: members.id }).from(members).where(and(
    eq(members.tenantId, tenantId), isNull(members.deletedAt),
    eq(sql<string>`lower(btrim(${members.email}))`, normalizeEmail(input.to)),
  ));
  return db.select({
    reason: sql<'complaint' | 'hard_bounce' | 'erasure' | null>`coalesce((${active}), case
      when erased_at is null then case when ${input.requirePostErasureOwner ?? false} then 'erasure' end
      when ${input.queuedAt}::timestamptz <= erased_at then 'erasure'
      when not exists (${liveOwner}) then 'erasure'
    end)`,
  }).from(sql`(select greatest((${memberErasure}), (${contactErasure}), (${suppressionErasure})) as erased_at) as boundary`);
};

export const findTransactionalSuppression = async (
  ...args: Parameters<typeof transactionalSuppressionDecision>
) => {
  const [result] = await transactionalSuppressionDecision(...args);
  return result?.reason ?? null;
};

export const skipSuppressedOutboxRows = async (
  db: Db,
  tenantId: string,
  match: SQL,
  reason: Suppression['reason'],
  now: string,
): Promise<void> => {
  const skipped = await db.update(emailOutbox).set({
    status: 'failed', attempts: TERMINAL_OUTBOX_ATTEMPTS, lastError: 'suppressed', lastErrorCode: 'suppressed',
  }).where(and(
    eq(emailOutbox.tenantId, tenantId), match,
  )).returning({ id: emailOutbox.id });
  const batchSize = 1000;
  for (let offset = 0; offset < skipped.length; offset += batchSize) {
    await db.insert(emailEvents).values(skipped.slice(offset, offset + batchSize).map(({ id }) => emailEventSchema.parse({
      id: `${id}:skipped:outbox`, tenantId, mailKind: 'transactional', refId: id, type: 'skipped',
      occurredAt: now, meta: { reason: `suppressed:${reason}` }, createdAt: now,
    }))).onConflictDoNothing({ target: emailEvents.id });
  }
};

export const skipErasedOutboxRows = (
  db: Db, tenantId: string, match: SQL, attemptsCap: number, now: string,
): Promise<void> => skipSuppressedOutboxRows(db, tenantId, and(
  dispatchableOutboxKinds,
  claimableOutboxRows(attemptsCap),
  lte(emailOutbox.createdAt, now),
  match,
) ?? sql`false`, 'erasure', now);
