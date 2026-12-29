import {
  appError,
  checkoutInlineRetireInputSchema,
  err,
  ok,
  validation,
  type AppError,
  type CheckoutInlineRetireInput,
  type Result,
  type StripeMode,
} from '#core/domain/index.js';

import type { CheckoutInlineAttemptRepository, InlineAttemptSession, InlineAttemptState } from '../checkout-inline-attempt-ports.js';
import type { Clock, PaymentProvider } from '../ports.js';

export interface CheckoutInlineAttemptDeps {
  checkoutInlineAttempts?: CheckoutInlineAttemptRepository;
  payment: Pick<PaymentProvider, 'expireCheckoutSession' | 'expireOpenInlineSessions'>;
  clock?: Clock;
}

export interface InlineSessionCredential {
  restrictedKey: string;
  keyVersion: string;
}

export type InlineCredentialLookup = (mode: StripeMode) => Promise<InlineSessionCredential | null>;

const INLINE_PAYMENT_IN_PROGRESS = 'A payment for this checkout is already in progress';
export const INLINE_ATTEMPT_REPLACED = 'This checkout was replaced by a newer one';
const INLINE_SESSION_LIFETIME_MS = 60 * 60 * 1000;
// Provider timestamps come from another clock; every bound reaches far enough past our own clock to cover skew.
const PROVIDER_CLOCK_MARGIN_MS = 15 * 60 * 1000;

type ClaimedSession = InlineAttemptState & { session: InlineAttemptSession };
type ConfiguredAttemptDeps = CheckoutInlineAttemptDeps & { checkoutInlineAttempts: CheckoutInlineAttemptRepository; clock: Clock };

const paymentInProgress = () => err(appError('conflict', INLINE_PAYMENT_IN_PROGRESS));
const attemptReplaced = () => err(appError('conflict', INLINE_ATTEMPT_REPLACED));

const shiftedIso = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

const holdsSession = (state: InlineAttemptState): state is ClaimedSession => state.session !== null;

const sessionLifetimeEnded = (session: InlineAttemptSession, now: string) =>
  Date.parse(now) >= Date.parse(session.claimedAt) + INLINE_SESSION_LIFETIME_MS + PROVIDER_CLOCK_MARGIN_MS;

const releaseAttemptSession = async (
  tenantId: string,
  attemptId: string,
  claimed: ClaimedSession,
  credentialFor: InlineCredentialLookup,
  deps: ConfiguredAttemptDeps,
): Promise<boolean> => {
  const { session } = claimed;
  if (sessionLifetimeEnded(session, deps.clock.nowIso())) return true;
  const credential = await credentialFor(session.mode);
  if (credential?.keyVersion !== session.keyVersion) return false;
  const key = { restrictedKey: credential.restrictedKey };
  if (session.sessionId !== null) {
    const expired = await deps.payment.expireCheckoutSession({ tenantId, sessionId: session.sessionId, mode: session.mode }, key);
    if (!expired.ok) return false;
  }
  if (deps.payment.expireOpenInlineSessions === undefined) return false;
  const swept = await deps.payment.expireOpenInlineSessions({
    mode: session.mode,
    tenantId,
    inlineAttemptId: attemptId,
    createdSince: shiftedIso(session.claimedAt, -PROVIDER_CLOCK_MARGIN_MS),
    beforeGeneration: claimed.generation,
  }, key);
  return swept.ok;
};

const closeClaimedSession = async (
  tenantId: string,
  attemptId: string,
  claimed: InlineAttemptState,
  credentialFor: InlineCredentialLookup,
  deps: ConfiguredAttemptDeps,
): Promise<Result<{ retired: boolean }, AppError>> => {
  if (!holdsSession(claimed)) return ok({ retired: false });
  if (!await releaseAttemptSession(tenantId, attemptId, claimed, credentialFor, deps)) return paymentInProgress();
  const swept = { ...claimed.session, sessionId: null };
  if (!await deps.checkoutInlineAttempts.settle(tenantId, attemptId, claimed.generation, swept, deps.clock.nowIso())) return attemptReplaced();
  return ok({ retired: claimed.session.sessionId !== null });
};

const configured = (deps: CheckoutInlineAttemptDeps): ConfiguredAttemptDeps | null => {
  const { checkoutInlineAttempts, clock } = deps;
  return checkoutInlineAttempts === undefined || clock === undefined ? null : { ...deps, checkoutInlineAttempts, clock };
};

export interface InlineAttemptClaim {
  attemptId: string;
  generation: number;
  idempotencyKey: string;
  expiresBy: string;
}

export const attemptSessionExpiresAt = (claim: InlineAttemptClaim, requested: string | undefined): string =>
  requested !== undefined && Date.parse(requested) < Date.parse(claim.expiresBy) ? requested : claim.expiresBy;

export const claimInlineAttempt = async (
  tenantId: string,
  attemptId: string,
  creation: { mode: StripeMode; credential: InlineSessionCredential },
  credentialFor: InlineCredentialLookup,
  deps: CheckoutInlineAttemptDeps,
): Promise<Result<InlineAttemptClaim, AppError>> => {
  const attemptDeps = configured(deps);
  if (attemptDeps === null) return err(validation('Inline checkout is not configured'));
  const { checkoutInlineAttempts: attempts, clock } = attemptDeps;
  const claimed = await attempts.claim(tenantId, attemptId, clock.nowIso());
  if (holdsSession(claimed) && !await releaseAttemptSession(tenantId, attemptId, claimed, credentialFor, attemptDeps)) return paymentInProgress();
  const claimedAt = clock.nowIso();
  const session = { claimedAt, mode: creation.mode, keyVersion: creation.credential.keyVersion, sessionId: null };
  if (!await attempts.settle(tenantId, attemptId, claimed.generation, session, claimedAt)) return attemptReplaced();
  return ok({
    attemptId,
    generation: claimed.generation,
    idempotencyKey: `inline-checkout:${tenantId}:${attemptId}:${String(claimed.generation)}`,
    expiresBy: shiftedIso(claimedAt, INLINE_SESSION_LIFETIME_MS),
  });
};

export const recordInlineSession = async (
  tenantId: string,
  claim: InlineAttemptClaim,
  sessionId: string,
  deps: CheckoutInlineAttemptDeps,
): Promise<boolean> => {
  const attemptDeps = configured(deps);
  return attemptDeps !== null &&
    attemptDeps.checkoutInlineAttempts.record(tenantId, claim.attemptId, claim.generation, sessionId, attemptDeps.clock.nowIso());
};

export const closeInlineAttempt = async (
  tenantId: string,
  attemptId: string,
  credentialFor: InlineCredentialLookup,
  deps: CheckoutInlineAttemptDeps,
): Promise<Result<null, AppError>> => {
  const attemptDeps = configured(deps);
  if (attemptDeps === null) return ok(null);
  const claimed = await attemptDeps.checkoutInlineAttempts.claim(tenantId, attemptId, attemptDeps.clock.nowIso());
  const closed = await closeClaimedSession(tenantId, attemptId, claimed, credentialFor, attemptDeps);
  return closed.ok ? ok(null) : closed;
};

export const retireInlineCheckout = async (
  tenantId: string,
  input: CheckoutInlineRetireInput,
  credentialFor: InlineCredentialLookup,
  deps: CheckoutInlineAttemptDeps,
): Promise<Result<{ retired: boolean }, AppError>> => {
  const parsed = checkoutInlineRetireInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid inline checkout attempt', parsed.error.flatten()));
  const attemptDeps = configured(deps);
  if (attemptDeps === null) return err(validation('Inline checkout is not configured'));
  const retired = await attemptDeps.checkoutInlineAttempts.retire(tenantId, parsed.data.attemptId, parsed.data.generation, attemptDeps.clock.nowIso());
  return retired === null ? ok({ retired: false }) : closeClaimedSession(tenantId, parsed.data.attemptId, retired, credentialFor, attemptDeps);
};
