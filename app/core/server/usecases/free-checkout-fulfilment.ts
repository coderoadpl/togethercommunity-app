import {
  FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS,
  appError,
  err,
  internal,
  notFound,
  ok,
  type AppError,
  type FreeCheckoutEvent,
  type FreeCheckoutFulfilmentStatus,
  type Result,
  type Tenant,
} from '#core/domain/index.js';

import { safeErrorMessage } from '../log-safety.js';
import type { ClaimedFreeCheckoutFulfilment, Clock, FreeCheckoutFulfilmentRepository, TenantRepository } from '../ports.js';
import type { StockRepository } from '../stock-ports.js';
import { cleanUpFailedCheckout } from './stock.js';
import { FREE_CHECKOUT_FULFILMENT_CLOSED, PAYMENT_EVENT_IN_PROGRESS } from './stripe-webhook.js';

export interface FreeCheckoutFulfilmentDeps {
  freeCheckoutFulfilments: FreeCheckoutFulfilmentRepository;
  stock: Pick<StockRepository, 'release'>;
  clock: Clock;
  logger: { warn(message: string): void; error(message: string): void };
  fulfil(tenant: Tenant, event: FreeCheckoutEvent): Promise<Result<{ processed: boolean }, AppError>>;
}

export interface DispatchFreeCheckoutFulfilmentsDeps extends FreeCheckoutFulfilmentDeps {
  tenants: Pick<TenantRepository, 'findById'>;
}

export interface DispatchFreeCheckoutFulfilmentsOptions {
  deadlineAt?: number;
  maxJobs?: number;
}

export interface DispatchFreeCheckoutFulfilmentsResult {
  processedCount: number;
  outcomes: Partial<Record<FreeCheckoutFulfilmentStatus, number>>;
}

export type FreeCheckoutFulfilmentOutcome = Exclude<FreeCheckoutFulfilmentStatus, 'failed'>;

type Attempt =
  | { kind: 'completed' }
  | { kind: 'transient'; lastError: string }
  | { kind: 'deterministic'; error: AppError }
  | { kind: 'closed'; error: AppError };

export const FREE_CHECKOUT_DISPATCH_BUDGET_MS = 30_000;
export const FREE_CHECKOUT_TICK_BUDGET_MS = 20_000;
export const FREE_CHECKOUT_CRON_TICK_MAX_JOBS = 5;
const FULFILMENT_WORST_CASE_MS = 10_000;
const MAX_JOBS_PER_DISPATCH = 25;
const LEASE_MS = 5 * 60_000;
const RETRY_BASE_MS = 30_000;
const RETRY_CAP_MS = 5 * 60_000;
const CLOSE_WRITE_TRIES = 3;

const isTransient = (error: AppError): boolean =>
  error.code === 'internal' || (error.code === 'conflict' && error.message === PAYMENT_EVENT_IN_PROGRESS);

export const freeCheckoutRetryDelayMs = (attempts: number): number =>
  Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1));

const attemptFulfilment = async (tenant: Tenant, event: FreeCheckoutEvent, deps: FreeCheckoutFulfilmentDeps): Promise<Attempt> => {
  try {
    const fulfilled = await deps.fulfil(tenant, event);
    if (fulfilled.ok) return { kind: 'completed' };
    if (fulfilled.error.code === 'conflict' && fulfilled.error.message === FREE_CHECKOUT_FULFILMENT_CLOSED) return { kind: 'closed', error: fulfilled.error };
    return isTransient(fulfilled.error) ? { kind: 'transient', lastError: fulfilled.error.code } : { kind: 'deterministic', error: fulfilled.error };
  } catch (cause) {
    deps.logger.error(`[free-checkout] fulfilment threw tenant=${tenant.id} event=${event.id}: ${safeErrorMessage(cause)}`);
    return { kind: 'transient', lastError: 'thrown' };
  }
};

const releaseHold = (tenantId: string, checkoutSnapshotId: string | null, deps: FreeCheckoutFulfilmentDeps): Promise<void> =>
  cleanUpFailedCheckout(
    checkoutSnapshotId === null ? [] : [() => deps.stock.release(tenantId, { checkoutSnapshotId, reason: 'checkout_failed', now: deps.clock.nowIso() })],
    deps.logger,
  );

const settlementFailed = ({ intent }: ClaimedFreeCheckoutFulfilment, cause: unknown, deps: FreeCheckoutFulfilmentDeps): void =>
  deps.logger.error(`[free-checkout] settlement failed tenant=${intent.tenantId} event=${intent.eventId} attempts=${String(intent.attempts)}: ${safeErrorMessage(cause)}`);

const storedStatus = async ({ intent }: ClaimedFreeCheckoutFulfilment, deps: FreeCheckoutFulfilmentDeps): Promise<FreeCheckoutFulfilmentStatus> =>
  await deps.freeCheckoutFulfilments.lockStatus(intent.tenantId, intent.eventId) ?? 'failed';

const closeIntent = async (
  claim: ClaimedFreeCheckoutFulfilment,
  lastError: string,
  deps: FreeCheckoutFulfilmentDeps,
  triesLeft = CLOSE_WRITE_TRIES,
): Promise<Exclude<FreeCheckoutFulfilmentStatus, 'pending'> | null> => {
  const { intent, lease } = claim;
  try {
    return await deps.freeCheckoutFulfilments.close(intent.tenantId, intent.eventId, lease, { lastError, now: deps.clock.nowIso() });
  } catch (cause) {
    if (triesLeft > 1) return closeIntent(claim, lastError, deps, triesLeft - 1);
    settlementFailed(claim, cause, deps);
    return null;
  }
};

const giveUp = async (
  claim: ClaimedFreeCheckoutFulfilment,
  lastError: string,
  deps: FreeCheckoutFulfilmentDeps,
  report: boolean,
): Promise<FreeCheckoutFulfilmentStatus> => {
  const { intent } = claim;
  const closed = await closeIntent(claim, lastError, deps);
  const status = closed ?? await storedStatus(claim, deps);
  if (status !== 'failed') return status;
  if (closed !== null && report) {
    deps.logger.error(`[free-checkout] fulfilment failed for good tenant=${intent.tenantId} event=${intent.eventId} attempts=${String(intent.attempts)} lastError=${lastError}`);
  }
  await releaseHold(intent.tenantId, intent.checkoutSnapshotId, deps);
  return status;
};

const recordAttempt = async (
  claim: ClaimedFreeCheckoutFulfilment,
  attempt: Attempt,
  deps: FreeCheckoutFulfilmentDeps,
  report: boolean,
): Promise<FreeCheckoutFulfilmentStatus> => {
  const { intent, lease } = claim;
  const now = deps.clock.nowIso();
  if (attempt.kind === 'closed') {
    deps.logger.warn(`[free-checkout] fulfilment refused, intent closed tenant=${intent.tenantId} event=${intent.eventId}`);
    await releaseHold(intent.tenantId, intent.checkoutSnapshotId, deps);
    return 'failed';
  }
  if (attempt.kind === 'deterministic') return giveUp(claim, attempt.error.code, deps, report);
  if (attempt.kind === 'transient' && intent.attempts >= FREE_CHECKOUT_FULFILMENT_MAX_ATTEMPTS) {
    return giveUp(claim, `exhausted:${attempt.lastError}`, deps, true);
  }
  const update = attempt.kind === 'completed'
    ? { status: 'completed' as const, nextAttemptAt: null, lastError: null, now }
    : {
      status: 'pending' as const,
      nextAttemptAt: new Date(Date.parse(now) + freeCheckoutRetryDelayMs(intent.attempts)).toISOString(),
      lastError: attempt.lastError,
      now,
    };
  const settled = await deps.freeCheckoutFulfilments.settle(intent.tenantId, intent.eventId, lease, update);
  if (settled) return update.status;
  const stored = await storedStatus(claim, deps);
  if (attempt.kind === 'transient' && stored === 'failed') await releaseHold(intent.tenantId, intent.checkoutSnapshotId, deps);
  return stored;
};

const pendingWhenUnsettled = async (
  claim: ClaimedFreeCheckoutFulfilment,
  settle: () => Promise<FreeCheckoutFulfilmentStatus>,
  deps: FreeCheckoutFulfilmentDeps,
): Promise<FreeCheckoutFulfilmentStatus> => {
  try {
    return await settle();
  } catch (cause) {
    settlementFailed(claim, cause, deps);
    return 'pending';
  }
};

const settleAttempt = (
  claim: ClaimedFreeCheckoutFulfilment,
  attempt: Attempt,
  deps: FreeCheckoutFulfilmentDeps,
  report: boolean,
): Promise<FreeCheckoutFulfilmentStatus> => pendingWhenUnsettled(claim, () => recordAttempt(claim, attempt, deps, report), deps);

const closeSpentIntent = (claim: ClaimedFreeCheckoutFulfilment, deps: FreeCheckoutFulfilmentDeps): Promise<FreeCheckoutFulfilmentStatus> =>
  pendingWhenUnsettled(claim, () => giveUp(claim, 'exhausted:unsettled', deps, true), deps);

const openIntent = async (
  tenantId: string,
  event: FreeCheckoutEvent,
  deps: FreeCheckoutFulfilmentDeps,
): Promise<ClaimedFreeCheckoutFulfilment | null> => {
  try {
    return await deps.freeCheckoutFulfilments.open(tenantId, { event, now: deps.clock.nowIso(), leaseMs: LEASE_MS });
  } catch (cause) {
    await releaseHold(tenantId, event.checkoutSession.metadata.checkoutSnapshotId, deps);
    throw cause;
  }
};

export const fulfilFreeCheckout = async (
  tenant: Tenant,
  event: FreeCheckoutEvent,
  deps: FreeCheckoutFulfilmentDeps,
): Promise<Result<FreeCheckoutFulfilmentOutcome, AppError>> => {
  const claim = await openIntent(tenant.id, event, deps);
  if (claim === null) return err(appError('conflict', PAYMENT_EVENT_IN_PROGRESS));
  const attempt = await attemptFulfilment(tenant, event, deps);
  const status = await settleAttempt(claim, attempt, deps, false);
  if (attempt.kind === 'deterministic' || attempt.kind === 'closed') return err(attempt.error);
  if (attempt.kind === 'completed') return ok('completed');
  return status === 'failed' ? err(internal()) : ok(status);
};

const redeliver = async (claim: ClaimedFreeCheckoutFulfilment, deps: DispatchFreeCheckoutFulfilmentsDeps): Promise<FreeCheckoutFulfilmentStatus> => {
  const tenant = await deps.tenants.findById(claim.intent.tenantId);
  const attempt: Attempt = tenant === null
    ? { kind: 'deterministic', error: notFound('Workspace not found') }
    : await attemptFulfilment(tenant, claim.intent.event, deps);
  return settleAttempt(claim, attempt, deps, true);
};

const warnDueIntentsLeft = async (stoppedBy: 'cap' | 'deadline', deps: DispatchFreeCheckoutFulfilmentsDeps): Promise<void> => {
  try {
    const due = await deps.freeCheckoutFulfilments.countDue({ now: deps.clock.nowIso() });
    if (due > 0) deps.logger.warn(`[free-checkout] run stopped by ${stoppedBy}, ${String(due)} due fulfilments left for the next run`);
  } catch (cause) {
    deps.logger.error(`[free-checkout] due fulfilments not counted after the run stopped by ${stoppedBy}: ${safeErrorMessage(cause)}`);
  }
};

export const dispatchFreeCheckoutFulfilments = async (
  deps: DispatchFreeCheckoutFulfilmentsDeps,
  options: DispatchFreeCheckoutFulfilmentsOptions = {},
): Promise<Result<DispatchFreeCheckoutFulfilmentsResult, AppError>> => {
  const outcomes: Partial<Record<FreeCheckoutFulfilmentStatus, number>> = {};
  let processedCount = 0;
  const deadlineAt = options.deadlineAt ?? Date.parse(deps.clock.nowIso()) + FREE_CHECKOUT_DISPATCH_BUDGET_MS;
  const maxJobs = Math.min(options.maxJobs ?? MAX_JOBS_PER_DISPATCH, MAX_JOBS_PER_DISPATCH);
  for (;;) {
    if (processedCount >= maxJobs) {
      await warnDueIntentsLeft('cap', deps);
      break;
    }
    if (Date.parse(deps.clock.nowIso()) + FULFILMENT_WORST_CASE_MS > deadlineAt) {
      await warnDueIntentsLeft('deadline', deps);
      break;
    }
    const claim = await deps.freeCheckoutFulfilments.claimDue({ now: deps.clock.nowIso(), leaseMs: LEASE_MS });
    if (claim === null) break;
    const status = await (claim.attemptsSpent ? closeSpentIntent(claim, deps) : redeliver(claim, deps));
    outcomes[status] = (outcomes[status] ?? 0) + 1;
    processedCount += 1;
  }
  return ok({ processedCount, outcomes });
};
