// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { API_PATHS } from '#core/contract/index.js';
import { readStoredStorefrontCart, STOREFRONT_CART_STORAGE_KEY } from '#core/domain/storefront-cart-lines.js';
import type { StorefrontOfferedProduct } from '#core/domain/storefront-live-offer.js';
import type { StorefrontProduct } from '#core/domain/storefront-product.js';

import { STOREFRONT_CART_SCRIPT } from './storefront-cart-script.js';
import { storefrontCopyEn } from './storefront-copy.en.js';
import { STOREFRONT_LIVE_STOCK_SCRIPT } from './storefront-live-stock-script.js';
import { productPageMarkup } from './storefront-product-page.js';
import { STOREFRONT_PRODUCT_SCRIPT } from './storefront-product-script.js';

const posterId = '00000000-0000-4000-8000-0000000000a1';
const largeId = '00000000-0000-4000-8000-0000000000a2';

const eur = (amountCents: number) => ({ kind: 'one_time', interval: null, amountCents, currency: 'EUR' }) as const;
const variants = [
  { slug: 'poster', label: 'A3', soldOut: false, current: true },
  { slug: 'poster-large', label: 'A2', soldOut: false, current: false },
];
const product = (overrides: Partial<StorefrontProduct> = {}): StorefrontProduct => ({
  id: posterId, slug: 'poster', title: 'Poster', descriptionHtml: '', descriptionText: '', images: [], price: { ...eur(4900), from: false }, otherPrices: [], vat: null,
  delivery: { kind: 'online' }, safety: null, variants, stock: 'available', maxQuantity: 5, singlePiece: false, cartable: true, ...overrides,
});
const offered = (overrides: Partial<StorefrontOfferedProduct> = {}): StorefrontOfferedProduct => ({
  id: posterId, type: 'physical', vatRate: 23, personalization: null, priceCents: 4900, currency: 'EUR', prices: [eur(4900)], stock: { soldOut: false, low: false }, maxQuantity: 5,
  variants: [{ slug: 'poster', soldOut: false }, { slug: 'poster-large', soldOut: false }], ...overrides,
});
const soldOut = offered({ stock: { soldOut: true, low: false }, maxQuantity: 0, variants: [{ slug: 'poster', soldOut: true }, { slug: 'poster-large', soldOut: false }] });
const markup = (overrides: Partial<StorefrontProduct> = {}, quantity = 1) => productPageMarkup(
  { kind: 'product', product: product(overrides), host: 'shop.example.net', cartOrigin: location.origin, quantity, quantityRefusal: null }, storefrontCopyEn, 'en');

const settled = () => new Promise((resolve) => { setTimeout(resolve, 0); });
const query = (selector: string) => document.querySelector<HTMLElement>(selector);
const text = (selector: string) => query(selector)?.textContent;
const soldOutLabel = '[data-testid="storefront-product-sold-out"]';

describe('live stock script of the product page', () => {
  const removals: (() => void)[] = [];
  beforeEach(() => {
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

  const openPage = (html = markup(), address = '/p/poster?buy=1', scripts = [STOREFRONT_LIVE_STOCK_SCRIPT]) => {
    window.history.replaceState(null, '', address);
    document.body.innerHTML = `<main>${html}</main>`;
    const requests: { address: string; answer: (body: unknown, ok?: boolean) => Promise<unknown>; fail: () => Promise<unknown> }[] = [];
    vi.stubGlobal('fetch', (address: string, init: { signal?: AbortSignal } = {}) => new Promise((resolve, reject) => {
      init.signal?.addEventListener('abort', () => { reject(new Error('Aborted')); });
      requests.push({
        address,
        answer: (body, isOk = true) => {
          resolve({ ok: isOk, redirected: false, json: async () => body, text: async () => String(body) });
          return settled();
        },
        fail: () => { reject(new Error('Connection lost')); return settled(); },
      });
    }));
    const handoffs: string[] = [];
    for (const script of scripts) new Function(script)();
    const recordHandoff = (event: Event) => {
      if (event.defaultPrevented || !(event.target instanceof HTMLFormElement)) return;
      event.preventDefault();
      const submitter = event instanceof SubmitEvent ? event.submitter : null;
      handoffs.push(new URLSearchParams([...new FormData(event.target, submitter)].map(([name, value]) => [name, String(value)])).toString());
    };
    document.addEventListener('submit', recordHandoff);
    const offer = (position: number, ...products: unknown[]) => requests[position]?.answer({ ok: true, data: { products } });
    const buy = () => { query('button[name="buy"]')?.click(); };
    return { requests, handoffs, offer, buy };
  };

  it('reads the public offer of the shown product again on load and leaves a matching page alone', async () => {
    const { requests, offer } = openPage();
    const before = query('article')?.outerHTML;
    await offer(0, offered());

    expect(requests.map(({ address }) => address)).toEqual([`${API_PATHS.publicOffer}?productRef=${posterId}`]);
    expect(query('article')?.outerHTML).toBe(before);
  });

  it('corrects the price, the stock label, the limit and the variants from the answer', async () => {
    const { offer } = openPage(markup({}, 4));
    await offer(0, offered({
      prices: [eur(3900), { kind: 'recurring', interval: 'month', amountCents: 900, currency: 'EUR' }],
      stock: { soldOut: false, low: true },
      maxQuantity: 2,
      variants: [{ slug: 'poster', soldOut: false }, { slug: 'poster-large', soldOut: true }],
    }));

    expect([...document.querySelectorAll('.offer-terms p')].map(({ textContent }) => textContent)).toEqual(['€39', '€9/mo.', storefrontCopyEn.stockLow]);
    expect(document.querySelector('input')?.max).toBe('2');
    expect(document.querySelector('input')?.value).toBe('2');
    expect(text('.notice[role="alert"]')).toBe(storefrontCopyEn.quantityAboveLimit.replace('{max}', '2'));
    expect(text('a[data-variant].sold-out')).toBe(`A2 · ${storefrontCopyEn.stockSoldOut}`);
  });

  it.each([['sold out', [soldOut]], ['no longer offered', []]])('replaces the purchase form with the sold-out label once the product is %s', async (_name, products) => {
    const { offer } = openPage();
    query('button[name="buy"]')?.focus();
    await offer(0, ...products);

    expect(text(soldOutLabel)).toBe(storefrontCopyEn.stockSoldOut);
    expect(query(soldOutLabel)?.getAttribute('role')).toBe('alert');
    expect(document.activeElement).toBe(query(soldOutLabel));
    expect(query('form, input, button, .stock')).toBeNull();
    expect(text('a[aria-current="page"]')).toBe(`A3 · ${storefrontCopyEn.stockSoldOut}`);
  });

  it('hands off with the entered quantity after a fresh read that allows it', async () => {
    const { requests, handoffs, offer, buy } = openPage(markup({}, 3));
    await offer(0, offered());
    buy();
    buy();
    expect(handoffs).toEqual([]);
    expect(requests).toHaveLength(2);
    await offer(1, offered({ prices: [eur(3900)] }));

    expect(handoffs).toEqual(['quantity=3&buy=1']);
    expect(text('.price')).toBe('€39');
  });

  it('blocks the handoff at once when the product sold out after the page was opened', async () => {
    const { handoffs, offer, buy } = openPage();
    await offer(0, offered());
    buy();
    await offer(1, soldOut);

    expect(handoffs).toEqual([]);
    expect(text(soldOutLabel)).toBe(storefrontCopyEn.stockSoldOut);
  });

  it('blocks a handoff above the fresh limit and lets the buyer continue with the corrected quantity', async () => {
    const { handoffs, offer, buy } = openPage(markup({}, 4));
    await offer(0, offered());
    buy();
    await offer(1, offered({ maxQuantity: 2 }));
    expect(handoffs).toEqual([]);
    expect(query('.notice')).not.toBeNull();
    buy();
    await offer(2, offered({ maxQuantity: 2 }));

    expect(handoffs).toEqual(['quantity=2&buy=1']);
  });

  it.each([[1, 2], [2, 2], [1, 9]])('asks for a new click when the quantity %i became 5 during the read with the limit %i', async (quantity, maxQuantity) => {
    const { handoffs, offer, buy } = openPage(markup({}, quantity));
    await offer(0, offered());
    buy();
    const input = document.querySelector('input');
    if (input === null) throw new Error('The page has no quantity field');
    input.value = '5';
    await offer(1, offered({ maxQuantity }));
    expect(handoffs).toEqual([]);
    expect(query('.notice[role="alert"]') !== null).toBe(maxQuantity < 5);
    buy();
    await offer(2, offered({ maxQuantity }));

    expect(handoffs).toEqual([`quantity=${String(Math.min(5, maxQuantity))}&buy=1`]);
  });

  it.each<[string, (request: ReturnType<typeof openPage>['requests'][number] | undefined) => Promise<unknown> | undefined]>([
    ['loses the connection', (request) => request?.fail()],
    ['gets an error answer', (request) => request?.answer({ ok: false, error: { code: 'internal' } }, false)],
    ['gets an answer it cannot read', (request) => request?.answer('<html>')],
  ])('leaves the page as served and does not block the handoff when the read %s', async (_name, end) => {
    const { requests, handoffs, buy } = openPage();
    const before = query('article')?.outerHTML;
    await end(requests[0]);
    expect(query('article')?.outerHTML).toBe(before);
    buy();
    await end(requests[1]);

    expect(handoffs).toEqual(['quantity=1&buy=1']);
  });

  it('waits four seconds at most for the read before the handoff', async () => {
    const { handoffs, offer, buy } = openPage();
    await offer(0, offered());
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    buy();
    await settled();
    expect(handoffs).toEqual([]);
    limit.abort();
    await settled();

    expect(timeout.mock.calls).toEqual([[4000]]);
    expect(handoffs).toEqual(['quantity=1&buy=1']);
  });

  it('writes no markup from the answer', async () => {
    const { offer } = openPage();
    const damage = '<img src=x onerror=alert(1)>';
    await offer(0, offered({ currency: damage, prices: [{ ...eur(1), currency: damage }] }));
    await offer(0, { ...soldOut, title: damage });

    expect(query('img')).toBeNull();
    expect(document.body.innerHTML).not.toContain('onerror');
  });

  it('drops the answer for a variant the buyer has left and reads the shown one', async () => {
    const { requests, offer } = openPage();
    document.body.innerHTML = `<main>${markup({ id: largeId, slug: 'poster-large' })}</main>`;
    document.dispatchEvent(new Event('storefront-product-shown'));
    await offer(1, offered({ id: largeId }));
    await offer(0, soldOut);

    expect(requests.map(({ address }) => address)).toEqual([posterId, largeId].map((id) => `${API_PATHS.publicOffer}?productRef=${id}`));
    expect(query('form.purchase')).not.toBeNull();
    expect(query(soldOutLabel)).toBeNull();
  });

  it('drops an older answer about the shown product that arrives after a newer one', async () => {
    const { offer } = openPage();
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    await offer(1, offered({ maxQuantity: 3 }));
    await offer(0, soldOut);

    expect(document.querySelector('input')?.max).toBe('3');
    expect(query(soldOutLabel)).toBeNull();
  });

  it('reads again when the browser restores the page from its history', async () => {
    const { requests } = openPage();
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
    expect(requests).toHaveLength(1);
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));

    expect(requests).toHaveLength(2);
  });

  it('loads the purchase form again from the page without starting a purchase once a sold-out product is back', async () => {
    const { requests, offer } = openPage(markup({ stock: 'sold_out', maxQuantity: 0 }));
    await offer(0, offered());
    expect(requests[1]?.address).toBe('/p/poster');
    await requests[1]?.answer(`<main>${markup()}</main>`);

    expect(query('form.purchase')).not.toBeNull();
    expect(query(soldOutLabel)).toBeNull();
  });

  it.each<[string, (request: ReturnType<typeof openPage>['requests'][number] | undefined) => Promise<unknown> | undefined]>([
    ['is an older one without a form', (request) => request?.answer(`<main>${markup({ stock: 'sold_out', maxQuantity: 0 })}</main>`)],
    ['cannot be loaded', (request) => request?.fail()],
  ])('labels a restocked product with the stock of the last read while the copy of the page %s', async (_name, end) => {
    const { requests, offer } = openPage(markup({ stock: 'sold_out', maxQuantity: 0, variants: variants.map((variant) => ({ ...variant, soldOut: variant.current })) }));
    const labels = () => [...document.querySelectorAll('.stock, .sold-out-label')].map(({ textContent }) => textContent);
    await offer(0, offered({ prices: [eur(3900)] }));
    await end(requests[1]);
    expect(requests[1]?.address).toBe('/p/poster');
    expect(query('form.purchase')).toBeNull();
    expect(text('.price')).toBe('€39');
    expect(text('a[aria-current="page"]')).toBe('A3');
    expect(labels()).toEqual([storefrontCopyEn.stockAvailable]);
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    await offer(2, soldOut);

    expect(labels()).toEqual([storefrontCopyEn.stockSoldOut]);
  });

  it('loads the quantity field from the page once more than one piece can be bought, and keeps the focus on the pressed button', async () => {
    const { requests, offer } = openPage(markup({ maxQuantity: 1 }));
    expect(document.querySelector('input')).toBeNull();
    query('button[name="buy"]')?.focus();
    await offer(0, offered());
    await requests[1]?.answer(`<main>${markup()}</main>`);

    expect(document.querySelector('input')?.max).toBe('5');
    expect(document.activeElement).toBe(query('button[name="buy"]'));
  });

  it('does not bring the purchase form back from a page loaded before a newer read found the product sold out', async () => {
    const { requests, offer } = openPage(markup({ stock: 'sold_out', maxQuantity: 0 }));
    await offer(0, offered());
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    await offer(2, soldOut);
    await requests[1]?.answer(`<main>${markup()}</main>`);

    expect(query('form.purchase')).toBeNull();
    expect(text(soldOutLabel)).toBe(storefrontCopyEn.stockSoldOut);
  });

  describe('together with the cart script', () => {
    const cart = () => readStoredStorefrontCart(localStorage.getItem(STOREFRONT_CART_STORAGE_KEY));
    const add = () => { query('[data-cart-add]')?.click(); };
    const openWithCart = (html = markup()) => {
      localStorage.clear();
      return openPage(html, '/p/poster', [STOREFRONT_PRODUCT_SCRIPT, STOREFRONT_LIVE_STOCK_SCRIPT, STOREFRONT_CART_SCRIPT]);
    };
    const servedPage = (overrides: Partial<StorefrontProduct> = {}) => `<title>Shop</title><main>${markup(overrides)}</main>`;
    const largeProduct = { id: largeId, slug: 'poster-large', variants: variants.map((variant) => ({ ...variant, current: !variant.current })) };
    const visit = (address: string) => {
      window.history.replaceState(null, '', address);
      window.dispatchEvent(new PopStateEvent('popstate'));
    };
    const notForCart = { maxQuantity: 1, singlePiece: true, cartable: false };

    it.each([
      ['a quantity field', markup({ id: posterId })],
      ['no quantity field', markup({ id: posterId }).replace(/<label>(?:(?!<\/label>).)*name="quantity".*?<\/label>/su, '')],
    ])('holds "Add to cart" to the fresh limit on a page with %s', async (_name, html) => {
      const { offer } = openWithCart(html);
      expect(document.querySelectorAll('input[name="quantity"]')).toHaveLength(html.includes('name="quantity"') ? 1 : 0);
      await offer(0, offered({ id: posterId, maxQuantity: 1 }));
      add();
      add();

      expect(cart()).toEqual([{ productId: posterId, quantity: 1 }]);
      expect(text('[data-cart-notice]')).toBe(storefrontCopyEn.cartLineMaximum.replace('{max}', '1'));
    });

    it('takes "Add to cart" for no purchase and reads nothing for it', async () => {
      const { requests, handoffs, offer } = openWithCart(markup({ id: posterId }, 2));
      await offer(0, offered({ id: posterId }));
      add();
      await settled();

      expect(cart()).toEqual([{ productId: posterId, quantity: 2 }]);
      expect(requests).toHaveLength(1);
      expect(handoffs).toEqual([]);
    });

    it('adds the shown variant after the section was replaced, up to its own fresh limit', async () => {
      const { offer } = openWithCart();
      await offer(0, offered({ id: posterId }));
      add();
      document.body.innerHTML = `<main>${markup({ id: largeId, slug: 'poster-large' })}</main>`;
      document.dispatchEvent(new Event('storefront-product-shown'));
      await offer(1, offered({ id: largeId, maxQuantity: 1 }));
      add();
      add();

      expect(cart()).toEqual([{ productId: posterId, quantity: 1 }, { productId: largeId, quantity: 1 }]);
    });

    it('takes the button away with the stock, keeps the cart and adds again once the product is back', async () => {
      const { requests, offer } = openWithCart();
      await offer(0, { ...soldOut, id: posterId });
      expect(query('[data-cart-add]')).toBeNull();
      expect(query('a[href="/cart"]')).not.toBeNull();
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      await offer(1, offered({ id: posterId }));
      await requests[2]?.answer(`<main>${markup({ id: posterId })}</main>`);
      add();

      expect(cart()).toEqual([{ productId: posterId, quantity: 1 }]);
      expect(text('[data-cart-notice]')).toBe(storefrontCopyEn.cartAdded);
    });

    it('keeps the variant of the address when a copy loaded for another address answers after Back and Forward', async () => {
      const { requests, handoffs, offer, buy } = openWithCart(markup({ maxQuantity: 1 }));
      visit('/p/poster-large');
      await offer(0, offered());
      expect(requests.map(({ address }) => address).slice(1)).toEqual(['/p/poster-large', '/p/poster-large']);
      visit('/p/poster');
      await requests[2]?.answer(servedPage(largeProduct));
      await requests[1]?.answer(servedPage(largeProduct));
      add();
      expect(cart()).toEqual([{ productId: posterId, quantity: 1 }]);

      await offer(3, offered());
      expect(requests[4]?.address).toBe('/p/poster');
      await requests[4]?.answer(servedPage());
      expect(document.querySelector('input')?.max).toBe('5');
      buy();
      await offer(5, offered());

      expect(query('form.purchase')?.getAttribute('action')).toBe('/p/poster');
      expect(handoffs).toEqual(['quantity=1&buy=1']);
    });

    it('takes no copy that shows another product than the one it read', async () => {
      const { requests, offer } = openWithCart(markup({ maxQuantity: 1 }));
      const section = query('[data-storefront-product]');
      await offer(0, offered());
      await requests[1]?.answer(servedPage({ id: largeId }));

      expect(query('[data-storefront-product]')).toBe(section);
    });

    it('drops a running copy once the buyer chooses another variant', async () => {
      const { requests, offer } = openWithCart(markup({ maxQuantity: 1 }));
      await offer(0, offered());
      const section = query('[data-storefront-product]');
      document.querySelector<HTMLElement>('a[href="/p/poster-large"]')?.click();
      expect(requests[2]?.address).toBe('/p/poster-large');
      await requests[1]?.answer(servedPage());
      expect(query('[data-storefront-product]')).toBe(section);
      await requests[2]?.answer(servedPage(largeProduct));

      expect(query('[data-cart-add]')?.dataset.cartAdd).toBe(largeId);
    });

    const back = () => { visit('/p/poster'); };
    const choose = () => { document.querySelector<HTMLElement>('a[href="/p/poster"]')?.click(); };
    it.each([
      ['a history step', 'offer', back], ['a history step', 'page', back],
      ['a variant choice', 'offer', choose], ['a variant choice', 'page', choose],
    ] as const)('buys nothing once %s follows the click and the %s answers first', async (_name, first, leave) => {
      const { requests, handoffs, offer, buy } = openWithCart();
      await offer(0, offered());
      document.querySelector<HTMLElement>('a[href="/p/poster-large"]')?.click();
      await requests[1]?.answer(servedPage(largeProduct));
      await offer(2, offered({ id: largeId }));
      buy();
      leave();
      expect(requests.slice(3).map(({ address }) => address)).toEqual([`${API_PATHS.publicOffer}?productRef=${largeId}`, '/p/poster']);
      const answers = [() => offer(3, offered({ id: largeId })), () => requests[4]?.answer(servedPage())];
      for (const answer of first === 'offer' ? answers : answers.reverse()) await answer();

      expect(handoffs).toEqual([]);
      expect(query('form.purchase')?.getAttribute('action')).toBe('/p/poster');
      await offer(5, offered());
      buy();
      await offer(6, offered());
      expect(handoffs).toEqual(['quantity=1&buy=1']);
    });

    it.each<[string, Partial<StorefrontOfferedProduct>]>([
      ['its VAT rate', { vatRate: null }],
      ['its one-time price', { prices: [{ ...eur(900), kind: 'recurring', interval: 'month' }] }],
      ['the cart to a personalization', { personalization: { label: 'Engraving' } }],
      ['the cart to its type', { type: 'membership' }],
    ])('sells one piece and nothing through the cart once the product lost %s, until it is back', async (_name, change) => {
      const { requests, handoffs, offer, buy } = openWithCart(markup({}, 2));
      query('[data-cart-add]')?.focus();
      await offer(0, offered(change));
      expect(document.activeElement).toBe(query('button[name="buy"]'));
      add();
      expect(cart()).toEqual([]);
      expect(query('[data-cart-add]')?.hidden).toBe(true);
      expect(document.querySelector('input')?.max).toBe('1');
      buy();
      await offer(1, offered(change));
      expect(handoffs).toEqual(['quantity=1&buy=1']);

      buy();
      await offer(2, offered());
      expect(requests).toHaveLength(3);
      expect(query('[data-cart-add]')?.hidden).toBe(false);
      expect(document.querySelector('input')?.max).toBe('5');
      add();
      expect(cart()).toEqual([{ productId: posterId, quantity: 1 }]);
    });

    it('takes the last piece away from the cart when only the VAT rate changed', async () => {
      const { offer } = openWithCart(markup({ maxQuantity: 1 }));
      await offer(0, offered({ maxQuantity: 1, vatRate: null }));
      add();

      expect(cart()).toEqual([]);
      expect(query('form.purchase')).not.toBeNull();
    });

    it.each([[5], [1]])('loads the cart button once a product served without a VAT rate has one, with the limit %i', async (maxQuantity) => {
      const { requests, offer } = openWithCart(markup(notForCart));
      await offer(0, offered({ maxQuantity }));
      expect(requests[1]?.address).toBe('/p/poster');
      await requests[1]?.answer(servedPage({ maxQuantity }));
      add();

      expect(cart()).toEqual([{ productId: posterId, quantity: 1 }]);
      expect(document.querySelectorAll('input[name="quantity"]')).toHaveLength(maxQuantity > 1 ? 1 : 0);
    });

    it('refuses a copy without the cart button for a page with a form', async () => {
      const { requests, offer } = openWithCart(markup(notForCart));
      const section = query('[data-storefront-product]');
      await offer(0, offered({ maxQuantity: 1 }));
      expect(requests.slice(1).map(({ address }) => address)).toEqual(['/p/poster']);
      await requests[1]?.answer(servedPage(notForCart));

      expect(query('[data-storefront-product]')).toBe(section);
    });

    it('holds an older copy to the offer that was read for it', async () => {
      const { requests, offer } = openWithCart(markup({ stock: 'sold_out', maxQuantity: 0, cartable: false }));
      await offer(0, offered({ vatRate: null, prices: [eur(3900)] }));
      await requests[1]?.answer(servedPage());
      add();

      expect(cart()).toEqual([]);
      expect(text('.price')).toBe('€39');
      expect(document.querySelector('input')?.max).toBe('1');
      expect(requests).toHaveLength(2);
    });
  });
});
