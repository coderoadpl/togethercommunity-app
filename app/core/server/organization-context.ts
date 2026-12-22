import { err, forbidden, impersonationReadOnly, ok, type AppError, type Result } from '#core/domain/index.js';

import type { Ctx, OrganizationCtx } from './context.js';
import type { OrganizationMemberRepository, OrganizationRepository, WorkspaceEmailSourceRepository } from './ports.js';

export interface OrganizationEmailAccessDeps {
  workspaceEmailSources: Pick<WorkspaceEmailSourceRepository, 'read'>;
  organizationMembers: Pick<OrganizationMemberRepository, 'find'>;
}

export const organizationContext = async (
  ctx: Ctx,
  organizationId: string,
  deps: {
    organizationMembers: Pick<OrganizationMemberRepository, 'find'>;
    organizations: Pick<OrganizationRepository, 'findById'>;
  },
): Promise<Result<OrganizationCtx, AppError>> => {
  if (ctx.impersonation !== undefined) {
    return err(impersonationReadOnly('Organizations are unavailable while viewing as a member'));
  }
  const [member, organization] = await Promise.all([
    deps.organizationMembers.find(organizationId, ctx.identity.userId),
    deps.organizations.findById(organizationId),
  ]);
  return ok({
    identity: { userId: ctx.identity.userId, email: ctx.identity.email, emailVerified: ctx.identity.emailVerified },
    membership: member === null || organization === null
      ? null
      : { organizationId: member.organizationId, role: member.role, organizationStatus: organization.status },
  });
};

export const resolveInheritedEmailOrganizationContext = async (
  ctx: Ctx,
  tenantId: string,
  access: OrganizationEmailAccessDeps | undefined,
  refusalMessage: string,
): Promise<Result<{ organizationId: string; octx: OrganizationCtx }, AppError>> => {
  if (ctx.impersonation !== undefined) {
    return err(impersonationReadOnly('Organizations are unavailable while viewing as a member'));
  }
  if (ctx.machineActor !== undefined || access === undefined) {
    return err(forbidden(refusalMessage));
  }
  const snapshot = await access.workspaceEmailSources.read(tenantId);
  if (snapshot.organization === null) {
    return err(forbidden(refusalMessage));
  }
  const member = await access.organizationMembers.find(snapshot.organization.id, ctx.identity.userId);
  return ok({
    organizationId: snapshot.organization.id,
    octx: {
      identity: { userId: ctx.identity.userId, email: ctx.identity.email, emailVerified: ctx.identity.emailVerified },
      membership: member === null
        ? null
        : {
          organizationId: member.organizationId,
          role: member.role,
          organizationStatus: snapshot.organization.suspended ? 'suspended' : 'active',
        },
    },
  });
};
