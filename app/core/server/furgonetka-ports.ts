import type { AppError, FurgonetkaPointType, FurgonetkaShippingSnapshot, OrganizationAuditEvent, OrganizationSecret, PickupPointDetails, Result, TenantSecret } from '#core/domain/index.js';
import type { FurgonetkaApp, FurgonetkaDefaults, FurgonetkaEnvelope, FurgonetkaMap, FurgonetkaService, FurgonetkaSlot, FurgonetkaTokens } from '#core/domain/furgonetka.js';

import type { FurgonetkaLabelFormat, FurgonetkaPackagePayload, FurgonetkaPackageState, FurgonetkaRegulation, FurgonetkaRegulationVersion, FurgonetkaStageIntent, FurgonetkaTrackingObservation } from '#core/domain/furgonetka-fulfilment.js';

export type FurgonetkaGrant = FurgonetkaTokens & { expiresIn: number };
export type FurgonetkaAccount = { tenantId: string; accessToken: string; companyId: number };
export type FurgonetkaMapClient = { uuid: string; urls: string[]; status: string };
export type FurgonetkaFailure = 'unauthorized' | 'denied' | 'retryable' | 'ambiguous' | 'terms_required';
export type FurgonetkaResponse<T> = Result<T, FurgonetkaFailure>;

export interface FurgonetkaProvider {
  authorize(slot: FurgonetkaSlot, clientId: string, redirectUri: string, state: string): string;
  exchange(slot: FurgonetkaSlot, app: FurgonetkaApp, code: string, redirectUri: string): Promise<FurgonetkaResponse<FurgonetkaGrant>>;
  refresh(slot: FurgonetkaSlot, app: FurgonetkaApp, refreshToken: string): Promise<FurgonetkaResponse<FurgonetkaGrant>>;
  company(slot: FurgonetkaSlot, accessToken: string): Promise<FurgonetkaResponse<number>>;
  services(slot: FurgonetkaSlot, account: FurgonetkaAccount): Promise<FurgonetkaResponse<FurgonetkaService[]>>;
  lookupPoint(slot: FurgonetkaSlot, account: FurgonetkaAccount, point: FurgonetkaPointRequest): Promise<FurgonetkaResponse<FurgonetkaPointLookup>>;
  listMapClients(slot: FurgonetkaSlot, account: FurgonetkaAccount): Promise<FurgonetkaResponse<FurgonetkaMapClient[]>>;
  createMapClient(slot: FurgonetkaSlot, account: FurgonetkaAccount, origin: string): Promise<FurgonetkaResponse<{ uuid: string; apiKey: string }>>;
}

export interface FurgonetkaConnection {
  generation: string;
  attempt: string | null;
  defaults: FurgonetkaDefaults | null;
  companyId: number | null;
  grant: FurgonetkaEnvelope | null;
  expiresAt: number | null;
  refreshVersion: number;
  refreshClaimUntil: number | null;
  reconnectRequired: boolean;
  redirectUri: string | null;
  map: FurgonetkaMap | null;
}

export interface FurgonetkaState {
  hash: string;
  sessionId: string;
  actorId: string;
  redirectUri: string;
  generation: string;
  replaceCompany: boolean;
  expiresAt: number;
}

export type OrganizationFurgonetkaConnection = Omit<FurgonetkaConnection, 'map' | 'redirectUri'>;

export type FurgonetkaWorkspaceSource =
  | { source: 'workspace' }
  | { source: 'organization'; organizationId: string; organizationStatus: 'active' | 'suspended' };

export type FurgonetkaEffectiveSlot =
  | { source: 'workspace'; connection: FurgonetkaConnection | null; credentials: TenantSecret[] }
  | {
    source: 'organization';
    organizationId: string;
    organizationStatus: 'active' | 'suspended';
    connection: OrganizationFurgonetkaConnection | null;
    credentials: OrganizationSecret[];
    workspaceMap: FurgonetkaMap | null;
  };

type FurgonetkaMapChangeContext =
  | { source: 'workspace'; companyId: number | null; generation: string; refreshVersion: number; refreshClaimUntil: number | null }
  | {
    source: 'organization';
    organizationId: string;
    organizationStatus: 'active' | 'suspended';
    companyId: number | null;
    generation: string | null;
    refreshVersion: number;
    refreshClaimUntil: number | null;
  };

export type OrganizationFurgonetkaAuditInput = Omit<OrganizationAuditEvent, 'organizationId'>;

export interface OrganizationFurgonetkaSettingsStore {
  read(organizationId: string, slot: FurgonetkaSlot): Promise<{
    status: 'active' | 'suspended';
    connection: OrganizationFurgonetkaConnection | null;
    credentials: OrganizationSecret[];
  } | null>;
  findStateSlot(organizationId: string, hash: string): Promise<FurgonetkaSlot | null>;
  change<T>(organizationId: string, slot: FurgonetkaSlot, fn: (
    connection: OrganizationFurgonetkaConnection,
    credentials: OrganizationSecret[],
    state: FurgonetkaState | null,
    meta: { status: 'active' | 'suspended'; inherited: boolean },
  ) => Result<{
    value: T;
    credentials?: Omit<OrganizationSecret, 'organizationId'>[];
    state?: FurgonetkaState | null;
    audit?: OrganizationFurgonetkaAuditInput;
  }, AppError>): Promise<Result<T, AppError>>;
}

export interface FurgonetkaSettingsStore {
  read(tenantId: string, slot: FurgonetkaSlot): Promise<{ connection: FurgonetkaConnection; credentials: TenantSecret[] } | null>;
  findStateSlot(tenantId: string, hash: string): Promise<FurgonetkaSlot | null>;

  change<T>(tenantId: string, slot: FurgonetkaSlot, fn: (
    connection: FurgonetkaConnection, credentials: TenantSecret[], state: FurgonetkaState | null,
  ) => Result<{ value: T; credentials?: TenantSecret[]; state?: FurgonetkaState | null }, AppError>): Promise<Result<T, AppError>>;

  source?(tenantId: string): Promise<FurgonetkaWorkspaceSource>;
  readEffective?(tenantId: string, slot: FurgonetkaSlot): Promise<FurgonetkaEffectiveSlot>;
  changeMap?<T>(tenantId: string, slot: FurgonetkaSlot, fn: (
    connection: FurgonetkaConnection,
    effective: FurgonetkaMapChangeContext,
  ) => Result<{ value: T }, AppError>): Promise<Result<T, AppError>>;
}

export type FurgonetkaPointRequest = { carrierCode: string; pointType: FurgonetkaPointType; code: string; pointId?: string | undefined };
export type FurgonetkaPointLookup =
  | { kind: 'found'; point: PickupPointDetails }
  | { kind: 'not_found' | 'unavailable' };

export interface FurgonetkaServiceCheck {
  service(tenantId: string, slot: FurgonetkaSlot, bindings: readonly FurgonetkaShippingSnapshot[]): Promise<Result<void, AppError>>;
}

export interface FurgonetkaCheckoutDirectory extends FurgonetkaServiceCheck {
  company(tenantId: string, slot: FurgonetkaSlot): Promise<number | null>;
  lookup(tenantId: string, slot: FurgonetkaSlot, companyId: number, point: FurgonetkaPointRequest): Promise<FurgonetkaPointLookup>;
  map?(tenantId: string, origin: string): Promise<{ apiKey: string } | null>;
}

export interface FurgonetkaQuoteProvider {
  sendingPoint(slot: FurgonetkaSlot, account: FurgonetkaAccount, query: { carrierCode: string; code: string; digital: boolean }): Promise<FurgonetkaResponse<boolean>>;
  validatePackage(slot: FurgonetkaSlot, account: FurgonetkaAccount, payload: FurgonetkaPackagePayload): Promise<FurgonetkaResponse<null>>;
  calculateGrossCents(slot: FurgonetkaSlot, account: FurgonetkaAccount, payload: FurgonetkaPackagePayload): Promise<FurgonetkaResponse<number | null>>;
}

export interface FurgonetkaQuoteSigner {
  fingerprint(serializedPayload: string): string;
  sign(message: string): string;
  verify(message: string, signature: string): boolean;
}


export type FurgonetkaPackage = {
  id: string; reference: string | null; serviceId: number | null; grossCents: number | null;
  state: FurgonetkaPackageState | null; addedAt: string | null; draft: FurgonetkaPackagePayload | null;
  trackingNumber: string | null; sendingCode: string | null;
};
export type FurgonetkaLabelFile = { bytes: Uint8Array; contentType: 'application/pdf' | 'text/plain; charset=utf-8'; filename: string };

export interface FurgonetkaFulfilmentProvider extends FurgonetkaQuoteProvider {
  stage(account: FurgonetkaAccount, slot: FurgonetkaSlot, payload: FurgonetkaPackagePayload, reference: string): Promise<FurgonetkaResponse<FurgonetkaPackage>>;
  recoverPackage(account: FurgonetkaAccount, slot: FurgonetkaSlot, intent: FurgonetkaStageIntent, since: string): Promise<FurgonetkaResponse<FurgonetkaPackage | null>>;
  packageDetails(account: FurgonetkaAccount, slot: FurgonetkaSlot, id: string): Promise<FurgonetkaResponse<FurgonetkaPackage>>;
  tracking(account: FurgonetkaAccount, slot: FurgonetkaSlot, id: string, trackingNumber: string | null): Promise<FurgonetkaResponse<FurgonetkaTrackingObservation | null>>;
  regulations(account: FurgonetkaAccount, slot: FurgonetkaSlot, id: string): Promise<FurgonetkaResponse<FurgonetkaRegulation[]>>;
  regulationsAccepted(account: FurgonetkaAccount, slot: FurgonetkaSlot, terms: readonly FurgonetkaRegulationVersion[]): Promise<FurgonetkaResponse<boolean>>;
  acceptRegulations(account: FurgonetkaAccount, slot: FurgonetkaSlot, regulations: FurgonetkaRegulation[]): Promise<FurgonetkaResponse<null>>;
  order(account: FurgonetkaAccount, slot: FurgonetkaSlot, uuid: string, id: string, format: FurgonetkaLabelFormat): Promise<FurgonetkaResponse<null>>;
  orderResult(account: FurgonetkaAccount, slot: FurgonetkaSlot, uuid: string, id: string, timeoutMs: number): Promise<FurgonetkaResponse<'pending' | 'bought' | 'failed' | 'unknown'>>;
  label(account: FurgonetkaAccount, slot: FurgonetkaSlot, id: string, format: Exclude<FurgonetkaLabelFormat, 'digital'>): Promise<FurgonetkaResponse<FurgonetkaLabelFile | null>>;
}
