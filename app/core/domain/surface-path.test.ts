import { describe, expect, it } from 'vitest';

import { surfaceKeySchema, type SurfaceKey } from './surface-domain.js';
import type { StorefrontSetting } from './storefront-setting.js';
import { decideSurfacePath, effectiveStorefrontMode, storefrontModeDecides, storefrontProductPath, storefrontProductSlug, surfacePathOwner, type BuiltinStorefrontSwitch, type EffectiveStorefrontMode, type SurfacePathOwner } from './surface-path.js';

const all = surfaceKeySchema.options;
const builtinMode: EffectiveStorefrontMode = 'builtin';
const offMode: EffectiveStorefrontMode = 'off';
const externalMode: EffectiveStorefrontMode = 'external';

describe('product page address', () => {
  it('is a Storefront path with the slug as one segment', () => {
    expect(storefrontProductPath('desk-stand')).toBe('/p/desk-stand');
    expect(storefrontProductPath('a/b?c')).toBe('/p/a%2Fb%3Fc');
    expect(surfacePathOwner(storefrontProductPath('desk-stand'))).toBe('storefront');
  });
});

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
      expect(decideSurfacePath({ path, surfaces, storefrontMode: 'off' })).toEqual({ kind: 'serve' });
    }
    expect(decideSurfacePath({ path: '/p/old', surfaces, storefrontMode: 'off', storedRedirect: true })).toEqual({ kind: 'serve' });
  });

  it.each<{ surfaces: SurfaceKey[]; mode: EffectiveStorefrontMode; expected: object }>([
    { surfaces: all, mode: 'builtin', expected: { kind: 'home' } },
    { surfaces: ['member'], mode: 'off', expected: { kind: 'home' } },
    { surfaces: ['storefront', 'checkout'], mode: 'builtin', expected: { kind: 'storefront', document: 'catalogue' } },
    { surfaces: ['storefront'], mode: 'off', expected: { kind: 'not_found' } },
    { surfaces: ['storefront'], mode: 'external', expected: { kind: 'not_found' } },
    { surfaces: ['studio'], mode: 'builtin', expected: { kind: 'redirect', status: 302, surface: 'studio', path: '/panel?campaign=one' } },
    { surfaces: ['checkout'], mode: 'builtin', expected: { kind: 'redirect', status: 302, surface: 'storefront', path: '/?campaign=one' } },
    { surfaces: ['checkout'], mode: 'external', expected: { kind: 'redirect', status: 302, surface: 'storefront', path: '/?campaign=one' } },
    { surfaces: ['checkout'], mode: 'off', expected: { kind: 'redirect', status: 302, surface: 'member', path: '/?campaign=one' } },
    { surfaces: [], mode: 'builtin', expected: { kind: 'not_found' } },
  ])('root on $surfaces, storefront $mode', ({ surfaces, mode, expected }) => {
    expect(decideSurfacePath({ path: '/?campaign=one', surfaces, storefrontMode: mode })).toEqual(expected);
  });

  it('lets API route classes decide API access', () => {
    expect(decideSurfacePath({ path: '/api/public/offer', surfaces: ['checkout'], storefrontMode: 'off' })).toEqual({ kind: 'api' });
  });

  it('chooses Checkout for an offer on a Checkout host, including external mode', () => {
    expect(decideSurfacePath({ path: '/offer/one', surfaces: ['checkout'], storefrontMode: 'off' })).toEqual({ kind: 'serve' });
    expect(decideSurfacePath({ path: '/offer/one', surfaces: ['member'], storefrontMode: 'off' })).toEqual({ kind: 'redirect', status: 302, surface: 'checkout', path: '/offer/one' });
    expect(decideSurfacePath({ path: '/offer/one', surfaces: ['storefront'], storefrontMode: 'builtin' })).toEqual({ kind: 'storefront', document: 'offer_page' });
    expect(decideSurfacePath({ path: '/offer/one', surfaces: ['storefront', 'checkout'], storefrontMode: 'builtin' })).toEqual({ kind: 'serve' });
    expect(decideSurfacePath({ path: '/offer/one', surfaces: ['storefront'], storefrontMode: 'external' })).toEqual({ kind: 'redirect', status: 302, surface: 'checkout', path: '/offer/one' });
    expect(decideSurfacePath({ path: '/offer/one', surfaces: ['member'], storefrontMode: 'builtin' })).toEqual({ kind: 'redirect', status: 302, surface: 'storefront', path: '/offer/one' });
  });

  it('keeps the catalogue at the dedicated storefront root', () => {
    expect(decideSurfacePath({ path: '/shop?campaign=one', surfaces: ['storefront'], storefrontMode: 'builtin' })).toEqual({ kind: 'redirect', status: 302, surface: 'storefront', path: '/?campaign=one' });
    expect(decideSurfacePath({ path: '/shop/', surfaces: ['storefront', 'checkout'], storefrontMode: 'builtin' })).toEqual({ kind: 'redirect', status: 302, surface: 'storefront', path: '/' });
    expect(decideSurfacePath({ path: '/shop', surfaces: all, storefrontMode: 'builtin' })).toEqual({ kind: 'storefront', document: 'catalogue' });
    for (const path of ['/p/one', '/p/one/?quantity=2', '/P/One']) {
      expect(decideSurfacePath({ path, surfaces: ['storefront'], storefrontMode: 'builtin' }), path).toEqual({ kind: 'storefront', document: 'product' });
      expect(storefrontProductSlug(path), path).toBe('one');
    }
    for (const path of ['/cart', '/cart/?status=paid', '/Cart']) {
      expect(decideSurfacePath({ path, surfaces: ['storefront'], storefrontMode: 'builtin' }), path).toEqual({ kind: 'storefront', document: 'cart' });
      expect(decideSurfacePath({ path, surfaces: ['storefront'], storefrontMode: 'off' }), path).toEqual({ kind: 'not_found' });
    }
    for (const path of ['/p', '/p/one/two', '/cart/one', '/shop/extra', '/shop/images']) {
      expect(decideSurfacePath({ path, surfaces: ['storefront'], storefrontMode: 'builtin' }), path).toEqual({ kind: 'storefront', document: 'storefront' });
    }
    for (const path of ['/brand.css', '/BRAND.CSS?v=2']) {
      expect(decideSurfacePath({ path, surfaces: ['storefront'], storefrontMode: 'builtin' }), path).toEqual({ kind: 'storefront', document: 'stylesheet' });
    }
    for (const path of ['/shop/images/logo', '/shop/images/products/one?v=2']) {
      expect(decideSurfacePath({ path, surfaces: all, storefrontMode: 'builtin' }), path).toEqual({ kind: 'storefront', document: 'image' });
      expect(decideSurfacePath({ path, surfaces: ['member'], storefrontMode: 'builtin' }), path).toEqual({ kind: 'redirect', status: 302, surface: 'storefront', path });
      expect(decideSurfacePath({ path, surfaces: all, storefrontMode: 'off' }), path).toEqual(decideSurfacePath({ path: '/shop/extra', surfaces: all, storefrontMode: 'off' }));
    }
  });
});

describe('effective storefront mode', () => {
  it.each<[BuiltinStorefrontSwitch, StorefrontSetting | undefined, EffectiveStorefrontMode]>([
    ['disabled', undefined, 'off'],
    ['disabled', { mode: 'builtin', externalOrigin: null }, 'off'],
    ['disabled', { mode: 'external', externalOrigin: 'https://shop.example.com' }, 'off'],
    ['enabled', undefined, 'builtin'],
    ['enabled', { mode: 'builtin', externalOrigin: null }, 'builtin'],
    ['enabled', { mode: 'external', externalOrigin: 'https://shop.example.com' }, 'off'],
    ['enabled', { mode: 'external', externalOrigin: null }, 'off'],
  ])('combines the deployment switch %s with the workspace setting %j into %s', (deployment, setting, expected) => {
    expect(effectiveStorefrontMode(deployment, setting)).toBe(expected);
  });
});

describe('paths the storefront mode decides', () => {
  it.each<{ surfaces: SurfaceKey[]; decided: string[]; undecided: string[] }>([
    { surfaces: all, decided: ['/shop', '/p/one', '/cart', '/brand.css'], undecided: ['/', '/offer/one', '/offer/one?status=success'] },
    { surfaces: ['member'], decided: ['/shop', '/offer/one'], undecided: ['/'] },
    { surfaces: ['studio'], decided: ['/shop', '/offer/one'], undecided: ['/'] },
    { surfaces: ['checkout'], decided: ['/', '/shop'], undecided: ['/offer/one', '/offer/one?status=success', '/offer/one?status=cancelled'] },
    { surfaces: ['storefront'], decided: ['/', '/shop', '/p/one', '/cart', '/brand.css', '/offer/one'], undecided: [] },
    { surfaces: ['storefront', 'checkout'], decided: ['/', '/shop', '/p/one'], undecided: ['/offer/one'] },
    { surfaces: [], decided: ['/shop', '/offer/one'], undecided: ['/'] },
  ])('on $surfaces', ({ surfaces, decided, undecided }) => {
    for (const path of decided) expect(storefrontModeDecides(path, surfaces), path).toBe(true);
    for (const path of [...undecided, '/panel', '/my/products', '/login', '/checkout/one', '/api/health', '/assets/app.js', '/other', '/panel/..%2Flegal']) {
      expect(storefrontModeDecides(path, surfaces), path).toBe(false);
    }
  });
});

describe('wrong-host answers (PRD 4.5)', () => {
  it.each<{ path: string; surfaces: SurfaceKey[]; mode: EffectiveStorefrontMode; expected: object }>([
    { path: '/panel/sales', surfaces: ['storefront', 'checkout'], mode: builtinMode, expected: { kind: 'not_found' } },
    { path: '/panel/sales', surfaces: ['member'], mode: builtinMode, expected: { kind: 'redirect', status: 302, surface: 'studio', path: '/panel/sales?q=one' } },
    ...['/my/courses/one', '/survey/one', '/register', '/login', '/forgot-password', '/reset-password'].map((path) => ({ path, surfaces: surfaceKeySchema.array().parse(['checkout']), mode: builtinMode, expected: { kind: 'redirect', status: 302, surface: 'member', path: `${path}?q=one` } })),
    ...['/shop', '/p/one', '/cart', '/brand.css'].map((path) => ({ path, surfaces: surfaceKeySchema.array().parse(['member']), mode: builtinMode, expected: { kind: 'redirect', status: 302, surface: 'storefront', path: `${path}?q=one` } })),
    ...all.map((surface) => ({ path: '/p/one', surfaces: [surface], mode: offMode, expected: { kind: 'not_found' } })),
    { path: '/checkout/cart/pay', surfaces: ['member'], mode: builtinMode, expected: { kind: 'redirect', status: 302, surface: 'checkout', path: '/checkout/cart/pay?q=one' } },
    ...all.map((surface) => ({ path: '/shop', surfaces: [surface], mode: externalMode, expected: { kind: 'not_found' } })),
  ])('$path on $surfaces, storefront $mode', ({ path, surfaces, mode, expected }) => {
    expect(decideSurfacePath({ path: `${path}?q=one`, surfaces, storefrontMode: mode })).toEqual(expected);
  });

  it.each<SurfaceKey[]>([['studio'], ['member']])('serves sign-in on account host %j', (...surfaces) => {
    expect(decideSurfacePath({ path: '/login', surfaces, storefrontMode: 'builtin' })).toEqual({ kind: 'serve' });
  });
});

describe('path classification of unusual request paths', () => {
  it.each<{ owner: SurfacePathOwner; paths: string[] }>([
    { owner: 'studio', paths: ['//panel', '/PANEL/settings', '/%70anel', '/%2570anel', '/%2F%2Fpanel', '/%5Cpanel', '/\\panel', '/legal/../panel', '/legal/%2e%2e/panel', '/./panel'] },
    { owner: 'member', paths: ['/confirm-email-change', '//my/products', '/My'] },
    { owner: 'storefront', paths: ['/%53hop', '/p/one.png', '/BRAND.CSS'] },
    { owner: 'checkout', paths: ['//checkout/one', '/%63heckout/one'] },
    { owner: 'root', paths: ['//', '/%2F'] },
    {
      owner: 'unresolvable',
      paths: ['/panel/..%2Flegal', '/panel/..%5Clegal', '/panel/..%2Fcheckout/x', '/panel/..%2Fstart', '/panel/..%2F..%2Fcourses/x',
        '/panel/x/..%2F..%2Fassets/a', '/panel/..%252Flegal', '/PANEL/..%2fLegal', '/panel/%252e%252e/legal', '/panel/%252E%252E/x', '/my/..%2F..%2Flegal'],
    },
    { owner: 'shared', paths: ['/panel/../legal', '/panel/%2e%2e/legal', '/panel/%2E%2E/legal'] },
  ])('$owner', ({ owner, paths }) => {
    for (const path of paths) expect(surfacePathOwner(path), path).toBe(owner);
  });

  it.each<{ owner: SurfacePathOwner; paths: string[] }>([
    { owner: 'studio', paths: ['/%70anel/%FF', '/panel/%FF', '/%70anel/%', '/%FF/../%70anel'] },
    { owner: 'member', paths: ['/%6Dy/products%FF', '/%6D%79/products%FF'] },
    { owner: 'checkout', paths: ['/%63heckout/one%FF'] },
    { owner: 'unresolvable', paths: ['/panel/..%2F%FF', '/panel/%FF..%2F..%2Flegal'] },
  ])('classifies a path with an escape that does not decode by its decodable part: $owner', ({ owner, paths }) => {
    for (const path of paths) expect(surfacePathOwner(path), path).toBe(owner);
  });

  it('answers an encoded Studio path on a public host with 404 and redirects it unchanged from another account host', () => {
    for (const path of ['//panel', '/%70anel?q=one', '/%2F%2Fpanel']) {
      expect(decideSurfacePath({ path, surfaces: ['storefront', 'checkout'], storefrontMode: 'builtin' }), path).toEqual({ kind: 'not_found' });
      expect(decideSurfacePath({ path, surfaces: ['member'], storefrontMode: 'off' }), path).toEqual({ kind: 'redirect', status: 302, surface: 'studio', path });
    }
  });

  it('leaves paths no surface owns to the web app on every host', () => {
    for (const surfaces of [['studio'], ['member'], ['storefront'], ['checkout'], all] satisfies SurfaceKey[][]) {
      for (const path of ['/panelist', '/shopping', '/other', '/%zz']) {
        expect(decideSurfacePath({ path, surfaces, storefrontMode: 'off' }), path).toEqual({ kind: 'serve' });
      }
    }
  });
});
