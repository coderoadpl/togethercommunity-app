import {
  appError, err, marketingUncertainRetryGate, notFound, ok, validation,
  type AppError, type MarketingUncertainGate, type Result, type TenantSesSettings,
} from '#core/domain/index.js';

import { authorizeRequiredTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { MarketingOutboxRepository, MarketingUncertainOutcome } from '../marketing-delivery-ports.js';
import type { CampaignRepository, Clock, SchedulerPort } from '../ports.js';

export interface MarketingUncertainPolicy {
  expiryMinutes: number;
  quarantineMinutes: number;
}

export const DEFAULT_MARKETING_UNCERTAIN_POLICY: MarketingUncertainPolicy = { expiryMinutes: 60, quarantineMinutes: 30 };

export interface CampaignUncertainView {
  open: number;
  closed: number;
  byCause: Record<string, number>;
  oldestUncertainAt: string | null;
  autoCloseAt: string | null;
  feedback: { subscriptionConfirmed: boolean; backlog: number; deadLetters: number };
  retry: { eligible: number; candidates: number; availableAt: string | null; blockedBy: MarketingUncertainGate | null };
}

export interface CampaignUncertainNotSentInput {
  campaignId: string;
  expectedCount: number;
}

export interface CampaignUncertainRetryInput extends CampaignUncertainNotSentInput {
  acknowledgeDuplicateRisk: boolean;
}

interface UncertainDeps {
  campaigns: Pick<CampaignRepository, 'findById'>;
  marketingOutbox: MarketingOutboxRepository;
  sesSettings: { findByTenant(tenantId: string): Promise<Pick<TenantSesSettings, 'snsSubscriptionConfirmedAt'> | null> };
  clock: Clock;
  policy?: MarketingUncertainPolicy | undefined;
}

const minutesFrom = (at: string, minutes: number): string => new Date(Date.parse(at) + minutes * 60_000).toISOString();

const gateMessages: Record<MarketingUncertainGate, string> = {
  count_mismatch: 'The number of affected messages changed; reload and confirm again',
  none_eligible: 'No message can be resolved by this action',
  campaign_state: 'The campaign must be running, paused or finished',
  sns_subscription_unconfirmed: 'The SES feedback subscription is not confirmed',
  feedback_backlog: 'SES feedback is still being processed or failed to process',
  quarantine: 'Messages must wait before they can be retried',
};

const subscriptionConfirmed = async (deps: UncertainDeps, tenantId: string): Promise<boolean> =>
  ((await deps.sesSettings.findByTenant(tenantId))?.snsSubscriptionConfirmedAt ?? null) !== null;

const gateError = (gate: MarketingUncertainGate): AppError => appError('conflict', gateMessages[gate], { gate });

export const getCampaignUncertain = async (
  ctx: Ctx,
  input: { campaignId: string },
  deps: UncertainDeps,
): Promise<Result<CampaignUncertainView, AppError>> => {
  const tenantId = authorizeRequiredTenant(ctx, 'marketing:campaign:read');
  if (!tenantId.ok) return tenantId;
  const campaign = await deps.campaigns.findById(tenantId.value, input.campaignId);
  if (campaign === null) return err(notFound('Campaign was not found'));
  const policy = deps.policy ?? DEFAULT_MARKETING_UNCERTAIN_POLICY;
  const now = deps.clock.nowIso();
  const summary = await deps.marketingOutbox.uncertainSummary(tenantId.value, campaign.id, {
    quarantineBefore: minutesFrom(now, -policy.quarantineMinutes), subscriptionConfirmed: await subscriptionConfirmed(deps, tenantId.value),
  });
  return ok({
    open: summary.open,
    closed: summary.closed,
    byCause: summary.byCause,
    oldestUncertainAt: summary.oldestUncertainAt,
    autoCloseAt: summary.oldestUncertainAt === null ? null : minutesFrom(summary.oldestUncertainAt, policy.expiryMinutes),
    feedback: { subscriptionConfirmed: summary.subscriptionConfirmed, backlog: summary.feedbackBacklog, deadLetters: summary.deadLetters },
    retry: {
      eligible: summary.retryEligible,
      candidates: summary.retryCandidates,
      availableAt: summary.oldestCandidateAt === null ? null : minutesFrom(summary.oldestCandidateAt, policy.quarantineMinutes),
      blockedBy: marketingUncertainRetryGate(summary),
    },
  });
};

export const markCampaignUncertainNotSent = async (
  ctx: Ctx,
  input: CampaignUncertainNotSentInput,
  deps: UncertainDeps,
): Promise<Result<MarketingUncertainOutcome, AppError>> => {
  const tenantId = authorizeRequiredTenant(ctx, 'marketing:campaign:write');
  if (!tenantId.ok) return tenantId;
  const campaign = await deps.campaigns.findById(tenantId.value, input.campaignId);
  if (campaign === null) return err(notFound('Campaign was not found'));
  const outcome = await deps.marketingOutbox.markNotSent(tenantId.value, campaign.id, {
    expectedCount: input.expectedCount, actor: ctx.identity.userId, now: deps.clock.nowIso(),
  });
  return outcome.ok ? ok(outcome.value) : err(gateError(outcome.error));
};

export const retryCampaignUncertain = async (
  ctx: Ctx,
  input: CampaignUncertainRetryInput,
  deps: UncertainDeps & { scheduler: Pick<SchedulerPort, 'scheduleCampaignTick'> },
): Promise<Result<MarketingUncertainOutcome, AppError>> => {
  const tenantId = authorizeRequiredTenant(ctx, 'marketing:campaign:send');
  if (!tenantId.ok) return tenantId;
  if (!input.acknowledgeDuplicateRisk) return err(validation('Retry requires acknowledging the duplicate risk'));
  const campaign = await deps.campaigns.findById(tenantId.value, input.campaignId);
  if (campaign === null) return err(notFound('Campaign was not found'));
  const policy = deps.policy ?? DEFAULT_MARKETING_UNCERTAIN_POLICY;
  const now = deps.clock.nowIso();
  const outcome = await deps.marketingOutbox.retryUncertain(tenantId.value, campaign.id, {
    expectedCount: input.expectedCount, actor: ctx.identity.userId, now, quarantineBefore: minutesFrom(now, -policy.quarantineMinutes),
    subscriptionConfirmed: await subscriptionConfirmed(deps, tenantId.value),
  });
  if (!outcome.ok) return err(gateError(outcome.error));
  const scheduled = await deps.scheduler.scheduleCampaignTick(tenantId.value, campaign.id, now);
  return scheduled.ok ? ok(outcome.value) : scheduled;
};
