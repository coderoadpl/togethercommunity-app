import type { AppError } from './errors.js';

export type EmailSendFailure =
  | { kind: 'retry_later'; reason: 'daily_quota' | 'rate' | 'connection' }
  | { kind: 'blocked' }
  | { kind: 'rejected' }
  | { kind: 'ambiguous' };

export interface EmailSendError extends AppError {
  sendFailure?: EmailSendFailure;
}

export const emailSendError = (error: AppError, sendFailure: EmailSendFailure): EmailSendError => ({ ...error, sendFailure });

export const EMAIL_ERASURE_ATTEMPTS = 2_147_483_647;
export const EMAIL_TERMINAL_NEXT_ATTEMPT = '9999-12-31T23:59:59.999Z';
