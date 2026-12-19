import type { FulfilmentStatus, OrderShipping, StripeMode } from '#core/domain/index.js';
import type { FurgonetkaSlot } from '#core/domain/furgonetka.js';
import type { FurgonetkaChargeIntent, FurgonetkaConsentIntent, FurgonetkaStageIntent, FurgonetkaTrackingObservation } from '#core/domain/furgonetka-fulfilment.js';

type FurgonetkaLockedOrder = { status: string; fulfilmentStatus: FulfilmentStatus | null; mode: StripeMode; provider: string; shipping: OrderShipping | null };

export type FurgonetkaShipmentRecord = {
  orderId: string; slot: FurgonetkaSlot; companyId: number; packageId: string | null;
  stage: FurgonetkaStageIntent | null; charge: FurgonetkaChargeIntent | null;
  token: string | null; stageAttemptedAt: string | null; boughtAt: string | null;
  consent: FurgonetkaConsentIntent | null;
  trackingNumber: string | null;
  tracking: FurgonetkaTrackingObservation | null;
};

export type FurgonetkaClaim = { orderId: string; token: string; actorUserId: string | null; now: string };
type FurgonetkaAcquisition =
  | { kind: 'acquired'; shipment: FurgonetkaShipmentRecord }
  | { kind: 'lease_held' | 'order_changed' | 'other_provider' | 'other_account' };

export type FurgonetkaConsentSource =
  | { source: 'workspace' }
  | { source: 'organization'; organizationId: string };

export interface FurgonetkaShipmentRepository {
  findByOrder(tenantId: string, orderId: string): Promise<FurgonetkaShipmentRecord | null>;
  acquire(tenantId: string, input: FurgonetkaClaim & {
    id: string; slot: FurgonetkaSlot; companyId: number; trackingOnly?: boolean;
    matchesOrder(order: FurgonetkaLockedOrder): boolean;
  }): Promise<FurgonetkaAcquisition>;
  beginStage(tenantId: string, claim: FurgonetkaClaim, intent: FurgonetkaStageIntent): Promise<boolean>;
  recordPackage(tenantId: string, claim: FurgonetkaClaim, packageId: string, adopted: boolean): Promise<boolean>;
  beginCharge(tenantId: string, claim: FurgonetkaClaim, intent: FurgonetkaChargeIntent): Promise<boolean>;
  failCharge(tenantId: string, claim: FurgonetkaClaim, uuid: string): Promise<boolean>;
  releaseRejectedCharge(tenantId: string, claim: FurgonetkaClaim, uuid: string, previous: FurgonetkaChargeIntent | null): Promise<boolean>;
  confirmBought(tenantId: string, claim: FurgonetkaClaim): Promise<boolean>;
  recordTracking(tenantId: string, claim: FurgonetkaClaim, trackingNumber: string): Promise<boolean>;
  recordTrackingStatus(tenantId: string, claim: FurgonetkaClaim, observation: FurgonetkaTrackingObservation, generation: string): Promise<boolean>;
  beginConsent(tenantId: string, claim: FurgonetkaClaim, intent: FurgonetkaConsentIntent, expectedSource?: FurgonetkaConsentSource): Promise<boolean>;
  confirmConsent(tenantId: string, claim: FurgonetkaClaim, intent: FurgonetkaConsentIntent, evidence: 'response' | 'readback', expectedSource?: FurgonetkaConsentSource): Promise<boolean>;
  finish(tenantId: string, claim: FurgonetkaClaim): Promise<boolean>;
  discard(tenantId: string, orderId: string, audit: Pick<FurgonetkaClaim, 'actorUserId' | 'now'>): Promise<boolean>;
}
