import type { AppError, DeliveryCorrectionCommand, EmailOutboxPayload, OrderListItem, OrderShipment, Result, ShippingCarrier } from '#core/domain/index.js';

export interface OrderDeliveryRepository {
  correctDelivery(tenantId: string, command: DeliveryCorrectionCommand): Promise<Result<{ order: OrderListItem }, AppError>>;
}

export interface OrderShipmentEmail {
  id: string;
  to: string;
  payload: Extract<EmailOutboxPayload, { kind: 'order-shipped' }>;
}

export interface OrderFulfilmentRepository {
  ship(tenantId: string, input: {
    orderId: string;
    eventId: string;
    trackingEventId?: string;
    shipment: OrderShipment & { carrier: ShippingCarrier };
    email: OrderShipmentEmail | null;
  }): Promise<Result<OrderListItem, AppError>>;
}

export interface OrderPersonalizationRepository {
  correctPersonalization(tenantId: string, input: {
    orderId: string;
    productId: string;
    text: string;
    editedAt: string;
    editedBy: string;
  }): Promise<Result<OrderListItem, AppError>>;
}
