import { describe, expect, it } from 'vitest';

import { CART_MAX_LINES, CART_MAX_UNITS, CART_PHYSICAL_LINE_MAX_QUANTITY, cartLinesSchema, formatCartLinesParam, parseCartLinesParam } from './checkout-cart.js';
import {
  addStorefrontCartLine,
  changeStorefrontCartQuantity,
  readStoredStorefrontCart,
  removeStorefrontCartLine,
  storedStorefrontCart,
  storefrontCartAddress,
  storefrontCartReturn,
  storefrontCartReturnAddress,
  storefrontCartSoldOutProduct,
  storefrontCartStockReturn,
  type StorefrontCartLine,
  type StorefrontCartReturn,
} from './storefront-cart-lines.js';

const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const line = (number: number, quantity = 1): StorefrontCartLine => ({ productId: id(number), quantity });
const linesOf = (count: number, quantity = 1) => Array.from({ length: count }, (_, index) => line(index, quantity));
const stored = (lines: unknown, version: unknown = 1) => JSON.stringify({ version, lines });

describe('storefront cart changes', () => {
  it('adds a line and merges a further one of the same product', () => {
    expect(addStorefrontCartLine([line(1)], line(2, 3), 10)).toEqual({ kind: 'changed', lines: [line(1), line(2, 3)] });
    expect(addStorefrontCartLine([line(1), line(2, 3)], line(2, 4), 10)).toEqual({ kind: 'changed', lines: [line(1), line(2, 7)] });
  });

  it('refuses a merged quantity above the product maximum', () => {
    expect(addStorefrontCartLine([line(1, 3)], line(1, 2), 5)).toEqual({ kind: 'changed', lines: [line(1, 5)] });
    expect(addStorefrontCartLine([line(1, 3)], line(1, 3), 5)).toEqual({ kind: 'refused', refusal: 'line_maximum' });
    expect(addStorefrontCartLine([], line(1, 100), 1000)).toEqual({ kind: 'refused', refusal: 'line_maximum' });
    expect(addStorefrontCartLine([], line(1), Number.NaN)).toEqual({ kind: 'refused', refusal: 'line_maximum' });
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('refuses the quantity %s', (quantity) => {
    expect(addStorefrontCartLine([line(1, 5)], line(1, quantity), 10)).toEqual({ kind: 'refused', refusal: 'invalid_quantity' });
    expect(changeStorefrontCartQuantity([line(1, 5)], line(1, quantity), 10)).toEqual({ kind: 'refused', refusal: 'invalid_quantity' });
  });

  it('holds as many lines as the hosted cart takes', () => {
    const full = addStorefrontCartLine(linesOf(CART_MAX_LINES - 1), line(500), 10);
    if (full.kind !== 'changed') throw new Error('The last line was refused');
    expect(cartLinesSchema.safeParse(full.lines).success).toBe(true);
    expect(cartLinesSchema.safeParse([...full.lines, line(501)]).success).toBe(false);
    expect(addStorefrontCartLine(full.lines, line(501), 10)).toEqual({ kind: 'refused', refusal: 'line_limit' });
    expect(addStorefrontCartLine(full.lines, line(500), 10)).toMatchObject({ kind: 'changed' });
  });

  it('holds as many units as the hosted cart takes', () => {
    const almostFull = [line(1, 99), line(2, 99), line(3)];
    const full = changeStorefrontCartQuantity(almostFull, line(3, 2), 99);
    if (full.kind !== 'changed') throw new Error('The last unit was refused');
    expect(full.lines.reduce((sum, { quantity }) => sum + quantity, 0)).toBe(CART_MAX_UNITS);
    expect(cartLinesSchema.safeParse(full.lines).success).toBe(true);
    expect(cartLinesSchema.safeParse([line(1, 99), line(2, 99), line(3, 3)]).success).toBe(false);
    expect(changeStorefrontCartQuantity(full.lines, line(3, 3), 99)).toEqual({ kind: 'refused', refusal: 'unit_limit' });
    expect(addStorefrontCartLine(full.lines, line(4), 99)).toEqual({ kind: 'refused', refusal: 'unit_limit' });
  });

  it('changes and removes only a line the cart holds', () => {
    expect(changeStorefrontCartQuantity([line(1), line(2)], line(2, 4), 5)).toEqual({ kind: 'changed', lines: [line(1), line(2, 4)] });
    expect(changeStorefrontCartQuantity([line(1)], line(2, 4), 5)).toEqual({ kind: 'changed', lines: [line(1)] });
    expect(removeStorefrontCartLine([line(1), line(2)], id(1))).toEqual([line(2)]);
    expect(removeStorefrontCartLine([line(1)], id(2))).toEqual([line(1)]);
  });
});

describe('stored storefront cart', () => {
  it('reads back what it stored', () => {
    expect(readStoredStorefrontCart(storedStorefrontCart([line(1, 2), line(2)]))).toEqual([line(1, 2), line(2)]);
  });

  it.each<[string, string | null]>([
    ['nothing', null],
    ['an empty text', ''],
    ['cut-off text', '{"version":1,"lines":[{"prod'],
    ['null', 'null'],
    ['a number', '7'],
    ['a list without a version', JSON.stringify([line(1)])],
    ['an object without a version', JSON.stringify({ lines: [line(1)] })],
    ['another version', stored([line(1)], 0)],
    ['a version as text', stored([line(1)], '1')],
    ['lines that are not a list', stored({ 0: line(1) })],
    ['no lines', JSON.stringify({ version: 1 })],
  ])('reads %s as an empty cart', (_, value) => {
    expect(readStoredStorefrontCart(value)).toEqual([]);
  });

  it('keeps the usable lines of a damaged cart and nothing else of them', () => {
    expect(readStoredStorefrontCart(stored([
      null, 'text', [], {}, { productId: id(1) }, { quantity: 1 },
      { productId: 7, quantity: 1 },
      { productId: '"><script>alert(1)</script>', quantity: 1 },
      { productId: 'https://example.com/', quantity: 1 },
      { productId: `${id(1)}~${id(2)}.1`, quantity: 1 },
      { productId: `${id(1)}\n`, quantity: 1 },
      line(1, 0), line(1, -4), line(1, 1.5), line(1, 100), { productId: id(1), quantity: '2' },
      { ...line(3, 2), title: '<b>Poster</b>', return: 'https://example.com/' },
      { productId: 'ABCDEF00-0000-4000-8000-000000000001', quantity: 1 },
    ]))).toEqual([line(3, 2), { productId: 'abcdef00-0000-4000-8000-000000000001', quantity: 1 }]);
  });

  it('merges repeated lines and drops what exceeds the limits', () => {
    expect(readStoredStorefrontCart(stored([line(1, 2), line(1, 3)]))).toEqual([line(1, 5)]);
    expect(readStoredStorefrontCart(stored(linesOf(CART_MAX_LINES + 5)))).toEqual(linesOf(CART_MAX_LINES));
    expect(readStoredStorefrontCart(stored([line(1, 99), line(2, 99), line(3, 99), line(4, 2)]))).toEqual([line(1, 99), line(2, 99), line(4, 2)]);
  });

  it('always yields lines the hosted cart parses unchanged', () => {
    for (const lines of [linesOf(CART_MAX_LINES, 10), [line(1, CART_PHYSICAL_LINE_MAX_QUANTITY)], [{ productId: 'ffffffff-ffff-ffff-ffff-ffffffffffff', quantity: 1 }]]) {
      const read = readStoredStorefrontCart(stored(lines));
      expect(read).toEqual(lines);
      expect(parseCartLinesParam(formatCartLinesParam(read))).toEqual(read);
    }
  });
});

describe('storefront cart addresses', () => {
  const handoffId = '00000000-0000-4000-8000-0000000000c1';
  const otherHandoffId = '00000000-0000-4000-8000-0000000000c2';

  it('asks its own page for the stored lines', () => {
    expect(storefrontCartAddress([])).toBe('/cart');
    const address = new URL(storefrontCartAddress([line(1, 2), line(2)]), 'https://shop.example.net');
    expect(address.pathname).toBe('/cart');
    expect(parseCartLinesParam(address.searchParams.get('lines'))).toEqual([line(1, 2), line(2)]);
  });

  it.each<[string, StorefrontCartReturn | null]>([
    [`?handoff=${handoffId}&checkout_ref=one&status=paid`, 'paid'],
    [`?status=paid&handoff=${otherHandoffId}`, 'paid_without_handoff'],
    ['?checkout_ref=one&status=paid', 'paid_without_handoff'],
    ['?status=pending', 'pending'],
    ['?status=sold_out&product=one', 'sold_out'],
    ['', null],
    ['?status=cancelled', null],
    ['?status=PAID', null],
    ['?status=paid%20', null],
    ['?paid=status', null],
  ])('reads the outcome of %j', (query, outcome) => {
    expect(storefrontCartReturn(query, handoffId)).toBe(outcome);
  });

  it.each([
    null, '', '1', 'true', 'null', '{}', 'paid', otherHandoffId,
    handoffId.toUpperCase(), ` ${handoffId}`, `${handoffId}\n`, JSON.stringify(handoffId),
  ])('does not take a paid return for the end of a checkout with the stored marker %j', (marker) => {
    expect(storefrontCartReturn(`?handoff=${handoffId}&status=paid`, marker)).toBe('paid_without_handoff');
    expect(storefrontCartReturn('?status=pending', marker)).toBe('pending');
    expect(storefrontCartReturn('?status=cancelled', marker)).toBeNull();
  });

  it('sends the buyer of a refused order back to the cart with the product that is short', () => {
    const returnUrl = storefrontCartReturnAddress({ storefrontOrigin: 'https://shop.example.net', otherCartHost: null, handoffId });
    const address = storefrontCartStockReturn({ returnUrl, storefrontOrigin: 'https://shop.example.net', productId: id(1) });

    expect(returnUrl).toBe(`https://shop.example.net/cart?handoff=${handoffId}`);
    expect(address).toBe(`https://shop.example.net/cart?status=sold_out&product=${id(1)}`);
    expect(storefrontCartSoldOutProduct(new URL(address ?? '').search)).toBe(id(1));
  });

  it('keeps the host that stores the cart in the address of a refused order', () => {
    const returnUrl = storefrontCartReturnAddress({ storefrontOrigin: 'https://shop.example.net', otherCartHost: 'alias.example.net', handoffId });
    const address = storefrontCartStockReturn({ returnUrl, storefrontOrigin: 'https://shop.example.net', productId: id(1) });

    expect(returnUrl).toBe(`https://shop.example.net/cart?host=alias.example.net&handoff=${handoffId}`);
    expect(address).toBe(`https://shop.example.net/cart?host=alias.example.net&status=sold_out&product=${id(1)}`);
  });

  it.each([
    null, 'https://shop.example.net/', 'https://shop.example.net/cart', 'https://shop.example.net/cart?', 'https://shop.example.net/cart?order=88',
    'https://shop.example.net/cart?handoff=', 'https://shop.example.net/cart?host=alias.example.net',
    ...[
      'https://shop.example.net/cart?host=&', 'https://shop.example.net/cart?order=88&', 'https://shop.example.net/cart?host=alias.example.net&order=88&',
      'https://shop.example.net/cart?host=alias.example.net&host=other.example.net&', 'https://shop.example.net/cart?host=alias.example.net?',
      'https://shop.example.net/cart/?', 'https://shop.example.net/p/poster?', 'https://alias.example.net/cart?host=alias.example.net&',
      'https://shop.example.com/cart?', 'https://shop.example.net.example.com/cart?', 'http://shop.example.net/cart?',
    ].map((start) => `${start}handoff=${handoffId}`),
    ...['&order=88', '&host=alias.example.net', '&handoff=other', '#top', '?order=88'].map((end) => `https://shop.example.net/cart?handoff=${handoffId}${end}`),
  ])('sends nobody back to the cart from the return address %j', (returnUrl) => {
    expect(storefrontCartStockReturn({ returnUrl, storefrontOrigin: 'https://shop.example.net', productId: id(1) })).toBeNull();
  });

  it.each(['', '?product=one', '?status=paid&product=one', '?status=sold_out'])('reads no refused product from %j', (query) => {
    expect(storefrontCartSoldOutProduct(query)).toBeNull();
  });

  it.each(['?status=paid', '?handoff=&status=paid'])('does not take %j for the end of a checkout when nothing is stored', (query) => {
    expect(storefrontCartReturn(query, null)).toBe('paid_without_handoff');
    expect(storefrontCartReturn(query, '')).toBe('paid_without_handoff');
  });
});
