import type { TenantSettings } from '#core/domain/index.js';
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
import { resolveSurfaceOrigin, studioRecoveryOriginOf, surfacesServedBy, surfaceStateKnowsHost, type SurfaceOriginDeps } from '../surface-origin.js';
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
    storefrontOrigin: string;
    checkoutOrigin: string;
    memberOrigin: string;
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
    case 'storefront':
      return {
        kind: 'storefront',
        document: decision.document,
        settings,
        cataloguePath: storefrontCataloguePath(surfaces),
        storefrontOrigin: await resolveSurfaceOrigin(resolved.tenant, 'storefront', deps.surfaceOrigins),
        checkoutOrigin: await resolveSurfaceOrigin(resolved.tenant, 'checkout', deps.surfaceOrigins),
        memberOrigin: await resolveSurfaceOrigin(resolved.tenant, 'member', deps.surfaceOrigins),
      };
    case 'redirect': {
      const recoveryOrigin = decision.surface === 'studio' ? await studioRecoveryOriginOf(resolved.tenant, host, deps.surfaceOrigins) : null;
      const origin = recoveryOrigin ?? await resolveSurfaceOrigin(resolved.tenant, decision.surface, deps.surfaceOrigins);
      return { kind: 'redirect', status: decision.status, location: `${origin}${decision.path}` };
    }
  }
};
