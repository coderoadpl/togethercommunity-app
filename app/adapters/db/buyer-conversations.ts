import { and, eq, isNull, sql } from 'drizzle-orm';

import { appError, buyerTimelineEntrySchema, err, notFound, ok } from '#core/domain/index.js';
import type { BuyerConversationRepository, BuyerConversationTarget } from '#core/server/index.js';

import { createBuyerReplyToken } from '../crypto/buyer-reply-token.js';
import { buyerContactErased, buyerContactRevision, buyerOrderRevision, currentBuyerContactEpoch } from './buyer-timeline-owner.js';
import type { Db } from './client.js';
import { shareEmailEventErasureLock } from './email-event-erasure.js';
import { lockNotAvailable, safePgFailure } from './pg-errors.js';
import { buyerConversationEntries, buyerConversations, marketingContacts, members, orders } from './schema.js';

const ownerBusy = () => err(appError('conflict', 'The buyer timeline is busy; retry the note in a moment'));

const claimWriter = async (tx: Db, tenantId: string): Promise<boolean> => {
  const result: unknown = await tx.execute(sql`select pg_try_advisory_xact_lock(hashtextextended(${tenantId}, 815)) as acquired`);
  if (typeof result !== 'object' || result === null || !('rows' in result) || !Array.isArray(result.rows)) throw new Error('Missing buyer writer lock result');
  const [row]: unknown[] = result.rows;
  if (typeof row !== 'object' || row === null || !('acquired' in row) || typeof row.acquired !== 'boolean') throw new Error('Invalid buyer writer lock result');
  return row.acquired;
};

const memberOwner = async (db: Db, tenantId: string, memberId: string | null) => {
  if (memberId === null) return { erased: false };
  const [member] = await db.select({ deletedAt: members.deletedAt }).from(members)
    .where(and(eq(members.tenantId, tenantId), eq(members.id, memberId))).for('share', { noWait: true });
  if (member === undefined) throw new Error('Missing buyer timeline owner');
  return { erased: member.deletedAt !== null };
};

const lockOwner = async (tx: Db, tenantId: string, target: BuyerConversationTarget) => {
  const { scope, id } = target;
  if (scope === 'order') {
    const [order] = await tx.select({ memberId: orders.memberId }).from(orders)
      .where(and(eq(orders.tenantId, tenantId), eq(orders.id, id))).for('share', { noWait: true });
    if (order === undefined) return null;
    const { erased } = await memberOwner(tx, tenantId, order.memberId);
    return { erased, revision: buyerOrderRevision(id, order.memberId, erased), scope, ownerMemberId: order.memberId, orderId: id, ownerContactId: null, ownerEpoch: 0 };
  }
  const [contact] = await tx.select({ memberId: marketingContacts.memberId, erased: buyerContactErased(tx, tenantId, id) }).from(marketingContacts)
    .where(and(eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.id, id))).for('share', { noWait: true });
  if (contact === undefined) return null;
  const ownerEpoch = await currentBuyerContactEpoch(tx, tenantId, id);
  const { erased: memberErased } = await memberOwner(tx, tenantId, contact.memberId);
  const contactErased = contact.erased;
  return { erased: contactErased || memberErased, revision: buyerContactRevision(id, contactErased, ownerEpoch, contact.memberId, memberErased),
    scope, ownerMemberId: contact.memberId, ownerContactId: id, orderId: null, ownerEpoch };
};

type LockedOwner = NonNullable<Awaited<ReturnType<typeof lockOwner>>>;

const openConversation = async (tx: Db, tenantId: string, owner: LockedOwner, at: string): Promise<string> => {
  const where = and(eq(buyerConversations.tenantId, tenantId), eq(buyerConversations.scope, owner.scope),
    isNull(buyerConversations.redactedAt), owner.scope === 'order' ? eq(buyerConversations.orderId, owner.orderId)
      : and(eq(buyerConversations.ownerContactId, owner.ownerContactId), eq(buyerConversations.ownerEpoch, owner.ownerEpoch)));
  const find = async () => (await tx.select({ id: buyerConversations.id }).from(buyerConversations).where(where).limit(1).for('update', { noWait: true }))[0];
  const existing = await find();
  if (existing !== undefined) return existing.id;
  const { scope, orderId, ownerMemberId, ownerContactId, ownerEpoch } = owner;
  const [inserted] = await tx.insert(buyerConversations).values({ id: crypto.randomUUID(), tenantId, scope, orderId,
    ownerMemberId, ownerContactId, ownerEpoch, replyToken: createBuyerReplyToken(), createdAt: at, lastEntryAt: at,
  }).onConflictDoNothing().returning({ id: buyerConversations.id });
  const opened = inserted ?? await find();
  if (opened === undefined) throw new Error('Could not open a buyer conversation');
  return opened.id;
};

export const createBuyerConversationRepository = (db: Db): BuyerConversationRepository => ({
  addNote: async (tenantId, target, input) => {
    try {
      return await db.transaction(async (tx) => {
        await shareEmailEventErasureLock(tx, tenantId);
        if (!await claimWriter(tx, tenantId)) return ownerBusy();
        const owner = await lockOwner(tx, tenantId, target);
        if (owner === null) return err(notFound(target.scope === 'order' ? 'Order was not found' : 'Contact was not found'));
        if (owner.erased) return err(appError('buyer_owner_erased', 'The buyer’s information has been erased'));
        if (owner.revision !== input.ownerRevision) return err(appError('owner_revision_stale', 'Buyer timeline owner changed; review the latest timeline before retrying', { ownerRevision: owner.revision }));
        const conversationId = await openConversation(tx, tenantId, owner, input.at);
        const id = crypto.randomUUID();
        await tx.insert(buyerConversationEntries).values({ id, tenantId, conversationId, kind: 'note', direction: 'internal',
          authorUserId: input.authorUserId, authorEmail: input.authorEmail, bodyText: input.body, createdAt: input.at });
        await tx.update(buyerConversations).set({ lastEntryAt: sql`greatest(${buyerConversations.lastEntryAt}, ${input.at}::timestamptz)` })
          .where(and(eq(buyerConversations.tenantId, tenantId), eq(buyerConversations.id, conversationId)));
        return ok({ entry: buyerTimelineEntrySchema.parse({ id, channel: 'note', direction: 'internal', author: 'staff',
          authorEmail: input.authorEmail, createdAt: input.at, bodyText: input.body, subject: null, status: null, deliveryStatus: null }), ownerRevision: owner.revision });
      }, { isolationLevel: 'read committed' });
    } catch (error) {
      if (lockNotAvailable(error)) return ownerBusy();
      throw new Error('Buyer conversation write failed (' + safePgFailure(error) + ')');
    }
  },
});
