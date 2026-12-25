import { z } from 'zod';

import { shipmentProviderSchema, type ShipmentProvider } from './furgonetka-fulfilment.js';

export const shipmentTrackingStatusSchema = z.enum([
  'created',
  'ready_for_dispatch',
  'dispatched',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'delivery_exception',
  'returned',
  'canceled',
  'unknown',
]);
export type ShipmentTrackingStatus = z.infer<typeof shipmentTrackingStatusSchema>;

export const shipmentTrackingEventSchema = z.object({
  id: z.string().min(1),
  provider: shipmentProviderSchema,
  providerShipmentId: z.string().min(1).nullable(),
  rawStatus: z.string().min(1),
  status: shipmentTrackingStatusSchema,
  occurredAt: z.string().datetime({ offset: true }),
  receivedAt: z.string().datetime({ offset: true }),
  source: z.enum(['webhook', 'poll', 'manual_refresh']),
  trackingNumber: z.string().nullable(),
  shipped: z.boolean(),
  emailQueued: z.boolean(),
  details: z.object({ event: z.string().nullable().optional() }).default({}),
});
export type ShipmentTrackingEvent = z.infer<typeof shipmentTrackingEventSchema>;

export const shipmentTrackingReadingSchema = shipmentTrackingEventSchema.pick({
  provider: true, providerShipmentId: true, source: true, status: true,
});
export type ShipmentTrackingReading = z.infer<typeof shipmentTrackingReadingSchema>;

export const shipmentTrackingHistoryOutputSchema = z.object({
  events: z.array(shipmentTrackingEventSchema),
});
export type ShipmentTrackingHistoryOutput = z.infer<typeof shipmentTrackingHistoryOutputSchema>;

const movingStatuses: ReadonlySet<ShipmentTrackingStatus> = new Set(['dispatched', 'in_transit', 'out_for_delivery']);
const dispatchStatuses: ReadonlySet<ShipmentTrackingStatus> = new Set([...movingStatuses, 'delivered']);

export const shipmentTrackingConfirmsDispatch = (status: ShipmentTrackingStatus): boolean => dispatchStatuses.has(status);

export const shipmentSeenMoving = (
  readingsInStoredOrder: readonly ShipmentTrackingReading[],
  shipment: { provider: ShipmentProvider; providerShipmentId: string },
): boolean => {
  const firstConfirmingDispatch = readingsInStoredOrder.find((reading) => reading.source !== 'webhook'
    && reading.provider === shipment.provider && reading.providerShipmentId === shipment.providerShipmentId
    && shipmentTrackingConfirmsDispatch(reading.status));
  return firstConfirmingDispatch !== undefined && movingStatuses.has(firstConfirmingDispatch.status);
};

const normalize = (value: string): string => value.toLowerCase().replaceAll(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

export const mapShipmentTrackingStatus = (provider: ShipmentProvider, rawStatus: string): ShipmentTrackingStatus => {
  const value = normalize(rawStatus);
  if (provider === 'furgonetka') {
    if (value === 'delivered') return 'delivered';
    if (value === 'returned') return 'returned';
    if (value === 'canceled' || value === 'cancelled') return 'canceled';
    if (value === 'delivery_problem' || value === 'unexpected_situation' || value === 'collect_problem') return 'delivery_exception';
    if (value === 'waiting') return 'created';
    if (value === 'delivery' || value === 'waiting_for_receiver') return 'out_for_delivery';
    if (value === 'collected') return 'dispatched';
    if (value === 'transit') return 'in_transit';
    if (value === 'ready_for_transport' || value === 'ordered') return 'ready_for_dispatch';
    return 'unknown';
  }
  if (value === 'delivered') return 'delivered';
  if (value === 'returned_to_sender' || value === 'returned') return 'returned';
  if (value === 'cancelled' || value === 'canceled') return 'canceled';
  if (value === 'out_for_delivery') return 'out_for_delivery';
  if (value === 'undelivered' || value === 'undelivered_wrong_address' || value === 'delay_in_delivery'
    || value === 'missing' || value === 'damaged' || value === 'oversize') return 'delivery_exception';
  if (value === 'ready_to_pickup' || value === 'avizo') return 'out_for_delivery';
  if (value === 'created' || value === 'offers_prepared' || value === 'offer_selected' || value === 'confirmed') return 'ready_for_dispatch';
  if (value === 'collected_from_sender' || value === 'dispatched_by_sender' || value === 'taken_by_courier') return 'dispatched';
  if (value === 'dispatched' || value === 'collected' || value === 'in_transit'
    || value === 'adopted_at_source_branch' || value === 'sent_from_source_branch'
    || value === 'adopted_at_sorting_center' || value === 'sent_from_sorting_center'
    || value === 'adopted_at_target_branch') return 'in_transit';
  if (value === 'pickup_time_expired' || value === 'return_to_sender' || value === 'redirected_to_return'
    || value === 'undelivered_incomplete_address' || value === 'undelivered_receiver_absent' || value === 'rejected_by_receiver') return 'delivery_exception';
  return 'unknown';
};
