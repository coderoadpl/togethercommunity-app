import { createContext, useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { surfaceHostClass, surfaceKeySchema, type SurfaceKey } from '#core/domain/surface-domain.js';
import { decideSurfacePath } from '#core/domain/surface-path.js';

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

export const useHostSession = ({ enabled }: { enabled: boolean }) => {
  const accountHost = isAccountHost(useHostSurfaces());
  const session = useQuery({ ...actions.me, enabled: enabled && accountHost });
  return { data: accountHost ? session.data : undefined, pending: accountHost && session.isPending, checked: accountHost };
};
