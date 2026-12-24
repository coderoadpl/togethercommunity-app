import { describe, expect, it } from 'vitest';

import { storefrontCheckoutUrl, storefrontSalesLink } from './storefront-sales-link.js';

type Source = Parameters<typeof storefrontSalesLink>[0];
type Line = Source['lines'][number];

const line = (overrides: Partial<Line> = {}): Line => ({
  baseProductId: 'poster', productId: 'poster', coverUrl: null, maxQuantity: 1, variants: [], ...overrides,
});
const source = (overrides: Partial<Source> = {}): Source => ({
  salesLink: { slug: 'bundle', heading: 'Complete bundle', description: '**Both** items', coverUrl: null },
  descriptionHtml: '<p><strong>Both</strong> items</p>',
  lines: [line()],
  currency: 'EUR',
  totalCents: 4900,
  soldOut: false,
  ...overrides,
});
const stockOf = (overrides: Partial<Source>) => storefrontSalesLink(source(overrides), '', []).stock;
const variants = (soldOut: Record<string, boolean>) => Object.entries(soldOut).map(([productId, value]) => ({ productId, soldOut: value }));

describe('storefront sales link', () => {
  it('shows the total of the link as a one-time price in its currency', () => {
    expect(storefrontSalesLink(source(), 'Both items', [])).toEqual({
      slug: 'bundle',
      heading: 'Complete bundle',
      descriptionHtml: '<p><strong>Both</strong> items</p>',
      descriptionText: 'Both items',
      coverUrl: null,
      price: { kind: 'one_time', interval: null, amountCents: 4900, currency: 'EUR', from: false },
      stock: 'available',
      selections: [],
    });
  });

  it('prefers the cover of the link and falls back to the cover of its only product', () => {
    const covered = line({ coverUrl: '/covers/product.png' });
    const own = { ...source().salesLink, coverUrl: '/covers/link.png' };

    expect(storefrontSalesLink(source({ salesLink: own, lines: [covered] }), '', []).coverUrl).toBe('/covers/link.png');
    expect(storefrontSalesLink(source({ lines: [covered] }), '', []).coverUrl).toBe('/covers/product.png');
    expect(storefrontSalesLink(source({ lines: [covered, line()] }), '', []).coverUrl).toBeNull();
  });

  it('is sold out when the link is, unless another variant can still be chosen', () => {
    const soldOutLine = line({ maxQuantity: 0 });

    expect(stockOf({ soldOut: true, lines: [soldOutLine] })).toBe('sold_out');
    expect(stockOf({ soldOut: true, lines: [{ ...soldOutLine, variants: variants({ poster: true, print: false }) }] })).toBe('available');
    expect(stockOf({ soldOut: true, lines: [{ ...soldOutLine, variants: variants({ poster: true, print: true }) }] })).toBe('sold_out');
    expect(stockOf({ soldOut: true, lines: [{ ...soldOutLine, variants: variants({ poster: true, print: false }) }, soldOutLine] })).toBe('sold_out');
  });

  const blueAndRed = (stock: Record<string, boolean>) => [
    line({ baseProductId: 'blue', productId: 'blue', maxQuantity: stock.blue === true ? 0 : 1, variants: variants(stock) }),
    line({ baseProductId: 'red', productId: 'red', maxQuantity: stock.red === true ? 0 : 1, variants: variants(stock) }),
  ];

  it('is available only when every line can take a product of its own', () => {
    expect(stockOf({ soldOut: true, lines: blueAndRed({ blue: true, red: false }) })).toBe('sold_out');
    expect(stockOf({ soldOut: true, lines: blueAndRed({ blue: true, red: false, green: false }) })).toBe('available');
    expect(stockOf({ soldOut: false, lines: blueAndRed({ blue: false, red: false }) })).toBe('available');
  });

  it('judges a selected variant by its own stock, not by the variants left to choose', () => {
    const lines = [line({ baseProductId: 'blue', productId: 'red', maxQuantity: 0, variants: variants({ blue: false, red: true }) })];
    const selected = (soldOut: boolean, productId = 'red') => storefrontSalesLink(source({ soldOut, lines }), '', [{ productId: 'blue', variantProductId: productId }]);

    expect(selected(true)).toMatchObject({ stock: 'sold_out', selections: [{ productId: 'blue', variantProductId: 'red' }] });
    expect(selected(false)).toMatchObject({ stock: 'available' });
    expect(selected(true, 'unknown')).toMatchObject({ stock: 'available', selections: [] });
  });
});

describe('storefront checkout address', () => {
  const checkoutUrl = (query: string, selections: Parameters<typeof storefrontCheckoutUrl>[0]['selections'] = []) => new URL(storefrontCheckoutUrl({
    checkoutOrigin: 'https://pay.example.net',
    pageUrl: 'https://shop.example.net/offer/bundle',
    salesLinkPath: '/offer/bundle',
    query: new URLSearchParams(query),
    selections,
  }));

  it('opens the link on the Checkout origin and returns to its page on the Storefront origin', () => {
    const url = checkoutUrl('utm_source=mail&currency=EUR');

    expect(`${url.origin}${url.pathname}`).toBe('https://pay.example.net/offer/bundle');
    expect(url.searchParams.get('utm_source')).toBe('mail');
    expect(url.searchParams.get('currency')).toBe('EUR');
    expect(url.searchParams.getAll('return')).toEqual(['https://shop.example.net/offer/bundle?currency=EUR']);
  });

  it('replaces every return address of the request and drops its checkout status', () => {
    const url = checkoutUrl('return=https%3A%2F%2Fexample.org%2F&return=javascript%3Aalert(1)&status=other');

    expect(url.searchParams.getAll('return')).toEqual(['https://shop.example.net/offer/bundle']);
    expect(url.searchParams.has('status')).toBe(false);
  });

  it('carries the applied variant selection instead of the requested one', () => {
    const url = checkoutUrl('variant=blue.unknown&variant=mug.cup&currency=EUR', [{ productId: 'mug', variantProductId: 'cup' }]);

    expect(url.searchParams.getAll('variant')).toEqual(['mug.cup']);
    expect(checkoutUrl('variant=blue.unknown').searchParams.has('variant')).toBe(false);
  });
});
