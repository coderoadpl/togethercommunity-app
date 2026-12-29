import { describe, expect, it } from 'vitest';

import type { Product, ProductPrice } from '#core/domain/index.js';
import type { ProductRepository, ProductPriceRepository } from '#core/server/ports.js';
import { validateCheckoutSelection } from './checkout.js';
import { checkoutProductPricing } from './checkout-selection.js';

const product: Product = {
  id: 'configured-price-product', tenantId: 'configured-price-tenant',
  type: 'course', slug: 'configured-price', title: 'Configured price fixture',
  description: '', coverUrl: null, priceCents: 1100, currency: 'PLN',
  published: true, visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup',
  accessItems: [], legacyId: null, createdAt: '2026-12-28T00:00:00.000Z',
};

const configured: ProductPrice = {
  id: 'configured-price', tenantId: product.tenantId, productId: product.id,
  kind: 'one_time', interval: null, amountCents: 4900, currency: 'PLN',
  active: true, imported: false, createdAt: product.createdAt,
};

const dependencies = (item: Product, rows: ProductPrice[]) => {
  const products: ProductRepository = {
    listByTenant: async () => [item], listPublishedByTenant: async () => item.published ? [item] : [],
    findById: async (tenantId, id) => tenantId === item.tenantId && id === item.id ? item : null,
    create: async () => 'created', updateAccessItems: async () => null,
    setPublished: async () => undefined, bumpContentVersion: async () => undefined,
  };
  const prices: ProductPriceRepository = {
    listByProduct: async () => rows,
    listActiveByProducts: async (tenantId, productIds) => rows.filter((row) =>
      row.tenantId === tenantId && productIds.includes(row.productId) && row.active && !row.imported),
    findById: async (tenantId, id) => rows.find((row) => row.tenantId === tenantId && row.id === id) ?? null,
    create: async () => undefined, setActive: async () => null,
  };
  return { products, prices };
};

const select = (item = product, rows = [configured], input: { priceId?: string; currency?: 'PLN' | 'EUR' | 'USD' } = {}) =>
  validateCheckoutSelection(item.tenantId, { productId: item.id, ...input }, dependencies(item, rows), { shipping: 'ignore' });

const selectedAmount = (selection: Awaited<ReturnType<typeof select>>) => {
  if (!selection.ok) return null;
  const pricing = checkoutProductPricing(selection.value);
  return pricing.ok ? pricing.value.totalCents : null;
};

describe('configured checkout prices', () => {
  it.each([null, 'imported-fixture'])('uses the configured price for legacy origin %s', async (legacyId) => {
    const result = await select({ ...product, legacyId });
    expect(result.ok).toBe(true);
    expect(selectedAmount(result)).toBe(configured.amountCents);
    expect(result).toMatchObject({ ok: true, value: { price: { id: configured.id } } });
  });

  it.each(['digital_download', 'physical'] as const)('uses configured prices for %s products', async (type) => {
    expect(selectedAmount(await select({ ...product, type }))).toBe(configured.amountCents);
  });

  it('uses the current configured price after replacing a price', async () => {
    const result = await select(product, [{ ...configured, active: false }, { ...configured, id: 'replacement', amountCents: 5900 }]);
    expect(selectedAmount(result)).toBe(5900);
  });

  it('uses the base currency when several configured currencies exist', async () => {
    const result = await select(product, [configured, { ...configured, id: 'eur', currency: 'EUR', amountCents: 1500 }]);
    expect(result).toMatchObject({ ok: true, value: { price: { id: configured.id } } });
  });

  it('uses the only configured currency when it differs from legacy metadata', async () => {
    const result = await select(product, [{ ...configured, currency: 'EUR', amountCents: 1500 }]);
    expect(result).toMatchObject({ ok: true, value: { price: { currency: 'EUR', amountCents: 1500 } } });
  });

  it('rejects ambiguous prices instead of choosing a legacy amount', async () => {
    const result = await select(product, [configured, { ...configured, id: 'second', amountCents: 5900 }]);
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('requires explicit selection when only a recurring price exists', async () => {
    const result = await select(product, [{ ...configured, kind: 'recurring', interval: 'month' }]);
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('retains explicit selection', async () => {
    expect(await select(product, [configured], { priceId: configured.id }))
      .toMatchObject({ ok: true, value: { price: { id: configured.id } } });
  });

  it('retains explicit currency selection', async () => {
    expect(await select(product, [configured], { currency: 'PLN' }))
      .toMatchObject({ ok: true, value: { price: { id: configured.id } } });
  });

  it('requires an active price even when no price rows exist', async () => {
    expect(await select(product, [])).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('does not use inactive or imported prices', async () => {
    const rows = [configured, { ...configured, id: 'inactive', active: false, amountCents: 5900 },
      { ...configured, id: 'historical', imported: true, amountCents: 6900 }];
    expect(await select(product, rows)).toMatchObject({ ok: true, value: { price: { id: configured.id } } });
  });

  it('refuses unpublished products', async () => {
    expect(await select({ ...product, published: false })).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('refuses standalone selection for sales-link-only products', async () => {
    expect(await select({ ...product, salesChannel: 'sales_links_only' }))
      .toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('does not equate catalogue visibility with purchase authorization', async () => {
    const result = await select({ ...product, visibility: 'unlisted' }, [configured], { priceId: configured.id });
    expect(result.ok).toBe(true);
  });

  it('requires a recurring selection for membership products', async () => {
    expect(await select({ ...product, type: 'membership' }))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it.each([0, 1100, 9900])('uses the configured price instead of base amount %s', async (priceCents) => {
    expect(selectedAmount(await select({ ...product, priceCents }))).toBe(configured.amountCents);
  });

  it.each([
    { rows: [] }, { rows: [{ ...configured, active: false }] }, { rows: [{ ...configured, imported: true }] },
  ])('refuses products without a sellable price', async ({ rows }) => {
    expect(await select({ ...product, priceCents: 0 }, rows)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('keeps an explicitly configured free price free', async () => {
    expect(selectedAmount(await select(product, [{ ...configured, amountCents: 0 }]))).toBe(0);
  });

  it('refuses an unavailable currency', async () => {
    expect(await select(product, [configured], { currency: 'EUR' })).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it.each([{ productId: 'another-product' }, { tenantId: 'another-workspace' }])('refuses a foreign explicit price %j', async (foreign) => {
    expect(await select(product, [{ ...configured, ...foreign }], { priceId: configured.id }))
      .toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

});
