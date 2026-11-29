import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { bigserial, boolean, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { renderEmailOutboxPayload } from '#core/domain/index.js';

import { markOwnerlessSendsRedacted } from './email-send-erasure.js';
import { campaignSends, campaigns, emailOutbox, marketingConsents, members, schedulerRuns, tenants } from './schema.js';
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
    await markOwnerlessSendsRedacted(db, tenantId, { memberId: 'buyer', email, at });
    const [campaign] = await db.select().from(previousCampaignSends).where(and(
      eq(previousCampaignSends.tenantId, tenantId), eq(previousCampaignSends.id, 'redacted-marketing'),
    )).limit(1);
    const [transactional] = await db.select().from(previousEmailOutbox).where(and(
      eq(previousEmailOutbox.tenantId, tenantId), eq(previousEmailOutbox.id, 'redacted-transactional'),
    )).limit(1);
    expect(campaign?.subject).toBe('marketing-campaign');
    expect(renderEmailOutboxPayload(transactional?.payload)).toMatchObject({ success: true, data: { subject: payload.kind } });
  });

  it('rejects owner identifiers from another workspace', async () => {
    const { db } = database;
    await expect(db.insert(emailOutbox).values({ id: 'foreign-transactional', ...outboxRow, tenantId: 'workspace-b', ownerMemberId: 'buyer', ownerRecordedAt: at }))
      .rejects.toHaveProperty('cause.constraint', 'email_outbox_tenant_owner_member_fk');
    await expect(db.insert(campaignSends).values({ id: 'foreign-marketing', ...campaignRow, memberId: null, tenantId: 'workspace-b', ownerMemberId: 'buyer', ownerRecordedAt: at }))
      .rejects.toHaveProperty('cause.constraint', 'campaign_sends_tenant_owner_member_fk');
  });
});
