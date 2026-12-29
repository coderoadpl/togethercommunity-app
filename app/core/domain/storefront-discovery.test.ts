import { describe, expect, it } from 'vitest';

import { serializeJsonForScript } from './markup-escape.js';
import {
  storefrontDescription,
  storefrontLinkPreview,
  storefrontProductTags,
  storefrontSalesLinkPath,
  type StorefrontProductPreview,
} from './storefront-discovery.js';
import { storefrontProductPath } from './surface-path.js';

const storefront = { origin: 'https://shop.example.net', cataloguePath: '/' } as const;
const product = (overrides: Partial<StorefrontProductPreview> = {}): StorefrontProductPreview => ({
  slug: 'poster',
  title: 'Poster',
  description: 'A poster on thick paper',
  imagePath: '/shop/images/products/poster',
  price: { kind: 'one_time', interval: null, amountCents: 4950, currency: 'EUR', from: false },
  stock: 'available',
  ...overrides,
});
const structuredDataOf = (overrides: Partial<StorefrontProductPreview> = {}): unknown =>
  JSON.parse(serializeJsonForScript(storefrontProductTags(product(overrides), storefront).structuredData ?? {}));

describe('storefront paths', () => {
  it('encodes a slug as one path segment', () => {
    expect(storefrontProductPath('a/b?c"<d>')).toBe('/p/a%2Fb%3Fc%22%3Cd%3E');
    expect(storefrontSalesLinkPath('../panel')).toBe('/offer/..%2Fpanel');
  });
});

describe('storefront description', () => {
  it('joins white space and keeps a text of 200 characters whole', () => {
    expect(storefrontDescription('  One\n\n two\tthree ', 'fallback')).toBe('One two three');
    expect(storefrontDescription('a'.repeat(200), 'fallback')).toBe('a'.repeat(200));
  });

  it('cuts a longer text to 200 characters without splitting a surrogate pair', () => {
    const cut = storefrontDescription('😀'.repeat(201), 'fallback');

    expect([...cut]).toHaveLength(200);
    expect(cut).toBe(`${'😀'.repeat(199)}…`);
  });

  it('uses the fallback for a blank text', () => {
    expect(storefrontDescription(' \n ', 'fallback')).toBe('fallback');
  });
});

describe('storefront link preview', () => {
  it('puts the canonical address and the image on the Storefront origin and carries no structured data', () => {
    expect(storefrontLinkPreview({ path: '/shop', title: 'Shop', description: 'All products', imagePath: '/shop/images/logo' }, storefront)).toEqual({
      title: 'Shop', description: 'All products', canonicalUrl: 'https://shop.example.net/shop',
      imageUrl: 'https://shop.example.net/shop/images/logo', structuredData: null,
    });
    expect(storefrontLinkPreview({ path: '/', title: 'Shop', description: 'All products', imagePath: null }, storefront).imageUrl).toBeNull();
  });
});

describe('storefront product tags', () => {
  it('describes a product with its price and availability on the Storefront origin', () => {
    expect(storefrontProductTags(product(), storefront)).toMatchObject({
      title: 'Poster', description: 'A poster on thick paper',
      canonicalUrl: 'https://shop.example.net/p/poster', imageUrl: 'https://shop.example.net/shop/images/products/poster',
    });
    expect(structuredDataOf()).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: 'Poster',
      description: 'A poster on thick paper',
      url: 'https://shop.example.net/p/poster',
      image: 'https://shop.example.net/shop/images/products/poster',
      offers: {
        '@type': 'Offer', price: '49.50', url: 'https://shop.example.net/p/poster', priceCurrency: 'EUR',
        availability: 'https://schema.org/InStock',
      },
    });
  });

  it.each([
    ['available', 'https://schema.org/InStock'],
    ['low', 'https://schema.org/InStock'],
    ['sold_out', 'https://schema.org/OutOfStock'],
  ] as const)('maps the stock state %s to %s', (stock, availability) => {
    expect(structuredDataOf({ stock })).toMatchObject({ offers: { availability } });
  });

  it('gives the lowest price of a product whose variants differ in price', () => {
    const data = structuredDataOf({ price: { ...product().price, from: true } });

    expect(data).toMatchObject({ offers: { '@type': 'AggregateOffer', lowPrice: '49.50' } });
    expect(data).not.toHaveProperty('offers.price');
  });

  it.each([['day', 'DAY'], ['week', 'WEE'], ['month', 'MON'], ['year', 'ANN']] as const)(
    'names the billing period of a price charged every %s',
    (interval, unitCode) => {
      expect(structuredDataOf({ price: { ...product().price, kind: 'recurring', interval } })).toMatchObject({
        offers: { priceSpecification: { '@type': 'UnitPriceSpecification', price: '49.50', priceCurrency: 'EUR', billingIncrement: 1, unitCode } },
      });
    },
  );

  it('leaves the image out of a product without one', () => {
    expect(structuredDataOf({ imagePath: null })).not.toHaveProperty('image');
  });
});
