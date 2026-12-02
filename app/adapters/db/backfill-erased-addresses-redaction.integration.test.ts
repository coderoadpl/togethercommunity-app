import { afterAll, beforeAll, expect, it } from 'vitest';

import { createContentHash } from '../crypto/content-hash.js';
import { createEmailHmac } from '../crypto/email-hmac.js';
import { createEmailSendRepository } from './email-sends.js';
import { campaignSends, emailEvents, emailOutbox, erasedMemberImports, marketingContacts, marketingDirectoryEvents, marketingSnsInbox, members, orders, orderStaffRefunds, platformAuditEvents, products, suppressions, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';
import { readStoredMarketingSesEvents } from '#core/domain/marketing-sns-erasure.js';
import { backfillAllChunks, backfillDeps } from './backfill-erased-addresses-test-fixture.js';

const key = Buffer.alloc(32, 7).toString('base64');
const hmac = createEmailHmac(key);
const tenantId = 'backfill';
const otherTenant = 'alternate-workspace';
const address = 'reused@example.test';
const separateAddress = 'former-contact@example.test';
const sourceOnlyAddress = 'editable-source@example.test';
const before = '2026-10-01T12:00:00.000Z';
const erased = '2026-10-02T12:00:00.000Z';
const after = '2026-10-03T12:00:00.000Z';
const rearchive = '2026-10-04T12:00:00.000Z';
const importedPlaceholder = 'deleted-import@anonymized.invalid';
const importedPlaceholderHmac = hmac.compute(tenantId, importedPlaceholder);
const emailHmac = hmac.compute(tenantId, address);
const eventContactHmac = hmac.compute(tenantId, separateAddress);
const legacyAddress = 'legacy@example.test';
const legacyPlaceholder = 'deleted-legacy@anonymized.invalid';
const legacyContactHmac = hmac.compute(tenantId, legacyAddress);
const holderRefundNoticeId = 'order-refund-issued:holder-refund';
const sourceOnlyHmac = hmac.compute(tenantId, sourceOnlyAddress);
const suppressionOnlyHmac = hmac.compute(tenantId, 'block@example.test');
const delivery = { rawProviderPayload: { delivery: { timestamp: after, recipients: [address] }, mail: { commonHeaders: { to: ['Recipient'] } } } };
const scrubbedDelivery = { rawProviderPayload: { delivery: { timestamp: after }, mail: {} } };
let database: Awaited<ReturnType<typeof createTestDatabase>>;

const block = (id: string, key: string, email: string, overrides?: Partial<typeof suppressions.$inferInsert>): typeof suppressions.$inferInsert => ({
  id, tenantId, emailHmac: key, email, reason: 'manual', sourceRef: 'Staff note', meta: { address: email }, createdAt: before, ...overrides,
});
const contact = (id: string, email: string, key: string, source = 'import'): typeof marketingContacts.$inferInsert => ({
  id, tenantId, email, emailHmac: key, source, createdAt: before, updatedAt: erased,
});
const send = (id: string, email: string, overrides?: Partial<typeof campaignSends.$inferInsert>): typeof campaignSends.$inferInsert => ({
  id, tenantId, email, source: 'api', subject: 'News', status: 'sent', sesMessageId: `${id}-ses`, sentAt: before, createdAt: before, ...overrides,
});
const receipt = (
  id: string, recipients: string[], messageId = id, workspace = tenantId, unsignedFields: Record<string, unknown> = {},
): typeof marketingSnsInbox.$inferInsert => {
  const message = JSON.stringify({ eventType: 'Complaint', mail: { messageId, destination: recipients, commonHeaders: { to: recipients } },
    complaint: { timestamp: after, complaintFeedbackType: 'abuse', complainedRecipients: [{ emailAddress: recipients[0] }] } });
  const rawBody = JSON.stringify({ Type: 'Notification', MessageId: id, TopicArn: 'topic', Timestamp: after, Message: message, ...unsignedFields });
  return { id, tenantId: workspace, topicArn: 'topic', snsMessageId: id, messageType: 'Notification', rawBody, bodySha256: createContentHash().sha256(rawBody),
    verifiedAt: after, receivedAt: after, status: 'pending', nextAttemptAt: after };
};

const unsignedReceipts = [
  { unsignedRecipient: address }, { SubscribeURL: { recipient: address } }, { SubscribeURL: null, unsignedRecipient: address },
].map((fields, index) => {
  const id = `unsigned-${index}`;
  return { signed: receipt(id, [sourceOnlyAddress]), legacy: receipt(id, [sourceOnlyAddress], id, tenantId, fields) };
});

beforeAll(async () => {
  database = await createTestDatabase('together_address_backfill', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
  const db = database.db;
  await db.insert(tenants).values([tenantId, otherTenant].map((id) => ({ id, slug: id, name: 'Example', createdAt: before })));
  await db.insert(members).values([
    { id: 'former', tenantId, userId: 'deleted:former', email: 'deleted-former@anonymized.invalid', deletedAt: erased, createdAt: before },
    { id: 'holder', tenantId, userId: 'holder-user', email: address, createdAt: before },
  ]);
  await db.insert(erasedMemberImports).values([
    { tenantId, memberId: 'former', emailHmac, erasedAt: erased },
    { tenantId: otherTenant, memberId: 'former-elsewhere', emailHmac, erasedAt: erased },
    ...Array.from({ length: 101 }, (_, index) => ({ tenantId, memberId: `padding-${index}`, emailHmac: `8${String(index).padStart(63, '0')}`, erasedAt: erased })),
  ]);
  await db.insert(products).values({ id: 'product', tenantId, type: 'physical', title: 'Item', description: '', slug: 'item',
    priceCents: 1000, currency: 'PLN', published: true, createdAt: before });
  await db.insert(orders).values({ id: 'holder-order', tenantId, memberId: 'holder', productId: 'product',
    kind: 'one_time', status: 'paid', amountCents: 1000, currency: 'PLN', provider: 'simulated', createdAt: before });
  await db.insert(orderStaffRefunds).values({ id: 'holder-refund', tenantId, orderId: 'holder-order', paymentIntentId: 'holder-intent',
    amountCents: 1000, currency: 'PLN', kind: 'remainder', requestKey: 'holder-refund-request', idempotencyKey: 'holder-refund-once',
    status: 'succeeded', requestedByUserId: 'staff', requestedByEmail: 'staff@example.test', createdAt: before, updatedAt: before });
  await db.insert(marketingContacts).values([
    contact('event-contact', 'event-placeholder@example.invalid', eventContactHmac),
    { ...contact('former-contact', 'deleted-former@anonymized.invalid', emailHmac), archivedAt: rearchive, updatedAt: rearchive },
    contact('imported-placeholder', importedPlaceholder, importedPlaceholderHmac),
    contact('legacy-contact', legacyPlaceholder, legacyContactHmac),
    contact('source-only', sourceOnlyAddress, sourceOnlyHmac, 'erasure'),
  ]);
  await db.insert(marketingDirectoryEvents).values({ id: 'erased-contact-event', tenantId, subjectKind: 'contact', subjectId: 'event-contact',
    sequence: 1, type: 'contact_erased', actor: 'member_erasure', payload: {}, occurredAt: erased, createdAt: erased });
  await db.insert(suppressions).values([
    block('replaced-erasure', emailHmac, address, { reason: 'erasure', sourceRef: 'former', createdAt: erased, liftedAt: after, liftedBy: 'system:erasure' }),
    block('holder-complaint', emailHmac, address, { reason: 'complaint', sourceRef: 'holder-send', createdAt: after }),
    block('lifted-manual', emailHmac, address, { liftedAt: erased, liftedBy: 'staff' }),
    block('event-contact-block', eventContactHmac, separateAddress, { email: null, meta: null }),
    block('legacy-contact-block', legacyContactHmac, 'legacy@example.test'),
    block('suppression-evidence', suppressionOnlyHmac, 'block@example.test', { reason: 'erasure', sourceRef: null, createdAt: erased }),
    block('imported-placeholder-block', importedPlaceholderHmac, importedPlaceholder),
    block('source-only-block', sourceOnlyHmac, sourceOnlyAddress),
    block('other-workspace-block', emailHmac, address, { tenantId: otherTenant }),
  ]);
  await db.insert(campaignSends).values([
    send('former-send', 'deleted-former@anonymized.invalid'),
    send('holder-send', address, { memberId: 'holder', createdAt: after, sentAt: after }),
    send('address-only-send', address, { createdAt: after, sentAt: after }),
    send('event-contact-send', 'old-address@example.test', { contactId: 'event-contact' }),
    send('former-nonplaceholder-send', 'another-address@example.test', { memberId: 'former' }),
    send('holder-historic-send', address, { memberId: 'holder' }),
    send('imported-placeholder-send', importedPlaceholder, { contactId: 'imported-placeholder' }),
    send('legacy-contact-send', 'old-legacy@example.test', { contactId: 'legacy-contact' }),
    send('legacy-placeholder-send', legacyPlaceholder, { memberId: null, contactId: null }),
    send('holder-placeholder-send', legacyPlaceholder, { memberId: 'holder', contactId: null }),
    send('source-only-send', sourceOnlyAddress, { contactId: 'source-only' }),
  ]);
  await db.insert(emailOutbox).values([
    ...[{ id: 'former-outbox', to: address, createdAt: before }, { id: 'holder-verify-outbox', to: address, createdAt: after },
      { id: 'legacy-unattributed-outbox', to: legacyAddress, createdAt: before }].map<typeof emailOutbox.$inferInsert>((row) => ({
      ...row, tenantId, kind: 'verify-email', payload: { kind: 'verify-email', language: 'en', actionUrl: 'https://example.test/verify' },
      status: 'sent', nextAttemptAt: row.createdAt,
    })),
    { id: 'holder-sold-out-outbox', tenantId, kind: 'order-sold-out-refund', to: address,
      payload: { kind: 'order-sold-out-refund', orderId: 'holder-order', language: 'en', tenantName: 'Example',
        amountCents: 1000, currency: 'PLN', productTitles: ['Item'], shopUrl: 'https://example.test/' },
      status: 'sent', nextAttemptAt: before, createdAt: before },
    { id: holderRefundNoticeId, tenantId, kind: 'm2m-transactional', sourceApp: 'staff-refunds', to: address,
      payload: { kind: 'm2m-transactional', subject: 'Refund update', html: '<p>Refund</p>' },
      status: 'sent', nextAttemptAt: before, createdAt: before },
  ]);
  await db.insert(emailEvents).values(['former-send', 'holder-send', 'event-contact-send', 'source-only-send', 'former-outbox',
    'former-nonplaceholder-send', 'holder-historic-send', 'imported-placeholder-send', 'legacy-contact-send', 'holder-verify-outbox',
    'legacy-unattributed-outbox', 'holder-sold-out-outbox', 'legacy-placeholder-send', 'holder-placeholder-send', holderRefundNoticeId].map<typeof emailEvents.$inferInsert>((id) => ({
    id: `${id}-event`, tenantId, mailKind: id.endsWith('outbox') || id === holderRefundNoticeId ? 'transactional' : 'marketing', refId: id,
    type: 'delivered', meta: id === 'legacy-placeholder-send' ? { rawProviderPayload: { ...delivery.rawProviderPayload,
      delivery: { timestamp: after, recipients: [legacyAddress] } } } : delivery, occurredAt: after, createdAt: after,
  })));
  await db.insert(marketingSnsInbox).values([
    receipt('by-send', ['previous@example.test'], 'former-send-ses'),
    receipt('by-recipients', [address, separateAddress], 'address-only-send-ses'),
    receipt('unrelated', [sourceOnlyAddress]),
    receipt('other-receipt', [address], 'other-ses', otherTenant),
    ...unsignedReceipts.map(({ legacy }) => legacy),
  ]);
}, 60000);
afterAll(async () => { await database?.close(); });


const run = (apply: boolean, workspace?: string) => backfillAllChunks(backfillDeps(database.db, hmac, rearchive), apply, workspace);
const snapshot = async () => ({
  blocks: await database.db.query.suppressions.findMany({ orderBy: suppressions.id }),
  events: await database.db.query.emailEvents.findMany({ orderBy: emailEvents.id }),
  receipts: await database.db.query.marketingSnsInbox.findMany({ orderBy: marketingSnsInbox.id }),
});

it('previews and applies the same tenant-scoped redactions without removing a live block or touching a live send', async () => {
  const seeded = await snapshot();
  const preview = await run(false, tenantId);
  expect(preview).toEqual({ mode: 'dry-run', tenants: 1, unverifiedTenantIds: [], addressKeys: 105, suppressionsToScrub: 6, receiptsToScrub: 5, eventsToScrub: 6, receiptsDeferred: 0, written: 0 });
  expect(await snapshot()).toEqual(seeded);
  expect(await database.db.select().from(platformAuditEvents)).toEqual([]);
  expect(await run(true, tenantId)).toEqual({ ...preview, mode: 'apply', written: 17 });
  const audit = await database.db.select().from(platformAuditEvents);
  expect(audit).toHaveLength(10);
  expect(audit.find(({ detail }) => detail?.includes('phase=inbox page=true'))).toMatchObject({
    actorUserId: 'operator-secret', action: 'erasure-backfill', status: 'succeeded',
    detail: expect.stringContaining(`tenant=${tenantId} phase=inbox page=true receipts=5`),
  });
  expect(JSON.stringify(audit)).not.toMatch(/@example.test|former-send|former-contact/);
  expect(JSON.stringify(audit)).not.toContain(emailHmac);
  const result = await snapshot();
  const findBlock = (id: string) => result.blocks.find((row) => row.id === id);
  expect(findBlock('holder-complaint')).toMatchObject({ email: null, meta: null, emailHmac, reason: 'complaint', sourceRef: 'holder-send', liftedAt: null });
  expect(findBlock('replaced-erasure')).toMatchObject({ email: null, meta: null, reason: 'erasure', sourceRef: 'former', liftedBy: 'system:erasure' });
  for (const id of ['lifted-manual', 'event-contact-block', 'legacy-contact-block']) expect(findBlock(id)).toMatchObject({ email: null, meta: null, sourceRef: null });
  for (const id of ['source-only-block', 'other-workspace-block', 'imported-placeholder-block']) expect(findBlock(id)).toEqual(seeded.blocks.find((row) => row.id === id));
  expect(await createEmailSendRepository(database.db, hmac).findById(tenantId, 'marketing', 'holder-send')).toMatchObject({ subject: 'News', recipient: address });
  for (const id of ['former-send', 'event-contact-send', 'former-outbox', 'former-nonplaceholder-send', 'legacy-contact-send', 'legacy-placeholder-send']) expect(result.events.find((row) => row.refId === id)?.meta).toEqual(scrubbedDelivery);
  for (const id of ['holder-send', 'source-only-send', 'holder-historic-send', 'imported-placeholder-send', 'holder-verify-outbox', 'legacy-unattributed-outbox', 'holder-sold-out-outbox', 'holder-placeholder-send', holderRefundNoticeId]) expect(result.events.find((row) => row.refId === id)?.meta).toEqual(delivery);
  for (const id of ['by-send', 'by-recipients']) {
    const row = result.receipts.find((value) => value.id === id);
    expect(row?.rawBody).not.toContain('@example.test');
    expect(row?.bodySha256).toBe(seeded.receipts.find((value) => value.id === id)?.bodySha256);
    expect(readStoredMarketingSesEvents(row?.rawBody ?? null, 'topic')[0]).toMatchObject({ kind: 'complaint', recipientHmac: id === 'by-recipients' ? emailHmac : hmac.compute(tenantId, 'previous@example.test') });
  }
  for (const { signed } of unsignedReceipts) {
    const row = result.receipts.find(({ id }) => id === signed.id);
    expect(row).toMatchObject({ rawBody: signed.rawBody, bodySha256: signed.bodySha256 });
    expect(readStoredMarketingSesEvents(row?.rawBody ?? null, 'topic')).toMatchObject([{ kind: 'complaint', recipient: sourceOnlyAddress }]);
  }
  for (const id of ['unrelated', 'other-receipt']) expect(result.receipts.find((row) => row.id === id)).toEqual(seeded.receipts.find((row) => row.id === id));
  expect(await run(true, tenantId)).toEqual({ ...preview, mode: 'apply', suppressionsToScrub: 0, receiptsToScrub: 0, eventsToScrub: 0, written: 0 });
  expect(await snapshot()).toEqual(result);
}, 60000);

it('includes every workspace without a filter', async () => {
  expect(await run(false)).toMatchObject({ mode: 'dry-run', tenants: 2, unverifiedTenantIds: [otherTenant], addressKeys: 106, written: 0 });
}, 60000);
