import { and, eq, sql } from 'drizzle-orm';

import { err, notFound, ok } from '#core/domain/index.js';
import type { BuyerTimelineRepository } from '#core/server/index.js';

import { buyerContactErased, buyerContactRevision, buyerOrderRevision, currentBuyerContactEpoch } from './buyer-timeline-owner.js';
import { buyerTimelinePage, buyerTimelineStaleError } from './buyer-timeline-page.js';
import type { Db } from './client.js';
import { buyerConversations, marketingContacts, members, orders } from './schema.js';

const readOnly = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

export const createBuyerTimelineRepository = (db: Db): BuyerTimelineRepository => ({
  forOrder: (tenantId, orderId, query) => db.transaction(async (tx) => {
    const [order] = await tx.select({ memberId: orders.memberId, deletedAt: members.deletedAt }).from(orders)
      .innerJoin(members, and(eq(members.tenantId, tenantId), eq(members.id, orders.memberId)))
      .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId))).limit(1);
    if (!order) return err(notFound('Order was not found'));
    const erased = order.deletedAt !== null;
    const ownerRevision = buyerOrderRevision(orderId, order.memberId, erased);
    if (query.cursor && query.cursor.ownerRevision !== ownerRevision) return err(buyerTimelineStaleError(ownerRevision));
    return ok(await buyerTimelinePage(tx, tenantId, query, ownerRevision, {
      erased, conversations: eq(buyerConversations.orderId, orderId),
      mailOwner: { orderId },
    }));
  }, readOnly),
  forContact: (tenantId, contactId, query) => db.transaction(async (tx) => {
    const [contact] = await tx.select({ memberId: marketingContacts.memberId, erased: buyerContactErased(tx, tenantId, contactId), deletedAt: members.deletedAt }).from(marketingContacts)
      .leftJoin(members, and(eq(members.tenantId, tenantId), eq(members.id, marketingContacts.memberId)))
      .where(and(eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.id, contactId))).limit(1);
    if (!contact) return err(notFound('Contact was not found'));
    const epoch = await currentBuyerContactEpoch(tx, tenantId, contactId);
    const contactErased = contact.erased;
    const memberErased = contact.deletedAt !== null;
    const ownerRevision = buyerContactRevision(contactId, contactErased, epoch, contact.memberId, memberErased);
    if (query.cursor && query.cursor.ownerRevision !== ownerRevision) return err(buyerTimelineStaleError(ownerRevision));
    if (contactErased) return ok({ entries: [], ownerRevision, nextCursor: null });
    const { memberId } = contact;
    const older = await tx.select({ id: buyerConversations.id }).from(buyerConversations).where(and(
      eq(buyerConversations.tenantId, tenantId), eq(buyerConversations.ownerContactId, contactId), sql`${buyerConversations.ownerEpoch} < ${epoch}`,
    )).limit(1);
    const page = await buyerTimelinePage(tx, tenantId, query, ownerRevision, {
      erased: memberErased,
      conversations: sql`(${buyerConversations.ownerContactId} = ${contactId} and ${buyerConversations.ownerEpoch} = ${epoch}
        and ${buyerConversations.ownerMemberId} is not distinct from ${memberId}) or
        (${memberId}::text is not null and ${buyerConversations.ownerContactId} is distinct from ${contactId}
        and ${buyerConversations.ownerMemberId} = ${memberId})`,
      mailOwner: memberId === null ? null : { memberId },
    });
    return ok(older.length === 0 ? page : { ...page, hasHiddenContactHistory: true });
  }, readOnly),
});
