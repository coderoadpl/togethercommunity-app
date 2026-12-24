import type { AppError } from '#core/domain/errors.js';
import type { Result } from '#core/domain/result.js';
import type { SurfaceAssignment, SurfaceAssignmentEvent, SurfaceReachability, SurfaceRole } from '#core/domain/surface-domain.js';

export interface SurfaceAssignmentChange {
  id: string;
  actorUserId: string | null;
  at: string;
}

export interface SurfaceAssignmentRepository {
  listByTenant(tenantId: string): Promise<SurfaceAssignment[]>;
  replace(
    tenantId: string,
    assignments: readonly SurfaceAssignment[],
    change: SurfaceAssignmentChange,
  ): Promise<Result<void, AppError>>;
  assign(
    tenantId: string,
    role: SurfaceRole,
    domainId: string | null,
    change: SurfaceAssignmentChange,
  ): Promise<Result<void, AppError>>;
  listEvents(tenantId: string): Promise<SurfaceAssignmentEvent[]>;
}

export interface StudioOverride {
  tenantId: string;
  domainId: string;
  domain: string;
  assignmentId: string | null;
}

export interface StudioReachabilityRepository {
  listLeastRecentlyChecked(limit: number): Promise<StudioOverride[]>;
  record(
    tenantId: string,
    assignment: Pick<StudioOverride, 'domainId' | 'assignmentId'>,
    result: SurfaceReachability,
  ): Promise<boolean>;
}
