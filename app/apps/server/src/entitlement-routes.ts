import type { Context, Hono } from 'hono';

import {
  API_KEY_HEADER,
  API_PATHS,
  apiKeysApplicationCreateInputSchema,
  apiKeysApplicationListQuerySchema,
  apiKeysShopManagementRevokeInputSchema,
  entitlementContracts,
  TENANT_HEADER,
} from '#core/contract/index.js';
import { applicationKeyPagePositionSchema, err, ok, tenantNotFound, unauthorized, unavailable, validation, type ApplicationKeyPagePosition, type AppError, type Result, type Tenant } from '#core/domain/index.js';
import {
  authenticateApplicationKey,
  checkEntitlements,
  claimApplicationKeyRateLimit,
  createApplicationKey,
  listApplicationKeys,
  recordShopManagementKeyRequest,
  resolveTenant,
  revokeApplicationKey,
  type EntitlementCheckDeps,
  type ApplicationKeyAuthDeps,
  type ApplicationKeyDeps,
  type ResolveTenantDeps,
  type ShopManagementKeyRequestDeps,
} from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import { ctxOf } from './ctx-of.js';
import { readJson } from './read-json.js';
import { respond, retryAfterHeaders } from './respond.js';
import { recordException } from './telemetry.js';

const HISTORY_RETRY_AFTER_SECONDS = 5;
const DEFAULT_APPLICATION_KEY_PAGE_SIZE = 50;

const encodeKeyCursor = (position: ApplicationKeyPagePosition): string => Buffer.from(JSON.stringify(position)).toString('base64url');

const decodeKeyCursor = (token: string): ApplicationKeyPagePosition | null => {
  try {
    const decoded = Buffer.from(token, 'base64url');
    if (decoded.toString('base64url') !== token) return null;
    const position = applicationKeyPagePositionSchema.safeParse(JSON.parse(decoded.toString('utf8')));
    if (!position.success || !Number.isFinite(Date.parse(position.data.createdAt))) return null;
    return position.data;
  } catch {
    return null;
  }
};

type EntitlementRouteDeps = ApplicationKeyAuthDeps & EntitlementCheckDeps & ApplicationKeyDeps & ResolveTenantDeps & ShopManagementKeyRequestDeps;

const resolveRequestTenant = async (headers: Headers, deps: ResolveTenantDeps): Promise<Result<Tenant, AppError>> => {
  const resolved = await resolveTenant(headers.get('host') ?? '', headers.get(TENANT_HEADER), deps);
  if (!resolved.ok) return resolved;
  return resolved.value === null ? err(tenantNotFound()) : ok(resolved.value.tenant);
};

const subjectCount = (body: unknown): number => {
  const parsed = entitlementContracts.checkEntitlements.input.safeParse(body);
  return parsed.success ? parsed.data.subjects.length : 1;
};

const checkRoute = async (c: Context<AppVars>, deps: EntitlementRouteDeps): Promise<Response> => {
  const headers = c.req.raw.headers;
  if (headers.has('cookie') || headers.has('authorization')) {
    c.set('apiKeyAttribution', { match: 'mixed_credentials' });
    return respond(err(unauthorized('Entitlement checks must not carry a cookie or an Authorization header')));
  }
  const key = headers.get(API_KEY_HEADER);
  const tenant = await resolveRequestTenant(headers, deps);
  if (!tenant.ok) {
    c.set('apiKeyAttribution', { match: key === null ? 'missing' : 'none' });
    return respond(tenant);
  }
  if (key === null) {
    c.set('apiKeyAttribution', { match: 'missing', tenantId: tenant.value.id });
    return respond(err(unauthorized('Missing API key')));
  }
  const { result, attribution } = await authenticateApplicationKey(tenant.value, key, deps);
  c.set('apiKeyAttribution', { ...attribution, tenantId: tenant.value.id });
  if (!result.ok) return respond(result);
  c.set('identity', result.value.ctx.identity);
  const body = await readJson(c.req.raw);
  const limited = await claimApplicationKeyRateLimit(result.value.apiKey.id, tenant.value.id, subjectCount(body), deps);
  if (!limited.ok) return respond(limited, { headers: retryAfterHeaders(limited.error) });
  try {
    await recordShopManagementKeyRequest(tenant.value.id, {
      apiKeyId: result.value.apiKey.id,
      actorUserId: result.value.ctx.identity.userId,
      method: 'POST',
      route: API_PATHS.m2mEntitlementCheck,
      resourceId: null,
    }, deps);
  } catch {
    recordException(new Error('Application key request history write failed'));
    try {
      await limited.value();
    } catch {
      recordException(new Error('Application key quota compensation failed'));
    }
    return respond(
      err(unavailable('The key history is unavailable; nothing was checked, retry the request')),
      { headers: { 'retry-after': String(HISTORY_RETRY_AFTER_SECONDS) } },
    );
  }
  return respond(await checkEntitlements(result.value.ctx, body, { productIds: result.value.apiKey.productIds }, deps));
};

export const registerEntitlementCheckRoute = (app: Hono<AppVars>, deps: EntitlementRouteDeps): void => {
  app.post(API_PATHS.m2mEntitlementCheck, (c) => checkRoute(c, deps));
};

export const registerApplicationKeyRoutes = (app: Hono<AppVars>, deps: EntitlementRouteDeps): void => {
  app.get(API_PATHS.apiKeysApplication, async (c) => {
    const values = c.req.queries();
    if (Object.values(values).some((value) => value.length !== 1)) return respond(err(validation('Invalid application key pagination')));
    const page = apiKeysApplicationListQuerySchema.safeParse(c.req.query());
    if (!page.success) return respond(err(validation('Invalid application key pagination')));
    const after = page.data.cursor === undefined ? undefined : decodeKeyCursor(page.data.cursor);
    if (after === null) return respond(err(validation('Invalid application key cursor')));
    const result = await listApplicationKeys(ctxOf(c), {
      limit: page.data.limit ?? DEFAULT_APPLICATION_KEY_PAGE_SIZE,
      ...(after === undefined ? {} : { after }),
    }, deps);
    return respond(result.ok ? ok({ apiKeys: result.value.apiKeys, nextCursor: result.value.next === null ? null : encodeKeyCursor(result.value.next) }) : result);
  });

  app.post(API_PATHS.apiKeysApplication, async (c) => {
    const parsed = apiKeysApplicationCreateInputSchema.safeParse(await readJson(c.req.raw));
    if (!parsed.success) return respond(err(validation('Invalid application key payload', parsed.error.flatten())));
    return respond(await createApplicationKey(ctxOf(c), parsed.data, deps));
  });

  app.delete(API_PATHS.apiKeysApplicationRevoke, async (c) => {
    const parsed = apiKeysShopManagementRevokeInputSchema.safeParse({ id: c.req.param('id') });
    if (!parsed.success) return respond(err(validation('Invalid application key id', parsed.error.flatten())));
    const result = await revokeApplicationKey(ctxOf(c), parsed.data, deps);
    return respond(result.ok ? ok({ apiKey: result.value }) : result);
  });
};
