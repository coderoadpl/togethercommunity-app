import { and, eq, exists, type SQLWrapper, inArray, isNotNull, isNull, ne, notExists, sql } from 'drizzle-orm';

import { normalizeEmail } from '#core/domain/index.js';
import type { EmailHmac, EmailSendOwner } from '#core/server/ports.js';

import type { Db } from './client.js';
import { campaignSends, emailOutbox, erasedMemberImports, marketingContacts, members, orderStaffRefunds, suppressions } from './schema.js';

const refundNoticePrefix = 'order-refund-issued:';

export const buyerRefundNoticeMatch = (tenantId: string) => and(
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

export const emailSendOwnerRedacted = (db: Db, send: typeof emailOutbox | typeof campaignSends) => {
  const erasedMember = exists(db.select({ id: members.id }).from(members).where(and(
    eq(members.tenantId, send.tenantId), eq(members.id, send.ownerMemberId), isNotNull(members.deletedAt),
  )));
  const erasedContact = exists(db.select({ id: marketingContacts.id }).from(marketingContacts).where(and(
    eq(marketingContacts.tenantId, send.tenantId), eq(marketingContacts.id, send.ownerContactId), eq(marketingContacts.source, 'erasure'),
  )));
  return sql<boolean>`(${send.redactedAt} is not null or (${send.ownerRecordedAt} is not null and (${erasedMember} or ${erasedContact})))`;
};

export const erasedAddressHmacProofs = (db: Db, tenantId: string, hashes: string[]) =>
  db.select({ hmac: erasedMemberImports.emailHmac }).from(erasedMemberImports).where(and(
    eq(erasedMemberImports.tenantId, tenantId), inArray(erasedMemberImports.emailHmac, hashes),
  )).union(db.select({ hmac: suppressions.emailHmac }).from(suppressions).where(and(
    eq(suppressions.tenantId, tenantId), eq(suppressions.reason, 'erasure'), inArray(suppressions.emailHmac, hashes),
  )));

export const findErasedAddressHmacs = async (db: Db, tenantId: string, hashes: string[]): Promise<Set<string>> =>
  new Set(hashes.length === 0 ? [] : (await erasedAddressHmacProofs(db, tenantId, hashes)).map(({ hmac }) => hmac));

export const erasurePlaceholder = (recipient: SQLWrapper) =>
  sql<boolean>`coalesce(lower(btrim(${recipient})) ~ '^deleted-.+@anonymized[.]invalid$', false)`;

export const legacyMarketingSendErasure = sql<boolean>`
  ${members.deletedAt} is not null
  or ${marketingContacts.source} is not distinct from 'erasure'
  or ${erasurePlaceholder(marketingContacts.email)}
  or ${erasurePlaceholder(campaignSends.email)}
`;

export const sendAddressRedactionFor = async <T>(
  db: Db, hmac: EmailHmac, tenantId: string, sends: T[], recipient: (send: T) => string,
) => {
  const hashes = new Map(sends.map((send) => [send, hmac.compute(tenantId, recipient(send))]));
  const erased = await findErasedAddressHmacs(db, tenantId, [...new Set(hashes.values())]);
  return (send: T) => erased.has(hashes.get(send) ?? '');
};

export const legacySendRedactionFor = <T>(
  db: Db, hmac: EmailHmac, tenantId: string,
  rows: { send: T & { ownerRecordedAt: string | null }; subjectRedacted: boolean }[], recipient: (send: T) => string,
) => sendAddressRedactionFor(db, hmac, tenantId,
  rows.filter(({ send, subjectRedacted }) => send.ownerRecordedAt === null && !subjectRedacted).map(({ send }) => send), recipient);
