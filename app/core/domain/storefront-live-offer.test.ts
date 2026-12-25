import { describe, expect, it } from 'vitest';

import {
  freshStorefrontOffer,
  isStorefrontLiveOffer,
  readStorefrontOffer,
  storefrontAvailability,
  storefrontCorrections,
  storefrontHandoffRefusal,
  storefrontOfferAddress,
  storefrontOfferTerms,
  type StorefrontLiveOffer,
  type StorefrontOfferedProduct,
  type StorefrontPriceTerms,
} from './storefront-live-offer.js';

const posterId = '00000000-0000-4000-8000-0000000000a1';
const oneTime = (amountCents: number): StorefrontPriceTerms => ({ kind: 'one_time', interval: null, amountCents, currency: 'EUR' });
const monthly = (amountCents: number): StorefrontPriceTerms => ({ kind: 'recurring', interval: 'month', amountCents, currency: 'EUR' });
const offered = (overrides: Partial<StorefrontOfferedProduct> = {}): StorefrontOfferedProduct => ({
  id: posterId,
  type: 'physical',
  vatRate: 23,
  personalization: null,
  priceCents: 4900,
  currency: 'EUR',
  prices: [oneTime(4900)],
  stock: { soldOut: false, low: false },
  maxQuantity: 5,
  variants: [{ slug: 'poster', soldOut: false }, { slug: 'poster-large', soldOut: false }],
  ...overrides,
});
const shown = (overrides: Partial<StorefrontLiveOffer> = {}): StorefrontLiveOffer => ({
  productId: posterId,
  singlePiece: false,
  prices: [oneTime(4900)],
  stock: 'available',
  maxQuantity: 5,
  variants: [
    { slug: 'poster', label: 'A3', soldOut: false, current: true },
    { slug: 'poster-large', label: 'A2', soldOut: false, current: false },
  ],
  ...overrides,
});
const answer = (...products: unknown[]) => ({ ok: true, data: { products } });
const fresh = (overrides: Partial<StorefrontOfferedProduct>, from = shown()) =>
  freshStorefrontOffer(from, { kind: 'offered', product: offered(overrides) });

describe('storefront live offer', () => {
  it('asks the public offer route for one product by its id', () => {
    expect(storefrontOfferAddress('a b&c')).toBe('/api/public/offer?productRef=a%20b%26c');
  });

  it('reads the product with the shown id, not the first one of the answer', () => {
    const product = offered({ maxQuantity: 2 });

    expect(readStorefrontOffer(answer({ ...offered(), id: 'namesake' }, product), posterId)).toEqual({ kind: 'offered', product });
  });

  it('tells a product that is no longer offered from an answer it cannot read', () => {
    expect(readStorefrontOffer(answer(), posterId)).toEqual({ kind: 'not_offered' });
    expect(readStorefrontOffer(answer({ ...offered(), id: 'other' }), posterId)).toEqual({ kind: 'not_offered' });
  });

  it.each([
    ['nothing', null],
    ['an error envelope', { ok: false, error: { code: 'internal' } }],
    ['no product list', { data: { products: {} } }],
    ['a product without a type', answer({ ...offered(), type: undefined })],
    ['a personalization that is a string', answer({ ...offered(), personalization: 'none' })],
    ['a product without stock', answer({ ...offered(), stock: undefined })],
    ['a stock flag that is a string', answer({ ...offered(), stock: { soldOut: 'no', low: false } })],
    ['a negative limit', answer({ ...offered(), maxQuantity: -1 })],
    ['a fractional price', answer(offered({ prices: [oneTime(1.5)] }))],
    ['an unknown price kind', answer({ ...offered(), prices: [{ ...oneTime(1), kind: 'toString' }] })],
    ['a currency that is markup', answer(offered({ currency: '<b>' }))],
    ['a variant without a slug', answer({ ...offered(), variants: [{ soldOut: true }] })],
  ])('cannot read an answer with %s and keeps the page as shown', (_name, body) => {
    const read = readStorefrontOffer(body, posterId);

    expect(read).toEqual({ kind: 'unreadable' });
    expect(freshStorefrontOffer(shown(), read)).toEqual(shown());
  });

  it.each([
    ['available', { soldOut: false, low: false }, 5, false, { stock: 'available', maxQuantity: 5 }],
    ['low', { soldOut: false, low: true }, 2, false, { stock: 'low', maxQuantity: 2 }],
    ['sold out', { soldOut: true, low: false }, 5, false, { stock: 'sold_out', maxQuantity: 0 }],
    ['without a piece to sell', { soldOut: false, low: false }, 0, false, { stock: 'sold_out', maxQuantity: 0 }],
    ['sold one at a time', { soldOut: false, low: false }, 5, true, { stock: 'available', maxQuantity: 1 }],
    ['sold one at a time and out', { soldOut: false, low: false }, 0, true, { stock: 'sold_out', maxQuantity: 0 }],
  ] as const)('states the availability of a product that is %s', (_name, stock, maxQuantity, singlePiece, expected) => {
    expect(storefrontAvailability({ stock, maxQuantity }, singlePiece)).toEqual(expected);
  });

  it('takes stock, limit, prices and variants from the answer and keeps the labels of the page', () => {
    expect(fresh({
      prices: [monthly(900), oneTime(3900)],
      stock: { soldOut: false, low: true },
      maxQuantity: 2,
      variants: [{ slug: 'poster', soldOut: false }, { slug: 'poster-large', soldOut: true }],
    })).toEqual(shown({
      prices: [oneTime(3900), monthly(900)],
      stock: 'low',
      maxQuantity: 2,
      variants: [
        { slug: 'poster', label: 'A3', soldOut: false, current: true },
        { slug: 'poster-large', label: 'A2', soldOut: true, current: false },
      ],
    }));
  });

  it('counts a variant that left the offer as sold out', () => {
    expect(fresh({ variants: [{ slug: 'poster', soldOut: false }] }).variants.map(({ soldOut }) => soldOut)).toEqual([false, true]);
  });

  it('counts the shown product as sold out once it is not offered, and says nothing about its other variants', () => {
    const removed = freshStorefrontOffer(shown(), { kind: 'not_offered' });

    expect(removed).toMatchObject({ stock: 'sold_out', maxQuantity: 0 });
    expect(removed.variants.map(({ soldOut }) => soldOut)).toEqual([true, false]);
    expect(storefrontHandoffRefusal(removed, 1)).toBe('unavailable');
  });

  it('corrects nothing when the answer matches the page', () => {
    expect(storefrontCorrections(shown(), fresh({}))).toEqual({ prices: null, availability: null, variants: [] });
  });

  it('corrects only what changed', () => {
    expect(storefrontCorrections(shown(), fresh({ prices: [oneTime(3900)] }))).toEqual({ prices: [oneTime(3900)], availability: null, variants: [] });
    expect(storefrontCorrections(shown(), fresh({ maxQuantity: 4 }))).toEqual({ prices: null, availability: { stock: 'available', maxQuantity: 4 }, variants: [] });
    expect(storefrontCorrections(shown(), fresh({ variants: [{ slug: 'poster', soldOut: false }, { slug: 'poster-large', soldOut: true }] }))).toEqual({
      prices: null, availability: null, variants: [{ position: 1, variant: { slug: 'poster-large', label: 'A2', soldOut: true, current: false } }],
    });
    expect(storefrontCorrections(shown(), fresh({ prices: [oneTime(4900), monthly(900)] })).prices).toHaveLength(2);
  });

  it.each([
    [{ stock: 'available', maxQuantity: 3 }, 3, null],
    [{ stock: 'low', maxQuantity: 1 }, 1, null],
    [{ stock: 'low', maxQuantity: 3 }, 4, 'above_limit'],
    [{ stock: 'sold_out', maxQuantity: 0 }, 1, 'unavailable'],
  ] as const)('answers for %o and quantity %i: %s', (availability, quantity, refusal) => {
    expect(storefrontHandoffRefusal(availability, quantity)).toBe(refusal);
  });

  it('accepts the state the page carries and refuses a damaged one', () => {
    expect(isStorefrontLiveOffer(JSON.parse(JSON.stringify(shown())))).toBe(true);
    for (const damage of [{ stock: 'plenty' }, { productId: 1 }, { singlePiece: null }, { maxQuantity: '5' }, { prices: null }, { variants: [{ slug: 'poster', soldOut: false }] }]) {
      expect(isStorefrontLiveOffer({ ...shown(), ...damage })).toBe(false);
    }
  });

  it('states the terms a cart line depends on, whatever the order of the prices', () => {
    const terms = storefrontOfferTerms(offered({ prices: [oneTime(4900), monthly(900)] }));

    expect(storefrontOfferTerms(offered({ prices: [monthly(900), oneTime(4900)], stock: { soldOut: false, low: true } }))).toBe(terms);
    expect(storefrontOfferTerms(offered({ prices: [oneTime(4900), monthly(900)], vatRate: 'exempt' }))).toBe(terms);
    for (const change of [{ vatRate: null }, { personalization: { label: 'Engraving' } }, { type: 'membership' }, { currency: 'PLN' }, { maxQuantity: 4 }, { stock: { soldOut: true, low: false } }, { prices: [oneTime(4900)] }, { prices: [oneTime(4800), monthly(900)] }, { prices: [oneTime(4900), { ...monthly(900), currency: 'PLN' }] }]) {
      expect(storefrontOfferTerms(offered({ prices: [oneTime(4900), monthly(900)], ...change }))).not.toBe(terms);
    }
  });
});
