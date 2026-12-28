import {
  createApiKeyInputSchema,
  err,
  IMPORT_API_KEY_MAX_LIFETIME_MS,
  isImportApiKeyScope,
  isReservedTenantApiKeyName,
  notFound,
  ok,
  toTenantApiKeyPublic,
  validation,
  type AppError,
  type CreateApiKeyInput,
  type ImportAuditEvent,
  type Result,
  type TenantApiKey,
  type TenantApiKeyPublic,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import { authorizeTenant, requireDirectGrant } from '../authorize.js';
import type {
  ApiKeyCrypto,
  Clock,
  IdGenerator,
  ImportAuditEventRepository,
  TenantApiKeyRepository,
} from '../ports.js';

export interface ApiKeyDeps {
  tenantApiKeys: TenantApiKeyRepository;
  apiKeyCrypto: ApiKeyCrypto;
  ids: IdGenerator;
  clock: Clock;
}

export interface CreatedApiKey {
  apiKey: TenantApiKeyPublic;
  secret: string;
}

export interface ImportAuditReadDeps {
  tenantApiKeys: Pick<TenantApiKeyRepository, 'listByTenant'>;
  importAuditEvents: Pick<ImportAuditEventRepository, 'listByApiKey'>;
}

export const createTenantApiKey = async (
  ctx: Ctx,
  input: CreateApiKeyInput,
  deps: ApiKeyDeps,
): Promise<Result<CreatedApiKey, AppError>> => {
  const tenant = requireDirectGrant(
    ctx,
    authorizeTenant(ctx, 'api-key:write'),
    'Creating an API key requires a direct owner grant in this workspace',
  );
  if (!tenant.ok) return tenant;

  const parsed = createApiKeyInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid API key', parsed.error.flatten()));

  const createdAt = deps.clock.nowIso();
  const expiresAt = parsed.data.expiresAt ?? null;
  if (expiresAt !== null && Date.parse(expiresAt) <= Date.parse(createdAt)) {
    return err(validation('API key expiry must be in the future'));
  }
  if (
    expiresAt !== null
    && parsed.data.scopes?.some(isImportApiKeyScope) === true
    && Date.parse(expiresAt) - Date.parse(createdAt) > IMPORT_API_KEY_MAX_LIFETIME_MS
  ) {
    return err(validation('Import API key expiry cannot exceed 30 days'));
  }

  if (isReservedTenantApiKeyName(parsed.data.name)) {
    return err(validation('This API key name is reserved for platform messages', { reason: 'api_key_name_reserved' }));
  }
  const keys = await deps.tenantApiKeys.listByTenant(tenant.value);
  if (keys.some((key) => key.name === parsed.data.name && key.revokedAt === null
    && (key.expiresAt === null || Date.parse(key.expiresAt) > Date.parse(createdAt)))) {
    return err(validation('An active API key already uses this name', { reason: 'api_key_name_in_use' }));
  }

  const secret = deps.apiKeyCrypto.generateSecret();
  const apiKey: TenantApiKey = {
    id: deps.ids.nextId(),
    tenantId: tenant.value,
    name: parsed.data.name,
    keyHash: deps.apiKeyCrypto.hash(secret),
    scopes: parsed.data.scopes ?? null,
    createdAt,
    expiresAt,
    revokedAt: null,
  };
  await deps.tenantApiKeys.create(tenant.value, apiKey);
  return ok({ apiKey: toTenantApiKeyPublic(apiKey), secret });
};

export const listTenantApiKeys = async (
  ctx: Ctx,
  deps: ApiKeyDeps,
): Promise<Result<TenantApiKeyPublic[], AppError>> => {
  const tenant = authorizeTenant(ctx, 'api-key:read');
  if (!tenant.ok) return tenant;
  const keys = await deps.tenantApiKeys.listByTenant(tenant.value);
  return ok(keys.map(toTenantApiKeyPublic));
};

export const revokeTenantApiKey = async (
  ctx: Ctx,
  input: { id: string },
  deps: ApiKeyDeps,
): Promise<Result<TenantApiKeyPublic, AppError>> => {
  const tenant = authorizeTenant(ctx, 'api-key:write');
  if (!tenant.ok) return tenant;

  const revoked = await deps.tenantApiKeys.revoke(tenant.value, input.id, deps.clock.nowIso());
  if (!revoked) return err(notFound(`No API key "${input.id}" in this tenant`));
  return ok(toTenantApiKeyPublic(revoked));
};

export const listImportAuditForApiKey = async (
  ctx: Ctx,
  input: { id: string; cursor?: string; limit: number },
  deps: ImportAuditReadDeps,
): Promise<Result<{ events: ImportAuditEvent[]; nextCursor: string | null }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'api-key:write');
  if (!tenant.ok) return tenant;
  const keys = await deps.tenantApiKeys.listByTenant(tenant.value);
  if (!keys.some((key) => key.id === input.id)) {
    return err(notFound(`No API key "${input.id}" in this tenant`));
  }
  return ok(await deps.importAuditEvents.listByApiKey(tenant.value, input.id, {
    ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    limit: input.limit,
  }));
};
