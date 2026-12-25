import type { FurgonetkaSlot } from '#core/domain/furgonetka.js';
import type { OrganizationAuditEvent } from '#core/domain/index.js';

export type FurgonetkaTrackingBinding = { slot: FurgonetkaSlot; companyId: number; generation: string };
type FurgonetkaTrackingTarget =
  | { scope: 'workspace'; tenantId: string; binding: FurgonetkaTrackingBinding }
  | { scope: 'organization'; organizationId: string; binding: FurgonetkaTrackingBinding };
export type FurgonetkaTrackingJob = {
  source: 'workspace' | 'organization';
  organizationId: string | null;
  tenantId: string;
  orderId: string;
  binding: FurgonetkaTrackingBinding;
};

export type FurgonetkaWebhookVersion = FurgonetkaTrackingBinding & { nonce: string | null };
type FurgonetkaWebhookRecord = FurgonetkaWebhookVersion & { hash: string | null };
type FurgonetkaWebhookReadResult = 'inherited' | FurgonetkaWebhookRecord | null;
type FurgonetkaWebhookRotateResult = 'rotated' | 'conflict' | 'inherited';

type FurgonetkaNotification = { providerEventId: string; rawStatus: string; occurredAt: string; event: string | null };

export interface FurgonetkaTrackingRepository {
  readWebhook(tenantId: string, slot: FurgonetkaSlot): Promise<FurgonetkaWebhookReadResult>;
  rotateWebhook(tenantId: string, current: FurgonetkaWebhookVersion, nonce: string, hash: string): Promise<FurgonetkaWebhookRotateResult>;
  readOrganizationWebhook?(organizationId: string, slot: FurgonetkaSlot): Promise<FurgonetkaWebhookRecord | null>;
  rotateOrganizationWebhook?(
    organizationId: string,
    current: FurgonetkaWebhookVersion,
    nonce: string,
    hash: string,
    audit?: Omit<OrganizationAuditEvent, 'organizationId'>,
  ): Promise<boolean>;
  findWebhook(hash: string): Promise<FurgonetkaTrackingTarget | null>;
  enqueue(target: FurgonetkaTrackingTarget, hash: string, packageId: string | null, now: string, notification?: FurgonetkaNotification): Promise<void>;
  listDue(now: string): Promise<FurgonetkaTrackingJob[]>;
  settle(tenantId: string, job: FurgonetkaTrackingJob, token: string, startedAt: string, retryAt: string | null): Promise<void>;
}
