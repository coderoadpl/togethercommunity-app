import { and, desc, eq, isNull, notExists, sql } from 'drizzle-orm';

import { paymentEventRejectionSchema, type PaymentEventRejection } from '#core/domain/index.js';
import type { PaymentEventRejectionRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { boundedAdvisoryLock } from './bounded-advisory-lock.js';
import { orders } from './app-schema.js';
import { paymentEventRejections } from './payment-event-rejection-schema.js';
import { processedPaymentEvents } from './schema.js';

const toRejection = (row: typeof paymentEventRejections.$inferSelect): PaymentEventRejection => paymentEventRejectionSchema.parse({
  ...row,
  firstSeenAt: new Date(row.firstSeenAt).toISOString(),
  lastSeenAt: new Date(row.lastSeenAt).toISOString(),
  resolvedAt: row.resolvedAt === null ? null : new Date(row.resolvedAt).toISOString(),
});

const liveOrderOfSession = (db: Db) => db.select({ id: orders.id }).from(orders).where(and(
  eq(orders.tenantId, paymentEventRejections.tenantId),
  eq(orders.mode, 'live'),
  sql`${orders.providerObjectIds} ->> 'checkoutSession' = ${paymentEventRejections.checkoutSessionId}`,
));

const isLatestSighting = sql`excluded.last_seen_at >= ${paymentEventRejections.lastSeenAt}`;

const lockRejection = async (tx: Db, tenantId: string, eventId: string): Promise<void> => {
  if (!await boundedAdvisoryLock(tx, JSON.stringify(['payment-event-rejection', tenantId, eventId]), { lockWaitMs: 5_000, lockWaitAfterMs: null })) {
    throw new Error('Payment event rejection lock timed out');
  }
};

export const createPaymentEventRejectionRepository = (db: Db): PaymentEventRejectionRepository => ({
  record: async (tenantId, { seenAt, ...rejection }) => db.transaction(async (tx) => {
    await lockRejection(tx, tenantId, rejection.eventId);
    const [row] = await tx.insert(paymentEventRejections)
      .values({ tenantId, ...rejection, firstSeenAt: seenAt, lastSeenAt: seenAt, attempts: 1, resolvedAt: null })
      .onConflictDoUpdate({
        target: [paymentEventRejections.tenantId, paymentEventRejections.eventId],
        set: {
          eventType: sql`CASE WHEN ${isLatestSighting} THEN excluded.event_type ELSE ${paymentEventRejections.eventType} END`,
          checkoutSessionId: sql`CASE WHEN ${isLatestSighting} THEN excluded.checkout_session_id ELSE ${paymentEventRejections.checkoutSessionId} END`,
          reasonCode: sql`CASE WHEN ${isLatestSighting} THEN excluded.reason_code ELSE ${paymentEventRejections.reasonCode} END`,
          reasonMessage: sql`CASE WHEN ${isLatestSighting} THEN excluded.reason_message ELSE ${paymentEventRejections.reasonMessage} END`,
          firstSeenAt: sql`LEAST(${paymentEventRejections.firstSeenAt}, excluded.first_seen_at)`,
          lastSeenAt: sql`GREATEST(${paymentEventRejections.lastSeenAt}, excluded.last_seen_at)`,
          attempts: sql`${paymentEventRejections.attempts} + 1`,
          resolvedAt: null,
        },
      })
      .returning();
    if (row === undefined) throw new Error('Payment event rejection upsert returned no row');
    return toRejection(row);
  }, { isolationLevel: 'read committed' }),
  recordSourceRefusal: async (tenantId, rejection, mode) => {
    await db.transaction(async (tx) => {
      await lockRejection(tx, tenantId, rejection.eventId);
      const [event] = await tx.select({ status: processedPaymentEvents.status }).from(processedPaymentEvents).where(and(
        eq(processedPaymentEvents.tenantId, tenantId), eq(processedPaymentEvents.id, mode === 'test' ? `test:${rejection.eventId}` : rejection.eventId),
      ));
      if (event?.status === 'processed') return;
      await createPaymentEventRejectionRepository(tx).record(tenantId, rejection);
    }, { isolationLevel: 'read committed' });
  },
  resolve: async (tenantId, eventId, resolvedAt, reason?: { reasonMessage: string }) => {
    await db.transaction(async (tx) => {
      await lockRejection(tx, tenantId, eventId);
      await tx.update(paymentEventRejections)
        .set({ resolvedAt })
        .where(and(
          eq(paymentEventRejections.tenantId, tenantId),
          eq(paymentEventRejections.eventId, eventId),
          ...(reason === undefined ? [] : [
            eq(paymentEventRejections.reasonMessage, reason.reasonMessage),
          ]),
          isNull(paymentEventRejections.resolvedAt),
        ));
    }, { isolationLevel: 'read committed' });
  },
  listUnresolved: async (tenantId, limit) => {
    const rows = await db.select().from(paymentEventRejections)
      .where(and(
        eq(paymentEventRejections.tenantId, tenantId),
        isNull(paymentEventRejections.resolvedAt),
        notExists(liveOrderOfSession(db)),
      ))
      .orderBy(desc(paymentEventRejections.lastSeenAt), desc(paymentEventRejections.eventId))
      .limit(limit);
    return rows.map(toRejection);
  },
});
