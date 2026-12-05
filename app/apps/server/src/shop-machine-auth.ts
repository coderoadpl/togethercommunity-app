import type { Context, Hono, MiddlewareHandler } from 'hono';
import { z } from 'zod';

import { API_KEY_HEADER, PURCHASE_SMOKE_ROUTES, changeProposalGroupIdSchema, PROPOSAL_GROUP_HEADER, TENANT_HEADER } from '#core/contract/index.js';
import {
  err,
  forbidden,
  notFound,
  ok,
  shopManagementKeyEventResourceId,
  shopManagementScopeRefusedInDirectMode,
  tenantNotFound,
  unauthorized,
  unavailable,
  validation,
  type AppError,
  type RegisteredChangeProposalOperation,
  type Result,
  type ShopManagementKeysSwitch,
  type ShopManagementScope,
  type Tenant,
} from '#core/domain/index.js';
import {
  authenticateShopManagementKey,
  recordShopManagementKeyRequest,
  resolveTenant,
  submitChangeProposal,
  submitGroupedChangeProposal,
  type ChangeProposalGroupSubmitDeps,
  type ChangeProposalSubmitDeps,
  type ResolveTenantDeps,
  type ShopMachineAuthDeps,
  type ShopMachineAuthentication,
  type ShopManagementKeyRequestDeps,
} from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import { isSafeMethod, requestOriginPolicy } from './request-origin-policy.js';
import { respond, retryAfterHeaders } from './respond.js';
import { selfAuthenticatingRouteManifestEntry } from './self-authenticating-route-manifest.js';
import { recordException, type ApiKeyAttribution } from './telemetry.js';

export const SHOP_MACHINE_PATH_PREFIX = '/api/m2m/shop/';
const SHOP_MACHINE_MECHANISM = 'Shop management key';
const HISTORY_RETRY_AFTER_SECONDS = 5;

const ENTITLEMENT_MACHINE_PATH_PREFIX = '/api/m2m/entitlements/';

const isUnderPrefix = (path: string, prefix: string): boolean =>
  path === prefix.slice(0, -1) || path.startsWith(prefix);

const isShopMachinePath = (path: string): boolean =>
  isUnderPrefix(path, SHOP_MACHINE_PATH_PREFIX) || isUnderPrefix(path, ENTITLEMENT_MACHINE_PATH_PREFIX);

export const shopManagementKeysSwitchMiddleware = (state: ShopManagementKeysSwitch): MiddlewareHandler<AppVars> =>
  async (c, next) => {
    if (state === 'disabled' && isShopMachinePath(c.req.path)) {
      c.set('apiKeyAttribution', { match: 'switch_off' });
      return respond(err(notFound('Shop management keys are disabled on this deployment')));
    }
    await next();
  };

type ShopMachineDeps = ShopMachineAuthDeps & ResolveTenantDeps & ShopManagementKeyRequestDeps & ChangeProposalSubmitDeps & ChangeProposalGroupSubmitDeps;

type ShopMachineRequest = ShopMachineAuthentication & { tenant: Tenant };

type ShopMachineRefusal =
  | { kind: 'refuse'; reason: 'secret' | 'side-effect' }
  | { kind: 'refuse'; reason: 'not-in-release'; feature: string };

type ShopMachineProposeMode =
  | {
    kind: 'proposal';
    operation: RegisteredChangeProposalOperation;
    toInput: (c: Context<AppVars>) => Promise<Result<unknown, AppError>>;
    directMode?: 'refuse';
  }
  | ShopMachineRefusal
  | { kind: 'direct'; reason: string };

type ShopMachineMutationMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface ShopMachineRouteFields {
  path: string;
  recordsResourceId?: false;
  resourceIdField?: string;
  resourceIdSchema?: z.ZodType<string>;
  handler: (c: Context<AppVars>, request: ShopMachineRequest) => Response | Promise<Response>;
}

export type ShopMachineRoute = ShopMachineRouteFields & (
  | { method: 'GET'; scope: ShopManagementScope; proposeMode?: ShopMachineRefusal | undefined }
  | { method: ShopMachineMutationMethod; scope: ShopManagementScope; proposeMode: ShopMachineProposeMode }
  | { method: 'GET' | ShopMachineMutationMethod; scope: null; proposeMode: { kind: 'proposal-management' } | { kind: 'purchase-smoke' } }
);

type ShopMachineRouteClass = ShopMachineProposeMode['kind'] | 'proposal-management' | 'purchase-smoke';

export interface ShopMachineRouteShape {
  method: string;
  path: string;
  proposeMode?: { kind: ShopMachineRouteClass; directMode?: 'refuse' } | undefined;
}

interface ShopMachineAttempt {
  result: Result<ShopMachineRequest, AppError>;
  attribution: ApiKeyAttribution;
}

const resolveShopTenant = async (headers: Headers, deps: ShopMachineDeps): Promise<Result<Tenant, AppError>> => {
  const resolved = await resolveTenant(headers.get('host') ?? '', headers.get(TENANT_HEADER), deps);
  if (!resolved.ok) return resolved;
  return resolved.value === null ? err(tenantNotFound()) : ok(resolved.value.tenant);
};

const authenticateShopMachineRequest = async (
  headers: Headers,
  scope: ShopManagementScope | null,
  deps: ShopMachineDeps,
): Promise<ShopMachineAttempt> => {
  if (headers.has('cookie') || headers.has('authorization')) {
    return {
      result: err(unauthorized('Shop management requests must not carry a cookie or an Authorization header')),
      attribution: { match: 'mixed_credentials' },
    };
  }
  const key = headers.get(API_KEY_HEADER);
  const tenant = await resolveShopTenant(headers, deps);
  if (!tenant.ok) return { result: tenant, attribution: { match: key === null ? 'missing' : 'none' } };
  if (key === null) return { result: err(unauthorized('Missing API key')), attribution: { match: 'missing', tenantId: tenant.value.id } };
  const { result, attribution } = await authenticateShopManagementKey(tenant.value, key, scope, deps);
  return {
    result: result.ok ? ok({ ...result.value, tenant: tenant.value }) : result,
    attribution: { ...attribution, tenantId: tenant.value.id },
  };
};

const requestBodySchema = z.record(z.string(), z.unknown());

const RESOURCE_ID_BODY_FIELDS = ['id', 'productId'] as const;

const pathParamNames = (path: string): string[] =>
  path.split('/').filter((segment) => segment.startsWith(':')).map((segment) => segment.slice(1));

const routeResourceId = (route: ShopMachineRoute, candidate: string | undefined): string | null => {
  if (candidate === undefined || (route.resourceIdSchema !== undefined && !route.resourceIdSchema.safeParse(candidate).success)) return null;
  return shopManagementKeyEventResourceId(candidate);
};

const resourceIdOf = async (c: Context<AppVars>, route: ShopMachineRoute, body: Request): Promise<string | null> => {
  if (route.recordsResourceId === false) return null;
  const fromPath = pathParamNames(route.path).map((name) => c.req.param(name)).find((value) => value !== undefined && value.length > 0);
  if (fromPath !== undefined) return routeResourceId(route, fromPath);
  const parsed = requestBodySchema.safeParse(await body.json().catch(() => null));
  if (!parsed.success) return null;
  const fields = route.resourceIdField === undefined ? RESOURCE_ID_BODY_FIELDS : [route.resourceIdField];
  return routeResourceId(
    route,
    fields.map((field) => parsed.data[field]).find((value): value is string => typeof value === 'string' && value.length > 0),
  );
};

const proposeModeRefusal = (refusal: ShopMachineRefusal): AppError => forbidden(refusal.reason === 'not-in-release'
  ? `A propose-mode shop management key cannot call this route (${refusal.reason}): ${refusal.feature} are not available to a propose-mode key yet`
  : `A propose-mode shop management key cannot call this route (${refusal.reason})`);

const proposalManagementRefusal = (): AppError =>
  forbidden('Only a propose-mode shop management key manages change proposals');

const isDirectModeKey = (request: ShopMachineRequest): boolean => request.apiKey.mode === 'direct';

export const directModeRefusal = (): AppError =>
  forbidden('Only a propose-mode shop management key can call this route: its writes are only ever proposed for the owner\'s approval');

export const isProposeModeKey = (request: ShopMachineRequest): boolean => request.apiKey.mode === 'propose';

export const notInRelease = (feature: string): ShopMachineRefusal => ({ kind: 'refuse', reason: 'not-in-release', feature });

export const PROPOSED_IMAGE_UPLOAD = {
  kind: 'direct',
  reason: 'a propose-mode key uploads into its private quarantine; an image is published only by the approval of the proposal that attaches it',
} as const satisfies ShopMachineProposeMode;

export const imageUploadAnswer = (
  started: { key: string; servePath: string; uploadUrl: string; expiresAt: string; contentLength?: number },
  contentType: string,
  quarantined: boolean,
) => ({
  key: started.key,
  servePath: quarantined ? null : started.servePath,
  ...(quarantined ? { quarantined: true as const } : {}),
  upload: {
    url: started.uploadUrl,
    headers: { 'content-type': contentType, ...(started.contentLength === undefined ? {} : { 'content-length': String(started.contentLength) }) },
    expiresAt: started.expiresAt,
  },
});

const proposalGroupOf = (c: Context<AppVars>): Result<string | null, AppError> => {
  const header = c.req.header(PROPOSAL_GROUP_HEADER);
  if (header === undefined) return ok(null);
  const parsed = changeProposalGroupIdSchema.safeParse(header);
  return parsed.success ? ok(parsed.data) : err(validation(`Invalid ${PROPOSAL_GROUP_HEADER} header`, parsed.error.flatten()));
};

const submitProposal = async (
  request: ShopMachineRequest,
  operation: RegisteredChangeProposalOperation,
  input: unknown,
  groupId: string | null,
  deps: ShopMachineDeps,
) => {
  if (groupId === null) {
    const submitted = await submitChangeProposal(request.ctx, { operation, input }, deps);
    return submitted.ok ? ok({ outcome: 'proposed' as const, proposal: submitted.value }) : submitted;
  }
  const submitted = await submitGroupedChangeProposal(request.ctx, { groupId, operation, input }, deps);
  if (!submitted.ok) return submitted;
  const proposal = submitted.value.items.at(-1);
  if (proposal === undefined) throw new Error(`Change proposal group ${groupId} answered a submission without items`);
  return ok({ outcome: 'proposed' as const, proposal, group: submitted.value });
};

const proposeChange = async (
  c: Context<AppVars>,
  request: ShopMachineRequest,
  proposeMode: Extract<ShopMachineProposeMode, { kind: 'proposal' }>,
  deps: ShopMachineDeps,
): Promise<Response> => {
  const groupId = proposalGroupOf(c);
  if (!groupId.ok) return respond(groupId);
  const input = await proposeMode.toInput(c);
  if (!input.ok) return respond(input);
  const submitted = await submitProposal(request, proposeMode.operation, input.value, groupId.value, deps);
  return submitted.ok
    ? respond(submitted, { successStatus: 202 })
    : respond(submitted, { headers: retryAfterHeaders(submitted.error) });
};

const dispatchRead = (
  c: Context<AppVars>,
  route: Extract<ShopMachineRoute, { method: 'GET' }> | Extract<ShopMachineRoute, { scope: null }>,
  request: ShopMachineRequest,
): Response | Promise<Response> => {
  const { proposeMode } = route;
  if (proposeMode === undefined || proposeMode.kind === 'purchase-smoke') return route.handler(c, request);
  if (proposeMode.kind === 'proposal-management') {
    return isDirectModeKey(request) ? respond(err(proposalManagementRefusal())) : route.handler(c, request);
  }
  return isDirectModeKey(request) ? route.handler(c, request) : respond(err(proposeModeRefusal(proposeMode)));
};

const dispatchMutation = (
  c: Context<AppVars>,
  route: Exclude<ShopMachineRoute, { method: 'GET' }>,
  request: ShopMachineRequest,
  deps: ShopMachineDeps,
): Response | Promise<Response> => {
  const { proposeMode } = route;
  if (proposeMode.kind === 'purchase-smoke') return route.handler(c, request);
  if (proposeMode.kind === 'proposal-management') {
    return isDirectModeKey(request) ? respond(err(proposalManagementRefusal())) : route.handler(c, request);
  }
  if (isDirectModeKey(request)) {
    return proposeMode.kind === 'proposal' && proposeMode.directMode === 'refuse'
      ? respond(err(directModeRefusal()))
      : route.handler(c, request);
  }
  switch (proposeMode.kind) {
    case 'direct':
      return route.handler(c, request);
    case 'refuse':
      return respond(err(proposeModeRefusal(proposeMode)));
    case 'proposal':
      return proposeChange(c, request, proposeMode, deps);
  }
};

const unclassifiedMutation = (route: ShopMachineRouteShape): boolean =>
  !isSafeMethod(route.method) && route.proposeMode === undefined;

const refusesDirectMode = (route: ShopMachineRoute): boolean =>
  route.method !== 'GET' && route.proposeMode.kind === 'proposal' && route.proposeMode.directMode === 'refuse';

const assertRouteClass = (route: ShopMachineRoute): void => {
  const label = `${route.method} ${route.path}`;
  if (unclassifiedMutation(route)) throw new Error(`Shop management route ${label} needs a proposeMode`);
  if (route.scope !== null && shopManagementScopeRefusedInDirectMode(route.scope) && !refusesDirectMode(route)) {
    throw new Error(`Shop management route ${label} needs ${route.scope}, which only a propose-mode key holds, so it must be a proposal route that refuses a direct-mode key`);
  }
  if (route.scope === null && route.proposeMode?.kind !== 'proposal-management' && route.proposeMode?.kind !== 'purchase-smoke') {
    throw new Error(`Only a proposal-management or purchase-smoke shop route may omit its scope: ${label}`);
  }
};

export const purchaseSmokeRouteAllowed = (route: ShopMachineRouteShape): boolean =>
  route.proposeMode?.kind === 'purchase-smoke'
  && Object.values(PURCHASE_SMOKE_ROUTES).some((allowed) => allowed.method === route.method && allowed.path === route.path);

export const registerShopMachineRoute = (
  app: Hono<AppVars>,
  deps: ShopMachineDeps,
  route: ShopMachineRoute,
): void => {
  if (!route.path.startsWith(SHOP_MACHINE_PATH_PREFIX)) {
    throw new Error(`Shop management routes must live under ${SHOP_MACHINE_PATH_PREFIX}: ${route.path}`);
  }
  assertRouteClass(route);
  app.on(route.method, route.path, async (c) => {
    const body = c.req.raw.clone();
    const { result, attribution } = await authenticateShopMachineRequest(c.req.raw.headers, route.scope, deps);
    c.set('apiKeyAttribution', attribution);
    if (!result.ok) return respond(result, { headers: retryAfterHeaders(result.error) });
    const smokeKey = result.value.apiKey.purpose === 'purchase-smoke';
    const requestedTenant = c.req.header(TENANT_HEADER);
    if (smokeKey && requestedTenant !== undefined && requestedTenant.toLowerCase() !== result.value.tenant.slug) {
      return respond(err(forbidden('Purchase smoke workspace header does not match')));
    }
    if ((smokeKey && !purchaseSmokeRouteAllowed(route)) || (!smokeKey && route.proposeMode?.kind === 'purchase-smoke')) {
      return respond(err(forbidden('This route is outside the key purpose')));
    }
    c.set('identity', result.value.ctx.identity);
    if (route.method === 'GET') return dispatchRead(c, route, result.value);
    const recorded = await recordShopManagementKeyRequest(result.value.tenant.id, {
      apiKeyId: result.value.apiKey.id,
      actorUserId: result.value.ctx.identity.userId,
      method: route.method,
      route: route.path,
      resourceId: await resourceIdOf(c, route, body),
    }, deps).then(() => true, (error: unknown) => {
      recordException(error);
      return false;
    });
    if (!recorded) {
      return respond(
        err(unavailable('The shop management key history is unavailable; nothing was changed, retry the request')),
        { headers: { 'retry-after': String(HISTORY_RETRY_AFTER_SECONDS) } },
      );
    }
    return dispatchMutation(c, route, result.value, deps);
  });
};

export const assertShopMachineRouteCoverage = (routes: readonly ShopMachineRouteShape[]): void => {
  const uncovered = routes.filter((route) =>
    selfAuthenticatingRouteManifestEntry(route)?.mechanism !== SHOP_MACHINE_MECHANISM
    || (!isSafeMethod(route.method) && requestOriginPolicy(route.method, route.path) !== 'api-key'));
  const unclassified = routes.filter(unclassifiedMutation);
  if (uncovered.length === 0 && unclassified.length === 0) return;
  const listed = (entries: readonly ShopMachineRouteShape[]): string => entries.map((route) => `${route.method} ${route.path}`).join(', ');
  throw new Error([
    ...(uncovered.length === 0 ? [] : [`Shop management routes need a "${SHOP_MACHINE_MECHANISM}" manifest entry and the api-key origin policy: ${listed(uncovered)}`]),
    ...(unclassified.length === 0 ? [] : [`Shop management mutations need a proposeMode class: ${listed(unclassified)}`]),
  ].join('; '));
};

export const registerShopMachineRoutes = (
  app: Hono<AppVars>,
  deps: ShopMachineDeps,
  routes: readonly ShopMachineRoute[],
): void => {
  assertShopMachineRouteCoverage(routes);
  for (const route of routes) registerShopMachineRoute(app, deps, route);
};
