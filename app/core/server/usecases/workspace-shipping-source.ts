import {
  appError,
  err,
  forbidden,
  notFound,
  ok,
  organizationWorkspaceSelectionSchema,
  organizationWorkspaceShippingSourceInputSchema,
  validation,
  workspaceShippingSourceInputSchema,
  type AppError,
  type OrganizationWorkspaceShippingSourceInput,
  type Result,
  type ShippingSourceChange,
  type ShippingSourceChoice,
  type WorkspaceShippingSourceInput,
} from '#core/domain/index.js';

import { authorizeOrganization, authorizeTenant, organizationSuspendedError, requireDirectGrant } from '../authorize.js';
import type { Ctx, OrganizationCtx } from '../context.js';
import type { Clock, IdGenerator, WorkspaceShippingSourceRefusal, WorkspaceShippingSourceRepository } from '../ports.js';

export interface WorkspaceShippingSourceDeps {
  workspaceShippingSources: WorkspaceShippingSourceRepository;
  clock: Clock;
  ids: IdGenerator;
}

const INVALID_CHANGE = 'Invalid shipping source change';
const DIRECT_OWNER_REQUIRED = 'Switching the shipping source back requires a direct owner grant in the workspace';

const refusalError = (result: WorkspaceShippingSourceRefusal): AppError => {
  switch (result.status) {
    case 'organization_shipping_unconfigured':
      return appError(
        'conflict',
        "The organization's InPost ShipX connection is not usable: it needs an active organization, a sender and the organization id and token of its ShipX environment",
        { reason: 'organization_shipping_unconfigured' },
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
  deps: WorkspaceShippingSourceDeps,
  tenantId: string,
  input: { organizationId: string | null; source: ShippingSourceChoice; actor: { side: 'organization' | 'workspace'; userId: string; email: string } },
): Promise<Result<ShippingSourceChange, AppError>> => {
  const at = deps.clock.nowIso();
  const actor = { actorUserId: input.actor.userId, actorEmail: input.actor.email, at };
  const result = await deps.workspaceShippingSources.change(tenantId, {
    organizationId: input.organizationId,
    source: input.source,
    actor: { side: input.actor.side, userId: input.actor.userId },
    organizationAudit: { ...actor, id: deps.ids.nextId(), kind: 'config_source.changed', actorKeyId: null, subjectTenantId: tenantId, subjectUserId: null },
    tenantAudit: { ...actor, id: deps.ids.nextId(), kind: 'config_source.changed', subjectMemberId: null },
  });
  if (result.status === 'changed' || result.status === 'unchanged') return ok({ changed: result.status === 'changed' });
  return err(refusalError(result));
};

export const switchOrganizationWorkspaceShippingSource = async (
  octx: OrganizationCtx,
  input: { organizationId: string; tenantId: string } & OrganizationWorkspaceShippingSourceInput,
  deps: WorkspaceShippingSourceDeps,
): Promise<Result<ShippingSourceChange, AppError>> => {
  const access = authorizeOrganization(octx, input.organizationId, 'organization:config-source:write');
  if (!access.ok) return access;
  const selection = organizationWorkspaceSelectionSchema.safeParse({ tenantId: input.tenantId });
  const parsed = organizationWorkspaceShippingSourceInputSchema.safeParse({ group: input.group, source: input.source });
  if (!selection.success || !parsed.success) return err(validation(INVALID_CHANGE));
  return changeSource(deps, selection.data.tenantId, {
    organizationId: access.value.organizationId,
    source: parsed.data.source,
    actor: { side: 'organization', userId: octx.identity.userId, email: octx.identity.email },
  });
};

export const restoreWorkspaceShippingSource = async (
  ctx: Ctx,
  input: WorkspaceShippingSourceInput,
  deps: WorkspaceShippingSourceDeps,
): Promise<Result<ShippingSourceChange, AppError>> => {
  const tenant = requireDirectGrant(ctx, authorizeTenant(ctx, 'tenant:config-source:write'), DIRECT_OWNER_REQUIRED);
  if (!tenant.ok) return tenant;
  const parsed = workspaceShippingSourceInputSchema.safeParse({ group: input.group, source: input.source });
  if (!parsed.success) return err(validation(INVALID_CHANGE));
  return changeSource(deps, tenant.value, {
    organizationId: null,
    source: parsed.data.source,
    actor: { side: 'workspace', userId: ctx.identity.userId, email: ctx.identity.email },
  });
};
