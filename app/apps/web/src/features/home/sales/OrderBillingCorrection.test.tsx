import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { INVOICE_BILLING_DETAILS_INCOMPLETE, type Invoice, type OrderListItem } from '#core/domain/index.js';

import { en } from '../../../i18n/en.js';
import { localizePanelError } from '../../../i18n/index.js';
import { renderWithProviders } from '../../../test/render.js';
import { sampleBundleOrder } from '../../../test/sales-link-fixtures.js';
import { server } from '../../../test/server.js';
import { PanelContextProvider } from '../panel-context.js';
import { OrderBillingCorrection } from './OrderBillingCorrection.js';
import { OrderDetailPage } from './OrderDetailPage.js';

const original = { nip: '5555555555', companyName: 'Example Company', address: '', postalCode: '', city: '', country: 'PL' };
const order: OrderListItem = { ...sampleBundleOrder, id: 'o1', status: 'paid', billing: original };
const copy = en.billingCorrection;

const renderOrder = async (staffRole: 'owner' | 'admin' | null = 'owner') => {
  const rootRoute = createRootRoute();
  const route = createRoute({ getParentRoute: () => rootRoute, path: '/panel/sales/$orderId', component: () => <OrderDetailPage orderId="o1" /> });
  const router = createRouter({ routeTree: rootRoute.addChildren([route]), history: createMemoryHistory({ initialEntries: ['/panel/sales/o1'] }) });
  await router.load();
  renderWithProviders(<PanelContextProvider value={{ tenant: { id: 'workspace', slug: 'workspace', name: 'Workspace', staffRole, memberId: 'member' }, email: 'person@example.test', emailVerified: true }}>
    <RouterProvider router={router} />
  </PanelContextProvider>);
};

const responseFor = (data: OrderListItem, invoice: Invoice | null = null) => HttpResponse.json({ ok: true, data: { order: data, invoice } });

const failed: Invoice = {
  id: 'invoice-1', tenantId: order.tenantId, orderId: order.id, provider: 'ifirma', status: 'failed',
  providerInvoiceId: null, invoiceNumber: null, pdfUrl: null, error: 'validation', issuedAt: null, createdAt: order.createdAt,
};
const billingFailure = { ...failed, error: INVOICE_BILLING_DETAILS_INCOMPLETE };

describe('invoice billing correction in order detail', () => {
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    server.use(http.get('/api/download-copies', () => HttpResponse.json({ ok: true, data: { copies: [] } })));
  });

  afterEach(() => { vi.restoreAllMocks(); });

  it('prefills the immutable NIP and known fields, validates each address field, and exposes issue after saving', async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    const corrected = { ...original, address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw' };
    let current = order;
    server.use(
      http.get('/api/orders/o1', () => responseFor(current)),
      http.post('/api/orders/o1/billing-details', async ({ request }) => {
        bodies.push(await request.json());
        current = { ...order, billingCorrection: corrected };
        return HttpResponse.json({ ok: true, data: null });
      }),
    );
    await renderOrder();
    await user.click(await screen.findByRole('button', { name: copy.action }));
    const dialog = within(screen.getByRole('dialog', { name: copy.action }));
    expect(dialog.getByLabelText(copy.nip)).toHaveValue(original.nip);
    expect(dialog.getByLabelText(copy.nip)).toHaveAttribute('readonly');
    expect(dialog.getByLabelText(/Company name/)).toHaveValue(original.companyName);
    expect(dialog.getByLabelText(/Billing address/)).toHaveAccessibleDescription(copy.invalid);
    expect(dialog.getByLabelText(/Postal code/)).toHaveAccessibleDescription(copy.polishPostalCode);
    expect(dialog.getByLabelText(/City/)).toHaveAccessibleDescription(copy.invalid);
    const save = dialog.getByRole('button', { name: copy.save });
    expect(save).toBeDisabled();
    expect(screen.queryByRole('button', { name: en.sales.issueInvoice })).not.toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText(/Billing address/), { target: { value: corrected.address } });
    fireEvent.change(dialog.getByLabelText(/City/), { target: { value: corrected.city } });
    const postalCode = dialog.getByLabelText(/Postal code/);
    fireEvent.change(postalCode, { target: { value: '00001' } });
    expect(postalCode).toHaveAccessibleDescription(copy.polishPostalCode);
    expect(save).toBeDisabled();
    fireEvent.change(postalCode, { target: { value: corrected.postalCode } });
    const country = dialog.getByLabelText(/Country code/);
    fireEvent.change(country, { target: { value: 'DE' } });
    expect(country).toHaveAccessibleDescription(copy.polishAddress);
    expect(save).toBeDisabled();
    fireEvent.change(country, { target: { value: 'pl' } });
    await user.click(save);
    expect(await screen.findByRole('button', { name: en.sales.issueInvoice })).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText(corrected.address)).toBeVisible();
    expect(bodies).toEqual([corrected]);
    await user.click(screen.getByRole('button', { name: copy.edit }));
    const edit = within(screen.getByRole('dialog', { name: copy.edit }));
    expect(edit.getByLabelText(/Billing address/)).toHaveValue(corrected.address);
    expect(edit.getByLabelText(/Postal code/)).toHaveValue(corrected.postalCode);
    expect(edit.getByLabelText(/City/)).toHaveValue(corrected.city);
  });

  it('offers the correction and explains the pre-provider billing failure', async () => {
    server.use(http.get('/api/orders/o1', () => responseFor(order, billingFailure)));
    await renderOrder();
    expect(await screen.findByRole('button', { name: copy.action })).toBeVisible();
    expect(screen.getByText(en.sales.invoiceBillingDetailsIncomplete)).toBeVisible();
    expect(screen.queryByRole('button', { name: en.sales.issueInvoice })).not.toBeInTheDocument();
  });

  it('offers issue again without the old error after correcting a legacy validation failure', async () => {
    const user = userEvent.setup();
    const corrected = { ...original, address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw' };
    let current = failed;
    let currentOrder = order;
    server.use(
      http.get('/api/orders/o1', () => responseFor(currentOrder, current)),
      http.post('/api/orders/o1/invoice', () => {
        current = billingFailure;
        return HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Invoicing requires complete billing details and a Polish billing address' } }, { status: 400 });
      }),
      http.post('/api/orders/o1/billing-details', () => {
        currentOrder = { ...order, billingCorrection: corrected };
        return HttpResponse.json({ ok: true, data: null });
      }),
    );
    await renderOrder();
    const issue = await screen.findByRole('button', { name: en.sales.issueInvoice });
    expect(issue).toBeVisible();
    expect(screen.queryByRole('button', { name: copy.action })).not.toBeInTheDocument();
    await user.click(issue);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.issueInvoice }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const complete = await screen.findByRole('button', { name: copy.action });
    expect(screen.getByText(en.sales.invoiceBillingDetailsIncomplete)).toBeVisible();
    expect(screen.queryByRole('button', { name: en.sales.issueInvoice })).not.toBeInTheDocument();

    await user.click(complete);
    const dialog = within(screen.getByRole('dialog', { name: copy.action }));
    fireEvent.change(dialog.getByLabelText(/Billing address/), { target: { value: corrected.address } });
    fireEvent.change(dialog.getByLabelText(/Postal code/), { target: { value: corrected.postalCode } });
    fireEvent.change(dialog.getByLabelText(/City/), { target: { value: corrected.city } });
    await user.click(dialog.getByRole('button', { name: copy.save }));

    expect(await screen.findByRole('button', { name: en.sales.issueInvoice })).toBeEnabled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByText(en.errors.messageValidation)).not.toBeInTheDocument();
  });

  it('keeps an issue error that the saved correction does not resolve', async () => {
    const user = userEvent.setup();
    const corrected = { ...original, address: 'Main Street 1', postalCode: '00-001', city: 'Warsaw' };
    const notConfigured = localizePanelError({ appError: { code: 'integration_not_configured' } }, en);
    server.use(
      http.get('/api/orders/o1', () => responseFor({ ...order, billingCorrection: corrected })),
      http.post('/api/orders/o1/invoice', () =>
        HttpResponse.json({ ok: false, error: { code: 'integration_not_configured', message: 'Invoicing is not configured' } }, { status: 412 })),
      http.post('/api/orders/o1/billing-details', () => HttpResponse.json({ ok: true, data: null })),
    );
    await renderOrder();
    await user.click(await screen.findByRole('button', { name: en.sales.issueInvoice }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.sales.issueInvoice }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText(notConfigured)).toBeVisible();

    await user.click(screen.getByRole('button', { name: copy.edit }));
    const dialog = within(screen.getByRole('dialog', { name: copy.edit }));
    fireEvent.change(dialog.getByLabelText(/Billing address/), { target: { value: 'Different Street 2' } });
    await user.click(dialog.getByRole('button', { name: copy.save }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText(notConfigured)).toBeVisible();
  });

  it('does not present a correction to a viewer without invoice write access', async () => {
    server.use(http.get('/api/orders/o1', () => responseFor(order)));
    await renderOrder(null);
    expect(await screen.findByText(original.companyName)).toBeVisible();
    expect(screen.queryByRole('button', { name: copy.action })).not.toBeInTheDocument();
  });
});

const sample = { companyName: 'Example Company', address: 'Example Street 12', postalCode: '00-916', city: 'Warsaw', country: 'PL' };
const lookupDraft = { nip: '0000000000', companyName: 'Draft Company', address: '', postalCode: '', city: '', country: 'PL' };
const button = () => screen.getByRole('button', { name: en.billingLookup.action });

const openCorrection = async (nip = lookupDraft.nip) => {
  const saved = vi.fn();
  renderWithProviders(<OrderBillingCorrection orderId="order-1" billing={{ ...lookupDraft, nip }} editing={false} onSaved={saved} />);
  await userEvent.click(screen.getByRole('button', { name: en.billingCorrection.action }));
  return saved;
};

describe('order billing correction NIP lookup', () => {
  it('fills only the draft and keeps the original NIP when saving edited details', async () => {
    const save = vi.fn();
    const lookup = vi.fn(() => HttpResponse.json({ ok: true, data: sample }));
    server.use(
      http.post('/api/orders/order-1/billing-details/lookup', lookup),
      http.post('/api/orders/order-1/billing-details', async ({ request }) => {
        save(await request.json());
        return HttpResponse.json({ ok: true, data: null });
      }),
    );
    const saved = await openCorrection();
    expect(screen.getByRole('textbox', { name: en.billingCorrection.nip })).toHaveAttribute('readonly');
    await userEvent.click(button());
    expect(await screen.findByDisplayValue(sample.companyName)).toBeInTheDocument();
    expect(lookup).toHaveBeenCalledOnce();
    for (const field of ['companyName', 'address', 'postalCode', 'city', 'country'] as const) {
      expect(screen.getByRole('textbox', { name: en.billingCorrection.fields[field] })).toHaveValue(sample[field]);
    }
    expect(save).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
    await userEvent.type(screen.getByRole('textbox', { name: en.billingCorrection.fields.address }), ' unit 2');
    await userEvent.click(screen.getByRole('button', { name: en.billingCorrection.save }));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(save).toHaveBeenCalledExactlyOnceWith({ ...sample, nip: lookupDraft.nip, address: `${sample.address} unit 2` });
  });

  it('keeps edits after clicking and leaves a populated field alone when the register returns it empty', async () => {
    let answer: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => { answer = resolve; });
    server.use(http.post('/api/orders/order-1/billing-details/lookup', () => pending));
    await openCorrection();
    const company = screen.getByRole('textbox', { name: en.billingCorrection.fields.companyName });
    const postalCode = screen.getByRole('textbox', { name: en.billingCorrection.fields.postalCode });
    await userEvent.type(postalCode, '00-001');
    await userEvent.click(button());
    await userEvent.clear(company);
    await userEvent.type(company, 'Typed Company');
    answer(HttpResponse.json({ ok: true, data: { ...sample, postalCode: '' } }));
    expect(await screen.findByDisplayValue(sample.address)).toBeInTheDocument();
    expect(company).toHaveValue('Typed Company');
    expect(postalCode).toHaveValue('00-001');
  });

  it('disables the lookup when the recorded NIP is invalid', async () => {
    await openCorrection('0000000001');
    expect(button()).toBeDisabled();
  });

  it('keeps the form editable when the register is unavailable', async () => {
    server.use(http.post('/api/orders/order-1/billing-details/lookup', () => HttpResponse.json({
      ok: false, error: { code: 'integration_unavailable', message: 'Lookup unavailable' },
    }, { status: 503 })));
    await openCorrection();
    await userEvent.click(button());
    expect(await screen.findByText(en.billingLookup.unavailable)).toHaveAttribute('role', 'status');
    const company = screen.getByRole('textbox', { name: en.billingCorrection.fields.companyName });
    expect(company).toHaveValue(lookupDraft.companyName);
    await userEvent.type(company, ' Ltd');
    expect(company).toHaveValue('Draft Company Ltd');
  });
});
