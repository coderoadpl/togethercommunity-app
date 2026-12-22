import { and, eq, sql } from 'drizzle-orm';

import { stripeModeSchema } from '#core/domain/index.js';
import type { CheckoutInlineAttemptRepository, InlineCheckoutSession } from '#core/server/index.js';

import { checkoutInlineAttempts } from './checkout-inline-attempt-schema.js';
import type { Db } from './client.js';

const sessionOf = (row: { providerSessionId: string | null; providerSessionMode: string | null }): InlineCheckoutSession | null =>
  row.providerSessionId === null ? null : { sessionId: row.providerSessionId, mode: stripeModeSchema.parse(row.providerSessionMode) };

export const createCheckoutInlineAttemptRepository = (db: Db): CheckoutInlineAttemptRepository => ({
  claim: async (tenantId, attemptId, now) => {
    const [row] = await db
      .insert(checkoutInlineAttempts)
      .values({ tenantId, attemptId, generation: 1, updatedAt: now })
      .onConflictDoUpdate({
        target: [checkoutInlineAttempts.tenantId, checkoutInlineAttempts.attemptId],
        set: { generation: sql`${checkoutInlineAttempts.generation} + 1`, updatedAt: now },
      })
      .returning({
        generation: checkoutInlineAttempts.generation,
        providerSessionId: checkoutInlineAttempts.providerSessionId,
        providerSessionMode: checkoutInlineAttempts.providerSessionMode,
      });
    if (row === undefined) throw new Error('Inline checkout attempt claim returned no row');
    return { generation: row.generation, session: sessionOf(row) };
  },
  advance: async (tenantId, attemptId, now) => {
    const [row] = await db
      .update(checkoutInlineAttempts)
      .set({ generation: sql`${checkoutInlineAttempts.generation} + 1`, updatedAt: now })
      .where(and(eq(checkoutInlineAttempts.tenantId, tenantId), eq(checkoutInlineAttempts.attemptId, attemptId)))
      .returning({
        generation: checkoutInlineAttempts.generation,
        providerSessionId: checkoutInlineAttempts.providerSessionId,
        providerSessionMode: checkoutInlineAttempts.providerSessionMode,
      });
    return row === undefined ? null : { generation: row.generation, session: sessionOf(row) };
  },
  attach: async (tenantId, attemptId, generation, session, now) => {
    const rows = await db
      .update(checkoutInlineAttempts)
      .set({ providerSessionId: session?.sessionId ?? null, providerSessionMode: session?.mode ?? null, updatedAt: now })
      .where(and(
        eq(checkoutInlineAttempts.tenantId, tenantId),
        eq(checkoutInlineAttempts.attemptId, attemptId),
        eq(checkoutInlineAttempts.generation, generation),
      ))
      .returning({ attemptId: checkoutInlineAttempts.attemptId });
    return rows.length === 1;
  },
});
