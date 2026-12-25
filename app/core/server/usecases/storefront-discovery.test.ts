import { describe, expect, it, vi } from 'vitest';

import { ok, salesLinkSchema, type Product, type ProductPrice, type SalesLink, type SalesLinkVariantSelection, type Tenant } from '#core/domain/index.js';

import type { SalesLinkDeps } from '../sales-link-ports.js';
import { validateCheckoutSelection } from './checkout.js';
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
  getStorefrontSalesLink(workspace, { slug: 'bundle', currency: undefined, selections: [], ...input }, deps);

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

describe('getStorefrontSalesLink with variants', () => {
  const colours = [
    product('blue', { variantGroup: 'colour' }), product('red', { variantGroup: 'colour', priceCents: 9900 }), product('green', { variantGroup: 'colour', priceCents: 2900 }),
  ];
  const variantShop = (input: { linked: string[]; offered: string[]; stock: Record<string, number> }) => {
    const products = colours.filter(({ id }) => input.offered.includes(id));
    const stock = createStockRepositoryFake();
    for (const [productId, onHand] of Object.entries(input.stock)) stock.track(tenant.id, productId, onHand);
    const variantLink: SalesLink = { ...link, productIds: input.linked };
    const deps = salesLinkDeps({
      salesLinks: { ...salesLinkDeps().salesLinks, findBySlug: async () => variantLink },
      products: { findByIds: async (_, ids) => products.filter(({ id }) => ids.includes(id)), listPublishedByTenant: async () => products },
      prices: { listActiveByProducts: async (_, ids) => products.filter(({ id }) => ids.includes(id)).map(priceOf) },
      stock: stock.repository,
    });
    const checkoutDeps = {
      salesLinks: deps.salesLinks,
      products: {
        listByTenant: async () => products, listPublishedByTenant: async () => products, findById: async (_: string, id: string) => products.find((item) => item.id === id) ?? null,
        create: async () => 'created' as const, updateAccessItems: async () => null, setPublished: async () => undefined, bumpContentVersion: async () => undefined,
      },
      prices: {
        listActiveByProducts: deps.prices.listActiveByProducts, listByProduct: async () => [], findById: async () => null, create: async () => undefined, setActive: async () => null,
      },
      clock: deps.clock,
      stock: stock.repository,
    };
    const checkout = async (variantSelections: SalesLinkVariantSelection[]) => {
      const result = await validateCheckoutSelection(tenant.id, { productId: input.linked[0] ?? '', salesLinkSlug: 'bundle', variantSelections }, checkoutDeps);
      return result.ok ? (result.value.productPrices ?? []).reduce((sum, price) => sum + price.amountCents, 0) : result.error.code;
    };
    return { deps, checkout };
  };
  const chosen = (productId: string, variantProductId: string): SalesLinkVariantSelection => ({ productId, variantProductId });

  it.each([
    ['the saved product', [], 4900],
    ['the selected variant', [chosen('blue', 'red')], 9900],
  ])('shows for %s the price the checkout charges', async (_name, selections, amountCents) => {
    const { deps, checkout } = variantShop({ linked: ['blue'], offered: ['blue', 'red'], stock: {} });

    expect(await read(deps, { selections })).toMatchObject({ ok: true, value: { price: { amountCents }, stock: 'available', selections } });
    expect(await checkout(selections)).toBe(amountCents);
  });

  it('shows a selected variant without stock as sold out while another one is in stock', async () => {
    const { deps, checkout } = variantShop({ linked: ['blue'], offered: ['blue', 'red'], stock: { blue: 1, red: 0 } });
    const selections = [chosen('blue', 'red')];

    expect(await read(deps, { selections })).toMatchObject({ ok: true, value: { price: { amountCents: 9900 }, stock: 'sold_out' } });
    expect(await checkout(selections)).toBe('sold_out');
    expect(await read(deps)).toMatchObject({ ok: true, value: { price: { amountCents: 4900 }, stock: 'available' } });
  });

  it('shows the saved products for a selection the public link ignores', async () => {
    const { deps } = variantShop({ linked: ['blue', 'red'], offered: ['blue', 'red'], stock: {} });

    for (const selections of [[chosen('blue', 'unknown')], [chosen('other', 'red')], [chosen('blue', 'red')]]) {
      expect(await read(deps, { selections })).toMatchObject({ ok: true, value: { price: { amountCents: 14_800 }, stock: 'available', selections: [] } });
    }
  });

  it('shows a set as sold out when no choice of distinct products is in stock', async () => {
    const { deps, checkout } = variantShop({ linked: ['blue', 'red'], offered: ['blue', 'red'], stock: { blue: 0, red: 1 } });
    const refusals = await Promise.all(['blue', 'red'].flatMap((first) => ['blue', 'red'].map((second) =>
      checkout([chosen('blue', first), chosen('red', second)]))));

    expect(await read(deps)).toMatchObject({ ok: true, value: { stock: 'sold_out' } });
    expect(refusals).toEqual(['validation', 'sold_out', 'sold_out', 'validation']);
  });

  it('shows a set as available when distinct products in stock can be chosen', async () => {
    const { deps, checkout } = variantShop({ linked: ['blue', 'red'], offered: ['blue', 'red', 'green'], stock: { blue: 0, red: 1, green: 1 } });

    expect(await read(deps)).toMatchObject({ ok: true, value: { stock: 'available' } });
    expect(await checkout([chosen('blue', 'green')])).toBe(12_800);
  });

  it.each([
    ['two lines asking for one product', [chosen('blue', 'red'), chosen('red', 'red')], [], 'available', 14_800],
    ['a valid choice next to an unknown one', [chosen('blue', 'green'), chosen('red', 'unknown')], [chosen('blue', 'green')], 'available', 12_800],
    ['a valid choice next to one that repeats its line', [chosen('blue', 'green'), chosen('blue', 'blue')], [chosen('blue', 'green')], 'available', 12_800],
    ['the saved product after an unknown choice for its line', [chosen('blue', 'unknown'), chosen('blue', 'blue')], [], 'available', 14_800],
    ['the saved product of a line', [chosen('red', 'red')], [chosen('red', 'red')], 'sold_out', 14_800],
  ] as const)('applies only the choices the public link accepts for %s', async (_name, requested, applied, stock, amountCents) => {
    const { deps } = variantShop({ linked: ['blue', 'red'], offered: ['blue', 'red', 'green'], stock: { blue: 0, red: 1, green: 1 } });

    expect(await read(deps, { selections: [...requested] })).toMatchObject({ ok: true, value: { selections: applied, stock, price: { amountCents } } });
  });

  it('offers a set exactly when the checkout sells the applied choices, or some choice when none is applied', async () => {
    const productIds = ['blue', 'red', 'green'];
    const choicesFor = (base: string) => [[], ...[...productIds, 'unknown'].map((id) => [chosen(base, id)])];
    const requests = choicesFor('blue').flatMap((first) => choicesFor('red').map((second) => [...first, ...second]));
    const appliedOf = (selections: SalesLinkVariantSelection[]) => {
      const known = selections.filter((selection) => selection.variantProductId !== 'unknown');
      const shown = ['blue', 'red'].map((base) => known.find((selection) => selection.productId === base)?.variantProductId ?? base);
      return new Set(shown).size === shown.length ? known : [];
    };
    const everySet = productIds.flatMap((first) => productIds.map((second) => [chosen('blue', first), chosen('red', second)]));

    for (const units of Array.from({ length: 8 }, (_, bits) => [bits & 1, (bits >> 1) & 1, (bits >> 2) & 1])) {
      const stock = Object.fromEntries(productIds.map((id, index) => [id, units[index] ?? 0]));
      const { deps, checkout } = variantShop({ linked: ['blue', 'red'], offered: productIds, stock });
      const sells = async (selections: SalesLinkVariantSelection[]) => typeof await checkout(selections) === 'number';
      const someSetSells = (await Promise.all(everySet.map(sells))).includes(true);
      for (const selections of requests) {
        const page = await read(deps, { selections });
        if (!page.ok) throw new Error(page.error.message);
        const applied = appliedOf(selections);
        const sellable = applied.length > 0 ? await sells(applied) : someSetSells;
        expect({ selections: page.value.selections, stock: page.value.stock }, JSON.stringify({ stock, selections }))
          .toEqual({ selections: applied, stock: sellable ? 'available' : 'sold_out' });
      }
    }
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
