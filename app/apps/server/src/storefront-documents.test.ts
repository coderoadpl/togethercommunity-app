import { describe, expect, it, vi } from 'vitest';

import { z } from 'zod';

import { publicOfferOutputSchema } from '#core/contract/index.js';
import { err, integrationNotConfigured, tenantSettingsSchema, type Product, type Tenant, type TenantSettings } from '#core/domain/index.js';
import { storefrontCartSourceSchema } from '#core/domain/storefront-cart.js';
import { storefrontCatalogueSourceSchema } from '#core/domain/storefront-catalogue.js';
import { storefrontDeliverySourceSchema, storefrontProductSourceSchema } from '#core/domain/storefront-product.js';
import { adjustProductStock, type Ctx, type StorefrontImageDeps } from '#core/server/index.js';
import { createStockRepositoryFake } from '#core/server/testing/stock-fake.js';
import { createObjectStorageFake, fakeStorageSecrets, type FakeObjectStorage } from '#core/server/testing/object-storage-fake.js';

import { storefrontCopyEn } from './storefront-copy.en.js';
import { storefrontDocumentRenderer } from './storefront-documents.js';
import type { StorefrontDocumentRequest } from './surface-document-guard.js';

const tenant: Tenant = { id: 't-acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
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
  ifNoneMatch: null,
  storefrontOrigin: 'https://shop.example.net',
  cartOrigin: 'https://shop.example.net',
  checkoutOrigin: 'https://pay.example.net',
  memberOrigin: 'https://members.example.net',
  ...overrides,
});
const poster: Product = {
  id: 'poster', tenantId: 't-acme', type: 'physical', slug: 'poster', title: 'Poster', description: '', coverUrl: null,
  priceCents: 4900, currency: 'EUR', visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup',
  published: true, accessItems: [], legacyId: null, createdAt: '1998-07-12T00:00:00.000Z',
};
const offerDeps = (products: Product[], files: FakeObjectStorage = createObjectStorageFake()): StorefrontImageDeps => ({
  courses: { list: async () => [] },
  lessons: { listPreviews: async () => [] },
  products: { listPublishedByTenant: vi.fn(async (tenantId: string) => products.filter((candidate) => candidate.tenantId === tenantId)) },
  prices: { listActiveByProducts: async () => [] },
  tenants: { findSettings: async () => null },
  storage: files.storage,
  secretResolver: fakeStorageSecrets,
});
const render = storefrontDocumentRenderer(offerDeps([poster]));

const fieldPaths = (schema: z.ZodTypeAny, prefix = ''): string[] => {
  if (schema instanceof z.ZodDefault) return fieldPaths(schema.removeDefault(), prefix);
  if (schema instanceof z.ZodNullable || schema instanceof z.ZodOptional) return fieldPaths(schema.unwrap(), prefix);
  if (schema instanceof z.ZodArray) return fieldPaths(schema.element, `${prefix}[]`);
  if (schema instanceof z.ZodObject) {
    const shape: z.ZodRawShape = schema.shape;
    return Object.entries(shape).flatMap(([key, field]) => fieldPaths(field, `${prefix}.${key}`));
  }
  return [prefix];
};

describe('storefront documents', () => {
  it('can render only product fields the public offer route answers', () => {
    const offered = fieldPaths(publicOfferOutputSchema.shape.products);
    const rendered = fieldPaths(storefrontCatalogueSourceSchema);

    expect(rendered).toEqual([
      '[].id', '[].slug', '[].title', '[].coverUrl', '[].priceCents', '[].currency',
      '[].prices[].kind', '[].prices[].interval', '[].prices[].amountCents', '[].prices[].currency',
      '[].stock.soldOut', '[].stock.low', '[].variants[].productId', '[].variants[].soldOut',
    ]);
    expect(rendered.filter((path) => !offered.includes(path))).toEqual([]);
  });

  it('can render only product and delivery fields the public offer route answers on a product page', () => {
    const offered = fieldPaths(publicOfferOutputSchema.shape.products);
    const rendered = fieldPaths(storefrontProductSourceSchema);
    const offeredRates = fieldPaths(publicOfferOutputSchema.shape.shippingRates);
    const renderedRates = fieldPaths(storefrontDeliverySourceSchema);

    expect(rendered).toEqual([
      '.id', '.slug', '.title', '.description', '.type', '.deliveryMethod', '.coverUrl', '.images[].url', '.images[].alt', '.priceCents', '.currency',
      '.prices[].kind', '.prices[].interval', '.prices[].amountCents', '.prices[].currency', '.vatRate', '.vatExemptionBasis',
      '.compliance.manufacturerName', '.compliance.manufacturerAddress', '.compliance.manufacturerEmail', '.compliance.manufacturerOutsideEu',
      '.compliance.responsiblePersonName', '.compliance.responsiblePersonAddress', '.compliance.responsiblePersonEmail',
      '.compliance.modelIdentifier', '.compliance.batchIdentifier', '.compliance.safetyWarningsHtml', '.compliance.instructionsUrl',
      '.personalization.label', '.variants[].productId', '.variants[].slug', '.variants[].label', '.variants[].soldOut',
      '.stock.soldOut', '.stock.low', '.maxQuantity',
    ]);
    expect(rendered.filter((path) => !offered.includes(`[]${path}`))).toEqual([]);
    expect(renderedRates).toEqual(['[].label', '[].amountCents', '[].freeFromCents', '[].deliveryEstimateDays.min', '[].deliveryEstimateDays.max']);
    expect(renderedRates.filter((path) => !offeredRates.includes(path))).toEqual([]);
  });

  it('can render only product fields the public offer route answers in a cart', () => {
    const offered = fieldPaths(publicOfferOutputSchema.shape.products);
    const rendered = fieldPaths(storefrontCartSourceSchema);

    expect(rendered).toEqual([
      '[].id', '[].slug', '[].title', '[].type', '[].currency',
      '[].prices[].kind', '[].prices[].interval', '[].prices[].amountCents', '[].prices[].currency',
      '[].vatRate', '[].personalization.label', '[].stock.soldOut', '[].stock.low', '[].maxQuantity',
    ]);
    expect(rendered.filter((path) => !offered.includes(path))).toEqual([]);
  });

  it('answers the catalogue with 200 and every other storefront page with the not-found page and 404', async () => {
    const catalogue = await render(request());
    const notFound = await render(request({ document: 'storefront', url: new URL('https://shop.example.net/p/one') }));

    expect(catalogue.status).toBe(200);
    expect(notFound.status).toBe(404);
    for (const response of [catalogue, notFound]) {
      expect(response.headers.get('content-type')).toBe('text/html; charset=UTF-8');
    }
    expect(catalogue.headers.get('cache-control')).toBe('public, max-age=30');
    expect(notFound.headers.get('cache-control')).toBe('no-store');
    expect(notFound.headers.get('etag')).toBeNull();
    expect(await catalogue.text()).toContain('Poster');
    expect(await notFound.text()).toContain(storefrontCopyEn.notFoundMessage);
  });

  it('serves the brand stylesheet as CSS from the validated accent', async () => {
    const response = await render(request({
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
    const response = await render(request({
      document: 'offer_page',
      url: new URL('https://shop.example.net/offer/bundle?utm_source=mail'),
    }));

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://pay.example.net/offer/bundle?utm_source=mail');
  });

  it('links the member area origin from the catalogue of a workspace without products', async () => {
    const response = await storefrontDocumentRenderer(offerDeps([]))(request());
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain(storefrontCopyEn.catalogueEmpty);
    expect(html).toContain('<a href="https://members.example.net/">');
  });

  it('reads the offer of the requested workspace only for the catalogue', async () => {
    const deps = offerDeps([{ ...poster, tenantId: 't-other', title: 'Other workspace' }]);
    const renderer = storefrontDocumentRenderer(deps);
    for (const document of ['storefront', 'offer_page', 'stylesheet'] as const) await renderer(request({ document }));
    expect(deps.products.listPublishedByTenant).not.toHaveBeenCalled();

    const html = await (await renderer(request())).text();

    expect(deps.products.listPublishedByTenant).toHaveBeenCalledExactlyOnceWith('t-acme');
    expect(html).not.toContain('Other workspace');
  });

  it('answers a failed offer read with the error status and no page', async () => {
    const deps: StorefrontImageDeps = {
      ...offerDeps([poster]),
      products: { listPublishedByTenant: async () => [Object.assign({ ...poster }, { title: null })] },
    };
    const response = await storefrontDocumentRenderer(deps)(request());

    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'internal' } });
  });

  const stockedId = '6c1f7b4f-3d52-4e9b-8a28-4f7e3c8d9ba1';
  const productRequest = (address: string) => request({ document: 'product', url: new URL(address, 'https://shop.example.net') });
  const stocked = (available: number, overrides: Partial<Product> = {}) => {
    const stock = createStockRepositoryFake();
    stock.track('t-acme', stockedId, available);
    return storefrontDocumentRenderer({
      ...offerDeps([{ ...poster, id: stockedId, vatRate: 23, ...overrides }]),
      prices: { listActiveByProducts: async () => [{
        id: 'price-poster', tenantId: 't-acme', productId: stockedId, kind: 'one_time', interval: null, active: true, amountCents: 4900, currency: 'EUR',
        createdAt: '1998-07-12T00:00:00.000Z',
      }] },
      stock: stock.repository,
    });
  };
  const posterReturn = 'return=https%3A%2F%2Fshop.example.net%2Fp%2Fposter';

  it('answers the product page and an unknown slug with the not-found page', async () => {
    const found = await render(productRequest('/p/poster'));
    const unknown = await render(productRequest('/p/unknown?buy=1'));

    expect([found.status, unknown.status]).toEqual([200, 404]);
    for (const response of [found, unknown]) {
      expect(response.headers.get('content-type')).toBe('text/html; charset=UTF-8');
    }
    expect(found.headers.get('cache-control')).toBe('public, max-age=30');
    expect(unknown.headers.get('cache-control')).toBe('no-store');
    expect(unknown.headers.get('etag')).toBeNull();
    expect(await found.text()).toContain('<h1>Poster</h1>');
    expect(await unknown.text()).toContain(storefrontCopyEn.notFoundMessage);
  });

  it.each([
    ['/p/poster?buy=1', `https://pay.example.net/checkout/${stockedId}?${posterReturn}`],
    ['/p/poster?quantity=1&buy=1', `https://pay.example.net/checkout/${stockedId}?${posterReturn}`],
    ['/p/poster?quantity=3&buy=1', `https://pay.example.net/checkout/cart/pay?lines=${stockedId}.3&${posterReturn}`],
    ['/p/poster?buy=1&return=https://evil.example', `https://pay.example.net/checkout/${stockedId}?${posterReturn}`],
    ['/p/poster?quantity=3&buy=1&return=https://evil.example', `https://pay.example.net/checkout/cart/pay?lines=${stockedId}.3&${posterReturn}`],
  ])('hands %s to the hosted checkout', async (address, location) => {
    const response = await stocked(3)(productRequest(address));

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(location);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('hands one piece to its own checkout when the slug of another product equals its id', async () => {
    const namesake: Product = { ...poster, id: 'namesake', slug: stockedId, title: 'Namesake' };
    const response = await storefrontDocumentRenderer(offerDeps([namesake, { ...poster, id: stockedId }]))(productRequest('/p/poster?buy=1'));

    expect(response.headers.get('location')).toBe(`https://pay.example.net/checkout/${stockedId}?${posterReturn}`);
  });

  it.each([
    ['4', '3', 'quantityAboveLimit'], ['999999', '3', 'quantityAboveLimit'], ['9999999', '3', 'quantityAboveLimit'],
    ['0', '1', 'quantityInvalid'], ['-1', '1', 'quantityInvalid'], ['2.5', '1', 'quantityInvalid'], ['', '1', 'quantityInvalid'], ['two', '1', 'quantityInvalid'],
  ] as const)('starts no purchase for the quantity "%s" and says why', async (requested, shown, notice) => {
    const response = await stocked(3)(productRequest(`/p/poster?quantity=${requested}&buy=1`));
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('etag')).toBeNull();
    expect(html).toContain(`role="alert">${storefrontCopyEn[notice].replace('{max}', '3')}</p>`);
    expect(html).toContain(`max="3" step="1" value="${shown}"`);
  });

  it('bounds the quantity a link asks for by the stock without a notice', async () => {
    const html = await (await stocked(3)(productRequest('/p/poster?quantity=9'))).text();

    expect(html).toContain('max="3" step="1" value="3"');
    expect(html).not.toContain('role="alert"');
  });

  it.each(['/p/poster', '/p/poster?buy=1', '/p/poster?quantity=2&buy=1'])('answers %s of a sold-out product with the page and no purchase control', async (address) => {
    const response = await stocked(0)(productRequest(address));
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('data-testid="storefront-product-sold-out"');
    expect(html).not.toMatch(/<(?:form|input|button)\b/u);
  });

  const cartRequest = (query = '') => request({ document: 'cart', url: new URL(`/cart${query}`, 'https://shop.example.net') });

  it('answers the cart page uncached and offers the products the browser names at the workspace origins only', async () => {
    const response = await stocked(3)(cartRequest(`?lines=${stockedId}.2&return=https://evil.example&status=paid`));
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=UTF-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(html).toContain(`href="https://pay.example.net/checkout/cart/pay?lines=${stockedId}.2&amp;return=https%3A%2F%2Fshop.example.net%2Fcart"`);
    expect(html).not.toContain('evil.example');
  });

  it.each([
    ['sold out', 0, {}, 'sold_out'],
    ['reduced below the chosen quantity', 1, {}, 'above_maximum'],
    ['without a VAT rate', 3, { vatRate: null }, 'unavailable'],
    ['unpublished', 3, { published: false }, 'missing'],
    ['sold through sales links only', 3, { salesChannel: 'sales_links_only' }, 'missing'],
    ['offered by another workspace', 3, { tenantId: 't-other' }, 'missing'],
  ] as const)('marks a product that is %s and opens no checkout', async (_, available, overrides, state) => {
    const html = await (await stocked(available, overrides)(cartRequest(`?lines=${stockedId}.2`))).text();

    expect(html).toContain(`data-cart-state="${state}"`);
    expect(html).toContain('data-testid="storefront-cart-blocked"');
    expect(html).not.toContain('pay.example.net');
  });

  it('takes a product for the one a line names only by its id', async () => {
    const other = '7d2a8c5a-4e63-4fac-9b39-5a8f4d9eacb2';
    const html = await (await stocked(3, { slug: other, title: 'Impostor' })(cartRequest(`?lines=${other}.1`))).text();

    expect(html).toContain('data-cart-state="missing"');
    expect(html).not.toContain('Impostor');
  });

  it.each(['', '?lines=', '?lines=poster.1', `?lines=${stockedId}.0`, `?lines=${stockedId}.100`, `?lines=${stockedId}.1~${stockedId}.1`, '?lines=%3Cscript%3E'])(
    'answers /cart%s as an empty cart without reading the offer',
    async (query) => {
      const deps = offerDeps([poster]);
      const html = await (await storefrontDocumentRenderer(deps)(cartRequest(query))).text();

      expect(html).toContain(storefrontCopyEn.cartEmpty);
      expect(html).toContain('data-cart-lines=""');
      expect(deps.products.listPublishedByTenant).not.toHaveBeenCalled();
    },
  );

  it('answers a failed offer read of a cart with the error status and no page', async () => {
    const response = await stocked(3, Object.assign({ title: poster.title }, { title: null }))(cartRequest(`?lines=${stockedId}.1`));

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'internal' } });
  });

  it('answers a failed offer read of a product page with the error status and no page', async () => {
    const response = await stocked(3, Object.assign({ title: poster.title }, { title: null }))(productRequest('/p/poster'));

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'internal' } });
  });

  const tagOf = async (renderer: ReturnType<typeof storefrontDocumentRenderer>, asked: StorefrontDocumentRequest): Promise<string> =>
    (await renderer(asked)).headers.get('etag') ?? '';
  const sharedPages: [string, () => StorefrontDocumentRequest][] = [
    ['catalogue', () => request()],
    ['product page', () => productRequest('/p/poster?quantity=2')],
  ];

  describe.each(sharedPages)('shared copy of the %s', (_name, asked) => {
    it('may be kept for 30 seconds per host and workspace header and carries an entity tag', async () => {
      const response = await stocked(3)(asked());

      expect(Object.fromEntries(response.headers)).toEqual({
        'content-type': 'text/html; charset=UTF-8',
        'cache-control': 'public, max-age=30',
        vary: 'Host, x-tenant',
        etag: expect.stringMatching(/^W\/"storefront-t-acme-1-[0-9a-f]{32}\.[0-9a-f]{32}"$/u),
      });
    });

    it('confirms the held copy with 304, its own tag and the same caching headers', async () => {
      const renderer = stocked(3);
      const held = await tagOf(renderer, asked());
      const strong = held.replace('W/', '');

      for (const ifNoneMatch of [held, strong, `W/"other", ${held}`]) {
        const response = await renderer({ ...asked(), nonce: 'nonce-two', ifNoneMatch });

        expect(response.status).toBe(304);
        expect(await response.text()).toBe('');
        expect(Object.fromEntries(response.headers)).toEqual({ 'cache-control': 'public, max-age=30', vary: 'Host, x-tenant', etag: held });
      }
    });

    it.each(['*', '""', 'W/"other"', 'storefront-t-acme-1-'])('answers the page for the condition %s', async (ifNoneMatch) => {
      expect((await stocked(3)({ ...asked(), ifNoneMatch })).status).toBe(200);
    });

    it.each<[string, (from: StorefrontDocumentRequest) => StorefrontDocumentRequest]>([
      ['another workspace', (from) => ({ ...from, tenant: { ...tenant, id: 't-other' } })],
      ['another host of the workspace', (from) => ({ ...from, host: 'store.example.org' })],
      ['another language', (from) => ({ ...from, settings: settings({ defaultLanguage: 'pl' }) })],
      ['a later content version', (from) => ({ ...from, tenant: { ...tenant, contentVersion: 2 } })],
      ['another workspace name', (from) => ({ ...from, tenant: { ...tenant, name: 'Renamed' } })],
    ])('has another tag and no 304 for %s', async (_other, change) => {
      const products = ['t-acme', 't-other'].map((tenantId) => ({ ...poster, tenantId }));
      const renderer = storefrontDocumentRenderer(offerDeps(products));
      const held = await tagOf(renderer, asked());
      const response = await renderer({ ...change(asked()), ifNoneMatch: held });

      expect(response.status).toBe(200);
      expect(response.headers.get('etag')).toMatch(/^W\/"storefront-/u);
      expect(response.headers.get('etag')).not.toBe(held);
    });

    it('names the copy of each nonce with its own tag', async () => {
      const renderer = stocked(3);

      expect(await tagOf(renderer, asked())).not.toBe(await tagOf(renderer, { ...asked(), nonce: 'nonce-two' }));
      expect(await tagOf(renderer, asked())).toBe(await tagOf(renderer, asked()));
    });
  });

  it.each(sharedPages)('stops confirming the held copy of the %s once Studio changes the stock', async (_name, asked) => {
    const staff: Ctx = { identity: {
      userId: 'staff-user', email: 'staff@example.com', name: 'Staff', emailVerified: true, image: null,
      tenantAccess: 'staff', tenantId: tenant.id, tenantSlug: tenant.slug, tenantName: tenant.name, staffRole: 'admin',
      memberId: null, memberDisplayName: null, memberBannedAt: null, memberDmOptOutAt: null, memberLanguage: null, memberVideoAutoplay: null,
    } };
    const product: Product = { ...poster, id: stockedId };
    const stock = createStockRepositoryFake();
    stock.track(tenant.id, stockedId, 3);
    const renderer = storefrontDocumentRenderer({ ...offerDeps([product]), stock: stock.repository });
    const held = await tagOf(renderer, asked());

    expect(await adjustProductStock(staff, { productId: stockedId, delta: -3, reason: 'damaged' }, {
      products: {
        listByTenant: async () => [product], listPublishedByTenant: async () => [product], findById: async () => product, create: async () => 'created',
        updateAccessItems: async () => null, setPublished: async () => undefined, bumpContentVersion: async () => undefined,
      },
      stock: stock.repository,
      clock: { nowIso: () => '1998-07-12T00:00:00.000Z' },
    })).toMatchObject({ ok: true });
    const response = await renderer({ ...asked(), ifNoneMatch: held });

    expect(response.status).toBe(200);
    expect(await response.text()).toContain(storefrontCopyEn.stockSoldOut);
  });

  it('has another tag on the product page once its price or the Checkout address changes', async () => {
    const asked = productRequest('/p/poster');
    const held = await tagOf(render, asked);
    const repriced = storefrontDocumentRenderer(offerDeps([{ ...poster, priceCents: 3900 }]));

    expect((await repriced({ ...asked, ifNoneMatch: held })).status).toBe(200);
    expect((await render({ ...asked, checkoutOrigin: 'https://checkout.example.net', ifNoneMatch: held })).status).toBe(200);
  });

  const file = '5b0f6a3e-2c41-4d8a-9f17-3e6d2b7c8a90';
  const coverKey = `image-assets/t-acme/product-cover/${file}.png`;
  const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3);
  const webp = Uint8Array.from([...'RIFF0000WEBPVP8 '].map((character) => character.charCodeAt(0)));
  const storedCover: Product = { ...poster, coverUrl: `/api/public/assets/product-cover/${file}.png` };
  const filesWith = (objects: Record<string, Uint8Array>): FakeObjectStorage => {
    const files = createObjectStorageFake();
    for (const [key, bytes] of Object.entries(objects)) files.objects.set(key, { bytes, contentType: 'text/html' });
    return files;
  };
  const coverRequest = request({ document: 'image', url: new URL('https://shop.example.net/shop/images/products/poster') });

  it.each([['image/png', png], ['image/webp', webp]])('answers a stored cover as %s, the type its bytes show', async (contentType, bytes) => {
    const response = await storefrontDocumentRenderer(offerDeps([storedCover], filesWith({ [coverKey]: bytes })))(coverRequest);

    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual({
      'content-type': contentType,
      'content-length': String(bytes.byteLength),
      'cache-control': 'public, max-age=60',
      vary: 'Host, x-tenant',
      'x-content-type-options': 'nosniff',
    });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });

  it.each([
    ['holds a script instead of an image', filesWith({ [coverKey]: new TextEncoder().encode('<script>alert(1)</script>') })],
    ['holds an SVG under a raster name', filesWith({ [coverKey]: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>') })],
    ['is missing', filesWith({ [`image-assets/t-other/product-cover/${file}.png`]: png })],
  ])('answers the not-found page when the stored file %s', async (_name, files) => {
    const response = await storefrontDocumentRenderer(offerDeps([storedCover], files))(coverRequest);

    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toContain(storefrontCopyEn.notFoundMessage);
    expect(files.calls).toEqual([{ method: 'getObject', key: coverKey }]);
  });

  it.each<[string, Partial<Product>]>([
    ['an unlisted product', { visibility: 'unlisted' }],
    ['a product sold only through sales links', { salesChannel: 'sales_links_only' }],
  ])('answers the not-found page for the cover of %s without reading a file', async (_name, overrides) => {
    const files = filesWith({ [coverKey]: png });
    const response = await storefrontDocumentRenderer(offerDeps([{ ...storedCover, ...overrides }], files))(coverRequest);

    expect(response.status).toBe(404);
    expect(await response.text()).toContain(storefrontCopyEn.notFoundMessage);
    expect(files.calls).toEqual([]);
  });

  const documentedMaxBytes = 5 * 1024 * 1024;
  const pngOfSize = (sizeBytes: number): Uint8Array => {
    const bytes = new Uint8Array(sizeBytes);
    bytes.set(png);
    return bytes;
  };

  it('answers a stored image of exactly the documented size limit', async () => {
    const deps = offerDeps([storedCover], filesWith({ [coverKey]: pngOfSize(documentedMaxBytes) }));
    const getObject = vi.spyOn(deps.storage, 'getObject');
    const response = await storefrontDocumentRenderer(deps)(coverRequest);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe(String(documentedMaxBytes));
    expect((await response.arrayBuffer()).byteLength).toBe(documentedMaxBytes);
    expect(getObject).toHaveBeenCalledExactlyOnceWith(expect.anything(), { maxBytes: documentedMaxBytes });
  });

  it('answers a stored image one byte over the documented size limit with an uncached error', async () => {
    const files = filesWith({ [coverKey]: pngOfSize(documentedMaxBytes + 1) });
    const response = await storefrontDocumentRenderer(offerDeps([storedCover], files))(coverRequest);

    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('vary')).toBeNull();
  });

  it('answers the not-found page for a workspace without file storage', async () => {
    const deps: StorefrontImageDeps = {
      ...offerDeps([storedCover], filesWith({ [coverKey]: png })),
      secretResolver: { resolve: async () => err(integrationNotConfigured('Storage is not configured')) },
    };

    expect((await storefrontDocumentRenderer(deps)(coverRequest)).status).toBe(404);
  });

  it('answers a storage failure with an error that names no storage address or key', async () => {
    const files = filesWith({ [coverKey]: png });
    files.failReads = () => true;
    const response = await storefrontDocumentRenderer(offerDeps([storedCover], files))(coverRequest);
    const answer = `${JSON.stringify(Object.fromEntries(response.headers))}${await response.text()}`;

    expect(response.status).toBe(503);
    expect(answer).not.toMatch(/public, max-age|storage\.example\.test|image-assets|5b0f6a3e/u);
  });
});
