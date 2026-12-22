import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, it, vi } from 'vitest';
import { en } from '../../i18n/en.js';
import { formatPrice } from '../../lib/format.js';
import { renderWithProviders } from '../../test/render.js';
import { anonymousMe, server } from '../../test/server.js';
import { CheckoutPage } from './CheckoutPage.js';

const variants = [
  { productId: 'black', slug: 'black', label: 'Black', soldOut: false },
  { productId: 'white', slug: 'white', label: 'White · PLA', soldOut: false },
  { productId: 'red', slug: 'red', label: 'Red · PETG', soldOut: true },
];
const line = { productId: 'black', baseProductId: 'black', name: 'Printed stand', type: 'physical', grossCents: 1230, netCents: 1000, vatCents: 230, vatRate: 23, vatExemptionBasis: null, variants };
const offer = {
  salesLink: { slug: 'stand-offer', heading: 'Stand bundle', description: '', validFrom: null, validTo: null },
  descriptionHtml: '', lines: [line, { ...line, productId: 'guide', baseProductId: 'guide', name: 'Guide', variants: [] }], currency: 'PLN', totalCents: 2460,
  tenant: { slug: 'acme', name: 'Community', defaultLanguage: 'en', signInNotice: { enabled: false, text: '' }, branding: {}, socialLinks: [], legal: { termsUrl: 'https://example.test/terms', privacyUrl: 'https://example.test/privacy' }, support: { url: null }, timezone: 'Europe/Warsaw' }, marketingConsents: [],
};
const renderOffer = () => {
  const root = createRootRoute({ component: () => <CheckoutPage productRef="" salesLinkSlug="stand-offer" /> });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ['/offer/stand-offer'] }) });
  return renderWithProviders(<RouterProvider router={router} />);
};
const serve = (data: Record<string, unknown> = offer) => server.use(http.get('/api/public/sales-links/:slug', () => HttpResponse.json({ ok: true, data })));

beforeEach(() => {
  window.history.replaceState(null, '', '/offer/stand-offer?utm_source=newsletter&checkout=together');
  server.use(anonymousMe(), http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: { stripeConfigured: false, simulatedPaymentsEnabled: true } })));
  serve();
});

it('renders named navigation between the title and prices with current and disabled non-links', async () => {
  renderOffer();
  const nav = await screen.findByRole('navigation', { name: 'Variant: Printed stand' });
  expect(screen.getAllByRole('navigation')).toHaveLength(1);
  const current = within(nav).getByTestId('product-variant-black');
  expect(current).toHaveAttribute('aria-current', 'true');
  expect(current).not.toHaveAttribute('tabindex');
  expect(current).not.toHaveAttribute('href');
  const white = within(nav).getByRole('link', { name: 'White · PLA' });
  expect(white).toHaveAttribute('href', '/offer/stand-offer?utm_source=newsletter&checkout=together&variant=black.white');
  const switcher = within(screen.getByTestId('language-switcher'));
  for (const language of ['pl', 'en']) {
    await userEvent.tab();
    expect(switcher.getByRole('button', { name: language })).toHaveFocus();
  }
  await userEvent.tab();
  expect(screen.getByRole('button', { name: en.checkout.cartTitle })).toHaveFocus();
  await userEvent.tab();
  expect(screen.getByRole('button', { name: en.checkout.summaryDetails })).toHaveFocus();
  await userEvent.tab();
  expect(white).toHaveFocus();
  const red = within(nav).getByTestId('product-variant-red');
  expect(red).toHaveClass('Mui-disabled');
  expect(red).toHaveTextContent('Red · PETG · Sold out');
  expect(red).not.toHaveAttribute('href');
  expect(screen.getByTestId('checkout-summary').compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  expect(nav.compareDocumentPosition(screen.getByTestId('checkout-pay-cta')) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
});

it('preserves the requested currency when navigating to a sibling', async () => {
  window.history.replaceState(null, '', '/offer/stand-offer?checkout=together&currency=EUR');
  renderOffer();
  const nav = await screen.findByRole('navigation', { name: 'Variant: Printed stand' });
  expect(within(nav).getByRole('link', { name: 'White · PLA' })).toHaveAttribute('href', '/offer/stand-offer?checkout=together&currency=EUR&variant=black.white');
});

it('changes the selected bundle variant in place and preserves the buyer and attribution', async () => {
  server.use(http.get('/api/public/sales-links/:slug', ({ request }) => {
    const selected = new URL(request.url).searchParams.get('variant') === 'black.white';
    return HttpResponse.json({ ok: true, data: selected ? { ...offer, lines: [{ ...line, productId: 'white' }, offer.lines[1]] } : offer });
  }));
  renderOffer();
  const contact = await screen.findByLabelText(en.checkout.emailLabel);
  await userEvent.type(contact, 'buyer@example.org');
  await userEvent.click(screen.getByRole('link', { name: 'White · PLA' }));
  await waitFor(() => expect(screen.getByTestId('product-variant-white')).toHaveAttribute('aria-current', 'true'));
  expect(screen.getByLabelText(en.checkout.emailLabel)).toHaveValue('buyer@example.org');
  expect(window.location.search).toBe('?utm_source=newsletter&checkout=together&variant=black.white');
});

it('shows the common fixed currencies and sends EUR through a sales-link checkout', async () => {
  window.history.replaceState(null, '', '/offer/stand-offer?checkout=together&currency=EUR');
  let requestedCurrency: string | null = null;
  let payload: unknown;
  server.use(
    http.get('/api/public/sales-links/:slug', ({ request }) => {
      requestedCurrency = new URL(request.url).searchParams.get('currency');
      return HttpResponse.json({ ok: true, data: { ...offer, currency: 'EUR', totalCents: 1000,
        currencies: ['PLN', 'EUR'], prices: [{ currency: 'PLN', totalCents: 2460 }, { currency: 'EUR', totalCents: 1000 }] } });
    }),
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: { stripeConfigured: true, stripePublishableKey: 'pk_test_story', simulatedPaymentsEnabled: false } })),
    http.post('/api/public/checkout/session', async ({ request }) => {
      payload = await request.json();
      return HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Example refusal' } }, { status: 400 });
    }),
  );
  renderOffer();
  const currencies = await screen.findByRole('radiogroup', { name: en.checkout.currencyChoiceLabel });
  expect(within(currencies).getByRole('radio', { name: /EUR/u })).toBeChecked();
  expect(within(currencies).getAllByRole('radio')).toHaveLength(2);
  expect(requestedCurrency).toBe('EUR');
  await userEvent.click(screen.getByTestId('checkout-pay-cta'));
  await waitFor(() => expect(payload).toMatchObject({ salesLinkSlug: 'stand-offer', currency: 'EUR' }));
});

it.each([
  { count: 1, currency: 'PLN' }, { count: 2, currency: 'PLN' },
  { count: 1, currency: 'EUR' }, { count: 2, currency: 'EUR' },
])('shows currency-matched coupon history for a $count-line sales link in $currency', async ({ count, currency }) => {
  window.history.replaceState(null, '', `/offer/stand-offer?checkout=together${currency === 'PLN' ? '' : '&currency=EUR'}`);
  serve({ ...offer, lines: offer.lines.slice(0, count), currency, totalCents: 1230 * count });
  server.use(http.post('/api/public/checkout/coupon', () => HttpResponse.json({ ok: true, data: {
    breakdown: { couponId: 'coupon', code: 'SAVE', originalCents: 1230 * count, discountCents: 123 * count, finalCents: 1107 * count, lowestPriceLast30DaysCents: 1000 * count, currency }, recurringDuration: 'first_invoice',
  } })));
  renderOffer();
  await userEvent.click(await screen.findByRole('button', { name: en.checkout.couponReveal }));
  await userEvent.type(screen.getByLabelText(en.checkout.couponLabel), 'SAVE');
  await userEvent.click(screen.getByRole('button', { name: en.checkout.couponApply }));
  const expected = en.checkout.omnibusLowest({ price: formatPrice(1000 * count, currency, 'en') });
  expect(await screen.findByText((text) => text.replace(/\s/gu, ' ') === expected.replace(/\s/gu, ' '))).toBeVisible();
});

it('marks a sibling already chosen by another line as unavailable before its stock reason', async () => {
  serve({ ...offer, lines: [line, { ...line, productId: 'red', baseProductId: 'red', name: 'Red stand', variants: [] }] });
  renderOffer();
  const red = await screen.findByTestId('product-variant-red');
  expect(red).toHaveTextContent('Red · PETG · Already in the bundle');
  expect(red).toHaveClass('Mui-disabled');
  expect(red).not.toHaveAttribute('href');
});

it('keeps a sold-out current chip selected and allows a sibling switch on a one-line offer', async () => {
  server.use(http.get('/api/public/sales-links/:slug', () => HttpResponse.json({ ok: true, data: {
    ...offer, soldOut: true, lines: [{ ...line, variants: variants.map((variant) => ({ ...variant, soldOut: variant.productId !== 'white' })) }],
  } })));
  renderOffer();
  expect(await screen.findByTestId('product-variant-black')).toHaveTextContent('Black · Sold out');
  expect(screen.getByTestId('product-variant-black')).toHaveAttribute('aria-current', 'true');
  expect(screen.getByRole('button', { name: en.checkout.soldOut })).toBeDisabled();
  expect(screen.getByRole('link', { name: 'White · PLA' })).toHaveAttribute('href');
});

it('rebuilds links from effective choices, drops stale pairs and preserves campaign, coupon and test context in order', async () => {
  window.history.replaceState(null, '', '/offer/stand-offer?variant=stale.bad&code=SAVE&checkout=together&test_purchase=1&utm_source=newsletter&extra=drop');
  serve({ ...offer, lines: [{ ...line, productId: 'white', name: 'White stand' }, { ...line, baseProductId: 'guide', productId: 'guide-v2', name: 'Guide', variants: [] }] });
  renderOffer();
  const nav = await screen.findByRole('navigation', { name: 'Variant: White stand' });
  expect(within(nav).getByRole('link', { name: 'Black' })).toHaveAttribute('href', '/offer/stand-offer?utm_source=newsletter&checkout=together&code=SAVE&test_purchase=1&variant=guide.guide-v2');
});

it.each(['simulate', 'checkout', 'coupon', 'auto-coupon'] as const)('passes effective choices with the first base identity to %s', async (mode) => {
  window.history.replaceState(null, '', `/offer/stand-offer?checkout=together&variant=black.white${mode === 'auto-coupon' ? '&code=SAVE' : ''}`);
  let query: string[] = [];
  let payload: unknown;
  const path = mode === 'simulate' ? '/api/dev/simulate-purchase' : mode === 'checkout' ? '/api/public/checkout/session' : '/api/public/checkout/coupon';
  server.use(
    http.get('/api/public/sales-links/:slug', ({ request }) => {
      query = new URL(request.url).searchParams.getAll('variant');
      return HttpResponse.json({ ok: true, data: { ...offer, lines: [{ ...line, productId: 'white', name: 'White stand' }, offer.lines[1]] } });
    }),
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: { stripeConfigured: mode !== 'simulate', stripePublishableKey: mode === 'simulate' ? null : 'pk_test_story', simulatedPaymentsEnabled: mode === 'simulate' } })),
    http.post(path, async ({ request }) => {
      payload = await request.json();
      return HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Invalid sales link selection' } }, { status: 400 });
    }),
  );
  renderOffer();
  const pay = await screen.findByTestId('checkout-pay-cta');
  if (mode === 'simulate') {
    await userEvent.type(screen.getByLabelText(en.checkout.emailLabel), 'buyer@example.test');
    await userEvent.click(screen.getByRole('checkbox'));
  } else {
    expect(screen.queryByLabelText(en.checkout.emailLabel)).not.toBeInTheDocument();
  }
  expect(query).toEqual(['black.white']);
  if (mode === 'coupon') {
    await userEvent.click(screen.getByRole('button', { name: en.checkout.couponReveal }));
    await userEvent.type(screen.getByLabelText(en.checkout.couponLabel), 'SAVE');
    await userEvent.click(screen.getByRole('button', { name: en.checkout.couponApply }));
  } else if (mode !== 'auto-coupon') {
    await userEvent.click(pay);
  }
  await waitFor(() => expect(payload).toMatchObject({ productId: 'black', salesLinkSlug: 'stand-offer', variantSelections: [{ productId: 'black', variantProductId: 'white' }] }));
  expect(await screen.findByRole('alert')).toBeVisible();
});

it('drops a product-scoped coupon unlock when equal-price bundle variants change', async () => {
  const invited = { id: 'invited', label: 'Invited collection', amountCents: 0, carrier: 'other', pickupPoint: 'none' };
  let productId = 'black';
  server.use(
    http.get('/api/public/sales-links/:slug', () => HttpResponse.json({ ok: true, data: {
      ...offer, lines: [{ ...line, productId, deliveryMethod: 'shipping' }], totalCents: 1230,
    } })),
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: { stripeConfigured: true, stripePublishableKey: 'pk_test_story', simulatedPaymentsEnabled: false, shippingRates: [] } })),
    http.post('/api/public/checkout/coupon', async ({ request }) => {
      expect(await request.json()).not.toHaveProperty('variantSelections');
      return HttpResponse.json({ ok: true, data: {
        breakdown: { couponId: 'black-only', code: 'BLACK', originalCents: 1230, discountCents: 1, finalCents: 1229, lowestPriceLast30DaysCents: 1230, currency: 'PLN' },
        recurringDuration: 'first_invoice', unlockedShippingRates: [invited],
      } });
    }),
  );
  const view = renderOffer();
  await userEvent.click(await screen.findByTestId('checkout-coupon-reveal'));
  await userEvent.type(screen.getByTestId('checkout-coupon-input'), 'BLACK');
  await userEvent.click(screen.getByTestId('checkout-coupon-apply'));
  expect(await screen.findByTestId('checkout-coupon-remove')).toBeVisible();
  expect(await screen.findByRole('radio', { name: /Invited collection/u })).toBeInTheDocument();
  productId = 'white';
  await act(async () => { await view.queryClient.invalidateQueries(); });
  await waitFor(() => expect(screen.queryByRole('radio', { name: /Invited collection/u })).not.toBeInTheDocument());
  expect(screen.queryByTestId('checkout-coupon-remove')).not.toBeInTheDocument();
});

it('omits the selection payload when no line was swapped', async () => {
  let payload: unknown;
  server.use(http.post('/api/dev/simulate-purchase', async ({ request }) => {
    payload = await request.json();
    return HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Unavailable' } }, { status: 400 });
  }));
  renderOffer();
  await userEvent.type(await screen.findByLabelText(en.checkout.emailLabel), 'buyer@example.test');
  await userEvent.click(screen.getByRole('checkbox'));
  const pay = screen.getByTestId('checkout-pay-cta');
  expect(pay.textContent?.replace(/\s+/gu, ' ')).toBe(en.checkout.payIdle({ price: formatPrice(2460, 'PLN', 'en') }).replace(/\s+/gu, ' '));
  await userEvent.click(pay);
  await waitFor(() => expect(payload).toMatchObject({ productId: 'black' }));
  expect(payload).not.toHaveProperty('variantSelections');
});

it('retains all variant parameters on both cancellation retry paths', async () => {
  window.history.replaceState(null, '', '/offer/stand-offer?status=cancelled&variant=black.white&variant=guide.guide-v2');
  const first = renderOffer();
  expect(await screen.findByRole('link', { name: en.checkout.retry })).toHaveAttribute('href', '/offer/stand-offer?variant=black.white&variant=guide.guide-v2');
  first.unmount();
  window.history.replaceState(null, '', '/offer/stand-offer?status=cancelled&checkout=together&variant=black.white');
  renderOffer();
  await userEvent.click(await screen.findByRole('button', { name: en.checkout.retry }));
  expect(window.location.search).toBe('?checkout=together&variant=black.white');
  expect(await screen.findByRole('navigation', { name: 'Variant: Printed stand' })).toBeVisible();
});

it.each(['currency=', 'currency=EUR&currency=PLN'])('refuses an invalid currency on the cancelled-payment return: %s', async (query) => {
  window.history.replaceState(null, '', `/offer/stand-offer?status=cancelled&variant=black.white&${query}`);
  renderOffer();
  expect(await screen.findByText(en.checkout.invalidCurrency)).toBeVisible();
  expect(screen.queryByRole('link', { name: en.checkout.retry })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: en.checkout.retry })).not.toBeInTheDocument();
});

it('carries only the effective variant pairs when the currency is switched', async () => {
  window.history.replaceState(null, '', '/offer/stand-offer?checkout=together&variant=black.white&variant=guide.guide-v2');
  serve({ ...offer, lines: [{ ...line, productId: 'white' }, offer.lines[1]], currencies: ['PLN', 'EUR'], prices: [{ currency: 'PLN', totalCents: 2460 }, { currency: 'EUR', totalCents: 1000 }] });
  const location = window.location;
  const assign = vi.fn();
  const spy = vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...location, assign }));
  try {
    renderOffer();
    const currencies = await screen.findByRole('radiogroup', { name: en.checkout.currencyChoiceLabel });
    await userEvent.click(within(currencies).getByRole('radio', { name: /EUR/u }));
    expect(assign).not.toHaveBeenCalled();
    const url = new URL(window.location.href);
    expect(url.searchParams.getAll('variant')).toEqual(['black.white']);
    expect(url.searchParams.get('currency')).toBe('EUR');
  } finally {
    spy.mockRestore();
  }
});
