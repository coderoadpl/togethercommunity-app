import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HOSTED_CART_PATH } from '#core/domain/index.js';

import { en } from '../../i18n/en.js';
import { renderWithProviders } from '../../test/render.js';
import { anonymousMe, server } from '../../test/server.js';
import { CartCheckoutPage } from './CartCheckoutPage.js';
import { CheckoutPage } from './CheckoutPage.js';

const { confirm } = vi.hoisted(() => ({
  confirm: vi.fn(async () => ({ type: 'error', error: { code: 'paymentFailed', message: 'Card declined' } })),
}));

vi.mock('@stripe/stripe-js/pure', () => ({ loadStripe: async () => ({}) }));
vi.mock('@stripe/react-stripe-js/checkout', () => ({
  CheckoutElementsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ExpressCheckoutElement: () => null,
  PaymentElement: () => <div data-testid="card-fields" />,
  useCheckoutElements: () => ({ type: 'success', checkout: {
    id: 'cs_live_example', livemode: true, canConfirm: true, confirm,
    currency: 'pln', total: { total: { amount: 'PLN 25.00', minorUnitsAmount: 2500 } },
  } }),
}));

const ebook = '00000000-0000-4000-8000-0000000000a2';
const hostedUrl = 'https://checkout.example.test/hosted';
const pages = {
  single: { path: `/checkout/${ebook}`, component: () => <CheckoutPage productRef={ebook} /> },
  cart: { path: `${HOSTED_CART_PATH}?lines=${ebook}.1`, component: CartCheckoutPage },
};

const serveOffer = (amountCents: number) => server.use(
  http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: {
    tenant: { slug: 'acme', name: 'Acme School' }, contentVersion: 1,
    products: [{
      id: ebook, type: 'digital_download', deliveryMethod: 'pickup', slug: 'ebook', title: 'E-book', description: '', coverUrl: null,
      priceCents: amountCents, currency: 'PLN', marketingConsents: [],
      prices: [{ id: 'price-ebook', kind: 'one_time', interval: null, amountCents, currency: 'PLN' }],
    }],
  } })),
);

type Session = { url: string; free?: boolean } | { clientSecret: string; inlineGeneration: number };
const inlineSession: Session = { clientSecret: 'cs_live_example_secret', inlineGeneration: 1 };

const openCheckout = async (kind: keyof typeof pages, ...sessions: [Session, ...Session[]]) => {
  const requests: unknown[] = [];
  serveOffer(sessions.some((session) => 'free' in session && session.free === true) ? 0 : 2500);
  server.use(
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      stripeConfigured: true, simulatedPaymentsEnabled: false,
      ...(sessions.some((session) => 'clientSecret' in session) ? { stripePublishableKey: 'pk_live_example' } : {}),
    } })),
    http.post('/api/public/checkout/session', async ({ request }) => {
      requests.push(await request.json());
      return HttpResponse.json({ ok: true, data: sessions[requests.length - 1] ?? sessions.at(-1) });
    }),
  );
  const { path, component } = pages[kind];
  window.history.replaceState(null, '', path);
  const router = createRouter({ routeTree: createRootRoute({ component }), history: createMemoryHistory({ initialEntries: [path] }) });
  renderWithProviders(<RouterProvider router={router} />);
  const email = await screen.findByLabelText(new RegExp(`^${en.checkout.emailLabel}`, 'u'));
  fireEvent.change(email, { target: { value: 'buyer@example.test' } });
  const assign = vi.fn();
  const location = window.location;
  vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...location, assign }));
  return { assign, email, pay: screen.getByTestId('checkout-pay-cta'), requests };
};

const showPage = (persisted: boolean) => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }));
const restoreFromBackForwardCache = () => act(() => { showPage(true); });
const waitForLateRequests = () => act(() => new Promise((resolve) => { setTimeout(resolve, 50); }));

describe.each(['single', 'cart'] as const)('%s checkout page shown again by the browser', (kind) => {
  beforeEach(() => {
    confirm.mockClear();
    server.use(anonymousMe());
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('starts a new session when the buyer returns from the payment page and pays again', async () => {
    const { assign, pay, requests } = await openCheckout(kind, { url: hostedUrl });
    fireEvent.click(pay);
    await waitFor(() => expect(assign.mock.calls).toEqual([[hostedUrl]]));

    restoreFromBackForwardCache();
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);

    await waitFor(() => expect(assign.mock.calls).toEqual([[hostedUrl], [hostedUrl]]));
    expect(requests).toHaveLength(2);
  });

  it('creates one session for fast presses, before and after the redirect answer, until the page is left', async () => {
    const { assign, pay, requests } = await openCheckout(kind, { url: hostedUrl });
    fireEvent.click(pay);
    fireEvent.click(pay);
    await waitFor(() => expect(assign).toHaveBeenCalledOnce());
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    await waitForLateRequests();

    expect(requests).toHaveLength(1);
    expect(assign).toHaveBeenCalledOnce();
  });

  it('creates one session for two fast presses after the return', async () => {
    const { assign, pay, requests } = await openCheckout(kind, { url: hostedUrl });
    fireEvent.click(pay);
    await waitFor(() => expect(assign).toHaveBeenCalledOnce());
    restoreFromBackForwardCache();
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    fireEvent.click(pay);
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
    await waitForLateRequests();

    expect(requests).toHaveLength(2);
  });

  it('starts a new session when the page is shown again before the redirect answer is rendered', async () => {
    const { assign, pay, requests } = await openCheckout(kind, { url: hostedUrl });
    assign.mockImplementationOnce(() => { showPage(true); });
    fireEvent.click(pay);
    fireEvent.click(pay);
    await waitFor(() => expect(assign).toHaveBeenCalledOnce());
    await waitFor(() => expect(pay).toBeEnabled());
    expect(requests).toHaveLength(1);
    fireEvent.click(pay);

    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
    expect(requests).toHaveLength(2);
  });

  it('keeps one session when the page is shown without a restore, and a later restore still allows a new one', async () => {
    const { assign, pay, requests } = await openCheckout(kind, { url: hostedUrl });
    fireEvent.click(pay);
    await waitFor(() => expect(assign).toHaveBeenCalledOnce());
    await waitFor(() => expect(pay).toBeEnabled());
    act(() => { showPage(false); });
    fireEvent.click(pay);
    await waitForLateRequests();
    expect(requests).toHaveLength(1);

    restoreFromBackForwardCache();
    fireEvent.click(pay);
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
    expect(requests).toHaveLength(2);
  });

  it('does not rearm an in-flight request after the return record has been consumed', async () => {
    const { assign, pay, requests } = await openCheckout(kind, { url: hostedUrl });
    fireEvent.click(pay);
    await waitFor(() => expect(assign).toHaveBeenCalledOnce());
    restoreFromBackForwardCache();
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.post('/api/public/checkout/session', async ({ request }) => {
      requests.push(await request.json());
      await pending;
      return HttpResponse.json({ ok: true, data: { url: hostedUrl } });
    }));
    fireEvent.click(pay);
    await waitFor(() => expect(requests).toHaveLength(2));
    restoreFromBackForwardCache();
    fireEvent.click(pay);
    await waitForLateRequests();

    expect(requests).toHaveLength(2);
    release();
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
  });

  it('keeps the existing free-order redirect behavior after a restore', async () => {
    const completionUrl = `https://checkout.example.test/checkout/${ebook}?status=success`;
    const { assign, pay, requests } = await openCheckout(kind, { url: completionUrl, free: true });
    fireEvent.click(pay);
    await waitFor(() => expect(assign.mock.calls).toEqual([[completionUrl]]));
    restoreFromBackForwardCache();
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    await waitForLateRequests();

    expect(requests).toHaveLength(1);
    expect(assign).toHaveBeenCalledOnce();
  });

  it('keeps an inline payment form opened after a redirect that never left the page', async () => {
    const { assign, email, pay, requests } = await openCheckout(kind, { url: hostedUrl }, inlineSession);
    fireEvent.click(pay);
    await waitFor(() => expect(assign).toHaveBeenCalledOnce());
    fireEvent.change(email, { target: { value: 'second-buyer@example.test' } });
    fireEvent.click(pay);
    const card = await screen.findByTestId('card-fields');

    restoreFromBackForwardCache();
    fireEvent.click(pay);

    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(screen.getByTestId('card-fields')).toBe(card);
    expect(requests).toHaveLength(2);
  });

  it('keeps the open inline payment form and its session', async () => {
    const { pay, requests } = await openCheckout(kind, inlineSession);
    fireEvent.click(pay);
    const card = await screen.findByTestId('card-fields');

    restoreFromBackForwardCache();
    fireEvent.click(pay);

    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(screen.getByTestId('card-fields')).toBe(card);
    expect(requests).toHaveLength(1);
  });
});
