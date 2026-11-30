import { and, eq, sql, type SQLWrapper } from 'drizzle-orm';

import { emailOutbox, orderStaffRefunds } from './schema.js';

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

export const erasurePlaceholder = (recipient: SQLWrapper) =>
  sql<boolean>`coalesce(lower(btrim(${recipient})) ~ '^deleted-.+@anonymized[.]invalid$', false)`;
