import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LanguageProvider } from '../../../i18n/index.js';
import { en } from '../../../i18n/en.js';
import { pl } from '../../../i18n/pl.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { languagePreference } from '../../../theme-mode.js';
import { ConsumerSalesCard } from './ConsumerSalesCard.js';

const amounts = { orderCount: 1, lineCount: 2, netCents: 100, vatCents: 5, grossCents: 105 };

const summary = (from: string, to: string, overrides: Record<string, unknown> = {}) => ({
  from,
  to,
  generatedAt: '2026-10-01T10:00:00.000Z',
  timezone: 'Europe/Warsaw',
  currency: 'PLN',
  rates: [{ rate: 5, ...amounts, orderIds: ['order-1'] }],
  totals: amounts,
  orderIds: ['order-1'],
  orders: [],
  details: [],
  refundsNeedingManualAllocation: { count: 1, grossCents: 25, rows: [{ orderId: 'order-2', refundDate: from, refundedGrossCents: 25, rates: [5, 23] }] },
  foreignOrders: [{ orderId: 'order-3', paidDate: from, paidDateSource: 'paidAt', currency: 'EUR', grossCents: 500, reasons: ['foreign_currency'] }],
  crossBorderOrders: [],
  refundsToReconcile: [],
  ordersNeedingManualHandling: [],
  ...overrides,
});

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const loadPreset = async (user: ReturnType<typeof userEvent.setup>, preset: string, load: string = en.sales.consumerSalesLoad) => {
  await user.click(screen.getByRole('combobox', { name: en.sales.consumerSalesPreset }));
  await user.click(screen.getByRole('option', { name: preset }));
  await user.click(screen.getByRole('button', { name: load }));
};

describe('ConsumerSalesCard', () => {
  it.each(['validation', 'report_version_unavailable'])('hides the previous same-period totals after a %s reload error', async (reason) => {
    let failing = false;
    server.use(http.get('/api/orders/consumer-sales-summary', () => failing
      ? HttpResponse.json({ ok: false, error: { code: 'unavailable', message: 'Report unavailable', details: { reason } } }, { status: 503 })
      : HttpResponse.json({ ok: true, data: summary('2026-09-01', '2026-09-30') }, { headers: { 'x-consumer-sales-version': '3' } })));
    const user = userEvent.setup();
    renderWithProviders(<ConsumerSalesCard />);
    await loadPreset(user, en.sales.consumerSalesPreviousMonth);
    await screen.findByRole('table', { name: en.sales.consumerSalesTotal });
    failing = true;
    await user.click(screen.getByRole('button', { name: en.sales.consumerSalesLoad }));
    await screen.findByRole('button', { name: en.common.retry });
    expect(screen.queryAllByRole('table')).toHaveLength(0);
    expect(screen.queryByText(new RegExp(en.sales.consumerSalesGeneratedAt))).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeDisabled();
  });
  it('loads nothing until a period is chosen and blocks download while the preview refreshes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-30T22:00:00Z'));
    const user = userEvent.setup();
    let requests = 0;
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.get('/api/orders/consumer-sales-summary', async () => {
      requests += 1;
      if (requests === 2) await pending;
      return HttpResponse.json({ ok: true, data: summary('2026-09-01', '2026-09-30', { totals: { ...amounts, orderCount: requests, grossCents: requests * 100 } }) }, { headers: { 'x-consumer-sales-version': '3' } });
    }));
    renderWithProviders(<ConsumerSalesCard />);
    expect(screen.getByText(en.sales.consumerSalesChooseMonth)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: en.sales.consumerSalesLoad })).toBeDisabled();
    expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeDisabled();
    expect(requests).toBe(0);
    await loadPreset(user, en.sales.consumerSalesPreviousMonth);
    const table = await screen.findByRole('table', { name: en.sales.consumerSalesTotal });
    expect(requests).toBe(1);
    expect(screen.getByText(`${en.sales.consumerSalesTimezone}: Europe/Warsaw`)).toBeInTheDocument();
    expect(screen.getByTestId('consumer-sales-range')).toHaveTextContent('2026-09-01 – 2026-09-30');
    expect(within(table).getByText(en.sales.consumerSalesTotal).closest('tr')).toHaveTextContent('PLN 1.00');
    expect(screen.getByRole('link', { name: 'order-1' })).toHaveAttribute('href', '/panel/sales/order-1');
    expect(screen.getByRole('heading', { name: en.sales.consumerSalesForeignTitle })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: en.sales.consumerSalesLoad }));
    await waitFor(() => expect(requests).toBe(2));
    expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeDisabled();
    release();
    await waitFor(() => expect(within(table).getByText(en.sales.consumerSalesTotal).closest('tr')).toHaveTextContent('PLN 2.00'));
    await waitFor(() => expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeEnabled());
  });

  it('loads a custom range and downloads the submitted period', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-30T22:00:00Z'));
    const user = userEvent.setup();
    const queries: string[] = [];
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:consumer-sales');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    server.use(http.get('/api/orders/consumer-sales-summary', ({ request }) => {
      const params = new URL(request.url).searchParams;
      queries.push(params.toString());
      if (params.get('format') === 'csv') return new HttpResponse('summary,rate\nsummary,5', { headers: { 'content-type': 'text/csv', 'x-consumer-sales-version': '3' } });
      return HttpResponse.json({ ok: true, data: summary(params.get('from') ?? '', params.get('to') ?? '') }, { headers: { 'x-consumer-sales-version': '3' } });
    }));
    renderWithProviders(<ConsumerSalesCard />);
    await user.click(screen.getByRole('combobox', { name: en.sales.consumerSalesPreset }));
    await user.click(screen.getByRole('option', { name: en.sales.consumerSalesCustomRange }));
    fireEvent.change(screen.getByLabelText(en.sales.consumerSalesFrom), { target: { value: '2026-08-10' } });
    fireEvent.change(screen.getByLabelText(en.sales.consumerSalesTo), { target: { value: '2026-08-12' } });
    await user.click(screen.getByRole('button', { name: en.sales.consumerSalesLoadRange }));
    await waitFor(() => expect(screen.getByTestId('consumer-sales-range')).toHaveTextContent('2026-08-10 – 2026-08-12'));
    await user.click(screen.getByRole('button', { name: en.sales.consumerSalesDownload }));
    await waitFor(() => expect(clicked).toHaveBeenCalledOnce());
    expect(queries).toContain('from=2026-08-10&to=2026-08-12&format=csv&reportVersion=3');
    expect(createUrl).toHaveBeenCalledWith(expect.any(Blob));
    expect(revokeUrl).toHaveBeenCalledWith('blob:consumer-sales');
  });

  it('handles the year boundary and current-month preset without exporting a stale range', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2025-12-31T23:00:00Z'));
    const user = userEvent.setup();
    const queries: string[] = [];
    server.use(http.get('/api/orders/consumer-sales-summary', ({ request }) => {
      const params = new URL(request.url).searchParams;
      queries.push(params.toString());
      return HttpResponse.json({ ok: true, data: summary(params.get('from') ?? '', params.get('to') ?? '') }, { headers: { 'x-consumer-sales-version': '3' } });
    }));
    renderWithProviders(<ConsumerSalesCard />);
    await loadPreset(user, en.sales.consumerSalesPreviousMonth);
    await screen.findByRole('table', { name: en.sales.consumerSalesTotal });
    expect(queries).toEqual(['from=2025-12-01&to=2025-12-31&reportVersion=3']);
    await user.click(screen.getByRole('combobox', { name: en.sales.consumerSalesPreset }));
    await user.click(screen.getByRole('option', { name: en.sales.consumerSalesCurrentMonth }));
    expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: en.sales.consumerSalesLoad }));
    await waitFor(() => expect(queries).toContain('from=2026-01-01&to=2026-01-31&reportVersion=3'));
    await waitFor(() => expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeEnabled());
    await user.click(screen.getByRole('combobox', { name: en.sales.consumerSalesPreset }));
    await user.click(screen.getByRole('option', { name: en.sales.consumerSalesCustomRange }));
    fireEvent.change(screen.getByLabelText(en.sales.consumerSalesFrom), { target: { value: '2026-02-01' } });
    expect(screen.getByRole('button', { name: en.sales.consumerSalesLoadRange })).toBeDisabled();
    expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeDisabled();
  });

  it('disables export on error and retries the loaded period', async () => {
    let fail = true;
    const queries: string[] = [];
    server.use(http.get('/api/orders/consumer-sales-summary', ({ request }) => {
      queries.push(new URL(request.url).search);
      return fail ? HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Orders have missing stored VAT rates or lines' } }, { status: 400 })
        : HttpResponse.json({ ok: true, data: summary('2026-11-01', '2026-11-30', { rates: [], totals: { orderCount: 0, lineCount: 0, netCents: 0, vatCents: 0, grossCents: 0 }, orderIds: [], refundsNeedingManualAllocation: { count: 0, grossCents: 0, rows: [] }, foreignOrders: [], refundsToReconcile: [], ordersNeedingManualHandling: [] }) }, { headers: { 'x-consumer-sales-version': '3' } });
    }));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T12:00:00Z'));
    const user = userEvent.setup();
    renderWithProviders(<ConsumerSalesCard />);
    await loadPreset(user, en.sales.consumerSalesPreviousMonth);
    await waitFor(() => expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeDisabled());
    const retry = await screen.findByRole('button', { name: en.common.retry });
    expect(queries).toEqual(['?from=2026-11-01&to=2026-11-30&reportVersion=3']);
    fail = false;
    await user.click(retry);
    await waitFor(() => expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeEnabled());
    expect(queries).toEqual(['?from=2026-11-01&to=2026-11-30&reportVersion=3', '?from=2026-11-01&to=2026-11-30&reportVersion=3']);
  });

  it.each([
    ['en', en],
    ['pl', pl],
  ] as const)('shows a refusal reason and the refused orders in %s', async (language, messages) => {
    languagePreference.save(language);
    server.use(http.get('/api/orders/consumer-sales-summary', () => HttpResponse.json({
      ok: false,
      error: { code: 'validation', message: 'Orders have missing stored VAT rates or lines', details: { reason: 'missing_lines_or_rates', orderIds: ['order-7', 'order-9'] } },
    }, { status: 400 })));
    const user = userEvent.setup();
    renderWithProviders(<LanguageProvider><ConsumerSalesCard /></LanguageProvider>);
    await user.click(screen.getByRole('combobox', { name: messages.sales.consumerSalesPreset }));
    await user.click(screen.getByRole('option', { name: messages.sales.consumerSalesPreviousMonth }));
    await user.click(screen.getByRole('button', { name: messages.sales.consumerSalesLoad }));
    expect(await screen.findByText(`${messages.sales.consumerSalesRefusals.missing_lines_or_rates} ${messages.sales.consumerSalesRefusalOrders({ orderIds: 'order-7, order-9' })}`)).toBeInTheDocument();
    expect(screen.queryByText(/missing stored VAT rates/)).not.toBeInTheDocument();
  });

  it.each([['en', en], ['pl', pl]] as const)('explains an old report response in %s without displaying totals', async (language, messages) => {
    languagePreference.save(language);
    server.use(http.get('/api/orders/consumer-sales-summary', () => HttpResponse.json({
      ok: true,
      data: { from: '2026-09-01', to: '2026-09-30', timezone: 'Europe/Warsaw', currency: 'PLN', rates: [], totals: { orderCount: 0, lineCount: 0, netCents: 0, vatCents: 0, grossCents: 0 }, orderIds: [], orders: [] },
    })));
    const user = userEvent.setup();
    renderWithProviders(<LanguageProvider><ConsumerSalesCard /></LanguageProvider>);
    await user.click(screen.getByRole('combobox', { name: messages.sales.consumerSalesPreset }));
    await user.click(screen.getByRole('option', { name: messages.sales.consumerSalesPreviousMonth }));
    await user.click(screen.getByRole('button', { name: messages.sales.consumerSalesLoad }));
    expect(await screen.findByText(messages.sales.consumerSalesUpdating)).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: messages.sales.consumerSalesDownload })).toBeDisabled();
  });

  it('shows an empty state for a period without sales, refunds or listed orders', async () => {
    server.use(http.get('/api/orders/consumer-sales-summary', ({ request }) => {
      const params = new URL(request.url).searchParams;
      return HttpResponse.json({ ok: true, data: summary(params.get('from') ?? '', params.get('to') ?? '', { rates: [], totals: { orderCount: 0, lineCount: 0, netCents: 0, vatCents: 0, grossCents: 0 }, orderIds: [], refundsNeedingManualAllocation: { count: 0, grossCents: 0, rows: [] }, foreignOrders: [] }) }, { headers: { 'x-consumer-sales-version': '3' } });
    }));
    renderWithProviders(<ConsumerSalesCard />);
    await loadPreset(userEvent.setup(), en.sales.consumerSalesPreviousMonth);
    expect(await screen.findByText(en.sales.consumerSalesEmpty)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: en.sales.consumerSalesForeignTitle })).not.toBeInTheDocument();
  });

  it('lists manual-allocation refunds, refunds to reconcile, orders needing manual handling, foreign and cross-border orders', async () => {
    server.use(http.get('/api/orders/consumer-sales-summary', ({ request }) => {
      const params = new URL(request.url).searchParams;
      return HttpResponse.json({ ok: true, data: summary(params.get('from') ?? '', params.get('to') ?? '', {
        foreignOrders: [{ orderId: 'order-3', paidDate: '2026-09-04', paidDateSource: 'paidAt', currency: 'PLN', grossCents: 500, reasons: ['billing_country_outside_poland'] }],
        refundsToReconcile: [
          { orderId: 'order-4', paidDate: '2026-09-05', paidDateSource: 'paidAt', status: 'partially_refunded', currency: 'PLN', paidGrossCents: 20000, recordedRefundCents: 2000, unrecordedRefundCents: null, reason: 'provider_refunds_unverified' },
          { orderId: 'order-5', paidDate: '2026-09-06', paidDateSource: 'paidAt', status: 'refunded', currency: 'PLN', paidGrossCents: 3000, recordedRefundCents: 0, unrecordedRefundCents: 3000, reason: 'full_refund_not_recorded' },
        ],
        ordersNeedingManualHandling: [{ orderId: 'order-6', paidDate: '2026-09-07', paidDateSource: 'paidAt', paidGrossCents: 1000, lineGrossCents: 1500, refundedInPeriodCents: 300, reason: 'line_total_differs_from_payment' }],
        crossBorderOrders: [{ orderId: 'order-7', paidDate: '2026-09-08', paidDateSource: 'paidAt', status: 'partially_refunded', currency: 'EUR', grossCents: 700 }],
      }) }, { headers: { 'x-consumer-sales-version': '3' } });
    }));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-02T10:00:00Z'));
    renderWithProviders(<ConsumerSalesCard />);
    await loadPreset(userEvent.setup(), en.sales.consumerSalesPreviousMonth);
    const manual = await screen.findByRole('table', { name: en.sales.consumerSalesManualRefunds });
    expect(within(manual).getByRole('link', { name: 'order-2' }).closest('tr')).toHaveTextContent(/2026-09-01.*PLN 0\.25.*5%, 23%/);
    const reconcile = screen.getByRole('table', { name: en.sales.consumerSalesReconcileTitle });
    expect(within(reconcile).getByRole('link', { name: 'order-4' }).closest('tr')).toHaveTextContent(`2026-09-05PLN 200.00PLN 20.00${en.sales.consumerSalesUnknownAmount}${en.sales.consumerSalesReconcileReasons.provider_refunds_unverified}`);
    expect(within(reconcile).getByRole('link', { name: 'order-5' }).closest('tr')).toHaveTextContent(`PLN 30.00${en.sales.consumerSalesReconcileReasons.full_refund_not_recorded}`);
    const handling = screen.getByRole('table', { name: en.sales.consumerSalesManualHandlingTitle });
    expect(within(handling).getByRole('link', { name: 'order-6' }).closest('tr')).toHaveTextContent('2026-09-07PLN 10.00PLN 15.00PLN 3.00');
    const foreign = screen.getByRole('table', { name: en.sales.consumerSalesForeignTitle });
    expect(within(foreign).getByRole('columnheader', { name: en.sales.consumerSalesPaidDate })).toBeInTheDocument();
    expect(within(foreign).queryByRole('columnheader', { name: en.sales.consumerSalesFrom })).not.toBeInTheDocument();
    expect(within(foreign).getByRole('link', { name: 'order-3' }).closest('tr')).toHaveTextContent(en.sales.consumerSalesForeignReasons.billing_country_outside_poland);
    const crossBorder = screen.getByRole('table', { name: en.sales.consumerSalesCrossBorderTitle });
    expect(within(crossBorder).getByRole('link', { name: 'order-7' }).closest('tr')).toHaveTextContent(`2026-09-08${en.sales.partially_refunded}€7.00`);
    expect(screen.getByText(en.sales.consumerSalesCrossBorderHint)).toBeInTheDocument();
    expect(screen.queryByText(en.sales.consumerSalesEmpty)).not.toBeInTheDocument();
  });

  it('keeps the cross-border section visible when it is the only listed content', async () => {
    server.use(http.get('/api/orders/consumer-sales-summary', ({ request }) => {
      const params = new URL(request.url).searchParams;
      return HttpResponse.json({ ok: true, data: summary(params.get('from') ?? '', params.get('to') ?? '', { rates: [], totals: { orderCount: 0, lineCount: 0, netCents: 0, vatCents: 0, grossCents: 0 }, orderIds: [], refundsNeedingManualAllocation: { count: 0, grossCents: 0, rows: [] }, foreignOrders: [], crossBorderOrders: [{ orderId: 'order-8', paidDate: '2026-08-08', paidDateSource: 'createdAt', status: 'refunded', currency: 'PLN', grossCents: -500 }] }) }, { headers: { 'x-consumer-sales-version': '3' } });
    }));
    renderWithProviders(<ConsumerSalesCard />);
    await loadPreset(userEvent.setup(), en.sales.consumerSalesPreviousMonth);
    expect(await screen.findByRole('table', { name: en.sales.consumerSalesCrossBorderTitle })).toBeInTheDocument();
    expect(screen.queryByText(en.sales.consumerSalesEmpty)).not.toBeInTheDocument();
  });
});
