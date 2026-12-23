import type { TenantDomain } from '#core/domain/index.js';
import { canonicalTenantDomain, type SurfaceKey } from '#core/domain/surface-domain.js';

import type { TenantRepository } from './ports.js';
import { resolveSurfaceOrigin, surfaceOriginsOf, surfacesServedBy, type SurfaceOriginDeps } from './surface-origin.js';
import { customDomainOrigin, tenantOriginUrl, tenantUrl, type TenantUrlDeps } from './tenant-url.js';

type SurfaceTenant = { id: string; slug: string | null };

export type SurfaceLinkResolver = (tenantId: string, surface: SurfaceKey | 'main') => Promise<string>;

export type RequestTenant = {
  tenant: SurfaceTenant;
  source: string;
  domain?: Pick<TenantDomain, 'kind' | 'verified' | 'domain'> | undefined;
};

export const surfaceUrl = async (
  tenant: SurfaceTenant,
  surface: SurfaceKey,
  path: string,
  deps: SurfaceOriginDeps,
): Promise<string> => `${await resolveSurfaceOrigin(tenant, surface, deps)}${path}`;

export const surfaceOriginsReadingFrom = (
  deps: SurfaceOriginDeps,
  readers: Pick<SurfaceOriginDeps, 'tenantDomains' | 'surfaceAssignments'> | undefined,
): SurfaceOriginDeps => readers === undefined ? deps
  : { ...deps, tenantDomains: readers.tenantDomains, surfaceAssignments: readers.surfaceAssignments };

export const mainSurfaceOrigin = async (tenant: SurfaceTenant, deps: SurfaceOriginDeps): Promise<string> => {
  const [domains, assignments] = await Promise.all([
    deps.tenantDomains.listByTenant(tenant.id),
    deps.surfaceAssignments.listByTenant(tenant.id),
  ]);
  const main = assignments.filter((assignment) => assignment.role === 'main');
  return surfaceOriginsOf(tenant, domains, main, deps).find(({ surface }) => surface === 'studio')?.origin
    ?? new URL(tenantUrl(tenant.slug, '/', deps)).origin;
};

export const createSurfaceLinkResolver = (
  tenants: Pick<TenantRepository, 'findById'>,
  surfaceOrigins: SurfaceOriginDeps,
): SurfaceLinkResolver => async (tenantId, surface) => {
  const found = await tenants.findById(tenantId);
  const tenant = { id: tenantId, slug: found?.slug ?? null };
  return surface === 'main' ? mainSurfaceOrigin(tenant, surfaceOrigins) : resolveSurfaceOrigin(tenant, surface, surfaceOrigins);
};

export const createProviderWebhookOriginResolver = (
  tenants: Pick<TenantRepository, 'findById'>,
  deps: TenantUrlDeps & Pick<SurfaceOriginDeps, 'tenantDomains'>,
): ((tenantId: string) => Promise<string>) => async (tenantId) => {
  const [found, domains] = await Promise.all([tenants.findById(tenantId), deps.tenantDomains.listByTenant(tenantId)]);
  return tenantOriginUrl({ slug: found?.slug ?? null, customDomain: canonicalTenantDomain(domains)?.domain ?? null }, deps);
};

export type ServerSurfaceLinks = {
  origin: SurfaceLinkResolver;
  unsubscribeBaseUrl(tenantId: string): Promise<string>;
  marketingDashboardUrl(tenantId: string): Promise<string>;
  memberUrl(tenantId: string, tenantSlug: string | null, path: string): Promise<string>;
};

export const createServerSurfaceLinks = (
  tenants: Pick<TenantRepository, 'findById'>,
  surfaceOrigins: SurfaceOriginDeps,
): ServerSurfaceLinks => {
  const origin = createSurfaceLinkResolver(tenants, surfaceOrigins);
  return {
    origin,
    unsubscribeBaseUrl: async (tenantId) => `${await origin(tenantId, 'member')}/u`,
    marketingDashboardUrl: async (tenantId) => `${await origin(tenantId, 'studio')}/panel/marketing`,
    memberUrl: async (tenantId, tenantSlug, path) =>
      new URL(path, await resolveSurfaceOrigin({ id: tenantId, slug: tenantSlug }, 'member', surfaceOrigins)).toString(),
  };
};

const requestHostOrigin = (resolved: RequestTenant, deps: TenantUrlDeps): string | null => {
  const { domain } = resolved;
  if (domain?.kind === 'custom') return domain.verified ? customDomainOrigin(domain.domain, deps) : null;
  if (resolved.source === 'subdomain' || domain?.kind === 'subdomain') {
    return new URL(tenantUrl(resolved.tenant.slug, '/', deps)).origin;
  }
  return null;
};

const servedByRequestHost = async (
  resolved: RequestTenant,
  deps: SurfaceOriginDeps,
): Promise<{ origin: string; surfaces: SurfaceKey[] } | null> => {
  const origin = requestHostOrigin(resolved, deps);
  return origin === null ? null : { origin, surfaces: await surfacesServedBy(resolved.tenant, new URL(origin).host, deps) };
};

export const marketingConfirmationBaseUrl = (tenant: SurfaceTenant, deps: SurfaceOriginDeps): Promise<string> =>
  surfaceUrl(tenant, 'member', '/marketing/confirm', deps);

export const signInLinkOrigin = async (
  resolved: RequestTenant | null,
  deps: SurfaceOriginDeps,
): Promise<string> => {
  if (resolved === null) return deps.appBaseUrl;
  const request = await servedByRequestHost(resolved, deps);
  return request !== null && (request.surfaces.includes('member') || request.surfaces.includes('studio'))
    ? request.origin
    : resolveSurfaceOrigin(resolved.tenant, 'member', deps);
};
