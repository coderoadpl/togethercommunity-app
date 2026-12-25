import { and, asc, eq, isNotNull, lte, sql } from 'drizzle-orm';

import { shipmentTrackingEventSchema, shipmentTrackingReadingSchema, shipxEnvironmentSchema, type ShipmentTrackingEvent } from '#core/domain/index.js';
import type { ShipmentTrackingEventInput, ShipmentTrackingRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { orderFulfilmentEvents } from './order-fulfilment-schema.js';
import { orderShipmentTrackingEvents, orderShipments, shipxTrackingWebhooks } from './shipx-schema.js';

type EventRow = typeof orderShipmentTrackingEvents.$inferSelect;

const toEvent = (row: EventRow, dispatch: typeof orderFulfilmentEvents.$inferSelect | undefined): ShipmentTrackingEvent => shipmentTrackingEventSchema.parse({
  id: row.id,
  provider: row.provider,
  providerShipmentId: row.providerShipmentId,
  rawStatus: row.rawStatus,
  status: row.status,
  occurredAt: new Date(row.occurredAt).toISOString(),
  receivedAt: new Date(row.receivedAt).toISOString(),
  source: row.details['source'],
  trackingNumber: row.details['trackingNumber'] ?? null,
  shipped: dispatch?.payload.trackingEventId === row.providerEventId,
  emailQueued: dispatch?.payload.trackingEventId === row.providerEventId && dispatch.payload.emailQueued === true,
  details: row.details,
});

export const recordShipmentTrackingEvent = async (db: Db, event: ShipmentTrackingEventInput): Promise<boolean> => {
  const inserted = await db.insert(orderShipmentTrackingEvents).values({
    ...(event.id === undefined ? {} : { id: event.id }),
    tenantId: event.tenantId,
    orderId: event.orderId,
    environment: event.environment,
    provider: event.provider,
    providerShipmentId: event.providerShipmentId,
    providerEventId: event.providerEventId,
    rawStatus: event.rawStatus,
    status: event.status,
    occurredAt: event.occurredAt,
    receivedAt: event.receivedAt,
    details: { ...event.details, source: event.source, trackingNumber: event.trackingNumber },
  }).onConflictDoNothing({ target: [
    orderShipmentTrackingEvents.tenantId,
    orderShipmentTrackingEvents.environment,
    orderShipmentTrackingEvents.provider,
    orderShipmentTrackingEvents.providerEventId,
  ] }).returning({ id: orderShipmentTrackingEvents.id });
  return inserted.length > 0;
};

export const createShipmentTrackingRepository = (db: Db): ShipmentTrackingRepository => ({
  record: (event) => db.transaction(async (tx) => {
    await tx.select({ id: orderShipments.id }).from(orderShipments)
      .where(and(eq(orderShipments.tenantId, event.tenantId), eq(orderShipments.orderId, event.orderId))).for('update');
    return recordShipmentTrackingEvent(tx, event);
  }, { isolationLevel: 'read committed' }),
  list: async (tenantId, orderId) => {
    const rows = await db.select().from(orderShipmentTrackingEvents)
      .where(and(eq(orderShipmentTrackingEvents.tenantId, tenantId), eq(orderShipmentTrackingEvents.orderId, orderId)))
      .orderBy(asc(orderShipmentTrackingEvents.occurredAt), asc(orderShipmentTrackingEvents.sequence));
    const [dispatch] = await db.select().from(orderFulfilmentEvents).where(and(
      eq(orderFulfilmentEvents.tenantId, tenantId), eq(orderFulfilmentEvents.orderId, orderId),
    ));
    return rows.map((row) => toEvent(row, dispatch));
  },
  listInStoredOrder: async (tenantId, orderId) => {
    const rows = await db.select({
      provider: orderShipmentTrackingEvents.provider,
      providerShipmentId: orderShipmentTrackingEvents.providerShipmentId,
      status: orderShipmentTrackingEvents.status,
      source: sql<unknown>`${orderShipmentTrackingEvents.details}->>'source'`,
    }).from(orderShipmentTrackingEvents)
      .where(and(eq(orderShipmentTrackingEvents.tenantId, tenantId), eq(orderShipmentTrackingEvents.orderId, orderId)))
      .orderBy(asc(orderShipmentTrackingEvents.sequence));
    return rows.map((row) => shipmentTrackingReadingSchema.parse(row));
  },
  listDueShipx: async (now, limit) => {
    const rows = await db.select({
      tenantId: orderShipments.tenantId,
      orderId: orderShipments.orderId,
      environment: orderShipments.environment,
      organizationId: orderShipments.organizationId,
      shipmentId: orderShipments.providerShipmentId,
      status: orderShipments.status,
      trackingNumber: orderShipments.trackingNumber,
      trackingRefreshDueAt: orderShipments.trackingRefreshDueAt,
    }).from(orderShipments).where(and(
      eq(orderShipments.provider, 'inpost_shipx'),
      isNotNull(orderShipments.providerShipmentId),
      isNotNull(orderShipments.boughtAt),
      isNotNull(orderShipments.trackingRefreshDueAt),
      lte(orderShipments.trackingRefreshDueAt, now),
    )).orderBy(asc(orderShipments.trackingRefreshDueAt), asc(orderShipments.updatedAt)).limit(limit);
    return rows.flatMap((row) => row.shipmentId === null || row.trackingRefreshDueAt === null ? [] : [{ ...row, trackingRefreshDueAt: row.trackingRefreshDueAt, environment: shipxEnvironmentSchema.parse(row.environment), shipmentId: row.shipmentId }]);
  },
  scheduleShipx: async (tenantId, orderId, dueAt, trigger) => {
    const next = trigger === 'webhook'
      ? sql`case when ${orderShipments.trackingRefreshDueAt} = ${dueAt}::timestamptz then ${dueAt}::timestamptz + interval '1 microsecond' else ${dueAt}::timestamptz end`
      : sql`least(${orderShipments.trackingRefreshDueAt}, ${dueAt}::timestamptz)`;
    await db.update(orderShipments).set({ trackingRefreshDueAt: next }).where(and(
      eq(orderShipments.tenantId, tenantId), eq(orderShipments.orderId, orderId), eq(orderShipments.provider, 'inpost_shipx'), isNotNull(orderShipments.boughtAt),
    ));
  },
  settleShipx: async (tenantId, orderId, dueAt, observedAt, expectedDueAt) => {
    await db.update(orderShipments).set({
      trackingRefreshDueAt: dueAt,
      ...(observedAt === null ? {} : { trackingObservedAt: sql`greatest(${orderShipments.trackingObservedAt}, ${observedAt}::timestamptz)` }),
    }).where(and(
      eq(orderShipments.trackingRefreshDueAt, expectedDueAt),
      eq(orderShipments.tenantId, tenantId), eq(orderShipments.orderId, orderId), eq(orderShipments.provider, 'inpost_shipx'),
    ));
  },
  findShipxWebhook: async (hash) => {
    const [row] = await db.select({ tenantId: shipxTrackingWebhooks.tenantId, environment: shipxTrackingWebhooks.environment, organizationId: shipxTrackingWebhooks.organizationId })
      .from(shipxTrackingWebhooks).where(eq(shipxTrackingWebhooks.hash, hash)).limit(1);
    return row === undefined ? null : { ...row, environment: shipxEnvironmentSchema.parse(row.environment) };
  },
  findShipxShipment: async ({ tenantId, environment, organizationId, shipmentId, trackingNumber }) => {
    const identifier = and(
      ...(shipmentId === undefined ? [] : [eq(orderShipments.providerShipmentId, shipmentId)]),
      ...(trackingNumber === undefined ? [] : [eq(orderShipments.trackingNumber, trackingNumber)]),
    );
    if (identifier === undefined) return null;
    const [row] = await db.select({ orderId: orderShipments.orderId }).from(orderShipments).where(and(
      eq(orderShipments.tenantId, tenantId),
      eq(orderShipments.provider, 'inpost_shipx'),
      eq(orderShipments.environment, environment),
      eq(orderShipments.organizationId, organizationId),
      identifier,
    )).limit(1);
    return row ?? null;
  },
  rotateShipxWebhook: async (tenantId, environment, organizationId, nonce, hash) => {
    const rows = await db.insert(shipxTrackingWebhooks).values({ tenantId, environment, organizationId, nonce, hash, generation: nonce, updatedAt: new Date().toISOString() })
      .onConflictDoUpdate({ target: [shipxTrackingWebhooks.tenantId, shipxTrackingWebhooks.environment], set: { organizationId, nonce, hash, generation: nonce, updatedAt: new Date().toISOString() } }).returning({ tenantId: shipxTrackingWebhooks.tenantId });
    return rows.length > 0;
  },
  readShipxWebhook: async (tenantId, environment, organizationId) => {
    const [row] = await db.select({ nonce: shipxTrackingWebhooks.nonce, hash: shipxTrackingWebhooks.hash }).from(shipxTrackingWebhooks).where(and(
      eq(shipxTrackingWebhooks.tenantId, tenantId), eq(shipxTrackingWebhooks.environment, environment), eq(shipxTrackingWebhooks.organizationId, organizationId),
    )).limit(1);
    return row ?? null;
  },
});
