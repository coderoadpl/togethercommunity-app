import { act, screen, within } from '@testing-library/react';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { en } from '../../i18n/en.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { CheckoutPage } from './CheckoutPage.js';

const renderReturn = async (query: string) => {
  window.history.replaceState(null, '', `/checkout/course-1?status=success${query}`);
  const root = createRootRoute({ component: () => <CheckoutPage productRef="course-1" /> });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: [`/checkout/course-1?status=success${query}`] }),
  });
  const rendered = renderWithProviders(<RouterProvider router={router} />);
  await act(async () => {
    await router.load();
    await vi.advanceTimersByTimeAsync(1);
  });
  return rendered;
};

const offerWithSupport = (url: string | null) =>
  http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: {
    tenant: { slug: 'acme', name: 'Acme School', support: { url } }, contentVersion: 1, products: [],
  } }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it.each([
  ['cs_test_example', undefined, true],
  ['cs_live_example', undefined, false],
  ['cs_test_example', 'live', false],
  ['cs_live_example', 'test', true],
] as const)('uses the accepted session %s only when confirmed mode is %s', async (sessionId, mode, testNotice) => {
  server.use(http.get('/api/public/checkout/session-status', ({ request }) => {
    expect(new URL(request.url).searchParams.get('session_id')).toBe(sessionId);
    return HttpResponse.json({ ok: true, data: { status: 'paid', ...(mode === undefined ? {} : { mode }) } });
  }));
  await renderReturn(`&session_id=${sessionId}&test_purchase=${testNotice ? '0' : '1'}`);
  expect(screen.getByRole('heading', { name: en.checkout.successTitle })).toBeVisible();
  if (testNotice) {
    expect(screen.getByText(en.checkout.testPurchaseBody)).toBeVisible();
    expect(screen.queryByText(en.checkout.successBody)).toBeNull();
  } else {
    expect(screen.getByText(en.checkout.successBody)).toBeVisible();
    expect(screen.queryByText(en.checkout.testPurchaseBody)).toBeNull();
  }
});

it('does not claim that a missing-session order was sent', async () => {
  await renderReturn('');
  expect(screen.getByRole('heading', { name: 'We could not confirm your order' })).toBeVisible();
});

it('shows the pending card before the first status response', async () => {
  let resolveResponse: (response: Response) => void = () => undefined;
  const response = new Promise<Response>((resolve) => { resolveResponse = resolve; });
  server.use(http.get('/api/public/checkout/session-status', () => response));
  await renderReturn('&session_id=cs_live_example');

  expect(screen.getByRole('heading', { name: en.checkout.successPendingTitle })).toBeVisible();
  expect(screen.getByText(en.checkout.successPendingEyebrow)).toBeVisible();
  expect(screen.queryByText(en.checkout.successPaidEyebrow)).toBeNull();
  expect(screen.getByText(en.checkout.successPendingBody)).toBeVisible();
  expect(screen.getByRole('progressbar', { name: en.checkout.successPendingTitle })).toBeVisible();
  await act(async () => {
    resolveResponse(HttpResponse.json({ ok: true, data: { status: 'paid' } }));
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(within(screen.getByRole('status')).getByRole('heading', { name: en.checkout.successTitle })).toBeVisible();
  expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
});

it('renders pending immediately, follows confirmation, and stops polling once paid', async () => {
  let requests = 0;
  let paid = false;
  server.use(http.get('/api/public/checkout/session-status', ({ request }) => {
    expect(new URL(request.url).searchParams.get('session_id')).toBe('cs_live_example');
    requests += 1;
    return HttpResponse.json({ ok: true, data: { status: paid ? 'paid' : 'pending' } });
  }));
  await renderReturn('&session_id=cs_live_example');

  expect(screen.getByRole('heading', { name: en.checkout.successPendingTitle })).toBeVisible();
  expect(screen.getByText(en.checkout.successPendingBody)).toBeVisible();
  expect(screen.getByRole('progressbar', { name: en.checkout.successPendingTitle })).toBeVisible();
  expect(screen.getByRole('link', { name: en.checkout.goToLogin })).toHaveClass('MuiButton-text');
  expect(requests).toBe(1);
  paid = true;
  await act(() => vi.advanceTimersByTimeAsync(3001));

  expect(screen.getByRole('heading', { name: en.checkout.successTitle })).toBeVisible();
  expect(screen.getByText(en.checkout.successPaidEyebrow)).toBeVisible();
  expect(screen.getByText(en.checkout.successBody)).toBeVisible();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.getByRole('link', { name: en.checkout.goToLogin })).toHaveClass('MuiButton-contained');
  expect(requests).toBe(2);
  await act(() => vi.advanceTimersByTimeAsync(180_000));
  expect(requests).toBe(2);
  expect(screen.queryByText(en.checkout.successPendingTimeout)).toBeNull();
});

it('gives the timed-out card its own title and a check-again action that restarts polling', async () => {
  let requests = 0;
  let paid = false;
  server.use(offerWithSupport(null), http.get('/api/public/checkout/session-status', () => {
    requests += 1;
    return HttpResponse.json({ ok: true, data: { status: paid ? 'paid' : 'pending' } });
  }));
  await renderReturn('&session_id=cs_test_example');
  expect(screen.getByText(en.checkout.successPendingBody)).toBeVisible();

  await act(() => vi.advanceTimersByTimeAsync(179_998));
  expect(screen.queryByText(en.checkout.successPendingTimeout)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByRole('heading', { name: en.checkout.successTimedOutTitle })).toBeVisible();
  expect(screen.getByText(en.checkout.successPendingEyebrow)).toBeVisible();
  expect(screen.getByText(en.checkout.successPendingTimeout)).toBeVisible();
  expect(screen.queryByText(en.checkout.successPendingContact)).toBeNull();
  expect(screen.queryByRole('link', { name: en.checkout.contactSeller })).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
  const requestsAtTimeout = requests;
  expect(requestsAtTimeout).toBeGreaterThan(1);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(requests).toBe(requestsAtTimeout);

  paid = true;
  await act(async () => {
    screen.getByRole('button', { name: en.checkout.checkAgain }).click();
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(requests).toBe(requestsAtTimeout + 1);
  expect(screen.getByRole('heading', { name: en.checkout.successTitle })).toBeVisible();
  expect(screen.getByRole('heading', { name: en.checkout.successTitle })).toHaveFocus();
  expect(screen.getByText(en.checkout.testPurchaseBody)).toBeVisible();
  expect(screen.queryByText(en.checkout.successBody)).toBeNull();
});

it('keeps polling after a check again and times out again three minutes later', async () => {
  let requests = 0;
  server.use(offerWithSupport('https://help.example.test/contact'), http.get('/api/public/checkout/session-status', () => {
    requests += 1;
    return HttpResponse.json({ ok: true, data: { status: 'pending' } });
  }));
  await renderReturn('&session_id=cs_live_example');
  await act(() => vi.advanceTimersByTimeAsync(180_000));
  expect(screen.getByText(en.checkout.successPendingContact)).toBeVisible();
  expect(screen.getByRole('link', { name: en.checkout.contactSeller })).toHaveAttribute('href', 'https://help.example.test/contact');
  expect(screen.getByRole('link', { name: en.checkout.contactSeller })).toHaveAttribute('target', '_blank');

  await act(async () => {
    screen.getByRole('button', { name: en.checkout.checkAgain }).click();
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(screen.getByRole('heading', { name: en.checkout.successPendingTitle })).toBeVisible();
  expect(screen.getByRole('progressbar', { name: en.checkout.successPendingTitle })).toBeVisible();
  const afterCheck = requests;
  await act(() => vi.advanceTimersByTimeAsync(3001));
  expect(requests).toBe(afterCheck + 1);
  await act(() => vi.advanceTimersByTimeAsync(180_000));
  expect(screen.getByRole('heading', { name: en.checkout.successTimedOutTitle })).toBeVisible();
});

it('shows an inline error after two failed requests, stops polling, and recovers on check again with focus on the heading', async () => {
  let failing = true;
  let requests = 0;
  server.use(http.get('/api/public/checkout/session-status', () => {
    requests += 1;
    return failing
      ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'boom' } }, { status: 500 })
      : HttpResponse.json({ ok: true, data: { status: 'paid' } });
  }));
  await renderReturn('&session_id=cs_live_example');
  expect(screen.queryByText(en.checkout.statusErrorTitle)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1001));

  expect(screen.getByRole('heading', { name: en.checkout.statusErrorTitle })).toBeVisible();
  expect(screen.getByTestId('checkout-return-error')).toHaveTextContent(en.checkout.statusErrorBody);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText(en.checkout.successPendingBody)).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
  const requestsAtFailure = requests;
  expect(requestsAtFailure).toBe(2);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(requests).toBe(requestsAtFailure);
  expect(screen.getByRole('button', { name: en.checkout.checkAgain })).toBeEnabled();

  failing = false;
  await act(async () => {
    screen.getByRole('button', { name: en.checkout.checkAgain }).click();
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(screen.getByRole('heading', { name: en.checkout.successTitle })).toHaveFocus();
});

it('keeps the waiting card when a single poll fails after a pending answer', async () => {
  let requests = 0;
  server.use(http.get('/api/public/checkout/session-status', () => {
    requests += 1;
    return requests === 2
      ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'boom' } }, { status: 500 })
      : HttpResponse.json({ ok: true, data: { status: 'pending' } });
  }));
  await renderReturn('&session_id=cs_live_example');
  await act(() => vi.advanceTimersByTimeAsync(3001));
  expect(screen.queryByText(en.checkout.statusErrorTitle)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1001));
  expect(requests).toBe(3);
  expect(screen.getByRole('heading', { name: en.checkout.successPendingTitle })).toBeVisible();
  expect(screen.queryByText(en.checkout.statusErrorTitle)).toBeNull();
});

it('adds the seller contact to the failed card once the three-minute window has passed', async () => {
  server.use(offerWithSupport('mailto:help@example.test'), http.get('/api/public/checkout/session-status', () =>
    HttpResponse.json({ ok: false, error: { code: 'internal', message: 'boom' } }, { status: 500 })));
  await renderReturn('&session_id=cs_live_example');
  await act(() => vi.advanceTimersByTimeAsync(1001));
  expect(screen.queryByText(en.checkout.successPendingContact)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(180_000));
  expect(screen.getByRole('heading', { name: en.checkout.statusErrorTitle })).toBeVisible();
  expect(screen.getByText(en.checkout.successPendingContact)).toBeVisible();
  const contact = screen.getByRole('link', { name: en.checkout.contactSeller });
  expect(contact).toHaveAttribute('href', 'mailto:help@example.test');
  expect(contact).not.toHaveAttribute('target');
});

it('offers the workspace shop and its contact on the sold-out card, with the refund in three short lines', async () => {
  server.use(offerWithSupport('https://help.example.test/contact'), http.get('/api/public/checkout/session-status', () =>
    HttpResponse.json({ ok: true, data: { status: 'cancelled' } })));
  await renderReturn('&session_id=cs_live_example');
  await act(() => vi.advanceTimersByTimeAsync(1));

  expect(screen.getByRole('heading', { name: en.checkout.soldOutRefundTitle })).toBeVisible();
  for (const line of [en.checkout.soldOutRefundBody, en.checkout.soldOutRefundStarted, en.checkout.soldOutRefundTiming]) {
    expect(screen.getByText(line)).toBeVisible();
  }
  expect(screen.getByRole('link', { name: en.checkout.backToShop })).toHaveAttribute('href', '/');
  expect(screen.getByRole('link', { name: en.checkout.contactSeller })).toHaveAttribute('href', 'https://help.example.test/contact');
  expect(screen.queryByRole('link', { name: en.checkout.goToLogin })).toBeNull();
});

it('keeps the sold-out card without a contact link when the workspace has no support address', async () => {
  server.use(offerWithSupport(null), http.get('/api/public/checkout/session-status', () =>
    HttpResponse.json({ ok: true, data: { status: 'cancelled', charged: false } })));
  await renderReturn('&session_id=cs_live_example');
  await act(() => vi.advanceTimersByTimeAsync(1));

  expect(screen.getByText(en.checkout.soldOutNothingChargedBody)).toBeVisible();
  expect(screen.getByRole('link', { name: en.checkout.backToShop })).toHaveAttribute('href', '/');
  expect(screen.queryByRole('link', { name: en.checkout.contactSeller })).toBeNull();
});

it.each([
  ['BLIK', '&purchase_kind=one_time'],
  ['P24', '&purchase_kind=one_time&session_id='],
  ['3DS', '&purchase_kind=subscription'],
])('does not confirm an unverifiable %s return', async (_name, query) => {
  const statusRequest = vi.fn(() => HttpResponse.json({ ok: true, data: { status: 'paid' } }));
  server.use(offerWithSupport(null), http.get('/api/public/checkout/session-status', statusRequest));
  await renderReturn(query);
  expect(screen.getByRole('heading', { name: en.checkout.orderSentTitle })).toBeVisible();
  expect(screen.getByText(en.checkout.orderSentBody)).toBeVisible();
  expect(screen.getByText(en.checkout.successPendingContact)).toBeVisible();
  expect(screen.queryByTestId('checkout-return-error')).toBeNull();
  expect(screen.getByRole('link', { name: en.checkout.goToLogin })).toBeVisible();
  expect(screen.queryByText(en.checkout.successConfirmedEyebrow)).toBeNull();
  expect(screen.queryByText(en.checkout.successPaidEyebrow)).toBeNull();
  expect(screen.queryByText(en.checkout.successBody)).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(statusRequest).not.toHaveBeenCalled();
});

it('shows neutral guidance for a free session rejected by an older server and can check again', async () => {
  let oldServer = true;
  server.use(offerWithSupport('mailto:help@example.test'), http.get('/api/public/checkout/session-status', () => oldServer
    ? HttpResponse.json({ ok: false, error: { code: 'validation', message: 'Invalid checkout session id' } }, { status: 400 })
    : HttpResponse.json({ ok: true, data: { status: 'paid' } })));
  await renderReturn('&session_id=free_order-1');
  await act(() => vi.advanceTimersByTimeAsync(1001));
  expect(screen.getByRole('heading', { name: en.checkout.orderSentTitle })).toBeVisible();
  expect(screen.getByText(en.checkout.orderSentBody)).toBeVisible();
  expect(screen.queryByTestId('checkout-return-error')).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByText(en.checkout.successPaidEyebrow)).toBeNull();
  expect(screen.queryByText(en.checkout.successBody)).toBeNull();
  expect(screen.getByRole('link', { name: en.checkout.contactSeller })).toHaveAttribute('href', 'mailto:help@example.test');
  oldServer = false;
  await act(async () => {
    screen.getByRole('button', { name: en.checkout.checkAgain }).click();
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(screen.getByRole('heading', { name: en.checkout.successTitle })).toBeVisible();
});

it.each([
  ['free_', 'validation', 'Invalid checkout session id'],
  ['free_invalid!', 'validation', 'Invalid checkout session id'],
  ['cs_live_example', 'validation', 'Invalid checkout session id'],
  ['free_order-1', 'validation', 'Status unavailable'],
  ['free_order-1', 'internal', 'Invalid checkout session id'],
  ['free_order-1', 'not_found', 'Invalid checkout session id'],
])('preserves a failed status check for %s with %s', async (sessionId, code, message) => {
  server.use(http.get('/api/public/checkout/session-status', () => HttpResponse.json({ ok: false, error: { code, message } }, { status: 400 })));
  await renderReturn(`&session_id=${encodeURIComponent(sessionId)}`);
  await act(() => vi.advanceTimersByTimeAsync(1001));
  expect(screen.getByRole('heading', { name: en.checkout.statusErrorTitle })).toBeVisible();
  expect(screen.getByTestId('checkout-return-error')).toBeVisible();
  expect(screen.queryByText(en.checkout.orderSentBody)).toBeNull();
});

it('keeps the no-email guidance while a staff test purchase waits and offers a re-check once it times out', async () => {
  let paid = false;
  server.use(
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      stripeConfigured: true, simulatedPaymentsEnabled: false,
      canTest: true, testConfigured: true, testEnabled: false,
    } })),
    http.get('/api/public/checkout/session-status', () =>
      HttpResponse.json({ ok: true, data: paid ? { status: 'paid', mode: 'test', purchaseKind: 'one_time' } : { status: 'pending' } }),
    ),
  );
  const rendered = await renderReturn('&session_id=cs_test_example&test_purchase=1');
  expect(screen.getByText(en.checkout.testPurchaseBody)).toBeVisible();
  expect(screen.queryByText(en.checkout.successPendingBody)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(180_000));
  expect(screen.getByText(en.checkout.successPendingTimeout)).toBeVisible();
  expect(screen.queryByText(en.checkout.testPurchaseBody)).toBeNull();
  expect(screen.getByRole('button', { name: en.checkout.checkAgain })).toBeEnabled();
  rendered.unmount();

  paid = true;
  await renderReturn('&session_id=cs_test_paid&test_purchase=1');
  expect(screen.getByRole('heading', { name: en.checkout.successTitle })).toBeVisible();
  expect(screen.getByText(en.checkout.testPurchaseBody)).toBeVisible();
  expect(screen.queryByText(en.checkout.successBody)).toBeNull();
});

it('offers a full-document way back to the shop with the encoded result once the session is paid', async () => {
  let paid = false;
  const shopReturn = { returnUrl: 'https://shop.example.test/thanks?lang=pl', checkoutRef: 'checkout-1', clientReference: 'cart 88&12' };
  server.use(http.get('/api/public/checkout/session-status', () =>
    HttpResponse.json({ ok: true, data: paid ? { status: 'paid', ...shopReturn } : { status: 'pending' } })));
  await renderReturn('&session_id=cs_live_example');
  expect(screen.queryByRole('link', { name: en.checkout.backToShop })).toBeNull();

  paid = true;
  await act(() => vi.advanceTimersByTimeAsync(3001));
  const back = screen.getByRole('link', { name: en.checkout.backToShop });
  expect(back).toHaveAttribute('href', 'https://shop.example.test/thanks?lang=pl&checkout_ref=checkout-1&status=paid&client_reference=cart+88%2612');
  expect(back).not.toHaveAttribute('target');
  expect(back).toHaveClass('MuiButton-contained');
  expect(screen.getByRole('link', { name: en.checkout.goToLogin })).toHaveAttribute('href', '/login');
});

it('shows no way back to the shop for a paid session without a return address', async () => {
  server.use(http.get('/api/public/checkout/session-status', () =>
    HttpResponse.json({ ok: true, data: { status: 'paid', checkoutRef: 'checkout-1' } })));
  await renderReturn('&session_id=cs_live_example');
  expect(screen.getByRole('heading', { name: en.checkout.successTitle })).toBeVisible();
  expect(screen.queryByRole('link', { name: en.checkout.backToShop })).toBeNull();
  expect(screen.getByRole('link', { name: en.checkout.goToLogin })).toHaveClass('MuiButton-contained');
});

it.each(['BLIK', 'P24', '3DS'])('keeps an unverified %s redirect pending on a failed status check', async (method) => {
  const sessionId = `cs_test_${method}`;
  const seen: (string | null)[] = [];
  server.use(offerWithSupport(null), http.get('/api/public/checkout/session-status', ({ request }) => {
    seen.push(new URL(request.url).searchParams.get('session_id'));
    return seen.length === 1 ? HttpResponse.json({ ok: true, data: { status: 'pending' } }) : HttpResponse.error();
  }));
  await renderReturn(`&session_id=${sessionId}&test_purchase=1&redirect_status=failed`);
  expect(screen.getByText(en.checkout.successPendingEyebrow)).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(4500));
  expect(seen).toEqual([sessionId, sessionId, sessionId]);
  expect(screen.getByRole('heading', { name: en.checkout.statusErrorTitle })).toBeVisible();
  expect(screen.queryByText(en.checkout.successPaidEyebrow)).toBeNull();
});
