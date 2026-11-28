import { and, eq, isNull, ne, sql } from 'drizzle-orm';

import { normalizeEmail } from '#core/domain/index.js';
import type { EmailSendOwner } from '#core/server/ports.js';

import type { Db } from './client.js';
import { emailOutbox, marketingContacts, members, orderStaffRefunds } from './schema.js';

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
