import { and, asc, count, desc, eq, exists, gt, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { BUYER_CONTACT_EPOCH_EVENTS } from './buyer-timeline-owner.js';
import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { buyerConversationAttachments, buyerConversationEntries, buyerConversations, marketingContacts, marketingDirectoryEvents, members, tenants } from './schema.js';

const c = buyerConversations;
const e = buyerConversationEntries;
const a = buyerConversationAttachments;
const directory = marketingDirectoryEvents;
const erasure = alias(directory, 'contact_erasure_event');

const latestErasedGuestEpoch = (db: Db, tenantId: string) => {
  const lastErasure = db.select({ sequence: erasure.sequence }).from(erasure).where(and(
    eq(erasure.tenantId, tenantId), eq(erasure.subjectKind, 'contact'),
    eq(erasure.subjectId, c.ownerContactId), eq(erasure.type, 'contact_erased'),
  )).orderBy(desc(erasure.sequence)).limit(1);
  const lastErasureSequence = sql<number>`(${lastErasure})`;
  const epochBeforeErasure = db.select({ sequence: sql<number>`coalesce(max(${directory.sequence}), 0)` }).from(directory).where(and(
    eq(directory.tenantId, tenantId), eq(directory.subjectKind, 'contact'), eq(directory.subjectId, c.ownerContactId),
    inArray(directory.type, BUYER_CONTACT_EPOCH_EVENTS), lt(directory.sequence, lastErasureSequence),
  ));
  return and(isNull(c.ownerMemberId), exists(lastErasure), eq(c.ownerEpoch, sql<number>`(${epochBeforeErasure})`));
};

const previouslyErasedGuestEpoch = (db: Db, tenantId: string) => {
  const nextEpoch = db.select({ type: directory.type }).from(directory).where(and(
    eq(directory.tenantId, tenantId), eq(directory.subjectKind, 'contact'), eq(directory.subjectId, c.ownerContactId),
    inArray(directory.type, BUYER_CONTACT_EPOCH_EVENTS), gt(directory.sequence, c.ownerEpoch),
  )).orderBy(asc(directory.sequence)).limit(1);
  return and(isNull(c.ownerMemberId), sql`(${nextEpoch}) = 'contact_erased'`);
};

const scrubBuyerConversations = async (db: Db, tenantId: string, criteria: SQL | undefined, redactedAt: string) => {
  const conversations = await db.update(c).set({ redactedAt, redactionReason: 'erasure' }).where(criteria).returning({ id: c.id });
  const empty = { conversations: conversations.length, entries: 0, attachments: 0, attachmentKeys: [] };
  if (conversations.length === 0) return empty;
  const entries = await db.update(e).set({
    authorUserId: null, authorEmail: null, address: null, subject: null, bodyText: null,
    failureReason: null, messageIdHeader: null, providerMessageId: null,
  }).where(and(eq(e.tenantId, tenantId), inArray(e.conversationId, conversations.map(({ id }) => id))))
    .returning({ id: e.id });
  if (entries.length === 0) return empty;
  const attachments = await db.delete(a).where(and(eq(a.tenantId, tenantId), inArray(a.entryId, entries.map(({ id }) => id))))
    .returning({ key: a.storageKey });
  return { conversations: conversations.length, entries: entries.length, attachments: attachments.length, attachmentKeys: attachments.map(({ key }) => key) };
};

export const eraseBuyerConversations = async (db: Db, tenantId: string, input: { memberId: string; contactIds: string[]; erasedAt: string }): Promise<string[]> => {
  const criteria = and(eq(c.tenantId, tenantId), isNull(c.redactedAt), or(
    eq(c.ownerMemberId, input.memberId),
    input.contactIds.length === 0 ? undefined : and(inArray(c.ownerContactId, input.contactIds), latestErasedGuestEpoch(db, tenantId)),
  ));
  return (await scrubBuyerConversations(db, tenantId, criteria, input.erasedAt)).attachmentKeys;
};

export const scrubErasedBuyerConversations = (db: Db, tenantId: string, options: { apply: boolean; now: string }) => db.transaction(async (tx) => {
  await lockEmailEventErasure(tx, tenantId);
  const [tenant] = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  if (tenant === undefined) return null;
  const erasedMember = tx.select({ id: members.id }).from(members).where(and(
    eq(members.tenantId, tenantId), eq(members.id, c.ownerMemberId), isNotNull(members.deletedAt),
  ));
  const erasedContact = tx.select({ id: marketingContacts.id }).from(marketingContacts).where(and(
    eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.id, c.ownerContactId), eq(marketingContacts.source, 'erasure'),
  ));
  const criteria = and(eq(c.tenantId, tenantId), isNull(c.redactedAt), or(
    exists(erasedMember), and(exists(erasedContact), previouslyErasedGuestEpoch(tx, tenantId)),
  ));
  if (options.apply) {
    const { conversations, entries, attachments } = await scrubBuyerConversations(tx, tenantId, criteria, options.now);
    return { conversations, entries, attachments };
  }
  const conversationIds = tx.select({ id: c.id }).from(c).where(criteria);
  const entryIds = tx.select({ id: e.id }).from(e).where(and(eq(e.tenantId, tenantId), inArray(e.conversationId, conversationIds)));
  const [conversations] = await tx.select({ count: count() }).from(c).where(criteria);
  const [entries] = await tx.select({ count: count() }).from(e).where(and(eq(e.tenantId, tenantId), inArray(e.conversationId, conversationIds)));
  const [attachments] = await tx.select({ count: count() }).from(a).where(and(eq(a.tenantId, tenantId), inArray(a.entryId, entryIds)));
  return { conversations: conversations?.count ?? 0, entries: entries?.count ?? 0, attachments: attachments?.count ?? 0 };
});
