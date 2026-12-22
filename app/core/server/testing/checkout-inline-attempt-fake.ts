import type { CheckoutInlineAttemptRepository, InlineCheckoutSession } from '../checkout-inline-attempt-ports.js';

export const createCheckoutInlineAttemptFake = () => {
  const rows = new Map<string, { generation: number; session: InlineCheckoutSession | null }>();
  const keyOf = (tenantId: string, attemptId: string) => JSON.stringify([tenantId, attemptId]);
  const repository: CheckoutInlineAttemptRepository = {
    claim: async (tenantId, attemptId) => {
      const current = rows.get(keyOf(tenantId, attemptId));
      const next = { generation: (current?.generation ?? 0) + 1, session: current?.session ?? null };
      rows.set(keyOf(tenantId, attemptId), next);
      return { ...next };
    },
    advance: async (tenantId, attemptId) => {
      const current = rows.get(keyOf(tenantId, attemptId));
      if (current === undefined) return null;
      const next = { generation: current.generation + 1, session: current.session };
      rows.set(keyOf(tenantId, attemptId), next);
      return { ...next };
    },
    attach: async (tenantId, attemptId, generation, session) => {
      const current = rows.get(keyOf(tenantId, attemptId));
      if (current?.generation !== generation) return false;
      rows.set(keyOf(tenantId, attemptId), { generation, session });
      return true;
    },
  };
  return { repository, rowOf: (tenantId: string, attemptId: string) => rows.get(keyOf(tenantId, attemptId)) };
};
