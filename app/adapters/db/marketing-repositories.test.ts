import { and, eq, inArray, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { emailEventSchema, type Campaign, type CampaignSend, type ConsentDefinition, type ConsentDefinitionVersion, type EmailLayout, type MarketingConsent, type Suppression, type TenantDocument, type TenantDocumentVersion } from '#core/domain/index.js';
import {
  confirmMarketingConsent,
  consentEvidenceRetentionCutoff,
  createMarketingSignupForm,
  getPublicOffer,
  publishTenantDocument,
  recordCheckoutMarketingConsents,
  recordMarketingConsent,
  saveTenantDocumentDraft,
  submitMarketingSignupForm,
  updateMarketingConsentDefinition,
  withdrawMarketingConsent,
} from '#core/server/index.js';

import { createContentHash } from '../crypto/content-hash.js';
import { createEmailHmac } from '../crypto/email-hmac.js';
import type { Db } from './client.js';
import { createEmailEventRepository } from './email-events.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { createEmailSendRepository } from './email-sends.js';
import { createConsentEvidenceRetentionRepository } from './consent-evidence-retention.js';
import { createLockWaitWatch, SESSION_DEFAULTS } from './lock-wait-test-helpers.js';
import { createMemberEventRepository } from './member-events.js';
import { createSchedulerRunRepository } from './scheduler-runs.js';
import {
  createAutomationIdempotencyRepository,
  createCampaignRepository,
  createCampaignSendRepository,
  createConsentConfirmationTokenRepository,
  createConsentDefinitionRepository,
  createEmailLayoutRepository,
  createMarketingJobRepository,
  createMarketingConsentRepository,
  createMarketingThrottleRepository,
  createSesMaintenanceBackoffRepository,
  createSuppressionRepository,
  createTenantDocumentRepository,
} from './marketing-repositories.js';
import { deliveryCtx } from './marketing-delivery-test-fixture.js';
import { createMarketingContactRepository, createMarketingListRepository } from './marketing-contact-repositories.js';
import { createMarketingSignupFormRepository, createMarketingSignupTransaction } from './marketing-signup-forms.js';
import {
  createCourseLessonRepository,
  createCourseRepository,
  createMemberRepository,
  createProductPriceRepository,
  createProductRepository,
  createTenantRepository,
} from './repositories.js';
import { campaignSends, consentConfirmationTokens, consents, emailEvents, emailOutbox, marketingConsents, marketingOutbox, members, products, schedulerRuns, schedulerRunTenants, tenantDocumentVersions, tenantSesSettings, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const NOW = '1998-07-22T00:00:00.000Z';
const STALE_CONSENT_AT = '1992-07-21T10:00:00.000Z';
let db: Db;
let testUrl: string;
let closeTestDatabase: () => Promise<void>;
const { takeAfterHolderCommits, untilBlockedBy } = createLockWaitWatch(beforeEach);

afterAll(async () => {
  await closeTestDatabase();
});

beforeAll(async () => {
  const testDatabase = await createTestDatabase('together_marketing_repositories_test', baseUrl);
  db = testDatabase.db;
  testUrl = testDatabase.url;
  closeTestDatabase = testDatabase.close;
  await db.insert(tenants).values([
    { id: 'tenant-a', slug: 'tenant-a', name: 'A', createdAt: NOW },
    { id: 'tenant-b', slug: 'tenant-b', name: 'B', createdAt: NOW },
  ]);
}, 60_000);

const definition = (tenantId: string): ConsentDefinition => ({
  id: `definition-${tenantId}`, tenantId, key: 'newsletter', kind: 'optional_marketing',
  channel: 'email', doubleOptIn: true, documentRef: { mode: 'url', url: 'https://example.test/legal' },
  status: 'active', createdAt: NOW, updatedAt: NOW,
});

const version = (tenantId: string): ConsentDefinitionVersion => ({
  id: `version-${tenantId}`, tenantId, definitionId: `definition-${tenantId}`, version: 1,
  label: 'Newsletter', documentVersionRef: { mode: 'url', url: 'https://example.test/legal' },
  createdAt: NOW, createdBy: 'staff',
});

const campaign = (tenantId: string): Campaign => ({
  id: `campaign-${tenantId}`, tenantId, name: 'Campaign', subject: 'Subject', bodyHtml: '<p>Body</p>',
  bodyText: null, replyTo: null, bodySource: '<p>Body</p>', layoutId: null, consentDefinitionId: `definition-${tenantId}`,
  audienceVersion: 1, audience: null, audienceSnapshotId: null, snapshotMaxContactId: null, cursorContactId: null, candidateCount: 0, skipped: 0,
  audienceFilter: null, status: 'running', sendAt: null, snapshotMaxMemberId: null,
  cursorMemberId: null, toSend: 0, sent: 0, failed: 0, lockedUntil: null, lockedBy: null,
  errorCount: 0, pausedReason: null, audienceNameSnapshot: null, consentLabelSnapshot: null,
  startedAt: NOW, finishedAt: null, createdAt: NOW,
});

const withObserver = async (operation: (observer: pg.Client) => Promise<void>) => {
  const observer = new pg.Client({ connectionString: testUrl });
  await observer.connect();
  try {
    await operation(observer);
  } finally {
    await observer.end();
  }
};

const whileUncommitted = async <Outcome>(
  change: (tx: Db) => Promise<unknown>,
  overlap: (blockerPid: number) => Promise<Outcome>,
): Promise<Outcome> => db.transaction(async (tx) => {
  await change(tx);
  const [backend] = await tx.select({ pid: sql<number>`pid` }).from(sql`pg_backend_pid() as pid`);
  if (backend === undefined) throw new Error('The session has no backend id');
  return overlap(backend.pid);
});

describe('marketing database repositories', () => {
  it('purges only engagement older than the cutoff in the requested tenant', async () => {
    const repository = createEmailEventRepository(db);
    const rows = [
      { id: 'purge-open-a', tenantId: 'tenant-a', type: 'opened', occurredAt: '1998-06-01T00:00:00.000Z' },
      { id: 'purge-click-a', tenantId: 'tenant-a', type: 'clicked', occurredAt: '1998-06-01T00:00:00.000Z' },
      { id: 'purge-delivery-a', tenantId: 'tenant-a', type: 'delivered', occurredAt: '1998-06-01T00:00:00.000Z' },
      { id: 'purge-boundary-a', tenantId: 'tenant-a', type: 'opened', occurredAt: NOW },
      { id: 'purge-open-b', tenantId: 'tenant-b', type: 'opened', occurredAt: '1998-06-01T00:00:00.000Z' },
    ].map((row) => emailEventSchema.parse({
      ...row, mailKind: 'marketing', refId: 'purge-send', createdAt: row.occurredAt,
      meta: row.type === 'clicked' ? { linkUrl: 'https://example.test/offer' } : {},
    }));
    for (const row of rows) await repository.append(row.tenantId, row);
    expect(await repository.purgeEngagement('tenant-a', NOW)).toBe(2);
    expect((await repository.listByRef('tenant-a', 'marketing', 'purge-send')).map((row) => row.id))
      .toEqual(['purge-delivery-a', 'purge-boundary-a']);
    expect((await repository.listByRef('tenant-b', 'marketing', 'purge-send')).map((row) => row.id))
      .toEqual(['purge-open-b']);
  });

  it('scrubs engagement payloads in bounded tenant-scoped batches without deleting history', async () => {
    const repository = createEmailEventRepository(db);
    const rows = [
      { id: 'scrub-open-a-1', tenantId: 'tenant-a', type: 'opened', meta: { rawProviderPayload: { ipAddress: '192.0.2.1' }, retained: true } },
      { id: 'scrub-open-a-2', tenantId: 'tenant-a', type: 'opened', meta: { rawProviderPayload: { ipAddress: '192.0.2.2' } } },
      { id: 'scrub-click-a', tenantId: 'tenant-a', type: 'clicked', meta: { rawProviderPayload: { ipAddress: '192.0.2.3' }, linkUrl: 'https://example.test/offer' } },
      { id: 'scrub-bounce-a', tenantId: 'tenant-a', type: 'bounced', meta: { rawProviderPayload: { ipAddress: '192.0.2.4' }, classification: 'hard' } },
      { id: 'scrub-open-b', tenantId: 'tenant-b', type: 'opened', meta: { rawProviderPayload: { ipAddress: '192.0.2.5' } } },
    ].map((row) => emailEventSchema.parse({
      ...row, mailKind: 'marketing', refId: 'scrub-send', occurredAt: NOW, createdAt: NOW,
    }));
    for (const row of rows) await repository.append(row.tenantId, row);
    const readRows = () => db.select().from(emailEvents)
      .where(inArray(emailEvents.id, rows.map((row) => row.id))).orderBy(emailEvents.id);
    const before = await readRows();

    expect(await repository.scrubEngagementPayloads('tenant-a', 1)).toBe(1);
    expect(await repository.scrubEngagementPayloads('tenant-a', 1000)).toBe(2);
    expect(await repository.scrubEngagementPayloads('tenant-a', 1000)).toBe(0);

    const after = await readRows();
    expect(after).toHaveLength(before.length);
    for (const row of after) {
      const original = before.find((entry) => entry.id === row.id);
      if (row.tenantId === 'tenant-a' && (row.type === 'opened' || row.type === 'clicked')) {
        expect(row.meta).not.toHaveProperty('rawProviderPayload');
        const meta = { ...original?.meta };
        delete meta['rawProviderPayload'];
        expect(row).toEqual({ ...original, meta });
      } else {
        expect(JSON.stringify(row)).toBe(JSON.stringify(original));
      }
    }
    const events = await repository.listByRef('tenant-a', 'marketing', 'scrub-send');
    const clicked = events.find((row) => row.id === 'scrub-click-a');
    expect(clicked?.meta).toEqual({ linkUrl: 'https://example.test/offer' });
    expect(emailEventSchema.parse(clicked).type).toBe('clicked');
    expect(events).toHaveLength(4);
  });

  it('selects SES identities that have never been checked or exceeded the cadence', async () => {
    await db.insert(tenantSesSettings).values([
      {
        tenantId: 'tenant-a',
        fromAddress: 'news@tenant-a.test',
        fromName: 'Tenant A',
        identity: 'tenant-a.test',
        webhookToken: 'tenant-a-webhook-token-123456',
      },
      {
        tenantId: 'tenant-b',
        fromAddress: 'news@tenant-b.test',
        fromName: 'Tenant B',
        identity: 'tenant-b.test',
        identityCheckedAt: '1998-07-22T00:00:00.000Z',
        webhookToken: 'tenant-b-webhook-token-123456',
      },
    ]);

    await expect(
      createMarketingJobRepository(db).listSesIdentityRefreshTenantIds(
        '1998-07-21T23:59:59.999Z',
        NOW,
      ),
    ).resolves.toEqual(['tenant-a']);
    await expect(
      createMarketingJobRepository(db).listSesTenantIds(NOW, NOW),
    ).resolves.toEqual(['tenant-a', 'tenant-b']);
    await expect(
      createMarketingJobRepository(db).listSesTenantIds(
        '1998-07-21T23:59:59.999Z',
        NOW,
      ),
    ).resolves.toEqual(['tenant-a']);
  });

  it('holds a deferred SES maintenance tenant back until its retry time', async () => {
    const jobs = createMarketingJobRepository(db);
    const backoff = createSesMaintenanceBackoffRepository(db);
    const retryAt = '1998-07-22T01:00:00.000Z';

    await backoff.defer('tenant-a', { attempts: 1, retryAt });

    await expect(jobs.listSesTenantIds(NOW, NOW)).resolves.toEqual(['tenant-b']);
    await expect(jobs.listSesIdentityRefreshTenantIds(NOW, retryAt)).resolves.toEqual(['tenant-a', 'tenant-b']);
    await expect(backoff.countAttempts('tenant-a')).resolves.toBe(1);

    await backoff.clear('tenant-a');

    await expect(backoff.countAttempts('tenant-a')).resolves.toBe(0);
    await expect(jobs.listSesTenantIds(NOW, NOW)).resolves.toEqual(['tenant-a', 'tenant-b']);
  });

  it('lists and summarizes scheduler runs with global and tenant scopes', async () => {
    const repository = createSchedulerRunRepository(db);
    const start = async (id: string, kind: 'marketing_tick' | 'outbox_dispatch', startedAt: string) => {
      await repository.start({
        id,
        kind,
        trigger: 'cron',
        startedAt,
        finishedAt: null,
        durationMs: null,
        status: 'running',
        idle: false,
        error: null,
        totals: {
          campaignsTouched: 0, sendsAttempted: 0, sent: 0, failed: 0, skipped: 0, reEnqueued: false,
        },
        createdAt: startedAt,
      });
    };
    await start('run-db-new', 'marketing_tick', '1998-07-22T02:00:00.000Z');
    await start('run-db-old', 'outbox_dispatch', '1998-07-21T02:00:00.000Z');
    await repository.finalize('run-db-new', {
      finishedAt: '1998-07-22T02:00:01.000Z',
      durationMs: 1000,
      status: 'completed',
      idle: false,
      error: null,
      totals: {
        campaignsTouched: 1, sendsAttempted: 4, sent: 3, failed: 1, skipped: 0, reEnqueued: false,
      },
      tenants: [{
        id: 'run-db-new-tenant-a', runId: 'run-db-new', tenantId: 'tenant-a',
        campaignsTouched: 1, batchSize: 4, sent: 3, failed: 1, skipped: 0,
        budgetComputed: 10, budgetUsed: 4, errors: ['rejected'], createdAt: '1998-07-22T02:00:01.000Z',
      }],
    });
    await repository.finalize('run-db-old', {
      finishedAt: '1998-07-21T02:00:01.000Z',
      durationMs: 1000,
      status: 'failed',
      idle: false,
      error: 'dispatch failed',
      totals: {
        campaignsTouched: 0, sendsAttempted: 1, sent: 0, failed: 1, skipped: 0, reEnqueued: false,
      },
      tenants: [{
        id: 'run-db-old-tenant-b', runId: 'run-db-old', tenantId: 'tenant-b',
        campaignsTouched: 0, batchSize: 1, sent: 0, failed: 1, skipped: 0,
        budgetComputed: 10, budgetUsed: 1, errors: ['dispatch failed'], createdAt: '1998-07-21T02:00:01.000Z',
      }],
    });

    expect(await repository.listPage({ kind: 'marketing_tick', status: 'completed', limit: 1 }))
      .toMatchObject({ runs: [{ id: 'run-db-new', totals: { sent: 3, failed: 1 } }] });
    expect(await repository.listForTenant('tenant-a', { limit: 25 }))
      .toMatchObject({ items: [{ run: { id: 'run-db-new' }, tenant: { sent: 3, failed: 1 } }] });
    expect(await repository.getForTenant('tenant-b', 'run-db-new')).toBeNull();
    expect(await repository.summarizeForTenant('tenant-a', '1998-07-22T00:00:00.000Z'))
      .toMatchObject({
        runsLast24Hours: 1,
        sentLast24Hours: 3,
        failedLast24Hours: 1,
        lastRun: { id: 'run-db-new' },
      });
  });

  it('allows only one concurrent worker to finalize a scheduler run', async () => {
    const repository = createSchedulerRunRepository(db);
    await repository.start({
      id: 'run-finalize-race',
      kind: 'marketing_tick',
      trigger: 'cron',
      startedAt: '1998-07-22T03:00:00.000Z',
      finishedAt: null,
      durationMs: null,
      status: 'running',
      idle: false,
      error: null,
      totals: {
        campaignsTouched: 0, sendsAttempted: 0, sent: 0, failed: 0, skipped: 0,
        reEnqueued: false,
      },
      createdAt: '1998-07-22T03:00:00.000Z',
    });
    const finalize = (status: 'completed' | 'failed') =>
      repository.finalize('run-finalize-race', {
        finishedAt: '1998-07-22T03:00:01.000Z',
        durationMs: 1000,
        status,
        idle: false,
        error: status === 'failed' ? 'worker failed' : null,
        totals: {
          campaignsTouched: 1, sendsAttempted: 1, sent: status === 'completed' ? 1 : 0,
          failed: status === 'failed' ? 1 : 0, skipped: 0, reEnqueued: false,
        },
        tenants: [],
      });
    const outcomes = await Promise.all([finalize('completed'), finalize('failed')]);
    expect(outcomes.filter((outcome) => outcome !== null)).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === null)).toHaveLength(1);
  });

  it('marks only stale running scheduler jobs as failed', async () => {
    const repository = createSchedulerRunRepository(db);
    const start = (id: string, startedAt: string) => repository.start({
      id,
      kind: 'outbox_dispatch',
      trigger: 'cron',
      startedAt,
      finishedAt: null,
      durationMs: null,
      status: 'running',
      idle: false,
      error: null,
      totals: {
        campaignsTouched: 0, sendsAttempted: 0, sent: 0, failed: 0, skipped: 0,
        reEnqueued: false,
      },
      createdAt: startedAt,
    });
    await start('run-stale', '1998-07-22T01:00:00.000Z');
    await start('run-fresh', '1998-07-22T04:00:00.000Z');
    await expect(repository.failStale({
      startedBefore: '1998-07-22T02:00:00.000Z',
      finishedAt: '1998-07-22T05:00:00.000Z',
      error: 'scheduler run timed out',
    })).resolves.toBe(1);
    await expect(repository.getWithTenants('run-stale')).resolves.toMatchObject({
      run: { status: 'failed', error: 'scheduler run timed out' },
    });
    await expect(repository.getWithTenants('run-fresh')).resolves.toMatchObject({
      run: { status: 'running', error: null },
    });
  });

  it('purges scheduler runs by idle and active windows while retaining the newest run per kind', async () => {
    const repository = createSchedulerRunRepository(db);
    const addRun = async (id: string, kind: 'marketing_tick' | 'consent_evidence_purge', startedAt: string, idle: boolean) => {
      await repository.start({
        id, kind, trigger: 'cron', startedAt, finishedAt: null, durationMs: null,
        status: 'running', idle: false, error: null,
        totals: { campaignsTouched: 0, sendsAttempted: 0, sent: 0, failed: 0, skipped: 0, reEnqueued: false },
        createdAt: startedAt,
      });
      await repository.finalize(id, {
        finishedAt: startedAt, durationMs: 0, status: 'completed', idle, error: null,
        totals: { campaignsTouched: 0, sendsAttempted: 0, sent: 0, failed: 0, skipped: 0, reEnqueued: false },
        tenants: [{
          id: `${id}-tenant`, runId: id, tenantId: 'tenant-a', campaignsTouched: 0,
          batchSize: 0, sent: 0, failed: 0, skipped: 0, budgetComputed: 0, budgetUsed: 0,
          errors: [], createdAt: startedAt,
        }],
      });
    };
    await addRun('retention-regular-old', 'marketing_tick', '1998-06-01T00:00:00.000Z', false);
    await addRun('retention-regular-boundary', 'marketing_tick', '1998-07-01T00:00:00.000Z', false);
    await addRun('retention-idle-old', 'marketing_tick', '1998-07-10T00:00:00.000Z', true);
    await addRun('retention-idle-boundary', 'marketing_tick', '1998-07-20T00:00:00.000Z', true);
    await addRun('retention-referenced', 'marketing_tick', '1998-06-02T00:00:00.000Z', false);
    await addRun('retention-newest', 'marketing_tick', '1998-07-21T00:00:00.000Z', false);
    await addRun('retention-only-kind', 'consent_evidence_purge', '1990-01-01T00:00:00.000Z', true);
    await db.insert(campaignSends).values({
      id: 'retention-referenced-send',
      runId: 'retention-referenced',
      tenantId: 'tenant-a',
      campaignId: null,
      source: 'api',
      email: 'recipient@example.test',
      subject: 'Retained attribution',
      status: 'sent',
      createdAt: '1998-06-02T00:00:00.000Z',
    });
    await expect(repository.purge({
      runsBefore: '1998-07-01T00:00:00.000Z',
      idleRunsBefore: '1998-07-20T00:00:00.000Z',
    }, { batchSize: 500, timeoutMs: 5_000 })).resolves.toEqual({ purged: 2, cancelled: false });

    expect(await repository.getWithTenants('retention-regular-old')).toBeNull();
    expect(await repository.getWithTenants('retention-idle-old')).toBeNull();
    expect(await repository.getWithTenants('retention-regular-boundary')).not.toBeNull();
    expect(await repository.getWithTenants('retention-idle-boundary')).not.toBeNull();
    expect(await repository.getWithTenants('retention-referenced')).not.toBeNull();
    expect(await repository.getWithTenants('retention-only-kind')).not.toBeNull();
    expect(await db.select().from(schedulerRunTenants).where(eq(schedulerRunTenants.id, 'retention-idle-old-tenant')))
      .toEqual([]);
  });

  it('reports a purge batch cancelled by its statement timeout instead of throwing', async () => {
    const repository = createSchedulerRunRepository(db);
    const blocker = new pg.Client({ connectionString: testUrl });
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('LOCK TABLE scheduler_runs IN ACCESS EXCLUSIVE MODE');

      await expect(repository.purge({
        runsBefore: '1998-07-01T00:00:00.000Z',
        idleRunsBefore: '1998-07-20T00:00:00.000Z',
      }, { batchSize: 500, timeoutMs: 300 })).resolves.toEqual({ purged: 0, cancelled: true });
    } finally {
      await blocker.query('ROLLBACK');
      await blocker.end();
    }
  });

  it('tenant-scopes definitions and claims a campaign lease with compare-and-set', async () => {
    const definitions = createConsentDefinitionRepository(db);
    await definitions.create('tenant-a', definition('tenant-a'), version('tenant-a'));
    await definitions.create('tenant-b', { ...definition('tenant-b'), footerLabel: 'Tenant B updates' }, version('tenant-b'));
    expect((await definitions.list('tenant-a')).map((item) => item.tenantId)).toEqual(['tenant-a']);
    expect(await definitions.findById('tenant-b', 'definition-tenant-b')).toMatchObject({
      tenantId: 'tenant-b',
      footerLabel: 'Tenant B updates',
    });

    const campaigns = createCampaignRepository(db);
    await campaigns.create('tenant-a', campaign('tenant-a'));
    const first = campaigns.acquireLease('tenant-a', 'campaign-tenant-a', {
      workerId: 'worker-a', now: NOW, lockedUntil: '1998-07-22T00:01:00.000Z',
    });
    const second = campaigns.acquireLease('tenant-a', 'campaign-tenant-a', {
      workerId: 'worker-b', now: NOW, lockedUntil: '1998-07-22T00:01:00.000Z',
    });
    const outcomes = await Promise.all([first, second]);
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(await campaigns.findById('tenant-a', 'campaign-tenant-a')).toMatchObject({
      lockedBy: outcomes[0] ? 'worker-a' : 'worker-b',
      lockedUntil: '1998-07-22T00:01:00.000Z',
    });
    expect(await campaigns.findById('tenant-b', 'campaign-tenant-a')).toBeNull();
  });

  it('purges expired terms and marketing evidence without crossing tenants', async () => {
    await db.insert(tenants).values([
      { id: 'retention-a', slug: 'retention-a', name: 'Retention A', createdAt: NOW },
      { id: 'retention-b', slug: 'retention-b', name: 'Retention B', createdAt: NOW },
    ]);
    const definitions = createConsentDefinitionRepository(db);
    await definitions.create('retention-a', definition('retention-a'), version('retention-a'));
    await definitions.create('retention-b', definition('retention-b'), version('retention-b'));
    await createCampaignRepository(db).create('retention-a', campaign('retention-a'));
    const retentionStartedAt = '1992-07-21T10:00:00.000Z';
    await db.insert(consents).values([
      {
        id: 'terms-retention-a', tenantId: 'retention-a', userId: 'user-a', email: 'a@example.test',
        source: 'register', termsUrl: 'https://example.test/terms', privacyUrl: null,
        acceptedAt: '1992-01-01T00:00:00.000Z', retentionStartedAt,
      },
      {
        id: 'terms-retention-b', tenantId: 'retention-b', userId: 'user-b', email: 'b@example.test',
        source: 'register', termsUrl: 'https://example.test/terms', privacyUrl: null,
        acceptedAt: '1992-01-01T00:00:00.000Z', retentionStartedAt,
      },
    ]);
    const evidence = (tenantId: string, id: string, email: string): MarketingConsent => ({
      id, tenantId, memberId: null, email, definitionId: `definition-${tenantId}`,
      definitionVersion: 1, wordingSnapshot: 'Newsletter',
      documentRefSnapshot: { mode: 'url' as const, url: 'https://example.test/legal' },
      status: 'withdrawn' as const, previousId: null, source: 'preference_page' as const,
      evidence: { collectedAt: retentionStartedAt, proofRef: 'withdrawal' },
      occurredAt: retentionStartedAt,
    });
    const marketing = createMarketingConsentRepository(db);
    await marketing.record('retention-a', evidence('retention-a', 'marketing-retention-a', 'a@example.test'));
    await marketing.record('retention-b', evidence('retention-b', 'marketing-retention-b', 'b@example.test'));
    await db.insert(campaignSends).values({
      id: 'send-retention-a', tenantId: 'retention-a', campaignId: 'campaign-retention-a',
      source: 'broadcast', memberId: null, email: 'a@example.test', subject: 'Subject',
      consentRowId: 'marketing-retention-a', unsubscribeTokenId: null, status: 'sent',
      skipReason: null, sesMessageId: null, deliveryStatus: null, deliveryOccurredAt: null,
      idempotencySource: null, renderedBodyPurgedAt: null, createdAt: NOW, sentAt: NOW,
    });
    const repository = createConsentEvidenceRetentionRepository(db);

    await expect(repository.listExpiredTenantIds(
      consentEvidenceRetentionCutoff('1998-12-31T22:59:59.999Z'),
    )).resolves.toEqual([]);
    const cutoff = consentEvidenceRetentionCutoff('1998-12-31T23:00:00.000Z');
    await expect(repository.listExpiredTenantIds(cutoff)).resolves.toEqual(['retention-a', 'retention-b']);
    const purgeOptions = { batchSize: 1, deadlineMs: Date.now() + 60_000, now: NOW };
    await expect(repository.purgeExpired('retention-a', cutoff, purgeOptions)).resolves.toBe(2);
    await expect(repository.purgeExpired('retention-a', cutoff, purgeOptions)).resolves.toBe(0);
    await expect(repository.listExpiredTenantIds(cutoff)).resolves.toEqual(['retention-b']);
    await expect(db.select({ id: consents.id }).from(consents)
      .where(eq(consents.tenantId, 'retention-a'))).resolves.toEqual([]);
    await expect(db.select({ id: marketingConsents.id }).from(marketingConsents)
      .where(eq(marketingConsents.tenantId, 'retention-b'))).resolves.toEqual([{ id: 'marketing-retention-b' }]);
    await expect(db.select({ consentRowId: campaignSends.consentRowId }).from(campaignSends)
      .where(eq(campaignSends.id, 'send-retention-a'))).resolves.toEqual([{ consentRowId: null }]);
  });

  it('purges stale pending consent evidence referenced by a skipped campaign send', async () => {
    const tenantId = 'retention-pending';
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Pending retention', createdAt: NOW });
    await createConsentDefinitionRepository(db).create(tenantId, definition(tenantId), version(tenantId));
    await createCampaignRepository(db).create(tenantId, campaign(tenantId));
    const consent: MarketingConsent = {
      id: 'marketing-retention-pending', tenantId, memberId: null, email: 'pending@example.test',
      definitionId: `definition-${tenantId}`, definitionVersion: 1, wordingSnapshot: 'Newsletter',
      documentRefSnapshot: { mode: 'url', url: 'https://example.test/legal' }, status: 'granted',
      previousId: null, source: 'api', evidence: { collectedAt: STALE_CONSENT_AT, proofRef: 'pending' },
      occurredAt: STALE_CONSENT_AT,
    };
    const repository = createMarketingConsentRepository(db);
    await repository.record(tenantId, consent);
    await db.insert(campaignSends).values({
      id: 'send-retention-pending', tenantId, campaignId: `campaign-${tenantId}`, source: 'broadcast',
      memberId: null, email: consent.email, subject: 'Subject', consentRowId: consent.id,
      unsubscribeTokenId: null, status: 'skipped', skipReason: 'pending_confirmation', sesMessageId: null,
      deliveryStatus: null, deliveryOccurredAt: null, idempotencySource: null, renderedBodyPurgedAt: null,
      createdAt: NOW, sentAt: null,
    });

    await expect(repository.purgeStalePending(
      tenantId,
      '1993-01-01T00:00:00.000Z',
      [consent.definitionId],
      NOW,
    )).resolves.toBe(1);
    await expect(repository.findById(tenantId, consent.id)).resolves.toBeNull();
    await expect(db.select({ consentRowId: campaignSends.consentRowId }).from(campaignSends)
      .where(eq(campaignSends.id, 'send-retention-pending')))
      .resolves.toEqual([{ consentRowId: null }]);
  });

  describe('unconfirmed consent posted with a caller-supplied collection time', () => {
    const tenantId = 'pending-period';
    const definitionId = `definition-${tenantId}`;
    const otherTenantId = 'pending-period-other';
    const erasedMemberId = 'pending-period-erased';
    const otherDefinitionId = `definition-${otherTenantId}`;
    const confirmationBaseUrl = 'https://example.test/confirm';
    const collectedAt = STALE_CONSENT_AT;
    const storedAt = '1998-07-22T00:00:00.000Z';
    let issuedIds = 0;
    const ids = { nextId: () => `pending-period-${String(++issuedIds)}` };
    const directoryDeps = {
      clock: { nowIso: () => storedAt }, ids,
      hmac: createEmailHmac(Buffer.alloc(32, 1).toString('base64')), contentHash: createContentHash(),
    };
    const depsAt = (now: string, token: string) => ({
      definitions: createConsentDefinitionRepository(db), consents: createMarketingConsentRepository(db),
      confirmations: createConsentConfirmationTokenRepository(db), members: createMemberRepository(db),
      tenants: createTenantRepository(db), outbox: createEmailOutboxRepository(db),
      forms: createMarketingSignupFormRepository(db, directoryDeps), contacts: createMarketingContactRepository(db, directoryDeps),
      lists: createMarketingListRepository(db, directoryDeps),
      ids, tokens: { nextToken: () => token }, clock: { nowIso: () => now },
    });
    const postConsent = async (email: string, evidenceTime: string, token: string) => recordMarketingConsent(deliveryCtx(tenantId), {
      email, memberId: null, definitionId, evidence: { collectedAt: evidenceTime, proofRef: 'form-1' }, source: 'api', confirmationBaseUrl,
    }, depsAt(storedAt, token));
    const storedConsent = async (email: string) => createMarketingConsentRepository(db).listByEmail(tenantId, email, definitionId);
    const purge = (olderThan: string) => createMarketingConsentRepository(db).purgeStalePending(tenantId, olderThan, [definitionId], NOW);
    const pendingConsent = (id: string): MarketingConsent => ({
      id, tenantId, memberId: null, email: `${id}@example.test`, definitionId, definitionVersion: 1,
      wordingSnapshot: 'Newsletter', documentRefSnapshot: { mode: 'url', url: 'https://example.test/legal' },
      status: 'granted', previousId: null, source: 'api', evidence: { collectedAt }, occurredAt: collectedAt,
    });

    const confirmationLink = (id: string, createdAt: string) => ({
      id, tenantId, token: `${id}_0123456789abcdef0123456789`, marketingConsentRowId: id,
      createdAt, expiresAt: '1998-07-23T00:00:00.000Z', usedAt: null,
    });
    const purgeWaitingFor = (hold: (tx: Db) => Promise<unknown>, sessionDefault: (typeof SESSION_DEFAULTS)[number] = 'read committed') =>
      takeAfterHolderCommits({
        databaseUrl: testUrl, sessionDefault, hold,
        take: (taker) => createMarketingConsentRepository(taker).purgeStalePending(tenantId, storedAt, [definitionId], NOW),
      });
    const purgeAfterCommitOf = (heldTable: typeof marketingConsents | typeof consentConfirmationTokens, change: (tx: Db) => Promise<unknown>) =>
      purgeWaitingFor(async (tx) => {
        await tx.execute(sql`lock table ${heldTable} in access exclusive mode`);
        await change(tx);
      });

    beforeAll(async () => {
      for (const id of [tenantId, otherTenantId]) {
        await db.insert(tenants).values({ id, slug: id, name: 'Pending period', createdAt: NOW });
        await createConsentDefinitionRepository(db).create(id, definition(id), version(id));
      }
      await createCampaignRepository(db).create(tenantId, campaign(tenantId));
      await db.insert(members).values({
        id: erasedMemberId, tenantId, userId: erasedMemberId, email: `${erasedMemberId}@example.test`, createdAt: NOW, deletedAt: NOW,
      });
    });

    it('keeps an old collection time as evidence and its confirmation link working through the clean-up', async () => {
      const email = 'imported@example.test';
      const token = 'pending_period_link_0123456789abcdef';
      expect(await postConsent(email, collectedAt, token)).toMatchObject({ ok: true, value: { state: 'pending_confirmation' } });

      expect(await purge(storedAt)).toBe(0);

      expect(await storedConsent(email)).toMatchObject([
        { status: 'granted', evidence: { collectedAt, proofRef: 'form-1' }, occurredAt: collectedAt },
      ]);
      const confirmedAt = '1998-07-22T23:59:59.000Z';
      expect(await confirmMarketingConsent(deliveryCtx(tenantId), { token, evidence: { collectedAt: confirmedAt } }, depsAt(confirmedAt, token)))
        .toMatchObject({ ok: true });
      expect((await storedConsent(email)).map(({ status }) => status)).toEqual(['granted', 'confirmed']);
    });

    it('purges it with its link once the server stored it before the cutoff', async () => {
      const email = 'unconfirmed@example.test';
      const token = 'pending_period_stale_0123456789abcdef';
      expect(await postConsent(email, collectedAt, token)).toMatchObject({ ok: true });

      expect(await purge('1998-07-22T00:00:00.001Z')).toBe(1);

      expect(await storedConsent(email)).toEqual([]);
      expect(await createConsentConfirmationTokenRepository(db).findByToken(tenantId, token)).toBeNull();
    });

    it.each([
      {
        reference: 'fresh link',
        refer: (consentId: string) => createConsentConfirmationTokenRepository(db).create(otherTenantId, {
          ...confirmationLink('other-fresh-link', storedAt), tenantId: otherTenantId, marketingConsentRowId: consentId,
        }),
      },
      {
        reference: 'newer consent',
        refer: (consentId: string) => createMarketingConsentRepository(db).record(otherTenantId, {
          ...pendingConsent('other-newer-consent'), tenantId: otherTenantId, definitionId: otherDefinitionId, previousId: consentId, occurredAt: storedAt,
        }),
      },
    ])('purges it although a $reference of another workspace refers to it', async ({ reference, refer }) => {
      const stale = pendingConsent(`referred-by-${reference.replace(' ', '-')}`);
      await createMarketingConsentRepository(db).record(tenantId, stale, confirmationLink(stale.id, collectedAt));
      await refer(stale.id);

      expect(await purge(storedAt)).toBe(1);

      expect(await storedConsent(stale.email)).toEqual([]);
    });

    it('leaves the old pending consents and links of another workspace untouched', async () => {
      const own = pendingConsent('own-stale');
      const other = { ...pendingConsent('other-stale'), tenantId: otherTenantId, definitionId: otherDefinitionId };
      const otherLink = { ...confirmationLink(other.id, collectedAt), tenantId: otherTenantId };
      const repository = createMarketingConsentRepository(db);
      await repository.record(tenantId, own, confirmationLink(own.id, collectedAt));
      await repository.record(otherTenantId, other, otherLink);

      expect(await repository.purgeStalePending(tenantId, storedAt, [definitionId, otherDefinitionId], NOW)).toBe(1);

      expect(await storedConsent(own.email)).toEqual([]);
      expect(await repository.listByEmail(otherTenantId, other.email, otherDefinitionId)).toMatchObject([{ id: other.id }]);
      expect(await createConsentConfirmationTokenRepository(db).findByToken(otherTenantId, otherLink.token)).toMatchObject({ marketingConsentRowId: other.id });
    });

    it('does not wait for a link another workspace is storing for its own old consent', async () => {
      const own = pendingConsent('own-while-other-links');
      const other = { ...pendingConsent('other-being-linked'), tenantId: otherTenantId, definitionId: otherDefinitionId };
      const repository = createMarketingConsentRepository(db);
      await repository.record(tenantId, own, confirmationLink(own.id, collectedAt));
      await repository.record(otherTenantId, other);

      await withObserver(async (observer) => {
        const firstOutcome = await whileUncommitted(
          (tx) => createConsentConfirmationTokenRepository(tx).create(otherTenantId, { ...confirmationLink(other.id, storedAt), tenantId: otherTenantId }),
          (linkingPid) => Promise.race([
            repository.purgeStalePending(tenantId, storedAt, [definitionId, otherDefinitionId], NOW),
            untilBlockedBy(observer, linkingPid).then(() => 'waited for the other workspace'),
          ]),
        );
        expect(firstOutcome).toBe(1);
      });

      expect(await storedConsent(own.email)).toEqual([]);
    });

    it('does not delete a locked consent that belongs to another workspace by the time of the delete', async () => {
      const moved = pendingConsent('moved-before-delete');
      const undoMove = new Error('Undo the move');

      await expect(db.transaction(async (tx) => {
        const repository = createMarketingConsentRepository(tx);
        await repository.record(tenantId, moved, confirmationLink(moved.id, collectedAt));
        await tx.execute(sql`create function move_locked_consent() returns trigger language plpgsql as $$
          begin update marketing_consents set tenant_id = 'pending-period-other' where id = 'moved-before-delete'; return null; end $$`);
        await tx.execute(sql`create trigger move_locked_consent after update on ${campaignSends} for each statement execute function move_locked_consent()`);

        expect(await repository.purgeStalePending(tenantId, storedAt, [definitionId], NOW)).toBe(0);

        expect(await repository.listByEmail(otherTenantId, moved.email, definitionId)).toMatchObject([{ id: moved.id }]);
        throw undoMove;
      })).rejects.toBe(undoMove);
    });

    it.each(['api', 'checkout'] as const)('keeps a consent from the %s path when the clean-up runs before its link is stored', async (path) => {
      const email = `overlap-${path}@example.test`;
      const token = `pending_period_overlap_${path}_0123456789abcdef`;
      const releaseLink = new Error('Release the link');
      const store = {
        api: () => postConsent(email, collectedAt, token),
        checkout: () => recordCheckoutMarketingConsents(deliveryCtx(tenantId), {
          email, selectedDefinitionIds: [definitionId], attachedDefinitionIds: [definitionId],
          evidence: { collectedAt, proofRef: 'order-1' }, confirmationBaseUrl,
        }, depsAt(storedAt, token)),
      }[path];
      const overlap: { purged?: number; storing?: Promise<unknown> } = {};

      await withObserver(async (observer) => {
        await expect(whileUncommitted(async (tx) => {
          const holderId = `holder-${path}`;
          await createMarketingConsentRepository(tx).record(tenantId, {
            ...pendingConsent(holderId), occurredAt: storedAt,
          });
          await createConsentConfirmationTokenRepository(tx).create(tenantId, {
            id: holderId, tenantId, token, marketingConsentRowId: holderId, createdAt: storedAt, expiresAt: storedAt, usedAt: null,
          });
        }, async (holderPid) => {
          overlap.storing = Promise.allSettled([store()]);
          await untilBlockedBy(observer, holderPid);
          overlap.purged = await purge(storedAt);
          throw releaseLink;
        })).rejects.toBe(releaseLink);
      });

      expect({ purged: overlap.purged, stored: await overlap.storing })
        .toMatchObject({ purged: 0, stored: [{ status: 'fulfilled', value: { ok: true } }] });
      expect(await confirmMarketingConsent(deliveryCtx(tenantId), { token, evidence: { collectedAt: storedAt } }, depsAt(storedAt, token)))
        .toMatchObject({ ok: true });
    });

    it.each([
      { read: 'consents', heldTable: marketingConsents },
      { read: 'links', heldTable: consentConfirmationTokens },
    ])('keeps a sign-up committed while the clean-up waits to read the $read', async ({ read, heldTable }) => {
      const stale = pendingConsent(`before-${read}-read`);
      const signUp = pendingConsent(`during-${read}-read`);
      const link = confirmationLink(signUp.id, storedAt);
      await createMarketingConsentRepository(db).record(tenantId, stale, confirmationLink(stale.id, collectedAt));

      expect(await purgeAfterCommitOf(heldTable, (tx) => createMarketingConsentRepository(tx).record(tenantId, signUp, link))).toBe(1);

      expect(await storedConsent(stale.email)).toEqual([]);
      expect(await storedConsent(signUp.email)).toMatchObject([{ id: signUp.id }]);
      expect(await createConsentConfirmationTokenRepository(db).findByToken(tenantId, link.token)).toMatchObject({ marketingConsentRowId: signUp.id });
    });

    it('keeps an old consent withdrawn after the clean-up looked for newer rows', async () => {
      const old = pendingConsent('withdrawn-meanwhile');
      await createMarketingConsentRepository(db).record(tenantId, old, confirmationLink(old.id, collectedAt));

      expect(await purgeAfterCommitOf(consentConfirmationTokens, async (tx) => {
        expect(await withdrawMarketingConsent(deliveryCtx(tenantId), { email: old.email, definitionId, evidence: { collectedAt: storedAt } }, {
          consents: createMarketingConsentRepository(tx), ids, clock: { nowIso: () => storedAt },
        })).toMatchObject({ ok: true, value: { consent: { previousId: old.id } } });
      })).toBe(0);

      expect((await storedConsent(old.email)).map(({ status }) => status)).toEqual(['granted', 'withdrawn']);
    });

    describe.each(SESSION_DEFAULTS)('with %s as the session default', (sessionDefault) => {
      const letReadsPassButNotRowLocks = (tx: Db) => tx.execute(sql`lock table ${marketingConsents} in exclusive mode`);

      it.each([
        { link: 'again, before the locking starts', slug: 'reissued-before-lock', earlierLink: true, gate: letReadsPassButNotRowLocks },
        { link: 'again, holding only its key lock', slug: 'reissued-key-lock', earlierLink: true, gate: null },
        { link: 'first, in its own transaction', slug: 'first-on-its-own', earlierLink: false, gate: null },
      ])('keeps an old consent when a link is committed meanwhile: $link', async ({ slug, earlierLink, gate }) => {
        const id = `${slug}-${sessionDefault.replace(' ', '-')}`;
        const kept = { ...pendingConsent(id), memberId: erasedMemberId };
        const stale = pendingConsent(`${id}-stale`);
        const link = { ...confirmationLink(`${id}-fresh`, storedAt), marketingConsentRowId: id };
        const sendId = `send-${id}`;
        await createMarketingConsentRepository(db).record(tenantId, kept, earlierLink ? confirmationLink(id, collectedAt) : undefined);
        await createMarketingConsentRepository(db).record(tenantId, stale, confirmationLink(stale.id, collectedAt));
        await db.insert(campaignSends).values({
          id: sendId, tenantId, campaignId: `campaign-${tenantId}`, source: 'broadcast', email: kept.email, subject: 'Subject',
          consentRowId: id, status: 'skipped', skipReason: 'pending_confirmation', createdAt: NOW,
        });

        expect(await purgeWaitingFor(async (tx) => {
          await gate?.(tx);
          await createConsentConfirmationTokenRepository(tx).create(tenantId, link);
        }, sessionDefault)).toBe(1);

        expect(await storedConsent(stale.email)).toEqual([]);
        expect(await storedConsent(kept.email)).toMatchObject([{ id }]);
        expect(await createConsentConfirmationTokenRepository(db).findByToken(tenantId, link.token)).toMatchObject({ marketingConsentRowId: id });
        expect(await db.select({ email: campaignSends.email, redactedAt: campaignSends.redactedAt }).from(campaignSends).where(eq(campaignSends.id, sendId)))
          .toEqual([{ email: kept.email, redactedAt: null }]);
      });
    });

    it('purges an old consent although another workspace links to it while the clean-up waits for its lock', async () => {
      const stale = pendingConsent('linked-by-other-meanwhile');
      await createMarketingConsentRepository(db).record(tenantId, stale, confirmationLink(stale.id, collectedAt));

      expect(await purgeWaitingFor((tx) => createConsentConfirmationTokenRepository(tx).create(otherTenantId, {
        ...confirmationLink('other-link-meanwhile', storedAt), tenantId: otherTenantId, marketingConsentRowId: stale.id,
      }))).toBe(1);

      expect(await storedConsent(stale.email)).toEqual([]);
    });

    it('refuses a link for a consent the clean-up has already locked', async () => {
      const stale = pendingConsent('linked-too-late');
      await createMarketingConsentRepository(db).record(tenantId, stale, confirmationLink(stale.id, collectedAt));
      const overlap: { purging?: Promise<number>; linking?: Promise<unknown> } = {};

      await withObserver((observer) => whileUncommitted(
        (tx) => tx.execute(sql`lock table ${campaignSends} in access exclusive mode`),
        async (holderPid) => {
          overlap.purging = purge(storedAt);
          const [purgePid] = await untilBlockedBy(observer, holderPid);
          if (purgePid === undefined) throw new Error('The clean-up did not wait');
          overlap.linking = Promise.allSettled([createConsentConfirmationTokenRepository(db).create(tenantId, {
            ...confirmationLink('too-late-link', storedAt), marketingConsentRowId: stale.id,
          })]);
          await untilBlockedBy(observer, purgePid);
        },
      ));

      expect(await overlap.purging).toBe(1);
      expect(await overlap.linking).toMatchObject([{ status: 'rejected', reason: { cause: { code: '23503' } } }]);
      expect(await storedConsent(stale.email)).toEqual([]);
    });

    it('stores a link that waited for the lock of a consent the clean-up then keeps', async () => {
      const kept = pendingConsent('linked-while-locked');
      const stale = pendingConsent('purged-beside-linked');
      const repository = createMarketingConsentRepository(db);
      const links = createConsentConfirmationTokenRepository(db);
      const laterLink = { ...confirmationLink('link-after-lock', storedAt), marketingConsentRowId: kept.id };
      await repository.record(tenantId, kept, confirmationLink(kept.id, collectedAt));
      await repository.record(tenantId, stale, confirmationLink(stale.id, collectedAt));
      const overlap: { purging?: Promise<number>; linking?: Promise<unknown> } = {};

      await withObserver((observer) => whileUncommitted(
        (tx) => tx.execute(sql`lock table ${campaignSends} in access exclusive mode`),
        async (holderPid) => {
          overlap.purging = purgeWaitingFor((tx) => createConsentConfirmationTokenRepository(tx).create(tenantId, {
            ...confirmationLink('link-before-lock', storedAt), marketingConsentRowId: kept.id,
          }));
          const [purgePid] = await untilBlockedBy(observer, holderPid);
          if (purgePid === undefined) throw new Error('The clean-up did not wait');
          overlap.linking = Promise.allSettled([links.create(tenantId, laterLink)]);
          await untilBlockedBy(observer, purgePid);
        },
      ));

      expect(await overlap.purging).toBe(1);
      expect(await overlap.linking).toMatchObject([{ status: 'fulfilled' }]);
      expect(await storedConsent(stale.email)).toEqual([]);
      expect(await storedConsent(kept.email)).toMatchObject([{ id: kept.id }]);
      expect(await links.findByToken(tenantId, laterLink.token)).toMatchObject({ marketingConsentRowId: kept.id });
    });

    it('reads the links once however many old consents wait for confirmation', async () => {
      const waiting = Array.from({ length: 20 }, (_, index) => pendingConsent(`waiting-${String(index)}`));
      await db.insert(marketingConsents).values(waiting);
      await db.insert(consentConfirmationTokens).values(waiting.map(({ id }) => confirmationLink(id, storedAt)));
      await db.execute(sql`analyze ${marketingConsents}, ${consentConfirmationTokens}`);

      const scans = await db.transaction(async (tx) => {
        const linkScans = async () => {
          const [links] = await tx.select({ scans: sql<number>`(seq_scan + coalesce(idx_scan, 0))::int` }).from(sql`pg_stat_xact_user_tables`)
            .where(sql`relname = 'consent_confirmation_tokens'`);
          return links?.scans ?? 0;
        };
        await tx.execute(sql`set local enable_hashjoin = off`);
        await tx.execute(sql`set local enable_mergejoin = off`);
        await tx.execute(sql`set local enable_material = off`);
        const before = await linkScans();
        expect(await createMarketingConsentRepository(tx).purgeStalePending(tenantId, storedAt, [definitionId], NOW)).toBe(0);
        return await linkScans() - before;
      });

      expect(scans).toBe(1);
    });

    it('stores neither the consent nor its link when the link is refused', async () => {
      const token = 'pending_period_taken_0123456789abcdef';
      expect(await postConsent('first@example.test', collectedAt, token)).toMatchObject({ ok: true });

      await expect(postConsent('second@example.test', collectedAt, token)).rejects.toThrow();

      expect(await storedConsent('second@example.test')).toEqual([]);
    });

    it('stores nothing for a future collection time', async () => {
      const email = 'future@example.test';
      expect(await postConsent(email, '1999-07-22T00:00:00.000Z', 'pending_period_future_0123456789abcdef'))
        .toMatchObject({ ok: false, error: { code: 'validation' } });
      expect(await storedConsent(email)).toEqual([]);
    });
  });

  it('claims idempotency keys by unique insert and returns original metadata on reuse', async () => {
    const repository = createAutomationIdempotencyRepository(db);
    const record = {
      id: 'idem-1', tenantId: 'tenant-a', key: 'request-1', requestMethod: 'POST',
      requestPath: '/api/m2m/marketing/messages', requestHash: 'hash', claimedAt: NOW,
      expiresAt: '1998-07-23T00:00:00.000Z',
    };
    expect(await repository.claim('tenant-a', record)).toBeNull();
    expect(await repository.claim('tenant-a', { ...record, id: 'idem-2' })).toEqual({
      ...record,
      resourceId: null,
    });
    await repository.complete('tenant-a', record.key, 'message-1');
    expect(await repository.claim('tenant-a', { ...record, id: 'idem-3' })).toEqual({
      ...record,
      resourceId: 'message-1',
    });
    expect(await repository.claim('tenant-b', { ...record, id: 'idem-4', tenantId: 'tenant-b' })).toBeNull();
  });

  it('atomically shares SES rate and daily quota claims across workers', async () => {
    const repository = createMarketingThrottleRepository(db);
    const input = {
      requested: 1, now: NOW, ratePerSecond: 1, dailyQuota: 2,
      sentLast24Hours: 0, quotaSnapshotAt: NOW,
    };
    const concurrent = await Promise.all([
      repository.claim('tenant-a', input),
      repository.claim('tenant-a', input),
    ]);
    expect(concurrent.filter(Boolean)).toHaveLength(1);
    expect(await repository.claim('tenant-a', {
      ...input, now: '1998-07-22T00:00:01.000Z',
    })).toBe(true);
    expect(await repository.claim('tenant-a', {
      ...input, now: '1998-07-22T00:00:02.000Z',
    })).toBe(false);
  });

  it('appends suppression lifecycle history in the same repository operation', async () => {
    const repository = createSuppressionRepository(db);
    const suppression: Suppression = {
      id: 'suppression-event-a',
      tenantId: 'tenant-a',
      email: 'member@example.test',
      emailHmac: 'email-hmac-a',
      reason: 'hard_bounce',
      sourceRef: 'send-event-a',
      meta: { bounceType: 'Permanent' },
      createdAt: NOW,
      liftedAt: null,
      liftedBy: null,
    };
    const event = emailEventSchema.parse({
      id: 'suppression-written-event-a',
      tenantId: 'tenant-a',
      mailKind: 'marketing',
      refId: 'send-event-a',
      type: 'suppressed_written',
      occurredAt: NOW,
      meta: { reason: 'hard_bounce' },
      createdAt: NOW,
    });

    expect(await repository.record('tenant-a', suppression, event)).toBe(true);
    expect((await createEmailEventRepository(db).listByRef(
      'tenant-a',
      'marketing',
      'send-event-a',
    )).map((item) => item.type)).toEqual(['suppressed_written']);
  });

  it('upgrades an active global unsubscribe when a delivery suppression arrives', async () => {
    const repository = createSuppressionRepository(db);
    const base: Suppression = {
      id: 'suppression-upgrade-a',
      tenantId: 'tenant-a',
      email: 'upgrade@example.test',
      emailHmac: 'email-hmac-upgrade-a',
      reason: 'unsubscribe_global',
      sourceRef: null,
      meta: null,
      createdAt: NOW,
      liftedAt: null,
      liftedBy: null,
    };
    const event = emailEventSchema.parse({
      id: 'suppression-upgrade-event-a',
      tenantId: 'tenant-a',
      mailKind: 'transactional',
      refId: 'transactional-upgrade-a',
      type: 'suppressed_written',
      occurredAt: NOW,
      meta: { reason: 'complaint' },
      createdAt: NOW,
    });

    expect(await repository.record('tenant-a', base)).toBe(true);
    expect(await repository.record('tenant-a', {
      ...base,
      id: 'suppression-upgrade-b',
      reason: 'complaint',
      sourceRef: 'transactional-upgrade-a',
    }, event)).toBe(true);
    expect(await repository.findActive('tenant-a', base.emailHmac)).toMatchObject({
      id: base.id,
      reason: 'complaint',
      sourceRef: 'transactional-upgrade-a',
    });
    expect((await createEmailEventRepository(db).listByRef(
      'tenant-a',
      'transactional',
      'transactional-upgrade-a',
    )).map((item) => item.type)).toEqual(['suppressed_written']);
  });

  it('scrubs the suppression event when the address turns out erased under the lock', async () => {
    const repository = createSuppressionRepository(db);
    const block: Suppression = {
      id: 'suppression-erased-a', tenantId: 'tenant-a', email: null, emailHmac: 'email-hmac-erased-a', reason: 'erasure',
      sourceRef: null, meta: null, createdAt: NOW, liftedAt: null, liftedBy: null,
    };
    expect(await repository.record('tenant-a', block)).toBe(true);
    expect(await repository.record('tenant-a', {
      ...block, id: 'suppression-erased-b', email: 'erased-late@example.test', reason: 'hard_bounce',
      sourceRef: 'transactional-erased-a', meta: { recipient: 'erased-late@example.test' },
    }, emailEventSchema.parse({
      id: 'suppression-erased-event-a', tenantId: 'tenant-a', mailKind: 'transactional', refId: 'transactional-erased-a',
      type: 'suppressed_written', occurredAt: NOW, meta: { reason: 'hard_bounce' }, createdAt: NOW,
    }))).toBe(true);
    expect(await repository.findActive('tenant-a', block.emailHmac)).toMatchObject({ id: 'suppression-erased-b', email: null, meta: null });
    expect((await createEmailEventRepository(db).listByRef('tenant-a', 'transactional', 'transactional-erased-a'))
      .map(({ type, meta }) => ({ type, meta }))).toEqual([{ type: 'suppressed_written', meta: {} }]);
  });

  it('orders same-timestamp email events by append order', async () => {
    const repository = createEmailEventRepository(db);
    const event = (id: string, type: 'queued' | 'claimed') => emailEventSchema.parse({
      id,
      tenantId: 'tenant-a',
      mailKind: 'marketing',
      refId: 'same-timestamp-send',
      type,
      occurredAt: NOW,
      meta: null,
      createdAt: NOW,
    });

    await repository.append('tenant-a', event('z-queued-event', 'queued'));
    await repository.append('tenant-a', event('a-claimed-event', 'claimed'));

    expect((await repository.listByRef(
      'tenant-a',
      'marketing',
      'same-timestamp-send',
    )).map((item) => item.type)).toEqual(['queued', 'claimed']);
  });

  it('allows distinct API drip steps in one campaign and still deduplicates broadcast recipients', async () => {
    const tenantId = 'tenant-drip';
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Drip', createdAt: NOW });
    const definitions = createConsentDefinitionRepository(db);
    await definitions.create(tenantId, definition(tenantId), version(tenantId));
    const campaigns = createCampaignRepository(db);
    await campaigns.create(tenantId, campaign(tenantId));
    const consent: MarketingConsent = {
      id: 'consent-drip', tenantId, memberId: null, email: 'buyer@example.test',
      definitionId: `definition-${tenantId}`, definitionVersion: 1, wordingSnapshot: 'Newsletter',
      documentRefSnapshot: { mode: 'url', url: 'https://example.test/legal' }, status: 'confirmed',
      previousId: null, source: 'api', evidence: { collectedAt: NOW, proofRef: 'checkout' }, occurredAt: NOW,
    };
    await createMarketingConsentRepository(db).record(tenantId, consent);
    const sends = createCampaignSendRepository(db);
    const send = (id: string, source: CampaignSend['source'], idempotencySource: string | null): CampaignSend => ({
      id, tenantId, campaignId: `campaign-${tenantId}`, source, memberId: null, email: consent.email,
      subject: 'Campaign subject',
      consentRowId: consent.id, unsubscribeTokenId: null, status: 'pending', skipReason: null,
      sesMessageId: null, deliveryStatus: null, deliveryOccurredAt: null, idempotencySource,
      renderedBodyPurgedAt: null, createdAt: NOW, sentAt: null,
    });
    expect(await sends.claimRecipient(tenantId, send('api-1', 'api', 'drip0-order-1'))).toBe(true);
    expect(await sends.claimRecipient(tenantId, send('api-2', 'api', 'drip3-order-1'))).toBe(true);
    expect(await sends.claimRecipient(tenantId, send('api-3', 'api', 'drip7-order-1'))).toBe(true);
    expect(await sends.claimRecipient(tenantId, send('broadcast-1', 'broadcast', null))).toBe(true);
    expect(await sends.claimRecipient(tenantId, send('broadcast-2', 'broadcast', null))).toBe(false);
  });

  it('derives unique and total engagement independently of send keyset pages', async () => {
    const tenantId = 'tenant-engagement';
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Engagement', createdAt: NOW });
    await createConsentDefinitionRepository(db).create(tenantId, definition(tenantId), version(tenantId));
    await createCampaignRepository(db).create(tenantId, campaign(tenantId));
    await createMarketingConsentRepository(db).record(tenantId, {
      id: 'consent-engagement', tenantId, memberId: null, email: 'a@example.test',
      definitionId: `definition-${tenantId}`, definitionVersion: 1, wordingSnapshot: 'Newsletter',
      documentRefSnapshot: { mode: 'url', url: 'https://example.test/legal' },
      status: 'confirmed', previousId: null, source: 'api',
      evidence: { collectedAt: NOW, proofRef: 'fixture' }, occurredAt: NOW,
    });
    const sends = createCampaignSendRepository(db);
    const send = (id: string, email: string): CampaignSend => ({
      id, tenantId, campaignId: `campaign-${tenantId}`, source: 'broadcast',
      memberId: null, email, subject: 'Campaign subject',
      consentRowId: 'consent-engagement', unsubscribeTokenId: null, status: 'sent',
      skipReason: null, sesMessageId: `ses-${id}`, deliveryStatus: null,
      deliveryOccurredAt: null, idempotencySource: null, renderedBodyPurgedAt: null,
      createdAt: NOW, sentAt: NOW,
    });
    await sends.claimRecipient(tenantId, send('engagement-a', 'a@example.test'));
    await sends.claimRecipient(tenantId, send('engagement-b', 'b@example.test'));
    const events = createEmailEventRepository(db);
    for (const [id, refId, type] of [
      ['open-a-1', 'engagement-a', 'opened'],
      ['open-a-2', 'engagement-a', 'opened'],
      ['open-b-1', 'engagement-b', 'opened'],
      ['click-a-1', 'engagement-a', 'clicked'],
      ['click-a-2', 'engagement-a', 'clicked'],
    ] as const) {
      await events.append(tenantId, emailEventSchema.parse({
        id, tenantId, mailKind: 'marketing', refId, type, occurredAt: NOW,
        meta: type === 'clicked'
          ? { linkUrl: 'https://example.test/offer', rawProviderPayload: {} }
          : { rawProviderPayload: {} },
        createdAt: NOW,
      }));
    }
    const firstPage = await sends.listPage(tenantId, { campaignId: `campaign-${tenantId}`, limit: 1 }, { compute: (_, email) => email });
    expect(firstPage.nextCursor).not.toBeNull();
    expect(await sends.engagementStats(tenantId, [`campaign-${tenantId}`])).toEqual(new Map([[
      `campaign-${tenantId}`,
      { uniqueOpens: 2, totalOpens: 3, uniqueClicks: 1, totalClicks: 2 },
    ]]));
  });

  it('projects campaign results in one tenant-scoped batch', async () => {
    const tenantId = 'tenant-results';
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Results', createdAt: NOW });
    await createConsentDefinitionRepository(db).create(tenantId, definition(tenantId), version(tenantId));
    await createCampaignRepository(db).create(tenantId, campaign(tenantId));
    const sends = createCampaignSendRepository(db);
    const send = (id: string, status: CampaignSend['status'], deliveryStatus: CampaignSend['deliveryStatus']): CampaignSend => ({
      id, tenantId, campaignId: `campaign-${tenantId}`, source: 'broadcast', memberId: null,
      email: `${id}@example.test`, subject: 'Campaign results', consentRowId: null,
      unsubscribeTokenId: null, status, skipReason: status === 'skipped' ? 'suppressed' : null,
      sesMessageId: status === 'sent' ? `ses-${id}` : null, deliveryStatus,
      deliveryOccurredAt: deliveryStatus === null ? null : NOW, idempotencySource: null,
      renderedBodyPurgedAt: null, createdAt: NOW, sentAt: status === 'sent' ? NOW : null,
    });
    for (const row of [
      send('results-pending', 'pending', null),
      send('results-sending', 'sending', null),
      send('results-delivered', 'sent', 'delivered'),
      send('results-bounced', 'sent', 'bounced'),
      send('results-complained', 'sent', 'complained'),
      send('results-unresolved', 'sent', null),
      send('results-failed', 'failed', null),
      send('results-skipped', 'skipped', null),
    ]) await sends.claimRecipient(tenantId, row);
    await db.insert(marketingOutbox).values({
      id: 'outbox-results-sending', tenantId, campaignSendId: 'results-sending', payload: null,
      payloadPurgedAt: null, status: 'uncertain', attempts: 1, nextAttemptAt: NOW,
      lockedBy: null, lockedUntil: null, claimVersion: 1, sesMessageId: null,
      lastError: 'Provider response was not received', createdAt: NOW, updatedAt: NOW,
    });

    await expect(sends.results(tenantId, [`campaign-${tenantId}`, 'missing-campaign'])).resolves.toEqual(new Map([[
      `campaign-${tenantId}`,
      { candidates: 8, waiting: 1, sent: 4, failed: 1, skipped: 1, delivered: 1, bounced: 1, complained: 1, unresolved: 1 },
    ]]));
    await expect(sends.progressStats(tenantId, [`campaign-${tenantId}`])).resolves.toEqual(new Map([[
      `campaign-${tenantId}`,
      { queued: 1, unresolved: 1 },
    ]]));
    await expect(sends.results('tenant-a', [`campaign-${tenantId}`])).resolves.toEqual(new Map());

    const runs = createSchedulerRunRepository(db);
    await runs.start({
      id: 'run-results', kind: 'marketing_tick', trigger: 'cron', startedAt: NOW,
      finishedAt: null, durationMs: null, status: 'running', idle: false, error: null,
      totals: { campaignsTouched: 0, sendsAttempted: 0, sent: 0, failed: 0, skipped: 0, reEnqueued: false },
      createdAt: NOW,
    });
    await runs.finalize('run-results', {
      finishedAt: '1998-07-22T00:00:01.000Z', durationMs: 1000, status: 'completed', idle: false, error: null,
      totals: { campaignsTouched: 1, sendsAttempted: 1, sent: 1, failed: 0, skipped: 0, reEnqueued: false },
      tenants: [{
        id: 'run-results-tenant', runId: 'run-results', tenantId, campaignsTouched: 1, batchSize: 1,
        sent: 7, failed: 2, skipped: 3, budgetComputed: 10, budgetUsed: 1, errors: [], createdAt: NOW,
      }],
    });
    await db.update(campaignSends).set({ runId: 'run-results' }).where(eq(campaignSends.id, 'results-delivered'));

    await expect(runs.listForTenant(tenantId, { campaignId: `campaign-${tenantId}`, limit: 25 }))
      .resolves.toMatchObject({ items: [{ run: { id: 'run-results' }, campaignCounts: { sent: 1, failed: 0, skipped: 0 } }] });
    await expect(runs.listForTenant(tenantId, { campaignId: 'missing-campaign', limit: 25 }))
      .resolves.toMatchObject({ items: [] });

    for (const [id, status, errors] of [
      ['run-results-idle', 'completed', []],
      ['run-results-failed-empty', 'failed', ['SES credentials unavailable']],
    ] as const) {
      await runs.start({
        id, kind: 'marketing_tick', trigger: 'cron', startedAt: NOW, finishedAt: null, durationMs: null,
        status: 'running', idle: false, error: null,
        totals: { campaignsTouched: 0, sendsAttempted: 0, sent: 0, failed: 0, skipped: 0, reEnqueued: false },
        createdAt: NOW,
      });
      await runs.finalize(id, {
        finishedAt: '1998-07-22T00:00:01.000Z', durationMs: 1000, status,
        idle: status === 'completed',
        error: status === 'failed' ? 'SES credentials unavailable' : null,
        totals: { campaignsTouched: 0, sendsAttempted: 0, sent: 0, failed: 0, skipped: 0, reEnqueued: false },
        tenants: [{
          id: `${id}-tenant`, runId: id, tenantId, campaignsTouched: 0, batchSize: 0,
          sent: 0, failed: 0, skipped: 0, budgetComputed: 0, budgetUsed: 0, errors: [...errors], createdAt: NOW,
        }],
      });
    }
    const visibleRunIds = (await runs.listForTenant(tenantId, { limit: 25 })).items.map(({ run }) => run.id);
    expect(visibleRunIds).toContain('run-results-failed-empty');
    expect(visibleRunIds).not.toContain('run-results-idle');
    expect((await runs.listForTenant(tenantId, { includeIdle: true, limit: 25 })).items.map(({ run }) => run.id))
      .toContain('run-results-idle');
  });

  it('counts reputation from the sent cohort instead of accepted-event fixtures', async () => {
    const tenantId = 'tenant-reputation';
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Reputation', createdAt: NOW });
    await createConsentDefinitionRepository(db).create(tenantId, definition(tenantId), version(tenantId));
    await createCampaignRepository(db).create(tenantId, campaign(tenantId));
    const consent: MarketingConsent = {
      id: 'consent-reputation', tenantId, memberId: null, email: 'member@example.test',
      definitionId: `definition-${tenantId}`, definitionVersion: 1, wordingSnapshot: 'Newsletter',
      documentRefSnapshot: { mode: 'url', url: 'https://example.test/legal' },
      status: 'confirmed', previousId: null, source: 'api',
      evidence: { collectedAt: NOW, proofRef: 'fixture' }, occurredAt: NOW,
    };
    await createMarketingConsentRepository(db).record(tenantId, consent);
    const sends = createCampaignSendRepository(db);
    const send = (id: string, sentAt: string): CampaignSend => ({
      id, tenantId, campaignId: `campaign-${tenantId}`, source: 'api',
      memberId: null, email: `${id}@example.test`, subject: 'Reputation',
      consentRowId: consent.id, unsubscribeTokenId: null, status: 'sent',
      skipReason: null, sesMessageId: `ses-${id}`, deliveryStatus: null,
      deliveryOccurredAt: null, idempotencySource: null, renderedBodyPurgedAt: null,
      createdAt: sentAt, sentAt,
    });
    await sends.claimRecipient(tenantId, send('recent-hard', '1998-07-21T00:00:00.000Z'));
    await sends.claimRecipient(tenantId, send('recent-complaint', '1998-07-20T00:00:00.000Z'));
    await sends.claimRecipient(tenantId, send('old-hard', '1998-07-10T00:00:00.000Z'));
    const events = createEmailEventRepository(db);
    for (const [id, refId, type, occurredAt] of [
      ['hard-late', 'recent-hard', 'bounced', '1998-07-22T00:00:00.000Z'],
      ['complaint-recent', 'recent-complaint', 'complained', '1998-07-21T00:00:00.000Z'],
      ['hard-old-send', 'old-hard', 'bounced', '1998-07-21T00:00:00.000Z'],
    ] as const) {
      await events.append(tenantId, emailEventSchema.parse({
        id, tenantId, mailKind: 'marketing', refId, type, occurredAt,
        meta: type === 'bounced'
          ? { classification: 'hard', rawProviderPayload: {} }
          : { rawProviderPayload: {} },
        createdAt: occurredAt,
      }));
    }
    await events.append(tenantId, emailEventSchema.parse({
      id: 'accepted-without-send', tenantId, mailKind: 'marketing',
      refId: 'missing-send', type: 'accepted', occurredAt: NOW,
      meta: { sesMessageId: 'missing' }, createdAt: NOW,
    }));

    expect(await events.reputationCounts(tenantId, {
      since: '1998-07-15T00:00:00.000Z',
      until: '1998-07-22T00:00:00.000Z',
    })).toEqual({ sends: 2, hardBounces: 1, complaints: 1 });
  });

  it('lists tenant-scoped transactional and marketing sends with one stable keyset', async () => {
    const tenantId = 'tenant-send-view';
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Send view', createdAt: NOW });
    await createConsentDefinitionRepository(db).create(tenantId, definition(tenantId), version(tenantId));
    await createCampaignRepository(db).create(tenantId, campaign(tenantId));
    const consent: MarketingConsent = {
      id: 'consent-send-view', tenantId, memberId: null, email: 'member@example.test',
      definitionId: `definition-${tenantId}`, definitionVersion: 1, wordingSnapshot: 'Newsletter',
      documentRefSnapshot: { mode: 'url', url: 'https://example.test/legal' }, status: 'confirmed',
      previousId: null, source: 'api', evidence: { collectedAt: NOW, proofRef: 'fixture' }, occurredAt: NOW,
    };
    await createMarketingConsentRepository(db).record(tenantId, consent);
    await db.insert(schedulerRuns).values({
      id: 'run-send-view',
      kind: 'marketing_tick',
      trigger: 'cron',
      startedAt: NOW,
      finishedAt: '1998-07-22T00:00:01.000Z',
      durationMs: 1000,
      status: 'completed',
      error: null,
      totals: {
        campaignsTouched: 1, sendsAttempted: 2, sent: 2, failed: 0, skipped: 0, reEnqueued: false,
      },
      createdAt: NOW,
    });
    await createCampaignSendRepository(db).claimRecipient(tenantId, {
      id: 'marketing-send-view', runId: 'run-send-view', tenantId,
      campaignId: `campaign-${tenantId}`, source: 'broadcast',
      memberId: null, email: consent.email, subject: 'Campaign subject', consentRowId: consent.id,
      unsubscribeTokenId: null, status: 'sent', skipReason: null, sesMessageId: 'ses-marketing-view',
      deliveryStatus: 'delivered', deliveryOccurredAt: '1998-07-22T02:01:00.000Z',
      idempotencySource: null, renderedBodyPurgedAt: null, createdAt: '1998-07-22T02:00:00.000Z',
      sentAt: '1998-07-22T02:00:30.000Z',
    });
    await db.insert(emailOutbox).values({
      id: 'transactional-send-view', tenantId, kind: 'welcome-sign-in', to: ' Member@Example.Test ',
      payload: {
        kind: 'welcome-sign-in', language: 'en', tenantName: 'Send view',
        actionUrl: 'https://example.test/sign-in',
      },
      status: 'sent', attempts: 1, nextAttemptAt: '1998-07-22T03:00:00.000Z', lastError: null,
      createdAt: '1998-07-22T03:00:00.000Z', sentAt: '1998-07-22T03:00:30.000Z',
      sesMessageId: 'ses-transactional-view', deliveryStatus: null, deliveryOccurredAt: null,
      sourceApp: 'orders-app', tenantTransportRequired: true,
    });
    await createEmailEventRepository(db).append(tenantId, emailEventSchema.parse({
      id: 'transactional-send-view-accepted',
      tenantId,
      mailKind: 'transactional',
      refId: 'transactional-send-view',
      type: 'accepted',
      occurredAt: '1998-07-22T03:00:30.000Z',
      meta: { sesMessageId: 'ses-transactional-view', runId: 'run-send-view' },
      createdAt: '1998-07-22T03:00:30.000Z',
    }));

    const repository = createEmailSendRepository(db, { compute: (tenantId, email) => tenantId + ':' + email });
    const first = await repository.listPage(tenantId, { limit: 1 });
    expect(first.sends.map(({ kind, id }) => ({ kind, id }))).toEqual([
      { kind: 'transactional', id: 'transactional-send-view' },
    ]);
    expect(first.sends[0]).toMatchObject({
      sourceKind: 'welcome-sign-in',
      transport: 'platform',
    });
    expect(JSON.stringify(first.sends[0])).not.toContain('https://example.test/sign-in');
    expect(first.nextCursor).not.toBeNull();
    if (first.nextCursor === null) throw new Error('Expected another unified send page');
    const second = await repository.listPage(tenantId, { cursor: first.nextCursor, limit: 1 });
    expect(second.sends.map(({ kind, id }) => ({ kind, id }))).toEqual([
      { kind: 'marketing', id: 'marketing-send-view' },
    ]);
    expect(await repository.listByEmailAcrossKinds(tenantId, ' MEMBER@example.test ')).toHaveLength(2);
    expect((await repository.listPage(tenantId, { runId: 'run-send-view', limit: 25 })).sends)
      .toHaveLength(2);
    expect((await repository.listPage(tenantId, { runId: 'other-run', limit: 25 })).sends)
      .toHaveLength(0);
    expect((await repository.listPage(tenantId, { sourceApp: 'orders-app', limit: 25 })).sends)
      .toMatchObject([{ id: 'transactional-send-view', sourceApp: 'orders-app' }]);
    expect(await repository.findById('tenant-b', 'marketing', 'marketing-send-view')).toBeNull();
  });

  it('indexes normalized exact recipient lookups for both send projections', async () => {
    const client = new pg.Client({ connectionString: testUrl });
    await client.connect();
    const rows = await (async () => {
      try {
        const result = await client.query<{ indexname: string }>(`
          select indexname
          from pg_indexes
          where schemaname = 'public'
            and indexname in (
              'campaign_sends_tenant_email_created_id_idx',
              'email_outbox_tenant_normalized_to_created_id_idx'
            )
          order by indexname
        `);
        return result.rows;
      } finally {
        await client.end();
      }
    })();

    expect(rows.map((row) => row.indexname)).toEqual([
      'campaign_sends_tenant_email_created_id_idx',
      'email_outbox_tenant_normalized_to_created_id_idx',
    ]);
  });

  it('stores only tenant-scoped layouts with one content slot', async () => {
    const repository = createEmailLayoutRepository(db);
    const layout: EmailLayout = {
      id: 'layout-a', tenantId: 'tenant-a', name: 'Default', bodyHtml: '<main>{{{content}}}</main>',
      createdAt: NOW, updatedAt: NOW,
    };
    await repository.create('tenant-a', layout);
    expect(await repository.findById('tenant-a', layout.id)).toEqual(layout);
    expect(await repository.findById('tenant-b', layout.id)).toBeNull();
    expect(await repository.list('tenant-a')).toEqual([layout]);
    expect(await repository.update('tenant-a', { ...layout, name: 'Newsletter' })).toEqual({ ...layout, name: 'Newsletter' });
    await expect(repository.create('tenant-a', { ...layout, id: 'invalid', bodyHtml: '<main>No slot</main>' }))
      .rejects.toThrow();
  });

  it('keeps published hosted document versions immutable and edits only the active draft', async () => {
    const repository = createTenantDocumentRepository(db);
    const document: TenantDocument = {
      id: 'document-a', tenantId: 'tenant-a', slug: 'privacy', title: 'Privacy', status: 'draft',
      createdAt: NOW, updatedAt: NOW,
    };
    const first: TenantDocumentVersion = {
      id: 'document-version-a-1', tenantId: 'tenant-a', documentId: document.id, version: 1,
      content: '# First', publishedAt: null, createdAt: NOW, createdBy: 'staff',
    };
    await repository.create('tenant-a', document, first);
    expect(await repository.publishDraft('tenant-a', document.id, NOW)).not.toBeNull();
    expect(await repository.findPublishedVersionById('tenant-a', first.id)).toMatchObject({
      document: { slug: 'privacy' },
      version: { id: first.id, version: 1 },
    });
    expect(await repository.findPublishedVersionById('tenant-b', first.id)).toBeNull();
    const second = { id: 'document-version-a-2', content: '# Second', createdAt: '1998-07-22T01:00:00.000Z', createdBy: 'staff' };
    const change = { title: 'Privacy', updatedAt: second.createdAt };
    expect(await repository.saveDraft('tenant-b', document.id, change, second)).toBeNull();
    await repository.saveDraft('tenant-a', document.id, change, second);
    await repository.saveDraft('tenant-a', document.id, change, { ...second, content: '# Revised second' });
    expect((await repository.listVersions('tenant-a', document.id)).map(({ version, content, publishedAt }) => ({ version, content, publishedAt }))).toEqual([
      { version: 1, content: '# First', publishedAt: NOW },
      { version: 2, content: '# Revised second', publishedAt: null },
    ]);
    expect(await repository.findById('tenant-b', document.id)).toBeNull();
  });

  it.each([false, true])('emits a typed member event when a marketing email is sent (redacted: %s)', async (redacted) => {
    const tenantId = `tenant-marketing-member-event-${String(redacted)}`;
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Member event', createdAt: NOW });
    await db.insert(members).values({
      id: 'member-marketing-email',
      tenantId,
      userId: 'user-marketing-email',
      email: 'member-marketing@example.test',
      createdAt: NOW,
    });
    await createConsentDefinitionRepository(db).create(tenantId, definition(tenantId), version(tenantId));
    await createCampaignRepository(db).create(tenantId, campaign(tenantId));
    const consent: MarketingConsent = {
      id: `consent-${tenantId}`,
      tenantId,
      memberId: 'member-marketing-email',
      email: 'member-marketing@example.test',
      definitionId: `definition-${tenantId}`,
      definitionVersion: 1,
      wordingSnapshot: 'Newsletter',
      documentRefSnapshot: { mode: 'url', url: 'https://example.test/legal' },
      status: 'confirmed',
      previousId: null,
      source: 'api',
      evidence: { collectedAt: NOW, proofRef: 'fixture' },
      occurredAt: NOW,
    };
    await createMarketingConsentRepository(db).record(tenantId, consent);
    const pending: CampaignSend = {
      id: `marketing-member-event-${String(redacted)}`,
      tenantId,
      campaignId: `campaign-${tenantId}`,
      source: 'broadcast',
      memberId: 'member-marketing-email',
      email: consent.email,
      subject: 'Campaign subject',
      consentRowId: consent.id,
      unsubscribeTokenId: null,
      status: 'pending',
      skipReason: null,
      sesMessageId: null,
      deliveryStatus: null,
      deliveryOccurredAt: null,
      idempotencySource: null,
      renderedBodyPurgedAt: null,
      createdAt: NOW,
      sentAt: null,
    };
    const sends = createCampaignSendRepository(db);
    await sends.claimRecipient(tenantId, pending);
    if (redacted) await db.update(campaignSends).set({ redactedAt: NOW }).where(and(eq(campaignSends.tenantId, tenantId), eq(campaignSends.id, pending.id)));
    await sends.update(tenantId, {
      ...pending,
      status: 'sent',
      sesMessageId: `ses-${tenantId}`,
      sentAt: NOW,
    });

    expect(await createMemberEventRepository(db).listForMember(
      tenantId,
      'member-marketing-email',
    )).toContainEqual(expect.objectContaining({
      type: 'email-sent',
      payload: {
        sendId: pending.id,
        mailKind: 'marketing',
        subject: redacted ? 'marketing-campaign' : 'Campaign subject',
        source: 'broadcast',
        transport: 'tenant-ses',
      },
    }));
  });
});

describe('hosted document drafts saved during another change of the same document', () => {
  const TENANT = 'tenant-a';
  const PUBLISHED_AT = '1998-07-22T02:00:00.000Z';
  const SAVED_AT = '1998-07-22T03:00:00.000Z';
  type DocumentRepository = ReturnType<typeof createTenantDocumentRepository>;

  const createDraft = async (documentId: string) => {
    await createTenantDocumentRepository(db).create(TENANT, {
      id: documentId, tenantId: TENANT, slug: documentId, title: 'Terms', status: 'draft', createdAt: NOW, updatedAt: NOW,
    }, {
      id: `${documentId}-v1`, tenantId: TENANT, documentId, version: 1,
      content: '# First', publishedAt: null, createdAt: NOW, createdBy: 'staff',
    });
  };

  const save = (documents: DocumentRepository, documentId: string, content: string) => saveTenantDocumentDraft(
    deliveryCtx(TENANT), { documentId, title: `Terms ${content}`, content },
    { documents, ids: { nextId: () => crypto.randomUUID() }, clock: { nowIso: () => SAVED_AT } },
  );
  const publish = (documents: DocumentRepository, documentId: string) => publishTenantDocument(
    deliveryCtx(TENANT), { documentId }, { documents, clock: { nowIso: () => PUBLISHED_AT } },
  );

  const saveWaitingFor = async (documentId: string, change: (documents: DocumentRepository) => Promise<unknown>) => {
    let saving: Promise<PromiseSettledResult<Awaited<ReturnType<typeof save>>>[]> = Promise.resolve([]);
    await withObserver(async (observer) => {
      await whileUncommitted((tx) => change(createTenantDocumentRepository(tx)), async (blockerPid) => {
        saving = Promise.allSettled([save(createTenantDocumentRepository(db), documentId, '# Next')]);
        await untilBlockedBy(observer, blockerPid);
      });
    });
    return saving;
  };

  const storedVersions = async (documentId: string) =>
    (await createTenantDocumentRepository(db).listVersions(TENANT, documentId))
      .map(({ version, content, publishedAt }) => ({ version, content, publishedAt }));

  it('keeps the first publication that commits while the save waits', async () => {
    const documentId = 'document-first-publication';
    await createDraft(documentId);

    const saved = await saveWaitingFor(documentId, (documents) => publish(documents, documentId));

    expect(await createTenantDocumentRepository(db).findLatestPublished(TENANT, documentId)).toMatchObject({
      document: { status: 'published', title: 'Terms # Next', updatedAt: SAVED_AT },
      version: { version: 1, content: '# First', publishedAt: PUBLISHED_AT },
    });
    expect(await storedVersions(documentId)).toEqual([
      { version: 1, content: '# First', publishedAt: PUBLISHED_AT },
      { version: 2, content: '# Next', publishedAt: null },
    ]);
    expect(saved).toMatchObject([{ status: 'fulfilled', value: { ok: true, value: { document: { status: 'published' } } } }]);
  });

  it('numbers the draft after a publication it waited for when the session default is repeatable read', async () => {
    const documentId = 'document-waited-publication';
    await createDraft(documentId);

    expect(await takeAfterHolderCommits({
      databaseUrl: testUrl,
      sessionDefault: 'repeatable read',
      hold: (tx) => publish(createTenantDocumentRepository(tx), documentId),
      take: (session) => save(createTenantDocumentRepository(session), documentId, '# Next'),
    })).toMatchObject({ ok: true });

    expect(await storedVersions(documentId)).toEqual([
      { version: 1, content: '# First', publishedAt: PUBLISHED_AT },
      { version: 2, content: '# Next', publishedAt: null },
    ]);
  });

  it('numbers the draft after a version that was published while the save waited', async () => {
    const documentId = 'document-next-publication';
    await createDraft(documentId);
    await publish(createTenantDocumentRepository(db), documentId);

    const saved = await saveWaitingFor(documentId, async (documents) => {
      await save(documents, documentId, '# Second');
      await publish(documents, documentId);
    });

    expect(saved).toMatchObject([{ status: 'fulfilled', value: { ok: true } }]);
    expect(await storedVersions(documentId)).toEqual([
      { version: 1, content: '# First', publishedAt: PUBLISHED_AT },
      { version: 2, content: '# Second', publishedAt: PUBLISHED_AT },
      { version: 3, content: '# Next', publishedAt: null },
    ]);
  });

  it('completes a save that overlaps a publication waiting for the same version', async () => {
    const documentId = 'document-lock-order';
    await createDraft(documentId);
    const documents = createTenantDocumentRepository(db);
    let overlapping: Promise<PromiseSettledResult<{ ok: boolean }>[]> = Promise.resolve([]);

    await withObserver(async (observer) => {
      await whileUncommitted(
        (tx) => tx.select().from(tenantDocumentVersions).where(eq(tenantDocumentVersions.documentId, documentId)).for('update'),
        async (blockerPid) => {
          const publishing = publish(documents, documentId);
          const [publisherPid] = await untilBlockedBy(observer, blockerPid);
          if (publisherPid === undefined) throw new Error('The publication did not wait');
          overlapping = Promise.allSettled([publishing, save(documents, documentId, '# Next')]);
          await untilBlockedBy(observer, publisherPid);
        },
      );
    });

    expect(await overlapping).toMatchObject([
      { status: 'fulfilled', value: { ok: true } }, { status: 'fulfilled', value: { ok: true } },
    ]);
    expect(await storedVersions(documentId)).toEqual([
      { version: 1, content: '# First', publishedAt: PUBLISHED_AT },
      { version: 2, content: '# Next', publishedAt: null },
    ]);
  });
});

describe('consent definition updates during another update of the same definition', () => {
  const TENANT = 'tenant-a';
  const LEGAL_URL = 'https://example.test/legal';
  const UPDATED_AT = '1998-07-22T04:00:00.000Z';
  type Change = Omit<Parameters<typeof updateMarketingConsentDefinition>[1], 'definitionId'>;

  const ids = { nextId: (): string => crypto.randomUUID() };
  const clock = { nowIso: () => UPDATED_AT };
  const tokens = { nextToken: () => crypto.randomUUID() };
  const relabelled = (label: string): Change => ({
    label, doubleOptIn: false, footerLabel: `${label} footer`, documentRef: { mode: 'url', url: LEGAL_URL }, status: 'active',
  });

  const createDefinition = async (definitionId: string) => {
    await createConsentDefinitionRepository(db).create(
      TENANT,
      { ...definition(TENANT), id: definitionId, key: definitionId, doubleOptIn: false },
      { ...version(TENANT), id: `${definitionId}-v1`, definitionId },
    );
  };

  const update = (connection: Db, definitionId: string, change: Change, tenantId = TENANT, nextIds = ids) => updateMarketingConsentDefinition(
    deliveryCtx(tenantId), { definitionId, ...change },
    { definitions: createConsentDefinitionRepository(connection), ids: nextIds, clock },
  );

  const updateWaitingFor = async (definitionId: string, change: Change, earlier: (tx: Db) => Promise<unknown>) => {
    let updating: Promise<PromiseSettledResult<Awaited<ReturnType<typeof update>>>[]> = Promise.resolve([]);
    await withObserver(async (observer) => {
      await whileUncommitted(earlier, async (blockerPid) => {
        updating = Promise.allSettled([update(db, definitionId, change)]);
        await untilBlockedBy(observer, blockerPid);
      });
    });
    return updating;
  };

  const storedWordings = async (definitionId: string) =>
    (await createConsentDefinitionRepository(db).listVersions(TENANT, definitionId)).map((row) => ({ version: row.version, label: row.label }));

  const signupFormWording = async (definitionId: string) => {
    const infrastructure = { clock, ids, hmac: createEmailHmac(Buffer.alloc(32, 1).toString('base64')), contentHash: createContentHash() };
    const deps = {
      ...infrastructure, tokens, dispatchEmail: () => undefined,
      forms: createMarketingSignupFormRepository(db, infrastructure), transaction: createMarketingSignupTransaction(db, infrastructure),
    };
    const created = await createMarketingSignupForm(deliveryCtx(TENANT), {
      slug: definitionId, name: 'Newsletter', consentDefinitionId: definitionId, status: 'active', successText: { en: 'Thank you', pl: 'Thank you' },
    }, deps);
    if (!created.ok) throw new Error(created.error.message);
    const email = `signup-${definitionId}@example.test`;
    const submitted = await submitMarketingSignupForm(TENANT, definitionId, { email, token: created.value.form.token }, {
      ipHash: 'ip-hash', userAgent: 'Test client', language: 'en', confirmationBaseUrl: 'https://example.test/confirm',
    }, deps);
    if (!submitted.ok) throw new Error(submitted.error.message);
    return { form: created.value.form.consentVersion.label, recorded: await recordedWording(definitionId, email) };
  };

  const recordedWording = async (definitionId: string, email: string) =>
    (await createMarketingConsentRepository(db).listByEmail(TENANT, email, definitionId))
      .map((row) => ({ version: row.definitionVersion, label: row.wordingSnapshot }));

  const consentRecordWordings = async (definitionId: string) => {
    const deps = {
      definitions: createConsentDefinitionRepository(db), consents: createMarketingConsentRepository(db),
      confirmations: createConsentConfirmationTokenRepository(db), members: createMemberRepository(db),
      tenants: createTenantRepository(db), outbox: createEmailOutboxRepository(db), ids, tokens, clock,
    };
    const evidence = { collectedAt: UPDATED_AT, proofRef: 'consent-definition-overlap' };
    const memberEmail = `member-${definitionId}@example.test`;
    const checkoutEmail = `checkout-${definitionId}@example.test`;
    const confirmationBaseUrl = 'https://example.test/confirm';
    expect(await recordMarketingConsent(deliveryCtx(TENANT), {
      email: memberEmail, memberId: null, definitionId, evidence, source: 'api', confirmationBaseUrl,
    }, deps)).toMatchObject({ ok: true });
    expect(await recordCheckoutMarketingConsents(deliveryCtx(TENANT), {
      email: checkoutEmail, selectedDefinitionIds: [definitionId], attachedDefinitionIds: [definitionId], evidence, confirmationBaseUrl,
    }, deps)).toMatchObject({ ok: true, value: { recorded: 1 } });
    return { member: await recordedWording(definitionId, memberEmail), checkout: await recordedWording(definitionId, checkoutEmail) };
  };

  const offeredWording = async (definitionId: string) => {
    const productId = `product-${definitionId}`;
    await db.insert(products).values({
      id: productId, tenantId: TENANT, slug: productId, type: 'digital_download', title: 'Download', description: '',
      priceCents: 100, currency: 'PLN', published: true, checkoutConsentDefinitionIds: [definitionId], createdAt: NOW,
    });
    const tenantRepository = createTenantRepository(db);
    const tenant = await tenantRepository.findById(TENANT);
    if (tenant === null) throw new Error('The tenant is missing');
    const offer = await getPublicOffer(tenant, {
      courses: createCourseRepository(db), lessons: createCourseLessonRepository(db), products: createProductRepository(db),
      prices: createProductPriceRepository(db), tenants: tenantRepository, definitions: createConsentDefinitionRepository(db),
      documents: createTenantDocumentRepository(db),
    }, productId);
    if (!offer.ok) throw new Error(offer.error.message);
    return offer.value.products.flatMap(({ marketingConsents: offered }) => offered.map(({ label }) => label));
  };

  it('numbers the wording after the version it waited for when the session default is repeatable read', async () => {
    const definitionId = 'consent-waited-wording';
    await createDefinition(definitionId);

    expect(await takeAfterHolderCommits({
      databaseUrl: testUrl,
      sessionDefault: 'repeatable read',
      hold: (tx) => update(tx, definitionId, relabelled('Second')),
      take: (session) => update(session, definitionId, relabelled('Third')),
    })).toMatchObject({ ok: true });

    expect(await storedWordings(definitionId)).toEqual([
      { version: 1, label: 'Newsletter' }, { version: 2, label: 'Second' }, { version: 3, label: 'Third' },
    ]);
  });

  it('numbers the wording after the version that committed while the update waited', async () => {
    const definitionId = 'consent-next-wording';
    await createDefinition(definitionId);

    const updated = await updateWaitingFor(definitionId, relabelled('Third'), (tx) => update(tx, definitionId, relabelled('Second')));

    expect(updated).toMatchObject([{ status: 'fulfilled', value: { ok: true, value: {
      definition: { footerLabel: 'Third footer' }, versions: [{ version: 1 }, { version: 2 }, { version: 3, label: 'Third' }],
    } } }]);
    expect(await storedWordings(definitionId)).toEqual([
      { version: 1, label: 'Newsletter' }, { version: 2, label: 'Second' }, { version: 3, label: 'Third' },
    ]);
    expect(await createConsentDefinitionRepository(db).findById(TENANT, definitionId)).toMatchObject({ footerLabel: 'Third footer' });
  });

  it('gives every reader the wording of the last update when it restores the one replaced while it waited', async () => {
    const definitionId = 'consent-restored-wording';
    await createDefinition(definitionId);

    const updated = await updateWaitingFor(definitionId, relabelled('Newsletter'), (tx) => update(tx, definitionId, relabelled('Second')));

    expect(updated).toMatchObject([{ status: 'fulfilled', value: { ok: true } }]);
    expect(await storedWordings(definitionId)).toEqual([
      { version: 1, label: 'Newsletter' }, { version: 2, label: 'Second' }, { version: 3, label: 'Newsletter' },
    ]);
    const last = { version: 3, label: 'Newsletter' };
    expect(await signupFormWording(definitionId)).toEqual({ form: 'Newsletter', recorded: [last] });
    expect(await consentRecordWordings(definitionId)).toEqual({ member: [last], checkout: [last] });
    expect(await offeredWording(definitionId)).toEqual(['Newsletter']);
  });

  it('adds one version when both updates carry the same wording', async () => {
    const definitionId = 'consent-same-wording';
    await createDefinition(definitionId);

    const updated = await updateWaitingFor(definitionId, relabelled('Second'), (tx) => update(tx, definitionId, relabelled('Second')));

    expect(updated).toMatchObject([{ status: 'fulfilled', value: { ok: true } }]);
    expect(await storedWordings(definitionId)).toEqual([{ version: 1, label: 'Newsletter' }, { version: 2, label: 'Second' }]);
  });

  it('refers to the hosted document version that was published while the update waited', async () => {
    const definitionId = 'consent-hosted-wording';
    const documentId = 'document-consent-wording';
    const documentClock = { nowIso: () => NOW };
    await createDefinition(definitionId);
    await createTenantDocumentRepository(db).create(TENANT, {
      id: documentId, tenantId: TENANT, slug: documentId, title: 'Terms', status: 'draft', createdAt: NOW, updatedAt: NOW,
    }, {
      id: `${documentId}-v1`, tenantId: TENANT, documentId, version: 1, content: '# First', publishedAt: null, createdAt: NOW, createdBy: 'staff',
    });
    const publish = (connection: Db) => publishTenantDocument(
      deliveryCtx(TENANT), { documentId }, { documents: createTenantDocumentRepository(connection), clock: documentClock },
    );
    await publish(db);
    const hosted = (label: string): Change => ({ ...relabelled(label), documentRef: { mode: 'hosted', documentId } });

    const updated = await updateWaitingFor(definitionId, hosted('Third'), async (tx) => {
      await saveTenantDocumentDraft(deliveryCtx(TENANT), { documentId, title: 'Terms', content: '# Second' }, {
        documents: createTenantDocumentRepository(tx), ids: { nextId: () => `${documentId}-v2` }, clock: documentClock,
      });
      await publish(tx);
      await update(tx, definitionId, hosted('Second'));
    });

    expect(updated).toMatchObject([{ status: 'fulfilled', value: { ok: true } }]);
    expect((await createConsentDefinitionRepository(db).listVersions(TENANT, definitionId)).at(-1)).toMatchObject({
      version: 3, label: 'Third', documentVersionRef: { mode: 'hosted', documentVersionId: `${documentId}-v2` },
    });
  });

  it('keeps the definition unchanged when its new wording cannot be stored', async () => {
    const definitionId = 'consent-unstored-wording';
    await createDefinition(definitionId);
    const before = await createConsentDefinitionRepository(db).findById(TENANT, definitionId);

    await expect(update(db, definitionId, relabelled('Second'), TENANT, { nextId: () => `${definitionId}-v1` })).rejects.toThrow();

    expect(await createConsentDefinitionRepository(db).findById(TENANT, definitionId)).toEqual(before);
    expect(await storedWordings(definitionId)).toEqual([{ version: 1, label: 'Newsletter' }]);
  });

  it('refuses a definition of another workspace', async () => {
    const definitionId = 'consent-other-workspace';
    await createDefinition(definitionId);

    expect(await update(db, definitionId, relabelled('Second'), 'tenant-b')).toMatchObject({ ok: false, error: { code: 'not_found' } });

    expect(await storedWordings(definitionId)).toEqual([{ version: 1, label: 'Newsletter' }]);
  });
});
