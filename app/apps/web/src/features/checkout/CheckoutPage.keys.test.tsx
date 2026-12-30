import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createBrowserHistory, createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider, useParams } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { en } from '../../i18n/en.js';
import { LanguageProvider } from '../../i18n/index.js';
import { formatPrice } from '../../lib/format.js';
import { renderWithProviders } from '../../test/render.js';
import { anonymousMe, server } from '../../test/server.js';
import { CheckoutPage } from './CheckoutPage.js';

const pln = (cents: number) => formatPrice(cents, 'PLN', 'en');
const exact = (value: string) => new RegExp(`^${value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/\s+/gu, '\\s+')}$`, 'u');
const rateName = (label: string, cents: number) => new RegExp(`^${label} — ${pln(cents).replace('.', '\\.')}`, 'u');
const body = z.record(z.string(), z.unknown());

const condition = 'I understand a personalised item is made to my order.';
const manufacturer = 'Example Workshop';
const product = {
  id: 'stand', type: 'physical', deliveryMethod: 'shipping', slug: 'stand', title: 'Printed stand',
  description: '<p>A sturdy stand. <a href="https://acme.test/care">Care guide</a></p>',
  coverUrl: null, priceCents: 4900, currency: 'PLN',
  prices: [
    { id: 'price-a', kind: 'one_time', interval: null, amountCents: 4900, currency: 'PLN' },
    { id: 'price-b', kind: 'one_time', interval: null, amountCents: 5900, currency: 'PLN' },
  ],
  variants: [
    { productId: 'stand', slug: 'stand', label: 'Oak', soldOut: false },
    { productId: 'stand-walnut', slug: 'stand-walnut', label: 'Walnut', soldOut: false },
  ],
  personalization: { label: 'Add an engraving', description: 'Engraved by hand.', inputLabel: 'Engraving text', maxLength: 40, condition },
  marketingConsents: [{ definitionId: 'news', label: 'Send me news', doubleOptIn: false, documentUrl: null }],
  compliance: {
    manufacturerName: manufacturer, manufacturerAddress: 'Example Street 1, Warsaw', manufacturerEmail: 'safety@example.com',
    modelIdentifier: 'STAND-1', batchIdentifier: null, safetyWarnings: 'Keep dry.', safetyWarningsHtml: '<p>Keep dry.</p>',
    instructionsUrl: 'https://acme.test/manual.pdf',
  },
};
const walnut = {
  ...product, id: 'stand-walnut', slug: 'stand-walnut', title: 'Walnut stand',
  prices: product.prices.map((price) => ({ ...price, id: `walnut-${price.id}` })),
};
const longWarning = `Keep away from open flame. ${'Do not leave the stand in direct sunlight for long periods. '.repeat(6)}Recycle the packaging.`;
const longWarningProduct = { ...product, compliance: { ...product.compliance, safetyWarnings: longWarning, safetyWarningsHtml: `<p>${longWarning}</p>` } };
const shippingRates = [
  { id: 'locker', label: 'Parcel locker', amountCents: 1499, carrier: 'inpost', pickupPoint: 'inpost_locker' },
  { id: 'courier', label: 'Courier', amountCents: 1999, carrier: 'other', pickupPoint: 'none' },
];
const couponAnswer = (originalCents: number) => ({
  ok: true,
  data: {
    recurringDuration: 'first_invoice',
    breakdown: { couponId: 'coupon-1', code: 'SAVE', originalCents, discountCents: originalCents - 3920, finalCents: 3920, lowestPriceLast30DaysCents: 4500, currency: 'PLN' },
  },
});

type Calls = { sessions: Record<string, unknown>[]; coupons: Record<string, unknown>[] };

const serve = (input: { pageTerms?: boolean; map?: boolean; longWarning?: boolean } = {}): Calls => {
  const calls: Calls = { sessions: [], coupons: [] };
  server.use(
    anonymousMe(),
    http.get('/api/public/offer', ({ request }) => HttpResponse.json({ ok: true, data: {
      tenant: { slug: 'acme', name: 'Acme School', legal: { termsUrl: 'https://acme.test/terms', privacyUrl: input.pageTerms === true ? null : 'https://acme.test/privacy' } },
      contentVersion: 1,
      products: [new URL(request.url).searchParams.get('productRef') === walnut.slug ? walnut : input.longWarning === true ? longWarningProduct : product],
    } })),
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      stripeConfigured: true, simulatedPaymentsEnabled: false, shippingRates,
      inpostGeowidgetToken: input.map === true ? 'public-map-token' : null, inpostGeowidgetWithheld: false,
    } })),
    http.post('/api/public/checkout/coupon', async ({ request }) => {
      const sent = body.parse(await request.json());
      calls.coupons.push(sent);
      return HttpResponse.json(couponAnswer(sent['priceId'] === 'price-b' ? 5900 : 4900));
    }),
    http.post('/api/public/checkout/session', async ({ request }) => {
      calls.sessions.push(body.parse(await request.json()));
      return HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Stop before redirect' } }, { status: 400 });
    }),
  );
  return calls;
};

const renderCheckout = async (wrap: (page: React.JSX.Element) => React.JSX.Element = (page) => page) => {
  const root = createRootRoute({ component: () => wrap(<CheckoutPage productRef="stand" />) });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: [`${window.location.pathname}${window.location.search}`] }) });
  const view = renderWithProviders(<RouterProvider router={router} />);
  await userEvent.click(within(await screen.findByTestId('checkout-price-price-a')).getByRole('radio'));
  return view;
};

const pay = () => screen.getByTestId('checkout-pay-cta');
const settle = () => new Promise((resolve) => { window.setTimeout(resolve, 100); });
const chooseCourier = async () => {
  await userEvent.click(await screen.findByRole('radio', { name: rateName('Courier', 1999) }));
  await waitFor(() => expect(pay()).toBeEnabled());
};
const openRow = async (name: string) => {
  const header = await screen.findByRole('button', { name });
  await userEvent.click(header);
  return header;
};
const fillInvoice = async () => {
  await openRow(en.checkout.invoiceReveal);
  fireEvent.change(screen.getByLabelText(en.checkout.nipLabel), { target: { value: '1234567890' } });
  fireEvent.change(screen.getByLabelText(en.checkout.companyNameLabel), { target: { value: 'Buyer Ltd' } });
  fireEvent.change(screen.getByLabelText(en.checkout.addressLabel), { target: { value: 'Main Street 2' } });
  fireEvent.change(screen.getByLabelText(en.checkout.postalCodeLabel), { target: { value: '00-001' } });
  fireEvent.change(screen.getByLabelText(en.checkout.cityLabel), { target: { value: 'Warsaw' } });
};
const tickEngraving = async () => {
  await userEvent.click(screen.getByRole('checkbox', { name: /Add an engraving/u }));
  await userEvent.type(screen.getByLabelText('Engraving text'), 'For Alex');
  await userEvent.click(screen.getByRole('checkbox', { name: condition }));
};
const geowidget = async () => {
  const host = await screen.findByTestId('checkout-inpost-geowidget');
  const widget = host.querySelector('inpost-geowidget');
  if (widget === null) throw new Error('Missing parcel locker map');
  return widget;
};
const pickerDialog = () => screen.findByRole('dialog', { name: en.shipping.lockerChoose });
const pickerClosed = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
const openLockerPicker = async () => {
  await userEvent.click(await screen.findByRole('radio', { name: rateName('Parcel locker', 1499) }));
  await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerChoose }));
  return pickerDialog();
};
const pickOnMap = async () => {
  const widget = await geowidget();
  act(() => {
    document.dispatchEvent(new CustomEvent(widget.getAttribute('onpoint') ?? '', { detail: { name: 'KRA010', location_description: 'Next to the shop', address: { line1: 'Main Street 1', line2: '30-001 Cracow' } } }));
  });
};
const pickLockerOnMap = async () => {
  await openLockerPicker();
  await pickOnMap();
  await pickerClosed();
  await screen.findByTestId('checkout-pickup-point-selected');
  fireEvent.change(screen.getByLabelText(en.shipping.lockerPhoneLabel), { target: { value: '500000000' } });
};
const submitted = (calls: Calls) => waitFor(() => expect(calls.sessions).toHaveLength(1));
const notSubmitted = async (calls: Calls) => {
  await settle();
  expect(calls.sessions).toHaveLength(0);
};

type EnterCase = {
  control: string;
  state: string;
  setup?: { pageTerms?: boolean; map?: boolean; longWarning?: boolean; url?: string };
  arrange: () => Promise<HTMLElement>;
  outcome: 'submits' | 'does not submit';
  after?: (calls: Calls, element: HTMLElement) => Promise<void> | void;
};

const invoiceFields = [
  en.checkout.nipLabel, en.checkout.companyNameLabel, en.checkout.addressLabel, en.checkout.postalCodeLabel, en.checkout.cityLabel, en.checkout.countryLabel,
];

const enterCases: EnterCase[] = [
  {
    control: 'delivery option', state: 'courier chosen, pay enabled', outcome: 'does not submit',
    arrange: async () => { await chooseCourier(); return screen.getByRole('radio', { name: rateName('Courier', 1999) }); },
    after: (_calls, element) => { expect(element).toBeChecked(); },
  },
  {
    control: 'delivery option', state: 'locker chosen without a code, pay disabled', outcome: 'does not submit',
    arrange: async () => {
      const locker = await screen.findByRole('radio', { name: rateName('Parcel locker', 1499) });
      await userEvent.click(locker);
      expect(pay()).toBeDisabled();
      return locker;
    },
  },
  {
    control: 'locker code field', state: 'valid code, pay enabled', outcome: 'does not submit',
    arrange: async () => {
      await userEvent.click(await screen.findByRole('radio', { name: rateName('Parcel locker', 1499) }));
      const code = screen.getByLabelText(en.shipping.lockerCodeLabel);
      fireEvent.change(screen.getByLabelText(en.shipping.lockerPhoneLabel), { target: { value: '500000000' } });
      await userEvent.type(code, 'WAW01M');
      expect(pay()).toBeEnabled();
      return code;
    },
  },
  {
    control: '"Choose a parcel locker" button', state: 'locker chosen without a code, pay disabled', setup: { map: true }, outcome: 'does not submit',
    arrange: async () => {
      await userEvent.click(await screen.findByRole('radio', { name: rateName('Parcel locker', 1499) }));
      return screen.getByRole('button', { name: en.shipping.lockerChoose });
    },
    after: async () => { await pickerDialog(); },
  },
  {
    control: '"I know the code" toggle', state: 'closed, pay disabled', setup: { map: true }, outcome: 'does not submit',
    arrange: async () => {
      await userEvent.click(await screen.findByRole('radio', { name: rateName('Parcel locker', 1499) }));
      return screen.getByRole('button', { name: en.shipping.lockerKnowCode });
    },
    after: (_calls, element) => { expect(element).toHaveAttribute('aria-expanded', 'true'); },
  },
  {
    control: 'locker code field behind "I know the code"', state: 'valid code, pay enabled', setup: { map: true }, outcome: 'does not submit',
    arrange: async () => {
      await userEvent.click(await screen.findByRole('radio', { name: rateName('Parcel locker', 1499) }));
      await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerKnowCode }));
      const code = screen.getByLabelText(en.shipping.lockerCodeLabel);
      fireEvent.change(screen.getByLabelText(en.shipping.lockerPhoneLabel), { target: { value: '500000000' } });
      await userEvent.type(code, 'WAW01M');
      expect(pay()).toBeEnabled();
      return code;
    },
  },
  {
    control: '"Change" button', state: 'locker chosen, pay enabled', setup: { map: true }, outcome: 'does not submit',
    arrange: async () => {
      await pickLockerOnMap();
      expect(pay()).toBeEnabled();
      return screen.getByRole('button', { name: en.shipping.lockerChangeLabel });
    },
    after: async () => { await pickerDialog(); },
  },
  {
    control: 'an input of the map inside the picker', state: 'locker chosen, pay enabled', setup: { map: true }, outcome: 'does not submit',
    arrange: async () => {
      await pickLockerOnMap();
      expect(pay()).toBeEnabled();
      await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerChangeLabel }));
      await pickerDialog();
      const search = document.createElement('input');
      search.setAttribute('aria-label', 'Map search');
      (await geowidget()).append(search);
      return search;
    },
    after: async () => { await pickerDialog(); },
  },
  {
    control: 'picker heading', state: 'locker chosen, pay enabled', setup: { map: true }, outcome: 'does not submit',
    arrange: async () => {
      await pickLockerOnMap();
      await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerChangeLabel }));
      return within(await pickerDialog()).getByRole('heading', { name: en.shipping.lockerChoose });
    },
    after: async () => { await pickerDialog(); },
  },
  {
    control: 'picker close button', state: 'locker chosen, pay enabled', setup: { map: true }, outcome: 'does not submit',
    arrange: async () => {
      await pickLockerOnMap();
      await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerChangeLabel }));
      return within(await pickerDialog()).getByRole('button', { name: en.common.close });
    },
    after: async () => {
      await pickerClosed();
      expect(screen.getByTestId('checkout-pickup-point-selected')).toHaveTextContent('KRA010');
    },
  },
  {
    control: 'picker "I know the code" action', state: 'locker chosen, pay enabled', setup: { map: true }, outcome: 'does not submit',
    arrange: async () => {
      await pickLockerOnMap();
      await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerChangeLabel }));
      return within(await pickerDialog()).getByRole('button', { name: en.shipping.lockerKnowCode });
    },
    after: async () => {
      await pickerClosed();
      const code = screen.getByLabelText(en.shipping.lockerCodeLabel);
      await waitFor(() => expect(code).toHaveFocus());
      expect(code).toHaveValue('KRA010');
      if (!(code instanceof HTMLInputElement)) throw new Error('Missing locker code input');
      expect([code.selectionStart, code.selectionEnd]).toEqual([0, 'KRA010'.length]);
      await userEvent.keyboard('WAW01M');
      expect(code).toHaveValue('WAW01M');
    },
  },
  ...invoiceFields.map((label): EnterCase => ({
    control: `invoice field "${label}"`, state: 'invoice filled, pay enabled', outcome: 'submits',
    arrange: async () => { await chooseCourier(); await fillInvoice(); return screen.getByLabelText(label); },
    after: (calls) => { expect(calls.sessions[0]).toMatchObject({ billing: { companyName: 'Buyer Ltd', city: 'Warsaw' } }); },
  })),
  {
    control: `invoice field "${en.checkout.companyNameLabel}"`, state: 'invoice filled, no delivery, pay disabled', outcome: 'does not submit',
    arrange: async () => { await fillInvoice(); expect(pay()).toBeDisabled(); return screen.getByLabelText(en.checkout.companyNameLabel); },
  },
  {
    control: 'discount code field', state: 'code typed, pay enabled', outcome: 'does not submit',
    arrange: async () => {
      await chooseCourier();
      await openRow(en.checkout.couponReveal);
      await userEvent.type(screen.getByLabelText(en.checkout.couponLabel), 'SAVE');
      return screen.getByLabelText(en.checkout.couponLabel);
    },
    after: async (calls) => {
      await waitFor(() => expect(calls.coupons).toHaveLength(1));
      expect(await screen.findByRole('button', { name: en.checkout.couponRemoveLabel({ code: 'SAVE' }) })).toBeVisible();
    },
  },
  {
    control: 'Apply button', state: 'code typed, pay enabled', outcome: 'does not submit',
    arrange: async () => {
      await chooseCourier();
      await openRow(en.checkout.couponReveal);
      await userEvent.type(screen.getByLabelText(en.checkout.couponLabel), 'SAVE');
      return screen.getByTestId('checkout-coupon-apply');
    },
    after: async (calls) => { await waitFor(() => expect(calls.coupons).toHaveLength(1)); },
  },
  {
    control: 'Remove button', state: 'link code applied, pay enabled', setup: { url: '/checkout/stand?code=SAVE' }, outcome: 'does not submit',
    arrange: async () => {
      await chooseCourier();
      return screen.findByRole('button', { name: en.checkout.couponRemoveLabel({ code: 'SAVE' }) });
    },
    after: async () => { expect(await screen.findByLabelText(en.checkout.couponLabel)).toHaveValue(''); },
  },
  {
    control: 'price choice', state: 'pay enabled', outcome: 'does not submit',
    arrange: async () => { await chooseCourier(); return within(screen.getByTestId('checkout-price-price-a')).getByRole('radio'); },
    after: (_calls, element) => { expect(element).toBeChecked(); },
  },
  {
    control: 'personalisation checkbox', state: 'unticked, pay enabled', outcome: 'does not submit',
    arrange: async () => { await chooseCourier(); return screen.getByRole('checkbox', { name: /Add an engraving/u }); },
    after: (_calls, element) => { expect(element).not.toBeChecked(); },
  },
  {
    control: 'personalisation text', state: 'ticked and complete, pay enabled', outcome: 'does not submit',
    arrange: async () => { await chooseCourier(); await tickEngraving(); expect(pay()).toBeEnabled(); return screen.getByLabelText('Engraving text'); },
    after: (_calls, element) => { expect(element).toHaveValue('For Alex\n'); },
  },
  {
    control: 'personalisation condition', state: 'ticked, pay enabled', outcome: 'does not submit',
    arrange: async () => { await chooseCourier(); await tickEngraving(); return screen.getByRole('checkbox', { name: condition }); },
    after: (_calls, element) => { expect(element).toBeChecked(); },
  },
  {
    control: 'workspace consent checkbox', state: 'pay enabled', outcome: 'does not submit',
    arrange: async () => { await chooseCourier(); return screen.getByRole('checkbox', { name: /Send me news/u }); },
    after: (_calls, element) => { expect(element).not.toBeChecked(); },
  },
  {
    control: 'terms-fallback email field (details placement)', state: 'terms ticked, pay enabled', setup: { pageTerms: true }, outcome: 'submits',
    arrange: async () => {
      await chooseCourier();
      await userEvent.click(within(screen.getByTestId('terms-consent')).getByRole('checkbox'));
      await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.org');
      return screen.getByLabelText(en.checkout.emailLabel);
    },
    after: (calls) => { expect(calls.sessions[0]).toMatchObject({ email: 'buyer@example.org', termsAccepted: true }); },
  },
  {
    control: 'terms-fallback email field (details placement)', state: 'no delivery, pay disabled', setup: { pageTerms: true }, outcome: 'does not submit',
    arrange: async () => {
      await userEvent.click(within(await screen.findByTestId('terms-consent')).getByRole('checkbox'));
      await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.org');
      expect(pay()).toBeDisabled();
      return screen.getByLabelText(en.checkout.emailLabel);
    },
  },
  {
    control: 'terms checkbox', state: 'ticked, email typed, pay enabled', setup: { pageTerms: true }, outcome: 'does not submit',
    arrange: async () => {
      await chooseCourier();
      await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.org');
      const terms = within(screen.getByTestId('terms-consent')).getByRole('checkbox');
      await userEvent.click(terms);
      return terms;
    },
    after: (_calls, element) => { expect(element).toBeChecked(); },
  },
  {
    control: '"Details and VAT" toggle', state: 'closed, pay enabled', outcome: 'does not submit',
    arrange: async () => { await chooseCourier(); return screen.getByRole('button', { name: en.checkout.summaryDetails }); },
    after: (_calls, element) => { expect(element).toHaveAttribute('aria-expanded', 'true'); },
  },
  {
    control: 'safety Details toggle', state: 'closed, pay enabled', outcome: 'does not submit',
    arrange: async () => { await chooseCourier(); return screen.getByRole('button', { name: en.productSafety.detailsFor({ name: manufacturer }) }); },
    after: (_calls, element) => { expect(element).toHaveAttribute('aria-expanded', 'true'); },
  },
  {
    control: 'Show more toggle of a long warning', state: 'collapsed, pay enabled', setup: { longWarning: true }, outcome: 'does not submit',
    arrange: async () => { await chooseCourier(); return screen.getByRole('button', { name: en.productSafety.showMore }); },
    after: (_calls, element) => {
      expect(element).toHaveAttribute('aria-expanded', 'true');
      expect(element).toHaveTextContent(en.productSafety.showLess);
    },
  },
  {
    control: 'invoice row header', state: 'closed, pay enabled', outcome: 'does not submit',
    arrange: async () => { await chooseCourier(); return screen.getByRole('button', { name: en.checkout.invoiceReveal }); },
    after: (_calls, element) => { expect(element).toHaveAttribute('aria-expanded', 'true'); },
  },
  {
    control: 'discount row header', state: 'closed, pay enabled', outcome: 'does not submit',
    arrange: async () => { await chooseCourier(); return screen.getByRole('button', { name: en.checkout.couponReveal }); },
    after: (_calls, element) => { expect(element).toHaveAttribute('aria-expanded', 'true'); },
  },
  {
    control: 'pay button', state: 'enabled', outcome: 'submits',
    arrange: async () => { await chooseCourier(); return pay(); },
  },
];

describe('Enter and Escape on the checkout page', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/checkout/stand');
  });
  afterEach(() => {
    window.localStorage.clear();
    document.getElementById('inpost-geowidget-script')?.remove();
    document.getElementById('inpost-geowidget-style')?.remove();
  });

  it.each(enterCases)('Enter on $control ($state) $outcome', async ({ setup, arrange, outcome, after }) => {
    if (setup?.url !== undefined) window.history.replaceState(null, '', setup.url);
    const calls = serve(setup ?? {});
    await renderCheckout();
    const element = await arrange();
    element.focus();
    await userEvent.keyboard('{Enter}');
    if (outcome === 'submits') await submitted(calls);
    else await notSubmitted(calls);
    await after?.(calls, element);
  });

  it('leaves Enter on the variant chips, the document links and the language switch to the browser', async () => {
    serve({ pageTerms: true });
    await renderCheckout((page) => <LanguageProvider>{page}</LanguageProvider>);
    await chooseCourier();
    await userEvent.click(screen.getByRole('button', { name: en.productSafety.detailsFor({ name: manufacturer }) }));
    const natives = [
      screen.getByTestId('product-variant-stand-walnut'),
      within(screen.getByTestId('terms-consent').closest('label') ?? document.body).getByRole('link', { name: en.consent.terms }),
      screen.getByRole('link', { name: en.productSafety.instructions }),
      screen.getByRole('link', { name: 'safety@example.com' }),
    ];
    for (const element of natives) {
      expect(element).toHaveAttribute('href');
      expect(fireEvent.keyDown(element, { key: 'Enter' })).toBe(true);
    }
    const polish = screen.getByRole('button', { name: 'pl' });
    polish.focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('button', { name: 'pl', pressed: true })).toHaveFocus();
  });

  it('closes the open discount row on Escape from a field inside it and returns focus to its header', async () => {
    serve();
    await renderCheckout();
    const header = await openRow(en.checkout.couponReveal);
    const code = screen.getByLabelText(en.checkout.couponLabel);
    await userEvent.type(code, 'SAVE');
    await userEvent.keyboard('{Escape}');
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(header).toHaveFocus();
    await userEvent.click(header);
    expect(screen.getByLabelText(en.checkout.couponLabel)).toHaveValue('SAVE');
  });

  it('closes the open order details on Escape from a link inside them and returns focus to the toggle', async () => {
    serve();
    await renderCheckout();
    const toggle = await openRow(en.checkout.summaryDetails);
    const link = screen.getByRole('link', { name: 'Care guide' });
    link.focus();
    await userEvent.keyboard('{Escape}');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard('{Escape}');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveFocus();
  });

  it('closes the open safety details on Escape from a link inside them and returns focus to the toggle', async () => {
    serve();
    await renderCheckout();
    const toggle = await openRow(en.productSafety.detailsFor({ name: manufacturer }));
    screen.getByRole('link', { name: en.productSafety.instructions }).focus();
    await userEvent.keyboard('{Escape}');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveFocus();
  });

  it('collapses an expanded warning on Escape from its Show less toggle and keeps focus on the toggle', async () => {
    serve({ longWarning: true });
    await renderCheckout();
    const toggle = await openRow(en.productSafety.showMore);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    toggle.focus();
    await userEvent.keyboard('{Escape}');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent(en.productSafety.showMore);
    expect(toggle).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveFocus();
  });

  it.each([
    { target: 'the closed safety Details toggle', find: () => screen.getByRole('button', { name: en.productSafety.detailsFor({ name: manufacturer }) }) },
    { target: 'the manufacturer email link', find: () => screen.getByRole('link', { name: 'safety@example.com' }) },
  ])('leaves an expanded warning expanded and the focus in place on Escape from $target', async ({ find }) => {
    serve({ longWarning: true });
    await renderCheckout();
    const warningToggle = await openRow(en.productSafety.showMore);
    const target = find();
    target.focus();
    await userEvent.keyboard('{Escape}');
    expect(warningToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: en.productSafety.detailsFor({ name: manufacturer }) })).toHaveAttribute('aria-expanded', 'false');
    expect(target).toHaveFocus();
  });

  it('keeps the invoice row open on Escape, because closing it withdraws the invoice request', async () => {
    const calls = serve();
    await renderCheckout();
    await chooseCourier();
    await fillInvoice();
    const header = screen.getByRole('button', { name: en.checkout.invoiceReveal });
    const city = screen.getByLabelText(en.checkout.cityLabel);
    expect(fireEvent.keyDown(city, { key: 'Escape' })).toBe(true);
    expect(header).toHaveAttribute('aria-expanded', 'true');
    expect(city).toHaveValue('Warsaw');
    await userEvent.click(pay());
    await submitted(calls);
    expect(calls.sessions[0]).toMatchObject({ billing: { companyName: 'Buyer Ltd', city: 'Warsaw' } });
  });

  it('closes the locker picker on Escape from inside it, keeps the chosen locker, leaves the open rows open and returns focus to Change', async () => {
    const calls = serve({ map: true });
    await renderCheckout();
    await pickLockerOnMap();
    const discount = await openRow(en.checkout.couponReveal);
    const change = screen.getByRole('button', { name: en.shipping.lockerChangeLabel });
    await userEvent.click(change);
    const dialog = await pickerDialog();
    within(dialog).getByRole('button', { name: en.common.close }).focus();
    await userEvent.keyboard('{Escape}');
    await pickerClosed();
    expect(discount).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('checkout-pickup-point-selected')).toHaveTextContent('KRA010');
    await waitFor(() => expect(change).toHaveFocus());
    await notSubmitted(calls);
  });

  it('leaves Escape alone outside a collapsible row', async () => {
    serve();
    await renderCheckout();
    await userEvent.click(await screen.findByRole('radio', { name: rateName('Parcel locker', 1499) }));
    expect(fireEvent.keyDown(screen.getByLabelText(en.shipping.lockerCodeLabel), { key: 'Escape' })).toBe(true);
  });
});

describe('checkout state kept across neighbouring edits', () => {
  afterEach(() => {
    document.getElementById('inpost-geowidget-script')?.remove();
    document.getElementById('inpost-geowidget-style')?.remove();
  });

  it('keeps the picked locker, the personalisation, the invoice, the email, the terms and the link code through edits in the other fields', async () => {
    window.history.replaceState(null, '', '/checkout/stand?code=SAVE');
    const calls = serve({ pageTerms: true, map: true });
    await renderCheckout();

    await pickLockerOnMap();
    await userEvent.click(screen.getByRole('button', { name: en.shipping.lockerKnowCode }));
    await tickEngraving();
    await fillInvoice();
    const email = screen.getByLabelText(en.checkout.emailLabel);
    fireEvent.change(email, { target: { value: 'buyer@example.org' } });
    await userEvent.click(within(screen.getByTestId('terms-consent')).getByRole('checkbox'));

    const everythingKept = async () => {
      await waitFor(() => expect(pay()).toBeEnabled());
      expect(pay()).toHaveTextContent(exact(en.checkout.goToPayment({ price: pln(3920 + 1499) })));
      expect(screen.getByTestId('checkout-coupon-applied')).toHaveTextContent(en.checkout.couponAppliedLine({ code: 'SAVE' }));
      expect(screen.getByRole('radio', { name: rateName('Parcel locker', 1499) })).toBeChecked();
      expect(screen.getByTestId('checkout-pickup-point-selected')).toHaveTextContent('KRA010 · Next to the shop');
      expect(screen.getByTestId('checkout-pickup-point-selected')).toHaveTextContent('Main Street 1, 30-001 Cracow');
      expect(screen.getByLabelText(en.shipping.lockerCodeLabel)).toHaveValue('KRA010');
      expect(screen.getByRole('checkbox', { name: /Add an engraving/u })).toBeChecked();
      expect(screen.getByLabelText('Engraving text')).toHaveValue('For Alex');
      expect(screen.getByRole('checkbox', { name: condition })).toBeChecked();
      expect(screen.getByLabelText(en.checkout.companyNameLabel)).toHaveValue('Buyer Ltd');
      expect(screen.getByLabelText(en.checkout.cityLabel)).toHaveValue('Warsaw');
      expect(screen.getByLabelText(en.checkout.emailLabel)).toHaveValue('buyer@example.org');
      expect(within(screen.getByTestId('terms-consent')).getByRole('checkbox')).toBeChecked();
    };
    await everythingKept();

    await userEvent.type(screen.getByLabelText(en.checkout.cityLabel), 'x{Backspace}');
    await everythingKept();
    await userEvent.type(email, 'x{Backspace}');
    await everythingKept();
    await userEvent.type(screen.getByLabelText('Engraving text'), 'x{Backspace}');
    await everythingKept();
    await userEvent.type(screen.getByLabelText(en.shipping.lockerCodeLabel), 'x{Backspace}');
    await everythingKept();
    await userEvent.type(screen.getByLabelText(en.checkout.nipLabel), 'x{Backspace}');
    await everythingKept();

    await userEvent.click(pay());
    await submitted(calls);
    expect(calls.sessions[0]).toMatchObject({
      couponCode: 'SAVE', email: 'buyer@example.org', termsAccepted: true,
      shipping: { rateId: 'locker', pickupPoint: { provider: 'inpost', code: 'KRA010', name: 'Next to the shop', address: 'Main Street 1, 30-001 Cracow' } },
      personalizations: [{ productId: 'stand', text: 'For Alex', conditionAccepted: true }],
      billing: { nip: '1234567890', companyName: 'Buyer Ltd', address: 'Main Street 2', postalCode: '00-001', city: 'Warsaw', country: 'PL' },
    });
  });

  it('keeps buyer details but resets price, coupon and consents when switching standalone variants', async () => {
    const calls = serve({ pageTerms: true });
    window.history.replaceState(null, '', '/checkout/stand');
    const history = createBrowserHistory();
    const root = createRootRoute();
    const ProductRoute = () => <CheckoutPage productRef={useParams({ strict: false }).productRef ?? ''} />;
    const checkout = createRoute({ getParentRoute: () => root, path: '/checkout/$productRef', component: ProductRoute });
    const router = createRouter({ routeTree: root.addChildren([checkout]), history });
    try {
      renderWithProviders(<RouterProvider router={router} />);
      await userEvent.click(within(await screen.findByTestId('checkout-price-price-b')).getByRole('radio'));
      await chooseCourier();
      await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.org');
      await fillInvoice();
      await openRow(en.checkout.couponReveal);
      await userEvent.type(screen.getByLabelText(en.checkout.couponLabel), 'SAVE');
      await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
      expect(await screen.findByTestId('checkout-coupon-remove')).toBeVisible();
      expect(calls.coupons[0]).toMatchObject({ productId: 'stand', priceId: 'price-b', couponCode: 'SAVE' });
      const terms = () => within(screen.getByTestId('terms-consent')).getByRole('checkbox');
      const news = () => screen.getByRole('checkbox', { name: /Send me news/u });
      await userEvent.click(terms());
      await userEvent.click(news());
      expect(terms()).toBeChecked();
      expect(news()).toBeChecked();

      await userEvent.click(screen.getByTestId('product-variant-stand-walnut'));
      expect(await screen.findByRole('heading', { name: walnut.title })).toBeVisible();
      expect(window.location.pathname).toBe('/checkout/stand-walnut');
      await waitFor(() => expect(router.state.location.pathname).toBe('/checkout/stand-walnut'));
      expect(screen.getByLabelText(en.checkout.emailLabel)).toHaveValue('buyer@example.org');
      expect(screen.getByLabelText(en.checkout.companyNameLabel)).toHaveValue('Buyer Ltd');
      expect(screen.getByLabelText(en.checkout.nipLabel)).toHaveValue('1234567890');
      expect(screen.getByLabelText(en.checkout.addressLabel)).toHaveValue('Main Street 2');
      expect(screen.getByLabelText(en.checkout.postalCodeLabel)).toHaveValue('00-001');
      expect(screen.getByLabelText(en.checkout.cityLabel)).toHaveValue('Warsaw');
      expect(within(screen.getByTestId('checkout-price-walnut-price-a')).getByRole('radio')).not.toBeChecked();
      await userEvent.click(within(screen.getByTestId('checkout-price-walnut-price-a')).getByRole('radio'));
      expect(screen.queryByTestId('checkout-price-price-b')).not.toBeInTheDocument();
      expect(terms()).not.toBeChecked();
      expect(news()).not.toBeChecked();
      await userEvent.click(terms());
      await waitFor(() => expect(pay()).toBeEnabled());
      expect(screen.queryByTestId('checkout-coupon-remove')).not.toBeInTheDocument();
      await userEvent.click(pay());
      await submitted(calls);
      expect(calls.sessions[0]).toMatchObject({
        productId: walnut.id, priceId: 'walnut-price-a', email: 'buyer@example.org', termsAccepted: true,
        billing: { companyName: 'Buyer Ltd', nip: '1234567890' }, shipping: { rateId: 'courier' },
      });
      expect(calls.sessions[0]).not.toHaveProperty('marketingConsentDefinitionIds');
      expect(calls.sessions[0]).not.toHaveProperty('couponCode');
      expect(calls.coupons).toHaveLength(1);

      await act(async () => { history.push('/checkout/stand'); });
      expect(await screen.findByRole('heading', { name: product.title })).toBeVisible();
      expect(window.location.pathname).toBe('/checkout/stand');
    } finally {
      history.destroy();
    }
  });

  it('validates a code applied by hand again for the new price instead of dropping it', async () => {
    window.history.replaceState(null, '', '/checkout/stand');
    const calls = serve();
    await renderCheckout();
    await chooseCourier();
    await openRow(en.checkout.couponReveal);
    await userEvent.type(screen.getByLabelText(en.checkout.couponLabel), 'SAVE');
    await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
    await screen.findByRole('button', { name: en.checkout.couponRemoveLabel({ code: 'SAVE' }) });

    await userEvent.click(within(screen.getByTestId('checkout-price-price-b')).getByRole('radio'));
    await waitFor(() => expect(calls.coupons.at(-1)).toMatchObject({ couponCode: 'SAVE', priceId: 'price-b' }));
    await waitFor(() => expect(pay()).toBeEnabled());
    expect(pay()).toHaveTextContent(exact(en.checkout.goToPayment({ price: pln(3920 + 1999) })));
    expect(screen.getByTestId('checkout-coupon-applied')).toHaveTextContent(en.checkout.couponAppliedLine({ code: 'SAVE' }));
    await userEvent.click(pay());
    await submitted(calls);
    expect(calls.sessions[0]).toMatchObject({ couponCode: 'SAVE', priceId: 'price-b' });
  });
});
