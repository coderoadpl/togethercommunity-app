import {
  appError,
  err,
  forbidden,
  notFound,
  ok,
  organizationWorkspaceFurgonetkaSourceInputSchema,
  organizationWorkspaceSelectionSchema,
  validation,
  workspaceFurgonetkaSourceInputSchema,
  type AppError,
  type FurgonetkaSourceChange,
  type FurgonetkaSourceChoice,
  type OrganizationWorkspaceFurgonetkaSourceInput,
  type Result,
  type WorkspaceFurgonetkaSourceInput,
} from '#core/domain/index.js';

import { authorizeOrganization, authorizeTenant, organizationSuspendedError, requireDirectGrant } from '../authorize.js';
import type { Ctx, OrganizationCtx } from '../context.js';
import type { Clock, IdGenerator, WorkspaceFurgonetkaSourceRefusal, WorkspaceFurgonetkaSourceRepository } from '../ports.js';

export interface WorkspaceFurgonetkaSourceDeps {
  workspaceFurgonetkaSources: WorkspaceFurgonetkaSourceRepository;
  clock: Clock;
  ids: IdGenerator;
}

const INVALID_CHANGE = 'Invalid Furgonetka source change';
const DIRECT_OWNER_REQUIRED = 'Switching the Furgonetka source back requires a direct owner grant in the workspace';

const refusalError = (result: WorkspaceFurgonetkaSourceRefusal): AppError => {
  switch (result.status) {
    case 'organization_furgonetka_unconfigured':
      return appError(
        'conflict',
        "The organization's Furgonetka connection is not usable: it needs an active organization and at least one connected slot with sender and parcel defaults",
        { reason: 'organization_furgonetka_unconfigured' },
      );
    case 'configuration_changed':
      return appError('conflict', 'The workspace changed its organization meanwhile; retry the operation', { reason: 'configuration_changed' });
    case 'not_in_organization': return notFound('Workspace not found in this organization');
    case 'organization_owner_required': return forbidden('Organization ownership is required');
    case 'workspace_owner_required': return forbidden(DIRECT_OWNER_REQUIRED);
    case 'organization_suspended': return organizationSuspendedError();
  }
};

const changeSource = async (
  deps: WorkspaceFurgonetkaSourceDeps,
  tenantId: string,
  input: { organizationId: string | null; source: FurgonetkaSourceChoice; actor: { side: 'organization' | 'workspace'; userId: string; email: string } },
): Promise<Result<FurgonetkaSourceChange, AppError>> => {
  const at = deps.clock.nowIso();
  const actor = { actorUserId: input.actor.userId, actorEmail: input.actor.email, at };
  const result = await deps.workspaceFurgonetkaSources.change(tenantId, {
    organizationId: input.organizationId,
    source: input.source,
    actor: { side: input.actor.side, userId: input.actor.userId },
    organizationAudit: { ...actor, id: deps.ids.nextId(), kind: 'config_source.changed', actorKeyId: null, subjectTenantId: tenantId, subjectUserId: null },
    tenantAudit: { ...actor, id: deps.ids.nextId(), kind: 'config_source.changed', subjectMemberId: null },
  });
  if (result.status === 'changed' || result.status === 'unchanged') return ok({ changed: result.status === 'changed' });
  return err(refusalError(result));
};

export const switchOrganizationWorkspaceFurgonetkaSource = async (
  octx: OrganizationCtx,
  input: { organizationId: string; tenantId: string } & OrganizationWorkspaceFurgonetkaSourceInput,
  deps: WorkspaceFurgonetkaSourceDeps,
): Promise<Result<FurgonetkaSourceChange, AppError>> => {
  const access = authorizeOrganization(octx, input.organizationId, 'organization:config-source:write');
  if (!access.ok) return access;
  const selection = organizationWorkspaceSelectionSchema.safeParse({ tenantId: input.tenantId });
  const parsed = organizationWorkspaceFurgonetkaSourceInputSchema.safeParse({ group: input.group, source: input.source });
  if (!selection.success || !parsed.success) return err(validation(INVALID_CHANGE));
  return changeSource(deps, selection.data.tenantId, {
    organizationId: access.value.organizationId,
    source: parsed.data.source,
    actor: { side: 'organization', userId: octx.identity.userId, email: octx.identity.email },
  });
};

export const restoreWorkspaceFurgonetkaSource = async (
  ctx: Ctx,
  input: WorkspaceFurgonetkaSourceInput,
  deps: WorkspaceFurgonetkaSourceDeps,
): Promise<Result<FurgonetkaSourceChange, AppError>> => {
  const tenant = requireDirectGrant(ctx, authorizeTenant(ctx, 'tenant:config-source:write'), DIRECT_OWNER_REQUIRED);
  if (!tenant.ok) return tenant;
  const parsed = workspaceFurgonetkaSourceInputSchema.safeParse({ group: input.group, source: input.source });
  if (!parsed.success) return err(validation(INVALID_CHANGE));
  return changeSource(deps, tenant.value, {
    organizationId: null,
    source: parsed.data.source,
    actor: { side: 'workspace', userId: ctx.identity.userId, email: ctx.identity.email },
  });
};
