import {
  appError, cancellationAdmissionBlocked, cancellationAttemptView, cancellationConfirmedTiming,
  cancellationDecisionMatches, cancellationExpectedSchema, cancellationRequestId, cancellationSuperseded,
  cancellationTimingSchema, CANCELLABLE_PROVIDER_STATUSES, CANCELLATION_ADMISSION_MS,
  createSubscriptionCancellationSchema, err, forbidden, notFound, ok, validation,
  subscriptionCancellationResultSchema, type AppError, type CancellationAttemptPublic, type CancellationHistory, type CancellationExpected, type CancellationPreview,
  type CancellationProviderOutcome, type CancellationProviderState, type CancellationRecord,
  type CancellationSource, type CancellationTiming, type Result, type SubscriptionCancellationResult,
} from '#core/domain/index.js';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { Clock, ContentHash, PaymentProvider, StripeWebhookOwnershipReader } from '../ports.js';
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
  rateLimit?(input: { kind: 'preview' | 'write'; tenantId: string; actorUserId: string }): Promise<Result<void, AppError>>;
}
const writePermission = (ctx: Ctx): Result<string, AppError> => {
  if (ctx.machineActor !== undefined || ctx.impersonation !== undefined) return err(forbidden('Subscription cancellation requires a staff session'));
  return authorizeTenant(ctx, 'order:refund');
};
const currentPermission = (ctx: Ctx, state: SubscriptionCancellationState): Result<string, AppError> => writePermission({
  identity: { ...ctx.identity, staffRole: state.actor.role, emailVerified: state.actor.emailVerified },
});
const limited = async (ctx: Ctx, tenantId: string, kind: 'preview' | 'write', deps: SubscriptionCancellationDeps): Promise<Result<void, AppError>> => {
  if (ctx.machineActor !== undefined || ctx.impersonation !== undefined) return err(forbidden('Subscription cancellation requires a staff session'));
  return await deps.rateLimit?.({ kind, tenantId, actorUserId: ctx.identity.userId }) ?? ok(undefined);
};
const decisionVersion = (state: SubscriptionCancellationState, hash: ContentHash): string => hash.sha256(JSON.stringify(state.attempts.map((attempt) =>
  [attempt.id, attempt.result === null ? null : subscriptionCancellationResultSchema.parse(attempt.result)])));
const publicReference = (id: string, hash: ContentHash): string => `sca-${hash.sha256(id)}`;
const publicAttempt = (record: CancellationRecord, state: SubscriptionCancellationState, deps: Pick<SubscriptionCancellationDeps, 'hash' | 'clock'>): CancellationAttemptPublic => {
  const view = cancellationAttemptView(record, state.attempts, deps.clock.nowIso());
  const result = record.result;
  return {
    id: publicReference(record.id, deps.hash), requestedAt: record.requestedAt,
    previousReference: record.request.previousRequestId === null ? null : publicReference(record.request.previousRequestId, deps.hash),
    request: { timing: record.request.timing, mode: record.request.mode }, state: view.state, superseded: view.superseded,
    result: result === null ? null : { outcome: result.outcome, confirmedTiming: result.confirmedTiming, observedAt: result.observedAt,
      diagnostic: result.diagnostic, providerWriteAttempted: result.providerWriteAttempted,
      observedProviderPeriodEnd: result.observedProviderPeriodEnd ?? null, observedCancellationAt: result.observedCancellationAt ?? null },
  };
};
const localExpected = (state: SubscriptionCancellationState, now: string) => {
  const { subscription: s, grant } = state;
  return {
    contractVersion: 1 as const, tenantId: s.tenantId, subscriptionId: s.id, providerSubscriptionId: s.providerSubscriptionId,
    localUpdatedAt: s.updatedAt, localStatus: s.status, localCancelAtPeriodEnd: s.cancelAtPeriodEnd,
    storedPeriodEnd: s.currentPeriodEnd, mode: s.mode,
    grant: grant === null ? { id: null, startsAt: null, expiresAt: null, state: 'missing' as const } : {
      id: grant.id, startsAt: grant.startsAt, expiresAt: grant.expiresAt,
      state: grant.expiresAt === null ? 'lifetime' as const : Date.parse(grant.expiresAt) <= Date.parse(now) ? 'expired' as const
        : Date.parse(grant.startsAt) > Date.parse(now) ? 'upcoming' as const : 'active' as const,
    },
  };
};
const localMatches = (state: SubscriptionCancellationState, expected: CancellationExpected, now: string): boolean => {
  const current = localExpected(state, now);
  return Object.entries(current).every(([key, value]) => JSON.stringify(value) === JSON.stringify(Reflect.get(expected, key)));
};
const sameSource = (left: CancellationSource, right: CancellationSource): boolean =>
  left.kind === right.kind && left.reference === right.reference && left.version === right.version;
const satisfied = (provider: CancellationProviderState, timing: CancellationTiming): boolean => {
  const proof = cancellationConfirmedTiming(provider);
  return proof === 'now' || (timing === 'period_end' && proof === 'period_end');
};
const usableProvider = async (tenantId: string, state: SubscriptionCancellationState, outcome: CancellationProviderOutcome, deps: SubscriptionCancellationDeps): Promise<CancellationProviderState | null> => {
  if (outcome.kind !== 'observed') return null;
  const p = outcome.state;
  if (p.id !== state.subscription.providerSubscriptionId || p.mode !== state.subscription.mode ||
    (p.metadataTenantId !== null && p.metadataTenantId !== tenantId)) return null;
  if (await deps.ownership.hasForeignOwner(tenantId, { subscription: p.id, ...(p.customerId === null ? {} : { customer: p.customerId }) })) return null;
  return p;
};
const observe = async (tenantId: string, state: SubscriptionCancellationState, deps: SubscriptionCancellationDeps) => {
  const credential = await deps.credentials.resolve(tenantId, state.subscription.mode);
  if (!credential.ok) return credential;
  const read = deps.payment.readSubscriptionForCancellation;
  if (read === undefined || state.subscription.provider !== 'stripe' || state.subscription.providerSubscriptionId === null) {
    return err(validation('This subscription has no supported payment provider'));
  }
  const outcome = await read({ tenantId, mode: state.subscription.mode, providerSubscriptionId: state.subscription.providerSubscriptionId }, credential.value);
  const provider = await usableProvider(tenantId, state, outcome, deps);
  if (provider === null) return err(appError('integration_unavailable', 'The current subscription state could not be confirmed', outcome.kind !== 'observed' ? { diagnostic: outcome.diagnostic } : undefined));
  return ok({ credential: credential.value, provider, observedAt: deps.clock.nowIso() });
};
const buildPreview = (state: SubscriptionCancellationState, provider: CancellationProviderState, source: CancellationSource, timing: CancellationTiming, now: string, hash: ContentHash): CancellationPreview => {
  const confirmed = cancellationConfirmedTiming(provider);
  const blocker = confirmed === 'now' ? 'already_ended' : timing === 'period_end' && confirmed === 'period_end' ? 'already_scheduled'
    : provider.cancelAt != null && (!provider.cancelAtPeriodEnd || provider.cancelAt !== provider.currentPeriodEnd) ? 'custom_schedule'
      : provider.status === 'incomplete' ? 'incomplete' : CANCELLABLE_PROVIDER_STATUSES.includes(provider.status) ? null : 'unsupported';
  return {
    subscriptionId: state.subscription.id, providerSubscriptionId: provider.id, timing, observedAt: now,
    eligible: blocker === null, blocker, mismatch: state.subscription.status === 'canceled' && CANCELLABLE_PROVIDER_STATUSES.includes(provider.status),
    expected: cancellationExpectedSchema.parse({ ...localExpected(state, now), timing, decisionVersion: decisionVersion(state, hash), providerCancelAt: provider.cancelAt ?? null, providerStatus: provider.status,
      providerCancelAtPeriodEnd: provider.cancelAtPeriodEnd, providerPeriodEnd: provider.currentPeriodEnd,
      displayedPeriodEnd: paidPeriodEnd(state.subscription, provider.currentPeriodEnd), source }),
  };
};
const providerDecisionMatches = (current: CancellationExpected, expected: CancellationExpected): boolean =>
  current.providerStatus === expected.providerStatus && current.providerCancelAtPeriodEnd === expected.providerCancelAtPeriodEnd &&
  current.providerPeriodEnd === expected.providerPeriodEnd && current.providerCancelAt === expected.providerCancelAt &&
  current.displayedPeriodEnd === expected.displayedPeriodEnd && sameSource(current.source, expected.source);
const conflict = (preview?: CancellationPreview) => err(appError('conflict', 'The subscription state changed; check the current state and confirm again', preview === undefined ? undefined : { preview }));

export const previewSubscriptionCancellation = async (
  ctx: Ctx, subscriptionId: string, timing: unknown, deps: SubscriptionCancellationDeps,
): Promise<Result<CancellationPreview, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:refund');
  if (!tenant.ok) return tenant;
  const limit = await limited(ctx, tenant.value, 'preview', deps);
  if (!limit.ok) return limit;
  const parsed = cancellationTimingSchema.safeParse(timing);
  if (!parsed.success) return err(validation('Choose now or period_end'));
  const state = await deps.repository.read(tenant.value, subscriptionId, ctx.identity.userId);
  if (state === null) return err(notFound('Subscription was not found'));
  const permission = currentPermission(ctx, state);
  if (!permission.ok) return permission;
  const observation = await observe(tenant.value, state, deps);
  return observation.ok ? ok(buildPreview(state, observation.value.provider, observation.value.credential.source, parsed.data, observation.value.observedAt, deps.hash)) : observation;
};

export const listSubscriptionCancellations = async (
  ctx: Ctx, subscriptionId: string, input: { before?: string | undefined; limit?: number | undefined }, deps: Pick<SubscriptionCancellationDeps, 'repository' | 'clock' | 'hash'>,
): Promise<Result<CancellationHistory, AppError>> => {
  const tenant = authorizeTenant(ctx, 'member:commerce:read');
  if (!tenant.ok) return tenant;
  const state = await deps.repository.read(tenant.value, subscriptionId, ctx.identity.userId);
  if (state === null) return err(notFound('Subscription was not found'));
  const all = [...state.attempts].reverse();
  const cursor = input.before === undefined ? -1 : all.findIndex((entry) => publicReference(entry.id, deps.hash) === input.before);
  if (input.before !== undefined && cursor < 0) return err(validation('Invalid cancellation history cursor'));
  const limit = Math.max(1, Math.min(100, input.limit ?? 20));
  const selected = all.slice(cursor + 1, cursor + 1 + limit);
  const effective = all.find((entry) => entry.result?.confirmedTiming === 'now') ?? all.find((entry) => entry.result?.confirmedTiming === 'period_end');
  const last = selected.at(-1);
  return ok({ attempts: selected.map((entry) => publicAttempt(entry, state, deps)),
    nextCursor: all.length > cursor + 1 + selected.length && last !== undefined ? publicReference(last.id, deps.hash) : null,
    currentGrant: localExpected(state, deps.clock.nowIso()).grant,
    effectiveAttempt: effective === undefined ? null : publicAttempt(effective, state, deps) });
};

type CancellationResponse = { attempt: CancellationAttemptPublic; preview: CancellationPreview | null };
const response = (record: CancellationRecord, state: SubscriptionCancellationState, deps: Pick<SubscriptionCancellationDeps, 'clock' | 'hash'>, preview: CancellationPreview | null = null): CancellationResponse =>
  ({ attempt: publicAttempt(record, state, deps), preview });

const performCancellation = async (ctx: Ctx, tenantId: string, record: CancellationRecord, deps: SubscriptionCancellationDeps): Promise<{ result: SubscriptionCancellationResult; preview: CancellationPreview | null }> => {
  const request = record.request;
  let providerWriteAttempted = false;
  let observedState: CancellationProviderState | null = null;
  const result = (outcome: SubscriptionCancellationResult['outcome'], diagnostic: SubscriptionCancellationResult['diagnostic'], confirmedTiming: CancellationTiming | null = null) => ({
    requestEventId: record.id, subscriptionId: request.subscriptionId, outcome, diagnostic, confirmedTiming,
    providerWriteAttempted, observedAt: deps.clock.nowIso(),
    observedProviderPeriodEnd: observedState?.currentPeriodEnd ?? null, observedCancellationAt: observedState?.endedAt ?? observedState?.cancelAt ?? null,
  });
  const state = await deps.repository.read(tenantId, request.subscriptionId, request.actorUserId);
  if (state === null) return { result: result('unconfirmed', 'confirmation_changed'), preview: null };
  if (cancellationSuperseded(record, state.attempts)) return { result: result('state_changed', 'superseded'), preview: null };
  const credential = await deps.credentials.resolve(tenantId, request.mode);
  if (!credential.ok || !sameSource(credential.value.source, request.expected.source)) return { result: result('state_changed', 'configuration_changed'), preview: null };
  const read = deps.payment.readSubscriptionForCancellation;
  if (read === undefined) return { result: result('unconfirmed', 'provider_unavailable'), preview: null };
  const input = { tenantId, mode: request.mode, providerSubscriptionId: request.providerSubscriptionId };
  const outcome = await read(input, credential.value);
  const provider = await usableProvider(tenantId, state, outcome, deps);
  if (provider === null) return { result: result('unconfirmed', outcome.kind === 'observed' ? 'invalid_observation' : outcome.diagnostic), preview: null };
  observedState = provider;
  const preview = buildPreview(state, provider, credential.value.source, request.timing, deps.clock.nowIso(), deps.hash);
  if (satisfied(provider, request.timing)) {
    const proof = cancellationConfirmedTiming(provider);
    return { result: result(proof === 'now' ? 'already_ended' : 'already_scheduled', 'provider_observed', proof), preview: null };
  }
  const current = await deps.repository.read(tenantId, request.subscriptionId, request.actorUserId);
  if (current === null || !currentPermission(ctx, current).ok ||
    !localMatches(current, request.expected, deps.clock.nowIso()) || !providerDecisionMatches(preview.expected, request.expected) ||
    cancellationSuperseded(record, current.attempts)) return { result: result('state_changed', 'confirmation_changed'), preview };
  const finalCredential = await deps.credentials.resolve(tenantId, request.mode);
  if (!finalCredential.ok || !sameSource(finalCredential.value.source, request.expected.source)) return { result: result('state_changed', 'configuration_changed'), preview };
  if (Date.parse(deps.clock.nowIso()) - Date.parse(record.requestedAt) >= CANCELLATION_ADMISSION_MS) return { result: result('unconfirmed', 'attempt_expired'), preview };
  providerWriteAttempted = true;
  const written = await deps.payment.cancelSubscription({ ...input, timing: request.timing, idempotencyKey: `subscription-cancel-${deps.hash.sha256(record.id)}` }, credential.value);
  let observed = written.ok ? written.value.outcome ?? { kind: 'unknown' as const, diagnostic: 'invalid_observation' as const } : { kind: 'unknown' as const, diagnostic: 'provider_unavailable' as const };
  const reread = observed.kind === 'missing';
  if (reread) observed = await read(input, credential.value);
  const after = await usableProvider(tenantId, state, observed, deps);
  observedState = after;
  if (after !== null && (after.currentPeriodEnd !== request.expected.providerPeriodEnd ||
    (request.timing === 'period_end' && after.cancelAt != null && after.cancelAt !== request.expected.providerPeriodEnd))) {
    return { result: result('state_changed', 'period_changed'), preview: buildPreview(state, after, credential.value.source, request.timing, deps.clock.nowIso(), deps.hash) };
  }
  if (after !== null && satisfied(after, request.timing)) {
    const proof = cancellationConfirmedTiming(after);
    return { result: result(reread ? proof === 'now' ? 'already_ended' : 'already_scheduled' : 'confirmed', 'provider_observed', proof), preview: null };
  }
  if (observed.kind === 'refused') return { result: result('refused', request.timing === 'period_end' && provider.status === 'paused' ? 'paused_schedule_refused' : 'provider_refused'), preview: null };
  return { result: result('unconfirmed', observed.kind === 'observed' ? 'invalid_observation' : observed.diagnostic), preview: null };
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
  if (existing !== undefined) return cancellationDecisionMatches(existing.request, ctx.identity.userId, decision) ? ok(response(existing, state, deps)) : conflict();
  const observation = await observe(tenant.value, state, deps);
  if (!observation.ok) {
    const latest = await deps.repository.read(tenant.value, subscriptionId, ctx.identity.userId);
    if (latest !== null) {
      const permission = currentPermission(ctx, latest);
      if (!permission.ok) return permission;
      const duplicate = latest.attempts.find((entry) => entry.id === id);
      if (duplicate !== undefined) return cancellationDecisionMatches(duplicate.request, ctx.identity.userId, decision) ? ok(response(duplicate, latest, deps)) : conflict();
    }
    return observation;
  }
  const preview = buildPreview(state, observation.value.provider, observation.value.credential.source, decision.timing, observation.value.observedAt, deps.hash);
  const already = satisfied(observation.value.provider, decision.timing);
  if (decision.expected.timing !== decision.timing || decision.expected.decisionVersion !== decisionVersion(state, deps.hash) ||
    !sameSource(preview.expected.source, decision.expected.source) || !localMatches(state, decision.expected, deps.clock.nowIso()) ||
    (!already && !providerDecisionMatches(preview.expected, decision.expected))) return conflict(preview);
  if (!preview.eligible && !already) return err(validation('Cancellation is not offered for this provider state', { preview }));
  const prepared = await deps.repository.change(tenant.value, subscriptionId, ctx.identity.userId, (locked) => {
    const permission = currentPermission(ctx, locked);
    if (!permission.ok) return permission;
    const duplicate = locked.attempts.find((entry) => entry.id === id);
    if (duplicate !== undefined) return cancellationDecisionMatches(duplicate.request, ctx.identity.userId, decision)
      ? ok({ value: { record: duplicate, created: false } }) : conflict();
    const now = deps.clock.nowIso();
    if (!localMatches(locked, decision.expected, now) || decision.expected.decisionVersion !== decisionVersion(locked, deps.hash)) return conflict(preview);
    if (cancellationAdmissionBlocked(locked.attempts, now)) return err(appError('conflict', 'Another attempt is in progress'));
    const record: CancellationRecord = { id, requestedAt: now, result: null, request: {
      ...decision, subscriptionId, providerSubscriptionId: observation.value.provider.id, actorUserId: ctx.identity.userId,
      observedAt: observation.value.observedAt, mode: locked.subscription.mode, previousRequestId: locked.attempts.at(-1)?.id ?? null,
    } };
    return ok({ value: { record, created: true }, event: { id, tenantId: tenant.value, memberId: locked.subscription.memberId,
      type: 'subscription-cancellation-requested', payload: record.request, occurredAt: now } });
  });
  if (!prepared.ok) return prepared;
  if (!prepared.value.created) return ok(response(prepared.value.record, state, deps));
  const performed = await performCancellation(ctx, tenant.value, prepared.value.record, deps);
  return deps.repository.change(tenant.value, subscriptionId, ctx.identity.userId, (locked) => {
    const record = locked.attempts.find((entry) => entry.id === id);
    if (record === undefined) return err(notFound('Cancellation request was not found'));
    if (record.result !== null) return ok({ value: response(record, locked, deps) });
    return ok({ value: response({ ...record, result: performed.result }, locked, deps, performed.preview), event: {
      id: `${id}:result`, tenantId: tenant.value, memberId: locked.subscription.memberId,
      type: 'subscription-cancellation-result', payload: performed.result, occurredAt: performed.result.observedAt,
    } });
  });
};
