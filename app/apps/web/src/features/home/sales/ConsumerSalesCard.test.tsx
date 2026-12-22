import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { ConsumerSalesCard } from './ConsumerSalesCard.js';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('ConsumerSalesCard', () => {
  it('reloads the same month and blocks download until the preview refreshes', async () => {
    let requests = 0;
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.get('/api/orders/consumer-sales-summary', async () => {
      requests += 1;
      if (requests === 2) await pending;
      const value = { orderCount: requests, lineCount: requests, netCents: requests * 100, vatCents: 0, grossCents: requests * 100 };
      return HttpResponse.json({ ok: true, data: { from: '2026-09-01', to: '2026-09-30', timezone: 'Europe/Warsaw', currency: 'PLN', rates: [], totals: value, orderIds: [], crossBorderOrderIds: [], orders: [] } });
    }));
    renderWithProviders(<ConsumerSalesCard />);
    fireEvent.change(screen.getByLabelText(en.sales.consumerSalesMonth), { target: { value: '2026-09' } });
    const load = screen.getByRole('button', { name: en.sales.consumerSalesLoad });
    const download = screen.getByRole('button', { name: en.sales.consumerSalesDownload });
    await userEvent.click(load);
    const table = await screen.findByRole('table');
    expect(within(table).getByText(en.sales.consumerSalesTotal).closest('tr')).toHaveTextContent('PLN 1.00');
    await userEvent.click(load);
    await waitFor(() => expect(requests).toBe(2));
    expect(download).toBeDisabled();
    release();
    await waitFor(() => expect(within(table).getByText(en.sales.consumerSalesTotal).closest('tr')).toHaveTextContent('PLN 2.00'));
    await waitFor(() => expect(download).toBeEnabled());
  });

  it('makes no request before month submission, shows the range and downloads that month', async () => {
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
      if (params.get('format') === 'csv') return new HttpResponse('rate,net_cents\n5,100', { headers: { 'content-type': 'text/csv' } });
      const value = { orderCount: 1, lineCount: 2, netCents: 100, vatCents: 5, grossCents: 105 };
      return HttpResponse.json({ ok: true, data: { from: params.get('from'), to: params.get('to'), timezone: 'Europe/Warsaw', currency: 'PLN', rates: [{ rate: 5, ...value }], totals: value, orderIds: ['order'], crossBorderOrderIds: ['abroad'], orders: [] } });
    }));
    renderWithProviders(<ConsumerSalesCard />);
    expect(queries).toEqual([]);
    fireEvent.change(screen.getByLabelText(en.sales.consumerSalesMonth), { target: { value: '2026-09' } });
    expect(queries).toEqual([]);
    await user.click(screen.getByRole('button', { name: en.sales.consumerSalesLoad }));
    const table = await screen.findByRole('table', { name: en.sales.consumerSalesTitle });
    expect(within(table).getByText('5%')).toBeInTheDocument();
    expect(within(table).getByText(en.sales.consumerSalesTotal).closest('tr')).toHaveTextContent('PLN 1.05');
    expect(screen.getByTestId('consumer-sales-range')).toHaveTextContent('2026-09-01 – 2026-09-30');
    expect(screen.getByTestId('consumer-sales-cross-border')).toHaveTextContent(en.sales.consumerSalesCrossBorderExcluded({ orderIds: 'abroad' }));
    await user.click(screen.getByRole('button', { name: en.sales.consumerSalesDownload }));
    await waitFor(() => expect(clicked).toHaveBeenCalledOnce());
    expect(queries).toContain('from=2026-09-01&to=2026-09-30&format=csv');
    expect(createUrl).toHaveBeenCalledWith(expect.any(Blob));
    expect(revokeUrl).toHaveBeenCalledWith('blob:consumer-sales');
  });
  it('disables the export on error and retries the submitted leap-year month', async () => {
    let fail = true;
    const queries: string[] = [];
    server.use(http.get('/api/orders/consumer-sales-summary', ({ request }) => {
      queries.push(new URL(request.url).search);
      return fail ? HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Orders have missing stored VAT rates or lines' } }, { status: 400 })
        : HttpResponse.json({ ok: true, data: { from: '2024-02-01', to: '2024-02-29', timezone: 'Europe/Warsaw', currency: 'PLN', rates: [], totals: { orderCount: 0, lineCount: 0, netCents: 0, vatCents: 0, grossCents: 0 }, orderIds: [], crossBorderOrderIds: [], orders: [] } });
    }));
    renderWithProviders(<ConsumerSalesCard />);
    fireEvent.change(screen.getByLabelText(en.sales.consumerSalesMonth), { target: { value: '2024-02' } });
    await userEvent.click(screen.getByRole('button', { name: en.sales.consumerSalesLoad }));
    await waitFor(() => expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeDisabled());
    const retry = await screen.findByRole('button', { name: en.common.retry });
    expect(queries).toEqual(['?from=2024-02-01&to=2024-02-29']);
    fail = false;
    await userEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('button', { name: en.sales.consumerSalesDownload })).toBeEnabled());
    expect(queries).toEqual(['?from=2024-02-01&to=2024-02-29', '?from=2024-02-01&to=2024-02-29']);
  });
});
