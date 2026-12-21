import type { ShipmentTrackingEvent, ShipmentTrackingStatus } from '#core/domain/index.js';

export type ShipmentTrackingEventInput = Omit<ShipmentTrackingEvent, 'id'> & { id?: string; tenantId: string; orderId: string };

export interface ShipmentTrackingRepository {
  record(event: ShipmentTrackingEventInput): Promise<boolean>;
  list(tenantId: string, orderId: string): Promise<ShipmentTrackingEvent[]>;
  listDueShipx(now: string, limit: number): Promise<Array<{
    tenantId: string;
    orderId: string;
    environment: 'sandbox' | 'production';
    organizationId: string;
    shipmentId: string;
    status: string;
    trackingNumber: string | null;
    trackingRefreshDueAt: string | null;
  }>>;
  scheduleShipx(tenantId: string, orderId: string, dueAt: string): Promise<void>;
  settleShipx(tenantId: string, orderId: string, dueAt: string | null, observedAt: string | null, status: ShipmentTrackingStatus): Promise<void>;
  findShipxWebhook(hash: string): Promise<{ tenantId: string; environment: 'sandbox' | 'production'; organizationId: string } | null>;
  findShipxShipment(input: {
    tenantId: string;
    environment: 'sandbox' | 'production';
    organizationId: string;
    shipmentId?: string;
    trackingNumber?: string;
  }): Promise<{ orderId: string } | null>;
  rotateShipxWebhook(tenantId: string, environment: 'sandbox' | 'production', organizationId: string, nonce: string, hash: string): Promise<boolean>;
  readShipxWebhook(tenantId: string, environment: 'sandbox' | 'production', organizationId: string): Promise<{ nonce: string; hash: string } | null>;
}
