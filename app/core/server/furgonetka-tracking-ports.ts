import type { FurgonetkaSlot } from '#core/domain/furgonetka.js';

export type FurgonetkaTrackingBinding = { slot: FurgonetkaSlot; companyId: number; generation: string };
type FurgonetkaTrackingSignal = { tenantId: string; binding: FurgonetkaTrackingBinding };
export type FurgonetkaTrackingJob = FurgonetkaTrackingSignal & { orderId: string };

export interface FurgonetkaTrackingRepository {
  readWebhook(tenantId: string, slot: FurgonetkaSlot): Promise<(FurgonetkaTrackingBinding & { nonce: string | null; hash: string | null }) | null>;
  rotateWebhook(tenantId: string, binding: FurgonetkaTrackingBinding, nonce: string, hash: string): Promise<boolean>;
  findWebhook(hash: string): Promise<FurgonetkaTrackingSignal | null>;
  enqueue(tenantId: string, binding: FurgonetkaTrackingBinding, hash: string, packageId: string | null, now: string): Promise<void>;
  listDue(now: string): Promise<FurgonetkaTrackingJob[]>;
  settle(tenantId: string, job: FurgonetkaTrackingJob, token: string, startedAt: string, retryAt: string | null): Promise<void>;
}
