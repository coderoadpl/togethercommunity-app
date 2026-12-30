import type { TenantDomain } from '#core/domain/index.js';
import {
  surfaceHostClass,
  surfaceKeySchema,
  type SurfaceAssignment,
  type SurfaceKey,
  type SurfaceRole,
} from '#core/domain/surface-domain.js';

import type { Clock, TenantDomainRepository } from './ports.js';
import type { SurfaceAssignmentRepository } from './surface-assignment-ports.js';
import { customDomainOrigin, tenantUrl, type TenantUrlDeps } from './tenant-url.js';

export interface SurfaceOriginDeps extends TenantUrlDeps {
  tenantDomains: Pick<TenantDomainRepository, 'listByTenant'>;
  surfaceAssignments: Pick<SurfaceAssignmentRepository, 'listByTenant'>;
  clock?: Clock;
}

type SurfaceTenant = { id: string; slug: string | null };
type SurfaceState = {
  domains: Set<string>;
  roles: Map<SurfaceRole, string>;
  assignments: readonly SurfaceAssignment[];
  unreachableStudio: string | null;
};
type CachedSurfaceState = { expiresAt: number; state: Promise<SurfaceState> };

const CACHE_TTL_MS = 60_000;
const MAX_CACHED_WORKSPACES = 1_000;
const caches = new WeakMap<SurfaceOriginDeps, Map<string, CachedSurfaceState>>();

const surfaceState = (
  tenantId: string,
  domains: readonly TenantDomain[],
  assignments: readonly SurfaceAssignment[],
): SurfaceState => {
  const verified = domains.filter((domain) => domain.tenantId === tenantId && domain.kind === 'custom' && domain.verified);
  const roles = new Map<SurfaceRole, string>();
  for (const assignment of assignments) {
    const domain = verified.find((candidate) => candidate.id === assignment.domainId);
    if (domain !== undefined) roles.set(assignment.role, domain.domain);
  }
  return {
    domains: new Set(verified.map((domain) => domain.domain)),
    roles,
    assignments,
    unreachableStudio: assignments.some(({ role, reachability }) => role === 'studio' && reachability?.reachable === false)
      ? roles.get('studio') ?? null
      : null,
  };
};

const readSurfaceState = async (tenantId: string, deps: SurfaceOriginDeps): Promise<SurfaceState> => {
  const [domains, assignments] = await Promise.all([
    deps.tenantDomains.listByTenant(tenantId),
    deps.surfaceAssignments.listByTenant(tenantId),
  ]);
  return surfaceState(tenantId, domains, assignments);
};

const cachedSurfaceState = (tenantId: string, deps: SurfaceOriginDeps): Promise<SurfaceState> => {
  let cache = caches.get(deps);
  if (cache === undefined) {
    cache = new Map();
    caches.set(deps, cache);
  }
  const now = deps.clock === undefined ? Date.now() : Date.parse(deps.clock.nowIso());
  const existing = cache.get(tenantId);
  if (existing !== undefined && existing.expiresAt > now) return existing.state;
  cache.delete(tenantId);
  for (const [id, entry] of cache) if (entry.expiresAt <= now) cache.delete(id);
  if (cache.size >= MAX_CACHED_WORKSPACES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  const state = readSurfaceState(tenantId, deps);
  const entry = { expiresAt: now + CACHE_TTL_MS, state };
  cache.set(tenantId, entry);
  const workspaceCache = cache;
  void state.catch(() => {
    if (workspaceCache.get(tenantId) === entry) workspaceCache.delete(tenantId);
  });
  return state;
};

export const invalidateSurfaceOrigins = (tenantId: string, deps: SurfaceOriginDeps): void => {
  caches.get(deps)?.delete(tenantId);
};

const platformOrigin = (tenant: SurfaceTenant, deps: TenantUrlDeps): string =>
  new URL(tenantUrl(tenant.slug, '/', deps)).origin;

const originOf = (state: SurfaceState, tenant: SurfaceTenant, surface: SurfaceKey, deps: TenantUrlDeps): string => {
  const domain = state.roles.get(surface) ?? state.roles.get('main');
  return domain === undefined ? platformOrigin(tenant, deps) : customDomainOrigin(domain, deps);
};

export const resolveSurfaceOrigin = async (
  tenant: SurfaceTenant,
  surface: SurfaceKey,
  deps: SurfaceOriginDeps,
): Promise<string> => originOf(await cachedSurfaceState(tenant.id, deps), tenant, surface, deps);

export const surfaceOriginsOf = (
  tenant: SurfaceTenant,
  domains: readonly TenantDomain[],
  assignments: readonly SurfaceAssignment[],
  deps: TenantUrlDeps,
): { surface: SurfaceKey; origin: string }[] => {
  const state = surfaceState(tenant.id, domains, assignments);
  return surfaceKeySchema.options.map((surface) => ({ surface, origin: originOf(state, tenant, surface, deps) }));
};

export const unreachableStudioOriginOf = (
  tenantId: string,
  domains: readonly TenantDomain[],
  assignments: readonly SurfaceAssignment[],
  deps: TenantUrlDeps,
): string | null => {
  const { unreachableStudio } = surfaceState(tenantId, domains, assignments);
  return unreachableStudio === null ? null : customDomainOrigin(unreachableStudio, deps);
};

const hostname = (host: string): string | null => {
  try {
    const url = new URL(`http://${host}`);
    if (url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') return null;
    return url.hostname.toLowerCase().replace(/\.$/u, '');
  } catch {
    return null;
  }
};

const platformHostName = (tenant: SurfaceTenant, deps: TenantUrlDeps): string => new URL(platformOrigin(tenant, deps)).hostname;

const knowsHost = (state: SurfaceState, hostName: string, platformHost: string): boolean =>
  hostName === platformHost || state.domains.has(hostName);

export const surfaceStateKnowsHost = async (
  tenant: SurfaceTenant,
  host: string,
  deps: SurfaceOriginDeps,
): Promise<boolean> => {
  const hostName = hostname(host);
  return hostName !== null && knowsHost(await cachedSurfaceState(tenant.id, deps), hostName, platformHostName(tenant, deps));
};

const assignedSurfaces = (state: SurfaceState, platformHost: string, hostName: string): SurfaceKey[] => {
  if (!knowsHost(state, hostName, platformHost)) return [];
  const overrides = surfaceKeySchema.options.filter((surface) => state.roles.get(surface) === hostName);
  const inherits = hostName === platformHost || hostName === state.roles.get('main') || overrides.length === 0;
  if (!inherits) return overrides;
  return surfaceKeySchema.options.filter((surface) => !state.roles.has(surface) || state.roles.get(surface) === hostName);
};

const servedSurfaces = (state: SurfaceState, platformHost: string, hostName: string): SurfaceKey[] => {
  const assigned = assignedSurfaces(state, platformHost, hostName);
  const recovered = hostName === platformHost && state.unreachableStudio !== null;
  return surfaceKeySchema.options.filter((surface) => assigned.includes(surface) || (recovered && surface === 'studio'));
};

const surfacesOfHost = (surfacesIn: typeof servedSurfaces) => async (
  tenant: SurfaceTenant,
  host: string,
  deps: SurfaceOriginDeps,
): Promise<SurfaceKey[]> => {
  const hostName = hostname(host);
  if (hostName === null) return [];
  return surfacesIn(await cachedSurfaceState(tenant.id, deps), platformHostName(tenant, deps), hostName);
};

export const surfacesServedBy = surfacesOfHost(servedSurfaces);

export const surfacesServedWithoutRecovery = surfacesOfHost(assignedSurfaces);

export const servedSurfaceOriginOf = async (
  tenant: SurfaceTenant,
  host: string,
  surface: SurfaceKey,
  deps: SurfaceOriginDeps,
): Promise<string | null> => {
  const hostName = hostname(host);
  const platformHost = platformHostName(tenant, deps);
  if (hostName === null || !servedSurfaces(await cachedSurfaceState(tenant.id, deps), platformHost, hostName).includes(surface)) return null;
  return hostName === platformHost ? platformOrigin(tenant, deps) : customDomainOrigin(hostName, deps);
};

export const studioRecoveryOriginOf = async (
  tenant: SurfaceTenant,
  host: string,
  deps: SurfaceOriginDeps,
): Promise<string | null> => {
  const { unreachableStudio } = await cachedSurfaceState(tenant.id, deps);
  return unreachableStudio === null || hostname(host) !== platformHostName(tenant, deps) ? null : platformOrigin(tenant, deps);
};

const accountHostsIn = (state: SurfaceState, tenant: SurfaceTenant, deps: TenantUrlDeps): string[] => {
  const platformHost = platformHostName(tenant, deps);
  return [...state.domains].filter((domain) => surfaceHostClass(servedSurfaces(state, platformHost, domain)) === 'account');
};

export const accountCustomHostsOf = async (tenant: SurfaceTenant, deps: SurfaceOriginDeps): Promise<string[]> =>
  accountHostsIn(await cachedSurfaceState(tenant.id, deps), tenant, deps);

export const accountHostsAmong = async (
  tenant: SurfaceTenant,
  domains: readonly TenantDomain[],
  deps: SurfaceOriginDeps,
): Promise<string[]> => {
  const { assignments } = await cachedSurfaceState(tenant.id, deps);
  return accountHostsIn(surfaceState(tenant.id, domains, assignments), tenant, deps);
};

export const createSurfaceOriginResolver = (deps: SurfaceOriginDeps) => ({
  resolveSurfaceOrigin: (tenant: SurfaceTenant, surface: SurfaceKey) => resolveSurfaceOrigin(tenant, surface, deps),
  surfacesServedBy: (tenant: SurfaceTenant, host: string) => surfacesServedBy(tenant, host, deps),
  invalidate: (tenantId: string) => invalidateSurfaceOrigins(tenantId, deps),
});
