import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { actions } from '../../../api.js';
import { en } from '../../../i18n/en.js';
import { localizeInvoiceError } from '../../../i18n/index.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { OrderKsefInvoicePreview } from './OrderKsefInvoicePreview.js';

const copy = en.sales.invoicePreview;
const xml = '<Faktura><Fa><P_2>PREVIEW/2027/000000</P_2></Fa></Faktura>';
const price = { netCents: 10000, vatCents: 2300, grossCents: 12300 };
const summary = {
  invoiceNumber: 'PREVIEW/2027/000000', issueDate: '2027-01-01', saleDate: '2026-12-30',
  seller: { name: 'Example Seller', nip: '5555555555', addressLine: '1 Example Street' },
  buyer: { name: 'Example Buyer', nip: null, addressLine: null, country: null },
  positions: [{ ...price, name: 'Printed material', quantity: 2, unitNet: '50.00', vatRate: 23 }],
  vatTotals: [{ ...price, vatRate: 23 }], totals: price, exemption: null, currency: 'PLN',
};
const read = '/api/orders/order-1/invoice/preview';
const success = { summary, xml, structural: { ok: true, errors: [] }, xsdValid: true, xsdErrors: [] };

const openPreview = async () => {
  const user = userEvent.setup();
  const { queryClient } = renderWithProviders(<OrderKsefInvoicePreview orderId="order-1" />);
  await user.click(screen.getByRole('button', { name: copy.action }));
  return { user, queryClient, dialog: within(screen.getByRole('dialog', { name: copy.action })) };
};

describe('staff KSeF invoice preview dialog', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows a local warning, the fiscal summary, and on-demand XML and PDF downloads', async () => {
    const downloads: string[] = [];
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:invoice-preview');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download); });
    const fetchPreview = vi.fn(() => HttpResponse.json({ ok: true, data: success }));
    const fetchPdf = vi.fn(() => new HttpResponse('%PDF-1.4', {
      headers: { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="preview-2027-000000.pdf"' },
    }));
    server.use(http.get(read, fetchPreview), http.get(`${read}/pdf`, fetchPdf));
    expect(fetchPreview).not.toHaveBeenCalled();
    const { user, dialog } = await openPreview();
    expect(await dialog.findByText(copy.pass)).toBeVisible();
    expect(dialog.getByText(copy.notice)).toBeVisible();
    expect(dialog.getByText(summary.seller.name)).toBeVisible();
    expect(dialog.getByText(summary.buyer.name)).toBeVisible();
    expect(dialog.getByText('23%')).toBeVisible();
    expect(dialog.queryByText(xml)).not.toBeInTheDocument();
    expect(fetchPdf).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: copy.showXml }));
    expect(dialog.getByText(xml)).toBeVisible();
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await user.click(dialog.getByRole('button', { name: copy.copy }));
    expect(write).toHaveBeenCalledWith(xml);
    expect(await dialog.findByText(copy.copied)).toBeVisible();
    await user.click(dialog.getByRole('button', { name: copy.downloadXml }));
    await user.click(dialog.getByRole('button', { name: copy.pdf }));
    await waitFor(() => expect(downloads).toEqual(['preview-2027-000000.xml', 'preview-2027-000000.pdf']));
    expect(createUrl.mock.calls.map(([file]) => file instanceof Blob ? file.type : null)).toEqual(['application/xml', 'application/pdf']);
    expect(revokeUrl.mock.calls).toEqual([['blob:invoice-preview'], ['blob:invoice-preview']]);
    expect(fetchPreview).toHaveBeenCalledOnce();
    expect(fetchPdf).toHaveBeenCalledOnce();
    await user.click(dialog.getByRole('button', { name: copy.close }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it.each([[false, copy.fail, ['Unexpected FA(3) element']], [null, copy.unavailable, []]] as const)(
    'shows the result and diagnostics when XSD validity is %s', async (xsdValid, label, xsdErrors) => {
      server.use(http.get(read, () => HttpResponse.json({ ok: true, data: { ...success, xsdValid, xsdErrors } })));
      const { dialog } = await openPreview();
      expect(await dialog.findByText(label)).toBeVisible();
      for (const diagnostic of xsdErrors) expect(dialog.getByText(diagnostic)).toBeVisible();
      expect(dialog.queryByText(copy.pass)).not.toBeInTheDocument();
    },
  );

  it('removes previously loaded preview content and actions when a refetch is refused', async () => {
    server.use(http.get(read, () => HttpResponse.json({ ok: true, data: success })));
    const { user, dialog, queryClient } = await openPreview();
    expect(await dialog.findByText(summary.seller.name)).toBeVisible();
    await user.click(dialog.getByRole('button', { name: copy.showXml }));
    expect(dialog.getByText(xml)).toBeVisible();
    const previewActions = [copy.pdf, copy.hideXml, copy.copy, copy.downloadXml];
    for (const name of previewActions) expect(dialog.getByRole('button', { name })).toBeVisible();

    const error = { code: 'forbidden', message: 'Invoice preview access denied' };
    server.use(http.get(read, () => HttpResponse.json({ ok: false, error }, { status: 403 })));
    const { queryKey } = actions.previewKsefInvoice('order-1');
    await act(() => queryClient.refetchQueries({ queryKey, exact: true }));

    expect(await dialog.findByText(localizeInvoiceError({ appError: error }, en))).toBeVisible();
    expect(dialog.queryByText(summary.seller.name)).not.toBeInTheDocument();
    expect(dialog.queryByRole('table', { name: copy.vatRate })).not.toBeInTheDocument();
    expect(dialog.queryByText(xml)).not.toBeInTheDocument();
    for (const name of [...previewActions, copy.showXml]) {
      expect(dialog.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('shows a pending state followed by the same localized refusal as issuing', async () => {
    const error = { code: 'integration_not_configured', message: 'Direct KSeF is not configured' };
    server.use(http.get(read, async () => {
      await delay(100);
      return HttpResponse.json({ ok: false, error }, { status: 412 });
    }));
    const { dialog } = await openPreview();
    expect(dialog.getByRole('status')).toHaveTextContent(copy.loading);
    expect(await dialog.findByText(localizeInvoiceError({ appError: error }, en))).toBeVisible();
    expect(dialog.queryByRole('button', { name: copy.pdf })).not.toBeInTheDocument();
  });
});
