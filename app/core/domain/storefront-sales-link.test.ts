import { describe, expect, it } from 'vitest';

import { storefrontCheckoutUrl, storefrontSalesLink } from './storefront-sales-link.js';

type Source = Parameters<typeof storefrontSalesLink>[0];
type Line = Source['lines'][number];

const line = (overrides: Partial<Line> = {}): Line => ({ coverUrl: null, maxQuantity: 1, variants: [], ...overrides });
const source = (overrides: Partial<Source> = {}): Source => ({
  salesLink: { slug: 'bundle', heading: 'Complete bundle', description: '**Both** items', coverUrl: null },
  descriptionHtml: '<p><strong>Both</strong> items</p>',
  lines: [line()],
  currency: 'EUR',
  totalCents: 4900,
  soldOut: false,
  ...overrides,
});
const stockOf = (overrides: Partial<Source>) => storefrontSalesLink(source(overrides), '').stock;
const variants = (...soldOut: boolean[]) => soldOut.map((value) => ({ soldOut: value }));

describe('storefront sales link', () => {
  it('shows the total of the link as a one-time price in its currency', () => {
    expect(storefrontSalesLink(source(), 'Both items')).toEqual({
      slug: 'bundle',
      heading: 'Complete bundle',
      descriptionHtml: '<p><strong>Both</strong> items</p>',
      descriptionText: 'Both items',
      coverUrl: null,
      price: { kind: 'one_time', interval: null, amountCents: 4900, currency: 'EUR', from: false },
      stock: 'available',
    });
  });

  it('prefers the cover of the link and falls back to the cover of its only product', () => {
    const covered = line({ coverUrl: '/covers/product.png' });
    const own = { ...source().salesLink, coverUrl: '/covers/link.png' };

    expect(storefrontSalesLink(source({ salesLink: own, lines: [covered] }), '').coverUrl).toBe('/covers/link.png');
    expect(storefrontSalesLink(source({ lines: [covered] }), '').coverUrl).toBe('/covers/product.png');
    expect(storefrontSalesLink(source({ lines: [covered, line()] }), '').coverUrl).toBeNull();
  });

  it('is sold out when the link is, unless another variant can still be chosen', () => {
    const soldOutLine = line({ maxQuantity: 0 });

    expect(stockOf({ soldOut: true, lines: [soldOutLine] })).toBe('sold_out');
    expect(stockOf({ soldOut: true, lines: [{ ...soldOutLine, variants: variants(true, false) }] })).toBe('available');
    expect(stockOf({ soldOut: true, lines: [{ ...soldOutLine, variants: variants(true, true) }] })).toBe('sold_out');
    expect(stockOf({ soldOut: true, lines: [{ ...soldOutLine, variants: variants(true, false) }, soldOutLine] })).toBe('sold_out');
    expect(stockOf({ soldOut: true, lines: [line(), line()] })).toBe('sold_out');
  });
});

describe('storefront checkout address', () => {
  const checkoutUrl = (query: string) => new URL(storefrontCheckoutUrl({
    checkoutOrigin: 'https://pay.example.net',
    pageUrl: 'https://shop.example.net/offer/bundle',
    salesLinkPath: '/offer/bundle',
    query: new URLSearchParams(query),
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
});
