import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { actions } from '../../../api.js';
import { en } from '../../../i18n/en.js';
import { pl } from '../../../i18n/pl.js';
import { LanguageProvider } from '../../../i18n/index.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { sampleBundleOrder } from '../../../test/sales-link-fixtures.js';
import { PanelContextProvider } from '../panel-context.js';
import { SalesPanel } from './SalesPanel.js';
import { heldInvoice } from './sales-test-fixtures.js';
import { OrderDetailPage } from './OrderDetailPage.js';

const renderOrderDetail = async (language: 'en' | 'pl' = 'en') => {
  window.localStorage.setItem('together-language', language);
  server.use(http.get('/api/download-copies', ({ request }) => {
    expect(new URL(request.url).searchParams.get('orderId')).toBe('o1');
    return HttpResponse.json({ ok: true, data: { copies: [] } });
  }));
  const rootRoute = createRootRoute();
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/sales/$orderId',
    component: () => <OrderDetailPage orderId="o1" />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([detailRoute]),
    history: createMemoryHistory({ initialEntries: ['/panel/sales/o1'] }),
  });
  await router.load();
  return renderWithProviders(<LanguageProvider><PanelContextProvider value={{ tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: 'm1' }, email: 'owner@example.com', emailVerified: true }}><RouterProvider router={router} /></PanelContextProvider></LanguageProvider>);
};

beforeEach(() => {
  server.use(http.get('/api/orders/consumer-sales-summary', ({ request }) => {
    const params = new URL(request.url).searchParams;
    return HttpResponse.json({ ok: true, data: { from: params.get('from'), to: params.get('to'), timezone: 'Europe/Warsaw', currency: 'PLN', rates: [], totals: { orderCount: 0, lineCount: 0, netCents: 0, vatCents: 0, grossCents: 0 }, orderIds: [], orders: [], generatedAt: '2026-12-01T10:00:00.000Z', details: [], refundsNeedingManualAllocation: { count: 0, grossCents: 0, rows: [] }, foreignOrders: [], crossBorderOrders: [], refundsToReconcile: [], ordersNeedingManualHandling: [] } }, { headers: { 'x-consumer-sales-version': '3' } });
  }));
});

describe('SalesPanel', () => {
  it('renders orders, applies a server filter, and exports all filtered rows without page parameters', async () => {
    const user = userEvent.setup();
    const listQueries: string[] = [];
    const exportQueries: string[] = [];
    server.use(
      http.get('/api/orders/reconciliation', () =>
        HttpResponse.json({ ok: true, data: { rows: [] } }),
      ),
      http.get('/api/products', () =>
        HttpResponse.json({
          ok: true,
          data: {
            products: [{
              id: 'p1',
              tenantId: 't1',
              type: 'course',
              slug: 'workshop',
              title: 'Workshop',
              description: '',
              coverUrl: null,
              priceCents: 4900,
              currency: 'PLN',
              visibility: 'listed',
              published: true,
              accessItems: [],
              legacyId: null,
              createdAt: '2026-07-01T10:00:00.000Z',
            }],
          },
        }),
      ),
      http.get('/api/orders', ({ request }) => {
        listQueries.push(new URL(request.url).search);
        return HttpResponse.json({
          ok: true,
          data: {
            orders: [{
              id: 'o1',
              tenantId: 't1',
              memberId: 'm1',
              productId: 'p1',
              priceId: 'price-1',
              kind: 'one_time',
              status: 'paid',
              amountCents: 4900,
              currency: 'PLN',
              provider: 'simulated',
              providerObjectIds: {},
              couponId: null,
              discountCents: 0,
              couponCode: null,
              attribution: { utmSource: 'meta', utmMedium: 'paid', capturedAt: '2026-10-13T22:37:00.000Z' },
              createdAt: '2026-10-13T22:38:00.000Z',
              memberEmail: 'member@example.com',
              memberName: 'Ada',
              productTitle: 'Workshop',
            }],
            sources: ['meta', 'newsletter', 'none'],
            total: 1,
            page: 1,
            pageSize: 25,
          },
        });
      }),
      http.get('/api/orders/reconciliation', () =>
        HttpResponse.json({
          ok: true,
          data: { rows: [], checkedThrough: '2026-08-03T12:00:00.000Z' },
        }),
      ),
      http.get('/api/coupons/options', () =>
        HttpResponse.json({
          ok: true,
          data: {
            coupons: [{ id: 'coupon-1', code: 'PARTNER20' }],
          },
        }),
      ),
      http.get('/api/orders/export', ({ request }) => {
        exportQueries.push(new URL(request.url).search);
        return HttpResponse.json({
          ok: true,
          data: { filename: 'sales-acme.csv', mimeType: 'text/csv', content: 'date,member' },
        });
      }),
    );

    const rootRoute = createRootRoute();
    const salesRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/panel/sales',
      component: SalesPanel,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([salesRoute]),
      history: createMemoryHistory({ initialEntries: ['/panel/sales'] }),
    });
    await router.load();
    renderWithProviders(<PanelContextProvider value={{ tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: 'm1' }, email: 'owner@example.com', emailVerified: true }}><RouterProvider router={router} /></PanelContextProvider>);

    const salesRow = await screen.findByTestId('sales-row');
    expect(within(salesRow).getByRole('link', { name: '14 Oct 2026, 00:38' }))
      .toHaveAttribute('href', '/panel/sales/o1');
    expect(salesRow).toHaveTextContent('Workshop');
    expect(salesRow).toHaveTextContent('meta / paid');
    expect(screen.getByTestId('sales-row')).toHaveTextContent('Ada');
    expect(screen.getByRole('link', { name: en.sales.openMemberAccount({ member: 'Ada (member@example.com)' }) }))
      .toHaveAttribute('href', '/panel/members/m1');

    await user.click(screen.getByRole('button', { name: en.dataGrid.addFilter }));
    const filters = await screen.findByRole('dialog', { name: en.dataGrid.addFilter });
    await user.click(within(filters).getByRole('combobox', { name: en.sales.status }));
    await user.click(await screen.findByRole('option', { name: en.sales.paid }));
    await waitFor(() => expect(listQueries.some((query) => query.includes('status=paid'))).toBe(true));

    await user.click(within(filters).getByRole('combobox', { name: en.sales.coupon }));
    await user.click(await screen.findByRole('option', { name: 'PARTNER20' }));
    await waitFor(() =>
      expect(listQueries.some((query) => query.includes('couponId=coupon-1'))).toBe(true),
    );

    await user.click(within(filters).getByRole('combobox', { name: en.sales.source }));
    expect(await screen.findByRole('option', { name: 'newsletter' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: en.sales.noSource }));
    await waitFor(() => expect(listQueries.at(-1)).toContain('source=none'));
    expect(listQueries.at(-1)).not.toContain('sourceMatch=');
    await user.click(within(filters).getByRole('combobox', { name: en.sales.source }));
    await user.click(await screen.findByRole('option', { name: 'meta' }));
    await waitFor(() => expect(listQueries.at(-1)).toContain('source=meta'));

    await user.click(within(filters).getByRole('combobox', { name: en.sales.source }));
    await user.click(await screen.findByRole('option', { name: 'none' }));
    await waitFor(() => expect(listQueries.at(-1)).toContain('source=none&sourceMatch=exact'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: en.dataGrid.addFilter })).toBeNull());

    await user.click(screen.getByRole('button', { name: en.sales.exportMenu }));

    await user.click(screen.getByTestId('sales-export-csv'));
    await waitFor(() => expect(exportQueries).toHaveLength(1));
    expect(exportQueries[0]).toContain('format=csv');
    expect(exportQueries[0]).toContain('source=none&sourceMatch=exact');
    expect(exportQueries[0]).toContain('status=paid');
    expect(exportQueries[0]).toContain('couponId=coupon-1');
    expect(exportQueries[0]).not.toContain('page=');
    expect(exportQueries[0]).not.toContain('pageSize=');
  });

  it('filters the sandbox rows and blocks the exports while the test mode is selected', async () => {
    const user = userEvent.setup();
    const listQueries: string[] = [];
    server.use(
      http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [] } })),
      http.get('/api/coupons/options', () => HttpResponse.json({ ok: true, data: { coupons: [] } })),
      http.get('/api/orders/reconciliation', () =>
        HttpResponse.json({ ok: true, data: { rows: [], checkedThrough: '2026-08-03T12:00:00.000Z' } }),
      ),
      http.get('/api/orders', ({ request }) => {
        const search = new URL(request.url).search;
        listQueries.push(search);
        return HttpResponse.json({
          ok: true,
          data: {
            orders: [{
              id: 'o-test', tenantId: 't1', memberId: 'm1', productId: 'p1', priceId: null,
              mode: search.includes('mode=test') ? 'test' : 'live',
              kind: 'one_time', status: 'paid', amountCents: 4900, currency: 'PLN',
              provider: 'stripe', providerObjectIds: {}, couponId: null, discountCents: 0,
              couponCode: null, createdAt: '2026-07-18T10:00:00.000Z',
              memberEmail: 'member@example.com', memberName: 'Ada', productTitle: 'Workshop',
            }],
            total: 1, page: 1, pageSize: 25,
          },
        });
      }),
    );

    const rootRoute = createRootRoute();
    const salesRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/panel/sales',
      component: SalesPanel,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([salesRoute]),
      history: createMemoryHistory({ initialEntries: ['/panel/sales'] }),
    });
    await router.load();
    renderWithProviders(<PanelContextProvider value={{ tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: 'm1' }, email: 'owner@example.com', emailVerified: true }}><RouterProvider router={router} /></PanelContextProvider>);

    expect(await screen.findByTestId('sales-row')).toHaveTextContent('Workshop');
    await user.click(screen.getByRole('button', { name: en.sales.exportMenu }));
    expect(screen.getByTestId('sales-export-csv')).not.toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: en.dataGrid.addFilter }));
    await user.click(within(await screen.findByRole('dialog', { name: en.dataGrid.addFilter })).getByRole('combobox', { name: en.sales.mode }));
    await user.click(await screen.findByRole('option', { name: en.integrations.stripeTestMode }));

    await waitFor(() => expect(listQueries.some((query) => query.includes('mode=test'))).toBe(true));
    await waitFor(() => expect(screen.getByTestId('sales-row')).toHaveTextContent(en.sales.testChip));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: en.sales.exportMenu }));
    expect(screen.getByTestId('sales-export-csv')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('sales-export-json')).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('OrderDetailPage', () => {
  it.each([
    { fields: { invoiceRequested: true }, value: 'Yes' },
    { fields: {}, value: 'Unknown' },
  ])('shows the invoice choice next to the invoice status ($value)', async ({ fields, value }) => {
    server.use(http.get('/api/orders/o1', () => HttpResponse.json({ ok: true, data: {
      order: { ...sampleBundleOrder, id: 'o1', ...fields }, invoice: null,
    } })));
    await renderOrderDetail();
    expect(await screen.findByTestId('sales-invoice-request-labelled')).toHaveTextContent(`Invoice requested: ${value}`);
  });

  it.each([
    { paidAt: '2026-10-08T10:03:00.000Z', expected: '8 Oct 2026, 12:03' },
    { paidAt: null, expected: '8 Oct 2026, 12:00' },
  ])('shows both commerce dates when paidAt is $paidAt', async ({ paidAt, expected }) => {
    server.use(http.get('/api/orders/o1', () => HttpResponse.json({ ok: true, data: {
      order: { ...sampleBundleOrder, id: 'o1', paidAt }, invoice: null,
    } })));
    await renderOrderDetail();
    expect((await screen.findByText(en.sales.placed)).parentElement).toHaveTextContent('8 Oct 2026, 12:00');
    const paymentLabel = screen.getAllByText(en.sales.paid).find((element) => element.tagName === 'P');
    expect(paymentLabel?.parentElement).toHaveTextContent(expected);
  });

  it('shows coupon and discount attribution', async () => {
    server.use(
      http.get('/api/orders/o1', () =>
        HttpResponse.json({
          ok: true,
          data: {
            order: {
              id: 'o1',
              tenantId: 't1',
              memberId: 'm1',
              productId: 'p1',
              priceId: 'price-1',
              kind: 'one_time',
              status: 'paid',
              amountCents: 3920,
              currency: 'PLN',
              provider: 'simulated',
              providerObjectIds: {},
              couponId: 'coupon-1',
              discountCents: 980,
              couponCode: 'PARTNER20',
              createdAt: '2026-07-18T10:00:00.000Z',
              memberEmail: 'member@example.com',
              memberName: 'Ada',
              productTitle: 'Workshop',
            },
          },
        }),
      ),
    );

    await renderOrderDetail();

    expect(await screen.findByText('PARTNER20')).toBeInTheDocument();
    expect(screen.getByText(en.sales.discount).parentElement).toHaveTextContent('PLN 9.80');
    expect(await screen.findByText(en.downloadCopies.empty)).toBeInTheDocument();
  });

  it('uses the authenticated app download route and exposes status refresh', async () => {
    let refreshCalls = 0;
    const detail = {
      order: {
        id: 'o1',
        tenantId: 't1',
        memberId: 'm1',
        productId: 'p1',
        priceId: null,
        kind: 'one_time',
        status: 'paid',
        amountCents: 7900,
        currency: 'PLN',
        provider: 'stripe',
        providerObjectIds: {},
        couponId: null,
        discountCents: 0,
        billing: {
          nip: '5555555555',
          companyName: 'Acme LLC',
          address: 'Main Street 1',
          postalCode: '00-001',
          city: 'Warsaw',
          country: 'PL',
        },
        createdAt: '2026-07-27T10:00:00.000Z',
        memberEmail: 'member@example.com',
        memberName: 'Ada',
        productTitle: 'Workshop',
        couponCode: null,
      },
      invoice: {
        id: 'invoice-1',
        tenantId: 't1',
        orderId: 'o1',
        status: 'issued',
        provider: 'ifirma',
        providerInvoiceId: '1244512',
        invoiceNumber: 'FV/1',
        pdfUrl: null,
        error: null,
        issuedAt: '2026-07-27T10:00:00.000Z',
        createdAt: '2026-07-27T10:00:00.000Z',
      },
    };
    server.use(
      http.get('/api/orders/o1', () => HttpResponse.json({ ok: true, data: detail })),
      http.post('/api/invoices/invoice-1/refresh', () => {
        refreshCalls += 1;
        return HttpResponse.json({ ok: true, data: { invoice: { ...detail.invoice, status: 'delivered' } } });
      }),
    );
    await renderOrderDetail();

    const download = await screen.findByRole('link', { name: en.sales.invoiceDownload });
    expect(download).toHaveAttribute('href', '/api/invoices/invoice-1/download');
    await userEvent.click(screen.getByRole('button', { name: en.sales.refreshInvoice }));
    await waitFor(() => expect(refreshCalls).toBe(1));
  });

  it('shows the KSeF number and awaiting-UPO state after fiscal acceptance', async () => {
    const ksef = {
      environment: 'test',
      schemaSystemCode: 'FA (3)',
      schemaVersion: '1-0E',
      contextNip: '5555555555',
      sellerName: en.common.appName,
      sellerAddress: 'Main Street 1',
      p2: 'FV/2026/000001',
      invoiceType: 'VAT',
      issueDate: '2026-07-28',
      xmlArtifactKey: 'invoice/invoice-1/fa3.xml',
      xmlByteSize: 100,
      xmlSha256: 'a'.repeat(64),
      state: 'awaiting_upo',
      authConfigVersion: 1,
      sessionReference: 'session-1',
      invoiceReference: 'reference-1',
      ksefNumber: '5555555555-20260728-ABCDEF-01',
      lastStatusCode: 200,
      lastStatusDescription: 'Success',
      lastStatusDetails: [],
      lastStatusExtensions: {},
      lastPolledAt: '2026-07-28T10:00:00.000Z',
      acquisitionAt: '2026-07-28T10:00:00.000Z',
      invoicingAt: '2026-07-28T10:00:00.000Z',
      permanentStorageAt: null,
      upoArtifactKey: null,
      upoSha256: null,
      upoRetrievedAt: null,
      originalSessionReference: null,
      originalKsefNumber: null,
      lastTransportError: null,
      retryAt: '2026-07-28T10:01:00.000Z',
      attempt: 1,
      correlationChecks: 0,
      version: 4,
    };
    const order = {
      id: 'o1',
      tenantId: 't1',
      memberId: 'm1',
      productId: 'p1',
      priceId: null,
      kind: 'one_time',
      status: 'paid',
      amountCents: 12300,
      currency: 'PLN',
      provider: 'stripe',
      providerObjectIds: {},
      couponId: null,
      discountCents: 0,
      billing: null,
      createdAt: '2026-07-28T09:00:00.000Z',
      memberEmail: 'member@example.com',
      memberName: 'Ada',
      productTitle: 'Workshop',
      couponCode: null,
    };
    const invoice = {
      id: 'invoice-1',
      tenantId: 't1',
      orderId: 'o1',
      status: 'processing',
      provider: 'ksef',
      providerInvoiceId: 'reference-1',
      invoiceNumber: 'FV/2026/000001',
      pdfUrl: null,
      error: null,
      issuedAt: null,
      createdAt: '2026-07-28T09:00:00.000Z',
      ksef,
    };
    server.use(
      http.get('/api/orders/o1', () =>
        HttpResponse.json({ ok: true, data: { order, invoice } })),
    );
    await renderOrderDetail();

    expect(await screen.findByText((_content, element) =>
      element?.tagName === 'P'
      && element.textContent?.includes('5555555555-20260728-ABCDEF-01') === true))
      .toBeInTheDocument();
    expect(screen.getByText(en.sales.ksefStates.awaiting_upo)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: en.sales.ksefPdfDownload }))
      .toHaveAttribute('href', '/api/invoices/invoice-1/download');
  });
});

const heldOrder = (id: string) => ({
  id, tenantId: 't1', memberId: 'm1', productId: 'p1', priceId: null,
  kind: 'one_time', status: 'paid', amountCents: 12300, currency: 'PLN',
  provider: 'stripe', providerObjectIds: {}, couponId: null, discountCents: 0,
  billing: null, createdAt: '2026-07-28T09:00:00.000Z', memberEmail: 'member@example.com',
  memberName: 'Ada', productTitle: 'Workshop', couponCode: null, mode: 'test',
});

describe('controlled KSeF submission', () => {
  it.each(['live', 'test'])('hides the issue action for a %s order without billing', async (mode) => {
    server.use(http.get('/api/orders/o1', () => HttpResponse.json({ ok: true, data: {
      order: { ...heldOrder('o1'), mode }, invoice: null,
    } })));
    await renderOrderDetail();
    expect(await screen.findByText('Workshop')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en.sales.issueInvoice })).not.toBeInTheDocument();
  });

  it.each(['en', 'pl'] as const)('requests a test invoice with truthful %s confirmation and exposes the held send action', async (language) => {
    const messages = language === 'pl' ? pl : en;
    let requested = false;
    server.use(
      http.get('/api/orders/o1', () => HttpResponse.json({ ok: true, data: {
        order: { ...heldOrder('o1'), billing: { companyName: 'Sample buyer', nip: '5555555555', address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw', country: 'PL' } }, invoice: requested ? heldInvoice('o1') : null,
      } })),
      http.post('/api/orders/o1/invoice', () => {
        requested = true;
        return HttpResponse.json({ ok: true, data: { invoice: heldInvoice('o1') } });
      }),
    );
    await renderOrderDetail(language);
    await userEvent.click(await screen.findByRole('button', { name: messages.sales.issueInvoice }));
    const confirmation = await screen.findByRole('dialog');
    expect(en.sales.invoiceIssueConfirm).toBe('This creates an invoice. Unless the workspace holds invoices for separate submission, it is sent to the invoicing provider at once and may receive a fiscal number. Check the billing details before confirming.');
    expect(confirmation).toHaveTextContent(messages.sales.invoiceIssueConfirm);
    expect(confirmation).not.toHaveTextContent(messages.sales.invoiceActionConfirm);
    await userEvent.click(within(confirmation).getByRole('button', { name: messages.sales.issueInvoice }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText(messages.sales.ksefStates.held)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: messages.sales.sendToKsef })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: messages.sales.issueInvoice })).not.toBeInTheDocument();
    expect(requested).toBe(true);
  });

  it('sends a held test invoice from the detail without showing download links', async () => {
    const sent: string[] = [];
    server.use(
      http.get('/api/orders/o1', () => HttpResponse.json({ ok: true, data: {
        order: heldOrder('o1'), invoice: heldInvoice('o1'),
      } })),
      http.post('/api/orders/:orderId/invoice/send', ({ params }) => {
        sent.push(String(params.orderId));
        return HttpResponse.json({ ok: true, data: { invoice: heldInvoice('o1') } });
      }),
    );
    const { queryClient } = await renderOrderDetail();
    const listKey = actions.orders({ page: 1, pageSize: 25 }).queryKey;
    queryClient.setQueryDefaults(listKey, { gcTime: Infinity, staleTime: 30_000 });
    queryClient.setQueryData(listKey, { orders: [{ ...heldOrder('o1'), invoice: heldInvoice('o1') }], total: 1, page: 1, pageSize: 25 });
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(false);
    expect(await screen.findByText(en.sales.ksefStates.held)).toBeInTheDocument();
    expect(screen.getAllByText(en.sales.testChip)).toHaveLength(2);
    expect(screen.queryByRole('link', { name: en.sales.ksefPdfDownload })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: en.sales.ksefUpoDownload })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.sales.sendToKsef }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.sendToKsef }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(sent).toEqual(['o1']));
    await waitFor(() => expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true));
  });

  it('sends only selected held rows and exposes individual row submission', async () => {
    const sent: string[] = [];
    server.use(
      http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [] } })),
      http.get('/api/coupons/options', () => HttpResponse.json({ ok: true, data: { coupons: [] } })),
      http.get('/api/orders/reconciliation', () => HttpResponse.json({ ok: true, data: { rows: [], checkedThrough: '2026-07-28T10:00:00.000Z' } })),
      http.get('/api/orders', () => HttpResponse.json({ ok: true, data: {
        orders: ['o1', 'o2', 'o3'].map((id) => ({ ...heldOrder(id), invoice: heldInvoice(id) })),
        total: 3, page: 1, pageSize: 25,
      } })),
      http.post('/api/orders/:orderId/invoice/send', ({ params }) => {
        sent.push(String(params.orderId));
        return HttpResponse.json({ ok: true, data: { invoice: heldInvoice(String(params.orderId)) } });
      }),
    );
    const rootRoute = createRootRoute();
    const salesRoute = createRoute({ getParentRoute: () => rootRoute, path: '/panel/sales', component: SalesPanel });
    const router = createRouter({ routeTree: rootRoute.addChildren([salesRoute]), history: createMemoryHistory({ initialEntries: ['/panel/sales'] }) });
    await router.load();
    const { queryClient } = renderWithProviders(<PanelContextProvider value={{ tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: 'm1' }, email: 'owner@example.com', emailVerified: true }}><RouterProvider router={router} /></PanelContextProvider>);
    const detailKey = actions.order('o1').queryKey;
    queryClient.setQueryDefaults(detailKey, { gcTime: Infinity, staleTime: 30_000 });
    queryClient.setQueryData(detailKey, { order: heldOrder('o1'), invoice: heldInvoice('o1') });
    expect(queryClient.getQueryState(detailKey)?.isInvalidated).toBe(false);
    const rows = await screen.findAllByTestId('sales-row');
    expect(screen.queryByTestId('sales-bulk-bar')).not.toBeInTheDocument();
    const firstRow = rows[0];
    const secondRow = rows[1];
    const thirdRow = rows[2];
    if (firstRow === undefined || secondRow === undefined || thirdRow === undefined) throw new Error('Expected three invoice rows');
    await userEvent.click(within(firstRow).getByRole('checkbox'));
    await userEvent.click(within(thirdRow).getByRole('checkbox'));
    const bulk = screen.getByRole('button', { name: en.sales.sendSelectedToKsef });
    await userEvent.click(bulk);
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.sendToKsef }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(sent).toEqual(['o1', 'o3']));
    await waitFor(() => expect(queryClient.getQueryState(detailKey)?.isInvalidated).toBe(true));
    await waitFor(() => expect(bulk).toBeDisabled());
    await userEvent.click(within(secondRow).getByRole('button', { name: en.sales.sendToKsef }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.sendToKsef }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(sent).toEqual(['o1', 'o3', 'o2']));
    const clear = within(screen.getByTestId('sales-bulk-bar')).getByRole('button', { name: en.dataGrid.clearAll });
    await waitFor(() => expect(clear).toBeEnabled());
    await userEvent.click(clear);
    expect(screen.queryByTestId('sales-bulk-bar')).not.toBeInTheDocument();
  });

  it('keeps the campaign source in the product cell of a table row while the source column is hidden', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width') && !query.includes('599'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined,
      addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
    }));
    server.use(
      http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [] } })),
      http.get('/api/coupons/options', () => HttpResponse.json({ ok: true, data: { coupons: [] } })),
      http.get('/api/orders/reconciliation', () => HttpResponse.json({ ok: true, data: { rows: [], checkedThrough: '2026-07-28T10:00:00.000Z' } })),
      http.get('/api/orders', () => HttpResponse.json({ ok: true, data: { orders: [{ ...heldOrder('o1'), attribution: { utmSource: 'meta', utmMedium: 'paid', capturedAt: '2026-10-13T22:37:00.000Z' } }], total: 1, page: 1, pageSize: 25 } })),
    );
    try {
      const rootRoute = createRootRoute();
      const salesRoute = createRoute({ getParentRoute: () => rootRoute, path: '/panel/sales', component: SalesPanel });
      const router = createRouter({ routeTree: rootRoute.addChildren([salesRoute]), history: createMemoryHistory({ initialEntries: ['/panel/sales'] }) });
      await router.load();
      renderWithProviders(<PanelContextProvider value={{ tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: 'm1' }, email: 'owner@example.com', emailVerified: true }}><RouterProvider router={router} /></PanelContextProvider>);
      const row = await screen.findByRole('row', { name: /meta \/ paid/u });
      expect(within(row).getByTestId('sales-row-source')).toHaveTextContent(`${en.sales.source}: meta / paid`);
      expect(screen.queryByRole('columnheader', { name: en.sales.source })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the disabled KSeF controls of a phone order card above the order link while a send is in flight', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('max-width'), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined,
      addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
    }));
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    server.use(
      http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [] } })),
      http.get('/api/coupons/options', () => HttpResponse.json({ ok: true, data: { coupons: [] } })),
      http.get('/api/orders/reconciliation', () => HttpResponse.json({ ok: true, data: { rows: [], checkedThrough: '2026-07-28T10:00:00.000Z' } })),
      http.get('/api/orders', () => HttpResponse.json({ ok: true, data: { orders: [{ ...heldOrder('o1'), invoice: heldInvoice('o1'), invoiceRequested: true }], total: 1, page: 1, pageSize: 25 } })),
      http.post('/api/orders/:orderId/invoice/send', async () => {
        await released;
        return HttpResponse.json({ ok: true, data: { invoice: heldInvoice('o1') } });
      }),
    );
    try {
      const rootRoute = createRootRoute();
      const salesRoute = createRoute({ getParentRoute: () => rootRoute, path: '/panel/sales', component: SalesPanel });
      const router = createRouter({ routeTree: rootRoute.addChildren([salesRoute]), history: createMemoryHistory({ initialEntries: ['/panel/sales'] }) });
      await router.load();
      renderWithProviders(<PanelContextProvider value={{ tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: 'm1' }, email: 'owner@example.com', emailVerified: true }}><RouterProvider router={router} /></PanelContextProvider>);
      const card = within(await screen.findByTestId('sales-cards')).getByTestId('sales-row');
      expect(within(card).getByTestId('sales-invoice-request-labelled')).toHaveTextContent('Invoice requested: Yes');
      const send = within(card).getByRole('button', { name: en.sales.sendToKsef });
      await userEvent.click(send);
      await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.sendToKsef }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(send).toBeDisabled());
      const checkbox = within(card).getByRole('checkbox');
      expect(checkbox).toBeDisabled();
      for (const control of [send, checkbox]) {
        const lifted = control.closest('[data-testid="sales-ksef-control"]');
        if (lifted === null) throw new Error('Expected the KSeF control inside its lifted wrapper');
        expect(getComputedStyle(lifted)).toMatchObject({ position: 'relative', zIndex: '1' });
        expect(lifted.closest('a')).toBeNull();
      }
    } finally {
      release();
      vi.unstubAllGlobals();
    }
  });
});


it('requires every selected row to be eligible and stops the batch at the first error', async () => {
  const sent: string[] = [];
  server.use(
    http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [] } })),
    http.get('/api/coupons/options', () => HttpResponse.json({ ok: true, data: { coupons: [] } })),
    http.get('/api/orders/reconciliation', () => HttpResponse.json({ ok: true, data: { rows: [], checkedThrough: '2026-07-28T10:00:00Z' } })),
    http.get('/api/orders', () => HttpResponse.json({ ok: true, data: {
      orders: ['o1', 'o2', 'o3', 'o4'].map((id) => ({ ...heldOrder(id), invoice: id === 'o4' ? null : heldInvoice(id) })), total: 4, page: 1, pageSize: 25,
    } })),
    http.post('/api/orders/:orderId/invoice/send', ({ params }) => {
      sent.push(String(params.orderId));
      return params.orderId === 'o2'
        ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Unavailable' } }, { status: 500 })
        : HttpResponse.json({ ok: true, data: { invoice: heldInvoice(String(params.orderId)) } });
    }),
  );
  const root = createRootRoute();
  const route = createRoute({ getParentRoute: () => root, path: '/panel/sales', component: SalesPanel });
  const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: ['/panel/sales'] }) });
  await router.load();
  renderWithProviders(<PanelContextProvider value={{ tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: 'm1' }, email: 'owner@example.com', emailVerified: true }}><RouterProvider router={router} /></PanelContextProvider>);
  const rows = await screen.findAllByTestId('sales-row');
  const checkbox = (index: number) => within(rows[index] ?? document.body).getByRole('checkbox');
  await userEvent.click(checkbox(0));
  await userEvent.click(checkbox(3));
  const bulk = screen.getByRole('button', { name: en.sales.sendSelectedToKsef });
  expect(bulk).toBeDisabled();
  expect(screen.getByText(en.sales.bulkNotReady)).toBeVisible();
  await userEvent.click(checkbox(3));
  await userEvent.click(checkbox(1));
  await userEvent.click(checkbox(2));
  expect(bulk).toBeEnabled();
  await userEvent.click(bulk);
  expect(sent).toEqual([]);
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.sendToKsef }));
  await waitFor(() => expect(sent).toEqual(['o1', 'o2']));
  expect(await screen.findByText(en.sales.bulkStopped({ id: 'o2' }))).toBeInTheDocument();
  expect(screen.getByText(en.sales.bulkProgress({ sent: 1, total: 3 }))).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(checkbox(0)).not.toBeChecked();
  expect(checkbox(1)).toBeChecked();
  expect(checkbox(2)).toBeChecked();
});

describe('order attribution', () => {
  it('shows present campaign and click identifiers in the Source section', async () => {
    server.use(http.get('/api/orders/o1', () => HttpResponse.json({ ok: true, data: {
      order: { ...heldOrder('o1'), attribution: {
        utmSource: 'meta', utmMedium: 'paid', utmCampaign: 'autumn', utmContent: 'banner',
        utmTerm: 'workbook', fbclid: 'meta_click', gclid: 'google_click', capturedAt: '2026-10-15T10:00:00.000Z',
      } }, invoice: null,
    } })));
    await renderOrderDetail();
    expect(await screen.findByText('meta / paid')).toBeVisible();
    for (const label of [en.sales.source, en.sales.utmSource, en.sales.utmMedium, en.sales.utmCampaign,
      en.sales.utmContent, en.sales.utmTerm, en.sales.fbclid, en.sales.gclid]) {
      expect(screen.getByText(label)).toBeVisible();
    }
    for (const value of ['autumn', 'banner', 'workbook', 'meta_click', 'google_click']) {
      expect(screen.getByText(value)).toBeVisible();
    }
  });

  it('hides Source for an order without attribution', async () => {
    server.use(http.get('/api/orders/o1', () => HttpResponse.json({ ok: true, data: {
      order: heldOrder('o1'), invoice: null,
    } })));
    await renderOrderDetail();
    expect(await screen.findByText('Workshop')).toBeVisible();
    expect(screen.queryByText(en.sales.source)).not.toBeInTheDocument();
  });
});
