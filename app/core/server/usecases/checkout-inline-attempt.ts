import {
  appError,
  checkoutInlineRetireInputSchema,
  err,
  ok,
  validation,
  type AppError,
  type CheckoutInlineRetireInput,
  type Result,
} from '#core/domain/index.js';

import type { CheckoutInlineAttemptRepository, InlineAttemptState, InlineCheckoutSession } from '../checkout-inline-attempt-ports.js';
import type { Clock, PaymentProvider } from '../ports.js';

export interface CheckoutInlineAttemptDeps {
  checkoutInlineAttempts?: CheckoutInlineAttemptRepository;
  payment: Pick<PaymentProvider, 'expireCheckoutSession' | 'expireOpenInlineSessions'>;
  clock?: Clock;
}

export type InlineSessionCredential = (mode: InlineCheckoutSession['mode']) => Promise<[] | [{ restrictedKey: string }]>;

const INLINE_PAYMENT_IN_PROGRESS = 'A payment for this checkout is already in progress';
export const INLINE_ATTEMPT_REPLACED = 'This checkout was replaced by a newer one';
const INLINE_SESSION_LIFETIME_MS = 60 * 60 * 1000;
// Provider timestamps come from another clock; the window reaches back far enough to cover skew.
const UNRECORDED_SESSION_CLOCK_MARGIN_MS = 15 * 60 * 1000;
const INLINE_MODES = ['live', 'test'] as const;

const paymentInProgress = () => err(appError('conflict', INLINE_PAYMENT_IN_PROGRESS));

const expireRecordedSession = async (
  tenantId: string,
  session: InlineCheckoutSession,
  credentialFor: InlineSessionCredential,
  deps: CheckoutInlineAttemptDeps,
): Promise<boolean> => {
  const expired = await deps.payment.expireCheckoutSession({ tenantId, sessionId: session.sessionId, mode: session.mode }, ...await credentialFor(session.mode));
  return expired.ok;
};

const expireUnrecordedSessions = async (
  tenantId: string,
  attemptId: string,
  unrecordedSince: string,
  credentialFor: InlineSessionCredential,
  deps: CheckoutInlineAttemptDeps,
): Promise<boolean> => {
  if (deps.payment.expireOpenInlineSessions === undefined) return false;
  const createdSince = new Date(Date.parse(unrecordedSince) - UNRECORDED_SESSION_CLOCK_MARGIN_MS).toISOString();
  for (const mode of INLINE_MODES) {
    const [credential] = await credentialFor(mode);
    if (credential === undefined) continue;
    const expired = await deps.payment.expireOpenInlineSessions({ mode, tenantId, inlineAttemptId: attemptId, createdSince }, credential);
    if (!expired.ok) return false;
  }
  return true;
};

const releaseAttemptSessions = async (
  tenantId: string,
  attemptId: string,
  state: InlineAttemptState,
  credentialFor: InlineSessionCredential,
  deps: CheckoutInlineAttemptDeps,
): Promise<boolean> =>
  (state.session === null || await expireRecordedSession(tenantId, state.session, credentialFor, deps)) &&
  (state.unrecordedSince === null || await expireUnrecordedSessions(tenantId, attemptId, state.unrecordedSince, credentialFor, deps));

export const inlineSessionExpiresAt = (clock: Clock, expiresAt: string | undefined): string => {
  const cap = new Date(Date.parse(clock.nowIso()) + INLINE_SESSION_LIFETIME_MS).toISOString();
  return expiresAt !== undefined && Date.parse(expiresAt) < Date.parse(cap) ? expiresAt : cap;
};

export interface InlineAttemptClaim {
  attemptId: string;
  generation: number;
  idempotencyKey: string;
}

export const claimInlineAttempt = async (
  tenantId: string,
  attemptId: string,
  credentialFor: InlineSessionCredential,
  deps: CheckoutInlineAttemptDeps,
): Promise<Result<InlineAttemptClaim, AppError>> => {
  const { checkoutInlineAttempts: attempts, clock } = deps;
  if (attempts === undefined || clock === undefined) return err(validation('Inline checkout is not configured'));
  const claimed = await attempts.claim(tenantId, attemptId, clock.nowIso());
  if (claimed.session !== null || claimed.unrecordedSince !== null) {
    if (!await releaseAttemptSessions(tenantId, attemptId, claimed, credentialFor, deps)) return paymentInProgress();
    if (!await attempts.settle(tenantId, attemptId, claimed.generation, clock.nowIso(), clock.nowIso())) {
      return err(appError('conflict', INLINE_ATTEMPT_REPLACED));
    }
  }
  return ok({
    attemptId,
    generation: claimed.generation,
    idempotencyKey: `inline-checkout:${tenantId}:${attemptId}:${String(claimed.generation)}`,
  });
};

export const recordInlineSession = async (
  tenantId: string,
  claim: InlineAttemptClaim,
  session: InlineCheckoutSession,
  deps: CheckoutInlineAttemptDeps,
): Promise<boolean> => {
  const { checkoutInlineAttempts: attempts, clock } = deps;
  return attempts !== undefined && clock !== undefined &&
    attempts.record(tenantId, claim.attemptId, claim.generation, session, clock.nowIso());
};

const retireAttempt = async (
  tenantId: string,
  attemptId: string,
  expectedGeneration: number | null,
  credentialFor: InlineSessionCredential,
  attempts: CheckoutInlineAttemptRepository,
  clock: Clock,
  deps: CheckoutInlineAttemptDeps,
): Promise<Result<{ retired: boolean }, AppError>> => {
  const retired = await attempts.retire(tenantId, attemptId, expectedGeneration, clock.nowIso());
  if (retired === null || (retired.session === null && retired.unrecordedSince === null)) return ok({ retired: false });
  if (!await releaseAttemptSessions(tenantId, attemptId, retired, credentialFor, deps)) return paymentInProgress();
  await attempts.settle(tenantId, attemptId, retired.generation, null, clock.nowIso());
  return ok({ retired: retired.session !== null });
};

export const retireInlineCheckout = async (
  tenantId: string,
  input: CheckoutInlineRetireInput,
  credentialFor: InlineSessionCredential,
  deps: CheckoutInlineAttemptDeps,
): Promise<Result<{ retired: boolean }, AppError>> => {
  const parsed = checkoutInlineRetireInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid inline checkout attempt', parsed.error.flatten()));
  const { checkoutInlineAttempts: attempts, clock } = deps;
  if (attempts === undefined || clock === undefined) return err(validation('Inline checkout is not configured'));
  return retireAttempt(tenantId, parsed.data.attemptId, parsed.data.generation, credentialFor, attempts, clock, deps);
};

export const closeInlineAttempt = async (
  tenantId: string,
  attemptId: string,
  credentialFor: InlineSessionCredential,
  deps: CheckoutInlineAttemptDeps,
): Promise<Result<null, AppError>> => {
  const { checkoutInlineAttempts: attempts, clock } = deps;
  if (attempts === undefined || clock === undefined) return ok(null);
  const closed = await retireAttempt(tenantId, attemptId, null, credentialFor, attempts, clock, deps);
  return closed.ok ? ok(null) : closed;
};
