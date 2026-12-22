import type { StripeMode } from '#core/domain/index.js';

export interface InlineCheckoutSession {
  sessionId: string;
  mode: StripeMode;
}

export interface InlineAttemptState {
  generation: number;
  session: InlineCheckoutSession | null;
  unrecordedSince: string | null;
}

export interface CheckoutInlineAttemptRepository {
  claim(tenantId: string, attemptId: string, now: string): Promise<InlineAttemptState>;
  retire(tenantId: string, attemptId: string, expectedGeneration: number | null, now: string): Promise<InlineAttemptState | null>;
  settle(tenantId: string, attemptId: string, generation: number, unrecordedSince: string | null, now: string): Promise<boolean>;
  record(tenantId: string, attemptId: string, generation: number, session: InlineCheckoutSession, now: string): Promise<boolean>;
}
