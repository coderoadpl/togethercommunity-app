import {
  capabilitiesForPrincipal, err, isPlatformOwner, ok, signInClientHostAttestationReasonSchema, signInClientIdSchema,
  validation, type AppError, type Result, type SignInClientPublic,
} from '#core/domain/index.js';

import { authorize } from '../authorize.js';
import type { Ctx } from '../context.js';
import { isRecentSessionAuthentication } from '../session-authentication.js';
import { activationRefusal, checkHostChallenge, type SignInClientActivationDeps } from '../sign-in-client-activation.js';
import type { SignInClientActivationRepository } from '../sign-in-client-activation-ports.js';

export interface PlatformSignInClientDeps extends SignInClientActivationDeps {
  ownerEmails: readonly string[];
  environment: string;
  attestationEnabled: boolean;
  selfApprovalClientIds: ReadonlySet<string>;
}

type ReadAuthentication = () => Promise<string | null>;

const platformOwnerContext = (ctx: Ctx, deps: Pick<PlatformSignInClientDeps, 'ownerEmails'>): Ctx => ({
  ...ctx,
  capabilities: ctx.impersonation === undefined && ctx.machineActor === undefined && ctx.capabilities === undefined
    && isPlatformOwner(ctx.identity.email, deps.ownerEmails) ? capabilitiesForPrincipal('platform-owner') : [],
});

export const canManagePlatformSignInClients = (ctx: Ctx, deps: Pick<PlatformSignInClientDeps, 'ownerEmails' | 'providerEnabled'>): boolean =>
  deps.providerEnabled && authorize(platformOwnerContext(ctx, deps), 'platform:sign-in-client:activate') === null;

const freshAuthentication = async (
  read: ReadAuthentication, deps: PlatformSignInClientDeps,
): Promise<Result<string, AppError>> => {
  const at = await read();
  return at !== null && isRecentSessionAuthentication(at, deps.clock.nowIso())
    ? ok(at) : err(activationRefusal('reauthentication_required'));
};

const clientTenant = async (id: string, deps: PlatformSignInClientDeps): Promise<Result<string, AppError>> => {
  if (!signInClientIdSchema.safeParse(id).success) return err(validation('Invalid sign-in client request'));
  const tenant = await deps.signInClientActivation.findActivationTenant(id);
  return tenant === null ? err(activationRefusal('client_not_found')) : ok(tenant);
};

const stamp = (ctx: Ctx, deps: PlatformSignInClientDeps) => ({
  at: deps.clock.nowIso(), eventId: deps.ids.nextId(), auditId: deps.ids.nextId(),
  actorUserId: ctx.identity.userId, actorEmail: ctx.identity.email, environment: deps.environment,
});

export const listPendingPlatformSignInClients = async (
  ctx: Ctx, readAuthentication: ReadAuthentication, deps: PlatformSignInClientDeps,
): Promise<Result<{ clients: Awaited<ReturnType<SignInClientActivationRepository['listPendingActivation']>> }, AppError>> => {
  if (!deps.providerEnabled) return err(activationRefusal('provider_disabled'));
  const denied = authorize(platformOwnerContext(ctx, deps), 'platform:sign-in-client:activate');
  if (denied !== null) return err(denied);
  const fresh = await freshAuthentication(readAuthentication, deps);
  if (!fresh.ok) return fresh;
  return ok({ clients: await deps.signInClientActivation.listPendingActivation() });
};

export const attestPlatformSignInClientHost = async (
  ctx: Ctx, input: { id: string; reason: string }, readAuthentication: ReadAuthentication, deps: PlatformSignInClientDeps,
): Promise<Result<SignInClientPublic, AppError>> => {
  if (!deps.providerEnabled) return err(activationRefusal('provider_disabled'));
  const denied = authorize(platformOwnerContext(ctx, deps), 'platform:sign-in-client:activate');
  if (denied !== null) return err(denied);
  if (!deps.attestationEnabled) return err(activationRefusal('attestation_disabled'));
  const fresh = await freshAuthentication(readAuthentication, deps);
  if (!fresh.ok) return fresh;
  const reason = signInClientHostAttestationReasonSchema.safeParse(input.reason);
  if (!reason.success) return err(validation('Invalid sign-in client request'));
  const tenant = await clientTenant(input.id, deps);
  if (!tenant.ok) return tenant;
  const result = await deps.signInClientActivation.attestHost(tenant.value, input.id, {
    ...stamp(ctx, deps), allowedHosts: deps.signInClientHosts, attestationEnabled: deps.attestationEnabled, reason: reason.data,
  });
  return result.ok ? result : err(activationRefusal(result.error));
};

export const approvePlatformSignInClient = async (
  ctx: Ctx, input: { id: string }, readAuthentication: ReadAuthentication, deps: PlatformSignInClientDeps,
): Promise<Result<SignInClientPublic, AppError>> => {
  if (!deps.providerEnabled) return err(activationRefusal('provider_disabled'));
  const denied = authorize(platformOwnerContext(ctx, deps), 'platform:sign-in-client:activate');
  if (denied !== null) return err(denied);
  const fresh = await freshAuthentication(readAuthentication, deps);
  if (!fresh.ok) return fresh;
  const tenant = await clientTenant(input.id, deps);
  if (!tenant.ok) return tenant;
  const result = await deps.signInClientActivation.approveActivation(tenant.value, input.id, {
    ...stamp(ctx, deps), clock: deps.clock, authenticatedAt: fresh.value,
    allowedHosts: deps.signInClientHosts, attestationEnabled: deps.attestationEnabled,
    selfApprovalAllowed: deps.selfApprovalClientIds.has(input.id),
  }, checkHostChallenge(deps));
  return result.ok ? result : err(activationRefusal(result.error));
};

export const rejectPlatformSignInClient = async (
  ctx: Ctx, input: { id: string }, readAuthentication: ReadAuthentication, deps: PlatformSignInClientDeps,
): Promise<Result<SignInClientPublic, AppError>> => {
  if (!deps.providerEnabled) return err(activationRefusal('provider_disabled'));
  const denied = authorize(platformOwnerContext(ctx, deps), 'platform:sign-in-client:activate');
  if (denied !== null) return err(denied);
  const fresh = await freshAuthentication(readAuthentication, deps);
  if (!fresh.ok) return fresh;
  const tenant = await clientTenant(input.id, deps);
  if (!tenant.ok) return tenant;
  const result = await deps.signInClientActivation.rejectActivation(tenant.value, input.id, stamp(ctx, deps));
  return result.ok ? result : err(activationRefusal(result.error));
};
