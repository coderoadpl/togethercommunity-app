import { withWorkspaceEmailTransport } from '#core/server/testing/email-transport-fake.js';
import { and, eq, exists, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { DELETED_MEMBER_DISPLAY, memberTombstone, REDACTED_EMAIL_RECIPIENT, renderEmailOutboxPayload, type EmailOutboxPayload } from '#core/domain/index.js';
import { exportEmailSends, getEmailSend, listMemberEmailSends, listMemberTimeline, sendMarketingMessages } from '#core/server/index.js';

import { createConsentEvidenceRetentionRepository } from './consent-evidence-retention.js';
import { createEmailEventRepository } from './email-events.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { markOwnerSendsRedacted, markSendsByAddressOrConsent } from './email-send-erasure.js';
import { sendBuyerOrders } from './email-send-ownership.js';
import { createEmailSendRepository } from './email-sends.js';
import { directoryValue } from './marketing-contact-test-fixture.js';
import { createDeliveryFixture, deliveryCtx, DELIVERY_NOW } from './marketing-delivery-test-fixture.js';
import { createMemberEventRepository } from './member-events.js';
import { createCourseLessonRepository, createCourseRepository, createMemberErasureRepository, createMemberRepository } from './repositories.js';
import { campaignSends, emailEvents, emailOutbox, erasedMemberImports, marketingConsents, marketingContacts, memberEvents, members, suppressions, user } from './schema.js';

const tenantId = 'delivery-a';
const at = DELIVERY_NOW;
const deletedAt = '2026-09-09T11:00:00.000Z';
const receipt = { kind: 'm2m-transactional', subject: 'Private receipt subject', text: 'Receipt contents' } as const;
let fixture: Awaited<ReturnType<typeof createDeliveryFixture>>;

beforeAll(async () => { fixture = await createDeliveryFixture(); }, 60000);
afterAll(async () => { await fixture?.close(); });

const addMember = async (id: string, email: string) => {
  await fixture.db.insert(user).values({ id, email: `${id}@auth.example.test`, name: 'Member' });
  await fixture.db.insert(members).values({ id, userId: id, tenantId, email, createdAt: at });
};
const erase = async (memberId: string) => {
  const tombstone = memberTombstone(memberId);
  expect(await createMemberErasureRepository(fixture.db, fixture.deps.hmac).pseudonymize(tenantId, {
    memberId, deletedAt, tombstoneEmail: tombstone.email, severedUserId: tombstone.userId, postAuthorDisplay: DELETED_MEMBER_DISPLAY,
  })).not.toBeNull();
};
const enqueue = async (id: string, to: string, owner: string | null, payload: EmailOutboxPayload = receipt, scope = tenantId) => {
  expect((await createEmailOutboxRepository(fixture.db).enqueue({ id, to, tenantId: scope, payload, now: at,
    owner: owner === null ? { addressHmac: fixture.deps.hmac.compute(scope, to) } : { memberId: owner, contactId: null },
  })).ok).toBe(true);
};
const markSent = async (id: string) => {
  expect(await createEmailOutboxRepository(fixture.db).markSent({ id, sentAt: deletedAt, sesMessageId: `ses-${id}`, transport: 'platform', runId: 'run' })).toMatchObject({ ok: true });
};
const sends = () => createEmailSendRepository(fixture.db, fixture.deps.hmac);
const timeline = async (memberId: string) => directoryValue(await listMemberTimeline(deliveryCtx(), { memberId }, {
  members: createMemberRepository(fixture.db), memberEvents: createMemberEventRepository(fixture.db),
  products: { findByIds: async () => [] }, courses: createCourseRepository(fixture.db), lessons: createCourseLessonRepository(fixture.db),
}));

it('attributes an accepted buyer notice to its recorded owner after the recipient address changes hands', async () => {
  const email = 'buyer-before@example.test';
  const newEmail = 'buyer-after@example.test';
  const id = 'order-refund-issued:address-reassigned';
  await addMember('buyer-first', email);
  await enqueue(id, email, 'buyer-first');
  await fixture.db.update(members).set({ email: newEmail }).where(and(eq(members.tenantId, tenantId), eq(members.id, 'buyer-first')));
  await addMember('buyer-next', email);
  await markSent(id);
  expect(await timeline('buyer-first')).toMatchObject([{ type: 'email-sent', payload: { sendId: id, subject: receipt.subject } }]);
  expect(await timeline('buyer-next')).toEqual([]);
  expect(await sends().listForMember(tenantId, { memberId: 'buyer-first', email: newEmail })).toMatchObject([{ id, subject: receipt.subject }]);
  expect(await sends().listForMember(tenantId, { memberId: 'buyer-next', email })).toEqual([]);
  expect(await sends().findById(tenantId, 'transactional', id, { memberId: 'buyer-next' })).toBeNull();
  await erase('buyer-first');
  expect(await timeline('buyer-first')).toMatchObject([{ type: 'email-sent', payload: { subject: receipt.kind, subjectRedacted: true } }]);
  expect(await sends().findById(tenantId, 'transactional', id, { memberId: 'buyer-first' })).toMatchObject({ subjectRedacted: true, recipient: REDACTED_EMAIL_RECIPIENT });
  expect(await sends().listForMember(tenantId, { memberId: 'buyer-first', email: newEmail })).toMatchObject([{ id, recipient: REDACTED_EMAIL_RECIPIENT }]);
});

it('redacts list, detail, CSV and a contact-only send without marking a different tenant', async () => {
  const email = 'erase-owned@example.test';
  const id = 'owned-erasure';
  await fixture.db.insert(marketingContacts).values({ id: 'owned-contact', tenantId, email, emailHmac: fixture.deps.hmac.compute(tenantId, email), createdAt: at, updatedAt: at });
  await enqueue(id, email, null);
  await addMember('erase-owned', email);
  await fixture.db.insert(members).values({ id: 'erase-owned', userId: 'erase-owned', tenantId: 'delivery-b', email, createdAt: at });
  await enqueue('owned-other-tenant', email, 'erase-owned', receipt, 'delivery-b');
  await fixture.db.update(emailOutbox).set({ lastError: 'Private diagnostic' }).where(eq(emailOutbox.id, id));
  await fixture.db.insert(emailEvents).values({ id: 'private-bounce', tenantId, refId: id, mailKind: 'transactional', type: 'failed', meta: { error: 'Private diagnostic' }, occurredAt: at, createdAt: at });
  await erase('erase-owned');
  expect(await fixture.db.select({ redactedAt: emailOutbox.redactedAt }).from(emailOutbox).where(eq(emailOutbox.id, 'owned-other-tenant'))).toEqual([{ redactedAt: null }]);
  expect(await sends().listByEmailAcrossKinds(tenantId, email)).toMatchObject([{ id, subject: receipt.kind, subjectRedacted: true, failureMessage: null }]);
  expect((await sends().listPage(tenantId, { contactId: 'owned-contact', limit: 25 })).sends).toMatchObject([{ id, subjectRedacted: true, recipient: REDACTED_EMAIL_RECIPIENT }]);
  expect(await sends().findById(tenantId, 'transactional', id, { contactId: 'owned-contact' })).toBeNull();
  const detail = directoryValue(await getEmailSend(deliveryCtx(), { kind: 'transactional', id }, { sends: sends(), events: createEmailEventRepository(fixture.db) }));
  expect(detail.send).toMatchObject({ subjectRedacted: true });
  expect(JSON.stringify(detail)).not.toContain('Private diagnostic');
  const csv = directoryValue(await exportEmailSends(deliveryCtx(), { format: 'csv', recipient: email }, { sends: sends() }));
  expect(csv.content).toContain(receipt.kind);
  expect(csv.content).not.toContain(receipt.subject);
});

it('scrubs delivery payloads and neutralizes the stored subject of cancelled mail', async () => {
  const email = 'erase-queued@example.test';
  const owner = 'erase-queued';
  await addMember(owner, email);
  const address = { name: 'Recipient', line1: 'First line', line2: 'Second line', postalCode: '12345', city: 'Example', country: 'PL' };
  const delivery = { method: 'ship', pickupPoint: null, address };
  const purchase = {
    kind: 'welcome-sign-in', language: 'en', tenantName: 'Example', actionUrl: 'https://example.test/action', productType: 'physical',
    purchase: { orderNumber: 'queued-order', verificationUrl: 'https://example.test/order', qrImageUrl: 'https://example.test/qr', lines: ['Printed item'], delivery,
      personalizations: [{ name: 'Dedication', text: 'Private text', condition: null }],
    },
  } as const;
  const queued: EmailOutboxPayload = { ...purchase, purchase: { ...purchase.purchase, lines: [...purchase.purchase.lines], personalizations: [...purchase.purchase.personalizations] } };
  const shipment = { kind: 'order-shipped', language: 'en', tenantName: 'Example', shipment: { orderNumber: 'queued-order', items: ['Printed item'], delivery, carrier: 'other', trackingNumber: 'tracking', trackingUrl: null } } as const;
  const sending: EmailOutboxPayload = { ...shipment, shipment: { ...shipment.shipment, items: [...shipment.shipment.items] } };
  await enqueue('scrub-queued', email, owner, queued);
  await enqueue('scrub-sending', email, owner, sending);
  await enqueue('scrub-failed', email, owner);
  await fixture.db.update(emailOutbox).set({ status: 'sending', attempts: 1 }).where(eq(emailOutbox.id, 'scrub-sending'));
  await fixture.db.update(emailOutbox).set({ status: 'failed', attempts: 2 }).where(eq(emailOutbox.id, 'scrub-failed'));
  await erase(owner);
  const rows = await fixture.db.select().from(emailOutbox).where(inArray(emailOutbox.id, ['scrub-queued', 'scrub-sending', 'scrub-failed']));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const scrubbedDelivery = { ...delivery, address: { ...address, name: DELETED_MEMBER_DISPLAY, line1: DELETED_MEMBER_DISPLAY, line2: null } };
  expect(byId.get('scrub-queued')).toMatchObject({ status: 'failed', attempts: 2147483647, to: email, redactedAt: expect.any(String) });
  expect(byId.get('scrub-queued')?.payload).toEqual({ ...queued, purchase: { ...purchase.purchase, delivery: scrubbedDelivery, personalizations: [{ ...purchase.purchase.personalizations[0], text: DELETED_MEMBER_DISPLAY }] } });
  expect(byId.get('scrub-sending')).toMatchObject({ status: 'sending', attempts: 1, to: email, redactedAt: expect.any(String) });
  expect(byId.get('scrub-sending')?.payload).toEqual({ ...sending, shipment: { ...shipment.shipment, delivery: scrubbedDelivery } });
  expect(byId.get('scrub-failed')).toMatchObject({ status: 'failed', attempts: 2147483647, to: email, redactedAt: expect.any(String), payload: { ...receipt, subject: receipt.kind } });
  expect(renderEmailOutboxPayload(byId.get('scrub-queued')?.payload)).toMatchObject({ success: true });
  await markSent('scrub-sending');
  const event = await fixture.db.query.memberEvents.findFirst({ where: and(eq(memberEvents.tenantId, tenantId), eq(memberEvents.memberId, owner)) });
  expect(event).toMatchObject({ type: 'email-sent', payload: { sendId: 'scrub-sending', subject: sending.kind } });
});

it('uses erased owner state without a marker and masks legacy sends and timeline events only in person views', async () => {
  const email = 'rollback-owned@example.test';
  await addMember('rollback-owner', email);
  await enqueue('rollback-owned', email, 'rollback-owner');
  await fixture.db.update(members).set({ deletedAt, email: memberTombstone('rollback-owner').email }).where(and(eq(members.tenantId, tenantId), eq(members.id, 'rollback-owner')));
  expect(await sends().findById(tenantId, 'transactional', 'rollback-owned')).toMatchObject({ subjectRedacted: true });
  await markSent('rollback-owned');
  expect(await timeline('rollback-owner')).toMatchObject([{ payload: { subject: receipt.kind, subjectRedacted: true } }]);
  await addMember('rollback-next', email);
  await fixture.db.insert(emailOutbox).values({ id: 'legacy-view', tenantId, to: email, kind: receipt.kind, payload: receipt, createdAt: at, nextAttemptAt: at, lastError: 'Private diagnostic' });
  await fixture.db.insert(memberEvents).values([
    { id: 'legacy-event', tenantId, memberId: 'rollback-next', type: 'email-sent', occurredAt: at, payload: { sendId: 'legacy-view', mailKind: 'transactional', source: receipt.kind, subject: receipt.subject, transport: 'platform' } },
    { id: 'rollback-misattribution', tenantId, memberId: 'rollback-next', type: 'email-sent', occurredAt: at, payload: { sendId: 'rollback-owned', mailKind: 'transactional', source: receipt.kind, subject: receipt.subject, transport: 'platform' } },
  ]);
  expect(await sends().listForMember(tenantId, { memberId: 'rollback-next', email })).toMatchObject([{ id: 'legacy-view', subject: receipt.kind, subjectRedacted: true, failureMessage: null }]);
  expect(await sends().findById(tenantId, 'transactional', 'legacy-view')).toMatchObject({ subject: receipt.subject });
  expect(await timeline('rollback-next')).toMatchObject([{ payload: { sendId: 'legacy-view', subject: receipt.kind, subjectRedacted: true } }]);
});

it('marks a marketing send with an owner supplied by its consent', async () => {
  const email = 'marketing-erasure@example.test';
  await addMember('marketing-erase', email);
  await fixture.db.insert(marketingContacts).values({ id: 'marketing-owned-contact', tenantId, email, memberId: 'marketing-erase', emailHmac: fixture.deps.hmac.compute(tenantId, email), createdAt: at, updatedAt: at });
  await fixture.consent(email, 'marketing-erase');
  expect(await sendMarketingMessages(deliveryCtx(), [{ to: email, memberId: null, campaignId: null, source: 'api', consentDefinitionId: 'consent', subject: 'Private marketing subject', bodyHtml: '<p>Message</p>', data: {} }], withWorkspaceEmailTransport(fixture.deps))).toMatchObject({ ok: true, value: [{ status: 'queued' }] });
  const row = await fixture.db.query.campaignSends.findFirst({ where: and(eq(campaignSends.tenantId, tenantId), eq(campaignSends.email, email)) });
  expect(row).toMatchObject({ memberId: null, ownerMemberId: 'marketing-erase', ownerContactId: 'marketing-owned-contact' });
  await erase('marketing-erase');
  const after = await fixture.db.query.campaignSends.findFirst({ where: and(eq(campaignSends.tenantId, tenantId), eq(campaignSends.email, email)) });
  expect(after).toMatchObject({ redactedAt: expect.any(String) });
  expect(await sends().listByEmailAcrossKinds(tenantId, email)).toMatchObject([{ subject: 'api-campaign', subjectRedacted: true }]);
});

it('looks up buyer notices by tenant and order id through an index', async () => {
  const lookup = fixture.db.select({ buyer: exists(sendBuyerOrders(fixture.db, sql`true`)) }).from(emailOutbox);
  await fixture.db.transaction(async (tx) => {
    await tx.execute(sql`set local enable_seqscan = off`);
    const plan = await tx.execute(sql`explain ${lookup}`);
    const text = JSON.stringify(plan);
    expect(text).toMatch(/Index (?:Only )?Scan using orders_tenant_id_uidx[^"]*"},\{"QUERY PLAN":"\s*Index Cond: [^"]*tenant_id = email_outbox\.tenant_id[^"]*\bid = /);
  });
});


it('keeps a new and a legacy consent-only send masked when its evidence expires', async () => {
  const email = 'expired-evidence@example.test';
  const memberId = 'expired-evidence';
  const subject = 'Private evidence subject';
  await addMember(memberId, email);
  await fixture.consent(email, memberId);
  await fixture.db.update(members).set({ email: 'new-evidence@example.test' }).where(eq(members.id, memberId));
  await erase(memberId);
  const [consent] = await fixture.db.select().from(marketingConsents).where(eq(marketingConsents.memberId, memberId));
  if (consent === undefined) throw new Error('Missing consent fixture');
  const [result] = directoryValue(await sendMarketingMessages(deliveryCtx(), [{ to: email, memberId: null, campaignId: null,
    source: 'api', consentDefinitionId: 'consent', subject, bodyHtml: '<p>Message</p>', data: {} }], withWorkspaceEmailTransport(fixture.deps)));
  if (result?.sendId == null) throw new Error('Missing send fixture');
  const ids = [result.sendId, 'legacy-evidence'] as const;
  await fixture.db.insert(campaignSends).values({ id: ids[1], tenantId, email, subject, source: 'api', status: 'sent', createdAt: at, consentRowId: consent.id });
  const before = await fixture.db.select().from(campaignSends).where(eq(campaignSends.id, result.sendId));
  expect(before).toMatchObject([{ redactedAt: expect.any(String), ownerMemberId: null, ownerContactId: null }]);
  await fixture.db.update(marketingConsents).set({ retentionStartedAt: '2000-01-01T00:00:00.000Z' }).where(eq(marketingConsents.id, consent.id));
  expect(await createConsentEvidenceRetentionRepository(fixture.db).purgeExpired(tenantId, '2001-01-01T00:00:00.000Z', {
    batchSize: 10, deadlineMs: Date.now() + 10000, now: new Date().toISOString(),
  })).toBe(1);
  expect(await fixture.deps.consents.findById(tenantId, consent.id)).toBeNull();
  for (const id of ids) {
    expect(await fixture.deps.sends.findForApi(tenantId, id, fixture.deps.hmac)).toMatchObject({ subjectRedacted: true, email: REDACTED_EMAIL_RECIPIENT });
    expect(await sends().findById(tenantId, 'marketing', id)).toMatchObject({ subjectRedacted: true, recipient: email });
  }
  const masked = ids.map((id) => expect.objectContaining({ id, subjectRedacted: true }));
  expect((await fixture.deps.sends.listPage(tenantId, { limit: 30 }, fixture.deps.hmac)).sends).toEqual(expect.arrayContaining(masked));
  expect((await fixture.deps.sends.listPage(tenantId, { email, limit: 30 }, fixture.deps.hmac)).sends).toEqual([]);
  expect((await sends().listPage(tenantId, { recipient: email, limit: 25 })).sends).toEqual(expect.arrayContaining(masked));
  expect(await sends().listByEmailAcrossKinds(tenantId, email)).toEqual(expect.arrayContaining(masked));
  const csv = directoryValue(await exportEmailSends(deliveryCtx(), { format: 'csv', recipient: email }, { sends: sends() })).content;
  expect(csv.split('"api-campaign"')).toHaveLength(3);
  expect(csv).not.toContain(subject);
  const currentMember = 'expired-evidence-current';
  const contactId = 'expired-evidence-contact';
  await addMember(currentMember, email);
  await fixture.db.insert(marketingContacts).values({ id: contactId, tenantId, memberId: currentMember, email,
    emailHmac: fixture.deps.hmac.compute(tenantId, email), createdAt: at, updatedAt: at });
  const legacy = { id: ids[1], subjectRedacted: true, recipient: REDACTED_EMAIL_RECIPIENT };
  expect((await sends().listPage(tenantId, { contactId, limit: 25 })).sends).toMatchObject([legacy]);
  expect(directoryValue(await listMemberEmailSends(deliveryCtx(), { memberId: currentMember }, {
    members: createMemberRepository(fixture.db), sends: sends(),
  })).sends).toMatchObject([legacy]);
  expect(await sends().findById(tenantId, 'marketing', ids[1], { contactId })).toBeNull();
  expect(await sends().findById(tenantId, 'marketing', ids[1], { memberId: currentMember })).toMatchObject(legacy);
  expect(await timeline(currentMember)).toEqual([]);
});

it('keeps the confirmed recipient subject when another member supplies the erased consent', async () => {
  const { db, deps } = fixture;
  const email = 'prior-consent@example.test';
  const consentOwner = 'prior-consent-owner';
  const recipient = 'prior-consent-recipient';
  const contactId = 'prior-consent-contact';
  const subject = 'Campaign subject';
  await addMember(consentOwner, email);
  await fixture.consent(email, consentOwner);
  await db.update(members).set({ email: 'prior-consent-changed@example.test' }).where(eq(members.id, consentOwner));
  await addMember(recipient, email);
  await db.insert(marketingContacts).values({ id: contactId, tenantId, memberId: recipient, email,
    emailHmac: deps.hmac.compute(tenantId, email), createdAt: at, updatedAt: at });
  const [consent] = await db.select().from(marketingConsents).where(eq(marketingConsents.memberId, consentOwner));
  if (consent === undefined) throw new Error('Missing consent fixture');
  const base = { tenantId, email, subject, source: 'api', status: 'sent', createdAt: at, consentRowId: consent.id } as const;
  const ownedId = 'prior-consent-member-send';
  const ownerlessIds = ['prior-consent-ownerless-send', 'prior-consent-contact-send'];
  await db.insert(campaignSends).values([
    { ...base, id: ownedId, memberId: recipient },
    ...ownerlessIds.map((id) => ({ ...base, id, contactId: id === 'prior-consent-contact-send' ? contactId : null })),
  ]);
  await erase(consentOwner);
  const expectSubjects = async () => {
    expect.soft(await db.query.campaignSends.findFirst({ where: eq(campaignSends.id, ownedId) })).toMatchObject({ subject, redactedAt: null });
    expect.soft(await sends().findById(tenantId, 'marketing', ownedId)).toMatchObject({ subject });
    expect.soft(await deps.sends.findForApi(tenantId, ownedId, deps.hmac)).toMatchObject({ subject });
    for (const id of ownerlessIds) expect.soft(await sends().findById(tenantId, 'marketing', id)).toMatchObject({ subjectRedacted: true });
  };
  await expectSubjects();
  await db.update(campaignSends).set({ subject, redactedAt: null }).where(inArray(campaignSends.id, [ownedId, ...ownerlessIds]));
  await expectSubjects();
  await db.update(marketingConsents).set({ retentionStartedAt: '2000-01-01T00:00:00.000Z' }).where(eq(marketingConsents.id, consent.id));
  expect(await createConsentEvidenceRetentionRepository(db).purgeExpired(tenantId, '2001-01-01T00:00:00.000Z', {
    batchSize: 10, deadlineMs: Date.now() + 10000, now: new Date().toISOString(),
  })).toBe(1);
  await expectSubjects();
});

it('sets a marker when a transactional send is enqueued for an erased recorded owner', async () => {
  const memberId = 'erased-before-enqueue';
  const email = 'erased-before-enqueue@example.test';
  await addMember(memberId, email);
  await erase(memberId);
  await enqueue(memberId, email, memberId);
  const [row] = await fixture.db.select().from(emailOutbox).where(eq(emailOutbox.id, memberId));
  expect(row).toMatchObject({ ownerMemberId: memberId, redactedAt: expect.any(String) });
});


it('keeps the current owner’s subject when a separate manual suppression skips a send to a previously erased address', async () => {
  const email = 'manual-suppression-reassigned@example.test';
  const memberId = 'manual-suppression-current';
  const subject = 'New owner’s campaign subject';
  const emailHmac = fixture.deps.hmac.compute(tenantId, email);
  await addMember(memberId, email);
  await fixture.db.insert(erasedMemberImports).values({ tenantId, memberId: 'manual-suppression-former', emailHmac, erasedAt: deletedAt });
  await fixture.db.insert(marketingContacts).values({ id: 'manual-suppression-contact', tenantId, memberId, email, emailHmac, createdAt: at, updatedAt: at });
  await fixture.consent(email, memberId);
  await fixture.deps.suppressions.record(tenantId, { id: 'independent-manual-suppression', tenantId, email, emailHmac, reason: 'manual',
    sourceRef: null, meta: null, createdAt: at, liftedAt: null, liftedBy: null });
  const [result] = directoryValue(await sendMarketingMessages(deliveryCtx(), [{ to: email, memberId: null, campaignId: null,
    source: 'api', consentDefinitionId: 'consent', subject, bodyHtml: '<p>Message</p>', data: {} }], withWorkspaceEmailTransport(fixture.deps)));
  if (result?.sendId == null) throw new Error('Missing skipped send');
  expect(result).toMatchObject({ status: 'skipped', reason: 'suppressed' });
  const [row] = await fixture.db.select().from(campaignSends).where(eq(campaignSends.id, result.sendId));
  expect(row).toMatchObject({ subject, ownerMemberId: memberId, redactedAt: null });
});


it('refuses to prepare unmarked sends proved erased by consent or a legacy tombstone address', async () => {
  const email = 'preparation-before@example.test';
  const memberId = 'preparation-erased';
  await addMember(memberId, email);
  await fixture.consent(email, memberId);
  await fixture.db.update(members).set({ email: 'preparation-after@example.test' }).where(eq(members.id, memberId));
  await erase(memberId);
  const [consent] = await fixture.db.select().from(marketingConsents).where(eq(marketingConsents.memberId, memberId));
  if (consent === undefined) throw new Error('Missing consent fixture');
  const base = { tenantId, subject: 'Existing subject', source: 'api', status: 'pending', createdAt: at } as const;
  const cases = [
    { ...base, id: 'prepare-with-consent', email, ownerRecordedAt: at, consentRowId: consent.id },
    { ...base, id: 'prepare-with-tombstone', email: memberTombstone(memberId).email },
  ];
  await fixture.db.insert(campaignSends).values(cases);
  for (const { id } of cases) {
    await fixture.deps.sends.recordPreparation(tenantId, id, { unsubscribeTokenId: 'new-token', subject: 'Private replacement' }, [{
      id: `rendered-${id}`, tenantId, refId: id, mailKind: 'marketing', type: 'rendered', meta: null, occurredAt: at, createdAt: at,
    }]);
    expect(await fixture.db.select().from(campaignSends).where(eq(campaignSends.id, id))).toMatchObject([
      { subject: base.subject, unsubscribeTokenId: null, redactedAt: null },
    ]);
    expect(await fixture.db.select().from(emailEvents).where(eq(emailEvents.refId, id))).toEqual([]);
  }
});

it('preserves recorded owners and older markers and confines marker writes to the tenant', async () => {
  const email = 'marker-scope@example.test';
  const memberId = 'marker-member';
  await addMember(memberId, email);
  const base = { tenantId, email, subject: 'Existing subject', source: 'api', status: 'sent', createdAt: at } as const;
  await fixture.db.insert(campaignSends).values([
    { ...base, id: 'marker-owned', ownerRecordedAt: at, ownerMemberId: memberId },
    { ...base, id: 'marker-address-only', ownerRecordedAt: at },
    { ...base, id: 'marker-earlier', redactedAt: at },
    { ...base, id: 'marker-other-tenant', tenantId: 'delivery-b' },
  ]);
  await fixture.db.transaction(async (tx) => {
    await markOwnerSendsRedacted(tx, tenantId, { memberId, contactIds: [], at: deletedAt });
    await markSendsByAddressOrConsent(tx, tenantId, { memberId, email: ' MARKER-SCOPE@EXAMPLE.TEST ', at: deletedAt });
  });
  const rows = await fixture.db.select().from(campaignSends).where(eq(campaignSends.email, email));
  const byId = new Map(rows.map((row) => [row.id, row]));
  expect(byId.get('marker-owned')).toMatchObject({ ownerMemberId: memberId, subject: 'marketing-campaign' });
  expect(Date.parse(byId.get('marker-owned')?.redactedAt ?? '')).toBe(Date.parse(deletedAt));
  expect(Date.parse(byId.get('marker-address-only')?.redactedAt ?? '')).toBe(Date.parse(deletedAt));
  expect(Date.parse(byId.get('marker-earlier')?.redactedAt ?? '')).toBe(Date.parse(at));
  expect(byId.get('marker-other-tenant')).toMatchObject({ redactedAt: null, subject: base.subject });
});

it('masks a transactional send with only an erasure suppression as proof', async () => {
  const email = 'transactional-proof@example.test';
  const id = 'transactional-tombstone-only';
  const emailHmac = fixture.deps.hmac.compute(tenantId, email);
  await fixture.db.insert(suppressions).values({ id, tenantId, email: null, emailHmac, reason: 'erasure', createdAt: at });
  await fixture.db.insert(emailOutbox).values({ id, tenantId, kind: receipt.kind, to: email, payload: receipt, status: 'sent',
    nextAttemptAt: at, createdAt: at, ownerRecordedAt: at });
  expect(await sends().listByEmailAcrossKinds(tenantId, email)).toMatchObject([{ id, subjectRedacted: true, subject: receipt.kind }]);
  expect(await sends().findById(tenantId, 'transactional', id)).toMatchObject({ subjectRedacted: true });
});
