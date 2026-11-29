import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { bigint, bigserial, boolean, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

import { marketingDirectoryEventSchema, type MarketingDirectoryEvent } from '#core/domain/index.js';
import type { EmailHmac } from '#core/server/index.js';

import type { Db } from './client.js';

const marketingContacts = pgTable('marketing_contacts', {
  id: text('id').primaryKey(), tenantId: text('tenant_id').notNull(),
  email: text('email').notNull(), emailHmac: text('email_hmac').notNull(),
  displayName: text('display_name'), firstName: text('first_name'), lastName: text('last_name'),
  source: text('source').notNull().default('import'), tags: jsonb('tags').notNull().default([]),
  memberId: text('member_id'), createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(), archivedAt: text('archived_at'),
});

const marketingContactImports = pgTable('marketing_contact_imports', {
  id: text('id').primaryKey(), tenantId: text('tenant_id').notNull(),
  rawCsv: text('raw_csv'),
  kind: text('kind', { enum: ['contacts', 'suppressions'] }).notNull(), fileName: text('file_name').notNull(), fileSha256: text('file_sha256'),
  datasetVersion: text('dataset_version').notNull(), mapping: jsonb('mapping').notNull(), delimiter: text('delimiter', { enum: [',', ';'] }),
  defaults: jsonb('defaults').notNull(), contentHash: text('content_hash').notNull(), requestHash: text('request_hash').notNull(), idempotencyKey: text('idempotency_key').notNull(),
  rowCount: integer('row_count').notNull(), consentDefinitionId: text('consent_definition_id'), definitionVersion: integer('definition_version'), definitionHash: text('definition_hash'), validationHash: text('validation_hash'),
  attestationVersion: text('attestation_version'), attestationText: text('attestation_text'), attestationLocale: text('attestation_locale'), attestationNote: text('attestation_note'),
  attestedBy: jsonb('attested_by'), attestedAt: text('attested_at'), invalidRows: text('invalid_rows', { enum: ['reject_batch', 'skip_invalid'] }).notNull(),
  status: text('status', { enum: ['draft', 'preview_queued', 'previewing', 'ready', 'queued', 'processing', 'completed', 'completed_with_errors', 'failed', 'cancelled'] }).notNull(),
  resultCounts: jsonb('result_counts').notNull(),
  lockedBy: text('locked_by'), lockedUntil: text('locked_until'), attempts: integer('attempts').notNull(), nextAttemptAt: text('next_attempt_at').notNull(), lastError: text('last_error'),
  createdAt: text('created_at').notNull(), startedAt: text('started_at'), finishedAt: text('finished_at'), stagedDataPurgedAt: text('staged_data_purged_at'),
});

const marketingListMemberships = pgTable('marketing_list_memberships', {
  tenantId: text('tenant_id').notNull(), listId: text('list_id').notNull(), contactId: text('contact_id').notNull(),
  createdAt: text('created_at').notNull(), removedAt: text('removed_at'), importId: text('import_id'),
});

const marketingContactImportRows = pgTable('marketing_contact_import_rows', {
  tenantId: text('tenant_id').notNull(), importId: text('import_id').notNull(), rowNumber: integer('row_number').notNull(),
  rowHash: text('row_hash').notNull(), normalizedEmailHmac: text('normalized_email_hmac'), stagedPayload: jsonb('staged_payload'), normalizedPayload: jsonb('normalized_payload'),
  status: text('status', { enum: ['staged', 'checking', 'valid', 'invalid', 'duplicate', 'processed'] }).notNull(), duplicateOf: integer('duplicate_of'),
  contactId: text('contact_id'), consentRowId: text('consent_row_id'), suppressionId: text('suppression_id'), outcome: text('outcome'),
  errors: jsonb('errors').notNull(), warnings: jsonb('warnings').notNull(), counts: jsonb('counts').notNull(), processedAt: text('processed_at'),
});

const marketingDirectoryEvents = pgTable('marketing_directory_events', {
  id: text('id').primaryKey(), tenantId: text('tenant_id').notNull(),
  subjectKind: text('subject_kind').notNull(), subjectId: text('subject_id').notNull(), sequence: integer('sequence').notNull(), type: text('type').notNull(),
  actor: text('actor').notNull(), importId: text('import_id'), payload: jsonb('payload').notNull(), occurredAt: text('occurred_at').notNull(), createdAt: text('created_at').notNull(),
});

const marketingCampaignAudienceContacts = pgTable('marketing_campaign_audience_contacts', {
  tenantId: text('tenant_id').notNull(), snapshotId: text('snapshot_id').notNull(), contactId: text('contact_id').notNull(),
  email: text('email').notNull(), emailHmac: text('email_hmac').notNull(), memberIdSnapshot: text('member_id_snapshot'),
  displayNameSnapshot: text('display_name_snapshot'), firstNameSnapshot: text('first_name_snapshot'), consentRowId: text('consent_row_id'),
  eligibilityAtSnapshot: boolean('eligibility_at_snapshot').notNull(), skipReason: text('skip_reason'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
});

const telemetryAccounting = pgTable('telemetry_accounting', {
  tenantId: text('tenant_id').primaryKey(),
  pendingBytes: integer('pending_bytes').notNull().default(0),
  lastAcknowledgedSequence: bigint('last_acknowledged_sequence', { mode: 'number' }).notNull().default(0),
  lastAcknowledgedAt: timestamp('last_acknowledged_at', { mode: 'string', withTimezone: true }),
  gapCount: integer('gap_count').notNull().default(0),
  gapFrom: timestamp('gap_from', { mode: 'string', withTimezone: true }),
  gapThrough: timestamp('gap_through', { mode: 'string', withTimezone: true }),
});

const telemetryOutbox = pgTable('telemetry_outbox', {
  sequence: bigserial('sequence', { mode: 'number' }).primaryKey(),
  tenantId: text('tenant_id').notNull(),
  eventId: text('event_id').notNull(),
  event: jsonb('event').notNull(),
  chargedBytes: integer('charged_bytes').notNull(),
  createdAt: timestamp('created_at', { mode: 'string', withTimezone: true }).notNull(),
  retryAt: timestamp('retry_at', { mode: 'string', withTimezone: true }).notNull(),
  attempts: integer('attempts').notNull().default(0),
});

const events = marketingDirectoryEvents;

const lockMarketingAddress = async (db: Db, tenantId: string, email: string): Promise<void> => {
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId + ':' + email}, 0))`);
};

const createMarketingDirectoryEventRepository = (db: Db) => ({
  append: async (tenantId: string, input: Omit<MarketingDirectoryEvent, 'sequence'>): Promise<void> => {
    await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId + ':' + input.subjectKind + ':' + input.subjectId}, 1))`);
    const [last] = await db.select({ sequence: sql<number>`coalesce(max(${events.sequence}), 0)` }).from(events).where(and(eq(events.tenantId, tenantId), eq(events.subjectKind, input.subjectKind), eq(events.subjectId, input.subjectId)));
    await db.insert(events).values(marketingDirectoryEventSchema.parse({ ...input, tenantId, sequence: (last?.sequence ?? 0) + 1 }));
  },
});

const eraseTelemetrySubject = async (db: Db, tenantId: string, subject: { contactIds: string[]; memberIds: string[] }): Promise<void> => {
  const subjects = [
    ...(subject.contactIds.length === 0 ? [] : [inArray(sql`${telemetryOutbox.event}->>'contactId'`, subject.contactIds)]),
    ...(subject.memberIds.length === 0 ? [] : [inArray(sql`${telemetryOutbox.event}->>'memberId'`, subject.memberIds)]),
  ];
  if (subjects.length === 0) return;
  const removed = await db.delete(telemetryOutbox)
    .where(and(eq(telemetryOutbox.tenantId, tenantId), or(...subjects)))
    .returning({ bytes: telemetryOutbox.chargedBytes });
  if (removed.length === 0) return;
  await db.update(telemetryAccounting)
    .set({ pendingBytes: sql`greatest(0, ${telemetryAccounting.pendingBytes} - ${removed.reduce((sum, row) => sum + row.bytes, 0)})` })
    .where(eq(telemetryAccounting.tenantId, tenantId));
};

export const eraseMarketingMemberContactIn0490 = async (db: Db, tenantId: string, input: { memberId: string; email: string; tombstoneEmail: string; deletedAt: string }, hmac: EmailHmac): Promise<void> => {
  const addressHmac = hmac.compute(tenantId, input.email);
  const stagedAddress = and(eq(marketingContactImportRows.tenantId, tenantId), or(eq(marketingContactImportRows.normalizedEmailHmac, addressHmac), sql`lower(btrim(${marketingContactImportRows.stagedPayload}->>'email')) = ${input.email}`));
  const batches = await db.selectDistinct({ importId: marketingContactImportRows.importId }).from(marketingContactImportRows).where(stagedAddress);
  for (const batch of batches.sort((a, b) => a.importId.localeCompare(b.importId))) await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId + ':' + batch.importId}, 3))`);
  await lockMarketingAddress(db, tenantId, input.email);
  const contacts = await db.update(marketingContacts).set({ email: input.tombstoneEmail, displayName: null, firstName: null, lastName: null, source: 'erasure', tags: [], memberId: null, archivedAt: input.deletedAt, updatedAt: input.deletedAt })
    .where(and(eq(marketingContacts.tenantId, tenantId), or(eq(marketingContacts.memberId, input.memberId), eq(marketingContacts.emailHmac, addressHmac)))).returning();
  for (const contact of contacts) {
    await db.update(marketingCampaignAudienceContacts).set({ email: input.tombstoneEmail, memberIdSnapshot: null, displayNameSnapshot: null, firstNameSnapshot: null }).where(and(eq(marketingCampaignAudienceContacts.tenantId, tenantId), eq(marketingCampaignAudienceContacts.contactId, contact.id)));
    const removed = await db.update(marketingListMemberships).set({ removedAt: input.deletedAt }).where(and(eq(marketingListMemberships.tenantId, tenantId), eq(marketingListMemberships.contactId, contact.id), isNull(marketingListMemberships.removedAt))).returning();
    for (const membership of removed) await createMarketingDirectoryEventRepository(db).append(tenantId, { id: crypto.randomUUID(), tenantId, subjectKind: 'membership', subjectId: `${membership.listId}:${contact.id}`, type: 'membership_removed', actor: 'member_erasure', importId: null, payload: {}, occurredAt: input.deletedAt, createdAt: input.deletedAt });
    await createMarketingDirectoryEventRepository(db).append(tenantId, { id: crypto.randomUUID(), tenantId, subjectKind: 'contact', subjectId: contact.id, type: 'contact_erased', actor: 'member_erasure', importId: null, payload: {}, occurredAt: input.deletedAt, createdAt: input.deletedAt });
  }
  await eraseTelemetrySubject(db, tenantId, { contactIds: contacts.map((contact) => contact.id), memberIds: [input.memberId] });
  const affected = await db.update(marketingContactImportRows).set({ stagedPayload: null, normalizedPayload: null, normalizedEmailHmac: addressHmac, errors: ['Address erased'], warnings: [] })
    .where(stagedAddress).returning({ importId: marketingContactImportRows.importId });
  const importIds = [...new Set(affected.map((row) => row.importId))];
  if (importIds.length > 0) {
    await db.update(marketingContactImports).set({ rawCsv: null }).where(and(eq(marketingContactImports.tenantId, tenantId), inArray(marketingContactImports.id, importIds)));
    const cancelled = await db.update(marketingContactImports).set({ status: 'cancelled', finishedAt: input.deletedAt, lockedBy: null, lockedUntil: null }).where(and(eq(marketingContactImports.tenantId, tenantId), inArray(marketingContactImports.id, importIds), inArray(marketingContactImports.status, ['draft', 'preview_queued', 'previewing', 'ready', 'queued', 'processing', 'failed']))).returning();
    for (const batch of cancelled) await createMarketingDirectoryEventRepository(db).append(tenantId, { id: crypto.randomUUID(), tenantId, subjectKind: 'import', subjectId: batch.id, type: 'import_cancelled', actor: 'member_erasure', importId: batch.id, payload: {}, occurredAt: input.deletedAt, createdAt: input.deletedAt });
  }
};
