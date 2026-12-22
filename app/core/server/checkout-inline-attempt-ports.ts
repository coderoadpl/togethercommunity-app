import type { StripeMode } from '#core/domain/index.js';

export interface InlineCheckoutSession {
  sessionId: string;
  mode: StripeMode;
}

export interface CheckoutInlineAttemptRepository {
  claim(tenantId: string, attemptId: string, now: string): Promise<{ generation: number; session: InlineCheckoutSession | null }>;
  advance(tenantId: string, attemptId: string, now: string): Promise<{ generation: number; session: InlineCheckoutSession | null } | null>;
  attach(tenantId: string, attemptId: string, generation: number, session: InlineCheckoutSession | null, now: string): Promise<boolean>;
}
