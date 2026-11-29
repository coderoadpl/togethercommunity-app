import { and, eq, exists, inArray, isNotNull, isNull, ne, not, notExists, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';

import { normalizeEmail } from '#core/domain/index.js';
import type { EmailHmac, EmailSendOwner } from '#core/server/ports.js';

import type { Db } from './client.js';
import { campaignSends, emailOutbox, erasedMemberImports, marketingConsents, marketingContacts, members, orders, orderStaffRefunds, suppressions } from './schema.js';

type SendTable = typeof emailOutbox | typeof campaignSends;

const refundNoticePrefix = 'order-refund-issued:';

export const buyerRefundNoticeMatch = (tenantId: string | SendTable['tenantId']) => and(
  eq(orderStaffRefunds.tenantId, tenantId),
  eq(emailOutbox.sourceApp, 'staff-refunds'),
  eq(emailOutbox.kind, 'm2m-transactional'),
  sql`starts_with(${emailOutbox.id}, ${refundNoticePrefix})`,
  eq(orderStaffRefunds.id, sql`substring(${emailOutbox.id}, ${refundNoticePrefix.length + 1}::int)`),
);

export const buyerNoticeOrderId = (db: Db) => {
  const refundOrder = db.select({ orderId: orderStaffRefunds.orderId }).from(orderStaffRefunds)
    .where(buyerRefundNoticeMatch(emailOutbox.tenantId));
  return sql<string>`(select case ${emailOutbox.payload}->>'kind'
    when 'order-shipped' then ${emailOutbox.payload}#>>'{shipment,orderNumber}'
    when 'welcome-sign-in' then ${emailOutbox.payload}#>>'{purchase,orderNumber}'
    when 'order-sold-out-refund' then ${emailOutbox.payload}->>'orderId'
    when 'm2m-transactional' then (${refundOrder})
  end)`;
};

const contactForAddress = async (db: Db, tenantId: string, address: string) => {
  const [row] = await db.select({ id: marketingContacts.id, memberId: marketingContacts.memberId })
    .from(marketingContacts).where(and(
      eq(marketingContacts.tenantId, tenantId),
      eq(marketingContacts.email, normalizeEmail(address)),
      ne(marketingContacts.source, 'erasure'),
    )).limit(1);
  return row ?? null;
};

export const contactForConsentingMember = async (db: Db, tenantId: string, address: string, memberId: string) => {
  const email = normalizeEmail(address);
  const liveHolders = db.select({ id: members.id }).from(members).where(and(
    eq(members.tenantId, tenantId), isNull(members.deletedAt), eq(sql<string>`lower(btrim(${members.email}))`, email),
    ne(members.id, memberId),
  ));
  const [contact] = await db.select({ id: marketingContacts.id }).from(marketingContacts).innerJoin(members, and(
    eq(members.tenantId, tenantId), eq(members.id, memberId), isNull(members.deletedAt),
    eq(sql<string>`lower(btrim(${members.email}))`, email),
  )).where(and(eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.email, email),
    eq(marketingContacts.memberId, memberId), ne(marketingContacts.source, 'erasure'), notExists(liveHolders),
  )).limit(1);
  return contact?.id ?? null;
};

export const contactForMember = async (db: Db, tenantId: string, memberId: string) => {
  const [row] = await db.select({ id: marketingContacts.id }).from(marketingContacts).where(and(
    eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.memberId, memberId), ne(marketingContacts.source, 'erasure'),
  )).limit(1);
  return row?.id ?? null;
};

export const memberForAuthUser = async (db: Db, tenantId: string, authUserId: string) => {
  const [row] = await db.select({ id: members.id }).from(members).where(and(
    eq(members.tenantId, tenantId), eq(members.userId, authUserId), isNull(members.deletedAt),
  )).limit(1);
  return row?.id ?? null;
};

export const resolveAddressOwner = async (db: Db, tenantId: string, address: string): Promise<EmailSendOwner> => {
  const candidates = await db.select({ id: members.id }).from(members).where(and(
    eq(members.tenantId, tenantId), isNull(members.deletedAt),
    eq(sql<string>`lower(btrim(${members.email}))`, normalizeEmail(address)),
  )).limit(2);
  const contact = await contactForAddress(db, tenantId, address);
  const memberId = candidates.length === 1 ? candidates[0]?.id ?? null
    : candidates.length === 0 ? contact?.memberId ?? null : null;
  return { memberId, contactId: contact !== null && (contact.memberId === null || contact.memberId === memberId) ? contact.id : null };
};

export const resolveConsentConfirmationOwner = async (
  db: Db, tenantId: string, address: string, owner: EmailSendOwner,
): Promise<EmailSendOwner> => {
  if (owner.memberId !== null) {
    const [member] = await db.select({ id: members.id }).from(members).where(and(
      eq(members.tenantId, tenantId), eq(members.id, owner.memberId), isNull(members.deletedAt),
      eq(sql<string>`lower(btrim(${members.email}))`, normalizeEmail(address)),
    )).limit(1);
    if (member === undefined) return { memberId: null, contactId: null };
  }
  const contact = await contactForAddress(db, tenantId, address);
  return {
    memberId: owner.memberId,
    contactId: contact !== null && (contact.memberId === null || contact.memberId === owner.memberId) ? contact.id : null,
  };
};

export const isOwnerlessSend = (send: SendTable): SQL<boolean> =>
  sql<boolean>`(${send.ownerRecordedAt} is null or (${send.ownerMemberId} is null and ${send.ownerContactId} is null))`;

const erasedAddressHmacProofs = (db: Db, tenantId: string | SendTable['tenantId'], hashes: string[]) =>
  db.select({ hmac: erasedMemberImports.emailHmac }).from(erasedMemberImports).where(and(
    eq(erasedMemberImports.tenantId, tenantId), inArray(erasedMemberImports.emailHmac, hashes),
  )).union(db.select({ hmac: suppressions.emailHmac }).from(suppressions).where(and(
    eq(suppressions.tenantId, tenantId), eq(suppressions.reason, 'erasure'), inArray(suppressions.emailHmac, hashes),
  )));

export const findErasedAddressHmacs = async (db: Db, tenantId: string, hashes: string[]): Promise<Set<string>> =>
  new Set(hashes.length === 0 ? [] : (await erasedAddressHmacProofs(db, tenantId, hashes)).map(({ hmac }) => hmac));

const erasurePlaceholder = (recipient: SQLWrapper) =>
  sql<boolean>`coalesce(lower(btrim(${recipient})) ~ '^deleted-.+@anonymized[.]invalid$', false)`;

const erasedMember = (db: Db, send: SendTable, id: typeof orders.memberId | typeof campaignSends.memberId | SendTable['ownerMemberId']) =>
  exists(db.select({ id: members.id }).from(members).where(and(
    eq(members.tenantId, send.tenantId), eq(members.id, id), isNotNull(members.deletedAt),
  )));

const erasedContact = (db: Db, send: SendTable, id: typeof campaignSends.contactId | SendTable['ownerContactId'], legacy: boolean) =>
  exists(db.select({ id: marketingContacts.id }).from(marketingContacts).where(and(
    eq(marketingContacts.tenantId, send.tenantId), eq(marketingContacts.id, id),
    or(eq(marketingContacts.source, 'erasure'), legacy ? erasurePlaceholder(marketingContacts.email) : undefined),
  )));

export const hasLiveCampaignRecipient = (db: Db, exceptMemberId?: string): SQL<boolean> => {
  const liveMember = and(eq(members.tenantId, campaignSends.tenantId), isNull(members.deletedAt),
    exceptMemberId === undefined ? undefined : ne(members.id, exceptMemberId));
  const direct = db.select({ id: members.id }).from(members)
    .where(and(liveMember, eq(members.id, campaignSends.memberId)));
  const throughContact = db.select({ id: marketingContacts.id }).from(marketingContacts)
    .innerJoin(members, and(eq(members.tenantId, marketingContacts.tenantId), eq(members.id, marketingContacts.memberId)))
    .where(and(liveMember, eq(marketingContacts.tenantId, campaignSends.tenantId), eq(marketingContacts.id, campaignSends.contactId)));
  return sql<boolean>`(${exists(direct)} or ${exists(throughContact)})`;
};

export const erasedConsentRedaction = (db: Db) => exists(db.select({ id: marketingConsents.id }).from(marketingConsents)
  .innerJoin(members, and(eq(members.tenantId, marketingConsents.tenantId), eq(members.id, marketingConsents.memberId)))
  .where(and(eq(marketingConsents.tenantId, campaignSends.tenantId), eq(marketingConsents.id, campaignSends.consentRowId),
    isNotNull(members.deletedAt), not(hasLiveCampaignRecipient(db)))));

export const sendBuyerOrders = (db: Db, buyerCondition: SQL) => db.select({ id: orders.id }).from(orders)
  .where(and(eq(orders.tenantId, emailOutbox.tenantId), eq(orders.id, buyerNoticeOrderId(db)), buyerCondition));

export const ownedSendRedaction = (db: Db, send: SendTable): SQL<boolean> =>
  sql<boolean>`(${isNotNull(send.redactedAt)} or (${isNotNull(send.ownerRecordedAt)} and (
    ${erasedMember(db, send, send.ownerMemberId)} or ${erasedContact(db, send, send.ownerContactId, false)}
  )))`;

export const sendRedaction = (db: Db, send: SendTable, { recipientHmac }: { recipientHmac?: string } = {}): SQL<boolean> => {
  const addressErasure = recipientHmac === undefined ? undefined
    : exists(erasedAddressHmacProofs(db, send.tenantId, [recipientHmac]));
  const legacyErasure = send === campaignSends
    ? or(erasedMember(db, send, send.memberId), erasedContact(db, send, send.contactId, true), erasedConsentRedaction(db))
    : exists(sendBuyerOrders(db, erasedMember(db, send, orders.memberId)));
  const address = 'to' in send ? send.to : send.email;
  const ownerlessErasure = and(isOwnerlessSend(send), or(erasurePlaceholder(address), legacyErasure, addressErasure));
  return sql<boolean>`(${ownedSendRedaction(db, send)} or ${ownerlessErasure})`;
};

export const finishSendRedaction = async <T>(
  db: Db, hmac: EmailHmac, tenantId: string,
  rows: { send: T; ownerless: boolean; redacted: boolean }[], recipient: (send: T) => string,
) => {
  const hashes = new Map(rows.filter(({ ownerless, redacted }) => ownerless && !redacted)
    .map(({ send }) => [send, hmac.compute(tenantId, recipient(send))]));
  const erased = await findErasedAddressHmacs(db, tenantId, [...new Set(hashes.values())]);
  return (send: T) => erased.has(hashes.get(send) ?? '');
};
