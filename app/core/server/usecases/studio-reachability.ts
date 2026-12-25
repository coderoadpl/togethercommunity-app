import { ok, type AppError, type Result } from '#core/domain/index.js';

import type { Clock, DomainProvisioner } from '../ports.js';
import type { StudioOverride, StudioReachabilityRepository } from '../surface-assignment-ports.js';
import { invalidateSurfaceOrigins, type SurfaceOriginDeps } from '../surface-origin.js';
import { runTenantDomainChecks, type TenantDomainCheckResult, type TenantDomainDeps } from './tenant-domains.js';

export interface StudioReachabilityDeps {
  studioReachability: StudioReachabilityRepository;
  provisioner: Pick<DomainProvisioner, 'reaches'>;
  surfaceOrigins: SurfaceOriginDeps;
  clock: Clock;
}

export interface StudioReachabilityResult {
  checked: number;
  unreachable: number;
}

export const STUDIO_REACHABILITY_BATCH = 50;
export const STUDIO_REACHABILITY_BUDGET_MS = 8_000;

export const runStudioReachabilityChecks = async (
  deps: StudioReachabilityDeps,
): Promise<Result<StudioReachabilityResult, AppError>> => {
  const { reaches } = deps.provisioner;
  if (reaches === undefined) return ok({ checked: 0, unreachable: 0 });
  const overrides = await deps.studioReachability.listLeastRecentlyChecked(STUDIO_REACHABILITY_BATCH);
  const signal = AbortSignal.timeout(STUDIO_REACHABILITY_BUDGET_MS);
  const check = async ({ tenantId, domainId, domain, assignmentId }: StudioOverride): Promise<boolean | null> => {
    const reachable = await reaches(domain, { signal });
    if (!reachable.ok) return null;
    const stored = await deps.studioReachability.record(tenantId, { domainId, assignmentId }, {
      reachable: reachable.value,
      checkedAt: deps.clock.nowIso(),
    });
    if (!stored) return null;
    invalidateSurfaceOrigins(tenantId, deps.surfaceOrigins);
    return reachable.value;
  };
  const results = await Promise.all(overrides.map(check));
  return ok({
    checked: results.filter((reachable) => reachable !== null).length,
    unreachable: results.filter((reachable) => reachable === false).length,
  });
};

export type ScheduledDomainCheckResult = TenantDomainCheckResult & { studioOverrides: StudioReachabilityResult };

export const runScheduledDomainChecks = async (
  deps: TenantDomainDeps & StudioReachabilityDeps,
): Promise<Result<ScheduledDomainCheckResult, AppError>> => {
  const domains = await runTenantDomainChecks(deps);
  if (!domains.ok) return domains;
  const studioOverrides = await runStudioReachabilityChecks(deps);
  return studioOverrides.ok ? ok({ ...domains.value, studioOverrides: studioOverrides.value }) : studioOverrides;
};
