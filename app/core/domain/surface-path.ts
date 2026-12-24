import { STOREFRONT_CART_PATH } from './storefront-cart-lines.js';
import { STOREFRONT_IMAGE_ROOT } from './storefront-image.js';
import type { StorefrontSetting } from './storefront-setting.js';
import { surfaceHostClass, type SurfaceKey } from './surface-domain.js';

export type SurfacePathOwner = SurfaceKey | 'account' | 'root' | 'offer' | 'api' | 'shared' | 'unknown' | 'unresolvable';

export type EffectiveStorefrontMode = 'off' | 'builtin' | 'external';

export type BuiltinStorefrontSwitch = 'enabled' | 'disabled';

// The guard's external branch does not redirect to the stored external address yet, so an external workspace keeps the answers of a deployment without the storefront.
export const effectiveStorefrontMode = (
  deployment: BuiltinStorefrontSwitch,
  setting: StorefrontSetting | undefined,
): EffectiveStorefrontMode => deployment === 'enabled' && (setting?.mode ?? 'builtin') === 'builtin' ? 'builtin' : 'off';

const memberRoots = ['start', 'search', 'my', 'account', 'notifications', 'messages', 'community', 'survey', 'register', 'confirm-email-change'];
const sharedRoots = ['assets', 'legal', 'marketing', 'u', 'link', 'courses', '.well-known'];
const sharedFiles = ['robots.txt', 'sitemap.xml', 'manifest.webmanifest'];
const signInPaths = ['/login', '/forgot-password', '/reset-password'];
const MAX_DECODE_PASSES = 3;

const splitPath = (path: string): { pathname: string; query: string } => {
  const queryStart = path.search(/[?#]/u);
  return queryStart === -1
    ? { pathname: path, query: '' }
    : { pathname: path.slice(0, queryStart), query: path.slice(queryStart) };
};

const asciiEscape = /%([0-7][0-9a-f])/giu;
const escapeRun = /(?:%[0-9a-f]{2})+/giu;

const decodedEscapeRun = (run: string): string => {
  try {
    return decodeURIComponent(run);
  } catch {
    return run.replaceAll(asciiEscape, (_escape, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  }
};

const decodeRepeatedly = (value: string): string => {
  let decoded = value;
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass += 1) {
    const next = decoded.replaceAll(escapeRun, decodedEscapeRun);
    if (next === decoded) return decoded;
    decoded = next;
  }
  return decoded;
};

const singleDotSegment = /^(?:\.|%2e)$/iu;
const doubleDotSegment = /^(?:\.|%2e){2}$/iu;

const withUrlDotSegmentsResolved = (pathname: string): string => {
  const segments: string[] = [];
  for (const segment of pathname.split(/[\\/]/u)) {
    if (doubleDotSegment.test(segment)) segments.pop();
    else if (!singleDotSegment.test(segment)) segments.push(segment);
  }
  return segments.join('/');
};

const surfaceClassificationPath = (pathname: string): string | null => {
  const segments = decodeRepeatedly(withUrlDotSegmentsResolved(pathname)).replaceAll('\\', '/').toLowerCase().split('/')
    .filter((segment) => segment !== '' && segment !== '.');
  return segments.includes('..') ? null : `/${segments.join('/')}`;
};

const PRODUCT_PATH = /^\/p\/([^/]+)$/u;

export const storefrontProductSlug = (path: string): string | null =>
  PRODUCT_PATH.exec(surfaceClassificationPath(splitPath(path).pathname) ?? '')?.[1] ?? null;

const classifiedOwner = (pathname: string | null): SurfacePathOwner => {
  if (pathname === null) return 'unresolvable';
  const root = pathname.split('/')[1] ?? '';
  if (pathname === '/') return 'root';
  if (root === 'panel') return 'studio';
  if (memberRoots.includes(root)) return 'member';
  if (signInPaths.includes(pathname)) return 'account';
  if (root === 'shop' || root === 'p' || root === 'cart' || pathname === '/brand.css') return 'storefront';
  if (root === 'checkout') return 'checkout';
  if (root === 'offer') return 'offer';
  if (root === 'api') return 'api';
  if (sharedRoots.includes(root) || sharedFiles.includes(pathname.slice(1))) return 'shared';
  if (/\.[a-z0-9]+$/iu.test(pathname)) return 'shared';
  return 'unknown';
};

export const surfacePathOwner = (path: string, storedRedirect = false): SurfacePathOwner =>
  storedRedirect ? 'shared' : classifiedOwner(surfaceClassificationPath(splitPath(path).pathname));

export const storefrontCataloguePath = (surfaces: readonly SurfaceKey[]): '/' | '/shop' =>
  surfaces.includes('member') ? '/shop' : '/';

export const storefrontProductPath = (slug: string): string => `/p/${encodeURIComponent(slug)}`;

export type StorefrontDocument = 'catalogue' | 'product' | 'cart' | 'storefront' | 'offer_page' | 'stylesheet' | 'image';

export type SurfacePathDecision =
  | { kind: 'serve' | 'home' | 'api' | 'not_found' }
  | { kind: 'storefront'; document: StorefrontDocument }
  | { kind: 'redirect'; status: 302; surface: SurfaceKey; path: string };

const redirect = (surface: SurfaceKey, path: string): SurfacePathDecision => ({ kind: 'redirect', status: 302, surface, path });
const storefront = (document: StorefrontDocument): SurfacePathDecision => ({ kind: 'storefront', document });

export const decideSurfacePath = (input: {
  path: string;
  surfaces: readonly SurfaceKey[];
  storefrontMode: EffectiveStorefrontMode;
  storedRedirect?: boolean;
}): SurfacePathDecision => {
  const { path, surfaces, storefrontMode } = input;
  const builtin = storefrontMode === 'builtin';
  const { pathname: rawPathname, query } = splitPath(path);
  const pathname = surfaceClassificationPath(rawPathname);
  const owner = input.storedRedirect === true ? 'shared' : classifiedOwner(pathname);
  if (owner === 'shared' || owner === 'unknown') return { kind: 'serve' };
  if (owner === 'unresolvable') return { kind: 'not_found' };
  if (owner === 'api') return { kind: 'api' };
  if (owner === 'root') {
    if (surfaces.includes('member')) return { kind: 'home' };
    if (surfaces.includes('storefront')) return builtin ? storefront('catalogue') : { kind: 'not_found' };
    if (surfaces.includes('studio')) return redirect('studio', `/panel${query}`);
    if (surfaces.includes('checkout')) return redirect(storefrontMode === 'off' ? 'member' : 'storefront', path);
    return { kind: 'not_found' };
  }
  if (owner === 'account') return surfaceHostClass(surfaces) === 'account' ? { kind: 'serve' } : redirect('member', path);
  const surface = owner === 'offer' ? (surfaces.includes('checkout') || !builtin ? 'checkout' : 'storefront') : owner;
  if (surface === 'storefront' && !builtin) return { kind: 'not_found' };
  if (surface === 'studio' && surfaceHostClass(surfaces) === 'public') return { kind: 'not_found' };
  if (!surfaces.includes(surface)) return redirect(surface, path);
  if (owner === 'offer') return surface === 'storefront' ? storefront('offer_page') : { kind: 'serve' };
  if (surface !== 'storefront') return { kind: 'serve' };
  if (pathname === '/brand.css') return storefront('stylesheet');
  if (pathname?.startsWith(STOREFRONT_IMAGE_ROOT)) return storefront('image');
  if (storefrontProductSlug(path) !== null) return storefront('product');
  if (pathname === STOREFRONT_CART_PATH) return storefront('cart');
  if (pathname !== '/shop') return storefront('storefront');
  return surfaces.includes('member') ? storefront('catalogue') : redirect('storefront', `/${query}`);
};

export const storefrontModeDecides = (path: string, surfaces: readonly SurfaceKey[]): boolean => {
  const decisionWith = (storefrontMode: EffectiveStorefrontMode) => JSON.stringify(decideSurfacePath({ path, surfaces, storefrontMode }));
  return decisionWith('builtin') !== decisionWith('off');
};
