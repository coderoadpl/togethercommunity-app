import type { Context, MiddlewareHandler } from 'hono';

import { TENANT_HEADER } from '#core/contract/index.js';
import { CHECKOUT_TEST_MARKER_COOKIE_NAMES } from '#core/domain/index.js';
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

// hono/cookie trims only spaces and tabs around a cookie's name and value.
const trimCookieWhitespace = (value: string): string => value.replace(/^[ \t]+|[ \t]+$/gu, '');

const cookieName = (cookie: string): string | null => {
  const separator = cookie.indexOf('=');
  return separator === -1 ? null : trimCookieWhitespace(cookie.slice(0, separator));
};

const isCheckoutTestMarker = (cookie: string): boolean => {
  const name = cookieName(cookie);
  return name !== null && CHECKOUT_TEST_MARKER_COOKIE_NAMES.includes(name);
};

const checkoutTestMarkerCookies = (header: string | null): string | null => {
  const kept = (header ?? '').split(';').map(trimCookieWhitespace).filter(isCheckoutTestMarker);
  return kept.length === 0 ? null : kept.join('; ');
};

const replaceResponseHeaders = (c: Context<AppVars>, headers: Headers): void => {
  const response = c.res;
  // Assigning over an existing response merges its Set-Cookie headers back in.
  c.res = undefined;
  c.res = new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

const withoutCredentialHeaders = (c: Context<AppVars>, keepCheckoutTestMarker: boolean): void => {
  const response = c.res;
  if (!hasCredentialResponseHeaders(response)) return;
  const headers = new Headers(response.headers);
  const markers = keepCheckoutTestMarker ? response.headers.getSetCookie().filter(isCheckoutTestMarker) : [];
  for (const name of CREDENTIAL_RESPONSE_HEADERS) headers.delete(name);
  for (const marker of markers) headers.append('set-cookie', marker);
  replaceResponseHeaders(c, headers);
};

const withoutCheckoutTestMarkerCookie = (headers: Headers): void => {
  const parts = (headers.get('cookie') ?? '').split(';');
  if (!parts.some(isCheckoutTestMarker)) return;
  const kept = parts.map(trimCookieWhitespace).filter((part) => part !== '' && !isCheckoutTestMarker(part));
  if (kept.length === 0) headers.delete('cookie');
  else headers.set('cookie', kept.join('; '));
};

const withoutCheckoutTestMarkerSetCookie = (c: Context<AppVars>): void => {
  const cookies = c.res.headers.getSetCookie();
  if (!cookies.some(isCheckoutTestMarker)) return;
  const headers = new Headers(c.res.headers);
  headers.delete('set-cookie');
  for (const cookie of cookies.filter((value) => !isCheckoutTestMarker(value))) headers.append('set-cookie', cookie);
  replaceResponseHeaders(c, headers);
};

const strippedRequestHeaders = (hostClass: RouteHostClass): string[] =>
  hostClass === 'platform' ? ['cookie'] : ['cookie', 'authorization'];

export const hostClassGuard = (
  deps: HostClassDeps,
  notFound: (c: Context<AppVars>) => Response,
): MiddlewareHandler<AppVars> => async (c, next) => {
  const hostClass = routeHostClass(c.req.method, c.req.path) ?? 'account';
  const audienceOfHost = () => hostAudience(c.req.header('host') ?? '', c.req.header(TENANT_HEADER) ?? null, deps);
  const serveWithoutCredentials = async (audience: HostAudience) => {
    const marker = audience.checkout ? checkoutTestMarkerCookies(c.req.raw.headers.get('cookie')) : null;
    for (const name of strippedRequestHeaders(hostClass)) c.req.raw.headers.delete(name);
    if (marker !== null) c.req.raw.headers.set('cookie', marker);
    await next();
    withoutCredentialHeaders(c, audience.checkout);
  };
  const serveAccount = async (audience: HostAudience) => {
    if (audience.checkout) return next();
    withoutCheckoutTestMarkerCookie(c.req.raw.headers);
    await next();
    withoutCheckoutTestMarkerSetCookie(c);
  };

  if (hostClass === 'account' || hostClass === 'checkout') {
    const audience = await audienceOfHost();
    if (hostClass === 'checkout' && !audience.checkout) return notFound(c);
    if (audience.account) return serveAccount(audience);
    if (hostClass === 'account') return notFound(c);
    return serveWithoutCredentials(audience);
  }

  const audienceOrPublic = () => audienceOfHost().catch((): HostAudience => NO_SURFACE);
  if (strippedRequestHeaders(hostClass).some((name) => c.req.raw.headers.has(name))) {
    const audience = await audienceOrPublic();
    if (audience.account) return serveAccount(audience);
    return serveWithoutCredentials(audience);
  }
  await next();
  if (!hasCredentialResponseHeaders(c.res)) return;
  const audience = await audienceOrPublic();
  if (!audience.account) withoutCredentialHeaders(c, audience.checkout);
  else if (!audience.checkout) withoutCheckoutTestMarkerSetCookie(c);
};
