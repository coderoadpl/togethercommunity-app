import { err, notFound, ok, shipmentTrackingHistoryOutputSchema, shipxOrderInputSchema, validation, type AppError, type Result, type ShipmentTrackingHistoryOutput } from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { OrderDetailRepository } from '../ports.js';
import type { ShipmentTrackingRepository } from '../shipment-tracking-ports.js';

export type ShipmentTrackingHistoryDeps = {
  orderDetails: Pick<OrderDetailRepository, 'findById'>;
  tracking: ShipmentTrackingRepository;
};

export const getShipmentTrackingHistory = async (
  ctx: Ctx,
  input: unknown,
  deps: ShipmentTrackingHistoryDeps,
): Promise<Result<ShipmentTrackingHistoryOutput, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:read');
  if (!tenant.ok) return tenant;
  const parsed = shipxOrderInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid order', parsed.error.flatten()));
  const order = await deps.orderDetails.findById(tenant.value, parsed.data.orderId);
  if (order === null) return err(notFound('Order was not found'));
  const events = await deps.tracking.list(tenant.value, order.id);
  return ok(shipmentTrackingHistoryOutputSchema.parse({ events }));
};
