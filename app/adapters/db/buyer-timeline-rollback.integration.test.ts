import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { and, eq, sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { memberTombstone } from '#core/domain/index.js';

import { scrubErasedBuyerConversations } from './buyer-conversation-erasure.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { createBuyerTimelineRepository } from './buyer-timeline.js';
import { emailOutbox, marketingContacts, members, orders } from './buyer-timeline-rollback-049.schema.js';
import { buyerConversationEntries, buyerConversations, marketingDirectoryEvents, products, tenants } from './schema.js';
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
    await db.insert(buyerConversations).values([
      { id: 'guest', tenantId, scope: 'contact', ownerContactId: 'contact', ownerEpoch: 1, replyToken: 'guest-reply', createdAt, lastEntryAt: createdAt },
      { id: 'prior', tenantId, scope: 'contact', ownerContactId: 'contact', ownerEpoch: 0, replyToken: 'prior-reply', createdAt, lastEntryAt: createdAt },
    ]);
    await db.insert(buyerConversationEntries).values([
      { id: 'guest-note', tenantId, conversationId: 'guest', kind: 'note', direction: 'internal', createdAt, bodyText: 'Guest note', authorUserId: 'staff', authorEmail: 'private-author@example.test' },
      { id: 'prior-note', tenantId, conversationId: 'prior', kind: 'note', direction: 'internal', createdAt, bodyText: 'Prior note' },
    ]);
    await db.insert(marketingDirectoryEvents).values({ id: 'created', tenantId, subjectKind: 'contact', subjectId: 'contact', sequence: 1,
      type: 'contact_created', actor: 'test', payload: {}, occurredAt: createdAt, createdAt });
    const tombstone = memberTombstone('buyer');
    await db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      await tx.select().from(members).where(and(eq(members.tenantId, tenantId), eq(members.id, 'buyer'))).for('update');
      await tx.update(marketingContacts).set({ source: 'erasure', email: tombstone.email, memberId: null, updatedAt: deletedAt, archivedAt: deletedAt })
        .where(and(eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.id, 'contact')));
      await tx.insert(marketingDirectoryEvents).values({ id: 'erased', tenantId, subjectKind: 'contact', subjectId: 'contact', sequence: 2,
        type: 'contact_erased', actor: 'member_erasure', payload: {}, occurredAt: deletedAt, createdAt: deletedAt });
      await tx.insert(marketingDirectoryEvents).values({ id: 'erased-again', tenantId, subjectKind: 'contact', subjectId: 'contact', sequence: 3,
        type: 'contact_erased', actor: 'member_erasure', payload: {}, occurredAt: deletedAt, createdAt: deletedAt });
      await tx.update(members).set({ email: tombstone.email, userId: tombstone.userId, deletedAt })
        .where(and(eq(members.tenantId, tenantId), eq(members.id, 'buyer')));
    });
    const stored = async (id: string) => (await db.select().from(buyerConversationEntries).where(eq(buyerConversationEntries.id, id)))[0];
    expect(await stored('note')).toMatchObject({ bodyText: 'Private note' });
    const repo = createBuyerTimelineRepository(db);
    expect(await repo.forContact(tenantId, 'contact', { limit: 50 })).toMatchObject({ ok: true, value: { entries: [] } });
    expect(await repo.forOrder(tenantId, 'order', { limit: 50 })).toMatchObject({ ok: true, value: { entries: [
      { id: 'note', author: null, bodyText: null }, { id: 'mail', subject: 'order-shipped' },
    ] } });
    const scrub = (apply: boolean) => scrubErasedBuyerConversations(db, tenantId, { apply, now: deletedAt });
    expect(await scrub(false)).toEqual({ conversations: 3, entries: 3, attachments: 0 });
    expect(await stored('note')).toMatchObject({ bodyText: 'Private note', authorUserId: 'staff', authorEmail: 'private-author@example.test' });
    const readOnly = new URL(fixture.url);
    readOnly.searchParams.set('options', '-c default_transaction_read_only=on');
    const result = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'scripts/scrub-erased-buyer-conversations.ts', '--tenant', tenantId, '--apply'], {
      env: { ...process.env, DATABASE_URL: readOnly.toString() },
    }).catch((failure: { code: number; stderr: string; stdout: string }) => ({
      code: failure.code, stdout: failure.stdout, fixedError: failure.stderr === 'Buyer conversation scrub failed.\n',
    }));
    expect(result).toEqual({ code: 1, stdout: '', fixedError: true });
    expect(await scrub(true)).toEqual({ conversations: 3, entries: 3, attachments: 0 });
    for (const id of ['note', 'guest-note', 'prior-note']) expect(await stored(id)).toMatchObject({ bodyText: null, authorUserId: null, authorEmail: null });
    expect(await db.select({ id: buyerConversations.id }).from(buyerConversations).where(eq(buyerConversations.redactionReason, 'erasure')).orderBy(buyerConversations.id))
      .toEqual([{ id: 'conversation' }, { id: 'guest' }, { id: 'prior' }]);
    expect(await scrub(true)).toEqual({ conversations: 0, entries: 0, attachments: 0 });
  } finally {
    await fixture.close();
  }
}, 30_000);

it('scrubs multiple batches without attachments or exceeding the database parameter limit', async () => {
  const url = process.env['DATABASE_URL'];
  if (url === undefined) throw new Error('A base database is required');
  const fixture = await createTestDatabase('together_buyer_scrub_batch', url);
  const { db } = fixture;
  const conversations = 501;
  const entries = 65_536;
  try {
    await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Workspace', createdAt });
    await db.insert(marketingContacts).values({ id: 'contact', tenantId, email, emailHmac: 'erased-hmac', source: 'erasure', createdAt, updatedAt: deletedAt });
    await db.execute(sql`
      insert into buyer_conversations (id, tenant_id, scope, owner_contact_id, owner_epoch, reply_token, created_at, last_entry_at)
      select 'guest-' || n, ${tenantId}, 'contact', 'contact', n, 'reply-' || n, ${createdAt}, ${createdAt}
      from generate_series(1, ${conversations}::int) as series(n)
    `);
    await db.execute(sql`
      insert into buyer_conversation_entries (id, tenant_id, conversation_id, kind, direction, created_at, body_text, author_email)
      select 'note-' || n, ${tenantId}, 'guest-' || ((n - 1) % ${conversations}::int + 1), 'note', 'internal', ${createdAt}, 'Private note', 'staff@example.test'
      from generate_series(1, ${entries}::int) as series(n)
    `);
    const scrub = (apply: boolean) => scrubErasedBuyerConversations(db, tenantId, { apply, now: deletedAt });
    expect(await scrub(false)).toEqual({ conversations, entries, attachments: 0 });
    expect(await scrub(true).catch(() => 'apply failed')).toEqual({ conversations, entries, attachments: 0 });
    expect(await scrub(false)).toEqual({ conversations: 0, entries: 0, attachments: 0 });
    const [remaining] = await db.select({ count: sql<number>`count(${buyerConversationEntries.bodyText})::int` })
      .from(buyerConversationEntries).where(eq(buyerConversationEntries.tenantId, tenantId));
    expect(remaining?.count).toBe(0);
  } finally {
    await fixture.close();
  }
}, 30_000);
