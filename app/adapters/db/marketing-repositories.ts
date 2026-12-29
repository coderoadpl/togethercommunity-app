import { lockEmailEventErasure } from './email-event-erasure.js';
import { persistErasedConsentSendRedactions } from './email-send-erasure.js';
import { campaignSendErasedForDispatch, campaignSendMayUseIndirectErasure, contactForConsentingMember, contactForMember, finishSendRedaction, sendRedaction } from './email-send-ownership.js';
import { appendEmailEvents } from './telemetry-events.js';
import { and, asc, desc, eq, getTableColumns, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, not, or, sql, type SQL } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';

import {
  automationIdempotencyKeySchema,
  campaignSchema,
  campaignResultsSchema,
  campaignSendSchema,
  consentConfirmationTokenSchema,
  consentDefinitionSchema,
  consentDefinitionVersionSchema,
  emailLayoutSchema,
  emailEventSchema,
  err,
  isSesCredentialKey,
  isValidSenderFromName,
  marketingConsentSchema,
  marketingMessageDto,
  marketingSendSubjectKind,
  normalizeEmail,
  notFound,
  ok,
  REDACTED_MARKETING_SEND_SUBJECT,
  requiresConsentVersionBump,
  SES_CREDENTIAL_KEYS,
  sesSenderClaimedBySibling,
  sesSenderCoveredByIdentity,
  sesSenderOwnedByWorkspace,
  snsWebhookDeliverySchema,
  snsWebhookDeliveryStaleBefore,
  suppressionSchema,
  tenantDocumentSchema,
  tenantDocumentVersionSchema,
  tenantSesSettingsSchema,
  unsubscribeTokenSchema,
  validation,
  type Campaign,
  type CampaignEngagementStats,
  type CampaignResults,
  type ConsentDefinitionVersion,
  type ConsentDocumentRef,
  type ConsentDocumentVersionRef,
  type EmailTransportSource,
  type MarketingMessageDto,
} from '#core/domain/index.js';
import { scrubErasedEmailEvent } from '#core/domain/email-event-erasure.js';
import type {
  AutomationIdempotencyRepository,
  CampaignReadState,
  CampaignRepository,
  CampaignSendRepository,
  ConsentConfirmationTokenRepository,
  ConsentDefinitionRepository,
  EmailLayoutRepository,
  EmailHmac,
  MarketingAudienceRepository,
  MarketingConsentRepository,
  MarketingJobRepository,
  MarketingThrottleRepository,
  SesMaintenanceBackoffRepository,
  SnsWebhookDeliveryRepository,
  SuppressionRepository,
  TenantDocumentRepository,
  TenantSesQuotaExpectation,
  TenantSesSettingsRepository,
  UnsubscribeTokenRepository,
} from '#core/server/index.js';

import type { Db } from './client.js';
import { isSuppressionSubjectErased, scrubAddressSuppressions, scrubErasedSuppression } from './marketing-suppression-privacy.js';
import { appendEmailSentMemberEvents } from './member-events.js';
import {
  campaigns,
  campaignSends,
  consentConfirmationTokens,
  consentDefinitions,
  consentDefinitionVersions,
  emailLayouts,
  emailEvents,
  marketingConsents,
  marketingOutbox,
  marketingIdempotencyKeys,
  marketingThrottleBuckets,
  members,
  organizationMembers,
  organizations,
  organizationSecrets,
  productGrants,
  snsWebhookDeliveries,
  suppressions,
  tenantConfigSources,
  tenantDocuments,
  tenantDocumentVersions,
  tenantDomains,
  tenants,
  tenantSecrets,
  tenantSesSettings,
  unsubscribeTokens,
} from './schema.js';
import { uniqueViolation } from './pg-errors.js';

const iso = (value: string): string => new Date(value).toISOString();
const nullableIso = (value: string | null): string | null => value === null ? null : iso(value);
const parseConsent = (row: typeof marketingConsents.$inferSelect) => marketingConsentSchema.parse({ ...row, occurredAt: iso(row.occurredAt) });
const parseConfirmation = (row: typeof consentConfirmationTokens.$inferSelect) => consentConfirmationTokenSchema.parse({
  ...row, createdAt: iso(row.createdAt), expiresAt: iso(row.expiresAt), usedAt: nullableIso(row.usedAt),
});
const parseDefinition = (row: typeof consentDefinitions.$inferSelect) => consentDefinitionSchema.parse({
  ...row, createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt),
});
const parseDefinitionVersion = (row: typeof consentDefinitionVersions.$inferSelect) => consentDefinitionVersionSchema.parse({ ...row, createdAt: iso(row.createdAt) });
const parseLayout = (row: typeof emailLayouts.$inferSelect) => emailLayoutSchema.parse({
  ...row, createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt),
});
const parseDocument = (row: typeof tenantDocuments.$inferSelect) => tenantDocumentSchema.parse({ ...row, createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt) });
const parseDocumentVersion = (row: typeof tenantDocumentVersions.$inferSelect) => tenantDocumentVersionSchema.parse({
  ...row, publishedAt: nullableIso(row.publishedAt), createdAt: iso(row.createdAt),
});
const parseCampaign = (row: typeof campaigns.$inferSelect) => campaignSchema.parse({
  ...row, sendAt: nullableIso(row.sendAt), lockedUntil: nullableIso(row.lockedUntil),
  startedAt: nullableIso(row.startedAt), finishedAt: nullableIso(row.finishedAt), createdAt: iso(row.createdAt),
});
const parseSend = (row: typeof campaignSends.$inferSelect) => campaignSendSchema.parse({
  ...row, deliveryOccurredAt: nullableIso(row.deliveryOccurredAt), renderedBodyPurgedAt: nullableIso(row.renderedBodyPurgedAt),
  createdAt: iso(row.createdAt), sentAt: nullableIso(row.sentAt),
});
const parseSuppression = (row: typeof suppressions.$inferSelect) => suppressionSchema.parse({
  ...row, createdAt: iso(row.createdAt), liftedAt: nullableIso(row.liftedAt),
});
const parseUnsubscribe = (row: typeof unsubscribeTokens.$inferSelect) => unsubscribeTokenSchema.parse({
  ...row, createdAt: iso(row.createdAt), usedAt: nullableIso(row.usedAt),
});
export const parseSesSettings = (row: typeof tenantSesSettings.$inferSelect) => tenantSesSettingsSchema.parse({
  ...row, identityVerifiedAt: nullableIso(row.identityVerifiedAt), identityCheckedAt: nullableIso(row.identityCheckedAt),
  quotaRefreshedAt: nullableIso(row.quotaRefreshedAt), webhookVerifiedAt: nullableIso(row.webhookVerifiedAt),
  snsSubscriptionConfirmedAt: nullableIso(row.snsSubscriptionConfirmedAt),
  reputationAlertedAt: nullableIso(row.reputationAlertedAt),
});

interface SecretFingerprintRow {
  key: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  updatedAt: string;
}

export const sesStateFingerprintOf = (
  source: EmailTransportSource,
  sourceUpdatedAt: string | null,
  rows: ReadonlyArray<SecretFingerprintRow | null>,
): string => {
  const byKey = new Map<string, readonly [string, string, string, string]>();
  for (const row of rows) {
    if (row === null || !isSesCredentialKey(row.key)) continue;
    byKey.set(row.key, [row.updatedAt, row.iv, row.authTag, row.ciphertext]);
  }
  return JSON.stringify([source, sourceUpdatedAt ?? '', ...SES_CREDENTIAL_KEYS.map((key) => byKey.get(key) ?? null)]);
};

const readSesVerificationState = async (
  db: Db,
  tenantId: string,
): Promise<{ source: EmailTransportSource; sesStateFingerprint: string }> => {
  const rows = await db.select({
    source: tenantConfigSources.source,
    sourceUpdatedAt: tenantConfigSources.updatedAt,
    workspace: tenantSecrets,
    organization: organizationSecrets,
  }).from(tenants)
    .leftJoin(tenantConfigSources, and(eq(tenantConfigSources.tenantId, tenants.id), eq(tenantConfigSources.configGroup, 'email_transport')))
    .leftJoin(organizations, eq(organizations.id, tenants.organizationId))
    .leftJoin(tenantSecrets, and(isNull(tenantConfigSources.source), eq(tenantSecrets.tenantId, tenants.id), inArray(tenantSecrets.key, SES_CREDENTIAL_KEYS)))
    .leftJoin(organizationSecrets, and(isNotNull(tenantConfigSources.source), eq(organizations.status, 'active'),
      eq(organizationSecrets.organizationId, tenants.organizationId), inArray(organizationSecrets.key, SES_CREDENTIAL_KEYS)))
    .where(eq(tenants.id, tenantId));
  const source: EmailTransportSource = rows[0]?.source ?? 'workspace';
  const sourceUpdatedAt = rows[0]?.sourceUpdatedAt ?? null;
  const secretRows = rows.map((row) => (source === 'organization' ? row.organization : row.workspace));
  return {
    source,
    sesStateFingerprint: sesStateFingerprintOf(source, sourceUpdatedAt, secretRows),
  };
};
const parseSnsWebhookDelivery = (row: typeof snsWebhookDeliveries.$inferSelect) => snsWebhookDeliverySchema.parse({
  ...row, receivedAt: iso(row.receivedAt),
});
const parseIdempotency = (row: typeof marketingIdempotencyKeys.$inferSelect) => automationIdempotencyKeySchema.parse({
  ...row, claimedAt: iso(row.claimedAt), expiresAt: iso(row.expiresAt),
});

const consentIdsFollowedByNewerRow = async (db: Db, tenantId: string, consentIds: string[]): Promise<Set<string | null>> => {
  const newer = await db.select({ consentId: marketingConsents.previousId }).from(marketingConsents).where(and(
    eq(marketingConsents.tenantId, tenantId),
    sql`${marketingConsents.previousId} = any(${sql.param(consentIds)}::text[])`,
  ));
  return new Set(newer.map(({ consentId }) => consentId));
};

const consentIdsLinkedSince = async (db: Db, tenantId: string, consentIds: string[], since: string): Promise<Set<string>> => {
  const links = await db.select({ consentId: consentConfirmationTokens.marketingConsentRowId }).from(consentConfirmationTokens).where(and(
    eq(consentConfirmationTokens.tenantId, tenantId),
    gte(consentConfirmationTokens.createdAt, since),
    sql`${consentConfirmationTokens.marketingConsentRowId} = any(${sql.param(consentIds)}::text[])`,
  ));
  return new Set(links.map(({ consentId }) => consentId));
};

export const createMarketingConsentRepository = (db: Db): MarketingConsentRepository => ({
  record: async (tenantId, consent, confirmation) => {
    await db.transaction(async (tx) => {
      await tx.insert(marketingConsents).values(marketingConsentSchema.parse({ ...consent, tenantId }));
      if (confirmation !== undefined) await createConsentConfirmationTokenRepository(tx).create(tenantId, confirmation);
      if (consent.status === 'withdrawn') {
        await tx.update(marketingConsents).set({ retentionStartedAt: consent.occurredAt }).where(and(
          eq(marketingConsents.tenantId, tenantId),
          eq(marketingConsents.email, normalizeEmail(consent.email)),
          eq(marketingConsents.definitionId, consent.definitionId),
          isNull(marketingConsents.retentionStartedAt),
          lte(marketingConsents.occurredAt, consent.occurredAt),
        ));
      }
    });
  },
  listByEmail: async (tenantId, email, definitionId) => {
    const filters = [eq(marketingConsents.tenantId, tenantId), eq(marketingConsents.email, normalizeEmail(email))];
    if (definitionId !== undefined) filters.push(eq(marketingConsents.definitionId, definitionId));
    const rows = await db.select().from(marketingConsents).where(and(...filters)).orderBy(asc(marketingConsents.occurredAt), asc(marketingConsents.id));
    return rows.map(parseConsent);
  },
  latestByEmail: async (tenantId, email, definitionId) => {
    const [row] = await db.select().from(marketingConsents).where(and(
      eq(marketingConsents.tenantId, tenantId),
      eq(marketingConsents.email, normalizeEmail(email)),
      eq(marketingConsents.definitionId, definitionId),
    )).orderBy(desc(marketingConsents.occurredAt), desc(marketingConsents.id)).limit(1);
    return row === undefined ? null : parseConsent(row);
  },
  findById: async (tenantId, consentId) => {
    const [row] = await db.select().from(marketingConsents).where(and(eq(marketingConsents.tenantId, tenantId), eq(marketingConsents.id, consentId))).limit(1);
    return row === undefined ? null : parseConsent(row);
  },
  purgeStalePending: async (tenantId, olderThan, definitionIds, now) => {
    if (definitionIds.length === 0) return 0;
    return db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      const grantedBeforeCutoff = and(
        eq(marketingConsents.tenantId, tenantId),
        inArray(marketingConsents.definitionId, definitionIds),
        eq(marketingConsents.status, 'granted'),
        lt(marketingConsents.occurredAt, olderThan),
      );
      const granted = (await tx.select({ id: marketingConsents.id }).from(marketingConsents).where(grantedBeforeCutoff)).map(({ id }) => id);
      if (granted.length === 0) return 0;
      // One pass per question: neither previous_id nor the link's consent id is indexed, so a join may rescan the whole
      // table for every consent.
      const followed = await consentIdsFollowedByNewerRow(tx, tenantId, granted);
      const unconfirmed = granted.filter((id) => !followed.has(id));
      if (unconfirmed.length === 0) return 0;
      const linked = await consentIdsLinkedSince(tx, tenantId, unconfirmed, olderThan);
      const purgeable = unconfirmed.filter((id) => !linked.has(id));
      if (purgeable.length === 0) return 0;
      const batch = await tx.select({ id: marketingConsents.id }).from(marketingConsents).where(and(
        grantedBeforeCutoff,
        sql`${marketingConsents.id} = any(${sql.param(purgeable)}::text[])`,
        sql`not exists (select 1 from ${marketingConsents} newer where newer.tenant_id = ${marketingConsents.tenantId} and newer.previous_id = ${marketingConsents.id})`,
      )).for('update');
      const locked = batch.map(({ id }) => id);
      if (locked.length === 0) return 0;
      // The foreign key of a new link waits for these row locks, so no link can commit between this read and the delete.
      const linkedBeforeLock = await consentIdsLinkedSince(tx, tenantId, locked, olderThan);
      const ids = locked.filter((id) => !linkedBeforeLock.has(id));
      if (ids.length === 0) return 0;
      await persistErasedConsentSendRedactions(tx, tenantId, ids, now);
      const deleted = await tx.delete(marketingConsents).where(and(
        eq(marketingConsents.tenantId, tenantId), sql`${marketingConsents.id} = any(${sql.param(ids)}::text[])`,
      )).returning({ id: marketingConsents.id });
      return deleted.length;
    }, { isolationLevel: 'read committed' });
  },
});

export const createConsentConfirmationTokenRepository = (db: Db): ConsentConfirmationTokenRepository => ({
  create: async (tenantId, token) => {
    await db.insert(consentConfirmationTokens).values(consentConfirmationTokenSchema.parse({ ...token, tenantId }));
  },
  findByToken: async (tenantId, token) => {
    const [row] = await db.select().from(consentConfirmationTokens).where(and(eq(consentConfirmationTokens.tenantId, tenantId), eq(consentConfirmationTokens.token, token))).limit(1);
    return row === undefined ? null : parseConfirmation(row);
  },
  consume: async (tenantId, token, usedAt) => {
    const [row] = await db.update(consentConfirmationTokens).set({ usedAt }).where(and(
      eq(consentConfirmationTokens.tenantId, tenantId), eq(consentConfirmationTokens.token, token),
      isNull(consentConfirmationTokens.usedAt), gt(consentConfirmationTokens.expiresAt, usedAt),
    )).returning();
    return row === undefined ? null : parseConfirmation(row);
  },
});

const consentDefinitionChangeSchema = consentDefinitionSchema.pick({
  doubleOptIn: true, footerLabel: true, documentRef: true, status: true, updatedAt: true,
});

const listConsentDefinitionVersions = async (db: Db, tenantId: string, definitionId: string): Promise<ConsentDefinitionVersion[]> =>
  (await db.select().from(consentDefinitionVersions).where(and(
    eq(consentDefinitionVersions.tenantId, tenantId), eq(consentDefinitionVersions.definitionId, definitionId),
  )).orderBy(asc(consentDefinitionVersions.version))).map(parseDefinitionVersion);

const publishedDocumentVersionRef = async (
  db: Db, tenantId: string, documentRef: ConsentDocumentRef,
): Promise<ConsentDocumentVersionRef | null> => {
  if (documentRef.mode === 'url') return documentRef;
  const [published] = await db.select({ id: tenantDocumentVersions.id }).from(tenantDocumentVersions).where(and(
    eq(tenantDocumentVersions.tenantId, tenantId), eq(tenantDocumentVersions.documentId, documentRef.documentId),
    isNotNull(tenantDocumentVersions.publishedAt),
  )).orderBy(desc(tenantDocumentVersions.version)).limit(1);
  return published === undefined ? null : { mode: 'hosted', documentVersionId: published.id };
};

export const createConsentDefinitionRepository = (db: Db): ConsentDefinitionRepository => ({
  create: async (tenantId, definition, version) => {
    await db.transaction(async (tx) => {
      await tx.insert(consentDefinitions).values(consentDefinitionSchema.parse({ ...definition, tenantId }));
      await tx.insert(consentDefinitionVersions).values(consentDefinitionVersionSchema.parse({ ...version, tenantId, definitionId: definition.id }));
    });
  },
  findById: async (tenantId, definitionId) => {
    const [row] = await db.select().from(consentDefinitions).where(and(eq(consentDefinitions.tenantId, tenantId), eq(consentDefinitions.id, definitionId))).limit(1);
    return row === undefined ? null : parseDefinition(row);
  },
  list: async (tenantId, status) => {
    const condition = status === undefined
      ? eq(consentDefinitions.tenantId, tenantId)
      : and(eq(consentDefinitions.tenantId, tenantId), eq(consentDefinitions.status, status));
    return (await db.select().from(consentDefinitions).where(condition).orderBy(asc(consentDefinitions.key)))
      .map(parseDefinition);
  },
  update: async (tenantId, definitionId, change, wording) => db.transaction(async (tx) => {
    const ownDefinition = and(eq(consentDefinitions.tenantId, tenantId), eq(consentDefinitions.id, definitionId));
    const [locked] = await tx.select({ id: consentDefinitions.id }).from(consentDefinitions).where(ownDefinition).for('no key update');
    if (locked === undefined) return err(notFound('Consent definition was not found'));
    const documentVersionRef = await publishedDocumentVersionRef(tx, tenantId, change.documentRef);
    if (documentVersionRef === null) return err(validation('Hosted consent document must be published'));
    const versions = await listConsentDefinitionVersions(tx, tenantId, definitionId);
    const latest = versions.at(-1);
    if (latest === undefined) return err(validation('Consent definition has no wording version'));
    const [updated] = await tx.update(consentDefinitions).set(consentDefinitionChangeSchema.parse(change)).where(ownDefinition).returning();
    if (updated === undefined) return err(notFound('Consent definition was not found'));
    const definition = parseDefinition(updated);
    if (!requiresConsentVersionBump(latest, { label: wording.label, documentVersionRef })) return ok({ definition, versions });
    const next = consentDefinitionVersionSchema.parse({
      ...wording, tenantId, definitionId, version: latest.version + 1, documentVersionRef,
    });
    await tx.insert(consentDefinitionVersions).values(next);
    return ok({ definition, versions: [...versions, next] });
  }, { isolationLevel: 'read committed' }),
  listVersions: (tenantId, definitionId) => listConsentDefinitionVersions(db, tenantId, definitionId),
});

const documentDraftChangeSchema = tenantDocumentSchema.pick({ title: true, updatedAt: true });

export const createTenantDocumentRepository = (db: Db): TenantDocumentRepository => {
  const find = async (tenantId: string, slug: string, version?: number) => {
    const filters = [
      eq(tenantDocuments.tenantId, tenantId), eq(tenantDocuments.slug, slug),
      eq(tenantDocuments.status, 'published'), eq(tenantDocumentVersions.tenantId, tenantId),
      sql`${tenantDocumentVersions.publishedAt} is not null`,
    ];
    if (version !== undefined) filters.push(eq(tenantDocumentVersions.version, version));
    const [row] = await db.select({ document: tenantDocuments, version: tenantDocumentVersions })
      .from(tenantDocuments)
      .innerJoin(tenantDocumentVersions, eq(tenantDocumentVersions.documentId, tenantDocuments.id))
      .where(and(...filters)).orderBy(desc(tenantDocumentVersions.version)).limit(1);
    return row === undefined ? null : {
      document: parseDocument(row.document), version: parseDocumentVersion(row.version),
    };
  };
  return {
    create: async (tenantId, document, draft) => {
      await db.transaction(async (tx) => {
        await tx.insert(tenantDocuments).values(tenantDocumentSchema.parse({ ...document, tenantId }));
        await tx.insert(tenantDocumentVersions).values(tenantDocumentVersionSchema.parse({ ...draft, tenantId, documentId: document.id }));
      });
    },
    findById: async (tenantId, documentId) => {
      const [row] = await db.select().from(tenantDocuments).where(and(
        eq(tenantDocuments.tenantId, tenantId), eq(tenantDocuments.id, documentId),
      )).limit(1);
      return row === undefined ? null : parseDocument(row);
    },
    list: async (tenantId) => (await db.select().from(tenantDocuments)
      .where(eq(tenantDocuments.tenantId, tenantId)).orderBy(asc(tenantDocuments.title), asc(tenantDocuments.id)))
      .map(parseDocument),
    listVersions: async (tenantId, documentId) => (await db.select().from(tenantDocumentVersions).where(and(
      eq(tenantDocumentVersions.tenantId, tenantId), eq(tenantDocumentVersions.documentId, documentId),
    )).orderBy(asc(tenantDocumentVersions.version))).map(parseDocumentVersion),
    saveDraft: async (tenantId, documentId, change, draft) => db.transaction(async (tx) => {
      const [storedDocument] = await tx.update(tenantDocuments).set(documentDraftChangeSchema.parse(change)).where(and(
        eq(tenantDocuments.tenantId, tenantId), eq(tenantDocuments.id, documentId),
      )).returning({ id: tenantDocuments.id });
      if (storedDocument === undefined) return null;
      const [latest] = await tx.select().from(tenantDocumentVersions).where(and(
        eq(tenantDocumentVersions.tenantId, tenantId), eq(tenantDocumentVersions.documentId, documentId),
      )).orderBy(desc(tenantDocumentVersions.version)).limit(1);
      if (latest?.publishedAt === null) {
        const [updated] = await tx.update(tenantDocumentVersions).set({ content: draft.content }).where(and(
          eq(tenantDocumentVersions.tenantId, tenantId), eq(tenantDocumentVersions.id, latest.id),
        )).returning();
        return updated === undefined ? null : parseDocumentVersion(updated);
      }
      const parsedDraft = tenantDocumentVersionSchema.parse({
        ...draft, tenantId, documentId, version: (latest?.version ?? 0) + 1, publishedAt: null,
      });
      const [inserted] = await tx.insert(tenantDocumentVersions).values(parsedDraft).returning();
      return inserted === undefined ? null : parseDocumentVersion(inserted);
    }, { isolationLevel: 'read committed' }),
    publishDraft: async (tenantId, documentId, publishedAt) => db.transaction(async (tx) => {
      await tx.select({ id: tenantDocuments.id }).from(tenantDocuments).where(and(
        eq(tenantDocuments.tenantId, tenantId), eq(tenantDocuments.id, documentId),
      )).for('no key update');
      const [version] = await tx.update(tenantDocumentVersions).set({ publishedAt }).where(and(
        eq(tenantDocumentVersions.tenantId, tenantId), eq(tenantDocumentVersions.documentId, documentId),
        isNull(tenantDocumentVersions.publishedAt),
      )).returning();
      if (version === undefined) return null;
      const [document] = await tx.update(tenantDocuments).set({ status: 'published', updatedAt: publishedAt }).where(and(
        eq(tenantDocuments.tenantId, tenantId), eq(tenantDocuments.id, documentId),
      )).returning();
      return document === undefined ? null : { document: parseDocument(document), version: parseDocumentVersion(version) };
    }, { isolationLevel: 'read committed' }),
    findPublishedVersionById: async (tenantId, versionId) => {
      const [row] = await db.select({ document: tenantDocuments, version: tenantDocumentVersions })
        .from(tenantDocumentVersions)
        .innerJoin(tenantDocuments, eq(tenantDocuments.id, tenantDocumentVersions.documentId))
        .where(and(
          eq(tenantDocumentVersions.tenantId, tenantId),
          eq(tenantDocumentVersions.id, versionId),
          eq(tenantDocuments.tenantId, tenantId),
          eq(tenantDocuments.status, 'published'),
          sql`${tenantDocumentVersions.publishedAt} is not null`,
        ))
        .limit(1);
      return row === undefined ? null : {
        document: parseDocument(row.document),
        version: parseDocumentVersion(row.version),
      };
    },
    findLatestPublished: (tenantId, slug) => find(tenantId, slug),
    findPublishedVersion: (tenantId, slug, version) => find(tenantId, slug, version),
  };
};

const campaignValues = (tenantId: string, campaign: Campaign): Campaign => campaignSchema.parse({ ...campaign, tenantId });
const campaignChangesSchema = campaignSchema.partial();

export const createEmailLayoutRepository = (db: Db): EmailLayoutRepository => ({
  create: async (tenantId, layout) => {
    await db.insert(emailLayouts).values(emailLayoutSchema.parse({ ...layout, tenantId }));
  },
  findById: async (tenantId, layoutId) => {
    const [row] = await db.select().from(emailLayouts).where(and(
      eq(emailLayouts.tenantId, tenantId), eq(emailLayouts.id, layoutId),
    )).limit(1);
    return row === undefined ? null : parseLayout(row);
  },
  list: async (tenantId) => (await db.select().from(emailLayouts)
    .where(eq(emailLayouts.tenantId, tenantId)).orderBy(asc(emailLayouts.name), asc(emailLayouts.id)))
    .map(parseLayout),
  update: async (tenantId, layout) => {
    const parsed = emailLayoutSchema.parse({ ...layout, tenantId });
    const [row] = await db.update(emailLayouts).set(parsed).where(and(
      eq(emailLayouts.tenantId, tenantId), eq(emailLayouts.id, parsed.id),
    )).returning();
    return row === undefined ? null : parseLayout(row);
  },
});

const READ_COMMITTED = { isolationLevel: 'read committed' } as const;

const runNumber = sql<number>`coalesce(${campaigns.runNumber}, 0)`;

export const nextRunNumber = sql`${runNumber} + 1`;

const runNumberOnceRunning = sql`case when ${campaigns.status} = 'running' then ${campaigns.runNumber} else ${nextRunNumber} end`;

const sameAudienceSource = (read: CampaignReadState) => and(
  eq(campaigns.consentDefinitionId, read.consentDefinitionId),
  read.audienceFilter === null ? isNull(campaigns.audienceFilter) : eq(campaigns.audienceFilter, read.audienceFilter),
);

const leasedTo = (tenantId: string, campaignId: string, workerId: string) => and(
  eq(campaigns.tenantId, tenantId), eq(campaigns.id, campaignId), eq(campaigns.lockedBy, workerId),
);

const runningAndLeasedTo = (tenantId: string, campaignId: string, workerId: string) => and(
  leasedTo(tenantId, campaignId, workerId), eq(campaigns.status, 'running'),
);

export const createCampaignRepository = (db: Db): CampaignRepository => ({
  addDeliveryCounts: async (tenantId, campaignId, counts) => {
    await db.update(campaigns).set({ skipped: sql`${campaigns.skipped} + ${counts.skipped ?? 0}`, sent: sql`${campaigns.sent} + ${counts.sent}`, failed: sql`${campaigns.failed} + ${counts.failed}`, errorCount: counts.sent > 0 ? 0 : sql`${campaigns.errorCount} + ${counts.failed + (counts.errors ?? 0)}` }).where(and(eq(campaigns.tenantId, tenantId), eq(campaigns.id, campaignId)));
  },
  create: async (tenantId, campaign) => {
    const values = campaignValues(tenantId, campaign);
    if (values.status === 'running') {
      await db.transaction(async (tx) => {
        await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
        await tx.insert(campaigns).values(values);
      }, { isolationLevel: 'read committed' });
      return;
    }
    await db.insert(campaigns).values(values);
  },
  findById: async (tenantId, campaignId) => {
    const [row] = await db.select().from(campaigns).where(and(eq(campaigns.tenantId, tenantId), eq(campaigns.id, campaignId))).limit(1);
    return row === undefined ? null : parseCampaign(row);
  },
  list: async (tenantId) => (await db.select().from(campaigns).where(eq(campaigns.tenantId, tenantId)).orderBy(desc(campaigns.createdAt), desc(campaigns.id))).map(parseCampaign),
  deleteDraft: async (tenantId, campaignId) => (await db.delete(campaigns).where(and(
    eq(campaigns.tenantId, tenantId), eq(campaigns.id, campaignId), eq(campaigns.status, 'draft'),
  )).returning({ id: campaigns.id })).length > 0,
  transition: async (tenantId, campaignId, read, changes) => {
    const values = campaignChangesSchema.parse(changes);
    const write = async (executor: Pick<Db, 'update'>, written: PgUpdateSetSource<typeof campaigns>) => {
      const [row] = await executor.update(campaigns).set(written).where(and(
        eq(campaigns.tenantId, tenantId), eq(campaigns.id, campaignId),
        eq(campaigns.status, read.status), eq(campaigns.audienceVersion, read.audienceVersion),
        read.sendAt === null ? isNull(campaigns.sendAt) : eq(campaigns.sendAt, read.sendAt),
        eq(runNumber, read.runNumber),
        values.status === 'scheduled' ? sameAudienceSource(read) : undefined,
      )).returning();
      return row === undefined ? null : parseCampaign(row);
    };
    if (values.status !== 'running') return write(db, values);
    return db.transaction(async (tx) => {
      await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
      return write(tx, { ...values, runNumber: runNumberOnceRunning });
    }, { isolationLevel: 'read committed' });
  },
  updateContent: async (tenantId, campaignId, changes) => {
    const editable = changes.audience === undefined
      ? or(eq(campaigns.status, 'draft'), and(eq(campaigns.status, 'scheduled'), eq(campaigns.audienceVersion, 1)))
      : eq(campaigns.status, 'draft');
    const [row] = await db.update(campaigns).set(campaignChangesSchema.parse(changes))
      .where(and(eq(campaigns.tenantId, tenantId), eq(campaigns.id, campaignId), editable)).returning();
    return row === undefined ? null : parseCampaign(row);
  },
  findRunNumber: async (tenantId, campaignId) => {
    const [row] = await db.select({ runNumber }).from(campaigns)
      .where(and(eq(campaigns.tenantId, tenantId), eq(campaigns.id, campaignId))).limit(1);
    return row?.runNumber ?? null;
  },
  pauseRunning: async (tenantId, campaignId, pausedReason, decidedFor) => db.transaction(async (tx) => {
    if ('workerId' in decidedFor) {
      await tx.update(campaigns).set({ status: 'paused', pausedReason, lockedBy: null, lockedUntil: null })
        .where(runningAndLeasedTo(tenantId, campaignId, decidedFor.workerId));
      return;
    }
    await tx.update(campaigns).set({ status: 'paused', pausedReason }).where(and(
      eq(campaigns.tenantId, tenantId), eq(campaigns.id, campaignId),
      eq(campaigns.status, 'running'), eq(runNumber, decidedFor.runNumber),
    ));
  }, READ_COMMITTED),
  releaseLease: async (tenantId, campaignId, input) => db.transaction(async (tx) => (await tx.update(campaigns)
    .set({ lockedBy: null, lockedUntil: input.lockedUntil })
    .where(runningAndLeasedTo(tenantId, campaignId, input.workerId))
    .returning({ id: campaigns.id })).length > 0, READ_COMMITTED),
  releaseStoppedLease: async (tenantId, campaignId, workerId) => db.transaction(async (tx) => {
    await tx.update(campaigns).set({ lockedBy: null, lockedUntil: null })
      .where(and(leasedTo(tenantId, campaignId, workerId), ne(campaigns.status, 'running')));
  }, READ_COMMITTED),
  finish: async (tenantId, campaignId, input) => db.transaction(async (tx) => (await tx.update(campaigns)
    .set({ status: 'finished', finishedAt: input.finishedAt, lockedBy: null, lockedUntil: null })
    .where(runningAndLeasedTo(tenantId, campaignId, input.workerId))
    .returning({ id: campaigns.id })).length > 0, READ_COMMITTED),
  acquireLease: async (tenantId, campaignId, input) => db.transaction(async (tx) => (await tx.update(campaigns).set({ lockedBy: input.workerId, lockedUntil: input.lockedUntil }).where(and(
    eq(campaigns.tenantId, tenantId), eq(campaigns.id, campaignId), eq(campaigns.status, 'running'),
    or(isNull(campaigns.lockedUntil), lte(campaigns.lockedUntil, input.now)),
  )).returning({ id: campaigns.id })).length > 0, READ_COMMITTED),
  advanceCursor: async (tenantId, campaignId, input) => {
    const [row] = await db.update(campaigns).set({
      ...(input.cursorMemberId === undefined ? {} : { cursorMemberId: input.cursorMemberId }),
      ...(input.cursorContactId === undefined ? {} : { cursorContactId: input.cursorContactId }),
      skipped: sql`${campaigns.skipped} + ${input.skippedDelta ?? 0}`,
      sent: sql`${campaigns.sent} + ${input.sentDelta}`,
      failed: sql`${campaigns.failed} + ${input.failedDelta}`,
    }).where(and(eq(campaigns.tenantId, tenantId), eq(campaigns.id, campaignId), ...(input.lease === undefined ? [] : [eq(campaigns.lockedBy, input.lease.workerId), eq(campaigns.status, 'running'), sql`${campaigns.lockedUntil} > ${input.lease.now}`]))).returning();
    return row === undefined ? null : parseCampaign(row);
  },
});

const listSesMaintenanceTenantIds = async (db: Db, checkedBefore: string, retryableAt: string) =>
  (
    await db
      .select({ tenantId: tenantSesSettings.tenantId })
      .from(tenantSesSettings)
      .where(
        and(
          or(
            isNull(tenantSesSettings.identityCheckedAt),
            lte(tenantSesSettings.identityCheckedAt, checkedBefore),
          ),
          or(
            isNull(tenantSesSettings.maintenanceRetryAt),
            lte(tenantSesSettings.maintenanceRetryAt, retryableAt),
          ),
        ),
      )
      .orderBy(asc(tenantSesSettings.tenantId))
  ).map((row) => row.tenantId);

export const createMarketingJobRepository = (db: Db): MarketingJobRepository => ({
  listRunnableCampaigns: async (now) => (await db.select({
    tenantId: campaigns.tenantId,
    campaignId: campaigns.id,
  }).from(campaigns).where(or(
    eq(campaigns.status, 'running'),
    and(eq(campaigns.status, 'scheduled'), lte(campaigns.sendAt, now)),
  )).orderBy(sql`${campaigns.lockedUntil} asc nulls first`, asc(campaigns.sendAt), asc(campaigns.createdAt), asc(campaigns.id))),
  listRetentionTenantIds: async () => {
    const [consentTenants, sendTenants, idempotencyTenants] = await Promise.all([
      db.selectDistinct({ tenantId: marketingConsents.tenantId }).from(marketingConsents),
      db.selectDistinct({ tenantId: campaignSends.tenantId }).from(campaignSends),
      db.selectDistinct({ tenantId: marketingIdempotencyKeys.tenantId }).from(marketingIdempotencyKeys),
    ]);
    return [...new Set([...consentTenants, ...sendTenants, ...idempotencyTenants].map((row) => row.tenantId))].sort();
  },
  listSesIdentityRefreshTenantIds: async (checkedBefore, retryableAt) =>
    listSesMaintenanceTenantIds(db, checkedBefore, retryableAt),
  listSesTenantIds: async (checkedBefore, retryableAt) =>
    listSesMaintenanceTenantIds(db, checkedBefore, retryableAt),
});

export const createSesMaintenanceBackoffRepository = (db: Db): SesMaintenanceBackoffRepository => ({
  countAttempts: async (tenantId) => {
    const [row] = await db
      .select({ attempts: tenantSesSettings.maintenanceAttempts })
      .from(tenantSesSettings)
      .where(eq(tenantSesSettings.tenantId, tenantId))
      .limit(1);
    return row?.attempts ?? 0;
  },
  defer: async (tenantId, input) => {
    await db.update(tenantSesSettings)
      .set({ maintenanceAttempts: input.attempts, maintenanceRetryAt: input.retryAt })
      .where(eq(tenantSesSettings.tenantId, tenantId));
  },
  clear: async (tenantId) => {
    await db.update(tenantSesSettings)
      .set({ maintenanceAttempts: 0, maintenanceRetryAt: null })
      .where(and(
        eq(tenantSesSettings.tenantId, tenantId),
        or(ne(tenantSesSettings.maintenanceAttempts, 0), isNotNull(tenantSesSettings.maintenanceRetryAt)),
      ));
  },
});

export const createMarketingThrottleRepository = (db: Db): MarketingThrottleRepository => ({
  claim: async (tenantId, input) => db.transaction(async (tx) => {
    const capacity = Math.max(1, input.ratePerSecond);
    await tx.insert(marketingThrottleBuckets).values({
      tenantId,
      tokens: capacity,
      lastRefillAt: input.now,
      quotaSnapshotAt: input.quotaSnapshotAt,
      reservedSinceSnapshot: 0,
    }).onConflictDoNothing();
    const available = sql<number>`least(${capacity}, ${marketingThrottleBuckets.tokens} + greatest(0, extract(epoch from (${input.now}::timestamptz - ${marketingThrottleBuckets.lastRefillAt}))) * ${input.ratePerSecond})`;
    const reserved = sql<number>`case when ${marketingThrottleBuckets.quotaSnapshotAt} = ${input.quotaSnapshotAt}::timestamptz then ${marketingThrottleBuckets.reservedSinceSnapshot} else 0 end`;
    const [claimed] = await tx.update(marketingThrottleBuckets).set({
      tokens: sql`${available} - ${input.requested}`,
      lastRefillAt: input.now,
      quotaSnapshotAt: input.quotaSnapshotAt,
      reservedSinceSnapshot: sql`${reserved} + ${input.requested}`,
    }).where(and(
      eq(marketingThrottleBuckets.tenantId, tenantId),
      sql`${marketingThrottleBuckets.quotaSnapshotAt} <= ${input.quotaSnapshotAt}::timestamptz`,
      sql`${available} >= ${input.requested}`,
      sql`${input.sentLast24Hours} + ${reserved} + ${input.requested} <= ${input.dailyQuota}`,
    )).returning({ tenantId: marketingThrottleBuckets.tenantId });
    return claimed !== undefined;
  }, READ_COMMITTED),
});

const marketingMessageRows = (db: Db, redaction = sendRedaction(db, campaignSends)) => db.select({
  send: campaignSends,
  redacted: redaction,
  addressErasureEligible: campaignSendMayUseIndirectErasure(db),
}).from(campaignSends);

const projectMarketingMessages = async (db: Db, tenantId: string, hmac: EmailHmac, rows: Awaited<ReturnType<typeof marketingMessageRows>>): Promise<MarketingMessageDto[]> => {
  const addressErased = await finishSendRedaction(db, hmac, tenantId, rows, (send) => send.email);
  return rows.map(({ send, redacted }) => marketingMessageDto(parseSend(send), redacted || addressErased(send)));
};

const sendDeliverySchema = campaignSendSchema.pick({ status: true, skipReason: true, sesMessageId: true,
  sentAt: true, deliveryStatus: true, deliveryOccurredAt: true });

const findCampaignSend = async (db: Db, tenantId: string, match: SQL) => {
  const [row] = await db.select().from(campaignSends).where(and(eq(campaignSends.tenantId, tenantId), match)).limit(1).for('update');
  return row === undefined ? null : parseSend(row);
};

const correlateCampaignSend = async (db: Db, tenantId: string, match: SQL, hmac: EmailHmac) => {
  const [row] = await db.select({ send: campaignSends, redacted: sendRedaction(db, campaignSends), addressErasureEligible: campaignSendMayUseIndirectErasure(db) })
    .from(campaignSends).where(and(eq(campaignSends.tenantId, tenantId), match)).limit(1).for('update');
  if (row === undefined) return null;
  const { send, addressErasureEligible } = row;
  const redacted = row.redacted || (addressErasureEligible && await createSuppressionRepository(db).isErased(tenantId, {
    email: send.email, emailHmac: hmac.compute(tenantId, send.email),
  }));
  return { ...parseSend(send), redacted };
};

export const createCampaignSendRepository = (db: Db): CampaignSendRepository => ({
  results: async (tenantId, campaignIds) => {
    if (campaignIds.length === 0) return new Map();
    const rows = await db.select({
      campaignId: campaignSends.campaignId,
      candidates: sql<number>`count(*)::int`,
      waiting: sql<number>`count(*) filter (where ${campaignSends.status} in ('pending', 'sending') and ${marketingOutbox.status} is distinct from 'uncertain')::int`,
      sent: sql<number>`count(*) filter (where ${campaignSends.status} = 'sent')::int`,
      failed: sql<number>`count(*) filter (where ${campaignSends.status} = 'failed')::int`,
      skipped: sql<number>`count(*) filter (where ${campaignSends.status} = 'skipped')::int`,
      delivered: sql<number>`count(*) filter (where ${campaignSends.status} = 'sent' and ${campaignSends.deliveryStatus} = 'delivered')::int`,
      bounced: sql<number>`count(*) filter (where ${campaignSends.status} = 'sent' and ${campaignSends.deliveryStatus} = 'bounced')::int`,
      complained: sql<number>`count(*) filter (where ${campaignSends.status} = 'sent' and ${campaignSends.deliveryStatus} = 'complained')::int`,
      unresolved: sql<number>`count(*) filter (where ${campaignSends.status} = 'sent' and ${campaignSends.deliveryStatus} is null)::int`,
    }).from(campaignSends).leftJoin(marketingOutbox, and(
      eq(marketingOutbox.tenantId, campaignSends.tenantId),
      eq(marketingOutbox.campaignSendId, campaignSends.id),
    )).where(and(
      eq(campaignSends.tenantId, tenantId),
      inArray(campaignSends.campaignId, campaignIds),
    )).groupBy(campaignSends.campaignId);
    return new Map(rows.flatMap((row): Array<[string, CampaignResults]> =>
      row.campaignId === null ? [] : [[row.campaignId, campaignResultsSchema.parse(row)]]
    ));
  },
  progressStats: async (tenantId, campaignIds) => {
    if (campaignIds.length === 0) return new Map();
    const rows = await db.select({
      campaignId: campaignSends.campaignId,
      queued: sql<number>`count(*) filter (where ${campaignSends.status} in ('pending', 'sending') and ${marketingOutbox.status} is distinct from 'uncertain')::int`,
      unresolved: sql<number>`count(*) filter (where ${marketingOutbox.status} = 'uncertain')::int`,
    }).from(campaignSends).leftJoin(marketingOutbox, and(
      eq(marketingOutbox.tenantId, campaignSends.tenantId),
      eq(marketingOutbox.campaignSendId, campaignSends.id),
    )).where(and(
      eq(campaignSends.tenantId, tenantId),
      inArray(campaignSends.campaignId, campaignIds),
    )).groupBy(campaignSends.campaignId);
    return new Map(rows.flatMap((row): Array<[string, { queued: number; unresolved: number }]> =>
      row.campaignId === null ? [] : [[row.campaignId, { queued: row.queued, unresolved: row.unresolved }]]
    ));
  },
  claimRecipient: async (tenantId, send, events = [], hmac) => {
    try {
      await db.transaction(async (tx) => {
        await lockEmailEventErasure(tx, tenantId);
        const values = campaignSendSchema.parse({ ...send, tenantId });
        const candidate = values.ownerMemberId === undefined ? values.memberId : values.ownerMemberId;
        const addressOnly = values.source === 'api' && values.memberId === null && values.contactId == null;
        const ownerContactId = addressOnly
          ? candidate === null ? null : await contactForConsentingMember(tx, tenantId, values.email, candidate)
          : values.ownerContactId ?? values.contactId ?? (candidate === null ? null : await contactForMember(tx, tenantId, candidate));
        const ownerMemberId = addressOnly && ownerContactId === null ? null : candidate;
        await tx.insert(campaignSends).values({ ...values, ownerMemberId, ownerContactId, ownerRecordedAt: values.createdAt });
        const [marked] = await tx.update(campaignSends).set({ redactedAt: values.createdAt, subject: REDACTED_MARKETING_SEND_SUBJECT }).where(and(
          eq(campaignSends.tenantId, tenantId), eq(campaignSends.id, values.id),
          sendRedaction(tx, campaignSends, hmac === undefined ? undefined : { recipientHmac: hmac.compute(tenantId, values.email) }),
        )).returning({ id: campaignSends.id });
        if (events.length > 0) {
          await appendEmailEvents(tx, events.map((event) => {
            const value = emailEventSchema.parse({ ...event, tenantId });
            return marked === undefined ? value : scrubErasedEmailEvent(value);
          }));
        }
      }, { isolationLevel: 'read committed' });
      return true;
    } catch (cause) {
      if (uniqueViolation(cause)) return false;
      throw cause;
    }
  },
  findById: async (tenantId, sendId, hmac) => db.transaction((tx) => hmac === undefined
    ? findCampaignSend(tx, tenantId, eq(campaignSends.id, sendId))
    : correlateCampaignSend(tx, tenantId, eq(campaignSends.id, sendId), hmac), READ_COMMITTED),
  isErasedForDispatch: async (tenantId, sendId) => {
    const [row] = await db.select({ erased: campaignSendErasedForDispatch(db) }).from(campaignSends)
      .where(and(eq(campaignSends.tenantId, tenantId), eq(campaignSends.id, sendId))).limit(1);
    return row?.erased !== false;
  },
  findForApi: async (tenantId, sendId, hmac) => {
    const rows = await marketingMessageRows(db).where(and(eq(campaignSends.tenantId, tenantId), eq(campaignSends.id, sendId))).limit(1);
    return (await projectMarketingMessages(db, tenantId, hmac, rows))[0] ?? null;
  },
  recordPreparation: async (tenantId, sendId, preparation, events = []) => {
    await db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      const [row] = await tx.update(campaignSends).set({ unsubscribeTokenId: preparation.unsubscribeTokenId, subject: preparation.subject })
        .where(and(eq(campaignSends.tenantId, tenantId), eq(campaignSends.id, sendId),
          not(sendRedaction(tx, campaignSends)))).returning({ id: campaignSends.id });
      if (row !== undefined && events.length > 0) {
        await appendEmailEvents(tx, events.map((event) => emailEventSchema.parse({ ...event, tenantId })));
      }
    }, { isolationLevel: 'read committed' });
  },
  update: async (tenantId, send, events = []) => {
    return db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      const [row] = await tx.update(campaignSends).set(sendDeliverySchema.parse(send))
        .where(and(eq(campaignSends.tenantId, tenantId), eq(campaignSends.id, send.id)))
        .returning({ ...getTableColumns(campaignSends), redacted: sendRedaction(tx, campaignSends) });
      if (row !== undefined && events.length > 0) {
        await appendEmailEvents(tx, events.map((event) => {
          const value = emailEventSchema.parse({ ...event, tenantId });
          return row.redacted ? scrubErasedEmailEvent(value) : value;
        }));
      }
      if (row?.status === 'sent' && row.sentAt !== null && row.ownerMemberId !== null) {
        await appendEmailSentMemberEvents(tx, {
          tenantId,
          ownerMemberId: row.ownerMemberId,
          sendId: row.id,
          mailKind: 'marketing',
          subject: row.redacted ? marketingSendSubjectKind(row.source) : row.subject,
          source: row.source,
          transport: 'tenant-ses',
          occurredAt: new Date(row.sentAt).toISOString(),
        });
      }
      return row === undefined ? null : parseSend(row);
    }, { isolationLevel: 'read committed' });
  },
  correlateBySesMessageId: async (tenantId, messageId, hmac) => hmac === undefined
    ? findCampaignSend(db, tenantId, eq(campaignSends.sesMessageId, messageId))
    : correlateCampaignSend(db, tenantId, eq(campaignSends.sesMessageId, messageId), hmac),
  listByCampaign: async (tenantId, campaignId) => (await db.select().from(campaignSends).where(and(eq(campaignSends.tenantId, tenantId), eq(campaignSends.campaignId, campaignId))).orderBy(asc(campaignSends.id))).map(parseSend),
  listAll: async (tenantId) => (await db.select().from(campaignSends).where(eq(campaignSends.tenantId, tenantId)).orderBy(asc(campaignSends.id))).map(parseSend),
  engagementStats: async (tenantId, campaignIds) => {
    if (campaignIds.length === 0) return new Map();
    const rows = await db.select({
      campaignId: campaignSends.campaignId,
      uniqueOpens: sql<number>`count(distinct ${emailEvents.refId}) filter (where ${emailEvents.type} = 'opened')::int`,
      totalOpens: sql<number>`count(*) filter (where ${emailEvents.type} = 'opened')::int`,
      uniqueClicks: sql<number>`count(distinct ${emailEvents.refId}) filter (where ${emailEvents.type} = 'clicked')::int`,
      totalClicks: sql<number>`count(*) filter (where ${emailEvents.type} = 'clicked')::int`,
    }).from(campaignSends).innerJoin(emailEvents, and(
      eq(emailEvents.tenantId, campaignSends.tenantId),
      eq(emailEvents.mailKind, 'marketing'),
      eq(emailEvents.refId, campaignSends.id),
      inArray(emailEvents.type, ['opened', 'clicked']),
    )).where(and(
      eq(campaignSends.tenantId, tenantId),
      inArray(campaignSends.campaignId, campaignIds),
    )).groupBy(campaignSends.campaignId);
    return new Map(rows.flatMap((row): Array<[string, CampaignEngagementStats]> =>
      row.campaignId === null ? [] : [[row.campaignId, {
        uniqueOpens: row.uniqueOpens,
        totalOpens: row.totalOpens,
        uniqueClicks: row.uniqueClicks,
        totalClicks: row.totalClicks,
      }]]
    ));
  },
  listPage: async (tenantId, query, hmac) => {
    const filters = [eq(campaignSends.tenantId, tenantId)];
    if (query.campaignId !== undefined) filters.push(eq(campaignSends.campaignId, query.campaignId));
    const email = query.email === undefined ? undefined : normalizeEmail(query.email);
    const redaction = sendRedaction(db, campaignSends, email === undefined ? undefined : { recipientHmac: hmac.compute(tenantId, email) });
    if (email !== undefined) filters.push(eq(campaignSends.email, email), not(redaction));
    if (query.status !== undefined) filters.push(eq(campaignSends.status, query.status));
    if (query.cursor !== undefined) filters.push(gt(campaignSends.id, query.cursor));
    const rows = await marketingMessageRows(db, redaction).where(and(...filters)).orderBy(asc(campaignSends.id)).limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const sends = email === undefined ? await projectMarketingMessages(db, tenantId, hmac, page)
      : page.map(({ send }) => marketingMessageDto(parseSend(send)));
    return { sends, nextCursor: rows.length > query.limit ? sends.at(-1)?.id ?? null : null };
  },
  hasPendingByCampaign: async (tenantId, campaignId, input) => (await db.select({ id: campaignSends.id }).from(campaignSends)
    .leftJoin(marketingOutbox, and(eq(marketingOutbox.tenantId, campaignSends.tenantId), eq(marketingOutbox.campaignSendId, campaignSends.id)))
    .where(and(
      eq(campaignSends.tenantId, tenantId), eq(campaignSends.campaignId, campaignId), inArray(campaignSends.status, ['pending', 'sending']),
      ...(input?.uncertainBefore === undefined ? [] : [sql`(${marketingOutbox.status} IS DISTINCT FROM 'uncertain' OR COALESCE(${marketingOutbox.uncertainAt}, ${marketingOutbox.updatedAt}) > ${input.uncertainBefore})`]),
    )).limit(1)).length > 0,
  pseudonymizeMember: async (tenantId, input) => (await db.update(campaignSends).set({ memberId: null, email: input.tombstoneEmail }).where(and(
    eq(campaignSends.tenantId, tenantId), eq(campaignSends.memberId, input.memberId), eq(campaignSends.email, normalizeEmail(input.email)),
  )).returning({ id: campaignSends.id })).length,
  ageOutRenderedBodies: async (tenantId, olderThan, purgedAt) => (await db.update(campaignSends).set({ renderedBodyPurgedAt: purgedAt }).where(and(
    eq(campaignSends.tenantId, tenantId), lt(campaignSends.createdAt, olderThan), isNull(campaignSends.renderedBodyPurgedAt),
  )).returning({ id: campaignSends.id })).length,
});

export const createSuppressionRepository = (db: Db): SuppressionRepository => ({
  isErased: (tenantId, input) => isSuppressionSubjectErased(db, tenantId, input, input.email),
  record: async (tenantId, suppression, event, subject) => {
    const input = suppressionSchema.parse({ ...suppression, tenantId });
    return db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      const keyOnly = await isSuppressionSubjectErased(tx, tenantId, { ...subject, emailHmac: input.emailHmac });
      const parsed = keyOnly ? scrubErasedSuppression(input) : input;
      if (keyOnly) await scrubAddressSuppressions(tx, tenantId, [parsed.emailHmac]);
      const activeAddress = and(eq(suppressions.tenantId, tenantId), eq(suppressions.emailHmac, parsed.emailHmac), isNull(suppressions.liftedAt));
      const [liftedErasure] = parsed.liftedAt === null && (parsed.reason === 'complaint' || parsed.reason === 'hard_bounce')
        ? await tx.update(suppressions).set({ liftedAt: parsed.createdAt, liftedBy: 'system:erasure' })
          .where(and(activeAddress, eq(suppressions.reason, 'erasure'))).returning({ id: suppressions.id })
        : [];
      const [inserted] = await tx.insert(suppressions).values(parsed).onConflictDoNothing().returning({ id: suppressions.id });
      const [upgraded] = inserted === undefined && ['hard_bounce', 'complaint', 'erasure'].includes(parsed.reason)
        ? await tx.update(suppressions).set({
            email: parsed.email,
            reason: parsed.reason,
            sourceRef: parsed.sourceRef,
            meta: parsed.meta,
            createdAt: parsed.createdAt,
          }).where(and(
            activeAddress,
            inArray(suppressions.reason, parsed.reason === 'complaint' ? ['manual', 'unsubscribe_global', 'hard_bounce'] : ['manual', 'unsubscribe_global']),
          )).returning({ id: suppressions.id })
        : [];
      if (inserted === undefined && upgraded === undefined) {
        if (liftedErasure !== undefined) {
          const [active] = await tx.select({ id: suppressions.id }).from(suppressions).where(activeAddress).limit(1);
          if (active === undefined) throw new Error('Erasure suppression has no active replacement');
        }
        return false;
      }
      if (event !== undefined) {
        await appendEmailEvents(tx, [emailEventSchema.parse({ ...(keyOnly ? scrubErasedEmailEvent(event) : event), tenantId })]);
      }
      return true;
    }, { isolationLevel: 'read committed' });
  },
  findActive: async (tenantId, emailHmac) => {
    const [row] = await db.select().from(suppressions).where(and(eq(suppressions.tenantId, tenantId), eq(suppressions.emailHmac, emailHmac), isNull(suppressions.liftedAt))).limit(1);
    return row === undefined ? null : parseSuppression(row);
  },
  isSuppressed: async (tenantId, emailHmac) => (await db.select({ id: suppressions.id }).from(suppressions).where(and(eq(suppressions.tenantId, tenantId), eq(suppressions.emailHmac, emailHmac), isNull(suppressions.liftedAt))).limit(1)).length > 0,
  lift: async (tenantId, suppression) => {
    const parsed = suppressionSchema.parse({ ...suppression, tenantId });
    const [row] = await db.update(suppressions).set({ liftedAt: parsed.liftedAt, liftedBy: parsed.liftedBy }).where(and(
      eq(suppressions.tenantId, tenantId), eq(suppressions.id, parsed.id), isNull(suppressions.liftedAt),
      eq(suppressions.reason, parsed.reason), ne(suppressions.reason, 'complaint'),
    )).returning();
    return row === undefined ? null : parseSuppression(row);
  },
  findById: async (tenantId, id) => {
    const [row] = await db.select().from(suppressions).where(and(eq(suppressions.tenantId, tenantId), eq(suppressions.id, id))).limit(1);
    return row === undefined ? null : parseSuppression(row);
  },
  list: async (tenantId, query) => {
    const filters = [eq(suppressions.tenantId, tenantId)];
    if (query.emailHmac !== undefined) filters.push(eq(suppressions.emailHmac, query.emailHmac));
    if (query.cursor !== undefined) filters.push(gt(suppressions.id, query.cursor));
    const rows = await db.select().from(suppressions).where(and(...filters)).orderBy(asc(suppressions.id)).limit(query.limit + 1);
    return { suppressions: rows.slice(0, query.limit).map(parseSuppression), nextCursor: rows.length > query.limit ? rows[query.limit - 1]?.id ?? null : null };
  },
});

export const createUnsubscribeTokenRepository = (db: Db): UnsubscribeTokenRepository => ({
  create: async (tenantId, token) => { await db.insert(unsubscribeTokens).values(unsubscribeTokenSchema.parse({ ...token, tenantId })); },
  findByToken: async (tenantId, token) => {
    const [row] = await db.select().from(unsubscribeTokens).where(and(eq(unsubscribeTokens.tenantId, tenantId), eq(unsubscribeTokens.token, token))).limit(1);
    return row === undefined ? null : parseUnsubscribe(row);
  },
  consume: async (tenantId, token, usedAt, event) => {
    const [changed] = await db.transaction(async (tx) => {
      const rows = await tx.update(unsubscribeTokens).set({ usedAt }).where(and(eq(unsubscribeTokens.tenantId, tenantId), eq(unsubscribeTokens.token, token), isNull(unsubscribeTokens.usedAt))).returning();
      if (rows[0] !== undefined && event !== undefined) {
        await appendEmailEvents(tx, [emailEventSchema.parse({ ...event, tenantId })]);
      }
      return rows;
    });
    if (changed !== undefined) return { token: parseUnsubscribe(changed), newlyUsed: true };
    const [existing] = await db.select().from(unsubscribeTokens).where(and(eq(unsubscribeTokens.tenantId, tenantId), eq(unsubscribeTokens.token, token))).limit(1);
    return existing === undefined ? null : { token: parseUnsubscribe(existing), newlyUsed: false };
  },
});

const sesQuotaSchema = tenantSesSettingsSchema.pick({
  quotaRatePerSec: true, quotaDaily: true, quotaSentLast24Hours: true, quotaRefreshedAt: true, inSandbox: true,
});

const shareLinkedOrganizationRow = async (tx: Db, tenantId: string): Promise<string | null> => {
  const [workspace] = await tx.select({ organizationId: tenants.organizationId }).from(tenants).where(eq(tenants.id, tenantId));
  const organizationId = workspace?.organizationId ?? null;
  if (organizationId !== null) {
    await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, organizationId)).for('share');
  }
  return organizationId;
};

const lockSesSettingsInState = async (
  tx: Db,
  tenantId: string,
  expected: TenantSesQuotaExpectation,
): Promise<{ matches: false } | { matches: true; stored: boolean }> => {
  const [locked] = await tx.select({
    fromAddress: tenantSesSettings.fromAddress,
    identity: tenantSesSettings.identity,
    configurationSet: tenantSesSettings.configurationSet,
    snsTopicArn: tenantSesSettings.snsTopicArn,
  }).from(tenantSesSettings).where(eq(tenantSesSettings.tenantId, tenantId)).for('update');
  if (expected.identity === null || expected.fromAddress === null) {
    if (locked !== undefined) return { matches: false };
  } else {
    if (locked === undefined || locked.fromAddress !== expected.fromAddress || locked.identity !== expected.identity) {
      return { matches: false };
    }
    if (expected.configurationSet !== undefined && locked.configurationSet !== expected.configurationSet) {
      return { matches: false };
    }
    if (expected.snsTopicArn !== undefined && locked.snsTopicArn !== expected.snsTopicArn) {
      return { matches: false };
    }
  }
  const current = await readSesVerificationState(tx, tenantId);
  if (current.source !== expected.source || current.sesStateFingerprint !== expected.sesStateFingerprint) {
    return { matches: false };
  }
  return { matches: true, stored: locked !== undefined };
};

export const createTenantSesSettingsRepository = (db: Db): TenantSesSettingsRepository => ({
  findByTenant: async (tenantId) => {
    const [row] = await db.select().from(tenantSesSettings).where(eq(tenantSesSettings.tenantId, tenantId)).limit(1);
    return row === undefined ? null : parseSesSettings(row);
  },
  findByWebhookToken: async (token) => {
    const [row] = await db.select().from(tenantSesSettings).where(eq(tenantSesSettings.webhookToken, token)).limit(1);
    return row === undefined ? null : parseSesSettings(row);
  },
  upsert: async (tenantId, settings) => {
    const parsed = tenantSesSettingsSchema.parse({ ...settings, tenantId });
    const [row] = await db.insert(tenantSesSettings).values(parsed).onConflictDoUpdate({ target: tenantSesSettings.tenantId, set: parsed }).returning();
    if (row === undefined) throw new Error('SES settings upsert returned no row');
    return parseSesSettings(row);
  },
  upsertIfSesStateMatches: async (tenantId, settings, expected) => db.transaction(async (tx) => {
    if (expected.requireOrganizationOwnerUserId !== undefined) {
      const [tenantLink] = await tx.select({ organizationId: tenants.organizationId }).from(tenants)
        .where(eq(tenants.id, tenantId)).limit(1);
      if (tenantLink?.organizationId == null) return null;
      const [organization] = await tx.select({ id: organizations.id, status: organizations.status }).from(organizations)
        .where(eq(organizations.id, tenantLink.organizationId)).for('no key update');
      if (organization === undefined || organization.status !== 'active') return null;
      const [tenant] = await tx.select({ id: tenants.id, organizationId: tenants.organizationId }).from(tenants)
        .where(eq(tenants.id, tenantId)).for('no key update');
      if (tenant === undefined || tenant.organizationId !== organization.id) return null;
      const [ownerMember] = await tx.select({ role: organizationMembers.role }).from(organizationMembers)
        .where(and(
          eq(organizationMembers.organizationId, organization.id),
          eq(organizationMembers.userId, expected.requireOrganizationOwnerUserId),
          eq(organizationMembers.role, 'owner'),
        )).limit(1);
      if (ownerMember === undefined) return null;
      const verifiedDomainRows = await tx.select({ domain: tenantDomains.domain }).from(tenantDomains).where(and(
        eq(tenantDomains.tenantId, tenantId),
        eq(tenantDomains.kind, 'custom'),
        eq(tenantDomains.verified, true),
      ));
      const verifiedDomains = verifiedDomainRows.map((row) => row.domain);
      const siblingRows = await tx.select({
        identity: tenantSesSettings.identity,
        fromAddress: tenantSesSettings.fromAddress,
      }).from(tenantSesSettings)
        .innerJoin(tenants, eq(tenants.id, tenantSesSettings.tenantId))
        .innerJoin(tenantConfigSources, and(
          eq(tenantConfigSources.tenantId, tenants.id),
          eq(tenantConfigSources.configGroup, 'email_transport'),
        ))
        .where(and(eq(tenants.organizationId, organization.id), ne(tenants.id, tenantId)));
      const siblingClaims = siblingRows.flatMap((row) => {
        const claims: string[] = [];
        const identity = row.identity.trim().toLowerCase();
        if (identity !== '') claims.push(identity);
        const atIndex = row.fromAddress.lastIndexOf('@');
        if (atIndex !== -1) {
          const fromDomain = row.fromAddress.slice(atIndex + 1).trim().toLowerCase();
          if (fromDomain !== '') claims.push(fromDomain);
        }
        return claims;
      });
      if (
        !isValidSenderFromName(settings.fromName)
        || !sesSenderCoveredByIdentity(settings)
        || !sesSenderOwnedByWorkspace(settings, verifiedDomains)
        || sesSenderClaimedBySibling(settings, siblingClaims)
      ) {
        return null;
      }
    } else {
      const [tenant] = await tx.select({ id: tenants.id }).from(tenants)
        .where(eq(tenants.id, tenantId)).for('no key update');
      if (tenant === undefined) return null;
    }
    const locked = await lockSesSettingsInState(tx, tenantId, expected);
    if (!locked.matches) return null;
    const parsed = tenantSesSettingsSchema.parse({ ...settings, tenantId });
    const [row] = locked.stored
      ? await tx.update(tenantSesSettings).set(parsed)
        .where(eq(tenantSesSettings.tenantId, tenantId)).returning()
      : await tx.insert(tenantSesSettings).values(parsed).returning();
    return row === undefined ? null : parseSesSettings(row);
  }, { isolationLevel: 'read committed' }),
  updateQuotaIfSesStateMatches: async (tenantId, quota, expected) => db.transaction(async (tx) => {
    const linkedOrganizationId = expected.source === 'organization' ? await shareLinkedOrganizationRow(tx, tenantId) : undefined;
    const [workspace] = await tx.select({ organizationId: tenants.organizationId }).from(tenants)
      .where(eq(tenants.id, tenantId)).for('no key update');
    if (linkedOrganizationId !== undefined && workspace?.organizationId !== linkedOrganizationId) return false;
    const locked = await lockSesSettingsInState(tx, tenantId, expected);
    if (!locked.matches || !locked.stored) return false;
    await tx.update(tenantSesSettings).set(sesQuotaSchema.parse(quota)).where(eq(tenantSesSettings.tenantId, tenantId));
    return true;
  }, { isolationLevel: 'read committed' }),
});

export const createSnsWebhookDeliveryRepository = (db: Db): SnsWebhookDeliveryRepository => ({
  findByTenant: async (tenantId) => {
    const [row] = await db.select().from(snsWebhookDeliveries)
      .where(eq(snsWebhookDeliveries.tenantId, tenantId)).limit(1);
    return row === undefined ? null : parseSnsWebhookDelivery(row);
  },
  record: async (tenantId, delivery) => {
    const parsed = snsWebhookDeliverySchema.parse({ ...delivery, tenantId });
    await db.insert(snsWebhookDeliveries).values(parsed)
      .onConflictDoUpdate({
        target: snsWebhookDeliveries.tenantId,
        set: parsed,
        setWhere: sql`${ne(snsWebhookDeliveries.outcome, parsed.outcome)} or ${
          lt(snsWebhookDeliveries.receivedAt, snsWebhookDeliveryStaleBefore(parsed.receivedAt))
        }`,
      });
  },
});

export const createAutomationIdempotencyRepository = (db: Db): AutomationIdempotencyRepository => ({
  claim: async (tenantId, recordValue) => {
    const parsed = automationIdempotencyKeySchema.parse({ ...recordValue, tenantId });
    const [inserted] = await db.insert(marketingIdempotencyKeys).values(parsed).onConflictDoNothing().returning();
    if (inserted !== undefined) return null;
    const [existing] = await db.select().from(marketingIdempotencyKeys).where(and(eq(marketingIdempotencyKeys.tenantId, tenantId), eq(marketingIdempotencyKeys.key, parsed.key))).limit(1);
    return existing === undefined ? null : parseIdempotency(existing);
  },
  complete: async (tenantId, key, resourceId) => {
    await db.update(marketingIdempotencyKeys).set({ resourceId }).where(and(
      eq(marketingIdempotencyKeys.tenantId, tenantId),
      eq(marketingIdempotencyKeys.key, key),
      isNull(marketingIdempotencyKeys.resourceId),
    ));
  },
  release: async (tenantId, key) => { await db.delete(marketingIdempotencyKeys).where(and(eq(marketingIdempotencyKeys.tenantId, tenantId), eq(marketingIdempotencyKeys.key, key))); },
  sweepExpired: async (now) => (await db.delete(marketingIdempotencyKeys).where(lte(marketingIdempotencyKeys.expiresAt, now)).returning({ id: marketingIdempotencyKeys.id })).length,
});

export const createMarketingAudienceRepository = (db: Db): MarketingAudienceRepository => {
  const candidates = async (tenantId: string, input: { definitionId: string; productIds: string[]; afterMemberId: string | null; maxMemberId?: string; limit?: number }) => {
    const [definition] = await db.select({ id: consentDefinitions.id }).from(consentDefinitions).where(and(eq(consentDefinitions.tenantId, tenantId), eq(consentDefinitions.id, input.definitionId))).limit(1);
    if (definition === undefined) return [];
    const filters = [eq(members.tenantId, tenantId), isNull(members.deletedAt)];
    if (input.afterMemberId !== null) filters.push(gt(members.id, input.afterMemberId));
    if (input.maxMemberId !== undefined) filters.push(lte(members.id, input.maxMemberId));
    if (input.productIds.length > 0) filters.push(inArray(members.id, db.select({ memberId: productGrants.memberId }).from(productGrants).where(and(
      eq(productGrants.tenantId, tenantId), eq(productGrants.mode, 'live'), inArray(productGrants.productId, input.productIds),
      or(isNull(productGrants.expiresAt), gt(productGrants.expiresAt, new Date().toISOString())),
    ))));
    filters.push(sql`exists (select 1 from ${marketingConsents} mc where mc.tenant_id = ${tenantId} and mc.email = lower(trim(${members.email})) and mc.definition_id = ${input.definitionId})`);
    const candidates = await db.select({ id: members.id, email: members.email, displayName: members.displayName }).from(members).where(and(...filters)).orderBy(asc(members.id)).limit(input.limit === undefined ? 100000 : Math.max(input.limit * 4, input.limit));
    const output = [];
    for (const member of candidates) {
      const grants = await db.select({ productId: productGrants.productId }).from(productGrants).where(and(eq(productGrants.tenantId, tenantId), eq(productGrants.mode, 'live'), eq(productGrants.memberId, member.id)));
      output.push({ memberId: member.id, email: normalizeEmail(member.email), displayName: member.displayName, productIds: grants.map((grant) => grant.productId) });
      if (input.limit !== undefined && output.length >= input.limit) break;
    }
    return output;
  };
  return {
    snapshot: async (tenantId, input) => {
      const rows = await candidates(tenantId, { ...input, afterMemberId: null });
      return { maxMemberId: rows.at(-1)?.memberId ?? null, count: rows.length };
    },
    fetchEligibleBatch: (tenantId, input) => candidates(tenantId, input),
  };
};
