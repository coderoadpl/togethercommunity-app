import {
  err,
  ok,
  tenantNotFound,
  trimTrailing,
  type AppError,
  type Result,
  type Tenant,
  type TenantDomain,
} from '#core/domain/index.js';
import { surfaceHostClass } from '#core/domain/surface-domain.js';

import type { TenantDomainRepository, TenantRepository } from '../ports.js';
import { surfacesServedBy, type SurfaceOriginDeps } from '../surface-origin.js';
import { customDomainOrigin, resolveTenantOrigin, tenantUrl, type TenantOriginDeps } from '../tenant-url.js';

export interface ResolveTenantDeps {
  tenantDomains: TenantDomainRepository;
  tenants: Pick<TenantRepository, 'findById' | 'findBySlug' | 'findSole'>;
  baseDomain: string;
  platformHost: string | null;
  singleTenantMode: boolean;
}

type TenantSource = 'custom-domain' | 'subdomain' | 'tenant-header' | 'single-tenant';

export interface ResolvedTenant {
  tenant: Tenant;
  source: TenantSource;
  domain?: TenantDomain;
}

export const authLinkBaseUrl = async (
  resolved: ResolvedTenant | null,
  routing: TenantOriginDeps,
): Promise<string> => {
  if (resolved === null) return routing.appBaseUrl;
  const { domain } = resolved;
  if (domain?.kind === 'custom') {
    return domain.verified ? customDomainOrigin(domain.domain, routing) : routing.appBaseUrl;
  }
  if (resolved.source === 'subdomain' || domain?.kind === 'subdomain') {
    return new URL(tenantUrl(resolved.tenant.slug, '/', routing)).origin;
  }
  return resolveTenantOrigin(resolved.tenant, routing);
};

/** Matches `normalizeCustomDomain`, so a fully qualified `Host` still finds its row. */
const hostOf = (hostHeader: string): string =>
  trimTrailing(hostHeader.split(':')[0] ?? hostHeader, '.');

const resolvedIfActive = (
  tenant: Tenant,
  source: TenantSource,
  domain?: TenantDomain,
): Result<ResolvedTenant, AppError> =>
  tenant.status === 'active'
    ? ok({ tenant, source, ...(domain === undefined ? {} : { domain }) })
    : err(tenantNotFound());

const tenantNotFoundMessage = (slug: string): string =>
  `No tenant "${slug}" or you do not have access to it`;

export const resolveTenant = async (
  hostHeader: string,
  tenantHeader: string | null,
  deps: ResolveTenantDeps,
): Promise<Result<ResolvedTenant | null, AppError>> => {
  const host = hostOf(hostHeader).toLowerCase();
  if (deps.platformHost !== null && host === deps.platformHost.toLowerCase()) return ok(null);

  const domain = await deps.tenantDomains.findAnyByDomain(host);
  if (domain?.kind === 'custom' && !domain.verified) return err(tenantNotFound());
  if (domain?.verified) {
    const tenant = await deps.tenants.findById(domain.tenantId);
    return tenant
      ? resolvedIfActive(tenant, 'custom-domain', domain)
      : err(tenantNotFound('Tenant domain is not attached'));
  }

  const subdomain = subdomainOf(host, deps.baseDomain);
  const slug = subdomain ?? tenantHeader?.toLowerCase() ?? null;
  if (!slug) {
    if (!deps.singleTenantMode) return ok(null);
    const tenant = await deps.tenants.findSole();
    return tenant ? resolvedIfActive(tenant, 'single-tenant') : ok(null);
  }

  const tenant = await deps.tenants.findBySlug(slug);
  if (!tenant) return err(tenantNotFound(tenantNotFoundMessage(slug)));
  return resolvedIfActive(tenant, subdomain ? 'subdomain' : 'tenant-header');
};

export const servesCustomAccountHost = async (
  host: string,
  deps: ResolveTenantDeps & { surfaceOrigins: SurfaceOriginDeps },
): Promise<boolean> => {
  const resolved = await resolveTenant(host, null, deps);
  if (!resolved.ok || resolved.value?.source !== 'custom-domain' || resolved.value.domain?.kind !== 'custom') return false;
  return surfaceHostClass(await surfacesServedBy(resolved.value.tenant, host, deps.surfaceOrigins)) === 'account';
};

const subdomainOf = (host: string, baseDomain: string): string | null => {
  if (host === baseDomain) return null;
  if (!host.endsWith(`.${baseDomain}`)) return null;
  const sub = host.slice(0, -(baseDomain.length + 1));
  if (sub.includes('.')) return null;
  return sub;
};
