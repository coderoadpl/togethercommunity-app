import type { ShipmentTrackingEvent, ShipmentTrackingReading } from '#core/domain/index.js';

export type ShipmentTrackingEventInput = Omit<ShipmentTrackingEvent, 'id' | 'shipped' | 'emailQueued' | 'details'> & {
  id?: string;
  providerEventId: string;
  details: Record<string, string | number | boolean | null>;
  tenantId: string;
  orderId: string;
  environment: 'sandbox' | 'production';
};

export interface ShipmentTrackingRepository {
  record(event: ShipmentTrackingEventInput): Promise<boolean>;
  list(tenantId: string, orderId: string): Promise<ShipmentTrackingEvent[]>;
  listInStoredOrder(tenantId: string, orderId: string): Promise<ShipmentTrackingReading[]>;
  listDueShipx(now: string, limit: number): Promise<Array<{
    tenantId: string;
    orderId: string;
    environment: 'sandbox' | 'production';
    organizationId: string;
    shipmentId: string;
    status: string;
    trackingNumber: string | null;
    trackingRefreshDueAt: string;
  }>>;
  scheduleShipx(tenantId: string, orderId: string, dueAt: string, trigger?: 'webhook'): Promise<void>;
  settleShipx(tenantId: string, orderId: string, dueAt: string | null, observedAt: string | null, expectedDueAt: string): Promise<void>;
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
