import { describe, expect, it } from 'vitest';

import { storefrontCatalogueProducts, storefrontCatalogueSourceSchema } from './storefront-catalogue.js';

type Source = Parameters<typeof storefrontCatalogueProducts>[0][number];

const source = (overrides: Partial<Source> = {}): Source => ({
  id: 'poster',
  slug: 'poster',
  title: 'Poster',
  coverUrl: null,
  priceCents: 4900,
  currency: 'EUR',
  prices: [],
  stock: { soldOut: false, low: false },
  variants: [],
  ...overrides,
});
const oneTime = (amountCents: number, currency = 'EUR'): Source['prices'][number] => ({ kind: 'one_time', interval: null, amountCents, currency });
const monthly = (amountCents: number, currency = 'EUR'): Source['prices'][number] => ({ kind: 'recurring', interval: 'month', amountCents, currency });
const group = (...ids: string[]) => ids.map((productId) => ({ productId, soldOut: false }));
const priceOf = (...products: Source[]) => storefrontCatalogueProducts(products)[0]?.price;

describe('storefront catalogue', () => {
  it('keeps every product in the order of the offer', () => {
    expect(storefrontCatalogueProducts([source({ title: 'B' }), source({ id: 'mug', title: 'A' })]).map(({ title }) => title)).toEqual(['B', 'A']);
  });

  it('shows the base price of a product without price rows', () => {
    expect(priceOf(source())).toEqual({ ...oneTime(4900), from: false });
  });

  it('leads with the one-time price in the product currency', () => {
    expect(priceOf(source({ prices: [monthly(900), oneTime(19900, 'PLN'), oneTime(4500)] }))).toEqual({ ...oneTime(4500), from: false });
    expect(priceOf(source({ prices: [monthly(900)] }))).toEqual({ ...monthly(900), from: false });
  });

  it('shows the lowest variant price with "from" only when variant prices differ', () => {
    const variants = group('poster', 'poster-large');
    const large = source({ id: 'poster-large', variants });

    expect(priceOf(source({ variants }), { ...large, priceCents: 3900 })).toEqual({ ...oneTime(3900), from: true });
    expect(priceOf(source({ variants }), { ...large, priceCents: 5900 })).toEqual({ ...oneTime(4900), from: true });
    expect(priceOf(source({ variants }), large)).toEqual({ ...oneTime(4900), from: false });
  });

  it('compares only variants, and only prices of the same kind, interval and currency', () => {
    const variants = group('poster', 'poster-large');

    expect(priceOf(source(), source({ id: 'mug', priceCents: 900 }))).toEqual({ ...oneTime(4900), from: false });
    expect(priceOf(source({ variants }), source({ id: 'poster-large', variants, prices: [monthly(100), oneTime(200, 'PLN')] })))
      .toEqual({ ...oneTime(4900), from: false });
  });

  it.each([
    ['available', { soldOut: false, low: false }, []],
    ['low', { soldOut: false, low: true }, []],
    ['sold_out', { soldOut: true, low: false }, []],
    ['sold_out', { soldOut: true, low: true }, [{ productId: 'poster', soldOut: true }, { productId: 'poster-large', soldOut: true }]],
    ['available', { soldOut: true, low: false }, [{ productId: 'poster', soldOut: true }, { productId: 'poster-large', soldOut: false }]],
  ] as const)('reports %s for stock %o and variants %o', (expected, stock, variants) => {
    expect(storefrontCatalogueProducts([source({ stock, variants: [...variants] })])[0]?.stock).toBe(expected);
  });

  it('drops every offer field the page does not use', () => {
    const [parsed] = storefrontCatalogueSourceSchema.parse([{ ...source(), description: 'Private note', stock: { soldOut: false, low: false, available: 3 } }]);

    expect(parsed).toEqual(source());
  });
});
