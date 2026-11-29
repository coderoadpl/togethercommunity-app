import { and, eq, isNull, lt, max, notInArray, or, sql, type SQL } from 'drizzle-orm';

import { emailEventSchema, isTransactionalSuppressionReason, normalizeEmail, REDACTED_AUTH_EMAIL_KINDS, type Suppression } from '#core/domain/index.js';

import type { Db } from './client.js';
import { emailEvents, emailOutbox, erasedMemberImports, marketingContacts, members, suppressions } from './schema.js';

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

export const queuedAtOrBeforeErasure = (db: Db, tenantId: string, emailHmac: string) => {
  const latestImport = db.select({ erasedAt: sql`max(${erasedMemberImports.erasedAt}::timestamptz)` })
    .from(erasedMemberImports).where(and(eq(erasedMemberImports.tenantId, tenantId), eq(erasedMemberImports.emailHmac, emailHmac)));
  const contactErasure = db.select({ erasedAt: sql`coalesce(${marketingContacts.archivedAt}, ${marketingContacts.updatedAt})::timestamptz` })
    .from(marketingContacts).where(and(
      eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.emailHmac, emailHmac), eq(marketingContacts.source, 'erasure'),
    ));
  const latestSuppression = db.select({ createdAt: max(suppressions.createdAt) })
    .from(suppressions).where(and(
      eq(suppressions.tenantId, tenantId), eq(suppressions.emailHmac, emailHmac), eq(suppressions.reason, 'erasure'),
    ));
  return sql<boolean>`coalesce(${emailOutbox.createdAt} <= greatest((${latestImport}), (${contactErasure}), (${latestSuppression})), false)`;
};

export const findTransactionalSuppression = async (
  db: Db,
  tenantId: string,
  input: { emailHmac: string; to: string },
) => {
  const [active] = await db.select({ reason: suppressions.reason }).from(suppressions).where(and(
    eq(suppressions.tenantId, tenantId), eq(suppressions.emailHmac, input.emailHmac), isNull(suppressions.liftedAt),
  )).limit(1);
  if (active === undefined || !isTransactionalSuppressionReason(active.reason)) return null;
  if (active.reason !== 'erasure') return active.reason;

  const [liveMember] = await db.select({ id: members.id }).from(members).where(and(
    eq(members.tenantId, tenantId),
    isNull(members.deletedAt),
    eq(sql<string>`lower(btrim(${members.email}))`, normalizeEmail(input.to)),
  )).limit(1);
  return liveMember === undefined ? active.reason : null;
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
  match,
) ?? sql`false`, 'erasure', now);
