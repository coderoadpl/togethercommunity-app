import { describe, expect, it } from 'vitest';

import { HOSTED_CART_PATH, parseCartLinesParam } from './checkout-cart.js';
import { resolveHostedCheckoutReturnUrl } from './checkout-return.js';
import { storefrontOfferTerms } from './storefront-live-offer.js';
import { storefrontCart, type storefrontCartSourceSchema } from './storefront-cart.js';

const poster = '00000000-0000-4000-8000-0000000000a1';
const mug = '00000000-0000-4000-8000-0000000000a2';
const origins = { checkoutOrigin: 'https://pay.example.net', storefrontOrigin: 'https://shop.example.net', cartOrigin: 'https://shop.example.net', handoffId: '00000000-0000-4000-8000-0000000000c1' };
type Source = ReturnType<typeof storefrontCartSourceSchema.parse>[number];

const product = (overrides: Partial<Source> = {}): Source => ({
  id: poster,
  slug: 'poster',
  title: 'Poster',
  type: 'physical',
  currency: 'EUR',
  prices: [{ kind: 'one_time', interval: null, amountCents: 4900, currency: 'EUR' }],
  vatRate: 23,
  personalization: null,
  stock: { soldOut: false, low: false },
  maxQuantity: 5,
  ...overrides,
});
const cartOf = (quantity: number, overrides: Partial<Source> = {}) =>
  storefrontCart({ ...origins, lines: [{ productId: poster, quantity }], products: [product(overrides)] });

describe('storefront cart', () => {
  it('hands the lines and its own address with the id of the handoff to the hosted cart', () => {
    const lines = [{ productId: poster, quantity: 2 }, { productId: mug, quantity: 1 }];
    const { items, handoff } = storefrontCart({ ...origins, lines, products: [product({ id: mug, slug: 'mug', title: 'Mug', prices: [{ kind: 'one_time', interval: null, amountCents: 1000, currency: 'EUR' }] }), product()] });

    expect(items.map((item) => item.state)).toEqual(['ready', 'ready']);
    if (handoff?.kind !== 'open') throw new Error('The cart has no handoff');
    expect(handoff.total).toEqual({ amountCents: 10800, currency: 'EUR' });
    const address = new URL(handoff.address);
    expect(address.origin).toBe(origins.checkoutOrigin);
    expect(address.pathname).toBe(HOSTED_CART_PATH);
    expect([...address.searchParams.keys()]).toEqual(['lines', 'return']);
    expect(parseCartLinesParam(address.searchParams.get('lines'))).toEqual(lines);
    expect(resolveHostedCheckoutReturnUrl(address.searchParams.get('return'), [origins.storefrontOrigin])).toBe(`https://shop.example.net/cart?handoff=${origins.handoffId}`);
    expect(handoff.id).toBe(origins.handoffId);
  });

  it.each<[string, Partial<Source>, string]>([
    ['sold out', { stock: { soldOut: true, low: false } }, 'sold_out'],
    ['out of units', { maxQuantity: 0 }, 'sold_out'],
    ['without a one-time price', { prices: [{ kind: 'recurring', interval: 'month', amountCents: 900, currency: 'EUR' }] }, 'unavailable'],
    ['personalized', { personalization: { label: 'Engraving' } }, 'unavailable'],
    ['a membership', { type: 'membership' }, 'unavailable'],
    ['without a VAT rate', { vatRate: null }, 'unavailable'],
  ])('blocks the handoff while a product is %s', (_, overrides, state) => {
    const cart = cartOf(1, overrides);
    expect(cart.items).toMatchObject([{ state, title: 'Poster', quantity: 1 }]);
    expect(cart.handoff).toEqual({ kind: 'blocked', reason: 'lines' });
  });

  it('takes a product exempt from VAT', () => {
    expect(cartOf(1, { vatRate: 'exempt' }).handoff?.kind).toBe('open');
  });

  it('names the host the cart is stored on in a return address on the workspace Storefront origin', () => {
    const { handoff } = storefrontCart({ ...origins, cartOrigin: 'https://alias.example.net:8443', lines: [{ productId: poster, quantity: 1 }], products: [product()] });
    const returnAddress = handoff?.kind === 'open' ? new URL(handoff.address).searchParams.get('return') : null;

    expect(resolveHostedCheckoutReturnUrl(returnAddress, [origins.storefrontOrigin])).toBe(`https://shop.example.net/cart?host=alias.example.net&handoff=${origins.handoffId}`);
  });

  it('blocks the handoff while a product is gone or one quantity exceeds what can be bought', () => {
    const gone = storefrontCart({ ...origins, lines: [{ productId: mug, quantity: 1 }, { productId: poster, quantity: 1 }], products: [product()] });
    expect(gone.items).toMatchObject([{ productId: mug, state: 'missing' }, { state: 'ready' }]);
    expect(gone.handoff).toEqual({ kind: 'blocked', reason: 'lines' });
    expect(cartOf(5).handoff?.kind).toBe('open');
    expect(cartOf(6)).toMatchObject({ items: [{ state: 'above_maximum', maxQuantity: 5 }], handoff: { kind: 'blocked', reason: 'lines' } });
  });

  it.each<[string, Partial<Source>]>([
    ['can be bought', {}],
    ['is sold out', { stock: { soldOut: true, low: false }, maxQuantity: 0 }],
    ['is not for the cart', { type: 'membership' }],
  ])('carries the terms of the offer of a product that %s', (_, overrides) => {
    expect(cartOf(1, overrides).items.map(({ offerTerms }) => offerTerms)).toEqual([storefrontOfferTerms(product(overrides))]);
  });

  it('carries no terms for a product that is gone', () => {
    expect(storefrontCart({ ...origins, lines: [{ productId: mug, quantity: 1 }], products: [] }).items).toEqual([{ productId: mug, quantity: 1, offerTerms: '', state: 'missing' }]);
  });

  it('blocks products priced in different currencies, as the hosted cart does', () => {
    const products = [product(), product({ id: mug, currency: 'PLN', prices: [{ kind: 'one_time', interval: null, amountCents: 1000, currency: 'PLN' }] })];
    const cart = storefrontCart({ ...origins, lines: [poster, mug].map((productId) => ({ productId, quantity: 1 })), products });
    expect(cart.handoff).toEqual({ kind: 'blocked', reason: 'currencies' });
  });

  it('offers no handoff for an empty cart', () => {
    expect(storefrontCart({ ...origins, lines: [], products: [product()] })).toEqual({ items: [], handoff: null });
  });
});
