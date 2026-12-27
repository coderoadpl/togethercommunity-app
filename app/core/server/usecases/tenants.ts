import {
  decideTenantCreation,
  err,
  isPlatformOwner,
  ok,
  type AppError,
  type Membership,
  type Result,
  type TenantCreationMode,
} from '#core/domain/index.js';

import type { Ctx } from '../context.js';
import type { AccountAvatarTenantReader, MemberTenantListing, TenantAccessReader, TenantRepository } from '../ports.js';
import { authorize } from '../authorize.js';
import { canManagePlatformSignInClients, type PlatformSignInClientDeps } from './platform-sign-in-clients.js';
import { tenantCreationPolicy } from './create-tenant.js';

export interface MyTenantsResult {
  tenants: Membership[];
  memberTenants: MemberTenantListing[];
  canCreateTenant: boolean;
  dataResetEnvironment: string | null;
  oidcProviderEnabled?: true;
  oidcIssuerOrigin?: string;
  canManageSignInClients?: true;
}

const canCreateTenant = async (
  ctx: Ctx,
  deps: {
    tenants: Pick<TenantRepository, 'hasAny'>;
    tenantCreationMode: TenantCreationMode;
  },
): Promise<boolean> => {
  const hasAnyTenant = deps.tenantCreationMode === 'closed' ? false : await deps.tenants.hasAny();
  const { allowUnverifiedEmail } = tenantCreationPolicy(
    deps.tenantCreationMode,
    hasAnyTenant,
    ctx.identity.emailVerified,
  );
  const principalAllowed = authorize(ctx, 'tenant:create', { allowUnverifiedEmail }) === null;
  return decideTenantCreation({
    principalAllowed,
    mode: deps.tenantCreationMode,
    hasAnyTenant,
  }).allowed;
};

const dataResetEnvironment = (
  ctx: Ctx,
  platformReset: { environment: string; ownerEmails: readonly string[] } | undefined,
): string | null =>
  platformReset !== undefined
  && ctx.identity.emailVerified
  && isPlatformOwner(ctx.identity.email, platformReset.ownerEmails)
    ? platformReset.environment
    : null;

export const listMyTenants = async (
  ctx: Ctx,
  deps: {
    tenantAccess: Pick<TenantAccessReader, 'listTenantsForStaff'>;
    accountAvatarTenants: AccountAvatarTenantReader;
    tenants: Pick<TenantRepository, 'hasAny'>;
    tenantCreationMode: TenantCreationMode;
    platformReset?: { environment: string; ownerEmails: readonly string[] };
    signInClientActivation?: Pick<PlatformSignInClientDeps, 'ownerEmails' | 'providerEnabled'>;
    oauth2?: { issuer: string };
  },
): Promise<Result<MyTenantsResult, AppError>> => {
  const denial = authorize(ctx, 'tenant:list-own');
  if (denial !== null) return err(denial);
  const tenants = await deps.tenantAccess.listTenantsForStaff(ctx.identity.userId);
  const staffTenantIds = new Set(tenants.map(({ tenant }) => tenant.id));
  const memberTenants = (await deps.accountAvatarTenants.listTenantIdsForUser(ctx.identity.userId))
    .filter((tenant) => !staffTenantIds.has(tenant.id));
  return ok({
    tenants,
    memberTenants,
    canCreateTenant: await canCreateTenant(ctx, deps),
    dataResetEnvironment: dataResetEnvironment(ctx, deps.platformReset),
    ...(deps.signInClientActivation?.providerEnabled === true ? {
      oidcProviderEnabled: true as const,
      ...(deps.oauth2 === undefined ? {} : { oidcIssuerOrigin: new URL(deps.oauth2.issuer).origin }),
    } : {}),
    ...(deps.signInClientActivation !== undefined && canManagePlatformSignInClients(ctx, deps.signInClientActivation)
      ? { canManageSignInClients: true as const } : {}),
  });
};
