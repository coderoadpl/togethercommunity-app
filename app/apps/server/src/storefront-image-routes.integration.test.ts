import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { products, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { createObjectStorageFake } from '#core/server/testing/object-storage-fake.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const fixedTime = '2026-12-23T10:00:00.000Z';
const host = 'example.net';
const file = '5b0f6a3e-2c41-4d8a-9f17-3e6d2b7c8a90.png';
const png = (mark: number) => Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, mark);
const coverBytes = png(1);
const sideBytes = png(2);
const longIdentifiers = [
  { slug: 'long', id: 'a'.repeat(201) },
  { slug: 'longer', id: 'a b/'.repeat(500) },
];
const storedProducts = [{ slug: 'short', id: 'poster' }, ...longIdentifiers];

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
let app: ReturnType<typeof buildApp>;

const get = async (path: string) => app.request(`https://${host}${path}`, { headers: { host } });

const answerOf = async (path: string) => {
  const response = await get(path);
  return {
    status: response.status,
    contentType: response.headers.get('content-type'),
    cacheControl: response.headers.get('cache-control'),
    body: (await response.text()).replaceAll(/nonce="[^"]*"/gu, ''),
  };
};

const imageOf = async (path: string) => {
  const response = await get(path);
  return { status: response.status, headers: Object.fromEntries(response.headers), bytes: new Uint8Array(await response.arrayBuffer()) };
};

const imageAddresses = (html: string): string[] => [...html.matchAll(/<img src="([^"]+)"/gu)].map(([, address = '']) => address);

const printedAddresses = async (slug: string) => {
  const catalogue = await (await get('/shop')).text();
  const cards = [...catalogue.matchAll(/<li class="product">.*?<\/li>/gu)].map(([card]) => card);
  return {
    catalogue: imageAddresses(cards.find((card) => card.includes(`href="/p/${slug}"`)) ?? ''),
    productPage: imageAddresses(await (await get(`/p/${slug}`)).text()),
  };
};

beforeAll(async () => {
  database = await createTestDatabase('together_storefront_images_it', z.string().url().parse(process.env['DATABASE_URL']));
  const files = createObjectStorageFake();
  files.objects.set(`image-assets/acme/product-cover/${file}`, { bytes: coverBytes, contentType: 'image/png' });
  files.objects.set(`image-assets/acme/product-image/${file}`, { bytes: sideBytes, contentType: 'image/png' });
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: 'http://localhost:48730',
    APP_BASE_DOMAIN: 'localhost', BUILTIN_STOREFRONT: 'enabled',
  }), { db: database.db, clock: { nowIso: () => fixedTime }, storage: files.storage });
  app = buildApp(deps);
  await database.db.insert(tenants).values({ id: 'acme', slug: 'acme', name: 'Workspace', createdAt: fixedTime });
  await deps.tenantDomains.insert('acme', tenantDomainFixture({
    id: 'd-main', tenantId: 'acme', domain: host, verified: true, providerVerified: true, verifiedAt: fixedTime, createdAt: fixedTime,
  }));
  await deps.surfaceAssignments.replace('acme', [{ role: 'main', domainId: 'd-main' }], { id: 'seed-acme', actorUserId: null, at: fixedTime });
  const configuration = {
    provider: 'aws_s3', endpoint: 'https://storage.example.test', region: 'auto', bucket: 'images', accessKeyId: 'key-id', secretAccessKey: 'key-secret',
  };
  await deps.tenantSecrets.upsert('acme', {
    id: 'storage-acme', tenantId: 'acme', key: 's3.configuration', ...deps.secretCrypto.encrypt(JSON.stringify(configuration)),
    maskedPreview: 'configured', updatedAt: fixedTime,
  });
  await database.db.insert(products).values(storedProducts.map(({ slug, id }) => ({
    id, slug, tenantId: 'acme', title: `Title ${slug}`, description: '', priceCents: 4900, currency: 'PLN', published: true, createdAt: fixedTime,
    coverUrl: `/api/public/assets/product-cover/${file}`, images: [{ url: `/api/public/assets/product-image/${file}`, alt: 'Side' }],
  })));
});

afterAll(async () => {
  await database?.close();
});

describe('storefront image routes over a real database', () => {
  it.each(['', '/0'])('answers a product identifier that cannot be stored like a missing product at position "%s"', async (position) => {
    const missing = await answerOf(`/shop/images/products/missing${position}`);

    expect(missing).toMatchObject({ status: 404, contentType: 'text/html; charset=UTF-8', cacheControl: 'no-store' });
    for (const productId of ['%00', 'poster%00', '%00poster', '%ED%A0%80', 'poster%ED%B0%80', `${'a'.repeat(2000)}%00`]) {
      expect(await answerOf(`/shop/images/products/${productId}${position}`), productId).toEqual(missing);
    }
  });

  it.each(longIdentifiers)('serves every image address the catalogue and the product page print for an identifier of $id.length characters', async ({ slug, id }) => {
    const { catalogue, productPage } = await printedAddresses(slug);

    expect(catalogue.map(decodeURIComponent)).toEqual([`/shop/images/products/${id}`]);
    expect(productPage.map(decodeURIComponent)).toEqual([`/shop/images/products/${id}/0`, `/shop/images/products/${id}/1`]);
    const answers = await Promise.all([...catalogue, ...productPage].map(imageOf));
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(answers.map(({ bytes }) => bytes)).toEqual([coverBytes, coverBytes, sideBytes]);
  });

  it('answers a long identifier with the same headers as a short one', async () => {
    const short = await printedAddresses('short');
    const longer = await printedAddresses('longer');
    const headersOf = async (paths: string[]) => (await Promise.all(paths.map(imageOf))).map(({ headers }) => headers);

    expect(await headersOf([...longer.catalogue, ...longer.productPage])).toEqual(await headersOf([...short.catalogue, ...short.productPage]));
  });

  it.each(['', '/0'])('answers a long identifier no product has like any missing product and counts it at position "%s"', async (position) => {
    const claim = vi.spyOn(deps.rateLimitBuckets, 'claim');
    const missing = await answerOf(`/shop/images/products/missing${position}`);
    const scopesOfMissing = claim.mock.calls.map(([{ scope, key }]) => ({ scope, key }));
    for (const length of [201, 5000]) {
      claim.mockClear();
      expect(await answerOf(`/shop/images/products/${'b'.repeat(length)}${position}`), String(length)).toEqual(missing);
      expect(claim.mock.calls.map(([{ scope, key }]) => ({ scope, key })), String(length)).toEqual(scopesOfMissing);
    }
    claim.mockRestore();

    expect(scopesOfMissing).toEqual([{ scope: 'storefront-image:ip', key: 'unattributed' }]);
  });
});
