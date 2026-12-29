import { emailHasAmbiguousSend, EMAIL_TERMINAL_NEXT_ATTEMPT } from '#core/domain/email-send-failure.js';
import { AUTH_BEARING_EMAIL_KINDS, emailOutboxPayloadSchema, isRedactedAuthEmailKind } from '#core/domain/email-outbox.js';
import {
  EMAIL_USEFUL_AGE_MS_BY_KIND,
  consumeUnsubscribeToken,
  deriveCampaignResults,
  emailEventSchema,
  err,
  marketingMessageDto,
  normalizeEmail,
  notFound,
  ok,
  requiresConsentVersionBump,
  validation,
  type AppError,
  type AutomationIdempotencyKey,
  type Campaign,
  type CampaignEngagementStats,
  type CampaignResults,
  type CampaignSend,
  type MarketingMessageDto,
  type ConsentConfirmationToken,
  type ConsentDefinition,
  type ConsentDefinitionVersion,
  type ConsentDocumentRef,
  type ConsentDocumentVersionRef,
  type EmailLayout,
  type EmailEvent,
  type EmailEventMailKind,
  type MarketingConsent,
  type Result,
  type SesSendFailure,
  schedulerRunSchema,
  schedulerRunTenantSchema,
  type SchedulerRun,
  type SchedulerRunCampaignCounts,
  type SchedulerRunListQuery,
  type SchedulerRunTenant,
  snsWebhookDeliverySchema,
  snsWebhookDeliverySupersedes,
  type SnsWebhookDelivery,
  type Suppression,
  type TenantSesSettings,
  type TenantDocument,
  type TenantDocumentVersion,
  type UnsubscribeToken,
} from '#core/domain/index.js';

import type {
  AutomationIdempotencyRepository,
  CampaignContentChanges,
  CampaignReadState,
  CampaignRepository,
  CampaignTransitionChanges,
  CampaignSendRepository,
  ConsentConfirmationTokenRepository,
  ConsentDefinitionRepository,
  EmailLayoutRepository,
  EmailHmac,
  EmailEventRepository,
  MarketingConsentRepository,
  MarketingThrottleRepository,
  MarketingAudienceMember,
  MarketingAudienceRepository,
  EmailOutboxEnqueueInput,
  EmailOutboxItem,
  EmailOutboxRepository,
  SchedulerPort,
  SchedulerRunRepository,
  SesMarketingSender,
  SnsVerifier,
  SnsWebhookDeliveryRepository,
  SuppressionRepository,
  SesMaintenanceBackoffRepository,
  TenantSesQuota,
  TenantSesQuotaExpectation,
  TenantSesSettingsRepository,
  TenantDocumentRepository,
  UnsubscribeTokenRepository,
  VerifiedSnsEnvelope,
} from '../ports.js';
import { WORKSPACE_SES_STATE } from './email-transport-fake.js';

const sameTenant = <T extends { tenantId: string }>(tenantId: string, value: T): boolean =>
  value.tenantId === tenantId;

const schedulerRunCursor = (run: SchedulerRun): string =>
  `${encodeURIComponent(run.startedAt)}~${encodeURIComponent(run.id)}`;

export class InMemorySchedulerRunRepository implements SchedulerRunRepository {
  private readonly runs: SchedulerRun[] = [];
  private readonly tenants: SchedulerRunTenant[] = [];
  private readonly campaignsByRun = new Map<string, Map<string, SchedulerRunCampaignCounts>>();

  associateCampaign(runId: string, campaignId: string, counts: SchedulerRunCampaignCounts = { sent: 0, failed: 0, skipped: 0 }): void {
    const campaigns = this.campaignsByRun.get(runId) ?? new Map<string, SchedulerRunCampaignCounts>();
    campaigns.set(campaignId, structuredClone(counts));
    this.campaignsByRun.set(runId, campaigns);
  }

  async start(run: SchedulerRun): Promise<void> {
    if (this.runs.some((item) => item.id === run.id)) throw new Error('Scheduler run already exists');
    this.runs.push(structuredClone(schedulerRunSchema.parse(run)));
  }

  async finalize(runId: string, input: Parameters<SchedulerRunRepository['finalize']>[1]): Promise<SchedulerRun | null> {
    const index = this.runs.findIndex((run) => run.id === runId && run.status === 'running');
    if (index < 0) return null;
    const current = this.runs[index];
    if (current === undefined) return null;
    const finalized = schedulerRunSchema.parse({ ...current, ...input, tenants: undefined });
    this.runs[index] = finalized;
    this.tenants.push(...input.tenants.map((tenant) => structuredClone(schedulerRunTenantSchema.parse({ ...tenant, runId }))));
    return structuredClone(finalized);
  }

  async listPage(input: SchedulerRunListQuery): Promise<{ runs: SchedulerRun[]; nextCursor: string | null }> {
    return this.page(this.runs, input);
  }

  async getWithTenants(runId: string): Promise<{ run: SchedulerRun; tenants: SchedulerRunTenant[] } | null> {
    const run = this.runs.find((item) => item.id === runId);
    return run === undefined ? null : {
      run: structuredClone(run),
      tenants: structuredClone(this.tenants.filter((tenant) => tenant.runId === runId)),
    };
  }

  async getForTenant(tenantId: string, runId: string) {
    const run = this.runs.find((item) => item.id === runId);
    const tenant = this.tenants.find((item) => item.runId === runId && item.tenantId === tenantId);
    return run === undefined || tenant === undefined
      ? null
      : { run: structuredClone(run), tenant: structuredClone(tenant), campaignCounts: null };
  }

  async listForTenant(tenantId: string, input: SchedulerRunListQuery) {
    const tenantByRun = new Map(this.tenants
      .filter((tenant) => tenant.tenantId === tenantId)
      .map((tenant) => [tenant.runId, tenant]));
    const eligibleRuns = this.runs.filter((run) => {
      const tenant = tenantByRun.get(run.id);
      return tenant !== undefined && (input.includeIdle === true || run.kind !== 'marketing_tick' || run.status !== 'completed'
        || tenant.errors.length > 0 || tenant.batchSize > 0 || tenant.sent > 0 || tenant.failed > 0 || tenant.skipped > 0);
    });
    const page = this.page(eligibleRuns, input);
    const items: Array<{ run: SchedulerRun; tenant: SchedulerRunTenant; campaignCounts: SchedulerRunCampaignCounts | null }> = [];
    for (const run of page.runs) {
      const tenant = tenantByRun.get(run.id);
      if (tenant !== undefined) items.push({
        run,
        tenant: structuredClone(tenant),
        campaignCounts: input.campaignId === undefined
          ? null
          : structuredClone(this.campaignsByRun.get(run.id)?.get(input.campaignId) ?? { sent: 0, failed: 0, skipped: 0 }),
      });
    }
    return {
      items,
      nextCursor: page.nextCursor,
    };
  }

  async summarizeForTenant(tenantId: string, since: string) {
    const items = this.tenants
      .filter((tenant) => tenant.tenantId === tenantId)
      .flatMap((tenant) => {
        const run = this.runs.find((item) => item.id === tenant.runId);
        return run === undefined ? [] : [{ run, tenant }];
      })
      .sort((left, right) =>
        right.run.startedAt.localeCompare(left.run.startedAt) || right.run.id.localeCompare(left.run.id)
      );
    const recent = items.filter((item) => item.run.startedAt >= since);
    return {
      runsLast24Hours: recent.length,
      sentLast24Hours: recent.reduce((total, item) => total + item.tenant.sent, 0),
      failedLast24Hours: recent.reduce((total, item) => total + item.tenant.failed, 0),
      lastRun: items[0] === undefined ? null : structuredClone(items[0].run),
    };
  }

  async failStale(input: { startedBefore: string; finishedAt: string; error: string }): Promise<number> {
    let failed = 0;
    for (const [index, run] of this.runs.entries()) {
      if (run.status !== 'running' || run.startedAt >= input.startedBefore) continue;
      this.runs[index] = schedulerRunSchema.parse({
        ...run,
        status: 'failed',
        error: input.error,
        finishedAt: input.finishedAt,
        durationMs: Math.max(0, Date.parse(input.finishedAt) - Date.parse(run.startedAt)),
      });
      failed += 1;
    }
    return failed;
  }

  async purge(
    input: { runsBefore: string; idleRunsBefore: string },
    options: { batchSize: number; timeoutMs: number },
  ): Promise<{ purged: number; cancelled: boolean }> {
    const newestIds = new Set<string>();
    for (const run of this.runs) {
      const newest = this.runs
        .filter((candidate) => candidate.kind === run.kind)
        .sort((left, right) =>
          right.startedAt.localeCompare(left.startedAt) || right.id.localeCompare(left.id)
        )[0];
      if (newest !== undefined) newestIds.add(newest.id);
    }
    const removedIds = new Set(this.runs.filter((run) =>
      !newestIds.has(run.id)
      && run.startedAt < (run.idle ? input.idleRunsBefore : input.runsBefore)
    ).sort((left, right) =>
      left.startedAt.localeCompare(right.startedAt) || left.id.localeCompare(right.id)
    ).slice(0, options.batchSize).map((run) => run.id));
    for (let index = this.runs.length - 1; index >= 0; index -= 1) {
      const run = this.runs[index];
      if (run !== undefined && removedIds.has(run.id)) this.runs.splice(index, 1);
    }
    for (let index = this.tenants.length - 1; index >= 0; index -= 1) {
      const tenant = this.tenants[index];
      if (tenant !== undefined && removedIds.has(tenant.runId)) this.tenants.splice(index, 1);
    }
    return { purged: removedIds.size, cancelled: false };
  }

  private page(rows: SchedulerRun[], input: SchedulerRunListQuery): { runs: SchedulerRun[]; nextCursor: string | null } {
    const sorted = rows.filter((run) =>
      (input.kind === undefined || run.kind === input.kind)
      && (input.status === undefined || run.status === input.status)
      && (input.campaignId === undefined || this.campaignsByRun.get(run.id)?.has(input.campaignId) === true)
      && (input.since === undefined || run.startedAt >= input.since)
    ).sort((left, right) =>
      right.startedAt.localeCompare(left.startedAt) || right.id.localeCompare(left.id)
    );
    const [cursorStartedAt = '', cursorId = ''] = input.cursor === undefined
      ? []
      : input.cursor.split('~').map(decodeURIComponent);
    const filtered = input.cursor === undefined
      ? sorted
      : sorted.filter((run) =>
        run.startedAt < cursorStartedAt || (run.startedAt === cursorStartedAt && run.id < cursorId)
      );
    const page = filtered.slice(0, input.limit);
    const last = page.at(-1);
    return {
      runs: structuredClone(page),
      nextCursor: filtered.length > input.limit && last !== undefined ? schedulerRunCursor(last) : null,
    };
  }
}

export class InMemoryEmailEventRepository implements EmailEventRepository {
  private rows: EmailEvent[] = [];
  private readonly addresses = new Map<string, string>();
  private readonly marketingSendTimes = new Map<string, string>();

  associateEmail(
    tenantId: string,
    mailKind: EmailEventMailKind,
    refId: string,
    email: string,
    sentAt: string | null = null,
  ): void {
    this.addresses.set(`${tenantId}:${mailKind}:${refId}`, normalizeEmail(email));
    if (mailKind === 'marketing') {
      const key = `${tenantId}:${refId}`;
      if (sentAt === null) this.marketingSendTimes.delete(key);
      else this.marketingSendTimes.set(key, sentAt);
    }
  }

  async append(tenantId: string, event: EmailEvent): Promise<void> {
    if (!sameTenant(tenantId, event)) throw new Error('Tenant mismatch');
    if (this.rows.some((row) => row.id === event.id)) throw new Error('Email event repository is append-only');
    this.rows.push(structuredClone(event));
  }

  async purgeEngagement(tenantId: string, olderThan: string): Promise<number> {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => !(row.tenantId === tenantId
      && (row.type === 'opened' || row.type === 'clicked')
      && Date.parse(row.occurredAt) < Date.parse(olderThan)));
    return before - this.rows.length;
  }

  async scrubEngagementPayloads(tenantId: string, limit: number): Promise<number> {
    let changed = 0;
    for (const row of this.rows) {
      if (changed >= limit) break;
      if (row.tenantId !== tenantId || (row.type !== 'opened' && row.type !== 'clicked')
        || row.meta === null || !Object.hasOwn(row.meta, 'rawProviderPayload')) continue;
      delete row.meta['rawProviderPayload'];
      changed += 1;
    }
    return changed;
  }

  async listByRef(tenantId: string, mailKind: EmailEventMailKind, refId: string): Promise<EmailEvent[]> {
    return this.ordered(this.rows.filter((row) =>
      row.tenantId === tenantId && row.mailKind === mailKind && row.refId === refId
    ));
  }

  async listByEmailAcrossKinds(tenantId: string, email: string): Promise<EmailEvent[]> {
    const normalized = normalizeEmail(email);
    return this.ordered(this.rows.filter((row) =>
      row.tenantId === tenantId
      && this.addresses.get(`${tenantId}:${row.mailKind}:${row.refId}`) === normalized
    ));
  }

  async reputationCounts(tenantId: string, window: { since: string; until: string }) {
    const rows = this.rows.filter((row) =>
      row.tenantId === tenantId
      && row.mailKind === 'marketing'
      && row.occurredAt <= window.until
      && (() => {
        const sentAt = this.marketingSendTimes.get(`${tenantId}:${row.refId}`);
        return sentAt !== undefined && sentAt >= window.since && sentAt <= window.until;
      })()
    );
    const distinct = (predicate: (row: EmailEvent) => boolean): number =>
      new Set(rows.filter(predicate).map((row) => row.refId)).size;
    return {
      sends: new Set([...this.marketingSendTimes.entries()].flatMap(([key, sentAt]) =>
        key.startsWith(`${tenantId}:`) && sentAt >= window.since && sentAt <= window.until ? [key] : []
      )).size,
      hardBounces: distinct((row) => row.type === 'bounced' && row.meta.classification === 'hard'),
      complaints: distinct((row) => row.type === 'complained'),
    };
  }

  private ordered(rows: EmailEvent[]): EmailEvent[] {
    return [...rows].sort((left, right) =>
      left.occurredAt.localeCompare(right.occurredAt)
      || left.createdAt.localeCompare(right.createdAt)
    ).map((row) => structuredClone(row));
  }
}

export class InMemoryMarketingConsentRepository implements MarketingConsentRepository {
  private readonly rows: MarketingConsent[] = [];

  constructor(private readonly confirmations = new InMemoryConsentConfirmationTokenRepository()) {}

  snapshot(): MarketingConsent[] {
    return structuredClone(this.rows);
  }

  restore(rows: MarketingConsent[]): void {
    this.rows.splice(0, this.rows.length, ...structuredClone(rows));
  }

  async record(tenantId: string, consent: MarketingConsent, confirmation?: ConsentConfirmationToken): Promise<void> {
    if (!sameTenant(tenantId, consent)) throw new Error('Tenant mismatch');
    if (this.rows.some((row) => row.id === consent.id)) throw new Error('Consent repository is append-only');
    if (confirmation !== undefined) this.confirmations.add(tenantId, confirmation);
    this.rows.push(structuredClone(consent));
  }

  async listByEmail(tenantId: string, email: string, definitionId?: string): Promise<MarketingConsent[]> {
    const normalized = normalizeEmail(email);
    return this.rows
      .filter((row) => sameTenant(tenantId, row) && row.email === normalized && (definitionId === undefined || row.definitionId === definitionId))
      .map((row) => structuredClone(row));
  }

  async latestByEmail(tenantId: string, email: string, definitionId: string): Promise<MarketingConsent | null> {
    const rows = await this.listByEmail(tenantId, email, definitionId);
    return rows.reduce<MarketingConsent | null>(
      (latest, row) => latest === null || row.occurredAt >= latest.occurredAt ? row : latest,
      null,
    );
  }

  async findById(tenantId: string, consentId: string): Promise<MarketingConsent | null> {
    const found = this.rows.find((row) => row.tenantId === tenantId && row.id === consentId);
    return found === undefined ? null : structuredClone(found);
  }

  async purgeStalePending(tenantId: string, olderThan: string, doubleOptInDefinitionIds: string[]): Promise<number> {
    const pendingIds = new Set(this.rows
      .filter((row) => row.tenantId === tenantId && row.status === 'granted' && row.occurredAt < olderThan && doubleOptInDefinitionIds.includes(row.definitionId))
      .filter((row) => !this.confirmations.issuedSince(tenantId, row.id, olderThan))
      .filter((row) => !this.rows.some((later) => later.tenantId === tenantId && later.previousId === row.id))
      .map((row) => row.id));
    const retained = this.rows.filter((row) => !pendingIds.has(row.id));
    const removed = this.rows.length - retained.length;
    this.rows.splice(0, this.rows.length, ...retained);
    this.confirmations.removeForConsents(pendingIds);
    return removed;
  }
}

export class InMemoryConsentConfirmationTokenRepository implements ConsentConfirmationTokenRepository {
  readonly rows: ConsentConfirmationToken[] = [];

  issuedSince(tenantId: string, consentId: string, since: string): boolean {
    return this.rows.some((row) => row.tenantId === tenantId && row.marketingConsentRowId === consentId && row.createdAt >= since);
  }

  removeForConsents(consentIds: ReadonlySet<string>): void {
    const retained = this.rows.filter((row) => !consentIds.has(row.marketingConsentRowId));
    this.rows.splice(0, this.rows.length, ...retained);
  }

  add(tenantId: string, token: ConsentConfirmationToken): void {
    if (!sameTenant(tenantId, token) || this.rows.some((row) => row.token === token.token)) throw new Error('Token already exists');
    this.rows.push(structuredClone(token));
  }

  async create(tenantId: string, token: ConsentConfirmationToken): Promise<void> {
    this.add(tenantId, token);
  }

  async findByToken(tenantId: string, token: string): Promise<ConsentConfirmationToken | null> {
    const found = this.rows.find((row) => row.tenantId === tenantId && row.token === token);
    return found === undefined ? null : structuredClone(found);
  }

  async consume(tenantId: string, token: string, usedAt: string): Promise<ConsentConfirmationToken | null> {
    const found = this.rows.find((row) => row.tenantId === tenantId && row.token === token);
    if (found === undefined || found.usedAt !== null || found.expiresAt <= usedAt) return null;
    found.usedAt = usedAt;
    return structuredClone(found);
  }
}

export class InMemoryMarketingAudienceRepository implements MarketingAudienceRepository {
  afterFetch: ((rows: MarketingAudienceMember[]) => Promise<void>) | null = null;

  constructor(private readonly rows: MarketingAudienceMember[] = []) {}

  async snapshot(_tenantId: string, input: { productIds: string[] }): Promise<{ maxMemberId: string | null; count: number }> {
    const rows = this.rows
      .filter((row) => input.productIds.length === 0 || input.productIds.some((id) => row.productIds.includes(id)))
      .sort((left, right) => left.memberId.localeCompare(right.memberId));
    return { maxMemberId: rows.at(-1)?.memberId ?? null, count: rows.length };
  }

  async fetchEligibleBatch(_tenantId: string, input: {
    productIds: string[];
    afterMemberId: string | null;
    maxMemberId: string;
    limit: number;
  }): Promise<MarketingAudienceMember[]> {
    const fetched = this.rows
      .filter((row) => (input.afterMemberId === null || row.memberId > input.afterMemberId) && row.memberId <= input.maxMemberId)
      .filter((row) => input.productIds.length === 0 || input.productIds.some((id) => row.productIds.includes(id)))
      .sort((left, right) => left.memberId.localeCompare(right.memberId))
      .slice(0, input.limit)
      .map((row) => structuredClone(row));
    if (this.afterFetch !== null) await this.afterFetch(fetched);
    return fetched;
  }
}

export class InMemoryConsentDefinitionRepository implements ConsentDefinitionRepository {
  private readonly definitions: ConsentDefinition[] = [];
  private readonly versions: ConsentDefinitionVersion[] = [];

  constructor(private readonly documents = new InMemoryTenantDocumentRepository()) {}

  async create(tenantId: string, definition: ConsentDefinition, version: ConsentDefinitionVersion): Promise<void> {
    if (!sameTenant(tenantId, definition) || !sameTenant(tenantId, version)) throw new Error('Tenant mismatch');
    if (this.definitions.some((row) => row.id === definition.id)) throw new Error('Definition already exists');
    this.definitions.push(structuredClone(definition));
    this.appendVersion(tenantId, version);
  }

  async findById(tenantId: string, definitionId: string): Promise<ConsentDefinition | null> {
    const found = this.definitions.find((row) => sameTenant(tenantId, row) && row.id === definitionId);
    return found === undefined ? null : structuredClone(found);
  }

  async list(tenantId: string, status?: ConsentDefinition['status']): Promise<ConsentDefinition[]> {
    return this.definitions
      .filter((row) => sameTenant(tenantId, row) && (status === undefined || row.status === status))
      .map((row) => structuredClone(row));
  }

  async update(
    tenantId: string,
    definitionId: string,
    change: Pick<ConsentDefinition, 'doubleOptIn' | 'documentRef' | 'status' | 'updatedAt'> & { footerLabel: string | null },
    wording: Pick<ConsentDefinitionVersion, 'id' | 'label' | 'createdAt' | 'createdBy'>,
  ): Promise<Result<{ definition: ConsentDefinition; versions: ConsentDefinitionVersion[] }, AppError>> {
    const index = this.definitions.findIndex((row) => sameTenant(tenantId, row) && row.id === definitionId);
    const definition = this.definitions[index];
    if (definition === undefined) return err(notFound('Consent definition was not found'));
    const documentVersionRef = this.publishedDocumentVersionRef(tenantId, change.documentRef);
    if (documentVersionRef === null) return err(validation('Hosted consent document must be published'));
    const latest = this.versionsInOrder(tenantId, definitionId).at(-1);
    if (latest === undefined) return err(validation('Consent definition has no wording version'));
    const { doubleOptIn, footerLabel, documentRef, status, updatedAt } = structuredClone(change);
    const updated = { ...definition, doubleOptIn, footerLabel, documentRef, status, updatedAt };
    if (requiresConsentVersionBump(latest, { label: wording.label, documentVersionRef })) {
      this.appendVersion(tenantId, { ...wording, tenantId, definitionId, version: latest.version + 1, documentVersionRef });
    }
    this.definitions[index] = updated;
    return ok({ definition: structuredClone(updated), versions: structuredClone(this.versionsInOrder(tenantId, definitionId)) });
  }

  private publishedDocumentVersionRef(tenantId: string, documentRef: ConsentDocumentRef): ConsentDocumentVersionRef | null {
    if (documentRef.mode === 'url') return documentRef;
    const published = this.documents.latestPublishedVersion(tenantId, documentRef.documentId);
    return published === undefined ? null : { mode: 'hosted', documentVersionId: published.id };
  }

  private appendVersion(tenantId: string, version: ConsentDefinitionVersion): void {
    if (!sameTenant(tenantId, version)) throw new Error('Tenant mismatch');
    if (this.versions.some((row) => row.id === version.id || (
      row.tenantId === tenantId && row.definitionId === version.definitionId && row.version === version.version
    ))) throw new Error('Definition versions are append-only');
    this.versions.push(structuredClone(version));
  }

  private versionsInOrder(tenantId: string, definitionId: string): ConsentDefinitionVersion[] {
    return this.versions
      .filter((row) => sameTenant(tenantId, row) && row.definitionId === definitionId)
      .sort((left, right) => left.version - right.version);
  }

  async listVersions(tenantId: string, definitionId: string): Promise<ConsentDefinitionVersion[]> {
    return structuredClone(this.versionsInOrder(tenantId, definitionId));
  }
}

export const changeConsentDefinition = async (
  definitions: Pick<ConsentDefinitionRepository, 'findById' | 'listVersions' | 'update'>,
  tenantId: string,
  definitionId: string,
  change: Partial<Pick<ConsentDefinition, 'doubleOptIn' | 'footerLabel' | 'documentRef' | 'status' | 'updatedAt'>>,
): Promise<void> => {
  const definition = await definitions.findById(tenantId, definitionId);
  const wording = (await definitions.listVersions(tenantId, definitionId)).at(-1);
  if (definition === null || wording === undefined) throw new Error('Missing consent definition');
  const changed = { ...definition, ...change };
  const updated = await definitions.update(tenantId, definitionId, { ...changed, footerLabel: changed.footerLabel ?? null }, { ...wording, id: `${wording.id}-next` });
  if (!updated.ok) throw new Error(updated.error.message);
};

export class InMemoryTenantDocumentRepository implements TenantDocumentRepository {
  private readonly documents: TenantDocument[] = [];
  private readonly versions: TenantDocumentVersion[] = [];

  async create(tenantId: string, document: TenantDocument, draft: TenantDocumentVersion): Promise<void> {
    if (!sameTenant(tenantId, document) || !sameTenant(tenantId, draft) || draft.documentId !== document.id) {
      throw new Error('Tenant document mismatch');
    }
    if (this.documents.some((row) => row.id === document.id || row.tenantId === tenantId && row.slug === document.slug)) {
      throw new Error('Document already exists');
    }
    this.documents.push(structuredClone(document));
    this.versions.push(structuredClone(draft));
  }

  async findById(tenantId: string, documentId: string): Promise<TenantDocument | null> {
    const found = this.documents.find((row) => sameTenant(tenantId, row) && row.id === documentId);
    return found === undefined ? null : structuredClone(found);
  }

  async list(tenantId: string): Promise<TenantDocument[]> {
    return this.documents.filter((row) => sameTenant(tenantId, row)).map((row) => structuredClone(row));
  }

  private versionsInOrder(tenantId: string, documentId: string): TenantDocumentVersion[] {
    return this.versions
      .filter((row) => sameTenant(tenantId, row) && row.documentId === documentId)
      .sort((left, right) => left.version - right.version);
  }

  async listVersions(tenantId: string, documentId: string): Promise<TenantDocumentVersion[]> {
    return structuredClone(this.versionsInOrder(tenantId, documentId));
  }

  async saveDraft(
    tenantId: string,
    documentId: string,
    change: Pick<TenantDocument, 'title' | 'updatedAt'>,
    draft: Pick<TenantDocumentVersion, 'id' | 'content' | 'createdAt' | 'createdBy'>,
  ): Promise<TenantDocumentVersion | null> {
    const documentIndex = this.documents.findIndex((row) => sameTenant(tenantId, row) && row.id === documentId);
    const document = this.documents[documentIndex];
    if (document === undefined) return null;
    this.documents[documentIndex] = { ...document, title: change.title, updatedAt: change.updatedAt };
    const latest = this.versionsInOrder(tenantId, documentId).at(-1);
    if (latest?.publishedAt === null) {
      const updated = { ...latest, content: draft.content };
      this.versions[this.versions.indexOf(latest)] = updated;
      return structuredClone(updated);
    }
    const inserted = { ...draft, tenantId, documentId, version: (latest?.version ?? 0) + 1, publishedAt: null };
    this.versions.push(inserted);
    return structuredClone(inserted);
  }

  async publishDraft(tenantId: string, documentId: string, publishedAt: string): Promise<{ document: TenantDocument; version: TenantDocumentVersion } | null> {
    const documentIndex = this.documents.findIndex((row) => sameTenant(tenantId, row) && row.id === documentId);
    const versionIndex = this.versions.findIndex((row) =>
      sameTenant(tenantId, row) && row.documentId === documentId && row.publishedAt === null
    );
    const document = this.documents[documentIndex];
    const version = this.versions[versionIndex];
    if (document === undefined || version === undefined) return null;
    const publishedDocument = { ...document, status: 'published' as const, updatedAt: publishedAt };
    const publishedVersion = { ...version, publishedAt };
    this.documents[documentIndex] = publishedDocument;
    this.versions[versionIndex] = publishedVersion;
    return { document: structuredClone(publishedDocument), version: structuredClone(publishedVersion) };
  }

  latestPublishedVersion(tenantId: string, documentId: string): TenantDocumentVersion | undefined {
    return this.versions
      .filter((row) => sameTenant(tenantId, row) && row.documentId === documentId && row.publishedAt !== null)
      .sort((left, right) => left.version - right.version)
      .at(-1);
  }

  async findLatestPublished(tenantId: string, slug: string): Promise<{ document: TenantDocument; version: TenantDocumentVersion } | null> {
    const document = this.documents.find((row) => sameTenant(tenantId, row) && row.slug === slug);
    if (document === undefined) return null;
    const published = (await this.listVersions(tenantId, document.id)).filter((version) => version.publishedAt !== null).at(-1);
    return published === undefined ? null : { document: structuredClone(document), version: published };
  }

  async findPublishedVersionById(tenantId: string, versionId: string): Promise<{ document: TenantDocument; version: TenantDocumentVersion } | null> {
    const version = this.versions.find((row) =>
      sameTenant(tenantId, row) && row.id === versionId && row.publishedAt !== null
    );
    if (version === undefined) return null;
    const document = this.documents.find((row) =>
      sameTenant(tenantId, row) && row.id === version.documentId && row.status === 'published'
    );
    return document === undefined
      ? null
      : { document: structuredClone(document), version: structuredClone(version) };
  }

  async findPublishedVersion(tenantId: string, slug: string, version: number): Promise<{ document: TenantDocument; version: TenantDocumentVersion } | null> {
    const document = this.documents.find((row) => sameTenant(tenantId, row) && row.slug === slug);
    if (document === undefined) return null;
    const found = this.versions.find((row) =>
      sameTenant(tenantId, row) && row.documentId === document.id && row.version === version && row.publishedAt !== null
    );
    return found === undefined ? null : { document: structuredClone(document), version: structuredClone(found) };
  }
}

const sameAudienceSource = (campaign: Campaign, read: CampaignReadState): boolean =>
  campaign.consentDefinitionId === read.consentDefinitionId
  && JSON.stringify(campaign.audienceFilter) === JSON.stringify(read.audienceFilter);

export class InMemoryCampaignRepository implements CampaignRepository {
  async addDeliveryCounts(tenantId: string, campaignId: string, counts: { sent: number; failed: number; skipped?: number; errors?: number }): Promise<void> {
    const row = this.rows.find((item) => item.tenantId === tenantId && item.id === campaignId);
    if (row !== undefined) { row.skipped += counts.skipped ?? 0; row.sent += counts.sent; row.failed += counts.failed; row.errorCount = counts.sent > 0 ? 0 : row.errorCount + counts.failed + (counts.errors ?? 0); }
  }
  private readonly rows: Campaign[];
  private readonly runNumbers = new Map<string, number>();

  constructor(rows: Campaign[] = []) {
    this.rows = structuredClone(rows);
  }

  async create(tenantId: string, campaign: Campaign): Promise<void> {
    if (!sameTenant(tenantId, campaign)) throw new Error('Tenant mismatch');
    if (this.rows.some((row) => row.id === campaign.id)) throw new Error('Campaign already exists');
    this.rows.push(structuredClone(campaign));
  }

  async findById(tenantId: string, campaignId: string): Promise<Campaign | null> {
    const found = this.rows.find((row) => sameTenant(tenantId, row) && row.id === campaignId);
    return found === undefined ? null : structuredClone(found);
  }

  async list(tenantId: string): Promise<Campaign[]> {
    return this.rows.filter((row) => row.tenantId === tenantId).map((row) => structuredClone(row));
  }

  replaceStored(campaign: Campaign): void {
    const index = this.rows.findIndex((row) => sameTenant(campaign.tenantId, row) && row.id === campaign.id);
    if (index < 0) throw new Error('Campaign is not stored');
    this.rows[index] = structuredClone(campaign);
  }

  private stored(tenantId: string, campaignId: string, allows: (campaign: Campaign) => boolean): Campaign | undefined {
    return this.rows.find((row) => sameTenant(tenantId, row) && row.id === campaignId && allows(row));
  }

  async deleteDraft(tenantId: string, campaignId: string): Promise<boolean> {
    const campaign = this.stored(tenantId, campaignId, (row) => row.status === 'draft');
    if (campaign === undefined) return false;
    this.rows.splice(this.rows.indexOf(campaign), 1);
    return true;
  }

  async transition(tenantId: string, campaignId: string, read: CampaignReadState, changes: CampaignTransitionChanges): Promise<Campaign | null> {
    const campaign = this.stored(tenantId, campaignId, (row) =>
      row.status === read.status && row.audienceVersion === read.audienceVersion && row.sendAt === read.sendAt
      && this.runNumberOf(row.id) === read.runNumber
      && (changes.status !== 'scheduled' || sameAudienceSource(row, read)));
    if (campaign === undefined) return null;
    if (changes.status === 'running' && campaign.status !== 'running') this.runNumbers.set(campaign.id, this.runNumberOf(campaign.id) + 1);
    return structuredClone(Object.assign(campaign, structuredClone(changes)));
  }

  async updateContent(tenantId: string, campaignId: string, changes: CampaignContentChanges): Promise<Campaign | null> {
    const campaign = this.stored(tenantId, campaignId, (row) =>
      row.status === 'draft' || (changes.audience === undefined && row.status === 'scheduled' && row.audienceVersion === 1));
    return campaign === undefined ? null : structuredClone(Object.assign(campaign, structuredClone(changes)));
  }

  private runNumberOf(campaignId: string): number {
    return this.runNumbers.get(campaignId) ?? 0;
  }

  async findRunNumber(tenantId: string, campaignId: string): Promise<number | null> {
    return this.stored(tenantId, campaignId, () => true) === undefined ? null : this.runNumberOf(campaignId);
  }

  async pauseRunning(tenantId: string, campaignId: string, pausedReason: string, decidedFor: { workerId: string } | { runNumber: number }): Promise<void> {
    const leased = 'workerId' in decidedFor;
    const campaign = this.stored(tenantId, campaignId, (row) => row.status === 'running'
      && (leased ? row.lockedBy === decidedFor.workerId : this.runNumberOf(row.id) === decidedFor.runNumber));
    if (campaign === undefined) return;
    Object.assign(campaign, { status: 'paused', pausedReason, ...(leased ? { lockedBy: null, lockedUntil: null } : {}) });
  }

  async releaseLease(tenantId: string, campaignId: string, input: { workerId: string; lockedUntil: string }): Promise<boolean> {
    const campaign = this.stored(tenantId, campaignId, (row) => row.status === 'running' && row.lockedBy === input.workerId);
    if (campaign === undefined) return false;
    Object.assign(campaign, { lockedBy: null, lockedUntil: input.lockedUntil });
    return true;
  }

  async releaseStoppedLease(tenantId: string, campaignId: string, workerId: string): Promise<void> {
    const campaign = this.stored(tenantId, campaignId, (row) => row.status !== 'running' && row.lockedBy === workerId);
    if (campaign !== undefined) Object.assign(campaign, { lockedBy: null, lockedUntil: null });
  }

  async finish(tenantId: string, campaignId: string, input: { workerId: string; finishedAt: string }): Promise<boolean> {
    const campaign = this.stored(tenantId, campaignId, (row) => row.status === 'running' && row.lockedBy === input.workerId);
    if (campaign === undefined) return false;
    Object.assign(campaign, { status: 'finished', finishedAt: input.finishedAt, lockedBy: null, lockedUntil: null });
    return true;
  }

  async acquireLease(
    tenantId: string,
    campaignId: string,
    input: { workerId: string; now: string; lockedUntil: string },
  ): Promise<boolean> {
    const campaign = this.rows.find((row) => sameTenant(tenantId, row) && row.id === campaignId);
    if (campaign === undefined || campaign.status !== 'running' || (campaign.lockedUntil !== null && campaign.lockedUntil > input.now)) return false;
    campaign.lockedBy = input.workerId;
    campaign.lockedUntil = input.lockedUntil;
    return true;
  }

  async advanceCursor(
    tenantId: string,
    campaignId: string,
    input: { cursorMemberId?: string; cursorContactId?: string; skippedDelta?: number; sentDelta: number; failedDelta: number; lease?: { workerId: string; now: string } },
  ): Promise<Campaign | null> {
    const campaign = this.rows.find((row) => sameTenant(tenantId, row) && row.id === campaignId);
    if (campaign === undefined) return null;
    if (input.lease !== undefined && (campaign.lockedBy !== input.lease.workerId || campaign.status !== 'running' || campaign.lockedUntil === null || campaign.lockedUntil <= input.lease.now)) return null;
    if (input.cursorMemberId !== undefined) campaign.cursorMemberId = input.cursorMemberId;
    if (input.cursorContactId !== undefined) campaign.cursorContactId = input.cursorContactId;
    campaign.skipped += input.skippedDelta ?? 0;
    campaign.sent += input.sentDelta;
    campaign.failed += input.failedDelta;
    return structuredClone(campaign);
  }
}

export class InMemoryEmailLayoutRepository implements EmailLayoutRepository {
  private readonly rows: EmailLayout[] = [];

  constructor(rows: EmailLayout[] = []) {
    this.rows = structuredClone(rows);
  }

  async create(tenantId: string, layout: EmailLayout): Promise<void> {
    if (!sameTenant(tenantId, layout) || this.rows.some((row) => row.id === layout.id)) {
      throw new Error('Layout already exists');
    }
    this.rows.push(structuredClone(layout));
  }

  async findById(tenantId: string, layoutId: string): Promise<EmailLayout | null> {
    const found = this.rows.find((row) => sameTenant(tenantId, row) && row.id === layoutId);
    return found === undefined ? null : structuredClone(found);
  }

  async list(tenantId: string): Promise<EmailLayout[]> {
    return this.rows.filter((row) => sameTenant(tenantId, row)).map((row) => structuredClone(row));
  }

  async update(tenantId: string, layout: EmailLayout): Promise<EmailLayout | null> {
    const index = this.rows.findIndex((row) => sameTenant(tenantId, row) && row.id === layout.id);
    if (index < 0 || !sameTenant(tenantId, layout)) return null;
    this.rows[index] = structuredClone(layout);
    return structuredClone(layout);
  }
}

export class InMemoryCampaignSendRepository implements CampaignSendRepository {
  async results(tenantId: string, campaignIds: string[]): Promise<Map<string, CampaignResults>> {
    return new Map(campaignIds.map((id) => [id, deriveCampaignResults(
      this.rows.filter((row) => row.tenantId === tenantId && row.campaignId === id),
    )]));
  }

  async progressStats(tenantId: string, campaignIds: string[]): Promise<Map<string, { queued: number; unresolved: number }>> {
    return new Map(campaignIds.map((id) => [id, {
      queued: this.rows.filter((row) => row.tenantId === tenantId && row.campaignId === id && (row.status === 'pending' || row.status === 'sending')).length,
      unresolved: 0,
    }]));
  }

  private readonly rows: CampaignSend[] = [];
  afterClaim: ((send: CampaignSend) => Promise<void>) | null = null;
  renderedBodiesAgedOut = 0;

  constructor(private readonly events?: InMemoryEmailEventRepository) {}

  async claimRecipient(tenantId: string, send: CampaignSend, events: EmailEvent[] = []): Promise<boolean> {
    if (!sameTenant(tenantId, send) || this.rows.some((row) => row.id === send.id)) return false;
    if (send.source === 'broadcast' && send.campaignId !== null && this.rows.some((row) =>
      row.source === 'broadcast' &&
      row.tenantId === tenantId && row.campaignId === send.campaignId &&
      (row.email === normalizeEmail(send.email) || (send.contactId != null && row.contactId === send.contactId))
    )) return false;
    this.rows.push(structuredClone(send));
    if (this.events !== undefined) {
      this.events.associateEmail(tenantId, 'marketing', send.id, send.email, send.sentAt);
      for (const event of events) await this.events.append(tenantId, event);
    }
    if (this.afterClaim !== null) await this.afterClaim(structuredClone(send));
    return true;
  }

  async findById(tenantId: string, sendId: string): Promise<CampaignSend | null> {
    const found = this.rows.find((row) => sameTenant(tenantId, row) && row.id === sendId);
    return found === undefined ? null : structuredClone(found);
  }

  async isErasedForDispatch(tenantId: string, sendId: string): Promise<boolean> {
    return !this.rows.some((row) => sameTenant(tenantId, row) && row.id === sendId);
  }

  async findForApi(tenantId: string, sendId: string): Promise<MarketingMessageDto | null> {
    const send = await this.findById(tenantId, sendId);
    return send === null ? null : marketingMessageDto(send);
  }

  async recordPreparation(tenantId: string, sendId: string, preparation: { unsubscribeTokenId: string; subject?: string }, events: EmailEvent[] = []): Promise<void> {
    const row = this.rows.find((item) => sameTenant(tenantId, item) && item.id === sendId);
    if (row === undefined) return;
    row.unsubscribeTokenId = preparation.unsubscribeTokenId;
    if (preparation.subject !== undefined) row.subject = preparation.subject;
    if (this.events !== undefined) for (const event of events) await this.events.append(tenantId, event);
  }

  async update(tenantId: string, send: CampaignSend, events: EmailEvent[] = []): Promise<CampaignSend | null> {
    const index = this.rows.findIndex((row) => sameTenant(tenantId, row) && row.id === send.id);
    if (index < 0 || !sameTenant(tenantId, send)) return null;
    if (send.sesMessageId !== null && this.rows.some((row, rowIndex) =>
      rowIndex !== index && row.sesMessageId === send.sesMessageId
    )) throw new Error('SES message id must be unique');
    const current = this.rows[index];
    if (current === undefined) return null;
    const { status, skipReason, sesMessageId, sentAt, deliveryStatus, deliveryOccurredAt } = send;
    Object.assign(current, { status, skipReason, sesMessageId, sentAt, deliveryStatus, deliveryOccurredAt });
    if (this.events !== undefined) {
      this.events.associateEmail(tenantId, 'marketing', current.id, current.email, current.sentAt);
      for (const event of events) await this.events.append(tenantId, event);
    }
    return structuredClone(current);
  }

  async correlateBySesMessageId(tenantId: string, sesMessageId: string): Promise<CampaignSend | null> {
    const found = this.rows.find((row) => sameTenant(tenantId, row) && row.sesMessageId === sesMessageId);
    return found === undefined ? null : structuredClone(found);
  }

  async listByCampaign(tenantId: string, campaignId: string): Promise<CampaignSend[]> {
    return this.rows
      .filter((row) => sameTenant(tenantId, row) && row.campaignId === campaignId)
      .map((row) => structuredClone(row));
  }

  async listAll(tenantId: string): Promise<CampaignSend[]> {
    return this.rows.filter((row) => row.tenantId === tenantId).map((row) => structuredClone(row));
  }

  async engagementStats(
    tenantId: string,
    campaignIds: string[],
  ): Promise<Map<string, CampaignEngagementStats>> {
    const stats = new Map<string, CampaignEngagementStats>();
    if (this.events === undefined) return stats;
    for (const campaignId of campaignIds) {
      const campaignRows = this.rows.filter((row) => row.tenantId === tenantId && row.campaignId === campaignId);
      const events = (await Promise.all(campaignRows.map((row) =>
        this.events?.listByRef(tenantId, 'marketing', row.id) ?? []
      ))).flat();
      const opened = events.filter((event) => event.type === 'opened');
      const clicked = events.filter((event) => event.type === 'clicked');
      stats.set(campaignId, {
        uniqueOpens: new Set(opened.map((event) => event.refId)).size,
        totalOpens: opened.length,
        uniqueClicks: new Set(clicked.map((event) => event.refId)).size,
        totalClicks: clicked.length,
      });
    }
    return stats;
  }

  async listPage(tenantId: string, query: {
    campaignId?: string;
    email?: string;
    status?: CampaignSend['status'];
    cursor?: string;
    limit: number;
  }): Promise<{ sends: MarketingMessageDto[]; nextCursor: string | null }> {
    const rows = this.rows.filter((row) => row.tenantId === tenantId
      && (query.campaignId === undefined || row.campaignId === query.campaignId)
      && (query.email === undefined || row.email === normalizeEmail(query.email))
      && (query.status === undefined || row.status === query.status)
      && (query.cursor === undefined || row.id > query.cursor))
      .sort((left, right) => left.id.localeCompare(right.id));
    return {
      sends: rows.slice(0, query.limit).map((row) => marketingMessageDto(row)),
      nextCursor: rows.length > query.limit ? rows[query.limit - 1]?.id ?? null : null,
    };
  }

  async hasPendingByCampaign(tenantId: string, campaignId: string): Promise<boolean> {
    return this.rows.some((row) => row.tenantId === tenantId && row.campaignId === campaignId && (row.status === 'pending' || row.status === 'sending'));
  }

  async pseudonymizeMember(tenantId: string, input: { memberId: string; email: string; tombstoneEmail: string }): Promise<number> {
    let changed = 0;
    for (const row of this.rows) {
      if (row.tenantId === tenantId && row.memberId === input.memberId && row.email === normalizeEmail(input.email)) {
        row.memberId = null;
        row.email = normalizeEmail(input.tombstoneEmail);
        changed += 1;
      }
    }
    return changed;
  }

  async ageOutRenderedBodies(): Promise<number> {
    return this.renderedBodiesAgedOut;
  }
}

export class InMemorySuppressionRepository implements SuppressionRepository {
  private readonly rows: Suppression[] = [];

  constructor(private readonly events?: InMemoryEmailEventRepository) {}

  async record(tenantId: string, suppression: Suppression, event?: EmailEvent): Promise<boolean> {
    if (!sameTenant(tenantId, suppression) || !this.write(suppression)) return false;
    if (event !== undefined && this.events !== undefined) await this.events.append(tenantId, event);
    return true;
  }

  private write(input: Suppression): boolean {
    const taken = this.rows.some((row) => row.tenantId === input.tenantId && row.id === input.id);
    const erased = this.rows.some((row) => row.tenantId === input.tenantId && row.emailHmac === input.emailHmac && row.reason === 'erasure');
    const suppression = erased ? { ...input, email: null, meta: null, sourceRef: input.reason === 'manual' ? null : input.sourceRef } : input;
    if (suppression.liftedAt !== null) {
      if (taken) return false;
      this.rows.push(structuredClone(suppression));
      return true;
    }
    const activeIndex = this.rows.findIndex((row) => row.tenantId === suppression.tenantId && row.emailHmac === suppression.emailHmac && row.liftedAt === null);
    const active = this.rows[activeIndex];
    const deliveryBlock = suppression.reason === 'complaint' || suppression.reason === 'hard_bounce';
    if (active === undefined) {
      if (taken) return false;
      this.rows.push(structuredClone(suppression));
    } else if (active.reason === 'erasure' && deliveryBlock) {
      if (taken) throw new Error('Erasure suppression has no active replacement');
      this.rows[activeIndex] = { ...active, liftedAt: suppression.createdAt, liftedBy: 'system:erasure' };
      this.rows.push({ ...suppression, email: null, meta: null });
    } else {
      const upgradeable = active.reason === 'manual' || active.reason === 'unsubscribe_global'
        || (active.reason === 'hard_bounce' && suppression.reason === 'complaint');
      if (!upgradeable || (!deliveryBlock && suppression.reason !== 'erasure')) return false;
      this.rows[activeIndex] = {
        ...active,
        email: suppression.email,
        reason: suppression.reason,
        sourceRef: suppression.sourceRef,
        meta: structuredClone(suppression.meta),
        createdAt: suppression.createdAt,
      };
    }
    return true;
  }

  async findActive(tenantId: string, emailHmac: string): Promise<Suppression | null> {
    const found = this.rows.find((row) => sameTenant(tenantId, row) && row.emailHmac === emailHmac && row.liftedAt === null);
    return found === undefined ? null : structuredClone(found);
  }

  async isErased(tenantId: string, input: { email: string; emailHmac: string }): Promise<boolean> {
    return this.rows.some((row) => sameTenant(tenantId, row) && row.emailHmac === input.emailHmac && row.reason === 'erasure');
  }

  async isSuppressed(tenantId: string, emailHmac: string): Promise<boolean> {
    return (await this.findActive(tenantId, emailHmac)) !== null;
  }

  async lift(tenantId: string, suppression: Suppression): Promise<Suppression | null> {
    if (suppression.reason === 'complaint' || suppression.liftedAt === null || suppression.liftedBy === null) return null;
    const index = this.rows.findIndex((row) => sameTenant(tenantId, row) && row.id === suppression.id
      && row.liftedAt === null && row.reason === suppression.reason);
    const active = this.rows[index];
    if (active === undefined) return null;
    const lifted = { ...active, liftedAt: suppression.liftedAt, liftedBy: suppression.liftedBy };
    this.rows[index] = lifted;
    return structuredClone(lifted);
  }

  async findById(tenantId: string, suppressionId: string): Promise<Suppression | null> {
    const found = this.rows.find((row) => row.tenantId === tenantId && row.id === suppressionId);
    return found === undefined ? null : structuredClone(found);
  }

  async list(tenantId: string, query: { emailHmac?: string; cursor?: string; limit: number }): Promise<{ suppressions: Suppression[]; nextCursor: string | null }> {
    const rows = this.rows.filter((row) => row.tenantId === tenantId
      && (query.emailHmac === undefined || row.emailHmac === query.emailHmac)
      && (query.cursor === undefined || row.id > query.cursor))
      .sort((left, right) => left.id.localeCompare(right.id));
    return {
      suppressions: rows.slice(0, query.limit).map((row) => structuredClone(row)),
      nextCursor: rows.length > query.limit ? rows[query.limit - 1]?.id ?? null : null,
    };
  }
}

const dispatchableFakeEmail = (row: EmailOutboxItem): boolean => !(typeof row.payload === 'object' && row.payload !== null
  && 'kind' in row.payload && typeof row.payload.kind === 'string' && isRedactedAuthEmailKind(row.payload.kind));

const authBearingFakeEmail = (row: EmailOutboxItem): boolean => {
  const payload = row.payload;
  return typeof payload === 'object' && payload !== null && 'kind' in payload
    && AUTH_BEARING_EMAIL_KINDS.some((kind) => kind === payload.kind);
};

export interface InMemoryEmailOutboxItem extends EmailOutboxItem {
  nextAttemptAt: string;
  status: 'queued' | 'sending' | 'sent' | 'failed';
}

export class InMemoryEmailOutboxRepository implements EmailOutboxRepository {
  readonly items: InMemoryEmailOutboxItem[] = [];

  constructor(
    readonly events = new InMemoryEmailEventRepository(),
    private readonly attemptsCap = 3,
  ) {}

  async enqueue(input: EmailOutboxEnqueueInput): Promise<Result<{ id: string }, AppError>> {
    this.items.push({
      id: input.id, tenantId: input.tenantId, to: input.to, payload: structuredClone(input.payload),
      attempts: 0,
      cleanThroughAttempt: null,
      createdAt: input.now,
      nextAttemptAt: input.now,
      status: 'queued',
      sesMessageId: null,
      transport: null,
      deliveryStatus: null,
      deliveryOccurredAt: null,
      sourceApp: input.sourceApp ?? null,
      tenantTransportRequired: input.tenantTransportRequired ?? false,
    });
    if (input.tenantId !== null) {
      this.events.associateEmail(input.tenantId, 'transactional', input.id, input.to);
      await this.events.append(input.tenantId, emailEventSchema.parse({
        id: `${input.id}:queued`,
        tenantId: input.tenantId,
        mailKind: 'transactional',
        refId: input.id,
        type: 'queued',
        occurredAt: input.now,
        meta: null,
        createdAt: input.now,
      }));
    }
    return ok({ id: input.id });
  }

  async deferTenant(tenantId: string, input: { now: string; nextAttemptAt: string; attemptsCap: number; tenantTransportRequired?: boolean }): Promise<void> {
    for (const row of this.items) if (row.tenantId === tenantId && dispatchableFakeEmail(row) && !authBearingFakeEmail(row) && row.nextAttemptAt <= input.now && row.attempts < 2_147_483_647
      && (input.tenantTransportRequired === undefined || row.tenantTransportRequired === input.tenantTransportRequired)
      && (row.status === 'queued' || (row.status === 'failed' && row.attempts < input.attemptsCap && row.nextAttemptAt < EMAIL_TERMINAL_NEXT_ATTEMPT))) {
      const payload = row.payload;
      const kind = emailOutboxPayloadSchema.options.map((option) => option.shape.kind.value)
        .find((kind) => typeof payload === 'object' && payload !== null && 'kind' in payload && payload.kind === kind);
      if (kind === undefined) continue;
      const deadline = Date.parse(row.createdAt ?? input.now) + EMAIL_USEFUL_AGE_MS_BY_KIND[kind];
      if (Date.parse(input.now) >= deadline) continue;
      if (row.status === 'failed') row.cleanThroughAttempt = null;
      row.status = 'queued';
      row.nextAttemptAt = new Date(Math.min(deadline, Date.parse(input.nextAttemptAt))).toISOString();
    }
  }

  async claimBatch(input: Parameters<EmailOutboxRepository['claimBatch']>[0]): Promise<Result<EmailOutboxItem[], AppError>> {
    const recovered = this.items.filter((row) => row.status === 'sending' && Date.parse(row.nextAttemptAt) < Date.parse(input.now) - 900_000)
      .sort((left, right) => left.nextAttemptAt.localeCompare(right.nextAttemptAt) || left.id.localeCompare(right.id)).slice(0, input.limit);
    for (const row of recovered) {
      row.attempts += 1;
      row.cleanThroughAttempt = null;
      row.status = 'queued';
      row.nextAttemptAt = input.now;
    }
    const recoveredCapped = recovered.filter((row) => row.attempts >= input.attemptsCap || row.attempts >= 2_147_483_646);
    const capped = [...recoveredCapped, ...this.items.filter((row) => !recoveredCapped.includes(row) && row.status === 'queued' && dispatchableFakeEmail(row) && row.attempts < 2_147_483_647
      && (row.attempts >= 2_147_483_646 || row.attempts >= input.attemptsCap && emailHasAmbiguousSend(row.attempts, row.cleanThroughAttempt)))
      .sort((left, right) => left.id.localeCompare(right.id)).slice(0, input.limit - recoveredCapped.length)];
    for (const row of capped) {
      row.status = 'failed'; row.nextAttemptAt = EMAIL_TERMINAL_NEXT_ATTEMPT; row.cleanThroughAttempt = null;
      if (row.tenantId !== null) await this.events.append(row.tenantId, emailEventSchema.parse({
        id: `${row.id}:failed:${String(row.attempts)}:cap`, tenantId: row.tenantId, mailKind: 'transactional', refId: row.id,
        type: 'failed', occurredAt: input.now, createdAt: input.now,
        meta: { error: 'Email outbox ambiguous attempt budget exhausted', errorCode: 'internal', attempt: row.attempts,
          reason: 'attempts_cap', retryable: false, runId: input.runId },
      }));
    }
    for (const row of capped) input.onTerminal?.({ id: row.id, attempts: row.attempts });
    const claimed = this.items.filter((row) => dispatchableFakeEmail(row) && row.attempts < 2_147_483_646 && row.nextAttemptAt <= input.now
      && !input.excludedIds?.includes(row.id) && (authBearingFakeEmail(row) || !(input.excludedRoutes ?? []).some((route) => row.tenantId === route.tenantId
        && (route.tenantTransportRequired === undefined || row.tenantTransportRequired === route.tenantTransportRequired)))
      && (row.status === 'queued' && (!emailHasAmbiguousSend(row.attempts, row.cleanThroughAttempt) || row.attempts < input.attemptsCap)
        || row.status === 'failed' && row.attempts < input.attemptsCap && row.nextAttemptAt < EMAIL_TERMINAL_NEXT_ATTEMPT))
      .sort((left, right) => left.nextAttemptAt.localeCompare(right.nextAttemptAt) || (left.createdAt ?? '').localeCompare(right.createdAt ?? '') || left.id.localeCompare(right.id))
      .slice(0, input.limit);
    const items = claimed.map((row) => ({ ...structuredClone(row), cleanThroughAttempt: row.status === 'failed' ? null : row.cleanThroughAttempt ?? null }));
    for (const row of claimed) {
      const retry = row.attempts > 0;
      row.status = 'sending';
      row.nextAttemptAt = input.now;
      row.cleanThroughAttempt = null;
      if (row.tenantId !== null) {
        if (retry) {
          await this.events.append(row.tenantId, emailEventSchema.parse({
            id: `${row.id}:retried:${String(row.attempts)}`,
            tenantId: row.tenantId,
            mailKind: 'transactional',
            refId: row.id,
            type: 'retried',
            occurredAt: input.now,
            meta: { attempt: row.attempts + 1, runId: input.runId },
            createdAt: input.now,
          }));
        }
        await this.events.append(row.tenantId, emailEventSchema.parse({
          id: `${row.id}:claimed:${String(row.attempts)}`,
          tenantId: row.tenantId,
          mailKind: 'transactional',
          refId: row.id,
          type: 'claimed',
          occurredAt: input.now,
          meta: { attempt: row.attempts + 1, runId: input.runId },
          createdAt: input.now,
        }));
      }
    }
    return ok(items);
  }

  async markSent(input: Parameters<EmailOutboxRepository['markSent']>[0]): Promise<Result<void, AppError>> {
    const found = this.items.find((row) => row.id === input.id);
    if (found !== undefined) {
      if (found.status === 'sending' && found.attempts === input.claimedAttempts && input.cleanThroughAttempt !== undefined) found.cleanThroughAttempt = input.cleanThroughAttempt;
      found.status = 'sent';
      found.sesMessageId = input.sesMessageId;
      found.transport = input.transport;
      if (found.tenantId !== null) {
        await this.events.append(found.tenantId, emailEventSchema.parse({
          id: `${found.id}:accepted`,
          tenantId: found.tenantId,
          mailKind: 'transactional',
          refId: found.id,
          type: 'accepted',
          occurredAt: input.sentAt,
          meta: { sesMessageId: input.sesMessageId, transport: input.transport, runId: input.runId },
          createdAt: input.sentAt,
        }));
      }
    }
    return ok(undefined);
  }

  async markFailed(input: Parameters<EmailOutboxRepository['markFailed']>[0]): Promise<Result<{ applied: boolean; redacted: boolean; firstBlocked?: boolean }, AppError>> {
    const found = this.items.find((row) => row.id === input.id);
    if (found === undefined || found.status !== 'sending' || found.attempts !== input.attempts - 1) return ok({ applied: false, redacted: true });
    const priorEvents = found.tenantId === null ? [] : await this.events.listByRef(found.tenantId, 'transactional', found.id);
    if (found.status !== 'sending' || found.attempts !== input.attempts - 1) return ok({ applied: false, redacted: true });
    const firstBlocked = input.failureKind === 'blocked' && (found.tenantId === null ? input.attempts === 1
      : !priorEvents.some((event) => event.type === 'failed' && event.meta['failureKind'] === 'blocked'));
    found.status = input.retryable === true ? 'queued' : 'failed';
    found.attempts = input.attempts;
    found.nextAttemptAt = input.nextAttemptAt;
    if (input.cleanThroughAttempt !== undefined) found.cleanThroughAttempt = input.cleanThroughAttempt;
    if (input.transport !== null) found.transport = input.transport;
    if (found.tenantId !== null) {
      await this.events.append(found.tenantId, emailEventSchema.parse({
        id: `${found.id}:failed:${String(input.attempts)}`,
        tenantId: found.tenantId,
        mailKind: 'transactional',
        refId: found.id,
        type: 'failed',
        occurredAt: input.failedAt,
        meta: {
          error: input.error,
          errorCode: input.errorCode,
          ...(input.failureKind === undefined ? {} : { failureKind: input.failureKind }),
          retryable: input.retryable === true,
          attempt: input.attempts,
          ...(input.transport === null ? {} : { transport: input.transport }),
          runId: input.runId,
        },
        createdAt: input.failedAt,
      }));
    }
    return ok({ applied: true, redacted: false, firstBlocked });
  }

  async correlateBySesMessageId(tenantId: string, sesMessageId: string): Promise<EmailOutboxItem | null> {
    const found = this.items.find((row) => row.tenantId === tenantId && row.sesMessageId === sesMessageId);
    return found === undefined ? null : structuredClone(found);
  }

  async markDelivery(input: {
    tenantId: string;
    id: string;
    status: 'delivered' | 'bounced' | 'complained';
    occurredAt: string;
    event: EmailEvent;
  }): Promise<Result<void, AppError>> {
    const found = this.items.find((row) => row.tenantId === input.tenantId && row.id === input.id);
    if (found !== undefined) {
      found.deliveryStatus = input.status;
      found.deliveryOccurredAt = input.occurredAt;
      await this.events.append(input.tenantId, input.event);
    }
    return ok(undefined);
  }

  async hasPendingForTenant(tenantId: string): Promise<boolean> {
    return this.items.some(
      (row) =>
        row.tenantId === tenantId && dispatchableFakeEmail(row) &&
        (row.status === 'queued' ||
          row.status === 'sending' ||
          (row.status === 'failed' && row.attempts < this.attemptsCap && row.nextAttemptAt < EMAIL_TERMINAL_NEXT_ATTEMPT)),
    );
  }
}

export class InMemoryUnsubscribeTokenRepository implements UnsubscribeTokenRepository {
  private readonly rows: UnsubscribeToken[] = [];

  constructor(private readonly events?: InMemoryEmailEventRepository) {}

  async create(tenantId: string, token: UnsubscribeToken): Promise<void> {
    if (!sameTenant(tenantId, token)) throw new Error('Tenant mismatch');
    if (this.rows.some((row) => row.id === token.id || row.token === token.token)) throw new Error('Token already exists');
    this.rows.push(structuredClone(token));
  }

  async findByToken(tenantId: string, token: string): Promise<UnsubscribeToken | null> {
    const found = this.rows.find((row) => sameTenant(tenantId, row) && row.token === token);
    return found === undefined ? null : structuredClone(found);
  }

  async consume(tenantId: string, token: string, usedAt: string, event?: EmailEvent): Promise<{ token: UnsubscribeToken; newlyUsed: boolean } | null> {
    const index = this.rows.findIndex((row) => sameTenant(tenantId, row) && row.token === token);
    if (index < 0) return null;
    const current = this.rows[index];
    if (current === undefined) return null;
    const consumed = consumeUnsubscribeToken(current, usedAt);
    if (!consumed.ok) return null;
    this.rows[index] = consumed.value.token;
    if (consumed.value.newlyUsed && event !== undefined && this.events !== undefined) {
      await this.events.append(tenantId, event);
    }
    return { token: structuredClone(consumed.value.token), newlyUsed: consumed.value.newlyUsed };
  }
}

export class InMemorySnsWebhookDeliveryRepository implements SnsWebhookDeliveryRepository {
  private readonly rows = new Map<string, SnsWebhookDelivery>();

  async findByTenant(tenantId: string): Promise<SnsWebhookDelivery | null> {
    return this.rows.get(tenantId) ?? null;
  }

  async record(tenantId: string, delivery: SnsWebhookDelivery): Promise<void> {
    const parsed = snsWebhookDeliverySchema.parse({ ...delivery, tenantId });
    if (!snsWebhookDeliverySupersedes(this.rows.get(tenantId) ?? null, parsed)) return;
    this.rows.set(tenantId, parsed);
  }
}

export class InMemoryTenantSesSettingsRepository implements TenantSesSettingsRepository {
  private readonly rows: TenantSesSettings[];

  constructor(
    rows: TenantSesSettings[] = [],
    public sesState: Pick<TenantSesQuotaExpectation, 'source' | 'sesStateFingerprint'> = WORKSPACE_SES_STATE,
  ) {
    this.rows = structuredClone(rows);
  }

  async findByTenant(tenantId: string): Promise<TenantSesSettings | null> {
    const found = this.rows.find((row) => row.tenantId === tenantId);
    return found === undefined ? null : structuredClone(found);
  }

  async findByWebhookToken(webhookToken: string): Promise<TenantSesSettings | null> {
    const found = this.rows.find((row) => row.webhookToken === webhookToken);
    return found === undefined ? null : structuredClone(found);
  }

  async upsert(tenantId: string, settings: TenantSesSettings): Promise<TenantSesSettings> {
    if (!sameTenant(tenantId, settings)) throw new Error('Tenant mismatch');
    const index = this.rows.findIndex((row) => row.tenantId === tenantId);
    if (index < 0) this.rows.push(structuredClone(settings));
    else this.rows[index] = structuredClone(settings);
    return structuredClone(settings);
  }

  async updateQuotaIfSesStateMatches(tenantId: string, quota: TenantSesQuota, expected: TenantSesQuotaExpectation): Promise<boolean> {
    if (expected.sesStateFingerprint === undefined || expected.source !== this.sesState.source
      || expected.sesStateFingerprint !== this.sesState.sesStateFingerprint) return false;
    const stored = this.rows.find((row) => row.tenantId === tenantId);
    if (stored === undefined || stored.identity !== expected.identity || stored.fromAddress !== expected.fromAddress
      || (expected.configurationSet !== undefined && stored.configurationSet !== expected.configurationSet)
      || (expected.snsTopicArn !== undefined && stored.snsTopicArn !== expected.snsTopicArn)) return false;
    Object.assign(stored, quota);
    return true;
  }
}

export class InMemorySesMaintenanceBackoffRepository implements SesMaintenanceBackoffRepository {
  private readonly entries = new Map<string, { attempts: number; retryAt: string }>();

  async countAttempts(tenantId: string): Promise<number> {
    return this.entries.get(tenantId)?.attempts ?? 0;
  }

  async defer(tenantId: string, input: { attempts: number; retryAt: string }): Promise<void> {
    this.entries.set(tenantId, { ...input });
  }

  async clear(tenantId: string): Promise<void> {
    this.entries.delete(tenantId);
  }

  retryable(tenantIds: string[], retryableAt: string): string[] {
    return tenantIds.filter((tenantId) => {
      const entry = this.entries.get(tenantId);
      return entry === undefined || Date.parse(entry.retryAt) <= Date.parse(retryableAt);
    });
  }
}

export interface CapturedMarketingMessage {
  credentials: { accessKeyId: string; secretAccessKey: string; region: string };
  from: { address: string; name: string };
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  configurationSet: string | null;
}

export class FakeSesMarketingSender implements SesMarketingSender {
  readonly sent: CapturedMarketingMessage[] = [];
  result: Result<{ messageId: string }, SesSendFailure> = ok({ messageId: 'fake-ses-message' });

  async send(input: CapturedMarketingMessage): Promise<Result<{ messageId: string }, SesSendFailure>> {
    this.sent.push(structuredClone(input));
    if (!this.result.ok || this.sent.length === 1) return this.result;
    return ok({ messageId: `${this.result.value.messageId}-${String(this.sent.length)}` });
  }
}

export class FakeSnsVerifier implements SnsVerifier {
  readonly confirmed: Array<{ subscribeUrl: string; region: string }> = [];

  constructor(
    readonly result: Result<Omit<VerifiedSnsEnvelope, 'messageId' | 'timestamp'> & Partial<Pick<VerifiedSnsEnvelope, 'messageId' | 'timestamp'>>, AppError>,
    private readonly confirmation: Result<void, AppError> = ok(undefined),
  ) {}

  async verify(): Promise<Result<VerifiedSnsEnvelope, AppError>> {
    return this.result.ok ? ok({ messageId: 'sns-test-message', timestamp: '2026-09-01T00:00:00.000Z', ...this.result.value }) : this.result;
  }

  async confirmSubscription(input: { subscribeUrl: string; region: string }): Promise<Result<void, AppError>> {
    this.confirmed.push(input);
    return this.confirmation;
  }
}

export class FakeScheduler implements SchedulerPort {
  readonly enqueued: Array<{ tenantId: string; campaignId: string }> = [];
  readonly scheduled: Array<{ tenantId: string; campaignId: string; runAt: string }> = [];
  readonly retentionTenants: string[] = [];

  async enqueueCampaignTick(tenantId: string, campaignId: string): Promise<Result<void, AppError>> {
    this.enqueued.push({ tenantId, campaignId });
    return ok(undefined);
  }

  async scheduleCampaignTick(tenantId: string, campaignId: string, runAt: string): Promise<Result<void, AppError>> {
    this.scheduled.push({ tenantId, campaignId, runAt });
    return ok(undefined);
  }

  async enqueueRetentionJobs(tenantId: string): Promise<Result<void, AppError>> {
    this.retentionTenants.push(tenantId);
    return ok(undefined);
  }
}

const postgresTimestampMicroseconds = (timestamp: string): bigint => {
  const fractionalSeconds = /\.\d+/u.exec(timestamp)?.[0] ?? '0';
  const unroundedMicroseconds = Number(fractionalSeconds) * 1_000_000;
  const nearestMicrosecond = Math.round(unroundedMicroseconds);
  const microseconds = unroundedMicroseconds % 1 === 0.5 && nearestMicrosecond % 2 !== 0
    ? nearestMicrosecond - 1
    : nearestMicrosecond;
  const wholeSecondEpochMilliseconds = Date.parse(timestamp.replace(/\.\d+/u, ''));
  return BigInt(wholeSecondEpochMilliseconds) * 1000n + BigInt(microseconds);
};

export class InMemoryMarketingThrottleRepository implements MarketingThrottleRepository {
  private readonly buckets = new Map<string, {
    tokens: number;
    lastRefillAt: string;
    quotaSnapshotAt: string;
    reservedSinceSnapshot: number;
  }>();

  async claim(tenantId: string, input: {
    requested: number;
    now: string;
    ratePerSecond: number;
    dailyQuota: number;
    sentLast24Hours: number;
    quotaSnapshotAt: string;
  }): Promise<boolean> {
    const capacity = Math.max(1, input.ratePerSecond);
    const current = this.buckets.get(tenantId) ?? {
      tokens: capacity,
      lastRefillAt: input.now,
      quotaSnapshotAt: input.quotaSnapshotAt,
      reservedSinceSnapshot: 0,
    };
    if (!this.buckets.has(tenantId)) this.buckets.set(tenantId, current);
    const incomingSnapshotAt = postgresTimestampMicroseconds(input.quotaSnapshotAt);
    const storedSnapshotAt = postgresTimestampMicroseconds(current.quotaSnapshotAt);
    if (incomingSnapshotAt < storedSnapshotAt) return false;
    const elapsedSeconds = Math.max(0, (Date.parse(input.now) - Date.parse(current.lastRefillAt)) / 1000);
    const available = Math.min(capacity, current.tokens + elapsedSeconds * input.ratePerSecond);
    const reserved = storedSnapshotAt === incomingSnapshotAt ? current.reservedSinceSnapshot : 0;
    if (available < input.requested || input.sentLast24Hours + reserved + input.requested > input.dailyQuota) return false;
    this.buckets.set(tenantId, {
      tokens: available - input.requested,
      lastRefillAt: input.now,
      quotaSnapshotAt: input.quotaSnapshotAt,
      reservedSinceSnapshot: reserved + input.requested,
    });
    return true;
  }
}

export class FakeEmailHmac implements EmailHmac {
  compute(tenantId: string, normalizedEmail: string): string {
    return `${tenantId}:${normalizeEmail(normalizedEmail)}`;
  }
}

export class InMemoryAutomationIdempotencyRepository implements AutomationIdempotencyRepository {
  private readonly rows: AutomationIdempotencyKey[] = [];

  async claim(tenantId: string, record: AutomationIdempotencyKey): Promise<AutomationIdempotencyKey | null> {
    if (!sameTenant(tenantId, record)) throw new Error('Tenant mismatch');
    const existing = this.rows.find((row) => row.tenantId === tenantId && row.key === record.key);
    if (existing !== undefined) return structuredClone(existing);
    this.rows.push(structuredClone(record));
    return null;
  }

  async complete(tenantId: string, key: string, resourceId: string): Promise<void> {
    const row = this.rows.find((item) => item.tenantId === tenantId && item.key === key);
    if (row !== undefined && (row.resourceId === null || row.resourceId === undefined)) row.resourceId = resourceId;
  }

  async release(tenantId: string, key: string): Promise<void> {
    const index = this.rows.findIndex((row) => row.tenantId === tenantId && row.key === key);
    if (index >= 0) this.rows.splice(index, 1);
  }

  async sweepExpired(now: string): Promise<number> {
    const retained = this.rows.filter((row) => row.expiresAt > now);
    const removed = this.rows.length - retained.length;
    this.rows.splice(0, this.rows.length, ...retained);
    return removed;
  }
}
