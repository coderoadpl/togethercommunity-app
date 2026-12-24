import { describe, expect, it, vi } from 'vitest';

import { ok, salesLinkSchema, type Product, type ProductPrice, type SalesLink, type Tenant } from '#core/domain/index.js';

import type { SalesLinkDeps } from '../sales-link-ports.js';
import { createStockRepositoryFake } from '../testing/stock-fake.js';
import type { StorefrontCatalogueDeps } from './storefront-catalogue.js';
import { getStorefrontSalesLink, listStorefrontAddresses } from './storefront-discovery.js';

const now = '2026-12-24T12:00:00.000Z';
const tenant: Tenant = { id: 't-acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
const product = (id: string, overrides: Partial<Product> = {}): Product => ({
  id, tenantId: tenant.id, type: 'physical', slug: id, title: `Product ${id}`, description: '', coverUrl: null,
  priceCents: 4900, currency: 'EUR', visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup', vatRate: 23,
  published: true, accessItems: [], legacyId: null, createdAt: now,
  ...overrides,
});
const priceOf = ({ id, priceCents }: Product): ProductPrice => ({
  id: `price-${id}`, tenantId: tenant.id, productId: id, kind: 'one_time', interval: null, active: true, amountCents: priceCents, currency: 'EUR', createdAt: now,
});
const link: SalesLink = salesLinkSchema.parse({
  id: 'link', tenantId: tenant.id, slug: 'bundle', title: 'Internal title', heading: 'Complete bundle', description: '**Both** items\n\n<script>alert(1)</script>',
  productIds: ['poster', 'mug'], active: true, revision: 1, createdAt: now, updatedAt: now,
});
const salesLinkDeps = (overrides: Partial<SalesLinkDeps> = {}): SalesLinkDeps => {
  const products = [product('poster', { visibility: 'unlisted' }), product('mug', { salesChannel: 'sales_links_only' })];
  return {
    salesLinks: {
      list: async () => [link], findById: async () => null, save: async (_, next) => ok(next), delete: async () => ok(undefined),
      findBySlug: vi.fn(async (tenantId: string, slug: string) => tenantId === link.tenantId && slug === link.slug ? link : null),
    },
    products: { findByIds: async (_, ids) => products.filter(({ id }) => ids.includes(id)), listPublishedByTenant: async () => products },
    prices: { listActiveByProducts: async () => products.map(priceOf) },
    tenants: { findSettings: async () => null },
    clock: { nowIso: () => now },
    ids: { nextId: () => 'next' },
    ...overrides,
  };
};
const read = (deps: SalesLinkDeps, input: Partial<Parameters<typeof getStorefrontSalesLink>[1]> = {}, workspace = tenant) =>
  getStorefrontSalesLink(workspace, { slug: 'bundle', currency: undefined, ...input }, deps);

describe('getStorefrontSalesLink', () => {
  it('answers the public link with its sanitised description, its plain text and its total', async () => {
    const result = await read(salesLinkDeps());

    expect(result).toMatchObject({
      ok: true,
      value: { slug: 'bundle', heading: 'Complete bundle', price: { amountCents: 9800, currency: 'EUR', from: false }, stock: 'available' },
    });
    if (!result.ok) return;
    expect(result.value.descriptionHtml).toContain('<strong>Both</strong> items');
    expect(result.value.descriptionHtml).not.toMatch(/<script/iu);
    expect(result.value.descriptionText).toContain('Both items');
    expect(JSON.stringify(result.value)).not.toContain('Internal title');
  });

  it('answers a link whose product is out of stock as sold out', async () => {
    const stock = createStockRepositoryFake();
    stock.track(tenant.id, 'mug', 0);

    expect(await read(salesLinkDeps({ stock: stock.repository }))).toMatchObject({ ok: true, value: { stock: 'sold_out' } });
  });

  it('answers not found for an unknown link, a currency without a price, an inactive link and another workspace', async () => {
    const notFound = { ok: false, error: { code: 'not_found' } };
    const deps = salesLinkDeps();
    const inactive = salesLinkDeps({ salesLinks: { ...deps.salesLinks, findBySlug: async () => ({ ...link, active: false }) } });

    expect(await read(deps, { slug: 'missing' })).toMatchObject(notFound);
    expect(await read(deps, { currency: 'USD' })).toMatchObject(notFound);
    expect(await read(inactive)).toMatchObject(notFound);
    expect(await read(deps, {}, { ...tenant, id: 't-globex' })).toMatchObject(notFound);
    expect(deps.salesLinks.findBySlug).toHaveBeenLastCalledWith('t-globex', 'bundle');
  });
});

describe('listStorefrontAddresses', () => {
  const catalogueDeps = (products: Product[]): StorefrontCatalogueDeps => ({
    courses: { list: async () => [] },
    lessons: { listPreviews: async () => [] },
    products: { listPublishedByTenant: async (tenantId) => products.filter((candidate) => candidate.tenantId === tenantId && candidate.published) },
    prices: { listActiveByProducts: async () => [] },
    tenants: { findSettings: async () => null },
  });

  it('lists the catalogue and the pages of the public products on the Storefront origin', async () => {
    const products = [
      product('poster'), product('draft', { published: false }), product('unlisted', { visibility: 'unlisted' }),
      product('links-only', { salesChannel: 'sales_links_only' }), product('foreign', { tenantId: 't-globex' }), product('mug', { slug: 'mug & cup' }),
    ];

    expect(await listStorefrontAddresses(tenant, { origin: 'https://shop.example.net', cataloguePath: '/' }, catalogueDeps(products))).toEqual(ok([
      'https://shop.example.net/', 'https://shop.example.net/p/poster', 'https://shop.example.net/p/mug%20%26%20cup',
    ]));
  });

  it('lists the catalogue at the path its host serves it on', async () => {
    expect(await listStorefrontAddresses(tenant, { origin: 'https://example.net', cataloguePath: '/shop' }, catalogueDeps([]))).toEqual(ok(['https://example.net/shop']));
  });
});
