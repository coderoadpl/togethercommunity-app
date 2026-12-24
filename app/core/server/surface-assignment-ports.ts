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
}

export interface StudioReachabilityRepository {
  /** Verified `dns` hosts that hold a Studio override, least recently checked first. */
  listLeastRecentlyChecked(limit: number): Promise<StudioOverride[]>;
  /** Stores nothing and answers `false` once Studio is assigned to another domain or a later result is stored. */
  record(tenantId: string, domainId: string, result: SurfaceReachability): Promise<boolean>;
}
