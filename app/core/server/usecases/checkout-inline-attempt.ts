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

import type { CheckoutInlineAttemptRepository, InlineCheckoutSession } from '../checkout-inline-attempt-ports.js';
import type { Clock, PaymentProvider } from '../ports.js';

export interface CheckoutInlineAttemptDeps {
  checkoutInlineAttempts?: CheckoutInlineAttemptRepository;
  payment: Pick<PaymentProvider, 'expireCheckoutSession'>;
  clock?: Clock;
}

export type InlineSessionCredential = (mode: InlineCheckoutSession['mode']) => Promise<[] | [{ restrictedKey: string }]>;

const INLINE_PAYMENT_IN_PROGRESS = 'A payment for this checkout is already in progress';
export const INLINE_ATTEMPT_REPLACED = 'This checkout was replaced by a newer one';
const INLINE_SESSION_LIFETIME_MS = 60 * 60 * 1000;

const expireOrRefuse = async (
  tenantId: string,
  session: InlineCheckoutSession,
  credentialFor: InlineSessionCredential,
  deps: CheckoutInlineAttemptDeps,
): Promise<Result<null, AppError>> => {
  const expired = await deps.payment.expireCheckoutSession({ tenantId, sessionId: session.sessionId, mode: session.mode }, ...await credentialFor(session.mode));
  return expired.ok ? ok(null) : err(appError('conflict', INLINE_PAYMENT_IN_PROGRESS));
};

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
  if (claimed.session !== null) {
    const retired = await expireOrRefuse(tenantId, claimed.session, credentialFor, deps);
    if (!retired.ok) return retired;
    if (!await attempts.attach(tenantId, attemptId, claimed.generation, null, clock.nowIso())) {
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
    attempts.attach(tenantId, claim.attemptId, claim.generation, session, clock.nowIso());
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
  const advanced = await attempts.advance(tenantId, parsed.data.attemptId, clock.nowIso());
  if (advanced?.session == null) return ok({ retired: false });
  const retired = await expireOrRefuse(tenantId, advanced.session, credentialFor, deps);
  if (!retired.ok) return retired;
  await attempts.attach(tenantId, parsed.data.attemptId, advanced.generation, null, clock.nowIso());
  return ok({ retired: true });
};
