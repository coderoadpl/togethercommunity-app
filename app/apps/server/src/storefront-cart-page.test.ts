import { describe, expect, it } from 'vitest';

import type { Language } from '#core/domain/index.js';
import type { StorefrontCart, StorefrontCartItem } from '#core/domain/storefront-cart.js';
import { STOREFRONT_DEFAULT_ACCENT } from '#core/domain/storefront-shell.js';

import { storefrontCopyEn } from './storefront-copy.en.js';
import { storefrontCopyPl } from './storefront-copy.pl.js';
import { renderStorefrontPage } from './storefront-pages.js';

const shopName = 'Acme';
const posterId = '00000000-0000-4000-8000-0000000000a1';
const address = `https://pay.example.net/checkout/cart/pay?lines=${posterId}.2&return=https%3A%2F%2Fshop.example.net%2Fcart`;
const poster = { productId: posterId, quantity: 2, offerTerms: '5~one_time..4900.EUR', slug: 'poster', title: 'Poster' };
const ready: StorefrontCartItem = { ...poster, state: 'ready', unitPrice: { amountCents: 4900, currency: 'EUR' }, maxQuantity: 5 };
const open: StorefrontCart['handoff'] = { kind: 'open', id: 'handoff-one', address, total: { amountCents: 9800, currency: 'EUR' } };
const cartHtml = (cart: StorefrontCart, language: Language = 'en'): string => renderStorefrontPage({
  shell: {
    name: shopName, language, logo: null, faviconPath: null, accent: STOREFRONT_DEFAULT_ACCENT,
    termsUrl: null, privacyUrl: null, supportUrl: null, socialLinks: [],
  },
  page: { kind: 'cart', cart, cartOrigin: 'https://shop.example.net' },
  cataloguePath: '/shop',
  storefront: { origin: 'https://shop.example.net', cataloguePath: '/shop' },
  nonce: 'n',
});
const blockedWith = (item: StorefrontCartItem) => cartHtml({ items: [item], handoff: { kind: 'blocked', reason: 'lines' } });

describe('storefront cart page', () => {
  it('shows the products, their prices, the total and the way to the checkout', () => {
    const html = cartHtml({ items: [ready], handoff: open });

    expect(html).toContain('<a href="/p/poster">Poster</a>');
    expect(html).toContain('<p class="price">€98</p><p class="note">€49 each</p>');
    expect(html).toContain('min="1" max="5" step="1" value="2"');
    expect(html).toContain('data-testid="storefront-cart-total">Total: €98</p>');
    expect(html).toContain(`<a class="checkout" href="${address.replaceAll('&', '&amp;')}"`);
    expect(html).toContain('data-cart-checkout data-cart-handoff="handoff-one"');
    expect(html).toContain('data-storefront-cart data-shop-origin="https://shop.example.net"');
    expect(html).toContain('<a href="/shop">Continue shopping</a>');
    expect(html).toContain(`data-cart-product="${posterId}" data-cart-offer="${poster.offerTerms}"`);
  });

  it.each([['en', storefrontCopyEn], ['pl', storefrontCopyPl]] as const)('describes itself in %s at its address on the Storefront origin', (language, copy) => {
    const description = copy.cartDescription.replace('{name}', shopName);
    const html = cartHtml({ items: [ready], handoff: open }, language);

    expect(description).toContain(shopName);
    expect(html).toContain(`<meta name="description" content="${description}">`);
    expect(html).toContain('<link rel="canonical" href="https://shop.example.net/cart">');
  });

  it('keeps the cart hidden until the script runs and says without scripts how to buy', () => {
    const html = cartHtml({ items: [], handoff: null });

    expect(html).toMatch(/<section class="cart"[^>]* hidden>/u);
    expect(/<noscript>.*<\/noscript>/su.exec(html)?.[0]).toContain(storefrontCopyEn.cartNeedsScripts);
    expect(html).toContain(storefrontCopyEn.cartEmpty);
    expect(html).not.toContain('data-testid="storefront-cart-checkout"');
  });

  it.each<[string, StorefrontCartItem, string]>([
    ['gone', { productId: posterId, quantity: 2, offerTerms: '', state: 'missing' }, storefrontCopyEn.cartProductMissing],
    ['not for the cart', { ...poster, state: 'unavailable' }, storefrontCopyEn.cartProductUnavailable],
    ['sold out', { ...poster, state: 'sold_out' }, storefrontCopyEn.stockSoldOut],
    ['above the maximum', { ...ready, state: 'above_maximum', maxQuantity: 1 }, 'You can buy at most 1 now. Lower the quantity.'],
  ])('marks a product that is %s, lets the buyer remove it and links no checkout', (_, item, reason) => {
    const html = blockedWith(item);

    expect(html).toContain(`<p class="problem">${reason}</p>`);
    expect(html).toContain(`data-cart-remove="${posterId}"`);
    expect(html).toContain(storefrontCopyEn.cartBlockedLines);
    expect(html).not.toContain('data-testid="storefront-cart-checkout"');
  });

  it('names the "Remove" button of every line differently, also without a product title', () => {
    const missing = (suffix: string): StorefrontCartItem => ({ productId: `00000000-0000-4000-8000-0000000000${suffix}`, quantity: 1, offerTerms: '', state: 'missing' });
    const html = cartHtml({ items: [ready, missing('b1'), missing('b2')], handoff: { kind: 'blocked', reason: 'lines' } });
    const names = [...html.matchAll(/<button type="button" aria-label="([^"]*)" data-cart-remove=/gu)].map(([, name]) => name);

    expect(names).toEqual(['Remove: Poster', 'Remove: unavailable product, line 2 of the cart', 'Remove: unavailable product, line 3 of the cart']);
  });

  it('says that the products are sold in different currencies', () => {
    expect(cartHtml({ items: [ready], handoff: { kind: 'blocked', reason: 'currencies' } })).toContain(storefrontCopyEn.cartBlockedCurrencies);
  });

  it('escapes hostile product values for their context', () => {
    const hostile = '"><script>alert(1)</script><img src=x onerror=alert(1)>';
    const html = cartHtml({ items: [{ ...ready, productId: hostile, slug: hostile, title: hostile }], handoff: { kind: 'open', id: hostile, address: hostile, total: { amountCents: 9800, currency: 'EUR' } } });

    expect(html.match(/<script\b/gu)).toEqual(['<script']);
    expect(html).not.toMatch(/<img\b/u);
    expect(html.replace(/"[^"]*"/gu, '""')).not.toMatch(/<[^>]*\son\w+=/u);
    expect(html).toContain('href="/p/%22%3E%3Cscript%3E');
  });

  it.each([['en', storefrontCopyEn], ['pl', storefrontCopyPl]] as const)('renders the %s copy and messages', (language, copy) => {
    const html = cartHtml({ items: [ready], handoff: open }, language);

    for (const text of [copy.cartTitle, copy.cartRemove, copy.quantity, copy.cartCheckout, copy.cartDeliveryNote, copy.continueShopping]) expect(html).toContain(text);
    expect(html).toContain(`data-paid="${copy.cartPaid}"`);
    expect(html).toContain(`data-paid_without_handoff="${copy.cartPaidWithoutHandoff}"`);
    expect(html).toContain(`data-sold_out="${copy.cartStockRefusal}"`);
    expect(html).toContain(`data-sold_out_untitled="${copy.cartStockRefusalUntitled}"`);
    expect(html).toContain(`data-line_limit="${copy.cartLineLimit.replace('{max}', '20')}"`);
    expect(html).toContain(`data-unit_limit="${copy.cartUnitLimit.replace('{max}', '200')}"`);
  });
});
