import { describe, expect, it } from 'vitest';

import { tenantSettingsSchema, type Tenant, type TenantSettings } from '#core/domain/index.js';
import { STOREFRONT_DEFAULT_ACCENT, type StorefrontShell } from '#core/domain/storefront-shell.js';

import { storefrontCopyEn } from './storefront-copy.en.js';
import { storefrontCopyPl } from './storefront-copy.pl.js';
import { renderStorefrontDocument, renderStorefrontPage } from './storefront-pages.js';
import type { StorefrontDocumentRequest } from './surface-document-guard.js';

const tenant: Tenant = { id: 't-acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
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
const settings = (overrides: Partial<TenantSettings> = {}): TenantSettings => ({
  ...tenantSettingsSchema.parse({ name: 'Acme', billingPortalUrl: null, bunnyStreamLibraryId: null }),
  ...overrides,
});
const request = (overrides: Partial<StorefrontDocumentRequest> = {}): StorefrontDocumentRequest => ({
  tenant,
  settings: settings(),
  document: 'catalogue',
  cataloguePath: '/',
  url: new URL('https://shop.example.net/'),
  host: 'shop.example.net',
  nonce: 'nonce-one',
  checkoutOrigin: 'https://pay.example.net',
  ...overrides,
});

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
      page: { kind: 'catalogue' },
      cataloguePath: '/',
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
      page: { kind: 'catalogue' },
      cataloguePath: '/',
      nonce: 'n',
    });

    expect(html).not.toMatch(/<script/iu);
    expect(html).toContain('<html lang="en&quot;&gt;&lt;script&gt;">');
  });

  it.each([
    ['en', storefrontCopyEn],
    ['pl', storefrontCopyPl],
  ] as const)('renders the %s copy and language', (language, copy) => {
    const catalogue = renderStorefrontPage({ shell: shell({ language }), page: { kind: 'catalogue' }, cataloguePath: '/shop', nonce: 'n' });
    const notFound = renderStorefrontPage({ shell: shell({ language }), page: { kind: 'not_found' }, cataloguePath: '/shop', nonce: 'n' });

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
      page: { kind: 'catalogue' },
      cataloguePath: '/',
      nonce: 'n',
    });

    for (const [url, label] of [
      ['https://example.org/terms', 'Terms'], ['https://example.org/privacy', 'Privacy policy'], ['https://example.org/help', 'Support'],
      ['https://video.example.org/acme', 'Video'],
    ]) expect(html).toContain(`<a href="${url}" rel="noopener noreferrer">${label}</a>`);
  });

  it('answers the catalogue with 200 and every other storefront page with the not-found page and 404', async () => {
    const catalogue = await renderStorefrontDocument(request());
    const notFound = await renderStorefrontDocument(request({ document: 'storefront', url: new URL('https://shop.example.net/p/one') }));

    expect(catalogue.status).toBe(200);
    expect(notFound.status).toBe(404);
    for (const response of [catalogue, notFound]) {
      expect(response.headers.get('content-type')).toBe('text/html; charset=UTF-8');
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect(await notFound.text()).toContain(storefrontCopyEn.notFoundMessage);
  });

  it('serves the brand stylesheet as CSS from the validated accent', async () => {
    const response = await renderStorefrontDocument(request({
      document: 'stylesheet',
      settings: settings({ accentColor: '#aabbcc', accentLight: 'red;}</style>' }),
    }));
    const css = await response.text();

    expect(response.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(css).toContain('--brand-accent-light-scheme: #aabbcc;');
    expect(css).not.toContain('red');
  });

  it('hands a sales link on a storefront host to the Checkout origin', async () => {
    const response = await renderStorefrontDocument(request({
      document: 'offer_page',
      url: new URL('https://shop.example.net/offer/bundle?utm_source=mail'),
    }));

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://pay.example.net/offer/bundle?utm_source=mail');
  });
});
