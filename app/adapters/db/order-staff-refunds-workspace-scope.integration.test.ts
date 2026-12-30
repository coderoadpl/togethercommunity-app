import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { appError, err, newOrderStaffRefund, ok, type OrderLine, type OrderShipping } from '#core/domain/index.js';
import type { StaffRefundCreationState } from '#core/server/index.js';

import { createOrderStaffRefundRepository } from './order-staff-refunds.js';
import { members, orderRefundJobs, orders, orderShipments, orderStaffRefunds, products, productStock, stockEvents, tenants } from './schema.js';
import { createTestDatabase } from './test-database-name.js';

const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together';
const now = '2026-11-22T10:00:00.000Z';
const own = 'workspace';
const other = 'other';
const productId = 'shared-product';

const shipping: OrderShipping = {
  rateId: 'courier', label: 'Courier', amountCents: 1000, vatRatePercent: 23, carrier: 'other', pickupPoint: null,
  address: { name: 'Jane Buyer', line1: 'Garden Street 5', line2: null, postalCode: '00-950', city: 'Warsaw', country: 'PL' }, phone: null,
};

const statements: { query: string; parameters: unknown[] }[] = [];
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sequence = 0;
let orderId = '';
let otherOrderId = '';
let requestKey = '';

const repository = () => createOrderStaffRefundRepository(database.db);

const insertOrder = (tenantId: string, id: string, over: Partial<typeof orders.$inferInsert> = {}) => database.db.insert(orders).values({
  id, tenantId, memberId: 'shared-member', productId, kind: 'one_time', status: 'paid', amountCents: 5000, currency: 'PLN',
  provider: 'stripe', providerObjectIds: { paymentIntent: `pi_${id}` }, shipping, createdAt: now, ...over,
});

const staffRefund = (tenantId: string, refundOrderId: string, over: { removedFromPackingList?: boolean } = {}) => newOrderStaffRefund({
  id: `refund-${refundOrderId}`, tenantId, orderId: refundOrderId, paymentIntentId: `pi_${refundOrderId}`, currency: 'PLN', kind: 'amount',
  amountCents: 700, requestKey, requestedByUserId: 'staff', requestedByEmail: 'staff@example.com', note: null, restocked: false,
  removedFromPackingList: false, now, ...over,
});

const insertPaidOutRefund = (tenantId: string, refundOrderId: string) => database.db.insert(orderStaffRefunds).values({
  ...staffRefund(tenantId, refundOrderId), status: 'submitted', providerRefundId: `re_${refundOrderId}`,
});

const insertPaidOutSoldOutJob = (tenantId: string, refundOrderId: string) => database.db.insert(orderRefundJobs).values({
  id: `job-${refundOrderId}`, tenantId, orderId: refundOrderId, paymentIntentId: `pi_${refundOrderId}`, amountCents: 900, currency: 'PLN',
  reason: 'out_of_stock', idempotencyKey: `job-${refundOrderId}`, status: 'submitted', attempts: 1, nextAttemptAt: null,
  providerRefundId: `re_job_${refundOrderId}`, createdAt: now, updatedAt: now,
});

const insertBoughtShipment = (tenantId: string, shippedOrderId: string) => database.db.insert(orderShipments).values({
  id: `shipment-${tenantId}-${shippedOrderId}`, tenantId, orderId: shippedOrderId, provider: 'inpost_shipx', environment: 'sandbox',
  organizationId: 'carrier-account', status: 'confirmed', providerShipmentId: '1', trackingNumber: '1', boughtAt: now, createdAt: now, updatedAt: now,
});

const createOwnRefund = (over: { removedFromPackingList?: boolean } = {}) => repository().create(own, {
  orderId, requestKey, actorUserId: 'staff', now,
  decide: () => ok({ kind: 'create', refund: staffRefund(own, orderId, over), packingChoiceOffered: true }),
});

const decisionStateFor = async (): Promise<StaffRefundCreationState> => {
  const received: StaffRefundCreationState[] = [];
  await repository().create(own, {
    orderId, requestKey, actorUserId: 'staff', now,
    decide: (state) => {
      received.push(state);
      return err(appError('conflict', 'Stop after the locked state'));
    },
  });
  const [state] = received;
  if (state === undefined) throw new Error('Expected the decision to receive the locked state');
  return state;
};

const applyExternalRefund = () => repository().applyExternalRefundFulfilment(own, {
  orderId, providerEventId: `evt_${orderId}`, now, refundSucceeded: true,
});

const orderRow = async (id: string) => (await database.db.select().from(orders).where(eq(orders.id, id)))[0];

const stockRows = () => database.db.select().from(productStock).orderBy(asc(productStock.tenantId));

const parametersOf = (start: string, fragment: string) =>
  statements.filter(({ query }) => query.startsWith(start) && query.includes(fragment)).map(({ parameters }) => parameters);

beforeAll(async () => {
  database = await createTestDatabase('together_staff_refund_scope', baseDatabaseUrl, undefined, {
    logQuery: (query, parameters) => { statements.push({ query, parameters }); },
  });
  const workspaces = [other, own];
  await database.db.insert(tenants).values(workspaces.map((id) => ({ id, slug: id, name: id, createdAt: now })));
  await database.db.insert(members).values(workspaces.map((tenantId) => ({
    id: 'shared-member', tenantId, userId: `buyer-${tenantId}`, email: `buyer@${tenantId}.example.com`, displayName: 'Buyer', createdAt: now,
  })));
  await database.db.insert(products).values(workspaces.map((tenantId) => ({
    id: productId, tenantId, type: 'physical' as const, description: '', slug: productId, title: 'Printed item', priceCents: 1000,
    currency: 'PLN' as const, published: true, vatRate: 23 as const, createdAt: now,
  })));
  await database.db.insert(productStock).values(workspaces.map((tenantId) => ({ tenantId, productId, onHand: 5, reserved: 0, updatedAt: now })));
}, 60_000);
afterAll(async () => { await database?.close(); });
beforeEach(() => {
  sequence += 1;
  orderId = `order-${String(sequence)}`;
  otherOrderId = `other-order-${String(sequence)}`;
  requestKey = `shared-request-${String(sequence)}`;
});

describe('staff refund reads of two workspaces', () => {
  it('counts no sold-out refund of another workspace as committed or refunded', async () => {
    await insertOrder(own, orderId);
    await insertPaidOutSoldOutJob(own, orderId);

    expect(await Promise.all([repository().platformCommittedCents(other, orderId), repository().platformRefundedCents(other, orderId)])).toEqual([0, 0]);
    expect(await Promise.all([repository().platformCommittedCents(own, orderId), repository().platformRefundedCents(own, orderId)])).toEqual([900, 900]);
  });

  it('sums staff refunds per order only for the calling workspace', async () => {
    await insertOrder(own, orderId);
    await insertOrder(other, otherOrderId);
    await insertPaidOutRefund(own, orderId);
    await insertPaidOutRefund(other, otherOrderId);

    expect(await repository().refundedCentsByOrder(own, [orderId, otherOrderId])).toEqual(new Map([[orderId, 700]]));
  });

  it('sums sold-out refunds per order only for the calling workspace', async () => {
    await insertOrder(own, orderId);
    await insertOrder(other, otherOrderId);
    await insertPaidOutSoldOutJob(own, orderId);
    await insertPaidOutSoldOutJob(other, otherOrderId);

    expect(await repository().refundedCentsByOrder(own, [orderId, otherOrderId])).toEqual(new Map([[orderId, 900]]));
  });

  it('reports active refunds only for orders of the calling workspace', async () => {
    await insertOrder(own, orderId);
    await insertOrder(other, otherOrderId);
    await database.db.insert(orderStaffRefunds).values([staffRefund(own, orderId), staffRefund(other, otherOrderId)]);

    expect(await repository().activeRefundByOrder(own, [orderId, otherOrderId])).toEqual(new Map([[orderId, { status: 'pending', amountCents: 700 }]]));
  });

  it('sees no label when only another workspace holds a shipment with the same order id', async () => {
    await insertOrder(own, orderId);
    await insertBoughtShipment(other, orderId);

    expect(await repository().hasLabel(own, orderId)).toBe(false);
    expect(await repository().hasLabel(other, orderId)).toBe(true);
  });
});

describe('staff refund writes of two workspaces', () => {
  it('refuses to refund an order that belongs to another workspace before any decision', async () => {
    await insertOrder(own, orderId);
    const decide = vi.fn(() => err(appError('conflict', 'Not reached')));

    expect(await repository().create(other, { orderId, requestKey, actorUserId: 'staff', now, decide })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(decide).not.toHaveBeenCalled();
  });

  it('hands the decision no refund that another workspace stored under the same request key', async () => {
    await insertOrder(own, orderId);
    await insertOrder(other, otherOrderId);
    await database.db.insert(orderStaffRefunds).values(staffRefund(other, otherOrderId));

    expect(await decisionStateFor()).toMatchObject({ sameRequest: null, waiting: null, platformCommittedCents: 0 });
  });

  it('names a waiting refund, not a used request key, when only another workspace used the key', async () => {
    await insertOrder(own, orderId);
    await insertOrder(other, otherOrderId);
    await database.db.insert(orderStaffRefunds).values([
      staffRefund(other, otherOrderId),
      { ...staffRefund(own, orderId), id: `waiting-${orderId}`, requestKey: `earlier-${requestKey}`, idempotencyKey: `waiting-${orderId}` },
    ]);

    const refused = await createOwnRefund();

    expect(refused).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(refused).not.toMatchObject({ error: { message: 'This refund request key was already used' } });
  });

  it('binds the calling workspace when it takes a refunded order off the packing list', async () => {
    await insertOrder(own, orderId, { fulfilmentStatus: 'to_pack' });
    statements.length = 0;

    expect(await createOwnRefund({ removedFromPackingList: true })).toMatchObject({ ok: true, value: { created: true } });

    expect(parametersOf('update "orders"', '"fulfilment_status"')).toEqual([expect.arrayContaining([own, orderId])]);
    expect(await orderRow(orderId)).toMatchObject({ fulfilmentStatus: null });
  });
});

describe('external refunds of two workspaces', () => {
  it('ignores a bought label that another workspace holds for the same order id', async () => {
    await insertOrder(own, orderId, { fulfilmentStatus: 'to_pack' });
    await insertBoughtShipment(other, orderId);

    expect(await applyExternalRefund()).toBe('applied');

    expect(await orderRow(orderId)).toMatchObject({ fulfilmentStatus: null, externalRefundFulfilmentEventId: `evt_${orderId}` });
  });

  it('binds the calling workspace when it records an event whose issued goods cannot be matched', async () => {
    const line: OrderLine = {
      productId, name: 'Printed item', productType: 'physical', quantity: 3, grossCents: 5000, netCents: 5000, vatRate: 'exempt',
      vatCents: 0, vatExemptionBasis: null, issuedCount: 1,
    };
    await insertOrder(own, orderId, { fulfilmentStatus: 'to_pack', lines: [line] });
    await database.db.insert(stockEvents).values({ tenantId: own, productId, type: 'committed', quantity: -2, reference: { orderId }, occurredAt: now });
    statements.length = 0;

    expect(await applyExternalRefund()).toBe('issued_stock_unmapped');

    expect(parametersOf('update "orders"', '"external_refund_fulfilment_event_id"')).toEqual([expect.arrayContaining([own, orderId])]);
    expect(await orderRow(orderId)).toMatchObject({ fulfilmentStatus: 'to_pack', externalRefundFulfilmentEventId: `evt_${orderId}` });
  });
});

describe('shipping a refunded order anyway in two workspaces', () => {
  const shipAnyway = (tenantId: string) => repository().shipAnyway(tenantId, orderId, { actorUserId: 'staff', now });

  it('refuses an order that belongs to another workspace', async () => {
    await insertOrder(own, orderId, { status: 'refunded' });
    const stockBefore = await stockRows();

    expect(await shipAnyway(other)).toMatchObject({ ok: false, error: { code: 'not_found' } });

    expect(await orderRow(orderId)).toMatchObject({ fulfilmentStatus: null });
    expect(await stockRows()).toEqual(stockBefore);
  });

  it('binds the calling workspace when it puts the order back on the packing list', async () => {
    await insertOrder(own, orderId, { status: 'refunded' });
    statements.length = 0;

    expect(await shipAnyway(own)).toMatchObject({ ok: true, value: { fulfilmentStatus: 'to_pack' } });

    expect(parametersOf('update "orders"', '"fulfilment_status"')).toEqual([expect.arrayContaining([own, orderId])]);
  });
});
