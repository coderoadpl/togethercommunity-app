import type { EmailOutboxPayload } from './email-outbox.js';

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
