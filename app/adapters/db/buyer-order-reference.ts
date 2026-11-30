import { sql, type SQLWrapper } from 'drizzle-orm';

export const buyerOrderReference = (payload: SQLWrapper) => sql<string>`case ${payload}->>'kind'
  when 'order-shipped' then ${payload}#>>'{shipment,orderNumber}'
  when 'welcome-sign-in' then ${payload}#>>'{purchase,orderNumber}'
  when 'order-sold-out-refund' then ${payload}->>'orderId'
end`;
