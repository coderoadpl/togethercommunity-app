import type { OrderPaidPushPayload, PushDevice } from '../domain/push-device.js';

export interface PushDeviceRepository {
  register(tenantId: string, device: PushDevice, maxPerUserTenant: number): Promise<void>;
  removeForUser(userId: string, token: string): Promise<void>;
  listForTenant(tenantId: string): Promise<PushDevice[]>;
  deleteStale(tenantId: string, token: string): Promise<void>;
}

export type PushDeliveryOutcome = 'delivered' | 'unregistered' | 'failed';

export interface PushSenderPort {
  readonly configured: boolean;
  acceptsBundleId(bundleId: string): boolean;
  send(device: Pick<PushDevice, 'token' | 'environment' | 'bundleId'>, payload: OrderPaidPushPayload): Promise<PushDeliveryOutcome>;
}
