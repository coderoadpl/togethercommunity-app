import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { BETTER_AUTH_PASSWORD_SIGN_IN_PATH, BETTER_AUTH_SIGN_UP_PATH } from '#adapters/auth/create-auth.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import {
  courseLessons,
  courseModules,
  courses,
  entityVersions,
  shopManagementKeyEvents,
  stockEvents,
  tenantAdmins,
  tenantApiKeys,
  tenants,
} from '#adapters/db/schema.js';
import {
  API_PATHS,
  API_ROUTES,
  apiKeyCreateOutputSchema,
  apiKeysShopManagementCreateOutputSchema,
  apiKeysShopManagementEventsOutputSchema,
  apiKeysShopManagementPurgeOutputSchema,
  productsListOutputSchema,
  publicOfferOutputSchema,
  SHOP_CATALOG_ROUTES,
  shopCatalogContracts,
} from '#core/contract/index.js';

import * as coreServer from '#core/server/index.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const baseUrl = 'http://localhost:48730';
const acmeHost = 'acme.localhost:48730';
const studioHost = 'studio.localhost:48730';
const email = 'shop-catalog-owner@example.test';
const password = 'shop-catalog-password-15';
const now = '2026-11-15T10:00:00.000Z';
const expiresAt = '2026-11-22T00:00:00.000Z';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let app: ReturnType<typeof buildApp>;
let deps: ReturnType<typeof createDeps>;
let ownerId: string;
let ownerToken: string;

const envelope = <S extends z.ZodTypeAny>(schema: S) => z.object({ ok: z.literal(true), data: schema });
const errorOf = async (response: Response) =>
  z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }).parse(await response.json()).error;

const ownerRequest = (method: string, path: string, body?: unknown, host = acmeHost) => app.request(`${baseUrl}${path}`, {
  method,
  headers: {
    host,
    authorization: `Bearer ${ownerToken}`,
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const createKey = async (input: Record<string, unknown>, host = acmeHost) => {
  const response = await ownerRequest(API_ROUTES.apiKeysCreate.method, API_ROUTES.apiKeysCreate.path, input, host);
  expect(response.status).toBe(200);
  return envelope(apiKeyCreateOutputSchema).parse(await response.json()).data;
};

const createShopKey = async (scopes: string[], host = acmeHost) => {
  const response = await ownerRequest(
    API_ROUTES.apiKeysShopManagementCreate.method,
    API_ROUTES.apiKeysShopManagementCreate.path,
    { name: `Shop ${scopes.join(' ')}`, scopes, expiresAt },
    host,
  );
  expect(response.status).toBe(200);
  return envelope(apiKeysShopManagementCreateOutputSchema).parse(await response.json()).data;
};

const keyed = (secret: string, method: string, path: string, body?: unknown, host = acmeHost) => app.request(`${baseUrl}${path}`, {
  method,
  headers: {
    host,
    'x-api-key': secret,
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const productPath = (path: string, productId: string): string => path.replace(':productId', productId);

const readRoutes = (productId: string) => [
  ['GET', SHOP_CATALOG_ROUTES.listProducts.path],
  ['GET', productPath(SHOP_CATALOG_ROUTES.listProductPrices.path, productId)],
  ['GET', productPath(SHOP_CATALOG_ROUTES.getProductStock.path, productId)],
] as const;

const writeRoutes = (productId: string) => [
  [SHOP_CATALOG_ROUTES.createProduct.path, { title: 'Refused', type: 'physical', priceCents: 100 }],
  [SHOP_CATALOG_ROUTES.updateProduct.path, { id: productId, title: 'Refused' }],
  [SHOP_CATALOG_ROUTES.publishProduct.path, { id: productId }],
  [SHOP_CATALOG_ROUTES.unpublishProduct.path, { id: productId }],
  [SHOP_CATALOG_ROUTES.deleteProductDraft.path, { productId }],
  [SHOP_CATALOG_ROUTES.setProductAccess.path, { id: productId, accessItems: [] }],
  [SHOP_CATALOG_ROUTES.createProductPrice.path, { productId, kind: 'one_time', amountCents: 100 }],
  [SHOP_CATALOG_ROUTES.deactivateProductPrice.path, { id: 'price' }],
  [SHOP_CATALOG_ROUTES.enableProductStock.path, { productId, onHand: 1, lowStockThreshold: null }],
  [SHOP_CATALOG_ROUTES.adjustProductStock.path, { productId, delta: 1, reason: 'delivery' }],
  [SHOP_CATALOG_ROUTES.setProductStockThreshold.path, { productId, lowStockThreshold: 1 }],
] as const;

beforeAll(async () => {
  database = await createTestDatabase(
    'together_shop_catalog_routes_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/postgres',
  );
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost',
    BETTER_AUTH_SECRET: 'shop-catalog-routes-test-secret-at-least-32-characters',
  }), { db: database.db, clock: { nowIso: () => now } });
  app = buildApp(deps);

  const signup = await app.request(`${baseUrl}${BETTER_AUTH_SIGN_UP_PATH}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ name: 'Shop Catalog Owner', email, password }),
  });
  expect(signup.status).toBe(200);
  ownerId = z.object({ user: z.object({ id: z.string() }) }).parse(await signup.json()).user.id;
  await database.db.execute(`update "user" set email_verified = true where id = '${ownerId}'`);
  for (const tenantId of ['acme', 'studio']) {
    await database.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Workspace', createdAt: now });
    await database.db.insert(tenantAdmins).values({ id: `grant-${tenantId}`, tenantId, userId: ownerId, role: 'owner' });
  }
  const signin = await app.request(`${baseUrl}${BETTER_AUTH_PASSWORD_SIGN_IN_PATH}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ email, password }),
  });
  expect(signin.status).toBe(200);
  ownerToken = z.object({ token: z.string() }).parse(await signin.json()).token;
}, 120_000);

afterAll(async () => { await database?.close(); });

describe('shop catalog routes with a shop management key', () => {
  it('creates, prices, stocks and publishes a physical product that the public offer then lists', async () => {
    const { secret } = await createShopKey(['shop:catalog:read', 'shop:catalog:write']);

    const created = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.createProduct.path, {
      title: 'Printed handbook', type: 'physical', priceCents: 4900, currency: 'PLN', slug: 'printed-handbook',
    });
    expect(created.status).toBe(200);
    const { product } = envelope(shopCatalogContracts.createProduct.output).parse(await created.json()).data;
    expect(product).toMatchObject({ type: 'physical', published: false, tenantId: 'acme' });

    const updated = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.updateProduct.path, { id: product.id, description: 'Second edition' });
    expect(updated.status).toBe(200);
    const versions = (await database.db.select().from(entityVersions))
      .filter((version) => version.tenantId === 'acme' && version.entityId === product.id);
    expect(versions.length).toBeGreaterThan(0);
    expect(versions.every((version) => version.createdBy === ownerId)).toBe(true);

    const priced = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.createProductPrice.path, {
      productId: product.id, kind: 'one_time', amountCents: 4900, currency: 'PLN',
    });
    expect(priced.status).toBe(200);
    const { price } = envelope(shopCatalogContracts.createProductPrice.output).parse(await priced.json()).data;
    expect(price).toMatchObject({ productId: product.id, kind: 'one_time', active: true });

    const stocked = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.enableProductStock.path, {
      productId: product.id, onHand: 20, lowStockThreshold: 5,
    });
    expect(stocked.status).toBe(200);
    const adjusted = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.adjustProductStock.path, {
      productId: product.id, delta: -2, reason: 'damaged',
    });
    expect(adjusted.status).toBe(200);
    expect(envelope(shopCatalogContracts.adjustProductStock.output).parse(await adjusted.json()).data.stock).toMatchObject({ onHand: 18 });
    const threshold = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.setProductStockThreshold.path, {
      productId: product.id, lowStockThreshold: 3,
    });
    expect(threshold.status).toBe(200);
    const events = (await database.db.select().from(stockEvents))
      .filter((event) => event.tenantId === 'acme' && event.productId === product.id);
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(events.every((event) => event.actorUserId === ownerId)).toBe(true);

    const published = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.publishProduct.path, { id: product.id });
    expect(published.status).toBe(200);
    expect(envelope(shopCatalogContracts.publishProduct.output).parse(await published.json()).data.product.published).toBe(true);

    const listed = await keyed(secret, 'GET', SHOP_CATALOG_ROUTES.listProducts.path);
    expect(listed.status).toBe(200);
    const catalog = envelope(shopCatalogContracts.listProducts.output).parse(await listed.json()).data;
    expect(catalog.products.map((entry) => entry.id)).toContain(product.id);
    expect(catalog.stock.find((entry) => entry.productId === product.id)).toMatchObject({ onHand: 18, lowStockThreshold: 3 });

    const prices = await keyed(secret, 'GET', productPath(SHOP_CATALOG_ROUTES.listProductPrices.path, product.id));
    expect(envelope(shopCatalogContracts.listProductPrices.output).parse(await prices.json()).data.prices.map((entry) => entry.id)).toEqual([price.id]);
    const stock = await keyed(secret, 'GET', productPath(SHOP_CATALOG_ROUTES.getProductStock.path, product.id));
    expect(envelope(shopCatalogContracts.getProductStock.output).parse(await stock.json()).data.stock).toMatchObject({ onHand: 18 });

    const offer = await app.request(`${baseUrl}${API_PATHS.publicOffer}`, { headers: { host: acmeHost } });
    expect(offer.status).toBe(200);
    const offered = envelope(publicOfferOutputSchema).parse(await offer.json()).data.products.find((entry) => entry.id === product.id);
    expect(offered).toMatchObject({ title: 'Printed handbook', type: 'physical', prices: [expect.objectContaining({ id: price.id })] });
  });

  it('checks what a new product grants with the shared access check, answers the key one refusal for every reason, and never lets the key change what an existing product grants', async () => {
    const chapter = (moduleId: string, lessonId: string) => [{ id: `${moduleId}-chapter`, name: 'Chapter', contents: [{ id: `${moduleId}-${lessonId}`, lessonId, name: 'Lesson' }] }];
    await database.db.insert(courses).values([
      { id: 'grant-course-a', tenantId: 'acme', name: 'Course A', description: '', createdAt: now },
      { id: 'grant-course-b', tenantId: 'acme', name: 'Course B', description: '', createdAt: now },
      { id: 'grant-course-studio', tenantId: 'studio', name: 'Studio course', description: '', createdAt: now },
    ]);
    await database.db.insert(courseModules).values([
      { id: 'grant-module-a', tenantId: 'acme', courseIds: ['grant-course-a'], title: 'Module A', chapters: chapter('grant-module-a', 'grant-lesson-a'), createdAt: now },
      { id: 'grant-module-b', tenantId: 'acme', courseIds: ['grant-course-b'], title: 'Module B', chapters: chapter('grant-module-b', 'grant-lesson-b'), createdAt: now },
    ]);
    await database.db.insert(courseLessons).values([
      { id: 'grant-lesson-a', tenantId: 'acme', name: 'Lesson A', createdAt: now },
      { id: 'grant-lesson-b', tenantId: 'acme', name: 'Lesson B', createdAt: now },
      { id: 'grant-lesson-studio', tenantId: 'studio', name: 'Studio lesson', createdAt: now },
    ]);
    const { secret } = await createShopKey(['shop:catalog:read', 'shop:catalog:write']);
    const create = (slug: string, accessItems: unknown[]) =>
      keyed(secret, 'POST', SHOP_CATALOG_ROUTES.createProduct.path, { title: slug, slug, type: 'course', priceCents: 1000, accessItems });

    const refusals: Array<[string, unknown[]]> = [
      ['lesson-elsewhere', [{ level: 'lessons', courseId: 'grant-course-a', lessonIds: ['grant-lesson-b'] }]],
      ['lesson-missing', [{ level: 'lessons', courseId: 'grant-course-a', lessonIds: ['grant-lesson-missing'] }]],
      ['module-elsewhere', [{ level: 'modules', courseId: 'grant-course-a', moduleIds: ['grant-module-b'] }]],
      ['module-missing', [{ level: 'modules', courseId: 'grant-course-a', moduleIds: ['grant-module-missing'] }]],
      ['studio-course', [{ level: 'course', courseId: 'grant-course-studio' }]],
      ['studio-lesson', [{ level: 'lessons', courseId: 'grant-course-a', lessonIds: ['grant-lesson-studio'] }]],
    ];
    const keyRefusal = 'Product access items may only reference active courses of this workspace, and modules and lessons that belong to the item courseId';
    for (const [slug, accessItems] of refusals) {
      const refused = await create(slug, accessItems);
      expect(refused.status, slug).toBe(400);
      expect(await errorOf(refused), slug).toEqual({ code: 'validation', message: keyRefusal });
    }
    const accepted = await create('lesson-in-course', [{ level: 'lessons', courseId: 'grant-course-a', lessonIds: ['grant-lesson-a'] }]);
    expect(accepted.status).toBe(200);
    const { product } = envelope(shopCatalogContracts.createProduct.output).parse(await accepted.json()).data;

    const changed = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.setProductAccess.path, { id: product.id, accessItems: [] });
    expect(changed.status).toBe(403);
    expect((await errorOf(changed)).code).toBe('forbidden');
    const listed = envelope(shopCatalogContracts.listProducts.output).parse(await (await keyed(secret, 'GET', SHOP_CATALOG_ROUTES.listProducts.path)).json()).data;
    expect(listed.products.find((entry) => entry.id === product.id)?.accessItems).toEqual([{ level: 'lessons', courseId: 'grant-course-a', lessonIds: ['grant-lesson-a'] }]);
  });

  it('passes the configured consent definition reader to product access updates without bypassing key authorization', async () => {
    if (deps.marketing === undefined) throw new Error('Expected marketing dependencies');
    const { secret } = await createShopKey(['shop:catalog:write']);
    const update = vi.spyOn(coreServer, 'updateProductAccessItems');
    try {
      const response = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.setProductAccess.path, { id: 'example-product', accessItems: [] });
      expect(response.status).toBe(403);
      expect((await errorOf(response)).code).toBe('forbidden');
      expect(update).toHaveBeenCalledOnce();
      expect(update.mock.calls[0]?.[2].checkoutConsentDefinitions).toBe(deps.marketing.definitions);
    } finally {
      update.mockRestore();
    }
  });

  it('unpublishes, deactivates a price and deletes only a never-published draft', async () => {
    const { secret } = await createShopKey(['shop:catalog:write']);
    const created = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.createProduct.path, { title: 'Short run', type: 'physical', priceCents: 1000 });
    const { product } = envelope(shopCatalogContracts.createProduct.output).parse(await created.json()).data;
    const priced = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.createProductPrice.path, { productId: product.id, kind: 'one_time', amountCents: 1000 });
    const { price } = envelope(shopCatalogContracts.createProductPrice.output).parse(await priced.json()).data;
    expect((await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.publishProduct.path, { id: product.id })).status).toBe(200);

    const published = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.deleteProductDraft.path, { productId: product.id });
    expect(published.status).toBe(400);
    expect(await errorOf(published)).toEqual({ code: 'validation', message: 'This product has been published and cannot be deleted' });
    expect((await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.unpublishProduct.path, { id: product.id })).status).toBe(200);
    const deactivated = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.deactivateProductPrice.path, { id: price.id });
    expect(deactivated.status).toBe(200);
    expect(envelope(shopCatalogContracts.deactivateProductPrice.output).parse(await deactivated.json()).data.price.active).toBe(false);
    expect((await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.deleteProductDraft.path, { productId: product.id })).status).toBe(400);

    const draft = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.createProduct.path, { title: 'Never sold', type: 'physical', priceCents: 1000 });
    const draftId = envelope(shopCatalogContracts.createProduct.output).parse(await draft.json()).data.product.id;
    const deleted = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.deleteProductDraft.path, { productId: draftId });
    expect(deleted.status).toBe(200);
    expect(envelope(shopCatalogContracts.deleteProductDraft.output).parse(await deleted.json()).data).toEqual({ deleted: true });
  });

  it('refuses every write with a read-only key and still serves its reads', async () => {
    const { secret } = await createShopKey(['shop:catalog:read']);
    for (const [path, body] of writeRoutes('any-product')) {
      const response = await keyed(secret, 'POST', path, body);
      expect(response.status, path).toBe(403);
      expect(await errorOf(response), path).toEqual({ code: 'forbidden', message: 'shop:catalog:write is not permitted' });
    }
    expect(writeRoutes('any-product')).toHaveLength(11);
    expect((await keyed(secret, 'GET', SHOP_CATALOG_ROUTES.listProducts.path)).status).toBe(200);
  });

  it('refuses reads and writes with a key that carries only another shop scope', async () => {
    const { secret } = await createShopKey(['shop:orders:read']);
    for (const [method, path] of readRoutes('any-product')) {
      const response = await keyed(secret, method, path);
      expect(response.status, path).toBe(403);
      expect(await errorOf(response), path).toEqual({ code: 'forbidden', message: 'shop:catalog:read is not permitted' });
    }
    expect((await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.createProduct.path, { title: 'Refused', priceCents: 1 })).status).toBe(403);
  });

  it('refuses a legacy import key and a legacy unscoped key as invalid', async () => {
    const { secret: importSecret } = await createKey({ name: 'Importer', scopes: ['import:content'], expiresAt });
    const unscopedSecret = 'legacy-unscoped-shop-catalog-secret';
    const deps = createDeps(envSchema.parse({
      NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
      APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost',
      BETTER_AUTH_SECRET: 'shop-catalog-routes-test-secret-at-least-32-characters',
    }), { db: database.db });
    await database.db.insert(tenantApiKeys).values({
      id: 'legacy-unscoped', tenantId: 'acme', name: 'Legacy', keyHash: deps.apiKeyCrypto.hash(unscopedSecret),
      scopes: null, createdAt: now, expiresAt: null, revokedAt: null,
    });
    for (const secret of [importSecret, unscopedSecret]) {
      for (const [method, path, body] of [
        ['GET', SHOP_CATALOG_ROUTES.listProducts.path, undefined],
        ['POST', SHOP_CATALOG_ROUTES.createProduct.path, { title: 'Refused', priceCents: 1 }],
      ] as const) {
        const response = await keyed(secret, method, path, body);
        expect(response.status, path).toBe(401);
        expect(await errorOf(response)).toEqual({ code: 'unauthorized', message: 'Invalid API key' });
      }
    }
  });

  it('refuses a key on another workspace host and treats foreign product and price ids as not found', async () => {
    const { secret } = await createShopKey(['shop:catalog:read', 'shop:catalog:write']);
    const wrongHost = await keyed(secret, 'GET', SHOP_CATALOG_ROUTES.listProducts.path, undefined, studioHost);
    expect(wrongHost.status).toBe(401);
    expect(await errorOf(wrongHost)).toEqual({ code: 'unauthorized', message: 'Invalid API key' });

    const { secret: studioSecret } = await createShopKey(['shop:catalog:read', 'shop:catalog:write'], studioHost);
    const created = await keyed(studioSecret, 'POST', SHOP_CATALOG_ROUTES.createProduct.path, { title: 'Studio print', type: 'physical', priceCents: 500 }, studioHost);
    const { product: foreign } = envelope(shopCatalogContracts.createProduct.output).parse(await created.json()).data;
    const priced = await keyed(studioSecret, 'POST', SHOP_CATALOG_ROUTES.createProductPrice.path, { productId: foreign.id, kind: 'one_time', amountCents: 500 }, studioHost);
    const { price: foreignPrice } = envelope(shopCatalogContracts.createProductPrice.output).parse(await priced.json()).data;

    for (const [path, body] of [
      ...writeRoutes(foreign.id).filter(([path]) => path !== SHOP_CATALOG_ROUTES.createProduct.path && path !== SHOP_CATALOG_ROUTES.deactivateProductPrice.path
        && path !== SHOP_CATALOG_ROUTES.setProductAccess.path),
      [SHOP_CATALOG_ROUTES.deactivateProductPrice.path, { id: foreignPrice.id }],
    ] as const) {
      const response = await keyed(secret, 'POST', path, body);
      expect(response.status, path).toBe(404);
      expect((await errorOf(response)).code, path).toBe('not_found');
    }
    for (const [method, path] of readRoutes(foreign.id).slice(1)) {
      const response = await keyed(secret, method, path);
      expect(response.status, path).toBe(404);
    }
    const listed = await keyed(secret, 'GET', SHOP_CATALOG_ROUTES.listProducts.path);
    expect(envelope(shopCatalogContracts.listProducts.output).parse(await listed.json()).data.products.map((entry) => entry.id)).not.toContain(foreign.id);

    const studioProducts = await keyed(studioSecret, 'GET', SHOP_CATALOG_ROUTES.listProducts.path, undefined, studioHost);
    const untouched = envelope(shopCatalogContracts.listProducts.output).parse(await studioProducts.json()).data.products.find((entry) => entry.id === foreign.id);
    expect(untouched).toMatchObject({ title: 'Studio print', published: false });
  });

  it('rejects unknown body fields at the top level and in nested objects and persists nothing', async () => {
    const { secret } = await createShopKey(['shop:catalog:read', 'shop:catalog:write']);
    const created = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.createProduct.path, { title: 'Strict body', type: 'physical', priceCents: 700 });
    const { product } = envelope(shopCatalogContracts.createProduct.output).parse(await created.json()).data;
    const compliance = {
      manufacturerName: 'Acme Print', manufacturerAddress: 'Main Street 1', manufacturerEmail: 'print@example.test', modelIdentifier: 'HB-1',
    };

    for (const [path, body] of [
      [SHOP_CATALOG_ROUTES.createProduct.path, { title: 'Typo product', type: 'physical', priceCents: 700, pricecents: 700 }],
      [SHOP_CATALOG_ROUTES.updateProduct.path, { id: product.id, title: 'Renamed', descripton: 'typo' }],
      [SHOP_CATALOG_ROUTES.updateProduct.path, { id: product.id, compliance: { ...compliance, manufacturerPhone: '000' } }],
      [SHOP_CATALOG_ROUTES.publishProduct.path, { id: product.id, force: true }],
      [SHOP_CATALOG_ROUTES.createProductPrice.path, { productId: product.id, kind: 'one_time', amountCents: 700, curency: 'PLN' }],
      [SHOP_CATALOG_ROUTES.deleteProductDraft.path, { productId: product.id, cascade: true }],
      [SHOP_CATALOG_ROUTES.setProductAccess.path, { id: product.id, accessItems: [], checkoutConsentDefinitionIds: [] }],
      [SHOP_CATALOG_ROUTES.setProductAccess.path, { id: product.id, accessItems: [{ level: 'course', courseId: 'any', moduleIds: ['any'] }] }],
      [SHOP_CATALOG_ROUTES.setProductAccess.path, { id: product.id, accessItems: [{ level: 'course', courseId: 'any' }, { level: 'course', courseId: 'any' }] }],
      [SHOP_CATALOG_ROUTES.setProductAccess.path, { id: product.id, accessItems: [{ level: 'modules', courseId: 'any', moduleIds: ['m', 'm'] }] }],
    ] as const) {
      const response = await keyed(secret, 'POST', path, body);
      expect(response.status, path).toBe(400);
      expect((await errorOf(response)).code, path).toBe('validation');
    }

    const listed = envelope(shopCatalogContracts.listProducts.output)
      .parse(await (await keyed(secret, 'GET', SHOP_CATALOG_ROUTES.listProducts.path)).json()).data.products;
    expect(listed.map((entry) => entry.title)).not.toContain('Typo product');
    expect(listed.find((entry) => entry.id === product.id)).toMatchObject({ title: 'Strict body', description: '', published: false, compliance: null });
    const prices = await keyed(secret, 'GET', productPath(SHOP_CATALOG_ROUTES.listProductPrices.path, product.id));
    expect(envelope(shopCatalogContracts.listProductPrices.output).parse(await prices.json()).data.prices).toEqual([]);
  });

  it('stores and returns the responsible person of a manufacturer outside the EU and refuses it missing', async () => {
    const { secret } = await createShopKey(['shop:catalog:read', 'shop:catalog:write']);
    const compliance = {
      manufacturerName: 'Example Lamp Works', manufacturerAddress: '1 Example Road, Example City', manufacturerEmail: 'lamps@example.test',
      manufacturerOutsideEu: true, modelIdentifier: 'LAMP-2',
    };
    const responsiblePerson = { responsiblePersonName: 'Example EU Representative', responsiblePersonAddress: 'Main Street 2, Warsaw', responsiblePersonEmail: 'eu-rep@example.test' };
    const refused = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.createProduct.path, { title: 'Imported lamp', type: 'physical', priceCents: 900, compliance });
    expect(refused.status).toBe(400);
    expect((await errorOf(refused)).code).toBe('validation');
    const created = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.createProduct.path, {
      title: 'Imported lamp', type: 'physical', priceCents: 900, compliance: { ...compliance, ...responsiblePerson },
    });
    expect(created.status).toBe(200);
    const { product } = envelope(shopCatalogContracts.createProduct.output).parse(await created.json()).data;
    expect(product.compliance).toEqual({ ...compliance, ...responsiblePerson, safetyWarnings: '' });
    const listed = envelope(shopCatalogContracts.listProducts.output)
      .parse(await (await keyed(secret, 'GET', SHOP_CATALOG_ROUTES.listProducts.path)).json()).data.products;
    expect(listed.find((entry) => entry.id === product.id)?.compliance).toEqual({ ...compliance, ...responsiblePerson, safetyWarnings: '' });
  });

  it('stores and changes the product sales channel, keeps it when an update omits it and refuses an unknown channel', async () => {
    const { secret } = await createShopKey(['shop:catalog:read', 'shop:catalog:write']);
    const created = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.createProduct.path, {
      title: 'Bundle insert', type: 'physical', priceCents: 900, salesChannel: 'sales_links_only',
    });
    expect(created.status).toBe(200);
    const { product } = envelope(shopCatalogContracts.createProduct.output).parse(await created.json()).data;
    expect(product.salesChannel).toBe('sales_links_only');

    const channelOf = async (): Promise<string | undefined> => envelope(shopCatalogContracts.listProducts.output)
      .parse(await (await keyed(secret, 'GET', SHOP_CATALOG_ROUTES.listProducts.path)).json())
      .data.products.find((entry) => entry.id === product.id)?.salesChannel;
    expect(await channelOf()).toBe('sales_links_only');

    const renamed = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.updateProduct.path, { id: product.id, title: 'Bundle insert v2' });
    expect(renamed.status).toBe(200);
    expect(envelope(shopCatalogContracts.updateProduct.output).parse(await renamed.json()).data.product)
      .toMatchObject({ title: 'Bundle insert v2', salesChannel: 'sales_links_only' });
    expect(await channelOf()).toBe('sales_links_only');

    const widened = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.updateProduct.path, { id: product.id, salesChannel: 'any' });
    expect(widened.status).toBe(200);
    expect(await channelOf()).toBe('any');

    const narrowed = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.updateProduct.path, { id: product.id, salesChannel: 'sales_links_only' });
    expect(narrowed.status).toBe(200);
    expect(await channelOf()).toBe('sales_links_only');

    for (const [path, body] of [
      [SHOP_CATALOG_ROUTES.createProduct.path, { title: 'Bad channel', type: 'physical', priceCents: 900, salesChannel: 'everywhere' }],
      [SHOP_CATALOG_ROUTES.updateProduct.path, { id: product.id, salesChannel: 'everywhere' }],
    ] as const) {
      const response = await keyed(secret, 'POST', path, body);
      expect(response.status, path).toBe(400);
      expect((await errorOf(response)).code, path).toBe('validation');
    }
    expect(await channelOf()).toBe('sales_links_only');
  });

  it('stores the personalisation through the keyed and session routes, keeps it when an update omits it and clears it with null', async () => {
    const { secret } = await createShopKey(['shop:catalog:read', 'shop:catalog:write']);
    const setting = { label: 'Add an engraving', inputLabel: 'Engraving text', condition: 'I understand a personalised item is made to my order.' };
    const stored = { ...setting, description: '', maxLength: 200 };
    const created = await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.createProduct.path, { title: 'Engraved book', type: 'physical', priceCents: 900, personalization: setting });
    expect(created.status).toBe(200);
    const { product } = envelope(shopCatalogContracts.createProduct.output).parse(await created.json()).data;
    expect(product.personalization).toEqual(stored);

    const keyedSetting = async () => envelope(shopCatalogContracts.listProducts.output)
      .parse(await (await keyed(secret, 'GET', SHOP_CATALOG_ROUTES.listProducts.path)).json())
      .data.products.find((entry) => entry.id === product.id)?.personalization;
    const sessionSetting = async () => envelope(productsListOutputSchema)
      .parse(await (await ownerRequest(API_ROUTES.products.method, API_ROUTES.products.path)).json())
      .data.products.find((entry) => entry.id === product.id)?.personalization;
    expect(await keyedSetting()).toEqual(stored);
    expect(await sessionSetting()).toEqual(stored);

    expect((await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.updateProduct.path, { id: product.id, title: 'Engraved book v2' })).status).toBe(200);
    expect(await keyedSetting()).toEqual(stored);
    const sessionRename = await ownerRequest(API_ROUTES.productsUpdate.method, API_ROUTES.productsUpdate.path, { id: product.id, title: 'Engraved book v3' });
    expect(sessionRename.status).toBe(200);
    expect(await sessionSetting()).toEqual(stored);

    for (const [path, body] of [
      [SHOP_CATALOG_ROUTES.updateProduct.path, { id: product.id, personalization: { ...setting, maxLength: 501 } }],
      [SHOP_CATALOG_ROUTES.updateProduct.path, { id: product.id, personalization: { ...setting, surchargeCents: 500 } }],
      [SHOP_CATALOG_ROUTES.createProduct.path, { title: 'Engraved club', type: 'membership', priceCents: 900, personalization: setting }],
    ] as const) {
      const response = await keyed(secret, 'POST', path, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect((await errorOf(response)).code).toBe('validation');
    }
    expect(await keyedSetting()).toEqual(stored);

    expect((await keyed(secret, 'POST', SHOP_CATALOG_ROUTES.updateProduct.path, { id: product.id, personalization: null })).status).toBe(200);
    expect(await keyedSetting()).toBeNull();
    const sessionSet = await ownerRequest(API_ROUTES.productsUpdate.method, API_ROUTES.productsUpdate.path, { id: product.id, personalization: { ...setting, condition: null } });
    expect(sessionSet.status).toBe(200);
    expect(await sessionSetting()).toEqual({ ...stored, condition: null });
  });

  it('keeps the session product route tolerant of unknown fields', async () => {
    const response = await ownerRequest(API_ROUTES.productsCreate.method, API_ROUTES.productsCreate.path, {
      title: 'Session product', type: 'physical', priceCents: 300, pricecents: 300,
    });
    expect(response.status).toBe(200);
  });

  it('tells the owner when to retry an access save that found the product busy', async () => {
    const created = await ownerRequest(API_ROUTES.productsCreate.method, API_ROUTES.productsCreate.path, {
      title: 'Busy course', type: 'course', priceCents: 300,
    });
    const { product } = envelope(shopCatalogContracts.createProduct.output).parse(await created.json()).data;
    await database.db.insert(courses).values({ id: 'busy-course', tenantId: 'acme', name: 'Busy course', description: '', createdAt: now });
    const productBusy = buildApp({ ...deps, products: { ...deps.products, updateAccessItems: async () => 'busy' } });

    const refused = await productBusy.request(`${baseUrl}${API_PATHS.productsAccessItems}`, {
      method: 'POST',
      headers: { host: acmeHost, authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: product.id, accessItems: [{ level: 'course', courseId: 'busy-course' }] }),
    });

    expect(refused.status).toBe(503);
    expect(await errorOf(refused)).toEqual({ code: 'unavailable', message: 'The product is busy; nothing was changed, retry the request' });
    expect(refused.headers.get('retry-after')).toBe('1');
  });

  it('blocks the very next call once the owner revokes the key', async () => {
    const { apiKey, secret } = await createShopKey(['shop:catalog:read']);
    expect((await keyed(secret, 'GET', SHOP_CATALOG_ROUTES.listProducts.path)).status).toBe(200);
    const revoked = await ownerRequest(
      API_ROUTES.apiKeysShopManagementRevoke.method,
      API_PATHS.apiKeysShopManagementRevoke.replace(':id', apiKey.id),
    );
    expect(revoked.status).toBe(200);
    const refused = await keyed(secret, 'GET', SHOP_CATALOG_ROUTES.listProducts.path);
    expect(refused.status).toBe(401);
    expect(await errorOf(refused)).toEqual({ code: 'unauthorized', message: 'Invalid API key' });
  });
});

describe('shop management key history of keyed requests', () => {
  const requestRows = async (apiKeyId: string) => (await database.db.select().from(shopManagementKeyEvents))
    .filter((event) => event.apiKeyId === apiKeyId && event.kind === 'request')
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((event) => ({
      actorUserId: event.actorUserId, method: event.method, route: event.route,
      resourceId: event.resourceId,
    }));
  let writer: Awaited<ReturnType<typeof createShopKey>>;
  let reader: Awaited<ReturnType<typeof createShopKey>>;
  let productId: string;

  beforeAll(async () => {
    writer = await createShopKey(['shop:catalog:read', 'shop:catalog:write']);
    reader = await createShopKey(['shop:catalog:read']);
    const created = await keyed(writer.secret, 'POST', SHOP_CATALOG_ROUTES.createProduct.path, {
      title: 'History handbook', type: 'physical', priceCents: 4900, currency: 'PLN',
    });
    expect(created.status).toBe(200);
    productId = envelope(shopCatalogContracts.createProduct.output).parse(await created.json()).data.product.id;
  });

  it('writes exactly one row per keyed mutation handed to the handler, whatever the handler answers, and none for a refused key', async () => {
    const updated = await keyed(writer.secret, 'POST', SHOP_CATALOG_ROUTES.updateProduct.path, { id: productId, description: 'Second edition' });
    expect(updated.status).toBe(200);
    const invalid = await keyed(writer.secret, 'POST', SHOP_CATALOG_ROUTES.updateProduct.path, { id: productId, misspelt: true });
    expect(invalid.status).toBe(400);
    const refused = await keyed(reader.secret, 'POST', SHOP_CATALOG_ROUTES.updateProduct.path, { id: productId, title: 'Refused' });
    expect(refused.status).toBe(403);

    const row = (resourceId: string | null, route: string = SHOP_CATALOG_ROUTES.updateProduct.path) =>
      ({ actorUserId: ownerId, method: 'POST', route, resourceId });
    expect(await requestRows(writer.apiKey.id)).toEqual(expect.arrayContaining([
      row(null, SHOP_CATALOG_ROUTES.createProduct.path),
      row(productId),
      row(productId),
    ]));
    expect(await requestRows(writer.apiKey.id)).toHaveLength(3);
    expect(await requestRows(reader.apiKey.id)).toEqual([]);
  });

  it('refuses a keyed mutation with a retryable 503 and changes nothing when its history row cannot be written', async () => {
    const historyDown = buildApp({
      ...deps,
      shopManagementKeyEvents: { ...deps.shopManagementKeyEvents, record: async () => { throw new Error('history unavailable'); } },
    });
    const listedTitles = async () => envelope(shopCatalogContracts.listProducts.output)
      .parse(await (await keyed(writer.secret, 'GET', SHOP_CATALOG_ROUTES.listProducts.path)).json()).data.products
      .map((product) => product.title);
    const titlesBefore = await listedTitles();
    const rowsBefore = await requestRows(writer.apiKey.id);

    const refused = await historyDown.request(`${baseUrl}${SHOP_CATALOG_ROUTES.createProduct.path}`, {
      method: 'POST',
      headers: { host: acmeHost, 'x-api-key': writer.secret, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Never created', type: 'physical', priceCents: 100, currency: 'PLN' }),
    });

    expect(refused.status).toBe(503);
    expect(refused.headers.get('retry-after')).toMatch(/^[1-9]\d*$/);
    expect(await errorOf(refused)).toMatchObject({ code: 'unavailable' });
    expect(await listedTitles()).toEqual(titlesBefore);
    expect(await requestRows(writer.apiKey.id)).toEqual(rowsBefore);
  });

  it('writes no row for a keyed read', async () => {
    const before = await requestRows(reader.apiKey.id);
    expect((await keyed(reader.secret, 'GET', SHOP_CATALOG_ROUTES.listProducts.path)).status).toBe(200);
    expect((await keyed(reader.secret, 'GET', productPath(SHOP_CATALOG_ROUTES.listProductPrices.path, productId))).status).toBe(200);
    expect(await requestRows(reader.apiKey.id)).toEqual(before);
  });

  it('writes no row when the presented secret matches no key', async () => {
    const before = (await database.db.select().from(shopManagementKeyEvents)).length;
    expect((await keyed('never-issued-secret', 'POST', SHOP_CATALOG_ROUTES.updateProduct.path, { id: productId })).status).toBe(401);
    expect(await database.db.select().from(shopManagementKeyEvents)).toHaveLength(before);
  });

  it('lists the history to the owner page by page, per key, and only for the selected workspace', async () => {
    const listed = await ownerRequest('GET', `${API_PATHS.apiKeysShopManagementEvents}?keyId=${writer.apiKey.id}&limit=2`);
    expect(listed.status).toBe(200);
    const page = envelope(apiKeysShopManagementEventsOutputSchema).parse(await listed.json()).data;
    expect(page.events).toHaveLength(2);
    expect(page.nextCursor).toBe(page.events[1]?.id);
    const rest = await ownerRequest('GET', `${API_PATHS.apiKeysShopManagementEvents}?keyId=${writer.apiKey.id}&cursor=${page.nextCursor ?? ''}`);
    const remaining = envelope(apiKeysShopManagementEventsOutputSchema).parse(await rest.json()).data;
    expect(remaining.nextCursor).toBeNull();
    const all = [...page.events, ...remaining.events];
    expect(all.every((event) => event.apiKeyId === writer.apiKey.id && event.tenantId === 'acme')).toBe(true);
    expect(all.map((event) => event.kind).sort()).toEqual(['created', 'request', 'request', 'request']);

    const otherWorkspace = await ownerRequest('GET', API_PATHS.apiKeysShopManagementEvents, undefined, studioHost);
    expect(otherWorkspace.status).toBe(200);
    expect(envelope(apiKeysShopManagementEventsOutputSchema).parse(await otherWorkspace.json()).data.events
      .some((event) => event.apiKeyId === writer.apiKey.id || event.tenantId === 'acme')).toBe(false);
  });

  it('refuses the history to a shop management key', async () => {
    expect((await keyed(writer.secret, 'GET', API_PATHS.apiKeysShopManagementEvents)).status).toBe(401);
  });

  it('keeps the request rows after the keys are purged', async () => {
    const before = await requestRows(writer.apiKey.id);
    const purged = await ownerRequest(API_ROUTES.apiKeysShopManagementPurge.method, API_ROUTES.apiKeysShopManagementPurge.path);
    expect(envelope(apiKeysShopManagementPurgeOutputSchema).parse(await purged.json()).data.purged).toBeGreaterThan(0);
    expect(await requestRows(writer.apiKey.id)).toEqual(before);
    const listed = await ownerRequest('GET', `${API_PATHS.apiKeysShopManagementEvents}?keyId=${writer.apiKey.id}`);
    expect(envelope(apiKeysShopManagementEventsOutputSchema).parse(await listed.json()).data.events.map((event) => event.kind))
      .toContain('purged');
  });
});
