import { z } from 'zod';

import { validation, type AppError } from './errors.js';
import { err, ok, type Result } from './result.js';
import { storefrontSettingSchema, type StorefrontMode } from './storefront-setting.js';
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
  storefront: storefrontSettingSchema.strict().optional(),
}).strict();

export type PublicSurfaceMap = z.infer<typeof publicSurfaceMapSchema>;

const surfaceReachabilitySchema = z.object({
  reachable: z.boolean(),
  checkedAt: z.string().datetime(),
}).strict();

export type SurfaceReachability = z.infer<typeof surfaceReachabilitySchema>;

export const surfaceAssignmentSchema = z.object({
  role: surfaceRoleSchema,
  domainId: z.string().min(1),
  reachability: surfaceReachabilitySchema.optional(),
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

export const surfaceAssignmentSetInputSchema = z.object({
  role: surfaceRoleSchema,
  domain: z.string().trim().min(1).max(253),
}).strict();

export const surfaceAssignmentClearInputSchema = z.object({
  role: surfaceRoleSchema,
}).strict();

export type SurfaceAssignmentSetInput = z.infer<typeof surfaceAssignmentSetInputSchema>;
export type SurfaceAssignmentClearInput = z.infer<typeof surfaceAssignmentClearInputSchema>;

export const surfaceAssignmentsViewSchema = z.object({
  assignments: z.array(z.object({ role: surfaceRoleSchema, domain: z.string().nullable() }).strict()),
  origins: z.array(z.object({ surface: surfaceKeySchema, origin: z.string().url() }).strict()),
  unreachableStudioOrigin: surfaceOriginSchema.optional(),
}).strict();

export type SurfaceAssignmentsView = z.infer<typeof surfaceAssignmentsViewSchema>;

export const SURFACE_ASSIGNMENT_REFUSALS = {
  duplicateRole: 'A surface role may have only one domain',
  unavailableDomain: 'Surface assignments require a verified custom domain of this workspace',
  mixedClasses: 'A domain cannot override both account and public surfaces',
  externalStorefront: 'The storefront role cannot be assigned while the storefront mode is external; switch the storefront mode to builtin first',
  assignedStorefront: 'The storefront mode cannot be external while a domain is assigned to the storefront role; clear that assignment first',
} as const;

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
    if (roles.has(assignment.role)) return err(validation(SURFACE_ASSIGNMENT_REFUSALS.duplicateRole));
    roles.add(assignment.role);
    const domain = domains.find((candidate) => candidate.id === assignment.domainId);
    if (domain === undefined || domain.tenantId !== tenantId || domain.kind !== 'custom' || !domain.verified) {
      return err(validation(SURFACE_ASSIGNMENT_REFUSALS.unavailableDomain));
    }
    if (assignment.role === 'main') continue;
    const hostClass = surfaceClass(assignment.role);
    const previousClass = overrideClasses.get(assignment.domainId);
    if (previousClass !== undefined && previousClass !== hostClass) {
      return err(validation(SURFACE_ASSIGNMENT_REFUSALS.mixedClasses));
    }
    overrideClasses.set(assignment.domainId, hostClass);
  }
  return ok(undefined);
};

const storefrontDomainId = (assignments: readonly SurfaceAssignment[]): string | null =>
  assignments.find((assignment) => assignment.role === 'storefront')?.domainId ?? null;

export const validateStorefrontAssignment = (
  mode: StorefrontMode,
  current: readonly SurfaceAssignment[],
  next: readonly SurfaceAssignment[],
): Result<void, AppError> => {
  const assigned = storefrontDomainId(next);
  return mode === 'external' && assigned !== null && assigned !== storefrontDomainId(current)
    ? err(validation(SURFACE_ASSIGNMENT_REFUSALS.externalStorefront))
    : ok(undefined);
};

type CanonicalCandidate = Pick<TenantDomain, 'domain' | 'kind' | 'verified' | 'verifiedAt' | 'createdAt'>;

const utf8Encoder = new TextEncoder();

const compareUtf8 = (left: string, right: string): number => {
  const leftBytes = utf8Encoder.encode(left);
  const rightBytes = utf8Encoder.encode(right);
  const length = Math.min(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (leftBytes[index] ?? 0) - (rightBytes[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return leftBytes.length - rightBytes.length;
};

export const canonicalTenantDomain = <T extends CanonicalCandidate>(domains: readonly T[]): T | null =>
  domains.filter((domain) => domain.kind === 'custom' && domain.verified)
    .toSorted((left, right) =>
      new Date(left.verifiedAt ?? left.createdAt).getTime() - new Date(right.verifiedAt ?? right.createdAt).getTime()
      || compareUtf8(left.domain, right.domain))[0] ?? null;

type PolicyDomain = Pick<TenantDomain, 'id' | 'tenantId'> & CanonicalCandidate;

export const assignmentsAfterVerification = (
  tenantId: string,
  assignments: readonly SurfaceAssignment[],
  domains: readonly PolicyDomain[],
  verifiedDomainId: string,
): SurfaceAssignment[] => {
  const verified = domains.filter((domain) => domain.tenantId === tenantId && domain.kind === 'custom' && domain.verified);
  const first = verified.length === 1 && verified[0]?.id === verifiedDomainId;
  return first && !assignments.some((assignment) => assignment.role === 'main')
    ? [...assignments, { role: 'main', domainId: verifiedDomainId }]
    : [...assignments];
};

export const assignmentsAfterRemoval = (
  tenantId: string,
  assignments: readonly SurfaceAssignment[],
  domains: readonly PolicyDomain[],
  removedDomainId: string,
): SurfaceAssignment[] => {
  const kept = assignments.filter((assignment) => assignment.domainId !== removedDomainId);
  const heldMain = assignments.some((assignment) => assignment.role === 'main' && assignment.domainId === removedDomainId);
  if (!heldMain) return kept;
  const overrideHosts = new Set(kept.map((assignment) => assignment.domainId));
  const next = canonicalTenantDomain(domains.filter((domain) =>
    domain.tenantId === tenantId && domain.id !== removedDomainId && !overrideHosts.has(domain.id)));
  return next === null ? kept : [...kept, { role: 'main', domainId: next.id }];
};
