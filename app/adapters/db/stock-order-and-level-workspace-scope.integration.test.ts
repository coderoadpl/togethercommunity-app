import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { StockQuantity } from '#core/domain/index.js';

import { products, productStock, stockEvents, stockReservations, tenants } from './schema.js';
import { createStockRepository, returnableOrderStock, returnCommittedOrderStock, takeBackReturnedOrderStock } from './stock.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const seededAt = '2026-11-05T10:00:00.000Z';
const changedAt = '2026-11-05T10:15:00.000Z';
const own = 'workspace';
const other = 'other';
const actorUserId = 'staff';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;
let productId = '';
let checkoutSnapshotId = '';
let orderId = '';

const repository = () => createStockRepository(database.db);

const track = async (tenantId: string, onHand: number, lowStockThreshold: number | null = null): Promise<void> => {
  const enabled = await repository().enableTracking(tenantId, { productId, onHand, lowStockThreshold, actorUserId, now: seededAt });
  if (!enabled.ok) throw new Error(enabled.error.message);
};

const commitOrder = async (tenantId: string, quantity: number) =>
  repository().commit(tenantId, { checkoutSnapshotId: null, orderId, items: [{ productId, quantity }], now: changedAt });

const returnStock = async (tenantId: string, stock: readonly StockQuantity[]) =>
  database.db.transaction((tx) => returnCommittedOrderStock(tx, tenantId, { orderId, stock, actorUserId, now: changedAt }));

const returnOrder = async (tenantId: string) => returnStock(tenantId, await returnableOrderStock(database.db, tenantId, orderId));

const takeBackOrder = async (tenantId: string) =>
  database.db.transaction((tx) => takeBackReturnedOrderStock(tx, tenantId, { orderId, actorUserId, now: changedAt }));

const removeStockRow = async (tenantId: string) =>
  database.db.delete(productStock).where(and(eq(productStock.tenantId, tenantId), eq(productStock.productId, productId)));

const rowsOf = async (tenantId: string) => ({
  stock: await database.db.select().from(productStock).where(and(eq(productStock.tenantId, tenantId), eq(productStock.productId, productId))),
  reservations: await database.db.select().from(stockReservations).where(and(eq(stockReservations.tenantId, tenantId), eq(stockReservations.productId, productId))).orderBy(asc(stockReservations.id)),
  events: await database.db.select().from(stockEvents).where(and(eq(stockEvents.tenantId, tenantId), eq(stockEvents.productId, productId))).orderBy(asc(stockEvents.id)),
});

const eventQuantities = async (tenantId: string, type: 'committed_late' | 'returned' | 'adjusted') =>
  (await rowsOf(tenantId)).events.filter((event) => event.type === type).map((event) => event.quantity);

beforeAll(async () => {
  database = await createTestDatabase('together_stock_order_scope', baseDatabaseUrl);
  await database.db.insert(tenants).values([own, other].map((id) => ({ id, slug: id, name: id, createdAt: seededAt })));
}, 60_000);
afterAll(async () => { await database?.close(); });
beforeEach(async () => {
  sequence += 1;
  productId = `shared-product-${String(sequence)}`;
  checkoutSnapshotId = `shared-checkout-${String(sequence)}`;
  orderId = `shared-order-${String(sequence)}`;
  await database.db.insert(products).values([other, own].map((tenantId) => ({
    id: productId, tenantId, type: 'physical' as const, description: '', slug: productId, title: 'Printed item', priceCents: 1000, currency: 'PLN' as const, published: true, vatRate: 5 as const, createdAt: seededAt,
  })));
});

describe('repeated commits of two workspaces with the same product id', () => {
  it('commits an order although another workspace already committed the same order id', async () => {
    await track(other, 9);
    await track(own, 5);
    await commitOrder(other, 3);

    expect(await commitOrder(own, 2)).toMatchObject([{ outcome: 'committed_late', onHandBefore: 5, onHandAfter: 3 }]);

    expect(await rowsOf(own)).toMatchObject({ stock: [{ onHand: 3 }] });
    expect(await eventQuantities(own, 'committed_late')).toEqual([-2]);
  });

  it('reports no unchanged level when only another workspace still has a stock row for the committed product', async () => {
    await track(other, 9);
    await track(own, 5);
    const commit = () => repository().commit(own, { checkoutSnapshotId, orderId, items: [{ productId, quantity: 2 }], now: changedAt });
    await commit();
    expect(await commit()).toMatchObject([{ outcome: 'unchanged', onHandAfter: 3 }]);
    await removeStockRow(own);

    expect(await commit()).toEqual([]);
  });
});

describe('order returns of two workspaces with the same product id and order id', () => {
  it('returns only the units the calling workspace committed for the order', async () => {
    await track(other, 9);
    await track(own, 5);
    await commitOrder(other, 3);
    await commitOrder(own, 2);

    expect(await returnOrder(own)).toEqual([{ productId, quantity: 2 }]);

    expect(await rowsOf(own)).toMatchObject({ stock: [{ onHand: 5 }] });
    expect(await eventQuantities(own, 'returned')).toEqual([2]);
  });

  it('writes the returned level only to the stock row of the calling workspace', async () => {
    await track(other, 9);
    await track(own, 5);
    const otherBefore = await rowsOf(other);

    await returnStock(own, [{ productId, quantity: 2 }]);

    expect(await rowsOf(own)).toMatchObject({ stock: [{ onHand: 7 }] });
    expect(await rowsOf(other)).toEqual(otherBefore);
  });

  it('returns nothing when only another workspace tracks the product', async () => {
    await track(other, 9);

    expect(await returnStock(own, [{ productId, quantity: 2 }])).toEqual([]);

    expect(await rowsOf(own)).toMatchObject({ stock: [], events: [] });
  });

  it('takes nothing back when only another workspace returned units of the order', async () => {
    await track(other, 9);
    await track(own, 5);
    await commitOrder(other, 3);
    await returnOrder(other);
    const ownBefore = await rowsOf(own);

    expect(await takeBackOrder(own)).toEqual({ ok: true, value: [] });

    expect(await rowsOf(own)).toEqual(ownBefore);
  });

  it('writes the taken back level only to the stock row of the calling workspace', async () => {
    await track(other, 9);
    await track(own, 5);
    await commitOrder(own, 2);
    await returnOrder(own);
    const otherBefore = await rowsOf(other);

    expect(await takeBackOrder(own)).toEqual({ ok: true, value: [{ productId, quantity: 2 }] });

    expect(await rowsOf(own)).toMatchObject({ stock: [{ onHand: 3 }] });
    expect(await eventQuantities(own, 'adjusted')).toEqual([-2]);
    expect(await rowsOf(other)).toEqual(otherBefore);
  });

  it('takes nothing back when only another workspace still has a stock row for the returned product', async () => {
    await track(other, 9);
    await track(own, 5);
    await commitOrder(own, 2);
    await returnOrder(own);
    await removeStockRow(own);
    const ownBefore = await rowsOf(own);

    expect(await takeBackOrder(own)).toEqual({ ok: true, value: [] });

    expect(await rowsOf(own)).toEqual(ownBefore);
  });
});

describe('stock levels of two workspaces with the same product id', () => {
  it('answers that tracking is off, not that stock is short, when only another workspace tracks the adjusted product', async () => {
    await track(other, 1);

    expect(await repository().adjust(own, { productId, delta: -5, reason: 'count', actorUserId, now: changedAt }))
      .toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('adjusts only the stock row of the calling workspace', async () => {
    await track(other, 9);
    await track(own, 5);
    const otherBefore = await rowsOf(other);

    await repository().adjust(own, { productId, delta: 2, reason: 'delivery', actorUserId, now: changedAt });

    expect(await rowsOf(own)).toMatchObject({ stock: [{ onHand: 7 }] });
    expect(await rowsOf(other)).toEqual(otherBefore);
  });

  it.each([
    { caller: own, notifiedAt: changedAt },
    { caller: other, notifiedAt: null },
  ])('derives the alert marker of $caller from its own stock row when its threshold changes', async ({ caller, notifiedAt }) => {
    await track(other, 2, 2);
    await track(own, 2, 2);
    await repository().markLowStockNotified(own, { productId, soldOut: false, now: changedAt });

    await repository().setThreshold(caller, { productId, lowStockThreshold: 3, now: changedAt });

    expect(await repository().find(caller, productId)).toMatchObject({ lowStockThreshold: 3, lowStockNotifiedAt: notifiedAt });
  });

  it('sets the threshold only on the stock row of the calling workspace', async () => {
    await track(other, 9, 1);
    await track(own, 5, 1);
    const otherBefore = await rowsOf(other);

    await repository().setThreshold(own, { productId, lowStockThreshold: 3, now: changedAt });

    expect(await rowsOf(own)).toMatchObject({ stock: [{ lowStockThreshold: 3 }] });
    expect(await rowsOf(other)).toEqual(otherBefore);
  });

  it('marks the stock alert as sent only on the stock row of the calling workspace', async () => {
    await track(other, 0, 2);
    await track(own, 0, 2);
    const otherBefore = await rowsOf(other);

    await repository().markLowStockNotified(own, { productId, soldOut: true, now: changedAt });

    expect(await repository().find(own, productId)).toMatchObject({ lowStockNotifiedAt: changedAt });
    expect(await rowsOf(other)).toEqual(otherBefore);
  });
});
