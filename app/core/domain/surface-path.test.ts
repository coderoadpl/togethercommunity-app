import { describe, expect, it } from 'vitest';

import { surfaceKeySchema, type SurfaceKey } from './surface-domain.js';
import { decideSurfacePath, surfacePathOwner, type SurfacePathOwner } from './surface-path.js';

const all = surfaceKeySchema.options;

describe('path ownership (PRD 4.4)', () => {
  it.each<{ owner: SurfacePathOwner; paths: string[] }>([
    { owner: 'studio', paths: ['/panel', '/panel/sales/one'] },
    { owner: 'member', paths: ['/start', '/search', '/my', '/my/courses/one/lessons/two', '/my/products', '/my/course/one', '/account', '/notifications', '/messages', '/messages/one', '/community', '/community/one/posts/two', '/community/one/events/two', '/survey/one', '/register'] },
    { owner: 'account', paths: ['/login', '/forgot-password', '/reset-password'] },
    { owner: 'storefront', paths: ['/shop', '/p/one', '/cart', '/brand.css'] },
    { owner: 'checkout', paths: ['/checkout/one', '/checkout/cart/pay'] },
    { owner: 'offer', paths: ['/offer/one'] },
    { owner: 'root', paths: ['/'] },
    { owner: 'api', paths: ['/api/public/offer', '/api/health'] },
    { owner: 'shared', paths: ['/assets/one.png', '/favicon.ico', '/legal/terms', '/marketing/confirm', '/u/one', '/link/one', '/courses/one', '/robots.txt', '/sitemap.xml', '/manifest.webmanifest', '/.well-known/together-domain-check'] },
    { owner: 'unknown', paths: ['/panelist', '/shopping', '/other'] },
  ])('$owner', ({ owner, paths }) => {
    for (const path of paths) expect(surfacePathOwner(`${path}?campaign=one`)).toBe(owner);
  });

  it.each<SurfaceKey[]>([['studio'], ['member'], ['storefront'], ['checkout'], all])('keeps shared paths and stored redirects on %j', (...surfaces) => {
    for (const path of ['/assets/a.js', '/legal/terms', '/marketing/confirm', '/u/one', '/link/one', '/courses/one', '/robots.txt', '/sitemap.xml', '/manifest.webmanifest', '/.well-known/check']) {
      expect(decideSurfacePath({ path, surfaces, storefrontEnabled: false })).toEqual({ kind: 'serve' });
    }
    expect(decideSurfacePath({ path: '/p/old', surfaces, storefrontEnabled: false, storedRedirect: true })).toEqual({ kind: 'serve' });
  });

  it.each<{ surfaces: SurfaceKey[]; enabled: boolean; external?: boolean; expected: object }>([
    { surfaces: all, enabled: true, expected: { kind: 'home' } },
    { surfaces: ['member'], enabled: false, expected: { kind: 'home' } },
    { surfaces: ['storefront', 'checkout'], enabled: true, expected: { kind: 'catalogue' } },
    { surfaces: ['storefront'], enabled: false, expected: { kind: 'not_found' } },
    { surfaces: ['studio'], enabled: true, expected: { kind: 'redirect', status: 302, surface: 'studio', path: '/panel?campaign=one' } },
    { surfaces: ['checkout'], enabled: true, expected: { kind: 'redirect', status: 302, surface: 'storefront', path: '/?campaign=one' } },
    { surfaces: ['checkout'], enabled: false, external: true, expected: { kind: 'redirect', status: 302, surface: 'storefront', path: '/?campaign=one' } },
    { surfaces: ['checkout'], enabled: false, expected: { kind: 'redirect', status: 302, surface: 'member', path: '/?campaign=one' } },
    { surfaces: [], enabled: true, expected: { kind: 'not_found' } },
  ])('root on $surfaces', ({ surfaces, enabled, external, expected }) => {
    expect(decideSurfacePath({ path: '/?campaign=one', surfaces, storefrontEnabled: enabled, externalStorefront: external ?? false })).toEqual(expected);
  });

  it('lets API route classes decide API access', () => {
    expect(decideSurfacePath({ path: '/api/public/offer', surfaces: ['checkout'], storefrontEnabled: false })).toEqual({ kind: 'api' });
  });

  it('chooses Checkout for an offer on a Checkout host, including external mode', () => {
    expect(decideSurfacePath({ path: '/offer/one', surfaces: ['checkout'], storefrontEnabled: false })).toEqual({ kind: 'serve' });
    expect(decideSurfacePath({ path: '/offer/one', surfaces: ['member'], storefrontEnabled: false })).toEqual({ kind: 'redirect', status: 302, surface: 'checkout', path: '/offer/one' });
    expect(decideSurfacePath({ path: '/offer/one', surfaces: ['storefront'], storefrontEnabled: true })).toEqual({ kind: 'serve' });
    expect(decideSurfacePath({ path: '/offer/one', surfaces: ['member'], storefrontEnabled: true })).toEqual({ kind: 'redirect', status: 302, surface: 'storefront', path: '/offer/one' });
  });

  it('keeps the catalogue at the dedicated storefront root', () => {
    expect(decideSurfacePath({ path: '/shop?campaign=one', surfaces: ['storefront'], storefrontEnabled: true })).toEqual({ kind: 'redirect', status: 302, surface: 'storefront', path: '/?campaign=one' });
    expect(decideSurfacePath({ path: '/shop', surfaces: all, storefrontEnabled: true })).toEqual({ kind: 'serve' });
  });
});

describe('wrong-host answers (PRD 4.5)', () => {
  it.each<{ path: string; surfaces: SurfaceKey[]; enabled: boolean; expected: object }>([
    { path: '/panel/sales', surfaces: ['storefront', 'checkout'], enabled: true, expected: { kind: 'not_found' } },
    { path: '/panel/sales', surfaces: ['member'], enabled: true, expected: { kind: 'redirect', status: 302, surface: 'studio', path: '/panel/sales?q=one' } },
    ...['/my/courses/one', '/survey/one', '/register', '/login', '/forgot-password', '/reset-password'].map((path) => ({ path, surfaces: surfaceKeySchema.array().parse(['checkout']), enabled: true, expected: { kind: 'redirect', status: 302, surface: 'member', path: `${path}?q=one` } })),
    ...['/shop', '/p/one', '/cart', '/brand.css'].map((path) => ({ path, surfaces: surfaceKeySchema.array().parse(['member']), enabled: true, expected: { kind: 'redirect', status: 302, surface: 'storefront', path: `${path}?q=one` } })),
    ...all.map((surface) => ({ path: '/p/one', surfaces: [surface], enabled: false, expected: { kind: 'not_found' } })),
    { path: '/checkout/cart/pay', surfaces: ['member'], enabled: true, expected: { kind: 'redirect', status: 302, surface: 'checkout', path: '/checkout/cart/pay?q=one' } },
  ])('$path on $surfaces, storefront=$enabled', ({ path, surfaces, enabled, expected }) => {
    expect(decideSurfacePath({ path: `${path}?q=one`, surfaces, storefrontEnabled: enabled })).toEqual(expected);
  });

  it.each<SurfaceKey[]>([['studio'], ['member']])('serves sign-in on account host %j', (...surfaces) => {
    expect(decideSurfacePath({ path: '/login', surfaces, storefrontEnabled: true })).toEqual({ kind: 'serve' });
  });
});
