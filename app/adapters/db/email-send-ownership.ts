import { and, eq, exists, inArray, isNotNull, isNull, ne, not, notExists, or, sql, type SQL } from 'drizzle-orm';

import { normalizeEmail } from '#core/domain/index.js';
import type { EmailHmac, EmailSendOwner } from '#core/server/ports.js';

import type { Db } from './client.js';
import { erasurePlaceholder, marketingContactErasureProof } from './marketing-contact-erasure-proof.js';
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
      not(marketingContactErasureProof(db, true)),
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
    eq(marketingContacts.memberId, memberId), not(marketingContactErasureProof(db, true)), notExists(liveHolders),
  )).limit(1);
  return contact?.id ?? null;
};

export const contactForMember = async (db: Db, tenantId: string, memberId: string) => {
  const [row] = await db.select({ id: marketingContacts.id }).from(marketingContacts).where(and(
    eq(marketingContacts.tenantId, tenantId), eq(marketingContacts.memberId, memberId), not(marketingContactErasureProof(db, true)),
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

const erasedMember = (db: Db, send: SendTable, id: typeof orders.memberId | typeof campaignSends.memberId | SendTable['ownerMemberId']) =>
  exists(db.select({ id: members.id }).from(members).where(and(
    eq(members.tenantId, send.tenantId), eq(members.id, id), isNotNull(members.deletedAt),
  )));

const erasedContact = (db: Db, send: SendTable, id: typeof campaignSends.contactId | SendTable['ownerContactId'], legacy: boolean) =>
  exists(db.select({ id: marketingContacts.id }).from(marketingContacts).where(and(
    eq(marketingContacts.tenantId, send.tenantId), eq(marketingContacts.id, id),
    marketingContactErasureProof(db, legacy),
  )));

const hasLiveCampaignRecipient = (db: Db, exceptMemberId?: string): SQL<boolean> =>
  sql<boolean>`${exists(db.select({ id: members.id }).from(members).where(and(
    eq(members.tenantId, campaignSends.tenantId), eq(members.id, campaignSends.memberId), isNull(members.deletedAt),
    exceptMemberId === undefined ? undefined : ne(members.id, exceptMemberId),
  )))}`;

export const campaignSendMayUseIndirectErasure = (db: Db, erasingMemberId?: string): SQL<boolean> =>
  sql<boolean>`((${isNull(campaignSends.ownerRecordedAt)} or ${isNull(campaignSends.ownerMemberId)})
    and ${not(hasLiveCampaignRecipient(db, erasingMemberId))})`;

export const erasedConsentRedaction = (db: Db) => exists(db.select({ id: marketingConsents.id }).from(marketingConsents)
  .innerJoin(members, and(eq(members.tenantId, marketingConsents.tenantId), eq(members.id, marketingConsents.memberId)))
  .where(and(eq(marketingConsents.tenantId, campaignSends.tenantId), eq(marketingConsents.id, campaignSends.consentRowId),
    isNotNull(members.deletedAt), campaignSendMayUseIndirectErasure(db))));

export const sendBuyerOrders = (db: Db, buyerCondition: SQL) => db.select({ id: orders.id }).from(orders)
  .where(and(eq(orders.tenantId, emailOutbox.tenantId), eq(orders.id, buyerNoticeOrderId(db)), buyerCondition));

export const ownedSendRedaction = (db: Db, send: SendTable): SQL<boolean> =>
  sql<boolean>`(${isNotNull(send.redactedAt)} or (${isNotNull(send.ownerRecordedAt)} and (
    ${erasedMember(db, send, send.ownerMemberId)} or ${erasedContact(db, send, send.ownerContactId, false)}
  )))`;

export const sendRedaction = (db: Db, send: SendTable, { recipientHmac }: { recipientHmac?: string } = {}): SQL<boolean> => {
  const addressErasure = recipientHmac === undefined ? undefined : and(
    send === campaignSends ? campaignSendMayUseIndirectErasure(db) : isOwnerlessSend(send),
    exists(erasedAddressHmacProofs(db, send.tenantId, [recipientHmac])),
  );
  const legacyErasure = send === campaignSends
    ? or(erasedMember(db, send, send.memberId), erasedContact(db, send, send.contactId, true))
    : exists(sendBuyerOrders(db, erasedMember(db, send, orders.memberId)));
  const address = 'to' in send ? send.to : send.email;
  const ownerlessErasure = and(isOwnerlessSend(send), or(erasurePlaceholder(address), legacyErasure));
  const consentErasure = send === campaignSends ? erasedConsentRedaction(db) : undefined;
  return sql<boolean>`(${or(ownedSendRedaction(db, send), ownerlessErasure, consentErasure, addressErasure)})`;
};

export const campaignSendErasedForDispatch = (db: Db): SQL<boolean> => sql<boolean>`(${or(
  sendRedaction(db, campaignSends),
  erasedMember(db, campaignSends, campaignSends.memberId),
  erasedMember(db, campaignSends, campaignSends.ownerMemberId),
  erasedContact(db, campaignSends, campaignSends.ownerContactId, false),
)})`;

export const finishSendRedaction = async <T>(
  db: Db, hmac: EmailHmac, tenantId: string,
  rows: { send: T; addressErasureEligible: boolean; redacted: boolean }[], recipient: (send: T) => string,
) => {
  const hashes = new Map(rows.filter(({ addressErasureEligible, redacted }) => addressErasureEligible && !redacted)
    .map(({ send }) => [send, hmac.compute(tenantId, recipient(send))]));
  const erased = await findErasedAddressHmacs(db, tenantId, [...new Set(hashes.values())]);
  return (send: T) => erased.has(hashes.get(send) ?? '');
};
