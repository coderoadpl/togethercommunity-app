import { sql } from 'drizzle-orm';

import type { Order } from '#core/domain/index.js';

import { orders } from './schema.js';

export const orderSoldAtSql = sql`coalesce(${orders.paidAt}, ${orders.createdAt}::timestamptz)`;

export const normalizeOrderDates = ({ cancelReason, clientReference, ...order }: Order): Order => ({
  ...order,
  ...(cancelReason == null ? {} : { cancelReason }),
  ...(clientReference == null ? {} : { clientReference }),
  paidAt: order.paidAt == null ? null : new Date(order.paidAt).toISOString(),
});
