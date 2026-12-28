import type { AppError } from './errors.js';

export type EmailSendFailure =
  | { kind: 'retry_later'; reason: 'daily_quota' | 'rate' | 'connection'; scope: 'account' | 'message' }
  | { kind: 'blocked'; scope: 'account' | 'message' }
  | { kind: 'rejected' }
  | { kind: 'ambiguous' };

export interface EmailSendError extends AppError {
  sendFailure?: EmailSendFailure;
  deferralRoute?: 'tenant' | 'required' | 'pool';
}

export const emailSendError = (error: AppError, sendFailure: EmailSendFailure): EmailSendError => ({ ...error, sendFailure });

export const emailHasAmbiguousSend = (attempts: number, cleanThroughAttempt: number | null | undefined): boolean =>
  attempts > 0 && cleanThroughAttempt !== attempts;

export const EMAIL_ERASURE_ATTEMPTS = 2_147_483_647;
export const EMAIL_TERMINAL_NEXT_ATTEMPT = '9999-12-31T23:59:59.999Z';
