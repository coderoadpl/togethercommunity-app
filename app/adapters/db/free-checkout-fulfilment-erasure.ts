import { and, eq, or, sql } from 'drizzle-orm';

import { normalizeEmail } from '#core/domain/index.js';

import type { Db } from './client.js';
import { freeCheckoutFulfilments } from './free-checkout-fulfilment-schema.js';

export const withoutBuyerEmail = sql`jsonb_set(jsonb_set(${freeCheckoutFulfilments.event}, '{checkoutSession,email}', 'null'::jsonb), '{checkoutSession,metadata,memberEmail}', 'null'::jsonb)`;

const boughtBy = (email: string) => {
  const normalized = normalizeEmail(email);
  return or(
    sql`lower(btrim(${freeCheckoutFulfilments.event}#>>'{checkoutSession,email}')) = ${normalized}`,
    sql`lower(btrim(${freeCheckoutFulfilments.event}#>>'{checkoutSession,metadata,memberEmail}')) = ${normalized}`,
  );
};

export const failPendingFreeCheckoutsOfErasedBuyer = async (db: Db, tenantId: string, input: { email: string; now: string }): Promise<void> => {
  await db.update(freeCheckoutFulfilments)
    .set({ status: 'failed', nextAttemptAt: null, lockedAt: null, lastError: 'member_erased', event: withoutBuyerEmail, updatedAt: input.now })
    .where(and(
      eq(freeCheckoutFulfilments.tenantId, tenantId),
      eq(freeCheckoutFulfilments.status, 'pending'),
      boughtBy(input.email),
    ));
};
