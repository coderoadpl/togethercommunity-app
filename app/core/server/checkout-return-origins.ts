import { err, ok, storefrontExternalOrigin, validation, type AppError, type Result, type TenantSettings } from '#core/domain/index.js';
import type { SurfaceKey } from '#core/domain/surface-domain.js';

import type { TenantDomainRepository, TenantRepository } from './ports.js';
import { resolveSurfaceOrigin, type SurfaceOriginDeps } from './surface-origin.js';

export interface WorkspaceReturnOriginDeps {
  tenants?: Partial<Pick<TenantRepository, 'findById'>> | undefined;
  surfaceOrigins?: SurfaceOriginDeps | undefined;
  tenantDomains?: Pick<TenantDomainRepository, 'findAnyByDomain'> | undefined;
}

const RETURN_SURFACES: readonly SurfaceKey[] = ['storefront', 'checkout'];

const httpsOrigin = (value: string): string | null => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
};

const surfaceReturnOrigins = async (tenantId: string, deps: WorkspaceReturnOriginDeps): Promise<string[]> => {
  const surfaceOrigins = deps.surfaceOrigins;
  const tenants = deps.tenants;
  if (surfaceOrigins === undefined || tenants?.findById === undefined) return [];
  const tenant = await tenants.findById(tenantId);
  if (tenant?.id !== tenantId) return [];
  return Promise.all(RETURN_SURFACES.map((surface) => resolveSurfaceOrigin({ id: tenant.id, slug: tenant.slug }, surface, surfaceOrigins)));
};

const isRegisteredToAnotherWorkspace = async (
  tenantId: string,
  hostname: string,
  tenantDomains: Pick<TenantDomainRepository, 'findAnyByDomain'>,
): Promise<boolean> => {
  const registered = await tenantDomains.findAnyByDomain(hostname);
  return registered !== null && registered.tenantId !== tenantId;
};

export const unclaimedExternalOrigin = async (
  tenantId: string,
  settings: Pick<TenantSettings, 'storefront'> | null,
  tenantDomains: WorkspaceReturnOriginDeps['tenantDomains'],
): Promise<string | null> => {
  const stored = storefrontExternalOrigin(settings?.storefront);
  const origin = stored === null ? null : httpsOrigin(stored);
  if (origin === null || tenantDomains === undefined) return null;
  return await isRegisteredToAnotherWorkspace(tenantId, new URL(origin).hostname, tenantDomains) ? null : origin;
};

export const workspaceReturnOrigins = async (
  tenantId: string,
  settings: Pick<TenantSettings, 'storefront'> | null,
  deps: WorkspaceReturnOriginDeps,
): Promise<string[]> => {
  const candidates = [...await surfaceReturnOrigins(tenantId, deps), await unclaimedExternalOrigin(tenantId, settings, deps.tenantDomains)];
  return [...new Set(candidates.flatMap((candidate) => {
    const origin = candidate === null ? null : httpsOrigin(candidate);
    return origin === null ? [] : [origin];
  }))];
};

export const acceptedCheckoutReturnOrigins = async (
  tenantId: string,
  settings: Pick<TenantSettings, 'storefront' | 'checkoutReturnOrigins'> | null,
  deps: WorkspaceReturnOriginDeps,
): Promise<string[]> => [
  ...new Set([...settings?.checkoutReturnOrigins ?? [], ...await workspaceReturnOrigins(tenantId, settings, deps)]),
];

export interface StorefrontExternalOriginCheckDeps {
  appBaseUrl?: string | undefined;
  baseDomain?: string | undefined;
  tenantDomains?: Pick<TenantDomainRepository, 'findAnyByDomain'> | undefined;
}

const PLATFORM_HOST_MESSAGE = 'The external storefront address must not be on the platform domain';
const FOREIGN_DOMAIN_MESSAGE = 'The external storefront address is registered to another workspace';

const isPlatformHost = (hostname: string, baseDomain: string, appBaseUrl: string): boolean => {
  const platform = baseDomain.toLowerCase();
  return hostname === platform || hostname.endsWith(`.${platform}`) || hostname === new URL(appBaseUrl).hostname.toLowerCase();
};

export const checkStorefrontExternalOrigin = async (
  tenantId: string,
  origin: string | null,
  deps: StorefrontExternalOriginCheckDeps,
): Promise<Result<void, AppError>> => {
  if (origin === null) return ok(undefined);
  const { appBaseUrl, baseDomain, tenantDomains } = deps;
  if (appBaseUrl === undefined || baseDomain === undefined || tenantDomains === undefined) {
    return err(validation('The external storefront address cannot be checked here'));
  }
  const hostname = new URL(origin).hostname;
  if (isPlatformHost(hostname, baseDomain, appBaseUrl)) return err(validation(PLATFORM_HOST_MESSAGE));
  return await isRegisteredToAnotherWorkspace(tenantId, hostname, tenantDomains) ? err(validation(FOREIGN_DOMAIN_MESSAGE)) : ok(undefined);
};
