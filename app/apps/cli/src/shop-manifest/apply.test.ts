import { describe, expect, it } from 'vitest';
import { forbidden } from '#core/domain/index.js';
import { shopManifestSchema } from '#core/domain/shop-manifest.js';
import { applyManifest } from './apply.js';
import { planManifest } from './plan.js';
import { driftManifest } from './drift.js';
import { createManifestFake, existingPrice, existingProduct, existingStock, manifestFixture } from './fake-client.js';

const writes = (requests: string[]) => requests.filter((request) => request.startsWith('POST '));
const creationWrites = [
  'POST /api/tenant/settings', 'POST /api/products', 'POST /api/products/prices',
  'POST /api/products/stock/enable', 'POST /api/products/update', 'POST /api/products/publish',
];

describe('shop apply', () => {
  it('creates, preserves, updates and clears variant positions through plan, apply and drift', async () => {
    const { api, state } = createManifestFake();
    const manifest = (variantPosition?: number | null) => ({ version: 1, shops: [{ workspace: 'acme', products: [{
      slug: 'paperback', title: 'Paperback', price: { amountCents: 4900, currency: 'PLN' }, published: false,
      variantGroup: 'books', variantLabel: 'Paperback', ...(variantPosition === undefined ? {} : { variantPosition }),
    }] }] });
    expect(await planManifest(manifest(7), () => api)).toMatchObject({ ok: true, value: { shops: [{ products: [{ product: 'create', managedFields: expect.arrayContaining(['variantPosition']) }] }] } });
    expect(state.requests.every((request) => request.startsWith('GET '))).toBe(true);
    expect(await applyManifest(manifest(7), () => api)).toMatchObject({ ok: true });
    expect(state.products[0]).toMatchObject({ variantPosition: 7 });
    state.requests.length = 0;
    expect(await applyManifest(manifest(), () => api)).toMatchObject({ ok: true, value: { applied: [] } });
    expect(state.products[0]?.variantPosition).toBe(7);
    expect(writes(state.requests)).toEqual([]);
    expect(await driftManifest(manifest(0), () => api)).toMatchObject({ ok: true, value: { drifted: true, shops: [{ products: [{ fields: ['variantPosition'] }] }] } });
    expect(writes(state.requests)).toEqual([]);
    expect(await applyManifest(manifest(0), () => api)).toMatchObject({ ok: true });
    expect(state.products[0]?.variantPosition).toBe(0);
    expect(await driftManifest(manifest(0), () => api)).toMatchObject({ ok: true, value: { drifted: false } });
    state.requests.length = 0;
    expect(await applyManifest(manifest(0), () => api)).toMatchObject({ ok: true, value: { applied: [] } });
    expect(writes(state.requests)).toEqual([]);
    expect(await applyManifest(manifest(null), () => api)).toMatchObject({ ok: true });
    expect(state.products[0]).toMatchObject({ variantGroup: 'books', variantLabel: 'Paperback', variantPosition: null });
    expect(await driftManifest(manifest(null), () => api)).toMatchObject({ ok: true, value: { drifted: false } });
  });

  it('round-trips coupon-gated rates through manifest apply, staff reads and an idempotent second apply', async () => {
    const { api, state } = createManifestFake();
    const rate = { id: 'invited', label: 'Invited collection', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: ['coupon-1'] };
    const manifest = shopManifestSchema.parse({ version: 1, shops: [{ workspace: 'acme', settings: { shippingRates: [rate] }, products: [] }] });
    expect(await applyManifest(manifest, () => api)).toMatchObject({ ok: true });
    const read = await api.getTenantSettings();
    if (!read.ok) throw new Error('Expected staff settings');
    expect(read.value.settings.shippingRates).toEqual([rate]);
    const roundTrip = shopManifestSchema.parse({ version: 1, shops: [{ workspace: 'acme', settings: { shippingRates: read.value.settings.shippingRates }, products: [] }] });
    state.requests.length = 0;
    expect(await applyManifest(roundTrip, () => api)).toMatchObject({ ok: true, value: { applied: [] } });
    expect(writes(state.requests)).toEqual([]);
  });

  it('performs the plan in order and makes the second run entirely unchanged', async () => {
    const { api, state } = createManifestFake();
    const plan = await planManifest(manifestFixture, () => api);
    const first = await applyManifest(manifestFixture, () => api);
    expect(first.ok).toBe(true);
    if (!first.ok || !plan.ok) throw new Error('Expected a successful apply');
    expect(first.value.shops).toEqual(plan.value.shops);
    expect(first.value.applied.map((entry) => entry.operation)).toEqual(['settings:update', 'product:create', 'price:add', 'stock:enable', 'cover:update', 'publication:publish']);
    expect(writes(state.requests)).toEqual(creationWrites);
    expect(state.settings.invoiceSellerName).toBe('Acme');
    expect(state.products[0]).toMatchObject({ slug: 'paperback', type: 'physical', published: true, coverUrl: 'https://example.com/cover.png' });
    expect(state.prices).toHaveLength(1);
    expect(state.stock?.onHand).toBe(20);
    state.requests.length = 0;
    const second = await applyManifest(manifestFixture, () => api);
    expect(second).toMatchObject({ ok: true, value: { applied: [], shops: [{ settings: { change: [] }, products: [{ product: 'unchanged', price: 'unchanged', stock: 'unchanged', cover: 'unchanged', publication: 'unchanged' }] }] } });
    expect(writes(state.requests)).toEqual([]);
    expect(state.prices).toHaveLength(1);
  });

  it('applies every additional manifest currency price and leaves the second run unchanged', async () => {
    const { api, state } = createManifestFake();
    const shop = manifestFixture.shops[0];
    const product = shop?.products[0];
    if (shop === undefined || product === undefined) throw new Error('Missing manifest fixture');
    const input = { ...manifestFixture, shops: [{ ...shop, products: [{ ...product, prices: [
      { amountCents: 1200, currency: 'EUR' }, { amountCents: 1300, currency: 'USD' },
    ] }] }] };
    const first = await applyManifest(input, () => api);
    expect(first.ok).toBe(true);
    expect(state.prices.map((price) => [price.amountCents, price.currency])).toEqual([[4900, 'PLN'], [1200, 'EUR'], [1300, 'USD']]);
    state.requests.length = 0;
    expect(await applyManifest(input, () => api)).toMatchObject({ ok: true, value: { applied: [] } });
    expect(writes(state.requests)).toEqual([]);
  });

  it('updates by slug, replaces active prices, sets on-hand, clears cover and unpublishes', async () => {
    const { api, state } = createManifestFake();
    state.settings.invoiceSellerName = 'Acme';
    state.products = [existingProduct({ title: 'Old title', published: true, coverUrl: 'https://example.com/old.png' })];
    state.prices = [existingPrice({ amountCents: 3900 })];
    state.stock = existingStock(30);
    const input = { ...manifestFixture, shops: [{ workspace: 'acme', products: [{ slug: 'paperback', title: 'New title', price: { amountCents: 5900, currency: 'EUR' }, stock: { onHand: 10 }, coverUrl: null, published: false }] }] };
    const result = await applyManifest(input, () => api);
    expect(result.ok).toBe(true);
    expect(writes(state.requests)).toEqual([
      'POST /api/products/update', 'POST /api/products/prices', 'POST /api/products/prices/deactivate',
      'POST /api/products/stock/adjust', 'POST /api/products/update', 'POST /api/products/unpublish',
    ]);
    expect(state.products[0]).toMatchObject({ id: 'p1', title: 'New title', coverUrl: null, published: false });
    expect(state.prices.filter((price) => price.active)).toMatchObject([{ amountCents: 5900, currency: 'EUR' }]);
    expect(state.stock).toMatchObject({ onHand: 10, reserved: 2 });
    state.requests.length = 0;
    expect(await applyManifest(input, () => api)).toMatchObject({ ok: true, value: { applied: [] } });
    expect(writes(state.requests)).toEqual([]);
  });

  it.each(creationWrites.map((request, index) => ({ path: request.slice(5), index })))('stops on $path and reports exactly the completed prefix', async ({ path, index }) => {
    const { api, state } = createManifestFake();
    state.failure = { path, method: 'POST', error: forbidden('never-echo-this') };
    const result = await applyManifest(manifestFixture, () => api);
    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    if (result.ok) throw new Error('Expected failure');
    expect(result.error.details).toMatchObject({ applied: Array.from({ length: index }, () => expect.objectContaining({ workspace: 'acme' })) });
    expect(writes(state.requests)).toEqual(creationWrites.slice(0, index + 1));
    expect(JSON.stringify(result)).not.toContain('never-echo-this');
    expect(JSON.stringify(result)).not.toContain('cover.png');
  });

  it('keeps one matching price and deactivates duplicates without adding another', async () => {
    const { api, state } = createManifestFake();
    state.products = [existingProduct()];
    state.prices = [existingPrice(), existingPrice({ id: 'price2' })];
    expect((await applyManifest(manifestFixture, () => api)).ok).toBe(true);
    expect(writes(state.requests)).not.toContain('POST /api/products/prices');
    expect(state.prices.filter((price) => price.active).map((price) => price.id)).toEqual(['price1']);
  });

  it('resumes from current state after a price retirement failure without duplicating the new price', async () => {
    const { api, state } = createManifestFake();
    state.products = [existingProduct()];
    state.prices = [existingPrice({ amountCents: 100 })];
    state.failure = { path: '/api/products/prices/deactivate', method: 'POST', error: forbidden() };
    expect(await applyManifest(manifestFixture, () => api)).toMatchObject({ ok: false, error: { details: { applied: expect.arrayContaining([expect.objectContaining({ operation: 'price:add' })]) } } });
    expect(state.prices).toHaveLength(2);
    state.failure = null;
    state.requests.length = 0;
    expect((await applyManifest(manifestFixture, () => api)).ok).toBe(true);
    expect(writes(state.requests)).not.toContain('POST /api/products/prices');
    expect(state.prices.filter((price) => price.active)).toHaveLength(1);
  });

  it('does not manage omitted stock and cover or remove unlisted products', async () => {
    const { api, state } = createManifestFake();
    state.products = [existingProduct({ coverUrl: 'https://example.com/keep.png' }), existingProduct({ id: 'p2', slug: 'keep' })];
    state.stock = existingStock(10);
    const input = { version: 1, shops: [{ workspace: 'acme', products: [{ slug: 'paperback', title: 'Paperback', price: { amountCents: 4900, currency: 'PLN' }, published: false }] }] };
    expect((await applyManifest(input, () => api)).ok).toBe(true);
    expect(state.products).toHaveLength(2);
    expect(state.products[0]?.coverUrl).toBe('https://example.com/keep.png');
    expect(state.stock?.onHand).toBe(10);
    expect(writes(state.requests)).toEqual(['POST /api/products/prices']);
  });

  it('keeps stored values of metadata fields an existing product entry omits and applies defaults only on creation', async () => {
    const { api, state } = createManifestFake();
    state.products = [existingProduct({ title: 'Old title', description: 'Stored description', deliveryMethod: 'shipping', parcelTemplate: 'large' })];
    state.prices = [existingPrice()];
    const entry = (slug: string, title: string) => ({ slug, title, price: { amountCents: 4900, currency: 'PLN' }, published: false });
    const input = { version: 1, shops: [{ workspace: 'acme', products: [entry('paperback', 'New title'), entry('hardback', 'Hardback')] }] };
    const plan = await planManifest(input, () => api);
    expect(plan).toMatchObject({ ok: true, value: { shops: [{ products: [
      { slug: 'paperback', product: 'update', fields: ['title'], managedFields: ['title'] },
      { slug: 'hardback', product: 'create', managedFields: ['title'] },
    ] }] } });
    expect((await applyManifest(input, () => api)).ok).toBe(true);
    expect(state.products[0]).toMatchObject({ title: 'New title', description: 'Stored description', deliveryMethod: 'shipping', parcelTemplate: 'large' });
    expect(state.products[1]).toMatchObject({ slug: 'hardback', description: '', deliveryMethod: 'pickup', parcelTemplate: 'medium' });
    state.requests.length = 0;
    expect(await applyManifest(input, () => api)).toMatchObject({ ok: true, value: { applied: [] } });
    expect(writes(state.requests)).toEqual([]);
  });

  it('manages the sales channel only when an entry specifies it and creates an omitted one as any', async () => {
    const { api, state } = createManifestFake();
    state.products = [existingProduct({ salesChannel: 'sales_links_only' })];
    state.prices = [existingPrice()];
    const entry = (slug: string, salesChannel?: 'any' | 'sales_links_only') =>
      ({ slug, title: 'Paperback', price: { amountCents: 4900, currency: 'PLN' }, published: false, ...(salesChannel === undefined ? {} : { salesChannel }) });
    const omitted = { version: 1, shops: [{ workspace: 'acme', products: [entry('paperback'), entry('hardback')] }] };
    expect(await planManifest(omitted, () => api)).toMatchObject({ ok: true, value: { shops: [{ products: [
      { slug: 'paperback', product: 'unchanged', fields: [], managedFields: ['title'] },
      { slug: 'hardback', product: 'create', managedFields: ['title'] },
    ] }] } });
    expect((await applyManifest(omitted, () => api)).ok).toBe(true);
    expect(state.products.map((product) => product.salesChannel)).toEqual(['sales_links_only', 'any']);
    const specified = { version: 1, shops: [{ workspace: 'acme', products: [entry('paperback', 'any'), entry('hardback', 'sales_links_only')] }] };
    expect(await planManifest(specified, () => api)).toMatchObject({ ok: true, value: { shops: [{ products: [
      { slug: 'paperback', product: 'update', fields: ['salesChannel'] },
      { slug: 'hardback', product: 'update', fields: ['salesChannel'] },
    ] }] } });
    expect((await applyManifest(specified, () => api)).ok).toBe(true);
    expect(state.products.map((product) => product.salesChannel)).toEqual(['any', 'sales_links_only']);
  });

  it.each([
    { stored: 'sales_links_only', desired: 'any', channelAtNewPrice: 'sales_links_only', updates: [{ id: 'p1', title: 'New title' }, { id: 'p1', salesChannel: 'any' }] },
    { stored: 'any', desired: 'sales_links_only', channelAtNewPrice: 'sales_links_only', updates: [{ id: 'p1', title: 'New title', salesChannel: 'sales_links_only' }] },
  ] as const)('swaps the price while the product is still sold only through sales links when the channel goes from $stored to $desired', async ({ stored, desired, channelAtNewPrice, updates }) => {
    const { api, state } = createManifestFake();
    state.products = [existingProduct({ salesChannel: stored })];
    state.prices = [existingPrice({ amountCents: 3900 })];
    const sent: unknown[] = [];
    const channelsAtNewPrice: string[] = [];
    const client: typeof api = {
      ...api,
      updateProduct: (input, signal) => { sent.push(input); return api.updateProduct(input, signal); },
      createProductPrice: (input, signal) => { channelsAtNewPrice.push(state.products[0]?.salesChannel ?? ''); return api.createProductPrice(input, signal); },
    };
    const input = { version: 1, shops: [{ workspace: 'acme', products: [{ slug: 'paperback', title: 'New title', price: { amountCents: 4900, currency: 'PLN' }, published: false, salesChannel: desired }] }] };
    const result = await applyManifest(input, () => client);
    expect(result.ok).toBe(true);
    expect(channelsAtNewPrice).toEqual([channelAtNewPrice]);
    expect(sent).toEqual(updates);
    expect(writes(state.requests)).toEqual([
      'POST /api/products/update', 'POST /api/products/prices', 'POST /api/products/prices/deactivate',
      ...(desired === 'any' ? ['POST /api/products/update'] : []),
    ]);
    expect(state.products[0]).toMatchObject({ title: 'New title', salesChannel: desired });
    state.requests.length = 0;
    expect(await applyManifest(input, () => client)).toMatchObject({ ok: true, value: { applied: [] } });
    expect(writes(state.requests)).toEqual([]);
  });

  it('widens a product whose only change is the sales channel in one update after the price swap', async () => {
    const { api, state } = createManifestFake();
    state.products = [existingProduct({ salesChannel: 'sales_links_only' })];
    state.prices = [existingPrice({ amountCents: 3900 })];
    const input = { version: 1, shops: [{ workspace: 'acme', products: [{ slug: 'paperback', title: 'Paperback', price: { amountCents: 4900, currency: 'PLN' }, published: false, salesChannel: 'any' }] }] };
    const result = await applyManifest(input, () => api);
    expect(result).toMatchObject({ ok: true, value: { applied: [
      { operation: 'price:add', slug: 'paperback' }, { operation: 'price:deactivate', slug: 'paperback' }, { operation: 'product:update', slug: 'paperback' },
    ] } });
    expect(writes(state.requests)).toEqual(['POST /api/products/prices', 'POST /api/products/prices/deactivate', 'POST /api/products/update']);
    expect(state.products[0]?.salesChannel).toBe('any');
  });

  it('manages the personalisation only when an entry specifies it, keeps an omitted one and clears it with null', async () => {
    const { api, state } = createManifestFake();
    const engraving = { label: 'Add an engraving', description: '', inputLabel: 'Engraving text', maxLength: 200, condition: 'I understand a personalised item is made to my order.' };
    state.products = [existingProduct({ personalization: engraving })];
    state.prices = [existingPrice()];
    const entry = (personalization?: typeof engraving | null) =>
      ({ slug: 'paperback', title: 'Paperback', price: { amountCents: 4900, currency: 'PLN' }, published: false, ...(personalization === undefined ? {} : { personalization }) });
    const manifest = (personalization?: typeof engraving | null) => ({ version: 1, shops: [{ workspace: 'acme', products: [entry(personalization)] }] });
    expect(await planManifest(manifest(), () => api)).toMatchObject({ ok: true, value: { shops: [{ products: [
      { slug: 'paperback', product: 'unchanged', fields: [], managedFields: ['title'] },
    ] }] } });
    expect((await applyManifest(manifest(), () => api)).ok).toBe(true);
    expect(writes(state.requests)).toEqual([]);
    expect(state.products[0]?.personalization).toEqual(engraving);
    expect(await planManifest(manifest(engraving), () => api)).toMatchObject({ ok: true, value: { shops: [{ products: [
      { slug: 'paperback', product: 'unchanged', fields: [], managedFields: ['personalization', 'title'] },
    ] }] } });
    const shorter = { ...engraving, maxLength: 60 };
    expect(await planManifest(manifest(shorter), () => api)).toMatchObject({ ok: true, value: { shops: [{ products: [
      { slug: 'paperback', product: 'update', fields: ['personalization'] },
    ] }] } });
    expect((await applyManifest(manifest(shorter), () => api)).ok).toBe(true);
    expect(state.products[0]?.personalization).toEqual(shorter);
    expect((await applyManifest(manifest(null), () => api)).ok).toBe(true);
    expect(state.products[0]?.personalization).toBeNull();
  });

  it('finishes all products in each phase before starting the next phase', async () => {
    const { api, state } = createManifestFake();
    const input = { version: 1, shops: [{ workspace: 'acme', products: ['paperback', 'hardback'].map((slug) => ({ slug, title: slug, price: { amountCents: 4900, currency: 'PLN' }, published: true })) }] };
    expect((await applyManifest(input, () => api)).ok).toBe(true);
    expect(writes(state.requests)).toEqual([
      'POST /api/products', 'POST /api/products', 'POST /api/products/prices', 'POST /api/products/prices', 'POST /api/products/publish', 'POST /api/products/publish',
    ]);
  });

  it('stops across workspaces and includes the earlier shop operations in its error', async () => {
    const acme = createManifestFake();
    const studio = createManifestFake('studio');
    const akademia = createManifestFake('akademia');
    studio.state.failure = { path: '/api/tenant/settings', method: 'POST', error: forbidden() };
    const input = { ...manifestFixture, shops: ['acme', 'studio', 'akademia'].map((workspace) => ({ workspace, products: [] })) };
    const result = await applyManifest(input, (slug) => slug === 'studio' ? studio.api : slug === 'akademia' ? akademia.api : acme.api);
    expect(result).toMatchObject({ ok: false, error: { details: { failure: { workspace: 'studio', operation: 'settings:update' }, applied: [{ workspace: 'acme', operation: 'settings:update' }] } } });
    expect(writes(akademia.state.requests)).toEqual([]);
  });

  it('does not mutate any shop if preflight reading fails', async () => {
    const acme = createManifestFake();
    const studio = createManifestFake('studio');
    studio.state.failure = { path: '/api/tenant/settings', error: forbidden() };
    const input = { ...manifestFixture, shops: ['acme', 'studio'].map((workspace) => ({ workspace, products: [] })) };
    expect(await applyManifest(input, (slug) => slug === 'studio' ? studio.api : acme.api)).toMatchObject({ ok: false, error: { details: { applied: [] } } });
    expect(writes(acme.state.requests)).toEqual([]);
  });
});
