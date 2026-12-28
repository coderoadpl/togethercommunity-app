import { cancellationExpectedSchema, cancellationPreviewSchema, cancellationRequestId, type CancellationAttempt, type CancellationAttemptPublic, type CancellationHistory, type CancellationExpected, type CancellationPreview } from './subscription-cancellation.js';

export const cancellationExamplePreview = (): CancellationPreview & { expected: CancellationExpected } => {
  const expected = cancellationExpectedSchema.parse({

    contractVersion: 1, tenantId: 'workspace-example', memberId: 'member-example', subscriptionId: 'subscription-example', providerSubscriptionId: 'sub_example', kind: 'cancel', timing: 'now', priorAttemptReference: null, decisionRevision: { request: '0', result: '0' }, providerCancelAt: null, providerScheduleId: null,
    localUpdatedAt: '1998-07-01T10:00:00.000Z', localStatus: 'active', localCancelAtPeriodEnd: false,
    storedPeriodEnd: '1998-08-01T00:00:00.000Z', providerPeriodEnd: '1998-07-31T00:00:00.000Z', displayedPeriodEnd: '1998-07-31T00:00:00.000Z',
    providerStatus: 'active', providerCancelAtPeriodEnd: false, mode: 'live',
    source: { kind: 'workspace', reference: 'workspace-example', version: 'a'.repeat(64) },
    grant: { id: 'grant-example', startsAt: '1998-01-01T00:00:00.000Z', expiresAt: '1998-08-01T00:00:00.000Z', state: 'active' },
  });
  const preview = cancellationPreviewSchema.parse({ subscriptionId: 'subscription-example', providerSubscriptionId: 'sub_example', kind: 'cancel', timing: 'now', eligible: true, blocker: null, mismatch: false, observedAt: '1998-07-01T10:00:00.000Z', observed: expected, expected });
  return { ...preview, expected, observed: expected };
};
export const cancellationExamplePublicAttempt = (): CancellationAttemptPublic => {
  const attempt = cancellationExampleAttempt();
  return { id: '00000000-0000-4000-8000-000000000001', previousReference: null, requestedAt: attempt.requestedAt,
    request: { kind: attempt.request.kind, timing: attempt.request.timing, mode: attempt.request.mode }, state: attempt.state, superseded: false,
    result: { outcome: 'unconfirmed', confirmedTiming: null, diagnostic: 'provider_unavailable', providerWriteAttempted: true, observedAt: attempt.requestedAt } };
};
export const cancellationExampleHistory = (attempts: CancellationAttemptPublic[] = []): CancellationHistory => ({
  attempts, nextCursor: null, currentGrant: cancellationExamplePreview().expected.grant, effectiveAttempt: null,
});
export const cancellationExampleAttempt = (): CancellationAttempt => {
  const preview = cancellationExamplePreview();
  return {
    id: cancellationRequestId('workspace-example', preview.subscriptionId, 'request-example'), requestedAt: preview.observedAt,
    state: 'unconfirmed', superseded: false,
    request: { kind: 'cancel', attemptReference: '00000000-0000-4000-8000-000000000001', priorAttemptReference: null, subscriptionId: preview.subscriptionId, providerSubscriptionId: preview.providerSubscriptionId, timing: preview.timing,
      mode: 'live', actorUserId: 'staff-example', requestKey: 'request-example', expected: preview.expected,
      observedAt: preview.observedAt, previousRequestId: null },
    result: { requestEventId: cancellationRequestId('workspace-example', preview.subscriptionId, 'request-example'), subscriptionId: preview.subscriptionId,
      outcome: 'unconfirmed', confirmedTiming: null, diagnostic: 'provider_unavailable', providerWriteAttempted: true, observedAt: preview.observedAt },
  };
};
