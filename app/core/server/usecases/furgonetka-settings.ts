import {
  configureFurgonetkaSchema,
  FURGONETKA_APP_KEYS,
  FURGONETKA_CALLBACK_PATH,
  furgonetkaAppSchema,
  furgonetkaCheckoutMapSchema,
  furgonetkaTokensSchema,
  ORGANIZATION_FURGONETKA_CALLBACK_PATH,
  organizationFurgonetkaConfigureSchema,
  type FurgonetkaApp,
  type FurgonetkaSettingsView,
  type FurgonetkaSlot,
  type FurgonetkaSlotView,
  type OrganizationFurgonetkaSettingsView,
  type OrganizationFurgonetkaSlotView,
} from '#core/domain/furgonetka.js';
import {
  appError,
  err,
  integrationAuth,
  integrationNotConfigured,
  integrationUnavailable,
  ok,
  validation,
  type AppError,
  type OrganizationSecret,
  type OrganizationSecretKey,
  type Result,
  type TenantSecret,
} from '#core/domain/index.js';
import { authorizeOrganization, authorizeTenant, organizationSuspendedError, requireDirectGrant } from '../authorize.js';
import type { Ctx, OrganizationCtx } from '../context.js';
import {
  verifyFurgonetkaOwner,
  verifyInheritedFurgonetkaOrganizationAccess,
  verifyOrganizationFurgonetkaOwner,
  type FurgonetkaBrowser,
} from '../furgonetka-browser.js';
import type {
  FurgonetkaCheckoutDirectory,
  FurgonetkaConnection,
  FurgonetkaEffectiveSlot,
  FurgonetkaFailure,
  FurgonetkaGrant,
  FurgonetkaPointLookup,
  FurgonetkaProvider,
  FurgonetkaResponse,
  FurgonetkaSettingsStore,
  FurgonetkaWorkspaceSource,
  OrganizationFurgonetkaAuditInput,
  OrganizationFurgonetkaConnection,
  OrganizationFurgonetkaSettingsStore,
} from '../furgonetka-ports.js';
import type { OrganizationMemberRepository } from '../ports.js';
import type { TenantSecretDeps } from './tenant-secrets.js';
import { buildTenantSecret } from './tenant-secrets.js';
import { claimRateLimitWindow, type PublicRateLimitDeps } from './public-rate-limit.js';

export type FurgonetkaSettingsDeps = Pick<TenantSecretDeps, 'clock' | 'ids' | 'secretCrypto'> & {
  store: FurgonetkaSettingsStore;
  organizationStore?: OrganizationFurgonetkaSettingsStore;
  organizationMembers?: Pick<OrganizationMemberRepository, 'find'>;
  appBaseUrl?: string;
  provider: FurgonetkaProvider;
  studioOrigin(tenantId: string): Promise<string>;
  checkoutOrigin(tenantId: string): Promise<string>;
  mainOrigin(tenantId: string): Promise<string>;
  randomState(): string;
  hashState(state: string): string;
  wait(ms: number): Promise<void>;
};

const now = (deps: FurgonetkaSettingsDeps): number => Date.parse(deps.clock.nowIso());
const conflict = (message = 'The Furgonetka connection changed. Try again.'): AppError => appError('conflict', message);
const inheritedConflict = (message: string): AppError => appError('conflict', message, { reason: 'config_inherited' });
const reconnect = () => integrationAuth('Reconnect Furgonetka in Studio.');
const mapRecovery = () => conflict('Check existing map clients in Furgonetka and paste the key for this origin.');
const suspendedIntegration = () => integrationNotConfigured('The organization this workspace takes its Furgonetka connection from is suspended.');
const providerError = (failure: FurgonetkaFailure): AppError => failure === 'unauthorized' ? reconnect()
  : failure === 'denied' ? integrationAuth('Furgonetka refused this operation.') : integrationUnavailable('Furgonetka did not confirm the operation.');

type StoredAppSecret = Pick<TenantSecret, 'key' | 'ciphertext' | 'iv' | 'authTag' | 'maskedPreview'>;

const secretValue = (value: StoredAppSecret | undefined, deps: FurgonetkaSettingsDeps) => {
  if (value === undefined) return null;
  const result = deps.secretCrypto.decrypt(value);
  return result.ok ? result.value : null;
};

const appPair = (credentials: readonly StoredAppSecret[], slot: FurgonetkaSlot, deps: FurgonetkaSettingsDeps) => {
  const keys = FURGONETKA_APP_KEYS[slot];
  const id = credentials.find((row) => row.key === keys.clientId);
  const secret = credentials.find((row) => row.key === keys.clientSecret);
  const pair = furgonetkaAppSchema.safeParse({ clientId: secretValue(id, deps), clientSecret: secretValue(secret, deps) });
  return pair.success ? { app: pair.data, clientId: id?.maskedPreview ?? null, clientSecret: secret?.maskedPreview ?? null } : null;
};

const tokens = (grant: FurgonetkaConnection['grant'], deps: FurgonetkaSettingsDeps) => {
  if (grant === null) return null;
  const decrypted = deps.secretCrypto.decrypt(grant);
  if (!decrypted.ok) return null;
  try {
    const raw: unknown = JSON.parse(decrypted.value);
    const pair = furgonetkaTokensSchema.safeParse(raw);
    return pair.success ? pair.data : null;
  } catch {
    return null;
  }
};

const invalidate = (connection: OrganizationFurgonetkaConnection, deps: FurgonetkaSettingsDeps): void => {
  connection.generation = deps.ids.nextId();
  connection.attempt = null;
  connection.grant = null;
  connection.expiresAt = null;
  connection.refreshClaimUntil = null;
  connection.reconnectRequired = false;
};

const saveGrant = (connection: OrganizationFurgonetkaConnection, grant: FurgonetkaGrant, issuedAt: number, deps: FurgonetkaSettingsDeps): void => {
  const { accessToken, refreshToken } = grant;
  connection.grant = deps.secretCrypto.encrypt(JSON.stringify({ accessToken, refreshToken }));
  connection.expiresAt = issuedAt + grant.expiresIn * 1000;
  connection.refreshClaimUntil = null;
};

const buildOrgSecret = (
  key: OrganizationSecretKey,
  plaintext: string,
  deps: FurgonetkaSettingsDeps,
): Omit<OrganizationSecret, 'organizationId'> => ({
  id: deps.ids.nextId(),
  key,
  ...deps.secretCrypto.encrypt(plaintext),
  maskedPreview: plaintext.length > 4 ? `••••${plaintext.slice(-4)}` : '••••',
  updatedAt: deps.clock.nowIso(),
});

const orgAuditOf = (
  octx: OrganizationCtx,
  kind: 'furgonetka.configured' | 'furgonetka.connected' | 'furgonetka.disconnected',
  data: OrganizationFurgonetkaAuditInput['data'],
  deps: FurgonetkaSettingsDeps,
): OrganizationFurgonetkaAuditInput => ({
  id: deps.ids.nextId(),
  kind,
  actorUserId: octx.identity.userId,
  actorEmail: octx.identity.email,
  actorKeyId: null,
  subjectTenantId: null,
  subjectUserId: null,
  data,
  at: deps.clock.nowIso(),
});

const suspendedSlotView = (): FurgonetkaSlotView => ({
  status: 'not_configured',
  clientId: null,
  clientSecret: null,
  companyId: null,
  defaults: null,
  map: null,
});

const organizationSlotViewOf = (
  connection: OrganizationFurgonetkaConnection | null,
  credentials: readonly StoredAppSecret[],
  slot: FurgonetkaSlot,
  deps: FurgonetkaSettingsDeps,
): OrganizationFurgonetkaSlotView => {
  const app = appPair(credentials, slot, deps);
  const hasGrant = tokens(connection?.grant ?? null, deps) !== null;
  const expiredClaim = connection?.refreshClaimUntil != null && connection.refreshClaimUntil <= now(deps);
  return {
    status: app === null ? 'not_configured' : connection?.reconnectRequired || expiredClaim ? 'reconnect_required' : hasGrant ? 'connected' : 'disconnected',
    clientId: app?.clientId ?? null,
    clientSecret: app?.clientSecret ?? null,
    companyId: connection?.companyId ?? null,
    defaults: connection?.defaults ?? null,
  };
};

export const readEffectiveFurgonetkaSlot = async (
  tenantId: string,
  slot: FurgonetkaSlot,
  deps: FurgonetkaSettingsDeps,
): Promise<FurgonetkaEffectiveSlot> => {
  if (deps.store.readEffective !== undefined) {
    return deps.store.readEffective(tenantId, slot);
  }
  const source: FurgonetkaWorkspaceSource = deps.store.source === undefined
    ? { source: 'workspace' }
    : await deps.store.source(tenantId);
  if (source.source === 'organization') {
    if (source.organizationStatus !== 'active' || deps.organizationStore === undefined) {
      return {
        source: 'organization',
        organizationId: source.organizationId,
        organizationStatus: 'suspended',
        connection: null,
        credentials: [],
        workspaceMap: null,
      };
    }
    const [orgRow, wsRow] = await Promise.all([
      deps.organizationStore.read(source.organizationId, slot),
      deps.store.read(tenantId, slot),
    ]);
    if (orgRow === null || orgRow.status !== 'active') {
      return {
        source: 'organization',
        organizationId: source.organizationId,
        organizationStatus: 'suspended',
        connection: null,
        credentials: [],
        workspaceMap: null,
      };
    }
    return {
      source: 'organization',
      organizationId: source.organizationId,
      organizationStatus: 'active',
      connection: orgRow.connection,
      credentials: orgRow.credentials,
      workspaceMap: wsRow?.connection.map ?? null,
    };
  }
  const row = await deps.store.read(tenantId, slot);
  return {
    source: 'workspace',
    connection: row?.connection ?? null,
    credentials: row?.credentials ?? [],
  };
};

const mapMatchesCompany = (
  map: FurgonetkaConnection['map'],
  source: 'workspace' | 'organization',
  companyId: number | null,
): map is NonNullable<FurgonetkaConnection['map']> => {
  if (map == null) return false;
  if (source === 'organization') return companyId !== null && map.companyId === companyId;
  if (map.companyId == null) return true;
  return companyId !== null && map.companyId === companyId;
};

type SlotOrigins = { studio: string; checkout: string };

const mapViewOf = (map: FurgonetkaConnection['map'], checkoutOrigin: string, deps: FurgonetkaSettingsDeps): FurgonetkaSlotView['map'] => {
  if (map == null) return null;
  const managed = map.uuid !== null;
  if (map.origin !== checkoutOrigin) return { origin: map.origin, status: 'origin_changed', managed };
  const readable = map.envelope != null && deps.secretCrypto.decrypt(map.envelope).ok;
  return { origin: map.origin, status: readable ? 'configured' : 'recovery_required', managed };
};

const registrationOf = async (
  tenantId: string,
  connection: FurgonetkaConnection | null,
  studioOrigin: string,
  deps: FurgonetkaSettingsDeps,
): Promise<NonNullable<FurgonetkaSlotView['registration']>> => {
  if (connection === null || tokens(connection.grant, deps) === null) return 'current';
  const registered = connection.redirectUri ?? `${await deps.mainOrigin(tenantId)}${FURGONETKA_CALLBACK_PATH}`;
  return registered === `${studioOrigin}${FURGONETKA_CALLBACK_PATH}` ? 'current' : 'renew_required';
};

const slotView = async (tenantId: string, slot: FurgonetkaSlot, origins: SlotOrigins | null, deps: FurgonetkaSettingsDeps): Promise<{
  source: 'workspace' | 'organization';
  organizationStatus?: 'active' | 'suspended';
  view: FurgonetkaSlotView;
}> => {
  const effective = await readEffectiveFurgonetkaSlot(tenantId, slot, deps);
  if (effective.source === 'organization') {
    if (effective.organizationStatus !== 'active') {
      return { source: 'organization', organizationStatus: 'suspended', view: suspendedSlotView() };
    }
    const base = organizationSlotViewOf(effective.connection, effective.credentials, slot, deps);
    const map = origins !== null && mapMatchesCompany(effective.workspaceMap, 'organization', effective.connection?.companyId ?? null)
      ? mapViewOf(effective.workspaceMap, origins.checkout, deps)
      : null;
    return { source: 'organization', organizationStatus: 'active', view: { ...base, map } };
  }
  const base = organizationSlotViewOf(effective.connection, effective.credentials, slot, deps);
  if (origins === null) return { source: 'workspace', view: { ...base, map: null } };
  const map = mapMatchesCompany(effective.connection?.map ?? null, 'workspace', effective.connection?.companyId ?? null)
    ? mapViewOf(effective.connection?.map ?? null, origins.checkout, deps)
    : null;
  const registration = await registrationOf(tenantId, effective.connection, origins.studio, deps);
  return { source: 'workspace', view: { ...base, registration, map } };
};

const slotOrigins = async (tenantId: string, deps: FurgonetkaSettingsDeps): Promise<SlotOrigins> => ({
  studio: await deps.studioOrigin(tenantId),
  checkout: await deps.checkoutOrigin(tenantId),
});

export const getFurgonetkaSettings = async (ctx: Ctx, deps: FurgonetkaSettingsDeps): Promise<Result<FurgonetkaSettingsView, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:read');
  if (!tenant.ok) return tenant;
  const origins = await slotOrigins(tenant.value, deps);
  const [sandbox, production] = await Promise.all([
    slotView(tenant.value, 'sandbox', origins, deps), slotView(tenant.value, 'production', origins, deps),
  ]);
  const source = production.source;
  const organizationStatus = production.organizationStatus;
  return ok({
    source,
    ...(organizationStatus === undefined ? {} : { organizationStatus }),
    redirectUri: `${origins.studio}${FURGONETKA_CALLBACK_PATH}`,
    checkoutOrigin: origins.checkout,
    slots: { sandbox: sandbox.view, production: production.view },
  });
};

export const configureFurgonetka = async (ctx: Ctx, input: unknown, deps: FurgonetkaSettingsDeps) => {
  const allowed = authorizeTenant(ctx, 'tenant:secret:write', { shopManagementKeyGrant: { operation: 'furgonetka:configure' } });
  const tenant = ctx.machineActor === undefined ? requireDirectGrant(ctx, allowed, 'A directly granted workspace role is required to configure Furgonetka.') : allowed;
  if (!tenant.ok) return tenant;
  const parsed = configureFurgonetkaSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid Furgonetka configuration'));
  const { slot, app, defaults, map } = parsed.data;
  const origins = await slotOrigins(tenant.value, deps);
  if (map !== undefined && map.origin !== origins.checkout) return err(validation('The map origin must match the verified checkout origin.'));
  if (app === undefined && defaults === undefined && map === undefined) {
    return ok((await slotView(tenant.value, slot, origins, deps)).view);
  }
  if (app === undefined && defaults === undefined && map !== undefined && deps.store.changeMap !== undefined) {
    const savedMap = await deps.store.changeMap(tenant.value, slot, (connection, effective) => {
      if (effective.source === 'organization') {
        if (effective.organizationStatus !== 'active') return err(suspendedIntegration());
        if (effective.companyId === null) return err(integrationNotConfigured('Connect the organization Furgonetka account before saving a checkout map key.'));
      }
      if (connection.map?.claimUntil != null && connection.map.claimUntil > now(deps)) return err(conflict('Map creation is still in progress.'));
      const matchingUuid = connection.map?.origin === map.origin
        && mapMatchesCompany(connection.map, effective.source, effective.companyId)
        ? connection.map.uuid
        : null;
      connection.map = {
        origin: map.origin,
        uuid: matchingUuid,
        envelope: deps.secretCrypto.encrypt(map.apiKey),
        claimUntil: null,
        companyId: effective.companyId,
      };
      return ok({ value: null });
    });
    return savedMap.ok ? ok((await slotView(tenant.value, slot, origins, deps)).view) : savedMap;
  }
  const saved = await deps.store.change(tenant.value, slot, (connection, credentials) => {
    const previous = appPair(credentials, slot, deps)?.app;
    const changed = app !== undefined && (previous?.clientId !== app.clientId || previous.clientSecret !== app.clientSecret);
    if (defaults !== undefined) connection.defaults = defaults;
    if (map !== undefined) {
      if (connection.map?.claimUntil != null && connection.map.claimUntil > now(deps)) return err(conflict('Map creation is still in progress.'));
      connection.map = {
        origin: map.origin,
        uuid: connection.map?.origin === map.origin && mapMatchesCompany(connection.map, 'workspace', connection.companyId) ? connection.map.uuid : null,
        envelope: deps.secretCrypto.encrypt(map.apiKey),
        claimUntil: null,
        companyId: connection.companyId,
      };
    }
    if (!changed) return ok({ value: null });
    invalidate(connection, deps);
    const keys = FURGONETKA_APP_KEYS[slot];
    const secret = (key: typeof keys.clientId | typeof keys.clientSecret, plaintext: string) => {
      const row = buildTenantSecret(tenant.value, key, plaintext, deps);
      return plaintext.length > 4 ? row : { ...row, maskedPreview: '••••' };
    };
    return ok({ value: null, state: null, credentials: [secret(keys.clientId, app.clientId), secret(keys.clientSecret, app.clientSecret)] });
  });
  return saved.ok ? ok((await slotView(tenant.value, slot, origins, deps)).view) : saved;
};

export const startFurgonetkaOAuth = async (ctx: Ctx, browser: FurgonetkaBrowser, slot: FurgonetkaSlot, replaceCompany: boolean, deps: FurgonetkaSettingsDeps) => {
  const target = await verifyFurgonetkaOwner(ctx, browser, deps, authorizeTenant(ctx, 'tenant:secret:write'));
  if (!target.ok) return target;
  const { tenantId, redirectUri } = target.value;
  const state = deps.randomState();
  const hash = deps.hashState(state);
  return deps.store.change(tenantId, slot, (connection, credentials) => {
    const pair = appPair(credentials, slot, deps);
    if (pair === null) return err(integrationNotConfigured('Configure the Furgonetka OAuth app first.'));
    connection.attempt = hash;
    return ok({ value: { url: deps.provider.authorize(slot, pair.app.clientId, redirectUri, state) }, state: {
      hash, sessionId: browser.sessionId, actorId: ctx.identity.userId, redirectUri, generation: connection.generation,
      replaceCompany, expiresAt: now(deps) + 600_000,
    } });
  });
};

export const finishFurgonetkaOAuth = async (ctx: Ctx, browser: FurgonetkaBrowser, input: { state: string; code?: string | undefined }, deps: FurgonetkaSettingsDeps) => {
  const target = await verifyFurgonetkaOwner(ctx, browser, deps, authorizeTenant(ctx, 'tenant:secret:write'));
  if (!target.ok) return target;
  const { tenantId, redirectUri } = target.value;
  if (deps.store.source !== undefined) {
    const source = await deps.store.source(tenantId);
    if (source.source === 'organization') {
      return err(inheritedConflict('This workspace takes its Furgonetka connection from the organization; switch shipping_furgonetka back to the workspace before changing it.'));
    }
  }
  const hash = deps.hashState(input.state);
  const slot = await deps.store.findStateSlot(tenantId, hash);
  if (slot === null) return err(validation('Invalid Furgonetka authorization attempt.'));
  const consumed = await deps.store.change(tenantId, slot, (connection, credentials, state) => {
    if (state?.hash !== hash || connection.attempt !== hash || state.sessionId !== browser.sessionId
      || state.actorId !== ctx.identity.userId || state.redirectUri !== redirectUri || state.generation !== connection.generation
      || state.expiresAt <= now(deps)) return err(validation('Invalid Furgonetka authorization attempt.'));
    return ok({ value: { state, pair: appPair(credentials, slot, deps) }, state: null });
  });
  if (!consumed.ok) return consumed;
  if (input.code === undefined) return ok({ status: 'denied' });
  if (consumed.value.pair === null) return err(reconnect());
  const issuedAt = now(deps);
  const grant = await deps.provider.exchange(slot, consumed.value.pair.app, input.code, redirectUri);
  if (!grant.ok) return err(providerError(grant.error));
  const company = await deps.provider.company(slot, grant.value.accessToken);
  if (!company.ok) return err(providerError(company.error));
  if (await deps.studioOrigin(tenantId) !== target.value.origin) return err(conflict());
  return deps.store.change(tenantId, slot, (connection) => {
    if (connection.generation !== consumed.value.state.generation || connection.attempt !== hash) return err(conflict());
    if (connection.companyId !== null && connection.companyId !== company.value) {
      if (!consumed.value.state.replaceCompany) return err(conflict('Confirm company replacement in Studio before connecting a different company.'));
      if (connection.map?.claimUntil != null && connection.map.claimUntil > now(deps)) return err(conflict('Map creation is still in progress.'));
      connection.map = null;
    }
    invalidate(connection, deps);
    connection.companyId = company.value;
    saveGrant(connection, grant.value, issuedAt, deps);
    connection.redirectUri = redirectUri;
    return ok({ value: { status: 'connected' } });
  });
};

export const disconnectFurgonetka = async (ctx: Ctx, browser: FurgonetkaBrowser, slot: FurgonetkaSlot, deps: FurgonetkaSettingsDeps) => {
  const target = await verifyFurgonetkaOwner(ctx, browser, deps, authorizeTenant(ctx, 'tenant:secret:write'));
  if (!target.ok) return target;
  return deps.store.change(target.value.tenantId, slot, (connection) => {
    invalidate(connection, deps);
    return ok({ value: { disconnected: true as const, providerRevocation: 'unconfirmed' as const }, state: null });
  });
};

type Account = { tenantId: string; accessToken: string; companyId: number; generation: string; version: number; source: 'workspace' | 'organization'; organizationId: string | null };
type Rotating = { kind: 'rotate'; account: Account; refreshToken: string; app: FurgonetkaApp };
type Claim = Rotating | { kind: 'wait' | 'reconnect' } | { kind: 'ready'; account: Account };

const rotateWorkspace = async (tenantId: string, slot: FurgonetkaSlot, claim: Rotating, deps: FurgonetkaSettingsDeps): Promise<Result<Account, AppError>> => {
  const issuedAt = now(deps);
  const grant = await deps.provider.refresh(slot, claim.app, claim.refreshToken);
  const envelope = grant.ok ? deps.secretCrypto.encrypt(JSON.stringify(furgonetkaTokensSchema.parse(grant.value))) : null;
  for (let retry = 0; retry < 3; retry += 1) {
    try {
      const saved = await deps.store.change(tenantId, slot, (connection) => {
        if (connection.generation !== claim.account.generation || connection.refreshVersion !== claim.account.version) return err(conflict());
        if (connection.refreshClaimUntil === null) {
          if (envelope !== null && connection.grant?.ciphertext === envelope.ciphertext) return ok({ value: null });
          return err(conflict());
        }
        connection.refreshClaimUntil = null;
        if (grant.ok) {
          connection.grant = envelope;
          connection.expiresAt = issuedAt + grant.value.expiresIn * 1000;
        } else if (grant.error !== 'retryable') {
          connection.grant = null;
          connection.expiresAt = null;
          connection.reconnectRequired = true;
        }
        return ok({ value: null });
      });
      if (!saved.ok) return saved;
      return grant.ok ? ok({ ...claim.account, accessToken: grant.value.accessToken })
        : err(grant.error === 'retryable' ? providerError(grant.error) : reconnect());
    } catch (error) {
      if (retry === 2) throw error;
      await deps.wait(50 * (retry + 1));
    }
  }
  return err(integrationUnavailable());
};

const rotateOrganization = async (
  organizationId: string,
  slot: FurgonetkaSlot,
  claim: Rotating,
  deps: FurgonetkaSettingsDeps,
): Promise<Result<Account, AppError>> => {
  const orgStore = deps.organizationStore;
  if (orgStore === undefined) return err(integrationNotConfigured('Organization Furgonetka is not enabled.'));
  const issuedAt = now(deps);
  const grant = await deps.provider.refresh(slot, claim.app, claim.refreshToken);
  const envelope = grant.ok ? deps.secretCrypto.encrypt(JSON.stringify(furgonetkaTokensSchema.parse(grant.value))) : null;
  for (let retry = 0; retry < 3; retry += 1) {
    try {
      const saved = await orgStore.change(organizationId, slot, (connection, _credentials, _state, meta) => {
        if (meta.status !== 'active') return err(suspendedIntegration());
        if (connection.generation !== claim.account.generation || connection.refreshVersion !== claim.account.version) return err(conflict());
        if (connection.refreshClaimUntil === null) {
          if (envelope !== null && connection.grant?.ciphertext === envelope.ciphertext) return ok({ value: null });
          return err(conflict());
        }
        connection.refreshClaimUntil = null;
        if (grant.ok) {
          connection.grant = envelope;
          connection.expiresAt = issuedAt + grant.value.expiresIn * 1000;
        } else if (grant.error !== 'retryable') {
          connection.grant = null;
          connection.expiresAt = null;
          connection.reconnectRequired = true;
        }
        return ok({ value: null });
      });
      if (!saved.ok) return saved;
      return grant.ok ? ok({ ...claim.account, accessToken: grant.value.accessToken })
        : err(grant.error === 'retryable' ? providerError(grant.error) : reconnect());
    } catch (error) {
      if (retry === 2) throw error;
      await deps.wait(50 * (retry + 1));
    }
  }
  return err(integrationUnavailable());
};

const accountForOrganization = async (
  organizationId: string,
  slot: FurgonetkaSlot,
  deps: FurgonetkaSettingsDeps,
  rejected?: Account,
): Promise<Result<Account, AppError>> => {
  const orgStore = deps.organizationStore;
  if (orgStore === undefined) return err(integrationNotConfigured('Organization Furgonetka is not enabled.'));
  for (let retry = 0; retry < 8; retry += 1) {
    const claim = await orgStore.change<Claim>(organizationId, slot, (connection, credentials, _state, meta) => {
      if (meta.status !== 'active') return err(suspendedIntegration());
      const app = appPair(credentials, slot, deps);
      const pair = tokens(connection.grant, deps);
      if (connection.reconnectRequired) return err(reconnect());
      if (app === null || pair === null || connection.companyId === null || connection.expiresAt === null) {
        return err(integrationNotConfigured('Connect Furgonetka on the organization first.'));
      }
      if (rejected !== undefined && rejected.generation !== connection.generation) return err(conflict());
      const time = now(deps);
      if (connection.refreshClaimUntil !== null) {
        if (connection.refreshClaimUntil > time) return ok({ value: { kind: 'wait' } });
        connection.refreshClaimUntil = null;
        connection.grant = null;
        connection.expiresAt = null;
        connection.reconnectRequired = true;
        return ok({ value: { kind: 'reconnect' } });
      }
      const account: Account = {
        tenantId: `org:${organizationId}`,
        accessToken: pair.accessToken,
        companyId: connection.companyId,
        generation: connection.generation,
        version: connection.refreshVersion,
        source: 'organization',
        organizationId,
      };
      if (connection.expiresAt > time + 60_000 && rejected?.version !== account.version) return ok({ value: { kind: 'ready', account } });
      connection.refreshVersion += 1;
      connection.refreshClaimUntil = time + 30_000;
      return ok({ value: { kind: 'rotate', account: { ...account, version: connection.refreshVersion }, refreshToken: pair.refreshToken, app: app.app } });
    });
    if (!claim.ok) return claim;
    if (claim.value.kind === 'ready') return ok(claim.value.account);
    if (claim.value.kind === 'rotate') return rotateOrganization(organizationId, slot, claim.value, deps);
    if (claim.value.kind === 'reconnect') return err(reconnect());
    if (retry < 7) await deps.wait(250);
  }
  return err(integrationUnavailable('A Furgonetka connection refresh is in progress.'));
};

const accountFor = async (tenantId: string, slot: FurgonetkaSlot, deps: FurgonetkaSettingsDeps, rejected?: Account): Promise<Result<Account, AppError>> => {
  if (deps.store.source !== undefined) {
    const source = await deps.store.source(tenantId);
    if (source.source === 'organization') {
      if (source.organizationStatus !== 'active') return err(suspendedIntegration());
      return accountForOrganization(source.organizationId, slot, deps, rejected);
    }
  }
  for (let retry = 0; retry < 4; retry += 1) {
    const claim = await deps.store.change<Claim>(tenantId, slot, (connection, credentials) => {
      const app = appPair(credentials, slot, deps);
      const pair = tokens(connection.grant, deps);
      if (connection.reconnectRequired) return err(reconnect());
      if (app === null || pair === null || connection.companyId === null || connection.expiresAt === null) return err(integrationNotConfigured('Connect Furgonetka in Studio.'));
      if (rejected !== undefined && rejected.generation !== connection.generation) return err(conflict());
      const time = now(deps);
      if (connection.refreshClaimUntil !== null) {
        if (connection.refreshClaimUntil > time) return ok({ value: { kind: 'wait' } });
        connection.refreshClaimUntil = null;
        connection.grant = null;
        connection.expiresAt = null;
        connection.reconnectRequired = true;
        return ok({ value: { kind: 'reconnect' } });
      }
      const account: Account = {
        tenantId,
        accessToken: pair.accessToken,
        companyId: connection.companyId,
        generation: connection.generation,
        version: connection.refreshVersion,
        source: 'workspace',
        organizationId: null,
      };
      if (connection.expiresAt > time + 60_000 && rejected?.version !== account.version) return ok({ value: { kind: 'ready', account } });
      connection.refreshVersion += 1;
      connection.refreshClaimUntil = time + 30_000;
      return ok({ value: { kind: 'rotate', account: { ...account, version: connection.refreshVersion }, refreshToken: pair.refreshToken, app: app.app } });
    });
    if (!claim.ok) return claim;
    if (claim.value.kind === 'ready') return ok(claim.value.account);
    if (claim.value.kind === 'rotate') return rotateWorkspace(tenantId, slot, claim.value, deps);
    if (claim.value.kind === 'reconnect') return err(reconnect());
    if (retry < 3) await deps.wait(150);
  }
  return err(integrationUnavailable('A Furgonetka connection refresh is in progress.'));
};

const verifyCompany = async (slot: FurgonetkaSlot, account: Account, deps: FurgonetkaSettingsDeps): Promise<FurgonetkaResponse<null>> => {
  const effective = await deps.provider.company(slot, account.accessToken);
  return effective.ok ? effective.value === account.companyId ? ok(null) : err('denied') : effective;
};

const matchesEffectiveAccount = (effective: FurgonetkaEffectiveSlot, account: Account): boolean => {
  if (effective.source !== account.source) return false;
  if (effective.source === 'organization') {
    return effective.organizationStatus === 'active'
      && effective.organizationId === account.organizationId
      && effective.connection?.generation === account.generation;
  }
  return effective.connection?.generation === account.generation;
};

const readServices = async (tenantId: string, slot: FurgonetkaSlot, deps: FurgonetkaSettingsDeps) => {
  const read = async (account: Account) => {
    const verified = await verifyCompany(slot, account, deps);
    return verified.ok ? deps.provider.services(slot, account) : verified;
  };
  let account = await accountFor(tenantId, slot, deps);
  if (!account.ok) return account;
  let services = await read(account.value);
  if (!services.ok && services.error === 'unauthorized') {
    account = await accountFor(tenantId, slot, deps, account.value);
    if (!account.ok) return account;
    services = await read(account.value);
  }
  if (!services.ok) return err(providerError(services.error));
  const current = await readEffectiveFurgonetkaSlot(tenantId, slot, deps);
  return matchesEffectiveAccount(current, account.value) ? ok(services.value) : err(conflict());
};

export const listFurgonetkaServices = async (ctx: Ctx, slot: FurgonetkaSlot, deps: FurgonetkaSettingsDeps) => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:read');
  return tenant.ok ? readServices(tenant.value, slot, deps) : tenant;
};

const POINTS_UNAVAILABLE: FurgonetkaPointLookup = { kind: 'unavailable' };

export const createFurgonetkaCheckoutDirectory = (deps: FurgonetkaSettingsDeps, budget: PublicRateLimitDeps, mapEnabled = false): FurgonetkaCheckoutDirectory => ({
  ...(mapEnabled ? { map: async (tenantId: string, origin: string) => {
    if (!origin.startsWith('https://') || await deps.checkoutOrigin(tenantId) !== origin) return null;
    const effective = await readEffectiveFurgonetkaSlot(tenantId, 'production', deps);
    if (effective.source === 'organization') {
      if (effective.organizationStatus !== 'active' || effective.connection === null || effective.connection.reconnectRequired
        || effective.connection.companyId === null) return null;
      const map = effective.workspaceMap;
      if (map?.origin !== origin || map.companyId !== effective.connection.companyId || map.envelope === null) return null;
      if (appPair(effective.credentials, 'production', deps) === null || tokens(effective.connection.grant, deps) === null) return null;
      const decoded = deps.secretCrypto.decrypt(map.envelope);
      const parsed = decoded.ok ? furgonetkaCheckoutMapSchema.safeParse({ apiKey: decoded.value }) : null;
      return parsed?.success === true ? parsed.data : null;
    }
    const connection = effective.connection;
    const map = connection?.map;
    if (connection === null || connection.reconnectRequired || map?.origin !== origin
      || !mapMatchesCompany(map, 'workspace', connection.companyId) || map.envelope === null
      || appPair(effective.credentials, 'production', deps) === null || tokens(connection.grant, deps) === null) return null;
    const decoded = deps.secretCrypto.decrypt(map.envelope);
    const parsed = decoded.ok ? furgonetkaCheckoutMapSchema.safeParse({ apiKey: decoded.value }) : null;
    return parsed?.success === true ? parsed.data : null;
  } } : {}),
  company: async (tenantId, slot) => {
    const result = await slotView(tenantId, slot, null, deps);
    return result.view.status === 'connected' ? result.view.companyId : null;
  },
  service: async (tenantId, slot, bindings) => {
    const services = await readServices(tenantId, slot, deps);
    if (!services.ok) return services;
    return bindings.every((binding) => services.value.some((service) => service.serviceId === binding.serviceId && service.companyId === binding.companyId && service.carrierCode === binding.carrierCode))
      ? ok(undefined) : err(validation('Choose a service from the connected Furgonetka account'));
  },
  lookup: async (tenantId, slot, companyId, point) => {
    for (const limit of [{ key: tenantId, limit: 30 }, { key: 'platform', limit: 200 }]) {
      const claimed = await claimRateLimitWindow({ scope: 'furgonetka:point', key: limit.key, window: { limit: limit.limit, windowMs: 60_000 } }, budget);
      if (!claimed.ok) return POINTS_UNAVAILABLE;
    }
    const account = await accountFor(tenantId, slot, deps);
    if (!account.ok || account.value.companyId !== companyId) return POINTS_UNAVAILABLE;
    const pointResult = await deps.provider.lookupPoint(slot, account.value, point);
    const current = await readEffectiveFurgonetkaSlot(tenantId, slot, deps);
    return pointResult.ok && matchesEffectiveAccount(current, account.value) ? pointResult.value : POINTS_UNAVAILABLE;
  },
});

export const createFurgonetkaMapClient = async (ctx: Ctx, browser: FurgonetkaBrowser, slot: FurgonetkaSlot, deps: FurgonetkaSettingsDeps): Promise<Result<FurgonetkaSlotView, AppError>> => {
  const target = await verifyFurgonetkaOwner(ctx, browser, deps, authorizeTenant(ctx, 'tenant:secret:write'));
  if (!target.ok) return target;
  const { tenantId } = target.value;
  const origin = await deps.checkoutOrigin(tenantId);
  if (!origin.startsWith('https://')) return err(validation('The verified checkout origin must use HTTPS.'));
  const orgAccess = await verifyInheritedFurgonetkaOrganizationAccess(ctx, tenantId, deps);
  if (!orgAccess.ok) return orgAccess;
  const authorizedSource = orgAccess.value;
  const account = await accountFor(tenantId, slot, deps);
  if (!account.ok) return account;
  if (account.value.source !== authorizedSource.source
    || (authorizedSource.source === 'organization' && account.value.organizationId !== authorizedSource.organizationId)) {
    return err(conflict());
  }
  const { generation, version, companyId, source: accountSource } = account.value;
  const verified = await verifyCompany(slot, account.value, deps);
  if (!verified.ok) return err(providerError(verified.error));
  const clients = await deps.provider.listMapClients(slot, account.value);
  if (!clients.ok) return err(clients.error === 'denied' ? mapRecovery() : providerError(clients.error));
  const host = new URL(origin).host;
  const forOrigin = (client: (typeof clients.value)[number]) => client.status === 'active' && client.urls.some((url) => url === origin || url === host);
  const match = clients.value.filter(forOrigin);
  if (await deps.checkoutOrigin(tenantId) !== origin) return err(conflict());
  const claimUntil = now(deps) + 30_000;
  const runMapChange = <T>(
    fn: (connection: FurgonetkaConnection) => Result<{ value: T }, AppError>,
    requireVersionMatch: boolean,
  ): Promise<Result<T, AppError>> => {
    if (deps.store.changeMap !== undefined) {
      return deps.store.changeMap(tenantId, slot, (connection, effective) => {
        if (effective.source !== authorizedSource.source) return err(conflict());
        if (authorizedSource.source === 'organization') {
          if (effective.source !== 'organization' || effective.organizationStatus !== 'active' || effective.organizationId !== authorizedSource.organizationId) {
            return err(conflict());
          }
        }
        if (effective.generation !== generation || effective.companyId !== companyId) return err(conflict());
        if (requireVersionMatch && (effective.refreshVersion !== version || effective.refreshClaimUntil !== null)) return err(conflict());
        return fn(connection);
      });
    }
    if (authorizedSource.source === 'organization') return Promise.resolve(err(conflict()));
    return deps.store.change(tenantId, slot, (connection) => {
      if (connection.generation !== generation || connection.companyId !== companyId) return err(conflict());
      if (requireVersionMatch && (connection.refreshVersion !== version || connection.refreshClaimUntil !== null)) return err(conflict());
      return fn(connection);
    });
  };
  const claimed = await runMapChange<'configured' | 'recover' | 'create'>((connection) => {
    const map = connection.map;
    const sameCompany = mapMatchesCompany(map, accountSource, companyId);
    if (map?.origin === origin && sameCompany && map.envelope !== null) {
      return ok({ value: deps.secretCrypto.decrypt(map.envelope).ok ? 'configured' : 'recover' });
    }
    if (map?.claimUntil != null && map.claimUntil > now(deps)) return err(conflict('Map creation is still in progress.'));
    if ((map?.envelope === null && sameCompany) || match.length !== 0) {
      if (map === null || map.origin === origin || !sameCompany) {
        connection.map = { origin, uuid: match.length === 1 ? match[0]?.uuid ?? null : null, claimUntil: null, envelope: null, companyId };
      }
      return ok({ value: 'recover' });
    }
    connection.map = { origin, uuid: null, envelope: null, claimUntil, companyId };
    return ok({ value: 'create' });
  }, true);
  if (!claimed.ok) return claimed;
  if (claimed.value === 'recover') return err(mapRecovery());
  if (claimed.value === 'create') {
    const created = await deps.provider.createMapClient(slot, account.value, origin);
    let recoveredUuid: string | null = null;
    if (!created.ok && created.error === 'ambiguous') {
      const observed = await deps.provider.listMapClients(slot, account.value);
      const matches = observed.ok ? observed.value.filter(forOrigin) : [];
      if (matches.length !== 1 || matches[0] === undefined) return err(mapRecovery());
      recoveredUuid = matches[0].uuid;
    }
    const saved = await runMapChange<null>((connection) => {
      if (connection.map?.claimUntil !== claimUntil || connection.map.origin !== origin) return err(conflict());
      connection.map = created.ok
        ? { origin, uuid: created.value.uuid, envelope: deps.secretCrypto.encrypt(created.value.apiKey), claimUntil: null, companyId }
        : { ...connection.map, uuid: recoveredUuid, claimUntil: null, companyId };
      return ok({ value: null });
    }, false);
    if (!saved.ok) return saved;
    if (!created.ok) return err(mapRecovery());
  }
  return ok((await slotView(tenantId, slot, await slotOrigins(tenantId, deps), deps)).view);
};

export const withFurgonetkaReadAccount = async <T>(
  tenantId: string,
  slot: FurgonetkaSlot,
  companyId: number,
  deps: FurgonetkaSettingsDeps,
  operation: (account: Account, defaults: FurgonetkaConnection['defaults']) => Promise<FurgonetkaResponse<Result<T, AppError>>>,
  failure: (reason: FurgonetkaFailure) => AppError,
  retryUnauthorized = true,
): Promise<Result<T, AppError>> => {
  const read = async (account: Account): Promise<FurgonetkaResponse<Result<T, AppError>>> => {
    if (account.companyId !== companyId) return ok(err(conflict('This order belongs to a different Furgonetka account.')));
    const verified = await verifyCompany(slot, account, deps);
    if (!verified.ok) return verified;
    const row = await readEffectiveFurgonetkaSlot(tenantId, slot, deps);
    if (!matchesEffectiveAccount(row, account) || row.connection === null) return ok(err(conflict()));
    const result = await operation(account, row.connection.defaults);
    const current = await readEffectiveFurgonetkaSlot(tenantId, slot, deps);
    return matchesEffectiveAccount(current, account) ? result : ok(err(conflict()));
  };
  let account = await accountFor(tenantId, slot, deps);
  if (!account.ok) return account;
  let result = await read(account.value);
  if (retryUnauthorized && !result.ok && result.error === 'unauthorized') {
    account = await accountFor(tenantId, slot, deps, account.value);
    if (!account.ok) return account;
    result = await read(account.value);
  }
  return result.ok ? result.value : err(failure(result.error));
};

const orgRedirectUri = (organizationId: string, deps: FurgonetkaSettingsDeps): string => {
  const base = deps.appBaseUrl;
  if (base === undefined) throw new Error('appBaseUrl is required for organization Furgonetka');
  return `${new URL(base).origin}${ORGANIZATION_FURGONETKA_CALLBACK_PATH(organizationId)}`;
};

const readOrganizationSlotView = async (
  organizationId: string,
  slot: FurgonetkaSlot,
  deps: FurgonetkaSettingsDeps,
): Promise<OrganizationFurgonetkaSlotView> => {
  const row = await deps.organizationStore?.read(organizationId, slot);
  return organizationSlotViewOf(row?.connection ?? null, row?.credentials ?? [], slot, deps);
};

export const getOrganizationFurgonetkaSettings = async (
  octx: OrganizationCtx,
  organizationId: string,
  deps: FurgonetkaSettingsDeps,
): Promise<Result<OrganizationFurgonetkaSettingsView, AppError>> => {
  const access = authorizeOrganization(octx, organizationId, 'organization:secret:read');
  if (!access.ok) return access;
  if (deps.organizationStore === undefined || deps.appBaseUrl === undefined) {
    return err(integrationNotConfigured('Organization Furgonetka is not enabled.'));
  }
  const [sandbox, production] = await Promise.all([
    readOrganizationSlotView(access.value.organizationId, 'sandbox', deps),
    readOrganizationSlotView(access.value.organizationId, 'production', deps),
  ]);
  return ok({
    redirectUri: orgRedirectUri(access.value.organizationId, deps),
    slots: { sandbox, production },
  });
};

export const configureOrganizationFurgonetka = async (
  octx: OrganizationCtx,
  organizationId: string,
  input: unknown,
  deps: FurgonetkaSettingsDeps,
): Promise<Result<OrganizationFurgonetkaSlotView, AppError>> => {
  const access = authorizeOrganization(octx, organizationId, 'organization:secret:write');
  if (!access.ok) return access;
  const orgStore = deps.organizationStore;
  if (orgStore === undefined || deps.appBaseUrl === undefined) {
    return err(integrationNotConfigured('Organization Furgonetka is not enabled.'));
  }
  const parsed = organizationFurgonetkaConfigureSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid organization Furgonetka configuration'));
  const { slot, app, defaults } = parsed.data;
  const saved = await orgStore.change(access.value.organizationId, slot, (connection, credentials, _state, meta) => {
    if (meta.status === 'suspended') return err(organizationSuspendedError());
    const previous = appPair(credentials, slot, deps)?.app;
    const changed = app !== undefined && (previous?.clientId !== app.clientId || previous.clientSecret !== app.clientSecret);
    if (meta.inherited && defaults === null) {
      return err(inheritedConflict('A workspace takes shipping_furgonetka from this organization; switch it back before clearing defaults.'));
    }
    if (meta.inherited && changed && connection.grant !== null) {
      return err(inheritedConflict('A workspace takes shipping_furgonetka from this organization; switch it back before replacing app credentials on a connected slot.'));
    }
    if (defaults !== undefined) connection.defaults = defaults;
    const audit = orgAuditOf(octx, 'furgonetka.configured', { slot, appUpdated: changed, defaultsUpdated: defaults !== undefined }, deps);
    if (!changed) return ok({ value: null, audit });
    invalidate(connection, deps);
    const keys = FURGONETKA_APP_KEYS[slot];
    return ok({
      value: null,
      state: null,
      credentials: [
        buildOrgSecret(keys.clientId, app.clientId, deps),
        buildOrgSecret(keys.clientSecret, app.clientSecret, deps),
      ],
      audit,
    });
  });
  return saved.ok ? ok(await readOrganizationSlotView(access.value.organizationId, slot, deps)) : saved;
};

export const listOrganizationFurgonetkaServices = async (
  octx: OrganizationCtx,
  organizationId: string,
  slot: FurgonetkaSlot,
  deps: FurgonetkaSettingsDeps,
) => {
  const access = authorizeOrganization(octx, organizationId, 'organization:secret:read');
  if (!access.ok) return access;
  const orgStore = deps.organizationStore;
  if (orgStore === undefined) return err(integrationNotConfigured('Organization Furgonetka is not enabled.'));
  const read = async (account: Account) => {
    const verified = await verifyCompany(slot, account, deps);
    return verified.ok ? deps.provider.services(slot, account) : verified;
  };
  let account = await accountForOrganization(access.value.organizationId, slot, deps);
  if (!account.ok) return account;
  let services = await read(account.value);
  if (!services.ok && services.error === 'unauthorized') {
    account = await accountForOrganization(access.value.organizationId, slot, deps, account.value);
    if (!account.ok) return account;
    services = await read(account.value);
  }
  if (!services.ok) return err(providerError(services.error));
  const current = await orgStore.read(access.value.organizationId, slot);
  return current?.status === 'active' && current.connection?.generation === account.value.generation
    ? ok(services.value)
    : err(conflict());
};

export const startOrganizationFurgonetkaOAuth = async (
  octx: OrganizationCtx,
  browser: FurgonetkaBrowser,
  organizationId: string,
  slot: FurgonetkaSlot,
  replaceCompany: boolean,
  deps: FurgonetkaSettingsDeps,
) => {
  const orgStore = deps.organizationStore;
  if (orgStore === undefined || deps.appBaseUrl === undefined) {
    return err(integrationNotConfigured('Organization Furgonetka is not enabled.'));
  }
  const target = verifyOrganizationFurgonetkaOwner(
    octx,
    browser,
    organizationId,
    deps.appBaseUrl,
    authorizeOrganization(octx, organizationId, 'organization:secret:write'),
  );
  if (!target.ok) return target;
  const state = deps.randomState();
  const hash = deps.hashState(state);
  return orgStore.change(target.value.organizationId, slot, (connection, credentials, _state, meta) => {
    if (meta.status === 'suspended') return err(organizationSuspendedError());
    if (replaceCompany && meta.inherited) {
      return err(inheritedConflict('A workspace takes shipping_furgonetka from this organization; switch it back before replacing the linked company.'));
    }
    const pair = appPair(credentials, slot, deps);
    if (pair === null) return err(integrationNotConfigured('Configure the organization Furgonetka OAuth app first.'));
    connection.attempt = hash;
    return ok({
      value: { url: deps.provider.authorize(slot, pair.app.clientId, target.value.redirectUri, state) },
      state: {
        hash,
        sessionId: browser.sessionId,
        actorId: octx.identity.userId,
        redirectUri: target.value.redirectUri,
        generation: connection.generation,
        replaceCompany,
        expiresAt: now(deps) + 600_000,
      },
    });
  });
};

export const finishOrganizationFurgonetkaOAuth = async (
  octx: OrganizationCtx,
  browser: FurgonetkaBrowser,
  organizationId: string,
  input: { state: string; code?: string | undefined },
  deps: FurgonetkaSettingsDeps,
) => {
  const orgStore = deps.organizationStore;
  if (orgStore === undefined || deps.appBaseUrl === undefined) {
    return err(integrationNotConfigured('Organization Furgonetka is not enabled.'));
  }
  const target = verifyOrganizationFurgonetkaOwner(
    octx,
    browser,
    organizationId,
    deps.appBaseUrl,
    authorizeOrganization(octx, organizationId, 'organization:secret:write'),
  );
  if (!target.ok) return target;
  const { organizationId: orgId, redirectUri } = target.value;
  const hash = deps.hashState(input.state);
  const slot = await orgStore.findStateSlot(orgId, hash);
  if (slot === null) return err(validation('Invalid Furgonetka authorization attempt.'));
  const consumed = await orgStore.change(orgId, slot, (connection, credentials, state, meta) => {
    if (meta.status === 'suspended') return err(organizationSuspendedError());
    if (state?.hash !== hash || connection.attempt !== hash || state.sessionId !== browser.sessionId
      || state.actorId !== octx.identity.userId || state.redirectUri !== redirectUri || state.generation !== connection.generation
      || state.expiresAt <= now(deps)) return err(validation('Invalid Furgonetka authorization attempt.'));
    return ok({ value: { state, pair: appPair(credentials, slot, deps) }, state: null });
  });
  if (!consumed.ok) return consumed;
  if (input.code === undefined) return ok({ status: 'denied' });
  if (consumed.value.pair === null) return err(reconnect());
  const issuedAt = now(deps);
  const grant = await deps.provider.exchange(slot, consumed.value.pair.app, input.code, redirectUri);
  if (!grant.ok) return err(providerError(grant.error));
  const company = await deps.provider.company(slot, grant.value.accessToken);
  if (!company.ok) return err(providerError(company.error));
  return orgStore.change(orgId, slot, (connection, _credentials, _state, meta) => {
    if (meta.status === 'suspended') return err(organizationSuspendedError());
    if (connection.generation !== consumed.value.state.generation || connection.attempt !== hash) return err(conflict());
    if (connection.companyId !== null && connection.companyId !== company.value) {
      if (meta.inherited) {
        return err(inheritedConflict('A workspace takes shipping_furgonetka from this organization; switch it back before replacing the linked company.'));
      }
      if (!consumed.value.state.replaceCompany) return err(conflict('Confirm company replacement before connecting a different company.'));
    }
    invalidate(connection, deps);
    connection.companyId = company.value;
    saveGrant(connection, grant.value, issuedAt, deps);
    return ok({
      value: { status: 'connected' },
      audit: orgAuditOf(octx, 'furgonetka.connected', { slot, companyId: company.value }, deps),
    });
  });
};

export const disconnectOrganizationFurgonetka = async (
  octx: OrganizationCtx,
  browser: FurgonetkaBrowser,
  organizationId: string,
  slot: FurgonetkaSlot,
  deps: FurgonetkaSettingsDeps,
) => {
  const orgStore = deps.organizationStore;
  if (orgStore === undefined || deps.appBaseUrl === undefined) {
    return err(integrationNotConfigured('Organization Furgonetka is not enabled.'));
  }
  const target = verifyOrganizationFurgonetkaOwner(
    octx,
    browser,
    organizationId,
    deps.appBaseUrl,
    authorizeOrganization(octx, organizationId, 'organization:secret:write'),
  );
  if (!target.ok) return target;
  return orgStore.change(target.value.organizationId, slot, (connection, _credentials, _state, meta) => {
    if (meta.status === 'suspended') return err(organizationSuspendedError());
    if (meta.inherited) {
      return err(inheritedConflict('A workspace takes shipping_furgonetka from this organization; switch it back before disconnecting.'));
    }
    invalidate(connection, deps);
    return ok({
      value: { disconnected: true as const, providerRevocation: 'unconfirmed' as const },
      state: null,
      audit: orgAuditOf(octx, 'furgonetka.disconnected', { slot }, deps),
    });
  });
};
