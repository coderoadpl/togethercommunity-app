import { describe, expect, it, vi } from 'vitest';
import { ok, productSchema, salesLinkOfferSchema, salesLinkSchema, type Product, type ProductPrice } from '#core/domain/index.js';
import type { SalesLinkDeps } from '../sales-link-ports.js';
import { createStockRepositoryFake } from '../testing/stock-fake.js';
import { selectSalesLinkVariants } from './checkout-selection.js';
import { getPublicSalesLink, listPublicSalesLinks } from './sales-links.js';

const now = '2026-10-08T12:00:00.000Z';
const setup = () => {
  const make = (id: string, group: string | null = 'stand'): Product => productSchema.parse({
    id, tenantId: 'workspace', type: 'physical', slug: id, title: id, variantLabel: id, variantGroup: group,
    description: '', coverUrl: null, priceCents: 1050, currency: 'PLN', published: true,
    accessItems: [], legacyId: null, vatRate: 5, createdAt: now,
  });
  const black = make('black');
  const white = { ...make('white'), title: 'White stand', priceCents: 2160, vatRate: 8 as const,
    compliance: { manufacturerName: 'Example Workshop', manufacturerAddress: 'Example Street 1', manufacturerEmail: 'safety@example.test', manufacturerOutsideEu: false, modelIdentifier: 'WHITE', safetyWarnings: 'Keep **dry**.' } };
  const guide = make('guide', null);
  const products: Product[] = [black, white, make('red'), guide];
  const prices: ProductPrice[] = products.map((product) => ({ id: `price-${product.id}`, tenantId: 'workspace', productId: product.id,
    amountCents: product.priceCents, currency: 'PLN', kind: 'one_time', interval: null, active: true, createdAt: now }));
  const link = salesLinkSchema.parse({ id: 'link', tenantId: 'workspace', slug: 'stands', title: 'Stands', heading: 'Stands', productIds: ['black', 'guide'], active: true, listed: true, revision: 1, createdAt: now, updatedAt: now });
  const stock = createStockRepositoryFake();
  stock.track('workspace', 'black', 0);
  stock.track('workspace', 'white', 2);
  const listStock = vi.spyOn(stock.repository, 'listByProducts');
  const listPublished = vi.fn(async () => products.filter((product) => product.published && product.tenantId === 'workspace'));
  const deps: SalesLinkDeps = {
    salesLinks: { list: async () => [link], findById: async () => link, findBySlug: async () => link, save: async (_, value) => ok(value), delete: async () => ok(undefined) },
    products: { findByIds: async (_, ids) => products.filter((product) => ids.includes(product.id)), listPublishedByTenant: listPublished },
    prices: { listActiveByProducts: vi.fn(async (_, ids) => prices.filter((price) => ids.includes(price.productId))) },
    tenants: { findSettings: async () => null }, stock: stock.repository, clock: { nowIso: () => now }, ids: { nextId: () => 'id' },
  };
  return { deps, products, prices, link, black, white, guide, listStock, listPublished };
};

describe('selectSalesLinkVariants', () => {
  const { black, white, products } = setup();
  const pair = (productId: string, variantProductId: string) => ({ productId, variantProductId });
  const select = (selections: ReturnType<typeof pair>[], strict = false) =>
    selectSalesLinkVariants([black, white], selections, (_, id) => products.find((product) => product.id === id && id !== 'guide'), strict);

  it('reports no applied choice when it refuses the selection as a whole, also when a pair names the saved product', () => {
    const colliding = [pair('black', 'white'), pair('white', 'white')];

    expect(select(colliding)).toEqual({ ok: true, value: { products: [black, white], appliedSelections: [] } });
    expect(select(colliding, true)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it.each([
    ['an unknown product', pair('white', 'unknown')],
    ['a product the line does not offer', pair('white', 'guide')],
    ['an unknown line', pair('unknown', 'white')],
  ])('reports only the applied choice next to %s', (_name, ignored) => {
    expect(select([ignored, pair('black', 'red')])).toMatchObject({
      ok: true, value: { products: [{ id: 'red' }, { id: 'white' }], appliedSelections: [pair('black', 'red')] },
    });
  });

  it('reports applied choices in line order, including a choice of the saved product', () => {
    expect(select([pair('white', 'white'), pair('black', 'red')])).toMatchObject({
      ok: true, value: { appliedSelections: [pair('black', 'red'), pair('white', 'white')] },
    });
  });
});

it('lists variants in repository creation order with one stock read and suppresses singleton groups', async () => {
  const h = setup();
  const result = await getPublicSalesLink('workspace', h.link.slug, h.deps);
  expect(result).toMatchObject({ ok: true, value: { soldOut: true, available: 0, lines: [
    { productId: 'black', baseProductId: 'black', maxQuantity: 0, variants: [{ productId: 'black', soldOut: true, available: 0 }, { productId: 'white', soldOut: false, available: 2 }, { productId: 'red', soldOut: false, available: null }] },
    { productId: 'guide', baseProductId: 'guide', maxQuantity: 1, variants: [] },
  ] } });
  expect(h.listStock).toHaveBeenCalledOnce();
  expect(h.listPublished).toHaveBeenCalledExactlyOnceWith('workspace');
  expect(h.deps.prices.listActiveByProducts).toHaveBeenCalledTimes(2);
});

it('orders line variants by position without changing saved line order or sold-out placement', async () => {
  const h = setup();
  const positions: Record<string, number> = { black: 2, white: 1, red: 0 };
  for (const product of h.products) product.variantPosition = positions[product.id] ?? null;
  const result = await getPublicSalesLink('workspace', h.link.slug, h.deps);
  expect(result).toMatchObject({ ok: true, value: { totalCents: 2100, lines: [
    { productId: 'black', baseProductId: 'black', variants: [
      { productId: 'red', soldOut: false, available: null },
      { productId: 'white', soldOut: false, available: 2 },
      { productId: 'black', soldOut: true, available: 0 },
    ] },
    { productId: 'guide', baseProductId: 'guide', variants: [] },
  ] } });
});

it('skips sibling and sibling-price lookups when no saved line has a variant group', async () => {
  const h = setup();
  h.black.variantGroup = null;
  const result = await getPublicSalesLink('workspace', h.link.slug, h.deps);
  expect(result).toMatchObject({ ok: true, value: { totalCents: 2100, lines: [
    { productId: 'black', variants: [] }, { productId: 'guide', variants: [] },
  ] } });
  expect(h.listPublished).not.toHaveBeenCalled();
  expect(h.deps.prices.listActiveByProducts).toHaveBeenCalledExactlyOnceWith('workspace', h.link.productIds);
});

it('prices, taxes and renders compliance from the chosen available sibling instead of the sold-out base', async () => {
  const h = setup();
  const result = await getPublicSalesLink('workspace', h.link.slug, h.deps, [{ productId: 'black', variantProductId: 'white' }]);
  expect(result).toMatchObject({ ok: true, value: { soldOut: false, available: 2, totalCents: 3210, currency: 'PLN', lines: [
    { productId: 'white', baseProductId: 'black', name: 'White stand', deliveryMethod: 'pickup', netCents: 2000, vatCents: 160, vatRate: 8, grossCents: 2160,
      compliance: { modelIdentifier: 'WHITE', safetyWarningsHtml: '<p>Keep <strong>dry</strong>.</p>\n' }, maxQuantity: 1 }, { productId: 'guide', maxQuantity: 1 },
  ] } });
  if (!result.ok) throw new Error(result.error.message);
  expect(salesLinkOfferSchema.safeParse(result.value).success).toBe(true);
  expect(h.listStock).toHaveBeenCalledOnce();
});

it('resolves a sibling in the requested currency instead of its base currency', async () => {
  const h = setup();
  h.prices.push(...h.prices.map((price) => ({ ...price, id: `${price.id}-eur`, currency: 'EUR', amountCents: 500 })));
  const result = await getPublicSalesLink('workspace', h.link.slug, h.deps, [{ productId: 'black', variantProductId: 'white' }], 'EUR');
  expect(result).toMatchObject({ ok: true, value: { currency: 'EUR', totalCents: 1000, lines: [
    { productId: 'white', grossCents: 500 }, { productId: 'guide', grossCents: 500 },
  ] } });
});

it('advertises only supported currencies that resolve both base and selected products', async () => {
  const h = setup();
  h.link.productIds = ['black'];
  const whitePrice = h.prices.find((price) => price.productId === 'white');
  const blackPrice = h.prices.find((price) => price.productId === 'black');
  if (whitePrice === undefined || blackPrice === undefined) throw new Error('Missing price fixture');
  h.prices.push({ ...whitePrice, id: 'white-eur', currency: 'EUR' }, { ...whitePrice, id: 'white-gbp', currency: 'GBP' });
  const selections = [{ productId: 'black', variantProductId: 'white' }];
  const result = await getPublicSalesLink('workspace', h.link.slug, h.deps, selections);
  expect(result).toMatchObject({ ok: true, value: { currencies: ['PLN'] } });
  h.prices.push({ ...blackPrice, id: 'black-eur', currency: 'EUR' }, { ...blackPrice, id: 'black-gbp', currency: 'GBP' });
  const available = await getPublicSalesLink('workspace', h.link.slug, h.deps, selections);
  expect(available).toMatchObject({ ok: true, value: { currencies: ['PLN', 'EUR'] } });
  for (const currency of ['PLN', 'EUR'] as const) {
    expect(await getPublicSalesLink('workspace', h.link.slug, h.deps, selections, currency))
      .toMatchObject({ ok: true, value: { currency, totalCents: whitePrice.amountCents } });
  }
});

describe('eligible public siblings', () => {
  it.each(['ambiguous', 'currency', 'membership', 'type', 'delivery', 'vat', 'unpublished', 'imported', 'inactive', 'group', 'tenant'])('excludes %s and ignores its selection', async (reason) => {
    const h = setup();
    const candidate = h.white;
    const candidatePrice = h.prices[1];
    if (candidatePrice === undefined) throw new Error('Missing candidate price');
    if (reason === 'ambiguous') h.prices.push({ ...candidatePrice, id: 'second' });
    if (reason === 'currency') h.prices.forEach((price) => { if (price.productId === candidate.id) price.currency = 'EUR'; });
    if (reason === 'imported') h.prices.forEach((price) => { if (price.productId === candidate.id) price.imported = true; });
    if (reason === 'inactive') h.prices.forEach((price) => { if (price.productId === candidate.id) price.active = false; });
    const patch: Partial<Product> = reason === 'membership' ? { type: 'membership' } : reason === 'type' ? { type: 'course' }
      : reason === 'delivery' ? { deliveryMethod: 'shipping' } : reason === 'vat' ? { vatRate: null } : reason === 'unpublished' ? { published: false }
      : reason === 'group' ? { variantGroup: 'other' } : reason === 'tenant' ? { tenantId: 'foreign' } : {};
    Object.assign(candidate, patch);
    const result = await getPublicSalesLink('workspace', h.link.slug, h.deps, [{ productId: 'black', variantProductId: 'white' }]);
    expect(result.ok && result.value.lines[0]?.productId).toBe('black');
    expect(result.ok && result.value.lines[0]?.variants.map((variant) => variant.productId)).toEqual(['black', 'red']);
  });
});

it('ignores unknown bases and repeated pairs, preserving the first valid selection', async () => {
  const h = setup();
  const result = await getPublicSalesLink('workspace', h.link.slug, h.deps, [
    { productId: 'missing', variantProductId: 'red' }, { productId: 'black', variantProductId: 'white' }, { productId: 'black', variantProductId: 'red' },
  ]);
  expect(result.ok && result.value.lines.map((line) => line.productId)).toEqual(['white', 'guide']);
});

it('rejects duplicate final products leniently but permits a simultaneous two-line exchange', async () => {
  const h = setup();
  h.link.productIds = ['black', 'white'];
  const duplicate = await getPublicSalesLink('workspace', h.link.slug, h.deps, [{ productId: 'black', variantProductId: 'white' }]);
  expect(duplicate.ok && duplicate.value.lines.map((line) => line.productId)).toEqual(['black', 'white']);
  const exchange = await getPublicSalesLink('workspace', h.link.slug, h.deps, [{ productId: 'black', variantProductId: 'white' }, { productId: 'white', variantProductId: 'black' }]);
  expect(exchange.ok && exchange.value.lines.map((line) => line.productId)).toEqual(['white', 'black']);
});

it('does not load siblings for public listings and suppresses a group with one eligible product', async () => {
  const h = setup();
  expect(await listPublicSalesLinks('workspace', h.deps)).toMatchObject([{ totalCents: 2100 }]);
  expect(h.listPublished).not.toHaveBeenCalled();
  h.white.published = false;
  h.products.splice(2, 1);
  const result = await getPublicSalesLink('workspace', h.link.slug, h.deps);
  expect(result.ok && result.value.lines[0]?.variants).toEqual([]);
});
