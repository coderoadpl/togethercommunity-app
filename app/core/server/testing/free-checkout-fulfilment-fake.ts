import type { FreeCheckoutFulfilment } from '#core/domain/index.js';

import type { FreeCheckoutFulfilmentRepository } from '../ports.js';

export const createFreeCheckoutFulfilmentFake = () => {
  const intents: FreeCheckoutFulfilment[] = [];
  const leaseUntil = (now: string, leaseMs: number) => new Date(Date.parse(now) + leaseMs).toISOString();
  const isDue = (intent: FreeCheckoutFulfilment, now: string) =>
    intent.status === 'pending' && intent.nextAttemptAt !== null && intent.nextAttemptAt <= now;
  const repository: FreeCheckoutFulfilmentRepository = {
    open: async (tenantId, { event, now, leaseMs }) => {
      if (intents.some((intent) => intent.tenantId === tenantId && intent.eventId === event.id)) return null;
      const intent: FreeCheckoutFulfilment = {
        tenantId,
        eventId: event.id,
        checkoutSnapshotId: event.checkoutSession.metadata.checkoutSnapshotId,
        event: structuredClone(event),
        status: 'pending',
        attempts: 1,
        nextAttemptAt: leaseUntil(now, leaseMs),
        lockedAt: now,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      intents.push(intent);
      return { intent: structuredClone(intent), lease: { lockedAt: now } };
    },
    claimDue: async ({ now, leaseMs }) => {
      const due = intents
        .filter((intent) => isDue(intent, now))
        .toSorted((left, right) => (left.nextAttemptAt ?? '').localeCompare(right.nextAttemptAt ?? '') || left.eventId.localeCompare(right.eventId))[0];
      if (due === undefined) return null;
      Object.assign(due, { attempts: due.attempts + 1, lockedAt: now, nextAttemptAt: leaseUntil(now, leaseMs), updatedAt: now });
      return { intent: structuredClone(due), lease: { lockedAt: now } };
    },
    countDue: async ({ now }) => intents.filter((intent) => isDue(intent, now)).length,
    lockStatus: async (tenantId, eventId) =>
      intents.find((intent) => intent.tenantId === tenantId && intent.eventId === eventId)?.status ?? null,
    settle: async (tenantId, eventId, lease, { now, ...update }) => {
      const intent = intents.find((candidate) => candidate.tenantId === tenantId && candidate.eventId === eventId
        && candidate.status === 'pending' && candidate.lockedAt === lease.lockedAt);
      if (intent === undefined) return false;
      Object.assign(intent, { ...update, lockedAt: null, updatedAt: now });
      if (update.status !== 'pending') {
        intent.event.checkoutSession.email = null;
        intent.event.checkoutSession.metadata.memberEmail = null;
      }
      return true;
    },
  };
  return { repository, intents };
};
