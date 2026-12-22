import { act, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { actions } from '../../api.js';
import { en } from '../../i18n/en.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { InvoiceFields, InvoiceInputs, useInvoiceFields } from './CheckoutFormParts.js';

const sample = { companyName: 'Example Company', address: 'Example Street 12', postalCode: '00-916', city: 'Warsaw', country: 'PL' };
const nip = '0000000000';
const button = () => screen.getByRole('button', { name: en.billingLookup.action });
const taxId = () => screen.getByLabelText(en.checkout.nipLabel);

const deferred = <T,>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
};

const CheckoutBillingHarness = ({ cart, submit }: { cart: boolean; submit: (value: unknown) => void }) => {
  const invoice = useInvoiceFields();
  return (
    <form onSubmit={(event) => { event.preventDefault(); submit(invoice.request); }}>
      {cart ? <InvoiceFields invoice={invoice} /> : <>
        <button type="button" onClick={invoice.toggle}>{en.checkout.invoiceReveal}</button>
        {invoice.visible ? <InvoiceInputs invoice={invoice} /> : null}
      </>}
      <button type="submit">Continue</button>
    </form>
  );
};

const openBilling = async (cart = false) => {
  const submit = vi.fn();
  renderWithProviders(<CheckoutBillingHarness cart={cart} submit={submit} />);
  await userEvent.click(screen.getByRole('button', { name: en.checkout.invoiceReveal }));
  return submit;
};

describe('checkout NIP lookup', () => {
  it.each([false, true])('fills editable billing data without submitting (cart: %s)', async (cart) => {
    const lookedUp = vi.fn();
    const answer = deferred<Response>();
    server.use(http.post('/api/public/checkout/billing-lookup', async ({ request }) => {
      lookedUp(await request.json());
      return answer.promise;
    }));
    const submit = await openBilling(cart);
    expect(button()).toBeDisabled();
    await userEvent.type(taxId(), '0000000001');
    expect(button()).toBeDisabled();
    await userEvent.clear(taxId());
    await userEvent.type(taxId(), '000-000 00-00');
    await userEvent.type(screen.getByLabelText(en.checkout.companyNameLabel), 'Draft Company');
    await userEvent.clear(screen.getByLabelText(en.checkout.countryLabel));
    await userEvent.type(screen.getByLabelText(en.checkout.countryLabel), 'DE');
    await userEvent.click(button());
    expect(button()).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(en.billingLookup.loading);
    answer.resolve(HttpResponse.json({ ok: true, data: sample }));
    expect(await screen.findByDisplayValue(sample.companyName)).toBeInTheDocument();
    expect(lookedUp).toHaveBeenCalledExactlyOnceWith({ nip });
    expect(screen.getByLabelText(en.checkout.addressLabel)).toHaveValue(sample.address);
    expect(screen.getByLabelText(en.checkout.postalCodeLabel)).toHaveValue(sample.postalCode);
    expect(screen.getByLabelText(en.checkout.cityLabel)).toHaveValue(sample.city);
    expect(screen.getByLabelText(en.checkout.countryLabel)).toHaveValue('PL');
    expect(submit).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText(en.checkout.addressLabel), ' unit 2');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(submit).toHaveBeenCalledExactlyOnceWith({ invoiceRequested: true, billing: { ...sample, nip, address: `${sample.address} unit 2` } });
  });

  it.each([
    [404, 'not_found', en.billingLookup.notFound],
    [429, 'rate_limited', en.billingLookup.rateLimited],
    [503, 'integration_unavailable', en.billingLookup.unavailable],
  ])('shows a manual-entry message on HTTP %i and leaves the fields alone', async (status, code, message) => {
    server.use(http.post('/api/public/checkout/billing-lookup', () => HttpResponse.json({ ok: false, error: { code, message: 'Lookup refused' } }, { status })));
    await openBilling();
    await userEvent.type(taxId(), nip);
    const company = screen.getByLabelText(en.checkout.companyNameLabel);
    await userEvent.type(company, 'Draft Company');
    await userEvent.click(button());
    expect(await screen.findByText(message)).toHaveAttribute('role', 'status');
    expect(company).toHaveValue('Draft Company');
    await userEvent.type(company, ' Ltd');
    expect(company).toHaveValue('Draft Company Ltd');
  });

  it('keeps edits after clicking and leaves a populated field alone when the register returns it empty', async () => {
    const answer = deferred<Response>();
    server.use(http.post('/api/public/checkout/billing-lookup', () => answer.promise));
    await openBilling();
    await userEvent.type(taxId(), nip);
    const company = screen.getByLabelText(en.checkout.companyNameLabel);
    const city = screen.getByLabelText(en.checkout.cityLabel);
    await userEvent.type(city, 'Draft City');
    await userEvent.click(button());
    await userEvent.type(company, 'Typed Company');
    answer.resolve(HttpResponse.json({ ok: true, data: { ...sample, city: '' } }));
    expect(await screen.findByDisplayValue(sample.address)).toBeInTheDocument();
    expect(company).toHaveValue('Typed Company');
    expect(city).toHaveValue('Draft City');
  });

  it('keeps a field that was edited and restored while the lookup was pending', async () => {
    const answer = deferred<Response>();
    server.use(http.post('/api/public/checkout/billing-lookup', () => answer.promise));
    await openBilling();
    await userEvent.type(taxId(), nip);
    const company = screen.getByLabelText(en.checkout.companyNameLabel);
    await userEvent.type(company, 'Draft Company');
    await userEvent.click(button());
    fireEvent.change(company, { target: { value: 'Other Company' } });
    fireEvent.change(company, { target: { value: 'Draft Company' } });
    answer.resolve(HttpResponse.json({ ok: true, data: sample }));
    expect(await screen.findByDisplayValue(sample.address)).toBeInTheDocument();
    expect(company).toHaveValue('Draft Company');
    expect(screen.getByLabelText(en.checkout.cityLabel)).toHaveValue(sample.city);
  });

  it('clears the looked-up company details when the NIP is replaced after the lookup, keeping edited ones', async () => {
    server.use(http.post('/api/public/checkout/billing-lookup', () => HttpResponse.json({ ok: true, data: sample })));
    await openBilling();
    await userEvent.type(taxId(), nip);
    await userEvent.click(button());
    expect(await screen.findByDisplayValue(sample.companyName)).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText(en.checkout.cityLabel));
    await userEvent.type(screen.getByLabelText(en.checkout.cityLabel), 'Typed City');
    fireEvent.change(taxId(), { target: { value: '000-000-00-00' } });
    expect(screen.getByLabelText(en.checkout.companyNameLabel)).toHaveValue(sample.companyName);
    fireEvent.change(taxId(), { target: { value: '5260250274' } });
    expect(screen.getByLabelText(en.checkout.companyNameLabel)).toHaveValue('');
    expect(screen.getByLabelText(en.checkout.addressLabel)).toHaveValue('');
    expect(screen.getByLabelText(en.checkout.postalCodeLabel)).toHaveValue('');
    expect(screen.getByLabelText(en.checkout.cityLabel)).toHaveValue('Typed City');
    expect(screen.getByLabelText(en.checkout.countryLabel)).toHaveValue('PL');
  });

  it.each(['5260250274', '000-000-00-00'])('discards the pending response when the NIP field changes to %s', async (replacement) => {
    const answer = deferred<Awaited<ReturnType<typeof actions.lookupCheckoutBilling.mutationFn>>>();
    const request = vi.spyOn(actions.lookupCheckoutBilling, 'mutationFn').mockReturnValue(answer.promise);
    try {
      await openBilling();
      await userEvent.type(taxId(), nip);
      await userEvent.click(button());
      fireEvent.change(taxId(), { target: { value: replacement } });
      expect(request.mock.calls[0]?.[0].signal.aborted).toBe(true);
      await act(async () => { answer.resolve({ ...sample, country: 'PL' }); });
    } finally {
      request.mockRestore();
    }
    expect(screen.getByLabelText(en.checkout.companyNameLabel)).toHaveValue('');
    expect(button()).toBeEnabled();
  });
});
