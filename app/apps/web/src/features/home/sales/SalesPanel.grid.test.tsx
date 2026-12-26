import { renderWithProviders } from '../../../test/render.js';
import { sampleBundleOrder } from '../../../test/sales-link-fixtures.js';
import { OrderDetailPage } from './OrderDetailPage.js';
import { useHeldInvoiceScan } from './use-held-invoice-scan.js';
import { act, fireEvent, render as renderReact, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { listLayoutSchema, type ListLayout, type OrderListItem } from '#core/domain/index.js';
import { z } from 'zod';

import { loadStudioDataGrid, reloadStudioGridPage } from '../../../components/ui/data-grid/load-studio-data-grid.js';
import { en } from '../../../i18n/en.js';
import { LanguageProvider } from '../../../i18n/index.js';
import { pl } from '../../../i18n/pl.js';
import { clearListLayoutCopies } from '../../../theme-mode.js';
import { server } from '../../../test/server.js';
import { PanelContextProvider, type PanelContextValue } from '../panel-context.js';
import { validateOrdersSearch } from './order-filters.js';
import { SalesPanel } from './SalesPanel.js';
import { orderInvoiceRequestKind } from './OrderInvoiceCells.js';
import { heldInvoice } from './sales-test-fixtures.js';

vi.mock('../../../components/ui/data-grid/load-studio-data-grid.js', async (importOriginal) => {
  const actual = await importOriginal<{ loadStudioDataGrid: typeof loadStudioDataGrid }>();
  return { loadStudioDataGrid: vi.fn(actual.loadStudioDataGrid), reloadStudioGridPage: vi.fn() };
});

const gridLoader = vi.mocked(loadStudioDataGrid);

const billing = (nip: string | null) => ({ nip, companyName: 'Sample buyer', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' });

const issuedInvoice = (orderId: string) => ({
  id: `invoice-${orderId}`, tenantId: 't1', orderId, status: 'issued' as const, provider: 'ifirma' as const, providerInvoiceId: '1', invoiceNumber: 'FV/1',
  pdfUrl: null, error: null, issuedAt: '2026-11-20T10:00:00.000Z', createdAt: '2026-11-20T10:00:00.000Z',
});

const order = (id: string, overrides: Partial<OrderListItem> = {}): OrderListItem => ({
  id, tenantId: 't1', memberId: 'm1', productId: 'p1', priceId: null, kind: 'one_time', status: 'paid', amountCents: 4900,
  currency: 'PLN', provider: 'stripe', providerObjectIds: {}, couponId: null, discountCents: 0, couponCode: null,
  createdAt: '2026-11-20T10:00:00.000Z', memberEmail: `${id}@example.com`, memberName: null, productTitle: 'Workshop', mode: 'live',
  ...overrides,
});

const orders = [
  order('issued', { billing: billing('5555555555'), invoiceRequested: true }),
  order('company', { billing: billing('5555555555'), invoice: null, invoiceRequested: true }),
  order('private', { billing: billing(null) }),
  order('nobilling', { billing: null, invoiceRequested: false }),
];

const savedLayout: ListLayout = {
  version: 1,
  columns: [
    { field: 'amount', visible: true, width: 150 },
    { field: 'legacy', visible: true },
    { field: 'date', visible: true },
    { field: 'member', visible: true },
    { field: 'product', visible: true },
    { field: 'kind', visible: false },
    { field: 'coupon', visible: false },
    { field: 'source', visible: false },
    { field: 'status', visible: true },
    { field: 'fulfilment', visible: false },
  ],
  sort: { field: 'amount', direction: 'asc' },
  filters: { status: 'paid', legacy: 'x' },
};

const allColumnsLayout: ListLayout = {
  version: 1,
  columns: ['member', 'product', 'date', 'kind', 'amount', 'coupon', 'source', 'status', 'fulfilment', 'invoice', 'invoiceRequested', 'billing', 'orderNumber'].map((field) => ({ field, visible: true })),
  sort: null,
  filters: {},
};

const ownerContext: PanelContextValue = { tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: 'm1' }, userId: 'u1', email: 'owner@example.com', emailVerified: true };

interface Recorded { list: URLSearchParams[]; exports: URLSearchParams[]; packing: URLSearchParams[]; saves: unknown[]; resets: number }

const serve = (layout: ListLayout | null, rows: OrderListItem[] = orders, total?: number, secondPageRows = rows): Recorded => {
  const recorded: Recorded = { list: [], exports: [], packing: [], saves: [], resets: 0 };
  server.use(
    http.get('/api/panel/list-layouts/orders', () => HttpResponse.json({ ok: true, data: { layout } })),
    http.put('/api/panel/list-layouts/orders', async ({ request }) => {
      const body: unknown = await request.json();
      recorded.saves.push(body);
      return HttpResponse.json({ ok: true, data: body });
    }),
    http.delete('/api/panel/list-layouts/orders', () => { recorded.resets += 1; return HttpResponse.json({ ok: true, data: { reset: true } }); }),
    http.get('/api/orders', ({ request }) => {
      const params = new URL(request.url).searchParams;
      recorded.list.push(params);
      const requested = params.get('invoiceRequested');
      const pageRows = params.get('page') === '2' ? secondPageRows : rows;
      const filtered = requested === null ? pageRows : pageRows.filter((row) => orderInvoiceRequestKind(row) === requested);
      return HttpResponse.json({ ok: true, data: { orders: filtered, total: total ?? filtered.length, page: Number(params.get('page') ?? 1), pageSize: 25, sources: [] } });
    }),
    http.get('/api/orders/export', ({ request }) => {
      recorded.exports.push(new URL(request.url).searchParams);
      return HttpResponse.json({ ok: true, data: { filename: 'sales.csv', mimeType: 'text/csv', content: 'date' } });
    }),
    http.get('/api/orders/packing-list', ({ request }) => {
      recorded.packing.push(new URL(request.url).searchParams);
      return HttpResponse.json({ ok: true, data: { filename: 'packing-list.csv', mimeType: 'text/csv', content: 'date' } });
    }),
  );
  return recorded;
};

const render = async ({ path = '/panel/sales', language = 'en', context = ownerContext }: { path?: string; language?: 'en' | 'pl'; context?: PanelContextValue } = {}) => {
  window.localStorage.setItem('together-language', language);
  const rootRoute = createRootRoute();
  const route = createRoute({ getParentRoute: () => rootRoute, path: '/panel/sales', validateSearch: validateOrdersSearch, component: SalesPanel });
  const router = createRouter({ routeTree: rootRoute.addChildren([route]), history: createMemoryHistory({ initialEntries: [path] }) });
  await router.load();
  const panel = (value: PanelContextValue) => <LanguageProvider><PanelContextProvider value={value}><RouterProvider router={router} /></PanelContextProvider></LanguageProvider>;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const withClient = (value: PanelContextValue) => <QueryClientProvider client={queryClient}>{panel(value)}</QueryClientProvider>;
  const rendered = renderReact(withClient(context));
  const switchContext = (value: PanelContextValue) => rendered.rerender(withClient(value));
  return { ...rendered, router, switchContext };
};

const headers = () => within(screen.getByTestId('sales-grid')).getAllByRole('columnheader', { hidden: true }).map((header) => header.textContent);

beforeEach(() => {
  gridLoader.mockReset();
  vi.mocked(reloadStudioGridPage).mockClear();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined,
    addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
  }));
  server.use(
    http.get('/api/orders/consumer-sales-summary', ({ request }) => {
      const params = new URL(request.url).searchParams;
      return HttpResponse.json({ ok: true, data: { from: params.get('from'), to: params.get('to'), timezone: 'Europe/Warsaw', currency: 'PLN', rates: [], totals: { orderCount: 0, lineCount: 0, netCents: 0, vatCents: 0, grossCents: 0 }, orderIds: [], orders: [], generatedAt: '2026-12-01T10:00:00.000Z', details: [], refundsNeedingManualAllocation: { count: 0, grossCents: 0, rows: [] }, foreignOrders: [], crossBorderOrders: [], refundsToReconcile: [], ordersNeedingManualHandling: [] } }, { headers: { 'x-consumer-sales-version': '3' } });
    }),
    http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [] } })),
    http.get('/api/coupons/options', () => HttpResponse.json({ ok: true, data: { coupons: [] } })),
    http.get('/api/orders/reconciliation', () => HttpResponse.json({ ok: true, data: { rows: [], checkedThrough: '2026-11-20T10:00:00.000Z' } })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('orders grid', () => {
  it('shows a table skeleton while the grid module loads', async () => {
    let finishLoading: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { finishLoading = resolve; });
    gridLoader.mockImplementationOnce(async () => {
      await pending;
      return import('../../../components/ui/data-grid/StudioDataGrid.js');
    });
    serve(null);
    await render();
    expect(await screen.findByText(en.dataGrid.loading)).toBeInTheDocument();
    expect(screen.queryByTestId('sales-grid')).not.toBeInTheDocument();
    finishLoading();
    expect(await screen.findByTestId('sales-grid')).toBeInTheDocument();
    expect(screen.queryByText(en.dataGrid.loading)).not.toBeInTheDocument();
  });

  it('offers a full reload without changing the sales URL when the grid chunk is missing', async () => {
    const user = userEvent.setup();
    gridLoader.mockRejectedValue(new Error('Grid chunk unavailable'));
    serve(null);
    const { router } = await render({ language: 'pl', path: '/panel/sales?billing=company&search=buyer' });
    expect(await screen.findByText(pl.dataGrid.loadFailed)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: pl.dataGrid.reloadPage }));
    expect(reloadStudioGridPage).toHaveBeenCalledOnce();
    expect(gridLoader).toHaveBeenCalledOnce();
    expect(router.state.location.href).toBe('/panel/sales?billing=company&search=buyer');
  });

  it('renders phone cards without asking for the grid module', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined,
      addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
    }));
    serve(null);
    await render();
    expect(await screen.findByTestId('sales-cards')).toBeInTheDocument();
    expect(gridLoader).not.toHaveBeenCalled();
  });

  it('shows the invoice state, never empty, and recorded billing data', async () => {
    serve(allColumnsLayout, orders.map((row) => (row.id === 'issued' ? { ...row, invoice: issuedInvoice(row.id) } : row)));
    await render();
    const rows = await screen.findAllByTestId('sales-row');
    expect(rows.map((row) => within(row).getByTestId('sales-invoice-state').textContent))
      .toEqual([en.sales.invoiceStatuses.issued, en.sales.noInvoice, en.sales.noInvoice, en.sales.noInvoice]);
    expect(rows.map((row) => within(row).getByTestId('sales-billing-state').textContent))
      .toEqual([en.sales.billings.company, en.sales.billings.company, en.sales.billings.private, en.sales.billings.none]);
    expect(within(rows[1] ?? document.body).getByTestId('sales-invoice-state')).toHaveAccessibleDescription(en.sales.noInvoiceHint);
    expect(within(rows[2] ?? document.body).getByTestId('sales-billing-state')).toHaveAccessibleDescription(en.sales.billingHints.private);
    expect(screen.getByTestId('studio-grid-count')).toHaveTextContent(en.sales.orderCount({ count: 4 }));
    expect(screen.queryAllByTestId('sales-billing-caption')).toEqual([]);
    expect(rows.map((row) => within(row).getByTestId('sales-invoice-request-state').textContent))
      .toEqual(['Yes', 'Yes', 'Unknown', 'No']);
    expect(screen.queryAllByTestId('sales-invoice-request-caption')).toEqual([]);
  });

  it('shows the mockup columns by default, with billing data and the invoice request as captions under the invoice state', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width') && !query.includes('599'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined,
      addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
    }));
    const recorded = serve(null);
    await render();
    const rows = await screen.findAllByTestId('sales-row');
    expect(headers().slice(1)).toEqual([
      en.sales.member, en.sales.product, en.sales.date, en.sales.amount, en.sales.status, en.shipping.fulfilmentColumn, en.sales.invoiceColumn,
    ]);
    expect(screen.queryAllByTestId('sales-billing-state')).toEqual([]);
    expect(screen.queryAllByTestId('sales-invoice-request-state')).toEqual([]);
    expect(rows.map((row) => within(row).queryByTestId('sales-invoice-request-caption')?.textContent ?? null))
      .toEqual(['Requested: Yes', 'Requested: Yes', null, 'Requested: No']);
    expect(rows.map((row) => within(row).getByTestId('sales-billing-caption').textContent))
      .toEqual([en.sales.billings.company, en.sales.billings.company, en.sales.billings.private, en.sales.billings.none]);
    expect(within(rows[2] ?? document.body).getByTestId('sales-billing-caption')).toHaveAccessibleDescription(en.sales.billingHints.private);
    await user.click(screen.getByRole('columnheader', { name: en.sales.invoiceColumn }));
    await user.keyboard('{Control>}{Enter}{/Control}');
    await user.click(await screen.findByRole('menuitem', { name: en.dataGrid.filter }));
    const popover = await screen.findByRole('dialog', { name: en.dataGrid.filterTitle({ column: en.sales.invoiceColumn }) });
    within(popover).getByRole('combobox', { name: en.sales.invoiceData }).focus();
    await user.keyboard('{ArrowDown}');
    await user.click(await screen.findByRole('option', { name: en.sales.billings.company }));
    await waitFor(() => expect(recorded.list.at(-1)?.get('billing')).toBe('company'));
  });

  it('applies the saved layout, drops an unknown column and filter, appends a new column, and sends the saved sort and filter', async () => {
    const recorded = serve(savedLayout);
    await render();
    await waitFor(() => expect(headers()).toContain(en.sales.amount));
    await waitFor(() => expect(headers().slice(1)).toEqual([
      en.sales.amount, en.sales.date, en.sales.member, en.sales.product, en.sales.status, en.sales.invoiceColumn,
    ]));
    await waitFor(() => expect(recorded.list.at(-1)?.get('status')).toBe('paid'));
    expect(recorded.list.at(-1)?.get('sortBy')).toBe('amountCents');
    expect(recorded.list.at(-1)?.get('sortDirection')).toBe('asc');
    expect(recorded.list.at(-1)?.has('legacy')).toBe(false);
    expect(screen.getByRole('button', { name: en.dataGrid.removeFilter({ filter: `${en.sales.status}: ${en.sales.paid}` }) })).toBeInTheDocument();
  });

  it('lets the URL filters win over the saved ones and exports with exactly the grid filters and sort', async () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:sales');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const recorded = serve(savedLayout);
    await render({ path: '/panel/sales?invoice=without&billing=company' });
    await waitFor(() => expect(recorded.list.at(-1)?.get('sortBy')).toBe('amountCents'));
    const last = recorded.list.at(-1);
    expect([last?.get('invoice'), last?.get('billing'), last?.get('status')]).toEqual(['without', 'company', null]);
    await userEvent.click(screen.getByRole('button', { name: en.sales.exportMenu }));
    await userEvent.click(screen.getByTestId('sales-export-csv'));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    const exported = recorded.exports[0];
    expect([...(exported?.entries() ?? [])].sort()).toEqual([
      ['billing', 'company'], ['format', 'csv'], ['invoice', 'without'], ['sortBy', 'amountCents'], ['sortDirection', 'asc'],
    ]);
  });

  it('passes billing to sales exports in both-modes view but only mode and fulfilment to the packing list', async () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:sales');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const recorded = serve(null);
    await render({ path: '/panel/sales?billing=company&fulfilmentStatus=to_pack' });
    await waitFor(() => expect(recorded.list.at(-1)?.get('billing')).toBe('company'));
    expect(recorded.list.at(-1)?.has('mode')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: en.sales.exportMenu }));
    for (const id of ['sales-export-csv', 'sales-export-json']) expect(screen.getByTestId(id)).toHaveTextContent('Live orders only, following the current filters; the selection does not affect the export.');
    await userEvent.click(screen.getByTestId('sales-export-csv'));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole('button', { name: en.sales.exportMenu }));
    await userEvent.click(screen.getByTestId('sales-export-json'));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2));
    await userEvent.click(screen.getByRole('button', { name: en.sales.exportMenu }));
    expect(screen.getByText(en.shipping.packingListFilterHint)).toBeVisible();
    await userEvent.click(screen.getByTestId('sales-packing-list'));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(3));
    expect(recorded.exports.map((query) => [...query.entries()].sort())).toEqual([
      [['billing', 'company'], ['format', 'csv'], ['fulfilmentStatus', 'to_pack']],
      [['billing', 'company'], ['format', 'json'], ['fulfilmentStatus', 'to_pack']],
    ]);
    expect(recorded.packing.map((query) => [...query.entries()].sort())).toEqual([
      [['format', 'csv'], ['fulfilmentStatus', 'to_pack'], ['mode', 'live']],
    ]);
  });

  it('syncs same-route navigation and caps the search shared by the URL, request and export', async () => {
    const user = userEvent.setup();
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:sales');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const recorded = serve(null, [order('held', { invoice: heldInvoice('held') })], 50);
    const { router } = await render({ path: '/panel/sales?search=old' });
    const search = await screen.findByTestId('sales-search');
    expect(search).toHaveValue('old');
    await screen.findAllByTestId('sales-row');
    const next = await screen.findByRole('button', { name: 'Go to next page' });
    await waitFor(() => expect(next).toBeEnabled());
    await user.click(next);
    await waitFor(() => expect(recorded.list.at(-1)?.get('page')).toBe('2'));
    const checkbox = await screen.findByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: held` });
    await user.click(checkbox);
    expect(checkbox).toBeChecked();

    await act(async () => { await router.navigate({ to: '/panel/sales', search: { search: 'new' } }); });
    expect(search).toHaveValue('new');
    expect(screen.getByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: held` })).not.toBeChecked();
    await waitFor(() => expect(recorded.list.at(-1)?.get('search')).toBe('new'));
    expect(recorded.list.at(-1)?.get('page')).toBe('1');

    const capped = 'x'.repeat(200);
    await user.clear(search);
    await user.paste(`  ${capped}extra  `);
    await waitFor(() => expect(recorded.list.at(-1)?.get('search')).toBe(capped));
    expect(router.state.location.search).toEqual({ search: capped });
    await user.click(screen.getByRole('button', { name: en.sales.exportMenu }));
    await user.click(screen.getByTestId('sales-export-csv'));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledOnce());
    expect(recorded.exports.at(-1)?.get('search')).toBe(capped);
  });

  it('counts orders where the buyer asked for an invoice with one click and removes the chip from the keyboard', async () => {
    const user = userEvent.setup();
    const recorded = serve(null);
    const { router } = await render();
    await screen.findAllByTestId('sales-row');
    const quick = screen.getByRole('button', { name: en.sales.invoiceRequestedColumn });
    expect(quick).toHaveAttribute('aria-pressed', 'false');
    await user.click(quick);
    await waitFor(() => expect(recorded.list.at(-1)?.get('invoiceRequested')).toBe('yes'));
    await waitFor(() => expect(screen.getByTestId('studio-grid-count')).toHaveTextContent(en.sales.orderCount({ count: 2 })));
    expect(router.state.location.search).toEqual({ invoiceRequested: 'yes' });
    expect(screen.getByRole('button', { name: en.sales.invoiceRequestedColumn })).toHaveAttribute('aria-pressed', 'true');
    const chip = screen.getByRole('button', { name: en.dataGrid.removeFilter({ filter: `${en.sales.invoiceRequestedColumn}: ${en.sales.invoiceRequestedStates.yes}` }) });
    chip.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(recorded.list.at(-1)?.has('invoiceRequested')).toBe(false));
    expect(screen.queryByRole('group', { name: en.dataGrid.activeFilters })).toBeNull();
    await waitFor(() => expect(recorded.saves.length).toBeGreaterThan(0), { timeout: 3000 });
    expect(recorded.saves.at(-1)).toMatchObject({ layout: { filters: {} } });
  });

  it.each([
    { column: en.sales.invoiceRequestedColumn, choice: en.sales.invoiceRequestedStates.no, key: 'invoiceRequested', value: 'no' },
    { column: en.sales.invoiceData, choice: en.sales.withBillingData, key: 'billing', value: 'requested' },
  ])('filters via the $column column menu', async ({ column, choice, key, value }) => {
    const user = userEvent.setup();
    const recorded = serve(allColumnsLayout);
    await render();
    await screen.findAllByTestId('sales-row');
    await user.click(screen.getByRole('columnheader', { name: column }));
    await user.keyboard('{Control>}{Enter}{/Control}');
    await user.click(await screen.findByRole('menuitem', { name: en.dataGrid.filter }));
    const popover = await screen.findByRole('dialog', { name: en.dataGrid.filterTitle({ column }) });
    within(popover).getByRole('combobox', { name: column }).focus();
    await user.keyboard('{ArrowDown}');
    await user.click(await screen.findByRole('option', { name: choice }));
    await waitFor(() => expect(recorded.list.at(-1)?.get(key)).toBe(value));
  });

  it('filters from a column menu through a keyboard-operable popover', async () => {
    const user = userEvent.setup();
    const recorded = serve(null);
    await render();
    await screen.findAllByTestId('sales-row');
    const header = screen.getByRole('columnheader', { name: en.sales.invoiceColumn });
    await user.click(header);
    await user.keyboard('{Control>}{Enter}{/Control}');
    await screen.findByRole('menuitem', { name: en.dataGrid.filter });
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(screen.getByRole('menuitem', { name: en.dataGrid.filter })).toHaveFocus());
    await user.keyboard('{Enter}');
    const popover = await screen.findByRole('dialog', { name: en.dataGrid.filterTitle({ column: en.sales.invoiceColumn }) });
    const select = within(popover).getByRole('combobox', { name: en.sales.invoiceColumn });
    select.focus();
    await user.keyboard('{ArrowDown}');
    await user.click(await screen.findByRole('option', { name: en.sales.invoiceWithout }));
    await waitFor(() => expect(recorded.list.at(-1)?.get('invoice')).toBe('without'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: en.dataGrid.filterTitle({ column: en.sales.invoiceColumn }) })).toBeNull());
    expect(screen.getByRole('button', { name: en.dataGrid.removeFilter({ filter: `${en.sales.invoiceColumn}: ${en.sales.invoiceWithout}` }) })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: en.dataGrid.clearAll }));
    await waitFor(() => expect(recorded.list.at(-1)?.has('invoice')).toBe(false));
  });

  it('shows, hides and reorders columns from the keyboard, saves the layout and resets it', async () => {
    const user = userEvent.setup();
    const recorded = serve(null);
    await render();
    await screen.findAllByTestId('sales-row');
    screen.getByRole('button', { name: en.dataGrid.columns }).focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: en.dataGrid.columnsDialogTitle });
    within(dialog).getByRole('checkbox', { name: en.sales.invoiceColumn }).focus();
    await user.keyboard(' ');
    await waitFor(() => expect(headers()).not.toContain(en.sales.invoiceColumn));
    within(dialog).getByRole('button', { name: en.dataGrid.moveUp({ column: en.sales.product }) }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(headers().slice(1, 3)).toEqual([en.sales.product, en.sales.member]));
    expect(within(dialog).getByRole('button', { name: en.dataGrid.moveUp({ column: en.sales.product }) })).toBeDisabled();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: en.dataGrid.moveDown({ column: en.sales.product }) })).toHaveFocus());
    expect(within(dialog).getByRole('button', { name: en.dataGrid.moveDown({ column: en.sales.orderNumber }) })).toBeDisabled();
    await waitFor(() => expect(recorded.saves.length).toBe(1), { timeout: 3000 });
    expect(recorded.saves[0]).toMatchObject({ layout: { version: 1, sort: null, filters: {} } });
    const { layout } = z.object({ layout: listLayoutSchema }).parse(recorded.saves[0]);
    const savedColumns = layout.columns;
    expect(savedColumns.slice(0, 2).map((column) => column.field)).toEqual(['product', 'member']);
    expect(savedColumns.find((column) => column.field === 'invoice')?.visible).toBe(false);
    expect(window.localStorage.getItem('together-list-layout:orders:t1:u1')).toBe(JSON.stringify(layout));
    expect(Array.from({ length: window.localStorage.length }, (_, index) => window.localStorage.key(index))).not.toEqual(expect.arrayContaining([expect.stringContaining('@')]));
    await user.click(within(dialog).getByRole('button', { name: en.dataGrid.resetLayout }));
    await waitFor(() => expect(recorded.resets).toBe(1));
    await waitFor(() => expect(headers().slice(1, 3)).toEqual([en.sales.member, en.sales.product]));
    expect(headers()).toContain(en.sales.invoiceColumn);
    expect(window.localStorage.getItem('together-list-layout:orders:t1:u1')).toBeNull();
  });

  it('does not carry local state, cached queries or a pending save to another account in the same workspace', async () => {
    const user = userEvent.setup();
    const recorded = serve(null);
    let account = 'u1';
    let finishSecondRead: () => void = () => undefined;
    const secondRead = new Promise<void>((resolve) => { finishSecondRead = resolve; });
    const readers: string[] = [];
    server.use(http.get('/api/panel/list-layouts/orders', async () => {
      readers.push(account);
      if (account === 'u1') return HttpResponse.json({ ok: true, data: { layout: savedLayout } });
      await secondRead;
      return HttpResponse.json({ ok: true, data: { layout: null } });
    }));
    const { switchContext } = await render();
    await waitFor(() => expect(headers().slice(1, 3)).toEqual([en.sales.amount, en.sales.date]));
    await user.click(screen.getByRole('button', { name: en.dataGrid.columns }));
    const dialog = await screen.findByRole('dialog', { name: en.dataGrid.columnsDialogTitle });
    await user.click(within(dialog).getByRole('checkbox', { name: en.sales.date }));
    expect(headers()).not.toContain(en.sales.date);

    account = 'u2';
    switchContext({ ...ownerContext, userId: account });
    try {
      await waitFor(() => expect(readers).toEqual(['u1', 'u2']));
      await waitFor(() => expect(headers().slice(1, 3)).toEqual([en.sales.member, en.sales.product]));
      await waitFor(() => expect(recorded.list.at(-1)?.has('status')).toBe(false));
      await new Promise((resolve) => setTimeout(resolve, 850));
      expect(recorded.saves).toEqual([]);
    } finally {
      finishSecondRead();
    }
  });

  it('flushes a pending layout save when leaving the page before the debounce ends', async () => {
    const user = userEvent.setup();
    const recorded = serve(null);
    const { unmount } = await render();
    await screen.findByTestId('sales-grid');
    await user.click(screen.getByRole('button', { name: en.dataGrid.columns }));
    const dialog = await screen.findByRole('dialog', { name: en.dataGrid.columnsDialogTitle });
    const column = within(dialog).getByRole('checkbox', { name: en.sales.invoiceColumn });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(column);
      expect(recorded.saves).toEqual([]);
      unmount();
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(recorded.saves).toEqual([
      { layout: expect.objectContaining({ columns: expect.arrayContaining([{ field: 'invoice', visible: false }]) }) },
    ]));
  });

  it('rejects a pending save when browser authentication changes before the panel account updates', async () => {
    const user = userEvent.setup();
    serve(null);
    let signedInUserId = 'u1';
    const stored = new Map<string, ListLayout>();
    const expectedAccounts: (string | null)[] = [];
    server.use(http.put('/api/panel/list-layouts/orders', async ({ request }) => {
      const expectedUserId = request.headers.get('X-Expected-User-Id');
      expectedAccounts.push(expectedUserId);
      if (expectedUserId !== signedInUserId) {
        return HttpResponse.json({ ok: false, error: { code: 'conflict', message: 'The signed-in account changed' } }, { status: 409 });
      }
      const { layout } = z.object({ layout: listLayoutSchema }).parse(await request.json());
      stored.set(signedInUserId, layout);
      return HttpResponse.json({ ok: true, data: { layout } });
    }));
    await render();
    await screen.findByTestId('sales-grid');
    await user.click(screen.getByRole('button', { name: en.dataGrid.columns }));
    const dialog = await screen.findByRole('dialog', { name: en.dataGrid.columnsDialogTitle });
    await user.click(within(dialog).getByRole('checkbox', { name: en.sales.invoiceColumn }));
    signedInUserId = 'u2';
    expect(await screen.findByText(en.dataGrid.layoutSaveFailed({ message: en.errors.messageConflict }), {}, { timeout: 2000 })).toBeInTheDocument();
    expect(expectedAccounts).toEqual(['u1']);
    expect(stored.has('u2')).toBe(false);
  });

  it('finishes a reset after a delayed save and unmount, discarding a superseded queued save', async () => {
    const user = userEvent.setup();
    serve(null);
    let startPut = (): void => undefined;
    let finishPut = (): void => undefined;
    let finishReset = (): void => undefined;
    const putStarted = new Promise<void>((resolve) => { startPut = resolve; });
    const delayedPut = new Promise<void>((resolve) => { finishPut = resolve; });
    const resetFinished = new Promise<void>((resolve) => { finishReset = resolve; });
    const operations: string[] = [];
    let stored: ListLayout | null = null;
    server.use(
      http.get('/api/panel/list-layouts/orders', () => HttpResponse.json({ ok: true, data: { layout: stored } })),
      http.put('/api/panel/list-layouts/orders', async ({ request }) => {
        const { layout } = z.object({ layout: listLayoutSchema }).parse(await request.json());
        operations.push('put');
        startPut();
        await delayedPut;
        stored = layout;
        return HttpResponse.json({ ok: true, data: { layout } });
      }),
      http.delete('/api/panel/list-layouts/orders', () => {
        operations.push('delete');
        stored = null;
        finishReset();
        return HttpResponse.json({ ok: true, data: { reset: true } });
      }),
    );
    const { unmount } = await render();
    await screen.findByTestId('sales-grid');
    await user.click(screen.getByRole('button', { name: en.dataGrid.columns }));
    const dialog = await screen.findByRole('dialog', { name: en.dataGrid.columnsDialogTitle });
    const queueColumnSave = (name: string) => {
      const checkbox = within(dialog).getByRole('checkbox', { name });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        fireEvent.click(checkbox);
        act(() => { vi.runOnlyPendingTimers(); });
      } finally {
        vi.useRealTimers();
      }
    };
    try {
      queueColumnSave(en.sales.invoiceColumn);
      await putStarted;
      expect(operations).toEqual(['put']);
      expect(headers()).not.toContain(en.sales.invoiceColumn);
      queueColumnSave(en.sales.coupon);
      await user.click(within(dialog).getByRole('button', { name: en.dataGrid.resetLayout }));
      expect(headers()).toContain(en.sales.invoiceColumn);
      expect(operations).toEqual(['put']);
      unmount();
    } finally {
      finishPut();
    }
    await resetFinished;
    expect(operations).toEqual(['put', 'delete']);
    expect(stored).toBeNull();
    await render();
    await waitFor(() => expect(headers()).toContain(en.sales.invoiceColumn));
  });

  it('drops a pending save when sign-out clears layout copies before unmount', async () => {
    const user = userEvent.setup();
    const recorded = serve(null);
    const { unmount } = await render();
    await screen.findByTestId('sales-grid');
    await user.click(screen.getByRole('button', { name: en.dataGrid.columns }));
    const dialog = await screen.findByRole('dialog', { name: en.dataGrid.columnsDialogTitle });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: en.sales.invoiceColumn }));
    expect(window.localStorage.getItem('together-list-layout:orders:t1:u1')).not.toBeNull();
    clearListLayoutCopies();
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 850));
    expect(recorded.saves).toEqual([]);
    expect(window.localStorage.getItem('together-list-layout:orders:t1:u1')).toBeNull();
  });

  it('keeps changes on screen without saving them while impersonating', async () => {
    const user = userEvent.setup();
    const recorded = serve(null);
    await render({ context: { ...ownerContext, impersonating: true } });
    await screen.findAllByTestId('sales-row');
    await user.click(screen.getByRole('button', { name: en.dataGrid.columns }));
    const dialog = await screen.findByRole('dialog', { name: en.dataGrid.columnsDialogTitle });
    await user.click(within(dialog).getByRole('checkbox', { name: en.sales.invoiceColumn }));
    await waitFor(() => expect(headers()).not.toContain(en.sales.invoiceColumn));
    await new Promise((resolve) => { setTimeout(resolve, 1200); });
    expect(recorded.saves).toEqual([]);
    expect(window.localStorage.getItem('together-list-layout:orders:t1:u1')).toBeNull();
  });

  it('speaks Polish, with Polish plural forms of the count', async () => {
    serve(null);
    await render({ language: 'pl' });
    await screen.findAllByTestId('sales-row');
    expect(screen.getByTestId('studio-grid-count')).toHaveTextContent(pl.sales.orderCount({ count: 4 }));
    const countSuffix = (count: number) => pl.sales.orderCount({ count }).replace(/^\d+\s+/u, '');
    expect(new Set([1, 4, 5].map(countSuffix)).size).toBe(3);
    expect(countSuffix(22)).toBe(countSuffix(4));
    expect(countSuffix(12)).toBe(countSuffix(5));
    expect(screen.getByRole('columnheader', { name: pl.sales.invoiceColumn })).toBeInTheDocument();
    expect(screen.getAllByText(pl.sales.noInvoice).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: pl.sales.invoiceRequestedColumn })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: pl.dataGrid.columns })).toBeInTheDocument();
  });
});

const Probe = ({ enabled = true }: { enabled?: boolean }) => {
  const scan = useHeldInvoiceScan({ mode: 'live', search: 'buyer' }, enabled);
  return <>
    <output data-testid="scan-result">{JSON.stringify({ count: scan.rows.length, truncated: scan.truncated, incomplete: scan.incomplete, failed: scan.isError, loading: scan.isFetching })}</output>
    <button onClick={() => void scan.refetch()}>Retry scan</button>
  </>;
};

const pageResponse = (page: number, total: number) => HttpResponse.json({ ok: true, data: {
  page, pageSize: 100, total,
  orders: Array.from({ length: Math.min(100, total - (page - 1) * 100) }, (_, index) => {
    const id = `order-${page}-${index}`;
    return { ...sampleBundleOrder, id, invoice: index % 2 === 0 ? heldInvoice(id) : null };
  }),
} });

const result = () => screen.getByTestId('scan-result').textContent;

describe('held invoice scan', () => {
  it('scans at most 500 newest invoiced orders and filters held invoices locally', async () => {
    const requests: URLSearchParams[] = [];
    server.use(http.get('/api/orders', ({ request }) => {
      const params = new URL(request.url).searchParams;
      requests.push(params);
      return pageResponse(Number(params.get('page')), 650);
    }));
    renderWithProviders(<Probe />);
    await waitFor(() => expect(result()).toBe(JSON.stringify({ count: 250, truncated: true, incomplete: true, failed: false, loading: false })));
    expect(requests.map((params) => params.get('page'))).toEqual(['1', '2', '3', '4', '5']);
    for (const params of requests) {
      expect(Object.fromEntries(params)).toMatchObject({ invoice: 'with', sortBy: 'createdAt', sortDirection: 'desc', pageSize: '100', mode: 'live', search: 'buyer' });
    }
  });

  it('keeps partial results and retries the failed page without scanning beyond it', async () => {
    let fail = true;
    const pages: number[] = [];
    server.use(http.get('/api/orders', ({ request }) => {
      const page = Number(new URL(request.url).searchParams.get('page'));
      pages.push(page);
      if (page === 2 && fail) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Unavailable' } }, { status: 500 });
      return pageResponse(page, 250);
    }));
    renderWithProviders(<Probe />);
    await waitFor(() => expect(result()).toBe(JSON.stringify({ count: 50, truncated: false, incomplete: true, failed: true, loading: false })));
    expect(pages).toEqual([1, 2]);
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry scan' }));
    await waitFor(() => expect(result()).toBe(JSON.stringify({ count: 125, truncated: false, incomplete: false, failed: false, loading: false })));
    expect(pages).toEqual([1, 2, 2, 3]);
  });

  it('does not request pages while the derived view is inactive', async () => {
    const pages: string[] = [];
    server.use(http.get('/api/orders', ({ request }) => {
      pages.push(request.url);
      return pageResponse(1, 0);
    }));
    renderWithProviders(<Probe enabled={false} />);
    expect(pages).toEqual([]);
  });
});

const rows = Array.from({ length: 26 }, (_, index) => ({ ...sampleBundleOrder, id: `order-${index + 1}`, provider: 'simulated' as const, memberName: `Buyer ${index + 1}`, productTitle: 'Workshop' }));

const renderSales = async (desktop = true) => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: desktop && query === '(min-width:1208px)', media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }));
  server.use(
    http.get('/api/panel/list-layouts/orders', () => HttpResponse.json({ ok: true, data: { layout: null } })),
    http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [] } })),
    http.get('/api/coupons/options', () => HttpResponse.json({ ok: true, data: { coupons: [] } })),
    http.get('/api/orders/reconciliation', () => HttpResponse.json({ ok: true, data: { rows: [], checkedThrough: '2026-12-01T10:00:00Z' } })),
    http.get('/api/orders', ({ request }) => {
      const page = Number(new URL(request.url).searchParams.get('page') ?? 1);
      return HttpResponse.json({ ok: true, data: { orders: rows.slice((page - 1) * 25, page * 25), total: rows.length, page, pageSize: 25 } });
    }),
    http.get('/api/orders/:orderId', ({ params }) => HttpResponse.json({ ok: true, data: { order: rows.find((row) => row.id === params.orderId), invoice: null } })),
  );
  const root = createRootRoute();
  const sales = createRoute({ getParentRoute: () => root, path: '/panel/sales', validateSearch: validateOrdersSearch, component: SalesPanel });
  const detail = createRoute({ getParentRoute: () => root, path: '/panel/sales/$orderId', component: () => <OrderDetailPage orderId={detail.useParams().orderId} /> });
  const router = createRouter({ routeTree: root.addChildren([sales, detail]), history: createMemoryHistory({ initialEntries: ['/panel/sales'] }) });
  await router.load();
  const rendered = renderWithProviders(<PanelContextProvider value={{ tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: 'm1' }, email: 'owner@example.com', emailVerified: true }}><RouterProvider router={router} /></PanelContextProvider>);
  return { ...rendered, router };
};


describe('order inspector', () => {
  it.each([false, true])('closes the inspector on a router-only view change from held=%s', async (initiallyHeld) => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(min-width:1208px)', media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }));
    const heldOrder = order('held', { invoice: heldInvoice('held') });
    serve(null, [heldOrder]);
    server.use(http.get('/api/orders/held', () => HttpResponse.json({ ok: true, data: { order: heldOrder, invoice: heldInvoice('held') } })));
    const { router } = await render({ path: initiallyHeld ? '/panel/sales?view=held' : '/panel/sales' });
    await userEvent.click(await screen.findByTestId('sales-order-link'));
    const inspector = await screen.findByTestId('order-inspector');
    await within(inspector).findByRole('heading', { name: /held@example.com ·/u });
    await act(async () => { await router.navigate({ to: '/panel/sales', search: initiallyHeld ? {} : { view: 'held' } }); });
    await waitFor(() => expect(screen.queryByTestId('order-inspector')).not.toBeInTheDocument());
    expect(screen.getByTestId(initiallyHeld ? 'sales-quick-all' : 'sales-quick-held')).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps an opened inspector through initial saved layout hydration only', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(min-width:1208px)', media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }));
    const coldOrder = order('cold', { memberName: 'Cold buyer' });
    const recorded = serve(savedLayout, [coldOrder]);
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    server.use(
      http.get('/api/panel/list-layouts/orders', async () => { await pending; return HttpResponse.json({ ok: true, data: { layout: savedLayout } }); }),
      http.get('/api/orders/cold', () => HttpResponse.json({ ok: true, data: { order: coldOrder, invoice: null } })),
    );
    const { router } = await render();
    await userEvent.click(await screen.findByTestId('sales-order-link'));
    const inspector = await screen.findByTestId('order-inspector');
    await within(inspector).findByRole('heading', { name: /Cold buyer ·/u });
    release();
    await waitFor(() => expect(recorded.list.at(-1)?.get('sortBy')).toBe('amountCents'));
    expect(screen.getByTestId('order-inspector')).toBe(inspector);
    await act(async () => { await router.navigate({ to: '/panel/sales', search: { status: 'refunded' } }); });
    await waitFor(() => expect(screen.queryByTestId('order-inspector')).not.toBeInTheDocument());
  });

  it('does not advance the packing queue after sending an invoice', async () => {
    const { router } = await renderSales();
    const held = heldInvoice('order-1');
    const queued = { ...held, status: 'queued', ksef: { ...held.ksef, state: 'queued', p2: 'FV/1', issueDate: '2026-12-01', xmlArtifactKey: 'invoice.xml', xmlByteSize: 1, xmlSha256: 'a'.repeat(64) } };
    let sent = false;
    server.use(
      http.get('/api/orders/order-1', () => HttpResponse.json({ ok: true, data: { order: rows[0], invoice: sent ? queued : held } })),
      http.post('/api/orders/order-1/invoice/send', () => { sent = true; return HttpResponse.json({ ok: true, data: { invoice: queued } }); }),
    );
    await act(async () => { await router.navigate({ to: '/panel/sales', search: { fulfilmentStatus: 'to_pack' } }); });
    const row = (await screen.findAllByTestId('sales-row'))[0];
    if (row === undefined) throw new Error('Expected an order row');
    await userEvent.click(within(row).getByRole('link', { name: /8 Oct 2026/u }));
    const inspector = await screen.findByTestId('order-inspector');
    await userEvent.click(await within(inspector).findByRole('button', { name: en.sales.sendToKsef }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.sendToKsef }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await within(inspector).findAllByText(en.sales.ksefStates.queued)).toHaveLength(2);
    expect(within(inspector).queryByRole('button', { name: en.sales.sendToKsef })).not.toBeInTheDocument();
    expect(await within(inspector).findByRole('heading', { name: /Buyer 1 ·/u })).toBeVisible();
    expect(within(inspector).getByRole('link', { name: en.sales.openFullPage })).toHaveAttribute('href', '/panel/sales/order-1');
  });


  it('refreshes the list when an invoice send finishes after closing its inspector', async () => {
    const { queryClient, router } = await renderSales();
    const errors = vi.spyOn(console, 'error');
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let sent = false;
    const held = heldInvoice('order-1');
    const queued = { ...held, status: 'queued', ksef: { ...held.ksef, state: 'queued', p2: 'FV/1', issueDate: '2026-12-01', xmlArtifactKey: 'invoice.xml', xmlByteSize: 1, xmlSha256: 'a'.repeat(64) } };
    server.use(
      http.get('/api/orders/order-1', () => HttpResponse.json({ ok: true, data: { order: rows[0], invoice: held } })),
      http.post('/api/orders/order-1/invoice/send', async () => { await pending; sent = true; return HttpResponse.json({ ok: true, data: { invoice: queued } }); }),
      http.get('/api/orders', () => HttpResponse.json({ ok: true, data: { orders: rows.slice(0, 25).map((row, index) => ({ ...row, invoice: sent && index === 0 ? queued : null })), total: 26, page: 1, pageSize: 25 } })),
    );
    await userEvent.click((await screen.findAllByTestId('sales-order-link'))[0] ?? document.body);
    const inspector = await screen.findByTestId('order-inspector');
    await userEvent.click(await within(inspector).findByRole('button', { name: en.sales.sendToKsef }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.sendToKsef }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await userEvent.click(within(inspector).getByRole('button', { name: en.common.close }));
    release();
    expect(await screen.findByText(en.sales.invoiceStatuses.queued)).toBeVisible();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByTestId('order-inspector')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/panel/sales');
    expect(errors).not.toHaveBeenCalled();
  });

  it('shows campaign sources on a cold held-view link', async () => {
    serve(null);
    server.use(http.get('/api/orders', () => HttpResponse.json({ ok: true, data: { orders: [order('held', { invoice: heldInvoice('held') })], sources: ['newsletter'], total: 1, page: 1, pageSize: 100 } })));
    await render({ path: '/panel/sales?view=held' });
    await screen.findAllByTestId('sales-row');
    await userEvent.click(screen.getByRole('button', { name: en.dataGrid.addFilter }));
    const popover = await screen.findByRole('dialog', { name: en.dataGrid.addFilter });
    await userEvent.click(within(popover).getByRole('combobox', { name: en.sales.source }));
    expect(await screen.findByRole('option', { name: 'newsletter' })).toBeVisible();
  });


  it('keeps held invoice scope out of filter controls and saved layouts while sorting scanned rows', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width') && !query.includes('599'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined,
      addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
    }));
    const heldRows = [order('expensive', { amountCents: 9000, invoice: heldInvoice('expensive') }), order('cheap', { amountCents: 1000, invoice: heldInvoice('cheap') })];
    const recorded = serve({ ...savedLayout, filters: { invoice: 'without' } }, heldRows);
    const { router } = await render({ path: '/panel/sales?view=held&invoice=without' });
    await waitFor(() => expect(screen.getAllByTestId('sales-row').map((row) => row.textContent)).toEqual([
      expect.stringContaining('cheap@example.com'), expect.stringContaining('expensive@example.com'),
    ]));
    expect(screen.queryByText(en.dataGrid.filterChip({ label: en.sales.invoiceColumn, value: en.sales.invoiceWithout }))).not.toBeInTheDocument();
    expect(recorded.list.every((params) => params.get('invoice') === 'with')).toBe(true);
    await user.click(screen.getByRole('button', { name: en.dataGrid.addFilter }));
    const popover = await screen.findByRole('dialog', { name: en.dataGrid.addFilter });
    expect(within(popover).queryByRole('combobox', { name: en.sales.invoiceColumn })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('columnheader', { name: en.sales.invoiceColumn }));
    await user.keyboard('{Control>}{Enter}{/Control}');
    await user.click(await screen.findByRole('menuitem', { name: en.dataGrid.filter }));
    const columnFilters = await screen.findByRole('dialog', { name: en.dataGrid.filterTitle({ column: en.sales.invoiceColumn }) });
    expect(within(columnFilters).queryByRole('combobox', { name: en.sales.invoiceColumn })).not.toBeInTheDocument();
    expect(within(columnFilters).getByRole('combobox', { name: en.sales.invoiceRequestedColumn })).toBeVisible();
    expect(within(columnFilters).getByRole('combobox', { name: en.sales.invoiceData })).toBeVisible();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('columnheader', { name: new RegExp(en.sales.amount, 'u') }));
    await waitFor(() => expect(screen.getAllByTestId('sales-row')[0]).toHaveTextContent('expensive@example.com'));
    expect(router.state.location.href).toContain('view=held');
    await waitFor(() => expect(recorded.saves.length).toBeGreaterThan(0), { timeout: 3000 });
    expect(z.object({ layout: listLayoutSchema }).parse(recorded.saves.at(-1)).layout.filters).toEqual({});
    await act(async () => { await router.navigate({ to: '/panel/sales', search: {} }); });
    await waitFor(() => expect(recorded.list.at(-1)?.get('pageSize')).toBe('25'));
    expect(recorded.list.at(-1)?.has('invoice')).toBe(false);
  });


  it('ignores a queue navigation response after closing the inspector', async () => {
    const { queryClient, router } = await renderSales();
    const row = (await screen.findAllByTestId('sales-row'))[24];
    if (row === undefined) throw new Error('Expected the last order');
    await userEvent.click(within(row).getByRole('link', { name: /8 Oct 2026/u }));
    const inspector = await screen.findByTestId('order-inspector');
    await within(inspector).findByRole('heading', { name: /Buyer 25 ·/u });
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let requested = false;
    server.use(http.get('/api/orders', async ({ request }) => {
      const page = Number(new URL(request.url).searchParams.get('page') ?? 1);
      if (page === 2) { requested = true; await pending; }
      return HttpResponse.json({ ok: true, data: { orders: rows.slice((page - 1) * 25, page * 25), total: 26, page, pageSize: 25 } });
    }));
    await userEvent.click(within(inspector).getByRole('button', { name: en.sales.nextOrder }));
    await waitFor(() => expect(requested).toBe(true));
    await userEvent.click(within(inspector).getByRole('button', { name: en.common.close }));
    await act(async () => { release(); await pending; });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByTestId('order-inspector')).not.toBeInTheDocument();
    expect(await screen.findByText('1–25 of 26')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/panel/sales');
  });


  it.each(['page', 'pageSize', 'search'])('closes the inspector when changing %s', async (change) => {
    await renderSales();
    const row = (await screen.findAllByTestId('sales-row'))[0];
    if (row === undefined) throw new Error('Expected an order row');
    await userEvent.click(within(row).getByRole('link', { name: /8 Oct 2026/u }));
    await screen.findByTestId('order-inspector');
    if (change === 'page') await userEvent.click(screen.getByRole('button', { name: 'Go to next page' }));
    if (change === 'pageSize') {
      await userEvent.click(screen.getByRole('combobox', { name: en.pagination.rowsPerPage }));
      await userEvent.click(await screen.findByRole('option', { name: '50' }));
    }
    if (change === 'search') await userEvent.type(screen.getByTestId('sales-search'), 'other');
    await waitFor(() => expect(screen.queryByTestId('order-inspector')).not.toBeInTheDocument());
  });


  it('retains a staff note draft across timeline collapse and reopening', async () => {
    await renderSales();
    let updated = false;
    server.use(http.get('/api/orders/order-1/timeline', () => HttpResponse.json({ ok: true, data: {
      entries: updated ? [{ id: 'new-note', channel: 'note', direction: 'internal', author: 'staff', authorEmail: 'staff@example.test', createdAt: '2026-12-01T10:00:00Z', subject: null, bodyText: 'A new timeline entry', status: null, deliveryStatus: null }] : [],
      nextCursor: null, ownerRevision: 'a'.repeat(64),
    } })));
    const row = (await screen.findAllByTestId('sales-row'))[0];
    if (row === undefined) throw new Error('Expected an order row');
    await userEvent.click(within(row).getByRole('link', { name: /8 Oct 2026/u }));
    const inspector = await screen.findByTestId('order-inspector');
    const summary = await within(inspector).findByText(en.buyerTimeline.title, { selector: 'summary' });
    await userEvent.click(summary);
    await userEvent.type(await within(inspector).findByLabelText(en.buyerTimeline.noteBody), 'Call the buyer tomorrow');
    await userEvent.click(summary);
    updated = true;
    await userEvent.click(summary);
    expect(await within(inspector).findByText('A new timeline entry')).toBeVisible();
    expect(await within(inspector).findByLabelText(en.buyerTimeline.noteBody)).toHaveValue('Call the buyer tomorrow');
  });


  it('opens the WEW dialog without requesting a summary before period submission', async () => {
    const requests: string[] = [];
    await renderSales();
    server.use(http.get('/api/orders/consumer-sales-summary', ({ request }) => {
      requests.push(request.url);
      const params = new URL(request.url).searchParams;
      return HttpResponse.json({ ok: true, data: {
        from: params.get('from'), to: params.get('to'), generatedAt: '2026-12-01T10:00:00.000Z', timezone: 'Europe/Warsaw', currency: 'PLN', rates: [],
        totals: { orderCount: 0, lineCount: 0, netCents: 0, vatCents: 0, grossCents: 0 }, orderIds: [], orders: [], details: [],
        refundsNeedingManualAllocation: { count: 0, grossCents: 0, rows: [] }, foreignOrders: [], crossBorderOrders: [], refundsToReconcile: [], ordersNeedingManualHandling: [],
      } }, { headers: { 'x-consumer-sales-version': '3' } });
    }));
    await screen.findAllByTestId('sales-row');
    expect(screen.queryByTestId('consumer-sales-card')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.sales.exportMenu }));
    await userEvent.click(screen.getByRole('menuitem', { name: en.sales.consumerSalesMenu }));
    const dialog = within(await screen.findByRole('dialog', { name: en.sales.consumerSalesMenu }));
    expect(dialog.getByRole('button', { name: en.sales.consumerSalesLoad })).toBeDisabled();
    expect(dialog.getByText(en.sales.consumerSalesChooseMonth)).toBeInTheDocument();
    expect(requests).toEqual([]);
    await userEvent.click(dialog.getByRole('combobox', { name: en.sales.consumerSalesPreset }));
    await userEvent.click(await screen.findByRole('option', { name: en.sales.consumerSalesPreviousMonth }));
    await userEvent.click(dialog.getByRole('button', { name: en.sales.consumerSalesLoad }));
    expect(await dialog.findByTestId('consumer-sales-range')).toBeInTheDocument();
    await waitFor(() => expect(requests).toHaveLength(1));
  });
  it('docks unmodified clicks, keeps full-page links, navigates the queue across pages and closes', async () => {
    const user = userEvent.setup();
    const { router } = await renderSales();
    const row = (await screen.findAllByTestId('sales-row'))[24];
    if (row === undefined) throw new Error('Expected the last order on the first page');
    const link = within(row).getByRole('link', { name: /8 Oct 2026/u });
    expect(link).toHaveAttribute('href', '/panel/sales/order-25');
    fireEvent.click(link, { ctrlKey: true });
    expect(screen.queryByTestId('order-inspector')).not.toBeInTheDocument();
    await user.click(link);
    const inspector = await screen.findByTestId('order-inspector');
    expect(router.state.location.pathname).toBe('/panel/sales');
    expect(screen.getByTestId('sales-compact')).toBeInTheDocument();
    expect(await within(inspector).findByRole('heading', { name: /Buyer 25 · Workshop ·/u })).toBeVisible();
    expect(within(inspector).getByRole('link', { name: en.sales.openFullPage })).toHaveAttribute('href', '/panel/sales/order-25');
    expect(within(inspector).getByRole('button', { name: en.sales.copyOrderNumber })).toBeVisible();
    expect(within(inspector).queryByTestId('order-delivery')).not.toBeInTheDocument();
    expect(within(inspector).queryByTestId('order-refund')).not.toBeInTheDocument();
    await user.click(within(inspector).getByRole('button', { name: en.sales.nextOrder }));
    expect(await within(inspector).findByRole('heading', { name: /Buyer 26 · Workshop ·/u })).toBeVisible();
    expect(within(inspector).getByRole('button', { name: en.sales.nextOrder })).toBeDisabled();
    await user.click(within(inspector).getByRole('button', { name: en.sales.previousOrder }));
    expect(await within(inspector).findByRole('heading', { name: /Buyer 25 · Workshop ·/u })).toBeVisible();
    await user.click(within(inspector).getByRole('button', { name: en.common.close }));
    expect(screen.queryByTestId('order-inspector')).not.toBeInTheDocument();
  });

  it('uses the full-page route below the docking breakpoint', async () => {
    const { router } = await renderSales(false);
    const row = (await screen.findAllByTestId('sales-row'))[0];
    if (row === undefined) throw new Error('Expected an order row');
    await userEvent.click(within(row).getByRole('link', { name: /8 Oct 2026/u }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/panel/sales/order-1'));
    expect(screen.queryByTestId('order-inspector')).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: /Buyer 1 · Workshop ·/u })).toBeVisible();
  });

  it.each([false, true, 'pageSize'] as const)('preserves a note opened during a delayed batch failure after navigation=%s', async (changePage) => {
    const user = userEvent.setup();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(min-width:1208px)', media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }));
    const held = order('batch', { invoice: heldInvoice('batch') });
    const other = order('other');
    serve(null, [held, other], 50, [other]);
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let started = false;
    server.use(
      http.get('/api/orders/other', () => HttpResponse.json({ ok: true, data: { order: other, invoice: null } })),
      http.get('/api/orders/other/timeline', () => HttpResponse.json({ ok: true, data: { entries: [], nextCursor: null, ownerRevision: 'a'.repeat(64) } })),
      http.post('/api/orders/batch/invoice/send', async () => { started = true; await pending; return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Send failed' } }, { status: 500 }); }),
    );
    await render();
    await user.click(await screen.findByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: batch` }));
    await user.click(within(screen.getByTestId('sales-bulk-bar')).getByRole('button', { name: en.sales.sendSelectedToKsef }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.sendToKsef }));
    await waitFor(() => expect(started).toBe(true));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    if (changePage === 'pageSize') {
      await user.click(within(screen.getAllByTestId('sales-row').at(-1) ?? document.body).getByRole('link', { name: /20 Nov 2026/u }));
      await screen.findByTestId('order-inspector');
      await user.click(screen.getByRole('combobox', { name: en.pagination.rowsPerPage }));
      await user.click(await screen.findByRole('option', { name: '50' }));
      await waitFor(() => expect(screen.queryByTestId('order-inspector')).not.toBeInTheDocument());
      await screen.findByText('1–50 of 50');
    } else if (changePage) {
      await user.click(screen.getByRole('button', { name: 'Go to next page' }));
      await waitFor(() => expect(screen.queryByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: batch` })).not.toBeInTheDocument());
    }
    await user.click(within(screen.getAllByTestId('sales-row').at(-1) ?? document.body).getByRole('link', { name: /20 Nov 2026/u }));
    const inspector = await screen.findByTestId('order-inspector');
    await user.click(await within(inspector).findByText(en.buyerTimeline.title, { selector: 'summary' }));
    const note = await within(inspector).findByLabelText(en.buyerTimeline.noteBody);
    await user.type(note, 'Call this buyer tomorrow');
    release();
    expect(await screen.findByText(en.sales.bulkStopped({ id: 'batch' }))).toBeVisible();
    expect(screen.getByTestId('order-inspector')).toBe(inspector);
    expect(note).toHaveValue('Call this buyer tomorrow');
    if (changePage) {
      expect(screen.getByText(changePage === 'pageSize' ? '1–50 of 50' : '26–50 of 50')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: en.sales.returnToBatch })).toBeDisabled();
      expect(screen.queryByText(en.sales.bulkNotReady)).not.toBeInTheDocument();
      expect(within(screen.getByTestId('sales-bulk-bar')).getByText(en.sales.selectedCount({ count: 0 }))).toBeVisible();
      await user.clear(note);
      await user.click(within(inspector).getByRole('button', { name: en.common.close }));
      await user.click(screen.getByRole('button', { name: en.sales.returnToBatch }));
      expect(await screen.findByText('1–25 of 50')).toBeInTheDocument();
      expect(await screen.findByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: batch` })).toBeChecked();
      await waitFor(() => expect(within(screen.getByTestId('sales-bulk-bar')).getByRole('button', { name: en.sales.sendSelectedToKsef })).toBeEnabled());
    }
  });

  it('restores unsent batch selections after a page change during sending', async () => {
    const user = userEvent.setup();
    const heldRows = ['first', 'second', 'third'].map((id) => order(id, { invoice: heldInvoice(id) }));
    const recorded = serve(null, heldRows, 50, [order('another-page', { invoice: heldInvoice('another-page') })]);
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const sends: string[] = [];
    server.use(http.post('/api/orders/:orderId/invoice/send', async ({ params }) => {
      sends.push(String(params.orderId));
      if (params.orderId === 'first') {
        await pending;
        return HttpResponse.json({ ok: true, data: { invoice: heldInvoice('first') } });
      }
      return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Send failed' } }, { status: 500 });
    }));
    await render();
    for (const row of heldRows) await user.click(await screen.findByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: ${row.id}` }));
    await user.click(within(screen.getByTestId('sales-bulk-bar')).getByRole('button', { name: en.sales.sendSelectedToKsef }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.sendToKsef }));
    await waitFor(() => expect(sends).toEqual(['first']));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Go to next page' }));
    await waitFor(() => expect(recorded.list.at(-1)?.get('page')).toBe('2'));
    expect(await screen.findByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: another-page` })).not.toBeChecked();
    expect(screen.queryByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: second` })).not.toBeInTheDocument();
    release();
    expect(await screen.findByText(en.sales.bulkStopped({ id: 'second' }))).toBeVisible();
    expect(await screen.findByText('1–25 of 50')).toBeInTheDocument();
    expect(sends).toEqual(['first', 'second']);
    expect(await screen.findByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: first` })).not.toBeChecked();
    for (const id of ['second', 'third']) expect(screen.getByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: ${id}` })).toBeChecked();
    await waitFor(() => expect(within(screen.getByTestId('sales-bulk-bar')).getByRole('button', { name: en.sales.sendSelectedToKsef })).toBeEnabled());
  });

  it('restores the batch page and page size together after a delayed failure', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }));
    const heldRows = Array.from({ length: 100 }, (_, index) => order(`held-${index + 1}`, { invoice: heldInvoice(`held-${index + 1}`) }));
    serve(null);
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let started = false;
    server.use(
      http.get('/api/orders', ({ request }) => {
        const params = new URL(request.url).searchParams;
        const page = Number(params.get('page'));
        const pageSize = Number(params.get('pageSize'));
        return HttpResponse.json({ ok: true, data: { orders: heldRows.slice((page - 1) * pageSize, page * pageSize), total: 100, page, pageSize } });
      }),
      http.post('/api/orders/:orderId/invoice/send', async () => { started = true; await pending; return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Send failed' } }, { status: 500 }); }),
    );
    await render();
    await user.click(await screen.findByRole('button', { name: 'Go to next page' }));
    for (const id of ['held-26', 'held-27']) await user.click(await screen.findByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: ${id}` }));
    await user.click(within(screen.getByTestId('sales-bulk-bar')).getByRole('button', { name: en.sales.sendSelectedToKsef }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.sendToKsef }));
    await waitFor(() => expect(started).toBe(true));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('combobox', { name: en.pagination.rowsPerPage }));
    await user.click(await screen.findByRole('option', { name: '50' }));
    expect(await screen.findByText('1–50 of 100')).toBeInTheDocument();
    release();
    expect(await screen.findByText(en.sales.bulkStopped({ id: 'held-26' }))).toBeVisible();
    expect(await screen.findByText('26–50 of 100')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: en.pagination.rowsPerPage })).toHaveTextContent('25');
    for (const id of ['held-26', 'held-27']) expect(await screen.findByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: ${id}` })).toBeChecked();
    await waitFor(() => expect(within(screen.getByTestId('sales-bulk-bar')).getByRole('button', { name: en.sales.sendSelectedToKsef })).toBeEnabled());
  });

  it.each([{ status: 'refunded' }, { view: 'held' }, { search: 'other' }] as const)('does not restore a failed batch into a changed list %j', async (search) => {
    const user = userEvent.setup();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }));
    const held = order('batch', { invoice: heldInvoice('batch') });
    const recorded = serve(null, [held], 50);
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let started = false;
    server.use(http.post('/api/orders/batch/invoice/send', async () => { started = true; await pending; return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Send failed' } }, { status: 500 }); }));
    const { router } = await render();
    await screen.findAllByTestId('sales-row');
    const next = screen.getByRole('button', { name: 'Go to next page' });
    await waitFor(() => expect(next).toBeEnabled());
    await user.click(next);
    await waitFor(() => expect(recorded.list.at(-1)?.get('page')).toBe('2'));
    await user.click(await screen.findByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: batch` }));
    await user.click(within(screen.getByTestId('sales-bulk-bar')).getByRole('button', { name: en.sales.sendSelectedToKsef }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.sendToKsef }));
    await waitFor(() => expect(started).toBe(true));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('combobox', { name: en.pagination.rowsPerPage }));
    await user.click(await screen.findByRole('option', { name: '50' }));
    await act(async () => { await router.navigate({ to: '/panel/sales', search }); });
    await waitFor(() => expect(recorded.list.at(-1)?.get('page')).toBe('1'));
    release();
    expect(await screen.findByText(en.sales.bulkStopped({ id: 'batch' }))).toBeVisible();
    expect(recorded.list.at(-1)?.get('page')).toBe('1');
    expect(await screen.findByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: batch` })).not.toBeChecked();
    expect(screen.queryByRole('button', { name: en.sales.returnToBatch })).not.toBeInTheDocument();
  });

  it('keeps the unsent selection when a batch fails during a delayed next-order page change', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(min-width:1208px)', media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }));
    const firstPage = Array.from({ length: 25 }, (_, index) => order(`row-${index + 1}`, index === 0 ? { invoice: heldInvoice('row-1') } : {}));
    const last = firstPage[24];
    if (last === undefined) throw new Error('Expected the last order on the first page');
    serve(null, firstPage, 50);
    let releaseSend: () => void = () => undefined;
    const sendPending = new Promise<void>((resolve) => { releaseSend = resolve; });
    let releasePage: () => void = () => undefined;
    const pagePending = new Promise<void>((resolve) => { releasePage = resolve; });
    let started = false;
    let pageRequested = false;
    let pageAnswered = false;
    server.use(
      http.get('/api/orders', async ({ request }) => {
        const second = new URL(request.url).searchParams.get('page') === '2';
        if (second) { pageRequested = true; await pagePending; pageAnswered = true; }
        return HttpResponse.json({ ok: true, data: { orders: second ? [order('row-26')] : firstPage, total: 50, page: second ? 2 : 1, pageSize: 25, sources: [] } });
      }),
      http.get('/api/orders/row-25', () => HttpResponse.json({ ok: true, data: { order: last, invoice: null } })),
      http.get('/api/orders/row-25/timeline', () => HttpResponse.json({ ok: true, data: { entries: [], nextCursor: null, ownerRevision: 'a'.repeat(64) } })),
      http.post('/api/orders/row-1/invoice/send', async () => { started = true; await sendPending; return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Send failed' } }, { status: 500 }); }),
    );
    await render();
    await user.click(await screen.findByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: row-1` }));
    await user.click(within(screen.getByTestId('sales-bulk-bar')).getByRole('button', { name: en.sales.sendSelectedToKsef }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.sendToKsef }));
    await waitFor(() => expect(started).toBe(true));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(within(screen.getAllByTestId('sales-row').at(-1) ?? document.body).getByRole('link', { name: /20 Nov 2026/u }));
    const inspector = await screen.findByTestId('order-inspector');
    await user.click(within(inspector).getByRole('button', { name: en.sales.nextOrder }));
    await waitFor(() => expect(pageRequested).toBe(true));
    releaseSend();
    expect(await screen.findByText(en.sales.bulkStopped({ id: 'row-1' }))).toBeVisible();
    expect(screen.getByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: row-1` })).toBeChecked();
    releasePage();
    await waitFor(() => expect(pageAnswered).toBe(true));
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
    expect(screen.getByText('1–25 of 50')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: row-1` })).toBeChecked();
    expect(screen.queryByRole('button', { name: en.sales.returnToBatch })).not.toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByTestId('order-inspector')).getByRole('button', { name: en.sales.nextOrder })).toBeEnabled());
  });

  it('drops the return action once the list has changed and changed back', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(min-width:1208px)', media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false }));
    const held = order('batch', { invoice: heldInvoice('batch') });
    const other = order('other');
    const recorded = serve(null, [held, other], 50, [other]);
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let started = false;
    server.use(
      http.get('/api/orders/other', () => HttpResponse.json({ ok: true, data: { order: other, invoice: null } })),
      http.get('/api/orders/other/timeline', () => HttpResponse.json({ ok: true, data: { entries: [], nextCursor: null, ownerRevision: 'a'.repeat(64) } })),
      http.post('/api/orders/batch/invoice/send', async () => { started = true; await pending; return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Send failed' } }, { status: 500 }); }),
    );
    const { router } = await render();
    await user.click(await screen.findByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: batch` }));
    await user.click(within(screen.getByTestId('sales-bulk-bar')).getByRole('button', { name: en.sales.sendSelectedToKsef }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.sendToKsef }));
    await waitFor(() => expect(started).toBe(true));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Go to next page' }));
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: batch` })).not.toBeInTheDocument());
    await user.click(within(screen.getAllByTestId('sales-row').at(-1) ?? document.body).getByRole('link', { name: /20 Nov 2026/u }));
    await screen.findByTestId('order-inspector');
    release();
    expect(await screen.findByText(en.sales.bulkStopped({ id: 'batch' }))).toBeVisible();
    expect(screen.getByRole('button', { name: en.sales.returnToBatch })).toBeDisabled();
    await act(async () => { await router.navigate({ to: '/panel/sales', search: { status: 'refunded' } }); });
    await waitFor(() => expect(recorded.list.at(-1)?.get('status')).toBe('refunded'));
    await act(async () => { await router.navigate({ to: '/panel/sales', search: {} }); });
    await waitFor(() => expect(recorded.list.at(-1)?.get('status')).toBeNull());
    expect(await screen.findByText(en.sales.bulkStopped({ id: 'batch' }))).toBeVisible();
    expect(screen.queryByRole('button', { name: en.sales.returnToBatch })).not.toBeInTheDocument();
  });

  it('clears KSeF selection when changing pages', async () => {
    const user = userEvent.setup();
    const heldRows = rows.map((row) => ({ ...row, invoice: heldInvoice(row.id) }));
    server.use(
      http.get('/api/panel/list-layouts/orders', () => HttpResponse.json({ ok: true, data: { layout: null } })),
      http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [] } })),
      http.get('/api/coupons/options', () => HttpResponse.json({ ok: true, data: { coupons: [] } })),
      http.get('/api/orders/reconciliation', () => HttpResponse.json({ ok: true, data: { rows: [], checkedThrough: '2026-12-01T10:00:00Z' } })),
      http.get('/api/orders', ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get('page') ?? 1);
        return HttpResponse.json({ ok: true, data: { orders: heldRows.slice((page - 1) * 25, page * 25), total: heldRows.length, page, pageSize: 25 } });
      }),
    );
    await render();
    await screen.findAllByTestId('sales-row');
    await user.click(screen.getByRole('checkbox', { name: `${en.sales.sendSelectedToKsef}: order-1` }));
    expect(screen.getByTestId('sales-bulk-bar')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Go to next page' }));
    await waitFor(() => expect(screen.queryByTestId('sales-bulk-bar')).not.toBeInTheDocument());
  });

  it('keeps the held-invoice view when changing filters and disables CSV/JSON exports there', async () => {
    const user = userEvent.setup();
    const heldRow = order('held-1', { invoice: heldInvoice('held-1') });
    serve(null, [heldRow], 1);
    const { router } = await render({ path: '/panel/sales?view=held' });
    await screen.findAllByTestId('sales-row');
    await user.click(screen.getByRole('button', { name: en.sales.exportMenu }));
    expect(screen.getByTestId('sales-export-csv')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('sales-export-json')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getAllByText(en.sales.exportHeldUnavailable).length).toBeGreaterThan(0);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: en.dataGrid.addFilter }));
    const popover = await screen.findByRole('dialog', { name: en.dataGrid.addFilter });
    within(popover).getByRole('combobox', { name: en.sales.mode }).focus();
    await user.keyboard('{ArrowDown}');
    await user.click(await screen.findByRole('option', { name: en.integrations.stripeLiveMode }));
    await waitFor(() => expect(router.state.location.href).toContain('view=held'));
    expect(router.state.location.href).toContain('mode=live');
  });
});
