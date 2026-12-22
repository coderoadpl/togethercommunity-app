import { workspaceEmailTransport } from './email-transport-fake.js';
import { appError, err, marketingUncertainRetryGate, ok, type Campaign } from '#core/domain/index.js';
import type { MarketingOutbox } from '#core/domain/marketing-outbox.js';
import type { MarketingSnsInbox } from '#core/domain/marketing-sns-inbox.js';

import type { MarketingDeliveryRepos, MarketingDeliveryTransaction, MarketingOutboxRepository, MarketingSnsInboxRepository, MarketingUncertainAction, MarketingUncertainScope } from '../marketing-delivery-ports.js';

class InMemoryMarketingOutboxRepository implements MarketingOutboxRepository {
  readonly rows: MarketingOutbox[] = [];
  campaignStatus: Campaign['status'] | null = 'running';
  feedbackBacklog = 0;
  async enqueue(tenantId: string, row: MarketingOutbox) { this.rows.push(structuredClone({ ...row, tenantId })); }
  async claim(tenantId: string, input: { workerId: string; now: string; lockedUntil: string }) {
    const row = this.rows.find((item) => item.tenantId === tenantId && ['pending', 'retry'].includes(item.status) && item.nextAttemptAt <= input.now && (item.lockedUntil === null || item.lockedUntil <= input.now));
    if (row === undefined) return null;
    row.lockedBy = input.workerId; row.lockedUntil = input.lockedUntil; row.claimVersion += 1;
    return structuredClone(row);
  }
  async save(tenantId: string, row: MarketingOutbox) {
    const index = this.rows.findIndex((item) => item.tenantId === tenantId && item.id === row.id && item.claimVersion === row.claimVersion);
    if (index < 0) return false;
    this.rows[index] = structuredClone(row); return true;
  }
  async recoverExpired(tenantId: string, now: string) {
    let count = 0;
    for (const row of this.rows) if (row.tenantId === tenantId && row.status === 'dispatching' && row.lockedUntil !== null && row.lockedUntil <= now) {
      row.status = 'uncertain'; row.claimVersion += 1; row.lockedBy = null; row.lockedUntil = null; count += 1;
      row.uncertainAt = now; row.uncertainCause = 'lease_expired';
    }
    return count;
  }
  async expireUncertain(tenantId: string, input: { now: string; cutoff: string; limit: number }) {
    const due = this.rows.filter((row) => row.tenantId === tenantId && row.status === 'uncertain' && (row.uncertainAt ?? row.updatedAt) <= input.cutoff).slice(0, input.limit);
    for (const row of due) {
      Object.assign(row, { status: 'failed', resolution: 'expired', resolvedAt: input.now, resolvedBy: 'system', lastError: 'acceptance_unconfirmed', claimVersion: row.claimVersion + 1, updatedAt: input.now });
    }
    return due.length;
  }
  async listTenantIds() { return [...new Set(this.rows.map((row) => row.tenantId))]; }
  async uncertainSummary(tenantId: string, _campaignId: string, input: MarketingUncertainScope) {
    const open = this.rows.filter((row) => row.tenantId === tenantId && row.status === 'uncertain');
    const candidates = this.rows.filter((row) => row.tenantId === tenantId && this.isRetryCandidate(row));
    const byCause: Record<string, number> = {};
    for (const row of open) byCause[row.uncertainCause ?? 'unknown'] = (byCause[row.uncertainCause ?? 'unknown'] ?? 0) + 1;
    const oldest = (rows: MarketingOutbox[]) => rows.map((row) => row.uncertainAt).filter((at) => at !== null).sort()[0] ?? null;
    return {
      campaignStatus: this.campaignStatus, open: open.length,
      closed: this.rows.filter((row) => row.tenantId === tenantId && this.isClosed(row)).length,
      byCause, oldestUncertainAt: oldest(open), oldestCandidateAt: oldest(candidates),
      retryCandidates: candidates.length,
      retryEligible: candidates.filter((row) => row.uncertainAt !== null && row.uncertainAt <= input.quarantineBefore).length,
      subscriptionConfirmed: input.subscriptionConfirmed, feedbackBacklog: this.feedbackBacklog, deadLetters: 0,
    };
  }
  async markNotSent(tenantId: string, _campaignId: string, input: MarketingUncertainAction) {
    const open = this.rows.filter((row) => row.tenantId === tenantId && row.status === 'uncertain');
    if (open.length === 0) return err('none_eligible' as const);
    if (open.length !== input.expectedCount) return err('count_mismatch' as const);
    for (const row of open) Object.assign(row, { status: 'failed', resolution: 'operator_not_sent', resolvedAt: input.now, resolvedBy: input.actor, lastError: 'operator_not_sent', claimVersion: row.claimVersion + 1 });
    return ok({ affected: open.length, remaining: 0 });
  }
  async retryUncertain(tenantId: string, campaignId: string, input: MarketingUncertainAction & MarketingUncertainScope) {
    const summary = await this.uncertainSummary(tenantId, campaignId, input);
    const gate = marketingUncertainRetryGate(summary);
    if (gate !== null) return err(gate);
    if (summary.retryEligible !== input.expectedCount) return err('count_mismatch' as const);
    const eligible = this.rows.filter((row) => row.tenantId === tenantId && this.isRetryCandidate(row) && row.uncertainAt !== null && row.uncertainAt <= input.quarantineBefore);
    for (const row of eligible) Object.assign(row, {
      status: 'retry', resolution: 'operator_retry', resolvedAt: input.now, resolvedBy: input.actor, operatorRetries: row.operatorRetries + 1,
      transientFailures: 0, nextAttemptAt: input.now, claimVersion: row.claimVersion + 1, lastError: null,
    });
    return ok({ affected: eligible.length, remaining: this.rows.filter((row) => row.tenantId === tenantId && row.status === 'uncertain').length });
  }
  private isClosed(row: MarketingOutbox) { return row.status === 'failed' && (row.resolution === 'expired' || row.resolution === 'operator_not_sent'); }
  private isRetryCandidate(row: MarketingOutbox) {
    return (row.status === 'uncertain' || this.isClosed(row)) && row.operatorRetries === 0 && row.payload !== null && row.sesMessageId === null && row.uncertainAt !== null;
  }
  async purge(tenantId: string, before: string, now: string) {
    let count = 0;
    for (const row of this.rows) if (row.tenantId === tenantId && ['sent', 'failed', 'skipped'].includes(row.status) && row.updatedAt < before) {
      row.payload = null; row.payloadPurgedAt = now; count += 1;
    }
    return count;
  }
  async reconcile(tenantId: string, send: { id: string; sesMessageId: string | null }) {
    const row = this.rows.find((item) => item.tenantId === tenantId && item.campaignSendId === send.id);
    if (row !== undefined) { row.status = 'sent'; row.sesMessageId = send.sesMessageId; row.claimVersion += 1; row.resolution = 'feedback'; row.resolvedBy = 'system'; }
  }
}

class InMemoryMarketingSnsInboxRepository implements MarketingSnsInboxRepository {
  readonly rows: MarketingSnsInbox[] = [];
  async record(tenantId: string, row: MarketingSnsInbox) {
    const existing = this.rows.find((item) => item.tenantId === tenantId && item.topicArn === row.topicArn && item.snsMessageId === row.snsMessageId);
    if (existing !== undefined) return existing.bodySha256 === row.bodySha256 ? ok(structuredClone(existing)) : err(appError('conflict', 'Conflicting SNS content'));
    this.rows.push(structuredClone({ ...row, tenantId })); return ok(row);
  }
  async claim(tenantId: string, input: { workerId: string; now: string; lockedUntil: string }) {
    const row = this.rows.find((item) => item.tenantId === tenantId && ['pending', 'retry', 'processing'].includes(item.status) && item.nextAttemptAt <= input.now && (item.lockedUntil === null || item.lockedUntil <= input.now));
    if (row === undefined) return null;
    row.status = 'processing'; row.lockedBy = input.workerId; row.lockedUntil = input.lockedUntil; row.claimVersion += 1; row.attempts += 1;
    return structuredClone(row);
  }
  async readClaim(tenantId: string, claim: Pick<MarketingSnsInbox, 'id' | 'claimVersion'>) {
    return structuredClone(this.rows.find((row) => row.tenantId === tenantId && row.id === claim.id
      && row.claimVersion === claim.claimVersion && row.status === 'processing') ?? null);
  }
  async save(tenantId: string, row: MarketingSnsInbox) {
    const index = this.rows.findIndex((item) => item.tenantId === tenantId && item.id === row.id && item.claimVersion === row.claimVersion);
    if (index < 0) return false;
    this.rows[index] = structuredClone(row); return true;
  }
  async list(tenantId: string) { return structuredClone(this.rows.filter((row) => row.tenantId === tenantId)); }
  async retry(tenantId: string, id: string, now: string) {
    const row = this.rows.find((item) => item.tenantId === tenantId && item.id === id && ['retry', 'dead_letter'].includes(item.status));
    if (row === undefined) return false;
    row.status = 'retry'; row.nextAttemptAt = now; row.claimVersion += 1; return true;
  }
  async listTenantIds() { return [...new Set(this.rows.map((row) => row.tenantId))]; }
  async purge(tenantId: string, before: string) {
    let purged = 0;
    for (const row of this.rows) if (row.tenantId === tenantId && ['processed', 'ignored'].includes(row.status) && row.processedAt !== null && row.processedAt < before && row.rawBody !== null) { row.rawBody = null; purged += 1; }
    return purged;
  }
}

export const createInMemoryMarketingDelivery = (repos: () => Omit<MarketingDeliveryRepos, 'marketingOutbox' | 'snsInbox' | 'emailTransport'> & Partial<Pick<MarketingDeliveryRepos, 'emailTransport'>>) => {
  const marketingOutbox = new InMemoryMarketingOutboxRepository();
  const snsInbox = new InMemoryMarketingSnsInboxRepository();
  const delivery: MarketingDeliveryTransaction = { run: async (_tenantId, operation) => {
    const current = repos();
    return operation({ ...current, emailTransport: current.emailTransport ?? workspaceEmailTransport({ settings: current.sesSettings }), marketingOutbox, snsInbox });
  } };
  return { marketingOutbox, snsInbox, delivery };
};
