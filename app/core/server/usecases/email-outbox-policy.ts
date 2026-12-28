import { EMAIL_ERASURE_ATTEMPTS, EMAIL_TERMINAL_NEXT_ATTEMPT, emailHasAmbiguousSend, isAuthBearingEmailPayload, type EmailOutboxPayload, type EmailSendFailure } from '#core/domain/index.js';
import type { EmailOutboxItem } from '../ports.js';

const MINUTE = 60_000;
export const EMAIL_AUTH_USEFUL_AGE_MS = 55 * MINUTE;
const DAY = 24 * 60 * MINUTE;
export const EMAIL_USEFUL_AGE_MS_BY_KIND = {
  'auth-magic-link': EMAIL_AUTH_USEFUL_AGE_MS,
  'auth-password-reset': EMAIL_AUTH_USEFUL_AGE_MS,
  'auth-email-verification': EMAIL_AUTH_USEFUL_AGE_MS,
  'welcome-sign-in': DAY,
  'reset-password': EMAIL_AUTH_USEFUL_AGE_MS,
  'verify-email': EMAIL_AUTH_USEFUL_AGE_MS,
  'magic-link': EMAIL_AUTH_USEFUL_AGE_MS,
  'thread-reply': DAY,
  'lesson-question': DAY,
  'space-post': DAY,
  'direct-message': DAY,
  'space-event': DAY,
  'subscription-payment-failed': DAY,
  'subscription-ended': DAY,
  'order-shipped': DAY,
  'support-message': DAY,
  'member-erasure-request': DAY,
  'reputation-alert': DAY,
  'order-out-of-stock': DAY,
  'order-refund-alert': DAY,
  'order-sold-out-refund': DAY,
  'stock-low': DAY,
  'marketing-consent-confirmation': 23 * 60 * MINUTE,
  'm2m-transactional': DAY,
} satisfies Record<EmailOutboxPayload['kind'], number>;

export const emailTokenIssuedAt = (payload: EmailOutboxPayload, createdAt: string): number =>
  Date.parse('tokenIssuedAt' in payload && payload.tokenIssuedAt !== undefined ? payload.tokenIssuedAt : createdAt);

export const emailDeadline = (item: Pick<EmailOutboxItem, 'createdAt'>, payload: EmailOutboxPayload, now: string): number => {
  const createdAt = item.createdAt ?? now;
  if (isAuthBearingEmailPayload(payload) && !(payload.kind === 'welcome-sign-in' && payload.purchase !== undefined)) {
    return emailTokenIssuedAt(payload, createdAt) + EMAIL_AUTH_USEFUL_AGE_MS;
  }
  return Date.parse(createdAt) + EMAIL_USEFUL_AGE_MS_BY_KIND[payload.kind];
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
