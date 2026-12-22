import { surfaceHostClass, type SurfaceKey } from './surface-domain.js';

export type SurfacePathOwner = SurfaceKey | 'account' | 'root' | 'offer' | 'api' | 'shared' | 'unknown';

const memberRoots = ['start', 'search', 'my', 'account', 'notifications', 'messages', 'community', 'survey', 'register'];
const sharedRoots = ['assets', 'legal', 'marketing', 'u', 'link', 'courses', '.well-known'];
const sharedFiles = ['robots.txt', 'sitemap.xml', 'manifest.webmanifest'];
const signInPaths = ['/login', '/forgot-password', '/reset-password'];

export const surfacePathOwner = (path: string, storedRedirect = false): SurfacePathOwner => {
  if (storedRedirect) return 'shared';
  const pathname = path.split(/[?#]/)[0] ?? '';
  const root = pathname.split('/')[1] ?? '';
  if (pathname === '/') return 'root';
  if (root === 'panel') return 'studio';
  if (memberRoots.includes(root)) return 'member';
  if (signInPaths.includes(pathname.replace(/\/$/, ''))) return 'account';
  if (root === 'shop' || root === 'p' || root === 'cart' || pathname === '/brand.css') return 'storefront';
  if (root === 'checkout') return 'checkout';
  if (root === 'offer') return 'offer';
  if (root === 'api') return 'api';
  if (sharedRoots.includes(root) || sharedFiles.includes(pathname.slice(1))) return 'shared';
  if (/\.[a-z0-9]+$/i.test(pathname)) return 'shared';
  return 'unknown';
};

export type SurfacePathDecision =
  | { kind: 'serve' | 'home' | 'catalogue' | 'api' | 'not_found' }
  | { kind: 'redirect'; status: 302; surface: SurfaceKey; path: string };

const redirect = (surface: SurfaceKey, path: string): SurfacePathDecision =>
  ({ kind: 'redirect', status: 302, surface, path });

export const decideSurfacePath = (input: {
  path: string;
  surfaces: readonly SurfaceKey[];
  storefrontEnabled: boolean;
  externalStorefront?: boolean;
  storedRedirect?: boolean;
}): SurfacePathDecision => {
  const { path, surfaces, storefrontEnabled } = input;
  const owner = surfacePathOwner(path, input.storedRedirect);
  if (owner === 'shared') return { kind: 'serve' };
  if (owner === 'unknown') return { kind: 'not_found' };
  if (owner === 'api') return { kind: 'api' };
  if (owner === 'root') {
    if (surfaces.includes('member')) return { kind: 'home' };
    if (surfaces.includes('storefront')) return { kind: storefrontEnabled ? 'catalogue' : 'not_found' };
    if (surfaces.includes('studio')) return redirect('studio', `/panel${path.slice(1)}`);
    if (surfaces.includes('checkout')) {
      return redirect(storefrontEnabled || input.externalStorefront ? 'storefront' : 'member', path);
    }
    return { kind: 'not_found' };
  }
  if (owner === 'account') {
    return surfaceHostClass(surfaces) === 'account' ? { kind: 'serve' } : redirect('member', path);
  }
  const surface = owner === 'offer'
    ? (surfaces.includes('checkout') || !storefrontEnabled ? 'checkout' : 'storefront')
    : owner;
  if (surface === 'storefront' && !storefrontEnabled) return { kind: 'not_found' };
  if (surface === 'studio' && surfaceHostClass(surfaces) === 'public') return { kind: 'not_found' };
  if (!surfaces.includes(surface)) return redirect(surface, path);
  if (surface === 'storefront' && path.split(/[?#]/)[0] === '/shop' && !surfaces.includes('member')) {
    return redirect('storefront', `/${path.slice('/shop'.length)}`);
  }
  return { kind: 'serve' };
};
