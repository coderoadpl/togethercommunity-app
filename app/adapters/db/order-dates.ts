import { and, eq, sql } from 'drizzle-orm';

import type { Order } from '#core/domain/index.js';

import type { Db } from './client.js';
import { orders } from './schema.js';

export const orderSoldAtSql = sql`coalesce(${orders.paidAt}, ${orders.createdAt}::timestamptz)`;

export const normalizeOrderDates = ({ cancelReason, clientReference, ...order }: Order): Order => ({
  ...order,
  ...(cancelReason == null ? {} : { cancelReason }),
  ...(clientReference == null ? {} : { clientReference }),
  paidAt: order.paidAt == null ? null : new Date(order.paidAt).toISOString(),
});

export const subscriptionOrderCreatedAt = async (
  db: Db,
  tenantId: string,
  order: Pick<Order, 'providerObjectIds' | 'createdAt'>,
): Promise<string> => {
  const subscriptionId = order.providerObjectIds.subscription;
  if (subscriptionId === undefined) return order.createdAt;
  // Order ids are random, so creation time alone has to order the orders of one subscription.
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`subscription-orders:${tenantId}:${subscriptionId}`}, 0))`);
  const [row] = await db
    .select({ latestMs: sql<number | null>`floor(extract(epoch from max(${orders.createdAt}::timestamptz)) * 1000)::float8` })
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), sql`${orders.providerObjectIds} ->> 'subscription' = ${subscriptionId}`));
  const latestMs = row?.latestMs ?? null;
  if (latestMs === null || Date.parse(order.createdAt) > latestMs) return order.createdAt;
  return new Date(latestMs + 1).toISOString();
};
