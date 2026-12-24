import { describe, expect, it, vi } from 'vitest';

import type { Product, ProductPrice, Tenant } from '#core/domain/index.js';

import { createStockRepositoryFake } from '../testing/stock-fake.js';
import { getPublicOffer } from './public-offer.js';
import type { StorefrontCatalogueDeps } from './storefront-catalogue.js';
import { getStorefrontGallery, getStorefrontProduct } from './storefront-product.js';

const tenant: Tenant = { id: 't-acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
const smallId = '5b0f6a3e-2c41-4d8a-9f17-3e6d2b7c8a90';
const largeId = '6c1f7b4f-3d52-4e9b-8a28-4f7e3c8d9ba1';
const product = (id: string, overrides: Partial<Product> = {}): Product => ({
  id, tenantId: tenant.id, type: 'physical', slug: id, title: `Product ${id}`, description: '', coverUrl: `/covers/${id}.png`,
  priceCents: 4900, currency: 'EUR', vatRate: 23, visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup',
  published: true, accessItems: [], legacyId: null, createdAt: '1998-07-12T00:00:00.000Z',
  ...overrides,
});
const price = (productId: string, amountCents: number): ProductPrice => ({
  id: `price-${productId}`, tenantId: tenant.id, productId, kind: 'one_time', interval: null, active: true, amountCents,
  currency: 'EUR', createdAt: '1998-07-12T00:00:00.000Z',
});
const deps = (products: Product[], overrides: Partial<StorefrontCatalogueDeps> = {}): StorefrontCatalogueDeps => ({
  courses: { list: async () => [] },
  lessons: { listPreviews: async () => [] },
  products: { listPublishedByTenant: async (tenantId) => products.filter((candidate) => candidate.tenantId === tenantId && candidate.published) },
  prices: { listActiveByProducts: async (_, ids) => ids.map((id) => price(id, id === largeId ? 5900 : 3900)) },
  tenants: { findSettings: async () => null },
  ...overrides,
});
const variants = [
  product(smallId, { slug: 'poster', variantGroup: 'poster', variantLabel: 'A3' }),
  product(largeId, { slug: 'poster-large', variantGroup: 'poster', variantLabel: 'A2' }),
];
const notFound = { ok: false, error: { code: 'not_found' } };

describe('getStorefrontProduct', () => {
  it('answers each variant by its own slug with its own price, image and availability', async () => {
    const stock = createStockRepositoryFake();
    stock.track(tenant.id, smallId, 3, 1);
    stock.track(tenant.id, largeId, 0);
    const read = (slug: string) => getStorefrontProduct(tenant, slug, deps(variants, { stock: stock.repository }));

    expect(await read('poster')).toMatchObject({
      ok: true,
      value: {
        id: smallId, price: { amountCents: 3900 }, images: [{ url: `/covers/${smallId}.png` }], stock: 'available', maxQuantity: 3,
        variants: [{ slug: 'poster', label: 'A3', soldOut: false, current: true }, { slug: 'poster-large', label: 'A2', soldOut: true, current: false }],
      },
    });
    expect(await read('poster-large')).toMatchObject({
      ok: true,
      value: { id: largeId, price: { amountCents: 5900 }, images: [{ url: `/covers/${largeId}.png` }], stock: 'sold_out', maxQuantity: 0 },
    });
  });

  it('answers only what the public offer answers for the same address', async () => {
    const products = [
      product('listed'), product('draft', { published: false }), product('unlisted', { visibility: 'unlisted' }),
      product('links-only', { salesChannel: 'sales_links_only' }), product('foreign', { tenantId: 't-globex' }),
    ];
    for (const { slug } of products) {
      const offer = await getPublicOffer(tenant, deps(products), slug);
      const shown = await getStorefrontProduct(tenant, slug, deps(products));
      expect(shown.ok, slug).toBe(offer.ok && offer.value.products.some((candidate) => candidate.slug === slug));
    }
    expect(await getStorefrontProduct(tenant, 'listed', deps(products))).toMatchObject({ ok: true, value: { title: 'Product listed' } });
    for (const slug of ['draft', 'links-only', 'foreign', 'unknown']) expect(await getStorefrontProduct(tenant, slug, deps(products)), slug).toMatchObject(notFound);
  });

  it('finds a product by its slug, never by its id', async () => {
    expect(await getStorefrontProduct(tenant, smallId, deps(variants))).toMatchObject(notFound);
  });

  it('keeps the formatting of a description and removes what could run or load', async () => {
    const description = '<p onclick="alert(1)">Heavy <strong>paper</strong></p><script>alert(1)</script><img src="https://cdn.example.org/x.png" onerror="alert(1)"><a href="javascript:alert(1)">x</a>';
    const result = await getStorefrontProduct(tenant, 'poster', deps([product(smallId, { slug: 'poster', description })]));
    const html = result.ok ? result.value.descriptionHtml : '';
    const text = result.ok ? result.value.descriptionText : '';

    expect(html).toContain('<strong>paper</strong>');
    expect(html).not.toMatch(/script|onclick|onerror|<img|cdn\.example/u);
    expect(text).toContain('Heavy paper');
    expect(text).not.toMatch(/alert|cdn\.example|[<>]/u);
  });

  it('answers an error instead of a partial page when the offer does not match', async () => {
    const broken = Object.assign(product('broken'), { title: null });

    expect(await getStorefrontProduct(tenant, 'broken', deps([broken]))).toMatchObject({ ok: false, error: { code: 'internal' } });
  });
});

describe('getStorefrontGallery', () => {
  it('reads the images of exactly the named product of the workspace', async () => {
    const images = [{ url: '/images/side.png', alt: 'Side' }];
    const products = [product('poster', { images }), product('mug')];
    const findById = vi.fn(async (_tenantId: string, id: string) => products.find((candidate) => candidate.id === id) ?? null);
    const gallery = (id: string) => getStorefrontGallery(tenant, id, { products: { findById } });

    expect(await gallery('poster')).toEqual([{ url: '/covers/poster.png', alt: '' }, ...images]);
    expect(findById).toHaveBeenCalledExactlyOnceWith('t-acme', 'poster');
    expect(await gallery('unknown')).toEqual([]);
  });
});
