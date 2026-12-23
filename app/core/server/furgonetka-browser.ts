import { FURGONETKA_CALLBACK_PATH, ORGANIZATION_FURGONETKA_CALLBACK_PATH } from '#core/domain/furgonetka.js';
import { err, forbidden, impersonationReadOnly, ok, type AppError, type OrganizationRole, type Result } from '#core/domain/index.js';
import { authorizeOrganization, requireDirectGrant } from './authorize.js';
import type { Ctx, OrganizationCtx } from './context.js';
import type { FurgonetkaSettingsStore, FurgonetkaWorkspaceSource } from './furgonetka-ports.js';
import type { OrganizationMemberRepository } from './ports.js';

export type FurgonetkaBrowser = { host: string; origin?: string | undefined; sessionId: string };

export const verifyTenantOwner = async (ctx: Ctx, browser: FurgonetkaBrowser, deps: { studioOrigin(tenantId: string): Promise<string> }, allowed: Result<string, AppError>) => {
  const tenant = requireDirectGrant(ctx, allowed, 'A directly granted workspace owner is required.');
  if (!tenant.ok) return tenant;
  if (ctx.identity.staffRole !== 'owner' || !ctx.identity.emailVerified || browser.sessionId === '') return err(forbidden('A verified workspace owner browser session is required.'));
  const origin = await deps.studioOrigin(tenant.value);
  if (new URL(origin).host !== browser.host || (browser.origin !== undefined && origin !== browser.origin)) return err(forbidden('Open Studio on the canonical workspace origin.'));
  return ok({ tenantId: tenant.value, origin });
};

export const verifyFurgonetkaOwner = async (ctx: Ctx, browser: FurgonetkaBrowser, deps: { studioOrigin(tenantId: string): Promise<string> }, allowed: Result<string, AppError>) => {
  const owner = await verifyTenantOwner(ctx, browser, deps, allowed);
  return owner.ok ? ok({ ...owner.value, redirectUri: `${owner.value.origin}${FURGONETKA_CALLBACK_PATH}` }) : owner;
};

export const verifyOrganizationFurgonetkaOwner = (
  octx: OrganizationCtx,
  browser: FurgonetkaBrowser,
  organizationId: string,
  appBaseUrl: string,
  allowed?: Result<{ organizationId: string; role: OrganizationRole }, AppError>,
): Result<{ organizationId: string; origin: string; redirectUri: string }, AppError> => {
  const access = allowed ?? authorizeOrganization(octx, organizationId, 'organization:secret:write');
  if (!access.ok) return access;
  if (!octx.identity.emailVerified || browser.sessionId === '') {
    return err(forbidden('A verified organization owner browser session is required.'));
  }
  const canonical = new URL(appBaseUrl);
  if (canonical.host !== browser.host || (browser.origin !== undefined && canonical.origin !== browser.origin)) {
    return err(forbidden('Open Studio on the canonical application origin.'));
  }
  return ok({
    organizationId: access.value.organizationId,
    origin: canonical.origin,
    redirectUri: `${canonical.origin}${ORGANIZATION_FURGONETKA_CALLBACK_PATH(access.value.organizationId)}`,
  });
};

export const verifyInheritedFurgonetkaOrganizationAccess = async (
  ctx: Ctx,
  tenantId: string,
  deps: { store: Pick<FurgonetkaSettingsStore, 'source'>; organizationMembers?: Pick<OrganizationMemberRepository, 'find'> },
): Promise<Result<FurgonetkaWorkspaceSource, AppError>> => {
  const source: FurgonetkaWorkspaceSource = deps.store.source === undefined
    ? { source: 'workspace' }
    : await deps.store.source(tenantId);
  if (source.source === 'workspace') return ok(source);
  if (ctx.impersonation !== undefined) {
    return err(impersonationReadOnly('Organizations are unavailable while viewing as a member'));
  }
  if (ctx.machineActor !== undefined || deps.organizationMembers === undefined) {
    return err(forbidden('An organization owner is required for operations that mutate the inherited Furgonetka account.'));
  }
  const member = await deps.organizationMembers.find(source.organizationId, ctx.identity.userId);
  const octx: OrganizationCtx = {
    identity: { userId: ctx.identity.userId, email: ctx.identity.email, emailVerified: ctx.identity.emailVerified },
    membership: member === null
      ? null
      : { organizationId: member.organizationId, role: member.role, organizationStatus: source.organizationStatus },
  };
  const access = authorizeOrganization(octx, source.organizationId, 'organization:config-source:write');
  return access.ok ? ok(source) : access;
};
