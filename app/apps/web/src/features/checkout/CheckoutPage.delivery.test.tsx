import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createBrowserHistory, createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FREE_ORDER_DELIVERY_UNAVAILABLE } from '#core/domain/index.js';

import { en } from '../../i18n/en.js';
import { formatPrice } from '../../lib/format.js';
import { renderWithProviders } from '../../test/render.js';
import { anonymousMe, server } from '../../test/server.js';
import { CheckoutPage } from './CheckoutPage.js';

const pln = (cents: number) => formatPrice(cents, 'PLN', 'en');
const lockerOption = new RegExp(`^Parcel locker — ${pln(1499).replace('.', '\\.')}`, 'u');
const exact = (value: string) => new RegExp(`^${value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/\s+/gu, '\\s+')}$`, 'u');
const following = (first: Element, second: Element) => (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

const offer = (deliveryMethod: 'pickup' | 'shipping') => ({
  tenant: { slug: 'acme', name: 'Acme School' },
  contentVersion: 1,
  products: [{
    id: 'accessory', type: 'physical', deliveryMethod, slug: 'accessory', title: 'Printed accessory', description: 'A small part.',
    coverUrl: null, priceCents: 4900, currency: 'PLN', prices: [{ id: 'price-configured', kind: 'one_time', interval: null, amountCents: 4900, currency: 'PLN' }],
  }],
});

const shippingRates = [
  { id: 'locker', label: 'Parcel locker', amountCents: 1499, carrier: 'inpost', pickupPoint: 'inpost_locker', deliveryEstimateDays: { min: 1, max: 2 } },
  { id: 'courier', label: 'Courier', amountCents: 1999, carrier: 'other', pickupPoint: 'none' },
  { id: 'inpost-courier', label: 'InPost courier', amountCents: 1999, carrier: 'inpost', pickupPoint: 'none' },
];

const serve = (input: {
  deliveryMethod?: 'pickup' | 'shipping';
  freeFromCents?: number;
  inpostOnly?: boolean;
  onlyRate?: string;
  token?: string | null;
  withheld?: boolean;
  canTest?: boolean;
  testEnabled?: boolean;
  onSession?: (body: unknown) => void;
  sessionError?: string;
  sessionErrorCode?: 'validation' | 'locker_phone_invalid';
}) => {
  server.use(
    anonymousMe(),
    http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offer(input.deliveryMethod ?? 'shipping') })),
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      stripeConfigured: true, simulatedPaymentsEnabled: false, inpostGeowidgetToken: input.token ?? null, inpostGeowidgetWithheld: input.withheld ?? false,
      shippingRates: shippingRates.filter((rate) => (!input.inpostOnly || rate.carrier === 'inpost') && (input.onlyRate === undefined || rate.id === input.onlyRate))
        .map((rate) => rate.id === 'courier' ? { ...rate, freeFromCents: input.freeFromCents } : rate),
      canTest: input.canTest ?? false, testConfigured: input.canTest === true || input.testEnabled === true, testEnabled: input.testEnabled ?? false,
    } })),
    http.post('/api/public/checkout/session', async ({ request }) => {
      input.onSession?.(await request.json());
      return HttpResponse.json({ ok: false, error: { code: input.sessionErrorCode ?? 'validation', message: input.sessionError ?? 'Stop before redirect' } }, { status: 400 });
    }),
  );
};

const renderCheckout = () => {
  const root = createRootRoute({ component: () => <CheckoutPage productRef="accessory" /> });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ['/checkout/accessory'] }) });
  return renderWithProviders(<RouterProvider router={router} />);
};

describe('checkout delivery step', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/checkout/accessory');
  });
  afterEach(() => {
    document.getElementById('inpost-geowidget-script')?.remove();
    document.getElementById('inpost-geowidget-style')?.remove();
  });

  it('does not validate the first typed digit before blur', async () => {
    serve({}); renderCheckout();
    await userEvent.click(await screen.findByRole('radio', { name: lockerOption }));
    const phone = screen.getByLabelText(en.shipping.lockerPhoneLabel);
    await userEvent.type(phone, '5');
    expect(phone).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(phone);
    expect(phone).toHaveAttribute('aria-invalid', 'true');
  });
  it.each(['insertFromPaste', 'insertReplacementText', 'insertText'])('validates a multi-character %s immediately without unavailable courier advice', async (inputType) => {
    serve({ inpostOnly: true }); renderCheckout();
    await userEvent.click(await screen.findByRole('radio', { name: lockerOption }));
    const phone = screen.getByLabelText(en.shipping.lockerPhoneLabel);
    fireEvent.input(phone, { inputType, target: { value: '+44 7700 900000' } });
    expect(phone).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(en.shipping.inpostPhoneInvalid);
    expect(screen.getByRole('alert')).not.toHaveTextContent('courier');
  });
  it('validates the phone on its first blur and every subsequent change', async () => {
    serve({});
    renderCheckout();
    await userEvent.click(await screen.findByRole('radio', { name: lockerOption }));
    const phone = screen.getByLabelText(en.shipping.lockerPhoneLabel);
    fireEvent.change(phone, { target: { value: '50000000' } });
    expect(phone).toHaveAttribute('aria-invalid', 'false');
    fireEvent.blur(phone);
    expect(phone).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(phone, { target: { value: '500000000' } });
    expect(phone).toHaveAttribute('aria-invalid', 'false');
    fireEvent.change(phone, { target: { value: '+44 7700 900000' } });
    expect(phone).toHaveAttribute('aria-invalid', 'true');
  });

  it('rejects foreign autofill immediately, validates on blur and change, and preserves the typed phone across rates', async () => {
    const bodies: unknown[] = [];
    serve({ onSession: (body) => bodies.push(body) });
    renderCheckout();
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
    fireEvent.change(screen.getByLabelText(en.shipping.lockerCodeLabel), { target: { value: 'ABC01M' } });
    const phone = screen.getByLabelText(en.shipping.lockerPhoneLabel);
    expect(phone).toHaveAttribute('type', 'tel');
    expect(phone).toHaveAttribute('inputmode', 'tel');
    expect(phone).toHaveAttribute('autocomplete', 'tel-national');
    expect(phone).toBeRequired();
    expect(screen.getByText('+48')).toBeVisible();
    expect(phone).toHaveAccessibleDescription(en.shipping.lockerPhoneHint);
    expect(screen.queryByText(en.shipping.lockerPhoneInvalid)).not.toBeInTheDocument();
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    expect(screen.getByTestId('checkout-pay-reason')).toHaveTextContent(en.checkout.payBlockedLockerPhone);
    fireEvent.input(phone, { target: { value: '+44 7700 900000' } });
    expect(phone).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(en.shipping.lockerPhoneInvalid);
    expect(screen.getByText(en.shipping.lockerPhoneHint)).toBeVisible();
    fireEvent.change(phone, { target: { value: '500000000' } });
    expect(phone).toHaveAttribute('aria-invalid', 'false');
    expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled();
    fireEvent.change(phone, { target: { value: '' } });
    fireEvent.blur(phone);
    expect(phone).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(phone, { target: { value: '500 000 000' } });
    expect(phone).toHaveAttribute('aria-invalid', 'false');
    await userEvent.click(screen.getByRole('radio', { name: /^Courier/u }));
    expect(screen.queryByLabelText(en.shipping.lockerPhoneLabel)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
    expect(screen.getByLabelText(en.shipping.lockerPhoneLabel)).toHaveValue('500 000 000');
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ shipping: { phone: '+48500000000' } });
  });

  it('shows the server phone refusal inline and allows a corrected phone', async () => {
    const bodies: unknown[] = [];
    serve({ onSession: (body) => bodies.push(body), sessionErrorCode: 'locker_phone_invalid' });
    renderCheckout();
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
    fireEvent.change(screen.getByLabelText(en.shipping.lockerCodeLabel), { target: { value: 'ABC01M' } });
    const phone = screen.getByLabelText(en.shipping.lockerPhoneLabel);
    fireEvent.change(phone, { target: { value: '500000000' } });
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    expect(await screen.findByRole('alert')).toHaveTextContent(en.shipping.lockerPhoneInvalid);
    expect(phone).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('checkout-pay-cta')).toBeDisabled();
    expect(bodies).toHaveLength(1);
    fireEvent.change(phone, { target: { value: '+48 500 000 000' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('checkout-pay-cta')).toBeEnabled();
  });

  it('keeps the pay button disabled until a rate and a valid locker code are chosen, then sends the delivery selection', async () => {
    const bodies: unknown[] = [];
    serve({ onSession: (body) => bodies.push(body) });
    renderCheckout();

    expect(within(await screen.findByTestId('checkout-delivery')).getByText(en.shipping.deliveryHeading)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    const payButton = () => screen.getByTestId('checkout-pay-cta');
    expect(payButton()).toBeDisabled();
    expect(screen.getByText(en.shipping.deliveryEstimate({ min: 1, max: 2 }))).toBeInTheDocument();

    await userEvent.click(screen.getByRole('radio', { name: new RegExp(`^Parcel locker — ${pln(1499).replace('.', '\\.')}`, 'u') }));
    await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
    expect(payButton()).toBeDisabled();
    const code = screen.getByLabelText(en.shipping.lockerCodeLabel);
    await userEvent.type(code, 'waw-1');
    expect(code).toHaveValue('WAW-1');
    await userEvent.tab();
    expect(screen.getByText(en.shipping.lockerCodeInvalid)).toBeInTheDocument();
    expect(payButton()).toBeDisabled();
    await userEvent.clear(code);
    await userEvent.type(code, 'waw01m');
    expect(payButton()).toBeEnabled();
    expect(payButton()).toHaveTextContent(exact(en.checkout.goToPayment({ price: pln(6399) })));
    expect(screen.queryByTestId('checkout-inpost-geowidget')).not.toBeInTheDocument();

    await userEvent.click(payButton());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ productId: 'accessory', shipping: { rateId: 'locker', pickupPoint: { provider: 'inpost', code: 'WAW01M' } } });
  });

  it('requires a Polish phone for an InPost courier without suggesting another courier', async () => {
    const bodies: unknown[] = [];
    serve({ onSession: (body) => bodies.push(body), sessionErrorCode: 'locker_phone_invalid' });
    renderCheckout();
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByRole('radio', { name: /^InPost courier/u }));
    expect(screen.queryByLabelText(en.shipping.lockerCodeLabel)).not.toBeInTheDocument();
    const phone = screen.getByLabelText(en.shipping.courierPhoneLabel);
    const pay = screen.getByTestId('checkout-pay-cta');
    expect(phone).toHaveAttribute('autocomplete', 'tel-national');
    expect(phone).toBeRequired();
    expect(screen.getByText('+48')).toBeVisible();
    expect(phone).toHaveAccessibleDescription(en.shipping.courierPhoneHint);
    expect(pay).toBeDisabled();
    fireEvent.input(phone, { target: { value: '+44 7700 900000' } });
    expect(phone).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(en.shipping.inpostPhoneInvalid);
    expect(pay).toBeDisabled();
    expect(bodies).toEqual([]);
    fireEvent.change(phone, { target: { value: '+48 500 000 000' } });
    expect(pay).toBeEnabled();
    await userEvent.click(pay);
    expect(await screen.findByRole('alert')).toHaveTextContent(en.shipping.inpostPhoneInvalid);
    expect(pay).toBeDisabled();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toHaveProperty('shipping', { rateId: 'inpost-courier', phone: '+48500000000' });
  });

  it('hides the Together phone and locker inputs for another carrier and sends only the rate', async () => {
    const bodies: unknown[] = [];
    serve({ onSession: (body) => bodies.push(body) });
    renderCheckout();
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByLabelText(exact(`Courier — ${pln(1999)}`)));
    expect(screen.queryByLabelText(en.shipping.lockerCodeLabel)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(en.shipping.lockerPhoneLabel)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(en.shipping.courierPhoneLabel)).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toHaveProperty('shipping', { rateId: 'courier' });
  });

  it('loads the parcel locker map in the picker on demand and fills the code from the point chosen on the map', async () => {
    serve({ token: 'public-map-token' });
    renderCheckout();
    await userEvent.click(await screen.findByRole('radio', { name: lockerOption }));
    await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
    expect(screen.queryByTestId('checkout-inpost-geowidget')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerChoose }));
    const host = await screen.findByTestId('checkout-inpost-geowidget');
    const widget = host.querySelector('inpost-geowidget');
    expect(widget).toHaveAttribute('token', 'public-map-token');
    expect(widget).toHaveAttribute('language', 'en');
    expect(widget).toHaveAttribute('config', 'parcelCollect');
    const eventName = widget?.getAttribute('onpoint') ?? '';
    expect(document.getElementById('inpost-geowidget-script')).toHaveAttribute('src', 'https://geowidget.inpost.pl/inpost-geowidget.js');
    expect(document.getElementById('inpost-geowidget-style')).toHaveAttribute('href', 'https://geowidget.inpost.pl/inpost-geowidget.css');

    act(() => { document.dispatchEvent(new CustomEvent(eventName, { detail: { name: 'KRA010', location_description: 'Next to the shop', address: { line1: 'Main Street 1', line2: '30-001 Cracow' } } })); });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const chosen = screen.getByTestId('checkout-pickup-point-selected');
    expect(chosen).toHaveTextContent('KRA010 · Next to the shop');
    expect(chosen).toHaveTextContent('Main Street 1, 30-001 Cracow');
    await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerKnowCode }));
    expect(screen.getByLabelText(en.shipping.lockerCodeLabel)).toHaveValue('KRA010');
  });

  it('places the locker choice right under the locker option, with the typed code behind "I know the code" below it', async () => {
    serve({ token: 'public-map-token' });
    renderCheckout();
    await userEvent.click(await screen.findByRole('radio', { name: lockerOption }));
    await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
    const option = screen.getByTestId('checkout-delivery-option-locker');
    const picker = screen.getByTestId('checkout-locker-picker');
    expect(option.nextElementSibling).toBe(picker);
    const choose = within(picker).getByRole('button', { name: en.shipping.lockerChoose });
    const knowCode = within(picker).getByRole('button', { name: en.shipping.lockerKnowCode });
    expect(following(choose, knowCode)).toBe(true);
    expect(screen.queryByLabelText(en.shipping.lockerCodeLabel)).not.toBeInTheDocument();
    await userEvent.click(knowCode);
    expect(following(knowCode, within(picker).getByLabelText(en.shipping.lockerCodeLabel))).toBe(true);
  });

  it('aligns the locker code hint with the field edge', async () => {
    serve({});
    renderCheckout();
    await userEvent.click(await screen.findByRole('radio', { name: lockerOption }));
    await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
    expect(screen.getByText(en.shipping.lockerCodeHint)).toHaveStyle({ marginLeft: '0px', marginRight: '0px' });
  });

  it('loads the parcel locker map for a buyer only after the locker option is chosen and the picker is opened', async () => {
    serve({ token: 'public-map-token' });
    renderCheckout();
    await userEvent.click(await screen.findByLabelText(exact(`Courier — ${pln(1999)}`)));
    expect(screen.queryByTestId('checkout-inpost-geowidget')).not.toBeInTheDocument();
    expect(document.getElementById('inpost-geowidget-script')).toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
    await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
    expect(document.getElementById('inpost-geowidget-script')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerChoose }));
    expect(await screen.findByTestId('checkout-inpost-geowidget')).toBeInTheDocument();
    expect(document.getElementById('inpost-geowidget-script')).toHaveAttribute('src', 'https://geowidget.inpost.pl/inpost-geowidget.js');
    expect(screen.queryByTestId('checkout-locker-map-staff-hint')).not.toBeInTheDocument();
  });

  it('preselects the only delivery option without loading the parcel locker map or showing an error', async () => {
    serve({ token: 'public-map-token', onlyRate: 'locker' });
    renderCheckout();
    const radio = await screen.findByRole('radio', { name: lockerOption });
    expect(radio).toBeChecked();
    expect(screen.queryByText(en.shipping.chooseDelivery)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText(en.shipping.lockerPhoneLabel)).toHaveAttribute('aria-invalid', 'false');
    expect(screen.getByTestId('checkout-pay-reason')).toHaveTextContent(en.checkout.payBlockedLocker);
    expect(screen.queryByTestId('checkout-inpost-geowidget')).not.toBeInTheDocument();
    expect(document.getElementById('inpost-geowidget-script')).toBeNull();
    expect(document.getElementById('inpost-geowidget-style')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerKnowCode }));
    await userEvent.type(screen.getByLabelText(en.shipping.lockerCodeLabel), 'waw01m');
    await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
    expect(document.getElementById('inpost-geowidget-script')).toBeNull();
    expect(document.getElementById('inpost-geowidget-style')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerChoose }));
    expect(await screen.findByTestId('checkout-inpost-geowidget')).toBeInTheDocument();
    expect(document.getElementById('inpost-geowidget-script')).toHaveAttribute('src', 'https://geowidget.inpost.pl/inpost-geowidget.js');
  });

  it('prices and sends the only delivery option without a click', async () => {
    const bodies: unknown[] = [];
    serve({ onlyRate: 'courier', onSession: (body) => bodies.push(body) });
    renderCheckout();
    expect(await screen.findByRole('radio', { name: exact(`Courier — ${pln(1999)}`) })).toBeChecked();
    expect(screen.getByTestId('checkout-breakdown-delivery')).toHaveTextContent(exact(`${en.checkout.breakdownDelivery}${pln(1999)}`));
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ shipping: { rateId: 'courier' } });
  });

  it('leaves every option unselected when the checkout offers two or more', async () => {
    serve({ token: 'public-map-token', inpostOnly: true });
    renderCheckout();
    const radios = await screen.findAllByRole('radio');
    expect(radios).toHaveLength(2);
    for (const radio of radios) expect(radio).not.toBeChecked();
    expect(screen.queryByTestId('checkout-locker-picker')).not.toBeInTheDocument();
    expect(screen.getByTestId('checkout-breakdown-delivery')).toHaveTextContent(en.checkout.cartDeliveryNotChosen);
  });

  it.each([
    { viewer: 'a staff session in live mode', canTest: true, testEnabled: false },
    { viewer: 'a staff session in test mode', canTest: true, testEnabled: true },
    { viewer: 'test mode without a staff session', canTest: false, testEnabled: true },
  ])('never loads the parcel locker map for $viewer and asks for the locker code', async ({ canTest, testEnabled }) => {
    const bodies: unknown[] = [];
    serve({ token: 'public-map-token', canTest, testEnabled, onSession: (body) => bodies.push(body) });
    renderCheckout();
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByRole('radio', { name: lockerOption }));
    await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
    expect(await screen.findByTestId('checkout-locker-map-staff-hint')).toHaveTextContent(exact(en.shipping.lockerMapStaffHint));
    expect(screen.queryByTestId('checkout-inpost-geowidget')).not.toBeInTheDocument();
    expect(document.querySelector('inpost-geowidget')).toBeNull();
    expect(document.getElementById('inpost-geowidget-script')).toBeNull();
    expect(document.getElementById('inpost-geowidget-style')).toBeNull();
    await userEvent.type(screen.getByLabelText(en.shipping.lockerCodeLabel), 'waw01m');
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ shipping: { rateId: 'locker', pickupPoint: { provider: 'inpost', code: 'WAW01M' } } });
  });

  it.each([
    { viewer: 'a staff session', canTest: true },
    { viewer: 'an impersonated member view', canTest: false },
  ])('shows the locker code hint without a map when the server withholds the token from $viewer', async ({ canTest }) => {
    serve({ token: null, withheld: true, canTest });
    renderCheckout();
    await userEvent.click(await screen.findByRole('radio', { name: lockerOption }));
    await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
    expect(await screen.findByTestId('checkout-locker-map-staff-hint')).toHaveTextContent(exact(en.shipping.lockerMapStaffHint));
    expect(screen.getByLabelText(en.shipping.lockerCodeLabel)).toBeInTheDocument();
    expect(screen.queryByTestId('checkout-inpost-geowidget')).not.toBeInTheDocument();
    expect(document.getElementById('inpost-geowidget-script')).toBeNull();
    expect(document.getElementById('inpost-geowidget-style')).toBeNull();
  });

  it('gives the typed locker code the same hint when the map is offered', async () => {
    serve({ token: 'public-map-token' });
    renderCheckout();
    await userEvent.click(await screen.findByRole('radio', { name: lockerOption }));
    await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
    await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerKnowCode }));
    expect(screen.getByLabelText(en.shipping.lockerCodeLabel)).toHaveAccessibleDescription(en.shipping.lockerCodeHint);
  });

  it.each([
    { viewer: 'a workspace without a map token', token: null, canTest: false },
    { viewer: 'a staff session', token: 'public-map-token', canTest: true },
  ])('asks only for the locker code for $viewer', async ({ token, canTest }) => {
    serve({ token, canTest });
    renderCheckout();
    await userEvent.click(await screen.findByRole('radio', { name: lockerOption }));
    await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
    const code = await screen.findByLabelText(en.shipping.lockerCodeLabel);
    expect(code).toHaveAccessibleDescription(en.shipping.lockerCodeHint);
    expect(en.shipping.lockerCodeHint).not.toMatch(/map/u);
  });

  it('shows the delivery price in its own column and gives the locker picker the full width under the chosen option', async () => {
    serve({ token: null });
    renderCheckout();
    const locker = await screen.findByRole('radio', { name: lockerOption });
    expect(screen.getByTestId('checkout-delivery-price-courier')).toHaveTextContent(exact(pln(1999)));
    expect(screen.getByTestId('checkout-delivery-option-courier')).toHaveTextContent(exact(`Courier — ${pln(1999)}`));
    expect(screen.getByRole('radio', { name: exact(`Courier — ${pln(1999)}`) })).toBeInTheDocument();
    await userEvent.click(locker);
    const picker = await screen.findByTestId('checkout-locker-picker');
    const lockerCard = screen.getByTestId('checkout-delivery-option-locker');
    expect(lockerCard).not.toContainElement(picker);
    expect(lockerCard.nextElementSibling).toBe(picker);
    expect(within(picker).getByLabelText(en.shipping.lockerCodeLabel)).toBeInTheDocument();
  });

  it.each([
    { freeFromCents: 9900, fee: 1999 }, { freeFromCents: 4900, fee: 0 },
  ])('shows the effective delivery price of $fee cents in the card and payment total', async ({ freeFromCents, fee }) => {
    serve({ freeFromCents });
    renderCheckout();
    const courier = await screen.findByTestId('checkout-delivery-option-courier');
    expect(within(courier).getByTestId('checkout-delivery-price-courier')).toHaveTextContent(exact(fee === 0 ? en.common.free : pln(fee)));
    const hint = en.shipping.freeDeliveryFrom({ price: pln(freeFromCents) });
    const radio = within(courier).getByRole('radio');
    if (fee === 0) expect(within(courier).queryByText(exact(hint))).not.toBeInTheDocument();
    else expect(radio).toHaveAccessibleName(exact(`Courier — ${pln(fee)}, ${hint}`));
    await userEvent.click(radio);
    expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(exact(en.checkout.goToPayment({ price: pln(4900 + fee) })));
  });

  it.each([
    { code: 'PARTIAL', finalCents: 3920, deliveryCents: 0 },
    { code: 'FULL', finalCents: 0, deliveryCents: 1999 },
  ])('prices delivery at $deliveryCents cents after a $code coupon on a qualifying product', async ({ code, finalCents, deliveryCents }) => {
    serve({ freeFromCents: 4000 });
    server.use(http.post('/api/public/checkout/coupon', () => HttpResponse.json({ ok: true, data: {
      breakdown: { couponId: 'coupon', code, originalCents: 4900, discountCents: 4900 - finalCents, finalCents, lowestPriceLast30DaysCents: 4900, currency: 'PLN' },
      recurringDuration: 'first_invoice',
    } })));
    renderCheckout();
    const radio = await screen.findByRole('radio', { name: exact(`Courier — ${en.common.free}`) });
    await userEvent.click(radio);
    await userEvent.click(screen.getByTestId('checkout-coupon-reveal'));
    await userEvent.type(screen.getByTestId('checkout-coupon-input'), code);
    await userEvent.click(screen.getByTestId('checkout-coupon-apply'));

    const payLabel = en.checkout.goToPayment({ price: pln(finalCents + deliveryCents) });
    await waitFor(() => expect(screen.getByTestId('checkout-pay-cta')).toHaveTextContent(exact(payLabel)));
    const deliveryLabel = deliveryCents === 0 ? en.common.free : pln(deliveryCents);
    expect(screen.getByRole('radio', { name: exact(`Courier — ${deliveryLabel}`) })).toBeChecked();
    expect(screen.queryByText(exact(en.shipping.freeDeliveryFrom({ price: pln(4000) })))).not.toBeInTheDocument();
  });

  it('never loads the parcel locker map without a workspace token', async () => {
    serve({ token: null });
    renderCheckout();
    await userEvent.click(await screen.findByRole('radio', { name: lockerOption }));
    await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
    expect(await screen.findByLabelText(en.shipping.lockerCodeLabel)).toBeInTheDocument();
    expect(screen.queryByTestId('checkout-inpost-geowidget')).not.toBeInTheDocument();
    expect(screen.queryByTestId('checkout-locker-map-staff-hint')).not.toBeInTheDocument();
    expect(document.getElementById('inpost-geowidget-script')).toBeNull();
    expect(document.getElementById('inpost-geowidget-style')).toBeNull();
  });

  it('leaves the form by a document navigation once the parcel locker map was loaded', async () => {
    serve({ token: 'public-map-token' });
    const location = window.location;
    const assign = vi.fn();
    vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...location, assign }));
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const history = createBrowserHistory();
    const root = createRootRoute({ component: Outlet });
    const checkout = createRoute({ getParentRoute: () => root, path: '/checkout/$ref', component: () => <CheckoutPage productRef="accessory" /> });
    const login = createRoute({ getParentRoute: () => root, path: '/login', component: () => <p>Sign-in view</p> });
    const router = createRouter({ routeTree: root.addChildren([checkout, login]), history });
    try {
      renderWithProviders(<RouterProvider router={router} />);
      await userEvent.click(await screen.findByRole('radio', { name: new RegExp(`^Parcel locker — ${pln(1499).replace('.', '\\.')}`, 'u') }));
      await userEvent.type(screen.getByLabelText(en.shipping.lockerPhoneLabel), '500000000');
      await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerChoose }));
      await screen.findByTestId('checkout-inpost-geowidget');
      await userEvent.click(screen.getByRole('button', { name: en.common.close }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await userEvent.click(screen.getByLabelText(exact(`Courier — ${pln(1999)}`)));
      expect(screen.queryByTestId('checkout-inpost-geowidget')).not.toBeInTheDocument();
      act(() => { void router.navigate({ to: '/login' }); });
      await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('/login'));
      expect(router.state.location.pathname).toBe('/checkout/accessory');
      expect(screen.queryByText('Sign-in view')).not.toBeInTheDocument();
    } finally {
      history.destroy();
      vi.restoreAllMocks();
    }
  });

  it('explains that a free order cannot be delivered when the server refuses it', async () => {
    serve({ sessionError: FREE_ORDER_DELIVERY_UNAVAILABLE });
    renderCheckout();
    await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.org');
    await userEvent.click(screen.getByLabelText(exact(`Courier — ${pln(1999)}`)));
    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    expect(await screen.findByText(en.shipping.freeOrderUnavailable)).toBeInTheDocument();
    expect(en.shipping.freeOrderUnavailable).toBe('Delivery is not available for free orders');
    expect(screen.queryByText(en.errors.messageValidation)).not.toBeInTheDocument();
  });

  it('shows no delivery step for products collected in person', async () => {
    serve({ deliveryMethod: 'pickup' });
    renderCheckout();
    expect(await screen.findByRole('heading', { name: 'Printed accessory' })).toBeInTheDocument();
    expect(screen.queryByText(en.shipping.deliveryHeading)).not.toBeInTheDocument();
  });
});
