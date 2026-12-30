import { and, eq, isNotNull } from 'drizzle-orm';

import { stripeModeSchema } from '#core/domain/index.js';
import type { CheckoutInlineAttemptRepository, InlineAttemptSession, InlineAttemptState } from '#core/server/index.js';

import { checkoutInlineAttempts } from './checkout-inline-attempt-schema.js';
import type { Db } from './client.js';

const stateColumns = {
  generation: checkoutInlineAttempts.generation,
  sessionClaimedAt: checkoutInlineAttempts.sessionClaimedAt,
  providerSessionMode: checkoutInlineAttempts.providerSessionMode,
  providerKeyVersion: checkoutInlineAttempts.providerKeyVersion,
  providerSessionId: checkoutInlineAttempts.providerSessionId,
};

interface StateRow {
  generation: number;
  sessionClaimedAt: string | null;
  providerSessionMode: string | null;
  providerKeyVersion: string | null;
  providerSessionId: string | null;
}

const sessionOf = (row: StateRow): InlineAttemptSession | null =>
  row.sessionClaimedAt === null || row.providerKeyVersion === null ? null : {
    claimedAt: row.sessionClaimedAt,
    mode: stripeModeSchema.parse(row.providerSessionMode),
    keyVersion: row.providerKeyVersion,
    sessionId: row.providerSessionId,
  };

const sessionColumns = (session: InlineAttemptSession | null) => ({
  sessionClaimedAt: session?.claimedAt ?? null,
  providerSessionMode: session?.mode ?? null,
  providerKeyVersion: session?.keyVersion ?? null,
  providerSessionId: session?.sessionId ?? null,
});

const advancedFrom = (row: StateRow): InlineAttemptState => ({ generation: row.generation + 1, session: sessionOf(row) });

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
      .set({ generation: current.generation + 1, updatedAt: now })
      .where(attemptRow(tenantId, attemptId));
    return advancedFrom(current);
  }, { isolationLevel: 'read committed' }),
  retire: (tenantId, attemptId, expectedGeneration, now) => db.transaction(async (tx) => {
    const [current] = await tx.select(stateColumns).from(checkoutInlineAttempts).where(attemptRow(tenantId, attemptId)).for('update');
    if (current?.generation !== expectedGeneration) return null;
    await tx.update(checkoutInlineAttempts)
      .set({ generation: current.generation + 1, updatedAt: now })
      .where(attemptRow(tenantId, attemptId));
    return advancedFrom(current);
  }, { isolationLevel: 'read committed' }),
  settle: async (tenantId, attemptId, generation, session, now) => {
    const rows = await db.update(checkoutInlineAttempts)
      .set({ ...sessionColumns(session), updatedAt: now })
      .where(generationRow(tenantId, attemptId, generation))
      .returning({ attemptId: checkoutInlineAttempts.attemptId });
    return rows.length === 1;
  },
  record: async (tenantId, attemptId, generation, sessionId, now) => {
    const rows = await db.update(checkoutInlineAttempts)
      .set({ providerSessionId: sessionId, updatedAt: now })
      .where(and(generationRow(tenantId, attemptId, generation), isNotNull(checkoutInlineAttempts.sessionClaimedAt)))
      .returning({ attemptId: checkoutInlineAttempts.attemptId });
    return rows.length === 1;
  },
});
