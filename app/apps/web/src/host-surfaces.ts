import { createContext, useCallback, useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { surfaceHostClass, surfaceKeySchema, type PublicSurfaceMap, type SurfaceKey } from '#core/domain/surface-domain.js';
import { decideSurfacePath, storefrontProductPath } from '#core/domain/surface-path.js';
import { webAddress } from '#core/domain/web-address.js';

import { actions } from './api.js';

export type HostSurfaces = readonly SurfaceKey[];

export const EVERY_SURFACE: HostSurfaces = surfaceKeySchema.options;

export const hostSurfacesSchema = surfaceKeySchema.array().readonly();

export const hostServesPath = (surfaces: HostSurfaces, path: string): boolean => {
  const { kind } = decideSurfacePath({ path, surfaces, storefrontMode: 'off' });
  return kind === 'serve' || kind === 'home';
};

export const hostRootRedirect = (surfaces: HostSurfaces): string | null => {
  const decision = decideSurfacePath({ path: '/', surfaces, storefrontMode: 'off' });
  return decision.kind === 'redirect' && surfaces.includes(decision.surface) ? decision.path : null;
};

const declaredPath = ({ options }: { options: object }): string =>
  'path' in options && typeof options.path === 'string' ? options.path : '';

export const servedRoutes = (surfaces: HostSurfaces) =>
  <TRoute extends { options: object }>(base: string, routes: readonly TRoute[]): TRoute[] =>
    routes.filter((route) => hostServesPath(surfaces, `${base}${declaredPath(route)}`.replaceAll(/\$\w+/gu, 'sample')));

export const isAccountHost = (surfaces: HostSurfaces): boolean => surfaceHostClass(surfaces) === 'account';

export const HostSurfacesContext = createContext<HostSurfaces>(EVERY_SURFACE);

export const useHostSurfaces = (): HostSurfaces => useContext(HostSurfacesContext);

export type HostSurfaceOrigins = PublicSurfaceMap['origins'];

export const HostSurfaceOriginsContext = createContext<HostSurfaceOrigins | null>(null);

export type HostStorefront = PublicSurfaceMap['storefront'];

export const HostStorefrontContext = createContext<HostStorefront>(undefined);

const SITE_PATH = /^\/(?![/\\])[^\t\n\r]*$/u;

const absoluteLink = (origin: string, path: string): string | null => {
  const target = new URL(path, origin);
  return target.origin === new URL(origin).origin ? target.href : null;
};

export const surfaceLink = (surfaces: HostSurfaces, origins: HostSurfaceOrigins | null, path: string): string | null => {
  if (!SITE_PATH.test(path)) return null;
  const decision = decideSurfacePath({ path, surfaces, storefrontMode: 'off' });
  if (decision.kind === 'serve' || decision.kind === 'home') return path;
  if (decision.kind !== 'redirect') return null;
  if (surfaces.includes(decision.surface)) return path;
  const origin = origins?.[decision.surface];
  return origin === undefined ? null : absoluteLink(origin, path);
};

export const useSurfaceLink = (): ((path: string) => string | null) => {
  const surfaces = useHostSurfaces();
  const origins = useContext(HostSurfaceOriginsContext);
  return useCallback((path: string) => surfaceLink(surfaces, origins, path), [surfaces, origins]);
};

export type StorefrontTarget = { kind: 'catalogue' } | { kind: 'product'; slug: string } | { kind: 'bundle' };

export const storefrontLink = (
  storefront: HostStorefront,
  origins: HostSurfaceOrigins | null,
  target: StorefrontTarget,
): string | null => {
  if (storefront?.mode === 'external') return webAddress(storefront.externalOrigin);
  const origin = origins?.storefront;
  if (storefront === undefined || origin === undefined) return null;
  switch (target.kind) {
    case 'catalogue': return absoluteLink(origin, '/shop');
    case 'product': return absoluteLink(origin, storefrontProductPath(target.slug));
    case 'bundle': return null;
  }
};

export const useStorefrontLink = (): ((target: StorefrontTarget) => string | null) => {
  const storefront = useContext(HostStorefrontContext);
  const origins = useContext(HostSurfaceOriginsContext);
  return useCallback((target: StorefrontTarget) => storefrontLink(storefront, origins, target), [storefront, origins]);
};

export const useSurfaceNavigate = (): ((path: string, options?: { replace?: boolean }) => void) => {
  const navigate = useNavigate();
  const link = useSurfaceLink();
  return useCallback((path: string, { replace = false }: { replace?: boolean } = {}) => {
    const target = link(path);
    if (target === path) void navigate({ href: path, replace });
    else if (target !== null) window.location[replace ? 'replace' : 'assign'](target);
  }, [link, navigate]);
};

export const useHostSession = ({ enabled }: { enabled: boolean }) => {
  const accountHost = isAccountHost(useHostSurfaces());
  const session = useQuery({ ...actions.me, enabled: enabled && accountHost });
  return { data: accountHost ? session.data : undefined, pending: accountHost && session.isPending };
};
