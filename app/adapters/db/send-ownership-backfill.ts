import { and, asc, eq, gt, isNotNull, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { REDACTED_MARKETING_SEND_SUBJECT } from '#core/domain/index.js';
import type { EmailHmac } from '#core/server/index.js';

import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { needsOutboxSubjectRedaction, redactedOutboxPayload } from './email-send-erasure.js';
import { buyerNoticeOrderId, erasedConsentRedaction, findErasedAddressHmacs, isOwnerlessSend } from './email-send-ownership.js';
import { campaignSends, emailOutbox, marketingContacts, members, notifications, orders } from './schema.js';

type SendTable = typeof emailOutbox | typeof campaignSends;
type Cursor = string | undefined;
type BackfillOptions = { apply: boolean; batchSize: number; at: string };
type Changes = { linked: number; redacted: number };

const backfillBatch = (table: SendTable, tenantId: string, cursor: Cursor, needsSubjectRedaction: SQL, unmarked?: SQL) => and(
  eq(table.tenantId, tenantId), cursor === undefined ? undefined : gt(table.id, cursor),
  or(isNull(table.ownerRecordedAt), and(isNotNull(table.redactedAt), needsSubjectRedaction), unmarked),
);

const outboxNeedsSubjectRedaction = needsOutboxSubjectRedaction();
const campaignNeedsSubjectRedaction = ne(campaignSends.subject, REDACTED_MARKETING_SEND_SUBJECT);

const noticePrefix = 'notification:';
const noticeMember = alias(members, 'notice_member');
const contactMember = alias(members, 'contact_member');
const notificationEmailKind = sql<string>`case ${notifications.kind}
  when 'dm-message' then 'direct-message'
  when 'dm-report' then 'thread-reply'
  when 'thread-reply' then 'thread-reply'
  when 'space-post' then 'space-post'
  when 'space-event' then 'space-event'
  when 'lesson-question' then 'lesson-question'
end`;

const transactionalCandidates = (db: Db, tenantId: string, cursor: Cursor, limit: number) => db.select({
  id: emailOutbox.id,
  address: emailOutbox.to,
  memberId: sql<string | null>`coalesce(${orders.memberId}, ${noticeMember.id})`,
  contactId: sql<null>`null`,
  liveOwner: sql<boolean>`(${members.id} is not null and ${members.deletedAt} is null)
    or (${noticeMember.id} is not null and ${noticeMember.deletedAt} is null)`,
  ownerErased: sql<boolean>`${members.deletedAt} is not null or ${noticeMember.deletedAt} is not null`,
  ownerRecordedAt: emailOutbox.ownerRecordedAt,
  consentRedaction: sql<boolean>`false`,
  redactedAt: emailOutbox.redactedAt,
  needsSubjectRedaction: outboxNeedsSubjectRedaction,
}).from(emailOutbox)
  .leftJoin(orders, and(
    eq(orders.tenantId, tenantId), eq(orders.id, buyerNoticeOrderId(db)),
    eq(emailOutbox.kind, sql<string>`${emailOutbox.payload}->>'kind'`),
  ))
  .leftJoin(members, and(eq(members.tenantId, tenantId), eq(members.id, orders.memberId)))
  .leftJoin(notifications, and(
    eq(notifications.tenantId, tenantId), sql`starts_with(${emailOutbox.id}, ${noticePrefix})`,
    eq(notifications.id, sql<string>`substring(${emailOutbox.id}, ${noticePrefix.length + 1}::int)`),
    eq(emailOutbox.kind, notificationEmailKind),
  ))
  .leftJoin(noticeMember, and(
    eq(noticeMember.tenantId, tenantId), eq(noticeMember.userId, notifications.recipientUserId), lte(noticeMember.createdAt, notifications.createdAt),
  ))
  .where(backfillBatch(emailOutbox, tenantId, cursor, outboxNeedsSubjectRedaction)).orderBy(asc(emailOutbox.id)).limit(limit);

const marketingCandidates = (db: Db, tenantId: string, cursor: Cursor, limit: number) => db.select({
  id: campaignSends.id,
  address: campaignSends.email,
  memberId: members.id,
  contactId: marketingContacts.id,
  liveOwner: sql<boolean>`(${members.id} is not null and ${members.deletedAt} is null)
    or (${contactMember.id} is not null and ${contactMember.deletedAt} is null)`,
  ownerErased: sql<boolean>`${members.deletedAt} is not null or ${marketingContacts.source} is not distinct from 'erasure'`,
  ownerRecordedAt: campaignSends.ownerRecordedAt,
  consentRedaction: sql<boolean>`${erasedConsentRedaction(db)}`,
  redactedAt: campaignSends.redactedAt,
  needsSubjectRedaction: sql<boolean>`${campaignNeedsSubjectRedaction}`,
}).from(campaignSends)
  .leftJoin(members, and(eq(members.tenantId, tenantId), eq(members.id, campaignSends.memberId)))
  .leftJoin(marketingContacts, and(eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.id, campaignSends.contactId)))
  .leftJoin(contactMember, and(eq(contactMember.tenantId, tenantId), eq(contactMember.id, marketingContacts.memberId)))
  .where(backfillBatch(campaignSends, tenantId, cursor, campaignNeedsSubjectRedaction, and(
    isOwnerlessSend(campaignSends), isNull(campaignSends.redactedAt), erasedConsentRedaction(db),
  ))).orderBy(asc(campaignSends.id)).limit(limit);

const backfillTable = async (db: Db, table: SendTable, tenantId: string, hmac: EmailHmac, options: BackfillOptions): Promise<Changes> => {
  const counts = { linked: 0, redacted: 0 };
  let cursor: Cursor;
  const candidates = table === emailOutbox ? transactionalCandidates : marketingCandidates;
  for (;;) {
    const next = await db.transaction(async (tx) => {
      if (options.apply) await lockEmailEventErasure(tx, tenantId);
      const rows = await candidates(tx, tenantId, cursor, options.batchSize);
      const hashed = rows.map((row) => ({ ...row, hash: hmac.compute(tenantId, row.address) }));
      const erased = await findErasedAddressHmacs(tx, tenantId, [...new Set(hashed.filter((row) => row.redactedAt === null).map(({ hash }) => hash))]);
      for (const row of hashed) {
        const link = row.ownerRecordedAt === null && (row.memberId !== null || row.contactId !== null);
        const addressErased = !(link && row.liveOwner) && erased.has(row.hash);
        const redact = row.redactedAt === null && (row.ownerErased || row.consentRedaction || addressErased);
        const repair = row.redactedAt !== null && row.needsSubjectRedaction;
        const redactSubject = redact || repair;
        if (link) counts.linked += 1;
        if (redactSubject) counts.redacted += 1;
        if (!options.apply || (!link && !redactSubject)) continue;
        const values = {
          ...(link ? { ownerMemberId: row.memberId, ownerContactId: row.contactId, ownerRecordedAt: options.at } : {}),
          ...(redact ? { redactedAt: options.at } : {}),
        };
        const match = and(eq(table.tenantId, tenantId), eq(table.id, row.id),
          row.ownerRecordedAt === null ? isNull(table.ownerRecordedAt) : repair ? isNotNull(table.redactedAt) : isOwnerlessSend(table));
        if (table === emailOutbox) {
          await tx.update(emailOutbox).set({ ...values, ...(redactSubject ? { payload: redactedOutboxPayload() } : {}) }).where(match);
        } else {
          await tx.update(campaignSends).set({ ...values, ...(redactSubject ? { subject: REDACTED_MARKETING_SEND_SUBJECT } : {}) }).where(match);
        }
      }
      return rows.at(-1)?.id;
    });
    if (next === undefined) return counts;
    cursor = next;
  }
};

export const backfillSendOwnership = async (db: Db, tenantId: string, hmac: EmailHmac, options: BackfillOptions) => ({
  transactional: await backfillTable(db, emailOutbox, tenantId, hmac, options),
  marketing: await backfillTable(db, campaignSends, tenantId, hmac, options),
});
