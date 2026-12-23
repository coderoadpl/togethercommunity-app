import { and, asc, count, eq, lte } from 'drizzle-orm';

import { freeCheckoutEventSchema, freeCheckoutFulfilmentSchema, type FreeCheckoutFulfilment } from '#core/domain/index.js';
import type { FreeCheckoutFulfilmentRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { withoutBuyerEmail } from './free-checkout-fulfilment-erasure.js';
import { freeCheckoutFulfilments } from './free-checkout-fulfilment-schema.js';
import { isoOrNull } from './order-refund-jobs.js';

const isDue = (now: string) => and(eq(freeCheckoutFulfilments.status, 'pending'), lte(freeCheckoutFulfilments.nextAttemptAt, now));

const leaseUntil = (now: string, leaseMs: number) => new Date(Date.parse(now) + leaseMs).toISOString();

const toIntent = (row: typeof freeCheckoutFulfilments.$inferSelect): FreeCheckoutFulfilment => freeCheckoutFulfilmentSchema.parse({
  ...row,
  nextAttemptAt: isoOrNull(row.nextAttemptAt),
  lockedAt: isoOrNull(row.lockedAt),
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

export const createFreeCheckoutFulfilmentRepository = (db: Db): FreeCheckoutFulfilmentRepository => ({
  open: async (tenantId, { event, now, leaseMs }) => {
    const parsed = freeCheckoutEventSchema.parse(event);
    const [row] = await db.insert(freeCheckoutFulfilments)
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
  },
  claimDue: async ({ now, leaseMs }) => db.transaction(async (tx) => {
    const [due] = await tx.select().from(freeCheckoutFulfilments)
      .where(isDue(now))
      .orderBy(asc(freeCheckoutFulfilments.nextAttemptAt), asc(freeCheckoutFulfilments.eventId))
      .limit(1)
      .for('update', { skipLocked: true });
    if (due === undefined) return null;
    const [claimed] = await tx.update(freeCheckoutFulfilments)
      .set({ attempts: due.attempts + 1, lockedAt: now, nextAttemptAt: leaseUntil(now, leaseMs), updatedAt: now })
      .where(and(
        eq(freeCheckoutFulfilments.tenantId, due.tenantId),
        eq(freeCheckoutFulfilments.eventId, due.eventId),
        eq(freeCheckoutFulfilments.status, 'pending'),
      ))
      .returning();
    return claimed === undefined ? null : { intent: toIntent(claimed), lease: { lockedAt: now } };
  }),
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
      .where(and(
        eq(freeCheckoutFulfilments.tenantId, tenantId),
        eq(freeCheckoutFulfilments.eventId, eventId),
        eq(freeCheckoutFulfilments.status, 'pending'),
        eq(freeCheckoutFulfilments.lockedAt, lease.lockedAt),
      ))
      .returning({ eventId: freeCheckoutFulfilments.eventId });
    return settled.length > 0;
  },
});
