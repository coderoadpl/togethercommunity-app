import { and, eq } from 'drizzle-orm';

import type { AccessItem, PurchaseSmokeStoredReceipt } from '#core/domain/index.js';

import type { Db } from '#adapters/db/client.js';
import { orders, purchaseSmokeReceipts, products } from '#adapters/db/schema.js';

export const setPurchaseSmokeOrder = async (
  db: Db, tenantId: string, reference: string,
  patch: Partial<Pick<typeof orders.$inferInsert, 'mode' | 'clientReference' | 'memberId' | 'shipping' | 'lines'>>,
): Promise<void> => {
  await db.update(orders).set(patch).where(and(eq(orders.tenantId, tenantId), eq(orders.clientReference, reference)));
};

export const editPurchaseSmokeReceipt = async (
  db: Db, tenantId: string, reference: string,
  edit: (receipt: PurchaseSmokeStoredReceipt) => PurchaseSmokeStoredReceipt,
): Promise<void> => {
  const [stored] = await db.select().from(purchaseSmokeReceipts).where(and(
    eq(purchaseSmokeReceipts.tenantId, tenantId), eq(purchaseSmokeReceipts.reference, reference),
  ));
  if (stored === undefined) throw new Error('Missing fixture receipt');
  await db.update(purchaseSmokeReceipts).set({ receipt: edit(stored.receipt) }).where(and(
    eq(purchaseSmokeReceipts.tenantId, tenantId), eq(purchaseSmokeReceipts.reference, reference),
  ));
};

export const setPurchaseSmokeCourseAccess = async (
  db: Db, tenantId: string, productId: string, accessItems: AccessItem[],
): Promise<void> => {
  await db.update(products).set({ accessItems }).where(and(eq(products.tenantId, tenantId), eq(products.id, productId)));
};

export const insertUnrelatedMalformedPurchaseOrder = async (
  db: Db, tenantId: string, reference: string, id: string,
): Promise<void> => {
  const [order] = await db.select().from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.clientReference, reference)));
  if (order === undefined) throw new Error('Missing fixture order');
  await db.insert(orders).values({ ...order, id, productId: 'product-acme-purchase-parcel', priceId: null,
    lines: [], providerObjectIds: {}, clientReference: null, verificationToken: id, currency: 'invalid' });
};
