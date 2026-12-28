import { z } from 'zod';

export const cancellationTimingSchema = z.enum(['now', 'period_end']);
export type CancellationTiming = z.output<typeof cancellationTimingSchema>;
const instant = z.string().datetime();
const reference = z.string().min(1).max(2048);
export const cancellationSourceSchema = z.object({
  kind: z.enum(['workspace', 'organization']), reference,
  version: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();
export type CancellationSource = z.output<typeof cancellationSourceSchema>;
export const cancellationGrantSchema = z.object({
  id: reference.nullable(), startsAt: instant.nullable(), expiresAt: instant.nullable(),
  state: z.enum(['active', 'lifetime', 'expired', 'missing', 'upcoming']),
}).strict();
export const cancellationExpectedSchema = z.object({
  contractVersion: z.literal(1), tenantId: reference, subscriptionId: reference, providerSubscriptionId: reference,
  timing: cancellationTimingSchema, decisionVersion: z.string().regex(/^[a-f0-9]{64}$/u),
  providerCancelAt: instant.nullable(),
  localUpdatedAt: instant, localStatus: z.enum(['active', 'past_due', 'canceled']),
  localCancelAtPeriodEnd: z.boolean(), storedPeriodEnd: instant, providerPeriodEnd: instant,
  displayedPeriodEnd: instant, providerStatus: z.string().min(1).max(100),
  providerCancelAtPeriodEnd: z.boolean(), grant: cancellationGrantSchema,
  mode: z.enum(['live', 'test']), source: cancellationSourceSchema,
}).strict();
export type CancellationExpected = z.output<typeof cancellationExpectedSchema>;
export const cancellationRequestKeySchema = z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9._:-]+$/u);
export const createSubscriptionCancellationSchema = z.object({
  timing: cancellationTimingSchema, requestKey: cancellationRequestKeySchema, expected: cancellationExpectedSchema,
}).strict();
export type CreateSubscriptionCancellation = z.output<typeof createSubscriptionCancellationSchema>;
export const subscriptionCancellationRequestSchema = z.object({
  subscriptionId: reference, providerSubscriptionId: reference, mode: z.enum(['live', 'test']),
  timing: cancellationTimingSchema, requestKey: cancellationRequestKeySchema, actorUserId: reference,
  observedAt: instant, expected: cancellationExpectedSchema, previousRequestId: reference.nullable(),
}).strict();
export type SubscriptionCancellationRequest = z.output<typeof subscriptionCancellationRequestSchema>;
export const cancellationOutcomeSchema = z.enum([
  'confirmed', 'already_ended', 'already_scheduled', 'state_changed', 'refused', 'unconfirmed',
]);
export const cancellationDiagnosticSchema = z.enum([
  'provider_observed', 'provider_refused', 'paused_schedule_refused', 'provider_missing', 'provider_unavailable',
  'invalid_observation', 'configuration_changed', 'confirmation_changed', 'attempt_expired', 'superseded', 'period_changed', 'ambiguous_period',
]);
export const subscriptionCancellationResultSchema = z.object({
  requestEventId: reference, subscriptionId: reference, outcome: cancellationOutcomeSchema,
  confirmedTiming: cancellationTimingSchema.nullable(), observedAt: instant,
  diagnostic: cancellationDiagnosticSchema, providerWriteAttempted: z.boolean(),
  observedProviderPeriodEnd: instant.nullable().optional(), observedCancellationAt: instant.nullable().optional(),
}).strict().superRefine((value, ctx) => {
  const proven = ['confirmed', 'already_ended', 'already_scheduled'].includes(value.outcome);
  if (proven !== (value.confirmedTiming !== null) || (value.outcome === 'already_ended' && value.confirmedTiming !== 'now') ||
    (value.outcome === 'already_scheduled' && value.confirmedTiming !== 'period_end')) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['confirmedTiming'], message: 'Outcome requires matching provider proof' });
  }
});
export type SubscriptionCancellationResult = z.output<typeof subscriptionCancellationResultSchema>;
export const cancellationAttemptSchema = z.object({
  id: reference, requestedAt: instant, request: subscriptionCancellationRequestSchema,
  result: subscriptionCancellationResultSchema.nullable(),
  state: z.enum(['in_progress', 'unconfirmed', 'confirmed', 'already_ended', 'already_scheduled', 'state_changed', 'refused']),
  superseded: z.boolean(),
}).strict();
export type CancellationAttempt = z.output<typeof cancellationAttemptSchema>;
export type CancellationRecord = Pick<CancellationAttempt, 'id' | 'requestedAt' | 'request' | 'result'>;
export const cancellationPreviewSchema = z.object({
  subscriptionId: reference, providerSubscriptionId: reference, timing: cancellationTimingSchema,
  eligible: z.boolean(), blocker: z.enum(['incomplete', 'unsupported', 'custom_schedule', 'already_ended', 'already_scheduled']).nullable(),
  mismatch: z.boolean(), observedAt: instant, expected: cancellationExpectedSchema,
}).strict();
export type CancellationPreview = z.output<typeof cancellationPreviewSchema>;
export const cancellationAttemptPublicSchema = cancellationAttemptSchema.omit({ id: true, request: true, result: true }).extend({
  id: z.string().regex(/^sca-[a-f0-9]{64}$/u), previousReference: z.string().nullable(),
  request: subscriptionCancellationRequestSchema.pick({ timing: true, mode: true }),
  result: subscriptionCancellationResultSchema.innerType().omit({ requestEventId: true, subscriptionId: true }).nullable(),
}).strict();
export type CancellationAttemptPublic = z.output<typeof cancellationAttemptPublicSchema>;
export const cancellationHistorySchema = z.object({
  attempts: z.array(cancellationAttemptPublicSchema), nextCursor: z.string().nullable(),
  currentGrant: cancellationGrantSchema, effectiveAttempt: cancellationAttemptPublicSchema.nullable(),
}).strict();
export type CancellationHistory = z.output<typeof cancellationHistorySchema>;
export const cancellationResponseSchema = z.object({ attempt: cancellationAttemptPublicSchema, preview: cancellationPreviewSchema.nullable() }).strict();

export const CANCELLATION_ADMISSION_MS = 120_000;
export const CANCELLATION_PROVIDER_OPTIONS = { timeout: 10_000, maxNetworkRetries: 0 } as const;
export const CANCELLABLE_PROVIDER_STATUSES: readonly string[] = ['active', 'trialing', 'past_due', 'unpaid', 'paused'];
export const cancellationRequestId = (tenantId: string, subscriptionId: string, requestKey: string): string =>
  `subscription-cancel-request:${JSON.stringify([tenantId, subscriptionId, requestKey])}`;
export const cancellationConfirmedTiming = (state: { status: string; cancelAtPeriodEnd: boolean; cancelAt?: string | null | undefined; currentPeriodEnd?: string | undefined } | null): CancellationTiming | null => {
  if (state === null) return null;
  if (state.status === 'canceled' || state.status === 'incomplete_expired') return 'now';
  return CANCELLABLE_PROVIDER_STATUSES.includes(state.status) && state.cancelAtPeriodEnd &&
    (state.cancelAt == null || state.cancelAt === state.currentPeriodEnd) ? 'period_end' : null;
};
export const cancellationAdmissionBlocked = (attempts: readonly CancellationRecord[], now: string): boolean =>
  attempts.some((attempt) => attempt.result === null && Date.parse(now) - Date.parse(attempt.requestedAt) < CANCELLATION_ADMISSION_MS);
export const cancellationSuperseded = (attempt: CancellationRecord, ordered: readonly CancellationRecord[]): boolean => {
  const index = ordered.findIndex((entry) => entry.id === attempt.id);
  return index >= 0 && ordered.slice(index + 1).some(({ result }) => result?.confirmedTiming === 'now' ||
    (attempt.request.timing === 'period_end' && result?.confirmedTiming === 'period_end'));
};
export const cancellationAttemptView = (attempt: CancellationRecord, ordered: readonly CancellationRecord[], now: string): CancellationAttempt => ({
  ...attempt, state: attempt.result?.outcome ?? (Date.parse(now) - Date.parse(attempt.requestedAt) < CANCELLATION_ADMISSION_MS ? 'in_progress' : 'unconfirmed'),
  superseded: cancellationSuperseded(attempt, ordered),
});
export const cancellationDecisionMatches = (request: SubscriptionCancellationRequest, actorUserId: string, input: CreateSubscriptionCancellation): boolean =>
  request.actorUserId === actorUserId && request.timing === input.timing &&
  JSON.stringify(cancellationExpectedSchema.parse(request.expected)) === JSON.stringify(cancellationExpectedSchema.parse(input.expected));
export const cancellationStripeObjectSchema = z.object({
  id: z.string().min(1), status: z.string().min(1), livemode: z.boolean(),
  cancel_at_period_end: z.boolean(), cancel_at: z.number().int().positive().nullable().optional(), ended_at: z.number().int().positive().nullable().optional(), current_period_end: z.number().int().positive().optional(),
  items: z.object({ data: z.array(z.object({ current_period_end: z.number().int().positive() })) }).optional(),
  customer: z.union([z.string().min(1), z.object({ id: z.string().min(1) })]).nullable(),
  metadata: z.object({ tenantId: z.string().optional() }).optional(),
});
export const cancellationStripeFailureSchema = z.object({ statusCode: z.number().optional(), code: z.string().optional(), message: z.string().optional() });
export const cancellationProviderStateSchema = z.object({
  id: reference, status: z.string().min(1).max(100), cancelAtPeriodEnd: z.boolean(),
  currentPeriodEnd: instant, cancelAt: instant.nullable().optional(), endedAt: instant.nullable().optional(), mode: z.enum(['live', 'test']), customerId: reference.nullable(), metadataTenantId: reference.nullable(),
}).strict();
export type CancellationProviderState = z.output<typeof cancellationProviderStateSchema>;
export type CancellationProviderOutcome =
  | { kind: 'observed'; state: CancellationProviderState }
  | { kind: 'missing' | 'refused' | 'unknown'; diagnostic: 'provider_missing' | 'provider_refused' | 'provider_unavailable' | 'invalid_observation' | 'ambiguous_period' };
