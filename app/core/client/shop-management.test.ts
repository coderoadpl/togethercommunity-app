import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import { SHOP_ASSETS_ROUTES, SHOP_CATALOG_ROUTES, SHOP_COUPON_ROUTES, SHOP_COURSE_ROUTES, SHOP_DOWNLOAD_ROUTES, SHOP_INTEGRATION_ROUTES, SHOP_ORDER_ROUTES, SHOP_SETTINGS_ROUTES } from '#core/contract/index.js';

import { shippingRatesSchema } from '#core/domain/index.js';
import { createShopManagementClient } from './http.js';

const { createServer } = process.getBuiltinModule('node:http');

const listen = async (
  server: ReturnType<typeof createServer>,
): Promise<{ baseUrl: string; close: () => Promise<void> }> => {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Expected a TCP test server');
  return {
    baseUrl: `http://127.0.0.1:${String(address.port)}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error === undefined ? resolve() : reject(error));
    }),
  };
};

const product = {
  id: 'product-1', tenantId: 'acme', type: 'physical', slug: 'printed-handbook', title: 'Printed handbook', description: '',
  coverUrl: null, priceCents: 4900, currency: 'PLN', published: false, visibility: 'listed', deliveryMethod: 'pickup',
  parcelTemplate: 'medium', compliance: null, variantGroup: null, variantLabel: null, accessItems: [], checkoutConsentDefinitionIds: [],
  vatRate: null, vatExemptionBasis: null, legacyId: null, createdAt: '2026-11-15T10:00:00.000Z',
};
const price = {
  id: 'price-1', tenantId: 'acme', productId: 'product-1', kind: 'one_time', interval: null, amountCents: 4900, currency: 'PLN',
  active: true, createdAt: '2026-11-15T10:00:00.000Z',
};
const stock = {
  productId: 'product-1', onHand: 3, reserved: 0, available: 3, lowStockThreshold: null, lowStockNotifiedAt: null,
  updatedAt: '2026-11-15T10:00:00.000Z', soldOut: false, low: false,
};

describe('shop management client', () => {
  it('sends every catalog call to its shop route with only the key and workspace headers', async () => {
    const seen: { method: string; url: string; headers: Headers; body: unknown }[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      seen.push({ method: init?.method ?? 'GET', url, headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
      const data = url.endsWith('/products') && init?.method === 'GET'
        ? { products: [product], stock: [stock] }
        : url.endsWith('/prices') && init?.method === 'GET' ? { prices: [price] }
          : url.includes('/prices') ? { price }
            : url.includes('/stock') ? { stock }
              : url.endsWith('/delete') ? { deleted: true }
                : { product };
      return new Response(JSON.stringify({ ok: true, data }), { headers: { 'content-type': 'application/json' } });
    });
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', tenant: 'acme', fetchImpl });

    const results = [
      await client.listProducts(),
      await client.createProduct({ title: 'Printed handbook', type: 'physical', priceCents: 4900 }),
      await client.updateProduct({ id: 'product-1', title: 'Printed handbook' }),
      await client.publishProduct({ id: 'product-1' }),
      await client.unpublishProduct({ id: 'product-1' }),
      await client.deleteProductDraft({ productId: 'product-1' }),
      await client.setProductAccess({ id: 'product-1', accessItems: [{ level: 'course', courseId: 'course-1' }] }),
      await client.listProductPrices('product/1'),
      await client.createProductPrice({ productId: 'product-1', kind: 'one_time', amountCents: 4900 }),
      await client.deactivateProductPrice({ id: 'price-1' }),
      await client.getProductStock('product-1'),
      await client.enableProductStock({ productId: 'product-1', onHand: 3, lowStockThreshold: null }),
      await client.adjustProductStock({ productId: 'product-1', delta: 1, reason: 'delivery' }),
      await client.setProductStockThreshold({ productId: 'product-1', lowStockThreshold: 1 }),
    ];

    expect(results.filter((result) => !result.ok)).toEqual([]);
    expect(seen.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual(Object.values(SHOP_CATALOG_ROUTES).map((route) =>
      `${route.method} ${route.path.replace(':productId', route.method === 'GET' && route.path.includes('/prices') ? 'product%2F1' : 'product-1')}`));
    for (const call of seen) {
      expect(call.headers.get('x-api-key')).toBe('shop-secret');
      expect(call.headers.get('x-tenant')).toBe('acme');
      expect(call.headers.has('authorization')).toBe(false);
      expect(call.headers.has('cookie')).toBe(false);
    }
    expect(seen[5]?.body).toEqual({ productId: 'product-1' });
    expect(seen[6]?.body).toEqual({ id: 'product-1', accessItems: [{ level: 'course', courseId: 'course-1' }] });
    expect(seen[3]?.body).toEqual({ id: 'product-1' });
  });

  it('omits the workspace header when no workspace is selected and surfaces the error envelope', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(
      JSON.stringify({ ok: false, error: { code: 'forbidden', message: 'shop:catalog:write is not permitted' } }),
      { status: 403, headers: { 'content-type': 'application/json' } },
    ));
    const client = createShopManagementClient({ baseUrl: 'https://acme.example.test', apiKey: 'shop-secret', fetchImpl });
    expect(await client.publishProduct({ id: 'product-1' })).toEqual({
      ok: false, error: { code: 'forbidden', message: 'shop:catalog:write is not permitted' },
    });
    const headers = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers);
    expect(headers.has('x-tenant')).toBe(false);
    expect(headers.has('authorization')).toBe(false);
  });

  it.each([302, 307])('refuses a %i redirect to another origin on every method without sending the key there', async (status) => {
    const targetKeys: Array<string | undefined> = [];
    const target = await listen(createServer((request, response) => {
      const key = request.headers['x-api-key'];
      targetKeys.push(typeof key === 'string' ? key : undefined);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, data: { products: [], stock: [] } }));
    }));
    const sourceMethods: string[] = [];
    const source = await listen(createServer((request, response) => {
      sourceMethods.push(request.method ?? '');
      response.writeHead(status, { location: `${target.baseUrl}/collected` });
      response.end();
    }));
    try {
      const client = createShopManagementClient({ baseUrl: source.baseUrl, apiKey: 'shop-secret', tenant: 'acme' });
      const results = [
        await client.listProducts(),
        await client.createProduct({ title: 'Printed handbook', type: 'physical', priceCents: 4900 }),
        await client.getProductStock('product-1'),
        await client.deleteProductDraft({ productId: 'product-1' }),
      ];
      expect(results).toEqual([
        { ok: false, error: { code: 'internal', message: `Shop management request to ${SHOP_CATALOG_ROUTES.listProducts.path} refused a redirect` } },
        { ok: false, error: { code: 'internal', message: `Shop management request to ${SHOP_CATALOG_ROUTES.createProduct.path} refused a redirect` } },
        { ok: false, error: { code: 'internal', message: 'Shop management request to /api/m2m/shop/products/product-1/stock refused a redirect' } },
        { ok: false, error: { code: 'internal', message: `Shop management request to ${SHOP_CATALOG_ROUTES.deleteProductDraft.path} refused a redirect` } },
      ]);
      expect(sourceMethods).toEqual(['GET', 'POST', 'GET', 'POST']);
      expect(targetKeys).toEqual([]);
      expect(JSON.stringify(results)).not.toContain('shop-secret');
    } finally {
      await source.close();
      await target.close();
    }
  });

  it('refuses a redirect on order, settings, upload, sales-link and integration calls without sending the key there', async () => {
    const targetKeys: Array<string | undefined> = [];
    const target = await listen(createServer((request, response) => {
      const key = request.headers['x-api-key'];
      targetKeys.push(typeof key === 'string' ? key : undefined);
      response.writeHead(200, { 'content-type': 'application/pdf' });
      response.end('%PDF-1.4');
    }));
    const sourcePaths: string[] = [];
    const source = await listen(createServer((request, response) => {
      sourcePaths.push(`${request.method ?? ''} ${request.url ?? ''}`);
      response.writeHead(307, { location: `${target.baseUrl}/collected` });
      response.end();
    }));
    try {
      const client = createShopManagementClient({ baseUrl: source.baseUrl, apiKey: 'shop-secret', tenant: 'acme' });
      const bytes = new Uint8Array([137, 80, 78, 71]);
      const results = [
        await client.shipxLabel({ orderId: 'order-1' }),
        await client.listOrders(),
        await client.updateSettings({ supportUrl: null }),
        await client.uploadBrandingAsset({ kind: 'logo', fileName: 'logo.png', contentType: 'image/png', sizeBytes: bytes.byteLength, body: bytes }),
        await client.uploadProductCover({ kind: 'product-cover', fileName: 'cover.png', contentType: 'image/png', sizeBytes: bytes.byteLength, body: bytes }),
        await client.createSalesLink(salesLinkFields),
        await client.configureShipx({ sandbox: { clearCredentials: true } }),
      ];
      expect(results.map((result) => result.ok ? 'ok' : result.error.message)).toEqual([
        'Shop management request to /api/m2m/shop/orders/order-1/shipx/label refused a redirect',
        `Shop management request to ${SHOP_ORDER_ROUTES.listOrders.path} refused a redirect`,
        `Shop management request to ${SHOP_SETTINGS_ROUTES.updateSettings.path} refused a redirect`,
        `Shop management request to ${SHOP_SETTINGS_ROUTES.brandingAssetUpload.path} refused a redirect`,
        `Shop management request to ${SHOP_ASSETS_ROUTES.productCoverUpload.path} refused a redirect`,
        `Shop management request to ${SHOP_ASSETS_ROUTES.createSalesLink.path} refused a redirect`,
        `Shop management request to ${SHOP_INTEGRATION_ROUTES.shipxConfigure.path} refused a redirect`,
      ]);
      expect(sourcePaths).toEqual([
        'POST /api/m2m/shop/orders/order-1/shipx/label',
        `GET ${SHOP_ORDER_ROUTES.listOrders.path}`,
        `POST ${SHOP_SETTINGS_ROUTES.updateSettings.path}`,
        `POST ${SHOP_SETTINGS_ROUTES.brandingAssetUpload.path}`,
        `POST ${SHOP_ASSETS_ROUTES.productCoverUpload.path}`,
        `POST ${SHOP_ASSETS_ROUTES.createSalesLink.path}`,
        `POST ${SHOP_INTEGRATION_ROUTES.shipxConfigure.path}`,
      ]);
      expect(targetKeys).toEqual([]);
    } finally {
      await source.close();
      await target.close();
    }
  });

  it('refuses a same-origin redirect too', async () => {
    const paths: string[] = [];
    const server = await listen(createServer((request, response) => {
      paths.push(request.url ?? '');
      if (request.url === '/elsewhere') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true, data: { products: [], stock: [] } }));
        return;
      }
      response.writeHead(307, { location: '/elsewhere' });
      response.end();
    }));
    try {
      const client = createShopManagementClient({ baseUrl: server.baseUrl, apiKey: 'shop-secret' });
      expect(await client.listProducts()).toMatchObject({ ok: false, error: { code: 'internal' } });
      expect(paths).toEqual([SHOP_CATALOG_ROUTES.listProducts.path]);
    } finally {
      await server.close();
    }
  });
});

const order = {
  id: 'order-1', tenantId: 'acme', memberId: 'member-1', productId: 'product-1', priceId: null, kind: 'one_time', status: 'paid', mode: 'live',
  amountCents: 6398, currency: 'PLN', provider: 'simulated', providerObjectIds: {}, couponId: null, discountCents: 0,
  createdAt: '2026-11-15T10:00:00.000Z', memberEmail: 'buyer@example.org', memberName: 'Buyer', productTitle: 'Printed handbook', couponCode: null,
};
const shipxView = { available: true, reason: null, environment: 'production', service: 'inpost_locker_standard', sendingMethod: 'parcel_locker', parcelTemplate: 'medium', shipment: null };
const exportFile = { filename: 'packing-list-acme.csv', mimeType: 'text/csv; charset=utf-8', content: 'order_number' };
const furgonetkaView = { state: 'none', packageId: null, format: null, trackingNumber: null };
const furgonetkaQuote = { grossCents: 1199, expiresAt: '2026-11-15T10:05:00.000Z', handle: `1794737100000.1199.${'a'.repeat(64)}` };

describe('shop management client order calls', () => {
  it('sends every order call to its shop route with the query, the key and no session', async () => {
    const seen: { method: string; url: URL; headers: Headers; body: unknown }[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const method = init?.method ?? 'GET';
      seen.push({ method, url, headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
      if (url.pathname.endsWith('/label')) {
        const filename = url.pathname.endsWith('/furgonetka/label') ? 'furgonetka-1.pdf' : 'inpost-1.pdf';
        return new Response(new TextEncoder().encode('%PDF-1.4'), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${filename}"` } });
      }
      if (url.pathname.includes('/furgonetka')) {
        return Response.json({ ok: true, data: url.pathname.endsWith('/quote') ? furgonetkaQuote : furgonetkaView });
      }
      const data = url.pathname === SHOP_ORDER_ROUTES.listOrders.path ? { sources: [], orders: [order], total: 1, page: 1, pageSize: 20 }
        : url.pathname.endsWith('/export') || url.pathname.endsWith('/packing-list') ? exportFile
          : url.pathname.endsWith('/discard') ? { discarded: true }
            : method === 'POST' && url.pathname.endsWith('/shipx') ? { order, shipment: { shipxShipmentId: '1', status: 'confirmed', environment: 'production', trackingNumber: 'T1', createAttemptedAt: null, boughtAt: null, labelFetchedAt: null, createdAt: order.createdAt, updatedAt: order.createdAt } }
              : url.pathname.includes('/shipx') ? shipxView
                : url.pathname === '/api/m2m/shop/orders/order-1' ? { order, invoice: null }
                  : { order };
      return new Response(JSON.stringify({ ok: true, data }), { headers: { 'content-type': 'application/json' } });
    });
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', tenant: 'acme', fetchImpl });

    const results = [
      await client.listOrders({ mode: 'live', page: 2, pageSize: 50 }),
      await client.exportOrders({ format: 'csv', fulfilmentStatus: 'to_pack' }),
      await client.ordersPackingList({ format: 'csv', mode: 'live' }),
      await client.verifyOrder({ reference: 'order-1' }),
      await client.getOrder('order-1'),
      await client.shipOrder({ orderId: 'order-1', carrier: 'other', trackingNumber: 'MANUAL0001' }),
      await client.issueOrderLine({ orderId: 'order-1', productId: 'product-1', count: 2 }),
      await client.furgonetkaShipment({ orderId: 'order-1' }),
      await client.furgonetkaQuote({ orderId: 'order-1', format: 'pdf_a6' }),
      await client.furgonetkaBuy({ orderId: 'order-1', confirmation: furgonetkaQuote.handle, markShipped: true }),
      await client.furgonetkaRefresh({ orderId: 'order-1', reconcilePackageId: '1' }),
      await client.furgonetkaDiscard({ orderId: 'order-1' }),
      await client.furgonetkaLabel({ orderId: 'order-1' }),
      await client.shipxShipment({ orderId: 'order-1' }),
      await client.shipxCreate({ orderId: 'order-1' }),
      await client.shipxRefresh({ orderId: 'order-1' }),
      await client.shipxDiscard({ orderId: 'order-1' }),
      await client.shipxLabel({ orderId: 'order-1' }),
    ];

    expect(results.filter((result) => !result.ok)).toEqual([]);
    expect(seen.map((call) => `${call.method} ${call.url.pathname}`)).toEqual(Object.values(SHOP_ORDER_ROUTES).map((route) =>
      `${route.method} ${route.path.replace(':orderId', 'order-1').replace(':productId', 'product-1').replace(':reference', 'order-1')}`));
    expect(seen[0]?.url.search).toBe('?mode=live&page=2&pageSize=50');
    expect(seen[1]?.url.search).toBe('?format=csv&fulfilmentStatus=to_pack');
    expect(seen[5]?.body).toEqual({ orderId: 'order-1', carrier: 'other', trackingNumber: 'MANUAL0001' });
    expect(seen[6]?.body).toEqual({ orderId: 'order-1', productId: 'product-1', count: 2 });
    expect(seen.slice(7, 13).map(({ body }) => body)).toEqual([
      null, { format: 'pdf_a6' }, { confirmation: furgonetkaQuote.handle, markShipped: true }, { reconcilePackageId: '1' }, {}, {},
    ]);
    expect(seen[14]?.body).toEqual({});
    expect(results[12]).toMatchObject({ ok: true, value: { filename: 'furgonetka-1.pdf', contentType: 'application/pdf' } });
    expect(results[17]).toMatchObject({ ok: true, value: { filename: 'inpost-1.pdf', contentType: 'application/pdf' } });
    for (const call of seen) {
      expect(call.headers.get('x-api-key')).toBe('shop-secret');
      expect(call.headers.has('authorization')).toBe(false);
      expect(call.headers.has('cookie')).toBe(false);
    }
  });

  it('sends the chosen parcel template and sending method in the keyed ShipX create body', async () => {
    const bodies: unknown[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      bodies.push(typeof init?.body === 'string' ? JSON.parse(init.body) : null);
      const shipment = { shipxShipmentId: '1', status: 'confirmed', environment: 'production', trackingNumber: 'T1', createAttemptedAt: null, boughtAt: null, labelFetchedAt: null, createdAt: order.createdAt, updatedAt: order.createdAt };
      return new Response(JSON.stringify({ ok: true, data: { order, shipment } }), { headers: { 'content-type': 'application/json' } });
    });
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', tenant: 'acme', fetchImpl });

    expect(await client.shipxCreate({ orderId: 'order-1', parcelTemplate: 'large', sendingMethod: 'pop', markShipped: true })).toMatchObject({ ok: true });
    expect(bodies).toEqual([{ parcelTemplate: 'large', sendingMethod: 'pop', markShipped: true }]);
  });
});

const shopSettings = {
  name: 'Example Press', defaultLanguage: 'en', logoUrl: null, logoDarkUrl: null, faviconUrl: null, accentColor: null, accentLight: null,
  ogImageUrl: null, socialLinks: [], supportEmail: null, supportUrl: null, termsUrl: 'https://brand.example.test/terms', privacyUrl: null,
  shippingRates: [],
};

describe('shop management client settings calls', () => {
  it('round-trips coupon gates through the management SDK without stripping them from requests or responses', async () => {
    const rate = { id: 'invited', label: 'Invited collection', amountCents: 0, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true, unlockedByCouponIds: ['coupon-1'] };
    const bodies: unknown[] = [];
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', tenant: 'acme', fetchImpl: async (_input, init) => {
      if (typeof init?.body === 'string') bodies.push(JSON.parse(init.body));
      return Response.json({ ok: true, data: { settings: { ...shopSettings, shippingRates: [rate] } } });
    } });
    const read = await client.getSettings();
    if (!read.ok) throw new Error('Expected shop settings');
    expect(read.value.settings.shippingRates).toEqual([rate]);
    expect(await client.updateSettings({ shippingRates: shippingRatesSchema.parse(read.value.settings.shippingRates) })).toMatchObject({ ok: true, value: { settings: { shippingRates: [rate] } } });
    expect(bodies).toEqual([{ shippingRates: [rate] }]);
  });

  it('reads and writes settings and uploads a branding image with the key on the API calls only', async () => {
    const seen: { method: string; url: URL; headers: Headers; body: unknown }[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const method = init?.method ?? 'GET';
      seen.push({ method, url, headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body ?? null });
      if (url.hostname === 'storage.example.test') return new Response(null, { status: 200 });
      const data = url.pathname === SHOP_SETTINGS_ROUTES.brandingAssetUpload.path
        ? { key: 'image-asset-candidates/acme/logo/1.png', servePath: '/api/public/assets/logo/1.png', upload: { url: 'https://storage.example.test/candidate?signature=1', headers: { 'content-type': 'image/png' }, expiresAt: '2026-11-15T10:15:00.000Z' } }
        : url.pathname === SHOP_SETTINGS_ROUTES.brandingAssetComplete.path ? { url: '/api/public/assets/logo/1.png' }
          : { settings: shopSettings };
      return new Response(JSON.stringify({ ok: true, data }), { headers: { 'content-type': 'application/json' } });
    });
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', tenant: 'acme', fetchImpl });
    const bytes = new Uint8Array([137, 80, 78, 71]);

    const results = [
      await client.getSettings(),
      await client.updateSettings({ termsUrl: 'https://brand.example.test/terms', supportUrl: null }),
      await client.uploadBrandingAsset({ kind: 'logo', fileName: 'logo.png', contentType: 'image/png', sizeBytes: bytes.byteLength, body: bytes }),
    ];

    expect(results.filter((result) => !result.ok)).toEqual([]);
    expect(results[2]).toEqual({ ok: true, value: { url: '/api/public/assets/logo/1.png' } });
    expect(seen.map((call) => `${call.method} ${call.url.origin}${call.url.pathname}`)).toEqual([
      `GET https://platform.example.test${SHOP_SETTINGS_ROUTES.getSettings.path}`,
      `POST https://platform.example.test${SHOP_SETTINGS_ROUTES.updateSettings.path}`,
      `POST https://platform.example.test${SHOP_SETTINGS_ROUTES.brandingAssetUpload.path}`,
      'PUT https://storage.example.test/candidate',
      `POST https://platform.example.test${SHOP_SETTINGS_ROUTES.brandingAssetComplete.path}`,
    ]);
    expect(seen[1]?.body).toEqual({ termsUrl: 'https://brand.example.test/terms', supportUrl: null });
    expect(seen[2]?.body).toEqual({ kind: 'logo', fileName: 'logo.png', contentType: 'image/png', sizeBytes: 4 });
    expect(seen[4]?.body).toEqual({ key: 'image-asset-candidates/acme/logo/1.png' });
    expect(seen[3]?.headers.get('content-type')).toBe('image/png');
    expect(seen[3]?.headers.has('x-api-key')).toBe(false);
    for (const call of seen.filter((entry) => entry.url.hostname === 'platform.example.test')) {
      expect(call.headers.get('x-api-key')).toBe('shop-secret');
      expect(call.headers.get('x-tenant')).toBe('acme');
      expect(call.headers.has('authorization')).toBe(false);
    }
  });
});

const salesLinkFields = { slug: 'handbook', title: 'Handbook', heading: 'Buy the handbook', productIds: ['product-1'] };
const salesLink = { ...salesLinkFields, id: 'link/1', tenantId: 'acme', revision: 1, createdAt: product.createdAt, updatedAt: product.createdAt };

describe('shop management client asset calls', () => {
  it('sends sales-link operations to keyed routes with encoded ids and keeps expectedRevision', async () => {
    const seen: { method: string; path: string; headers: Headers; body: unknown }[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      seen.push({ method, path: url.pathname, headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
      const data = method === 'DELETE' ? { deleted: true }
        : method === 'GET' && url.pathname === SHOP_ASSETS_ROUTES.listSalesLinks.path ? { salesLinks: [salesLink] }
          : { salesLink };
      return Response.json({ ok: true, data });
    });
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', tenant: 'acme', fetchImpl });
    const results = [
      await client.listSalesLinks(),
      await client.createSalesLink(salesLinkFields),
      await client.getSalesLink({ id: 'link/1' }),
      await client.updateSalesLink({ ...salesLinkFields, id: 'link/1', expectedRevision: 1 }),
      await client.deleteSalesLink({ id: 'link/1' }),
    ];
    expect(results.every((result) => result.ok)).toBe(true);
    expect(seen.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/m2m/shop/sales-links', 'POST /api/m2m/shop/sales-links',
      'GET /api/m2m/shop/sales-links/link%2F1', 'POST /api/m2m/shop/sales-links/link%2F1', 'DELETE /api/m2m/shop/sales-links/link%2F1',
    ]);
    expect(seen[3]?.body).toEqual({ ...salesLinkFields, id: 'link/1', expectedRevision: 1 });
    expect(seen[4]?.body).toBe(null);
    for (const call of seen) {
      expect(call.headers.get('x-api-key')).toBe('shop-secret');
      expect(call.headers.get('x-tenant')).toBe('acme');
      expect(call.headers.has('authorization')).toBe(false);
      expect(call.headers.has('cookie')).toBe(false);
    }
  });

  it('uploads a cover with credentials only on API requests, then completes it', async () => {
    const seen: { method: string; path: string; headers: Headers; body: unknown }[] = [];
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      seen.push({ method: init?.method ?? 'GET', path: url.pathname, headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body });
      if (url.hostname === 'storage.example.test') return new Response(null);
      return Response.json({ ok: true, data: url.pathname.endsWith('/upload')
        ? { key: 'image-asset-candidates/acme/product-cover/1.png', servePath: '/api/public/assets/product-cover/1.png', upload: { url: 'https://storage.example.test/candidate?signature=1', headers: { 'content-type': 'image/png' }, expiresAt: '2026-11-15T10:15:00.000Z' } }
        : { url: '/api/public/assets/product-cover/1.png' } });
    });
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', tenant: 'acme', fetchImpl });
    const result = await client.uploadProductCover({ kind: 'product-cover', fileName: 'cover.png', contentType: 'image/png', sizeBytes: bytes.byteLength, body: bytes });
    expect(result).toEqual({ ok: true, value: { url: '/api/public/assets/product-cover/1.png' } });
    expect(seen.map((call) => `${call.method} ${call.path}`)).toEqual([
      `POST ${SHOP_ASSETS_ROUTES.productCoverUpload.path}`, 'PUT /candidate', `POST ${SHOP_ASSETS_ROUTES.productCoverComplete.path}`,
    ]);
    expect(seen[0]?.body).toEqual({ kind: 'product-cover', fileName: 'cover.png', contentType: 'image/png', sizeBytes: 4 });
    expect(seen[1]?.body).toBe(bytes);
    expect(seen[1]?.headers.get('content-type')).toBe('image/png');
    expect(seen[1]?.headers.has('x-api-key')).toBe(false);
    expect(seen[1]?.headers.has('x-tenant')).toBe(false);
    expect(seen[1]?.headers.has('authorization')).toBe(false);
    expect(seen[2]?.body).toEqual({ key: 'image-asset-candidates/acme/product-cover/1.png' });
    for (const call of [seen[0], seen[2]]) expect(call?.headers.get('x-api-key')).toBe('shop-secret');
  });

  it('does not complete an upload rejected by storage', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => init?.method === 'PUT'
      ? new Response(null, { status: 403 })
      : Response.json({ ok: true, data: { key: 'image-asset-candidates/acme/product-cover/1.png', servePath: '/api/public/assets/product-cover/1.png', upload: { url: 'https://storage.example.test/candidate', headers: {}, expiresAt: '2026-11-15T10:15:00.000Z' } } }));
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', fetchImpl });
    expect(await client.uploadProductCover({ kind: 'product-cover', fileName: 'cover.png', contentType: 'image/png', sizeBytes: 4, body: new Uint8Array(4) })).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('shop management client download file calls', () => {
  const stagedFile = {
    id: 'staged-1', fileName: 'workbook.pdf', contentType: 'application/pdf', sizeBytes: 4, sha256: 'a'.repeat(64), copiedFrom: null,
    createdAt: '2026-11-15T10:00:00.000Z', expiresAt: '2026-11-22T10:00:00.000Z',
  };
  const asset = {
    id: 'staged-1', lineageId: 'staged-1', versionNumber: 1, versionNote: null, supersededAt: null, productId: 'product-1', fileName: 'workbook.pdf',
    contentType: 'application/pdf', sizeBytes: 4, status: 'ready', createdAt: '2026-11-15T10:00:00.000Z', personalisationSizeExceeded: false,
  };
  const answer = (method: string, path: string): unknown => {
    if (path === SHOP_DOWNLOAD_ROUTES.uploadStagedDownload.path) {
      return { upload: { id: 'upload-1', url: 'https://storage.example.test/candidate?signature=1', headers: { 'content-type': 'application/pdf', 'content-length': '4' }, expiresAt: '2026-11-15T10:15:00.000Z' } };
    }
    if (path === SHOP_DOWNLOAD_ROUTES.listStagedDownloads.path && method === 'GET') return { files: [stagedFile] };
    if (path.startsWith('/api/m2m/shop/downloads/staged/')) return { discarded: true };
    if (path.startsWith('/api/m2m/shop/downloads/')) return { file: stagedFile };
    if (path.endsWith('/downloads') && method === 'GET') return { assets: [asset], personalisationMaxBytes: 52428800 };
    if (path.endsWith('/remove')) return { deleted: true };
    return { asset };
  };

  it('stages a file with the signed headers on a PUT that carries no key, then completes it by its upload id', async () => {
    const seen: { method: string; path: string; headers: Headers; body: unknown }[] = [];
    const body = new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])]);
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      seen.push({ method: init?.method ?? 'GET', path: url.pathname, headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body });
      if (url.hostname === 'storage.example.test') return new Response(null);
      return Response.json({ ok: true, data: answer(init?.method ?? 'GET', url.pathname) });
    });
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', tenant: 'acme', fetchImpl });
    const result = await client.stageProductDownload({ fileName: 'workbook.pdf', contentType: 'application/pdf', sizeBytes: 4, body });
    expect(result).toEqual({ ok: true, value: { file: stagedFile } });
    expect(seen.map((call) => `${call.method} ${call.path}`)).toEqual([
      `POST ${SHOP_DOWNLOAD_ROUTES.uploadStagedDownload.path}`, 'PUT /candidate', `POST ${SHOP_DOWNLOAD_ROUTES.completeStagedDownload.path}`,
    ]);
    expect(seen[0]?.body).toEqual({ fileName: 'workbook.pdf', contentType: 'application/pdf', sizeBytes: 4 });
    expect(seen[1]?.body).toBe(body);
    expect(seen[1]?.headers.get('content-type')).toBe('application/pdf');
    expect(seen[1]?.headers.get('content-length')).toBe('4');
    for (const header of ['x-api-key', 'x-tenant', 'authorization']) expect(seen[1]?.headers.has(header)).toBe(false);
    expect(seen[2]?.body).toEqual({ uploadId: 'upload-1' });
    for (const call of [seen[0], seen[2]]) expect(call?.headers.get('x-api-key')).toBe('shop-secret');
  });

  it('does not complete an upload the storage refused', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => init?.method === 'PUT'
      ? new Response(null, { status: 403 })
      : Response.json({ ok: true, data: answer(init?.method ?? 'GET', new URL(String(input)).pathname) }));
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', fetchImpl });
    expect(await client.stageProductDownload({ fileName: 'workbook.pdf', contentType: 'application/pdf', sizeBytes: 4, body: new Uint8Array(4) }))
      .toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('sends the copy, list, discard, attach, replace and remove calls to their keyed routes with encoded ids', async () => {
    const seen: { method: string; path: string; body: unknown; key: string | null }[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      seen.push({ method: init?.method ?? 'GET', path: url.pathname, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null, key: new Headers(init?.headers).get('x-api-key') });
      return Response.json({ ok: true, data: answer(init?.method ?? 'GET', url.pathname) });
    });
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', fetchImpl });
    expect((await client.listProductDownloads('product/1')).ok).toBe(true);
    expect((await client.copyProductDownload({ productId: 'product-1', assetId: 'asset-1' })).ok).toBe(true);
    expect((await client.listStagedDownloads()).ok).toBe(true);
    expect((await client.discardStagedDownload('staged/1')).ok).toBe(true);
    expect((await client.addProductDownload({ productId: 'product-2', stagedFileId: 'staged-1' })).ok).toBe(true);
    expect((await client.replaceProductDownload({ productId: 'product-2', replacesAssetId: 'asset-1', stagedFileId: 'staged-1', versionNote: 'Second edition' })).ok).toBe(true);
    expect(await client.removeProductDownload({ productId: 'product-2', assetId: 'asset-1' })).toEqual({ ok: true, value: { outcome: 'applied', deleted: true } });
    expect(seen.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/m2m/shop/products/product%2F1/downloads',
      `POST ${SHOP_DOWNLOAD_ROUTES.copyStagedDownload.path}`,
      `GET ${SHOP_DOWNLOAD_ROUTES.listStagedDownloads.path}`,
      'DELETE /api/m2m/shop/downloads/staged/staged%2F1',
      `POST ${SHOP_DOWNLOAD_ROUTES.addProductDownload.path}`,
      `POST ${SHOP_DOWNLOAD_ROUTES.replaceProductDownload.path}`,
      `POST ${SHOP_DOWNLOAD_ROUTES.removeProductDownload.path}`,
    ]);
    expect(seen.map((call) => call.body)).toEqual([
      null, { productId: 'product-1', assetId: 'asset-1' }, null, null, { productId: 'product-2', stagedFileId: 'staged-1' },
      { productId: 'product-2', replacesAssetId: 'asset-1', stagedFileId: 'staged-1', versionNote: 'Second edition' }, { productId: 'product-2', assetId: 'asset-1' },
    ]);
    expect(seen.every((call) => call.key === 'shop-secret')).toBe(true);
  });

  it('surfaces a cap refusal with its code', async () => {
    const refusal = { code: 'conflict', message: 'This key already holds 20 staged or uploading files', details: { changeProposalCap: 'key_staged_files' } };
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ ok: false, error: refusal }, { status: 409 }));
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', fetchImpl });
    expect(await client.copyProductDownload({ productId: 'product-1', assetId: 'asset-1' })).toEqual({ ok: false, error: refusal });
  });
});

describe('shop management client integration calls', () => {
  it('sends every integration call to its keyed route with only the key and workspace headers', async () => {
    const masked = { maskedPreview: '••••1234', updatedAt: '2026-11-15T10:00:00.000Z' };
    const shipxView = { source: 'workspace', sender: null, lockerSendingMethod: 'parcel_locker', courierSendingMethod: 'pop', sandbox: { organizationId: masked, token: masked, configured: true }, production: { organizationId: null, token: null, configured: false } };
    const seen: { method: string; path: string; headers: Headers; body: unknown }[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      seen.push({ method, path: url.pathname, headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
      const data = url.pathname === SHOP_INTEGRATION_ROUTES.listSecrets.path && method === 'GET'
        ? { secrets: [{ key: 'ksef.token', ...masked }], stripeMode: null, stripeWebhookUrl: 'https://acme.example.test/api/webhooks/stripe/acme', stripeTestLastEventAt: null }
        : url.pathname === SHOP_INTEGRATION_ROUTES.setSecret.path ? { secret: { key: 'ksef.token', ...masked } }
          : method === 'DELETE' ? { key: 'ksef.token' }
            : url.pathname === SHOP_INTEGRATION_ROUTES.stripeConfigure.path ? { mode: 'test', webhookUrl: 'https://acme.example.test/api/webhooks/stripe/acme?mode=test' }
              : url.pathname === SHOP_INTEGRATION_ROUTES.stripeProbe.path ? { mode: 'test', checks: [], allOk: true, checkedAt: '2026-11-15T10:00:00.000Z' }
                : url.pathname === SHOP_INTEGRATION_ROUTES.storageConfigure.path
                  ? { diagnostic: { code: 'storage.available', message: 'Storage is available.' }, secret: { key: 's3.configuration', ...masked } }
                  : shipxView;
      return Response.json({ ok: true, data });
    });
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', tenant: 'acme', fetchImpl });
    const storage = { provider: 'minio', endpoint: 'https://storage.example.test', region: 'eu-central-1', bucket: 'assets', accessKeyId: 'id', secretAccessKey: 'secret' } as const;
    const results = [
      await client.listIntegrationSecrets(),
      await client.setIntegrationSecret({ key: 'ksef.token', value: 'ksef-token-1234' }),
      await client.deleteIntegrationSecret({ key: 'ksef.token' }),
      await client.configureStripe({ mode: 'test', restrictedKey: 'rk_test_1234' }),
      await client.probeStripe({ mode: 'test' }),
      await client.configureStorage(storage),
      await client.getShipxSettings(),
      await client.configureShipx({ lockerSendingMethod: 'pop', courierSendingMethod: 'dispatch_order', sandbox: { organizationId: '1234', token: 'token-1234' } }),
    ];
    expect(results.filter((result) => !result.ok)).toEqual([]);
    expect(seen.map((call) => `${call.method} ${call.path}`)).toEqual([
      `GET ${SHOP_INTEGRATION_ROUTES.listSecrets.path}`,
      `POST ${SHOP_INTEGRATION_ROUTES.setSecret.path}`,
      'DELETE /api/m2m/shop/integrations/secrets/ksef.token',
      `POST ${SHOP_INTEGRATION_ROUTES.stripeConfigure.path}`,
      `POST ${SHOP_INTEGRATION_ROUTES.stripeProbe.path}`,
      `POST ${SHOP_INTEGRATION_ROUTES.storageConfigure.path}`,
      `GET ${SHOP_INTEGRATION_ROUTES.shipxSettings.path}`,
      `POST ${SHOP_INTEGRATION_ROUTES.shipxConfigure.path}`,
    ]);
    expect(seen.map((call) => call.body)).toEqual([
      null, { key: 'ksef.token', value: 'ksef-token-1234' }, null, { mode: 'test', restrictedKey: 'rk_test_1234' }, { mode: 'test' }, storage, null,
      { lockerSendingMethod: 'pop', courierSendingMethod: 'dispatch_order', sandbox: { organizationId: '1234', token: 'token-1234' } },
    ]);
    for (const call of seen) {
      expect(call.headers.get('x-api-key')).toBe('shop-secret');
      expect(call.headers.get('x-tenant')).toBe('acme');
      expect(call.headers.has('authorization')).toBe(false);
    }
  });
});

describe('shop management client course structure calls', () => {
  it('sends the five reads to their keyed routes with the paging query and encoded ids, and parses the strict answers', async () => {
    const seen: { method: string; url: string; headers: Headers }[] = [];
    const course = { id: 'course 1', name: 'Course', publiclyVisible: false, archived: true, createdAt: '2026-11-15T10:00:00.000Z', moduleIds: ['module-1'] };
    const module = { id: 'module-1', title: 'Basics', prefix: null, name: 'Basics', courseIds: ['course 1'], chapters: [{ id: 'chapter-1', name: 'Start', lessonIds: ['lesson/1'] }], createdAt: '2026-11-15T10:00:00.000Z' };
    const lesson = { id: 'lesson/1', name: 'Lesson', isPreview: false, durationMinutes: null, createdAt: '2026-11-15T10:00:00.000Z', blocks: ['video', 'html'], attachmentCount: 2 };
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      seen.push({ method: init?.method ?? 'GET', url, headers: new Headers(init?.headers) });
      const path = new URL(url).pathname;
      const data = path === '/api/m2m/shop/courses' ? { courses: [course], nextCursor: 'next-courses' }
        : path.startsWith('/api/m2m/shop/courses/') ? { course }
          : path === '/api/m2m/shop/modules' ? { modules: [module], nextCursor: null }
            : path === '/api/m2m/shop/lessons' ? { lessons: [lesson], nextCursor: null }
              : { lesson };
      return new Response(JSON.stringify({ ok: true, data }), { headers: { 'content-type': 'application/json' } });
    });
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', tenant: 'acme', fetchImpl });

    expect(await client.listCourses({ limit: 10, cursor: 'abc' })).toEqual({ ok: true, value: { courses: [course], nextCursor: 'next-courses' } });
    expect(await client.getCourse('course 1')).toEqual({ ok: true, value: { course } });
    expect(await client.listModules()).toEqual({ ok: true, value: { modules: [module], nextCursor: null } });
    expect(await client.listLessons({ limit: 1 })).toEqual({ ok: true, value: { lessons: [lesson], nextCursor: null } });
    expect(await client.getLesson('lesson/1')).toEqual({ ok: true, value: { lesson } });
    expect(seen.map((call) => `${call.method} ${call.url}`)).toEqual([
      `GET https://platform.example.test${SHOP_COURSE_ROUTES.listCourses.path}?limit=10&cursor=abc`,
      'GET https://platform.example.test/api/m2m/shop/courses/course%201',
      `GET https://platform.example.test${SHOP_COURSE_ROUTES.listModules.path}`,
      `GET https://platform.example.test${SHOP_COURSE_ROUTES.listLessons.path}?limit=1`,
      'GET https://platform.example.test/api/m2m/shop/lessons/lesson%2F1',
    ]);
    for (const call of seen) {
      expect(call.headers.get('x-api-key')).toBe('shop-secret');
      expect(call.headers.get('x-tenant')).toBe('acme');
      expect(call.headers.get('authorization')).toBeNull();
    }
  });

  it('refuses a course answer that carries a description', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      ok: true,
      data: { course: { id: 'c', name: 'Course', description: 'About', publiclyVisible: false, archived: false, createdAt: '2026-11-15T10:00:00.000Z', moduleIds: [] } },
    }), { headers: { 'content-type': 'application/json' } }));
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', fetchImpl });
    expect((await client.getCourse('c')).ok).toBe(false);
  });

  it('refuses an answer that carries a field the projection does not list', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      ok: true,
      data: { lesson: { id: 'l', name: 'Lesson', isPreview: false, durationMinutes: null, createdAt: '2026-11-15T10:00:00.000Z', blocks: [], attachmentCount: 0, contents: [] } },
    }), { headers: { 'content-type': 'application/json' } }));
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', fetchImpl });
    expect((await client.getLesson('l')).ok).toBe(false);
  });

  it.each(['course-\ud800', 'course-\u0000', '', '.', '..'])('answers a course, lesson or module change with the path id %j with a validation error and sends nothing', async (id) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ ok: true, data: {} }), { headers: { 'content-type': 'application/json' } }));
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', fetchImpl });

    const refused = (message: string) => ({ ok: false, error: { code: 'validation', message } });
    expect(await client.proposeCourseRename(id, { name: 'Basics' })).toMatchObject(refused('Invalid course id'));
    expect(await client.proposeCourseUpdate(id, { publiclyVisible: true })).toMatchObject(refused('Invalid course id'));
    expect(await client.proposeCourseArchive(id)).toMatchObject(refused('Invalid course id'));
    expect(await client.proposeCourseRestore(id)).toMatchObject(refused('Invalid course id'));
    expect(await client.proposeLessonRename(id, { name: 'Glazing' })).toMatchObject(refused('Invalid lesson id'));
    expect(await client.proposeModuleRename(id, { title: 'Firing' })).toMatchObject(refused('Invalid module id'));
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends a course update, archive and restore to their own routes with the id in the path', async () => {
    const seen: Array<{ method: string; url: string; body: string | null }> = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      seen.push({ method: init?.method ?? 'GET', url: String(input), body: typeof init?.body === 'string' ? init.body : null });
      return new Response(JSON.stringify({ ok: false, error: { code: 'not_found', message: 'Course not found' } }), { status: 404, headers: { 'content-type': 'application/json' } });
    });
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', fetchImpl });

    await client.proposeCourseUpdate('course 1', { publiclyVisible: false, salesUrl: null });
    await client.proposeCourseArchive('course 1');
    await client.proposeCourseRestore('course 1');
    expect(seen).toEqual([
      { method: 'POST', url: 'https://platform.example.test/api/m2m/shop/courses/course%201/update', body: JSON.stringify({ publiclyVisible: false, salesUrl: null }) },
      { method: 'POST', url: 'https://platform.example.test/api/m2m/shop/courses/course%201/archive', body: '{}' },
      { method: 'POST', url: 'https://platform.example.test/api/m2m/shop/courses/course%201/restore', body: '{}' },
    ]);
  });

  it('sends a new lesson and a new module to their routes with the group header', async () => {
    const seen: Array<{ url: string; body: string | null; group: string | null }> = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      seen.push({ url: String(input), body: typeof init?.body === 'string' ? init.body : null, group: new Headers(init?.headers).get('x-proposal-group') });
      return new Response(JSON.stringify({ ok: false, error: { code: 'validation', message: 'Invalid module' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    });
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', fetchImpl });
    const module = { courseId: '$proposal:p-course', title: 'Basics', chapters: [{ name: 'Start', lessons: ['$proposal:p-clay'] }] };

    await client.proposeLesson({ name: 'Clay' }, undefined, { groupId: 'group-1' });
    await client.proposeModule(module, undefined, { groupId: 'group-1' });
    expect(seen).toEqual([
      { url: 'https://platform.example.test/api/m2m/shop/lessons', body: JSON.stringify({ name: 'Clay' }), group: 'group-1' },
      { url: 'https://platform.example.test/api/m2m/shop/modules', body: JSON.stringify(module), group: 'group-1' },
    ]);
    expectTypeOf(client.proposeModule).parameter(2).toEqualTypeOf<{ groupId: string }>();
  });
});

describe('shop management client coupon calls', () => {
  const coupon = {
    id: 'coupon 1', code: 'SPRING', kind: 'percent', value: 10, currency: null, scope: { kind: 'all' }, appliesTo: 'one_time', recurringDuration: 'first_invoice',
    startsAt: null, endsAt: null, maxRedemptions: null, maxRedemptionsPerMember: null, status: 'active', createdAt: '2026-11-15T10:00:00.000Z',
  };
  const answering = (data: unknown, seen: Array<{ method: string; url: string; body: string | null; headers: Headers }> = []) => vi.fn<typeof fetch>(async (input, init) => {
    seen.push({ method: init?.method ?? 'GET', url: String(input), body: typeof init?.body === 'string' ? init.body : null, headers: new Headers(init?.headers) });
    return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
  });

  it('sends the coupon reads and the proposal to their keyed routes and parses the strict answers', async () => {
    const seen: Array<{ method: string; url: string; body: string | null; headers: Headers }> = [];
    const proposal = {
      id: 'proposal-1', status: 'pending', operation: 'coupon.create', target: { kind: 'coupon', id: null }, groupId: null,
      createdAt: '2026-11-15T10:00:00.000Z', expiresAt: '2026-11-29T10:00:00.000Z', input: { code: 'SPRING' }, decisionNote: null, appliedResourceId: null, failureCode: null,
    };
    const client = createShopManagementClient({
      baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', tenant: 'acme',
      fetchImpl: vi.fn<typeof fetch>(async (input, init) => {
        const path = new URL(String(input)).pathname;
        const data = init?.method === 'POST' ? { outcome: 'proposed', proposal } : path === SHOP_COUPON_ROUTES.listCoupons.path ? { coupons: [coupon], nextCursor: 'next' } : { coupon };
        return answering(data, seen)(input, init);
      }),
    });
    const body = { code: 'spring', kind: 'percent', value: 10, scope: { kind: 'all' }, appliesTo: 'one_time' } as const;

    expect(await client.listCoupons({ limit: 5, status: 'archived', cursor: 'abc' })).toEqual({ ok: true, value: { coupons: [coupon], nextCursor: 'next' } });
    expect(await client.getCoupon('coupon 1')).toEqual({ ok: true, value: { coupon } });
    expect(await client.proposeCoupon(body)).toMatchObject({ ok: true, value: { outcome: 'proposed', proposal: { operation: 'coupon.create' } } });
    expect(await client.proposeCouponArchive('coupon 1')).toMatchObject({ ok: true, value: { outcome: 'proposed' } });
    expect(seen.map((call) => [call.method, call.url, call.body])).toEqual([
      ['GET', `https://platform.example.test${SHOP_COUPON_ROUTES.listCoupons.path}?limit=5&status=archived&cursor=abc`, null],
      ['GET', 'https://platform.example.test/api/m2m/shop/coupons/coupon%201', null],
      ['POST', `https://platform.example.test${SHOP_COUPON_ROUTES.createCoupon.path}`, JSON.stringify(body)],
      ['POST', 'https://platform.example.test/api/m2m/shop/coupons/coupon%201/archive', '{}'],
    ]);
    for (const call of seen) expect([call.headers.get('x-api-key'), call.headers.get('x-tenant'), call.headers.get('x-proposal-group')]).toEqual(['shop-secret', 'acme', null]);
  });

  it('refuses a coupon answer that carries a field the view does not list', async () => {
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', fetchImpl: answering({ coupon: { ...coupon, partnerLabel: 'partner' } }) });
    expect((await client.getCoupon('coupon-1')).ok).toBe(false);
  });

  it.each(['coupon-\ud800', 'coupon-\u0000', '', '.', '..', 'c'.repeat(201)])('answers a coupon read or archive with the path id %j with a validation error and sends nothing', async (id) => {
    const fetchImpl = answering({});
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', fetchImpl });
    expect(await client.getCoupon(id)).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid coupon id' } });
    expect(await client.proposeCouponArchive(id)).toMatchObject({ ok: false, error: { code: 'validation', message: 'Invalid coupon id' } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses archiving a proposal reference instead of a coupon id and sends nothing', async () => {
    const fetchImpl = answering({});
    const client = createShopManagementClient({ baseUrl: 'https://platform.example.test', apiKey: 'shop-secret', fetchImpl });
    expect(await client.proposeCouponArchive('$proposal:p-1')).toEqual({
      ok: false, error: expect.objectContaining({ code: 'validation', message: 'Invalid coupon id: a coupon archive names a live coupon, never a proposal reference' }),
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

it('uses only machine authentication for fixed purchase start and own-result reads', async () => {
  const reference = '00000000-0000-4000-8000-000000000001';
  const checkout = { runId: 'run-1', scenario: 'digital-course', reference, sessionId: 'cs_test_1' };
  const seen: Array<{ path: string; headers: Headers; body: unknown }> = [];
  const client = createShopManagementClient({
    baseUrl: 'https://platform.example.test', apiKey: 'purchase-key', tenant: 'acme',
    fetchImpl: async (input, init) => {
      const path = String(input);
      seen.push({ path, headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
      const data = path.endsWith('/result') ? { ...checkout, order: null, courseAccess: null, paid: false, refundState: 'none', refundedAmountCents: 0, receipts: [] }
        : { ...checkout, url: 'https://checkout.stripe.com/test' };
      return new Response(JSON.stringify({ ok: true, data }));
    },
  });
  expect((await client.startPurchaseSmokeCheckout({ runId: 'run-1', scenario: 'digital-course' })).ok).toBe(true);
  expect((await client.getPurchaseSmokeResult(reference)).ok).toBe(true);
  expect(seen.map(({ path }) => new URL(path).pathname)).toEqual([
    '/api/m2m/shop/purchase-smoke/checkouts', `/api/m2m/shop/purchase-smoke/checkouts/${reference}/result`,
  ]);
  expect(seen[0]?.body).toEqual({ runId: 'run-1', scenario: 'digital-course' });
  for (const { headers } of seen) {
    expect(headers.get('x-api-key')).toBe('purchase-key');
    expect(headers.has('authorization')).toBe(false);
    expect(headers.has('cookie')).toBe(false);
  }
});
