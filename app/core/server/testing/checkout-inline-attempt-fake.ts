import type { CheckoutInlineAttemptRepository, InlineAttemptState } from '../checkout-inline-attempt-ports.js';

export const createCheckoutInlineAttemptFake = () => {
  const rows = new Map<string, InlineAttemptState>();
  const keyOf = (tenantId: string, attemptId: string) => JSON.stringify([tenantId, attemptId]);
  const advance = (tenantId: string, attemptId: string, current: InlineAttemptState, unrecordedSince: string | null) => {
    rows.set(keyOf(tenantId, attemptId), { generation: current.generation + 1, session: current.session, unrecordedSince });
    return { ...current, generation: current.generation + 1 };
  };
  const update = (tenantId: string, attemptId: string, generation: number, next: Omit<InlineAttemptState, 'generation'>) => {
    if (rows.get(keyOf(tenantId, attemptId))?.generation !== generation) return false;
    rows.set(keyOf(tenantId, attemptId), { generation, ...next });
    return true;
  };
  const repository: CheckoutInlineAttemptRepository = {
    claim: async (tenantId, attemptId, now) => {
      const current = rows.get(keyOf(tenantId, attemptId)) ?? { generation: 0, session: null, unrecordedSince: null };
      return advance(tenantId, attemptId, current, current.unrecordedSince ?? now);
    },
    retire: async (tenantId, attemptId, expectedGeneration) => {
      const current = rows.get(keyOf(tenantId, attemptId));
      if (current === undefined || (expectedGeneration !== null && current.generation !== expectedGeneration)) return null;
      return advance(tenantId, attemptId, current, current.unrecordedSince);
    },
    settle: async (tenantId, attemptId, generation, unrecordedSince) => update(tenantId, attemptId, generation, { session: null, unrecordedSince }),
    record: async (tenantId, attemptId, generation, session) => update(tenantId, attemptId, generation, { session, unrecordedSince: null }),
  };
  return { repository, rowOf: (tenantId: string, attemptId: string) => rows.get(keyOf(tenantId, attemptId)) };
};
