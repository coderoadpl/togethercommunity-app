import { and, eq } from 'drizzle-orm';
import type { OrderShipping } from '#core/domain/index.js';
import type { Db } from './client.js';
import { orders } from './schema.js';

export const setStoredOrderShipping = async (db: Db, tenantId: string, orderId: string, shipping: OrderShipping): Promise<void> => {
  await db.update(orders).set({ shipping }).where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)));
};
