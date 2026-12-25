import type {
  AppError,
  FulfilmentStatus,
  Result,
  ShipxConfigSource,
  ShipxEnvironment,
  ShipxLabel,
  ShipxOperationOutcome,
  ShipxRemoteShipment,
  ShipxShipment,
  ShipxShipmentEventType,
  ShipxShipmentRequest,
  ShipxWorkspaceSettings,
  TenantSecret,
  TenantSecretKey,
} from '#core/domain/index.js';
import type { ShipmentTrackingEventInput } from './shipment-tracking-ports.js';

export interface ShipxCredentials {
  organizationId: string;
  token: string;
  environment: ShipxEnvironment;
}

export interface ShipxClient {
  createShipment(credentials: ShipxCredentials, request: ShipxShipmentRequest): Promise<Result<ShipxRemoteShipment, AppError>>;
  getShipment(credentials: ShipxCredentials, shipmentId: string): Promise<Result<ShipxRemoteShipment, AppError>>;
  findShipmentByReference(credentials: ShipxCredentials, reference: string, attemptedAt: string): Promise<Result<ShipxRemoteShipment | null, AppError>>;
  buyOffer(credentials: ShipxCredentials, shipmentId: string, offerId: string): Promise<Result<ShipxRemoteShipment, AppError>>;
  fetchLabel(credentials: ShipxCredentials, shipmentId: string): Promise<Result<ShipxLabel, AppError>>;
}

export interface ShipxClients {
  real: ShipxClient | null;
  fake: ShipxClient;
}

export interface ShipxShipmentRecord extends ShipxShipment {
  organizationId: string;
  operationToken: string | null;
  operationStartedAt: string | null;
}

export type ShipxShipmentAcquisition =
  | { kind: 'acquired'; shipment: ShipxShipmentRecord }
  | { kind: 'in_progress'; shipment: ShipxShipmentRecord }
  | { kind: 'order_changed' }
  | { kind: 'other_provider' }
  | { kind: 'shipment_already_attempted'; shipment: ShipxShipmentRecord };

export interface ShipxLockedOrder {
  status: string;
  fulfilmentStatus: FulfilmentStatus | null;
}

interface ShipxClaimLost {
  kind: 'lost_lock';
}

export type ShipxOwnedUpdate = { kind: 'updated'; shipment: ShipxShipmentRecord } | ShipxClaimLost;

export interface ShipxShipmentPatch {
  shipxShipmentId?: string;
  status?: string;
  trackingNumber?: string | null;
  trackingObservedAt?: string;
  createAttemptedAt?: string;
  boughtAt?: string | null;
  updatedAt: string;
}

export type ShipxShipmentVersion = Pick<ShipxShipment, 'shipxShipmentId' | 'status' | 'trackingNumber' | 'createAttemptedAt' | 'boughtAt' | 'updatedAt'>;

export type ShipxShipmentEventDetails = Record<string, string | number | null>;

export interface ShipxShipmentEvent {
  orderId: string;
  shipxShipmentId: string | null;
  type: ShipxShipmentEventType;
  actorUserId: string | null;
  operationToken: string | null;
  details: ShipxShipmentEventDetails | null;
  createdAt: string;
}

export interface ShipxShipmentStep {
  actorUserId: string | null;
  event: { type: Extract<ShipxShipmentEventType, 'attempt_marked' | 'shipment_created' | 'shipment_adopted' | 'payment_failed'>; details?: ShipxShipmentEventDetails } | null;
}

interface ShipxShipmentAudit {
  actorUserId: string | null;
  at: string;
}

interface ShipxOperationEnd extends ShipxShipmentAudit {
  outcome: ShipxOperationOutcome;
}

// Stored in the transaction of the accepted projection: a dispatch that sees a later status must also see this observation.
export type ShipxObservation = (accepted: ShipxShipmentRecord) => ShipmentTrackingEventInput | null;

export interface ShipxShipmentRepository {
  findByOrder(tenantId: string, orderId: string): Promise<ShipxShipmentRecord | null>;
  acquire(tenantId: string, input: {
    id: string;
    orderId: string;
    token: string;
    environment: ShipxEnvironment;
    organizationId: string;
    now: string;
    leaseExpiredBefore: string;
    actorUserId: string | null;
    requireNewShipment?: boolean;
    // A label purchase must serialise with a staff refund that takes the order off the packing list.
    orderShippable(order: ShipxLockedOrder | null): boolean;
  }): Promise<ShipxShipmentAcquisition>;
  update(tenantId: string, orderId: string, token: string, patch: ShipxShipmentPatch, step: ShipxShipmentStep): Promise<ShipxOwnedUpdate>;
  finishOperation(tenantId: string, orderId: string, token: string, end: ShipxOperationEnd): Promise<{ kind: 'finished' } | ShipxClaimLost>;
  release(tenantId: string, orderId: string, token: string, audit: ShipxShipmentAudit): Promise<{ kind: 'released' } | ShipxClaimLost>;
  refreshUnclaimed(
    tenantId: string,
    orderId: string,
    leaseExpiredBefore: string,
    readBefore: ShipxShipmentVersion,
    patch: ShipxShipmentPatch,
    actorUserId: string | null,
    observe?: ShipxObservation,
  ): Promise<ShipxShipmentRecord | null>;
  refreshTracked(
    tenantId: string,
    orderId: string,
    leaseExpiredBefore: string,
    readBefore: ShipxShipmentVersion,
    patch: ShipxShipmentPatch,
    actorUserId: string | null,
    observe?: ShipxObservation,
  ): Promise<ShipxShipmentRecord | null>;
  markLabelFetched(tenantId: string, orderId: string, audit: ShipxShipmentAudit): Promise<void>;
  discardUnconfirmed(tenantId: string, orderId: string, leaseExpiredBefore: string, audit: ShipxShipmentAudit): Promise<boolean>;
  listEvents(tenantId: string, orderId: string): Promise<ShipxShipmentEvent[]>;
}

export interface ShipxSettingsWriteScope {
  source: ShipxConfigSource;
  shipxSettings: Pick<ShipxSettingsRepository, 'saveSettings' | 'legacyEnvironment'>;
  tenantSecrets: {
    upsertMany(tenantId: string, secrets: readonly TenantSecret[]): Promise<TenantSecret[]>;
    delete(tenantId: string, key: TenantSecretKey): Promise<boolean>;
  };
}

export interface ShipxSettingsRepository {
  findSettings(tenantId: string): Promise<ShipxWorkspaceSettings>;
  saveSettings(tenantId: string, patch: Partial<ShipxWorkspaceSettings>): Promise<void>;
  withWorkspaceLock<T>(tenantId: string, operation: (scope: ShipxSettingsWriteScope) => Promise<T>): Promise<T>;
  /**
   * The environment the previous release stored on the workspace. Its single
   * connection (the legacy credential rows) keeps serving the slot of this name
   * for each field the slot has no row of, and is deleted with that slot, so no
   * data migration has to write rows the previous release cannot parse.
   */
  legacyEnvironment(tenantId: string): Promise<ShipxEnvironment | null>;
}
