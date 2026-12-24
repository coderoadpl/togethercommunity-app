import { describe, expect, it } from 'vitest';

import type { Language } from '#core/domain/index.js';
import type { StorefrontProduct } from '#core/domain/storefront-product.js';
import { STOREFRONT_DEFAULT_ACCENT } from '#core/domain/storefront-shell.js';

import { storefrontCopyEn } from './storefront-copy.en.js';
import { storefrontCopyPl } from './storefront-copy.pl.js';
import { renderStorefrontPage } from './storefront-pages.js';
import type { StorefrontProductPage } from './storefront-product-page.js';

const price = (amountCents: number, terms: Partial<StorefrontProduct['price']> = {}): StorefrontProduct['price'] =>
  ({ kind: 'one_time', interval: null, amountCents, currency: 'EUR', from: false, ...terms });
const product = (overrides: Partial<StorefrontProduct> = {}): StorefrontProduct => ({
  id: 'poster',
  slug: 'poster',
  title: 'Poster',
  descriptionHtml: '',
  images: [],
  price: price(4900),
  otherPrices: [],
  vat: null,
  delivery: { kind: 'online' },
  safety: null,
  variants: [],
  stock: 'available',
  maxQuantity: 5,
  singlePiece: false,
  cartable: true,
  ...overrides,
});
const pageHtml = (overrides: Partial<StorefrontProduct> = {}, page: Partial<StorefrontProductPage> = {}, language: Language = 'en'): string => renderStorefrontPage({
  shell: {
    name: 'Acme', language, logo: null, faviconPath: null, accent: STOREFRONT_DEFAULT_ACCENT,
    termsUrl: null, privacyUrl: null, supportUrl: null, socialLinks: [],
  },
  page: { kind: 'product', product: product(overrides), host: 'shop.example.net', quantity: 1, quantityRefusal: null, ...page },
  cataloguePath: '/',
  nonce: 'n',
});
const variants = [
  { slug: 'poster', label: 'A3', soldOut: false, current: true },
  { slug: 'poster-large', label: 'A2', soldOut: false, current: false },
  { slug: 'poster-huge', label: 'A1', soldOut: true, current: false },
];
const party = (name: string) => ({ name, address: '1 Example Street', email: 'safety@example.com' });
const safety: NonNullable<StorefrontProduct['safety']> = {
  manufacturer: party('Example Works'), responsiblePerson: party('Example Agent'), model: 'P-1', batch: 'B-7',
  warningsHtml: '<p>Keep dry.</p>', instructionsUrl: 'https://example.org/manual.pdf',
};

describe('storefront product page', () => {
  it('links every variant to its own page as a plain link that keeps the quantity', () => {
    const html = pageHtml({ variants }, { quantity: 3 });

    expect(html).toContain('<a href="/p/poster?quantity=3" data-variant aria-current="page">A3</a>');
    expect(html).toContain('<a href="/p/poster-large?quantity=3" data-variant>A2</a>');
    expect(html).toContain('<a href="/p/poster-huge?quantity=3" data-variant class="sold-out">A1 · Sold out</a>');
    expect(pageHtml({ variants })).toContain('<a href="/p/poster-large" data-variant>A2</a>');
    expect(pageHtml()).not.toContain('data-variant>');
  });

  it('buys through a plain form that is bounded by the purchase limit', () => {
    const html = pageHtml({}, { quantity: 2 });

    expect(html).toContain('<form class="purchase" method="get" action="/p/poster"');
    expect(html).toContain('<input type="number" name="quantity" min="1" max="5" step="1" value="2" required');
    expect(html).toContain('<button type="submit" name="buy" value="1">Buy now</button>');
  });

  it('carries the offer it shows for the live stock read, with the limit wording only where a quantity can be chosen', () => {
    const attribute = (html: string, name: string): string | undefined =>
      new RegExp(`${name}="([^"]*)"`, 'u').exec(html)?.[1]?.replaceAll('&quot;', '"');
    const html = pageHtml({ variants });

    expect(JSON.parse(attribute(html, 'data-live-offer') ?? '')).toEqual({
      productId: 'poster',
      singlePiece: false,
      prices: [{ kind: 'one_time', interval: null, amountCents: 4900, currency: 'EUR' }],
      stock: 'available',
      maxQuantity: 5,
      variants,
    });
    expect(attribute(html, 'data-quantity-limit')).toBe(storefrontCopyEn.quantityAboveLimit);
    expect(pageHtml({ maxQuantity: 1 })).not.toContain('data-quantity-limit=');
  });

  it('offers the cart beside "Buy now" with the product id and maximum the script needs', () => {
    const html = pageHtml();

    expect(html).toMatch(/Buy now<\/button><button type="button" class="secondary needs-scripts" data-cart-add="poster" data-cart-max="5"[^>]*>Add to cart<\/button><\/form>/u);
    expect(html).toContain('<p class="needs-scripts"><a href="/cart">View cart</a></p>');
    expect(html).toContain('data-testid="storefront-cart-notice" hidden></p>');
  });

  it.each([
    ['sold out', { maxQuantity: 0, stock: 'sold_out' }],
    ['not taken by the hosted cart', { cartable: false }],
  ] as const)('offers no cart for a product that is %s', (_, overrides) => {
    const html = pageHtml(overrides);

    expect(html).not.toMatch(/<[^>]*\sdata-cart-|href="\/cart"/u);
  });

  it('shows no quantity control where only one piece can be bought', () => {
    const html = pageHtml({ maxQuantity: 1 });

    expect(html).toContain('name="buy"');
    expect(html).not.toContain('<input');
  });

  it('shows the "Sold out" label and no purchase control for a sold-out product', () => {
    const html = pageHtml({ stock: 'sold_out', maxQuantity: 0, variants });

    expect(html).toContain('data-testid="storefront-product-sold-out">Sold out</p>');
    expect(html).not.toMatch(/<(?:form|input|button)\b/u);
    expect(html).not.toContain(storefrontCopyEn.buyNow);
    expect(html).toContain('<a href="/p/poster-large" data-variant>A2</a>');
  });

  it.each([['en', storefrontCopyEn], ['pl', storefrontCopyPl]] as const)('says in %s why a purchase did not start', (language, copy) => {
    const notice = (text: string) => `<p class="notice" role="alert">${text}</p>`;

    expect(pageHtml({}, { quantity: 5, quantityRefusal: 'above_limit' }, language)).toContain(notice(copy.quantityAboveLimit.replace('{max}', '5')));
    expect(pageHtml({}, { quantityRefusal: 'invalid' }, language)).toContain(notice(copy.quantityInvalid));
    expect(pageHtml({}, {}, language)).not.toContain('role="alert"');
  });

  it('shows prices, the VAT note and the stock state', () => {
    const html = pageHtml({ otherPrices: [price(900, { kind: 'recurring', interval: 'month' })], vat: { rate: 'exempt', exemptionBasis: 'Art. 113' }, stock: 'low' });

    expect(html).toContain('data-testid="storefront-product-price">€49</p><p>€9/mo.</p>');
    expect(html).toContain('VAT rate: Exempt · Art. 113');
    expect(html).toContain('<p class="stock">Low stock</p>');
    expect(pageHtml({ vat: { rate: 23, exemptionBasis: null } })).toContain('VAT rate: 23%');
    expect(pageHtml()).not.toContain('data-testid="storefront-product-vat"');
  });

  it.each([
    ['en', storefrontCopyEn, { min: 1, max: 1 }, 'deliveryDaysOne', '1'],
    ['en', storefrontCopyEn, { min: 2, max: 2 }, 'deliveryDaysMany', '2'],
    ['en', storefrontCopyEn, { min: 1, max: 3 }, 'deliveryDaysMany', '1–3'],
    ['pl', storefrontCopyPl, { min: 1, max: 1 }, 'deliveryDaysOne', '1'],
    ['pl', storefrontCopyPl, { min: 3, max: 3 }, 'deliveryDaysFew', '3'],
    ['pl', storefrontCopyPl, { min: 5, max: 5 }, 'deliveryDaysMany', '5'],
    ['pl', storefrontCopyPl, { min: 2, max: 4 }, 'deliveryDaysMany', '2–4'],
  ] as const)('names a delivery time in %s', (language, copy, estimateDays, key, days) => {
    const rate = { label: 'Courier', amountCents: 1500, freeFromCents: null, currency: 'EUR', estimateDays };

    expect(pageHtml({ delivery: { kind: 'shipping', rates: [rate] } }, {}, language)).toContain(`, ${copy[key].replace('{days}', days)}</li>`);
  });

  it('names the delivery methods', () => {
    const rates = [
      { label: 'Courier', amountCents: 1500, freeFromCents: 20000, currency: 'EUR', estimateDays: null },
      { label: 'Post', amountCents: 0, freeFromCents: 5000, currency: 'EUR', estimateDays: null },
    ];
    const shipped = pageHtml({ delivery: { kind: 'shipping', rates } });

    expect(shipped).toContain('<li>Courier: €15, free from €200</li><li>Post: Free</li>');
    expect(shipped).toContain(storefrontCopyEn.deliveryShipping);
    expect(pageHtml({ delivery: { kind: 'pickup' } })).toContain(storefrontCopyEn.deliveryPickup);
    expect(pageHtml()).toContain(storefrontCopyEn.deliveryOnline);
  });

  it('shows the compliance information and links only a web address of the instructions', () => {
    const html = pageHtml({ safety });

    for (const text of ['<p>Keep dry.</p>', 'Manufacturer: Example Works, 1 Example Street', 'Responsible person in the EU: Example Agent', 'Model: P-1', 'Batch: B-7']) {
      expect(html).toContain(text);
    }
    expect(html).toContain('<a href="mailto:safety@example.com">safety@example.com</a>');
    expect(html).toContain('<a href="https://example.org/manual.pdf" rel="noopener noreferrer">Instructions</a>');
    expect(pageHtml({ safety: { ...safety, instructionsUrl: 'javascript:alert(1)' } })).not.toMatch(/javascript:|>Instructions</u);
    expect(pageHtml()).not.toContain('data-testid="storefront-product-safety"');
  });

  it('shows the gallery from the request host only, with a description for every image', () => {
    const stored = '/api/public/assets/product-image/5b0f6a3e-2c41-4d8a-9f17-3e6d2b7c8a90';
    const html = pageHtml({
      title: 'Poster $& {number}',
      images: [
        { url: '/front.png', alt: 'Front' }, { url: 'https://cdn.example.org/x.png', alt: '' }, { url: `${stored}.png`, alt: '' },
        { url: `${stored}.svg`, alt: '' }, { url: 'data:image/svg+xml,<svg onload=alert(1)>', alt: '' },
      ],
    });

    expect([...html.matchAll(/<img [^>]*>/gu)].map(([image]) => image)).toEqual([
      '<img src="/front.png" alt="Front">',
      '<img src="/shop/images/products/poster/2" alt="Poster $&amp; {number}, image 3">',
    ]);
    expect(pageHtml()).not.toContain('data-testid="storefront-product-gallery"');
  });

  it('escapes hostile product, variant and image values for their context', () => {
    const hostile = '"><script>alert(1)</script><img src=x onerror=alert(1)>';
    const html = pageHtml({
      id: hostile, slug: hostile, title: hostile,
      images: [{ url: `/x.png?${hostile}`, alt: hostile }],
      vat: { rate: 'exempt', exemptionBasis: hostile },
      delivery: { kind: 'shipping', rates: [{ label: hostile, amountCents: 100, freeFromCents: null, currency: 'EUR', estimateDays: null }] },
      safety: { ...safety, manufacturer: { name: hostile, address: hostile, email: hostile }, model: hostile, batch: hostile, instructionsUrl: `https://example.org/${hostile}` },
      variants: [{ slug: hostile, label: hostile, soldOut: false, current: true }, { slug: 'other', label: 'Other', soldOut: false, current: false }],
    });

    expect(html.match(/<script\b/gu)).toEqual(['<script']);
    expect(html.match(/<img\b/gu)).toEqual(['<img']);
    expect(html.replace(/"[^"]*"/gu, '""')).not.toMatch(/<[^>]*\son\w+=/u);
    expect(html).toContain('action="/p/%22%3E%3Cscript%3E');
  });

  it('runs one script with the nonce of the response and no inline handler or style', () => {
    const html = pageHtml({ variants, safety, images: [{ url: '/front.png', alt: '' }] });

    expect([...html.matchAll(/<script\b[^>]*>/giu)].map(([tag]) => tag)).toEqual(['<script nonce="n">']);
    expect(html).not.toMatch(/<[^>]*\s(?:on\w+|style)=/u);
  });

  it.each([['en', storefrontCopyEn], ['pl', storefrontCopyPl]] as const)('renders the %s copy', (language, copy) => {
    const html = pageHtml({ variants, safety, descriptionHtml: '<p>Text</p>' }, {}, language);

    for (const text of [copy.variants, copy.quantity, copy.buyNow, copy.addToCart, copy.viewCart, copy.description, copy.delivery, copy.deliveryOnline, copy.safety, copy.safetyManufacturer]) {
      expect(html).toContain(text);
    }
    expect(html).toContain('<title>Poster · Acme</title>');
  });
});
