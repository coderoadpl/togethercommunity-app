import type { CheckoutInlineAttemptRepository, InlineAttemptSession, InlineAttemptState } from '../checkout-inline-attempt-ports.js';

export const createCheckoutInlineAttemptFake = () => {
  const rows = new Map<string, InlineAttemptState>();
  const keyOf = (tenantId: string, attemptId: string) => JSON.stringify([tenantId, attemptId]);
  const advance = (tenantId: string, attemptId: string, current: InlineAttemptState) => {
    const next = { generation: current.generation + 1, session: current.session };
    rows.set(keyOf(tenantId, attemptId), next);
    return next;
  };
  const update = (tenantId: string, attemptId: string, generation: number, session: (current: InlineAttemptSession | null) => InlineAttemptSession | null | undefined) => {
    const current = rows.get(keyOf(tenantId, attemptId));
    if (current?.generation !== generation) return false;
    const next = session(current.session);
    if (next === undefined) return false;
    rows.set(keyOf(tenantId, attemptId), { generation, session: next });
    return true;
  };
  const repository: CheckoutInlineAttemptRepository = {
    claim: async (tenantId, attemptId) => advance(tenantId, attemptId, rows.get(keyOf(tenantId, attemptId)) ?? { generation: 0, session: null }),
    retire: async (tenantId, attemptId, expectedGeneration) => {
      const current = rows.get(keyOf(tenantId, attemptId));
      return current?.generation === expectedGeneration ? advance(tenantId, attemptId, current) : null;
    },
    settle: async (tenantId, attemptId, generation, session) => update(tenantId, attemptId, generation, () => session),
    record: async (tenantId, attemptId, generation, sessionId) =>
      update(tenantId, attemptId, generation, (current) => current === null ? undefined : { ...current, sessionId }),
  };
  return { repository, rowOf: (tenantId: string, attemptId: string) => rows.get(keyOf(tenantId, attemptId)) };
};
