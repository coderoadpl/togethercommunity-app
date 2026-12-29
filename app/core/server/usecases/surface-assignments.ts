import {
  err,
  ok,
  validation,
  type AppError,
  type Result,
} from '#core/domain/index.js';
import {
  SURFACE_ASSIGNMENT_REFUSALS,
  surfaceRoleSchema,
  type SurfaceAssignmentClearInput,
  type SurfaceAssignmentSetInput,
  type SurfaceAssignmentsView,
  type SurfaceRole,
} from '#core/domain/surface-domain.js';

import type { Ctx } from '../context.js';
import { authorizeTenant } from '../authorize.js';
import type { Clock, IdGenerator, TenantDomainRepository } from '../ports.js';
import type { SurfaceAssignmentRepository } from '../surface-assignment-ports.js';
import { invalidateSurfaceOrigins, surfaceOriginsOf, unreachableStudioOriginOf, type SurfaceOriginDeps } from '../surface-origin.js';
import type { TenantUrlDeps } from '../tenant-url.js';

export interface SurfaceAssignmentDeps {
  surfaceAssignments: SurfaceAssignmentRepository;
  tenantDomains: Pick<TenantDomainRepository, 'listByTenant'>;
  surfaceOrigins: SurfaceOriginDeps;
  routing: TenantUrlDeps;
  ids: IdGenerator;
  clock: Clock;
}

const readView = async (
  tenantId: string,
  tenantSlug: string | null,
  deps: SurfaceAssignmentDeps,
): Promise<SurfaceAssignmentsView> => {
  const [assignments, domains] = await Promise.all([
    deps.surfaceAssignments.listByTenant(tenantId),
    deps.tenantDomains.listByTenant(tenantId),
  ]);
  const hosts = new Map(domains.filter((domain) => domain.tenantId === tenantId).map((domain) => [domain.id, domain.domain]));
  const unreachableStudioOrigin = unreachableStudioOriginOf(tenantId, domains, assignments, deps.routing);
  return {
    assignments: surfaceRoleSchema.options.map((role) => {
      const domainId = assignments.find((assignment) => assignment.role === role)?.domainId;
      return { role, domain: domainId === undefined ? null : hosts.get(domainId) ?? null };
    }),
    origins: surfaceOriginsOf({ id: tenantId, slug: tenantSlug }, domains, assignments, deps.routing),
    ...(unreachableStudioOrigin === null ? {} : { unreachableStudioOrigin }),
  };
};

const assign = async (
  ctx: Ctx,
  tenantId: string,
  role: SurfaceRole,
  domainId: string | null,
  deps: SurfaceAssignmentDeps,
): Promise<Result<SurfaceAssignmentsView, AppError>> => {
  const assigned = await deps.surfaceAssignments.assign(tenantId, role, domainId, {
    id: deps.ids.nextId(),
    actorUserId: ctx.identity.userId,
    at: deps.clock.nowIso(),
  });
  if (!assigned.ok) return assigned;
  invalidateSurfaceOrigins(tenantId, deps.surfaceOrigins);
  return ok(await readView(tenantId, ctx.identity.tenantSlug, deps));
};

export const getSurfaceAssignments = async (
  ctx: Ctx,
  deps: SurfaceAssignmentDeps,
): Promise<Result<SurfaceAssignmentsView, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:domain:read');
  if (!tenant.ok) return tenant;
  return ok(await readView(tenant.value, ctx.identity.tenantSlug, deps));
};

export const setSurfaceAssignment = async (
  ctx: Ctx,
  input: SurfaceAssignmentSetInput,
  deps: SurfaceAssignmentDeps,
): Promise<Result<SurfaceAssignmentsView, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:settings:write');
  if (!tenant.ok) return tenant;
  const host = input.domain.trim().toLowerCase().replace(/\.$/u, '');
  const domain = (await deps.tenantDomains.listByTenant(tenant.value))
    .find((row) => row.tenantId === tenant.value && row.kind === 'custom' && row.domain === host);
  if (domain === undefined) return err(validation(SURFACE_ASSIGNMENT_REFUSALS.unavailableDomain));
  return assign(ctx, tenant.value, input.role, domain.id, deps);
};

export const clearSurfaceAssignment = async (
  ctx: Ctx,
  input: SurfaceAssignmentClearInput,
  deps: SurfaceAssignmentDeps,
): Promise<Result<SurfaceAssignmentsView, AppError>> => {
  const tenant = authorizeTenant(ctx, 'tenant:settings:write');
  if (!tenant.ok) return tenant;
  return assign(ctx, tenant.value, input.role, null, deps);
};
