import { and, eq, sql } from 'drizzle-orm';
import { buyerTimelineQuerySchema, type BuyerTimelinePage, type AppError, type Result } from '#core/domain/index.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createEmailHmac } from '../crypto/email-hmac.js';
import { createBuyerConversationRepository } from './buyer-conversations.js';
import { lockEmailEventErasure, shareEmailEventErasureLock } from './email-event-erasure.js';
import { BUYER_CONTACT_EPOCH_EVENTS } from './buyer-timeline-owner.js';
import { createBuyerTimelineRepository } from './buyer-timeline.js';
import { createMemberErasureRepository } from './repositories.js';
import { buyerConversationAttachments, buyerConversationEntries, buyerConversations, emailOutbox, marketingContacts, marketingDirectoryEvents, members, orders, orderStaffRefunds, products, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const at = '2026-11-25T10:00:00.000Z';
const human = 'buyer@example.test';
const hmac = createEmailHmac(Buffer.alloc(32, 7).toString('base64'));
let database: Awaited<ReturnType<typeof createTestDatabase>>;
const readPage = (result: Result<BuyerTimelinePage, AppError>) => {
  if (result.ok) return result.value;
  if (result.error.code === 'not_found') return null;
  throw new Error(result.error.message);
};
const timeline = () => {
  const repo = createBuyerTimelineRepository(database.db);
  return {
    forOrder: async (tenantId: string, id: string, query: unknown) => readPage(await repo.forOrder(tenantId, id, buyerTimelineQuerySchema.parse(query))),
    forContact: async (tenantId: string, id: string, query: unknown) => readPage(await repo.forContact(tenantId, id, buyerTimelineQuerySchema.parse(query))),
  };
};
const tenant = 'timeline';
const prefix = (suffix: string) => `${tenant}-${suffix}`;

const seedMember = async (tenantId: string, id: string, email: string) => {
  await database.db.insert(members).values({ id, tenantId, userId: `${tenantId}-${id}`, email, createdAt: at });
};
const seedContact = async (tenantId: string, id: string, email: string, memberId: string | null) => {
  await database.db.insert(marketingContacts).values({ id, tenantId, memberId, email, emailHmac: hmac.compute(tenantId, email), createdAt: at, updatedAt: at });
  await database.db.insert(marketingDirectoryEvents).values({ id: `${id}-created`, tenantId, subjectKind: 'contact', subjectId: id, sequence: 1, type: 'contact_created', actor: 'test', payload: {}, occurredAt: at, createdAt: at });
};
const seedTenant = async (tenantId: string) => {
  const db = database.db;
  await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Workspace', createdAt: at });
  await seedMember(tenantId, 'buyer', human);
  await seedMember(tenantId, 'other', 'other@example.test');
  await db.insert(products).values({ id: `${tenantId}-product`, tenantId, type: 'physical', slug: 'product', title: 'Product', description: '', priceCents: 1000, currency: 'PLN', published: true, createdAt: at });
  for (const memberId of ['buyer', 'other']) {
    const id = `${tenantId}-${memberId}-order`;
    await db.insert(orders).values({ id, tenantId, memberId, productId: `${tenantId}-product`, createdAt: at, kind: 'one_time', status: 'paid', amountCents: 1000, currency: 'PLN', provider: 'simulated' });
    await db.insert(emailOutbox).values({ id: `${id}-mail`, tenantId, to: 'former@example.test', kind: 'order-shipped', payload: { kind: 'order-shipped', shipment: { orderNumber: id } }, createdAt: at, nextAttemptAt: at, status: 'sent', deliveryStatus: 'delivered' });
  }
};
const seedConversation = async (id: string, owner: { orderId: string } | { contactId: string; epoch: number; memberId: string | null }) => {
  await database.db.insert(buyerConversations).values({ id, tenantId: tenant, replyToken: `token-${id}`, createdAt: at, lastEntryAt: at,
    ...('orderId' in owner ? { scope: 'order', orderId: owner.orderId, ownerMemberId: 'buyer', ownerEpoch: 0 }
      : { scope: 'contact', ownerContactId: owner.contactId, ownerEpoch: owner.epoch, ownerMemberId: owner.memberId }),
  });
  await database.db.insert(buyerConversationEntries).values({ id: `${id}-entry`, tenantId: tenant, conversationId: id,
    kind: 'email_in', direction: 'inbound', address: human, subject: 'Shipping question', bodyText: 'Where is my order?',
    authorEmail: 'staff@example.test', providerMessageId: `${id}-provider`, messageIdHeader: '<message@example.test>',
    failureReason: 'Details', deliveryStatus: 'delivered', createdAt: at,
  });
};
const orderId = prefix('buyer-order');
const otherOrderId = prefix('other-order');
const contactId = prefix('contact');
const orderConversation = prefix('buyer-conversation');
const contactConversation = prefix('contact-conversation');
const guestContact = prefix('guest');
const guestConversation = prefix('guest-conversation');

beforeAll(async () => {
  const url = process.env['DATABASE_URL'];
  if (url === undefined) throw new Error('A base database is required');
  database = await createTestDatabase('together_timeline_integration', url);
  await seedTenant(tenant);
  await seedTenant('foreign-timeline');
  await seedContact(tenant, contactId, human, 'buyer');
  await seedContact(tenant, guestContact, 'guest@example.test', null);
  await seedContact('foreign-timeline', 'foreign-contact', human, 'buyer');
  await seedConversation(orderConversation, { orderId });
  await seedConversation(contactConversation, { contactId, epoch: 1, memberId: 'buyer' });
  await seedConversation(guestConversation, { contactId: guestContact, epoch: 1, memberId: null });
}, 60000);
afterAll(async () => { await database?.close(); });

const first = { limit: 50, cursor: undefined };
const entryIds = (page: { entries: { id: string }[] } | null) => page?.entries.map(({ id }) => id);

describe('durable buyer timeline owners', () => {
  it('pins the contact directory events that may change the owner epoch', () => {
    expect(BUYER_CONTACT_EPOCH_EVENTS).toEqual(['contact_created', 'member_linked', 'member_unlinked', 'contact_erased']);
  });

  it.each([
    ['order mail to a former address', async () => {
      expect(entryIds(await timeline().forOrder(tenant, orderId, first))).toContain(`${orderId}-mail`);
      expect(entryIds(await timeline().forContact(tenant, contactId, first))).toContain(`${orderId}-mail`);
    }],
    ['mail for another member', async () => {
      expect(entryIds(await timeline().forOrder(tenant, orderId, first))).not.toContain(`${otherOrderId}-mail`);
      expect(entryIds(await timeline().forContact(tenant, contactId, first))).not.toContain(`${otherOrderId}-mail`);
    }],
    ['no-order and campaign outbox rows', async () => {
      const db = database.db;
      for (const kind of ['welcome-sign-in', 'consent-confirmation', 'campaign']) {
        await db.insert(emailOutbox).values({ id: `excluded-${kind}`, tenantId: tenant, to: human, kind, payload: { kind }, createdAt: at, nextAttemptAt: at });
      }
      for (const page of [await timeline().forOrder(tenant, orderId, first), await timeline().forContact(tenant, contactId, first)]) {
        expect(entryIds(page)?.filter((id) => id.startsWith('excluded-'))).toEqual([]);
      }
    }],
    ['a guest contact links to a new member', async () => {
      expect(entryIds(await timeline().forContact(tenant, guestContact, first))).toEqual([`${guestConversation}-entry`]);
      await seedMember(tenant, 'guest-buyer', 'guest@example.test');
      expect(await timeline().forContact(tenant, guestContact, first)).toMatchObject({ entries: [], hasHiddenContactHistory: true });
    }],
    ['an order stays with its buyer and older contact history follows the old buyer to a new contact', async () => {
      const repo = timeline();
      const orderBefore = await repo.forOrder(tenant, orderId, first);
      const contactBefore = await repo.forContact(tenant, contactId, { ...first, limit: 1 });
      expect(contactBefore?.nextCursor).toBeTruthy();
      await database.db.update(members).set({ email: 'current@example.test' }).where(and(eq(members.tenantId, tenant), eq(members.id, 'buyer')));
      await seedMember(tenant, 'new-owner', human);
      await seedContact(tenant, prefix('current'), 'current@example.test', 'buyer');
      const current = await repo.forContact(tenant, contactId, first);
      expect(current).toMatchObject({ entries: [], hasHiddenContactHistory: true });
      expect(current?.ownerRevision).not.toEqual(contactBefore?.ownerRevision);
      expect(await createBuyerTimelineRepository(database.db).forContact(tenant, contactId, buyerTimelineQuerySchema.parse({ cursor: contactBefore?.nextCursor }))).toMatchObject({
        ok: false, error: { code: 'owner_revision_stale', details: { ownerRevision: current?.ownerRevision } },
      });
      expect(entryIds(await repo.forContact(tenant, prefix('current'), first))).toContain(`${contactConversation}-entry`);
      expect(await repo.forOrder(tenant, orderId, first)).toEqual(orderBefore);
    }],
  ])('%s', async (_name, check) => { await check(); });

  it('reads a staff refund by its durable order and exact outbox key only', async () => {
    const db = database.db;
    const tenantId = 'timeline-refund';
    const buyerOrder = `${tenantId}-buyer-order`;
    const contact = `${tenantId}-contact`;
    await seedTenant(tenantId);
    await seedContact(tenantId, contact, human, 'buyer');
    const refundId = 'timeline-staff-refund';
    const mailId = `order-refund-issued:${refundId}`;
    const unrelatedId = 'order-refund-issued:missing';
    const fields = { tenantId, to: 'former@example.test', kind: 'm2m-transactional', sourceApp: 'staff-refunds',
      payload: { kind: 'm2m-transactional', subject: 'Refund issued', text: 'The refund has been sent.' }, createdAt: at, nextAttemptAt: at };
    await db.insert(orderStaffRefunds).values({ id: refundId, tenantId, orderId: buyerOrder, paymentIntentId: 'payment', amountCents: 100, currency: 'PLN',
      kind: 'amount', requestKey: refundId, idempotencyKey: refundId, requestedByUserId: 'staff', requestedByEmail: 'staff@example.test', createdAt: at, updatedAt: at });
    await db.insert(emailOutbox).values([{ ...fields, id: mailId }, { ...fields, id: unrelatedId }]);
    for (const page of [await timeline().forOrder(tenantId, buyerOrder, first), await timeline().forContact(tenantId, contact, first)]) {
      expect(page?.entries).toContainEqual(expect.objectContaining({ id: mailId, subject: 'Refund issued' }));
      expect(entryIds(page)).not.toContain(unrelatedId);
    }
    expect(entryIds(await timeline().forOrder(tenantId, `${tenantId}-other-order`, first))).not.toContain(mailId);
  });

  it('pages ties by source rank then descending id without skipping entries', async () => {
    const repo = timeline();
    const page = await repo.forOrder(tenant, orderId, { ...first, limit: 1 });
    expect(entryIds(page)).toEqual([`${orderConversation}-entry`]);
    expect(page?.nextCursor).toBeTruthy();
    const next = await repo.forOrder(tenant, orderId, { limit: 1, cursor: page?.nextCursor ?? undefined });
    expect(entryIds(next)).toEqual([`${orderId}-mail`]);
    expect(next?.nextCursor).toBeNull();
  });

  it('rejects cross-tenant owner references and scopes lookups', async () => {
    const db = database.db;
    expect(await timeline().forOrder('foreign-timeline', orderId, first)).toBeNull();
    expect(await timeline().forContact(tenant, 'foreign-contact', first)).toBeNull();
    const row = { tenantId: tenant, replyToken: 'foreign-parent', createdAt: at, lastEntryAt: at };
    await expect(db.insert(buyerConversations).values({ ...row, id: 'foreign-order', scope: 'order', orderId: 'foreign-timeline-buyer-order', ownerMemberId: 'buyer', ownerEpoch: 0 })).rejects.toThrow();
    await expect(db.insert(buyerConversations).values({ ...row, id: 'foreign-contact-ref', scope: 'contact', ownerContactId: 'foreign-contact', ownerEpoch: 1 })).rejects.toThrow();
    await expect(db.insert(buyerConversations).values({ ...row, tenantId: 'foreign-timeline', id: 'foreign-member', scope: 'contact', ownerContactId: 'foreign-contact', ownerMemberId: 'guest-buyer', ownerEpoch: 1 })).rejects.toThrow();
    await expect(db.insert(buyerConversationEntries).values({ id: 'foreign-entry', tenantId: 'foreign-timeline', conversationId: orderConversation, kind: 'note', direction: 'internal', createdAt: at })).rejects.toThrow();
    await expect(db.insert(buyerConversationAttachments).values({ id: 'foreign-attachment', tenantId: 'foreign-timeline', entryId: `${orderConversation}-entry`, storageKey: 'foreign-timeline/files/file', contentType: 'text/plain', fileName: 'file.txt', sizeBytes: 1, createdAt: at })).rejects.toThrow();
  });

  it('erases conversation content and attachment metadata while retaining a minimal record', async () => {
    const db = database.db;
    const key = `${tenant}/buyer-attachments/file`;
    const erasedAt = '2026-11-26T10:00:00.000Z';
    await db.insert(buyerConversationAttachments).values({ id: 'file', tenantId: tenant, entryId: `${orderConversation}-entry`, storageKey: key, contentType: 'text/plain', fileName: 'file.txt', sizeBytes: 1, createdAt: at });
    const result = await createMemberErasureRepository(db, hmac).pseudonymize(tenant, { memberId: 'buyer', deletedAt: erasedAt, tombstoneEmail: 'deleted-buyer@anonymized.invalid', postAuthorDisplay: 'Deleted member', severedUserId: 'deleted-buyer' });
    expect(result).toMatchObject({ buyerAttachmentKeys: [key] });
    expect(await db.select().from(buyerConversationAttachments)).toEqual([]);
    const [stored] = await db.select().from(buyerConversationEntries).where(eq(buyerConversationEntries.id, `${orderConversation}-entry`));
    expect(stored).toMatchObject({ address: null, subject: null, bodyText: null, authorEmail: null, providerMessageId: null, messageIdHeader: null, failureReason: null, deliveryStatus: 'delivered' });
    const [conversation] = await db.select().from(buyerConversations).where(eq(buyerConversations.id, orderConversation));
    expect(conversation?.redactionReason).toBe('erasure');
    expect(await timeline().forOrder(tenant, orderId, first)).toMatchObject({ entries: [
      { channel: 'email', direction: 'inbound', author: null, deliveryStatus: 'delivered', bodyText: null },
      { channel: 'email', direction: 'outbound', subject: 'order-shipped', deliveryStatus: 'delivered', bodyText: null },
    ] });
  });
});

const note = (ownerRevision: string) => ({ ownerRevision, body: 'Internal note', at, authorUserId: 'staff', authorEmail: 'staff@example.test' });
const requiredRevision = (page: BuyerTimelinePage | null) => {
  if (page === null) throw new Error('Expected timeline');
  return page.ownerRevision;
};
const waitingForAdvisoryLock = async () => {
  const result: unknown = await database.db.execute(sql`select exists (select 1 from pg_locks l join pg_stat_activity a on a.pid = l.pid
    where a.datname = current_database() and l.locktype = 'advisory' and l.granted = false) as waiting`);
  if (typeof result !== 'object' || result === null || !('rows' in result) || !Array.isArray(result.rows)) throw new Error('Missing lock state');
  const [row]: unknown[] = result.rows;
  return typeof row === 'object' && row !== null && 'waiting' in row && row.waiting === true;
};

const latch = () => {
  let resolve: () => void = () => { throw new Error('Latch not initialized'); };
  const promise = new Promise<void>((notify) => { resolve = notify; });
  return { resolve, promise };
};

describe('durable buyer note writes', () => {
  it('keeps an order owner durable and opens a new contact conversation after relinking', async () => {
    const db = database.db;
    const tenantId = 'timeline-notes';
    const contact = `${tenantId}-contact`;
    const ownedOrder = `${tenantId}-buyer-order`;
    await seedTenant(tenantId);
    await seedContact(tenantId, contact, 'member-to-link@example.test', null);
    const repo = createBuyerConversationRepository(db);
    const target = { scope: 'contact', id: contact } as const;
    const order = { scope: 'order', id: ownedOrder } as const;
    const original = requiredRevision(await timeline().forContact(tenantId, contact, first));
    const orderRevision = requiredRevision(await timeline().forOrder(tenantId, ownedOrder, first));
    expect(await repo.addNote(tenantId, order, note(orderRevision))).toMatchObject({ ok: true, value: { ownerRevision: orderRevision, entry: { direction: 'internal', authorEmail: 'staff@example.test' } } });
    expect(await repo.addNote(tenantId, target, note(original))).toMatchObject({ ok: true, value: { ownerRevision: original } });
    await seedMember(tenantId, 'next-owner', 'member-to-link@example.test');
    const linked = requiredRevision(await timeline().forContact(tenantId, contact, first));
    expect(linked).not.toBe(original);
    expect(await repo.addNote(tenantId, target, note(original))).toMatchObject({ ok: false, error: { code: 'owner_revision_stale', details: { ownerRevision: linked } } });
    expect(await repo.addNote(tenantId, target, note(linked))).toMatchObject({ ok: true, value: { ownerRevision: linked } });
    expect(await repo.addNote(tenantId, target, note(linked))).toMatchObject({ ok: true });
    const rows = await db.select().from(buyerConversations).where(and(eq(buyerConversations.tenantId, tenantId), eq(buyerConversations.ownerContactId, contact))).orderBy(buyerConversations.ownerEpoch);
    expect(rows).toMatchObject([{ ownerMemberId: null }, { ownerMemberId: 'next-owner' }]);
    expect(rows.every((row) => /^[a-z2-7]{52}$/u.test(row.replyToken))).toBe(true);
    expect(new Set(rows.map(({ replyToken }) => replyToken)).size).toBe(2);
    expect((await timeline().forContact(tenantId, contact, first))?.entries).toHaveLength(2);
    expect(await repo.addNote('foreign-timeline', target, note(linked))).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('erases only the erased member’s notes, not previous contact epochs', async () => {
    const tenantId = 'timeline-note-erasure-epochs';
    const id = tenantId + '-contact';
    const db = database.db;
    await seedTenant(tenantId);
    await seedContact(tenantId, id, 'transfer@example.test', null);
    const target = { scope: 'contact', id } as const;
    const repo = createBuyerConversationRepository(db);
    const write = async (body: string) => {
      const revision = requiredRevision(await timeline().forContact(tenantId, id, first));
      const result = await repo.addNote(tenantId, target, { ...note(revision), body });
      if (!result.ok) throw new Error(result.error.message);
      return result.value.entry.id;
    };
    const oldGuest = await write('Previous guest note');
    await seedMember(tenantId, 'owner-a', 'transfer@example.test');
    const ownerA = await write('Owner A note');
    await db.update(members).set({ email: 'owner-a@example.test' }).where(and(eq(members.tenantId, tenantId), eq(members.id, 'owner-a')));
    await seedMember(tenantId, 'owner-b', 'transfer@example.test');
    const ownerB = await write('Owner B note');
    const formerRevision = requiredRevision(await timeline().forContact(tenantId, id, first));
    const source = createMemberErasureRepository(db, hmac);
    const erase = (memberId: string) => source.pseudonymize(tenantId, { memberId, deletedAt: at,
      tombstoneEmail: 'deleted-' + memberId + '@anonymized.invalid', postAuthorDisplay: 'Deleted member', severedUserId: 'deleted-' + memberId });
    const stored = async (entryId: string) => (await db.select().from(buyerConversationEntries)
      .where(and(eq(buyerConversationEntries.tenantId, tenantId), eq(buyerConversationEntries.id, entryId))))[0];
    await erase('owner-b');
    expect(await stored(ownerA)).toMatchObject({ bodyText: 'Owner A note', authorUserId: 'staff' });
    expect(await stored(oldGuest)).toMatchObject({ bodyText: 'Previous guest note' });
    expect(await stored(ownerB)).toMatchObject({ bodyText: null, authorUserId: null, authorEmail: null });
    const erased = await timeline().forContact(tenantId, id, first);
    expect(erased?.entries).toEqual([]);
    for (const revision of [formerRevision, requiredRevision(erased)]) {
      expect(await repo.addNote(tenantId, target, note(revision))).toMatchObject({ ok: false, error: { code: 'buyer_owner_erased' } });
    }
    await erase('owner-a');
    expect(await stored(ownerA)).toMatchObject({ bodyText: null, authorUserId: null, authorEmail: null });
    expect(await stored(oldGuest)).toMatchObject({ bodyText: 'Previous guest note' });
  });

  it('rechecks the owner after waiting for erasure to commit', async () => {
    const db = database.db;
    const tenantId = 'timeline-note-erasure';
    const order = `${tenantId}-buyer-order`;
    await seedTenant(tenantId);
    const revision = requiredRevision(await timeline().forOrder(tenantId, order, first));
    const repo = createBuyerConversationRepository(db);
    const locked = latch();
    const continueErasure = latch();
    const erasure = db.transaction(async (tx) => {
      await lockEmailEventErasure(tx, tenantId);
      locked.resolve();
      await continueErasure.promise;
      await tx.update(members).set({ deletedAt: at }).where(and(eq(members.tenantId, tenantId), eq(members.id, 'buyer')));
    });
    await locked.promise;
    const write = repo.addNote(tenantId, { scope: 'order', id: order }, note(revision));
    try {
      await vi.waitFor(async () => expect(await waitingForAdvisoryLock()).toBe(true));
    } finally {
      continueErasure.resolve();
      await erasure;
    }
    expect(await write).toMatchObject({ ok: false, error: { code: 'buyer_owner_erased' } });
    expect(await db.select().from(buyerConversations).where(eq(buyerConversations.tenantId, tenantId))).toEqual([]);
  });

  it('rejects a competing writer instead of holding feedback behind a second write', async () => {
    const db = database.db;
    const tenantId = 'timeline-note-feedback';
    const order = `${tenantId}-buyer-order`;
    await seedTenant(tenantId);
    const revision = requiredRevision(await timeline().forOrder(tenantId, order, first));
    const repo = createBuyerConversationRepository(db);
    const locked = latch();
    const release = latch();
    const writing = db.transaction(async (tx) => {
      await shareEmailEventErasureLock(tx, tenantId);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${tenantId}, 815))`);
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    try {
      expect(await repo.addNote(tenantId, { scope: 'order', id: order }, note(revision))).toMatchObject({ ok: false, error: { code: 'conflict' } });
      const feedback = db.transaction((tx) => lockEmailEventErasure(tx, tenantId));
      await vi.waitFor(async () => expect(await waitingForAdvisoryLock()).toBe(true));
      release.resolve();
      await feedback;
    } finally {
      release.resolve();
      await writing;
    }
    expect(await db.select().from(buyerConversations).where(eq(buyerConversations.tenantId, tenantId))).toEqual([]);
  });
});
