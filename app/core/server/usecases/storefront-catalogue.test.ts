import { describe, expect, it } from 'vitest';

import type { Product, ProductPrice, Tenant } from '#core/domain/index.js';

import { createStockRepositoryFake } from '../testing/stock-fake.js';
import { getPublicOffer } from './public-offer.js';
import { getStorefrontCatalogue, type StorefrontCatalogueDeps } from './storefront-catalogue.js';

const tenant: Tenant = { id: 't-acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
const product = (id: string, overrides: Partial<Product> = {}): Product => ({
  id, tenantId: tenant.id, type: 'physical', slug: id, title: `Product ${id}`, description: '', coverUrl: `/covers/${id}.png`,
  priceCents: 4900, currency: 'EUR', visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup',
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
  prices: { listActiveByProducts: async () => [] },
  tenants: { findSettings: async () => null },
  ...overrides,
});
const titles = async (products: Product[]) => {
  const result = await getStorefrontCatalogue(tenant, deps(products));
  return result.ok ? result.value.map(({ title }) => title) : result.error;
};

describe('getStorefrontCatalogue', () => {
  it('lists exactly the products of the public offer', async () => {
    const products = [
      product('listed'), product('draft', { published: false }), product('unlisted', { visibility: 'unlisted' }),
      product('links-only', { salesChannel: 'sales_links_only' }), product('foreign', { tenantId: 't-globex' }), product('second'),
    ];
    const offer = await getPublicOffer(tenant, deps(products));

    expect(await titles(products)).toEqual(['Product listed', 'Product second']);
    expect(offer.ok && offer.value.products.map(({ title }) => title)).toEqual(await titles(products));
  });

  it('answers a workspace without public products with an empty catalogue', async () => {
    expect(await getStorefrontCatalogue(tenant, deps([]))).toEqual({ ok: true, value: [] });
  });

  it('shows the lowest price of listed variants and leaves an unlisted variant out', async () => {
    const variant = (id: string, overrides: Partial<Product> = {}) => product(id, { variantGroup: 'poster', variantLabel: id, ...overrides });
    const products = [variant('small'), variant('large'), variant('hidden', { visibility: 'unlisted' })];
    const amounts = new Map([['small', 3900], ['large', 5900], ['hidden', 100]]);
    const result = await getStorefrontCatalogue(tenant, deps(products, {
      prices: { listActiveByProducts: async (_, ids) => ids.map((id) => price(id, amounts.get(id) ?? 0)) },
    }));

    expect(result.ok && result.value.map((entry) => entry.price)).toEqual([
      { kind: 'one_time', interval: null, amountCents: 3900, currency: 'EUR', from: true },
      { kind: 'one_time', interval: null, amountCents: 3900, currency: 'EUR', from: true },
    ]);
  });

  it('reports the public stock state', async () => {
    const stock = createStockRepositoryFake();
    stock.track(tenant.id, 'plenty', 10, 2);
    stock.track(tenant.id, 'few', 2, 2);
    stock.track(tenant.id, 'none', 0);
    const result = await getStorefrontCatalogue(tenant, deps(['plenty', 'few', 'none', 'untracked'].map((id) => product(id)), { stock: stock.repository }));

    expect(result.ok && result.value.map((entry) => entry.stock)).toEqual(['available', 'low', 'sold_out', 'available']);
  });

  it('answers an error instead of a partial page when the offer does not match', async () => {
    const result = await getStorefrontCatalogue(tenant, deps([Object.assign(product('broken'), { title: null })]));

    expect(result).toMatchObject({ ok: false, error: { code: 'internal' } });
  });
});
