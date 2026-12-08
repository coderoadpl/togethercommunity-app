import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OrderListItem } from '#core/domain/index.js';

import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { sampleBundleOrder } from '../../../test/sales-link-fixtures.js';
import { server } from '../../../test/server.js';
import { PanelContextProvider } from '../panel-context.js';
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

const responseFor = (data: OrderListItem) => HttpResponse.json({ ok: true, data: { order: data, invoice: null } });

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

  it('does not present a correction to a viewer without invoice write access', async () => {
    server.use(http.get('/api/orders/o1', () => responseFor(order)));
    await renderOrder(null);
    expect(await screen.findByText(original.companyName)).toBeVisible();
    expect(screen.queryByRole('button', { name: copy.action })).not.toBeInTheDocument();
  });
});
