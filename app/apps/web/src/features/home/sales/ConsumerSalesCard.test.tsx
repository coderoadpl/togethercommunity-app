import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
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
  ...overrides,
});

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('ConsumerSalesCard', () => {
  it('defaults to the previous calendar month and blocks download while the preview refreshes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-30T22:00:00Z'));
    let requests = 0;
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.get('/api/orders/consumer-sales-summary', async () => {
      requests += 1;
      if (requests === 2) await pending;
      return HttpResponse.json({ ok: true, data: summary('2026-09-01', '2026-09-30', { totals: { ...amounts, orderCount: requests, grossCents: requests * 100 } }) });
    }));
    renderWithProviders(<ConsumerSalesCard />);
    const table = await screen.findByRole('table', { name: en.sales.consumerSalesTotal });
    expect(screen.getByText(`${en.sales.consumerSalesTimezone}: Europe/Warsaw`)).toBeInTheDocument();
    expect(screen.getByTestId('consumer-sales-range')).toHaveTextContent('2026-09-01 – 2026-09-30');
    expect(within(table).getByText(en.sales.consumerSalesTotal).closest('tr')).toHaveTextContent('PLN 1.00');
    expect(screen.getByRole('link', { name: 'order-1' })).toHaveAttribute('href', '/panel/sales/order-1');
    expect(screen.getByRole('heading', { name: en.sales.consumerSalesForeignTitle })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.sales.consumerSalesLoad }));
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
      if (params.get('format') === 'csv') return new HttpResponse('summary,rate\nsummary,5', { headers: { 'content-type': 'text/csv' } });
      return HttpResponse.json({ ok: true, data: summary(params.get('from') ?? '', params.get('to') ?? '') });
    }));
    renderWithProviders(<ConsumerSalesCard />);
    await screen.findByRole('table', { name: en.sales.consumerSalesTotal });
    await user.click(screen.getByRole('combobox', { name: en.sales.consumerSalesPreset }));
    await user.click(screen.getByRole('option', { name: en.sales.consumerSalesCustomRange }));
    fireEvent.change(screen.getByLabelText(en.sales.consumerSalesFrom), { target: { value: '2026-08-10' } });
    fireEvent.change(screen.getByLabelText(en.sales.consumerSalesTo), { target: { value: '2026-08-12' } });
    await user.click(screen.getByRole('button', { name: en.sales.consumerSalesLoad }));
    await waitFor(() => expect(screen.getByTestId('consumer-sales-range')).toHaveTextContent('2026-08-10 – 2026-08-12'));
    await user.click(screen.getByRole('button', { name: en.sales.consumerSalesDownload }));
    await waitFor(() => expect(clicked).toHaveBeenCalledOnce());
    expect(queries).toContain('from=2026-08-10&to=2026-08-12&format=csv');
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
      return HttpResponse.json({ ok: true, data: summary(params.get('from') ?? '', params.get('to') ?? '') });
    }));
    renderWithProviders(<ConsumerSalesCard />);
    await screen.findByRole('table', { name: en.sales.consumerSalesTotal });
    expect(queries).toEqual(['from=2025-12-01&to=2025-12-31']);
    await user.click(screen.getByRole('combobox', { name: en.sales.consumerSalesPreset }));
    await user.click(screen.getByRole('option', { name: en.sales.consumerSalesCurrentMonth }));
    expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: en.sales.consumerSalesLoad }));
    await waitFor(() => expect(queries).toContain('from=2026-01-01&to=2026-01-31'));
    await waitFor(() => expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeEnabled());
    await user.click(screen.getByRole('combobox', { name: en.sales.consumerSalesPreset }));
    await user.click(screen.getByRole('option', { name: en.sales.consumerSalesCustomRange }));
    fireEvent.change(screen.getByLabelText(en.sales.consumerSalesFrom), { target: { value: '2026-02-01' } });
    expect(screen.getByRole('button', { name: en.sales.consumerSalesLoad })).toBeDisabled();
    expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeDisabled();
  });

  it('disables export on error and retries the default period', async () => {
    let fail = true;
    const queries: string[] = [];
    server.use(http.get('/api/orders/consumer-sales-summary', ({ request }) => {
      queries.push(new URL(request.url).search);
      return fail ? HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Orders have missing stored VAT rates or lines' } }, { status: 400 })
        : HttpResponse.json({ ok: true, data: summary('2026-11-01', '2026-11-30', { rates: [], totals: { orderCount: 0, lineCount: 0, netCents: 0, vatCents: 0, grossCents: 0 }, orderIds: [], refundsNeedingManualAllocation: { count: 0, grossCents: 0, rows: [] }, foreignOrders: [] }) });
    }));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T12:00:00Z'));
    renderWithProviders(<ConsumerSalesCard />);
    await waitFor(() => expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeDisabled());
    const retry = await screen.findByRole('button', { name: en.common.retry });
    expect(queries).toEqual(['?from=2026-11-01&to=2026-11-30']);
    fail = false;
    await userEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeEnabled());
    expect(queries).toEqual(['?from=2026-11-01&to=2026-11-30', '?from=2026-11-01&to=2026-11-30']);
  });
});
