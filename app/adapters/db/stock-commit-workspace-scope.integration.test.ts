import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { products, productStock, stockEvents, stockReservations, tenants } from './schema.js';
import { createStockRepository } from './stock.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const seededAt = '2026-11-05T10:00:00.000Z';
const expiresAt = '2026-11-05T10:30:00.000Z';
const paidAt = '2026-11-05T10:15:00.000Z';
const own = 'workspace';
const other = 'other';
const orderId = 'order-1';

const statements: { query: string; parameters: unknown[] }[] = [];
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;
let productId = '';
let checkoutSnapshotId = '';

const track = async (tenantId: string, onHand: number): Promise<void> => {
  const enabled = await createStockRepository(database.db).enableTracking(tenantId, { productId, onHand, lowStockThreshold: null, actorUserId: 'staff', now: seededAt });
  if (!enabled.ok) throw new Error(enabled.error.message);
};

const hold = async (tenantId: string, quantity: number): Promise<string> => {
  const reserved = await createStockRepository(database.db).reserve(tenantId, { checkoutSnapshotId, items: [{ productId, quantity }], expiresAt, now: seededAt });
  const reservationId = reserved.ok ? reserved.value.reservationIds[0] : undefined;
  if (reservationId === undefined) throw new Error('Expected a reservation');
  return reservationId;
};

const commitOwn = async (quantity: number) =>
  createStockRepository(database.db).commit(own, { checkoutSnapshotId, orderId, items: [{ productId, quantity }], now: paidAt });

const rowsOf = async (tenantId: string) => ({
  stock: await database.db.select().from(productStock).where(and(eq(productStock.tenantId, tenantId), eq(productStock.productId, productId))),
  reservations: await database.db.select().from(stockReservations).where(and(eq(stockReservations.tenantId, tenantId), eq(stockReservations.productId, productId))).orderBy(asc(stockReservations.id)),
  events: await database.db.select().from(stockEvents).where(and(eq(stockEvents.tenantId, tenantId), eq(stockEvents.productId, productId))).orderBy(asc(stockEvents.id)),
});

beforeAll(async () => {
  database = await createTestDatabase('together_stock_commit_scope', baseDatabaseUrl, undefined, {
    logQuery: (query, parameters) => { statements.push({ query, parameters }); },
  });
  await database.db.insert(tenants).values([own, other].map((id) => ({ id, slug: id, name: id, createdAt: seededAt })));
}, 60_000);
afterAll(async () => { await database?.close(); });
beforeEach(async () => {
  sequence += 1;
  productId = `shared-product-${String(sequence)}`;
  checkoutSnapshotId = `shared-checkout-${String(sequence)}`;
  await database.db.insert(products).values([other, own].map((tenantId) => ({
    id: productId, tenantId, type: 'physical' as const, description: '', slug: productId, title: 'Printed item', priceCents: 1000, currency: 'PLN' as const, published: true, vatRate: 5 as const, createdAt: seededAt,
  })));
});

describe('stock commits of two workspaces with the same product id', () => {
  it('commits only the reservation of the calling workspace when both share a checkout snapshot id', async () => {
    await track(other, 9);
    await hold(other, 3);
    await track(own, 9);
    const ownReservationId = await hold(own, 2);

    expect(await commitOwn(2)).toMatchObject([{ productId, outcome: 'committed', onHandBefore: 9, onHandAfter: 7 }]);

    const ownAfter = await rowsOf(own);
    expect(ownAfter).toMatchObject({ stock: [{ onHand: 7, reserved: 0 }], reservations: [{ id: ownReservationId, status: 'committed' }] });
    expect(ownAfter.events.filter((event) => event.type === 'committed'))
      .toMatchObject([{ quantity: -2, reference: { checkoutSnapshotId, orderId, reservationId: ownReservationId } }]);
  });

  it('reports a shortage when only another workspace holds a reservation for the shared checkout snapshot id', async () => {
    await track(other, 5);
    await hold(other, 2);
    await track(own, 1);

    expect(await createStockRepository(database.db).lockForCommit(own, { checkoutSnapshotId, items: [{ productId, quantity: 2 }] }))
      .toEqual({ trackedProductIds: [productId], shortProductIds: [productId] });
  });

  it('binds the calling workspace when it marks a reservation as committed', async () => {
    await track(own, 5);
    const ownReservationId = await hold(own, 2);
    statements.length = 0;

    await commitOwn(2);

    expect(statements.filter(({ query }) => query.startsWith('update "stock_reservations"')).map(({ parameters }) => parameters))
      .toEqual([expect.arrayContaining([own, ownReservationId])]);
  });

  it('computes the committed level from the stock row of the calling workspace', async () => {
    await track(other, 9);
    await hold(other, 7);
    await track(own, 5);
    await hold(own, 2);

    expect(await commitOwn(2)).toMatchObject([{ onHandBefore: 5, reservedBefore: 2, onHandAfter: 3, reservedAfter: 0 }]);

    expect(await rowsOf(own)).toMatchObject({ stock: [{ onHand: 3, reserved: 0 }] });
  });

  it('commits no stock when only another workspace still has a stock row for the reserved product', async () => {
    await track(other, 9);
    await track(own, 5);
    await hold(own, 2);
    await database.db.delete(productStock).where(and(eq(productStock.tenantId, own), eq(productStock.productId, productId)));
    const [ownBefore, otherBefore] = [await rowsOf(own), await rowsOf(other)];

    expect(await commitOwn(2)).toEqual([]);

    const ownAfter = await rowsOf(own);
    expect(ownAfter).toMatchObject({ stock: [], reservations: [{ status: 'committed' }] });
    expect(ownAfter.events).toEqual(ownBefore.events);
    expect(await rowsOf(other)).toEqual(otherBefore);
  });

  it('writes the committed level only to the stock row of the calling workspace', async () => {
    await track(other, 9);
    await hold(other, 7);
    await track(own, 5);
    await hold(own, 2);
    const otherBefore = await rowsOf(other);

    await commitOwn(2);

    expect(await rowsOf(own)).toMatchObject({ stock: [{ onHand: 3, reserved: 0 }], reservations: [{ status: 'committed' }] });
    expect(await rowsOf(other)).toEqual(otherBefore);
  });
});
