import { describe, expect, it } from 'vitest';

import { parseStorefrontImagePath, storedStorefrontImage, storefrontImagePath, storefrontImageSource, type StorefrontImage } from './storefront-image.js';

const uuid = '5b0f6a3e-2c41-4d8a-9f17-3e6d2b7c8a90';
const digest = 'ab'.repeat(32);
const cover: StorefrontImage = { kind: 'product_cover', productId: 'poster' };

describe('storefront images', () => {
  it.each<[string, StorefrontImage]>([
    ['/shop/images/products/poster', cover],
    ['/shop/images/products/a%2Fb%20%3F', { kind: 'product_cover', productId: 'a/b ?' }],
    ['/shop/images/products/poster/0', { kind: 'product_page', productId: 'poster', position: 0 }],
    ['/shop/images/products/a%2Fb/12', { kind: 'product_page', productId: 'a/b', position: 12 }],
    ['/shop/images/logo', { kind: 'logo' }],
    ['/shop/images/logo-dark', { kind: 'logo_dark' }],
    ['/shop/images/favicon', { kind: 'favicon' }],
  ])('names an image by the path %s', (path, image) => {
    expect(storefrontImagePath(image)).toBe(path);
    expect(parseStorefrontImagePath(path)).toEqual(image);
  });

  it.each([
    '/shop/images/', '/shop/images/products', '/shop/images/products/', '/shop/images/products/poster/', '/shop/images/products/one/two',
    '/shop/images/products/one/01', '/shop/images/products/one/-1', '/shop/images/products/one/100', '/shop/images/products/one/1/',
    '/shop/images/products/%00', '/shop/images/products/%00/0', '/shop/images/products/poster%00',
    '/shop/images/products/%ED%A0%80', '/shop/images/products/poster%ED%B0%80/0', '/shop/images/products/%E0%A4%A', '/shop/images/logo/', '/shop/images/logo.png', '/SHOP/IMAGES/LOGO', '/shop/images/share-image',
    `/shop/images/product-cover/${uuid}.png`,
  ])('names no image by the path %s', (path) => {
    expect(parseStorefrontImagePath(path)).toBeNull();
  });

  it.each([201, 20_000])('names the images of a product by an identifier of %i characters', (length) => {
    const productId = 'a/ é'.repeat(length).slice(0, length);

    for (const image of [{ kind: 'product_cover', productId }, { kind: 'product_page', productId, position: 1 }] as const) {
      expect(parseStorefrontImagePath(storefrontImagePath(image))).toEqual(image);
    }
  });

  it.each([
    ['product_cover', `/api/public/assets/product-cover/${uuid}.webp`, { kind: 'product-cover', file: `${uuid}.webp` }],
    ['product_cover', `/api/public/assets/product-cover/${digest}.jpg`, { kind: 'product-cover', file: `${digest}.jpg` }],
    ['product_page', `/api/public/assets/product-cover/${uuid}.png`, { kind: 'product-cover', file: `${uuid}.png` }],
    ['product_page', `/api/public/assets/product-image/${uuid}.png`, { kind: 'product-image', file: `${uuid}.png` }],
    ['logo_dark', `/api/public/assets/logo/${uuid}.png`, { kind: 'logo', file: `${uuid}.png` }],
    ['favicon', `/api/public/assets/favicon/${uuid}.ico`, { kind: 'favicon', file: `${uuid}.ico` }],
  ] as const)('finds the stored file of a %s at %s', (kind, path, stored) => {
    expect(storedStorefrontImage(kind, path)).toEqual(stored);
  });

  it.each([
    ['product_cover', null],
    ['product_cover', `/api/public/assets/product-cover/${uuid}.svg`],
    ['product_cover', `/api/public/assets/logo/${uuid}.png`],
    ['product_cover', '/api/public/assets/product-cover/poster.png'],
    ['product_cover', `/api/public/assets/product-cover/../logo/${uuid}.png`],
    ['product_cover', `/api/public/assets/product-image/${uuid}.png`],
    ['product_page', `/api/public/assets/product-image/${uuid}.svg`],
    ['product_page', `/api/public/assets/logo/${uuid}.png`],
    ['logo', `/api/public/assets/logo/${uuid}.svg`],
    ['logo', `/api/public/assets/share-image/${uuid}.png`],
    ['favicon', `/api/public/assets/logo/${uuid}.png`],
  ] as const)('finds no stored file of a %s at %s', (kind, path) => {
    expect(storedStorefrontImage(kind, path)).toBeNull();
  });

  it('shows a stored image through its storefront path, leaves other paths unchanged and drops a stored file it does not serve', () => {
    expect(storefrontImageSource(cover, `/api/public/assets/product-cover/${uuid}.png`)).toBe('/shop/images/products/poster');
    expect(storefrontImageSource(cover, '/covers/poster.png?v=2')).toBe('/covers/poster.png?v=2');
    expect(storefrontImageSource(cover, `/api/public/assets/product-cover/${uuid}.svg`)).toBeNull();
    expect(storefrontImageSource(cover, `/api/public/assets/logo/${uuid}.png`)).toBeNull();
    expect(storefrontImageSource(cover, null)).toBeNull();
  });
});
