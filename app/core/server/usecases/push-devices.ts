import {
  appError,
  err,
  forbidden,
  impersonationReadOnly,
  ok,
  orderPaidPushPayload,
  PUSH_DEVICES_PER_USER_TENANT_MAX,
  registerPushDeviceInputSchema,
  removePushDeviceInputSchema,
  resolveEmailLanguage,
  validation,
  type AppError,
  type Order,
  type Result,
} from '#core/domain/index.js';

import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { PushDeviceRepository, PushSenderPort } from '../push-device-ports.js';
import type { Clock, MemberRepository, TenantAccessReader, TenantRepository } from '../ports.js';

export interface PushDeviceDeps {
  pushDevices: PushDeviceRepository;
  pushSender: Pick<PushSenderPort, 'acceptsBundleId'>;
  clock: Clock;
}

const signedInPerson = (ctx: Ctx): AppError | null => {
  if (ctx.machineActor !== undefined) return forbidden('Push devices belong to a signed-in person');
  if (ctx.impersonation !== undefined) return impersonationReadOnly();
  return null;
};

export const registerPushDevice = async (
  ctx: Ctx,
  body: unknown,
  deps: PushDeviceDeps,
): Promise<Result<{ registered: true }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'order:read');
  if (!tenant.ok) return tenant;
  const refused = signedInPerson(ctx);
  if (refused !== null) return err(refused);
  const parsed = registerPushDeviceInputSchema.safeParse(body);
  if (!parsed.success) return err(validation('Invalid push device', parsed.error.flatten()));
  if (parsed.data.tenantId !== undefined && parsed.data.tenantId !== tenant.value) {
    return err(forbidden('The push device workspace does not match this request'));
  }
  if (!deps.pushSender.acceptsBundleId(parsed.data.bundleId)) return err(validation('Unsupported app bundle'));
  const now = deps.clock.nowIso();
  const registration = await deps.pushDevices.register(tenant.value, {
    token: parsed.data.token,
    userId: ctx.identity.userId,
    tenantId: tenant.value,
    platform: parsed.data.platform,
    environment: parsed.data.environment,
    bundleId: parsed.data.bundleId,
    createdAt: now,
    lastSeenAt: now,
  }, PUSH_DEVICES_PER_USER_TENANT_MAX);
  if (registration === 'held_by_another_person') {
    return err(appError('conflict', 'This device is registered to another person; they must remove it first'));
  }
  return ok({ registered: true });
};

export const removePushDevice = async (
  ctx: Ctx,
  body: unknown,
  deps: Pick<PushDeviceDeps, 'pushDevices'>,
): Promise<Result<{ removed: true }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:list-own');
  if (!tenant.ok) return tenant;
  const refused = signedInPerson(ctx);
  if (refused !== null) return err(refused);
  const parsed = removePushDeviceInputSchema.safeParse(body);
  if (!parsed.success) return err(validation('Invalid push device', parsed.error.flatten()));
  await deps.pushDevices.removeForUser(ctx.identity.userId, parsed.data.token);
  return ok({ removed: true });
};

export interface OrderPaidPushDeps {
  pushDevices: PushDeviceRepository;
  pushSender: PushSenderPort;
  members: Pick<MemberRepository, 'findById'>;
  tenants: Pick<TenantRepository, 'findSettings'>;
  tenantAccess: Pick<TenantAccessReader, 'listStaffForTenant'>;
}

export interface OrderPaidPushResult {
  delivered: number;
  failed: number;
  removedStale: number;
}

export const notifyStaffOfPaidOrder = async (
  tenantId: string,
  order: Pick<Order, 'id' | 'memberId' | 'amountCents' | 'currency'>,
  deps: OrderPaidPushDeps,
): Promise<OrderPaidPushResult> => {
  const result: OrderPaidPushResult = { delivered: 0, failed: 0, removedStale: 0 };
  if (!deps.pushSender.configured) return result;
  const devices = await deps.pushDevices.listForTenant(tenantId);
  if (devices.length === 0) return result;
  const staffLanguages = new Map((await deps.tenantAccess.listStaffForTenant(tenantId)).map((staff) => [staff.userId, staff.language]));
  const recipients = devices.filter((device) => staffLanguages.has(device.userId) && deps.pushSender.acceptsBundleId(device.bundleId));
  if (recipients.length === 0) return result;
  const [settings, buyer] = await Promise.all([
    deps.tenants.findSettings(tenantId),
    deps.members.findById(tenantId, order.memberId),
  ]);
  const displayName = buyer?.displayName?.trim() ?? '';
  const buyerLabel = displayName === '' ? buyer?.email ?? order.memberId : displayName;
  for (const device of recipients) {
    const payload = orderPaidPushPayload({
      tenantId,
      orderId: order.id,
      buyer: buyerLabel,
      amountCents: order.amountCents,
      currency: order.currency,
      language: resolveEmailLanguage(staffLanguages.get(device.userId), settings?.defaultLanguage),
    });
    const outcome = await deps.pushSender.send(device, payload);
    if (outcome === 'delivered') result.delivered++;
    else if (outcome === 'failed') result.failed++;
    else {
      await deps.pushDevices.deleteStale(tenantId, device.token);
      result.removedStale++;
    }
  }
  return result;
};
