import type { BuiltinStorefrontSwitch } from '#core/domain/surface-path.js';
import { surfaceHostClass, surfaceKeySchema, type PublicSurfaceMap, type SurfaceKey } from '#core/domain/surface-domain.js';
import type { TenantSettings } from '#core/domain/tenant.js';

import { unclaimedExternalOrigin } from '../checkout-return-origins.js';
import type { TenantDomainRepository } from '../ports.js';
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

export interface PublicStorefrontDeps {
  builtinStorefront: BuiltinStorefrontSwitch;
  tenants: { findSettings: (tenantId: string) => Promise<Pick<TenantSettings, 'storefront'> | null> };
  tenantDomains: Pick<TenantDomainRepository, 'findAnyByDomain'>;
}

const publicStorefront = async (tenantId: string, deps: PublicStorefrontDeps): Promise<Pick<PublicSurfaceMap, 'storefront'>> => {
  if (deps.builtinStorefront === 'disabled') return {};
  const settings = await deps.tenants.findSettings(tenantId);
  return {
    storefront: {
      mode: settings?.storefront?.mode ?? 'builtin',
      externalOrigin: await unclaimedExternalOrigin(tenantId, settings, deps.tenantDomains),
    },
  };
};

export const getPublicSurfaceMap = async (
  resolved: ResolvedTenant,
  deps: SurfaceOriginDeps,
  storefrontDeps: PublicStorefrontDeps,
): Promise<PublicSurfaceMap> => {
  const { tenant } = resolved;
  const origin = (surface: SurfaceKey) => resolveSurfaceOrigin(tenant, surface, deps);
  const [surfaces, surfacesWithoutRecovery, studio, member, storefront, checkout, storefrontSetting] = await Promise.all([
    hostSurfaces(surfacesServedBy, resolved, deps),
    hostSurfaces(surfacesServedWithoutRecovery, resolved, deps),
    origin('studio'),
    origin('member'),
    origin('storefront'),
    origin('checkout'),
    publicStorefront(tenant.id, storefrontDeps),
  ]);
  return {
    surfaces,
    origins: surfaceHostClass(surfacesWithoutRecovery) === 'public'
      ? { member, storefront, checkout }
      : { studio, member, storefront, checkout },
    ...storefrontSetting,
  };
};
