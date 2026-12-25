import type { Tenant, TenantSettings } from '#core/domain/index.js';
import { STOREFRONT_CART_HOST_PARAM } from '#core/domain/storefront-cart.js';
import { STOREFRONT_CART_PATH } from '#core/domain/storefront-cart-lines.js';
import type { StorefrontAddress } from '#core/domain/storefront-discovery.js';
import type { SurfaceKey } from '#core/domain/surface-domain.js';
import {
  decideSurfacePath,
  effectiveStorefrontMode,
  storefrontCataloguePath,
  storefrontModeDecides,
  type BuiltinStorefrontSwitch,
  type StorefrontDocument,
} from '#core/domain/surface-path.js';

import type { TenantRepository } from '../ports.js';
import { resolveSurfaceOrigin, servedSurfaceOriginOf, studioRecoveryOriginOf, surfacesServedBy, surfaceStateKnowsHost, type SurfaceOriginDeps } from '../surface-origin.js';
import { tenantUrl } from '../tenant-url.js';
import type { ResolvedTenant } from './resolve-tenant.js';

export interface SurfaceDocumentDeps {
  surfaceOrigins: SurfaceOriginDeps;
  builtinStorefront: BuiltinStorefrontSwitch;
  tenants: Pick<TenantRepository, 'findSettings'>;
}

export type SurfaceDocumentAnswer =
  | { kind: 'serve' | 'not_found' }
  | {
    kind: 'storefront';
    document: StorefrontDocument;
    settings: TenantSettings | null;
    cataloguePath: '/' | '/shop';
    cartOrigin: string;
    checkoutOrigin: string;
    memberOrigin: string;
    storefront: StorefrontAddress;
  }
  | { kind: 'redirect'; status: 302; location: string };

const requestedSurfaceHost = (resolved: ResolvedTenant, deps: SurfaceOriginDeps): string =>
  resolved.domain?.kind === 'custom' ? resolved.domain.domain : new URL(tenantUrl(resolved.tenant.slug, '/', deps)).hostname;

const storefrontSwitch = (resolved: ResolvedTenant, deps: SurfaceDocumentDeps): BuiltinStorefrontSwitch =>
  resolved.source === 'tenant-header' ? 'disabled' : deps.builtinStorefront;

const storefrontSettings = async (
  resolved: ResolvedTenant,
  pathAndQuery: string,
  surfaces: readonly SurfaceKey[],
  deps: SurfaceDocumentDeps,
): Promise<TenantSettings | null> =>
  storefrontSwitch(resolved, deps) === 'enabled' && storefrontModeDecides(pathAndQuery, surfaces)
    ? deps.tenants.findSettings(resolved.tenant.id)
    : null;

const cartOnRequestedHost = async (
  resolved: ResolvedTenant,
  pathAndQuery: string,
  host: string,
  deps: SurfaceOriginDeps,
): Promise<string | null> => {
  const queryStart = pathAndQuery.indexOf('?');
  if (queryStart === -1) return null;
  const query = pathAndQuery.slice(queryStart);
  const cartHost = new URLSearchParams(query).get(STOREFRONT_CART_HOST_PARAM);
  if (cartHost === null) return null;
  const cartOrigin = await servedSurfaceOriginOf(resolved.tenant, cartHost, 'storefront', deps);
  if (cartOrigin === null || cartOrigin === await servedSurfaceOriginOf(resolved.tenant, host, 'storefront', deps)) return null;
  const otherParams = query.slice(1).split('&').filter((param) => !new URLSearchParams(`?${param}`).has(STOREFRONT_CART_HOST_PARAM)).join('&');
  return `${cartOrigin}${STOREFRONT_CART_PATH}${otherParams === '' ? '' : `?${otherParams}`}`;
};

const storefrontAddressOf = async (tenant: Tenant, deps: SurfaceOriginDeps): Promise<StorefrontAddress> => {
  const origin = await resolveSurfaceOrigin(tenant, 'storefront', deps);
  return { origin, cataloguePath: storefrontCataloguePath(await surfacesServedBy(tenant, new URL(origin).hostname, deps)) };
};

export const answerSurfaceDocument = async (
  resolved: ResolvedTenant,
  pathAndQuery: string,
  deps: SurfaceDocumentDeps,
): Promise<SurfaceDocumentAnswer> => {
  const host = requestedSurfaceHost(resolved, deps.surfaceOrigins);
  if (!(await surfaceStateKnowsHost(resolved.tenant, host, deps.surfaceOrigins))) return { kind: 'serve' };
  const surfaces = await surfacesServedBy(resolved.tenant, host, deps.surfaceOrigins);
  const settings = await storefrontSettings(resolved, pathAndQuery, surfaces, deps);
  const storefrontMode = effectiveStorefrontMode(storefrontSwitch(resolved, deps), settings?.storefront);
  const decision = decideSurfacePath({ path: pathAndQuery, surfaces, storefrontMode });
  switch (decision.kind) {
    case 'serve':
    case 'home':
    case 'api':
      return { kind: 'serve' };
    case 'not_found':
      return { kind: 'not_found' };
    case 'storefront': {
      const cartLocation = decision.document === 'cart' ? await cartOnRequestedHost(resolved, pathAndQuery, host, deps.surfaceOrigins) : null;
      if (cartLocation !== null) return { kind: 'redirect', status: 302, location: cartLocation };
      const storefront = await storefrontAddressOf(resolved.tenant, deps.surfaceOrigins);
      return {
        kind: 'storefront',
        document: decision.document,
        settings,
        cataloguePath: storefrontCataloguePath(surfaces),
        cartOrigin: await servedSurfaceOriginOf(resolved.tenant, host, 'storefront', deps.surfaceOrigins) ?? storefront.origin,
        checkoutOrigin: await resolveSurfaceOrigin(resolved.tenant, 'checkout', deps.surfaceOrigins),
        memberOrigin: await resolveSurfaceOrigin(resolved.tenant, 'member', deps.surfaceOrigins),
        storefront,
      };
    }
    case 'redirect': {
      const recoveryOrigin = decision.surface === 'studio' ? await studioRecoveryOriginOf(resolved.tenant, host, deps.surfaceOrigins) : null;
      const origin = recoveryOrigin ?? await resolveSurfaceOrigin(resolved.tenant, decision.surface, deps.surfaceOrigins);
      return { kind: 'redirect', status: decision.status, location: `${origin}${decision.path}` };
    }
  }
};

export interface CrawlerHost {
  studioOnly: boolean;
  storefront: StorefrontAddress | null;
}

const servesBuiltinStorefront = async (resolved: ResolvedTenant, surfaces: readonly SurfaceKey[], deps: SurfaceDocumentDeps): Promise<boolean> => {
  const builtinStorefront = storefrontSwitch(resolved, deps);
  if (builtinStorefront !== 'enabled' || !surfaces.includes('storefront')) return false;
  const settings = await deps.tenants.findSettings(resolved.tenant.id);
  return effectiveStorefrontMode(builtinStorefront, settings?.storefront) === 'builtin';
};

export const describeCrawlerHost = async (resolved: ResolvedTenant, deps: SurfaceDocumentDeps): Promise<CrawlerHost> => {
  const { tenant } = resolved;
  const surfaces = await surfacesServedBy(tenant, requestedSurfaceHost(resolved, deps.surfaceOrigins), deps.surfaceOrigins);
  return {
    studioOnly: surfaces.length === 1 && surfaces[0] === 'studio',
    storefront: await servesBuiltinStorefront(resolved, surfaces, deps) ? await storefrontAddressOf(tenant, deps.surfaceOrigins) : null,
  };
};
