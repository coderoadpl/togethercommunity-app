import { and, eq, inArray, isNull, or, type SQL } from 'drizzle-orm';

import type { Db } from './client.js';
import { buyerConversationAttachments, buyerConversationEntries, buyerConversations } from './schema.js';

const scrubBuyerConversations = async (db: Db, tenantId: string, where: SQL | undefined, redactedAt: string, redactionReason: 'erasure' | 'retention'): Promise<string[]> => {
  const conversations = await db.update(buyerConversations).set({ redactedAt, redactionReason }).where(and(
    eq(buyerConversations.tenantId, tenantId), isNull(buyerConversations.redactedAt), where,
  )).returning({ id: buyerConversations.id });
  if (conversations.length === 0) return [];
  const conversationIds = conversations.map(({ id }) => id);
  const entries = await db.update(buyerConversationEntries).set({
    authorUserId: null, authorEmail: null, address: null, subject: null, bodyText: null,
    failureReason: null, messageIdHeader: null, providerMessageId: null,
  }).where(and(eq(buyerConversationEntries.tenantId, tenantId), inArray(buyerConversationEntries.conversationId, conversationIds)))
    .returning({ id: buyerConversationEntries.id });
  if (entries.length === 0) return [];
  const attachments = await db.delete(buyerConversationAttachments).where(and(
    eq(buyerConversationAttachments.tenantId, tenantId), inArray(buyerConversationAttachments.entryId, entries.map(({ id }) => id)),
  )).returning({ key: buyerConversationAttachments.storageKey });
  return attachments.map(({ key }) => key);
};

export const eraseBuyerConversations = (db: Db, tenantId: string, input: { memberId: string; contactIds: string[]; erasedAt: string }): Promise<string[]> =>
  scrubBuyerConversations(db, tenantId, or(
    eq(buyerConversations.ownerMemberId, input.memberId),
    input.contactIds.length === 0 ? undefined : inArray(buyerConversations.ownerContactId, input.contactIds),
  ), input.erasedAt, 'erasure');
