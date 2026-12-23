import type { StripeMode } from '#core/domain/index.js';

export interface InlineAttemptSession {
  claimedAt: string;
  mode: StripeMode;
  keyVersion: string;
  sessionId: string | null;
}

export interface InlineAttemptState {
  generation: number;
  session: InlineAttemptSession | null;
}

export interface CheckoutInlineAttemptRepository {
  claim(tenantId: string, attemptId: string, now: string): Promise<InlineAttemptState>;
  retire(tenantId: string, attemptId: string, expectedGeneration: number, now: string): Promise<InlineAttemptState | null>;
  settle(tenantId: string, attemptId: string, generation: number, session: InlineAttemptSession | null, now: string): Promise<boolean>;
  record(tenantId: string, attemptId: string, generation: number, sessionId: string, now: string): Promise<boolean>;
}
