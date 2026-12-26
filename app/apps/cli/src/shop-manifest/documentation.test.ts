import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { API_ROUTES, checkoutCartSessionRequestSchema, checkoutSessionOutputSchema, checkoutSessionRequestSchema, publicOfferOutputSchema } from '#core/contract/index.js';
import { instanceDescriptionSchema, newProductSchema, newProductPriceSchema, provisionTenantInputSchema, updateTenantSettingsInputSchema } from '#core/domain/index.js';
import { effectiveShopIntegrations, effectiveShopSettings, manifestWorkspaceSlug, productMetadata, shopManifestSchema } from '#core/domain/shop-manifest.js';
import { resolveManifestIntegrations } from './integrations.js';
import { driftManifest } from './drift.js';
import { applyManifest } from './apply.js';
import { createManifestFake } from './fake-client.js';

const checkoutRequestBodyOf = (example: string, placeholders: Record<string, string>): unknown => {
  const literal = /body: JSON\.stringify\((\{[\s\S]*?\n {2}\})\),/u.exec(example)?.[1];
  if (literal === undefined) throw new Error('Expected a JSON.stringify request body in the example');
  const substituted = Object.entries(placeholders)
    .reduce((text, [expression, value]) => text.replaceAll(`: ${expression},`, `: ${JSON.stringify(value)},`), literal);
  const json = substituted
    .replace(/'([^'\\]*)'/gu, (_match, text: string) => JSON.stringify(text))
    .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/gu, '$1"$2":')
    .replace(/,(\s*[}\]])/gu, '$1');
  const parsed: unknown = JSON.parse(json);
  return parsed;
};

describe('shop manifest documentation', () => {
  it('keeps the complete JSON example valid against the manifest and existing write boundaries', async () => {
    const document = await readFile(new URL('../../../../docs/shop-manifest.md', import.meta.url), 'utf8');
    const json = /```json\n([\s\S]*?)\n```/u.exec(document)?.[1];
    if (json === undefined) throw new Error('Expected a JSON manifest example');
    const input: unknown = JSON.parse(json);
    const manifest = shopManifestSchema.parse(input);
    expect(manifest.shops.map((shop) => manifestWorkspaceSlug(shop.workspace))).toEqual(['acme', 'studio', 'akademia']);
    for (const shop of manifest.shops) {
      if (typeof shop.workspace !== 'string') {
        expect(provisionTenantInputSchema.safeParse({ slug: shop.workspace.slug, ...shop.workspace.provision }).success).toBe(true);
      }
      expect(resolveManifestIntegrations(effectiveShopIntegrations(manifest.company?.integrations, shop.integrations), {
        SHOP_STRIPE_TEST_KEY: 'rk_test_fixture', SHOP_SHIPX_ORGANIZATION_ID: '123',
        SHOP_SHIPX_TOKEN: 'shipx-fixture', SHOP_SHIPX_SANDBOX_ORGANIZATION_ID: '456',
        SHOP_SHIPX_SANDBOX_TOKEN: 'shipx-sandbox-fixture', SHOP_GEOWIDGET_PUBLIC_TOKEN: 'geowidget-fixture',
      }).ok).toBe(true);
      expect(updateTenantSettingsInputSchema.safeParse(effectiveShopSettings(manifest.company?.settings, shop.settings)).success).toBe(true);
      for (const product of shop.products) {
        expect(newProductSchema.safeParse({ ...productMetadata(product), slug: product.slug, type: product.type, priceCents: product.price.amountCents, currency: product.price.currency }).success).toBe(true);
        expect(newProductPriceSchema.safeParse({ productId: 'p1', kind: 'one_time', ...product.price }).success).toBe(true);
      }
    }
    const fakes = new Map(manifest.shops.map((shop) => {
      const slug = manifestWorkspaceSlug(shop.workspace);
      return [slug, createManifestFake(slug)] as const;
    }));
    const clientFor = (workspace: string) => {
      const fake = fakes.get(workspace);
      if (fake === undefined) throw new Error('Unexpected documentation workspace');
      return fake.api;
    };
    expect((await applyManifest(input, clientFor)).ok).toBe(true);
    expect(fakes.get('acme')?.state.products[0]).toMatchObject({ type: 'physical', published: true, deliveryMethod: 'shipping', parcelTemplate: 'small' });
    for (const fake of fakes.values()) {
      expect(fake.state.products).toHaveLength(1);
      expect(fake.state.products[0]?.published).toBe(true);
      fake.state.requests.length = 0;
    }
    expect(await applyManifest(input, clientFor)).toMatchObject({ ok: true, value: { applied: [] } });
    expect(await driftManifest(input, clientFor)).toMatchObject({ ok: true, value: { drifted: false } });
    for (const fake of fakes.values()) expect(fake.state.requests.every((request) => request.startsWith('GET '))).toBe(true);
  });

  it('states what the instance check compares, the single-tenant refusal and the older-release fallback', async () => {
    const document = (await readFile(new URL('../../../../docs/shop-manifest.md', import.meta.url), 'utf8')).replace(/\s+/gu, ' ');
    expect(document).toContain('an `instance` object with the same `baseDomain` and the same non-null `databaseIdentity`');
    expect(document).toContain('A single-tenant instance (`singleTenant: true`, an instance started without `APP_BASE_DOMAIN`) is refused');
    expect(document).toContain('the workspace routing answer is not used');
    expect(document).toContain('which states that the stronger instance check is unavailable until the instance is upgraded');
    expect(document).toContain('A single-tenant instance is not detected on an older release.');
    expect(document).not.toContain('The tool supports multi-tenant instances only');
  });

  it('documents the instance description of the health answer next to the unchanged database fingerprint', async () => {
    const document = (await readFile(new URL('../../../../docs/observability.md', import.meta.url), 'utf8')).replace(/\s+/gu, ' ');
    expect(document).toContain('## `GET /api/health` instance description');
    for (const field of Object.keys(instanceDescriptionSchema.shape)) expect(document).toContain(`\`${field}\``);
    expect(document).toContain('`databaseFingerprint` keeps its value');
  });

  it('states that the public-token comparison does not cover carrier credentials stored earlier', async () => {
    const document = (await readFile(new URL('../../../../docs/shop-manifest.md', import.meta.url), 'utf8')).replace(/\s+/gu, ' ');
    expect(document).toContain('The comparison covers only credentials referenced by the manifest and the operator secret.');
    expect(document).toContain('also when `--shop` selects only one of them');
    expect(document).toContain('Carrier credentials stored earlier in a workspace');
    expect(document).toContain('are not compared');
    expect(document).toContain('A server-side check is a later change.');
  });

  it('gives external sites a plain fetch storefront example that matches the public contract', async () => {
    const document = await readFile(new URL('../../../../docs/shop-integration.md', import.meta.url), 'utf8');
    const plain = /```js\n([\s\S]*?)\n```/u.exec(document)?.[1];
    if (plain === undefined) throw new Error('Expected a plain JavaScript storefront example');
    expect(plain).not.toMatch(/\bimport\b|#core\//u);
    expect(plain).toContain(`\${workspaceOrigin}${API_ROUTES.publicOffer.path}?productRef=paperback`);
    expect(plain).toContain(`\${workspaceOrigin}${API_ROUTES.checkoutSession.path}\``);
    expect(plain).toContain(`method: '${API_ROUTES.checkoutSession.method}'`);
    const offerProduct = publicOfferOutputSchema.shape.products.element.shape;
    for (const field of ['id', 'slug', 'prices', 'stock', 'coverUrl'] as const) expect(plain).toContain(`.${field}`);
    expect(Object.keys(offerProduct)).toEqual(expect.arrayContaining(['id', 'slug', 'prices', 'stock', 'coverUrl']));
    expect(Object.keys(checkoutSessionOutputSchema.innerType().shape)).toContain('url');
    const body = checkoutRequestBodyOf(plain, { 'product.id': 'product-fixture', 'price.id': 'price-fixture' });
    expect(checkoutSessionRequestSchema.strict().parse(body)).toMatchObject({ productId: 'product-fixture', priceId: 'price-fixture' });
    const typedStart = document.indexOf('```ts\nimport');
    expect(document.slice(document.lastIndexOf('```\n', typedStart), typedStart)).toContain('Inside this repository only');
    expect(document.slice(typedStart)).toContain("from '#core/contract/index.js'");
  });

  it('gives external sites a plain fetch cart example that the strict cart schema accepts', async () => {
    const document = await readFile(new URL('../../../../docs/shop-integration.md', import.meta.url), 'utf8');
    const section = document.slice(document.indexOf('### Cart: several products and quantities'));
    const cart = /```js\n([\s\S]*?)\n```/u.exec(section)?.[1];
    if (cart === undefined) throw new Error('Expected a plain JavaScript cart example');
    expect(cart).not.toMatch(/\bimport\b|#core\//u);
    expect(cart).toContain(`\${workspaceOrigin}${API_ROUTES.publicOffer.path}\``);
    expect(cart).toContain(`\${workspaceOrigin}${API_ROUTES.checkoutSession.path}\``);
    expect(cart).toContain(`method: '${API_ROUTES.checkoutSession.method}'`);
    const paperback = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
    const bookmark = '7a2b3c4d-5e6f-4a70-8b8c-9d0e1f2a3b4c';
    const body = checkoutRequestBodyOf(cart, { 'paperback.id': paperback, 'bookmark.id': bookmark });
    expect(checkoutCartSessionRequestSchema.parse(body)).toMatchObject({
      lines: [{ productId: paperback, quantity: 2 }, { productId: bookmark, quantity: 1 }],
    });
  });

  it('bounds the cart quantity picker example by the public offer fields', async () => {
    const document = await readFile(new URL('../../../../docs/shop-integration.md', import.meta.url), 'utf8');
    const section = document.slice(document.indexOf('A custom cart form bounds each quantity picker'));
    const picker = /```js\n([\s\S]*?)\n```/u.exec(section)?.[1];
    if (picker === undefined) throw new Error('Expected a plain JavaScript quantity picker example');
    expect(picker).not.toMatch(/\bimport\b|#core\//u);
    for (const field of ['.maxQuantity', '.stock.available', '.stock.soldOut']) expect(picker).toContain(field);
    const offerProduct = publicOfferOutputSchema.shape.products.element;
    expect(offerProduct.parse({
      id: 'p1', type: 'physical', slug: 'paperback', title: 'Paperback', description: '', coverUrl: null, priceCents: 4900, currency: 'PLN', prices: [],
      stock: { tracked: true, soldOut: false, low: false, available: 3 }, maxQuantity: 3,
    })).toMatchObject({ maxQuantity: 3, stock: { available: 3 } });
  });

  it.each(['shop-manifest.md', 'shop-integration.md'])('runs every --json example in %s without the script banner', async (name) => {
    const document = await readFile(new URL(`../../../../docs/${name}`, import.meta.url), 'utf8');
    const jsonExamples = document.split('\n').filter((line) => line.includes('--json') && line.includes('run cli'));
    expect(jsonExamples.length).toBeGreaterThan(0);
    for (const line of jsonExamples) expect(line.trimStart()).toMatch(/^pnpm --silent run cli /u);
  });
});
