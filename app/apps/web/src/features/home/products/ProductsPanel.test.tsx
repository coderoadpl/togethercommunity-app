import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { onlineManager } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { useEffect, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
  newProductSchema,
  PRODUCT_TYPES,
  updateProductInputSchema,
  type Product,
  type ProductAccessIssues,
  type ProductPrice,
  type ProductStock,
  type ProductDownloadAssetMetadata,
  type StaffSpace,
  type ConsentDefinition,
} from '#core/domain/index.js';

import { actions } from '../../../api.js';
import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { productTypeLabel } from './product-type.js';
import { PanelProductDetailRoute } from '../panel-routes.js';
import { ProductCreatePage } from './ProductCreatePage.js';
import { ProductEditorPage } from './ProductEditorPage.js';
import { ProductsPanel } from './ProductsPanel.js';
import { SalesLinksPanel } from '../sales-links/SalesLinksPanel.js';
import { PanelContextProvider } from '../panel-context.js';

const initialProducts: Product[] = [
  {
    id: 'draft-1',
    tenantId: 't1',
    type: 'course',
    slug: 'draft-course',
    title: 'Draft Course',
    description: 'Draft description',
    coverUrl: null,
    priceCents: 2500,
    currency: 'PLN',
    visibility: 'listed',
    salesChannel: 'any',
    deliveryMethod: 'pickup',
    published: false,
    accessItems: [{ level: 'course', courseId: 'c1' }],
    legacyId: null,
    createdAt: '2026-07-12T10:00:00.000Z',
  },
];

const initialPrices: ProductPrice[] = [{
  id: 'price-draft-1',
  tenantId: 't1',
  productId: 'draft-1',
  kind: 'one_time',
  interval: null,
  amountCents: 2500,
  currency: 'PLN',
  active: true,
  createdAt: '2026-07-12T10:00:00.000Z',
}];

const openRowMenu = async (title = 'Draft Course') => userEvent.click(await screen.findByRole('button', { name: `${en.studioEditor.more}: ${title}` }));

const renderProductsPanel = async (
  issues: ProductAccessIssues[] = [],
  initialEntry = '/panel/products',
  seededProducts = initialProducts,
  seededPrices = initialPrices,
  seededAssets: ProductDownloadAssetMetadata[] = [],
  seededSpaces: StaffSpace[] = [],
  seededStock: ProductStock[] = [],
  seededConsents: ConsentDefinition[] = [],
) => {
  let products = [...seededProducts];
  let prices = [...seededPrices];
  let assets = [...seededAssets];
  let directUploadCalled = false;
  let updatedProduct: Product | null = null;
  const updateInputs: unknown[] = [];
  const created: Product[] = [];

  server.use(
    http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products, stock: seededStock } })),
    http.get('/api/products/access-issues', () => HttpResponse.json({ ok: true, data: { issues } })),
    http.post('/api/products', async ({ request }) => {
      const input = newProductSchema.parse(await request.json());
      const product: Product = {
        id: `product-${created.length + 2}`,
        tenantId: 't1',
        type: input.type,
        slug: input.slug ?? '',
        title: input.title,
        description: input.description,
        coverUrl: input.coverUrl,
        priceCents: input.priceCents,
        currency: input.currency,
        visibility: 'listed',
        salesChannel: 'any',
        deliveryMethod: 'pickup',
        published: false,
        accessItems: input.accessItems,
        legacyId: null,
        createdAt: '2026-07-12T11:00:00.000Z',
      };
      created.push(product);
      products = [...products, product];
      return HttpResponse.json({ ok: true, data: { product } });
    }),
    http.post('/api/products/delete', async ({ request }) => {
      expect(await request.json()).toEqual({ productId: 'draft-1' });
      products = products.filter((product) => product.id !== 'draft-1');
      return HttpResponse.json({ ok: true, data: { deleted: true } });
    }),
    http.post('/api/products/update', async ({ request }) => {
      const body: unknown = await request.json();
      updateInputs.push(body);
      const input = updateProductInputSchema.parse(body);
      const existing = products.find((candidate) => candidate.id === input.id);
      if (existing === undefined) return HttpResponse.json({ ok: false }, { status: 404 });
      const product: Product = {
        ...existing,
        visibility: input.visibility ?? existing.visibility,
        salesChannel: input.salesChannel ?? existing.salesChannel,
        title: input.title ?? existing.title,
        description: input.description ?? existing.description,
        coverUrl: input.coverUrl === undefined ? existing.coverUrl : input.coverUrl,
        ...(input.images === undefined ? {} : { images: input.images }),
      };
      updatedProduct = product;
      products = products.map((candidate) => candidate.id === product.id ? product : candidate);
      return HttpResponse.json({ ok: true, data: { product } });
    }),
    http.get('/api/products/:productId/prices', () =>
      HttpResponse.json({ ok: true, data: { prices } }),
    ),
    http.get('/api/products/:productId/stock', () =>
      HttpResponse.json({ ok: true, data: { stock: null } }),
    ),
    http.get('/api/products/:productId/downloads', () =>
      HttpResponse.json({ ok: true, data: { assets, personalisationMaxBytes: 20 * 1024 * 1024 } }),
    ),
    http.get('/api/spaces/staff', () =>
      HttpResponse.json({ ok: true, data: { spaces: seededSpaces } }),
    ),
    http.post('/api/products/:productId/downloads/upload', () =>
      HttpResponse.json({
        ok: true,
        data: {
          asset: {
            id: 'asset-1',
            lineageId: 'asset-1',
            versionNumber: 1,
            versionNote: null,
            supersededAt: null,
            productId: 'download-1',
            fileName: 'workbook.pdf',
            contentType: 'application/pdf',
            sizeBytes: 7,
            status: 'pending',
            createdAt: '2026-07-12T12:00:00.000Z',
            personalisationSizeExceeded: false,
          },
          upload: {
            url: 'https://storage.example.test/product-download',
            headers: { 'content-type': 'application/pdf' },
            expiresAt: '2026-07-12T12:15:00.000Z',
          },
        },
      }),
    ),
    http.put('https://storage.example.test/product-download', () => {
      directUploadCalled = true;
      return new HttpResponse(null, { status: 200 });
    }),
    http.post('/api/products/:productId/downloads/:assetId/complete', () => {
      const asset: ProductDownloadAssetMetadata = {
        id: 'asset-1',
        lineageId: 'asset-1',
        versionNumber: 1,
        versionNote: null,
        supersededAt: null,
        productId: 'download-1',
        fileName: 'workbook.pdf',
        contentType: 'application/pdf',
        sizeBytes: 7,
        status: 'ready',
        createdAt: '2026-07-12T12:00:00.000Z',
        personalisationSizeExceeded: false,
      };
      assets = [asset];
      return HttpResponse.json({ ok: true, data: { asset } });
    }),
    http.delete('/api/products/:productId/downloads/:assetId', ({ params }) => {
      const assetId = String(params['assetId']);
      assets = assets.filter((asset) => asset.id !== assetId);
      return HttpResponse.json({ ok: true, data: { deleted: true } });
    }),
    http.post('/api/products/prices', async ({ request }) => {
      const body = await request.json();
      const parsed = typeof body === 'object' && body !== null ? body : {};
      const price: ProductPrice = {
        id: 'price-1',
        tenantId: 't1',
        productId: 'draft-1',
        kind: 'one_time',
        interval: null,
        amountCents: 'amountCents' in parsed && typeof parsed.amountCents === 'number' ? parsed.amountCents : 0,
        currency: 'PLN',
        active: true,
        createdAt: '2026-07-12T12:00:00.000Z',
      };
      prices = [price];
      return HttpResponse.json({ ok: true, data: { price } });
    }),
    http.post('/api/products/prices/deactivate', () => {
      const existing = prices[0];
      if (existing === undefined) return HttpResponse.json({ ok: false }, { status: 404 });
      const price: ProductPrice = { ...existing, active: false };
      prices = [price];
      return HttpResponse.json({ ok: true, data: { price } });
    }),
    http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [] } })),
    http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [] } })),
    http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
    http.get('/api/marketing/consent-definitions', () =>
      HttpResponse.json({ ok: true, data: { definitions: seededConsents } }),
    ),
    http.post('/api/products/publish', () => {
      const draft = products.find((candidate) => !candidate.published);
      if (!draft) return HttpResponse.json({ ok: false }, { status: 404 });
      const product = {
        ...draft,
        published: true,
      };
      products = products.map((candidate) => (candidate.id === product.id ? product : candidate));
      return HttpResponse.json({ ok: true, data: { product } });
    }),
    http.post('/api/products/unpublish', () => {
      const published = products.find((candidate) => candidate.published);
      if (!published) return HttpResponse.json({ ok: false }, { status: 404 });
      const product = { ...published, published: false };
      products = products.map((candidate) => candidate.id === product.id ? product : candidate);
      return HttpResponse.json({ ok: true, data: { product } });
    }),
  );

  let showEditedProduct: (product: Product) => void = () => undefined;
  const EditedProduct = () => {
    const [shown, setShown] = useState<{ product: Product; dataUpdatedAt: number } | null>(null);
    useEffect(() => {
      showEditedProduct = (product) => setShown((current) => ({ product, dataUpdatedAt: (current?.dataUpdatedAt ?? 0) + 1 }));
    }, []);
    const product = shown?.product ?? created.at(-1) ?? products[0];
    return product === undefined ? null : <ProductEditorPage product={product} productsDataUpdatedAt={shown?.dataUpdatedAt ?? 0} />;
  };

  const rootRoute = createRootRoute();
  const listRoute = createRoute({ getParentRoute: () => rootRoute, path: '/panel/products', component: ProductsPanel });
  const createRoutePage = createRoute({ getParentRoute: () => rootRoute, path: '/panel/products/new', component: ProductCreatePage });
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/products/$productId',
    component: EditedProduct,
  });
  const queriedDetailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/products/queried/$productId',
    component: PanelProductDetailRoute,
  });
  const salesLinksRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/products/sales-links',
    component: () => <PanelContextProvider value={{ tenant: { id: 't1', slug: 'workspace', name: 'Workspace', staffRole: 'owner', memberId: null }, email: 'owner@example.test', emailVerified: true }}><SalesLinksPanel /></PanelContextProvider>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([listRoute, createRoutePage, detailRoute, queriedDetailRoute, salesLinksRoute]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  await router.load();
  return {
    ...renderWithProviders(<RouterProvider router={router} />),
    router,
    created,
    directUploadCalled: () => directUploadCalled,
    updatedProduct: () => updatedProduct,
    updateInputs,
    changeEditedProductElsewhere: (product: Product) => {
      products = products.map((candidate) => candidate.id === product.id ? product : candidate);
      act(() => showEditedProduct(product));
    },
  };
};

describe('ProductsPanel', { timeout: 30000 }, () => {
  it('retains the access draft until the refreshed product arrives', async () => {
    const base = initialProducts[0];
    if (base === undefined) throw new Error('Missing fixture');
    await renderProductsPanel([], '/panel/products/queried/draft-1');
    const editor = await screen.findByTestId('access-editor-draft-1');
    await userEvent.click(await within(editor).findByRole('button', { name: en.common.remove }));
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let fetching = false;
    let posts = 0;
    server.use(
      http.post('/api/products/access-items', () => { posts += 1; return HttpResponse.json({ ok: true, data: { product: { ...base, accessItems: [] } } }); }),
      http.get('/api/products', async () => { fetching = true; await held; return HttpResponse.json({ ok: true, data: { products: [{ ...base, accessItems: [] }], stock: [] } }); }),
    );
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    await waitFor(() => expect(fetching).toBe(true));
    const itemsDuringRefetch = within(editor).queryAllByTestId('access-item').length;
    const saveDuringRefetch = within(screen.getByTestId('editor-save-bar')).getByRole('button', { name: (label) => label === en.studioEditor.save || label === en.common.loading });
    const discardDuringRefetch = screen.getByRole('button', { name: en.studioEditor.discard });
    const saveDisabled = saveDuringRefetch.hasAttribute('disabled');
    const discardDisabled = discardDuringRefetch.hasAttribute('disabled');
    fireEvent.click(saveDuringRefetch);
    release();
    await waitFor(() => expect(screen.queryByTestId('editor-save-bar')).not.toBeInTheDocument());
    expect(saveDisabled).toBe(true);
    expect(discardDisabled).toBe(true);
    expect(posts).toBe(1);
    expect(itemsDuringRefetch).toBe(0);
    expect(within(editor).queryByTestId('access-item')).not.toBeInTheDocument();
  });

  it('guards a consent selection undone while its saved product is refreshing', async () => {
    const base = initialProducts[0];
    if (base === undefined) throw new Error('Missing fixture');
    const rendered = await renderProductsPanel([], '/panel/products/queried/draft-1', initialProducts, initialPrices, [], [], [], [{
      id: 'newsletter', tenantId: 't1', key: 'newsletter', kind: 'optional_marketing', channel: 'email', doubleOptIn: false,
      documentRef: { mode: 'url', url: 'https://example.test/privacy' }, status: 'active', createdAt: base.createdAt, updatedAt: base.createdAt,
    }]);
    const consents = await screen.findByRole('combobox', { name: en.products.checkoutConsentsLabel });
    await waitFor(() => expect(consents).not.toHaveAttribute('aria-disabled', 'true'));
    await userEvent.click(consents);
    await userEvent.click(await screen.findByRole('option', { name: 'newsletter' }));
    await userEvent.keyboard('{Escape}');
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let refreshing = false;
    const requests: unknown[] = [];
    server.use(
      http.post('/api/products/access-items', async ({ request }) => {
        requests.push(await request.json());
        return HttpResponse.json({ ok: true, data: { product: { ...base, checkoutConsentDefinitionIds: ['newsletter'] } } });
      }),
      http.get('/api/products', async () => { refreshing = true; await held; return HttpResponse.json({ ok: true, data: { products: [{ ...base, checkoutConsentDefinitionIds: ['newsletter'] }], stock: [] } }); }),
    );
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    await waitFor(() => expect(refreshing).toBe(true));
    await userEvent.click(consents);
    await userEvent.click(await screen.findByRole('option', { name: 'newsletter' }));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('link', { name: en.products.allProducts }));
    const protectedDuringRefresh = screen.queryByRole('dialog') !== null;
    const stayedDuringRefresh = rendered.router.state.location.pathname;
    release();
    await waitFor(() => expect(rendered.queryClient.isMutating()).toBe(0));
    expect(protectedDuringRefresh).toBe(true);
    expect(stayedDuringRefresh).toBe('/panel/products/queried/draft-1');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.studioEditor.stay }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(consents).not.toHaveTextContent('newsletter');
    expect(screen.getByTestId('editor-save-bar')).toBeVisible();
    expect(rendered.updateInputs).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    await waitFor(() => expect(requests).toEqual([
      { id: base.id, accessItems: base.accessItems, checkoutConsentDefinitionIds: ['newsletter'] },
      { id: base.id, accessItems: base.accessItems, checkoutConsentDefinitionIds: [] },
    ]));
    await waitFor(() => expect(screen.queryByTestId('editor-save-bar')).not.toBeInTheDocument());
  });

  it('sends no checkout consents in an access-only save', async () => {
    const base = initialProducts[0];
    if (base === undefined) throw new Error('Missing fixture');
    await renderProductsPanel([], '/panel/products/draft-1');
    const editor = await screen.findByTestId('access-editor-draft-1');
    await userEvent.click(await within(editor).findByRole('button', { name: en.common.remove }));
    const requests: unknown[] = [];
    server.use(http.post('/api/products/access-items', async ({ request }) => {
      requests.push(await request.json());
      return HttpResponse.json({ ok: true, data: { product: { ...base, accessItems: [] } } });
    }));
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toEqual({ id: base.id, accessItems: [] });
  });

  it.each(['discard', 'retry'])('clears a rejected access-only save from both sections on %s', async (choice) => {
    await renderProductsPanel([], '/panel/products/draft-1');
    const editor = await screen.findByTestId('access-editor-draft-1');
    await userEvent.click(await within(editor).findByRole('button', { name: en.common.remove }));
    server.use(http.post('/api/products/access-items', () => HttpResponse.json({ ok: false, error: { code: 'forbidden', message: 'Access denied' } }, { status: 403 })));
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    const section = editor.parentElement;
    if (section === null) throw new Error('Missing access section');
    expect(await within(section).findByRole('alert')).toHaveTextContent(en.studioEditor.partial({ done: 0, total: 1, section: en.access.heading }));
    expect(within(section).getByRole('alert')).toHaveTextContent(en.errors.messageForbidden);
    const consents = screen.getByRole('heading', { name: en.products.checkoutConsentsHeading }).parentElement;
    if (consents === null) throw new Error('Missing consent section');
    expect(within(consents).queryByRole('alert')).not.toBeInTheDocument();
    if (choice === 'discard') {
      await userEvent.click(screen.getByRole('button', { name: en.studioEditor.discard }));
      await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.studioEditor.discard }));
      await waitFor(() => expect(screen.queryByTestId('editor-save-bar')).not.toBeInTheDocument());
    } else {
      fireEvent.change(screen.getByLabelText(en.products.titleLabel), { target: { value: 'Changed title' } });
      server.use(http.post('/api/products/update', () => HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Save failed' } }, { status: 500 })));
      await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
      await screen.findByText(en.studioEditor.partial({ done: 0, total: 2, section: en.products.detailsHeading }));
    }
    expect(within(section).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(consents).queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([false, true])('does not make VAT a publication prerequisite or show published-product blockers: %s', async (published) => {
    const base = initialProducts[0];
    if (base === undefined) throw new Error('Missing fixture');
    await renderProductsPanel([], '/panel/products/draft-1', [{ ...base, vatRate: null, published, accessItems: published ? [] : base.accessItems }], published ? [] : initialPrices);
    expect(screen.queryByText(en.studioEditor.vatMissing)).not.toBeInTheDocument();
    if (published) {
      expect(screen.queryByText(en.products.publishNeedsDelivery)).not.toBeInTheDocument();
      expect(screen.queryByText(en.products.publishNeedsActivePrice)).not.toBeInTheDocument();
    } else await waitFor(() => expect(screen.getByRole('button', { name: en.products.publish })).toBeEnabled());
  });
  it.each(['save', 'discard'])('guards access changes before publishing or leaving: %s', async (choice) => {
    const base = initialProducts[0];
    if (base === undefined) throw new Error('Missing fixture');
    const rendered = await renderProductsPanel([], '/panel/products/draft-1');
    const course = { id: 'c2', tenantId: 't1', name: 'Course B', description: '', imageUrl: null, moduleOrder: [], publiclyVisible: false, legacyId: null, createdAt: base.createdAt };
    server.use(http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course] } })));
    await screen.findByRole('combobox', { name: en.access.courseLabel });
    await act(() => rendered.queryClient.invalidateQueries(actions.courses));
    await userEvent.click(await screen.findByRole('button', { name: en.common.remove }));
    await userEvent.click(screen.getByRole('combobox', { name: en.access.courseLabel }));
    await userEvent.click(await screen.findByRole('option', { name: 'Course B' }));
    await userEvent.click(screen.getByRole('button', { name: en.access.addFullCourse }));
    expect(screen.getByRole('button', { name: en.products.publish })).toBeDisabled();
    const requests: unknown[] = [];
    server.use(http.post('/api/products/access-items', async ({ request }) => {
      requests.push(await request.json());
      return HttpResponse.json({ ok: true, data: { product: { ...base, accessItems: [{ level: 'course', courseId: 'c2' }] } } });
    }));
    await userEvent.click(screen.getByRole('link', { name: en.products.allProducts }));
    const dialog = await screen.findByRole('dialog');
    expect(rendered.router.state.location.pathname).toBe('/panel/products/draft-1');
    await userEvent.click(within(dialog).getByRole('button', { name: choice === 'save' ? en.studioEditor.saveAndLeave : en.studioEditor.discard }));
    await waitFor(() => expect(rendered.router.state.location.pathname).toBe('/panel/products'));
    expect(requests).toEqual(choice === 'save' ? [expect.objectContaining({ accessItems: [{ level: 'course', courseId: 'c2' }] })] : []);
  });

  it('hands a clean product-prefilled URL to the sales-link editor and clears both query fields on cancel', async () => {
    const base = initialProducts[0];
    if (base === undefined) throw new Error('Missing product fixture');
    server.use(http.get('/api/sales-links', () => HttpResponse.json({ ok: true, data: { salesLinks: [] } })));
    const { router } = await renderProductsPanel([], '/panel/products/draft-1', [{ ...base, published: true, salesChannel: 'sales_links_only' }]);
    const link = await screen.findByRole('link', { name: en.studioEditor.createSalesLink });
    expect(link).toHaveAttribute('href', '/panel/products/sales-links?new=1&product=draft-1');
    await userEvent.click(link);
    const editor = await screen.findByTestId('sales-link-editor');
    expect(within(editor).getByText('1. Draft Course')).toBeInTheDocument();
    await userEvent.click(within(editor).getByRole('button', { name: en.common.cancel }));
    await waitFor(() => expect(screen.queryByTestId('sales-link-editor')).not.toBeInTheDocument());
    expect(router.state.location.searchStr).toBe('');
  });

  it.each([
    ['shares the Studio host', false],
    ['runs on its own host', true],
  ] as const)('offers the test purchase link in the editor only where Checkout %s', async (_label, shown) => {
    const base = initialProducts[0];
    if (base === undefined) throw new Error('Missing product fixture');
    let surfacesRead = false;
    server.use(http.get('/api/public/surfaces', () => {
      surfacesRead = true;
      const origin = window.location.origin;
      return HttpResponse.json({ ok: true, data: { surfaces: ['studio'], origins: { studio: origin, member: origin, storefront: origin, checkout: shown ? 'https://pay.example.net' : origin } } });
    }));
    await renderProductsPanel([], '/panel/products/draft-1', [{ ...base, published: true, salesChannel: 'any' }]);
    expect(await screen.findByRole('group', { name: en.studioEditor.share })).toBeVisible();
    await waitFor(() => expect(surfacesRead).toBe(true));
    if (shown) expect(await screen.findByTestId('studio-test-purchase')).toBeEnabled();
    else await waitFor(() => expect(screen.queryByTestId('studio-test-purchase')).not.toBeInTheDocument());
  });

  it.each(['any', 'sales_links_only'] as const)('uses the saved %s sales channel for the next step while a channel edit is unsaved', async (salesChannel) => {
    const base = initialProducts[0];
    if (base === undefined) throw new Error('Missing product fixture');
    await renderProductsPanel([], '/panel/products/draft-1', [{ ...base, published: true, salesChannel }]);
    await userEvent.click(await screen.findByRole('combobox', { name: en.products.salesChannelLabel }));
    await userEvent.click(screen.getByRole('option', { name: salesChannel === 'any' ? en.products.salesChannelSalesLinksOnly : en.products.salesChannelAny }));
    if (salesChannel === 'sales_links_only') expect(screen.getByRole('link', { name: en.studioEditor.createSalesLink })).toHaveAttribute('href', '/panel/products/sales-links?new=1&product=draft-1');
    else {
      expect(screen.queryByRole('link', { name: en.studioEditor.createSalesLink })).not.toBeInTheDocument();
      expect(screen.getByRole('group', { name: en.studioEditor.share })).toHaveTextContent(`${window.location.origin}/checkout/draft-1`);
    }
  });

  it.each(['search', 'filter', 'page', 'delete', 'refresh'] as const)('drops hidden or removed product selections after %s changes', async (change) => {
    const base = initialProducts[0];
    if (base === undefined) throw new Error('Missing product fixture');
    const products = [base, ...Array.from({ length: 25 }, (_, index) => ({ ...base, id: `other-${index}`, slug: `other-${index}`, title: `Other ${index}` }))];
    const { queryClient } = await renderProductsPanel([], '/panel/products', products);
    await userEvent.click(await screen.findByRole('checkbox', { name: `${en.studioEditor.select}: Draft Course` }));
    expect(screen.getByTestId('product-bulk-actions')).toHaveTextContent(en.studioEditor.selected({ count: 1 }));
    if (change === 'search') await userEvent.type(screen.getByRole('searchbox', { name: en.products.searchPlaceholder }), 'Other');
    else if (change === 'filter') await userEvent.click(within(screen.getByRole('group', { name: en.products.statusFilterAria })).getByRole('button', { name: (name) => name.startsWith(en.products.filterPublished) }));
    else if (change === 'page') await userEvent.click(screen.getByRole('button', { name: en.pagination.nextPage }));
    else if (change === 'delete') {
      await userEvent.click(screen.getByRole('button', { name: `${en.studioEditor.more}: Draft Course` }));
      await userEvent.click(await screen.findByRole('menuitem', { name: en.products.deleteDraft }));
      await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.products.deleteDraft }));
      await waitFor(() => expect(screen.queryByRole('checkbox', { name: `${en.studioEditor.select}: Draft Course` })).not.toBeInTheDocument());
    } else act(() => { queryClient.setQueryData(actions.products.queryKey, { products: products.slice(1), stock: [] }); });
    await waitFor(() => expect(screen.queryByTestId('product-bulk-actions')).not.toBeInTheDocument());
    if (change === 'search') {
      await userEvent.clear(screen.getByRole('searchbox', { name: en.products.searchPlaceholder }));
      expect(await screen.findByRole('checkbox', { name: `${en.studioEditor.select}: Draft Course` })).not.toBeChecked();
    }
  });
  const openDeleteDraft = async (entry: string) => {
    if (entry === '/panel/products') {
      await userEvent.click(await screen.findByRole('button', { name: `${en.studioEditor.more}: Draft Course` }));
      await userEvent.click(await screen.findByRole('menuitem', { name: en.products.deleteDraft }));
    } else {
      await userEvent.click(await screen.findByRole('button', { name: en.products.deleteDraft }));
    }
    await screen.findByRole('dialog');
  };

  it.each(['/panel/products', '/panel/products/draft-1'])('deletes a draft after confirmation from %s', async (entry) => {
    const { router } = await renderProductsPanel([], entry);
    await openDeleteDraft(entry);
    expect(screen.getByText(en.products.deleteDraftBody)).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.common.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    if (entry === '/panel/products') expect(screen.getByRole('button', { name: `${en.studioEditor.more}: Draft Course` })).toHaveFocus();
    await openDeleteDraft(entry);
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.products.deleteDraft }));
    expect(await screen.findByText(en.products.empty)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/panel/products');
    expect(screen.queryByRole('button', { name: en.products.deleteDraft })).not.toBeInTheDocument();
  });

  it.each(['/panel/products', '/panel/products/draft-1'])('shows an order-reference refusal from %s', async (entry) => {
    const { router } = await renderProductsPanel([], entry);
    server.use(http.post('/api/products/delete', () => HttpResponse.json({
      ok: false,
      error: { code: 'validation', message: 'This product has orders and cannot be deleted', details: { productDraftRefusal: 'orders' } },
    }, { status: 400 })));

    await openDeleteDraft(entry);
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.products.deleteDraft }));

    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(en.errors.messageValidation);
    expect(router.state.location.pathname).toBe(entry);
    expect(screen.getAllByText('Draft Course').length).toBeGreaterThan(0);
  });

  it.each(['/panel/products', '/panel/products/draft-1'])('does not offer draft deletion for a published product from %s', async (entry) => {
    await renderProductsPanel([], entry, initialProducts.map((product) => ({ ...product, published: true })));
    expect((await screen.findAllByText('Draft Course')).length).toBeGreaterThan(0);
    if (entry === '/panel/products') {
      await userEvent.click(screen.getByRole('button', { name: `${en.studioEditor.more}: Draft Course` }));
      expect(await screen.findByRole('menuitem', { name: en.products.unpublish })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: en.products.deleteDraft })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: en.products.deleteDraft })).not.toBeInTheDocument();
  });

  it('lists products and publishes a draft after confirmation', async () => {
    await renderProductsPanel();

    expect((await screen.findAllByText('Draft Course')).length).toBeGreaterThan(0);

    await openRowMenu();
    await waitFor(() => expect(screen.getByRole('menuitem', { name: en.products.publish })).not.toHaveAttribute('aria-disabled', 'true'));
    await userEvent.click(screen.getByRole('menuitem', { name: en.products.publish }));
    expect(await screen.findByText(en.products.publishConfirmIntro)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: en.products.publishPublicUrl })).toHaveTextContent(
      `${window.location.origin}/checkout/draft-1`,
    );
    expect(within(screen.getByRole('dialog')).getByText(/25\.00/u)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.products.publishConfirm }));

    await waitFor(() => {
      expect(within(screen.getByTestId('product-row')).getByText(en.products.published)).toBeInTheDocument();
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('opens product creation from the list and continues at the price editor', async () => {
    const user = userEvent.setup();
    await renderProductsPanel();
    await user.click(await screen.findByRole('link', { name: en.products.create }));
    await user.click(await screen.findByLabelText(en.products.titleLabel));
    await user.paste('New Workshop');
    await user.click(screen.getByLabelText(en.common.description));
    await user.paste('Hands-on session');
    await user.click(screen.getByRole('button', { name: en.products.create }));

    expect(await screen.findByRole('heading', { name: 'New Workshop', level: 1 })).toBeInTheDocument();
    expect(screen.getByTestId('prices-section')).toBeInTheDocument();
  });

  it.each(PRODUCT_TYPES)('creates a %s product from the panel', async (type) => {
    const user = userEvent.setup();
    const { created } = await renderProductsPanel([], '/panel/products/new');

    await user.click(await screen.findByRole('combobox', { name: en.products.typeLabel }));
    await user.click(screen.getByRole('option', { name: productTypeLabel(type, en) }));
    await user.type(screen.getByLabelText(en.products.titleLabel), 'Creator Club');
    await user.click(screen.getByLabelText(en.products.coverUrlLabel));
    await user.paste('https://cdn.test/cover.jpg');
    expect(screen.getByTestId('product-cover-preview')).toHaveAttribute('src', 'https://cdn.test/cover.jpg');
    await user.click(screen.getByLabelText(en.common.description));
    await user.paste('<strong>Members only</strong>');
    await user.click(screen.getByRole('button', { name: en.products.create }));

    expect(await screen.findByRole('heading', { name: 'Creator Club', level: 1 })).toBeInTheDocument();
    expect(created).toEqual([
      expect.objectContaining({
        type,
        slug: 'creator-club',
        title: 'Creator Club',
        description: '<strong>Members only</strong>',
        coverUrl: 'https://cdn.test/cover.jpg',
      }),
    ]);
  });

  it('starts stock tracking right after creating a physical product', async () => {
    const user = userEvent.setup();
    const enabled: unknown[] = [];
    await renderProductsPanel([], '/panel/products/new');
    server.use(http.post('/api/products/stock/enable', async ({ request }) => {
      enabled.push(await request.json());
      return HttpResponse.json({ ok: true, data: { stock: { productId: 'product-2', onHand: 5, reserved: 0, available: 5, lowStockThreshold: null, lowStockNotifiedAt: null, low: false, soldOut: false, updatedAt: '2026-07-12T11:00:00.000Z' } } });
    }));

    await user.click(await screen.findByRole('combobox', { name: en.products.typeLabel }));
    await user.click(screen.getByRole('option', { name: productTypeLabel('physical', en) }));
    await user.click(screen.getByLabelText(en.products.titleLabel));
    await user.paste('Printed poster');
    await user.click(screen.getByRole('switch', { name: en.products.stockTrack }));
    expect(screen.getByRole('button', { name: en.products.create })).toBeDisabled();
    await user.type(screen.getByTestId('stock-on-hand-input'), '5');
    await user.click(screen.getByRole('button', { name: en.products.create }));

    expect(await screen.findByRole('heading', { name: 'Printed poster', level: 1 })).toBeInTheDocument();
    expect(enabled).toEqual([{ productId: 'product-2', onHand: 5, lowStockThreshold: null }]);
    expect(await screen.findByTestId('product-stock-section')).toBeInTheDocument();
  });

  it('stays on the create page with an error when stock tracking fails after creating a physical product', async () => {
    const user = userEvent.setup();
    const { router, created } = await renderProductsPanel([], '/panel/products/new');
    server.use(http.post('/api/products/stock/enable', () =>
      HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Stock storage unavailable' } }, { status: 500 })));

    await user.click(await screen.findByRole('combobox', { name: en.products.typeLabel }));
    await user.click(screen.getByRole('option', { name: productTypeLabel('physical', en) }));
    await user.click(screen.getByLabelText(en.products.titleLabel));
    await user.paste('Printed poster');
    await user.click(screen.getByRole('switch', { name: en.products.stockTrack }));
    await user.type(screen.getByTestId('stock-on-hand-input'), '5');
    await user.click(screen.getByRole('button', { name: en.products.create }));

    const alert = await screen.findByTestId('product-stock-enable-error');
    expect(alert).toHaveTextContent(en.products.stockEnableAfterCreateFailed);
    expect(alert).toHaveTextContent(en.errors.messageInternal);
    expect(router.state.location.pathname).toBe('/panel/products/new');
    expect(screen.getByRole('button', { name: en.products.create })).toBeDisabled();
    expect(created).toHaveLength(1);

    await user.click(within(alert).getByRole('button', { name: en.products.stockOpenProduct }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/panel/products/product-2'));
    expect(await screen.findByText(en.products.stockNotTracked)).toBeInTheDocument();
  });

  it('shows the stock column only for tracked products in the list', async () => {
    const poster: Product = {
      id: 'poster', tenantId: 't1', type: 'physical', deliveryMethod: 'pickup', slug: 'poster', title: 'Poster', description: '', coverUrl: null,
      priceCents: 4900, currency: 'PLN', visibility: 'listed', salesChannel: 'any', published: true, accessItems: [], legacyId: null, createdAt: '2026-07-12T09:00:00.000Z',
    };
    const stock: ProductStock = { productId: 'poster', onHand: 12, reserved: 1, available: 11, lowStockThreshold: null, lowStockNotifiedAt: null, low: false, soldOut: false, updatedAt: '2026-07-12T10:00:00.000Z' };
    await renderProductsPanel([], '/panel/products', [...initialProducts, poster], initialPrices, [], [], [stock]);
    expect(await screen.findByTestId('product-stock-poster')).toHaveTextContent('12 · 1 reserved');
    expect(screen.queryByTestId('product-stock-draft-1')).not.toBeInTheDocument();
  });

  it('continues the onboarding product flow at the price editor', async () => {
    const user = userEvent.setup();
    const { router } = await renderProductsPanel([], '/panel/products/new#prices');

    await user.click(await screen.findByLabelText(en.products.titleLabel));
    await user.paste('Priced Workshop');
    await user.click(screen.getByRole('button', { name: en.products.create }));

    expect(await screen.findByTestId('prices-section')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/panel/products/product-2');
    expect(router.state.location.hash).toBe('prices');
  });

  it('shows a duplicate slug error on the slug field', async () => {
    await renderProductsPanel([], '/panel/products/new');
    server.use(
      http.post('/api/products', () => HttpResponse.json({
        ok: false,
        error: { code: 'slug_reserved', message: 'Product slug already exists' },
      }, { status: 422 })),
    );

    await userEvent.type(await screen.findByLabelText(en.products.titleLabel), 'Draft Course');
    await userEvent.click(screen.getByRole('button', { name: en.products.create }));

    expect(await screen.findByText(en.errors.messageSlugReservedGeneric)).toBeInTheDocument();
    expect(screen.getByLabelText(en.products.slugLabel)).toHaveAccessibleDescription(
      en.errors.messageSlugReservedGeneric,
    );
  });

  it('locks membership prices to recurring in the editor', async () => {
    const baseProduct = initialProducts[0];
    if (baseProduct === undefined) throw new Error('Expected the base product fixture');
    const membership: Product = {
      ...baseProduct,
      id: 'membership-1',
      type: 'membership',
      slug: 'creator-club',
      title: 'Creator Club',
    };
    await renderProductsPanel([], '/panel/products/membership-1', [membership]);

    expect(await screen.findByText(en.products.membershipPricesDescription)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: en.products.kindLabel })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByRole('combobox', { name: en.products.kindLabel })).toHaveTextContent(
      en.products.recurring,
    );
    expect(screen.getByRole('combobox', { name: en.products.intervalLabel })).toBeInTheDocument();
  });

  it('lists a price row per currency with currency hints and warns only about a duplicate active currency', async () => {
    const pln: ProductPrice = { id: 'price-pln', tenantId: 't1', productId: 'draft-1', kind: 'one_time', interval: null, amountCents: 2500, currency: 'PLN', active: true, createdAt: '2026-07-12T10:00:00.000Z' };
    const eur: ProductPrice = { ...pln, id: 'price-eur', amountCents: 600, currency: 'EUR' };
    await renderProductsPanel([], '/panel/products/draft-1', initialProducts, [pln, eur]);
    const section = await screen.findByTestId('prices-section');
    expect(await within(section).findAllByTestId('price-row')).toHaveLength(2);
    expect(within(section).getByText(en.products.multiCurrencyPricesDescription)).toBeInTheDocument();
    expect(within(section).getByText(en.products.invoiceCurrencyLimitation)).toBeInTheDocument();
    expect(within(section).getByText(en.products.deliveryFeeCurrencyLimitation)).toBeInTheDocument();
    expect(within(section).queryByText(en.products.duplicateCurrencyPriceWarning)).not.toBeInTheDocument();
  });

  it('warns when two active one-time prices share a currency', async () => {
    const eur: ProductPrice = { id: 'price-eur', tenantId: 't1', productId: 'draft-1', kind: 'one_time', interval: null, amountCents: 600, currency: 'EUR', active: true, createdAt: '2026-07-12T10:00:00.000Z' };
    await renderProductsPanel([], '/panel/products/draft-1', initialProducts, [eur, { ...eur, id: 'price-eur-2', amountCents: 700 }, { ...eur, id: 'price-eur-old', active: false }]);
    expect(await screen.findByText(en.products.duplicateCurrencyPriceWarning)).toBeInTheDocument();
  });

  it('uploads an asset directly from a digital-download product editor', async () => {
    const baseProduct = initialProducts[0];
    if (baseProduct === undefined) throw new Error('Expected the base product fixture');
    const download: Product = {
      ...baseProduct,
      id: 'download-1',
      type: 'digital_download',
      slug: 'creator-workbook',
      title: 'Creator workbook',
    };
    const rendered = await renderProductsPanel([], '/panel/products/download-1', [download]);

    const input = await screen.findByLabelText(en.products.downloadFileInput);
    await userEvent.upload(input, new File(['content'], 'workbook.pdf', { type: 'application/pdf' }));

    await waitFor(() => expect(rendered.directUploadCalled()).toBe(true));
    expect(await screen.findByText('workbook.pdf')).toBeInTheDocument();
    expect(screen.getByText(en.products.downloadStatusReady)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: en.studioEditor.gives, level: 2 })).toBeInTheDocument();
  });

  it('confirms before deleting a digital download asset', async () => {
    const baseProduct = initialProducts[0];
    if (baseProduct === undefined) throw new Error('Expected the base product fixture');
    const download: Product = {
      ...baseProduct,
      id: 'download-1',
      type: 'digital_download',
      slug: 'creator-workbook',
      title: 'Creator workbook',
    };
    const asset: ProductDownloadAssetMetadata = {
      id: 'asset-1',
      lineageId: 'asset-1',
      versionNumber: 1,
      versionNote: null,
      supersededAt: null,
      productId: download.id,
      fileName: 'workbook.pdf',
      contentType: 'application/pdf',
      sizeBytes: 7,
      status: 'ready',
      createdAt: '2026-07-12T12:00:00.000Z',
      personalisationSizeExceeded: false,
    };
    await renderProductsPanel([], '/panel/products/download-1', [download], [], [asset]);

    await userEvent.click(await screen.findByRole('button', { name: en.products.deleteDownload({ name: asset.fileName }) }));

    expect(await screen.findByText(en.products.deleteDownloadConfirmTitle)).toBeInTheDocument();
    expect(screen.getByText(en.products.deleteDownloadConfirmBody({ name: asset.fileName }))).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('product-download-delete-confirm'));

    await waitFor(() => expect(screen.queryByText(asset.fileName)).not.toBeInTheDocument());
  });

  it('shows when a download file is above the copy identifier size limit', async () => {
    const baseProduct = initialProducts[0];
    if (baseProduct === undefined) throw new Error('Expected the base product fixture');
    const download: Product = {
      ...baseProduct,
      id: 'download-1',
      type: 'digital_download',
      slug: 'creator-workbook',
      title: 'Creator workbook',
    };
    const largeAsset: ProductDownloadAssetMetadata = {
      id: 'asset-1',
      lineageId: 'asset-1',
      versionNumber: 1,
      versionNote: null,
      supersededAt: null,
      productId: download.id,
      fileName: 'large-workbook.pdf',
      contentType: 'application/pdf',
      sizeBytes: 21 * 1024 * 1024,
      status: 'ready',
      createdAt: '2026-07-12T12:00:00.000Z',
      personalisationSizeExceeded: true,
    };
    const equalLimitAsset: ProductDownloadAssetMetadata = {
      ...largeAsset,
      id: 'asset-2',
      lineageId: 'asset-2',
      fileName: 'equal-limit-workbook.pdf',
      sizeBytes: 20 * 1024 * 1024,
      personalisationSizeExceeded: false,
    };
    const regularAsset: ProductDownloadAssetMetadata = {
      ...largeAsset,
      id: 'asset-3',
      lineageId: 'asset-3',
      fileName: 'regular-workbook.pdf',
      sizeBytes: 1024,
      personalisationSizeExceeded: false,
    };
    await renderProductsPanel([], '/panel/products/download-1', [download], [], [largeAsset, equalLimitAsset, regularAsset]);

    expect(await screen.findByText('large-workbook.pdf')).toBeInTheDocument();
    expect(screen.getByText('equal-limit-workbook.pdf')).toBeInTheDocument();
    expect(screen.getByText('regular-workbook.pdf')).toBeInTheDocument();
    expect(screen.getAllByText(en.products.downloadNoCopyIdentifier({ limit: '20 MB' }))).toHaveLength(1);
  });

  it('shows the product type of every listed product', async () => {
    await renderProductsPanel();

    expect(await screen.findByTestId('product-type-draft-1')).toHaveTextContent(en.products.typeCourse);
  });

  it('filters the list by product type', async () => {
    const base = initialProducts[0];
    if (base === undefined) throw new Error('Expected the base product fixture');
    await renderProductsPanel([], '/panel/products', [base, { ...base, id: 'club-1', slug: 'club', title: 'Creator Club', type: 'membership' }]);

    await userEvent.click(await screen.findByRole('combobox', { name: en.products.typeLabel }));
    await userEvent.click(screen.getByRole('option', { name: productTypeLabel('membership', en) }));

    expect(await screen.findByRole('link', { name: 'Creator Club' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Draft Course' })).not.toBeInTheDocument());
  });

  it('shows publish blockers for missing delivery and an inactive price', async () => {
    const product = initialProducts[0];
    if (product === undefined) throw new Error('Expected the base product fixture');
    await renderProductsPanel([], '/panel/products', [{ ...product, accessItems: [] }], []);

    await openRowMenu();
    expect(await screen.findByRole('menuitem', { name: en.products.publish })).toHaveAttribute('aria-disabled', 'true');
    expect(await screen.findByText(en.products.publishNeedsDelivery)).toBeInTheDocument();
    expect(await screen.findByText(en.products.publishNeedsActivePrice)).toBeInTheDocument();
  });

  it('allows publishing a digital product delivered by a ready download', async () => {
    const baseProduct = initialProducts[0];
    const basePrice = initialPrices[0];
    if (baseProduct === undefined || basePrice === undefined) throw new Error('Expected base product fixtures');
    const product: Product = {
      ...baseProduct,
      id: 'download-1',
      type: 'digital_download',
      slug: 'workbook',
      accessItems: [],
    };
    const price: ProductPrice = { ...basePrice, id: 'price-download-1', productId: product.id };
    const asset: ProductDownloadAssetMetadata = {
      id: 'asset-1',
      lineageId: 'asset-1',
      versionNumber: 1,
      versionNote: null,
      supersededAt: null,
      productId: product.id,
      fileName: 'workbook.pdf',
      contentType: 'application/pdf',
      sizeBytes: 7,
      status: 'ready',
      createdAt: '2026-07-12T12:00:00.000Z',
      personalisationSizeExceeded: false,
    };
    await renderProductsPanel([], '/panel/products', [product], [price], [asset]);

    await openRowMenu();
    await waitFor(() => expect(screen.getByRole('menuitem', { name: en.products.publish })).not.toHaveAttribute('aria-disabled', 'true'));
    expect(screen.queryByText(en.products.publishNeedsDelivery)).not.toBeInTheDocument();
  });

  it('allows publishing a membership delivered by a product-gated space', async () => {
    const baseProduct = initialProducts[0];
    const basePrice = initialPrices[0];
    if (baseProduct === undefined || basePrice === undefined) throw new Error('Expected base product fixtures');
    const product: Product = {
      ...baseProduct,
      id: 'membership-1',
      type: 'membership',
      slug: 'creator-club',
      accessItems: [],
    };
    const price: ProductPrice = {
      ...basePrice,
      id: 'price-membership-1',
      productId: product.id,
      kind: 'recurring',
      interval: 'month',
    };
    const space: StaffSpace = {
      id: 'space-1',
      tenantId: 't1',
      slug: 'clubhouse',
      name: 'Clubhouse',
      description: null,
      visibility: 'product',
      productIds: [product.id],
      publicReadOnly: false,
      position: 0,
      archivedAt: null,
      createdAt: '2026-07-12T12:00:00.000Z',
      stats: { posts: 0, followers: 0 },
    };
    await renderProductsPanel([], '/panel/products', [product], [price], [], [space]);

    await openRowMenu();
    await waitFor(() => expect(screen.getByRole('menuitem', { name: en.products.publish })).not.toHaveAttribute('aria-disabled', 'true'));
    expect(screen.queryByText(en.products.publishNeedsDelivery)).not.toBeInTheDocument();
  });

  it('offers a selectable checkout URL when clipboard writing fails', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('Clipboard denied')) },
    });
    await renderProductsPanel();

    await openRowMenu();
    await userEvent.click(await screen.findByRole('menuitem', { name: en.products.copyCheckoutLink }));

    expect(await screen.findByText(en.products.checkoutLinkCopyFailed)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: en.products.publishPublicUrl })).toHaveTextContent(
      `${window.location.origin}/checkout/draft-1`,
    );
    expect(screen.queryByText(en.products.checkoutLinkCopied)).not.toBeInTheDocument();
  });

  it('updates product details while keeping the slug read-only', async () => {
    const user = userEvent.setup();
    const rendered = await renderProductsPanel([], '/panel/products/draft-1');

    const visibility = await screen.findByRole('combobox', { name: en.products.visibilityLabel });
    expect(visibility).toHaveAccessibleDescription(en.products.visibilityHelper);
    await user.click(visibility);
    await user.click(screen.getByRole('option', { name: en.products.unlisted }));
    const title = await screen.findByLabelText(en.products.titleLabel);
    await user.clear(title);
    await user.click(title);
    await user.paste('Updated course offer');
    await user.clear(screen.getByLabelText(en.products.coverUrlLabel));
    await user.click(screen.getByLabelText(en.products.coverUrlLabel));
    await user.paste('https://cdn.test/new-cover.jpg');
    expect(screen.getByLabelText(en.products.slugLabel)).toHaveAttribute('readonly');
    expect(screen.getByLabelText(en.products.slugLabel)).toHaveAccessibleDescription(
      en.products.slugImmutableHint,
    );
    await user.click(screen.getByRole('button', { name: en.studioEditor.save }));

    expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
    expect(rendered.updatedProduct()).toMatchObject({
      visibility: 'unlisted',
      salesChannel: 'any',
      title: 'Updated course offer',
      slug: 'draft-course',
      coverUrl: 'https://cdn.test/new-cover.jpg',
    });
  });

  it('limits a product to sales links from the editor next to its visibility', async () => {
    const user = userEvent.setup();
    const rendered = await renderProductsPanel([], '/panel/products/draft-1');

    const channel = await screen.findByRole('combobox', { name: en.products.salesChannelLabel });
    expect(channel).toHaveTextContent(en.products.salesChannelAny);
    expect(channel).toHaveAccessibleDescription(en.products.salesChannelHelper);
    await user.click(channel);
    await user.click(screen.getByRole('option', { name: en.products.salesChannelSalesLinksOnly }));
    await user.click(screen.getByRole('button', { name: en.studioEditor.save }));

    expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
    expect(rendered.updatedProduct()).toMatchObject({ visibility: 'listed', salesChannel: 'sales_links_only' });
  });

  it('clears saved channel and visibility drafts before a later title-only save', async () => {
    const base = initialProducts[0];
    if (base === undefined) throw new Error('Missing fixture');
    const rendered = await renderProductsPanel([], '/panel/products/draft-1');
    await userEvent.click(await screen.findByRole('combobox', { name: en.products.salesChannelLabel }));
    await userEvent.click(screen.getByRole('option', { name: en.products.salesChannelSalesLinksOnly }));
    await userEvent.click(screen.getByRole('combobox', { name: en.products.visibilityLabel }));
    await userEvent.click(screen.getByRole('option', { name: en.products.unlisted }));
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    await screen.findByText(en.products.detailsSaved);
    rendered.changeEditedProductElsewhere({ ...base, salesChannel: 'any', visibility: 'listed' });
    expect(screen.getByRole('combobox', { name: en.products.salesChannelLabel })).toHaveTextContent(en.products.salesChannelAny);
    expect(screen.getByRole('combobox', { name: en.products.visibilityLabel })).toHaveTextContent(en.products.listed);
    await userEvent.type(screen.getByLabelText(en.products.titleLabel), ' revised');
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    await waitFor(() => expect(rendered.updateInputs).toHaveLength(2));
    expect(rendered.updateInputs[1]).not.toHaveProperty('salesChannel');
    expect(rendered.updateInputs[1]).not.toHaveProperty('visibility');
  });

  it('retains channel and visibility edits made while the preceding save is pending', async () => {
    const base = initialProducts[0];
    if (base === undefined) throw new Error('Missing fixture');
    await renderProductsPanel([], '/panel/products/draft-1');
    let release: () => void = () => undefined;
    const response = new Promise<void>((resolve) => { release = resolve; });
    let received = false;
    server.use(http.post('/api/products/update', async () => {
      received = true;
      await response;
      return HttpResponse.json({ ok: true, data: { product: { ...base, visibility: 'unlisted', salesChannel: 'sales_links_only' } } });
    }));
    await userEvent.click(await screen.findByRole('combobox', { name: en.products.salesChannelLabel }));
    await userEvent.click(screen.getByRole('option', { name: en.products.salesChannelSalesLinksOnly }));
    await userEvent.click(screen.getByRole('combobox', { name: en.products.visibilityLabel }));
    await userEvent.click(screen.getByRole('option', { name: en.products.unlisted }));
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    await waitFor(() => expect(received).toBe(true));
    await userEvent.click(screen.getByRole('combobox', { name: en.products.salesChannelLabel }));
    await userEvent.click(screen.getByRole('option', { name: en.products.salesChannelAny }));
    await userEvent.click(screen.getByRole('combobox', { name: en.products.visibilityLabel }));
    await userEvent.click(screen.getByRole('option', { name: en.products.listed }));
    release();
    await screen.findByText(en.products.detailsSaved);
    expect(screen.getByRole('combobox', { name: en.products.salesChannelLabel })).toHaveTextContent(en.products.salesChannelAny);
    expect(screen.getByRole('combobox', { name: en.products.visibilityLabel })).toHaveTextContent(en.products.listed);
    expect(screen.getByRole('button', { name: en.studioEditor.save })).toBeEnabled();
  });

  it('saves a title edit without writing back a sales channel or visibility changed elsewhere after the editor opened', async () => {
    const user = userEvent.setup();
    const rendered = await renderProductsPanel([], '/panel/products/draft-1');
    const baseProduct = initialProducts[0];
    if (baseProduct === undefined) throw new Error('Expected the base product fixture');
    const title = await screen.findByLabelText(en.products.titleLabel);

    rendered.changeEditedProductElsewhere({ ...baseProduct, salesChannel: 'sales_links_only', visibility: 'unlisted' });
    expect(screen.getByRole('combobox', { name: en.products.salesChannelLabel })).toHaveTextContent(en.products.salesChannelSalesLinksOnly);
    expect(screen.getByRole('combobox', { name: en.products.visibilityLabel })).toHaveTextContent(en.products.unlisted);
    expect(screen.queryByRole('button', { name: en.studioEditor.save })).not.toBeInTheDocument();
    await user.clear(title);
    await user.type(title, 'Renamed course');
    await user.click(screen.getByRole('button', { name: en.studioEditor.save }));

    expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
    expect(rendered.updateInputs).toEqual([expect.objectContaining({ title: 'Renamed course' })]);
    expect(rendered.updateInputs).toEqual([expect.not.objectContaining({ salesChannel: expect.anything() })]);
    expect(rendered.updateInputs).toEqual([expect.not.objectContaining({ visibility: expect.anything() })]);
    expect(rendered.updatedProduct()).toMatchObject({ title: 'Renamed course', salesChannel: 'sales_links_only', visibility: 'unlisted' });
  });

  it('offers no sales channel for a membership and leaves it out of the saved details', async () => {
    const user = userEvent.setup();
    const baseProduct = initialProducts[0];
    if (baseProduct === undefined) throw new Error('Expected the base product fixture');
    const rendered = await renderProductsPanel([], '/panel/products/membership-1', [{ ...baseProduct, id: 'membership-1', type: 'membership', slug: 'creator-club', title: 'Creator Club' }]);

    await screen.findByRole('combobox', { name: en.products.visibilityLabel });
    expect(screen.queryByRole('combobox', { name: en.products.salesChannelLabel })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(en.products.titleLabel), ' updated');
    await user.click(screen.getByRole('button', { name: en.studioEditor.save }));

    expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
    expect(rendered.updateInputs).toEqual([expect.not.objectContaining({ salesChannel: expect.anything() })]);
  });

  it('saves product safety information and variant fields for a physical product', async () => {
    const user = userEvent.setup();
    const physical: Product = {
      id: 'draft-1', tenantId: 't1', type: 'physical', slug: 'printed-stand', title: 'Printed stand', description: '', coverUrl: null,
      priceCents: 4900, currency: 'PLN', visibility: 'listed', salesChannel: 'any', deliveryMethod: 'shipping', published: false, accessItems: [],
      legacyId: null, createdAt: '2026-07-12T10:00:00.000Z',
    };
    await renderProductsPanel([], '/panel/products/draft-1', [physical]);
    const bodies: unknown[] = [];
    server.use(http.post('/api/products/update', async ({ request }) => {
      const body = await request.json();
      bodies.push(body);
      return HttpResponse.json({ ok: true, data: { product: physical } });
    }));
    expect(await screen.findByText(en.productVariants.heading)).toBeInTheDocument();
    await user.click(screen.getByLabelText(en.productVariants.group));
    await user.paste('printed-stand');
    await user.type(screen.getByLabelText(en.productVariants.label), 'Black');
    await user.type(screen.getByLabelText(en.productVariants.position), '3');
    await user.click(within(screen.getByTestId('product-compliance')).getByRole('button'));
    await user.click(await screen.findByLabelText(en.productSafety.manufacturerName));
    await user.paste('Example Workshop');
    await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
    expect(await screen.findByRole('alert')).toHaveTextContent(en.productSafety.incomplete);
    expect(bodies).toEqual([]);
    await user.click(screen.getByLabelText(en.productSafety.manufacturerAddress));
    await user.paste('Example Street 1, Warsaw');
    await user.click(screen.getByLabelText(en.productSafety.manufacturerEmail));
    await user.paste('safety@example.com');
    await user.click(screen.getByLabelText(en.productSafety.modelIdentifier));
    await user.paste('STAND-1');
    await user.click(screen.getByLabelText(en.productSafety.safetyWarnings));
    await user.paste('Keep away from open flame.');
    await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
    expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
    expect(bodies).toEqual([expect.objectContaining({
      id: 'draft-1',
      variantGroup: 'printed-stand',
      variantLabel: 'Black',
      variantPosition: 3,
      compliance: {
        manufacturerName: 'Example Workshop',
        manufacturerAddress: 'Example Street 1, Warsaw',
        manufacturerEmail: 'safety@example.com',
        manufacturerOutsideEu: false,
        modelIdentifier: 'STAND-1',
        batchIdentifier: null,
        safetyWarnings: 'Keep away from open flame.',
        instructionsUrl: null,
      },
    })]);
    expect(screen.queryByLabelText(en.productSafety.responsiblePersonName)).not.toBeInTheDocument();
    await user.clear(screen.getByLabelText(en.productVariants.position));
    await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
    expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(expect.objectContaining({ variantPosition: null }));
  });

  it('requires the responsible person when the manufacturer is outside the EU and saves it', async () => {
    const user = userEvent.setup();
    const physical: Product = {
      id: 'draft-1', tenantId: 't1', type: 'physical', slug: 'imported-lamp', title: 'Imported lamp', description: '', coverUrl: null,
      priceCents: 4900, currency: 'PLN', visibility: 'listed', salesChannel: 'any', deliveryMethod: 'shipping', published: false, accessItems: [],
      compliance: {
        manufacturerName: 'Example Lamp Works', manufacturerAddress: '1 Example Road, Example City', manufacturerEmail: 'safety@example.com',
        manufacturerOutsideEu: false, modelIdentifier: 'LAMP-2', safetyWarnings: '',
      },
      legacyId: null, createdAt: '2026-07-12T10:00:00.000Z',
    };
    await renderProductsPanel([], '/panel/products/draft-1', [physical]);
    const bodies: unknown[] = [];
    server.use(http.post('/api/products/update', async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ ok: true, data: { product: physical } });
    }));
    const outside = await screen.findByRole('switch', { name: en.productSafety.manufacturerOutsideEu });
    expect(outside).not.toBeChecked();
    expect(screen.queryByLabelText(en.productSafety.responsiblePersonName)).not.toBeInTheDocument();
    await user.click(outside);
    await user.click(screen.getByLabelText(en.productSafety.responsiblePersonName));
    await user.paste('Example EU Representative');
    await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
    expect(await screen.findByRole('alert')).toHaveTextContent(en.productSafety.responsiblePersonIncomplete);
    expect(bodies).toEqual([]);
    await user.click(screen.getByLabelText(en.productSafety.responsiblePersonAddress));
    await user.paste('Example Street 1, Warsaw');
    await user.click(screen.getByLabelText(en.productSafety.responsiblePersonEmail));
    await user.paste('eu-rep@example.com');
    await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
    expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
    expect(bodies).toEqual([expect.objectContaining({
      compliance: expect.objectContaining({
        manufacturerOutsideEu: true,
        responsiblePersonName: 'Example EU Representative',
        responsiblePersonAddress: 'Example Street 1, Warsaw',
        responsiblePersonEmail: 'eu-rep@example.com',
      }),
    })]);
  });

  describe('product safety validation by failing field', () => {
    const lamp = (compliance: Product['compliance']): Product => ({
      id: 'draft-1', tenantId: 't1', type: 'physical', slug: 'imported-lamp', title: 'Imported lamp', description: '', coverUrl: null,
      priceCents: 4900, currency: 'PLN', visibility: 'listed', salesChannel: 'any', deliveryMethod: 'shipping', published: false, accessItems: [],
      compliance, legacyId: null, createdAt: '2026-07-12T10:00:00.000Z',
    });
    const manufacturer = {
      manufacturerName: 'Example Lamp Works', manufacturerAddress: '1 Example Road, Example City', manufacturerEmail: 'safety@example.com',
      manufacturerOutsideEu: false, modelIdentifier: 'LAMP-2', safetyWarnings: '',
    };
    const renderLamp = async (compliance: Product['compliance']) => {
      const product = lamp(compliance);
      await renderProductsPanel([], '/panel/products/draft-1', [product]);
      const bodies: unknown[] = [];
      server.use(http.post('/api/products/update', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ ok: true, data: { product } });
      }));
      return bodies;
    };
    const responsiblePersonFields = () => [
      screen.getByLabelText(en.productSafety.responsiblePersonName),
      screen.getByLabelText(en.productSafety.responsiblePersonAddress),
      screen.getByLabelText(en.productSafety.responsiblePersonEmail),
    ];

    it('keeps the switch, its hint and the responsible person fields in one ruled group that ends before the model identifier', async () => {
      const user = userEvent.setup();
      await renderLamp(manufacturer);
      const outside = await screen.findByRole('switch', { name: en.productSafety.manufacturerOutsideEu });
      const group = screen.getByTestId('product-compliance-outside-eu');
      expect(group).toContainElement(outside);
      expect(within(group).getByText(en.productSafety.manufacturerOutsideEuHint)).toBeVisible();
      await user.click(outside);
      for (const field of responsiblePersonFields()) expect(group).toContainElement(field);
      expect(group).not.toContainElement(screen.getByLabelText(en.productSafety.modelIdentifier));
      expect(group).not.toContainElement(screen.getByLabelText(en.productSafety.manufacturerEmail));
      expect(group).toHaveStyle({ paddingLeft: '1rem', borderLeftStyle: 'solid' });
    });

    it('says under the responsible person fields who it usually is and that the address includes the country', async () => {
      const user = userEvent.setup();
      await renderLamp(manufacturer);
      await user.click(await screen.findByRole('switch', { name: en.productSafety.manufacturerOutsideEu }));
      const [name, address, email] = responsiblePersonFields();
      expect(name).toHaveAccessibleDescription(en.productSafety.responsiblePersonNameHint);
      expect(address).toHaveAccessibleDescription(en.productSafety.responsiblePersonAddressHint);
      expect(email).not.toHaveAccessibleDescription();
    });

    it('asks to correct the responsible person, not the manufacturer, when only its e-mail is malformed, and marks only that field', async () => {
      const user = userEvent.setup();
      const bodies = await renderLamp(manufacturer);
      await user.click(await screen.findByRole('switch', { name: en.productSafety.manufacturerOutsideEu }));
      const [name, address, email] = responsiblePersonFields();
      for (const [field, text] of [[name, 'Example EU Representative'], [address, 'Example Street 1, 00-001 Warsaw, Poland'], [email, 'eu-rep@example']] as const) {
        if (field === undefined) throw new Error('expected the responsible person fields');
        await user.click(field);
        await user.paste(text);
      }
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(en.productSafety.responsiblePersonIncomplete);
      expect(alert).not.toHaveTextContent(en.productSafety.incomplete);
      expect(en.productSafety.responsiblePersonIncomplete).toMatch(/^Fill in or correct /u);
      expect(email).toHaveAttribute('aria-invalid', 'true');
      expect(name).toHaveAttribute('aria-invalid', 'false');
      expect(address).toHaveAttribute('aria-invalid', 'false');
      for (const field of responsiblePersonFields()) expect(field).not.toBeRequired();
      expect(bodies).toEqual([]);
    });

    it('shows both messages and marks the empty responsible person fields when the manufacturer and the responsible person both fail', async () => {
      const user = userEvent.setup();
      const bodies = await renderLamp({ ...manufacturer, modelIdentifier: '' });
      await user.click(await screen.findByRole('switch', { name: en.productSafety.manufacturerOutsideEu }));
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(en.productSafety.incomplete);
      expect(alert).toHaveTextContent(en.productSafety.responsiblePersonIncomplete);
      for (const field of responsiblePersonFields()) expect(field).toHaveAttribute('aria-invalid', 'true');
      for (const key of ['responsiblePersonName', 'responsiblePersonAddress']) {
        expect(document.getElementById(`product-compliance-${key}-helper-text`)).not.toHaveClass('Mui-error');
      }
      expect(screen.getByLabelText(en.productSafety.modelIdentifier)).toHaveAttribute('aria-invalid', 'false');
      expect(bodies).toEqual([]);
    });

    it('removes the safety information when the switch is off and every visible field is cleared, ignoring the hidden responsible person', async () => {
      const user = userEvent.setup();
      const bodies = await renderLamp({
        ...manufacturer, manufacturerOutsideEu: true, safetyWarnings: 'Keep away from water.',
        responsiblePersonName: 'Example EU Representative', responsiblePersonAddress: 'Example Street 1, 00-001 Warsaw, Poland', responsiblePersonEmail: 'eu-rep@example.com',
      });
      await user.click(await screen.findByRole('switch', { name: en.productSafety.manufacturerOutsideEu }));
      expect(screen.queryByLabelText(en.productSafety.responsiblePersonName)).not.toBeInTheDocument();
      for (const label of [en.productSafety.manufacturerName, en.productSafety.manufacturerAddress, en.productSafety.manufacturerEmail, en.productSafety.modelIdentifier, en.productSafety.safetyWarnings]) {
        await user.clear(screen.getByLabelText(label));
      }
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(within(screen.getByTestId('product-compliance')).queryByRole('alert')).not.toBeInTheDocument();
      expect(bodies).toEqual([expect.objectContaining({ compliance: null })]);
    });
  });

  it('saves the InPost parcel size of a shipped physical product', async () => {
    const physical: Product = {
      id: 'draft-1', tenantId: 't1', type: 'physical', slug: 'printed-stand', title: 'Printed stand', description: '', coverUrl: null,
      priceCents: 4900, currency: 'PLN', visibility: 'listed', salesChannel: 'any', deliveryMethod: 'shipping', parcelTemplate: 'small', published: false, accessItems: [],
      legacyId: null, createdAt: '2026-07-12T10:00:00.000Z',
    };
    await renderProductsPanel([], '/panel/products/draft-1', [physical]);
    const bodies: unknown[] = [];
    server.use(http.post('/api/products/update', async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ ok: true, data: { product: { ...physical, parcelTemplate: 'large' } } });
    }));
    await userEvent.click(await screen.findByRole('combobox', { name: en.shipx.parcelTemplateLabel }));
    await userEvent.click(await screen.findByRole('option', { name: en.shipx.parcelTemplates.large }));
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
    expect(bodies).toEqual([expect.objectContaining({ id: 'draft-1', deliveryMethod: 'shipping', parcelTemplate: 'large' })]);
  });

  it('hides the parcel size for products collected in person', async () => {
    const pickup: Product = {
      id: 'draft-1', tenantId: 't1', type: 'physical', slug: 'printed-stand', title: 'Printed stand', description: '', coverUrl: null,
      priceCents: 4900, currency: 'PLN', visibility: 'listed', salesChannel: 'any', deliveryMethod: 'pickup', published: false, accessItems: [],
      legacyId: null, createdAt: '2026-07-12T10:00:00.000Z',
    };
    await renderProductsPanel([], '/panel/products/draft-1', [pickup]);
    expect(await screen.findByLabelText(en.products.titleLabel)).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: en.shipx.parcelTemplateLabel })).not.toBeInTheDocument();
  });

  it('offers product safety and variant fields only for physical products', async () => {
    await renderProductsPanel([], '/panel/products/draft-1');
    expect(await screen.findByLabelText(en.products.titleLabel)).toBeInTheDocument();
    expect(screen.queryByTestId('product-compliance')).not.toBeInTheDocument();
    expect(screen.queryByTestId('product-variants')).not.toBeInTheDocument();
  });

  it('saves a buyer personalisation with a condition and refuses an incomplete one', async () => {
    const user = userEvent.setup();
    const rendered = await renderProductsPanel([], '/panel/products/draft-1');
    const section = await screen.findByTestId('product-personalization');
    await user.click(within(section).getByRole('button', { name: new RegExp(en.personalization.heading, 'u') }));
    await user.click(await screen.findByRole('switch', { name: en.personalization.enable }));
    await user.click(screen.getByLabelText(en.personalization.label));
    await user.paste('Add an engraving');
    await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
    expect(await screen.findByRole('alert')).toHaveTextContent(en.personalization.incomplete);
    expect(rendered.updateInputs).toEqual([]);
    await user.click(screen.getByLabelText(en.personalization.inputLabel));
    await user.paste('Engraving text');
    await user.click(screen.getByLabelText(en.personalization.description));
    await user.paste('Engraved by hand.');
    await user.clear(screen.getByLabelText(en.personalization.maxLength));
    await user.type(screen.getByLabelText(en.personalization.maxLength), '60');
    await user.click(screen.getByRole('switch', { name: en.personalization.requireCondition }));
    await user.click(screen.getByLabelText(en.personalization.condition));
    await user.paste('I understand a personalised item is made to my order.');
    await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
    expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
    expect(rendered.updateInputs).toEqual([expect.objectContaining({
      id: 'draft-1',
      personalization: {
        label: 'Add an engraving',
        description: 'Engraved by hand.',
        inputLabel: 'Engraving text',
        maxLength: 60,
        condition: 'I understand a personalised item is made to my order.',
      },
    })]);
  });

  it('leaves the stored personalisation alone unless it is edited and clears it when switched off', async () => {
    const user = userEvent.setup();
    const baseProduct = initialProducts[0];
    if (baseProduct === undefined) throw new Error('Expected the base product fixture');
    const personalised: Product = { ...baseProduct, personalization: { label: 'Add an engraving', description: '', inputLabel: 'Engraving text', maxLength: 200, condition: null } };
    const rendered = await renderProductsPanel([], '/panel/products/draft-1', [personalised]);
    await user.type(await screen.findByLabelText(en.products.titleLabel), ' updated');
    await user.click(await screen.findByRole('button', { name: en.studioEditor.save }));
    expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
    expect(rendered.updateInputs).toEqual([expect.not.objectContaining({ personalization: expect.anything() })]);
    await user.click(screen.getByRole('switch', { name: en.personalization.enable }));
    await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
    await waitFor(() => expect(rendered.updateInputs).toHaveLength(2));
    expect(rendered.updateInputs[1]).toMatchObject({ personalization: null });
    await user.type(screen.getByLabelText(en.products.titleLabel), ' again');
    await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
    await waitFor(() => expect(rendered.updateInputs).toHaveLength(3));
    expect(rendered.updateInputs[2]).not.toHaveProperty('personalization');
  });

  it('saves product details without sending the stored gallery', async () => {
    const user = userEvent.setup();
    const baseProduct = initialProducts[0];
    if (baseProduct === undefined) throw new Error('Expected the base product fixture');
    const withGallery: Product = {
      ...baseProduct,
      images: [{ url: '/api/public/assets/product-image/00000000-0000-4000-8000-000000000001.webp', alt: 'Front view' }],
    };
    const rendered = await renderProductsPanel([], '/panel/products/draft-1', [withGallery]);
    await user.type(await screen.findByLabelText(en.products.titleLabel), ' updated');
    await user.click(await screen.findByRole('button', { name: en.studioEditor.save }));
    expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
    expect(rendered.updateInputs).toHaveLength(1);
    expect(rendered.updateInputs[0]).not.toHaveProperty('images');
  });

  describe('product gallery', () => {
    const galleryImage = (name: string, alt = '') => ({ url: `/api/public/assets/product-image/${name}.webp`, alt });
    const productWithGallery = (images: { url: string; alt: string }[]): Product => {
      const baseProduct = initialProducts[0];
      if (baseProduct === undefined) throw new Error('Expected the base product fixture');
      return { ...baseProduct, images };
    };
    const renderWithGallery = (images: { url: string; alt: string }[]) =>
      renderProductsPanel([], '/panel/products/draft-1', [productWithGallery(images)]);
    const renderWithQueriedGallery = (images: { url: string; alt: string }[]) =>
      renderProductsPanel([], '/panel/products/queried/draft-1', [productWithGallery(images)]);
    const galleryAlt = (position: number) => screen.getByLabelText(en.productGalleryField.altFor({ position }));
    const holdRequest = () => {
      let release: () => void = () => undefined;
      const hold = new Promise<void>((resolve) => { release = resolve; });
      return { hold, release };
    };
    const galleryItems = () => screen.queryAllByTestId('product-gallery-item');
    const useUploadedImage = (servePath: string, options: { hold?: Promise<void>; storageMissing?: boolean } = {}) => {
      server.use(
        http.post('/api/image-assets/product-image/upload', async () => {
          if (options.storageMissing === true) {
            return HttpResponse.json({ ok: false, error: { code: 'integration_not_configured', message: 'Storage is not configured' } }, { status: 409 });
          }
          await options.hold;
          return HttpResponse.json({
            ok: true,
            data: {
              key: 'image-assets/t1/product-image/new.webp',
              servePath,
              upload: { url: 'https://storage.example.test/product-image', headers: { 'content-type': 'image/webp' }, expiresAt: '2026-07-12T12:15:00.000Z' },
            },
          });
        }),
        http.put('https://storage.example.test/product-image', () => new HttpResponse(null, { status: 200 })),
        http.post('/api/image-assets/product-image/complete', () => HttpResponse.json({ ok: true, data: { url: servePath } })),
      );
    };

    it('adds an uploaded image and saves it with the details', async () => {
      const user = userEvent.setup();
      const uploaded = '/api/public/assets/product-image/00000000-0000-4000-8000-000000000009.webp';
      useUploadedImage(uploaded);
      const rendered = await renderWithGallery([]);

      expect(await screen.findByText(en.productGalleryField.empty)).toBeInTheDocument();
      await user.upload(screen.getByTestId('product-gallery-file-input'), new File(['image'], 'front.webp', { type: 'image/webp' }));

      await waitFor(() => expect(galleryItems()).toHaveLength(1));
      expect(screen.getByTestId('product-gallery-count')).toHaveTextContent(en.productGalleryField.count({ count: 1, max: 12 }));
      expect(within(screen.getByTestId('product-gallery')).getByRole('status')).toHaveTextContent(en.productGalleryField.added({ count: 1, max: 12 }));
      await user.type(screen.getByLabelText(en.productGalleryField.altFor({ position: 1 })), '  Front view  ');
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));

      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(rendered.updateInputs).toHaveLength(1);
      expect(rendered.updateInputs[0]).toMatchObject({ images: [{ url: uploaded, alt: 'Front view' }] });
    });

    it('removes, reorders with buttons and edits alt text before saving the new list', async () => {
      const user = userEvent.setup();
      const rendered = await renderWithGallery([galleryImage('a', 'First'), galleryImage('b', 'Second'), galleryImage('c', 'Third')]);

      const moveLater = await screen.findByRole('button', { name: en.productGalleryField.moveLater({ position: 1 }) });
      expect(screen.getByRole('button', { name: en.productGalleryField.moveEarlier({ position: 1 }) })).toBeDisabled();
      await user.click(moveLater);
      expect(screen.getByLabelText(en.productGalleryField.altFor({ position: 2 }))).toHaveValue('First');
      expect(screen.getByRole('button', { name: en.productGalleryField.moveLater({ position: 2 }) })).toHaveFocus();
      expect(within(screen.getByTestId('product-gallery')).getByRole('status')).toHaveTextContent(en.productGalleryField.moved({ position: 2, total: 3 }));

      await user.keyboard('{Enter}');
      expect(screen.getByLabelText(en.productGalleryField.altFor({ position: 3 }))).toHaveValue('First');
      expect(screen.getByRole('button', { name: en.productGalleryField.moveEarlier({ position: 3 }) })).toHaveFocus();

      await user.click(screen.getByRole('button', { name: en.productGalleryField.remove({ position: 1 }) }));
      expect(galleryItems()).toHaveLength(2);
      expect(screen.getByRole('button', { name: en.productGalleryField.remove({ position: 1 }) })).toHaveFocus();
      expect(within(screen.getByTestId('product-gallery')).getByRole('status')).toHaveTextContent(en.productGalleryField.removed({ count: 2, max: 12 }));

      const alt = screen.getByLabelText(en.productGalleryField.altFor({ position: 1 }));
      await user.clear(alt);
      await user.type(alt, 'Third, moved up');
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));

      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(rendered.updateInputs[0]).toMatchObject({
        images: [galleryImage('c', 'Third, moved up'), galleryImage('a', 'First')],
      });
    });

    it('sends no images when the gallery ends up as stored', async () => {
      const user = userEvent.setup();
      const rendered = await renderWithGallery([galleryImage('a', 'First'), galleryImage('b', 'Second')]);

      await user.click(await screen.findByRole('button', { name: en.productGalleryField.moveLater({ position: 1 }) }));
      await user.click(screen.getByRole('button', { name: en.productGalleryField.moveEarlier({ position: 2 }) }));
      await user.type(screen.getByLabelText(en.products.titleLabel), ' updated');
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));

      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(rendered.updateInputs[0]).not.toHaveProperty('images');
    });

    it('follows a newer stored gallery after an undone edit and keeps it on a title-only save', async () => {
      const user = userEvent.setup();
      const rendered = await renderWithGallery([galleryImage('a', 'First'), galleryImage('b', 'Second')]);

      await user.click(await screen.findByRole('button', { name: en.productGalleryField.moveLater({ position: 1 }) }));
      await user.click(screen.getByRole('button', { name: en.productGalleryField.moveEarlier({ position: 2 }) }));
      rendered.changeEditedProductElsewhere(productWithGallery([galleryImage('a', 'First'), galleryImage('b', 'Second'), galleryImage('c', 'Added elsewhere')]));

      await waitFor(() => expect(galleryItems()).toHaveLength(3));
      expect(galleryAlt(3)).toHaveValue('Added elsewhere');
      await user.type(screen.getByLabelText(en.products.titleLabel), ' updated');
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(rendered.updateInputs[0]).toMatchObject({ title: 'Draft Course updated' });
      expect(rendered.updateInputs[0]).not.toHaveProperty('images');
    });

    it('keeps an edit undone while the gallery save is in flight and sends it on the next save', async () => {
      const user = userEvent.setup();
      const rendered = await renderWithGallery([galleryImage('a', 'First'), galleryImage('b', 'Second')]);
      const update = holdRequest();
      server.use(http.post('/api/products/update', async () => { await update.hold; }, { once: true }));

      await user.click(await screen.findByRole('button', { name: en.productGalleryField.moveLater({ position: 1 }) }));
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
      await user.click(screen.getByRole('button', { name: en.productGalleryField.moveEarlier({ position: 2 }) }));
      update.release();

      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(galleryAlt(1)).toHaveValue('First');
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
      await waitFor(() => expect(rendered.updateInputs).toHaveLength(2));
      expect(rendered.updateInputs[0]).toMatchObject({ images: [galleryImage('b', 'Second'), galleryImage('a', 'First')] });
      expect(rendered.updateInputs[1]).toMatchObject({ images: [galleryImage('a', 'First'), galleryImage('b', 'Second')] });
    });

    it('shows a newer stored gallery after saving and does not overwrite it on a title-only save', async () => {
      const user = userEvent.setup();
      const rendered = await renderWithGallery([galleryImage('a')]);
      await user.type(await screen.findByLabelText(en.productGalleryField.altFor({ position: 1 })), 'Saved alt');
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(rendered.updateInputs[0]).toMatchObject({ images: [galleryImage('a', 'Saved alt')] });

      rendered.changeEditedProductElsewhere(productWithGallery([galleryImage('b', 'Changed outside the editor')]));
      expect(galleryAlt(1)).toHaveValue('Changed outside the editor');
      await user.type(screen.getByLabelText(en.products.titleLabel), ' updated');
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(rendered.updateInputs[1]).not.toHaveProperty('images');
    });

    it('adopts a successful refetch that returns the original gallery after a save', async () => {
      const user = userEvent.setup();
      const originalImages = [galleryImage('a', 'Original alt')];
      const rendered = await renderWithQueriedGallery(originalImages);
      const alt = await screen.findByLabelText(en.productGalleryField.altFor({ position: 1 }));
      const queryKey = actions.products.queryKey;
      const originalData = rendered.queryClient.getQueryData(queryKey);
      const originalUpdatedAt = rendered.queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0;
      server.use(http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [productWithGallery(originalImages)], stock: [] } })));

      await user.clear(alt);
      await user.type(alt, 'Saved alt');
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(rendered.updateInputs[0]).toMatchObject({ images: [galleryImage('a', 'Saved alt')] });
      expect(rendered.queryClient.getQueryState(queryKey)?.dataUpdatedAt).toBeGreaterThan(originalUpdatedAt);
      expect(rendered.queryClient.getQueryData(queryKey)).toBe(originalData);
      expect(galleryAlt(1)).toHaveValue('Original alt');

      await user.type(screen.getByLabelText(en.products.titleLabel), ' updated');
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(rendered.updateInputs[1]).toMatchObject({ title: 'Draft Course updated' });
      expect(rendered.updateInputs[1]).not.toHaveProperty('images');
    });

    it('drops an unsaved gallery draft when the editor switches to another product', async () => {
      const user = userEvent.setup();
      const first = productWithGallery([galleryImage('a', 'First alt')]);
      const second: Product = { ...productWithGallery([galleryImage('b', 'Second alt')]), id: 'draft-2', slug: 'draft-2', title: 'Second Course' };
      const rendered = await renderProductsPanel([], '/panel/products/queried/draft-1', [first, second]);
      const alt = await screen.findByLabelText(en.productGalleryField.altFor({ position: 1 }));
      await user.clear(alt);
      await user.type(alt, 'Unsaved alt');

      act(() => { rendered.router.history.push('/panel/products/queried/draft-2'); });
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.studioEditor.discard }));
      expect(await screen.findByDisplayValue('Second alt')).toBeInTheDocument();
      await user.type(screen.getByLabelText(en.products.titleLabel), ' updated');
      expect(screen.queryByDisplayValue('Unsaved alt')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(rendered.updateInputs[0]).toMatchObject({ id: 'draft-2' });
      expect(rendered.updateInputs[0]).not.toHaveProperty('images');
    });

    it('keeps the saved gallery while refetching is paused, then adopts a refreshed gallery', async () => {
      const user = userEvent.setup();
      const rendered = await renderWithQueriedGallery([galleryImage('a')]);
      const alt = await screen.findByLabelText(en.productGalleryField.altFor({ position: 1 }));
      rendered.queryClient.setMutationDefaults(actions.updateProduct.mutationKey, { networkMode: 'always' });
      await user.type(alt, '  Saved alt  ');
      onlineManager.setOnline(false);
      try {
        await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
        expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
        expect(rendered.queryClient.getQueryState(actions.products.queryKey)?.fetchStatus).toBe('paused');
        expect(rendered.updateInputs[0]).toMatchObject({ images: [galleryImage('a', 'Saved alt')] });
        expect(galleryAlt(1)).toHaveValue('Saved alt');

        await user.type(screen.getByLabelText(en.products.titleLabel), ' updated');
        await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
        expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
        expect(rendered.updateInputs[1]).toMatchObject({ title: 'Draft Course updated' });
        expect(rendered.updateInputs[1]).not.toHaveProperty('images');
        expect(galleryAlt(1)).toHaveValue('Saved alt');

        const refreshed = productWithGallery([galleryImage('b', 'Refreshed alt')]);
        server.use(http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [refreshed], stock: [] } })));
      } finally {
        onlineManager.setOnline(true);
      }
      expect(await screen.findByRole('img', { name: 'Refreshed alt' })).toHaveAttribute('src', galleryImage('b').url);
      expect(galleryAlt(1)).toHaveValue('Refreshed alt');
    });

    it('preserves gallery edits made while a save is pending', async () => {
      const user = userEvent.setup();
      const original = galleryImage('a', 'First');
      const rendered = await renderWithGallery([original]);
      const { hold, release } = holdRequest();
      server.use(http.post('/api/products/update', async () => {
        await hold;
        return HttpResponse.json({ ok: true, data: { product: productWithGallery([galleryImage('a', 'First saved')]) } });
      }));

      await user.type(await screen.findByLabelText(en.productGalleryField.altFor({ position: 1 })), ' saved');
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
      expect(await screen.findByRole('button', { name: en.common.loading })).toBeDisabled();
      await user.type(galleryAlt(1), ' then edited');
      release();
      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      rendered.changeEditedProductElsewhere(productWithGallery([galleryImage('a', 'First saved')]));
      expect(galleryAlt(1)).toHaveValue('First saved then edited');
    });

    it('does not send an alt edit that only adds whitespace', async () => {
      const user = userEvent.setup();
      const rendered = await renderWithGallery([galleryImage('a', 'First')]);
      await user.type(await screen.findByLabelText(en.productGalleryField.altFor({ position: 1 })), '  ');
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));

      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(rendered.updateInputs[0]).not.toHaveProperty('images');
      expect(galleryAlt(1)).toHaveValue('First');
    });

    it('names the gallery group and opens the file picker from the Add image button', async () => {
      const user = userEvent.setup();
      await renderWithGallery([]);
      const group = await screen.findByRole('group', { name: en.productGalleryField.label });
      const button = within(group).getByRole('button', { name: en.productGalleryField.upload });
      const fileInput = within(group).getByTestId('product-gallery-file-input');
      const click = vi.spyOn(fileInput, 'click');

      expect(group.firstElementChild?.tagName).toBe('LEGEND');
      expect(group).toHaveAccessibleDescription(en.productGalleryField.hint);
      await user.click(button);
      expect(click).toHaveBeenCalledTimes(1);
      expect(button).toHaveFocus();
      await user.keyboard('{Enter}');
      expect(click).toHaveBeenCalledTimes(2);
    });

    it('stops adding at the limit and says how many images the gallery holds', async () => {
      await renderWithGallery(Array.from({ length: 12 }, (_, index) => galleryImage(`image-${String(index)}`)));

      expect(await screen.findByTestId('product-gallery-count')).toHaveTextContent(en.productGalleryField.count({ count: 12, max: 12 }));
      expect(screen.getByText(en.productGalleryField.full({ max: 12 }))).toBeInTheDocument();
      expect(screen.getByRole('button', { name: en.productGalleryField.upload })).toBeDisabled();
      expect(screen.getByTestId('product-gallery-file-input')).toBeDisabled();
      expect(screen.getByLabelText(en.productGalleryField.urlLabel)).toBeDisabled();
    });

    it('adds an image by URL and refuses a duplicate or an invalid address', async () => {
      const user = userEvent.setup();
      const rendered = await renderWithGallery([galleryImage('a', 'First')]);

      const url = await screen.findByLabelText(en.productGalleryField.urlLabel);
      await user.type(url, galleryImage('a').url);
      await user.click(screen.getByRole('button', { name: en.productGalleryField.addUrl }));
      expect(screen.getByText(en.productGalleryField.duplicate)).toBeInTheDocument();
      expect(galleryItems()).toHaveLength(1);

      await user.clear(url);
      await user.type(url, 'ftp://cdn.test/photo.jpg{Enter}');
      expect(screen.getByText(en.productGalleryField.invalidUrl)).toBeInTheDocument();
      expect(galleryItems()).toHaveLength(1);

      await user.clear(url);
      await user.type(url, 'https://cdn.test/side.jpg{Enter}');
      expect(galleryItems()).toHaveLength(2);
      expect(url).toHaveValue('');
      expect(rendered.updateInputs).toHaveLength(0);
    });

    it('does not repeat the removal announcement after an add and a later file selection', async () => {
      const user = userEvent.setup();
      const { hold, release } = holdRequest();
      useUploadedImage(galleryImage('uploaded').url, { hold });
      await renderWithGallery([galleryImage('a')]);

      await user.click(await screen.findByRole('button', { name: en.productGalleryField.remove({ position: 1 }) }));
      const status = within(screen.getByTestId('product-gallery')).getByRole('status');
      expect(status).toHaveTextContent(en.productGalleryField.removed({ count: 0, max: 12 }));
      await user.type(screen.getByLabelText(en.productGalleryField.urlLabel), 'https://cdn.test/side.jpg{Enter}');
      expect(status).toHaveTextContent(en.productGalleryField.added({ count: 1, max: 12 }));

      await user.upload(screen.getByTestId('product-gallery-file-input'), new File(['image'], 'front.webp', { type: 'image/webp' }));
      try {
        expect(await screen.findByText(en.imageAssets.uploading)).toBeInTheDocument();
        expect(status).toBeEmptyDOMElement();
      } finally {
        release();
      }
      await waitFor(() => expect(status).toHaveTextContent(en.productGalleryField.added({ count: 2, max: 12 })));
    });

    it('rejects an oversized or unsupported file before uploading', async () => {
      const user = userEvent.setup({ applyAccept: false });
      await renderWithGallery([]);

      await user.upload(
        await screen.findByTestId('product-gallery-file-input'),
        new File(['gif'], 'photo.gif', { type: 'image/gif' }),
      );
      expect(screen.getByText(en.imageAssets.invalidType)).toBeInTheDocument();
      await user.upload(
        screen.getByTestId('product-gallery-file-input'),
        new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'photo.png', { type: 'image/png' }),
      );
      expect(screen.getByText(en.imageAssets.tooLarge)).toBeInTheDocument();
      expect(galleryItems()).toHaveLength(0);
    });

    it('shows a localized error for an empty PNG without uploading it', async () => {
      const user = userEvent.setup();
      const upload = vi.fn(() => new HttpResponse(null, { status: 500 }));
      server.use(http.post('/api/image-assets/product-image/upload', upload));
      await renderWithGallery([]);

      await user.upload(await screen.findByTestId('product-gallery-file-input'), new File([], 'empty.png', { type: 'image/png' }));

      expect(within(screen.getByRole('group', { name: en.productGalleryField.label })).getByRole('alert')).toHaveTextContent(en.productGalleryField.fileRejected);
      expect(upload).not.toHaveBeenCalled();
    });

    it('appends an uploaded image to the latest stored gallery after a refresh', async () => {
      const user = userEvent.setup();
      const { hold, release } = holdRequest();
      const uploaded = galleryImage('uploaded');
      useUploadedImage(uploaded.url, { hold });
      const rendered = await renderWithGallery([galleryImage('a', 'Old image')]);
      await user.upload(await screen.findByTestId('product-gallery-file-input'), new File(['image'], 'front.png', { type: 'image/png' }));
      expect(await screen.findByText(en.imageAssets.uploading)).toBeInTheDocument();

      const latest = [galleryImage('b', 'New image'), galleryImage('c', 'Another image')];
      rendered.changeEditedProductElsewhere(productWithGallery(latest));
      expect(galleryAlt(1)).toHaveValue('New image');
      release();

      await waitFor(() => expect(galleryItems()).toHaveLength(3));
      expect(galleryAlt(1)).toHaveValue('New image');
      expect(galleryAlt(2)).toHaveValue('Another image');
      expect(within(screen.getByTestId('product-gallery')).getByRole('status')).toHaveTextContent(en.productGalleryField.added({ count: 3, max: 12 }));
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(rendered.updateInputs[0]).toMatchObject({ images: [...latest, uploaded] });
    });

    it.each(['duplicate', 'full'] as const)('rejects an uploaded image when the refreshed gallery is %s', async (reason) => {
      const user = userEvent.setup();
      const { hold, release } = holdRequest();
      const uploaded = galleryImage('uploaded');
      useUploadedImage(uploaded.url, { hold });
      const rendered = await renderWithGallery([]);
      await user.upload(await screen.findByTestId('product-gallery-file-input'), new File(['image'], 'front.png', { type: 'image/png' }));
      expect(await screen.findByText(en.imageAssets.uploading)).toBeInTheDocument();

      const latest = reason === 'duplicate' ? [uploaded] : Array.from({ length: 12 }, (_, index) => galleryImage(`image-${String(index)}`));
      rendered.changeEditedProductElsewhere(productWithGallery(latest));
      release();

      expect(await screen.findByTestId('product-gallery-local-error')).toHaveTextContent(
        reason === 'duplicate' ? en.productGalleryField.duplicate : en.productGalleryField.full({ max: 12 }),
      );
      expect(galleryItems()).toHaveLength(latest.length);
      await user.type(screen.getByLabelText(en.products.titleLabel), ' updated');
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));
      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(rendered.updateInputs[0]).not.toHaveProperty('images');
    });

    it('links to storage setup when the workspace has no storage', async () => {
      const user = userEvent.setup();
      useUploadedImage('/api/public/assets/product-image/unused.webp', { storageMissing: true });
      await renderWithGallery([]);

      await user.upload(await screen.findByTestId('product-gallery-file-input'), new File(['image'], 'front.png', { type: 'image/png' }));

      expect(await screen.findByText(en.imageAssets.storageMissing)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: en.imageAssets.storageLink })).toHaveAttribute('href', '/panel/integrations#storage');
      expect(galleryItems()).toHaveLength(0);
    });

    it('shows a localized upload error without changing the gallery', async () => {
      const user = userEvent.setup();
      server.use(http.post('/api/image-assets/product-image/upload', () => HttpResponse.json({
        ok: false,
        error: { code: 'internal', message: 'The upload could not be started' },
      }, { status: 500 })));
      await renderWithGallery([galleryImage('a', 'Front view')]);

      await user.upload(await screen.findByTestId('product-gallery-file-input'), new File(['image'], 'front.webp', { type: 'image/webp' }));

      expect(await screen.findByTestId('product-gallery-upload-error')).toHaveTextContent(en.errors.messageInternal);
      expect(galleryItems()).toHaveLength(1);
      expect(galleryAlt(1)).toHaveValue('Front view');
      expect(screen.getByRole('img', { name: 'Front view' })).toHaveAttribute('src', galleryImage('a').url);
    });

    it('keeps the details save disabled while an image upload is pending', async () => {
      const user = userEvent.setup();
      const { hold, release } = holdRequest();
      useUploadedImage('/api/public/assets/product-image/00000000-0000-4000-8000-000000000010.webp', { hold });
      await renderWithGallery([]);

      await user.upload(await screen.findByTestId('product-gallery-file-input'), new File(['image'], 'front.png', { type: 'image/png' }));

      expect(await screen.findByText(en.imageAssets.uploading)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: en.studioEditor.save })).toBeDisabled();
      expect(screen.getByRole('button', { name: en.products.publish })).toBeDisabled();
      release();
      await waitFor(() => expect(galleryItems()).toHaveLength(1));
      expect(screen.getByRole('button', { name: en.studioEditor.save })).toBeEnabled();
    });

    it('locks add, move and remove controls until an upload finishes', async () => {
      const user = userEvent.setup();
      const { hold, release } = holdRequest();
      useUploadedImage(galleryImage('uploaded').url, { hold });
      await renderWithGallery([galleryImage('a'), galleryImage('b'), galleryImage('c')]);

      const url = await screen.findByLabelText(en.productGalleryField.urlLabel);
      await user.type(url, 'https://cdn.test/side.jpg');
      const fileInput = screen.getByTestId('product-gallery-file-input');
      const controls = [
        screen.getByRole('button', { name: en.productGalleryField.upload }),
        fileInput,
        url,
        screen.getByRole('button', { name: en.productGalleryField.addUrl }),
        screen.getByRole('button', { name: en.productGalleryField.moveEarlier({ position: 2 }) }),
        screen.getByRole('button', { name: en.productGalleryField.moveLater({ position: 2 }) }),
        screen.getByRole('button', { name: en.productGalleryField.remove({ position: 2 }) }),
      ];
      for (const control of controls) expect(control).toBeEnabled();

      await user.upload(fileInput, new File(['image'], 'front.webp', { type: 'image/webp' }));
      try {
        expect(await screen.findByText(en.imageAssets.uploading)).toBeInTheDocument();
        for (const control of controls) expect(control).toBeDisabled();
      } finally {
        release();
      }
      await waitFor(() => expect(galleryItems()).toHaveLength(4));
      for (const control of controls) expect(control).toBeEnabled();
    });

    it('saves an empty images list after every stored image is removed', async () => {
      const user = userEvent.setup();
      const rendered = await renderWithGallery([galleryImage('a'), galleryImage('b')]);

      await user.click(await screen.findByRole('button', { name: en.productGalleryField.remove({ position: 1 }) }));
      await user.click(screen.getByRole('button', { name: en.productGalleryField.remove({ position: 1 }) }));
      expect(screen.getByTestId('product-gallery-empty')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));

      expect(await screen.findByText(en.products.detailsSaved)).toBeInTheDocument();
      expect(rendered.updateInputs).toHaveLength(1);
      expect(rendered.updateInputs[0]).toMatchObject({ images: [] });
    });

    it.each([
      ['an alt longer than 250 characters', [galleryImage('a', 'a'.repeat(251))], en.productGalleryField.altTooLong({ position: 1, max: 250 })],
      ['a duplicate URL', [galleryImage('a', 'First'), galleryImage('a', 'Second')], en.productGalleryField.duplicate],
    ] as const)('rejects a seeded gallery with %s without saving', async (_case, images, message) => {
      const user = userEvent.setup();
      const rendered = await renderWithGallery([...images]);

      await user.type(await screen.findByLabelText(en.products.titleLabel), ' updated');
    await user.click(await screen.findByRole('button', { name: en.studioEditor.save }));

      expect(screen.getByTestId('product-gallery-error')).toHaveTextContent(message);
      expect(rendered.updateInputs).toHaveLength(0);
    });

    it('shows a gallery that fails validation next to the field without saving', async () => {
      const user = userEvent.setup();
      const rendered = await renderWithGallery([{ url: 'not a url', alt: '' }]);

      await user.type(await screen.findByLabelText(en.productGalleryField.altFor({ position: 1 })), 'Front');
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));

      expect(within(screen.getByTestId('product-gallery')).getByText(en.productGalleryField.invalidUrlAt({ position: 1 }))).toBeInTheDocument();
      expect(rendered.updateInputs).toHaveLength(0);
    });

    it('shows a server refusal of the images next to the field', async () => {
      const user = userEvent.setup();
      await renderWithGallery([galleryImage('a')]);
      server.use(http.post('/api/products/update', () => HttpResponse.json({
        ok: false,
        error: { code: 'validation', message: 'Invalid product update', details: { formErrors: [], fieldErrors: { images: ['Each product image URL may appear only once'] } } },
      }, { status: 400 })));

      await user.type(await screen.findByLabelText(en.productGalleryField.altFor({ position: 1 })), 'Front');
      await user.click(screen.getByRole('button', { name: en.studioEditor.save }));

      expect(await within(screen.getByTestId('product-gallery')).findByText(en.productGalleryField.serverInvalid)).toBeInTheDocument();
    });
  });

  it('offers no personalisation for a membership', async () => {
    const baseProduct = initialProducts[0];
    if (baseProduct === undefined) throw new Error('Expected the base product fixture');
    await renderProductsPanel([], '/panel/products/membership-1', [{ ...baseProduct, id: 'membership-1', type: 'membership', slug: 'creator-club', title: 'Creator Club' }]);
    expect(await screen.findByLabelText(en.products.titleLabel)).toBeInTheDocument();
    expect(screen.queryByTestId('product-personalization')).not.toBeInTheDocument();
  });

  it('unpublishes a live product after confirmation', async () => {
    const product = initialProducts[0];
    if (product === undefined) throw new Error('Expected the base product fixture');
    await renderProductsPanel([], '/panel/products', [{ ...product, published: true }]);

    await userEvent.click(await screen.findByRole('button', { name: `${en.studioEditor.more}: Draft Course` }));
    await userEvent.click(await screen.findByRole('menuitem', { name: en.products.unpublish }));
    expect(await screen.findByText(en.products.unpublishConfirmBody)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.products.unpublishConfirm }));

    expect(await within(screen.getByTestId('product-row')).findByText(en.products.draft)).toBeInTheDocument();
  });

  it('flags products whose access items point at missing content', async () => {
    await renderProductsPanel([
      {
        productId: 'draft-1',
        productTitle: 'Draft Course',
        missingCourseIds: ['ghost-course'],
        missingModuleIds: [],
        missingLessonIds: ['ghost-lesson'],
        unreachableModuleIds: [],
        unreachableLessonIds: ['detached-lesson'],
      },
    ]);

    expect((await screen.findAllByText('Draft Course')).length).toBeGreaterThan(0);
    expect(await screen.findByText(en.products.accessIssuesChip)).toBeInTheDocument();
    expect(screen.getByText(`${en.products.missingCoursesLabel}: ghost-course`)).toBeInTheDocument();
    expect(screen.getByText(`${en.products.missingLessonsLabel}: ghost-lesson`)).toBeInTheDocument();
    expect(
      screen.getByText(`${en.products.unreachableLessonsLabel}: detached-lesson`),
    ).toBeInTheDocument();
  });

  it('adds a price and deactivates it through the confirmation dialog', async () => {
    await renderProductsPanel([], '/panel/products/draft-1');

    await userEvent.type(await screen.findByLabelText(en.products.priceLabel), '49.99');
    await userEvent.click(screen.getByRole('button', { name: en.products.addPrice }));

    expect(await screen.findByTestId('price-row')).toHaveTextContent('49.99');
    await userEvent.click(screen.getByRole('button', { name: en.products.deactivate }));
    expect(await screen.findByText(en.products.deactivateBody)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.products.deactivateConfirm }));

    await waitFor(() => expect(screen.getByTestId('price-row')).toHaveTextContent(en.products.inactive));
    expect(screen.queryByRole('button', { name: en.products.deactivate })).not.toBeInTheDocument();
  });
});


it('keeps unlisted products in Studio with a chip and copyable checkout link', async () => {
  const base = initialProducts[0];
  if (base === undefined) throw new Error('Missing fixture');
  await renderProductsPanel([], '/panel/products', [{ ...base, published: true, visibility: 'unlisted' }]);
  expect(await screen.findByText(en.products.unlisted)).toBeInTheDocument();
  await openRowMenu();
  expect(await screen.findByRole('menuitem', { name: en.products.copyCheckoutLink })).not.toHaveAttribute('aria-disabled', 'true');
});


it('marks a product sold only through sales links and offers no standalone checkout link for it', async () => {
  const base = initialProducts[0];
  if (base === undefined) throw new Error('Missing fixture');
  await renderProductsPanel([], '/panel/products', [
    { ...base, published: true, visibility: 'unlisted', salesChannel: 'sales_links_only' },
    { ...base, id: 'open-1', slug: 'open-course', title: 'Open Course', published: true },
  ]);
  expect(await screen.findByTestId('product-sales-links-only-draft-1')).toHaveTextContent(en.products.salesChannelSalesLinksOnly);
  expect(screen.getByText(en.products.unlisted)).toBeInTheDocument();
  expect(screen.queryByTestId('product-sales-links-only-open-1')).not.toBeInTheDocument();
  await openRowMenu();
  expect(await screen.findByRole('menuitem', { name: en.products.manage })).toBeInTheDocument();
  expect(screen.queryByTestId('copy-checkout-draft-1')).not.toBeInTheDocument();
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  await openRowMenu('Open Course');
  expect(await screen.findByTestId('copy-checkout-open-1')).not.toHaveAttribute('aria-disabled', 'true');
});

it('reuses the upload control with replacement details and hides earlier versions initially', async () => {
  const user = userEvent.setup();
  const base = initialProducts[0];
  if (!base) throw new Error('Missing product fixture');
  const latest: ProductDownloadAssetMetadata = {
    id: 'asset-2', lineageId: 'asset-1', versionNumber: 2, versionNote: 'Second edition', supersededAt: null,
    productId: 'download-1', fileName: 'book.pdf', contentType: 'application/pdf', sizeBytes: 1024,
    status: 'ready', createdAt: '2026-07-12T12:00:00.000Z', personalisationSizeExceeded: false,
  };
  await renderProductsPanel([], '/panel/products/download-1', [{ ...base, id: 'download-1', type: 'digital_download' }], [], [
    latest, { ...latest, id: 'asset-1', versionNumber: 1, versionNote: 'First edition', supersededAt: latest.createdAt },
  ]);
  expect(await screen.findByText('Second edition')).toBeVisible();
  expect(screen.getByText('First edition')).not.toBeVisible();
  await user.click(screen.getByText(en.products.previousVersions));
  expect(screen.getByText('First edition')).toBeVisible();
  expect(screen.getByText(en.products.deleteVersion)).toBeVisible();
  let beginBody: unknown;
  let completeBody: unknown;
  server.use(
    http.post('/api/products/:productId/downloads/upload', async ({ request }) => {
      beginBody = await request.json();
      return HttpResponse.json({ ok: true, data: {
        asset: { ...latest, id: 'asset-3', status: 'pending' },
        upload: { url: 'https://storage.example.test/product-download', headers: {}, expiresAt: '2026-07-12T12:15:00.000Z' },
      } });
    }),
    http.post('/api/products/:productId/downloads/:assetId/complete', async ({ request }) => {
      completeBody = await request.json();
      return HttpResponse.json({ ok: true, data: { asset: { ...latest, id: 'asset-3', versionNumber: 3 } } });
    }),
  );
  await user.click(screen.getByLabelText(en.products.versionNote));
  await user.paste('Corrected diagram');
  const replace = screen.getAllByRole('button', { name: en.products.uploadNewVersion })[0];
  if (!replace) throw new Error('Missing replacement action');
  await user.click(replace);
  await user.upload(screen.getByLabelText(en.products.downloadFileInput), new File(['content'], 'corrected.pdf', { type: 'application/pdf' }));
  await waitFor(() => expect(completeBody).toEqual({ replacesAssetId: 'asset-2', versionNote: 'Corrected diagram' }));
  expect(beginBody).toMatchObject({ replacesAssetId: 'asset-2', fileName: 'corrected.pdf' });
});

it('stops the old publish queue after leaving and returning to the list', async () => {
  const base = initialProducts[0];
  if (base === undefined) throw new Error('Missing fixture');
  let products = ['first', 'second'].map((id) => ({ ...base, id, title: id, slug: id }));
  const rendered = await renderProductsPanel([], '/panel/products', products);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const calls: string[] = [];
  server.use(
    http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products, stock: [] } })),
    http.post('/api/products/publish', async ({ request }) => {
      const input = updateProductInputSchema.parse(await request.json());
      calls.push(input.id);
      await held;
      products = products.map((product) => product.id === input.id ? { ...product, published: true } : product);
      return HttpResponse.json({ ok: true, data: { product: products.find((product) => product.id === input.id) } });
    }),
  );
  for (const id of ['first', 'second']) await userEvent.click(await screen.findByRole('checkbox', { name: `${en.studioEditor.select}: ${id}` }));
  await userEvent.click(within(screen.getByTestId('product-bulk-actions')).getByRole('button', { name: en.products.publish }));
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.products.publish }));
  await waitFor(() => expect(calls).toEqual(['first']));
  await userEvent.click(await screen.findByRole('link', { name: 'first' }));
  await userEvent.click(await screen.findByRole('link', { name: en.products.allProducts }));
  await screen.findByRole('checkbox', { name: `${en.studioEditor.select}: second` });
  release();
  await waitFor(() => expect(rendered.queryClient.isMutating()).toBe(0));
  expect(calls).toEqual(['first']);
  await waitFor(() => expect(screen.getAllByTestId('product-row')[0]).toHaveTextContent(en.products.published));
});

it('publishes selected products sequentially, stops on the first failure and retries only the remaining selection', async () => {
  const base = initialProducts[0];
  if (base === undefined) throw new Error('Missing fixture');
  let products = ['first', 'second', 'third'].map((id) => ({ ...base, id, title: id, slug: id }));
  await renderProductsPanel([], '/panel/products', products);
  const calls: string[] = [];
  let fail = true;
  let activeRequests = 0;
  let maximumRequests = 0;
  server.use(
    http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products, stock: [] } })),
    http.post('/api/products/publish', async ({ request }) => {
      const input = updateProductInputSchema.parse(await request.json());
      calls.push(input.id); activeRequests += 1; maximumRequests = Math.max(maximumRequests, activeRequests);
      await Promise.resolve();
      activeRequests -= 1;
      if (input.id === 'second' && fail) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Publication failed' } }, { status: 500 });
      products = products.map((product) => product.id === input.id ? { ...product, published: true } : product);
      return HttpResponse.json({ ok: true, data: { product: products.find((product) => product.id === input.id) } });
    }),
  );
  for (const id of ['first', 'second', 'third']) await userEvent.click(await screen.findByRole('checkbox', { name: `${en.studioEditor.select}: ${id}` }));
  await userEvent.click(within(screen.getByTestId('product-bulk-actions')).getByRole('button', { name: en.products.publish }));
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.products.publish }));
  await screen.findByText(`second: ${en.errors.messageInternal}`);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(calls).toEqual(['first', 'second']);
  expect(screen.getByRole('checkbox', { name: `${en.studioEditor.select}: first` })).not.toBeChecked();
  expect(screen.getByRole('checkbox', { name: `${en.studioEditor.select}: second` })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: `${en.studioEditor.select}: third` })).toBeChecked();
  fail = false;
  const retry = within(screen.getByTestId('product-bulk-actions')).getByRole('button', { name: en.products.publish });
  await waitFor(() => expect(retry).toBeEnabled());
  await userEvent.click(retry);
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.products.publish }));
  await waitFor(() => expect(screen.queryByTestId('product-bulk-actions')).not.toBeInTheDocument());
  expect(calls).toEqual(['first', 'second', 'second', 'third']);
  expect(maximumRequests).toBe(1);
});

it('keeps only checkout consents dirty after a partial product save and never resends successful details', async () => {
  const rendered = await renderProductsPanel([], '/panel/products/draft-1', initialProducts, initialPrices, [], [], [], [{
    id: 'newsletter', tenantId: 't1', key: 'newsletter', kind: 'optional_marketing', channel: 'email', doubleOptIn: false,
    documentRef: { mode: 'url', url: 'https://example.test/privacy' }, status: 'active', createdAt: '2026-07-12T10:00:00.000Z', updatedAt: '2026-07-12T10:00:00.000Z',
  }]);
  let consentSaves = 0;
  server.use(http.post('/api/products/access-items', () => {
    consentSaves += 1;
    if (consentSaves === 1) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Consent save failed' } }, { status: 500 });
    const product = rendered.updatedProduct();
    return HttpResponse.json({ ok: true, data: { product: { ...product, checkoutConsentDefinitionIds: ['newsletter'] } } });
  }));
  await userEvent.type(await screen.findByLabelText(en.products.titleLabel), ' revised');
  const consents = await screen.findByRole('combobox', { name: en.products.checkoutConsentsLabel });
  await waitFor(() => expect(consents).not.toHaveAttribute('aria-disabled', 'true'));
  await userEvent.click(consents);
  await userEvent.click(await screen.findByRole('option', { name: 'newsletter' }));
  await userEvent.keyboard('{Escape}');
  expect(screen.getByRole('button', { name: en.products.publish })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
  await screen.findByText(en.studioEditor.partial({ done: 1, total: 2, section: en.products.checkoutConsentsHeading }));
  expect(rendered.updateInputs).toHaveLength(1);
  expect(consentSaves).toBe(1);
  await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
  await waitFor(() => expect(screen.queryByRole('button', { name: en.studioEditor.save })).not.toBeInTheDocument());
  expect(rendered.updateInputs).toHaveLength(1);
  expect(consentSaves).toBe(2);
});
