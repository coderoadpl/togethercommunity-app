import { EMAIL_ERASURE_ATTEMPTS, EMAIL_TERMINAL_NEXT_ATTEMPT, emailHasAmbiguousSend, isAuthBearingEmailPayload, type EmailOutboxPayload, type EmailSendFailure } from '#core/domain/index.js';
import type { EmailOutboxItem } from '../ports.js';

const MINUTE = 60_000;
export const EMAIL_AUTH_USEFUL_AGE_MS = 55 * MINUTE;

export const emailTokenIssuedAt = (payload: EmailOutboxPayload, createdAt: string): number =>
  Date.parse('tokenIssuedAt' in payload && payload.tokenIssuedAt !== undefined ? payload.tokenIssuedAt : createdAt);

export const emailDeadline = (item: Pick<EmailOutboxItem, 'createdAt'>, payload: EmailOutboxPayload, now: string): number => {
  const createdAt = item.createdAt ?? now;
  if (payload.kind === 'welcome-sign-in' && payload.purchase !== undefined) return Date.parse(createdAt) + 24 * 60 * MINUTE;
  if (isAuthBearingEmailPayload(payload)) return emailTokenIssuedAt(payload, createdAt) + EMAIL_AUTH_USEFUL_AGE_MS;
  return Date.parse(createdAt) + (payload.kind === 'marketing-consent-confirmation' ? 23 : 24) * 60 * MINUTE;
};

export const emailFailurePolicy = (input: {
  item: EmailOutboxItem;
  failure: EmailSendFailure;
  now: string;
  deadline: number;
  attemptsCap: number;
  backoffBaseMs: number;
  backoffCapMs: number;
}) => {
  const attempts = input.item.attempts + 1;
  const ambiguous = emailHasAmbiguousSend(input.item.attempts, input.item.cleanThroughAttempt) || input.failure.kind === 'ambiguous';
  const cleanThroughAttempt = ambiguous ? null : attempts;
  const retryable = attempts < EMAIL_ERASURE_ATTEMPTS - 1 && input.failure.kind !== 'rejected' && (!ambiguous || attempts < input.attemptsCap) && Date.parse(input.now) < input.deadline;
  const boundedBackoff = Math.min(input.backoffBaseMs * 2 ** Math.min(30, Math.max(0, attempts - 1)), input.backoffCapMs);
  const deferralBackoff = Math.min(15 * MINUTE, Math.max(MINUTE, MINUTE * 2 ** Math.min(attempts - 1, 4)));
  const wait = input.failure.kind === 'retry_later' && input.failure.reason === 'daily_quota' ? 60 * MINUTE
    : input.failure.kind === 'ambiguous' ? boundedBackoff : deferralBackoff;
  return { attempts, cleanThroughAttempt, retryable, routeNextAttemptAt: new Date(Date.parse(input.now) + wait).toISOString(), nextAttemptAt: retryable
    ? new Date(Math.min(input.deadline, Date.parse(input.now) + wait)).toISOString()
    : EMAIL_TERMINAL_NEXT_ATTEMPT };
};
