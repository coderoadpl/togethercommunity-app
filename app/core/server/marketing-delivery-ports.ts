export interface HtmlToText {
  convert(html: string): string;
}

export interface MarketingWaiter {
  wait(milliseconds: number): Promise<void>;
}

import type { AppError, Campaign, CampaignSend, EmailEvent, MarketingUncertainGate, MarketingUncertainRetryState, Result } from '#core/domain/index.js';
import type { MarketingOutbox } from '#core/domain/marketing-outbox.js';
import type { MarketingSnsInbox } from '#core/domain/marketing-sns-inbox.js';
import type { EffectiveEmailTransport, CampaignRepository, CampaignSendRepository, EmailEventRepository, EmailOutboxRepository, SuppressionRepository, TenantSesSettingsRepository, UnsubscribeTokenRepository } from './ports.js';

export interface MarketingOutboxRepository {
  enqueue(tenantId: string, row: MarketingOutbox): Promise<void>;
  claim(tenantId: string, input: { workerId: string; now: string; lockedUntil: string }): Promise<MarketingOutbox | null>;
  save(tenantId: string, row: MarketingOutbox): Promise<boolean>;
  recoverExpired(tenantId: string, now: string): Promise<number>;
  expireUncertain(tenantId: string, input: { now: string; cutoff: string; limit: number }): Promise<number>;
  listTenantIds(input?: { uncertainBefore?: string }): Promise<string[]>;
  purge(tenantId: string, before: string, now: string): Promise<number>;
  reconcile(tenantId: string, send: CampaignSend, event: EmailEvent): Promise<void>;
  uncertainSummary(tenantId: string, campaignId: string, input: MarketingUncertainScope): Promise<MarketingUncertainSummary>;
  markNotSent(tenantId: string, campaignId: string, input: MarketingUncertainAction): Promise<Result<MarketingUncertainOutcome, MarketingUncertainGate>>;
  retryUncertain(
    tenantId: string,
    campaignId: string,
    input: MarketingUncertainAction & MarketingUncertainScope,
  ): Promise<Result<MarketingUncertainOutcome, MarketingUncertainGate>>;
}

export interface MarketingUncertainScope {
  quarantineBefore: string;
  subscriptionConfirmed: boolean;
}

export interface MarketingUncertainAction {
  expectedCount: number;
  actor: string;
  now: string;
}

export interface MarketingUncertainOutcome {
  affected: number;
  remaining: number;
}

export interface MarketingUncertainSummary extends MarketingUncertainRetryState {
  campaignStatus: Campaign['status'] | null;
  open: number;
  closed: number;
  byCause: Record<string, number>;
  oldestUncertainAt: string | null;
  oldestCandidateAt: string | null;
}

export interface MarketingSnsInboxRepository {
  record(tenantId: string, row: MarketingSnsInbox): Promise<Result<MarketingSnsInbox, AppError>>;
  claim(tenantId: string, input: { workerId: string; now: string; lockedUntil: string }): Promise<MarketingSnsInbox | null>;
  readClaim(tenantId: string, claim: Pick<MarketingSnsInbox, 'id' | 'claimVersion'>): Promise<MarketingSnsInbox | null>;
  save(tenantId: string, row: MarketingSnsInbox): Promise<boolean>;
  list(tenantId: string): Promise<MarketingSnsInbox[]>;
  retry(tenantId: string, id: string, now: string, actor: string): Promise<boolean>;
  listTenantIds(): Promise<string[]>;
  purge(tenantId: string, before: string): Promise<number>;
}

export interface MarketingDeliveryRepos {
  emailTransport: EffectiveEmailTransport;
  marketingOutbox: MarketingOutboxRepository;
  snsInbox: MarketingSnsInboxRepository;
  sends: CampaignSendRepository;
  campaigns: CampaignRepository;
  events: EmailEventRepository;
  suppressions: SuppressionRepository;
  unsubscribes: UnsubscribeTokenRepository;
  sesSettings: TenantSesSettingsRepository;
  outbox: EmailOutboxRepository;
}

export interface MarketingDeliveryTransaction {
  run<T>(tenantId: string, operation: (repos: MarketingDeliveryRepos) => Promise<Result<T, AppError>>): Promise<Result<T, AppError>>;
}
