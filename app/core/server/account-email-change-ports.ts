import type { EmailMessage, Language } from '#core/domain/index.js';

import type { EmailOutboxEnqueueInput } from './ports.js';

export type AccountPasswordCheck = 'verified' | 'invalid' | 'no_password';

export interface AccountEmailChangeAuthPort {
  verifyPassword(userId: string, password: string): Promise<AccountPasswordCheck>;
  sendEmailChangeLink(input: { tenantId: string; userId: string; to: string; message: EmailMessage }): Promise<void>;
}

export interface EmailChangeTokenCodec {
  issue(): { token: string; tokenHash: string };
  digest(value: string): string;
}

export interface PendingEmailChange {
  userId: string;
  tenantId: string;
  newEmail: string;
  expiresAt: string;
}

export type EmailChangeApplyOutcome =
  | {
    status: 'changed';
    userId: string;
    tenantId: string;
    memberId: string | null;
    previousEmail: string;
    newEmail: string;
    language: Language;
  }
  | { status: 'invalid' }
  | { status: 'expired' }
  | { status: 'taken' };

export type EmailChangeApplied = Extract<EmailChangeApplyOutcome, { status: 'changed' }>;

export type EmailChangeNotice = (changed: EmailChangeApplied) => EmailOutboxEnqueueInput;

export interface AccountEmailChangeRepository {
  replacePending(input: {
    id: string;
    userId: string;
    tenantId: string;
    newEmail: string;
    language: Language;
    tokenHash: string;
    createdAt: string;
    expiresAt: string;
  }): Promise<void>;
  discardPending(userId: string): Promise<void>;
  findPending(tokenHash: string): Promise<PendingEmailChange | null>;
  apply(input: { tokenHash: string; tenantId: string; now: string; notice: EmailChangeNotice }): Promise<EmailChangeApplyOutcome>;
  purgeExpiredBefore(cutoff: string): Promise<number>;
}
