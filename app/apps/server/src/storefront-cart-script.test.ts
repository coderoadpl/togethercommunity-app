// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { API_PATHS } from '#core/contract/index.js';
import { parseCartLinesParam } from '#core/domain/checkout-cart.js';
import { storefrontCart, type storefrontCartSourceSchema } from '#core/domain/storefront-cart.js';
import {
  STOREFRONT_CART_HANDOFF_STORAGE_KEY,
  STOREFRONT_CART_STORAGE_KEY,
  storedStorefrontCart,
  type StorefrontCartLine,
} from '#core/domain/storefront-cart-lines.js';

import { cartPageMarkup } from './storefront-cart-page.js';
import { STOREFRONT_CART_SCRIPT } from './storefront-cart-script.js';
import { storefrontCopyEn } from './storefront-copy.en.js';

type Source = ReturnType<typeof storefrontCartSourceSchema.parse>[number];
interface Answer { ok: boolean; redirected: boolean; json: () => Promise<unknown>; text: () => Promise<string> }

const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const poster = id(1);
const mug = id(2);
const offer = (number: number, overrides: Partial<Source> = {}): Source => ({
  id: id(number), slug: `product-${String(number)}`, title: `Product ${String(number)}`, type: 'physical', currency: 'EUR',
  prices: [{ kind: 'one_time', interval: null, amountCents: 1000, currency: 'EUR' }],
  vatRate: 23, personalization: null, stock: { soldOut: false, low: false }, maxQuantity: 5, ...overrides,
});
const soldOut = { stock: { soldOut: true, low: false }, maxQuantity: 0 };
const cheaper = { prices: [{ kind: 'one_time', interval: null, amountCents: 700, currency: 'EUR' }] } satisfies Partial<Source>;
const settled = () => new Promise((resolve) => { setTimeout(resolve, 5); });
const query = (selector: string) => document.querySelector<HTMLElement>(selector);
const checkout = () => query('[data-cart-checkout]');
const notice = () => { const shown = query('[data-cart-notice]'); return shown?.hidden === false ? shown.textContent : null; };
const states = () => [...document.querySelectorAll('[data-cart-state]')].map((line) => line.getAttribute('data-cart-state'));
const marker = () => localStorage.getItem(STOREFRONT_CART_HANDOFF_STORAGE_KEY);
const answerWith = (body: unknown): Answer => ({ ok: true, redirected: false, json: async () => body, text: async () => String(body) });

describe('cart script of the storefront', () => {
  const removals: (() => void)[] = [];
  beforeEach(() => {
    localStorage.clear();
    for (const target of [window, document]) {
      const add = target.addEventListener.bind(target);
      vi.spyOn(target, 'addEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject) => {
        add(type, listener);
        removals.push(() => { target.removeEventListener(type, listener); });
      });
    }
    vi.stubGlobal('addEventListener', window.addEventListener);
  });
  afterEach(() => {
    for (const remove of removals.splice(0)) remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const openCart = async (input: { lines?: StorefrontCartLine[]; products?: Source[]; address?: string; holdOffers?: boolean } = {}) => {
    const { lines = [{ productId: poster, quantity: 2 }, { productId: mug, quantity: 1 }], address = '/cart' } = input;
    const shop = { products: input.products ?? [offer(1), offer(2)], offersFail: false, cartFails: false, cartRedirected: false, unreadable: new Set<string>() };
    const held: (() => void)[] = [];
    let holdsOffers = input.holdOffers ?? false;
    let holdsSections = false;
    const requests: string[] = [];
    let rendered = 0;
    const markup = (query: string | null): string => {
      rendered += 1;
      return cartPageMarkup({ kind: 'cart', cartOrigin: location.origin, cart: storefrontCart({
        lines: parseCartLinesParam(query) ?? [], products: shop.products, handoffId: `handoff-${String(rendered)}`,
        checkoutOrigin: 'https://pay.example.net', storefrontOrigin: 'https://shop.example.net', cartOrigin: 'https://shop.example.net',
      }) }, storefrontCopyEn, 'en', '/shop');
    };
    const respond = (url: URL): Answer => {
      const isOffer = url.pathname === API_PATHS.publicOffer;
      const productRef = url.searchParams.get('productRef') ?? '';
      if (isOffer ? shop.offersFail || shop.unreadable.has(productRef) : shop.cartFails) throw new Error('Connection lost');
      if (!isOffer) return { ...answerWith(markup(url.searchParams.get('lines'))), redirected: shop.cartRedirected };
      return answerWith(
        { ok: true, data: { products: shop.products
          .filter((product) => product.id === productRef)
          .map((product) => ({ priceCents: product.prices[0]?.amountCents, variants: [], ...product })) } });
    };
    vi.stubGlobal('fetch', (address: string, init: { signal?: AbortSignal } = {}) => new Promise((resolve, reject) => {
      requests.push(address);
      init.signal?.addEventListener('abort', () => { reject(new Error('Aborted')); });
      const settle = () => {
        try {
          resolve(respond(new URL(address, 'https://shop.example.net')));
        } catch (error) {
          reject(error);
        }
      };
      if (address.startsWith(API_PATHS.publicOffer) ? holdsOffers : holdsSections) held.push(settle);
      else settle();
    }));
    localStorage.setItem(STOREFRONT_CART_STORAGE_KEY, storedStorefrontCart(lines));
    window.history.replaceState(null, '', address);
    document.body.innerHTML = `<main>${markup(null)}</main>`;
    const handoffs: { address: string | null; marker: string | null }[] = [];
    new Function(STOREFRONT_CART_SCRIPT)();
    window.addEventListener('click', (event) => {
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      if (link === null || event.defaultPrevented) return;
      event.preventDefault();
      handoffs.push({ address: link.getAttribute('href'), marker: marker() });
    });
    await settled();
    return {
      shop, handoffs, held,
      hold: () => { holdsOffers = true; },
      holdSections: () => { holdsSections = true; },
      release: async (count = held.length) => { held.splice(0, count).forEach((settle) => { settle(); }); await settled(); },
      reads: () => requests.filter((request) => request.startsWith(API_PATHS.publicOffer)),
      sections: () => requests.filter((request) => request.startsWith('/cart')),
      follow: async () => { checkout()?.click(); await settled(); },
    };
  };

  it('reads the offer of every line again on load and leaves a matching cart alone', async () => {
    const { reads, sections } = await openCart();

    expect(reads()).toEqual([poster, mug].map((product) => `${API_PATHS.publicOffer}?productRef=${product}`));
    expect(sections()).toHaveLength(1);
    expect(checkout()?.hasAttribute('href')).toBe(true);
  });

  it('reads a full cart one time per line, four lines at once', async () => {
    const numbers = Array.from({ length: 20 }, (_, index) => index + 1);
    const { reads, held, release } = await openCart({
      lines: numbers.map((number) => ({ productId: id(number), quantity: 1 })), products: numbers.map((number) => offer(number)), holdOffers: true,
    });
    expect(held).toHaveLength(4);
    await release(1);
    expect(held).toHaveLength(4);
    expect(reads()).toHaveLength(5);
    for (let round = 0; round < 5; round += 1) await release();

    expect(new Set(reads()).size).toBe(20);
    expect(reads()).toHaveLength(20);
  });

  it.each<[string, Partial<Source> | null, string[], string]>([
    ['sold out', soldOut, ['sold_out', 'ready'], storefrontCopyEn.cartBlockedLines],
    ['short of the quantity', { maxQuantity: 1 }, ['above_maximum', 'ready'], storefrontCopyEn.cartBlockedLines],
    ['gone', null, ['missing', 'ready'], storefrontCopyEn.cartBlockedLines],
    ['cheaper', cheaper, ['ready', 'ready'], 'Total: €24'],
  ])('shows the cart again once a product turns out to be %s', async (_name, change, expected, summary) => {
    const { shop, sections, release } = await openCart({ holdOffers: true });
    expect(states()).toEqual(['ready', 'ready']);
    shop.products = change === null ? [offer(2)] : [offer(1, change), offer(2)];
    await release();

    expect(sections()).toHaveLength(2);
    expect(states()).toEqual(expected);
    expect(query('[data-storefront-cart]')?.textContent).toContain(summary);
  });

  it('keeps the cart as served and hands it off when the offers cannot be read', async () => {
    const { shop, handoffs, sections, follow } = await openCart();
    shop.offersFail = true;
    await follow();

    expect(sections()).toHaveLength(1);
    expect(notice()).toBeNull();
    expect(handoffs).toHaveLength(1);
  });

  it('waits four seconds at most for all the reads before the handoff', async () => {
    const limit = new AbortController();
    const { hold, handoffs, reads, follow } = await openCart();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    hold();
    await follow();
    expect(handoffs).toEqual([]);
    limit.abort();
    await settled();

    expect(timeout.mock.calls).toEqual([[4000]]);
    expect(reads()).toHaveLength(4);
    expect(handoffs).toHaveLength(1);
  });

  it('drops the reads of a cart the buyer has changed since', async () => {
    const { shop, sections, release } = await openCart({ holdOffers: true });
    const field = document.querySelector(`[data-cart-quantity="${poster}"]`);
    if (!(field instanceof HTMLInputElement)) throw new Error('The cart has no quantity field');
    field.value = '3';
    field.dispatchEvent(new Event('change', { bubbles: true }));
    await settled();
    shop.products = [offer(1, soldOut), offer(2)];
    await release();

    expect(sections()).toHaveLength(2);
    expect(states()).toEqual(['ready', 'ready']);
  });

  it('hands off after a fresh read and marks the handoff only then', async () => {
    const { hold, release, handoffs, reads, follow } = await openCart();
    hold();
    await follow();
    await follow();
    expect(handoffs).toEqual([]);
    expect(marker()).toBeNull();
    expect(reads()).toHaveLength(4);
    await release();

    expect(handoffs).toEqual([{ address: checkout()?.getAttribute('href'), marker: checkout()?.dataset.cartHandoff }]);
    await follow();
    await release();
    expect(handoffs).toHaveLength(2);
  });

  it('stops the handoff when a product sold out after the cart was opened', async () => {
    const { shop, handoffs, follow } = await openCart();
    shop.products = [offer(1), offer(2, soldOut)];
    await follow();

    expect(handoffs).toEqual([]);
    expect(marker()).toBeNull();
    expect(states()).toEqual(['ready', 'sold_out']);
    expect(checkout()).toBeNull();
  });

  it.each<[string, Partial<Source>]>([
    ['its VAT rate', { vatRate: null }],
    ['its one price in the base currency', { currency: 'USD' }],
  ])('stops the handoff when a product lost %s and nothing else changed', async (_name, change) => {
    const prices = [...offer(1).prices, { kind: 'one_time' as const, interval: null, amountCents: 4000, currency: 'PLN' }];
    const { shop, handoffs, follow } = await openCart({ products: [offer(1, { prices }), offer(2)] });
    shop.products = [offer(1, { prices, ...change }), offer(2)];
    await follow();

    expect(handoffs).toEqual([]);
    expect(states()).toEqual(['unavailable', 'ready']);
  });

  it('continues the handoff after it corrected a price', async () => {
    const { shop, handoffs, follow } = await openCart();
    shop.products = [offer(1, cheaper), offer(2)];
    await follow();

    expect(query('[data-testid="storefront-cart-total"]')?.textContent).toBe('Total: €24');
    expect(handoffs).toEqual([{ address: checkout()?.getAttribute('href'), marker: 'handoff-3' }]);
  });

  it('stops the handoff and says so when a changed cart cannot be loaded', async () => {
    const { shop, handoffs, follow } = await openCart();
    shop.products = [offer(1), offer(2, soldOut)];
    shop.cartFails = true;
    await follow();

    expect(handoffs).toEqual([]);
    expect(notice()).toBe(storefrontCopyEn.cartLoadFailed);
  });

  it('says so when the section comes from a redirected address', async () => {
    const { shop, handoffs, follow } = await openCart();
    shop.products = [offer(1), offer(2, soldOut)];
    shop.cartRedirected = true;
    await follow();

    expect(handoffs).toEqual([]);
    expect(states()).toEqual(['ready', 'ready']);
    expect(notice()).toBe(storefrontCopyEn.cartLoadFailed);
  });

  it('gives up on a section that does not arrive within ten seconds', async () => {
    const { shop, handoffs, holdSections, follow } = await openCart();
    const limits: { milliseconds: number; limit: AbortController }[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
      const limit = new AbortController();
      limits.push({ milliseconds, limit });
      return limit.signal;
    });
    shop.products = [offer(1), offer(2, soldOut)];
    holdSections();
    await follow();
    expect(notice()).toBeNull();
    expect(limits.map(({ milliseconds }) => milliseconds)).toEqual([4000, 10_000]);
    limits[1]?.limit.abort();
    await settled();

    expect(notice()).toBe(storefrontCopyEn.cartLoadFailed);
    expect(handoffs).toEqual([]);
    expect(checkout()?.hasAttribute('href')).toBe(false);
  });

  it('reads on after lines that cannot be read', async () => {
    const numbers = [1, 2, 3, 4, 5];
    const { shop, handoffs, follow } = await openCart({
      lines: numbers.map((number) => ({ productId: id(number), quantity: 1 })), products: numbers.map((number) => offer(number)),
    });
    shop.unreadable = new Set([1, 2, 3, 4].map(id));
    shop.products = numbers.map((number) => offer(number, number === 5 ? soldOut : {}));
    await follow();

    expect(states()).toEqual(['ready', 'ready', 'ready', 'ready', 'sold_out']);
    expect(handoffs).toEqual([]);
  });

  it.each([[true, 'reads the cart again', 'sold_out'], [false, 'leaves the cart alone', 'ready']])('with persisted=%s on pageshow %s', async (persisted, _name, state) => {
    const { shop, reads } = await openCart();
    shop.products = [offer(1), offer(2, soldOut)];
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }));
    await settled();

    expect(states()).toEqual(['ready', state]);
    expect(reads().length > 2).toBe(persisted);
  });

  it('leaves the checkout closed while the quantity shown is not confirmed yet', async () => {
    const { hold, release, handoffs, follow } = await openCart();
    const field = document.querySelector(`[data-cart-quantity="${poster}"]`);
    if (!(field instanceof HTMLInputElement)) throw new Error('The cart has no quantity field');
    hold();
    await follow();
    field.value = '1';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await release();
    expect(handoffs).toEqual([]);
    expect(marker()).toBeNull();
    expect(checkout()?.hasAttribute('aria-busy')).toBe(false);
    field.dispatchEvent(new Event('change', { bubbles: true }));
    await settled();
    await follow();
    await release();

    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]?.address).toContain(encodeURIComponent(`${poster}.1`));
  });

  it('shows the checkout link as busy only while its own check runs', async () => {
    const { hold, release, follow } = await openCart();
    expect(checkout()?.hasAttribute('aria-busy')).toBe(false);
    hold();
    await follow();
    expect(checkout()?.getAttribute('aria-busy')).toBe('true');
    await release();

    expect(checkout()?.hasAttribute('aria-busy')).toBe(false);
  });

  it('leaves a checkout opened in another tab to the browser and marks it', async () => {
    const { handoffs, reads } = await openCart();
    checkout()?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));

    expect(handoffs).toEqual([{ address: checkout()?.getAttribute('href'), marker: checkout()?.dataset.cartHandoff }]);
    expect(reads()).toHaveLength(2);
  });

  describe('after the checkout refused the order for lack of stock', () => {
    it.each<[string, Source[], string]>([
      ['names the product', [offer(1, { maxQuantity: 1 }), offer(2)], storefrontCopyEn.cartStockRefusal.replace('{title}', 'Product 1')],
      ['has no name for a product that left the offer', [offer(2)], storefrontCopyEn.cartStockRefusalUntitled],
      ['writes a title as text', [offer(1, { maxQuantity: 1, title: '<img src=x>$&' }), offer(2)], storefrontCopyEn.cartStockRefusal.replace('{title}', () => '<img src=x>$&')],
    ])('says why, keeps the cart and %s', async (_name, products, message) => {
      localStorage.setItem(STOREFRONT_CART_HANDOFF_STORAGE_KEY, 'handoff-1');
      await openCart({ products, address: `/cart?status=sold_out&product=${poster}` });

      expect(notice()).toBe(message);
      expect(query('img')).toBeNull();
      expect(states()).toHaveLength(2);
      expect(checkout()).toBeNull();
      expect(marker()).toBeNull();
      expect(`${location.pathname}${location.search}`).toBe('/cart');
    });

    it.each([`/cart?status=sold_out&product=${id(9)}`, '/cart?status=sold_out', `/cart?product=${poster}`])('says nothing for %s', async (address) => {
      await openCart({ address });

      expect(notice()).toBeNull();
      expect(states()).toEqual(['ready', 'ready']);
    });
  });
});
