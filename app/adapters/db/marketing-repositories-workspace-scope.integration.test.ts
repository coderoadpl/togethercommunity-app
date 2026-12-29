import { asc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { emailEventSchema, tenantSesSettingsSchema, type AutomationIdempotencyKey, type Campaign, type CampaignSend, type ConsentConfirmationToken, type ConsentDefinition, type ConsentDefinitionVersion, type EmailLayout, type MarketingConsent, type Suppression, type TenantDocument, type TenantDocumentVersion, type TenantSesSettings, type UnsubscribeToken } from '#core/domain/index.js';
import type { TenantSesSettingsRepository } from '#core/server/index.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';

import type { Db } from './client.js';
import { createEmailEventRepository } from './email-events.js';
import {
  createAutomationIdempotencyRepository,
  createCampaignRepository,
  createCampaignSendRepository,
  createConsentConfirmationTokenRepository,
  createConsentDefinitionRepository,
  createEmailLayoutRepository,
  createMarketingAudienceRepository,
  createMarketingConsentRepository,
  createMarketingThrottleRepository,
  createSesMaintenanceBackoffRepository,
  createSnsWebhookDeliveryRepository,
  createSuppressionRepository,
  createTenantDocumentRepository,
  createTenantSesSettingsRepository,
  createUnsubscribeTokenRepository,
  sesStateFingerprintOf,
} from './marketing-repositories.js';
import { createTenantDomainRepository } from './repositories.js';
import { campaigns, campaignSends, consentConfirmationTokens, consentDefinitionVersions, emailEvents, emailLayouts, marketingConsents, marketingIdempotencyKeys, marketingOutbox, marketingThrottleBuckets, members, organizationMembers, organizations, organizationSecrets, productGrants, products, suppressions, tenantConfigSources, tenantDocuments, tenantDocumentVersions, tenantSesSettings, tenants, unsubscribeTokens } from './schema.js';
import { createTestDatabase } from './test-database-name.js';
import { rolledBack, whileUncommitted } from './workspace-scope-test-helpers.js';

const baseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const OWN = 'tenant-a';
const OTHER = 'tenant-b';
const SIBLING = 'tenant-c';
const EARLIER = '1998-07-01T00:00:00.000Z';
const NOW = '1998-07-22T00:00:00.000Z';
const LATER = '1998-07-23T00:00:00.000Z';
const ADDRESS = 'reader@example.test';
const LEGAL = { mode: 'url', url: 'https://example.test/legal' } as const;
const hmac = { compute: (_tenantId: string, email: string) => email };

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let db: Db;

const definitionOf = (tenantId: string) => `definition-${tenantId}`;
const campaignOf = (tenantId: string) => `campaign-${tenantId}`;

const definition = (tenantId: string): ConsentDefinition => ({
  id: definitionOf(tenantId), tenantId, key: 'newsletter', kind: 'optional_marketing', channel: 'email', doubleOptIn: true,
  documentRef: LEGAL, status: 'active', createdAt: NOW, updatedAt: NOW,
});

const definitionVersion = (tenantId: string): ConsentDefinitionVersion => ({
  id: `version-${tenantId}`, tenantId, definitionId: definitionOf(tenantId), version: 1, label: 'Newsletter',
  documentVersionRef: LEGAL, createdAt: NOW, createdBy: 'staff',
});

const consent = (tenantId: string, change: Partial<MarketingConsent> = {}): MarketingConsent => ({
  id: `consent-${tenantId}`, tenantId, memberId: null, email: ADDRESS, definitionId: definitionOf(OWN), definitionVersion: 1,
  wordingSnapshot: 'Newsletter', documentRefSnapshot: LEGAL, status: 'granted', previousId: null, source: 'api',
  evidence: { collectedAt: NOW, proofRef: 'fixture' }, occurredAt: NOW, ...change,
});

const confirmationToken = (tenantId: string): ConsentConfirmationToken => ({
  id: `confirmation-${tenantId}`, tenantId, token: `confirmation-token-of-${tenantId}`, marketingConsentRowId: `consent-${tenantId}`,
  createdAt: NOW, expiresAt: '1998-08-22T00:00:00.000Z', usedAt: null,
});

const document = (tenantId: string, status: TenantDocument['status']): TenantDocument => ({
  id: `document-${tenantId}`, tenantId, slug: 'terms', title: 'Terms', status, createdAt: NOW, updatedAt: NOW,
});

const documentVersion = (tenantId: string, change: Partial<TenantDocumentVersion> = {}): TenantDocumentVersion => ({
  id: `document-version-${tenantId}`, tenantId, documentId: `document-${tenantId}`, version: 1, content: 'Terms',
  publishedAt: NOW, createdAt: NOW, createdBy: 'staff', ...change,
});

const layout = (tenantId: string): EmailLayout => ({
  id: `layout-${tenantId}`, tenantId, name: 'Plain', bodyHtml: '<main>{{{content}}}</main>', createdAt: NOW, updatedAt: NOW,
});

const campaign = (tenantId: string, change: Partial<Campaign> = {}): Campaign => ({
  id: campaignOf(tenantId), tenantId, name: 'Campaign', subject: 'Subject', bodyHtml: '<p>Body</p>', bodyText: null, replyTo: null,
  bodySource: '<p>Body</p>', layoutId: null, consentDefinitionId: definitionOf(tenantId), audienceVersion: 1, audience: null,
  audienceSnapshotId: null, snapshotMaxContactId: null, cursorContactId: null, candidateCount: 0, skipped: 0, audienceFilter: null,
  status: 'running', sendAt: null, snapshotMaxMemberId: null, cursorMemberId: null, toSend: 0, sent: 0, failed: 0, lockedUntil: null,
  lockedBy: null, errorCount: 0, pausedReason: null, audienceNameSnapshot: null, consentLabelSnapshot: null, startedAt: NOW,
  finishedAt: null, createdAt: NOW, ...change,
});

const draftRead = (tenantId: string) => ({
  status: 'draft', sendAt: null, audienceVersion: 1, consentDefinitionId: definitionOf(tenantId), audienceFilter: null, runNumber: 0,
} as const);

const send = (tenantId: string, change: Partial<CampaignSend> = {}): CampaignSend => ({
  id: `send-${tenantId}`, tenantId, campaignId: campaignOf(tenantId), source: 'broadcast', memberId: null, email: ADDRESS,
  subject: 'Campaign subject', consentRowId: null, unsubscribeTokenId: null, status: 'pending', skipReason: null, sesMessageId: null,
  deliveryStatus: null, deliveryOccurredAt: null, idempotencySource: null, renderedBodyPurgedAt: null, createdAt: NOW, sentAt: null, ...change,
});

const uncertainOutboxRow = (tenantId: string, campaignSendId: string) => ({
  id: `outbox-${tenantId}`, tenantId, campaignSendId, status: 'uncertain' as const, nextAttemptAt: EARLIER,
  uncertainAt: EARLIER, createdAt: EARLIER, updatedAt: EARLIER,
});

const opened = (tenantId: string, refId: string) => emailEventSchema.parse({
  id: `opened-${tenantId}-${refId}`, tenantId, mailKind: 'marketing', refId, type: 'opened', occurredAt: NOW,
  meta: { rawProviderPayload: {} }, createdAt: NOW,
});

const suppression = (tenantId: string, change: Partial<Suppression> = {}): Suppression => ({
  id: `suppression-${tenantId}`, tenantId, email: ADDRESS, emailHmac: ADDRESS, reason: 'manual', sourceRef: null, meta: null,
  createdAt: NOW, liftedAt: null, liftedBy: null, ...change,
});

const unsubscribeToken = (tenantId: string, usedAt: string | null = null): UnsubscribeToken => ({
  id: `unsubscribe-${tenantId}`, tenantId, token: `unsubscribe-token-of-${tenantId}`, email: ADDRESS, memberId: null,
  campaignSendId: null, scope: 'all_marketing', createdAt: NOW, usedAt,
});

const idempotencyKey = (tenantId: string): AutomationIdempotencyKey => ({
  id: `idempotency-${tenantId}`, tenantId, key: 'request-1', requestMethod: 'POST', requestPath: '/messages', requestHash: 'hash',
  resourceId: null, claimedAt: NOW, expiresAt: LATER,
});

const member = (tenantId: string, change: { id?: string; email?: string } = {}) => ({
  id: 'member-1', tenantId, userId: `user-${tenantId}`, email: ADDRESS, createdAt: NOW, ...change,
});

const product = (tenantId: string, id: string) => ({
  id, tenantId, slug: id, title: 'Course', description: 'Course', priceCents: 0, currency: 'PLN', createdAt: NOW,
});

const grant = (tenantId: string, productId: string) => ({
  id: `grant-${tenantId}`, tenantId, memberId: 'member-1', productId, source: 'manual' as const, createdAt: NOW,
});

const storeCampaigns = async (change: Partial<Campaign> = {}) => {
  await createCampaignRepository(db).create(OWN, campaign(OWN, change));
  await createCampaignRepository(db).create(OTHER, campaign(OTHER, change));
};

const storeCampaignsWithSends = async (otherSend: Partial<CampaignSend> = {}) => {
  await storeCampaigns();
  await db.insert(campaignSends).values([send(OWN), send(OTHER, otherSend)]);
};

const storedCampaign = async (tenantId: string) => (await db.select().from(campaigns).where(eq(campaigns.id, campaignOf(tenantId))))[0];
const storedSend = async (id: string) => (await db.select().from(campaignSends).where(eq(campaignSends.id, id)))[0];
const storedDocumentVersion = async (id: string) => (await db.select().from(tenantDocumentVersions).where(eq(tenantDocumentVersions.id, id)))[0];

beforeAll(async () => {
  database = await createTestDatabase('together_marketing_repositories_scope_test', baseUrl);
  db = database.db;
}, 60_000);

afterAll(async () => { await database?.close(); });

beforeEach(async () => {
  await db.insert(tenants).values([
    { id: OWN, slug: OWN, name: 'A', createdAt: NOW },
    { id: OTHER, slug: OTHER, name: 'B', createdAt: NOW },
  ]);
  const definitions = createConsentDefinitionRepository(db);
  await definitions.create(OWN, definition(OWN), definitionVersion(OWN));
  await definitions.create(OTHER, definition(OTHER), definitionVersion(OTHER));
});

afterEach(async () => {
  await db.delete(tenants).where(inArray(tenants.id, [OWN, OTHER, SIBLING]));
  await db.delete(organizations);
  await db.delete(emailEvents).where(inArray(emailEvents.tenantId, [OWN, OTHER]));
});

describe('marketing consent statements stay inside one workspace', () => {
  it('does not start the retention of a consent the same address gave in another workspace', async () => {
    const repository = createMarketingConsentRepository(db);
    await repository.record(OTHER, consent(OTHER));

    await repository.record(OWN, consent(OWN, { status: 'withdrawn' }));

    expect(await db.select({ retentionStartedAt: marketingConsents.retentionStartedAt }).from(marketingConsents)
      .where(eq(marketingConsents.id, `consent-${OTHER}`))).toEqual([{ retentionStartedAt: null }]);
  });

  it('lists the consents an address gave in one workspace', async () => {
    const repository = createMarketingConsentRepository(db);
    await repository.record(OWN, consent(OWN));
    await repository.record(OTHER, consent(OTHER));

    expect((await repository.listByEmail(OWN, ADDRESS)).map(({ id }) => id)).toEqual([`consent-${OWN}`]);
  });

  it('does not take a newer consent of another workspace for the latest one', async () => {
    const repository = createMarketingConsentRepository(db);
    await repository.record(OWN, consent(OWN));
    await repository.record(OTHER, consent(OTHER, { occurredAt: LATER }));

    expect(await repository.latestByEmail(OWN, ADDRESS, definitionOf(OWN))).toMatchObject({ id: `consent-${OWN}` });
  });

  it('does not find a consent of another workspace by id', async () => {
    const repository = createMarketingConsentRepository(db);
    await repository.record(OTHER, consent(OTHER));

    expect(await repository.findById(OWN, `consent-${OTHER}`)).toBeNull();
  });

  it('does not find a confirmation link of another workspace', async () => {
    await createMarketingConsentRepository(db).record(OTHER, consent(OTHER), confirmationToken(OTHER));

    expect(await createConsentConfirmationTokenRepository(db).findByToken(OWN, confirmationToken(OTHER).token)).toBeNull();
  });

  it('does not use up a confirmation link of another workspace', async () => {
    await createMarketingConsentRepository(db).record(OTHER, consent(OTHER), confirmationToken(OTHER));

    expect(await createConsentConfirmationTokenRepository(db).consume(OWN, confirmationToken(OTHER).token, LATER)).toBeNull();

    expect(await db.select({ usedAt: consentConfirmationTokens.usedAt }).from(consentConfirmationTokens)).toEqual([{ usedAt: null }]);
  });
});

describe('consent definition statements stay inside one workspace', () => {
  it('does not list a wording another workspace stores under the same definition id', async () => {
    await db.insert(consentDefinitionVersions).values({ ...definitionVersion(OTHER), id: 'foreign-wording', definitionId: definitionOf(OWN), version: 2 });

    expect((await createConsentDefinitionRepository(db).listVersions(OWN, definitionOf(OWN))).map(({ id }) => id)).toEqual([`version-${OWN}`]);
  });

  it('refers to its own published document version when another workspace stores a newer one under the same document id', async () => {
    await createTenantDocumentRepository(db).create(OWN, document(OWN, 'published'), documentVersion(OWN));
    await db.insert(tenantDocumentVersions).values(documentVersion(OTHER, { documentId: `document-${OWN}`, version: 2 }));

    const updated = await createConsentDefinitionRepository(db).update(OWN, definitionOf(OWN), {
      doubleOptIn: true, footerLabel: null, status: 'active', updatedAt: LATER, documentRef: { mode: 'hosted', documentId: `document-${OWN}` },
    }, { id: 'next-wording', label: 'Newsletter', createdAt: LATER, createdBy: 'staff' });

    expect(updated).toMatchObject({ ok: true, value: { versions: [
      { id: `version-${OWN}` },
      { id: 'next-wording', documentVersionRef: { mode: 'hosted', documentVersionId: `document-version-${OWN}` } },
    ] } });
  });

  it('does not find a definition of another workspace by id', async () => {
    expect(await createConsentDefinitionRepository(db).findById(OWN, definitionOf(OTHER))).toBeNull();
  });

  it('lists the definitions of one status for one workspace', async () => {
    expect((await createConsentDefinitionRepository(db).list(OWN, 'active')).map(({ id }) => id)).toEqual([definitionOf(OWN)]);
  });
});

describe('document statements stay inside one workspace', () => {
  it('does not publish a document of another workspace through an own version of it', async () => {
    await db.insert(tenantDocuments).values(document(OTHER, 'published'));
    await db.insert(tenantDocumentVersions).values(documentVersion(OWN, { documentId: `document-${OTHER}` }));

    expect(await createTenantDocumentRepository(db).findLatestPublished(OWN, 'terms')).toBeNull();
  });

  it('does not show a version another workspace stores under an own document id', async () => {
    await db.insert(tenantDocuments).values(document(OWN, 'published'));
    await db.insert(tenantDocumentVersions).values(documentVersion(OTHER, { documentId: `document-${OWN}` }));

    expect(await createTenantDocumentRepository(db).findLatestPublished(OWN, 'terms')).toBeNull();
  });

  it('lists the documents of one workspace', async () => {
    await db.insert(tenantDocuments).values([document(OWN, 'draft'), document(OTHER, 'draft')]);

    expect((await createTenantDocumentRepository(db).list(OWN)).map(({ id }) => id)).toEqual([`document-${OWN}`]);
  });

  it('lists the versions one workspace stores under a document id', async () => {
    await createTenantDocumentRepository(db).create(OWN, document(OWN, 'published'), documentVersion(OWN));
    await db.insert(tenantDocumentVersions).values(documentVersion(OTHER, { documentId: `document-${OWN}`, version: 2 }));

    expect((await createTenantDocumentRepository(db).listVersions(OWN, `document-${OWN}`)).map(({ id }) => id)).toEqual([`document-version-${OWN}`]);
  });

  it('numbers a new draft after its own latest version', async () => {
    const repository = createTenantDocumentRepository(db);
    await repository.create(OWN, document(OWN, 'published'), documentVersion(OWN));
    await db.insert(tenantDocumentVersions).values(documentVersion(OTHER, { documentId: `document-${OWN}`, version: 5 }));

    expect(await repository.saveDraft(OWN, `document-${OWN}`, { title: 'Terms', updatedAt: LATER }, {
      id: 'next-draft', content: 'Next terms', createdAt: LATER, createdBy: 'staff',
    })).toMatchObject({ id: 'next-draft', version: 2 });
  });

  it('leaves a draft version stored under the same id in another workspace unchanged', async () => {
    await rolledBack(db, async (tx) => {
      await tx.execute(sql`alter table tenant_document_versions drop constraint tenant_document_versions_pkey cascade`);
      await tx.insert(tenantDocuments).values([document(OWN, 'draft'), document(OTHER, 'draft')]);
      await tx.insert(tenantDocumentVersions).values([OWN, OTHER].map((tenantId) => documentVersion(tenantId, { id: 'shared-draft', publishedAt: null })));

      await createTenantDocumentRepository(tx).saveDraft(OWN, `document-${OWN}`, { title: 'Terms', updatedAt: LATER }, {
        id: 'unused', content: 'Changed terms', createdAt: LATER, createdBy: 'staff',
      });

      expect(await tx.select({ tenantId: tenantDocumentVersions.tenantId, content: tenantDocumentVersions.content })
        .from(tenantDocumentVersions).orderBy(asc(tenantDocumentVersions.tenantId))).toEqual([
        { tenantId: OWN, content: 'Changed terms' }, { tenantId: OTHER, content: 'Terms' },
      ]);
    });
  });

  it('does not wait for a document another workspace is changing', async () => {
    await db.insert(tenantDocuments).values(document(OTHER, 'draft'));

    await expect(whileUncommitted(
      db,
      (holder) => holder.select().from(tenantDocuments).where(eq(tenantDocuments.id, `document-${OTHER}`)).for('update'),
      (other) => createTenantDocumentRepository(other).publishDraft(OWN, `document-${OTHER}`, LATER),
    )).resolves.toBeNull();
  });

  it('does not publish a draft version of another workspace', async () => {
    await db.insert(tenantDocuments).values(document(OTHER, 'draft'));
    await db.insert(tenantDocumentVersions).values(documentVersion(OTHER, { publishedAt: null }));

    await createTenantDocumentRepository(db).publishDraft(OWN, `document-${OTHER}`, LATER);

    expect(await storedDocumentVersion(`document-version-${OTHER}`)).toMatchObject({ publishedAt: null });
  });

  it('does not mark a document of another workspace published through an own draft of it', async () => {
    await db.insert(tenantDocuments).values(document(OTHER, 'draft'));
    await db.insert(tenantDocumentVersions).values(documentVersion(OWN, { documentId: `document-${OTHER}`, publishedAt: null }));

    expect(await createTenantDocumentRepository(db).publishDraft(OWN, `document-${OTHER}`, LATER)).toBeNull();

    expect(await db.select({ status: tenantDocuments.status }).from(tenantDocuments)).toEqual([{ status: 'draft' }]);
  });

  it('does not find a published version of another workspace by id', async () => {
    await db.insert(tenantDocuments).values(document(OWN, 'published'));
    await db.insert(tenantDocumentVersions).values(documentVersion(OTHER, { documentId: `document-${OWN}` }));

    expect(await createTenantDocumentRepository(db).findPublishedVersionById(OWN, `document-version-${OTHER}`)).toBeNull();
  });

  it('does not return the document of another workspace with an own published version', async () => {
    await db.insert(tenantDocuments).values(document(OTHER, 'published'));
    await db.insert(tenantDocumentVersions).values(documentVersion(OWN, { documentId: `document-${OTHER}` }));

    expect(await createTenantDocumentRepository(db).findPublishedVersionById(OWN, `document-version-${OWN}`)).toBeNull();
  });
});

describe('layout statements stay inside one workspace', () => {
  it('lists the layouts of one workspace', async () => {
    await db.insert(emailLayouts).values([layout(OWN), layout(OTHER)]);

    expect((await createEmailLayoutRepository(db).list(OWN)).map(({ id }) => id)).toEqual([`layout-${OWN}`]);
  });

  it('does not save over a layout of another workspace', async () => {
    await db.insert(emailLayouts).values(layout(OTHER));

    expect(await createEmailLayoutRepository(db).update(OWN, { ...layout(OTHER), name: 'Changed' })).toBeNull();

    expect(await db.select({ tenantId: emailLayouts.tenantId, name: emailLayouts.name }).from(emailLayouts)).toEqual([{ tenantId: OTHER, name: 'Plain' }]);
  });
});

describe('campaign statements stay inside one workspace', () => {
  it('does not count deliveries on a campaign of another workspace', async () => {
    await storeCampaigns();

    await createCampaignRepository(db).addDeliveryCounts(OWN, campaignOf(OTHER), { sent: 1, failed: 1, skipped: 1 });

    expect(await storedCampaign(OTHER)).toMatchObject({ sent: 0, failed: 0, skipped: 0 });
  });

  it('starts a new campaign without waiting for the row of another workspace', async () => {
    await expect(whileUncommitted(
      db,
      (holder) => holder.select().from(tenants).where(eq(tenants.id, OTHER)).for('no key update'),
      (other) => createCampaignRepository(other).create(OWN, campaign(OWN)),
    )).resolves.toBeUndefined();
  });

  it('lists the campaigns of one workspace', async () => {
    await storeCampaigns();

    expect((await createCampaignRepository(db).list(OWN)).map(({ id }) => id)).toEqual([campaignOf(OWN)]);
  });

  it('runs a stored campaign without waiting for the row of another workspace', async () => {
    await storeCampaigns({ status: 'draft' });

    await expect(whileUncommitted(
      db,
      (holder) => holder.select().from(tenants).where(eq(tenants.id, OTHER)).for('no key update'),
      (other) => createCampaignRepository(other).transition(OWN, campaignOf(OWN), draftRead(OWN), { status: 'running' }),
    )).resolves.toMatchObject({ status: 'running' });
  });

  it('does not read the run number of a campaign of another workspace', async () => {
    await storeCampaigns();

    expect(await createCampaignRepository(db).findRunNumber(OWN, campaignOf(OTHER))).toBeNull();
  });

  it('does not lease a campaign of another workspace', async () => {
    await storeCampaigns();

    expect(await createCampaignRepository(db).acquireLease(OWN, campaignOf(OTHER), { workerId: 'worker', now: NOW, lockedUntil: LATER })).toBe(false);

    expect(await storedCampaign(OTHER)).toMatchObject({ lockedBy: null });
  });

  it('does not advance a campaign of another workspace', async () => {
    await storeCampaigns();

    expect(await createCampaignRepository(db).advanceCursor(OWN, campaignOf(OTHER), { cursorMemberId: 'member-1', sentDelta: 1, failedDelta: 0 })).toBeNull();

    expect(await storedCampaign(OTHER)).toMatchObject({ cursorMemberId: null, sent: 0 });
  });
});

describe('sending limits stay inside one workspace', () => {
  it('keeps the deferral of another workspace when it clears its own', async () => {
    await db.insert(tenantSesSettings).values([OWN, OTHER].map((tenantId) => ({
      tenantId, fromAddress: `news@${tenantId}.test`, fromName: 'News', identity: `${tenantId}.test`,
      webhookToken: `webhook-token-of-${tenantId}`, maintenanceAttempts: 2, maintenanceRetryAt: LATER,
    })));

    await createSesMaintenanceBackoffRepository(db).clear(OWN);

    expect(await db.select({ tenantId: tenantSesSettings.tenantId, attempts: tenantSesSettings.maintenanceAttempts })
      .from(tenantSesSettings).orderBy(asc(tenantSesSettings.tenantId))).toEqual([{ tenantId: OWN, attempts: 0 }, { tenantId: OTHER, attempts: 2 }]);
  });

  it('takes sending tokens only from its own bucket', async () => {
    await db.insert(marketingThrottleBuckets).values({ tenantId: OTHER, tokens: 5, lastRefillAt: NOW, quotaSnapshotAt: NOW, reservedSinceSnapshot: 0 });

    expect(await createMarketingThrottleRepository(db).claim(OWN, {
      requested: 1, now: NOW, ratePerSecond: 5, dailyQuota: 100, sentLast24Hours: 0, quotaSnapshotAt: NOW,
    })).toBe(true);

    expect(await db.select({ tokens: marketingThrottleBuckets.tokens, reserved: marketingThrottleBuckets.reservedSinceSnapshot })
      .from(marketingThrottleBuckets).where(eq(marketingThrottleBuckets.tenantId, OTHER))).toEqual([{ tokens: 5, reserved: 0 }]);
  });
});

describe('campaign send statements stay inside one workspace', () => {
  it('does not find a send of another workspace by id', async () => {
    await storeCampaignsWithSends();

    expect(await createCampaignSendRepository(db).findById(OWN, `send-${OTHER}`)).toBeNull();
  });

  it('does not find a send of another workspace by id while it checks for erasure', async () => {
    await storeCampaignsWithSends();

    expect(await createCampaignSendRepository(db).findById(OWN, `send-${OTHER}`, hmac)).toBeNull();
  });

  it('counts a send as waiting when another workspace holds an uncertain delivery for the same send id', async () => {
    await storeCampaignsWithSends();
    await db.insert(marketingOutbox).values(uncertainOutboxRow(OTHER, `send-${OWN}`));

    expect((await createCampaignSendRepository(db).results(OWN, [campaignOf(OWN)])).get(campaignOf(OWN))).toMatchObject({ waiting: 1 });
  });

  it('reports no unresolved delivery that another workspace holds for the same send id', async () => {
    await storeCampaignsWithSends();
    await db.insert(marketingOutbox).values(uncertainOutboxRow(OTHER, `send-${OWN}`));

    expect((await createCampaignSendRepository(db).progressStats(OWN, [campaignOf(OWN)])).get(campaignOf(OWN))).toEqual({ queued: 1, unresolved: 0 });
  });

  it('reports the progress of its own sends when another workspace stores one under the same campaign id', async () => {
    await storeCampaignsWithSends({ campaignId: campaignOf(OWN) });

    expect((await createCampaignSendRepository(db).progressStats(OWN, [campaignOf(OWN)])).get(campaignOf(OWN))).toEqual({ queued: 1, unresolved: 0 });
  });

  it('leaves a redacted send stored under the same id in another workspace unchanged when it stores its own', async () => {
    await storeCampaigns();
    await rolledBack(db, async (tx) => {
      await tx.execute(sql`alter table campaign_sends drop constraint campaign_sends_pkey cascade`);
      await tx.insert(campaignSends).values({ ...send(OTHER, { id: 'shared-send' }), redactedAt: EARLIER });

      expect(await createCampaignSendRepository(tx).claimRecipient(OWN, send(OWN, { id: 'shared-send' }))).toBe(true);

      expect(await tx.select({ tenantId: campaignSends.tenantId, subject: campaignSends.subject }).from(campaignSends)
        .orderBy(asc(campaignSends.tenantId))).toEqual([
        { tenantId: OWN, subject: 'Campaign subject' }, { tenantId: OTHER, subject: 'Campaign subject' },
      ]);
    });
  });

  it('treats a send of another workspace as erased for dispatch', async () => {
    await storeCampaignsWithSends();

    expect(await createCampaignSendRepository(db).isErasedForDispatch(OWN, `send-${OTHER}`)).toBe(true);
  });

  it('does not show a send of another workspace through the API', async () => {
    await storeCampaignsWithSends();

    expect(await createCampaignSendRepository(db).findForApi(OWN, `send-${OTHER}`, hmac)).toBeNull();
  });

  it('does not prepare a send of another workspace', async () => {
    await storeCampaignsWithSends();

    await createCampaignSendRepository(db).recordPreparation(OWN, `send-${OTHER}`, { unsubscribeTokenId: 'unsubscribe', subject: 'Changed' });

    expect(await storedSend(`send-${OTHER}`)).toMatchObject({ subject: 'Campaign subject', unsubscribeTokenId: null });
  });

  it('does not record a delivery on a send of another workspace', async () => {
    await storeCampaignsWithSends();

    expect(await createCampaignSendRepository(db).update(OWN, send(OTHER, { status: 'failed' }))).toBeNull();

    expect(await storedSend(`send-${OTHER}`)).toMatchObject({ status: 'pending' });
  });

  it('lists its own sends when another workspace stores one under the same campaign id', async () => {
    await storeCampaignsWithSends({ campaignId: campaignOf(OWN) });

    expect((await createCampaignSendRepository(db).listByCampaign(OWN, campaignOf(OWN))).map(({ id }) => id)).toEqual([`send-${OWN}`]);
  });

  it('lists all sends of one workspace', async () => {
    await storeCampaignsWithSends();

    expect((await createCampaignSendRepository(db).listAll(OWN)).map(({ id }) => id)).toEqual([`send-${OWN}`]);
  });

  it('does not count an opening another workspace stores for the same send id', async () => {
    await storeCampaignsWithSends();
    await createEmailEventRepository(db).append(OTHER, opened(OTHER, `send-${OWN}`));

    expect((await createCampaignSendRepository(db).engagementStats(OWN, [campaignOf(OWN)])).size).toBe(0);
  });

  it('does not count an opened send another workspace stores under the same campaign id', async () => {
    await storeCampaignsWithSends({ campaignId: campaignOf(OWN) });
    await createEmailEventRepository(db).append(OTHER, opened(OTHER, `send-${OTHER}`));

    expect((await createCampaignSendRepository(db).engagementStats(OWN, [campaignOf(OWN)])).size).toBe(0);
  });

  it('pages through the sends of one workspace', async () => {
    await storeCampaignsWithSends();

    expect((await createCampaignSendRepository(db).listPage(OWN, { limit: 10 }, hmac)).sends.map(({ id }) => id)).toEqual([`send-${OWN}`]);
  });

  it('keeps a send pending when another workspace holds an uncertain delivery for the same send id', async () => {
    await storeCampaignsWithSends();
    await db.insert(marketingOutbox).values(uncertainOutboxRow(OTHER, `send-${OWN}`));

    expect(await createCampaignSendRepository(db).hasPendingByCampaign(OWN, campaignOf(OWN), { uncertainBefore: NOW })).toBe(true);
  });

  it('ignores a pending send another workspace stores under the same campaign id', async () => {
    await storeCampaigns();
    await db.insert(campaignSends).values(send(OTHER, { campaignId: campaignOf(OWN) }));

    expect(await createCampaignSendRepository(db).hasPendingByCampaign(OWN, campaignOf(OWN))).toBe(false);
  });

  it('removes a member from its own sends when another workspace uses the same member id', async () => {
    await db.insert(members).values([member(OWN), member(OTHER)]);
    await storeCampaigns();
    await db.insert(campaignSends).values([send(OWN, { memberId: 'member-1' }), send(OTHER, { memberId: 'member-1' })]);

    expect(await createCampaignSendRepository(db).pseudonymizeMember(OWN, {
      memberId: 'member-1', email: ADDRESS, tombstoneEmail: 'erased@example.test',
    })).toBe(1);

    expect(await storedSend(`send-${OTHER}`)).toMatchObject({ memberId: 'member-1', email: ADDRESS });
  });

  it('ages out the rendered bodies of one workspace', async () => {
    await storeCampaignsWithSends();

    expect(await createCampaignSendRepository(db).ageOutRenderedBodies(OWN, LATER, LATER)).toBe(1);

    expect(await storedSend(`send-${OTHER}`)).toMatchObject({ renderedBodyPurgedAt: null });
  });
});

describe('suppression statements stay inside one workspace', () => {
  it('does not suppress an address another workspace suppressed', async () => {
    const repository = createSuppressionRepository(db);
    await repository.record(OTHER, suppression(OTHER));

    expect(await repository.isSuppressed(OWN, ADDRESS)).toBe(false);
  });

  it('does not lift a suppression of another workspace', async () => {
    const repository = createSuppressionRepository(db);
    await repository.record(OTHER, suppression(OTHER));

    expect(await repository.lift(OWN, suppression(OTHER, { liftedAt: LATER, liftedBy: 'staff' }))).toBeNull();

    expect(await db.select({ liftedAt: suppressions.liftedAt }).from(suppressions)).toEqual([{ liftedAt: null }]);
  });

  it('does not find a suppression of another workspace by id', async () => {
    const repository = createSuppressionRepository(db);
    await repository.record(OTHER, suppression(OTHER));

    expect(await repository.findById(OWN, `suppression-${OTHER}`)).toBeNull();
  });
});

describe('unsubscribe link statements stay inside one workspace', () => {
  it('does not find an unsubscribe link of another workspace', async () => {
    const repository = createUnsubscribeTokenRepository(db);
    await repository.create(OTHER, unsubscribeToken(OTHER));

    expect(await repository.findByToken(OWN, unsubscribeToken(OTHER).token)).toBeNull();
  });

  it('does not use up an unsubscribe link of another workspace', async () => {
    const repository = createUnsubscribeTokenRepository(db);
    await repository.create(OTHER, unsubscribeToken(OTHER));

    await repository.consume(OWN, unsubscribeToken(OTHER).token, LATER);

    expect(await db.select({ usedAt: unsubscribeTokens.usedAt }).from(unsubscribeTokens)).toEqual([{ usedAt: null }]);
  });

  it('does not return a used unsubscribe link of another workspace', async () => {
    const repository = createUnsubscribeTokenRepository(db);
    await repository.create(OTHER, unsubscribeToken(OTHER, NOW));

    expect(await repository.consume(OWN, unsubscribeToken(OTHER).token, LATER)).toBeNull();
  });
});

describe('email settings statements stay inside one workspace', () => {
  const OWN_DOMAIN = `${OWN}.example.org`;
  const FIRST_SAVE = { identity: null, fromAddress: null };

  const sesSettings = (tenantId: string, change: Partial<TenantSesSettings> = {}) => tenantSesSettingsSchema.parse({
    tenantId, fromAddress: `news@${tenantId}.example.org`, fromName: 'Sender', identity: `${tenantId}.example.org`, identityVerifiedAt: null,
    identityCheckedAt: null, identityCheckError: null, configurationSet: null, snsTopicArn: null, snsSubscriptionEndpoint: null,
    snsSubscriptionConfirmedAt: null, trackingEnabled: false, autoPauseOnCritical: true, webhookToken: `webhook-token-of-${tenantId}`,
    quotaRatePerSec: 0, quotaDaily: 0, quotaSentLast24Hours: 0, quotaRefreshedAt: null, inSandbox: true, webhookVerifiedAt: null,
    footerLegalName: '', footerAddress: '', broadcastsEnabled: false, reputationAlertStatus: null, reputationAlertedAt: null, ...change,
  });
  const quota = { quotaRatePerSec: 14, quotaDaily: 50_000, quotaSentLast24Hours: 12, quotaRefreshedAt: NOW, inSandbox: false };
  const region = (id: string) => ({
    id, key: 'ses.region', ciphertext: id, iv: 'iv', authTag: 'tag', maskedPreview: '***', updatedAt: NOW,
  });
  const inWorkspaceState = { source: 'workspace' as const, sesStateFingerprint: sesStateFingerprintOf('workspace', null, []) };
  const inOrganizationState = (...secrets: ReturnType<typeof region>[]) => ({
    source: 'organization' as const, sesStateFingerprint: sesStateFingerprintOf('organization', NOW, secrets),
  });
  const senderOf = (tenantId: string) => ({ identity: sesSettings(tenantId).identity, fromAddress: sesSettings(tenantId).fromAddress });

  const storeSettings = (tenantId: string, change: Partial<TenantSesSettings> = {}) =>
    createTenantSesSettingsRepository(db).upsert(tenantId, sesSettings(tenantId, change));
  const storedSettings = async (tenantId: string) =>
    (await db.select().from(tenantSesSettings).where(eq(tenantSesSettings.tenantId, tenantId)))[0];
  const save = (
    target: Db,
    tenantId: string,
    expected: Parameters<NonNullable<TenantSesSettingsRepository['upsertIfSesStateMatches']>>[2],
  ) => createTenantSesSettingsRepository(target).upsertIfSesStateMatches?.(tenantId, sesSettings(tenantId, { fromName: 'Renamed' }), expected);
  const refreshQuota = (target: Db, tenantId: string, state: { source: 'workspace' | 'organization'; sesStateFingerprint: string }) =>
    createTenantSesSettingsRepository(target).updateQuotaIfSesStateMatches(tenantId, quota, { ...state, ...senderOf(tenantId) });

  const useOrganizationTransport = (tenantId: string) => db.insert(tenantConfigSources).values({
    tenantId, configGroup: 'email_transport', source: 'organization', updatedAt: NOW, updatedByUserId: `owner-of-${tenantId}`,
  });
  const linkToOwnOrganization = async (tenantId: string, status: 'active' | 'suspended' = 'active') => {
    const organizationId = `organization-${tenantId}`;
    await db.insert(organizations).values({ id: organizationId, slug: organizationId, name: 'Organization', status, createdAt: NOW, updatedAt: NOW });
    await db.insert(organizationMembers).values({
      id: `owner-membership-${tenantId}`, organizationId, userId: `owner-of-${tenantId}`, role: 'owner', createdAt: NOW, createdByUserId: `owner-of-${tenantId}`,
    });
    await db.update(tenants).set({ organizationId }).where(eq(tenants.id, tenantId));
  };
  const storeSibling = () => db.insert(tenants).values({
    id: SIBLING, slug: SIBLING, name: 'C', createdAt: NOW, organizationId: `organization-${OWN}`,
  });
  const verifyDomain = (tenantId: string) => createTenantDomainRepository(db).insert(tenantId, tenantDomainFixture({
    id: `domain-${tenantId}`, tenantId, domain: `${tenantId}.example.org`, verified: true, providerVerified: true, verifiedAt: NOW, createdAt: NOW,
  }));
  const ownerSave = (tenantId: string, userId = `owner-of-${tenantId}`) =>
    save(db, tenantId, { ...inWorkspaceState, ...FIRST_SAVE, requireOrganizationOwnerUserId: userId });

  it('does not take a credential of the organization of another workspace for its own', async () => {
    await linkToOwnOrganization(OWN);
    await linkToOwnOrganization(OTHER);
    await storeSettings(OWN);
    await useOrganizationTransport(OWN);
    await db.insert(organizationSecrets).values({ ...region('foreign-region'), organizationId: `organization-${OTHER}` });

    expect(await refreshQuota(db, OWN, inOrganizationState())).toBe(true);
  });

  it('does not use the credentials of its suspended organization while the organization of another workspace is active', async () => {
    await linkToOwnOrganization(OWN, 'suspended');
    await linkToOwnOrganization(OTHER);
    await storeSettings(OWN);
    await useOrganizationTransport(OWN);
    await db.insert(organizationSecrets).values({ ...region('own-region'), organizationId: `organization-${OWN}` });

    expect(await refreshQuota(db, OWN, inOrganizationState())).toBe(true);
  });

  it('refreshes the quota of each workspace under its own organization', async () => {
    for (const tenantId of [OWN, OTHER]) {
      await linkToOwnOrganization(tenantId);
      await storeSettings(tenantId);
      await useOrganizationTransport(tenantId);
    }

    expect([await refreshQuota(db, OWN, inOrganizationState()), await refreshQuota(db, OTHER, inOrganizationState())]).toEqual([true, true]);
  });

  it('refreshes a quota without waiting for the organization of another workspace', async () => {
    await linkToOwnOrganization(OWN);
    await linkToOwnOrganization(OTHER);
    await storeSettings(OWN);
    await useOrganizationTransport(OWN);

    expect(await whileUncommitted(
      db,
      (holder) => holder.update(organizations).set({ name: 'Renamed' }).where(eq(organizations.id, `organization-${OTHER}`)),
      (tx) => refreshQuota(tx, OWN, inOrganizationState()),
    )).toBe(true);
  });

  it('refreshes a quota without waiting for the row of another workspace', async () => {
    await storeSettings(OWN);

    expect(await whileUncommitted(
      db,
      (holder) => holder.update(tenants).set({ name: 'Renamed' }).where(eq(tenants.id, OTHER)),
      (tx) => refreshQuota(tx, OWN, inWorkspaceState),
    )).toBe(true);
  });

  it('leaves the quota of another workspace unchanged', async () => {
    await storeSettings(OWN);
    await storeSettings(OTHER);

    await refreshQuota(db, OWN, inWorkspaceState);

    expect(await storedSettings(OTHER)).toMatchObject({ quotaDaily: 0, inSandbox: true });
  });

  it('saves its settings without waiting for the row of another workspace', async () => {
    expect(await whileUncommitted(
      db,
      (holder) => holder.update(tenants).set({ name: 'Renamed' }).where(eq(tenants.id, OTHER)),
      async (tx) => save(tx, OWN, { ...inWorkspaceState, ...FIRST_SAVE }),
    )).toMatchObject({ tenantId: OWN });
  });

  it('saves the sender of each workspace under its own organization', async () => {
    for (const tenantId of [OWN, OTHER]) {
      await linkToOwnOrganization(tenantId);
      await verifyDomain(tenantId);
    }

    expect([await ownerSave(OWN), await ownerSave(OTHER)]).toMatchObject([{ tenantId: OWN }, { tenantId: OTHER }]);
  });

  it('refuses a sender from the owner of the organization of another workspace', async () => {
    await linkToOwnOrganization(OWN);
    await linkToOwnOrganization(OTHER);
    await verifyDomain(OWN);

    expect(await ownerSave(OWN, `owner-of-${OTHER}`)).toBeNull();
  });

  it('refuses a sender on a domain another workspace verified', async () => {
    await linkToOwnOrganization(OWN);
    await createTenantDomainRepository(db).insert(OTHER, tenantDomainFixture({
      id: 'foreign-domain', tenantId: OTHER, domain: OWN_DOMAIN, verified: true, providerVerified: true, verifiedAt: NOW, createdAt: NOW,
    }));

    expect(await ownerSave(OWN)).toBeNull();
  });

  it('ignores a sender claimed in a workspace of another organization', async () => {
    await linkToOwnOrganization(OWN);
    await linkToOwnOrganization(OTHER);
    await verifyDomain(OWN);
    await storeSettings(OTHER, { identity: OWN_DOMAIN });
    await useOrganizationTransport(OTHER);

    expect(await ownerSave(OWN)).toMatchObject({ tenantId: OWN });
  });

  it('does not take the settings of an unrelated workspace for those of a sibling', async () => {
    await linkToOwnOrganization(OWN);
    await verifyDomain(OWN);
    await storeSibling();
    await useOrganizationTransport(SIBLING);
    await storeSettings(OTHER, { identity: OWN_DOMAIN });

    expect(await ownerSave(OWN)).toMatchObject({ tenantId: OWN });
  });

  it('does not take the transport source of an unrelated workspace for that of a sibling', async () => {
    await linkToOwnOrganization(OWN);
    await verifyDomain(OWN);
    await storeSibling();
    await storeSettings(SIBLING, { identity: OWN_DOMAIN });
    await useOrganizationTransport(OTHER);

    expect(await ownerSave(OWN)).toMatchObject({ tenantId: OWN });
  });

  it('does not take its own stored sender for the claim of a sibling', async () => {
    await linkToOwnOrganization(OWN);
    await verifyDomain(OWN);
    await storeSettings(OWN);
    await useOrganizationTransport(OWN);

    expect(await save(db, OWN, { ...inOrganizationState(), ...senderOf(OWN), requireOrganizationOwnerUserId: `owner-of-${OWN}` }))
      .toMatchObject({ fromName: 'Renamed' });
  });
});

describe('webhook delivery and idempotency statements stay inside one workspace', () => {
  it('does not show the webhook delivery of another workspace', async () => {
    const repository = createSnsWebhookDeliveryRepository(db);
    await repository.record(OTHER, {
      tenantId: OTHER, receivedAt: NOW, messageType: 'Notification', outcome: 'verified', errorMessage: null, sourceIp: null, userAgent: null,
    });

    expect(await repository.findByTenant(OWN)).toBeNull();
  });

  it('does not return the claim another workspace holds under the same row id and key', async () => {
    const repository = createAutomationIdempotencyRepository(db);
    await repository.claim(OTHER, idempotencyKey(OTHER));

    expect(await repository.claim(OWN, { ...idempotencyKey(OWN), id: idempotencyKey(OTHER).id })).toBeNull();
  });

  it('does not complete the claim of another workspace under the same key', async () => {
    const repository = createAutomationIdempotencyRepository(db);
    await repository.claim(OWN, idempotencyKey(OWN));
    await repository.claim(OTHER, idempotencyKey(OTHER));

    await repository.complete(OWN, 'request-1', 'resource-1');

    expect(await db.select({ tenantId: marketingIdempotencyKeys.tenantId, resourceId: marketingIdempotencyKeys.resourceId })
      .from(marketingIdempotencyKeys).orderBy(asc(marketingIdempotencyKeys.tenantId))).toEqual([
      { tenantId: OWN, resourceId: 'resource-1' }, { tenantId: OTHER, resourceId: null },
    ]);
  });

  it('does not release the claim of another workspace under the same key', async () => {
    const repository = createAutomationIdempotencyRepository(db);
    await repository.claim(OWN, idempotencyKey(OWN));
    await repository.claim(OTHER, idempotencyKey(OTHER));

    await repository.release(OWN, 'request-1');

    expect(await db.select({ tenantId: marketingIdempotencyKeys.tenantId }).from(marketingIdempotencyKeys)).toEqual([{ tenantId: OTHER }]);
  });
});

describe('audience statements stay inside one workspace', () => {
  it('selects nobody for a consent definition of another workspace', async () => {
    await db.insert(members).values(member(OWN));
    await createMarketingConsentRepository(db).record(OWN, consent(OWN, { definitionId: definitionOf(OTHER) }));

    expect(await createMarketingAudienceRepository(db).snapshot(OWN, { definitionId: definitionOf(OTHER), productIds: [] }))
      .toEqual({ maxMemberId: null, count: 0 });
  });

  it('does not select a member of another workspace whose address consented here', async () => {
    await db.insert(members).values(member(OTHER));
    await createMarketingConsentRepository(db).record(OWN, consent(OWN));

    expect(await createMarketingAudienceRepository(db).snapshot(OWN, { definitionId: definitionOf(OWN), productIds: [] }))
      .toEqual({ maxMemberId: null, count: 0 });
  });

  it('does not select a member by a product grant another workspace holds under the same ids', async () => {
    await db.insert(members).values([member(OWN), member(OTHER)]);
    await db.insert(products).values([product(OWN, 'course'), product(OTHER, 'course')]);
    await db.insert(productGrants).values(grant(OTHER, 'course'));
    await createMarketingConsentRepository(db).record(OWN, consent(OWN));

    expect(await createMarketingAudienceRepository(db).snapshot(OWN, { definitionId: definitionOf(OWN), productIds: ['course'] }))
      .toEqual({ maxMemberId: null, count: 0 });
  });

  it('does not select a member by a consent the same address gave in another workspace', async () => {
    await db.insert(members).values(member(OWN));
    await createMarketingConsentRepository(db).record(OTHER, consent(OTHER));

    expect(await createMarketingAudienceRepository(db).snapshot(OWN, { definitionId: definitionOf(OWN), productIds: [] }))
      .toEqual({ maxMemberId: null, count: 0 });
  });

  it('does not report a product another workspace granted to the same member id', async () => {
    await db.insert(members).values([member(OWN), member(OTHER)]);
    await db.insert(products).values([product(OWN, 'own-course'), product(OTHER, 'other-course')]);
    await db.insert(productGrants).values([grant(OWN, 'own-course'), grant(OTHER, 'other-course')]);
    await createMarketingConsentRepository(db).record(OWN, consent(OWN));

    expect(await createMarketingAudienceRepository(db).fetchEligibleBatch(OWN, {
      definitionId: definitionOf(OWN), productIds: [], afterMemberId: null, maxMemberId: 'member-1', limit: 10,
    })).toMatchObject([{ memberId: 'member-1', productIds: ['own-course'] }]);
  });
});
