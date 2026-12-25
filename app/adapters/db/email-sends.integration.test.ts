import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DELETED_MEMBER_DISPLAY, memberTombstone, type EmailEvent, type EmailOutboxPayload } from '#core/domain/index.js';
import { createCampaign, getEmailSend, listEmailSends, readMyLatestSignInMail } from '#core/server/index.js';

import { createEmailOutboxRepository, createPlatformAuthSendLog } from './email-outbox.js';
import { backfillSendOwnership } from './send-ownership-backfill.js';
import { createEmailEventRepository } from './email-events.js';
import { createEmailSendRepository } from './email-sends.js';
import { directoryValue } from './marketing-contact-test-fixture.js';
import { createContactCampaignFixture } from './marketing-contact-campaign-test-fixture.js';
import { deliveryCtx, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import { createMemberErasureRepository } from './repositories.js';
import { campaignSends, emailOutbox, marketingContacts, members, orders, orderStaffRefunds, products, user } from './schema.js';

const tenantId = 'delivery-a';
const title = 'Monthly newsletter';
const newsletterSubject = 'Your monthly update';
let fixture: Awaited<ReturnType<typeof createContactCampaignFixture>>;
let campaignId: string;

beforeAll(async () => {
  fixture = await createContactCampaignFixture();
  const draft = directoryValue(await createCampaign(deliveryCtx(), {
    name: title, subject: 'News', bodyHtml: '<p>News</p>', consentDefinitionId: 'consent',
  }, fixture.deps));
  campaignId = draft.id;
}, 60000);
afterAll(async () => { await fixture?.close(); });

const addMember = async (id: string, email: string) => {
  await fixture.db.insert(user).values({ id, email, name: 'Member' });
  await fixture.db.insert(members).values({ id, userId: id, tenantId, email, createdAt: DELIVERY_NOW });
};

const contactFields = (email: string) => ({ email, emailHmac: fixture.deps.hmac.compute(tenantId, email) });
const addContact = async (id: string, email: string, memberId: string | null) => {
  await fixture.db.insert(marketingContacts).values({
    id, tenantId, ...contactFields(email), memberId, createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW,
  });
};

const addCampaignSend = async (contactId: string, email: string, memberId: string | null, subject = newsletterSubject) => {
  await fixture.db.insert(campaignSends).values({
    id: `send-${contactId}`, tenantId, campaignId, source: 'broadcast', memberId, contactId,
    ...(memberId === null ? {} : { ownerMemberId: memberId, ownerContactId: contactId, ownerRecordedAt: DELIVERY_NOW }),
    email, subject, status: 'sent', createdAt: DELIVERY_NOW, sentAt: DELIVERY_NOW,
  });
};

const addOutboxSend = async (id: string, to: string, payload: EmailOutboxPayload) => {
  await fixture.db.insert(emailOutbox).values({
    id, tenantId, kind: payload.kind, to, payload, status: 'sent',
    nextAttemptAt: DELIVERY_NOW, createdAt: DELIVERY_NOW, sentAt: DELIVERY_NOW,
  });
};

const list = async (query: unknown, tenant = tenantId) => directoryValue(await listEmailSends(
  deliveryCtx(tenant), query, { sends: createEmailSendRepository(fixture.db, fixture.deps.hmac) },
));

const detail = (kind: 'marketing' | 'transactional', id: string, contactId?: string, tenant = tenantId) => getEmailSend(
  deliveryCtx(tenant), { kind, id, ...(contactId === undefined ? {} : { context: { contactId } }) }, {
    sends: createEmailSendRepository(fixture.db, fixture.deps.hmac), events: createEmailEventRepository(fixture.db),
  },
);

describe('contact send history', () => {
  it('paginates current and masked previous campaign sends on a relinked contact', async () => {
    const address = 'shared@example.test';
    await addMember('shared-first', address);
    await addMember('shared-current', 'shared-current@example.test');
    await addContact('shared-contact', address, 'shared-first');
    await addCampaignSend('shared-contact', address, 'shared-first');

    expect((await list({ contactId: 'shared-contact' })).sends).toMatchObject([
      { id: 'send-shared-contact', subject: newsletterSubject },
    ]);
    expect(directoryValue(await detail('marketing', 'send-shared-contact', 'shared-contact')).send.subject).toBe(newsletterSubject);
    await fixture.db.update(marketingContacts).set({ memberId: 'shared-current' }).where(eq(marketingContacts.id, 'shared-contact'));
    await fixture.db.insert(campaignSends).values({
      id: 'current-send', tenantId, source: 'api', memberId: 'shared-current', contactId: 'shared-contact',
      ownerMemberId: 'shared-current', ownerContactId: 'shared-contact', ownerRecordedAt: DELIVERY_NOW,
      email: address, subject: 'Current update', status: 'sent', createdAt: '2026-09-09T10:01:00.000Z', sentAt: DELIVERY_NOW,
    });
    const page = await list({ contactId: 'shared-contact', recipient: address, limit: 1 });
    expect(page.sends.map(({ id }) => id)).toEqual(['current-send']);
    expect(page.nextCursor).not.toBeNull();
    expect((await list({ contactId: 'shared-contact', cursor: page.nextCursor, limit: 1 })).sends).toMatchObject([
      { id: 'send-shared-contact', subject: 'marketing-campaign', campaignName: null, subjectRedacted: true },
    ]);
    expect(await detail('marketing', 'send-shared-contact', 'shared-contact')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(directoryValue(await detail('marketing', 'send-shared-contact')).send.subject).toBe(newsletterSubject);
    expect((await list({ contactId: 'shared-contact' }, 'delivery-b')).sends).toEqual([]);
  });

  it('shows the fixed kind and delivery metadata for sends without a member link', async () => {
    const address = 'guest@example.test';
    await addContact('guest-contact', address, null);
    await addCampaignSend('guest-contact', address, null, 'Guest update');

    const page = await list({ contactId: 'guest-contact' });
    expect(page.sends.map(({ subject }) => subject)).toEqual(['marketing-campaign']);
    expect(page.sends).toMatchObject([{ subjectRedacted: true, status: 'sent', sentAt: DELIVERY_NOW }]);
    expect((await list({ recipient: address })).sends).toMatchObject([{ subject: 'Guest update' }]);
    expect((await list({ recipient: address })).sends[0]).not.toHaveProperty('subjectRedacted');
  });

  it('masks an erased member’s send on a reassigned contact and in the workspace', async () => {
    const firstAddress = 'first-buyer@example.test';
    const currentAddress = 'current-buyer@example.test';
    await addMember('first-buyer', firstAddress);
    await addMember('current-buyer', currentAddress);
    await addContact('buyer-contact', firstAddress, 'first-buyer');
    await addCampaignSend('buyer-contact', firstAddress, 'first-buyer', 'Buyer update');
    await fixture.db.update(marketingContacts).set({ ...contactFields(currentAddress), memberId: 'current-buyer' }).where(eq(marketingContacts.id, 'buyer-contact'));
    await addContact('erasure-contact', firstAddress, 'first-buyer');

    const tombstone = memberTombstone('first-buyer');
    expect(await createMemberErasureRepository(fixture.db, fixture.deps.hmac).pseudonymize(tenantId, {
      memberId: 'first-buyer', deletedAt: DELIVERY_NOW, tombstoneEmail: tombstone.email,
      severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    })).not.toBeNull();
    expect((await fixture.db.select({ memberId: campaignSends.memberId }).from(campaignSends)
      .where(eq(campaignSends.id, 'send-buyer-contact')))[0]?.memberId).toBeNull();
    expect((await list({ contactId: 'buyer-contact' })).sends).toMatchObject([
      { id: 'send-buyer-contact', subject: 'marketing-campaign', campaignName: null, subjectRedacted: true },
    ]);
    expect(directoryValue(await detail('marketing', 'send-buyer-contact')).send).toMatchObject({ subject: 'marketing-campaign', campaignName: null, subjectRedacted: true });
    expect(await createEmailSendRepository(fixture.db, fixture.deps.hmac).findById(tenantId, 'marketing', 'send-buyer-contact', { memberId: 'first-buyer' }))
      .toMatchObject({ id: 'send-buyer-contact', subject: 'marketing-campaign', campaignName: null, subjectRedacted: true });
  });

  it('attributes buyer notices to the order buyer and uses template labels for unattributed transactional sends', async () => {
    const address = 'order-contact@example.test';
    await addMember('order-first', address);
    await addMember('order-current', 'order-current@example.test');
    await addContact('order-contact', address, 'order-first');
    await fixture.db.insert(products).values({
      id: 'order-product', tenantId, type: 'physical', title: 'Printed item', description: '', slug: 'printed-item',
      priceCents: 1000, currency: 'PLN', published: true, createdAt: DELIVERY_NOW,
    });
    await fixture.db.insert(orders).values({
      id: 'order-first-purchase', tenantId, memberId: 'order-first', productId: 'order-product',
      kind: 'one_time', status: 'paid', amountCents: 1000, currency: 'PLN', provider: 'simulated', createdAt: DELIVERY_NOW,
    });
    await addOutboxSend('shipment-send', address, {
      kind: 'order-shipped', language: 'en', tenantName: 'Example', shipment: {
        orderNumber: 'order-first-purchase', items: ['Printed item'],
        delivery: { method: 'ship', pickupPoint: null, address: null }, carrier: 'other',
        trackingNumber: 'tracking-number', trackingUrl: null,
      },
    });
    await addOutboxSend('purchase-send', address, {
      kind: 'welcome-sign-in', language: 'en', tenantName: 'Example', actionUrl: 'https://example.test/sign-in', productType: 'physical',
      purchase: {
        orderNumber: 'order-first-purchase', verificationUrl: 'https://example.test/verify',
        qrImageUrl: 'https://example.test/qr.png', lines: ['Printed item'],
      },
    });
    await addOutboxSend('sold-out-send', address, {
      kind: 'order-sold-out-refund', orderId: 'order-first-purchase', language: 'en', tenantName: 'Example',
      amountCents: 1000, currency: 'PLN', productTitles: ['Printed item'], shopUrl: 'https://example.test/',
    });
    await fixture.db.insert(orderStaffRefunds).values({
      id: 'refund', tenantId, orderId: 'order-first-purchase', amountCents: 1000, currency: 'PLN',
      paymentIntentId: 'intent', kind: 'remainder', requestKey: 'refund-request', idempotencyKey: 'refund-once',
      requestedByUserId: 'staff', requestedByEmail: 'staff@example.test', createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW,
    });
    await addOutboxSend('order-refund-issued:refund', address, { kind: 'm2m-transactional', subject: 'Refund update', html: '<p>Refund</p>' });
    await fixture.db.update(emailOutbox).set({ sourceApp: 'staff-refunds' }).where(eq(emailOutbox.id, 'order-refund-issued:refund'));
    await addOutboxSend('automatic-send', address, { kind: 'm2m-transactional', subject: 'Automatic update', html: '<p>Update</p>' });
    await addOutboxSend('separate-send', 'separate@example.test', { kind: 'm2m-transactional', subject: 'Separate update', html: '<p>Update</p>' });
    await fixture.db.update(emailOutbox).set({ lastError: 'Recipient-specific diagnostic' }).where(eq(emailOutbox.id, 'automatic-send'));

    await addOutboxSend('legacy-buyer-send', address, { kind: 'order-sold-out-refund', orderId: 'order-first-purchase', language: 'en', tenantName: 'Example', amountCents: 1000, currency: 'PLN', productTitles: ['Printed item'], shopUrl: 'https://example.test/' });
    await fixture.db.insert(campaignSends).values({ id: 'legacy-buyer-campaign', tenantId, source: 'api', memberId: 'order-first', email: address, subject: 'Previous buyer update', status: 'sent', createdAt: DELIVERY_NOW });
    await fixture.db.update(emailOutbox).set({ ownerMemberId: 'order-first', ownerContactId: 'order-contact', ownerRecordedAt: DELIVERY_NOW })
      .where(inArray(emailOutbox.id, ['sold-out-send', 'shipment-send', 'purchase-send', 'order-refund-issued:refund']));
    const page = await list({ contactId: 'order-contact', kind: 'transactional' });
    expect(page.sends.filter((send) => send.subjectRedacted === undefined).map(({ id }) => id)).toEqual([
      'sold-out-send', 'shipment-send', 'purchase-send', 'order-refund-issued:refund',
    ]);
    expect(page.sends.filter((send) => send.subjectRedacted)).toMatchObject([
      { id: 'legacy-buyer-send', subject: 'order-sold-out-refund', subjectRedacted: true },
      { id: 'automatic-send', subject: 'm2m-transactional', failureMessage: null },
    ]);
    expect((await list({ contactId: 'order-contact', recipient: 'separate@example.test' })).sends).toEqual([]);
    expect(directoryValue(await detail('transactional', 'order-refund-issued:refund', 'order-contact')).send.subject).toBe('Refund update');
    await fixture.db.update(members).set({ email: address }).where(and(eq(members.tenantId, tenantId), eq(members.id, 'order-current')));
    await fixture.db.update(marketingContacts).set({ memberId: 'order-current' }).where(eq(marketingContacts.id, 'order-contact'));
    expect((await list({ contactId: 'order-contact', recipient: address })).sends.map(({ id, subjectRedacted }) => [id, subjectRedacted])).toEqual([
      ['sold-out-send', true], ['shipment-send', true], ['purchase-send', true], ['order-refund-issued:refund', true], ['automatic-send', true],
    ]);
    expect(await detail('transactional', 'order-refund-issued:refund', 'order-contact')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(directoryValue(await detail('transactional', 'order-refund-issued:refund')).send.subject).toBe('Refund update');
    const global = await list({ recipient: address });
    expect(global.sends).toHaveLength(7);
    const currentBuyerSends = await createEmailSendRepository(fixture.db, fixture.deps.hmac).listForMember(tenantId, { memberId: 'order-current', email: 'order-current@example.test' });
    expect(currentBuyerSends.map(({ id }) => id)).toEqual(['automatic-send']);
    expect(global.sends.find(({ id }) => id === 'automatic-send')).toMatchObject({ id: 'automatic-send', subject: 'Automatic update', failureMessage: 'Recipient-specific diagnostic' });
  });
});

describe('recorded contact ownership', () => {
  it('keeps the rendered subject for a backfilled send on an unlinked contact', async () => {
    const address = 'unlinked-backfill@example.test';
    await addMember('unlinked-backfill-member', address);
    await addContact('unlinked-backfill', address, null);
    await addCampaignSend('unlinked-backfill', address, null, 'Historical contact update');
    await backfillSendOwnership(fixture.db, tenantId, fixture.deps.hmac, { apply: true, batchSize: 30, at: DELIVERY_NOW });
    const [send] = (await list({ contactId: 'unlinked-backfill' })).sends;
    expect(send).toMatchObject({ id: 'send-unlinked-backfill', subject: 'Historical contact update' });
    expect(send).not.toHaveProperty('subjectRedacted');
  });

  it('masks a backfilled contact-owned send after the contact gains a member', async () => {
    const address = 'backfill-contact@example.test';
    await addContact('backfill-contact', address, null);
    await addCampaignSend('backfill-contact', address, null, 'Historical contact update');
    await backfillSendOwnership(fixture.db, tenantId, fixture.deps.hmac, { apply: true, batchSize: 30, at: DELIVERY_NOW });
    expect((await list({ contactId: 'backfill-contact' })).sends).toMatchObject([{ id: 'send-backfill-contact', subject: 'Historical contact update' }]);
    await addMember('backfill-member', address);
    expect(await fixture.db.query.marketingContacts.findFirst({ where: and(eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.id, 'backfill-contact')) }))
      .toMatchObject({ memberId: 'backfill-member' });
    expect((await list({ contactId: 'backfill-contact' })).sends).toMatchObject([{ id: 'send-backfill-contact', subject: 'marketing-campaign', campaignName: null, subjectRedacted: true }]);
    expect(await detail('marketing', 'send-backfill-contact', 'backfill-contact')).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('masks recorded member-owned sends on the contact once it is unlinked', async () => {
    const address = 'unlinked-contact@example.test';
    await addMember('unlinked-member', address);
    await addContact('unlinked-contact', address, 'unlinked-member');
    await addCampaignSend('unlinked-contact', address, 'unlinked-member');
    await fixture.db.update(marketingContacts).set({ memberId: null }).where(eq(marketingContacts.id, 'unlinked-contact'));
    expect((await list({ contactId: 'unlinked-contact' })).sends).toMatchObject([{ subject: 'marketing-campaign', campaignName: null, subjectRedacted: true }]);
  });

  it('shows member-only sends and resolves the contact when enqueuing a welcome', async () => {
    const address = 'welcome-contact@example.test';
    await addMember('welcome-member', address);
    await addContact('welcome-contact', address, 'welcome-member');
    await fixture.db.insert(campaignSends).values({ id: 'only-member-send', tenantId, source: 'api', ownerMemberId: 'welcome-member', ownerRecordedAt: DELIVERY_NOW, email: 'earlier@example.test', subject: 'Member update', status: 'sent', createdAt: DELIVERY_NOW });
    expect(await createEmailOutboxRepository(fixture.db).enqueue({ id: 'member-welcome', tenantId, to: address, now: DELIVERY_NOW, owner: { memberId: 'welcome-member', contactId: null }, payload: {
      kind: 'welcome-sign-in', language: 'en', tenantName: 'Example', actionUrl: 'https://example.test/sign-in', productType: 'course',
    } })).toMatchObject({ ok: true });
    const [welcome] = await fixture.db.select().from(emailOutbox).where(eq(emailOutbox.id, 'member-welcome'));
    expect(welcome).toMatchObject({ ownerMemberId: 'welcome-member', ownerContactId: 'welcome-contact' });
    expect((await list({ contactId: 'welcome-contact', kind: 'marketing' })).sends).toMatchObject([{ id: 'only-member-send', subject: 'Member update' }]);
    expect((await list({ contactId: 'welcome-contact', kind: 'transactional' })).sends).toMatchObject([{ id: 'member-welcome', sourceKind: 'welcome-sign-in' }]);
  });
});

describe('own sign-in mail evidence', () => {
  const SENT_AT = '2026-09-09T10:00:02.000Z';
  const evidence = { status: 'sent', queuedAt: DELIVERY_NOW, settledAt: SENT_AT };

  const sendSignInMail = async (id: string, to: string, authUserId: string | null) => {
    const log = createPlatformAuthSendLog(fixture.db);
    directoryValue(await log.queue({ id, tenantId, to, kind: 'auth-magic-link', authUserId, now: DELIVERY_NOW }));
    directoryValue(await log.settle({ id, tenantId, at: SENT_AT, outcome: { ok: true, value: { messageId: `message-${id}` } } }));
  };

  const moveAddress = async (memberId: string, email: string) => {
    await fixture.db.update(user).set({ email }).where(eq(user.id, memberId));
    await fixture.db.update(members).set({ email }).where(eq(members.id, memberId));
  };

  const readAs = async (memberId: string, email: string, tenant = tenantId) => {
    const { identity } = deliveryCtx(tenant);
    return directoryValue(await readMyLatestSignInMail(
      { identity: { ...identity, userId: memberId, email, tenantAccess: 'member', staffRole: null, memberId } },
      { since: DELIVERY_NOW },
      { deploymentEnvironment: 'staging', emailSends: createEmailSendRepository(fixture.db, fixture.deps.hmac) },
    ));
  };

  it('answers the member the mail was recorded for, in that workspace only', async () => {
    const address = 'sign-in-owner@example.test';
    await addMember('sign-in-owner', address);
    await sendSignInMail('sign-in-owner-mail', address, 'sign-in-owner');

    expect(await readAs('sign-in-owner', address)).toEqual(evidence);
    expect(await readAs('sign-in-owner', address, 'delivery-b')).toBeNull();
  });

  it('answers neither member after the address moves to another one', async () => {
    const address = 'sign-in-moved@example.test';
    await addMember('sign-in-previous', address);
    await addMember('sign-in-next', 'sign-in-next@example.test');
    await sendSignInMail('sign-in-moved-mail', address, 'sign-in-previous');
    expect(await readAs('sign-in-previous', address)).toEqual(evidence);

    await moveAddress('sign-in-previous', 'sign-in-previous@example.test');
    await moveAddress('sign-in-next', address);

    expect(await readAs('sign-in-next', address)).toBeNull();
    expect(await readAs('sign-in-previous', 'sign-in-previous@example.test')).toBeNull();
  });

  it('answers nobody for mail without a recorded owner', async () => {
    const address = 'sign-in-unowned@example.test';
    await sendSignInMail('sign-in-unowned-mail', address, null);
    await sendSignInMail('sign-in-legacy-mail', address, null);
    await fixture.db.update(emailOutbox).set({ ownerRecordedAt: null }).where(eq(emailOutbox.id, 'sign-in-legacy-mail'));
    await addMember('sign-in-unowned', address);

    expect(await createEmailSendRepository(fixture.db, fixture.deps.hmac).listForMember(tenantId, { memberId: 'sign-in-unowned', email: address }))
      .toMatchObject([{ id: 'sign-in-legacy-mail', subjectRedacted: true }]);
    expect(await readAs('sign-in-unowned', address)).toBeNull();
  });
});

describe('delivery redaction across workspaces', () => {
  it('prepares only the requested active send without changing erased-owner sends', async () => {
    const otherTenant = 'delivery-b';
    const memberId = 'preparation-erased-member';
    const email = 'preparation-erased@example.test';
    await addMember(memberId, email);
    await fixture.db.update(members).set({ deletedAt: DELIVERY_NOW }).where(and(eq(members.tenantId, tenantId), eq(members.id, memberId)));
    await fixture.db.insert(members).values({ id: memberId, userId: memberId, tenantId: otherTenant, email, createdAt: DELIVERY_NOW, deletedAt: DELIVERY_NOW });
    const activeId = 'preparation-active';
    const ownErasedId = 'preparation-erased-a';
    const otherErasedId = 'preparation-erased-b';
    await fixture.db.insert(campaignSends).values([
      { id: activeId, tenantId, email: 'preparation-active@example.test' },
      { id: ownErasedId, tenantId, email, ownerMemberId: memberId },
      { id: otherErasedId, tenantId: otherTenant, email, ownerMemberId: memberId },
    ].map<typeof campaignSends.$inferInsert>((send) => ({
      ...send, source: 'api', status: 'pending', subject: 'Original subject', createdAt: DELIVERY_NOW, ownerRecordedAt: DELIVERY_NOW,
    })));
    const storedSend = (id: string) => fixture.db.query.campaignSends.findFirst({ where: eq(campaignSends.id, id) });
    const ownErased = await storedSend(ownErasedId);
    const otherErased = await storedSend(otherErasedId);
    const preparation = { subject: 'Prepared subject', unsubscribeTokenId: 'preparation-token' };

    const rendered = (refId: string): EmailEvent => ({ id: `rendered:${refId}`, tenantId, refId, mailKind: 'marketing', type: 'rendered', meta: null, occurredAt: DELIVERY_NOW, createdAt: DELIVERY_NOW });
    await fixture.deps.sends.recordPreparation(tenantId, activeId, preparation, [rendered(activeId)]);
    expect(await storedSend(activeId)).toMatchObject(preparation);
    expect(await storedSend(otherErasedId)).toEqual(otherErased);
    await fixture.deps.sends.recordPreparation(tenantId, ownErasedId, preparation, [rendered(ownErasedId)]);
    expect(await storedSend(ownErasedId)).toEqual(ownErased);
    const missingId = 'preparation-missing';
    await fixture.deps.sends.recordPreparation(tenantId, missingId, preparation, [rendered(missingId)]);
    const events = (id: string) => fixture.deps.events.listByRef(tenantId, 'marketing', id);
    expect(await Promise.all([events(activeId), events(ownErasedId), events(missingId)])).toEqual([[rendered(activeId)], [], []]);
    await fixture.deps.sends.recordPreparation(tenantId, activeId, { unsubscribeTokenId: 'replacement-token' });
    expect(await storedSend(activeId)).toMatchObject({ subject: preparation.subject, unsubscribeTokenId: 'replacement-token' });
  });

  it('keeps another workspace’s sends and refund subjects independent of erasure', async () => {
    const otherTenant = 'delivery-b';
    const memberId = 'isolated-buyer';
    const address = 'isolated-buyer@example.test';
    const otherAddress = 'isolated-other-buyer@example.test';
    await addMember(memberId, address);
    await fixture.db.insert(members).values({ id: memberId, userId: memberId, tenantId: otherTenant, email: otherAddress, createdAt: DELIVERY_NOW });

    const orderRows = [{ tenantId, id: 'isolated-order' }, { tenantId: otherTenant, id: 'other-isolated-order' }];
    await fixture.db.insert(products).values(orderRows.map<typeof products.$inferInsert>((order) => ({
      id: `product-${order.id}`, tenantId: order.tenantId, type: 'physical', title: 'Printed item', description: '', slug: order.id,
      priceCents: 1000, currency: 'PLN', published: true, createdAt: DELIVERY_NOW,
    })));
    await fixture.db.insert(orders).values(orderRows.map<typeof orders.$inferInsert>((order) => ({
      ...order, memberId, productId: `product-${order.id}`, kind: 'one_time', status: 'paid',
      amountCents: 1000, currency: 'PLN', provider: 'simulated', createdAt: DELIVERY_NOW,
    })));
    await fixture.db.insert(orderStaffRefunds).values([
      { id: 'isolated-refundable', tenantId, orderId: 'isolated-order', status: 'succeeded' as const },
      { id: 'isolated-refund', tenantId, orderId: 'isolated-order', status: 'pending' as const },
      { id: 'other-isolated-refund', tenantId: otherTenant, orderId: 'other-isolated-order', status: 'succeeded' as const },
    ].map<typeof orderStaffRefunds.$inferInsert>((refund) => ({
      ...refund, amountCents: 1000, currency: 'PLN', paymentIntentId: `intent-${refund.id}`,
      kind: 'remainder', requestKey: `request-${refund.id}`, idempotencyKey: `once-${refund.id}`,
      requestedByUserId: 'staff', requestedByEmail: 'staff@example.test', createdAt: DELIVERY_NOW, updatedAt: DELIVERY_NOW,
    })));

    const refundSends = [
      { id: 'order-refund-issued:isolated-refundable', tenantId, to: address, subject: 'Buyer refund' },
      { id: 'order-refund-issued:isolated-refund', tenantId: otherTenant, to: otherAddress, subject: 'Separate notice' },
      { id: 'order-refund-issued:other-isolated-refund', tenantId: otherTenant, to: otherAddress, subject: 'Other buyer refund' },
    ];
    await fixture.db.insert(emailOutbox).values(refundSends.map<typeof emailOutbox.$inferInsert>(({ subject, ...send }) => ({
      ...send, kind: 'm2m-transactional', sourceApp: 'staff-refunds', payload: { kind: 'm2m-transactional', subject, text: 'Refund' },
      status: 'sent', nextAttemptAt: DELIVERY_NOW, createdAt: DELIVERY_NOW, sentAt: DELIVERY_NOW,
    })));
    await fixture.db.insert(campaignSends).values({
      id: 'other-isolated-campaign', tenantId: otherTenant, memberId, email: otherAddress,
      source: 'api', subject: 'Other campaign', status: 'sent', createdAt: DELIVERY_NOW, sentAt: DELIVERY_NOW,
    });

    const tombstone = memberTombstone(memberId);
    expect(await createMemberErasureRepository(fixture.db, fixture.deps.hmac).pseudonymize(tenantId, {
      memberId, deletedAt: DELIVERY_NOW, tombstoneEmail: tombstone.email,
      severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
    })).not.toBeNull();

    const ownId = 'order-refund-issued:isolated-refundable';
    const [ownSend] = await fixture.db.select({ payload: emailOutbox.payload }).from(emailOutbox)
      .where(and(eq(emailOutbox.tenantId, tenantId), eq(emailOutbox.id, ownId)));
    expect(ownSend?.payload).toMatchObject({ subject: 'm2m-transactional' });
    expect(directoryValue(await detail('transactional', ownId)).send).toMatchObject({ subjectRedacted: true });

    for (const { id, subject } of refundSends.filter((send) => send.tenantId === otherTenant)) {
      const [stored] = await fixture.db.select({ payload: emailOutbox.payload }).from(emailOutbox)
        .where(and(eq(emailOutbox.tenantId, otherTenant), eq(emailOutbox.id, id)));
      expect(stored?.payload).toMatchObject({ subject });
      const send = directoryValue(await detail('transactional', id, undefined, otherTenant)).send;
      expect(send.subject).toBe(subject);
      expect(send).not.toHaveProperty('subjectRedacted');
    }
    expect((await list({ recipient: otherAddress }, otherTenant)).sends.map(({ subject, subjectRedacted }) => [subject, subjectRedacted])).toEqual([
      ['Other buyer refund', undefined], ['Separate notice', undefined], ['Other campaign', undefined],
    ]);
  });
});
