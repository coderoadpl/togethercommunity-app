import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { products, productStock, stockEvents, stockReservations, tenants } from './schema.js';
import { createStockRepository } from './stock.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const seededAt = '2026-11-05T10:00:00.000Z';
const expiresAt = '2026-11-05T10:30:00.000Z';
const actedAt = '2026-11-05T11:00:00.000Z';
const own = 'workspace';
const other = 'other';

const queryParameters: unknown[] = [];
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;
let productId = '';

const track = async (tenantId: string, onHand: number): Promise<void> => {
  const enabled = await createStockRepository(database.db).enableTracking(tenantId, { productId, onHand, lowStockThreshold: null, actorUserId: 'staff', now: seededAt });
  if (!enabled.ok) throw new Error(enabled.error.message);
};

const hold = async (tenantId: string, checkoutSnapshotId: string, quantity: number): Promise<string> => {
  const reserved = await createStockRepository(database.db).reserve(tenantId, { checkoutSnapshotId, items: [{ productId, quantity }], expiresAt, now: seededAt });
  const reservationId = reserved.ok ? reserved.value.reservationIds[0] : undefined;
  if (reservationId === undefined) throw new Error('Expected a reservation');
  return reservationId;
};

const rowsOf = async (tenantId: string) => ({
  stock: await database.db.select().from(productStock).where(and(eq(productStock.tenantId, tenantId), eq(productStock.productId, productId))),
  reservations: await database.db.select().from(stockReservations).where(and(eq(stockReservations.tenantId, tenantId), eq(stockReservations.productId, productId))).orderBy(asc(stockReservations.id)),
  events: await database.db.select().from(stockEvents).where(and(eq(stockEvents.tenantId, tenantId), eq(stockEvents.productId, productId))).orderBy(asc(stockEvents.id)),
});

beforeAll(async () => {
  database = await createTestDatabase('together_stock_scope', baseDatabaseUrl, undefined, {
    logQuery: (_query, parameters) => { queryParameters.push(...parameters); },
  });
  await database.db.insert(tenants).values([own, other].map((id) => ({ id, slug: id, name: id, createdAt: seededAt })));
}, 60_000);
afterAll(async () => { await database?.close(); });
beforeEach(async () => {
  sequence += 1;
  productId = `shared-product-${String(sequence)}`;
  await database.db.insert(products).values([other, own].map((tenantId) => ({
    id: productId, tenantId, type: 'physical' as const, description: '', slug: productId, title: 'Printed item', priceCents: 1000, currency: 'PLN' as const, published: true, vatRate: 5 as const, createdAt: seededAt,
  })));
});

describe('stock reservations of two workspaces with the same product id', () => {
  it('reserves only the stock of the calling workspace', async () => {
    await track(other, 5);
    await track(own, 5);
    const otherBefore = await rowsOf(other);

    expect(await createStockRepository(database.db).reserve(own, { checkoutSnapshotId: 'reserve', items: [{ productId, quantity: 2 }], expiresAt, now: actedAt }))
      .toMatchObject({ ok: true, value: { reservationIds: [expect.any(String)] } });

    expect(await rowsOf(own)).toMatchObject({ stock: [{ onHand: 5, reserved: 2 }], reservations: [{ status: 'active', quantity: 2 }] });
    expect(await rowsOf(other)).toEqual(otherBefore);
  });

  it('treats a product as untracked when only another workspace tracks it and has sold out', async () => {
    await track(other, 0);
    const otherBefore = await rowsOf(other);

    expect(await createStockRepository(database.db).reserve(own, { checkoutSnapshotId: 'untracked', items: [{ productId, quantity: 1 }], expiresAt, now: actedAt }))
      .toEqual({ ok: true, value: { reservationIds: [] } });

    expect(await rowsOf(own)).toEqual({ stock: [], reservations: [], events: [] });
    expect(await rowsOf(other)).toEqual(otherBefore);
  });

  it('looks up only the reservations of the calling workspace when both share a checkout snapshot id', async () => {
    await track(other, 5);
    await track(own, 5);
    const otherReservationId = await hold(other, 'shared-lookup', 1);
    const ownReservationId = await hold(own, 'shared-lookup', 2);
    queryParameters.length = 0;

    expect(await createStockRepository(database.db).release(own, { checkoutSnapshotId: 'shared-lookup', reason: 'checkout_failed', now: actedAt })).toBe(1);

    expect(queryParameters).toContain(ownReservationId);
    expect(queryParameters).not.toContain(otherReservationId);
  });

  it('refuses to release a reservation id of another workspace', async () => {
    await track(other, 5);
    await track(own, 5);
    const otherReservationId = await hold(other, 'foreign-id', 1);
    await hold(own, 'own-id', 2);
    const [ownBefore, otherBefore] = [await rowsOf(own), await rowsOf(other)];

    expect(await createStockRepository(database.db).release(own, { reservationIds: [otherReservationId], reason: 'checkout_failed', now: actedAt })).toBe(0);

    expect(await rowsOf(other)).toEqual(otherBefore);
    expect(await rowsOf(own)).toEqual(ownBefore);
  });

  it('computes the released level from the stock row of the calling workspace', async () => {
    await track(other, 9);
    await hold(other, 'other-level', 7);
    await track(own, 5);
    const ownReservationId = await hold(own, 'own-level', 2);

    expect(await createStockRepository(database.db).release(own, { reservationIds: [ownReservationId], reason: 'checkout_failed', now: actedAt })).toBe(1);

    expect(await rowsOf(own)).toMatchObject({ stock: [{ onHand: 5, reserved: 0 }], reservations: [{ status: 'released' }] });
  });

  it('writes the released level only to the stock row of the calling workspace', async () => {
    await track(other, 9);
    await hold(other, 'shared-release', 7);
    await track(own, 5);
    await hold(own, 'shared-release', 2);
    const otherBefore = await rowsOf(other);

    expect(await createStockRepository(database.db).release(own, { checkoutSnapshotId: 'shared-release', reason: 'checkout_failed', now: actedAt })).toBe(1);

    expect(await rowsOf(own)).toMatchObject({ stock: [{ reserved: 0 }], reservations: [{ status: 'released' }] });
    expect(await rowsOf(other)).toEqual(otherBefore);
  });

  it('leaves expired reservations of another workspace alone when the sweep names one workspace', async () => {
    await track(other, 5);
    await hold(other, 'other-expired', 1);
    await track(own, 5);
    await hold(own, 'own-expired', 2);
    const otherBefore = await rowsOf(other);

    await createStockRepository(database.db).releaseExpired(actedAt, 100, own);

    expect(await rowsOf(own)).toMatchObject({ stock: [{ reserved: 0 }], reservations: [{ status: 'released' }] });
    expect(await rowsOf(other)).toEqual(otherBefore);
  });
});
