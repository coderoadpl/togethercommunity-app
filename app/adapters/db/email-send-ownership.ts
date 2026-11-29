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

export const buyerNoticeOrderId = sql<string>`case ${emailOutbox.payload}->>'kind'
  when 'order-shipped' then ${emailOutbox.payload}#>>'{shipment,orderNumber}'
  when 'welcome-sign-in' then ${emailOutbox.payload}#>>'{purchase,orderNumber}'
  when 'order-sold-out-refund' then ${emailOutbox.payload}->>'orderId'
  when 'm2m-transactional' then ${orderStaffRefunds.orderId}
end`;

export const contactForAddress = async (db: Db, tenantId: string, address: string) => {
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
  return { memberId, contactId: contact?.id ?? null };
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

export const erasedSendConsent = (db: Db) => exists(db.select({ id: marketingConsents.id }).from(marketingConsents)
  .innerJoin(members, and(eq(members.tenantId, marketingConsents.tenantId), eq(members.id, marketingConsents.memberId)))
  .where(and(eq(marketingConsents.tenantId, campaignSends.tenantId), eq(marketingConsents.id, campaignSends.consentRowId), isNotNull(members.deletedAt))));

export const sendBuyerOrders = (db: Db, buyerCondition: SQL) => db.select({ id: orders.id }).from(orders)
  .leftJoin(orderStaffRefunds, and(buyerRefundNoticeMatch(emailOutbox.tenantId), eq(orderStaffRefunds.orderId, orders.id)))
  .where(and(eq(orders.tenantId, emailOutbox.tenantId), eq(orders.id, buyerNoticeOrderId), buyerCondition));

export const sendRedaction = (db: Db, send: SendTable, { recipientHmac }: { recipientHmac?: string } = {}): {
  redacted: SQL<boolean>;
  addressProofPending: SQL<boolean>;
} => {
  const ownerless = isOwnerlessSend(send);
  const ownedErasure = and(isNotNull(send.ownerRecordedAt), or(
    erasedMember(db, send, send.ownerMemberId), erasedContact(db, send, send.ownerContactId, false),
  ));
  const addressErasure = recipientHmac === undefined ? undefined
    : exists(erasedAddressHmacProofs(db, send.tenantId, [recipientHmac]));
  const legacyErasure = send === campaignSends
    ? or(erasedMember(db, send, send.memberId), erasedContact(db, send, send.contactId, true), erasedSendConsent(db))
    : exists(sendBuyerOrders(db, erasedMember(db, send, orders.memberId)));
  const address = 'to' in send ? send.to : send.email;
  const ownerlessErasure = and(ownerless, or(erasurePlaceholder(address), legacyErasure, addressErasure));
  const redacted = sql<boolean>`(${isNotNull(send.redactedAt)} or ${ownedErasure} or ${ownerlessErasure})`;
  const addressProofPending = recipientHmac === undefined ? sql<boolean>`(${ownerless} and ${not(redacted)})` : sql<boolean>`false`;
  return { redacted, addressProofPending };
};

export const finishSendRedaction = async <T>(
  db: Db, hmac: EmailHmac, tenantId: string,
  rows: { send: T; addressProofPending: boolean }[], recipient: (send: T) => string,
) => {
  const hashes = new Map(rows.filter(({ addressProofPending }) => addressProofPending)
    .map(({ send }) => [send, hmac.compute(tenantId, recipient(send))]));
  const erased = await findErasedAddressHmacs(db, tenantId, [...new Set(hashes.values())]);
  return (send: T) => erased.has(hashes.get(send) ?? '');
};
