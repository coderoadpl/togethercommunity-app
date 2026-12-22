import { and, eq } from 'drizzle-orm';

import { stripeModeSchema } from '#core/domain/index.js';
import type { CheckoutInlineAttemptRepository, InlineAttemptState, InlineCheckoutSession } from '#core/server/index.js';

import { checkoutInlineAttempts } from './checkout-inline-attempt-schema.js';
import type { Db } from './client.js';

const stateColumns = {
  generation: checkoutInlineAttempts.generation,
  providerSessionId: checkoutInlineAttempts.providerSessionId,
  providerSessionMode: checkoutInlineAttempts.providerSessionMode,
  unrecordedSince: checkoutInlineAttempts.unrecordedSince,
};

interface StateRow {
  generation: number;
  providerSessionId: string | null;
  providerSessionMode: string | null;
  unrecordedSince: string | null;
}

const sessionOf = (row: StateRow): InlineCheckoutSession | null =>
  row.providerSessionId === null ? null : { sessionId: row.providerSessionId, mode: stripeModeSchema.parse(row.providerSessionMode) };

const advancedFrom = (row: StateRow): InlineAttemptState =>
  ({ generation: row.generation + 1, session: sessionOf(row), unrecordedSince: row.unrecordedSince });

const attemptRow = (tenantId: string, attemptId: string) =>
  and(eq(checkoutInlineAttempts.tenantId, tenantId), eq(checkoutInlineAttempts.attemptId, attemptId));

const generationRow = (tenantId: string, attemptId: string, generation: number) =>
  and(attemptRow(tenantId, attemptId), eq(checkoutInlineAttempts.generation, generation));

export const createCheckoutInlineAttemptRepository = (db: Db): CheckoutInlineAttemptRepository => ({
  claim: (tenantId, attemptId, now) => db.transaction(async (tx) => {
    await tx.insert(checkoutInlineAttempts).values({ tenantId, attemptId, generation: 0, updatedAt: now }).onConflictDoNothing();
    const [current] = await tx.select(stateColumns).from(checkoutInlineAttempts).where(attemptRow(tenantId, attemptId)).for('update');
    if (current === undefined) throw new Error('Inline checkout attempt claim found no row');
    await tx.update(checkoutInlineAttempts)
      .set({ generation: current.generation + 1, unrecordedSince: current.unrecordedSince ?? now, updatedAt: now })
      .where(attemptRow(tenantId, attemptId));
    return advancedFrom(current);
  }),
  retire: (tenantId, attemptId, expectedGeneration, now) => db.transaction(async (tx) => {
    const [current] = await tx.select(stateColumns).from(checkoutInlineAttempts).where(attemptRow(tenantId, attemptId)).for('update');
    if (current === undefined || (expectedGeneration !== null && current.generation !== expectedGeneration)) return null;
    await tx.update(checkoutInlineAttempts)
      .set({ generation: current.generation + 1, updatedAt: now })
      .where(attemptRow(tenantId, attemptId));
    return advancedFrom(current);
  }),
  settle: async (tenantId, attemptId, generation, unrecordedSince, now) => {
    const rows = await db.update(checkoutInlineAttempts)
      .set({ providerSessionId: null, providerSessionMode: null, unrecordedSince, updatedAt: now })
      .where(generationRow(tenantId, attemptId, generation))
      .returning({ attemptId: checkoutInlineAttempts.attemptId });
    return rows.length === 1;
  },
  record: async (tenantId, attemptId, generation, session, now) => {
    const rows = await db.update(checkoutInlineAttempts)
      .set({ providerSessionId: session.sessionId, providerSessionMode: session.mode, unrecordedSince: null, updatedAt: now })
      .where(generationRow(tenantId, attemptId, generation))
      .returning({ attemptId: checkoutInlineAttempts.attemptId });
    return rows.length === 1;
  },
});
