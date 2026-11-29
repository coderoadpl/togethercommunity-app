import { and, eq, isNull, lt, ne, type SQL } from 'drizzle-orm';

import { emailEventSchema, isTransactionalSuppressionReason, type Suppression } from '#core/domain/index.js';

import type { Db } from './client.js';
import { emailEvents, emailOutbox, suppressions } from './schema.js';

// Max int4 keeps the row terminal for dispatchers that only compare attempts to the configured cap.
const TERMINAL_OUTBOX_ATTEMPTS = 2_147_483_647;
export const belowTerminalOutboxAttempts = lt(emailOutbox.attempts, TERMINAL_OUTBOX_ATTEMPTS);

export const findTransactionalSuppression = async (db: Db, tenantId: string, emailHmac: string) => {
  const [active] = await db.select({ reason: suppressions.reason }).from(suppressions).where(and(
    eq(suppressions.tenantId, tenantId), eq(suppressions.emailHmac, emailHmac), isNull(suppressions.liftedAt),
  )).limit(1);
  return active !== undefined && isTransactionalSuppressionReason(active.reason) ? active.reason : null;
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
    eq(emailOutbox.tenantId, tenantId), ne(emailOutbox.status, 'sent'), belowTerminalOutboxAttempts, match,
  )).returning({ id: emailOutbox.id });
  const batchSize = 1000;
  for (let offset = 0; offset < skipped.length; offset += batchSize) {
    await db.insert(emailEvents).values(skipped.slice(offset, offset + batchSize).map(({ id }) => emailEventSchema.parse({
      id: `${id}:skipped:outbox`, tenantId, mailKind: 'transactional', refId: id, type: 'skipped',
      occurredAt: now, meta: { reason: `suppressed:${reason}` }, createdAt: now,
    })));
  }
};
