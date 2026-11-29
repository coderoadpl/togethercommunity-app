import {
  err,
  ok,
  readableShipxSender,
  SHIPX_SENDER_FIELDS,
  shipxSetSenderInputSchema,
  validation,
  type AppError,
  type Result,
  type ShipxSender,
  type ShipxSenderSaved,
  type ShipxSenderSettingsView,
  type ShipxSetSenderInput,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { TenantSecretRepository } from '../ports.js';
import type { ShipxSettingsRepository } from '../shipx-ports.js';
import type { ShipxSenderStore } from '../shipx-sender-ports.js';
import { shipxConnectionsConfigured } from './shipx.js';

export const SHIPX_SENDER_INVALID_MESSAGE = 'Invalid InPost sender';

export const SHIPX_SENDER_UNCHANGED_MESSAGE = `${SHIPX_SENDER_INVALID_MESSAGE}: it would change nothing the owner can see`;

export interface ShipxSenderReadDeps {
  shipxSender: Pick<ShipxSenderStore, 'read'>;
  tenantSecrets: Pick<TenantSecretRepository, 'findByKey'>;
  shipxSettings: ShipxSettingsRepository;
}

export interface ShipxSenderOperationScope {
  shipxSender: ShipxSenderStore;
}

const sameShipxSender = (left: ShipxSender, right: ShipxSender): boolean =>
  SHIPX_SENDER_FIELDS.every((field) => left[field] === right[field]);

export const getShipxSenderSettings = async (
  ctx: Ctx,
  deps: ShipxSenderReadDeps,
): Promise<Result<ShipxSenderSettingsView, AppError>> => {
  const tenant = authorizeTenant(ctx, 'integration:settings:read');
  if (!tenant.ok) return tenant;
  const [stored, configured] = await Promise.all([deps.shipxSender.read(tenant.value), shipxConnectionsConfigured(tenant.value, deps)]);
  return ok({
    sender: readableShipxSender(stored),
    connections: { sandbox: { configured: configured.sandbox }, production: { configured: configured.production } },
  });
};

export const parseShipxSetSenderInput = (input: unknown): Result<ShipxSetSenderInput, AppError> => {
  const parsed = shipxSetSenderInputSchema.safeParse(input);
  return parsed.success ? ok(parsed.data) : err(validation(SHIPX_SENDER_INVALID_MESSAGE, parsed.error.flatten()));
};

export const applyShipxSender = async (
  ctx: Ctx,
  input: ShipxSetSenderInput,
  scope: ShipxSenderOperationScope,
): Promise<Result<ShipxSenderSaved, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:write', { shopManagementKeyGrant: { operation: 'shipx:configure' } });
  if (!tenant.ok) return tenant;
  const stored = await scope.shipxSender.read(tenant.value);
  if (input.sender === null && stored.state !== 'readable') return err(validation(SHIPX_SENDER_UNCHANGED_MESSAGE));
  if (input.sender !== null && stored.state === 'readable' && sameShipxSender(stored.sender, input.sender)) {
    return err(validation(SHIPX_SENDER_UNCHANGED_MESSAGE));
  }
  await scope.shipxSender.save(tenant.value, input.sender);
  return ok({ sender: input.sender });
};

export const saveShipxSender = async (
  ctx: Ctx,
  input: unknown,
  deps: ShipxSenderOperationScope,
): Promise<Result<ShipxSenderSaved, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:secret:write', { shopManagementKeyGrant: { operation: 'shipx:configure' } });
  if (!tenant.ok) return tenant;
  const parsed = parseShipxSetSenderInput(input);
  if (!parsed.ok) return parsed;
  await deps.shipxSender.save(tenant.value, parsed.value.sender);
  return ok({ sender: parsed.value.sender });
};
