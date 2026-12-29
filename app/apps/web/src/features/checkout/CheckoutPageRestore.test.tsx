import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { CHECKOUT_MODE_CHANGED_MESSAGE, CHECKOUT_RETURN_PARAM, HOSTED_CART_PATH } from '#core/domain/index.js';

import { actions } from '../../api.js';
import { en } from '../../i18n/en.js';
import { renderWithProviders } from '../../test/render.js';
import { anonymousMe, server } from '../../test/server.js';
import { sampleBundleLines, sampleSalesLink } from '../../test/sales-link-fixtures.js';
import { CartCheckoutPage } from './CartCheckoutPage.js';
import { CheckoutPage } from './CheckoutPage.js';
import { SUBMIT_LOCKER_CHECK_WAIT_MS } from './use-locker-check.js';

const { confirm, walletConfirms, clientSecrets } = vi.hoisted(() => ({
  confirm: vi.fn(async () => ({ type: 'error', error: { code: 'paymentFailed', message: 'Card declined' } })),
  walletConfirms: new Array<() => void>(),
  clientSecrets: new Array<string>(),
}));

vi.mock('@stripe/stripe-js/pure', () => ({ loadStripe: async () => ({}) }));
vi.mock('@stripe/react-stripe-js/checkout', () => ({
  CheckoutElementsProvider: ({ children, options }: { children: React.ReactNode; options: { clientSecret: string } }) => {
    clientSecrets.push(options.clientSecret);
    return <>{children}</>;
  },
  ExpressCheckoutElement: ({ onConfirm }: { onConfirm: (event: { paymentFailed: (error: { message: string }) => void }) => void }) => {
    walletConfirms.push(() => onConfirm({ paymentFailed: vi.fn() }));
    return null;
  },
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
  salesLink: { path: '/offer/complete-bundle?checkout=together', component: () => <CheckoutPage productRef="" salesLinkSlug="complete-bundle" /> },
};

const serveOffer = (amountCents = 2500) => server.use(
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
  return showCheckout(kind, requests);
};

const openTestModeCheckout = async (kind: keyof typeof pages) => {
  const requests: unknown[] = [];
  let serverMode: 'test' | 'live' = 'test';
  serveOffer();
  server.use(
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      stripeConfigured: true, simulatedPaymentsEnabled: false, canTest: true, testConfigured: true, testEnabled: serverMode === 'test',
    } })),
    http.post('/api/public/checkout/session', async ({ request }) => {
      const body = z.object({ expectedMode: z.enum(['test', 'live']).optional() }).parse(await request.json());
      requests.push(body);
      if (body.expectedMode !== undefined && body.expectedMode !== serverMode) {
        return HttpResponse.json({ ok: false, error: { code: 'validation', message: CHECKOUT_MODE_CHANGED_MESSAGE } }, { status: 400 });
      }
      const url = `${hostedUrl}/${serverMode}`;
      serverMode = 'live';
      return HttpResponse.json({ ok: true, data: { url } });
    }),
  );
  return showCheckout(kind, requests);
};

const showCheckout = async (kind: keyof typeof pages, requests: unknown[], requestedReturn?: string) => {
  const { path: pagePath, component } = pages[kind];
  const path = requestedReturn === undefined ? pagePath : `${pagePath}${pagePath.includes('?') ? '&' : '?'}${CHECKOUT_RETURN_PARAM}=${encodeURIComponent(requestedReturn)}`;
  window.history.replaceState(null, '', path);
  const router = createRouter({ routeTree: createRootRoute({ component }), history: createMemoryHistory({ initialEntries: [path] }) });
  const view = renderWithProviders(<RouterProvider router={router} />);
  const email = await screen.findByLabelText(new RegExp(`^${en.checkout.emailLabel}`, 'u'));
  fireEvent.change(email, { target: { value: 'buyer@example.test' } });
  const assign = vi.fn();
  const location = window.location;
  vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...location, assign }));
  return { assign, email, pay: screen.getByTestId('checkout-pay-cta'), requests, view };
};

const deferred = <T,>() => {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((settle, fail) => { resolve = settle; reject = fail; });
  return { promise, resolve, reject };
};

const captureSessions = () => {
  const requests: unknown[] = [];
  const answers: { resolve: (session: Session) => void; reject: (error: Error) => void }[] = [];
  const start = (input: unknown) => {
    requests.push(input);
    const answer = deferred<Session>();
    answers.push(answer);
    return answer.promise;
  };
  vi.spyOn(actions.createCheckoutSession, 'mutationFn').mockImplementation(start);
  vi.spyOn(actions.createCartCheckoutSession, 'mutationFn').mockImplementation(start);
  return {
    requests,
    succeed: async (index: number) => act(async () => {
      answers[index]?.resolve({ url: `${hostedUrl}/${String(index + 1)}` });
    }),
    fail: async (index: number) => act(async () => { answers[index]?.reject(new Error('Try again')); }),
  };
};

const openLockerCheckout = async (kind: keyof typeof pages, simulatedPaymentsEnabled = false, requestedReturn?: string) => {
  const lookup = deferred<undefined>();
  server.use(anonymousMe());
  serveOffer();
  server.use(
    http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: {
      tenant: { slug: 'acme', name: 'Acme School' }, contentVersion: 1,
      products: [{ id: ebook, type: 'physical', deliveryMethod: 'shipping', slug: 'poster', title: 'Poster', description: '',
        coverUrl: null, priceCents: 2500, currency: 'PLN',
        prices: [{ id: 'price-poster', kind: 'one_time', interval: null, amountCents: 2500, currency: 'PLN' }] }],
    } })),
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      stripeConfigured: true, simulatedPaymentsEnabled,
      ...(requestedReturn === undefined ? {} : { checkoutReturnOrigins: [new URL(requestedReturn).origin] }),
      shippingRates: [{ id: 'locker', label: 'Parcel locker', amountCents: 500, carrier: 'inpost', pickupPoint: 'inpost_locker' }],
    } })),
    http.get('/api/public/parcel-lockers/:code', async ({ params }) => {
      await lookup.promise;
      return HttpResponse.json({ ok: true, data: {
        status: 'found', code: String(params.code), name: null, address: null, usable: true, reason: null,
      } });
    }),
  );
  const sessions = captureSessions();
  const page = await showCheckout(kind, sessions.requests, requestedReturn);
  fireEvent.change(screen.getByLabelText(en.shipping.lockerPhoneLabel), { target: { value: '500000000' } });
  fireEvent.change(screen.getByLabelText(en.shipping.lockerCodeLabel), { target: { value: 'ABC01M' } });
  return {
    ...page, sessions,
    releaseLookup: async (expectFound = true) => {
      await act(async () => { lookup.resolve(undefined); });
      if (expectFound) await waitFor(() => expect(screen.getByTestId('checkout-pickup-point-check')).toHaveTextContent(en.shipping.lockerCheckFound));
    },
  };
};

const showPage = (persisted: boolean) => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }));
const restoreFromBackForwardCache = () => act(() => { showPage(true); });
const waitForLateRequests = () => act(() => new Promise((resolve) => { setTimeout(resolve, 50); }));
const deferSessions = (requests: unknown[]) => {
  const answers: ((answer: Response) => void)[] = [];
  server.use(http.post('/api/public/checkout/session', async ({ request }) => {
    requests.push(await request.json());
    return new Promise<Response>((resolve) => { answers.push(resolve); });
  }));
  return {
    succeed: (index: number) => answers[index]?.(HttpResponse.json({ ok: true, data: { url: `${hostedUrl}/${String(index + 1)}` } })),
    fail: (index: number) => answers[index]?.(HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Try again' } }, { status: 400 })),
  };
};
const submitTwice = (pay: HTMLElement) => {
  const form = pay.closest('form');
  if (form === null) throw new Error('Checkout form is missing');
  act(() => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
};
const returnFromPayment = () => act(() => {
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
  showPage(true);
});

const openInlineSimulation = async () => {
  serveOffer();
  server.use(anonymousMe(), http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
    stripeConfigured: true, simulatedPaymentsEnabled: true, stripePublishableKey: 'pk_live_example',
  } })));
  const create = vi.spyOn(actions.createCheckoutSession, 'mutationFn')
    .mockResolvedValueOnce({ clientSecret: 'cs_live_example_secret', inlineGeneration: 1 })
    .mockResolvedValue({ clientSecret: 'cs_live_next_secret', inlineGeneration: 3 });
  const simulate = vi.spyOn(actions.simulatePurchase, 'mutationFn').mockResolvedValue({
    memberId: 'member-example', productId: ebook, alreadyOwned: false, subscriptionId: null, orderId: 'order-example', magicLink: null,
  });
  const page = await showCheckout('single', []);
  fireEvent.click(page.pay);
  await screen.findByTestId('card-fields');
  fireEvent.click(page.pay);
  await screen.findByText('Card declined');
  return { ...page, create, simulate, simulation: screen.getByRole('button', { name: /^Simulate payment/u }) };
};

describe('simulated checkout submission', () => {
  beforeEach(() => { confirm.mockClear(); walletConfirms.length = 0; clientSecrets.length = 0; });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(['payment first', 'simulation first'] as const)('keeps only the winning submission after a simulation refusal during a locker lookup: %s', async (order) => {
    const pending = deferred<never>();
    const simulate = vi.spyOn(actions.simulatePurchase, 'mutationFn').mockImplementation(() => pending.promise);
    const { pay, sessions, assign, releaseLookup, view } = await openLockerCheckout('single', true);
    const simulation = screen.getByRole('button', { name: /^Simulate payment/u });
    await act(async () => {
      if (order === 'payment first') { fireEvent.click(pay); fireEvent.click(simulation); }
      else { fireEvent.click(simulation); fireEvent.click(pay); }
    });
    if (simulate.mock.calls.length > 0) await act(async () => { pending.reject(new Error('Try again')); });
    await releaseLookup(false);
    await act(async () => { await view.queryClient.fetchQuery(actions.publicParcelLocker('ABC01M')); });
    if (sessions.requests.length > 0) await sessions.succeed(0);
    await waitFor(() => expect(pay).toBeEnabled());
    expect(simulate.mock.calls.length + sessions.requests.length).toBe(1);
    expect(simulate).toHaveBeenCalledTimes(order === 'simulation first' ? 1 : 0);
    expect(assign).toHaveBeenCalledTimes(order === 'payment first' ? 1 : 0);
  });

  it.each(['lost', 'false', 'pending'] as const)('replaces a declined card with simulation and retries with the same attempt when retirement is %s', async (outcome) => {
    const retirement = deferred<{ retired: boolean }>();
    const retire = vi.spyOn(actions.retireInlineCheckout, 'mutationFn').mockImplementation(() => retirement.promise);
    const { pay, create, simulate, simulation } = await openInlineSimulation();
    const card = screen.getByTestId('card-fields');
    const oldWallet = walletConfirms.at(-1);
    const pending = deferred<never>();
    simulate.mockImplementationOnce(() => pending.promise);
    expect(simulation).toBeEnabled();
    await act(async () => { fireEvent.click(simulation); oldWallet?.(); });
    expect(simulate).toHaveBeenCalledOnce();
    expect(retire).toHaveBeenCalledWith(expect.objectContaining({ generation: 1 }), expect.anything());
    expect(screen.queryByTestId('card-fields')).not.toBeInTheDocument();
    expect(pay).toBeDisabled();
    expect(simulation).toBeDisabled();
    expect(confirm).toHaveBeenCalledOnce();
    if (outcome === 'lost') await act(async () => { retirement.reject(new Error('Answer lost')); });
    if (outcome === 'false') await act(async () => { retirement.resolve({ retired: false }); });
    await act(async () => { pending.reject(new Error('Simulation refused')); });
    await waitFor(() => expect(pay).toBeEnabled());
    expect(simulation).toBeEnabled();
    await act(async () => { oldWallet?.(); });
    fireEvent.click(pay);
    const nextCard = await screen.findByTestId('card-fields');
    expect(nextCard).not.toBe(card);
    expect(clientSecrets).toContain('cs_live_next_secret');
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0]?.[0].inlineAttemptId).toBeTypeOf('string');
    expect(create.mock.calls[1]?.[0].inlineAttemptId).toBe(create.mock.calls[0]?.[0].inlineAttemptId);
    expect(retire.mock.calls[0]?.[0].attemptId).toBe(create.mock.calls[0]?.[0].inlineAttemptId);
    expect(confirm).toHaveBeenCalledOnce();
    if (outcome === 'pending') await act(async () => { retirement.resolve({ retired: false }); });
    fireEvent.click(simulation);
    await screen.findByText(en.checkout.accessGrantedTitle);
    await act(async () => { oldWallet?.(); });
    expect(simulate).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('card-fields')).not.toBeInTheDocument();
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('keeps Pay blocked through a price refresh while the replacing simulation and best-effort retirement are pending', async () => {
    const retirement = deferred<{ retired: boolean }>();
    vi.spyOn(actions.retireInlineCheckout, 'mutationFn').mockImplementation(() => retirement.promise);
    const { pay, create, simulate, simulation, view } = await openInlineSimulation();
    const pending = deferred<never>();
    simulate.mockImplementationOnce(() => pending.promise);
    fireEvent.click(simulation);
    await waitFor(() => expect(simulate).toHaveBeenCalledOnce());
    expect(screen.queryByTestId('card-fields')).not.toBeInTheDocument();
    serveOffer(3000);
    await act(async () => { await view.queryClient.refetchQueries({ queryKey: actions.checkoutOffer(ebook).queryKey }); });
    await waitFor(() => expect(pay).toHaveTextContent('30.00'));
    expect(pay).toBeDisabled();
    await act(async () => { retirement.reject(new Error('Answer lost')); });
    expect(pay).toBeDisabled();
    expect(simulation).toBeDisabled();
    await act(async () => { pending.reject(new Error('Simulation refused')); });
    await waitFor(() => expect(pay).toBeEnabled());
    expect(simulation).toBeEnabled();
    fireEvent.click(pay);
    await waitFor(() => expect(clientSecrets).toContain('cs_live_next_secret'));
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]?.[0].inlineAttemptId).toBe(create.mock.calls[0]?.[0].inlineAttemptId);
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('does not replace a card while its confirmation holds the synchronous lock', async () => {
    vi.spyOn(actions.retireInlineCheckout, 'mutationFn').mockResolvedValue({ retired: false });
    const { pay, simulate, simulation } = await openInlineSimulation();
    const pending = deferred<Awaited<ReturnType<typeof confirm>>>();
    confirm.mockImplementationOnce(() => pending.promise);
    fireEvent.click(pay);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    fireEvent.click(simulation);
    expect(simulate).not.toHaveBeenCalled();
    await act(async () => { pending.resolve({ type: 'error', error: { code: 'paymentFailed', message: 'Card declined' } }); });
    await waitFor(() => expect(simulation).toBeEnabled());
    fireEvent.click(simulation);
    await screen.findByText(en.checkout.accessGrantedTitle);
    expect(simulate).toHaveBeenCalledOnce();
  });

  it('clears a failed locker lookup when simulation starts', async () => {
    const { pay } = await openLockerCheckout('single', true);
    vi.spyOn(actions, 'publicParcelLocker').mockImplementationOnce(() => { throw new Error('Lookup failed'); });
    const pending = deferred<never>();
    const simulate = vi.spyOn(actions.simulatePurchase, 'mutationFn').mockImplementation(() => pending.promise);
    fireEvent.click(pay);
    await screen.findByText(en.errors.messageUnknown);
    fireEvent.click(screen.getByRole('button', { name: /^Simulate payment/u }));
    await waitFor(() => expect(simulate).toHaveBeenCalledOnce());
    expect(screen.queryByText(en.errors.messageUnknown)).not.toBeInTheDocument();
    await act(async () => { pending.reject(new Error('Simulation refused')); });
    await waitFor(() => expect(pay).toBeEnabled());
  });

  it.each(['payment first', 'simulation first'] as const)('starts one order when Pay and simulation are pressed in the same tick: %s', async (order) => {
    serveOffer();
    server.use(anonymousMe(), http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      stripeConfigured: true, simulatedPaymentsEnabled: true,
    } })));
    const sessions = captureSessions();
    const pending = deferred<never>();
    const simulate = vi.spyOn(actions.simulatePurchase, 'mutationFn').mockImplementation(() => pending.promise);
    const { pay } = await showCheckout('single', sessions.requests);
    const simulation = screen.getByRole('button', { name: /^Simulate payment/u });
    await act(async () => {
      if (order === 'payment first') { fireEvent.click(pay); fireEvent.click(simulation); }
      else { fireEvent.click(simulation); fireEvent.click(pay); }
    });
    expect(sessions.requests.length + simulate.mock.calls.length).toBe(1);
    if (order === 'payment first') await sessions.fail(0);
    else await act(async () => { pending.reject(new Error('Try again')); });
    await waitFor(() => expect(pay).toBeEnabled());
  });

  it('starts one simulated order for same-tick submissions, including a retry after failure', async () => {
    serveOffer();
    server.use(anonymousMe(), http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      stripeConfigured: false, simulatedPaymentsEnabled: true,
    } })));
    const first = deferred<never>();
    const second = deferred<never>();
    const simulate = vi.spyOn(actions.simulatePurchase, 'mutationFn')
      .mockImplementationOnce(() => first.promise).mockImplementation(() => second.promise);
    const { pay } = await showCheckout('single', []);
    await act(async () => { submitTwice(pay); });
    expect(simulate).toHaveBeenCalledOnce();
    await act(async () => { first.reject(new Error('Try again')); });
    await screen.findByRole('alert');
    await waitFor(() => expect(pay).toBeEnabled());
    await act(async () => { submitTwice(pay); });
    expect(simulate).toHaveBeenCalledTimes(2);
    await act(async () => { second.reject(new Error('Try again')); });
    await waitFor(() => expect(pay).toBeEnabled());
  });
});

describe('sales-link same-tick submission', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('starts one sales-link session for a double submit and preserves the offer on retry', async () => {
    serveOffer();
    server.use(anonymousMe(),
      http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
        stripeConfigured: true, simulatedPaymentsEnabled: true,
      } })),
      http.get('/api/public/sales-links/:slug', () => HttpResponse.json({ ok: true, data: {
        salesLink: sampleSalesLink, descriptionHtml: '',
        lines: sampleBundleLines.map((line) => ({ ...line, type: 'course', deliveryMethod: 'pickup' })),
        currency: 'PLN', totalCents: 18660, marketingConsents: [],
        tenant: { slug: 'acme', name: 'Acme School', defaultLanguage: 'en', signInNotice: { enabled: false, text: '' },
          branding: {}, socialLinks: [], legal: { termsUrl: 'https://example.test/terms', privacyUrl: 'https://example.test/privacy' },
          support: { url: null }, timezone: 'Europe/Warsaw' },
      } })),
    );
    const sessions = captureSessions();
    const { pay } = await showCheckout('salesLink', sessions.requests);
    fireEvent.click(screen.getByRole('checkbox'));
    await act(async () => { submitTwice(pay); });
    expect(sessions.requests).toHaveLength(1);
    expect(sessions.requests[0]).toMatchObject({ salesLinkSlug: 'complete-bundle', termsAccepted: true });
    await sessions.fail(0);
    await waitFor(() => expect(pay).toBeEnabled());
    await act(async () => { submitTwice(pay); });
    expect(sessions.requests).toHaveLength(2);
    expect(sessions.requests[1]).toMatchObject({ salesLinkSlug: 'complete-bundle' });
    await sessions.succeed(1);
  });
});

describe.each(['single', 'cart'] as const)('%s checkout page shown again by the browser', (kind) => {
  beforeEach(() => {
    confirm.mockClear();
    server.use(anonymousMe());
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it('starts one discounted session for a double submit and preserves the coupon on retry', async () => {
    const sessions = captureSessions();
    const { pay } = await openCheckout(kind, { url: hostedUrl });
    server.use(http.post('/api/public/checkout/coupon', () => HttpResponse.json({ ok: true, data: {
      breakdown: { couponId: 'coupon-example', code: 'SAVE', originalCents: 2500, discountCents: 250,
        finalCents: 2250, lowestPriceLast30DaysCents: 2500, currency: 'PLN' },
      recurringDuration: 'first_invoice', unlockedShippingRates: [],
    } })));
    fireEvent.click(screen.getByTestId('checkout-coupon-reveal'));
    fireEvent.change(screen.getByTestId('checkout-coupon-input'), { target: { value: 'SAVE' } });
    fireEvent.click(screen.getByTestId('checkout-coupon-apply'));
    await screen.findByTestId('checkout-coupon-breakdown');
    await waitFor(() => expect(pay).toBeEnabled());
    await act(async () => { submitTwice(pay); });
    expect(sessions.requests).toHaveLength(1);
    expect(sessions.requests[0]).toMatchObject({ couponCode: 'SAVE' });
    await sessions.fail(0);
    await waitFor(() => expect(pay).toBeEnabled());
    await act(async () => { submitTwice(pay); });
    expect(sessions.requests).toHaveLength(2);
    expect(sessions.requests[1]).toMatchObject({ couponCode: 'SAVE' });
    await sessions.succeed(1);
  });

  it.each(['email', 'locker code'] as const)('clears a thrown locker lookup error after the %s changes and permits a retry', async (field) => {
    const { pay, email, sessions, releaseLookup } = await openLockerCheckout(kind);
    vi.spyOn(actions, 'publicParcelLocker').mockImplementationOnce(() => { throw new Error('Lookup failed'); });
    fireEvent.click(pay);
    expect(await screen.findByText(en.errors.messageUnknown)).toBeVisible();
    expect(sessions.requests).toHaveLength(0);
    const changed = field === 'email' ? email : screen.getByLabelText(en.shipping.lockerCodeLabel);
    fireEvent.change(changed, { target: { value: field === 'email' ? 'updated@example.test' : 'ABC02M' } });
    await waitFor(() => expect(screen.queryByText(en.errors.messageUnknown)).not.toBeInTheDocument());
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    await releaseLookup();
    expect(sessions.requests).toHaveLength(1);
    expect(screen.queryByText(en.errors.messageUnknown)).not.toBeInTheDocument();
    await sessions.succeed(0);
  });

  it.each([
    { mode: 'hosted', session: { url: hostedUrl } },
    { mode: 'free', session: { url: hostedUrl, free: true } },
    { mode: 'inline', session: inlineSession },
  ])('starts one $mode session for same-tick submissions before and after an error', async ({ session }) => {
    const sessions = captureSessions();
    const { pay } = await openCheckout(kind, session);
    await act(async () => { submitTwice(pay); });
    expect(sessions.requests).toHaveLength(1);
    await sessions.fail(0);
    await waitFor(() => expect(pay).toBeEnabled());
    await act(async () => { submitTwice(pay); });
    expect(sessions.requests).toHaveLength(2);
    await sessions.fail(1);
    await waitFor(() => expect(pay).toBeEnabled());
  });

  it('keeps one locker retry and the newest changed-email session across payment returns', async () => {
    const { pay, email, assign, requests, sessions, releaseLookup } = await openLockerCheckout(kind);
    await waitFor(() => expect(pay).toBeEnabled());
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(pay);
    act(() => { vi.advanceTimersByTime(SUBMIT_LOCKER_CHECK_WAIT_MS); });
    vi.useRealTimers();
    await waitFor(() => expect(requests).toHaveLength(1));
    await sessions.fail(0);
    await screen.findByRole('alert');
    await waitFor(() => expect(pay).toBeEnabled());

    submitTwice(pay);
    await releaseLookup();
    const retryCount = requests.length;
    await sessions.succeed(retryCount - 1);
    await waitFor(() => expect(assign).toHaveBeenCalledOnce());
    returnFromPayment();
    fireEvent.change(email, { target: { value: 'updated@example.test' } });
    fireEvent.click(pay);
    await waitFor(() => expect(requests).toHaveLength(retryCount + 1));
    expect(requests.at(-1)).toMatchObject({ email: 'updated@example.test' });
    if (retryCount > 2) {
      await sessions.succeed(1);
      returnFromPayment();
    }
    await sessions.succeed(retryCount);

    expect(assign.mock.calls).toEqual([[`${hostedUrl}/2`], [`${hostedUrl}/3`]]);
    expect(requests).toHaveLength(3);
  });

  it.each(['email', 'locker code'] as const)('leaves Pay usable when the %s changes during a locker hold', async (field) => {
    const { pay, email, requests, sessions, releaseLookup } = await openLockerCheckout(kind);
    fireEvent.click(pay);
    await waitFor(() => expect(pay).toBeDisabled());
    const changed = field === 'email' ? email : screen.getByLabelText(en.shipping.lockerCodeLabel);
    fireEvent.change(changed, { target: { value: field === 'email' ? 'updated@example.test' : 'ABC02M' } });
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    await releaseLookup();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject(field === 'email' ? { email: 'updated@example.test' }
      : { shipping: { pickupPoint: { code: 'ABC02M' } } });
    await sessions.fail(0);
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    await waitFor(() => expect(requests).toHaveLength(2));
    await sessions.succeed(1);
  });

  it('abandons a held submission when a price refresh changes the payable order', async () => {
    const { pay, sessions, releaseLookup, view } = await openLockerCheckout(kind);
    fireEvent.click(pay);
    await waitFor(() => expect(pay).toBeDisabled());
    server.use(http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: {
      tenant: { slug: 'acme', name: 'Acme School' }, contentVersion: 2,
      products: [{ id: ebook, type: 'physical', deliveryMethod: 'shipping', slug: 'poster', title: 'Poster', description: '',
        coverUrl: null, priceCents: 3000, currency: 'PLN',
        prices: [{ id: 'price-poster', kind: 'one_time', interval: null, amountCents: 3000, currency: 'PLN' }] }],
    } })));
    await act(async () => { await view.queryClient.refetchQueries({ queryKey: actions.checkoutOffer(ebook).queryKey }); });
    await waitFor(() => expect(pay).toHaveTextContent('35.00'));
    await releaseLookup();

    expect(sessions.requests).toHaveLength(0);
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    await waitFor(() => expect(sessions.requests).toHaveLength(1));
    await sessions.succeed(0);
  });

  it.each(['after the lookup', 'before the lookup'] as const)('ends a locker hold on pagehide and accepts a new press %s after restore', async (press) => {
    const { pay, sessions, releaseLookup } = await openLockerCheckout(kind);
    fireEvent.click(pay);
    await waitFor(() => expect(pay).toBeDisabled());
    returnFromPayment();
    if (press === 'before the lookup') {
      await waitFor(() => expect(pay).toBeEnabled());
      fireEvent.click(pay);
    }
    await releaseLookup();
    expect(sessions.requests).toHaveLength(press === 'before the lookup' ? 1 : 0);
    if (press === 'after the lookup') {
      await waitFor(() => expect(pay).toBeEnabled());
      fireEvent.click(pay);
    }
    await waitFor(() => expect(sessions.requests).toHaveLength(1));
    await sessions.fail(0);
    await waitFor(() => expect(pay).toBeEnabled());
  });

  it.each(['configuration', 'offer'] as const)('abandons the hold after a failed %s refresh and accepts a new press after recovery', async (query) => {
    const { pay, sessions, releaseLookup, view } = await openLockerCheckout(kind);
    fireEvent.click(pay);
    await waitFor(() => expect(pay).toBeDisabled());
    const path = query === 'configuration' ? '/api/public/payment-config' : '/api/public/offer';
    server.use(http.get(path, () => HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Refresh refused' } }, { status: 500 })));
    const queryKey = query === 'configuration' ? actions.publicPaymentConfig.queryKey : actions.checkoutOffer(ebook).queryKey;
    const cached = view.queryClient.getQueryData(queryKey);
    await act(async () => { await view.queryClient.refetchQueries({ queryKey }); });
    await waitFor(() => expect(screen.queryByTestId('checkout-pay-cta')).toBeNull());
    await releaseLookup(false);
    expect(sessions.requests).toHaveLength(0);
    server.use(http.get(path, () => HttpResponse.json({ ok: true, data: cached })));
    await act(async () => { await view.queryClient.refetchQueries({ queryKey }); });
    const recoveredPay = await screen.findByTestId('checkout-pay-cta');
    await waitFor(() => expect(recoveredPay).toBeEnabled());
    fireEvent.click(recoveredPay);
    await waitFor(() => expect(sessions.requests).toHaveLength(1));
    await sessions.fail(0);
    await waitFor(() => expect(recoveredPay).toBeEnabled());
  });

  it('abandons a locker hold when a return origin is removed and submits the current request on a new press', async () => {
    const { pay, sessions, releaseLookup, view } = await openLockerCheckout(kind, false, 'https://shop.example.test/cart');
    expect(screen.getByRole('link', { name: en.checkout.backToShop })).toHaveAttribute('href', 'https://shop.example.test/cart');
    fireEvent.click(pay);
    await waitFor(() => expect(pay).toBeDisabled());
    act(() => { view.queryClient.setQueryData(actions.publicPaymentConfig.queryKey, {
      ...view.queryClient.getQueryData(actions.publicPaymentConfig.queryKey), checkoutReturnOrigins: [],
    }); });
    await waitFor(() => expect(screen.queryByRole('link', { name: en.checkout.backToShop })).toBeNull());
    await releaseLookup();
    expect(sessions.requests).toHaveLength(0);
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    await waitFor(() => expect(sessions.requests).toHaveLength(1));
    expect(sessions.requests[0]).not.toHaveProperty('returnUrl');
    await sessions.fail(0);
    await waitFor(() => expect(pay).toBeEnabled());
  });

  it.each(['sold out', 'payment unavailable'] as const)('does not start a session when checkout becomes %s during the locker hold', async (change) => {
    const { pay, sessions, releaseLookup, view } = await openLockerCheckout(kind);
    fireEvent.click(pay);
    await waitFor(() => expect(pay).toBeDisabled());
    if (change === 'sold out') {
      server.use(http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: {
        tenant: { slug: 'acme', name: 'Acme School' }, contentVersion: 2,
        products: [{ id: ebook, type: 'physical', deliveryMethod: 'shipping', slug: 'poster', title: 'Poster', description: '',
          coverUrl: null, priceCents: 2500, currency: 'PLN', stock: { tracked: true, soldOut: true, low: true, available: 0 }, maxQuantity: 0,
          prices: [{ id: 'price-poster', kind: 'one_time', interval: null, amountCents: 2500, currency: 'PLN' }] }],
      } })));
      await act(async () => { await view.queryClient.refetchQueries({ queryKey: actions.checkoutOffer(ebook).queryKey }); });
      if (kind === 'cart') await waitFor(() => expect(screen.getByTestId('checkout-pay-reason')).toHaveTextContent(en.checkout.cartPayBlockedLines));
      else await waitFor(() => expect(pay).toHaveTextContent(en.checkout.soldOut));
    } else {
      server.use(http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
        stripeConfigured: false, simulatedPaymentsEnabled: false,
        shippingRates: [{ id: 'locker', label: 'Parcel locker', amountCents: 500, carrier: 'inpost', pickupPoint: 'inpost_locker' }],
      } })));
      await act(async () => { await view.queryClient.refetchQueries({ queryKey: actions.publicPaymentConfig.queryKey }); });
    }
    await releaseLookup(false);
    expect(pay).toBeDisabled();
    expect(sessions.requests).toHaveLength(0);
  });

  it('ignores an older successful session after the form and mutation are reset', async () => {
    const sessions = captureSessions();
    const { pay, email, assign, view } = await openCheckout(kind, { url: hostedUrl });
    let resetSession: () => void = () => undefined;
    const unsubscribe = view.queryClient.getMutationCache().subscribe((event) => {
      if (event.type === 'observerAdded') resetSession = () => { event.observer.reset(); };
    });
    fireEvent.click(pay);
    await waitFor(() => expect(sessions.requests).toHaveLength(1));
    unsubscribe();
    fireEvent.change(email, { target: { value: 'updated@example.test' } });
    act(resetSession);
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    await waitFor(() => expect(sessions.requests).toHaveLength(2));
    await sessions.succeed(0);
    expect(assign).not.toHaveBeenCalled();
    await sessions.succeed(1);
    expect(assign.mock.calls).toEqual([[`${hostedUrl}/2`]]);
    await waitFor(() => expect(pay).toBeEnabled());
    returnFromPayment();
    fireEvent.click(pay);
    await waitFor(() => expect(sessions.requests).toHaveLength(3));
    await sessions.succeed(2);
    expect(assign.mock.calls).toEqual([[`${hostedUrl}/2`], [`${hostedUrl}/3`]]);
  });

  it('known defect: starts a new session when the buyer returns from the payment page and pays again', async () => {
    const { assign, pay, requests } = await openCheckout(kind, { url: hostedUrl });
    fireEvent.click(pay);
    await waitFor(() => expect(assign.mock.calls).toEqual([[hostedUrl]]));

    restoreFromBackForwardCache();
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);

    await waitFor(() => expect(assign.mock.calls).toEqual([[hostedUrl], [hostedUrl]]));
    expect(requests).toHaveLength(2);
  });

  it('creates one session for fast presses and resumes only that session after its answer', async () => {
    const sessions = captureSessions();
    const { assign, pay } = await openCheckout(kind, { url: hostedUrl });
    await act(async () => { submitTwice(pay); });
    expect(sessions.requests).toHaveLength(1);
    expect(assign).not.toHaveBeenCalled();
    await sessions.succeed(0);
    expect(assign.mock.calls).toEqual([[`${hostedUrl}/1`]]);

    await act(async () => { submitTwice(pay); });

    expect(sessions.requests).toHaveLength(1);
    expect(assign.mock.calls).toEqual([[`${hostedUrl}/1`], [`${hostedUrl}/1`], [`${hostedUrl}/1`]]);
  });

  it('starts one retry for two same-tick submissions after an error without changing the form', async () => {
    const { pay, requests, assign } = await openCheckout(kind, { url: hostedUrl });
    const answers = deferSessions(requests);
    fireEvent.click(pay);
    await waitFor(() => expect(requests).toHaveLength(1));
    answers.fail(0);
    await screen.findByRole('alert');
    await waitFor(() => expect(pay).toBeEnabled());

    submitTwice(pay);
    await waitForLateRequests();
    const retryCount = requests.length;
    for (let index = 1; index < retryCount; index += 1) answers.succeed(index);
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(retryCount).toBe(2);
  });

  it('keeps the changed-email request usable after retries resolve out of order across returns', async () => {
    const { pay, email, requests, assign } = await openCheckout(kind, { url: hostedUrl });
    const answers = deferSessions(requests);
    fireEvent.click(pay);
    await waitFor(() => expect(requests).toHaveLength(1));
    answers.fail(0);
    await screen.findByRole('alert');
    await waitFor(() => expect(pay).toBeEnabled());
    submitTwice(pay);
    await waitForLateRequests();
    const retryCount = requests.length;
    answers.succeed(retryCount - 1);
    await waitFor(() => expect(assign).toHaveBeenCalledOnce());
    returnFromPayment();
    fireEvent.change(email, { target: { value: 'updated@example.test' } });
    fireEvent.click(pay);
    await waitFor(() => expect(requests).toHaveLength(retryCount + 1));
    expect(requests.at(-1)).toMatchObject({ email: 'updated@example.test' });
    if (retryCount > 2) {
      answers.succeed(1);
      await waitForLateRequests();
      returnFromPayment();
    }
    answers.succeed(retryCount);
    await waitForLateRequests();

    expect(assign).toHaveBeenLastCalledWith(`${hostedUrl}/${String(retryCount + 1)}`);
  });

  it('does not unlock a newer request when an older changed-form request fails', async () => {
    const { pay, email, requests, assign, view } = await openCheckout(kind, { url: hostedUrl });
    const answers = deferSessions(requests);
    let resetSession: () => void = () => undefined;
    const unsubscribe = view.queryClient.getMutationCache().subscribe((event) => {
      if (event.type === 'observerAdded') resetSession = () => { event.observer.reset(); };
    });
    fireEvent.click(pay);
    await waitFor(() => expect(requests).toHaveLength(1));
    unsubscribe();
    fireEvent.change(email, { target: { value: 'updated@example.test' } });
    act(resetSession);
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[0]).toMatchObject({ email: 'buyer@example.test' });
    expect(requests[1]).toMatchObject({ email: 'updated@example.test' });
    answers.fail(0);
    await waitForLateRequests();
    const form = pay.closest('form');
    if (form === null) throw new Error('Checkout form is missing');
    fireEvent.submit(form);
    await waitForLateRequests();
    expect(requests).toHaveLength(2);
    answers.succeed(1);
    await waitFor(() => expect(assign).toHaveBeenLastCalledWith(`${hostedUrl}/2`));
    fireEvent.click(pay);
    await waitForLateRequests();
    expect(requests).toHaveLength(2);
  });

  it('ignores a failed request after unmount while a new checkout is in flight', async () => {
    const first = await openCheckout(kind, { url: hostedUrl });
    const answers = deferSessions(first.requests);
    fireEvent.click(first.pay);
    await waitFor(() => expect(first.requests).toHaveLength(1));
    first.view.unmount();
    vi.restoreAllMocks();
    const second = await openCheckout(kind, { url: hostedUrl });
    const secondAnswers = deferSessions(second.requests);
    fireEvent.click(second.pay);
    await waitFor(() => expect(second.requests).toHaveLength(1));
    answers.fail(0);
    await waitForLateRequests();
    secondAnswers.succeed(0);
    await waitFor(() => expect(second.assign).toHaveBeenCalledOnce());
    fireEvent.click(second.pay);
    await waitForLateRequests();
    expect(second.requests).toHaveLength(1);
    expect(first.assign).not.toHaveBeenCalled();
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
    await waitFor(() => expect(assign.mock.calls).toEqual([[hostedUrl], [hostedUrl]]));
    expect(requests).toHaveLength(1);

    restoreFromBackForwardCache();
    fireEvent.click(pay);
    await waitFor(() => expect(assign.mock.calls).toEqual([[hostedUrl], [hostedUrl], [hostedUrl]]));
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

  it('keeps a submitted free order instead of a payable form after a restore', async () => {
    const completionUrl = `https://checkout.example.test/checkout/${ebook}?status=success&session_id=free_example`;
    const { assign, pay, requests } = await openCheckout(kind, { url: completionUrl, free: true });
    fireEvent.click(pay);
    await waitFor(() => expect(assign.mock.calls).toEqual([[completionUrl]]));
    restoreFromBackForwardCache();

    expect(screen.queryByTestId('checkout-pay-cta')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Order submitted' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'View order status' })).toHaveAttribute('href', completionUrl);
    expect(requests).toHaveLength(1);
  });

  it('resumes the returned hosted session when navigation was stopped without creating another', async () => {
    const sessions = captureSessions();
    const { assign, pay } = await openCheckout(kind, { url: hostedUrl });
    fireEvent.click(pay);
    await waitFor(() => expect(sessions.requests).toHaveLength(1));
    await sessions.succeed(0);
    expect(assign.mock.calls).toEqual([[`${hostedUrl}/1`]]);

    await act(async () => { fireEvent.click(pay); });

    expect(assign.mock.calls).toEqual([[`${hostedUrl}/1`], [`${hostedUrl}/1`]]);
    expect(pay).toHaveTextContent('Continue to payment');
    expect(sessions.requests).toHaveLength(1);
  });

  it('ignores a successful payment-session answer after the page unmounts', async () => {
    const sessions = captureSessions();
    const { assign, pay, view } = await openCheckout(kind, { url: hostedUrl });
    fireEvent.click(pay);
    await waitFor(() => expect(sessions.requests).toHaveLength(1));
    view.unmount();
    await sessions.succeed(0);

    expect(assign).not.toHaveBeenCalled();
    expect(sessions.requests).toHaveLength(1);
  });

  it('refuses a live session after the return from a test payment page and then shows the live mode', async () => {
    const { assign, pay, requests } = await openTestModeCheckout(kind);
    fireEvent.click(pay);
    await waitFor(() => expect(assign.mock.calls).toEqual([[`${hostedUrl}/test`]]));

    restoreFromBackForwardCache();
    await waitFor(() => expect(pay).toBeEnabled());
    expect(screen.getByTestId('checkout-test-mode-hint')).toBeVisible();
    fireEvent.click(pay);

    expect(await screen.findByText(en.checkout.modeChanged)).toBeVisible();
    expect(requests).toEqual([{ expectedMode: 'test' }, { expectedMode: 'test' }]);
    expect(assign).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByTestId('checkout-test-mode-hint')).toBeNull());
    await waitFor(() => expect(pay).toBeEnabled());
    fireEvent.click(pay);

    await waitFor(() => expect(assign.mock.calls).toEqual([[`${hostedUrl}/test`], [`${hostedUrl}/live`]]));
    expect(requests[2]).toEqual({ expectedMode: 'live' });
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

describe('cart checkout readiness', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('abandons a locker hold while a mode change is pending without changing the payable request', async () => {
    const modeChange = deferred<never>();
    const changeMode = vi.spyOn(actions.stripeTestSession, 'mutationFn').mockImplementation(() => modeChange.promise);
    const { pay, sessions, releaseLookup, view } = await openLockerCheckout('cart');
    act(() => { view.queryClient.setQueryData(actions.publicPaymentConfig.queryKey, {
      ...view.queryClient.getQueryData(actions.publicPaymentConfig.queryKey), canTest: true, testConfigured: true,
    }); });
    fireEvent.click(pay);
    await waitFor(() => expect(pay).toBeDisabled());
    const toggle = (await screen.findByTestId('checkout-test-mode-switch')).querySelector('input');
    if (toggle === null) throw new Error('Checkout mode toggle is missing');
    fireEvent.click(toggle);
    await waitFor(() => expect(changeMode).toHaveBeenCalledOnce());
    await releaseLookup();
    expect(sessions.requests).toHaveLength(0);
    expect(pay).toBeDisabled();
    await act(async () => { modeChange.reject(new Error('Mode change refused')); });
    await waitFor(() => expect(pay).toBeEnabled());
    expect(sessions.requests).toHaveLength(0);
  });

  it('abandons a cart locker hold when same-tick coupon validation becomes pending without changing the request key', async () => {
    const coupon = deferred<never>();
    const validate = vi.spyOn(actions.validateCartCouponForCheckout, 'mutationFn').mockImplementation(() => coupon.promise);
    const { pay, sessions, releaseLookup } = await openLockerCheckout('cart');
    fireEvent.click(screen.getByTestId('checkout-coupon-reveal'));
    fireEvent.change(screen.getByTestId('checkout-coupon-input'), { target: { value: 'SAVE' } });
    const apply = screen.getByTestId('checkout-coupon-apply');
    const form = pay.closest('form');
    if (form === null) throw new Error('Checkout form is missing');
    act(() => { fireEvent.submit(form); fireEvent.click(apply); });
    await waitFor(() => expect(validate).toHaveBeenCalledOnce());
    await releaseLookup();
    expect(sessions.requests).toHaveLength(0);
    expect(pay).toBeDisabled();
    await act(async () => { coupon.reject(new Error('Coupon refused')); });
    await waitFor(() => expect(pay).toBeEnabled());
    expect(sessions.requests).toHaveLength(0);
    fireEvent.click(pay);
    await waitFor(() => expect(sessions.requests).toHaveLength(1));
    await sessions.fail(0);
  });
});
