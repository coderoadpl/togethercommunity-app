import {
  appError,
  buildShipxShipmentRequest,
  configureShipxInputSchema,
  DEFAULT_PARCEL_TEMPLATE,
  err,
  largestParcelTemplate,
  notFound,
  ok,
  orderLabel,
  orderShipmentAllowed,
  productLines,
  resolveShipxSendingMethod,
  SHIPX_LEGACY_SECRET_KEYS,
  SHIPX_ENVIRONMENTS,
  SHIPX_OPERATION_DEADLINE_MS,
  SHIPX_OPERATION_LEASE_MS,
  SHIPX_POLL_ATTEMPTS,
  SHIPX_POLL_INTERVAL_MS,
  SHIPX_SLOT_SECRET_KEYS,
  SHIPX_WEBHOOK_SECRET_KEYS,
  SHIPX_STATUS_CANCELED,
  SHIPX_STATUS_UNCONFIRMED,
  shipxAttemptUnconfirmed,
  shipxBoughtLabelDetailsSchema,
  shipxCreateInputSchema,
  shipxEnvironmentForMode,
  shipxErrorStateSchema,
  shipxFailedTransactions,
  shipxOfferToBuy,
  shipxOrderInputSchema,
  shipxPurchaseFailure,
  shipxReference,
  shipxSendingMethodsFor,
  shipxServiceFor,
  shipxShipmentBought,
  shipxSlotOf,
  shipxStateError,
  shipxWebhookCapabilitySchema,
  shipxWebhookPayloadSchema,
  mapShipmentTrackingStatus,
  shipmentTrackingConfirmsDispatch,
  validation,
  type AppError,
  type OrderListItem,
  type OrderShipping,
  type ParcelTemplate,
  type Result,
  type ShipxEnvironment,
  type ShipxErrorState,
  type ShipxOperationOutcome,
  type ShipxOrderView,
  type ShipxRemoteShipment,
  type ShipxSendingMethod,
  type ShipxSetupGap,
  type ShipxWorkspaceSettings,
  type ShipxService,
  type ShipxSettingsView,
  type ShipxShipment,
  type ShipxSlotSecretKeys,
  type ShipxSlotView,
  type TenantSecretKey,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import { verifyTenantOwner, type FurgonetkaBrowser } from '../furgonetka-browser.js';
import type { Ctx } from '../context.js';
import type {
  Clock,
  EffectiveTenantConfigReader,
  IdGenerator,
  OrderDetailRepository,
  ProductBatchReader,
  SecretCrypto,
  ShipxConfigSnapshot,
  StoredShipxSecret,
} from '../ports.js';
import type { ShipmentTrackingRepository } from '../shipment-tracking-ports.js';
import type {
  ShipxClient,
  ShipxClients,
  ShipxCredentials,
  ShipxObservation,
  ShipxSettingsRepository,
  ShipxSettingsWriteScope,
  ShipxShipmentPatch,
  ShipxShipmentRecord,
  ShipxShipmentRepository,
  ShipxShipmentStep,
} from '../shipx-ports.js';
import { shipOrder, type ShipOrderDeps } from './order-fulfilment.js';
import { claimRateLimitWindow, type PublicRateLimitDeps } from './public-rate-limit.js';
import { buildTenantSecret } from './tenant-secrets.js';

export interface ShipxConfigDeps {
  shipxConfig: Pick<EffectiveTenantConfigReader, 'readShipx'>;
  secretCrypto: Pick<SecretCrypto, 'decrypt'>;
}

export interface ShipxSettingsDeps {
  shipxSettings: ShipxSettingsRepository;
  shipxConfig: Pick<EffectiveTenantConfigReader, 'readShipx'>;
  secretCrypto: SecretCrypto;
  ids: IdGenerator;
  clock: Clock;
}

const slotKeys = (keys: ShipxSlotSecretKeys): readonly TenantSecretKey[] => [keys.organizationId, keys.token];

const slotRows = (config: ShipxConfigSnapshot, environment: ShipxEnvironment) =>
  shipxSlotOf(config.secrets, environment, config.legacyEnvironment);

const maskedRow = (row: StoredShipxSecret | null) => (row === null ? null : { maskedPreview: row.maskedPreview, updatedAt: row.updatedAt });

const slotView = (config: ShipxConfigSnapshot, environment: ShipxEnvironment): ShipxSlotView => {
  const { organizationId, token } = slotRows(config, environment);
  return { organizationId: maskedRow(organizationId), token: maskedRow(token), configured: organizationId !== null && token !== null };
};

const settingsView = (config: ShipxConfigSnapshot): ShipxSettingsView => {
  const usable = config.source !== 'organization' || config.organizationStatus === 'active';
  const emptySlot = { organizationId: null, token: null, configured: false };
  return {
    source: config.source,
    sender: usable ? config.sender : null,
    lockerSendingMethod: config.lockerSendingMethod,
    courierSendingMethod: config.courierSendingMethod,
    sandbox: usable ? slotView(config, 'sandbox') : emptySlot,
    production: usable ? slotView(config, 'production') : emptySlot,
  };
};

export const getShipxSettings = async (
  ctx: Ctx,
  deps: Pick<ShipxSettingsDeps, 'shipxConfig'>,
): Promise<Result<ShipxSettingsView, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:read');
  if (!tenant.ok) return tenant;
  return ok(settingsView(await deps.shipxConfig.readShipx(tenant.value)));
};

export const shipxConnectionInherited = (): AppError => appError(
  'conflict',
  'This workspace takes its InPost ShipX connection and sender from the organization; switch shipping_carrier back to the workspace before changing them',
  { reason: 'config_inherited' },
);

const clearSlot = async (
  tenantId: string,
  environment: ShipxEnvironment,
  scope: Pick<ShipxSettingsWriteScope, 'shipxSettings' | 'tenantSecrets'>,
): Promise<void> => {
  const legacy = await scope.shipxSettings.legacyEnvironment(tenantId);
  const keys = [
    ...slotKeys(SHIPX_SLOT_SECRET_KEYS[environment]),
    ...(legacy === environment ? slotKeys(SHIPX_LEGACY_SECRET_KEYS) : []),
  ];
  await Promise.all(keys.map((key) => scope.tenantSecrets.delete(tenantId, key)));
};

export const configureShipx = async (
  ctx: Ctx,
  input: unknown,
  deps: ShipxSettingsDeps,
): Promise<Result<ShipxSettingsView, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:write', { shopManagementKeyGrant: { operation: 'shipx:configure' } });
  if (!tenant.ok) return tenant;
  const parsed = configureShipxInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid InPost ShipX settings', parsed.error.flatten()));
  const slots = SHIPX_ENVIRONMENTS.flatMap((environment) => {
    const slot = parsed.data[environment];
    return slot === undefined ? [] : [{ environment, keys: SHIPX_SLOT_SECRET_KEYS[environment], ...slot }];
  });
  const mixed = slots.find((slot) => slot.clearCredentials === true && (slot.organizationId !== undefined || slot.token !== undefined));
  if (mixed !== undefined) {
    return err(validation(`Clearing the ${mixed.environment} credentials cannot be combined with new ${mixed.environment} credentials`));
  }
  const { sender, lockerSendingMethod, courierSendingMethod } = parsed.data;
  const written = slots.flatMap((slot) => [
    ...(slot.organizationId === undefined ? [] : [buildTenantSecret(tenant.value, slot.keys.organizationId, slot.organizationId, deps)]),
    ...(slot.token === undefined ? [] : [buildTenantSecret(tenant.value, slot.keys.token, slot.token, deps)]),
  ]);
  const workspace = {
    ...(sender === undefined ? {} : { sender }),
    ...(lockerSendingMethod === undefined ? {} : { lockerSendingMethod }),
    ...(courierSendingMethod === undefined ? {} : { courierSendingMethod }),
  };
  const touchesConnection = sender !== undefined || slots.length > 0;
  const saved = await deps.shipxSettings.withWorkspaceLock(tenant.value, async (scope): Promise<Result<void, AppError>> => {
    if (touchesConnection && scope.source === 'organization') return err(shipxConnectionInherited());
    if (Object.keys(workspace).length > 0) await scope.shipxSettings.saveSettings(tenant.value, workspace);
    for (const slot of slots) {
      if (slot.clearCredentials === true) await clearSlot(tenant.value, slot.environment, scope);
    }
    if (written.length > 0) await scope.tenantSecrets.upsertMany(tenant.value, written);
    return ok(undefined);
  });
  if (!saved.ok) return saved;
  return ok(settingsView(await deps.shipxConfig.readShipx(tenant.value)));
};

const shipxWebhookToken = (tenantId: string, environment: ShipxEnvironment, organizationId: string, nonce: string, deps: ShipxWebhookSettingsDeps): string =>
  deps.signer.fingerprint(JSON.stringify(['shipx-tracking-webhook-v1', tenantId, environment, organizationId, nonce]));

const webhookSecretOf = (
  config: ShipxConfigSnapshot,
  environment: ShipxEnvironment,
  deps: Pick<ShipxConfigDeps, 'secretCrypto'>,
): Result<string | null, AppError> => {
  const row = config.secrets[SHIPX_WEBHOOK_SECRET_KEYS[environment]];
  if (row === undefined) return ok(null);
  const decrypted = deps.secretCrypto.decrypt(row);
  return decrypted.ok ? decrypted : err(appError('integration_not_configured', 'The InPost ShipX webhook signing secret could not be read'));
};

const shipxWebhookUrl = async (
  tenantId: string,
  environment: ShipxEnvironment,
  rotate: boolean,
  deps: ShipxWebhookSettingsDeps,
): Promise<Result<{ url: string | null }, AppError>> => {
  const config = await deps.shipxConfig.readShipx(tenantId);
  const credentials = credentialsOf(config, environment, deps);
  if (!credentials.ok) return credentials;
  const current = await deps.tracking.readShipxWebhook(tenantId, environment, credentials.value.organizationId);
  if (!rotate && current === null) return ok({ url: null });
  const nonce = rotate ? deps.randomState() : current?.nonce;
  if (nonce === undefined) return ok({ url: null });
  const token = shipxWebhookToken(tenantId, environment, credentials.value.organizationId, nonce, deps);
  const hash = deps.hashCapability(token);
  if (rotate) {
    const rotated = await deps.tracking.rotateShipxWebhook(tenantId, environment, credentials.value.organizationId, nonce, hash);
    if (!rotated) return err(appError('conflict', 'The InPost ShipX tracking webhook changed. Try again.'));
  } else if (current?.hash !== hash) {
    return ok({ url: null });
  }
  return ok({ url: `${await deps.webhookOrigin(tenantId)}/api/webhooks/shipx/${token}` });
};

export const readShipxWebhook = async (
  ctx: Ctx,
  browser: FurgonetkaBrowser,
  environment: ShipxEnvironment,
  deps: ShipxWebhookSettingsDeps,
): Promise<Result<{ url: string | null }, AppError>> => {
  const owner = await verifyTenantOwner(ctx, browser, deps, authorizeTenant(ctx, 'tenant:secret:write'));
  return owner.ok ? shipxWebhookUrl(owner.value.tenantId, environment, false, deps) : owner;
};

export const rotateShipxWebhook = async (
  ctx: Ctx,
  browser: FurgonetkaBrowser,
  environment: ShipxEnvironment,
  deps: ShipxWebhookSettingsDeps,
): Promise<Result<{ url: string | null }, AppError>> => {
  const owner = await verifyTenantOwner(ctx, browser, deps, authorizeTenant(ctx, 'tenant:secret:write'));
  return owner.ok ? shipxWebhookUrl(owner.value.tenantId, environment, true, deps) : owner;
};

export type ShipxWebhookSettingsDeps = Pick<ShipxConfigDeps, 'shipxConfig' | 'secretCrypto'> & {
  studioOrigin(tenantId: string): Promise<string>;
  webhookOrigin(tenantId: string): Promise<string>;
  tracking: ShipmentTrackingRepository;
  signer: { fingerprint(value: string): string };
  hashCapability: (capability: string) => string;
  randomState: () => string;
};

export interface ShipxOrderDeps extends ShipxConfigDeps {
  orderDetails: OrderDetailRepository;
  products: ProductBatchReader;
  shipxShipments: ShipxShipmentRepository;
  shipx: ShipxClients;
  clock: Clock;
  tracking?: ShipmentTrackingRepository;
  dispatchCarrier?: (tenantId: string, input: { orderId: string; carrier: 'inpost'; trackingNumber: string; trackingEventId: string; providerShipmentId: string }) => Promise<Result<{ order: OrderListItem }, AppError>>;
}

export interface CreateInpostShipmentDeps extends ShipxOrderDeps {
  ship: ShipOrderDeps;
  ids: IdGenerator;
  wait(milliseconds: number): Promise<void>;
}

const orderEnvironment = (order: OrderListItem): ShipxEnvironment => shipxEnvironmentForMode(order.mode === 'test' ? 'test' : 'live');

const SETUP_GAP_MESSAGES: Readonly<Record<ShipxSetupGap, (environment: ShipxEnvironment) => string>> = {
  credentials_missing: (environment) => `Save the InPost ShipX ${environment} organization id and token in Integrations → Carriers`,
  organization_credentials_missing: (environment) =>
    `This workspace takes its InPost ShipX connection from the organization; save the organization's ShipX ${environment} organization id and token`,
  organization_sender_missing: () => "This workspace takes its InPost ShipX connection from the organization; save the organization's InPost sender",
  organization_suspended: () => 'The organization this workspace takes its InPost ShipX connection from is suspended',
};

const setupMissing = (gap: ShipxSetupGap, environment: ShipxEnvironment): AppError =>
  shipxStateError('integration_not_configured', SETUP_GAP_MESSAGES[gap](environment), { state: 'setup_missing', reason: gap, environment });

const credentialsGap = (config: ShipxConfigSnapshot): ShipxSetupGap =>
  config.source === 'organization' ? 'organization_credentials_missing' : 'credentials_missing';

const setupGapOf = (config: ShipxConfigSnapshot, environment: ShipxEnvironment): ShipxSetupGap | null => {
  if (config.source === 'organization' && config.organizationStatus !== 'active') return 'organization_suspended';
  if (config.source === 'organization' && config.sender === null) return 'organization_sender_missing';
  const { organizationId, token } = slotRows(config, environment);
  return organizationId === null || token === null ? credentialsGap(config) : null;
};

const credentialsOf = (
  config: ShipxConfigSnapshot,
  environment: ShipxEnvironment,
  deps: Pick<ShipxConfigDeps, 'secretCrypto'>,
): Result<ShipxCredentials, AppError> => {
  const gap = setupGapOf(config, environment);
  if (gap !== null) return err(setupMissing(gap, environment));
  const { organizationId, token } = slotRows(config, environment);
  const decryptedOrganizationId = organizationId === null ? null : deps.secretCrypto.decrypt(organizationId);
  const decryptedToken = token === null ? null : deps.secretCrypto.decrypt(token);
  if (decryptedOrganizationId?.ok !== true || decryptedToken?.ok !== true) return err(setupMissing(credentialsGap(config), environment));
  return ok({ organizationId: decryptedOrganizationId.value, token: decryptedToken.value, environment });
};

const resolveCredentials = async (
  tenantId: string,
  environment: ShipxEnvironment,
  deps: ShipxConfigDeps,
): Promise<Result<ShipxCredentials, AppError>> => credentialsOf(await deps.shipxConfig.readShipx(tenantId), environment, deps);

const clientOf = (clients: ShipxClients): ShipxClient => clients.real ?? clients.fake;

const storedCredentials = (shipment: ShipxShipmentRecord, current: ShipxCredentials): Result<ShipxCredentials, AppError> => {
  if (shipment.environment !== current.environment) {
    return err(shipxStateError(
      'conflict',
      `The InPost shipment was created in the ShipX ${shipment.environment} environment, but this order uses the ${current.environment} connection; finish the shipment in Manager Paczek`,
      { state: 'environment_mismatch', environment: shipment.environment, settingsEnvironment: current.environment },
    ));
  }
  if (shipment.organizationId !== current.organizationId) {
    return err(shipxStateError(
      'conflict',
      `The InPost shipment belongs to a different ShipX organization than the ${current.environment} connection in the settings; restore it or finish the shipment in Manager Paczek`,
      { state: 'organization_mismatch' },
    ));
  }
  return ok({ environment: shipment.environment, organizationId: shipment.organizationId, token: current.token });
};

const publicShipment = (record: ShipxShipmentRecord): ShipxShipment => ({
  shipxShipmentId: record.shipxShipmentId,
  status: record.status,
  trackingNumber: record.trackingNumber,
  environment: record.environment,
  createAttemptedAt: record.createAttemptedAt,
  boughtAt: record.boughtAt,
  labelFetchedAt: record.labelFetchedAt,
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
});

const orderParcelTemplate = async (tenantId: string, order: OrderListItem, deps: Pick<ShipxOrderDeps, 'products'>): Promise<ParcelTemplate> => {
  const lines = productLines(order.lines ?? []);
  const physical = lines.filter((line) => line.productType === 'physical');
  const sized = physical.length === 0 ? lines : physical;
  const productIds = [...new Set(sized.length === 0 ? [order.productId] : sized.map((line) => line.productId))];
  const products = await deps.products.findByIds(tenantId, productIds);
  return largestParcelTemplate(products.map((product) => product.parcelTemplate ?? DEFAULT_PARCEL_TEMPLATE));
};

const loadOrder = async (tenantId: string, orderId: string, deps: Pick<ShipxOrderDeps, 'orderDetails'>): Promise<Result<OrderListItem, AppError>> => {
  const order = await deps.orderDetails.findById(tenantId, orderId);
  return order === null ? err(notFound('Order was not found')) : ok(order);
};

const remotePatch = (remote: ShipxRemoteShipment, now: string): ShipxShipmentPatch => ({
  shipxShipmentId: remote.id,
  status: remote.status,
  trackingNumber: remote.trackingNumber,
  ...(shipxShipmentBought(remote) ? { boughtAt: now } : {}),
  updatedAt: now,
});

const leaseExpiredBefore = (now: string): string => new Date(Date.parse(now) - SHIPX_OPERATION_LEASE_MS).toISOString();
const SHIPX_TRACKING_RETRY_MS = 5 * 60 * 1000;
const SHIPX_TRACKING_POLL_MS = 15 * 60 * 1000;
const trackingDueAt = (now: string, delayMs: number): string => new Date(Date.parse(now) + delayMs).toISOString();

type ShipxRefreshDeps = Pick<ShipxOrderDeps, 'shipxConfig' | 'secretCrypto' | 'shipx' | 'clock' | 'shipxShipments' | 'tracking' | 'dispatchCarrier'>;

const refreshedShipment = async (
  tenantId: string,
  actorUserId: string,
  order: OrderListItem,
  shipment: ShipxShipmentRecord,
  deps: ShipxRefreshDeps,
): Promise<{ shipment: ShipxShipmentRecord; observedAt: string | null; retry: boolean }> => {
  const unavailable = { shipment, observedAt: null, retry: true };
  if (shipment.shipxShipmentId === null) return unavailable;
  const resolved = await resolveCredentials(tenantId, orderEnvironment(order), deps);
  const credentials = resolved.ok ? storedCredentials(shipment, resolved.value) : resolved;
  if (!credentials.ok) return unavailable;
  const remote = await clientOf(deps.shipx).getShipment(credentials.value, shipment.shipxShipmentId);
  if (!remote.ok || remote.value.id !== shipment.shipxShipmentId) return unavailable;
  const now = deps.clock.nowIso();
  const patch = remotePatch(remote.value, now);
  if (shipment.boughtAt !== null) {
    if (patch.trackingNumber == null && remote.value.status === SHIPX_STATUS_CANCELED) patch.trackingNumber = shipment.trackingNumber;
    if (shipment.trackingNumber !== null && patch.trackingNumber !== shipment.trackingNumber) return unavailable;
    if (remote.value.updatedAt !== undefined) patch.trackingObservedAt = remote.value.updatedAt;
  }
  const normalized = mapShipmentTrackingStatus('inpost_shipx', remote.value.status);
  const matchesReading = (row: ShipxShipmentRecord): boolean => row.shipxShipmentId === remote.value.id && row.status === remote.value.status
    && row.trackingNumber === patch.trackingNumber && row.environment === shipment.environment && row.organizationId === shipment.organizationId;
  const eventIdOf = (row: ShipxShipmentRecord): string =>
    JSON.stringify(['shipx', row.organizationId, row.shipxShipmentId, row.status, row.trackingNumber, remote.value.updatedAt ?? null]);
  const observe: ShipxObservation = (row) => matchesReading(row) ? {
    tenantId, orderId: order.id, environment: row.environment, provider: 'inpost_shipx', providerShipmentId: row.shipxShipmentId,
    providerEventId: eventIdOf(row), source: actorUserId === 'shipment-tracking' ? 'poll' : 'manual_refresh', trackingNumber: row.trackingNumber,
    rawStatus: row.status, status: normalized, occurredAt: remote.value.updatedAt ?? row.updatedAt, receivedAt: now,
    details: { status: row.status, trackingNumber: row.trackingNumber },
  } : null;
  const refreshed = shipment.boughtAt !== null || shipxShipmentBought(shipment)
    ? await deps.shipxShipments.refreshTracked(tenantId, order.id, leaseExpiredBefore(now), shipment, patch, actorUserId, observe)
    : await deps.shipxShipments.refreshUnclaimed(tenantId, order.id, leaseExpiredBefore(now), shipment, patch, actorUserId, observe);
  if (refreshed === null) return unavailable;
  if (!matchesReading(refreshed)) return { ...unavailable, shipment: refreshed };
  let retry = false;
  if (order.fulfilmentStatus === 'to_pack' && deps.dispatchCarrier !== undefined && shipmentTrackingConfirmsDispatch(normalized) && refreshed.trackingNumber !== null) {
    const dispatched = await deps.dispatchCarrier(tenantId, {
      orderId: order.id, carrier: 'inpost', trackingNumber: refreshed.trackingNumber, trackingEventId: eventIdOf(refreshed), providerShipmentId: remote.value.id,
    });
    retry = !dispatched.ok && dispatched.error.code !== 'fulfilment_conflict' && dispatched.error.code !== 'validation';
  }
  return { shipment: refreshed, observedAt: remote.value.updatedAt ?? null, retry };
};

export type ShipxTrackingRefreshDeps = Pick<ShipxOrderDeps, 'orderDetails' | 'shipxShipments' | 'shipxConfig' | 'secretCrypto' | 'shipx' | 'clock' | 'tracking' | 'dispatchCarrier'> & { tracking: ShipmentTrackingRepository };

export type ShipxWebhookDeps = ShipxTrackingRefreshDeps & ShipxWebhookSettingsDeps & {
  limiter: PublicRateLimitDeps;
  verifySignature: (input: { body: string; timestamp: string; signature: string; secret: string }) => boolean;
};

type ShipxViewDeps = Pick<ShipxOrderDeps, 'orderDetails' | 'products' | 'shipxShipments' | 'shipxConfig'>;

const terminalTrackingStatus = (status: ReturnType<typeof mapShipmentTrackingStatus>): boolean =>
  status === 'delivered' || status === 'returned' || status === 'canceled';

export const refreshQueuedShipxShipment = async (
  job: { tenantId: string; orderId: string; environment: ShipxEnvironment; shipmentId: string; trackingRefreshDueAt: string },
  deps: ShipxTrackingRefreshDeps,
): Promise<boolean> => {
  const order = await deps.orderDetails.findById(job.tenantId, job.orderId);
  const shipment = order === null ? null : await deps.shipxShipments.findByOrder(job.tenantId, job.orderId);
  if (order === null || shipment === null || shipment.shipxShipmentId !== job.shipmentId || shipment.environment !== job.environment || shipment.boughtAt === null) {
    await deps.tracking.settleShipx(job.tenantId, job.orderId, null, null, job.trackingRefreshDueAt);
    return true;
  }
  const refreshed = await refreshedShipment(job.tenantId, 'shipment-tracking', order, shipment, deps);
  const status = mapShipmentTrackingStatus('inpost_shipx', refreshed.shipment.status);
  const dueAt = refreshed.retry ? trackingDueAt(deps.clock.nowIso(), SHIPX_TRACKING_RETRY_MS)
    : terminalTrackingStatus(status) ? null : trackingDueAt(deps.clock.nowIso(), SHIPX_TRACKING_POLL_MS);
  await deps.tracking.settleShipx(job.tenantId, job.orderId, dueAt, refreshed.observedAt, job.trackingRefreshDueAt);
  return !refreshed.retry;
};

export const dispatchQueuedShipxTracking = async (deps: ShipxTrackingRefreshDeps): Promise<number> => {
  const now = deps.clock.nowIso();
  const jobs = await deps.tracking.listDueShipx(now, 50);
  const results = await Promise.allSettled(jobs.map((job) => refreshQueuedShipxShipment(job, deps)));
  await Promise.all(results.map(async (result, index) => {
    if (result.status !== 'rejected') return;
    const job = jobs[index];
    if (job === undefined) return;
    await deps.tracking.settleShipx(job.tenantId, job.orderId, trackingDueAt(now, SHIPX_TRACKING_RETRY_MS), null, job.trackingRefreshDueAt);
  }));
  return results.filter((result) => result.status === 'rejected' || !result.value).length;
};

const SHIPX_WEBHOOK_WINDOW_MS = 15 * 60 * 1000;

const parsedWebhookBody = (body: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed;
  } catch {
    return null;
  }
};

export const receiveShipxWebhook = async (
  capability: string,
  clientKey: string,
  input: { probe: true } | {
    body: string;
    timestamp?: string;
    signature?: string;
  },
  deps: ShipxWebhookDeps,
): Promise<Result<boolean, AppError>> => {
  const window = { windowMs: 60_000, limit: 240 };
  const ingressLimit = await claimRateLimitWindow({ scope: 'shipx-webhook:ip', key: clientKey, window }, deps.limiter);
  if (!ingressLimit.ok) return ingressLimit;
  const parsedCapability = shipxWebhookCapabilitySchema.safeParse(capability);
  if (!parsedCapability.success) return ok(false);
  const target = await deps.tracking.findShipxWebhook(deps.hashCapability(parsedCapability.data));
  if (target === null) return ok(false);
  const targetLimit = await claimRateLimitWindow({
    scope: 'shipx-webhook:workspace', key: target.tenantId, window: { windowMs: 60_000, limit: 60 },
  }, deps.limiter);
  if (!targetLimit.ok) return targetLimit;
  const config = await deps.shipxConfig.readShipx(target.tenantId);
  const credentials = credentialsOf(config, target.environment, deps);
  if (!credentials.ok || credentials.value.organizationId !== target.organizationId) return ok(false);
  if ('probe' in input) return ok(true);
  const webhookSecret = webhookSecretOf(config, target.environment, deps);
  if (!webhookSecret.ok) return webhookSecret;
  if (webhookSecret.value !== null) {
    if (input.signature === undefined || input.timestamp === undefined) return ok(false);
    const sentAt = Date.parse(input.timestamp);
    const now = Date.parse(deps.limiter.clock.nowIso());
    if (!Number.isFinite(sentAt) || Math.abs(now - sentAt) > SHIPX_WEBHOOK_WINDOW_MS
      || !deps.verifySignature({ body: input.body, timestamp: input.timestamp, signature: input.signature, secret: webhookSecret.value })) return ok(false);
  } else if (input.signature !== undefined || input.timestamp !== undefined) {
    return ok(false);
  }
  const payload = shipxWebhookPayloadSchema.safeParse(parsedWebhookBody(input.body));
  if (!payload.success || payload.data.organization_id !== target.organizationId) return ok(true);
  if (!['shipment_confirmed', 'shipment_status_changed', 'offers_prepared'].includes(payload.data.event)) return ok(true);
  const shipment = await deps.tracking.findShipxShipment({
    tenantId: target.tenantId,
    environment: target.environment,
    organizationId: target.organizationId,
    shipmentId: payload.data.payload.shipment_id,
    ...(payload.data.payload.tracking_number === undefined ? {} : { trackingNumber: payload.data.payload.tracking_number }),
  });
  if (shipment === null) return ok(true);
  const { event, event_ts: timestamp, payload: data } = payload.data;
  const receivedAt = deps.limiter.clock.nowIso();
  const time = Date.parse(timestamp.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/, '$1T$2$3:$4'));
  const rawStatus = data.status ?? event;
  const providerEventId = deps.signer.fingerprint(JSON.stringify(['shipx-notification', target.organizationId, data.shipment_id, event, rawStatus, timestamp]));
  await deps.tracking.record({
    tenantId: target.tenantId, orderId: shipment.orderId, environment: target.environment, provider: 'inpost_shipx',
    providerShipmentId: data.shipment_id, providerEventId, source: 'webhook', trackingNumber: data.tracking_number ?? null,
    rawStatus, status: mapShipmentTrackingStatus('inpost_shipx', rawStatus), receivedAt,
    occurredAt: Number.isFinite(time) ? new Date(time).toISOString() : receivedAt, details: { event },
  });
  await deps.tracking.scheduleShipx(target.tenantId, shipment.orderId, receivedAt, 'webhook');
  return ok(true);
};

interface OrderShipmentState {
  order: OrderListItem;
  view: Omit<ShipxOrderView, 'shipment' | 'sendingMethod' | 'sendingMethodAfterDiscard'>;
  defaultSendingMethod: ShipxSendingMethod | null;
  stored: ShipxShipmentRecord | null;
  credentials: boolean;
}

const orderShipmentState = async (tenantId: string, input: unknown, deps: ShipxViewDeps): Promise<Result<OrderShipmentState, AppError>> => {
  const parsed = shipxOrderInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid order', parsed.error.flatten()));
  const order = await loadOrder(tenantId, parsed.data.orderId, deps);
  if (!order.ok) return order;
  const service = order.value.shipping == null ? null : shipxServiceFor(order.value.shipping);
  const environment = orderEnvironment(order.value);
  const [stored, parcelTemplate, config] = await Promise.all([
    deps.shipxShipments.findByOrder(tenantId, order.value.id),
    orderParcelTemplate(tenantId, order.value, deps),
    deps.shipxConfig.readShipx(tenantId),
  ]);
  const defaultSendingMethod = service === null ? null : shipxSendingMethodsFor(service, config).defaultMethod;
  const gap = setupGapOf(config, environment);
  const reason = service === null
    ? 'not_inpost'
    : order.value.fulfilmentStatus !== 'to_pack'
      ? 'not_to_pack'
      : gap;
  return ok({ order: order.value, view: { available: reason === null, reason, environment, service, parcelTemplate }, defaultSendingMethod, stored, credentials: gap === null });
};

const orderShipmentView = (state: OrderShipmentState, shipment: ShipxShipmentRecord | null): ShipxOrderView => {
  const unconfirmed = shipment !== null && shipxAttemptUnconfirmed(shipment);
  return {
    ...state.view,
    sendingMethod: shipment?.shipxShipmentId == null && !unconfirmed ? state.defaultSendingMethod : null,
    ...(unconfirmed && state.defaultSendingMethod !== null ? { sendingMethodAfterDiscard: state.defaultSendingMethod } : {}),
    shipment: shipment === null ? null : { ...publicShipment(shipment), operationClaimed: shipment.operationToken !== null },
  };
};

export const getInpostShipment = async (
  ctx: Ctx,
  input: unknown,
  deps: ShipxViewDeps,
): Promise<Result<ShipxOrderView, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:read');
  if (!tenant.ok) return tenant;
  const state = await orderShipmentState(tenant.value, input, deps);
  if (!state.ok) return state;
  return ok(orderShipmentView(state.value, state.value.stored));
};

export const refreshInpostShipment = async (
  ctx: Ctx,
  input: unknown,
  deps: ShipxOrderDeps,
): Promise<Result<ShipxOrderView, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:write');
  if (!tenant.ok) return tenant;
  const state = await orderShipmentState(tenant.value, input, deps);
  if (!state.ok) return state;
  const { order, stored, credentials } = state.value;
  if (stored === null || !credentials) return ok(orderShipmentView(state.value, stored));
  const refreshed = await refreshedShipment(tenant.value, ctx.identity.userId, order, stored, deps);
  if (deps.tracking !== undefined && refreshed.shipment.boughtAt !== null) {
    const delay = refreshed.retry ? SHIPX_TRACKING_RETRY_MS : SHIPX_TRACKING_POLL_MS;
    await deps.tracking.scheduleShipx(tenant.value, order.id, trackingDueAt(deps.clock.nowIso(), delay));
  }
  return ok(orderShipmentView(state.value, refreshed.shipment));
};

const pendingPayment = (shipmentId: string, status: string | null): AppError =>
  shipxStateError('shipx_unavailable', 'InPost has not confirmed the payment yet; refresh the order in a moment', { state: 'pending', shipmentId, status });

const pendingShipment = (status: string): AppError =>
  shipxStateError('shipx_unavailable', 'InPost ShipX is answering slowly; refresh the order in a moment', { state: 'pending', shipmentId: null, status });

const lostLock = (): AppError =>
  shipxStateError('fulfilment_conflict', 'Another request took over the InPost shipment for this order; refresh the order in a moment', { state: 'lost_lock' });

interface ShipmentRun {
  tenantId: string;
  actorUserId: string;
  order: OrderListItem;
  shipping: OrderShipping;
  service: ShipxService;
  workspace: ShipxWorkspaceSettings;
  shipment: ShipxShipmentRecord;
  credentials: ShipxCredentials;
  parcelTemplate: ParcelTemplate | null;
  sendingMethod: ShipxSendingMethod | undefined;
  token: string;
  deadline: number;
  lease: { released: boolean };
}

const pastDeadline = (run: ShipmentRun, deps: Pick<CreateInpostShipmentDeps, 'clock'>): boolean =>
  Date.parse(deps.clock.nowIso()) >= run.deadline;

type ShipmentStepEvent = ShipxShipmentStep['event'];

const save = async (
  run: ShipmentRun,
  patch: ShipxShipmentPatch,
  event: ShipmentStepEvent,
  deps: Pick<CreateInpostShipmentDeps, 'shipxShipments'>,
): Promise<Result<ShipxShipmentRecord, AppError>> => {
  const saved = await deps.shipxShipments.update(run.tenantId, run.order.id, run.token, patch, { actorUserId: run.actorUserId, event });
  return saved.kind === 'lost_lock' ? err(lostLock()) : ok(saved.shipment);
};

const saveRemote = async (
  run: ShipmentRun,
  remote: ShipxRemoteShipment,
  event: ShipmentStepEvent,
  deps: Pick<CreateInpostShipmentDeps, 'shipxShipments' | 'clock'>,
): Promise<Result<ShipxRemoteShipment, AppError>> => {
  const saved = await save(run, remotePatch(remote, deps.clock.nowIso()), event, deps);
  return saved.ok ? ok(remote) : saved;
};

const paymentFailed = (status: string | null, failure: AppError): ShipmentStepEvent => ({ type: 'payment_failed', details: { status, reason: failure.message } });

const releaseAttempt = async <T>(
  run: ShipmentRun,
  outcome: Result<T, AppError>,
  deps: Pick<CreateInpostShipmentDeps, 'shipxShipments' | 'clock'>,
): Promise<Result<T, AppError>> => {
  const released = await deps.shipxShipments.release(run.tenantId, run.order.id, run.token, { actorUserId: run.actorUserId, at: deps.clock.nowIso() });
  if (released.kind === 'lost_lock') return err(lostLock());
  run.lease.released = true;
  return outcome;
};

const pollUntilBought = async (
  run: ShipmentRun,
  client: ShipxClient,
  shipmentId: string,
  allowBuy: boolean,
  deps: CreateInpostShipmentDeps,
): Promise<Result<ShipxRemoteShipment, AppError>> => {
  let buyAttempted = false;
  let failuresBefore: number | null = allowBuy ? null : 0;
  let latest: ShipxRemoteShipment | null = null;
  for (let attempt = 0; attempt < SHIPX_POLL_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      if (Date.parse(deps.clock.nowIso()) + SHIPX_POLL_INTERVAL_MS > run.deadline) break;
      await deps.wait(SHIPX_POLL_INTERVAL_MS);
    }
    if (pastDeadline(run, deps)) break;
    const current = await client.getShipment(run.credentials, shipmentId);
    if (!current.ok) return current;
    latest = current.value;
    failuresBefore ??= shipxFailedTransactions(latest);
    const failure = shipxPurchaseFailure(latest, run.service, failuresBefore);
    const saved = await saveRemote(run, latest, failure === null ? null : paymentFailed(latest.status, failure), deps);
    if (!saved.ok) return saved;
    if (latest.status === SHIPX_STATUS_CANCELED) return err(labelCanceled(latest.trackingNumber, shipmentId));
    if (shipxShipmentBought(latest)) return ok(latest);
    if (failure !== null) return err(failure);
    const offerId = allowBuy && !buyAttempted ? shipxOfferToBuy(latest, run.service) : null;
    if (offerId === null) continue;
    if (pastDeadline(run, deps)) break;
    buyAttempted = true;
    const purchase = await client.buyOffer(run.credentials, shipmentId, offerId);
    if (!purchase.ok && purchase.error.code !== 'shipx_unavailable') {
      const recorded = await save(run, { updatedAt: deps.clock.nowIso() }, paymentFailed(latest.status, purchase.error), deps);
      return recorded.ok ? purchase : recorded;
    }
  }
  return err(pendingPayment(shipmentId, latest?.status ?? null));
};

const labelCanceled = (trackingNumber: string | null, shipxShipmentId: string): AppError => shipxStateError(
  'conflict',
  `The InPost label${trackingNumber === null ? '' : ` ${trackingNumber}`} was canceled in Manager Paczek; create a new label there and mark the order as shipped by hand`,
  { state: 'label_canceled', trackingNumber, shipxShipmentId },
);

const createRemote = async (run: ShipmentRun, client: ShipxClient, deps: CreateInpostShipmentDeps): Promise<Result<ShipxRemoteShipment, AppError>> => {
  const request = buildShipxShipmentRequest({
    orderId: run.order.id,
    memberEmail: run.order.memberEmail,
    shipping: run.shipping,
    ...run.workspace,
    sendingMethod: run.sendingMethod,
    parcelTemplate: run.parcelTemplate ?? await orderParcelTemplate(run.tenantId, run.order, deps),
  });
  if (!request.ok) return releaseAttempt(run, request, deps);
  if (pastDeadline(run, deps)) return releaseAttempt(run, err(pendingShipment(run.shipment.status)), deps);
  const attemptedAt = deps.clock.nowIso();
  const marked = await save(
    run,
    { status: SHIPX_STATUS_UNCONFIRMED, createAttemptedAt: attemptedAt, updatedAt: attemptedAt },
    { type: 'attempt_marked', details: { createAttemptedAt: attemptedAt } },
    deps,
  );
  if (!marked.ok) return marked;
  if (pastDeadline(run, deps)) return releaseAttempt(run, err(pendingShipment(run.shipment.status)), deps);
  const created = await client.createShipment(run.credentials, request.value);
  if (!created.ok) {
    if (created.error.code !== 'shipx_unavailable') return releaseAttempt(run, created, deps);
    return err(shipxStateError(
      'shipx_unavailable',
      'InPost ShipX did not confirm the shipment; the next attempt looks it up in ShipX before creating anything',
      { state: 'unconfirmed', cause: created.error.message },
    ));
  }
  return saveRemote(run, created.value, { type: 'shipment_created', details: { status: created.value.status } }, deps);
};

const reconcileRemote = async (
  run: ShipmentRun,
  attemptedAt: string,
  client: ShipxClient,
  deps: CreateInpostShipmentDeps,
): Promise<Result<ShipxRemoteShipment, AppError>> => {
  if (pastDeadline(run, deps)) return err(pendingShipment(run.shipment.status));
  const found = await client.findShipmentByReference(run.credentials, shipxReference(run.order.id), attemptedAt);
  if (!found.ok) return found;
  if (found.value === null) {
    return err(shipxStateError('conflict', 'ShipX did not confirm the previous attempt; check Manager Paczek', { state: 'unconfirmed', attemptedAt }));
  }
  return saveRemote(run, found.value, { type: 'shipment_adopted', details: { status: found.value.status } }, deps);
};

const orderAfterLabelPurchase = async (
  run: ShipmentRun,
  label: { trackingNumber: string; shipxShipmentId: string },
  orderDetails: CreateInpostShipmentDeps['orderDetails'],
  dispatchError?: AppError,
): Promise<Result<{ order: OrderListItem }, AppError>> => {
  const order = await orderDetails.findById(run.tenantId, run.order.id);
  if (order === null) return err(dispatchError ?? notFound('Order was not found'));
  if (order.fulfilmentStatus === 'to_pack') return dispatchError === undefined ? ok({ order }) : err(dispatchError);
  if (order.fulfilmentStatus === 'shipped') {
    if (order.shipment?.carrier === 'inpost' && order.shipment.trackingNumber.trim() === label.trackingNumber.trim()) return ok({ order });
    return err(shipxStateError(
      'fulfilment_conflict',
      `The order was marked as shipped meanwhile; the InPost shipment ${label.trackingNumber} exists as well, reconcile it in Manager Paczek`,
      { ...label, state: 'manual_shipped' },
    ));
  }
  return err(appError('conflict', `The order left the packing list meanwhile; cancel the InPost label ${label.trackingNumber} in Manager Paczek`, label));
};

const runShipment = async (
  ctx: Ctx,
  run: ShipmentRun,
  markShipped: boolean,
  deps: CreateInpostShipmentDeps,
): Promise<Result<{ order: OrderListItem; shipment: ShipxShipment }, AppError>> => {
  const credentials = storedCredentials(run.shipment, run.credentials);
  if (!credentials.ok) return credentials;
  const client = clientOf(deps.shipx);
  const scoped = { ...run, credentials: credentials.value };

  let shipmentId = run.shipment.shipxShipmentId;
  let remote: ShipxRemoteShipment | null = null;
  let createdNow = false;
  if (shipmentId === null) {
    const attemptedAt = run.shipment.createAttemptedAt;
    const obtained = shipxAttemptUnconfirmed(run.shipment) && attemptedAt !== null
      ? await reconcileRemote(scoped, attemptedAt, client, deps)
      : await createRemote(scoped, client, deps);
    if (!obtained.ok) return obtained;
    createdNow = !shipxAttemptUnconfirmed(run.shipment);
    remote = obtained.value;
    shipmentId = remote.id;
  }

  const known = remote ?? run.shipment;
  if (known.status === SHIPX_STATUS_CANCELED) return err(labelCanceled(known.trackingNumber, shipmentId));
  let labelShipment: Pick<ShipxShipment, 'status' | 'trackingNumber'> = run.shipment;
  if (remote !== null || !shipxShipmentBought(run.shipment)) {
    const bought = remote !== null && shipxShipmentBought(remote)
      ? ok(remote)
      : await pollUntilBought(scoped, client, shipmentId, !createdNow, deps);
    if (!bought.ok) return bought;
    labelShipment = bought.value;
  }
  const { trackingNumber } = labelShipment;
  if (trackingNumber === null) return err(pendingPayment(shipmentId, null));
  if (labelShipment.status === SHIPX_STATUS_CANCELED) return err(labelCanceled(trackingNumber, shipmentId));

  const dispatch = markShipped ? await shipOrder(ctx, { orderId: run.order.id, carrier: 'inpost', trackingNumber }, deps.ship) : null;
  const order = dispatch?.ok === true
    ? dispatch
    : await orderAfterLabelPurchase(run, { trackingNumber, shipxShipmentId: shipmentId }, deps.orderDetails, dispatch?.error);
  if (!order.ok) return order;
  const shipment = await deps.shipxShipments.findByOrder(run.tenantId, run.order.id);
  if (shipment === null) return err(notFound('The InPost shipment was not found'));
  if (deps.tracking !== undefined) await deps.tracking.scheduleShipx(run.tenantId, run.order.id, trackingDueAt(deps.clock.nowIso(), SHIPX_TRACKING_POLL_MS));
  return ok({ order: { ...order.value.order, label: orderLabel(shipment) }, shipment: publicShipment(shipment) });
};

const OUTCOME_BY_STATE: Record<ShipxErrorState['state'], ShipxOperationOutcome> = {
  pending: 'pending',
  unconfirmed: 'unconfirmed',
  lost_lock: 'lost_lock',
  manual_shipped: 'bought',
  label_canceled: 'failed',
  lease_held: 'failed',
  sending_method_locked: 'failed',
  environment_mismatch: 'failed',
  organization_mismatch: 'failed',
  setup_missing: 'failed',
  receiver_invalid: 'failed',
};

const operationOutcome = (result: Result<unknown, AppError>, released: boolean): ShipxOperationOutcome => {
  if (released) return 'released';
  if (result.ok) return 'bought';
  const state = shipxErrorStateSchema.safeParse(result.error.details);
  if (state.success) return OUTCOME_BY_STATE[state.data.state];
  if (result.error.code === 'conflict' && shipxBoughtLabelDetailsSchema.safeParse(result.error.details).success) return 'bought';
  return 'failed';
};

const sendingMethodConflict = (shipment: ShipxShipment): AppError =>
  shipment.shipxShipmentId === null
    ? shipxStateError('conflict', 'The previous InPost attempt is unconfirmed; its sending method cannot be changed. Check the order in Manager Paczek without paying. Retrying without sendingMethod continues the previous attempt and may pay for it with its original sending method. Discard the attempt only after checking in Manager Paczek that InPost has no shipment for this order', { state: 'sending_method_locked', attempt: 'unconfirmed' })
    : shipxStateError('conflict', 'The InPost shipment already exists; its sending method cannot be changed. Retry without sendingMethod to continue it, or change it in Manager Paczek', { state: 'sending_method_locked', attempt: 'shipment' });

export const createInpostShipment = async (
  ctx: Ctx,
  input: unknown,
  deps: CreateInpostShipmentDeps,
): Promise<Result<{ order: OrderListItem; shipment: ShipxShipment }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:write');
  if (!tenant.ok) return tenant;
  const parsed = shipxCreateInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid InPost shipment request', parsed.error.flatten()));
  const order = await loadOrder(tenant.value, parsed.data.orderId, deps);
  if (!order.ok) return order;
  const allowed = orderShipmentAllowed(order.value);
  if (!allowed.ok) return allowed;
  const shipping = order.value.shipping;
  const service = shipping == null ? null : shipxServiceFor(shipping);
  if (shipping == null || service === null) return err(validation('The order does not use an InPost delivery option'));
  const override = parsed.data.sendingMethod;
  if (override !== undefined) {
    const stored = await deps.shipxShipments.findByOrder(tenant.value, order.value.id);
    if (stored !== null && (stored.shipxShipmentId !== null || stored.createAttemptedAt !== null)) return err(sendingMethodConflict(stored));
  }
  const environment = orderEnvironment(order.value);
  const config = await deps.shipxConfig.readShipx(tenant.value);
  const workspace: ShipxWorkspaceSettings = {
    sender: config.sender,
    lockerSendingMethod: config.lockerSendingMethod,
    courierSendingMethod: config.courierSendingMethod,
  };
  const sendingMethod = resolveShipxSendingMethod(service, workspace, override);
  if (!sendingMethod.ok) return sendingMethod;
  const credentials = credentialsOf(config, environment, deps);
  if (!credentials.ok) return credentials;

  const startedAt = deps.clock.nowIso();
  const token = deps.ids.nextId();
  const acquired = await deps.shipxShipments.acquire(tenant.value, {
    id: deps.ids.nextId(),
    orderId: order.value.id,
    token,
    environment,
    organizationId: credentials.value.organizationId,
    now: startedAt,
    leaseExpiredBefore: leaseExpiredBefore(startedAt),
    actorUserId: ctx.identity.userId,
    requireNewShipment: override !== undefined,
    orderShippable: (locked) => locked !== null && orderShipmentAllowed(locked).ok,
  });
  if (acquired.kind === 'order_changed') {
    return err(appError('conflict', 'The order is no longer waiting to be packed, for example because a staff refund took it off the packing list; refresh the order'));
  }
  if (acquired.kind === 'other_provider') return err(appError('fulfilment_conflict', 'This order already has an attempt with another carrier integration'));
  if (acquired.kind === 'shipment_already_attempted') return err(sendingMethodConflict(acquired.shipment));
  if (acquired.kind === 'in_progress') {
    return err(shipxStateError('fulfilment_conflict', 'Another request is creating the InPost shipment for this order; refresh the order in a moment', { state: 'lease_held' }));
  }
  const run: ShipmentRun = {
    tenantId: tenant.value,
    actorUserId: ctx.identity.userId,
    order: order.value,
    shipping,
    service,
    workspace,
    shipment: acquired.shipment,
    credentials: credentials.value,
    parcelTemplate: parsed.data.parcelTemplate ?? null,
    sendingMethod: override,
    token,
    deadline: Date.parse(startedAt) + SHIPX_OPERATION_DEADLINE_MS,
    lease: { released: false },
  };
  let outcome: ShipxOperationOutcome = 'failed';
  try {
    const current = await loadOrder(tenant.value, order.value.id, deps);
    if (!current.ok) return current;
    if (current.value.shipping == null) return err(validation('Order has no delivery details'));
    const result = await runShipment(ctx, { ...run, order: current.value, shipping: current.value.shipping }, parsed.data.markShipped, deps);
    outcome = operationOutcome(result, run.lease.released);
    return result;
  } finally {
    await deps.shipxShipments.finishOperation(tenant.value, order.value.id, token, { actorUserId: ctx.identity.userId, at: deps.clock.nowIso(), outcome });
  }
};

export const discardInpostShipmentAttempt = async (
  ctx: Ctx,
  input: unknown,
  deps: Pick<ShipxOrderDeps, 'orderDetails' | 'shipxShipments' | 'clock'>,
): Promise<Result<{ discarded: true }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:write');
  if (!tenant.ok) return tenant;
  const parsed = shipxOrderInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid order', parsed.error.flatten()));
  const order = await loadOrder(tenant.value, parsed.data.orderId, deps);
  if (!order.ok) return order;
  const shipment = await deps.shipxShipments.findByOrder(tenant.value, order.value.id);
  if (shipment?.shipxShipmentId !== null) return err(validation('The order has no unconfirmed InPost attempt to discard'));
  const now = deps.clock.nowIso();
  const discarded = await deps.shipxShipments.discardUnconfirmed(tenant.value, order.value.id, leaseExpiredBefore(now), { actorUserId: ctx.identity.userId, at: now });
  if (!discarded) {
    return err(shipxStateError('fulfilment_conflict', 'Another request is working on the InPost shipment for this order; refresh the order in a moment', { state: 'lease_held' }));
  }
  return ok({ discarded: true });
};

export interface InpostLabelFile {
  filename: string;
  contentType: string;
  bytes: Uint8Array;
}

export const inpostShipmentLabel = async (
  ctx: Ctx,
  input: unknown,
  deps: ShipxOrderDeps,
): Promise<Result<InpostLabelFile, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:write');
  if (!tenant.ok) return tenant;
  const parsed = shipxOrderInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid order', parsed.error.flatten()));
  const order = await loadOrder(tenant.value, parsed.data.orderId, deps);
  if (!order.ok) return order;
  const shipment = await deps.shipxShipments.findByOrder(tenant.value, order.value.id);
  if (shipment?.shipxShipmentId == null) return err(notFound('The order has no InPost shipment'));
  if (shipment.status === SHIPX_STATUS_CANCELED) return err(validation('The InPost label was canceled in Manager Paczek'));
  const current = await resolveCredentials(tenant.value, orderEnvironment(order.value), deps);
  if (!current.ok) return current;
  const credentials = storedCredentials(shipment, current.value);
  if (!credentials.ok) return credentials;
  const label = await clientOf(deps.shipx).fetchLabel(credentials.value, shipment.shipxShipmentId);
  if (!label.ok) return label;
  await deps.shipxShipments.markLabelFetched(tenant.value, order.value.id, { actorUserId: ctx.identity.userId, at: deps.clock.nowIso() });
  const name = (shipment.trackingNumber ?? shipment.shipxShipmentId).replace(/[^A-Za-z0-9-]/g, '');
  return ok({ filename: `inpost-${name}.pdf`, contentType: label.value.contentType, bytes: label.value.bytes });
};

export const shipxConnectionsConfigured = (config: ShipxConfigSnapshot): Record<ShipxEnvironment, boolean> => ({
  sandbox: setupGapOf(config, 'sandbox') === null,
  production: setupGapOf(config, 'production') === null,
});
