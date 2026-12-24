import { furgonetkaWebhookCapabilitySchema, furgonetkaWebhookPayloadSchema } from '#core/domain/furgonetka-fulfilment.js';
import type { FurgonetkaSlot } from '#core/domain/furgonetka.js';
import { appError, err, integrationNotConfigured, ok, type AppError, type Result } from '#core/domain/index.js';
import { authorizeOrganization, authorizeTenant } from '../authorize.js';
import type { Ctx, OrganizationCtx } from '../context.js';
import { verifyFurgonetkaOwner, verifyOrganizationFurgonetkaOwner, type FurgonetkaBrowser } from '../furgonetka-browser.js';
import type { FurgonetkaTrackingBinding, FurgonetkaTrackingRepository } from '../furgonetka-tracking-ports.js';
import { refreshQueuedFurgonetkaShipment, type FurgonetkaPurchaseDeps } from './furgonetka-purchase.js';
import { claimRateLimitWindow, type PublicRateLimitDeps } from './public-rate-limit.js';

export type FurgonetkaWebhookDeps = {
  repository: FurgonetkaTrackingRepository;
  purchase: FurgonetkaPurchaseDeps;
  limiter: PublicRateLimitDeps;
  webhookOrigin(tenantId: string): Promise<string>;
};

const inheritedWebhookError = () => appError(
  'conflict',
  'This workspace takes its Furgonetka connection from the organization; manage tracking notifications on the organization instead.',
  { reason: 'config_inherited' },
);

const webhookToken = (tenantId: string, binding: FurgonetkaTrackingBinding, nonce: string, deps: FurgonetkaWebhookDeps) =>
  deps.purchase.signer.fingerprint(JSON.stringify(['tracking-webhook-v1', tenantId, binding.slot, binding.companyId, binding.generation, nonce]));

const orgWebhookToken = (organizationId: string, binding: FurgonetkaTrackingBinding, nonce: string, deps: FurgonetkaWebhookDeps) =>
  deps.purchase.signer.fingerprint(JSON.stringify(['org-tracking-webhook-v1', organizationId, binding.slot, binding.companyId, binding.generation, nonce]));

const webhookUrl = async (tenantId: string, slot: FurgonetkaSlot, urlPrefix: string, rotate: boolean,
  deps: FurgonetkaWebhookDeps): Promise<Result<{ url: string | null }, AppError>> => {
  const { settings } = deps.purchase;
  const row = await deps.repository.readWebhook(tenantId, slot);
  if (row === 'inherited') return err(inheritedWebhookError());
  if (row === null) return err(integrationNotConfigured('Connect Furgonetka before setting up tracking notifications.'));
  if (!rotate && row.nonce === null) return ok({ url: null });
  const nonce = rotate ? settings.randomState() : row.nonce;
  if (nonce === null) return ok({ url: null });
  const token = webhookToken(tenantId, row, nonce, deps);
  const hash = settings.hashState(token);
  if (rotate) {
    const rotated = await deps.repository.rotateWebhook(tenantId, row, nonce, hash);
    if (rotated === 'inherited') return err(inheritedWebhookError());
    if (rotated !== 'rotated') return err(appError('conflict', 'The Furgonetka connection changed. Try again.'));
  } else if (hash !== row.hash) {
    return ok({ url: null });
  }
  return ok({ url: `${await deps.webhookOrigin(tenantId)}${urlPrefix}${token}` });
};

const organizationWebhookUrl = async (
  octx: OrganizationCtx,
  organizationId: string,
  origin: string,
  slot: FurgonetkaSlot,
  urlPrefix: string,
  rotate: boolean,
  deps: FurgonetkaWebhookDeps,
): Promise<Result<{ url: string | null }, AppError>> => {
  const { settings } = deps.purchase;
  if (deps.repository.readOrganizationWebhook === undefined || deps.repository.rotateOrganizationWebhook === undefined) {
    return err(integrationNotConfigured('Organization Furgonetka tracking notifications are not enabled.'));
  }
  const row = await deps.repository.readOrganizationWebhook(organizationId, slot);
  if (row === null) return err(integrationNotConfigured('Connect the organization Furgonetka account before setting up tracking notifications.'));
  if (!rotate && row.nonce === null) return ok({ url: null });
  const nonce = rotate ? settings.randomState() : row.nonce;
  if (nonce === null) return ok({ url: null });
  const token = orgWebhookToken(organizationId, row, nonce, deps);
  const hash = settings.hashState(token);
  if (rotate) {
    const rotated = await deps.repository.rotateOrganizationWebhook(organizationId, row, nonce, hash, {
      id: settings.ids.nextId(),
      kind: 'furgonetka.webhook_rotated',
      actorUserId: octx.identity.userId,
      actorEmail: octx.identity.email,
      actorKeyId: null,
      subjectTenantId: null,
      subjectUserId: null,
      data: { slot },
      at: settings.clock.nowIso(),
    });
    if (!rotated) return err(appError('conflict', 'The Furgonetka connection changed. Try again.'));
  } else if (hash !== row.hash) {
    return ok({ url: null });
  }
  return ok({ url: `${origin}${urlPrefix}${token}` });
};

export const readFurgonetkaWebhook = async (ctx: Ctx, browser: FurgonetkaBrowser, slot: FurgonetkaSlot, urlPrefix: string, deps: FurgonetkaWebhookDeps) => {
  const owner = await verifyFurgonetkaOwner(ctx, browser, deps.purchase.settings, authorizeTenant(ctx, 'tenant:secret:write'));
  return owner.ok ? webhookUrl(owner.value.tenantId, slot, urlPrefix, false, deps) : owner;
};

export const rotateFurgonetkaWebhook = async (ctx: Ctx, browser: FurgonetkaBrowser, slot: FurgonetkaSlot, urlPrefix: string, deps: FurgonetkaWebhookDeps) => {
  const owner = await verifyFurgonetkaOwner(ctx, browser, deps.purchase.settings, authorizeTenant(ctx, 'tenant:secret:write'));
  return owner.ok ? webhookUrl(owner.value.tenantId, slot, urlPrefix, true, deps) : owner;
};

export const readOrganizationFurgonetkaWebhook = async (
  octx: OrganizationCtx,
  browser: FurgonetkaBrowser,
  organizationId: string,
  slot: FurgonetkaSlot,
  urlPrefix: string,
  deps: FurgonetkaWebhookDeps,
) => {
  const appBaseUrl = deps.purchase.settings.appBaseUrl;
  if (appBaseUrl === undefined) return err(integrationNotConfigured('Organization Furgonetka tracking notifications are not enabled.'));
  const owner = verifyOrganizationFurgonetkaOwner(
    octx,
    browser,
    organizationId,
    appBaseUrl,
    authorizeOrganization(octx, organizationId, 'organization:secret:write'),
  );
  return owner.ok ? organizationWebhookUrl(octx, owner.value.organizationId, owner.value.origin, slot, urlPrefix, false, deps) : owner;
};

export const rotateOrganizationFurgonetkaWebhook = async (
  octx: OrganizationCtx,
  browser: FurgonetkaBrowser,
  organizationId: string,
  slot: FurgonetkaSlot,
  urlPrefix: string,
  deps: FurgonetkaWebhookDeps,
) => {
  const appBaseUrl = deps.purchase.settings.appBaseUrl;
  if (appBaseUrl === undefined) return err(integrationNotConfigured('Organization Furgonetka tracking notifications are not enabled.'));
  const owner = verifyOrganizationFurgonetkaOwner(
    octx,
    browser,
    organizationId,
    appBaseUrl,
    authorizeOrganization(octx, organizationId, 'organization:secret:write'),
  );
  return owner.ok ? organizationWebhookUrl(octx, owner.value.organizationId, owner.value.origin, slot, urlPrefix, true, deps) : owner;
};

export const receiveFurgonetkaWebhook = async (capability: string, clientKey: string, body: () => Promise<unknown>, deps: FurgonetkaWebhookDeps) => {
  const windowMs = 60_000;
  const ingressLimit = await claimRateLimitWindow({ scope: 'furgonetka-webhook:ip', key: clientKey, window: { windowMs, limit: 240 } }, deps.limiter);
  if (!ingressLimit.ok) return ingressLimit;
  const token = furgonetkaWebhookCapabilitySchema.safeParse(capability);
  if (!token.success) return ok(false);
  const hash = deps.purchase.settings.hashState(token.data);
  const target = await deps.repository.findWebhook(hash);
  if (target === null) return ok(false);
  const limit = target.scope === 'organization'
    ? await claimRateLimitWindow({ scope: 'furgonetka-webhook:organization', key: target.organizationId, window: { windowMs, limit: 60 } }, deps.limiter)
    : await claimRateLimitWindow({ scope: 'furgonetka-webhook:workspace', key: target.tenantId, window: { windowMs, limit: 60 } }, deps.limiter);
  if (!limit.ok) return limit;
  const payload = furgonetkaWebhookPayloadSchema.safeParse(await body());
  if (!payload.success) return ok(true);
  const { package_id: snake, packageId: camel } = payload.data;
  const packageId = snake !== undefined && camel !== undefined && snake !== camel ? null : snake ?? camel ?? null;
  const now = deps.limiter.clock.nowIso();
  const { tracking_state: trackingState, state, status, event, event_id: id, event_ts: timestamp } = payload.data;
  const rawStatus = trackingState ?? status ?? state ?? event ?? 'notification';
  const providerEventId = deps.purchase.signer.fingerprint(JSON.stringify([
    'furgonetka-notification', target.binding.companyId, packageId, id ?? [event, rawStatus, timestamp],
  ]));
  await deps.repository.enqueue(target, hash, packageId, now, { providerEventId, rawStatus, occurredAt: timestamp ?? now, event: event ?? null });
  return ok(true);
};

export const dispatchFurgonetkaTracking = async (deps: FurgonetkaWebhookDeps): Promise<number> => {
  const jobs = await deps.repository.listDue(deps.limiter.clock.nowIso());
  const results = await Promise.allSettled(jobs.map((job) => refreshQueuedFurgonetkaShipment(job, deps.purchase, deps.repository)));
  return results.filter((result) => result.status === 'rejected').length;
};
