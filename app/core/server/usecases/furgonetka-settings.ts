import { configureFurgonetkaSchema, FURGONETKA_APP_KEYS, FURGONETKA_CALLBACK_PATH, furgonetkaAppSchema, furgonetkaCheckoutMapSchema, furgonetkaTokensSchema, type FurgonetkaApp, type FurgonetkaSlot, type FurgonetkaSlotView } from '#core/domain/furgonetka.js';
import { appError, err, forbidden, integrationAuth, integrationNotConfigured, integrationUnavailable, ok, validation, type AppError, type Result, type TenantSecret } from '#core/domain/index.js';
import { authorizeTenant, requireDirectGrant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { FurgonetkaCheckoutDirectory, FurgonetkaConnection, FurgonetkaPointLookup, FurgonetkaFailure, FurgonetkaGrant, FurgonetkaProvider, FurgonetkaResponse, FurgonetkaSettingsStore } from '../furgonetka-ports.js';
import type { TenantSecretDeps } from './tenant-secrets.js';
import { buildTenantSecret } from './tenant-secrets.js';
import { claimRateLimitWindow, type PublicRateLimitDeps } from './public-rate-limit.js';

export type FurgonetkaSettingsDeps = Pick<TenantSecretDeps, 'clock' | 'ids' | 'secretCrypto'> & {
  store: FurgonetkaSettingsStore;
  provider: FurgonetkaProvider;
  origin(tenantId: string): Promise<string>;
  randomState(): string;
  hashState(state: string): string;
  wait(ms: number): Promise<void>;
};

type Browser = { host: string; origin?: string | undefined; sessionId: string };
const now = (deps: FurgonetkaSettingsDeps): number => Date.parse(deps.clock.nowIso());
const conflict = (message = 'The Furgonetka connection changed. Try again.'): AppError => appError('conflict', message);
const reconnect = () => integrationAuth('Reconnect Furgonetka in Studio.');
const mapRecovery = () => conflict('Check existing map clients in Furgonetka and paste the key for this origin.');
const providerError = (failure: FurgonetkaFailure): AppError => failure === 'unauthorized' ? reconnect()
  : failure === 'denied' ? integrationAuth('Furgonetka refused this operation.') : integrationUnavailable('Furgonetka did not confirm the operation.');

const secretValue = (value: TenantSecret | undefined, deps: FurgonetkaSettingsDeps) => {
  if (value === undefined) return null;
  const result = deps.secretCrypto.decrypt(value);
  return result.ok ? result.value : null;
};
const appPair = (credentials: TenantSecret[], slot: FurgonetkaSlot, deps: FurgonetkaSettingsDeps) => {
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
const invalidate = (connection: FurgonetkaConnection, deps: FurgonetkaSettingsDeps): void => {
  connection.generation = deps.ids.nextId();
  connection.attempt = null;
  connection.grant = null;
  connection.expiresAt = null;
  connection.refreshClaimUntil = null;
  connection.reconnectRequired = false;
};
const saveGrant = (connection: FurgonetkaConnection, grant: FurgonetkaGrant, issuedAt: number, deps: FurgonetkaSettingsDeps): void => {
  const { accessToken, refreshToken } = grant;
  connection.grant = deps.secretCrypto.encrypt(JSON.stringify({ accessToken, refreshToken }));
  connection.expiresAt = issuedAt + grant.expiresIn * 1000;
  connection.refreshClaimUntil = null;
};

const slotView = async (tenantId: string, slot: FurgonetkaSlot, origin: string, deps: FurgonetkaSettingsDeps): Promise<FurgonetkaSlotView> => {
  const row = await deps.store.read(tenantId, slot);
  const app = appPair(row?.credentials ?? [], slot, deps);
  const connection = row?.connection;
  const hasGrant = tokens(connection?.grant ?? null, deps) !== null;
  const expiredClaim = connection?.refreshClaimUntil != null && connection.refreshClaimUntil <= now(deps);
  const map = connection?.map?.origin === origin ? connection.map : null;
  const readableMap = map?.envelope != null && deps.secretCrypto.decrypt(map.envelope).ok;
  return {
    status: app === null ? 'not_configured' : connection?.reconnectRequired || expiredClaim ? 'reconnect_required' : hasGrant ? 'connected' : 'disconnected',
    clientId: app?.clientId ?? null, clientSecret: app?.clientSecret ?? null,
    companyId: connection?.companyId ?? null, defaults: connection?.defaults ?? null,
    map: map === null ? null : { origin: map.origin, status: readableMap ? 'configured' : 'recovery_required', managed: map.uuid !== null },
  };
};

export const getFurgonetkaSettings = async (ctx: Ctx, deps: FurgonetkaSettingsDeps) => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:read');
  if (!tenant.ok) return tenant;
  const origin = await deps.origin(tenant.value);
  const [sandbox, production] = await Promise.all([
    slotView(tenant.value, 'sandbox', origin, deps), slotView(tenant.value, 'production', origin, deps),
  ]);
  return ok({ redirectUri: `${origin}${FURGONETKA_CALLBACK_PATH}`, slots: { sandbox, production } });
};

export const configureFurgonetka = async (ctx: Ctx, input: unknown, deps: FurgonetkaSettingsDeps) => {
  const allowed = authorizeTenant(ctx, 'tenant:secret:write', { shopManagementKeyGrant: { operation: 'furgonetka:configure' } });
  const tenant = ctx.machineActor === undefined ? requireDirectGrant(ctx, allowed, 'A directly granted workspace role is required to configure Furgonetka.') : allowed;
  if (!tenant.ok) return tenant;
  const parsed = configureFurgonetkaSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid Furgonetka configuration'));
  const { slot, app, defaults, map } = parsed.data;
  const origin = await deps.origin(tenant.value);
  if (map !== undefined && map.origin !== origin) return err(validation('The map origin must match the verified checkout origin.'));
  const saved = await deps.store.change(tenant.value, slot, (connection, credentials) => {
    const previous = appPair(credentials, slot, deps)?.app;
    const changed = app !== undefined && (previous?.clientId !== app.clientId || previous.clientSecret !== app.clientSecret);
    if (defaults !== undefined) connection.defaults = defaults;
    if (map !== undefined) {
      if (connection.map?.claimUntil != null && connection.map.claimUntil > now(deps)) return err(conflict('Map creation is still in progress.'));
      connection.map = { origin: map.origin, uuid: connection.map?.origin === map.origin ? connection.map.uuid : null, envelope: deps.secretCrypto.encrypt(map.apiKey), claimUntil: null };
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
  return saved.ok ? ok(await slotView(tenant.value, slot, origin, deps)) : saved;
};

const owner = async (ctx: Ctx, browser: Browser, deps: FurgonetkaSettingsDeps, allowed: Result<string, AppError>) => {
  const tenant = requireDirectGrant(ctx, allowed, 'A directly granted workspace owner is required.');
  if (!tenant.ok) return tenant;
  if (ctx.identity.staffRole !== 'owner' || !ctx.identity.emailVerified || browser.sessionId === '') return err(forbidden('A verified workspace owner browser session is required.'));
  const origin = await deps.origin(tenant.value);
  if (new URL(origin).host !== browser.host || (browser.origin !== undefined && origin !== browser.origin)) return err(forbidden('Open Studio on the canonical workspace origin.'));
  return ok({ tenantId: tenant.value, origin, redirectUri: `${origin}${FURGONETKA_CALLBACK_PATH}` });
};

export const startFurgonetkaOAuth = async (ctx: Ctx, browser: Browser, slot: FurgonetkaSlot, replaceCompany: boolean, deps: FurgonetkaSettingsDeps) => {
  const target = await owner(ctx, browser, deps, authorizeTenant(ctx, 'tenant:secret:write'));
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

export const finishFurgonetkaOAuth = async (ctx: Ctx, browser: Browser, input: { state: string; code?: string | undefined }, deps: FurgonetkaSettingsDeps) => {
  const target = await owner(ctx, browser, deps, authorizeTenant(ctx, 'tenant:secret:write'));
  if (!target.ok) return target;
  const { tenantId, redirectUri } = target.value;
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
  if (await deps.origin(tenantId) !== target.value.origin) return err(conflict());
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
    return ok({ value: { status: 'connected' } });
  });
};

export const disconnectFurgonetka = async (ctx: Ctx, browser: Browser, slot: FurgonetkaSlot, deps: FurgonetkaSettingsDeps) => {
  const target = await owner(ctx, browser, deps, authorizeTenant(ctx, 'tenant:secret:write'));
  if (!target.ok) return target;
  return deps.store.change(target.value.tenantId, slot, (connection) => {
    invalidate(connection, deps);
    return ok({ value: { disconnected: true as const, providerRevocation: 'unconfirmed' as const }, state: null });
  });
};

type Account = { tenantId: string; accessToken: string; companyId: number; generation: string; version: number };
type Rotating = { kind: 'rotate'; account: Account; refreshToken: string; app: FurgonetkaApp };
type Claim = Rotating | { kind: 'wait' | 'reconnect' } | { kind: 'ready'; account: Account };
const rotate = async (tenantId: string, slot: FurgonetkaSlot, claim: Rotating, deps: FurgonetkaSettingsDeps): Promise<Result<Account, AppError>> => {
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

const accountFor = async (tenantId: string, slot: FurgonetkaSlot, deps: FurgonetkaSettingsDeps, rejected?: Account): Promise<Result<Account, AppError>> => {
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
      const account = { tenantId, accessToken: pair.accessToken, companyId: connection.companyId, generation: connection.generation, version: connection.refreshVersion };
      if (connection.expiresAt > time + 60_000 && rejected?.version !== account.version) return ok({ value: { kind: 'ready', account } });
      connection.refreshVersion += 1;
      connection.refreshClaimUntil = time + 30_000;
      return ok({ value: { kind: 'rotate', account: { ...account, version: connection.refreshVersion }, refreshToken: pair.refreshToken, app: app.app } });
    });
    if (!claim.ok) return claim;
    if (claim.value.kind === 'ready') return ok(claim.value.account);
    if (claim.value.kind === 'rotate') return rotate(tenantId, slot, claim.value, deps);
    if (claim.value.kind === 'reconnect') return err(reconnect());
    if (retry < 3) await deps.wait(150);
  }
  return err(integrationUnavailable('A Furgonetka connection refresh is in progress.'));
};

const verifyCompany = async (slot: FurgonetkaSlot, account: Account, deps: FurgonetkaSettingsDeps): Promise<FurgonetkaResponse<null>> => {
  const effective = await deps.provider.company(slot, account.accessToken);
  return effective.ok ? effective.value === account.companyId ? ok(null) : err('denied') : effective;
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
  const connection = await deps.store.read(tenantId, slot);
  return connection?.connection.generation === account.value.generation ? ok(services.value) : err(conflict());
};

export const listFurgonetkaServices = async (ctx: Ctx, slot: FurgonetkaSlot, deps: FurgonetkaSettingsDeps) => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:read');
  return tenant.ok ? readServices(tenant.value, slot, deps) : tenant;
};

const POINTS_UNAVAILABLE: FurgonetkaPointLookup = { kind: 'unavailable' };

export const createFurgonetkaCheckoutDirectory = (deps: FurgonetkaSettingsDeps, budget: PublicRateLimitDeps, mapEnabled = false): FurgonetkaCheckoutDirectory => ({
  ...(mapEnabled ? { map: async (tenantId: string, origin: string) => {
    if (!origin.startsWith('https://') || await deps.origin(tenantId) !== origin) return null;
    const row = await deps.store.read(tenantId, 'production');
    const connection = row?.connection;
    const map = connection?.map;
    if (row === null || connection?.reconnectRequired !== false || map?.origin !== origin || map.envelope === null
      || appPair(row.credentials, 'production', deps) === null || tokens(connection.grant, deps) === null) return null;
    const decoded = deps.secretCrypto.decrypt(map.envelope);
    const parsed = decoded.ok ? furgonetkaCheckoutMapSchema.safeParse({ apiKey: decoded.value }) : null;
    return parsed?.success === true ? parsed.data : null;
  } } : {}),
  company: async (tenantId, slot) => {
    const view = await slotView(tenantId, slot, '', deps);
    return view.status === 'connected' ? view.companyId : null;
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
    const current = await deps.store.read(tenantId, slot);
    return pointResult.ok && current?.connection.generation === account.value.generation ? pointResult.value : POINTS_UNAVAILABLE;
  },
});

export const createFurgonetkaMapClient = async (ctx: Ctx, browser: Browser, slot: FurgonetkaSlot, deps: FurgonetkaSettingsDeps): Promise<Result<FurgonetkaSlotView, AppError>> => {
  const target = await owner(ctx, browser, deps, authorizeTenant(ctx, 'tenant:secret:write'));
  if (!target.ok) return target;
  const { tenantId, origin } = target.value;
  if (!origin.startsWith('https://')) return err(validation('The verified checkout origin must use HTTPS.'));
  const account = await accountFor(tenantId, slot, deps);
  if (!account.ok) return account;
  const { generation, version } = account.value;
  const verified = await verifyCompany(slot, account.value, deps);
  if (!verified.ok) return err(providerError(verified.error));
  const clients = await deps.provider.listMapClients(slot, account.value);
  if (!clients.ok) return err(clients.error === 'denied' ? mapRecovery() : providerError(clients.error));
  const host = new URL(origin).host;
  const forOrigin = (client: (typeof clients.value)[number]) => client.status === 'active' && client.urls.some((url) => url === origin || url === host);
  const match = clients.value.filter(forOrigin);
  if (await deps.origin(tenantId) !== origin) return err(conflict());
  const claimUntil = now(deps) + 30_000;
  const claimed = await deps.store.change(tenantId, slot, (connection) => {
    if (connection.generation !== generation || connection.refreshVersion !== version || connection.refreshClaimUntil !== null) return err(conflict());
    const map = connection.map;
    if (map?.origin === origin && map.envelope !== null) {
      return ok({ value: deps.secretCrypto.decrypt(map.envelope).ok ? 'configured' : 'recover' });
    }
    if (map?.claimUntil != null && map.claimUntil > now(deps)) return err(conflict('Map creation is still in progress.'));
    if (map?.envelope === null || match.length !== 0) {
      if (map === null || map.origin === origin) connection.map = { origin, uuid: match.length === 1 ? match[0]?.uuid ?? null : null, claimUntil: null, envelope: null };
      return ok({ value: 'recover' });
    }
    connection.map = { origin, uuid: null, envelope: null, claimUntil };
    return ok({ value: 'create' });
  });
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
    const saved = await deps.store.change(tenantId, slot, (connection) => {
      if (connection.generation !== generation || connection.map?.claimUntil !== claimUntil || connection.map.origin !== origin) return err(conflict());
      connection.map = created.ok
        ? { origin, uuid: created.value.uuid, envelope: deps.secretCrypto.encrypt(created.value.apiKey), claimUntil: null }
        : { ...connection.map, uuid: recoveredUuid, claimUntil: null };
      return ok({ value: null });
    });
    if (!saved.ok) return saved;
    if (!created.ok) return err(mapRecovery());
  }
  return ok(await slotView(tenantId, slot, origin, deps));
};

export const withFurgonetkaReadAccount = async <T>(
  tenantId: string,
  slot: FurgonetkaSlot,
  companyId: number,
  deps: FurgonetkaSettingsDeps,
  operation: (account: Account, defaults: FurgonetkaConnection['defaults']) => Promise<FurgonetkaResponse<Result<T, AppError>>>,
  failure: (reason: FurgonetkaFailure) => AppError,
): Promise<Result<T, AppError>> => {
  const read = async (account: Account): Promise<FurgonetkaResponse<Result<T, AppError>>> => {
    if (account.companyId !== companyId) return ok(err(conflict('This order belongs to a different Furgonetka account.')));
    const verified = await verifyCompany(slot, account, deps);
    if (!verified.ok) return verified;
    const row = await deps.store.read(tenantId, slot);
    if (row?.connection.generation !== account.generation) return ok(err(conflict()));
    const result = await operation(account, row.connection.defaults);
    const current = await deps.store.read(tenantId, slot);
    return current?.connection.generation === account.generation ? result : ok(err(conflict()));
  };
  let account = await accountFor(tenantId, slot, deps);
  if (!account.ok) return account;
  let result = await read(account.value);
  if (!result.ok && result.error === 'unauthorized') {
    account = await accountFor(tenantId, slot, deps, account.value);
    if (!account.ok) return account;
    result = await read(account.value);
  }
  return result.ok ? result.value : err(failure(result.error));
};
