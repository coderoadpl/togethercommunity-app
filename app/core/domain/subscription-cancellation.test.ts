import { describe, expect, it } from 'vitest';
import {
  cancellationAdmissionBlocked, cancellationConfirmedTiming, cancellationRequestId,
  cancellationSuperseded, cancellationTimingSchema, createSubscriptionCancellationSchema,
  subscriptionCancellationRequestSchema, subscriptionCancellationResultSchema,
  type SubscriptionCancellationRequest, type SubscriptionCancellationResult,
} from './subscription-cancellation.js';

const now = '1998-07-01T10:00:00.000Z';
const expected = {
  contractVersion: 1, tenantId: 't1', memberId: 'm1', kind: 'cancel', priorAttemptReference: null, subscriptionId: 's1', providerSubscriptionId: 'sub_example', timing: 'now', decisionRevision: { request: '0', result: '0' }, providerCancelAt: null, providerScheduleId: null,
  localUpdatedAt: now, localStatus: 'active', localCancelAtPeriodEnd: false,
  storedPeriodEnd: '1998-08-01T00:00:00.000Z', providerPeriodEnd: '1998-07-31T00:00:00.000Z',
  displayedPeriodEnd: '1998-07-31T00:00:00.000Z', providerStatus: 'active', providerCancelAtPeriodEnd: false,
  mode: 'live', source: { kind: 'workspace', reference: 't1', version: 'a'.repeat(64) },
  grant: { id: 'g1', startsAt: now, expiresAt: '1998-08-01T00:00:00.000Z', state: 'active' },
};
const request = (timing: 'now' | 'period_end' = 'now'): SubscriptionCancellationRequest => subscriptionCancellationRequestSchema.parse({
  subscriptionId: 's1', providerSubscriptionId: 'sub_example', mode: 'live', kind: 'cancel', timing, priorAttemptReference: null, attemptReference: '00000000-0000-4000-8000-000000000001',
  requestKey: 'key-1', actorUserId: 'staff-1', observedAt: now, expected, previousRequestId: null,
});
const result = (confirmedTiming: 'now' | 'period_end' | null): SubscriptionCancellationResult => subscriptionCancellationResultSchema.parse({
  requestEventId: 'r1', subscriptionId: 's1', outcome: confirmedTiming === null ? 'unconfirmed' : 'confirmed',
  confirmedTiming, observedAt: now, diagnostic: 'provider_observed', providerWriteAttempted: true,
});

describe('subscription cancellation decisions', () => {
  it('uses unambiguous workspace-bound event identity', () => {
    expect(cancellationRequestId('t1', 's1', 'key-1')).toBe('subscription-cancel-request:["t1","s1","key-1"]');
    expect(cancellationRequestId('t2', 's1', 'key-1')).not.toBe(cancellationRequestId('t1', 's1', 'key-1'));
  });
  it.each(['', 'x@y', 'a b', 'é', 'x'.repeat(201)])('rejects invalid key %s', (requestKey) => {
    expect(createSubscriptionCancellationSchema.safeParse({ kind: 'cancel', timing: 'now', requestKey, expected }).success).toBe(false);
  });
  it('trims keys and rejects unknown decision fields', () => {
    expect(createSubscriptionCancellationSchema.parse({ kind: 'cancel', timing: 'now', requestKey: ' key-1 ', expected }).requestKey).toBe('key-1');
    expect(createSubscriptionCancellationSchema.safeParse({ kind: 'cancel', timing: 'now', requestKey: 'key', expected, tenantId: 't2' }).success).toBe(false);
    expect(cancellationTimingSchema.safeParse('resume').success).toBe(false);
  });
  it('rejects personal data and arbitrary provider diagnostics in events', () => {
    expect(subscriptionCancellationRequestSchema.safeParse({ ...request(), email: 'buyer@example.test' }).success).toBe(false);
    expect(subscriptionCancellationResultSchema.safeParse({ ...result(null), diagnostic: 'raw provider text' }).success).toBe(false);
  });
  it('blocks just before two minutes but not at the boundary, for either timing', () => {
    for (const timing of ['now', 'period_end'] as const) {
      expect(cancellationAdmissionBlocked([{ id: 'r1', requestedAt: now, request: request(timing), result: null }], '1998-07-01T10:01:59.999Z')).toBe(true);
      expect(cancellationAdmissionBlocked([{ id: 'r1', requestedAt: now, request: request(timing), result: null }], '1998-07-01T10:02:00.000Z')).toBe(false);
      expect(cancellationAdmissionBlocked([{ id: 'r1', requestedAt: now, request: request(timing), result: result(null) }], now)).toBe(false);
    }
  });
  it.each(['canceled', 'incomplete_expired'])('only provider observation proves ended: %s', (status) => {
    expect(cancellationConfirmedTiming({ status, cancelAtPeriodEnd: false })).toBe('now');
  });
  it('does not infer ending from the local projection or a missing provider object', () => {
    expect(cancellationConfirmedTiming(null)).toBe(null);
    expect(cancellationConfirmedTiming({ status: 'active', cancelAtPeriodEnd: false })).toBe(null);
    expect(cancellationConfirmedTiming({ status: 'active', cancelAtPeriodEnd: true })).toBe('period_end');
  });
  it('requires later equal-or-stronger provider proof, never result arrival order', () => {
    const first = { id: 'r1', requestedAt: now, request: request('now'), result: result(null) };
    const later = { id: 'r2', requestedAt: now, request: request('period_end'), result: result('period_end') };
    expect(cancellationSuperseded(first, [first, later])).toBe(false);
    expect(cancellationSuperseded({ ...first, request: request('period_end') }, [first, { ...later, result: result('now') }])).toBe(true);
    expect(cancellationSuperseded(first, [first, { ...later, result: result(null) }])).toBe(false);
    expect(cancellationSuperseded(later, [{ ...first, result: result('now') }, later])).toBe(false);
  });
});
