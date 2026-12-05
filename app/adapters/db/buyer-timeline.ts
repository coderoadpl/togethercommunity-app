import { and, eq, sql } from 'drizzle-orm';

import { err, notFound, ok } from '#core/domain/index.js';
import type { BuyerTimelineRepository } from '#core/server/index.js';

import { buyerOrderRevision, buyerOwnerReadTransaction, readBuyerContactOwner } from './buyer-timeline-owner.js';
import { buyerTimelinePage, buyerTimelineStaleError } from './buyer-timeline-page.js';
import type { Db } from './client.js';
import { buyerConversations, members, orders } from './schema.js';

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
  }, buyerOwnerReadTransaction),
  forContact: (tenantId, contactId, query) => db.transaction(async (tx) => {
    const owner = await readBuyerContactOwner(tx, tenantId, contactId);
    if (owner === null) return err(notFound('Contact was not found'));
    const { erased, memberErased, epoch, ownerRevision, contact: { memberId } } = owner;
    if (query.cursor && query.cursor.ownerRevision !== ownerRevision) return err(buyerTimelineStaleError(ownerRevision));
    if (erased) return ok({ entries: [], ownerRevision, nextCursor: null });
    const older = await tx.select({ id: buyerConversations.id }).from(buyerConversations).where(and(
      eq(buyerConversations.tenantId, tenantId), eq(buyerConversations.ownerContactId, contactId), sql`${buyerConversations.ownerEpoch} < ${epoch}`,
    )).limit(1);
    const page = await buyerTimelinePage(tx, tenantId, query, ownerRevision, {
      erased: memberErased,
      conversations: sql`(${buyerConversations.ownerContactId} = ${contactId} and ${buyerConversations.ownerEpoch} = ${epoch}
        and ${buyerConversations.ownerMemberId} is not distinct from ${memberId}) or
        (${memberId}::text is not null and ${buyerConversations.ownerContactId} is distinct from ${contactId}
        and ${buyerConversations.ownerMemberId} = ${memberId})`,
      mailOwner: memberId === null ? null : { memberId, contactId },
    });
    return ok(older.length === 0 ? page : { ...page, hasHiddenContactHistory: true });
  }, buyerOwnerReadTransaction),
});
