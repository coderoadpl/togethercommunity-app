import {
  appError, cancellationAdmissionBlocked, cancellationAttemptView, cancellationConfirmedTiming,
  cancellationDecisionMatches, cancellationExpectedSchema, cancellationRequestId, cancellationSelectionSchema, cancellationSuperseded,
  CANCELLABLE_PROVIDER_STATUSES, CANCELLATION_ADMISSION_MS, createSubscriptionCancellationSchema, subscriptionCancellationResultSchema, err, forbidden, notFound, ok, validation,
  type AppError, type CancellationAttemptPublic, type CancellationHistory, type CancellationExpected, type CancellationPreview,
  type CancellationProviderOutcome, type CancellationProviderState, type CancellationRecord, type CancellationSelection,
  type CancellationSource, type CancellationTiming, type Result, type SubscriptionCancellationResult,
} from '#core/domain/index.js';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { Clock, ContentHash, IdGenerator, PaymentProvider, StripeWebhookOwnershipReader } from '../ports.js';
import type {
  SubscriptionCancellationCredentials, SubscriptionCancellationRepository, SubscriptionCancellationState,
} from '../subscription-cancellation-ports.js';
import { paidPeriodEnd } from './subscription-lifecycle.js';

export interface SubscriptionCancellationDeps {
  repository: SubscriptionCancellationRepository;
  credentials: SubscriptionCancellationCredentials;
  payment: Pick<PaymentProvider, 'cancelSubscription' | 'readSubscriptionForCancellation'>;
  ownership: StripeWebhookOwnershipReader;
  clock: Clock;
  hash: ContentHash;
  ids: IdGenerator;
  rateLimit?(input: { kind: 'preview' | 'write'; tenantId: string; actorUserId: string }): Promise<Result<void, AppError>>;
}
const writePermission = (ctx: Ctx): Result<string, AppError> => {
  if (ctx.machineActor !== undefined || ctx.impersonation !== undefined) return err(forbidden('Subscription cancellation requires a staff session'));
  return authorizeTenant(ctx, 'order:refund');
};
const currentPermission = (ctx: Ctx, state: SubscriptionCancellationState): Result<string, AppError> => {
  if (state.actor.role === null || !state.actor.emailVerified) return err(forbidden('Subscription cancellation requires verified staff'));
  return writePermission({ ...ctx, identity: { ...ctx.identity, staffRole: state.actor.role, emailVerified: state.actor.emailVerified } });
};
const limited = async (ctx: Ctx, tenantId: string, kind: 'preview' | 'write', deps: SubscriptionCancellationDeps): Promise<Result<void, AppError>> => {
  if (ctx.machineActor !== undefined || ctx.impersonation !== undefined) return err(forbidden('Subscription cancellation requires a staff session'));
  return await deps.rateLimit?.({ kind, tenantId, actorUserId: ctx.identity.userId }) ?? ok(undefined);
};
const publicAttempt = (record: CancellationRecord, state: SubscriptionCancellationState): CancellationAttemptPublic => {
  const view = cancellationAttemptView(record, state.attempts, state.databaseNow);
  const result = record.result;
  return {
    id: record.request.attemptReference, requestedAt: record.requestedAt,
    previousReference: record.request.priorAttemptReference,
    request: { kind: record.request.kind, timing: record.request.timing, mode: record.request.mode }, state: view.state, superseded: view.superseded,
    result: result === null ? null : { outcome: result.outcome, confirmedTiming: result.confirmedTiming, observedAt: result.observedAt,
      diagnostic: result.diagnostic, providerWriteAttempted: result.providerWriteAttempted,
      observedProviderPeriodEnd: result.observedProviderPeriodEnd ?? null, observedCancellationAt: result.observedCancellationAt ?? null,
      observedProviderStatus: result.observedProviderStatus ?? null, requestedDecisionMatched: result.requestedDecisionMatched ?? false, possibleRenewal: result.possibleRenewal ?? false,
      requestedProviderPeriodEnd: record.request.expected.providerPeriodEnd },
  };
};
const localExpected = (state: SubscriptionCancellationState, now: string) => {
  const { subscription: s, grant } = state;
  return {
    contractVersion: 1 as const, tenantId: s.tenantId, memberId: s.memberId, subscriptionId: s.id, providerSubscriptionId: s.providerSubscriptionId,
    localUpdatedAt: s.updatedAt, localStatus: s.status, localCancelAtPeriodEnd: s.cancelAtPeriodEnd,
    storedPeriodEnd: s.currentPeriodEnd, mode: s.mode,
    grant: grant === null ? { id: null, startsAt: null, expiresAt: null, state: 'missing' as const } : {
      id: grant.id, startsAt: grant.startsAt, expiresAt: grant.expiresAt,
      state: grant.expiresAt === null ? 'lifetime' as const : Date.parse(grant.expiresAt) <= Date.parse(now) ? 'expired' as const
        : Date.parse(grant.startsAt) > Date.parse(now) ? 'upcoming' as const : 'active' as const,
    },
  };
};
const localMatches = (state: SubscriptionCancellationState, expected: CancellationExpected, now: string): boolean =>
  Object.entries(localExpected(state, now)).every(([key, value]) => JSON.stringify(value) === JSON.stringify(Reflect.get(expected, key)));
const targetMatches = (state: SubscriptionCancellationState, expected: CancellationExpected): boolean => {
  const s = state.subscription;
  return s.provider === 'stripe' && s.tenantId === expected.tenantId && s.memberId === expected.memberId &&
    s.id === expected.subscriptionId && s.providerSubscriptionId === expected.providerSubscriptionId && s.mode === expected.mode;
};
const sameSource = (left: CancellationSource | null, right: CancellationSource): boolean =>
  left !== null && left.kind === right.kind && left.reference === right.reference && left.version === right.version;
const revisionMatches = (state: SubscriptionCancellationState, expected: CancellationExpected): boolean =>
  state.decisionRevision.request === expected.decisionRevision.request && state.decisionRevision.result === expected.decisionRevision.result;
const supportedSchedule = (p: Pick<CancellationProviderState, 'scheduleId' | 'cancelAt' | 'cancelAtPeriodEnd' | 'currentPeriodEnd'>): boolean => p.scheduleId === null &&
  (p.cancelAt === null || p.cancelAtPeriodEnd && p.cancelAt === p.currentPeriodEnd);
const usableProvider = async (tenantId: string, state: SubscriptionCancellationState, outcome: CancellationProviderOutcome, deps: SubscriptionCancellationDeps): Promise<CancellationProviderState | null> => {
  if (outcome.kind !== 'observed') return null;
  const p = outcome.state;
  if (p.id !== state.subscription.providerSubscriptionId || p.mode !== state.subscription.mode ||
    (p.metadataTenantId !== null && p.metadataTenantId !== tenantId)) return null;
  if (await deps.ownership.hasForeignOwner(tenantId, { subscription: p.id, ...(p.customerId === null ? {} : { customer: p.customerId }) })) return null;
  return p;
};
const priorValid = (state: SubscriptionCancellationState, reference: string | undefined | null): boolean =>
  reference == null || state.attempts.some((entry) => entry.request.attemptReference === reference);
const buildPreview = (state: SubscriptionCancellationState, provider: CancellationProviderState, source: CancellationSource, selection: CancellationSelection, now: string): CancellationPreview => {
  const proof = cancellationConfirmedTiming(provider);
  const timing = selection.kind === 'cancel' ? selection.timing : null;
  const blocker = proof === 'now' ? 'already_ended' : !supportedSchedule(provider) ? 'custom_schedule'
    : selection.kind === 'observe' ? proof === 'period_end' ? 'already_scheduled' : 'observation_unavailable'
      : provider.status === 'incomplete' ? 'incomplete' : !CANCELLABLE_PROVIDER_STATUSES.includes(provider.status) ? 'unsupported'
        : timing === 'period_end' && proof === 'period_end' ? 'already_scheduled' : null;
  const observed = cancellationExpectedSchema.parse({ ...localExpected(state, now), kind: selection.kind, timing,
    priorAttemptReference: selection.priorAttemptReference ?? null, decisionRevision: state.decisionRevision,
    providerCancelAt: provider.cancelAt, providerScheduleId: provider.scheduleId, providerStatus: provider.status,
    providerCancelAtPeriodEnd: provider.cancelAtPeriodEnd, providerPeriodEnd: provider.currentPeriodEnd,
    displayedPeriodEnd: paidPeriodEnd(state.subscription, provider.currentPeriodEnd), source });
  const eligible = selection.kind === 'observe' ? proof !== null && (proof === 'now' || supportedSchedule(provider))
    : proof !== 'now' && (blocker === null || blocker === 'already_scheduled');
  return { subscriptionId: state.subscription.id, providerSubscriptionId: provider.id, kind: selection.kind, timing, observedAt: now,
    eligible, blocker, mismatch: state.subscription.status === 'canceled' && CANCELLABLE_PROVIDER_STATUSES.includes(provider.status),
    observed, expected: eligible ? observed : null };
};
const providerDecisionMatches = (p: CancellationProviderState, e: CancellationExpected): boolean =>
  p.status === e.providerStatus && p.cancelAtPeriodEnd === e.providerCancelAtPeriodEnd && p.currentPeriodEnd === e.providerPeriodEnd &&
  p.cancelAt === e.providerCancelAt && p.scheduleId === e.providerScheduleId;
const conflict = () => err(appError('conflict', 'The subscription state changed; check the current state and confirm again'));

export const previewSubscriptionCancellation = async (
  ctx: Ctx, subscriptionId: string, input: unknown, deps: SubscriptionCancellationDeps,
): Promise<Result<CancellationPreview, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:refund');
  if (!tenant.ok) return tenant;
  const limit = await limited(ctx, tenant.value, 'preview', deps);
  if (!limit.ok) return limit;
  const parsed = cancellationSelectionSchema.safeParse(typeof input === 'string' ? { kind: 'cancel', timing: input } : input);
  if (!parsed.success) return err(validation('Choose a cancellation timing or an observation with a prior attempt'));
  const state = await deps.repository.read(tenant.value, subscriptionId, ctx.identity.userId);
  if (state === null) return err(notFound('Subscription was not found'));
  const permission = currentPermission(ctx, state);
  if (!permission.ok) return permission;
  if (!priorValid(state, parsed.data.priorAttemptReference)) return err(notFound('Cancellation attempt was not found'));
  const read = deps.payment.readSubscriptionForCancellation;
  if (read === undefined || state.subscription.provider !== 'stripe' || state.subscription.providerSubscriptionId === null) return err(validation('This subscription has no supported payment provider'));
  const credential = await deps.credentials.resolve(tenant.value, state.subscription.mode);
  if (!credential.ok) return credential;
  if (!sameSource(state.source, credential.value.source)) return conflict();
  const snapshot = structuredClone(state);
  const outcome = await read({ tenantId: tenant.value, mode: state.subscription.mode, providerSubscriptionId: state.subscription.providerSubscriptionId }, credential.value);
  const provider = await usableProvider(tenant.value, state, outcome, deps);
  if (provider === null) return err(appError('integration_unavailable', 'The current subscription state could not be confirmed', outcome.kind !== 'observed' ? { diagnostic: outcome.diagnostic } : undefined));
  const current = await deps.repository.read(tenant.value, subscriptionId, ctx.identity.userId);
  const preview = buildPreview(snapshot, provider, credential.value.source, parsed.data, snapshot.databaseNow);
  if (current === null || !currentPermission(ctx, current).ok || !localMatches(current, preview.observed, current.databaseNow) ||
    !revisionMatches(current, preview.observed) || !sameSource(current.source, preview.observed.source)) return conflict();
  return ok(preview);
};

export const listSubscriptionCancellations = async (
  ctx: Ctx, subscriptionId: string, input: { before?: string | undefined; limit?: number | undefined }, deps: Pick<SubscriptionCancellationDeps, 'repository' | 'clock' | 'hash'>,
): Promise<Result<CancellationHistory, AppError>> => {
  const tenant = authorizeTenant(ctx, 'member:commerce:read');
  if (!tenant.ok) return tenant;
  const state = await deps.repository.read(tenant.value, subscriptionId, ctx.identity.userId);
  if (state === null) return err(notFound('Subscription was not found'));
  if (ctx.machineActor !== undefined || ctx.impersonation !== undefined) return err(forbidden('Cancellation history requires a staff session'));
  const all = [...state.attempts].reverse();
  const cursor = input.before === undefined ? -1 : all.findIndex((entry) => entry.request.attemptReference === input.before);
  if (input.before !== undefined && cursor < 0) return err(validation('Invalid cancellation history cursor'));
  const selected = all.slice(cursor + 1, cursor + 1 + Math.max(1, Math.min(100, input.limit ?? 20)));
  const effective = all.find((entry) => entry.result?.confirmedTiming === 'now') ?? all.find((entry) => entry.result?.confirmedTiming === 'period_end');
  return ok({ attempts: selected.map((entry) => publicAttempt(entry, state)),
    nextCursor: all.length > cursor + 1 + selected.length ? selected.at(-1)?.request.attemptReference ?? null : null,
    currentGrant: localExpected(state, state.databaseNow).grant,
    effectiveAttempt: effective === undefined ? null : publicAttempt(effective, state) });
};
type CancellationResponse = { attempt: CancellationAttemptPublic; preview: null };
const response = (record: CancellationRecord, state: SubscriptionCancellationState): CancellationResponse =>
  ({ attempt: publicAttempt(record, state), preview: null });

const performCancellation = async (ctx: Ctx, tenantId: string, record: CancellationRecord, deps: SubscriptionCancellationDeps): Promise<SubscriptionCancellationResult> => {
  const request = record.request;
  let providerWriteAttempted = false;
  let observedAt = record.requestedAt;
  let observed: CancellationProviderState | null = null;
  const result = (outcome: SubscriptionCancellationResult['outcome'], diagnostic: SubscriptionCancellationResult['diagnostic'], confirmedTiming: CancellationTiming | null = null): SubscriptionCancellationResult => ({
    requestEventId: record.id, subscriptionId: request.subscriptionId, outcome, diagnostic, confirmedTiming, providerWriteAttempted, observedAt,
    observedProviderPeriodEnd: observed?.currentPeriodEnd ?? null, observedCancellationAt: observed?.endedAt ?? observed?.cancelAt ?? (observed?.cancelAtPeriodEnd ? observed.currentPeriodEnd : null),
    observedProviderStatus: observed?.status ?? null, requestedDecisionMatched: outcome === 'confirmed' || outcome === 'already_scheduled' && request.kind === 'cancel' && request.timing === 'period_end',
    possibleRenewal: observed !== null && Date.parse(observed.currentPeriodEnd) > Date.parse(request.expected.providerPeriodEnd),
  });
  const state = await deps.repository.read(tenantId, request.subscriptionId, request.actorUserId);
  observedAt = state?.databaseNow ?? observedAt;
  if (state === null || !currentPermission(ctx, state).ok || !targetMatches(state, request.expected)) return result('state_changed', 'confirmation_changed');
  if (cancellationSuperseded(record, state.attempts)) return result('state_changed', 'superseded');
  const credential = await deps.credentials.resolve(tenantId, request.mode);
  if (!credential.ok || !sameSource(credential.value.source, request.expected.source) || !sameSource(state.source, request.expected.source)) return result('state_changed', 'configuration_changed');
  const read = deps.payment.readSubscriptionForCancellation;
  if (read === undefined) return result('unconfirmed', 'provider_unavailable');
  const input = { tenantId, mode: request.mode, providerSubscriptionId: request.providerSubscriptionId };
  const outcome = await read(input, credential.value);
  observed = await usableProvider(tenantId, state, outcome, deps);
  if (observed === null) return result('unconfirmed', outcome.kind === 'observed' ? 'invalid_observation' : outcome.diagnostic);
  const current = await deps.repository.read(tenantId, request.subscriptionId, request.actorUserId);
  observedAt = current?.databaseNow ?? observedAt;
  if (current === null || !currentPermission(ctx, current).ok || !targetMatches(current, request.expected)) return result('state_changed', 'confirmation_changed');
  if (!sameSource(current.source, request.expected.source)) return result('state_changed', 'configuration_changed');
  if (cancellationSuperseded(record, current.attempts)) return result('state_changed', 'superseded');
  const proof = cancellationConfirmedTiming(observed);
  if (proof === 'now') return result('already_ended', 'provider_observed', 'now');
  if (!localMatches(current, request.expected, current.databaseNow) || !providerDecisionMatches(observed, request.expected) || !supportedSchedule(observed)) return result('state_changed', 'confirmation_changed');
  if (proof === 'period_end' && (request.kind === 'observe' || request.timing === 'period_end')) return result('already_scheduled', 'provider_observed', 'period_end');
  if (request.kind === 'observe' || request.timing === null || !CANCELLABLE_PROVIDER_STATUSES.includes(observed.status)) return result('state_changed', 'confirmation_changed');
  const finalCredential = await deps.credentials.resolve(tenantId, request.mode);
  if (!finalCredential.ok || !sameSource(finalCredential.value.source, request.expected.source)) return result('state_changed', 'configuration_changed');
  const finalState = await deps.repository.read(tenantId, request.subscriptionId, request.actorUserId);
  observedAt = finalState?.databaseNow ?? observedAt;
  if (finalState === null || !currentPermission(ctx, finalState).ok || !localMatches(finalState, request.expected, finalState.databaseNow) ||
    !sameSource(finalState.source, request.expected.source) || cancellationSuperseded(record, finalState.attempts)) return result('state_changed', 'confirmation_changed');
  if (Date.parse(finalState.databaseNow) - Date.parse(record.requestedAt) >= CANCELLATION_ADMISSION_MS) return result('unconfirmed', 'attempt_expired');
  providerWriteAttempted = true;
  const written = await deps.payment.cancelSubscription({ ...input, timing: request.timing, idempotencyKey: `subscription-cancel-${deps.hash.sha256(record.id)}` }, credential.value);
  const mutation = written.ok ? written.value.outcome ?? { kind: 'unknown' as const, diagnostic: 'invalid_observation' as const } : { kind: 'unknown' as const, diagnostic: 'provider_unavailable' as const };
  observed = await usableProvider(tenantId, state, mutation, deps);
  if (observed !== null) {
    const afterProof = cancellationConfirmedTiming(observed);
    if (request.timing === 'now' && afterProof === 'now') return result('confirmed', observed.currentPeriodEnd === request.expected.providerPeriodEnd ? 'provider_observed' : 'period_changed', 'now');
    if (afterProof === 'now') return result('already_ended', 'provider_observed', 'now');
    if (observed.currentPeriodEnd !== request.expected.providerPeriodEnd || observed.cancelAt !== null && observed.cancelAt !== request.expected.providerPeriodEnd) return result('provider_state_mismatch', 'period_changed');
    if (afterProof === 'period_end' && request.timing === 'period_end') return result('confirmed', 'provider_observed', 'period_end');
  }
  if (mutation.kind === 'refused') return result('refused', request.timing === 'period_end' && request.expected.providerStatus === 'paused' ? 'paused_schedule_refused' : 'provider_refused');
  return result('unconfirmed', mutation.kind === 'observed' ? 'invalid_observation' : mutation.diagnostic);
};

export const createSubscriptionCancellation = async (
  ctx: Ctx, subscriptionId: string, input: unknown, deps: SubscriptionCancellationDeps,
): Promise<Result<CancellationResponse, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:refund');
  if (!tenant.ok) return tenant;
  const limit = await limited(ctx, tenant.value, 'write', deps);
  if (!limit.ok) return limit;
  const parsed = createSubscriptionCancellationSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid subscription cancellation request'));
  const decision = parsed.data;
  const state = await deps.repository.read(tenant.value, subscriptionId, ctx.identity.userId);
  if (state === null) return err(notFound('Subscription was not found'));
  const permission = currentPermission(ctx, state);
  if (!permission.ok) return permission;
  const id = cancellationRequestId(tenant.value, subscriptionId, decision.requestKey);
  const existing = state.attempts.find((entry) => entry.id === id);
  if (existing !== undefined) return cancellationDecisionMatches(existing.request, ctx.identity.userId, decision) ? ok(response(existing, state)) : conflict();
  const prepared = await deps.repository.change(tenant.value, subscriptionId, ctx.identity.userId, (locked, now) => {
    const permission = currentPermission(ctx, locked);
    if (!permission.ok) return permission;
    const duplicate = locked.attempts.find((entry) => entry.id === id);
    if (duplicate !== undefined) return cancellationDecisionMatches(duplicate.request, ctx.identity.userId, decision)
      ? ok({ value: { record: duplicate, created: false, state: locked } }) : conflict();
    if (cancellationAdmissionBlocked(locked.attempts, now)) return err(appError('conflict', 'Another attempt is in progress', { reason: 'attempt_in_progress' }));
    if (!priorValid(locked, decision.priorAttemptReference)) return err(notFound('Cancellation attempt was not found'));
    const timing = decision.kind === 'cancel' ? decision.timing : null;
    const expected = decision.expected;
    if (expected.kind !== decision.kind || expected.timing !== timing || expected.priorAttemptReference !== (decision.priorAttemptReference ?? null) ||
      !targetMatches(locked, expected) || !localMatches(locked, expected, now) || !revisionMatches(locked, expected) || !sameSource(locked.source, expected.source)) return conflict();
    const expectedProof = cancellationConfirmedTiming({ status: expected.providerStatus, cancelAtPeriodEnd: expected.providerCancelAtPeriodEnd,
      cancelAt: expected.providerCancelAt, scheduleId: expected.providerScheduleId, currentPeriodEnd: expected.providerPeriodEnd });
    if (expected.displayedPeriodEnd !== paidPeriodEnd(locked.subscription, expected.providerPeriodEnd)) return conflict();
    const expectedScheduleSupported = supportedSchedule({ scheduleId: expected.providerScheduleId, cancelAt: expected.providerCancelAt,
      cancelAtPeriodEnd: expected.providerCancelAtPeriodEnd, currentPeriodEnd: expected.providerPeriodEnd });
    if (decision.kind === 'observe' ? expectedProof === null || expectedProof !== 'now' && !expectedScheduleSupported
      : expectedProof === 'now' || !expectedScheduleSupported || !CANCELLABLE_PROVIDER_STATUSES.includes(expected.providerStatus)) return conflict();
    const record: CancellationRecord = { id, requestedAt: now, result: null, request: {
      kind: decision.kind, timing, priorAttemptReference: decision.priorAttemptReference ?? null, requestKey: decision.requestKey, expected,
      attemptReference: deps.ids.nextId(), subscriptionId, providerSubscriptionId: expected.providerSubscriptionId, actorUserId: ctx.identity.userId,
      observedAt: now, mode: locked.subscription.mode, previousRequestId: locked.attempts.find((entry) => entry.request.attemptReference === decision.priorAttemptReference)?.id ?? null,
    } };
    return ok({ value: { record, created: true, state: locked }, event: { id, tenantId: tenant.value, memberId: locked.subscription.memberId,
      type: 'subscription-cancellation-requested', payload: record.request, occurredAt: now } });
  });
  if (!prepared.ok) return prepared;
  if (!prepared.value.created) return ok(response(prepared.value.record, prepared.value.state));
  const performed = await performCancellation(ctx, tenant.value, prepared.value.record, deps);
  return deps.repository.change(tenant.value, subscriptionId, ctx.identity.userId, (locked, now) => {
    const settled = { ...performed, observedAt: now };
    const record = locked.attempts.find((entry) => entry.id === id);
    if (record === undefined) return err(notFound('Cancellation request was not found'));
    if (record.result !== null) return JSON.stringify(subscriptionCancellationResultSchema.parse(record.result)) === JSON.stringify(subscriptionCancellationResultSchema.parse(performed)) ? ok({ value: response(record, locked) }) : conflict();
    return ok({ value: response({ ...record, result: settled }, locked), event: {
      id: `${id}:result`, tenantId: tenant.value, memberId: locked.subscription.memberId,
      type: 'subscription-cancellation-result', payload: settled, occurredAt: now,
    } });
  });
};
