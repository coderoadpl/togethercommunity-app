import { describe, expect, it } from 'vitest';
import { productSchema } from './product.js';
import { productPriceSchema } from './commerce.js';
import { productStockSchema } from './stock.js';
import { diffManifestProduct, diffShopSettings, effectiveShopSettings, manifestProductPrices, manifestValuesEqual, shopManifestProductSchema, shopManifestSchema } from './shop-manifest.js';

const productInput = { slug: 'paperback', title: 'Paperback', price: { amountCents: 4900, currency: 'PLN' }, published: true };
const manifest = { version: 1, shops: [{ workspace: 'acme', products: [productInput] }] };
const current = {
  product: productSchema.parse({ id: 'p1', tenantId: 't1', type: 'physical', slug: 'paperback', title: 'Paperback', description: '', coverUrl: null, priceCents: 100, currency: 'EUR', published: true, accessItems: [], legacyId: null, createdAt: '2026-01-01T00:00:00Z' }),
  prices: [productPriceSchema.parse({ id: 'price1', tenantId: 't1', productId: 'p1', kind: 'one_time', interval: null, amountCents: 4900, currency: 'PLN', active: true, createdAt: '2026-01-01T00:00:00Z' })],
  stock: productStockSchema.parse({ productId: 'p1', onHand: 10, reserved: 2, available: 8, low: false, soldOut: false, lowStockThreshold: null, lowStockNotifiedAt: null, updatedAt: '2026-01-01T00:00:00Z' }),
};

describe('shop manifest v1', () => {
  it('parses a physical catalogue and rejects other versions and types', () => {
    expect(shopManifestSchema.parse(manifest).shops[0]?.products[0]?.type).toBe('physical');
    expect(shopManifestSchema.safeParse({ ...manifest, version: 2 }).success).toBe(false);
    expect(shopManifestProductSchema.safeParse({ ...productInput, type: 'course' }).success).toBe(false);
  });

  it.each([
    { ...manifest, secrets: {} },
    { ...manifest, company: { settings: { stripeSecretKey: 'forbidden' } } },
    { ...manifest, shops: [{ ...manifest.shops[0], provisioning: {} }] },
    { ...manifest, shops: [{ workspace: 'acme', products: [{ ...productInput, price: { ...productInput.price, token: 'forbidden' } }] }] },
    { ...manifest, shops: [{ workspace: 'acme', products: [{ ...productInput, images: [{ url: 'https://cdn.example.test/front.jpg', alt: '', token: 'forbidden' }] }] }] },
    { ...manifest, company: { settings: { checkoutAppearance: { password: 'forbidden' } } } },
    { ...manifest, company: { settings: { socialLinks: [{ label: 'Acme', url: 'https://example.com', token: 'forbidden' }] } } },
    { ...manifest, company: { settings: { shippingRates: [{ id: 'courier', label: 'Courier', amountCents: 1000, carrier: 'other', pickupPoint: 'none', active: true, token: 'forbidden' }] } } },
    { ...manifest, company: { settings: { shippingRates: [{ id: 'courier', label: 'Courier', amountCents: 1000, carrier: 'other', pickupPoint: 'none', active: true, deliveryEstimateDays: { min: 1, max: 2, token: 'forbidden' } }] } } },
  ])('rejects unknown keys at every object boundary', (input) => {
    expect(shopManifestSchema.safeParse(input).success).toBe(false);
  });

  it('round-trips coupon gates through strict manifest settings and list replacement diffs', () => {
    const rate = { id: 'courier', label: 'Courier', amountCents: 1000, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: ['coupon-1'] };
    const parsed = shopManifestSchema.parse({ ...manifest, company: { settings: { shippingRates: [rate] } } });
    const readBack = shopManifestSchema.parse(JSON.parse(JSON.stringify(parsed)));
    const settings = effectiveShopSettings(readBack.company?.settings, undefined);
    expect(settings.shippingRates).toEqual([{ ...rate, vatRatePercent: 23 }]);
    expect(diffShopSettings(settings, { shippingRates: settings.shippingRates }).changes).toEqual({});
    const publicRate = { id: rate.id, label: rate.label, amountCents: rate.amountCents, carrier: 'other', pickupPoint: 'none', active: rate.active, vatRatePercent: 23 } as const;
    expect(diffShopSettings({ shippingRates: [publicRate] }, settings).changes).toEqual({ shippingRates: [publicRate] });
  });

  it('keeps a shipping threshold when applying manifest settings', () => {
    const rate = { id: 'courier', label: 'Courier', amountCents: 1000, freeFromCents: 9900, carrier: 'other', pickupPoint: 'none', active: true };
    const input = { ...manifest, company: { settings: { shippingRates: [rate] } } };
    const parsed = shopManifestSchema.parse(input);
    expect(effectiveShopSettings(parsed.company?.settings, undefined)).toEqual({ shippingRates: [{ ...rate, vatRatePercent: 23 }] });
  });

  it('carries checkout return origins normalized and treats an unchanged list as no change', () => {
    const parsed = shopManifestSchema.parse({ ...manifest, company: { settings: { checkoutReturnOrigins: ['https://Shop.Example.Test/'] } } });
    const desired = effectiveShopSettings(parsed.company?.settings, undefined);
    expect(desired).toEqual({ checkoutReturnOrigins: ['https://shop.example.test'] });
    expect(diffShopSettings(desired, { checkoutReturnOrigins: ['https://shop.example.test'] }).changes).toEqual({});
    expect(diffShopSettings(desired, { checkoutReturnOrigins: [] }).changes).toEqual({ checkoutReturnOrigins: ['https://shop.example.test'] });
    for (const checkoutReturnOrigins of [['https://shop.example.test/cart'], ['http://shop.example.test'], ['https://*.example.test']]) {
      expect(shopManifestSchema.safeParse({ ...manifest, company: { settings: { checkoutReturnOrigins } } }).success).toBe(false);
    }
  });

  it('carries the storefront setting normalized and treats an unchanged setting as no change', () => {
    const parsed = shopManifestSchema.parse({ ...manifest, company: { settings: { storefront: { mode: 'external', externalOrigin: 'https://Shop.Example.Test/' } } } });
    const desired = effectiveShopSettings(parsed.company?.settings, undefined);
    expect(desired).toEqual({ storefront: { mode: 'external', externalOrigin: 'https://shop.example.test' } });
    expect(diffShopSettings(desired, { storefront: { mode: 'external', externalOrigin: 'https://shop.example.test' } }).changes).toEqual({});
    expect(diffShopSettings(desired, { storefront: { mode: 'builtin', externalOrigin: null } }).changes)
      .toEqual({ storefront: { mode: 'external', externalOrigin: 'https://shop.example.test' } });
    const builtin = effectiveShopSettings(shopManifestSchema.parse({ ...manifest, company: { settings: { storefront: { mode: 'builtin' } } } }).company?.settings, undefined);
    expect(diffShopSettings(builtin, { storefront: { mode: 'builtin', externalOrigin: null } }).changes).toEqual({});
    for (const storefront of [
      { mode: 'builtin', externalOrigin: 'https://shop.example.test' },
      { mode: 'external', externalOrigin: 'http://shop.example.test' },
      { mode: 'external', externalOrigin: 'https://shop.example.test/cart' },
      { mode: 'hosted' },
    ]) {
      expect(shopManifestSchema.safeParse({ ...manifest, company: { settings: { storefront } } }).success, JSON.stringify(storefront)).toBe(false);
    }
  });

  it('rejects duplicate workspaces and product slugs', () => {
    expect(shopManifestSchema.safeParse({ ...manifest, shops: [...manifest.shops, ...manifest.shops] }).success).toBe(false);
    expect(shopManifestSchema.safeParse({ ...manifest, shops: [{ workspace: 'acme', products: [productInput, productInput] }] }).success).toBe(false);
  });

  it('accepts provisioning only inside a strict workspace object and deduplicates its slug', () => {
    const workspace = { slug: 'acme', provision: { name: 'Acme', ownerEmail: 'owner@example.com' } };
    expect(shopManifestSchema.safeParse({ version: 1, shops: [{ workspace, products: [] }] }).success).toBe(true);
    expect(shopManifestSchema.safeParse({ version: 1, shops: [{ workspace, products: [] }, { workspace: 'acme', products: [] }] }).success).toBe(false);
    for (const provision of [{ name: 'Acme', ownerEmail: 'invalid' }, { ...workspace.provision, secret: 'forbidden' }]) {
      expect(shopManifestSchema.safeParse({ version: 1, shops: [{ workspace: { ...workspace, provision }, products: [] }] }).success).toBe(false);
    }
  });

  it.each([-1, 1.5, 1_000_001])('rejects invalid stock %s', (onHand) => {
    expect(shopManifestProductSchema.safeParse({ ...productInput, stock: { onHand } }).success).toBe(false);
  });

  it('merges company fields recursively, replaces arrays, and respects explicit null', () => {
    const company = { invoiceSellerName: 'Acme', termsUrl: 'https://example.com/terms', socialLinks: [{ label: 'Acme', url: 'https://example.com' }], checkoutAppearance: { displayName: 'Company', buttonColor: '#123456' } };
    expect(effectiveShopSettings(company, { termsUrl: null, socialLinks: [], checkoutAppearance: { displayName: 'Shop' } })).toEqual({
      invoiceSellerName: 'Acme', termsUrl: null, socialLinks: [], checkoutAppearance: { displayName: 'Shop', buttonColor: '#123456' },
    });
    expect(company.termsUrl).not.toBeNull();
  });

  it('compares objects independently of key order, preserving array order', () => {
    expect(manifestValuesEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(manifestValuesEqual([1, 2], [2, 1])).toBe(false);
    expect(diffShopSettings({ invoiceSellerName: 'Acme', shippingRates: [] }, { invoiceSellerName: 'Acme', shippingRates: [1] })).toEqual({ changes: { shippingRates: [] }, unchanged: ['invoiceSellerName'] });
  });

  it('diffs creation and does not confuse a base price with a sellable price', () => {
    const desired = shopManifestProductSchema.parse(productInput);
    expect(diffManifestProduct(desired, null)).toMatchObject({ product: 'create', price: 'add', stock: 'unmanaged', cover: 'unmanaged', publication: 'publish' });
    expect(diffManifestProduct(desired, { ...current, prices: [] }).price).toBe('add');
    expect(diffManifestProduct(desired, current)).toMatchObject({ product: 'unchanged', price: 'unchanged', publication: 'unchanged' });
  });

  it('plans a variant position change as managed product metadata', () => {
    const desired = shopManifestProductSchema.parse({ ...productInput, variantPosition: 7 });
    const currentWithPosition = { ...current, product: { ...current.product, variantPosition: 2 } };
    expect(diffManifestProduct(desired, currentWithPosition)).toMatchObject({ product: 'update', fields: ['variantPosition'] });
    expect(diffManifestProduct(shopManifestProductSchema.parse({ ...productInput, variantPosition: null }), currentWithPosition)).toMatchObject({ product: 'update', fields: ['variantPosition'] });
  });

  it('diffs metadata, active prices, on-hand rather than available, cover and publication', () => {
    const desired = shopManifestProductSchema.parse({ ...productInput, title: 'New title', price: { amountCents: 5900, currency: 'EUR' }, stock: { onHand: 10 }, coverUrl: 'https://example.com/cover.png', published: false });
    expect(diffManifestProduct(desired, current)).toMatchObject({ product: 'update', fields: ['title'], price: 'add', deactivatePriceIds: ['price1'], stock: 'unchanged', cover: 'update', publication: 'unpublish' });
    expect(diffManifestProduct({ ...desired, stock: { onHand: 5 } }, current).stock).toBe('adjust');
    expect(diffManifestProduct(desired, { ...current, stock: null }).stock).toBe('enable');
  });

  it('manages the gallery only when the manifest lists it and compares it in order', () => {
    const front = { url: '/api/public/assets/product-image/00000000-0000-4000-8000-000000000001.webp', alt: 'Front' };
    const side = { url: 'https://cdn.example.test/side.jpg', alt: '' };
    const withGallery = { ...current, product: { ...current.product, images: [front, side] } };
    expect(diffManifestProduct(shopManifestProductSchema.parse(productInput), withGallery)).toMatchObject({ product: 'unchanged', managedFields: ['title'] });
    expect(diffManifestProduct(shopManifestProductSchema.parse({ ...productInput, images: [] }), current)).toMatchObject({ product: 'unchanged', managedFields: ['title', 'images'] });
    expect(diffManifestProduct(shopManifestProductSchema.parse({ ...productInput, images: [front, side] }), withGallery).product).toBe('unchanged');
    expect(diffManifestProduct(shopManifestProductSchema.parse({ ...productInput, images: [side, front] }), withGallery)).toMatchObject({ product: 'update', fields: ['images'] });
    expect(shopManifestProductSchema.safeParse({ ...productInput, images: [front, front] }).success).toBe(false);
    expect(shopManifestProductSchema.safeParse({ ...productInput, images: [{ ...front, caption: 'Front' }] }).error?.issues)
      .toEqual([expect.objectContaining({ code: 'unrecognized_keys', keys: ['caption'], path: ['images', 0] })]);
  });

  it('keeps one matching active non-imported price and retires alternatives', () => {
    const desired = shopManifestProductSchema.parse(productInput);
    const price = current.prices[0];
    if (price === undefined) throw new Error('Expected an active price');
    expect(diffManifestProduct(desired, { ...current, prices: [...current.prices, { ...price, id: 'price2' }] }).deactivatePriceIds).toEqual(['price2']);
    expect(diffManifestProduct(desired, { ...current, prices: current.prices.map((price) => ({ ...price, imported: true })) }).price).toBe('add');
  });

  it('accepts additional currency prices, rejects duplicate currencies, and round-trips them unchanged', () => {
    const input = { ...manifest, shops: [{ ...manifest.shops[0], products: [{ ...productInput, prices: [{ amountCents: 1200, currency: 'EUR' }, { amountCents: 1300, currency: 'USD' }] }] }] };
    const parsed = shopManifestSchema.parse(input);
    expect(manifestProductPrices(parsed.shops[0]?.products[0] ?? shopManifestProductSchema.parse(productInput))).toEqual([
      productInput.price, { amountCents: 1200, currency: 'EUR' }, { amountCents: 1300, currency: 'USD' },
    ]);
    expect(shopManifestSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    expect(shopManifestProductSchema.safeParse({ ...productInput, prices: [{ amountCents: 1200, currency: 'PLN' }] }).success).toBe(false);
  });

  it('reconciles every desired currency price independently', () => {
    const desired = shopManifestProductSchema.parse({ ...productInput, prices: [{ amountCents: 1200, currency: 'EUR' }] });
    const basePrice = current.prices[0];
    if (basePrice === undefined) throw new Error('Expected an active price');
    const euro = productPriceSchema.parse({ ...basePrice, id: 'price-eur', amountCents: 1200, currency: 'EUR' });
    const stale = productPriceSchema.parse({ ...basePrice, id: 'stale' });
    expect(diffManifestProduct(desired, { ...current, prices: [...current.prices, euro, stale] })).toMatchObject({
      price: 'unchanged', priceOperations: [
        { action: 'unchanged', matchingId: 'price1', price: { amountCents: 4900, currency: 'PLN' } },
        { action: 'unchanged', matchingId: 'price-eur', price: { amountCents: 1200, currency: 'EUR' } },
      ], deactivatePriceIds: ['stale'],
    });
  });
});
