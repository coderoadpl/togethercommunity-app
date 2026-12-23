import { z } from 'zod';

import { validation, type AppError } from './errors.js';
import { err, ok, type Result } from './result.js';
import type { TenantDomain } from './tenant.js';

export const surfaceKeySchema = z.enum(['studio', 'member', 'storefront', 'checkout']);
export const surfaceRoleSchema = z.enum(['main', ...surfaceKeySchema.options]);
export const surfaceHostClassSchema = z.enum(['account', 'public']);

export type SurfaceKey = z.infer<typeof surfaceKeySchema>;
export type SurfaceRole = z.infer<typeof surfaceRoleSchema>;
export type SurfaceHostClass = z.infer<typeof surfaceHostClassSchema>;

const surfaceOriginSchema = z.string().url();

export const publicSurfaceMapSchema = z.object({
  surfaces: z.array(surfaceKeySchema),
  origins: z.object({
    studio: surfaceOriginSchema.optional(),
    member: surfaceOriginSchema,
    storefront: surfaceOriginSchema,
    checkout: surfaceOriginSchema,
  }).strict(),
}).strict();

export type PublicSurfaceMap = z.infer<typeof publicSurfaceMapSchema>;

export const surfaceAssignmentSchema = z.object({
  role: surfaceRoleSchema,
  domainId: z.string().min(1),
}).strict();

export type SurfaceAssignment = z.infer<typeof surfaceAssignmentSchema>;

export const surfaceAssignmentEventSchema = z.object({
  id: z.string().min(1),
  sequence: z.number().int().positive(),
  tenantId: z.string().min(1),
  role: surfaceRoleSchema,
  previousDomainId: z.string().nullable(),
  newDomainId: z.string().nullable(),
  actorUserId: z.string().nullable(),
  at: z.string().datetime(),
}).strict();

export type SurfaceAssignmentEvent = z.infer<typeof surfaceAssignmentEventSchema>;

export const surfaceClass = (surface: SurfaceKey): SurfaceHostClass =>
  surface === 'studio' || surface === 'member' ? 'account' : 'public';

export const surfaceHostClass = (surfaces: readonly SurfaceKey[]): SurfaceHostClass =>
  surfaces.some((surface) => surfaceClass(surface) === 'account') ? 'account' : 'public';

export const validateSurfaceAssignments = (
  tenantId: string,
  assignments: readonly SurfaceAssignment[],
  domains: readonly Pick<TenantDomain, 'id' | 'tenantId' | 'kind' | 'verified'>[],
): Result<void, AppError> => {
  const roles = new Set<SurfaceRole>();
  const overrideClasses = new Map<string, SurfaceHostClass>();
  for (const assignment of assignments) {
    if (roles.has(assignment.role)) return err(validation('A surface role may have only one domain'));
    roles.add(assignment.role);
    const domain = domains.find((candidate) => candidate.id === assignment.domainId);
    if (domain === undefined || domain.tenantId !== tenantId || domain.kind !== 'custom' || !domain.verified) {
      return err(validation('Surface assignments require a verified custom domain of this workspace'));
    }
    if (assignment.role === 'main') continue;
    const hostClass = surfaceClass(assignment.role);
    const previousClass = overrideClasses.get(assignment.domainId);
    if (previousClass !== undefined && previousClass !== hostClass) {
      return err(validation('A domain cannot override both account and public surfaces'));
    }
    overrideClasses.set(assignment.domainId, hostClass);
  }
  return ok(undefined);
};
