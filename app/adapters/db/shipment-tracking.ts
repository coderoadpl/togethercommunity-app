import { and, asc, eq, isNotNull, lte, or, sql } from 'drizzle-orm';

import { shipmentTrackingEventSchema, shipxEnvironmentSchema, type ShipmentTrackingEvent } from '#core/domain/index.js';
import type { ShipmentTrackingRepository } from '#core/server/index.js';

import type { Db } from './client.js';
import { orderShipmentTrackingEvents, orderShipments, shipxTrackingWebhooks } from './shipx-schema.js';

type EventRow = typeof orderShipmentTrackingEvents.$inferSelect;

const toEvent = (row: EventRow): ShipmentTrackingEvent => shipmentTrackingEventSchema.parse({
  id: row.id,
  provider: row.provider,
  providerShipmentId: row.providerShipmentId,
  providerEventId: row.providerEventId,
  rawStatus: row.rawStatus,
  status: row.status,
  occurredAt: new Date(row.occurredAt).toISOString(),
  receivedAt: new Date(row.receivedAt).toISOString(),
  details: row.details,
});

export const createShipmentTrackingRepository = (db: Db): ShipmentTrackingRepository => ({
  record: async (event) => {
    const inserted = await db.insert(orderShipmentTrackingEvents).values({
      ...(event.id === undefined ? {} : { id: event.id }),
      tenantId: event.tenantId,
      orderId: event.orderId,
      provider: event.provider,
      providerShipmentId: event.providerShipmentId,
      providerEventId: event.providerEventId,
      rawStatus: event.rawStatus,
      status: event.status,
      occurredAt: event.occurredAt,
      receivedAt: event.receivedAt,
      details: event.details,
    }).onConflictDoNothing({ target: [orderShipmentTrackingEvents.provider, orderShipmentTrackingEvents.providerEventId] }).returning({ id: orderShipmentTrackingEvents.id });
    return inserted.length > 0;
  },
  list: async (tenantId, orderId) => {
    const rows = await db.select().from(orderShipmentTrackingEvents)
      .where(and(eq(orderShipmentTrackingEvents.tenantId, tenantId), eq(orderShipmentTrackingEvents.orderId, orderId)))
      .orderBy(asc(orderShipmentTrackingEvents.occurredAt), asc(orderShipmentTrackingEvents.sequence));
    return rows.map(toEvent);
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
    return rows.flatMap((row) => row.shipmentId === null ? [] : [{ ...row, environment: shipxEnvironmentSchema.parse(row.environment), shipmentId: row.shipmentId }]);
  },
  scheduleShipx: async (tenantId, orderId, dueAt) => {
    await db.update(orderShipments).set({ trackingRefreshDueAt: dueAt }).where(and(
      eq(orderShipments.tenantId, tenantId), eq(orderShipments.orderId, orderId), eq(orderShipments.provider, 'inpost_shipx'), isNotNull(orderShipments.boughtAt),
    ));
  },
  settleShipx: async (tenantId, orderId, dueAt, observedAt, status) => {
    void status;
    await db.update(orderShipments).set({ trackingRefreshDueAt: dueAt, trackingObservedAt: observedAt, updatedAt: observedAt ?? sql`${orderShipments.updatedAt}` }).where(and(
      eq(orderShipments.tenantId, tenantId), eq(orderShipments.orderId, orderId), eq(orderShipments.provider, 'inpost_shipx'),
    ));
  },
  findShipxWebhook: async (hash) => {
    const [row] = await db.select({ tenantId: shipxTrackingWebhooks.tenantId, environment: shipxTrackingWebhooks.environment, organizationId: shipxTrackingWebhooks.organizationId })
      .from(shipxTrackingWebhooks).where(eq(shipxTrackingWebhooks.hash, hash)).limit(1);
    return row === undefined ? null : { ...row, environment: shipxEnvironmentSchema.parse(row.environment) };
  },
  findShipxShipment: async ({ tenantId, environment, organizationId, shipmentId, trackingNumber }) => {
    const identifier = or(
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
