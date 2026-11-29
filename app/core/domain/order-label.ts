import type { OrderListItem } from './commerce.js';
import { trackingNumberSchema } from './fulfilment.js';
import type { ShipmentProvider } from './furgonetka-fulfilment.js';
import { shipxLabelUsable } from './shipx.js';

type LabelSource = { status: string; trackingNumber: string | null } & (
  | { shipxShipmentId: string | null }
  | { provider: ShipmentProvider; providerShipmentId: string | null; boughtAt: string | null }
);

export const orderLabel = (shipment: LabelSource | null | undefined): NonNullable<OrderListItem['label']> | null => {
  if (shipment == null) return null;
  const provider = 'provider' in shipment ? shipment.provider : 'inpost_shipx';
  const id = 'providerShipmentId' in shipment ? shipment.providerShipmentId : shipment.shipxShipmentId;
  const usable = provider === 'furgonetka'
    ? 'boughtAt' in shipment && shipment.boughtAt !== null && shipment.status !== 'canceled'
    : shipxLabelUsable(shipment);
  if (id === null || !usable) return null;
  const tracking = trackingNumberSchema.safeParse(shipment.trackingNumber);
  return tracking.success ? { carrier: provider === 'furgonetka' ? 'furgonetka' : 'inpost', trackingNumber: tracking.data } : null;
};

export const orderFulfilmentDisplay = (order: Pick<OrderListItem, 'fulfilmentStatus' | 'label'>) =>
  order.fulfilmentStatus === 'to_pack' && order.label != null ? 'label_ready' : order.fulfilmentStatus;
