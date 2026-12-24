import { decideSurfacePath, type StorefrontDocument, type StorefrontMode } from '#core/domain/surface-path.js';

import { resolveSurfaceOrigin, studioRecoveryOriginOf, surfacesServedBy, surfaceStateKnowsHost, type SurfaceOriginDeps } from '../surface-origin.js';
import { tenantUrl } from '../tenant-url.js';
import type { ResolvedTenant } from './resolve-tenant.js';

export interface SurfaceDocumentDeps {
  surfaceOrigins: SurfaceOriginDeps;
  storefrontMode: StorefrontMode;
}

export type SurfaceDocumentAnswer =
  | { kind: 'serve' | 'not_found' }
  | { kind: 'storefront'; document: StorefrontDocument }
  | { kind: 'redirect'; status: 302; location: string };

const requestedSurfaceHost = (resolved: ResolvedTenant, deps: SurfaceOriginDeps): string =>
  resolved.domain?.kind === 'custom' ? resolved.domain.domain : new URL(tenantUrl(resolved.tenant.slug, '/', deps)).hostname;

export const answerSurfaceDocument = async (
  resolved: ResolvedTenant,
  pathAndQuery: string,
  deps: SurfaceDocumentDeps,
): Promise<SurfaceDocumentAnswer> => {
  const host = requestedSurfaceHost(resolved, deps.surfaceOrigins);
  if (!(await surfaceStateKnowsHost(resolved.tenant, host, deps.surfaceOrigins))) return { kind: 'serve' };
  const surfaces = await surfacesServedBy(resolved.tenant, host, deps.surfaceOrigins);
  const decision = decideSurfacePath({ path: pathAndQuery, surfaces, storefrontMode: deps.storefrontMode });
  switch (decision.kind) {
    case 'serve':
    case 'home':
    case 'api':
      return { kind: 'serve' };
    case 'not_found':
      return { kind: 'not_found' };
    case 'storefront':
      return decision;
    case 'redirect': {
      const recoveryOrigin = decision.surface === 'studio' ? await studioRecoveryOriginOf(resolved.tenant, host, deps.surfaceOrigins) : null;
      const origin = recoveryOrigin ?? await resolveSurfaceOrigin(resolved.tenant, decision.surface, deps.surfaceOrigins);
      return { kind: 'redirect', status: decision.status, location: `${origin}${decision.path}` };
    }
  }
};
