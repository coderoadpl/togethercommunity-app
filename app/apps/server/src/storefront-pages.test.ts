import { describe, expect, it } from 'vitest';

import type { Language } from '#core/domain/index.js';
import type { StorefrontCatalogueProduct } from '#core/domain/storefront-catalogue.js';
import { storefrontProductTags } from '#core/domain/storefront-discovery.js';
import type { StorefrontSalesLink } from '#core/domain/storefront-sales-link.js';
import { STOREFRONT_DEFAULT_ACCENT, type StorefrontShell } from '#core/domain/storefront-shell.js';

import { storefrontCopyEn } from './storefront-copy.en.js';
import { storefrontCopyPl } from './storefront-copy.pl.js';
import { renderStorefrontPage, storefrontHeadTags, type StorefrontPage } from './storefront-pages.js';

const shell = (overrides: Partial<StorefrontShell> = {}): StorefrontShell => ({
  name: 'Acme',
  language: 'en',
  logo: null,
  faviconPath: null,
  accent: STOREFRONT_DEFAULT_ACCENT,
  termsUrl: null,
  privacyUrl: null,
  supportUrl: null,
  socialLinks: [],
  ...overrides,
});
const storefront = { origin: 'https://shop.example.net', cataloguePath: '/' } as const;
const product = (overrides: Partial<StorefrontCatalogueProduct> = {}): StorefrontCatalogueProduct => ({
  id: 'poster',
  slug: 'poster',
  title: 'Poster',
  coverUrl: null,
  price: { kind: 'one_time', interval: null, amountCents: 4900, currency: 'EUR', from: false },
  stock: 'available',
  ...overrides,
});
const cataloguePage = (...products: StorefrontCatalogueProduct[]): StorefrontPage =>
  ({ kind: 'catalogue', products, host: 'shop.example.net', memberAreaUrl: 'https://members.example.net/' });
const catalogueHtml = (page: StorefrontPage, language: Language = 'en'): string =>
  renderStorefrontPage({ shell: shell({ language }), page, cataloguePath: '/', storefront, nonce: 'n' });

describe('storefront pages', () => {
  it('escapes every workspace-controlled value for its context', () => {
    const html = renderStorefrontPage({
      shell: shell({
        name: 'Acme <script>alert(1)</script> & "Co"',
        logo: { light: '/logo.png?a="><script>', dark: "/dark.png?b='x" },
        faviconPath: '/icon.png?"onload="x',
        termsUrl: 'https://example.org/terms?a="b"&c=<d>',
        socialLinks: [{ label: '<img src=x onerror=alert(1)>', url: 'https://video.example.org/"x' }],
      }),
      page: cataloguePage(),
      cataloguePath: '/',
      storefront,
      nonce: '"><script>',
    });

    expect(html).not.toMatch(/<script|<img src=x|"onload=/iu);
    expect(html).toContain('Acme &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Co&quot;');
    expect(html).toContain('<img src="/logo.png?a=&quot;&gt;&lt;script&gt;" alt="">');
    expect(html).toContain('srcset="/dark.png?b=&#39;x"');
    expect(html).toContain('<link rel="icon" href="/icon.png?&quot;onload=&quot;x">');
    expect(html).toContain('href="https://example.org/terms?a=&quot;b&quot;&amp;c=&lt;d&gt;"');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('<style nonce="&quot;&gt;&lt;script&gt;">');
  });

  it('escapes the document language attribute', () => {
    const html = renderStorefrontPage({
      shell: Object.assign(shell(), { language: 'en"><script>' }),
      page: cataloguePage(),
      cataloguePath: '/',
      storefront,
      nonce: 'n',
    });

    expect(html).not.toMatch(/<script/iu);
    expect(html).toContain('<html lang="en&quot;&gt;&lt;script&gt;">');
  });

  it.each([
    ['en', storefrontCopyEn],
    ['pl', storefrontCopyPl],
  ] as const)('renders the %s copy and language', (language, copy) => {
    const catalogue = renderStorefrontPage({ shell: shell({ language }), page: cataloguePage(), cataloguePath: '/shop', storefront, nonce: 'n' });
    const notFound = renderStorefrontPage({ shell: shell({ language }), page: { kind: 'not_found' }, cataloguePath: '/shop', storefront, nonce: 'n' });

    expect(catalogue).toContain(`<html lang="${language}">`);
    expect(catalogue).toContain(copy.catalogueEmpty);
    expect(catalogue).toContain(`<a href="/shop">${copy.catalogueLink}</a>`);
    expect(notFound).toContain(copy.notFoundTitle);
    expect(notFound).toContain(`<a href="/shop">${copy.backToShop}</a>`);
  });

  it('keeps the same keys in both languages', () => {
    expect(Object.keys(storefrontCopyPl).sort()).toEqual(Object.keys(storefrontCopyEn).sort());
  });

  it('links the legal, support and social addresses in the footer without the support e-mail', () => {
    const html = renderStorefrontPage({
      shell: shell({
        termsUrl: 'https://example.org/terms',
        privacyUrl: 'https://example.org/privacy',
        supportUrl: 'https://example.org/help',
        socialLinks: [{ label: 'Video', url: 'https://video.example.org/acme' }],
      }),
      page: cataloguePage(),
      cataloguePath: '/',
      storefront,
      nonce: 'n',
    });

    for (const [url, label] of [
      ['https://example.org/terms', 'Terms'], ['https://example.org/privacy', 'Privacy policy'], ['https://example.org/help', 'Support'],
      ['https://video.example.org/acme', 'Video'],
    ]) expect(html).toContain(`<a href="${url}" rel="noopener noreferrer">${label}</a>`);
  });

  it.each([
    ['en', storefrontCopyEn],
    ['pl', storefrontCopyPl],
  ] as const)('links the member area from the empty catalogue in %s', (language, copy) => {
    const html = catalogueHtml(cataloguePage(), language);

    expect(html).toContain('data-testid="storefront-catalogue-empty"');
    expect(html).not.toContain('data-testid="storefront-catalogue-list"');
    expect(html).toContain(`<a href="https://members.example.net/">${copy.memberArea}</a>`);
  });

  it('escapes hostile product titles, cover paths and the member area address', () => {
    const html = catalogueHtml(cataloguePage(product({
      title: '</h2><script>alert(1)</script>"onclick="x',
      coverUrl: `/cover.png?a="><img src=x onerror='alert(1)'>`,
    })));
    const empty = renderStorefrontPage({
      shell: shell(), cataloguePath: '/', storefront, nonce: 'n',
      page: { kind: 'catalogue', products: [], host: 'shop.example.net', memberAreaUrl: 'https://members.example.net/"><script>' },
    });

    expect(html).not.toMatch(/<script|<img src=x|"onclick=/iu);
    expect(html).toContain('&lt;/h2&gt;&lt;script&gt;alert(1)&lt;/script&gt;&quot;onclick=&quot;x</a></h2>');
    expect([...html.matchAll(/<img\b/gu)]).toHaveLength(1);
    expect(empty).not.toMatch(/<script/iu);
  });

  it.each([
    'https://cdn.example.org/cover.png',
    '//cdn.example.org/cover.png',
    '/.//cdn.example.org/cover.png',
    'https://shop.example.net//cdn.example.org/cover.png',
    'javascript:alert(1)',
    'data:image/svg+xml,<svg onload=alert(1)>',
  ])('shows the placeholder instead of the cover address %s', (coverUrl) => {
    const html = catalogueHtml(cataloguePage(product({ coverUrl })));

    expect(html).toContain('<div class="cover"></div>');
    expect(html).not.toMatch(/<img|cdn\.example\.org|javascript:|data:image/u);
  });

  it('keeps a cover on the request host as a path', () => {
    const html = catalogueHtml(cataloguePage(
      product({ coverUrl: '/api/public/assets/cover/poster.png' }),
      product({ coverUrl: 'https://shop.example.net/covers/mug.png?v=2' }),
    ));

    expect(html).toContain('<img src="/api/public/assets/cover/poster.png" alt="" loading="lazy">');
    expect(html).toContain('<img src="/covers/mug.png?v=2" alt="" loading="lazy">');
  });

  it('shows a stored cover through its storefront path and a stored SVG as the placeholder', () => {
    const stored = '/api/public/assets/product-cover/5b0f6a3e-2c41-4d8a-9f17-3e6d2b7c8a90';
    const html = catalogueHtml(cataloguePage(
      product({ id: 'poster "A3"', coverUrl: `https://shop.example.net${stored}.png` }),
      product({ id: 'mug', coverUrl: `${stored}.svg` }),
    ));

    expect(html).toContain('<img src="/shop/images/products/poster%20%22A3%22" alt="" loading="lazy">');
    expect(html).toContain('<div class="cover"></div>');
    expect(html).not.toMatch(/images\/products\/mug|\/api\/public\/assets/u);
  });

  const price = (overrides: Partial<StorefrontCatalogueProduct['price']>): StorefrontCatalogueProduct['price'] =>
    ({ kind: 'one_time', interval: null, amountCents: 4900, currency: 'EUR', from: false, ...overrides });

  it.each([
    ['en', price({}), '€49'],
    ['en', price({ amountCents: 4950 }), '€49.50'],
    ['en', price({ from: true }), 'from €49'],
    ['en', price({ amountCents: 0 }), 'Free'],
    ['en', price({ amountCents: 0, from: true }), 'from €0'],
    ['en', price({ kind: 'recurring', interval: 'day' }), '€49/day'],
    ['en', price({ kind: 'recurring', interval: 'week' }), '€49/wk.'],
    ['en', price({ kind: 'recurring', interval: 'month' }), '€49/mo.'],
    ['en', price({ kind: 'recurring', interval: 'year', from: true }), 'from €49/yr.'],
    ['pl', price({ from: true }), 'od 49\u00a0€'],
    ['pl', price({ amountCents: 0 }), storefrontCopyPl.priceFree],
    ['pl', price({ kind: 'recurring', interval: 'month' }), '49\u00a0€/mies.'],
  ] as const)('labels a price in %s', (language, value, label) => {
    expect(catalogueHtml(cataloguePage(product({ price: value })), language)).toContain(`<span class="price">${label}</span>`);
  });

  it.each([
    ['en', 'available', 'Available'], ['en', 'low', 'Low stock'], ['en', 'sold_out', 'Sold out'],
    ['pl', 'available', storefrontCopyPl.stockAvailable], ['pl', 'low', storefrontCopyPl.stockLow], ['pl', 'sold_out', storefrontCopyPl.stockSoldOut],
  ] as const)('labels the stock state in %s: %s', (language, stock, label) => {
    expect(catalogueHtml(cataloguePage(product({ stock })), language)).toContain(`<span class="stock">${label}</span>`);
  });

  it('links a product to its own page', () => {
    expect(catalogueHtml(cataloguePage(product({ slug: 'poster/"a3"' })))).toContain('<h2 class="product-title"><a href="/p/poster%2F%22a3%22">Poster</a></h2>');
  });

  it('offers no search, filter or sorting control', () => {
    expect(catalogueHtml(cataloguePage(product(), product({ title: 'Mug' })))).not.toMatch(/<(?:form|input|select|button)\b/u);
  });
});

const salesLink = (overrides: Partial<StorefrontSalesLink> = {}): StorefrontSalesLink => ({
  slug: 'bundle', heading: 'Complete bundle', descriptionHtml: '<p>Both <strong>items</strong></p>', descriptionText: 'Both items', coverUrl: null,
  price: { kind: 'one_time', interval: null, amountCents: 8800, currency: 'EUR', from: false }, stock: 'available', selections: [],
  ...overrides,
});
const salesLinkHtml = (overrides: Partial<StorefrontSalesLink> = {}, shellOverrides: Partial<StorefrontShell> = {}): string => renderStorefrontPage({
  shell: shell(shellOverrides), cataloguePath: '/', storefront, nonce: 'n',
  page: { kind: 'sales_link', salesLink: salesLink(overrides), host: 'shop.example.net', checkoutUrl: 'https://pay.example.net/offer/bundle?a=1&return="><script>' },
});
const headOf = (html: string) => ({
  title: /<title>([^<]*)<\/title>/u.exec(html)?.[1],
  canonical: /<link rel="canonical" href="([^"]*)">/u.exec(html)?.[1],
  ...Object.fromEntries([...html.matchAll(/<meta (?:name|property)="(description|robots|og:[a-z_]+)" content="([^"]*)">/gu)].map(([, name, content]) => [name, content])),
});

describe('storefront sales-link page', () => {
  it('shows the heading, the sanitised description, the price, the availability and a link to the checkout', () => {
    const html = salesLinkHtml();

    expect(html).toContain('<h1>Complete bundle</h1><div class="description"><p>Both <strong>items</strong></p></div>');
    expect(html).toContain('<span class="price">€88</span><span class="stock">Available</span>');
    expect(html).toContain('href="https://pay.example.net/offer/bundle?a=1&amp;return=&quot;&gt;&lt;script&gt;" data-testid="storefront-buy">Buy</a>');
    expect(html).not.toMatch(/<script/iu);
  });

  it('shows no link to the checkout when it is sold out and no empty description', () => {
    const html = salesLinkHtml({ stock: 'sold_out', descriptionHtml: '' });

    expect(html).toContain('<span class="stock">Sold out</span>');
    expect(html).not.toContain('storefront-buy');
    expect(html).not.toContain('pay.example.net');
    expect(html).not.toContain('<div class="description">');
  });
});

describe('storefront head tags', () => {
  it('describes the catalogue with its canonical address and the public logo', () => {
    const html = renderStorefrontPage({
      shell: shell({ logo: { light: '/shop/images/logo', dark: '/shop/images/logo-dark' } }), page: cataloguePage(), cataloguePath: '/shop',
      storefront: { origin: 'https://example.net', cataloguePath: '/shop' }, nonce: 'n',
    });

    expect(headOf(html)).toEqual({
      title: 'Shop · Acme', description: 'Products and prices in the Acme shop.', canonical: 'https://example.net/shop',
      'og:url': 'https://example.net/shop', 'og:type': 'website', 'og:site_name': 'Acme', 'og:title': 'Shop · Acme',
      'og:description': 'Products and prices in the Acme shop.', 'og:image': 'https://example.net/shop/images/logo',
    });
  });

  it('describes a sales link with its cover, or with the logo when the cover is on another host', () => {
    const logo = { logo: { light: '/logo.png', dark: '/logo.png' } };

    expect(headOf(salesLinkHtml({ coverUrl: 'https://shop.example.net/cover.png' }, logo))).toMatchObject({
      title: 'Complete bundle · Acme', description: 'Both items', canonical: 'https://shop.example.net/offer/bundle',
      'og:url': 'https://shop.example.net/offer/bundle', 'og:image': 'https://shop.example.net/cover.png',
    });
    expect(headOf(salesLinkHtml({ coverUrl: 'https://cdn.example.org/cover.png' }, logo))).toMatchObject({ 'og:image': 'https://shop.example.net/logo.png' });
    expect(headOf(salesLinkHtml())).not.toHaveProperty('og:image');
    expect(headOf(salesLinkHtml({ descriptionText: ' ' }))).toMatchObject({ description: 'Complete bundle. Price: €88.' });
    expect(headOf(salesLinkHtml({ descriptionText: ' ', heading: '{price} {title}' }))).toMatchObject({ description: '{price} {title}. Price: €88.' });
  });

  it('keeps the not-found page out of search results and gives it no address', () => {
    const head = headOf(catalogueHtml({ kind: 'not_found' }));

    expect(head).toMatchObject({ title: 'Page not found · Acme', description: storefrontCopyEn.notFoundMessage, robots: 'noindex' });
    expect(head.canonical).toBeUndefined();
    expect(head).not.toHaveProperty('og:url');
  });

  it('keeps a hostile product inside its title, its attributes and its structured data', () => {
    const hostile = '</title></script><script>alert(1)</script>"\'&\u2028';
    const html = storefrontHeadTags(storefrontProductTags({
      slug: '"></script>', title: hostile, description: hostile, imagePath: '/cover.png?"><script>', stock: 'available',
      price: { kind: 'one_time', interval: null, amountCents: 4900, currency: 'EUR', from: false },
    }, storefront), { name: hostile }, '"><script>');
    const scripts = [...html.matchAll(/<script\b([^>]*)>(.*?)<\/script\b[^>]*>/gisu)];

    expect(html.match(/<script/giu)).toHaveLength(1);
    expect(html.match(/<\/script/giu)).toHaveLength(1);
    expect(html.match(/<\/title>/giu)).toHaveLength(1);
    expect(scripts[0]?.[1]).toBe(' type="application/ld+json" nonce="&quot;&gt;&lt;script&gt;"');
    expect(JSON.parse(scripts[0]?.[2] ?? '')).toMatchObject({ '@type': 'Product', name: hostile, url: 'https://shop.example.net/p/%22%3E%3C%2Fscript%3E' });
  });
});
