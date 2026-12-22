import { z } from 'zod';

export const marketingUncertainGateSchema = z.enum([
  'count_mismatch',
  'none_eligible',
  'campaign_state',
  'sns_subscription_unconfirmed',
  'feedback_backlog',
  'quarantine',
]);
export type MarketingUncertainGate = z.infer<typeof marketingUncertainGateSchema>;

export interface MarketingUncertainRetryState {
  campaignStatus: string | null;
  subscriptionConfirmed: boolean;
  feedbackBacklog: number;
  deadLetters: number;
  retryCandidates: number;
  retryEligible: number;
}

const RETRYABLE_CAMPAIGN_STATES = new Set(['running', 'paused', 'finished']);

export const marketingUncertainRetryGate = (state: MarketingUncertainRetryState): MarketingUncertainGate | null => {
  if (state.campaignStatus === null || !RETRYABLE_CAMPAIGN_STATES.has(state.campaignStatus)) return 'campaign_state';
  if (!state.subscriptionConfirmed) return 'sns_subscription_unconfirmed';
  if (state.feedbackBacklog > 0 || state.deadLetters > 0) return 'feedback_backlog';
  if (state.retryCandidates === 0) return 'none_eligible';
  if (state.retryEligible === 0) return 'quarantine';
  return null;
};
