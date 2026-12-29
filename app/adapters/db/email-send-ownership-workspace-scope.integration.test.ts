import { eq, sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';

import {
  buyerNoticeOrderId, campaignSendMayUseIndirectErasure, contactForConsentingMember, erasedAddressWithoutNewRelationship,
  erasedConsentRedaction, findErasedAddressHmacs, ownedSendRedaction, resolveAddressOwner, resolveConsentConfirmationOwner,
} from './email-send-ownership.js';
import {
  campaignSends, consentDefinitions, emailOutbox, erasedMemberImports, marketingConsents, marketingContacts, marketingDirectoryEvents, members,
  orders, orderStaffRefunds, products, suppressions, tenants,
} from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const at = '2026-11-28T00:00:00.000Z';
const later = '2026-11-29T00:00:00.000Z';
const memberId = 'shared-member';
const payload = { kind: 'm2m-transactional', subject: 'Your receipt', text: 'Receipt details' } as const;
let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase('together_ownership_workspace_scope', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together');
});

afterAll(async () => { await database?.close(); });

const workspacePair = async (name: string, supportEmails: { first?: string; second?: string } = {}) => {
  const pair = { first: `${name}-a`, second: `${name}-b` };
  await database.db.insert(tenants).values([
    { id: pair.first, slug: pair.first, name: 'Workspace', createdAt: at, supportEmail: supportEmails.first ?? null },
    { id: pair.second, slug: pair.second, name: 'Workspace', createdAt: at, supportEmail: supportEmails.second ?? null },
  ]);
  return pair;
};

const storeMember = async (tenantId: string, email: string, values: Partial<typeof members.$inferInsert> = {}) => {
  await database.db.insert(members).values({ id: memberId, tenantId, userId: `${tenantId}-user`, email, createdAt: at, ...values });
};

const storeContact = async (tenantId: string, email: string, linkedMemberId: string | null = null) => {
  const id = `${tenantId}-contact`;
  await database.db.insert(marketingContacts).values({ id, tenantId, memberId: linkedMemberId, email, emailHmac: id, createdAt: at, updatedAt: at });
  return id;
};

const storeOrder = async (tenantId: string) => {
  const id = `${tenantId}-order`;
  const productId = `${tenantId}-product`;
  await database.db.insert(products).values({
    id: productId, tenantId, type: 'physical', slug: productId, title: 'Printed item', description: '', priceCents: 2000, currency: 'PLN', createdAt: at,
  });
  await database.db.insert(orders).values({
    id, tenantId, memberId, productId, kind: 'one_time', provider: 'simulated', amountCents: 2000, currency: 'PLN',
    createdAt: at, status: 'paid', mode: 'live', paidAt: later,
  });
  return id;
};

const storeRefund = async (tenantId: string, orderId: string) => {
  const id = `${orderId}-refund`;
  await database.db.insert(orderStaffRefunds).values({
    id, tenantId, orderId, amountCents: 2000, currency: 'PLN', paymentIntentId: `${id}-payment`, kind: 'remainder', requestKey: id,
    idempotencyKey: id, requestedByUserId: 'staff', requestedByEmail: 'staff@example.org', createdAt: at, updatedAt: at,
  });
  return id;
};

const storeConsent = async (tenantId: string) => {
  const id = `${tenantId}-consent`;
  const documentRef = { mode: 'url', url: 'https://example.org/privacy' } as const;
  await database.db.insert(consentDefinitions).values({
    id, tenantId, key: 'newsletter', kind: 'optional_marketing', channel: 'email', documentRef, status: 'active', createdAt: at, updatedAt: at,
  });
  await database.db.insert(marketingConsents).values({
    id, tenantId, memberId, email: 'consent@example.org', definitionId: id, definitionVersion: 1, wordingSnapshot: 'Product updates',
    documentRefSnapshot: documentRef, status: 'granted', source: 'api', evidence: { collectedAt: at }, occurredAt: at,
  });
  return id;
};

const storeMessage = async (id: string, tenantId: string | null, values: Partial<typeof emailOutbox.$inferInsert> = {}) => {
  await database.db.insert(emailOutbox).values({
    id, tenantId, to: 'recipient@example.org', kind: payload.kind, payload, nextAttemptAt: at, createdAt: at, ...values,
  });
};

const storeCampaignSend = async (id: string, tenantId: string, values: Partial<typeof campaignSends.$inferInsert>) => {
  await database.db.insert(campaignSends).values({
    id, tenantId, email: 'recipient@example.org', source: 'api', subject: 'News', status: 'sent', createdAt: at, ...values,
  });
};

const forMessage = async <T>(id: string, value: SQL<T>) =>
  (await database.db.select({ value }).from(emailOutbox).where(eq(emailOutbox.id, id)))[0]?.value;

const forCampaignSend = async (id: string, value: SQL) =>
  (await database.db.select({ value: sql<boolean>`${value}` }).from(campaignSends).where(eq(campaignSends.id, id)))[0]?.value;

const storeImportedErasure = async (tenantId: string, emailHmac: string) => {
  await database.db.insert(erasedMemberImports).values({ memberId: 'erased-member', tenantId, emailHmac, erasedAt: at });
};

const storeErasureSuppression = async (tenantId: string, emailHmac: string) => {
  await database.db.insert(suppressions).values({ id: `${tenantId}-erasure`, tenantId, emailHmac, reason: 'erasure', createdAt: at });
};

const isRefused = (tenantId: string, address: string, addressHmac: string) =>
  database.db.transaction((tx) => erasedAddressWithoutNewRelationship(tx, tenantId, { address, addressHmac }));

it('reads the order of a refund notice only from the workspace of the message', async () => {
  const { first, second } = await workspacePair('refund-notice');
  await storeMember(first, 'buyer@example.org');
  const orderId = await storeOrder(first);
  const refundId = await storeRefund(first, orderId);
  const messageId = `order-refund-issued:${refundId}`;
  await storeMessage(messageId, second, { sourceApp: 'staff-refunds' });

  expect(await forMessage(messageId, buyerNoticeOrderId(database.db))).toBeNull();
  await database.db.update(emailOutbox).set({ tenantId: first }).where(eq(emailOutbox.id, messageId));
  expect(await forMessage(messageId, buyerNoticeOrderId(database.db))).toBe(orderId);
});

it('does not own an address through a contact of another workspace', async () => {
  const { first, second } = await workspacePair('address-contact');
  const email = 'address-contact@example.org';
  const contactId = await storeContact(second, email);

  expect(await resolveAddressOwner(database.db, first, email)).toEqual({ memberId: null, contactId: null });
  expect(await resolveAddressOwner(database.db, second, email)).toEqual({ memberId: null, contactId });
});

it('ignores a live holder of the consenting address in another workspace', async () => {
  const { first, second } = await workspacePair('live-holder');
  const email = 'live-holder@example.org';
  await storeMember(first, email);
  const contactId = await storeContact(first, email, memberId);
  await storeMember(second, email, { id: 'other-holder' });

  expect(await contactForConsentingMember(database.db, first, email, memberId)).toBe(contactId);
});

it('does not verify a consenting member against the same member id of another workspace', async () => {
  const { first, second } = await workspacePair('consenting-member');
  const email = 'consenting-member@example.org';
  await storeMember(first, 'changed-address@example.org');
  await storeContact(first, email, memberId);
  await storeMember(second, email);

  expect(await contactForConsentingMember(database.db, first, email, memberId)).toBeNull();
});

it('does not return a contact of another workspace for a consenting member', async () => {
  const { first, second } = await workspacePair('consenting-contact');
  const email = 'consenting-contact@example.org';
  await storeMember(first, email);
  await storeMember(second, email);
  const contactId = await storeContact(second, email, memberId);

  expect(await contactForConsentingMember(database.db, first, email, memberId)).toBeNull();
  expect(await contactForConsentingMember(database.db, second, email, memberId)).toBe(contactId);
});

it('does not own an address through a member of another workspace', async () => {
  const { first, second } = await workspacePair('address-member');
  const email = 'address-member@example.org';
  await storeMember(second, email);

  expect(await resolveAddressOwner(database.db, first, email)).toEqual({ memberId: null, contactId: null });
  expect(await resolveAddressOwner(database.db, second, email)).toEqual({ memberId, contactId: null });
});

it('does not confirm a consent owner through the same member id of another workspace', async () => {
  const { first, second } = await workspacePair('confirmation-owner');
  const email = 'confirmation-owner@example.org';
  const owner = { memberId, contactId: null };
  await storeMember(first, 'changed-confirmation@example.org');
  await storeMember(second, email);

  expect(await resolveConsentConfirmationOwner(database.db, first, email, owner)).toEqual({ memberId: null, contactId: null });
  expect(await resolveConsentConfirmationOwner(database.db, second, email, owner)).toEqual(owner);
});

it.each([
  ['an imported erasure', 'import-proof', storeImportedErasure],
  ['an erasure suppression', 'suppression-proof', storeErasureSuppression],
])('finds %s only in the workspace that recorded it', async (_label, name, storeErasure) => {
  const { first, second } = await workspacePair(name);
  const emailHmac = `${name}-hmac`;
  await storeErasure(second, emailHmac);

  expect(await findErasedAddressHmacs(database.db, first, [emailHmac])).toEqual(new Set());
  expect(await findErasedAddressHmacs(database.db, second, [emailHmac])).toEqual(new Set([emailHmac]));
});

it.each([
  ['an imported erasure', 'import-refusal', storeImportedErasure],
  ['an erasure suppression', 'suppression-refusal', storeErasureSuppression],
])('refuses an address after %s only in the workspace that recorded it', async (_label, name, storeErasure) => {
  const { first, second } = await workspacePair(name);
  const address = `${name}@example.org`;
  const emailHmac = `${name}-hmac`;
  await storeErasure(second, emailHmac);

  expect(await isRefused(first, address, emailHmac)).toBe(false);
  expect(await isRefused(second, address, emailHmac)).toBe(true);
});

it('does not accept the holder of an address in another workspace as a new relationship', async () => {
  const { first, second } = await workspacePair('relationship');
  const address = 'relationship@example.org';
  const emailHmac = 'relationship-hmac';
  await storeImportedErasure(first, emailHmac);
  await storeMember(first, 'changed-relationship@example.org');
  await storeOrder(first);
  await storeMember(second, address);

  expect(await isRefused(first, address, emailHmac)).toBe(true);
  await database.db.update(members).set({ email: address }).where(eq(members.tenantId, first));
  expect(await isRefused(first, address, emailHmac)).toBe(false);
});

it('exempts only the support address of the sending workspace', async () => {
  const address = 'support-address@example.org';
  const emailHmac = 'support-address-hmac';
  const { first, second } = await workspacePair('support-address', { first: 'other-support@example.org', second: address });
  await storeImportedErasure(first, emailHmac);
  await storeImportedErasure(second, emailHmac);

  expect(await isRefused(first, address, emailHmac)).toBe(true);
  expect(await isRefused(second, address, emailHmac)).toBe(false);
});

it('does not redact a platform message through an erased contact of a workspace', async () => {
  const { first } = await workspacePair('erased-contact');
  const contactId = await storeContact(first, 'erased-contact@example.org');
  await database.db.insert(marketingDirectoryEvents).values({
    id: 'erased-contact-event', tenantId: first, subjectKind: 'contact', subjectId: contactId, sequence: 1, type: 'contact_erased',
    actor: 'system', payload: {}, occurredAt: at, createdAt: at,
  });
  await storeMessage('workspace-contact-message', first, { ownerContactId: contactId, ownerRecordedAt: at });
  await storeMessage('platform-contact-message', null, { ownerContactId: contactId, ownerRecordedAt: at });

  expect(await forMessage('platform-contact-message', ownedSendRedaction(database.db, emailOutbox))).toBe(false);
  expect(await forMessage('workspace-contact-message', ownedSendRedaction(database.db, emailOutbox))).toBe(true);
});

it('does not treat the same member id of another workspace as a live campaign recipient', async () => {
  const { first, second } = await workspacePair('live-recipient');
  await storeMember(first, 'live-recipient@example.org', { deletedAt: at });
  await storeMember(second, 'live-recipient@example.org');
  for (const tenantId of [first, second]) await storeCampaignSend(`${tenantId}-send`, tenantId, { memberId });

  expect(await forCampaignSend(`${first}-send`, campaignSendMayUseIndirectErasure(database.db))).toBe(true);
  expect(await forCampaignSend(`${second}-send`, campaignSendMayUseIndirectErasure(database.db))).toBe(false);
});

it('does not redact a consent send because the same member id was erased in another workspace', async () => {
  const { first, second } = await workspacePair('consent-member');
  await storeMember(first, 'consent-member@example.org');
  await storeMember(second, 'consent-member@example.org', { deletedAt: at });
  for (const tenantId of [first, second]) await storeCampaignSend(`${tenantId}-send`, tenantId, { consentRowId: await storeConsent(tenantId) });

  expect(await forCampaignSend(`${first}-send`, erasedConsentRedaction(database.db))).toBe(false);
  expect(await forCampaignSend(`${second}-send`, erasedConsentRedaction(database.db))).toBe(true);
});

it('does not redact a send through a consent of another workspace', async () => {
  const { first, second } = await workspacePair('consent-row');
  await storeMember(second, 'consent-row@example.org', { deletedAt: at });
  const consentRowId = await storeConsent(second);
  for (const tenantId of [first, second]) await storeCampaignSend(`${tenantId}-send`, tenantId, { consentRowId });

  expect(await forCampaignSend(`${first}-send`, erasedConsentRedaction(database.db))).toBe(false);
  expect(await forCampaignSend(`${second}-send`, erasedConsentRedaction(database.db))).toBe(true);
});
