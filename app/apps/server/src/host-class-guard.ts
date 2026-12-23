import type { Context, MiddlewareHandler } from 'hono';

import { TENANT_HEADER } from '#core/contract/index.js';
import { resolveTenant, surfacesServedBy, type ResolveTenantDeps, type SurfaceOriginDeps } from '#core/server/index.js';

import type { AppVars } from './app-vars.js';
import { routeHostClass, type RouteHostClass } from './route-host-class.js';

export type HostClassDeps = ResolveTenantDeps & { surfaceOrigins: SurfaceOriginDeps };
export type HostAudience = { account: boolean; checkout: boolean };

const EVERY_SURFACE: HostAudience = { account: true, checkout: true };
const NO_SURFACE: HostAudience = { account: false, checkout: false };
const CREDENTIAL_RESPONSE_HEADERS = ['set-cookie', 'set-auth-token'];

export const hostAudience = async (host: string, tenantHeader: string | null, deps: HostClassDeps): Promise<HostAudience> => {
  const resolved = await resolveTenant(host, tenantHeader, deps);
  if (!resolved.ok || resolved.value === null || resolved.value.domain?.kind !== 'custom') return EVERY_SURFACE;
  const surfaces = await surfacesServedBy(resolved.value.tenant, host, deps.surfaceOrigins);
  return {
    account: surfaces.includes('studio') || surfaces.includes('member'),
    checkout: surfaces.includes('checkout'),
  };
};

const hasCredentialResponseHeaders = (response: Response): boolean =>
  CREDENTIAL_RESPONSE_HEADERS.some((name) => response.headers.has(name));

const withoutCredentialHeaders = (c: Context<AppVars>): void => {
  const response = c.res;
  if (!hasCredentialResponseHeaders(response)) return;
  const headers = new Headers(response.headers);
  for (const name of CREDENTIAL_RESPONSE_HEADERS) headers.delete(name);
  // Assigning over an existing response merges its Set-Cookie headers back in.
  c.res = undefined;
  c.res = new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

const strippedRequestHeaders = (hostClass: RouteHostClass): string[] =>
  hostClass === 'platform' ? ['cookie'] : ['cookie', 'authorization'];

export const hostClassGuard = (
  deps: HostClassDeps,
  notFound: (c: Context<AppVars>) => Response,
): MiddlewareHandler<AppVars> => async (c, next) => {
  const hostClass = routeHostClass(c.req.method, c.req.path) ?? 'account';
  const audienceOfHost = () => hostAudience(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
  const serveWithoutCredentials = async () => {
    for (const name of strippedRequestHeaders(hostClass)) c.req.raw.headers.delete(name);
    await next();
    withoutCredentialHeaders(c);
  };

  if (hostClass === 'account' || hostClass === 'checkout') {
    const audience = await audienceOfHost();
    if (hostClass === 'checkout' && !audience.checkout) return notFound(c);
    if (audience.account) return next();
    if (hostClass === 'account') return notFound(c);
    return serveWithoutCredentials();
  }

  const audienceOrPublic = () => audienceOfHost().catch((): HostAudience => NO_SURFACE);
  if (strippedRequestHeaders(hostClass).some((name) => c.req.raw.headers.has(name))) {
    if ((await audienceOrPublic()).account) return next();
    return serveWithoutCredentials();
  }
  await next();
  if (hasCredentialResponseHeaders(c.res) && !(await audienceOrPublic()).account) withoutCredentialHeaders(c);
};
