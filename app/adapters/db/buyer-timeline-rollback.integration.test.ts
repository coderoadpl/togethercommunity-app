import { and, eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { memberTombstone } from '#core/domain/index.js';

import { scrubErasedBuyerConversations } from './buyer-conversation-erasure.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { createBuyerTimelineRepository } from './buyer-timeline.js';
import { emailOutbox, marketingContacts, members, orders } from './buyer-timeline-rollback-049.schema.js';
import { buyerConversationEntries, buyerConversations, products, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const tenantId = 'rollback';
const createdAt = '2026-11-25T10:00:00.000Z';
const deletedAt = '2026-11-26T10:00:00.000Z';
const email = 'buyer@example.test';

it('reads, writes and erases using the 0.49.0 (883a763a1) tables after both additive migrations', async () => {
  const url = process.env['DATABASE_URL'];
  if (url === undefined) throw new Error('A base database is required');
  const fixture = await createTestDatabase('together_buyer_timeline_rollback', url);
  const { db } = fixture;
  try {
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Workspace', createdAt });
    await db.insert(products).values({ id: 'product', tenantId, slug: 'product', title: 'Product', type: 'physical', description: '', priceCents: 100, currency: 'PLN', published: true, createdAt });
    const [member] = await db.insert(members).values({ id: 'buyer', tenantId, userId: 'buyer', email, createdAt }).returning();
    const [contact] = await db.insert(marketingContacts).values({ id: 'contact', tenantId, memberId: 'buyer', email, emailHmac: 'legacy-hmac', createdAt, updatedAt: createdAt }).returning();
    const [order] = await db.insert(orders).values({ id: 'order', tenantId, memberId: 'buyer', productId: 'product', createdAt, kind: 'one_time', status: 'paid', amountCents: 100, currency: 'PLN', provider: 'simulated' }).returning();
    const [mail] = await db.insert(emailOutbox).values({ id: 'mail', tenantId, to: email, kind: 'order-shipped', payload: { kind: 'order-shipped', shipment: { orderNumber: 'order' } }, createdAt, nextAttemptAt: createdAt }).returning();
    await db.insert(buyerConversations).values({ id: 'conversation', tenantId, scope: 'order', orderId: 'order', ownerMemberId: 'buyer', ownerEpoch: 0, replyToken: 'reply', createdAt, lastEntryAt: createdAt });
    await db.insert(buyerConversationEntries).values({ id: 'note', tenantId, conversationId: 'conversation', kind: 'note', direction: 'internal', createdAt, bodyText: 'Private note', authorUserId: 'staff', authorEmail: 'private-author@example.test' });
    expect(await db.select().from(members).where(eq(members.tenantId, tenantId))).toEqual([member]);
    expect(await db.select().from(marketingContacts).where(eq(marketingContacts.tenantId, tenantId))).toEqual([contact]);
    expect(await db.select().from(orders).where(eq(orders.tenantId, tenantId))).toEqual([order]);
    expect(await db.select().from(emailOutbox).where(eq(emailOutbox.tenantId, tenantId))).toEqual([mail]);
    const tombstone = memberTombstone('buyer');
    await db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      await tx.select().from(members).where(and(eq(members.tenantId, tenantId), eq(members.id, 'buyer'))).for('update');
      await tx.update(marketingContacts).set({ source: 'erasure', email: tombstone.email, memberId: null, updatedAt: deletedAt, archivedAt: deletedAt })
        .where(and(eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.id, 'contact')));
      await tx.update(members).set({ email: tombstone.email, userId: tombstone.userId, deletedAt })
        .where(and(eq(members.tenantId, tenantId), eq(members.id, 'buyer')));
    });
    expect(await db.select().from(buyerConversationEntries)).toMatchObject([{ bodyText: 'Private note' }]);
    const repo = createBuyerTimelineRepository(db);
    expect(await repo.forContact(tenantId, 'contact', { limit: 50 })).toMatchObject({ ok: true, value: { entries: [] } });
    expect(await repo.forOrder(tenantId, 'order', { limit: 50 })).toMatchObject({ ok: true, value: { entries: [
      { id: 'note', author: null, bodyText: null }, { id: 'mail', subject: 'order-shipped' },
    ] } });
    const scrub = (apply: boolean) => scrubErasedBuyerConversations(db, tenantId, { apply, now: deletedAt });
    expect(await scrub(false)).toEqual({ conversations: 1, entries: 1, attachments: 0 });
    expect(await db.select().from(buyerConversationEntries)).toMatchObject([{ bodyText: 'Private note', authorUserId: 'staff', authorEmail: 'private-author@example.test' }]);
    expect(await scrub(true)).toEqual({ conversations: 1, entries: 1, attachments: 0 });
    expect(await db.select().from(buyerConversationEntries)).toMatchObject([{ bodyText: null, authorUserId: null, authorEmail: null }]);
    expect(await db.select().from(buyerConversations)).toMatchObject([{ redactionReason: 'erasure' }]);
    expect(await scrub(true)).toEqual({ conversations: 0, entries: 0, attachments: 0 });
  } finally {
    await fixture.close();
  }
}, 30_000);
