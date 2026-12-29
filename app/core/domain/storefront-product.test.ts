import { describe, expect, it } from 'vitest';

import { formatCartLinesParam, HOSTED_CART_PATH, parseCartLinesParam, resolveSellableOneTimePrice } from './checkout-cart.js';
import { resolveHostedCheckoutReturnUrl } from './checkout-return.js';
import { productTypeSchema } from './product.js';
import { cartTakesOffer, freshStorefrontOffer } from './storefront-live-offer.js';
import {
  storefrontCheckoutAddress,
  storefrontGallery,
  storefrontProduct,
  storefrontQuantity,
  storefrontQuantityRefusal,
  storefrontShownOffer,
} from './storefront-product.js';
import { storefrontProductPath } from './surface-path.js';

type Source = Parameters<typeof storefrontProduct>[0];
type Rates = Parameters<typeof storefrontProduct>[1];

const posterId = '5b0f6a3e-2c41-4d8a-9f17-3e6d2b7c8a90';
const largeId = '6c1f7b4f-3d52-4e9b-8a28-4f7e3c8d9ba1';
const source = (overrides: Partial<Source> = {}): Source => ({
  id: posterId,
  slug: 'poster',
  title: 'Poster',
  description: 'raw',
  type: 'physical',
  deliveryMethod: 'shipping',
  coverUrl: null,
  images: [],
  priceCents: 4900,
  currency: 'EUR',
  prices: [],
  vatRate: 23,
  compliance: null,
  personalization: null,
  variants: [],
  stock: { soldOut: false, low: false },
  maxQuantity: 10,
  ...overrides,
});
const oneTime = (amountCents: number, currency = 'EUR'): Source['prices'][number] => ({ kind: 'one_time', interval: null, amountCents, currency });
const monthly = (amountCents: number): Source['prices'][number] => ({ kind: 'recurring', interval: 'month', amountCents, currency: 'EUR' });
const shown = (overrides: Partial<Source> = {}, rates: Rates = []) => storefrontProduct(source(overrides), rates, { descriptionHtml: '<p>Shown</p>', descriptionText: 'Shown' });

const compliance: NonNullable<Source['compliance']> = {
  manufacturerName: 'Example Works',
  manufacturerAddress: '1 Example Street',
  manufacturerEmail: 'safety@example.com',
  manufacturerOutsideEu: false,
  responsiblePersonName: 'Example Agent',
  responsiblePersonAddress: '2 Example Street',
  responsiblePersonEmail: 'agent@example.com',
  modelIdentifier: 'P-1',
  safetyWarningsHtml: '<p>Keep dry.</p>',
};

describe('storefront product', () => {
  it('shows the given description, never the stored source of it', () => {
    expect(shown()).toMatchObject({ slug: 'poster', title: 'Poster', descriptionHtml: '<p>Shown</p>', descriptionText: 'Shown' });
    expect(JSON.stringify(shown())).not.toContain('raw');
  });

  it('leads with the price the catalogue shows and lists the other prices after it', () => {
    expect(shown({ prices: [monthly(900), oneTime(4500), oneTime(19900, 'PLN')] })).toMatchObject({
      price: { ...oneTime(4500), from: false },
      otherPrices: [{ ...monthly(900), from: false }, { ...oneTime(19900, 'PLN'), from: false }],
    });
    expect(shown()).toMatchObject({ price: { ...oneTime(4900), from: false }, otherPrices: [] });
  });

  it('has a VAT note only where the offer has a rate', () => {
    expect(shown({ vatRate: undefined }).vat).toBeNull();
    expect(shown({ vatRate: null }).vat).toBeNull();
    expect(shown({ vatRate: 23 }).vat).toEqual({ rate: 23, exemptionBasis: null });
    expect(shown({ vatRate: 'exempt', vatExemptionBasis: 'Art. 113' }).vat).toEqual({ rate: 'exempt', exemptionBasis: 'Art. 113' });
  });

  it('names the delivery of the product, with rates only for a shipped one', () => {
    const rates = [
      { label: 'Courier', amountCents: 1500, freeFromCents: 20000, deliveryEstimateDays: { min: 1, max: 3 } },
      { label: 'Post', amountCents: 900 },
    ];

    expect(shown({ type: 'course' }, rates).delivery).toEqual({ kind: 'online' });
    expect(shown({ deliveryMethod: 'pickup' }, rates).delivery).toEqual({ kind: 'pickup' });
    expect(shown({}, rates).delivery).toEqual({
      kind: 'shipping',
      rates: [
        { label: 'Courier', amountCents: 1500, freeFromCents: 20000, currency: 'EUR', estimateDays: { min: 1, max: 3 } },
        { label: 'Post', amountCents: 900, freeFromCents: null, currency: 'EUR', estimateDays: null },
      ],
    });
  });

  it('shows the responsible person only for a manufacturer outside the EU', () => {
    expect(shown().safety).toBeNull();
    expect(shown({ compliance }).safety).toEqual({
      manufacturer: { name: 'Example Works', address: '1 Example Street', email: 'safety@example.com' },
      responsiblePerson: null, model: 'P-1', batch: null, warningsHtml: '<p>Keep dry.</p>', instructionsUrl: null,
    });
    expect(shown({ compliance: { ...compliance, manufacturerOutsideEu: true } }).safety?.responsiblePerson)
      .toEqual({ name: 'Example Agent', address: '2 Example Street', email: 'agent@example.com' });
  });

  it('offers a choice only between at least two variants and marks the shown one', () => {
    const small = { productId: posterId, slug: 'poster', label: 'A3', soldOut: false };
    const large = { productId: largeId, slug: 'poster-large', label: 'A2', soldOut: true };

    expect(shown({ variants: [small] }).variants).toEqual([]);
    expect(shown({ variants: [small, large] }).variants).toEqual([
      { slug: 'poster', label: 'A3', soldOut: false, current: true },
      { slug: 'poster-large', label: 'A2', soldOut: true, current: false },
    ]);
  });

  it.each<[string, Partial<Source>, number, string]>([
    ['the offer limit', { maxQuantity: 7 }, 7, 'available'],
    ['low stock', { maxQuantity: 2, stock: { soldOut: false, low: true } }, 2, 'low'],
    ['a sold-out product', { stock: { soldOut: true, low: false } }, 0, 'sold_out'],
    ['no piece left to buy', { maxQuantity: 0 }, 0, 'sold_out'],
    ['a personalization option', { personalization: { label: 'Engraving' } }, 1, 'available'],
    ['no one-time price', { prices: [monthly(900)] }, 1, 'available'],
    ['an id the cart address cannot carry', { id: 'poster' }, 1, 'available'],
    ['no VAT rate', { vatRate: null }, 1, 'available'],
  ])('bounds the quantity for %s', (_name, overrides, maxQuantity, stock) => {
    expect(shown({ prices: [oneTime(4900)], ...overrides })).toMatchObject({ maxQuantity, stock });
  });

  it('offers the cart only for a product the hosted cart takes', () => {
    const prices = [oneTime(4900)];

    expect(shown({ prices }).cartable).toBe(true);
    expect(shown({ prices, vatRate: 'exempt' }).cartable).toBe(true);
    expect(shown({ prices, vatRate: null }).cartable).toBe(false);
  });

  const priceLists = [[], [oneTime(4900)], [monthly(900)], [oneTime(4900), oneTime(900)], [oneTime(4900), oneTime(19900, 'PLN')], [oneTime(19900, 'PLN')], [oneTime(100, 'PLN'), oneTime(200, 'USD')]];
  const terms = productTypeSchema.options.flatMap((type) => ([23, 'exempt', null] as const).flatMap((vatRate) =>
    [null, { label: 'Engraving' }].flatMap((personalization) => priceLists.map((prices) => ({ type, vatRate, personalization, prices })))));

  it('lets the cart take what the hosted cart address and its one-time price rule take', () => {
    for (const id of [posterId, 'poster']) {
      for (const prices of priceLists) {
        const hosted = parseCartLinesParam(formatCartLinesParam([{ productId: id, quantity: 1 }])) !== null
          && resolveSellableOneTimePrice(prices, undefined, 'EUR').kind === 'selected';
        expect(cartTakesOffer(source({ id, prices })), JSON.stringify({ id, prices })).toBe(hosted);
      }
    }
  });

  it('brings an open page to the offer the server would render, whatever terms the page was served with', () => {
    const served = ([{ vatRate: 23 }, { vatRate: null }] as const).map((change) => storefrontShownOffer(shown({ prices: [oneTime(4900)], ...change })));
    for (const change of terms) {
      const rendered = storefrontShownOffer(shown(change));
      for (const page of served) {
        expect(freshStorefrontOffer(page, { kind: 'offered', product: source(change) }), JSON.stringify(change)).toEqual(rendered);
      }
    }
  });

  it('puts the cover first and shows every image once', () => {
    const front = { url: '/front.png', alt: 'Front' };
    const back = { url: '/back.png', alt: '' };

    expect(storefrontGallery({ coverUrl: '/back.png', images: [front, back, front] })).toEqual([back, front]);
    expect(storefrontGallery({ coverUrl: '/cover.png', images: [front] })).toEqual([{ url: '/cover.png', alt: '' }, front]);
    expect(storefrontGallery({ coverUrl: null, images: [] })).toEqual([]);
  });

  it.each([
    [null, 5, 1], ['3', 5, 3], ['9', 5, 5], ['0', 5, 1], ['-2', 5, 1], ['2.5', 5, 1], ['1e3', 5, 1], ['', 5, 1], ['9999999', 5, 5], ['9'.repeat(400), 5, 5], ['3', 0, 1],
  ] as const)('reads the quantity %s with at most %i as %i', (value, max, expected) => {
    expect(storefrontQuantity(value, max)).toBe(expected);
  });

  it.each([
    [null, null], ['1', null], ['5', null], ['6', 'above_limit'], ['9999999', 'above_limit'],
    ['0', 'invalid'], ['-1', 'invalid'], ['2.5', 'invalid'], ['', 'invalid'], ['two', 'invalid'],
  ] as const)('refuses the quantity %s with at most 5 as %s', (value, refusal) => {
    expect(storefrontQuantityRefusal(value, 5)).toBe(refusal);
  });

  it.each([[10, 7, 'invalid'], [3, 3, 'above_limit']] as const)('reads the quantity 007 with at most %i as %i and refuses it as %s', (max, quantity, refusal) => {
    expect(storefrontQuantity('007', max)).toBe(quantity);
    expect(storefrontQuantityRefusal('007', max)).toBe(refusal);
  });
});

describe('storefront checkout address', () => {
  const address = (quantity: number, slug = 'poster') => new URL(storefrontCheckoutAddress({
    checkoutOrigin: 'https://pay.example.net', storefrontOrigin: 'https://shop.example.net', product: { id: posterId, slug }, quantity,
  }));
  const acceptedReturn = (url: URL) => resolveHostedCheckoutReturnUrl(url.searchParams.get('return'), ['https://shop.example.net']);

  it('names one piece of the chosen variant in the checkout path', () => {
    const url = address(1);

    expect(`${url.origin}${url.pathname}`).toBe(`https://pay.example.net/checkout/${posterId}`);
    expect([...url.searchParams.keys()]).toEqual(['return']);
    expect(acceptedReturn(url)).toBe('https://shop.example.net/p/poster');
  });

  it('names several pieces of the chosen variant in the lines of the hosted cart', () => {
    const url = address(3);

    expect(`${url.origin}${url.pathname}`).toBe(`https://pay.example.net${HOSTED_CART_PATH}`);
    expect([...url.searchParams.keys()]).toEqual(['lines', 'return']);
    expect(parseCartLinesParam(url.searchParams.get('lines'))).toEqual([{ productId: posterId, quantity: 3 }]);
    expect(acceptedReturn(url)).toBe('https://shop.example.net/p/poster');
  });

  it('keeps a hostile slug inside the return address', () => {
    const url = address(1, '../x?return=//evil.example#');

    expect(url.pathname).toBe(`/checkout/${posterId}`);
    expect(url.searchParams.getAll('return')).toEqual([`https://shop.example.net${storefrontProductPath('../x?return=//evil.example#')}`]);
  });
});
