import { and, asc, count, eq, lte } from 'drizzle-orm';

import { FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS, freeCheckoutEventSchema, freeCheckoutFulfilmentSchema, type FreeCheckoutFulfilment } from '#core/domain/index.js';
import type { FreeCheckoutFulfilmentRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { withoutBuyerEmail } from './free-checkout-fulfilment-erasure.js';
import { freeCheckoutFulfilments } from './free-checkout-fulfilment-schema.js';
import { isoOrNull } from './order-refund-jobs.js';
import { processedPaymentEvents } from './schema.js';

const isDue = (now: string) => and(eq(freeCheckoutFulfilments.status, 'pending'), lte(freeCheckoutFulfilments.nextAttemptAt, now));

const leaseUntil = (now: string, leaseMs: number) => new Date(Date.parse(now) + leaseMs).toISOString();

const leasedIntent = (tenantId: string, eventId: string, lockedAt: string) => and(
  eq(freeCheckoutFulfilments.tenantId, tenantId),
  eq(freeCheckoutFulfilments.eventId, eventId),
  eq(freeCheckoutFulfilments.status, 'pending'),
  eq(freeCheckoutFulfilments.lockedAt, lockedAt),
);

const paymentEventCommitted = async (db: Db, tenantId: string, eventId: string): Promise<boolean> => {
  const [event] = await db.select({ id: processedPaymentEvents.id }).from(processedPaymentEvents)
    .where(and(
      eq(processedPaymentEvents.tenantId, tenantId),
      eq(processedPaymentEvents.id, eventId),
      eq(processedPaymentEvents.status, 'processed'),
    ));
  return event !== undefined;
};

const toIntent = (row: typeof freeCheckoutFulfilments.$inferSelect): FreeCheckoutFulfilment => freeCheckoutFulfilmentSchema.parse({
  ...row,
  nextAttemptAt: isoOrNull(row.nextAttemptAt),
  lockedAt: isoOrNull(row.lockedAt),
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

export const createFreeCheckoutFulfilmentRepository = (db: Db): FreeCheckoutFulfilmentRepository => ({
  open: async (tenantId, { event, now, leaseMs }) => db.transaction(async (tx) => {
    const parsed = freeCheckoutEventSchema.parse(event);
    // An insert that overlaps an erasure would commit after its scan and escape it.
    await lockEmailEventErasure(tx, tenantId);
    const [row] = await tx.insert(freeCheckoutFulfilments)
      .values({
        eventId: parsed.id,
        tenantId,
        checkoutSnapshotId: parsed.checkoutSession.metadata.checkoutSnapshotId,
        event: parsed,
        status: 'pending',
        attempts: 1,
        nextAttemptAt: leaseUntil(now, leaseMs),
        lockedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: [freeCheckoutFulfilments.tenantId, freeCheckoutFulfilments.eventId] })
      .returning();
    return row === undefined ? null : { intent: toIntent(row), lease: { lockedAt: now } };
  }, { isolationLevel: 'read committed' }),
  claimDue: async ({ now, leaseMs }) => db.transaction(async (tx) => {
    const [due] = await tx.select().from(freeCheckoutFulfilments)
      .where(isDue(now))
      .orderBy(asc(freeCheckoutFulfilments.nextAttemptAt), asc(freeCheckoutFulfilments.eventId))
      .limit(1)
      .for('update', { skipLocked: true });
    if (due === undefined) return null;
    const attemptsSpent = due.attempts >= FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS;
    const [claimed] = await tx.update(freeCheckoutFulfilments)
      .set({ attempts: attemptsSpent ? due.attempts : due.attempts + 1, lockedAt: now, nextAttemptAt: leaseUntil(now, leaseMs), updatedAt: now })
      .where(and(
        eq(freeCheckoutFulfilments.tenantId, due.tenantId),
        eq(freeCheckoutFulfilments.eventId, due.eventId),
        eq(freeCheckoutFulfilments.status, 'pending'),
      ))
      .returning();
    return claimed === undefined ? null : { intent: toIntent(claimed), lease: { lockedAt: now }, attemptsSpent };
  }, { isolationLevel: 'read committed' }),
  countDue: async ({ now }) => {
    const [row] = await db.select({ due: count() }).from(freeCheckoutFulfilments).where(isDue(now));
    return row?.due ?? 0;
  },
  lockStatus: async (tenantId, eventId) => {
    const [row] = await db.select({ status: freeCheckoutFulfilments.status }).from(freeCheckoutFulfilments)
      .where(and(eq(freeCheckoutFulfilments.tenantId, tenantId), eq(freeCheckoutFulfilments.eventId, eventId)))
      .for('update');
    return row?.status ?? null;
  },
  settle: async (tenantId, eventId, lease, { now, ...update }) => {
    const settled = await db.update(freeCheckoutFulfilments)
      .set({
        ...update,
        lockedAt: null,
        updatedAt: now,
        ...(update.status === 'pending' ? {} : { event: withoutBuyerEmail }),
      })
      .where(leasedIntent(tenantId, eventId, lease.lockedAt))
      .returning({ eventId: freeCheckoutFulfilments.eventId });
    return settled.length > 0;
  },
  close: async (tenantId, eventId, lease, { lastError, now }) => db.transaction(async (tx) => {
    const held = leasedIntent(tenantId, eventId, lease.lockedAt);
    // A payment transaction still in flight holds this row, so its event is read only once that transaction has ended.
    const [locked] = await tx.select({ eventId: freeCheckoutFulfilments.eventId }).from(freeCheckoutFulfilments).where(held).for('update');
    if (locked === undefined) return null;
    const outcome = await paymentEventCommitted(tx, tenantId, eventId)
      ? { status: 'completed' as const, lastError: null }
      : { status: 'failed' as const, lastError };
    await tx.update(freeCheckoutFulfilments)
      .set({ ...outcome, nextAttemptAt: null, lockedAt: null, event: withoutBuyerEmail, updatedAt: now })
      .where(held);
    return outcome.status;
  }, { isolationLevel: 'read committed' }),
});
