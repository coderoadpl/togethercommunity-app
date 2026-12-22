import { and, eq, inArray, sql } from 'drizzle-orm';

import { normalizeEmail } from '#core/domain/index.js';

import type { Db } from './client.js';
import { freeCheckoutFulfilments } from './free-checkout-fulfilment-schema.js';

export const withoutBuyerEmail = sql`jsonb_set(jsonb_set(${freeCheckoutFulfilments.event}, '{checkoutSession,email}', 'null'::jsonb), '{checkoutSession,metadata,memberEmail}', 'null'::jsonb)`;

const boughtBy = (email: string, buyerEmails: ReadonlyArray<string | null>): boolean => {
  const normalized = normalizeEmail(email);
  return buyerEmails.some((buyerEmail) => buyerEmail !== null && normalizeEmail(buyerEmail) === normalized);
};

export const failPendingFreeCheckoutsOfErasedBuyer = async (db: Db, tenantId: string, input: { email: string; now: string }): Promise<void> => {
  const pending = await db.select({
    eventId: freeCheckoutFulfilments.eventId,
    email: sql<string | null>`${freeCheckoutFulfilments.event}#>>'{checkoutSession,email}'`,
    memberEmail: sql<string | null>`${freeCheckoutFulfilments.event}#>>'{checkoutSession,metadata,memberEmail}'`,
  }).from(freeCheckoutFulfilments)
    .where(and(eq(freeCheckoutFulfilments.tenantId, tenantId), eq(freeCheckoutFulfilments.status, 'pending')))
    .for('update');
  const erased = pending.filter((row) => boughtBy(input.email, [row.email, row.memberEmail])).map((row) => row.eventId);
  if (erased.length === 0) return;
  await db.update(freeCheckoutFulfilments)
    .set({ status: 'failed', nextAttemptAt: null, lockedAt: null, lastError: 'member_erased', event: withoutBuyerEmail, updatedAt: input.now })
    .where(and(
      eq(freeCheckoutFulfilments.tenantId, tenantId),
      eq(freeCheckoutFulfilments.status, 'pending'),
      inArray(freeCheckoutFulfilments.eventId, erased),
    ));
};
