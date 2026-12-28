import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { appError, carrierShipmentAllowed, correctedLinePersonalization, err, notFound, ok, orderDeliveryDetails, orderSchema, orderShipmentAllowed, validation, type AppError, type Result } from '#core/domain/index.js';
import type { OrderFulfilmentRepository, OrderPersonalizationRepository } from '#core/server/index.js';
import type { Db } from './client.js';
import { members, orders } from './app-schema.js';
import { lockEmailEventErasure } from './email-event-erasure.js';
import { contactForMember } from './email-send-ownership.js';
import { createEmailOutboxRepository } from './email-outbox.js';
import { orderFulfilmentEvents } from './order-fulfilment-schema.js';
import { normalizeOrderDates } from './order-dates.js';
import { createOrderRepository } from './repositories.js';
import { orderShipmentTrackingEvents, orderShipments } from './shipx-schema.js';

const lockShipmentRecipient = async (tx: Db, tenantId: string, orderId: string) => {
  await lockEmailEventErasure(tx, tenantId);
  const [owner] = await tx.select({ memberId: orders.memberId }).from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.id, orderId)));
  if (owner === undefined) return null;
  // A delivery correction locks the member before the order without the erasure lock, so the opposite order here would deadlock with it.
  const [member] = await tx.select({ email: members.email }).from(members)
    .where(and(eq(members.tenantId, tenantId), eq(members.id, owner.memberId), isNull(members.deletedAt))).for('share');
  return { memberId: owner.memberId, email: member?.email ?? null };
};

export const createOrderFulfilmentRepository = (db: Db): OrderFulfilmentRepository => {
  const details = createOrderRepository(db);
  return {
    ship: async (tenantId, input) => {
      let rejected: Result<never, AppError> | null = null;
      const result = await db.transaction(async (tx) => {
        const recipient = input.email === null ? null : await lockShipmentRecipient(tx, tenantId, input.orderId);
        const [row] = await tx.select().from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.id, input.orderId))).for('update');
        if (row === undefined) return err(notFound('Order was not found'));
        if (recipient !== null && row.memberId !== recipient.memberId) return err(appError('fulfilment_conflict', 'The order was assigned to another member.'));
        const lockedOrder = orderSchema.parse(normalizeOrderDates(row));
        const allowed = input.trackingEventId === undefined ? orderShipmentAllowed(lockedOrder) : carrierShipmentAllowed(lockedOrder);
        if (!allowed.ok) return allowed;
        if (input.trackingEventId !== undefined) {
          const [event] = await tx.select({ id: orderShipmentTrackingEvents.id }).from(orderShipments)
            .innerJoin(orderShipmentTrackingEvents, and(
              eq(orderShipmentTrackingEvents.tenantId, orderShipments.tenantId), eq(orderShipmentTrackingEvents.orderId, orderShipments.orderId),
              eq(orderShipmentTrackingEvents.provider, orderShipments.provider), eq(orderShipmentTrackingEvents.environment, orderShipments.environment),
              eq(orderShipmentTrackingEvents.providerShipmentId, orderShipments.providerShipmentId), eq(orderShipmentTrackingEvents.rawStatus, orderShipments.status),
            )).where(and(
              eq(orderShipments.tenantId, tenantId), eq(orderShipments.orderId, input.orderId),
              eq(orderShipments.provider, input.shipment.carrier === 'inpost' ? 'inpost_shipx' : 'furgonetka'),
              isNotNull(orderShipments.boughtAt), eq(orderShipments.trackingNumber, input.shipment.trackingNumber),
              eq(orderShipmentTrackingEvents.providerEventId, input.trackingEventId),
              sql`${orderShipmentTrackingEvents.details}->>'source' IN ('poll', 'manual_refresh')`,
            )).for('share');
          if (event === undefined) return err(appError('fulfilment_conflict', 'The carrier observation is no longer current.'));
        }
        if (lockedOrder.shipping?.carrier === 'furgonetka' || input.shipment.carrier === 'furgonetka') {
          const [label] = await tx.select({ status: orderShipments.status }).from(orderShipments).where(and(
            eq(orderShipments.tenantId, tenantId), eq(orderShipments.orderId, input.orderId),
            eq(orderShipments.provider, 'furgonetka'), eq(orderShipments.trackingNumber, input.shipment.trackingNumber),
          )).for('share');
          if (label?.status === 'canceled') return err(appError('fulfilment_conflict', 'The Furgonetka shipment was canceled.'));
        }
        if (input.email !== null && lockedOrder.shipping == null) return err(validation('Order has no delivery details'));
        await tx.update(orders).set({ fulfilmentStatus: 'shipped', shipment: input.shipment })
          .where(and(eq(orders.tenantId, tenantId), eq(orders.id, input.orderId)));
        await tx.insert(orderFulfilmentEvents).values({
          id: input.eventId,
          tenantId,
          orderId: input.orderId,
          type: 'shipped',
          payload: {
            carrier: input.shipment.carrier, trackingNumber: input.shipment.trackingNumber,
            ...(input.trackingEventId === undefined ? {} : { trackingEventId: input.trackingEventId, emailQueued: input.email !== null }),
          },
          actorUserId: input.shipment.shippedBy,
          occurredAt: input.shipment.shippedAt,
        });
        if (input.email !== null && lockedOrder.shipping != null) {
          const queued = await createEmailOutboxRepository(tx).enqueue({
            ...input.email,
            to: recipient?.email ?? input.email.to,
            owner: { memberId: lockedOrder.memberId, contactId: await contactForMember(tx, tenantId, lockedOrder.memberId) },
            payload: { ...input.email.payload, shipment: { ...input.email.payload.shipment, delivery: orderDeliveryDetails(lockedOrder.shipping) } },
            tenantId,
            now: input.shipment.shippedAt,
          });
          if (!queued.ok) {
            rejected = queued;
            tx.rollback();
          }
        }
        return ok(undefined);
      }, { isolationLevel: 'read committed' }).catch((cause: unknown) => {
        if (rejected !== null) return rejected;
        throw cause;
      });
      if (!result.ok) return result;
      const order = await details.findById(tenantId, input.orderId);
      return order === null ? err(notFound('Order was not found')) : ok(order);
    },
  };
};

export const createOrderPersonalizationRepository = (db: Db): OrderPersonalizationRepository => {
  const details = createOrderRepository(db);
  return {
    correctPersonalization: async (tenantId, input) => {
      const result = await db.transaction(async (tx) => {
        const [row] = await tx.select().from(orders).where(and(eq(orders.tenantId, tenantId), eq(orders.id, input.orderId))).for('update');
        if (row === undefined) return err(notFound('Order was not found'));
        const lines = orderSchema.parse(normalizeOrderDates(row)).lines ?? [];
        const index = lines.findIndex((line) => line.productId === input.productId && line.personalization !== undefined);
        const line = lines[index];
        if (line === undefined) return err(validation('This order line has no personalisation'));
        const corrected = correctedLinePersonalization(line.personalization, input);
        if (!corrected.ok) return corrected;
        await tx.update(orders).set({ lines: lines.map((item, position) => position === index ? { ...item, personalization: corrected.value } : item) })
          .where(and(eq(orders.tenantId, tenantId), eq(orders.id, input.orderId)));
        return ok(undefined);
      }, { isolationLevel: 'read committed' });
      if (!result.ok) return result;
      const order = await details.findById(tenantId, input.orderId);
      return order === null ? err(notFound('Order was not found')) : ok(order);
    },
  };
};
