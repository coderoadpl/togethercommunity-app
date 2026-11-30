import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { bigserial, boolean, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createEmailHmac } from '#adapters/crypto/email-hmac.js';
import { DELETED_MEMBER_DISPLAY, emailOutboxPayloadSchema, memberTombstone, renderEmailOutboxPayload } from '#core/domain/index.js';

import { createEmailOutboxRepository } from './email-outbox.js';
import { markSendsByAddressOrConsent } from './email-send-erasure.js';
import { createMemberErasureRepository } from './repositories.js';
import { campaignSends, campaigns, consentDefinitions, emailOutbox, marketingConsents, members, schedulerRuns, suppressions, tenants, user } from './schema.js';
import { backfillSendOwnership } from './send-ownership-backfill.js';
import { createTestDatabase } from './test-database-name.js';

const previousEmailOutbox = pgTable(
  'email_outbox',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    to: text('to').notNull(),
    payload: jsonb('payload').notNull(),
    status: text('status', { enum: ['queued', 'sending', 'sent', 'failed'] }).notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, mode: 'string' }).notNull(),
    lastError: text('last_error'),
    lastErrorCode: text('last_error_code'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true, mode: 'string' }),
    sesMessageId: text('ses_message_id'),
    transport: text('transport', { enum: ['tenant-ses', 'smtp', 'resend', 'platform'] }),
    deliveryStatus: text('delivery_status', { enum: ['delivered', 'bounced', 'complained'] }),
    deliveryOccurredAt: timestamp('delivery_occurred_at', { withTimezone: true, mode: 'string' }),
    sourceApp: text('source_app'),
    tenantTransportRequired: boolean('tenant_transport_required').notNull().default(false),
  },
);

const previousCampaignSends = pgTable(
  'campaign_sends',
  {
    id: text('id').primaryKey(),
    runId: text('run_id').references(() => schedulerRuns.id, { onDelete: 'set null' }),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    campaignId: text('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    source: text('source', { enum: ['broadcast', 'api'] }).notNull(),
    memberId: text('member_id'),
    contactId: text('contact_id'),
    audienceSnapshotId: text('audience_snapshot_id'),
    email: text('email').notNull(),
    subject: text('subject').notNull(),
    consentRowId: text('consent_row_id').references(() => marketingConsents.id, { onDelete: 'set null' }),
    unsubscribeTokenId: text('unsubscribe_token_id'),
    status: text('status', { enum: ['pending', 'sending', 'sent', 'failed', 'skipped'] }).notNull(),
    skipReason: text('skip_reason', { enum: ['suppressed', 'unsubscribed', 'not_consented', 'pending_confirmation', 'contact_archived', 'contact_address_changed'] }),
    sesMessageId: text('ses_message_id'),
    deliveryStatus: text('delivery_status', { enum: ['delivered', 'bounced', 'complained'] }),
    deliveryOccurredAt: timestamp('delivery_occurred_at', { withTimezone: true, mode: 'string' }),
    idempotencySource: text('idempotency_source'),
    renderedBodyPurgedAt: timestamp('rendered_body_purged_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true, mode: 'string' }),
  },
);

const previousMemberEvents = pgTable(
  'member_events',
  {
    id: text('id').notNull(),
    sequence: bigserial('sequence', { mode: 'number' }),
    tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
    memberId: text('member_id').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    occurredAt: text('occurred_at').notNull(),
  },
);

const release050TransactionalSubject = (payload: unknown, subjectRedacted: boolean) => {
  if (subjectRedacted) {
    const parsed = emailOutboxPayloadSchema.safeParse(payload);
    return parsed.success ? { subject: parsed.data.kind, sourceKind: parsed.data.kind } : null;
  }
  const rendered = renderEmailOutboxPayload(payload);
  return rendered.success ? { subject: rendered.data.subject, sourceKind: rendered.payload.kind } : null;
};

const release050MarketingSubject = (
  send: typeof previousCampaignSends.$inferSelect,
  campaignName: string | null,
  subjectRedacted: boolean,
  currentEmailForUnattributedSend?: string,
) => ({
  ...(subjectRedacted || currentEmailForUnattributedSend !== undefined
    ? { subject: campaignName || 'marketing-campaign', subjectRedacted: true }
    : { subject: send.subject }),
});

const at = '2026-11-28T00:00:00.000Z';
const tenantId = 'workspace-a';
const email = 'buyer@example.org';
const payload = { kind: 'm2m-transactional', subject: 'Your receipt', text: 'Receipt details' };
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_send_rollback', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  await database.db.insert(tenants).values([
    { id: tenantId, slug: tenantId, name: 'Workspace A', createdAt: at },
    { id: 'workspace-b', slug: 'workspace-b', name: 'Workspace B', createdAt: at },
  ]);
  await database.db.insert(members).values({ id: 'buyer', tenantId, userId: 'buyer-user', email, createdAt: at });
});

afterAll(async () => { await database?.close(); });

const outboxRow = { tenantId, to: email, kind: payload.kind, payload, nextAttemptAt: at, createdAt: at };
const campaignRow = { tenantId, source: 'api', memberId: 'buyer', email, subject: payload.subject, status: 'pending', createdAt: at } as const;

describe('send ownership schema compatibility', () => {
  it('leaves ownership unknown on inserts using the existing column lists', async () => {
    const { db } = database;
    await db.insert(previousEmailOutbox).values({ id: 'unknown-transactional', ...outboxRow });
    await db.insert(previousCampaignSends).values({ id: 'unknown-marketing', ...campaignRow });
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.id, 'unknown-transactional'))).toEqual([
      expect.objectContaining({ ownerMemberId: null, ownerContactId: null, ownerRecordedAt: null, redactedAt: null }),
    ]);
    expect(await db.select().from(campaignSends).where(eq(campaignSends.id, 'unknown-marketing'))).toEqual([
      expect.objectContaining({ ownerMemberId: null, ownerContactId: null, ownerRecordedAt: null, redactedAt: null }),
    ]);
  });

  it('keeps the dispatch, journal, member event and diagnostic SQL projections compatible', async () => {
    const { db } = database;
    await db.insert(emailOutbox).values({ id: 'owned-transactional', ...outboxRow, ownerMemberId: 'buyer', ownerRecordedAt: at });
    await db.insert(campaignSends).values({ id: 'owned-marketing', ...campaignRow, ownerMemberId: 'buyer', ownerRecordedAt: at });
    const claimed = await db.transaction(async (tx) => {
      const rows = await tx.select({ id: previousEmailOutbox.id, payload: previousEmailOutbox.payload })
        .from(previousEmailOutbox).where(and(eq(previousEmailOutbox.id, 'owned-transactional'), eq(previousEmailOutbox.status, 'queued')))
        .orderBy(previousEmailOutbox.nextAttemptAt, previousEmailOutbox.createdAt).limit(1).for('update', { skipLocked: true });
      await tx.update(previousEmailOutbox).set({ status: 'sending' }).where(eq(previousEmailOutbox.id, 'owned-transactional'));
      return rows;
    });
    expect(claimed).toEqual([{ id: 'owned-transactional', payload }]);
    const sent = await db.update(previousEmailOutbox).set({ status: 'sent', sentAt: at, sesMessageId: 'ses-t', transport: 'tenant-ses', lastError: null })
      .where(eq(previousEmailOutbox.id, 'owned-transactional')).returning({
        tenantId: previousEmailOutbox.tenantId, recipient: previousEmailOutbox.to, source: previousEmailOutbox.kind, payload: previousEmailOutbox.payload,
      });
    expect(sent).toEqual([{ tenantId, recipient: email, source: payload.kind, payload }]);
    expect(await db.select().from(previousEmailOutbox).where(and(eq(previousEmailOutbox.tenantId, tenantId), eq(previousEmailOutbox.sesMessageId, 'ses-t'))).limit(1))
      .toEqual([expect.objectContaining({ id: 'owned-transactional', payload, status: 'sent' })]);
    expect(await db.select().from(previousEmailOutbox).where(eq(previousEmailOutbox.tenantId, tenantId))
      .orderBy(desc(previousEmailOutbox.createdAt), desc(previousEmailOutbox.id)).limit(10))
      .toContainEqual(expect.objectContaining({ id: 'owned-transactional' }));

    const campaignFilter = and(eq(previousCampaignSends.tenantId, tenantId), eq(previousCampaignSends.id, 'owned-marketing'));
    expect(await db.select().from(previousCampaignSends).where(campaignFilter).limit(1))
      .toEqual([expect.objectContaining({ subject: payload.subject, status: 'pending' })]);
    await db.update(previousCampaignSends).set({ status: 'sent', sentAt: at, sesMessageId: 'ses-m' }).where(campaignFilter);
    const campaignJournal = await db.select().from(previousCampaignSends)
      .where(eq(previousCampaignSends.tenantId, tenantId)).orderBy(asc(previousCampaignSends.createdAt), asc(previousCampaignSends.id));
    expect(campaignJournal).toContainEqual(expect.objectContaining({ id: 'owned-marketing', sesMessageId: 'ses-m', status: 'sent' }));
    const diagnostic = await db.execute(sql`select id, email, status, skip_reason, consent_row_id, ses_message_id, delivery_status from campaign_sends where id = any(array[${'owned-marketing'}]::text[])`);
    expect(diagnostic).toMatchObject({ rows: [{ id: 'owned-marketing', ses_message_id: 'ses-m', status: 'sent' }] });
    const eventPayload = { sendId: 'owned-transactional', mailKind: 'transactional', subject: payload.subject, source: payload.kind, transport: 'tenant-ses' };
    await db.insert(previousMemberEvents).values({ id: 'event', tenantId, memberId: 'buyer', type: 'email-sent', payload: eventPayload, occurredAt: at });
    expect(await db.select().from(previousMemberEvents).where(and(eq(previousMemberEvents.tenantId, tenantId), eq(previousMemberEvents.memberId, 'buyer')))
      .orderBy(desc(previousMemberEvents.occurredAt), desc(previousMemberEvents.sequence)))
      .toEqual([expect.objectContaining({ type: 'email-sent', payload: eventPayload })]);
    expect(await db.select({ ownerMemberId: emailOutbox.ownerMemberId }).from(emailOutbox).where(eq(emailOutbox.id, 'owned-transactional')))
      .toEqual([{ ownerMemberId: 'buyer' }]);
    expect(await db.select({ ownerMemberId: campaignSends.ownerMemberId }).from(campaignSends).where(eq(campaignSends.id, 'owned-marketing')))
      .toEqual([{ ownerMemberId: 'buyer' }]);
  });

  it('shows only a neutral subject in marker-unaware send projections', async () => {
    const { db } = database;
    await db.insert(campaignSends).values({ ...campaignRow, id: 'redacted-marketing', memberId: null, ownerRecordedAt: at });
    await db.insert(emailOutbox).values({ ...outboxRow, id: 'redacted-transactional', status: 'sent', ownerRecordedAt: at });
    await markSendsByAddressOrConsent(db, tenantId, { memberId: 'buyer', email, at });
    const [campaign] = await db.select().from(previousCampaignSends).where(and(
      eq(previousCampaignSends.tenantId, tenantId), eq(previousCampaignSends.id, 'redacted-marketing'),
    )).limit(1);
    const [transactional] = await db.select().from(previousEmailOutbox).where(and(
      eq(previousEmailOutbox.tenantId, tenantId), eq(previousEmailOutbox.id, 'redacted-transactional'),
    )).limit(1);
    expect(campaign?.subject).toBe('marketing-campaign');
    expect(renderEmailOutboxPayload(transactional?.payload)).toMatchObject({ success: true, data: { subject: payload.kind } });
  });

  it('backfills neutral stored subjects for newly marked and already marked sends', async () => {
    const { db } = database;
    const tenantId = 'backfill-workspace';
    const hmac = createEmailHmac(Buffer.alloc(32, 4).toString('base64'));
    const erasedAddress = 'former@example.test';
    const later = '2026-11-29T00:00:00.000Z';
    const documentRef = { mode: 'url', url: 'https://example.test/consent' } as const;
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Backfill workspace', createdAt: at });
    await db.insert(members).values({ id: 'erased', tenantId, userId: 'erased-user', email: 'deleted-erased@anonymized.invalid', createdAt: at, deletedAt: at });
    await db.insert(consentDefinitions).values({ id: 'backfill-definition', tenantId, key: 'updates', kind: 'optional_marketing',
      channel: 'email', documentRef, createdAt: at, updatedAt: at });
    await db.insert(marketingConsents).values({ id: 'backfill-consent', tenantId, memberId: 'erased', email, definitionId: 'backfill-definition',
      definitionVersion: 1, wordingSnapshot: 'Product updates', documentRefSnapshot: documentRef, status: 'granted',
      source: 'api', evidence: { collectedAt: at }, occurredAt: at });
    await db.insert(suppressions).values({ id: 'backfill-suppression', tenantId, emailHmac: hmac.compute(tenantId, erasedAddress), reason: 'erasure', createdAt: at });
    const marketing = { ...campaignRow, tenantId, memberId: null, status: 'sent', sentAt: at } as const;
    await db.insert(campaignSends).values([
      { ...marketing, id: 'backfill-consent-send', consentRowId: 'backfill-consent' },
      { ...marketing, id: 'backfill-marked-campaign', ownerRecordedAt: at, ownerMemberId: 'erased', redactedAt: at },
      { ...marketing, id: 'backfill-unmarked-campaign' },
    ]);
    const transactional = { ...outboxRow, tenantId, status: 'sent' } as const;
    await db.insert(emailOutbox).values([
      { ...transactional, id: 'backfill-address-send', to: erasedAddress },
      { ...transactional, id: 'backfill-marked-outbox', ownerRecordedAt: at, ownerMemberId: 'erased', redactedAt: at },
      { ...transactional, id: 'backfill-sending-outbox', status: 'sending', ownerRecordedAt: at, ownerMemberId: 'erased', redactedAt: at },
      { ...transactional, id: 'backfill-unmarked-outbox' },
    ]);
    const options = { apply: true, batchSize: 2, at: later };
    await backfillSendOwnership(db, tenantId, hmac, options);
    const campaigns = await db.select().from(previousCampaignSends).where(eq(previousCampaignSends.tenantId, tenantId));
    expect.soft(Object.fromEntries(campaigns.map((send) => [send.id, release050MarketingSubject(send, null, false).subject]))).toEqual({
      'backfill-consent-send': 'marketing-campaign', 'backfill-marked-campaign': 'marketing-campaign', 'backfill-unmarked-campaign': payload.subject,
    });
    const outbox = await db.select().from(previousEmailOutbox).where(eq(previousEmailOutbox.tenantId, tenantId));
    expect.soft(Object.fromEntries(outbox.map((send) => [send.id, release050TransactionalSubject(send.payload, false)?.subject]))).toEqual({
      'backfill-address-send': payload.kind, 'backfill-marked-outbox': payload.kind,
      'backfill-sending-outbox': payload.subject, 'backfill-unmarked-outbox': payload.subject,
    });
    const marker = await db.query.campaignSends.findFirst({ columns: { redactedAt: true }, where: eq(campaignSends.id, 'backfill-marked-campaign') });
    expect(new Date(marker?.redactedAt ?? '').toISOString()).toBe(at);
    expect(await backfillSendOwnership(db, tenantId, hmac, options)).toEqual({ transactional: { linked: 0, redacted: 0 }, marketing: { linked: 0, redacted: 0 } });
  });

  it('repairs the original subject when the previous release completes a marked queued send', async () => {
    const { db } = database;
    const id = 'queued-during-rollback';
    const to = 'rollback-recipient@example.test';
    const hmac = createEmailHmac(Buffer.alloc(32, 4).toString('base64'));
    await db.insert(emailOutbox).values({ ...outboxRow, id, to, ownerRecordedAt: at });
    await markSendsByAddressOrConsent(db, tenantId, { memberId: 'buyer', email: to, at });
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, id) })).toMatchObject({
      status: 'queued', payload, redactedAt: expect.any(String),
    });
    const completion = { status: 'sent', sentAt: at, sesMessageId: 'rollback-accepted', transport: 'tenant-ses', lastError: null } as const;
    const [sent] = await db.update(previousEmailOutbox).set(completion).where(eq(previousEmailOutbox.id, id))
      .returning({ tenantId: previousEmailOutbox.tenantId, recipient: previousEmailOutbox.to, source: previousEmailOutbox.kind, payload: previousEmailOutbox.payload });
    expect(sent).toEqual({ tenantId, recipient: to, source: payload.kind, payload });
    expect(await backfillSendOwnership(db, tenantId, hmac, { apply: true, batchSize: 2, at })).toMatchObject({
      transactional: { redacted: 1 },
    });
    expect(await db.query.emailOutbox.findFirst({ where: eq(emailOutbox.id, id) })).toMatchObject({
      status: 'sent', payload: { ...payload, subject: payload.kind }, redactedAt: expect.any(String),
    });
  });

  it('replaces the stored subject at completion when erasure marked a send in progress', async () => {
    const { db } = database;
    const memberId = 'inflight-owner';
    const to = 'inflight@example.test';
    const outbox = createEmailOutboxRepository(db);
    const hmac = createEmailHmac(Buffer.alloc(32, 4).toString('base64'));
    await db.insert(user).values({ id: memberId, email: 'inflight-auth@example.test', name: 'Member' });
    await db.insert(members).values({ id: memberId, tenantId, userId: memberId, email: to, createdAt: at });
    const sending = { ...outboxRow, to, status: 'sending', ownerRecordedAt: at } as const;
    const rows = [
      { ...sending, id: 'inflight-owned', ownerMemberId: memberId },
      { ...sending, id: 'inflight-ownerless' },
      { ...sending, id: 'inflight-unmarked', to: 'unmarked@example.test' },
    ];
    await db.insert(emailOutbox).values(rows);
    const tombstone = memberTombstone(memberId);
    expect(await createMemberErasureRepository(db, hmac).pseudonymize(tenantId, {
      memberId, deletedAt: at, tombstoneEmail: tombstone.email, severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    })).not.toBeNull();
    for (const { id } of rows) {
      const [current] = await db.select().from(emailOutbox).where(eq(emailOutbox.id, id));
      expect(current).toMatchObject({ status: 'sending', payload, redactedAt: id === 'inflight-unmarked' ? null : expect.any(String) });
      expect(await outbox.markSent({ id, sentAt: at, sesMessageId: `ses-${id}`, transport: 'platform', runId: 'run' })).toEqual({ ok: true, value: undefined });
      const [previous] = await db.select().from(previousEmailOutbox).where(and(eq(previousEmailOutbox.tenantId, tenantId), eq(previousEmailOutbox.id, id)));
      expect(previous?.status).toBe('sent');
      expect.soft(release050TransactionalSubject(previous?.payload, false)?.subject).toBe(id === 'inflight-unmarked' ? payload.subject : payload.kind);
    }
  });

  it('rejects owner identifiers from another workspace', async () => {
    const { db } = database;
    await expect(db.insert(emailOutbox).values({ id: 'foreign-transactional', ...outboxRow, tenantId: 'workspace-b', ownerMemberId: 'buyer', ownerRecordedAt: at }))
      .rejects.toHaveProperty('cause.constraint', 'email_outbox_tenant_owner_member_fk');
    await expect(db.insert(campaignSends).values({ id: 'foreign-marketing', ...campaignRow, memberId: null, tenantId: 'workspace-b', ownerMemberId: 'buyer', ownerRecordedAt: at }))
      .rejects.toHaveProperty('cause.constraint', 'campaign_sends_tenant_owner_member_fk');
  });
});
