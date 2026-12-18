import { screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { salesLinkInputSchema, salesLinkUpdateSchema } from '#core/domain/index.js';
import { PanelContextProvider } from '../panel-context.js';
import { SalesLinksPanel } from './SalesLinksPanel.js';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/server.js';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { SalesLinkEditor } from './SalesLinkEditor.js';
import { sampleBundleProducts, sampleSalesLink } from '../../../test/sales-link-fixtures.js';
import { formatValidityTime, parseValidityTime } from './validity-time.js';

beforeEach(() => {
  server.use(http.get('/api/products/:productId/prices', ({ params }) => HttpResponse.json({ ok: true, data: { prices: [{ id: `price-${String(params['productId'])}`, productId: params['productId'], tenantId: 't1', kind: 'one_time', interval: null, amountCents: 2500, currency: 'PLN', active: true, createdAt: '2026-10-08T10:00:00.000Z' }] } })));
});

const saveAfterChecks = async () => {
  await waitFor(() => expect(screen.queryByText(en.studioEditor.checking)).not.toBeInTheDocument());
  await userEvent.click(screen.getByRole('button', { name: en.salesLinks.save }));
};

it('saves reordered non-duplicated lines and workspace validity instants', async () => {
  const save = vi.fn();
  renderWithProviders(<SalesLinkEditor salesLink={sampleSalesLink} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  await userEvent.click(screen.getByRole('button', { name: `${en.salesLinks.moveDown}: 1` }));
  await saveAfterChecks();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ productIds: ['product-2', 'product-1', 'product-3'], listed: false, validFrom: null, validTo: null }));
});

it('does not save an empty bundle', async () => {
  const save = vi.fn();
  renderWithProviders(<SalesLinkEditor salesLink={{ ...sampleSalesLink, productIds: ['product-1'], active: false }} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  await userEvent.click(screen.getByRole('button', { name: en.common.remove }));
  await saveAfterChecks();
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent(en.salesLinks.invalid);
});

it('shows the configured cancel return address and submits it', async () => {
  const save = vi.fn();
  const cancelReturnUrl = 'https://sales.example.test/offer#details';
  renderWithProviders(<SalesLinkEditor salesLink={{ ...sampleSalesLink, cancelReturnUrl }} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  expect(screen.getByRole('textbox', { name: en.salesLinks.cancelReturnUrl })).toHaveValue(cancelReturnUrl);
  expect(screen.getByText(en.salesLinks.cancelReturnHelp)).toBeInTheDocument();
  await saveAfterChecks();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ cancelReturnUrl }));
});

it('submits null when the cancel return address is cleared', async () => {
  const save = vi.fn();
  renderWithProviders(<SalesLinkEditor salesLink={{ ...sampleSalesLink, cancelReturnUrl: 'https://sales.example.test/offer' }} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  await userEvent.clear(screen.getByRole('textbox', { name: en.salesLinks.cancelReturnUrl }));
  await saveAfterChecks();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ cancelReturnUrl: null }));
});

it('submits an entered cancel return address', async () => {
  const save = vi.fn();
  const cancelReturnUrl = 'https://sales.example.test/offer#pricing';
  renderWithProviders(<SalesLinkEditor salesLink={sampleSalesLink} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  await userEvent.type(screen.getByRole('textbox', { name: en.salesLinks.cancelReturnUrl }), cancelReturnUrl);
  await saveAfterChecks();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ cancelReturnUrl }));
});

it('round-trips unchanged variant metadata and accepts a platform cover path', async () => {
  const save = vi.fn();
  const { variantGroup, variantLabel } = sampleSalesLink;
  const coverUrl = '/api/public/assets/product-cover/bundle.png';
  renderWithProviders(<SalesLinkEditor salesLink={{ ...sampleSalesLink, coverUrl }} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  expect(screen.getByRole('textbox', { name: en.salesLinks.variantGroup })).toHaveValue(variantGroup);
  expect(screen.getByRole('textbox', { name: en.salesLinks.variantLabel })).toHaveValue(variantLabel);
  expect(screen.getByRole('textbox', { name: en.salesLinks.coverUrl })).toHaveValue(coverUrl);
  await saveAfterChecks();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ variantGroup, variantLabel, coverUrl }));
});

it('requires a complete variant pair and clears the saved fields when emptied', async () => {
  const save = vi.fn();
  renderWithProviders(<SalesLinkEditor salesLink={sampleSalesLink} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  await userEvent.clear(screen.getByRole('textbox', { name: en.salesLinks.variantGroup }));
  await saveAfterChecks();
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent(en.salesLinks.invalid);
  await userEvent.clear(screen.getByRole('textbox', { name: en.salesLinks.variantLabel }));
  await userEvent.clear(screen.getByRole('textbox', { name: en.salesLinks.coverUrl }));
  await saveAfterChecks();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ variantGroup: null, variantLabel: null, coverUrl: null }));
});

it('allows an inactive draft with unpublished products but blocks activation', async () => {
  const save = vi.fn();
  renderWithProviders(<SalesLinkEditor salesLink={{ ...sampleSalesLink, active: false }} products={sampleBundleProducts.map((product) => ({ ...product, published: false }))} onSave={save} onCancel={() => undefined} />);
  expect(screen.getByText(en.studioEditor.unpublished)).toBeInTheDocument();
  expect(screen.getByRole('switch', { name: en.salesLinks.active })).toBeDisabled();
  await saveAfterChecks();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ active: false }));
});

it('keeps an active link unsavable while prices are unavailable, then retries the prerequisite check', async () => {
  let unavailable = true;
  server.use(http.get('/api/products/:productId/prices', ({ params }) => unavailable
    ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Unavailable prices' } }, { status: 500 })
    : HttpResponse.json({ ok: true, data: { prices: [{ id: `price-${String(params['productId'])}`, productId: params['productId'], tenantId: 't1', kind: 'one_time', interval: null, amountCents: 2500, currency: 'PLN', active: true, createdAt: '2026-10-08T10:00:00.000Z' }] } })));
  const save = vi.fn();
  renderWithProviders(<SalesLinkEditor salesLink={sampleSalesLink} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  await screen.findByText(en.studioEditor.priceUnavailable);
  expect(screen.getByRole('button', { name: en.salesLinks.save })).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
  unavailable = false;
  await userEvent.click(screen.getByRole('button', { name: en.common.retry }));
  await waitFor(() => expect(screen.queryByText(en.studioEditor.priceUnavailable)).not.toBeInTheDocument());
  await saveAfterChecks();
  expect(save).toHaveBeenCalledOnce();
});

it.each([false, true])('accepts one local one-time price alongside recurring, imported and inactive prices: active=%s', async (active) => {
  server.use(http.get('/api/products/:productId/prices', ({ params }) => {
    const price = { id: `price-${String(params['productId'])}`, productId: params['productId'], tenantId: 't1', kind: 'one_time', interval: null, amountCents: 2500, currency: 'PLN', active: true, createdAt: '2026-10-08T10:00:00.000Z' };
    return HttpResponse.json({ ok: true, data: { prices: [price, { ...price, id: `${price.id}-monthly`, kind: 'recurring', interval: 'month', currency: 'EUR' }, { ...price, id: `${price.id}-inactive`, active: false }, { ...price, id: `${price.id}-imported`, imported: true }] } });
  }));
  const save = vi.fn();
  renderWithProviders(<SalesLinkEditor salesLink={{ ...sampleSalesLink, active }} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  await waitFor(() => expect(screen.queryByText(en.studioEditor.checking)).not.toBeInTheDocument());
  expect(screen.queryByText(en.studioEditor.singlePrice)).not.toBeInTheDocument();
  expect(screen.queryByText(en.studioEditor.currencies)).not.toBeInTheDocument();
  if (!active) await userEvent.click(screen.getByRole('switch', { name: en.salesLinks.active }));
  await saveAfterChecks();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ active: true }));
});

it('activates and saves a link with one base price and one additional currency per product', async () => {
  server.use(http.get('/api/products/:productId/prices', ({ params }) => {
    const price = { id: `price-${String(params['productId'])}`, productId: params['productId'], tenantId: 't1', kind: 'one_time', interval: null, amountCents: 2500, currency: 'PLN', active: true, createdAt: '2026-10-08T10:00:00.000Z' };
    return HttpResponse.json({ ok: true, data: { prices: [price, { ...price, id: `${price.id}-eur`, currency: 'EUR', amountCents: 500 }] } });
  }));
  const save = vi.fn();
  renderWithProviders(<SalesLinkEditor salesLink={{ ...sampleSalesLink, active: false }} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  await waitFor(() => expect(screen.queryByText(en.studioEditor.checking)).not.toBeInTheDocument());
  expect(screen.getByRole('switch', { name: en.salesLinks.active })).toBeEnabled();
  await userEvent.click(screen.getByRole('switch', { name: en.salesLinks.active }));
  await saveAfterChecks();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ active: true }));
});

it('requires a single eligible price and a shared currency before activation', async () => {
  server.use(http.get('/api/products/:productId/prices', ({ params }) => {
    const price = { id: `price-${String(params['productId'])}`, productId: params['productId'], tenantId: 't1', kind: 'one_time', interval: null, amountCents: 2500, currency: params['productId'] === 'product-1' ? 'EUR' : 'PLN', active: true, createdAt: '2026-10-08T10:00:00.000Z' };
    return HttpResponse.json({ ok: true, data: { prices: params['productId'] === 'product-2' ? [price, { ...price, id: 'extra-price' }] : [price] } });
  }));
  renderWithProviders(<SalesLinkEditor salesLink={{ ...sampleSalesLink, active: false }} products={sampleBundleProducts} onSave={() => undefined} onCancel={() => undefined} />);
  await screen.findByText(en.studioEditor.singlePrice);
  expect(screen.getByText(en.studioEditor.currencies)).toBeInTheDocument();
  expect(screen.getByRole('switch', { name: en.salesLinks.active })).toBeDisabled();
});

it.each([
  ['cancel', '1'], ['save', '1'], ['cancel', '%221%22'], ['save', '%221%22'],
])('clears the product-prefilled sales-link query on %s with new=%s', async (operation, newValue) => {
  let created: ReturnType<typeof salesLinkInputSchema.parse> | null = null;
  server.use(
    http.get('/api/sales-links', () => HttpResponse.json({ ok: true, data: { salesLinks: [] } })),
    http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: sampleBundleProducts, stock: [] } })),
    http.get('/api/tenant/routing', () => HttpResponse.json({ ok: true, data: { routing: { tenantHost: 'example.org', storageCorsOrigins: [], canonicalOrigin: 'https://example.org', customDomains: [], customDomainTarget: 'example.org', apexDomainsSupported: false, canAddCustomDomain: false } } })),
    http.post('/api/sales-links', async ({ request }) => {
      created = salesLinkInputSchema.parse(await request.json());
      return HttpResponse.json({ ok: true, data: { salesLink: { ...sampleSalesLink, ...created } } });
    }),
  );
  const root = createRootRoute();
  const route = createRoute({ getParentRoute: () => root, path: '/panel/products/sales-links', component: SalesLinksPanel });
  const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: [`/panel/products/sales-links?new=${newValue}&product=product-2`] }) });
  await router.load();
  renderWithProviders(<PanelContextProvider value={{ tenant: { id: 't1', slug: 'workspace', name: 'Workspace', staffRole: 'owner', memberId: null }, email: 'owner@example.test', emailVerified: true }}><RouterProvider router={router} /></PanelContextProvider>);
  const editor = await screen.findByTestId('sales-link-editor');
  const product = sampleBundleProducts.find((entry) => entry.id === 'product-2');
  if (product === undefined) throw new Error('Missing product fixture');
  expect(within(editor).getByText(`1. ${product.title}`)).toBeInTheDocument();
  expect(within(editor).getAllByRole('button', { name: en.common.remove })).toHaveLength(1);
  if (operation === 'cancel') await userEvent.click(within(editor).getByRole('button', { name: en.common.cancel }));
  else {
    await userEvent.type(within(editor).getByRole('textbox', { name: en.salesLinks.internalTitle }), 'New bundle');
    await userEvent.type(within(editor).getByRole('textbox', { name: en.salesLinks.publicHeading }), 'Bundle heading');
    await userEvent.type(within(editor).getByRole('textbox', { name: en.salesLinks.slug }), 'new-bundle');
    await saveAfterChecks();
  }
  await waitFor(() => expect(screen.queryByTestId('sales-link-editor')).not.toBeInTheDocument());
  expect(router.state.location.searchStr).toBe('');
  expect(router.state.location.pathname).toBe('/panel/products/sales-links');
  if (operation === 'save') expect(created).toMatchObject({ productIds: ['product-2'], active: false });
  else expect(created).toBeNull();
});

it('keeps Save disabled for an active link until price checks finish', async () => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  server.use(http.get('/api/products/:productId/prices', async () => { await held; }, { once: true }));
  const save = vi.fn();
  renderWithProviders(<SalesLinkEditor salesLink={sampleSalesLink} products={sampleBundleProducts} onSave={save} onCancel={() => undefined} />);
  expect(screen.getByText(en.studioEditor.checking)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: en.salesLinks.save })).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
  release();
  await waitFor(() => expect(screen.getByRole('button', { name: en.salesLinks.save })).toBeEnabled());
});

it.each([false, true])('deactivates with a strict update payload and displays a server failure: %s', async (fails) => {
  const link = { ...sampleSalesLink, cancelReturnUrl: 'https://sales.example.test/return' };
  let current = link;
  let submitted: unknown;
  server.use(
    http.get('/api/sales-links', () => HttpResponse.json({ ok: true, data: { salesLinks: [current] } })),
    http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: sampleBundleProducts, stock: [] } })),
    http.post('/api/sales-links/:id', async ({ request }) => {
      submitted = await request.json();
      const input = salesLinkUpdateSchema.parse(submitted);
      if (fails) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Update failed' } }, { status: 500 });
      current = { ...current, active: input.active, revision: current.revision + 1 };
      return HttpResponse.json({ ok: true, data: { salesLink: current } });
    }),
  );
  const root = createRootRoute();
  const route = createRoute({ getParentRoute: () => root, path: '/panel/products/sales-links', component: SalesLinksPanel });
  const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: ['/panel/products/sales-links'] }) });
  await router.load();
  renderWithProviders(<PanelContextProvider value={{ tenant: { id: 't1', slug: 'workspace', name: 'Workspace', staffRole: 'owner', memberId: null }, email: 'owner@example.test', emailVerified: true }}><RouterProvider router={router} /></PanelContextProvider>);
  await userEvent.click(await screen.findByRole('button', { name: en.salesLinks.deactivate }));
  await waitFor(() => expect(submitted).toBeDefined());
  expect(salesLinkUpdateSchema.safeParse(submitted).success).toBe(true);
  expect(submitted).toMatchObject({ active: false, expectedRevision: link.revision, cancelReturnUrl: link.cancelReturnUrl });
  if (fails) {
    expect(await screen.findByRole('alert')).toHaveTextContent(en.errors.messageInternal);
    expect(screen.getByRole('button', { name: en.salesLinks.deactivate })).toBeEnabled();
  } else expect(await screen.findByRole('button', { name: en.salesLinks.activate })).toBeEnabled();
});

describe('workspace validity time', () => {
  it('converts winter and summer wall times independently of the browser timezone', () => {
    expect(parseValidityTime('2026-01-10T12:00', 'Europe/Warsaw')).toBe('2026-01-10T11:00:00.000Z');
    expect(parseValidityTime('2026-07-10T12:00', 'Europe/Warsaw')).toBe('2026-07-10T10:00:00.000Z');
    expect(formatValidityTime('2026-07-10T10:00:00.000Z', 'Europe/Warsaw')).toBe('2026-07-10T12:00');
  });
  it('rejects nonexistent daylight saving wall times', () => {
    expect(parseValidityTime('2026-03-29T02:30', 'Europe/Warsaw')).toBeUndefined();
  });
});
