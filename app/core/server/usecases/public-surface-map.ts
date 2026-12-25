import { surfaceHostClass, surfaceKeySchema, type PublicSurfaceMap, type SurfaceKey } from '#core/domain/surface-domain.js';

import {
  resolveSurfaceOrigin,
  surfacesServedBy,
  surfacesServedWithoutRecovery,
  surfaceStateKnowsHost,
  type SurfaceOriginDeps,
} from '../surface-origin.js';
import { tenantUrl } from '../tenant-url.js';
import type { ResolvedTenant } from './resolve-tenant.js';

const requestedSurfaceHost = (resolved: ResolvedTenant, deps: SurfaceOriginDeps): string =>
  resolved.domain?.kind === 'custom'
    ? resolved.domain.domain
    : new URL(tenantUrl(resolved.tenant.slug, '/', deps)).hostname;

const hostSurfaces = async (
  surfacesOf: typeof surfacesServedBy,
  resolved: ResolvedTenant,
  deps: SurfaceOriginDeps,
): Promise<SurfaceKey[]> => {
  const host = requestedSurfaceHost(resolved, deps);
  return (await surfaceStateKnowsHost(resolved.tenant, host, deps))
    ? surfacesOf(resolved.tenant, host, deps)
    : [...surfaceKeySchema.options];
};

export const getPublicSurfaceMap = async (
  resolved: ResolvedTenant,
  deps: SurfaceOriginDeps,
): Promise<PublicSurfaceMap> => {
  const { tenant } = resolved;
  const origin = (surface: SurfaceKey) => resolveSurfaceOrigin(tenant, surface, deps);
  const [surfaces, surfacesWithoutRecovery, studio, member, storefront, checkout] = await Promise.all([
    hostSurfaces(surfacesServedBy, resolved, deps),
    hostSurfaces(surfacesServedWithoutRecovery, resolved, deps),
    origin('studio'),
    origin('member'),
    origin('storefront'),
    origin('checkout'),
  ]);
  return {
    surfaces,
    origins: surfaceHostClass(surfacesWithoutRecovery) === 'public'
      ? { member, storefront, checkout }
      : { studio, member, storefront, checkout },
  };
};
