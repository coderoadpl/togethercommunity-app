import { and, desc, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';

import {
  appError,
  deliveryCorrectionAllowed,
  err,
  isActiveStaffRefundStatus,
  notFound,
  ok,
  orderLineQuantity,
  orderSchema,
  orderStaffRefundSchema,
  PLATFORM_COMMITTED_REFUND_STATUSES,
  PLATFORM_REFUNDED_STATUSES,
  SHIPX_OPERATION_LEASE_MS,
  SHIPX_STATUS_CANCELED,
  shipAnywayBlocker,
  STAFF_REFUND_WAITING_STATUSES,
  staffRefundWaitingConflict,
  type Order,
  type OrderStaffRefund,
  type OrderLine,
  type StockQuantity,
} from '#core/domain/index.js';
import type { OrderStaffRefundRepository } from '#core/server/index.js';

import { orders } from './app-schema.js';
import type { Db } from './client.js';
import { discardUnattemptedFurgonetkaShipment } from './furgonetka-shipments.js';
import { normalizeOrderDates } from './order-dates.js';
import { orderRefundJobs } from './order-refund-job-schema.js';
import { isoOrNull } from './order-refund-jobs.js';
import { orderStaffRefunds } from './order-staff-refund-schema.js';
import { createShipxShipmentRepository } from './shipx.js';
import { orderShipments } from './shipx-schema.js';
import { returnableOrderStock, returnCommittedOrderStock, takeBackReturnedOrderStock } from './stock.js';

type Executor = Parameters<Parameters<Db['transaction']>[0]>[0];

// One bind parameter per id; Postgres refuses a statement with more than 65,535.
const ORDER_ID_CHUNK_SIZE = 1000;

export const toStaffRefund = (row: typeof orderStaffRefunds.$inferSelect): OrderStaffRefund => orderStaffRefundSchema.parse({
  ...row,
  nextAttemptAt: isoOrNull(row.nextAttemptAt),
  lockedAt: isoOrNull(row.lockedAt),
  submittedAt: isoOrNull(row.submittedAt),
  permissionBlockedAt: isoOrNull(row.permissionBlockedAt),
  buyerNotifiedAt: isoOrNull(row.buyerNotifiedAt),
  createdAt: new Date(row.createdAt).toISOString(),
  updatedAt: new Date(row.updatedAt).toISOString(),
});

const parseOrder = (row: Order): Order => orderSchema.parse(normalizeOrderDates(row));

const ofOrder = (tenantId: string, orderId: string) =>
  and(eq(orderStaffRefunds.tenantId, tenantId), eq(orderStaffRefunds.orderId, orderId));

const removeFromPackingList = async (tx: Executor, tenantId: string, orderId: string, externalRefundFulfilmentEventId?: string): Promise<void> => {
  await tx.update(orders)
    .set({ fulfilmentStatus: null, externalRefundFulfilmentEventId })
    .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId), eq(orders.fulfilmentStatus, 'to_pack')));
};

type Counted = 'committed' | 'observed';

const countedStaffRefunds = (counted: Counted) => (counted === 'committed'
  ? inArray(orderStaffRefunds.status, [...PLATFORM_COMMITTED_REFUND_STATUSES])
  : and(inArray(orderStaffRefunds.status, [...PLATFORM_REFUNDED_STATUSES]), isNotNull(orderStaffRefunds.providerRefundId)));

const countedSoldOutRefunds = (counted: Counted) => (counted === 'committed'
  ? inArray(orderRefundJobs.status, [...PLATFORM_COMMITTED_REFUND_STATUSES])
  : and(inArray(orderRefundJobs.status, [...PLATFORM_REFUNDED_STATUSES]), isNotNull(orderRefundJobs.providerRefundId)));

const committedCents = async (
  executor: Pick<Executor, 'select'>,
  tenantId: string,
  orderId: string,
  counted: Counted = 'committed',
): Promise<number> => {
  const [staff] = await executor.select({ cents: sql<string>`coalesce(sum(${orderStaffRefunds.amountCents}), 0)` })
    .from(orderStaffRefunds)
    .where(and(ofOrder(tenantId, orderId), countedStaffRefunds(counted)));
  const [soldOut] = await executor.select({ cents: sql<string>`coalesce(sum(${orderRefundJobs.amountCents}), 0)` })
    .from(orderRefundJobs)
    .where(and(
      eq(orderRefundJobs.tenantId, tenantId),
      eq(orderRefundJobs.orderId, orderId),
      countedSoldOutRefunds(counted),
    ));
  return Number(staff?.cents ?? 0) + Number(soldOut?.cents ?? 0);
};

// A carrier attempt that failed or was given up is deleted, so any remaining row, even a claim the carrier has not
// been called for yet, may still become a bought label.
const labelBought = async (executor: Pick<Executor, 'select'>, tenantId: string, orderId: string): Promise<boolean> => {
  const [row] = await executor.select({ id: orderShipments.id }).from(orderShipments)
    .where(and(eq(orderShipments.tenantId, tenantId), eq(orderShipments.orderId, orderId)))
    .limit(1);
  return row !== undefined;
};

const insertConflict = async (executor: Pick<Executor, 'select'>, tenantId: string, requestKey: string) => {
  const [sameKey] = await executor.select({ id: orderStaffRefunds.id }).from(orderStaffRefunds)
    .where(and(eq(orderStaffRefunds.tenantId, tenantId), eq(orderStaffRefunds.requestKey, requestKey)));
  return sameKey === undefined ? staffRefundWaitingConflict() : appError('conflict', 'This refund request key was already used');
};

const unissuedOrderStock = (stock: readonly StockQuantity[], lines: readonly OrderLine[]): StockQuantity[] | null => {
  const unissued: StockQuantity[] = [];
  for (const item of stock) {
    const matching = lines.filter((line) => line.productId === item.productId);
    const [line] = matching;
    if (line === undefined || matching.length !== 1 || orderLineQuantity(line) !== item.quantity) return null;
    const issued = line.productType === 'physical' ? line.issuedCount : 0;
    if (issued === null || !Number.isSafeInteger(issued) || issued < 0 || issued > item.quantity) return null;
    if (issued < item.quantity) unissued.push({ ...item, quantity: item.quantity - issued });
  }
  return unissued;
};

export const createOrderStaffRefundRepository = (db: Db): OrderStaffRefundRepository => ({
  create: async (tenantId, input) => db.transaction(async (tx) => {
    const [orderRow] = await tx.select().from(orders)
      .where(and(eq(orders.tenantId, tenantId), eq(orders.id, input.orderId)))
      .for('update');
    if (orderRow === undefined) return err(notFound('Order not found'));
    const order = parseOrder(orderRow);
    const [sameRequest] = await tx.select().from(orderStaffRefunds)
      .where(and(eq(orderStaffRefunds.tenantId, tenantId), eq(orderStaffRefunds.requestKey, input.requestKey)));
    const [waiting] = await tx.select().from(orderStaffRefunds)
      .where(and(ofOrder(tenantId, input.orderId), inArray(orderStaffRefunds.status, [...STAFF_REFUND_WAITING_STATUSES])))
      .limit(1);
    const decision = input.decide({
      order,
      platformCommittedCents: await committedCents(tx, tenantId, input.orderId),
      sameRequest: sameRequest === undefined ? null : toStaffRefund(sameRequest),
      waiting: waiting === undefined ? null : toStaffRefund(waiting),
      hasLabel: await labelBought(tx, tenantId, input.orderId),
    });
    if (!decision.ok) return decision;
    if (decision.value.kind === 'existing') return ok({ refund: decision.value.refund, created: false, returnedToStock: [] });
    const refund = orderStaffRefundSchema.parse(decision.value.refund);
    if (refund.tenantId !== tenantId || refund.orderId !== input.orderId || refund.requestKey !== input.requestKey) {
      throw new Error(`Staff refund ${refund.id} does not belong to the locked order`);
    }
    const [inserted] = await tx.insert(orderStaffRefunds).values({ ...refund, packingChoiceOffered: decision.value.packingChoiceOffered }).onConflictDoNothing().returning();
    if (inserted === undefined) return err(await insertConflict(tx, tenantId, input.requestKey));
    const returnedToStock = refund.restocked
      ? await returnCommittedOrderStock(tx, tenantId, {
        orderId: input.orderId, actorUserId: input.actorUserId, now: input.now,
        stock: await returnableOrderStock(tx, tenantId, input.orderId),
      })
      : [];
    if (refund.removedFromPackingList) await removeFromPackingList(tx, tenantId, input.orderId);
    return ok({ refund: toStaffRefund(inserted), created: true, returnedToStock });
  }, { isolationLevel: 'read committed' }),
  listByOrder: async (tenantId, orderId) =>
    (await db.select().from(orderStaffRefunds)
      .where(ofOrder(tenantId, orderId))
      .orderBy(desc(orderStaffRefunds.createdAt), desc(orderStaffRefunds.id)))
      .map(toStaffRefund),
  platformCommittedCents: async (tenantId, orderId) => committedCents(db, tenantId, orderId),
  platformRefundedCents: async (tenantId, orderId) => committedCents(db, tenantId, orderId, 'observed'),
  hasLabel: async (tenantId, orderId) => labelBought(db, tenantId, orderId),
  refundedCentsByOrder: async (tenantId, orderIds) => {
    const committed = new Map<string, number>();
    for (let start = 0; start < orderIds.length; start += ORDER_ID_CHUNK_SIZE) {
      const chunk = orderIds.slice(start, start + ORDER_ID_CHUNK_SIZE);
      const staff = await db.select({ orderId: orderStaffRefunds.orderId, cents: sql<string>`sum(${orderStaffRefunds.amountCents})` })
        .from(orderStaffRefunds)
        .where(and(
          eq(orderStaffRefunds.tenantId, tenantId),
          inArray(orderStaffRefunds.orderId, chunk),
          countedStaffRefunds('observed'),
        ))
        .groupBy(orderStaffRefunds.orderId);
      const soldOut = await db.select({ orderId: orderRefundJobs.orderId, cents: sql<string>`sum(${orderRefundJobs.amountCents})` })
        .from(orderRefundJobs)
        .where(and(
          eq(orderRefundJobs.tenantId, tenantId),
          inArray(orderRefundJobs.orderId, chunk),
          countedSoldOutRefunds('observed'),
        ))
        .groupBy(orderRefundJobs.orderId);
      for (const row of [...staff, ...soldOut]) committed.set(row.orderId, (committed.get(row.orderId) ?? 0) + Number(row.cents));
    }
    return committed;
  },
  activeRefundByOrder: async (tenantId, orderIds) => {
    if (orderIds.length === 0) return new Map();
    const latest = await db.selectDistinctOn([orderStaffRefunds.orderId], { orderId: orderStaffRefunds.orderId, status: orderStaffRefunds.status, amountCents: orderStaffRefunds.amountCents })
      .from(orderStaffRefunds)
      .where(and(eq(orderStaffRefunds.tenantId, tenantId), inArray(orderStaffRefunds.orderId, [...orderIds])))
      .orderBy(orderStaffRefunds.orderId, desc(orderStaffRefunds.createdAt), desc(orderStaffRefunds.id));
    return new Map(latest.flatMap((row) => isActiveStaffRefundStatus(row.status) ? [[row.orderId, { status: row.status, amountCents: row.amountCents }]] : []));
  },
  returnableStock: async (tenantId, orderId) => returnableOrderStock(db, tenantId, orderId),
  noteChargeRefunded: async (tenantId, orderId, now) =>
    (await db.update(orderStaffRefunds)
      .set({ nextAttemptAt: now, updatedAt: now })
      .where(and(ofOrder(tenantId, orderId), or(
        eq(orderStaffRefunds.status, 'pending'),
        and(eq(orderStaffRefunds.status, 'blocked_permission'), isNull(orderStaffRefunds.providerRefundId)),
      )))
      .returning())
      .map(toStaffRefund),
  applyExternalRefundFulfilment: async (tenantId, input) => db.transaction(async (tx) => {
    const [order] = await tx.select({
      fulfilmentStatus: orders.fulfilmentStatus, cancelReason: orders.cancelReason, mode: orders.mode,
      lines: orders.lines, amountCents: orders.amountCents, externalRefundFulfilmentEventId: orders.externalRefundFulfilmentEventId,
    }).from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.id, input.orderId))).for('update');
    if (order === undefined) return 'order_missing';
    if (order.externalRefundFulfilmentEventId !== null) return 'already_applied';
    if (order.cancelReason !== null) return 'cancelled_order';
    if (order.fulfilmentStatus !== 'to_pack') return 'not_to_pack';

    const preservesLegacyStaffChoice = and(isNull(orderStaffRefunds.packingChoiceOffered), or(
      ne(orderStaffRefunds.status, 'failed'),
      ne(orderStaffRefunds.kind, 'amount'),
      gte(orderStaffRefunds.amountCents, order.amountCents),
      eq(orderStaffRefunds.restocked, true),
      eq(orderStaffRefunds.removedFromPackingList, true),
    ));
    const preservesStaffFulfilmentChoice = or(eq(orderStaffRefunds.packingChoiceOffered, true), preservesLegacyStaffChoice);
    const [staffRefund] = await tx.select({ id: orderStaffRefunds.id }).from(orderStaffRefunds)
      .where(and(ofOrder(tenantId, input.orderId), preservesStaffFulfilmentChoice)).limit(1);
    if (staffRefund !== undefined) return 'staff_refund_exists';

    const shipments = await tx.select().from(orderShipments)
      .where(and(eq(orderShipments.tenantId, tenantId), eq(orderShipments.orderId, input.orderId))).for('update');
    const shipmentCheck = deliveryCorrectionAllowed({ status: 'refunded', fulfilmentStatus: order.fulfilmentStatus }, shipments);
    if (!shipmentCheck.ok) {
      if (shipmentCheck.error.code === 'delivery_correction_shipment_bought') return 'label_bought';
      if (shipments.some((shipment) => shipment.provider === 'furgonetka')) {
        const discarded = await discardUnattemptedFurgonetkaShipment(tx, tenantId, input.orderId, { actorUserId: null, now: input.now },
          { reason: 'external_full_refund', providerEventId: input.providerEventId });
        if (discarded === 'lease_held') return 'shipment_in_progress';
        if (discarded === 'not_discardable') return 'shipment_exists';
      } else {
        const claimed = shipments.find((shipment) => shipment.status !== SHIPX_STATUS_CANCELED
          && shipment.providerShipmentId === null && shipment.operationToken !== null);
        if (claimed === undefined) return 'shipment_exists';
        const cutoff = Date.parse(input.now) - SHIPX_OPERATION_LEASE_MS;
        if (claimed.operationStartedAt !== null && Date.parse(claimed.operationStartedAt) >= cutoff) return 'shipment_in_progress';
        if (claimed.createAttemptedAt !== null) return 'shipment_exists';
        const discarded = await createShipxShipmentRepository(tx).discardUnconfirmed(
          tenantId, input.orderId, new Date(cutoff).toISOString(), { actorUserId: null, at: input.now },
        );
        if (!discarded) return 'shipment_in_progress';
      }
    }

    const liveOrder = order.mode !== 'test';
    const restock = liveOrder && input.refundSucceeded;
    const productLines = (order.lines ?? []).filter((line) => line.productType !== 'shipping');
    const hasIssuedStock = restock && productLines.some((line) => line.productType === 'physical' && (line.issuedCount ?? 0) > 0);
    const returnable = restock ? await returnableOrderStock(tx, tenantId, input.orderId) : [];
    const stock = hasIssuedStock ? unissuedOrderStock(returnable, productLines) : returnable;
    if (stock === null) {
      await tx.update(orders).set({ externalRefundFulfilmentEventId: input.providerEventId })
        .where(and(eq(orders.tenantId, tenantId), eq(orders.id, input.orderId)));
      return 'issued_stock_unmapped';
    }

    await removeFromPackingList(tx, tenantId, input.orderId, input.providerEventId);
    if (restock) await returnCommittedOrderStock(tx, tenantId, { ...input, stock, actorUserId: null });
    return liveOrder && !input.refundSucceeded ? 'refund_success_unconfirmed' : 'applied';
  }, { isolationLevel: 'read committed' }),
  shipAnyway: async (tenantId, orderId, input) => db.transaction(async (tx) => {
    const [row] = await tx.select().from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId))).for('update');
    if (row === undefined) return err(notFound('Order not found'));
    const blocker = shipAnywayBlocker(parseOrder(row));
    if (blocker !== null) return err(blocker);
    const takenBack = await takeBackReturnedOrderStock(tx, tenantId, { orderId, ...input });
    if (!takenBack.ok) return takenBack;
    const [updated] = await tx.update(orders)
      .set({ fulfilmentStatus: 'to_pack' })
      .where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId), isNull(orders.fulfilmentStatus)))
      .returning();
    if (updated === undefined) return err(appError('conflict', 'The order is already on the packing list or shipped'));
    return ok(parseOrder(updated));
  }, { isolationLevel: 'read committed' }),
});
