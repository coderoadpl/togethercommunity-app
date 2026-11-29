import { and, count, eq, exists, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';

import type { Db } from './client.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { buyerConversationAttachments, buyerConversationEntries, buyerConversations, marketingContacts, members, tenants } from './schema.js';

const c = buyerConversations;
const e = buyerConversationEntries;
const a = buyerConversationAttachments;

const SCRUB_BATCH_SIZE = 500;

const countChanges = async (db: Db, statement: SQL) => {
  const changed = db.$with('changed_buyer_rows', { id: e.id }).as(statement);
  const [result] = await db.with(changed).select({ count: count() }).from(changed);
  return result?.count ?? 0;
};

const scrubBuyerConversations = async (db: Db, tenantId: string, criteria: SQL | undefined, redactedAt: string, returnAttachmentKeys: boolean) => {
  const attachmentKeys: string[] = [];
  const result = { conversations: 0, entries: 0, attachments: 0, attachmentKeys };
  const batch = db.select({ id: c.id }).from(c).where(criteria).orderBy(c.id).limit(SCRUB_BATCH_SIZE);
  for (;;) {
    const conversations = await db.update(c).set({ redactedAt, redactionReason: 'erasure' })
      .where(and(eq(c.tenantId, tenantId), inArray(c.id, batch))).returning({ id: c.id });
    if (conversations.length === 0) return result;
    const entryCriteria = and(eq(e.tenantId, tenantId), inArray(e.conversationId, conversations.map(({ id }) => id)));
    const clearEntries = db.update(e).set({
      authorUserId: null, authorEmail: null, address: null, subject: null, bodyText: null,
      failureReason: null, messageIdHeader: null, providerMessageId: null,
    }).where(entryCriteria).returning({ id: e.id });
    result.conversations += conversations.length;
    const entries = await countChanges(db, clearEntries.getSQL());
    result.entries += entries;
    if (entries > 0) {
      const entryIds = db.select({ id: e.id }).from(e).where(entryCriteria);
      const removeAttachments = db.delete(a).where(and(eq(a.tenantId, tenantId), inArray(a.entryId, entryIds)));
      if (returnAttachmentKeys) {
        const attachments = await removeAttachments.returning({ key: a.storageKey });
        result.attachments += attachments.length;
        for (const { key } of attachments) attachmentKeys.push(key);
      } else {
        result.attachments += await countChanges(db, removeAttachments.returning({ id: a.id }).getSQL());
      }
    }
    if (conversations.length < SCRUB_BATCH_SIZE) return result;
  }
};

export const eraseBuyerConversations = async (db: Db, tenantId: string, input: { memberId: string; contactIds: string[]; erasedAt: string }): Promise<string[]> => {
  const criteria = and(eq(c.tenantId, tenantId), isNull(c.redactedAt), or(
    eq(c.ownerMemberId, input.memberId),
    input.contactIds.length === 0 ? undefined : and(sql`${c.ownerContactId} = any(${sql.param(input.contactIds)}::text[])`, isNull(c.ownerMemberId)),
  ));
  return (await scrubBuyerConversations(db, tenantId, criteria, input.erasedAt, true)).attachmentKeys;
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
    exists(erasedMember), and(exists(erasedContact), isNull(c.ownerMemberId)),
  ));
  if (options.apply) {
    const { conversations, entries, attachments } = await scrubBuyerConversations(tx, tenantId, criteria, options.now, false);
    return { conversations, entries, attachments };
  }
  const conversationIds = tx.select({ id: c.id }).from(c).where(criteria);
  const entryIds = tx.select({ id: e.id }).from(e).where(and(eq(e.tenantId, tenantId), inArray(e.conversationId, conversationIds)));
  const [conversations] = await tx.select({ count: count() }).from(c).where(criteria);
  const [entries] = await tx.select({ count: count() }).from(e).where(and(eq(e.tenantId, tenantId), inArray(e.conversationId, conversationIds)));
  const [attachments] = await tx.select({ count: count() }).from(a).where(and(eq(a.tenantId, tenantId), inArray(a.entryId, entryIds)));
  return { conversations: conversations?.count ?? 0, entries: entries?.count ?? 0, attachments: attachments?.count ?? 0 };
});
