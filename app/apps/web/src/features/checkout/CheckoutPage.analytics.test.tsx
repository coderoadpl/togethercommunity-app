import { act, fireEvent, screen } from '@testing-library/react';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { HOSTED_CART_PATH } from '#core/domain/index.js';

import { en } from '../../i18n/en.js';
import { renderWithProviders } from '../../test/render.js';
import { anonymousMe, server } from '../../test/server.js';
import { CartCheckoutPage } from './CartCheckoutPage.js';
import { CheckoutPage } from './CheckoutPage.js';

const analytics = vi.hoisted(() => ({ loadGoogleTag: vi.fn(), loadMetaPixel: vi.fn(), trackCheckoutPurchase: vi.fn() }));
vi.mock('./analytics.js', () => analytics);
const config = {
  cookieScope: 'host' as const,
  metaPixelId: null,
  tagId: 'G-ABC1234', consentCookieName: 'consent',
  consentCookieValue: null, loadWithoutConsent: false,
};
const purchase = {
  fbclid: null,
  attributionAt: null,
  transactionId: 'order-1', value: 99, currency: 'PLN', offerSlug: 'bundle',
  items: [{ itemId: 'course-1', itemName: 'Course', price: 99 }],
};

const renderCheckout = async (path: string) => {
  window.history.replaceState(null, '', path);
  const root = createRootRoute({ component: () => <CheckoutPage productRef="course-1" {...(path.startsWith('/offer/') ? { salesLinkSlug: 'bundle' } : {})} /> });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: [path] }) });
  const rendered = renderWithProviders(<RouterProvider router={router} />);
  await act(async () => {
    await router.load();
    await vi.advanceTimersByTimeAsync(1);
  });
  return rendered;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  analytics.loadGoogleTag.mockReturnValue(true);
  analytics.loadMetaPixel.mockReturnValue(false);
  server.use(anonymousMe());
  server.use(http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: {
    tenant: { slug: 'acme', name: 'Acme' }, contentVersion: 1, products: [],
  } })));
  server.use(http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
    stripeConfigured: true, stripePublishableKey: 'pk_test_story', simulatedPaymentsEnabled: false, analytics: config,
  } })));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each(['/checkout/course-1', '/offer/bundle'])('leaves %s through a full document navigation when the sign-in button is clicked after loading a vendor', async (path) => {
  server.use(http.get('/api/public/checkout/session-status', () => HttpResponse.json({ ok: true, data: { status: 'pending' } })));
  const returnPath = `${path}?status=success&session_id=cs_live_one`;
  window.history.replaceState(null, '', returnPath);
  const location = window.location;
  const assign = vi.fn();
  vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...location, assign }));
  await renderCheckout(returnPath);
  expect(analytics.loadGoogleTag).toHaveBeenCalledExactlyOnceWith(config);

  fireEvent.click(screen.getByRole('link', { name: en.checkout.goToLogin }));

  expect(assign).toHaveBeenCalledExactlyOnceWith('/login');
  expect(screen.getByRole('heading', { name: en.checkout.successPendingTitle })).toBeVisible();
});

it('leaves the hosted cart success return through a full document navigation when the sign-in button is clicked after loading a vendor', async () => {
  server.use(http.get('/api/public/checkout/session-status', () => HttpResponse.json({ ok: true, data: { status: 'pending' } })));
  const returnPath = `${HOSTED_CART_PATH}?status=success&purchase_kind=one_time&session_id=cs_live_one`;
  window.history.replaceState(null, '', returnPath);
  const location = window.location;
  const assign = vi.fn();
  vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...location, assign }));
  const root = createRootRoute({ component: CartCheckoutPage });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: [returnPath] }) });
  renderWithProviders(<RouterProvider router={router} />);
  await act(async () => {
    await router.load();
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(analytics.loadGoogleTag).toHaveBeenCalledExactlyOnceWith(config);

  fireEvent.click(screen.getByRole('link', { name: en.checkout.goToLogin }));

  expect(assign).toHaveBeenCalledExactlyOnceWith('/login');
  expect(screen.getByRole('heading', { name: en.checkout.successPendingTitle })).toBeVisible();
});

it.each(['/checkout/course-1', '/offer/bundle'])('loads on %s success and sends only after the paid payload arrives', async (path) => {
  let paid = false;
  server.use(http.get('/api/public/checkout/session-status', () => HttpResponse.json({ ok: true, data:
    paid ? { status: 'paid', analytics: purchase } : { status: 'pending' },
  })));
  await renderCheckout(`${path}?status=success&session_id=cs_live_one`);
  expect(screen.getByRole('heading', { name: en.checkout.successPendingTitle })).toBeVisible();
  expect(analytics.loadGoogleTag).toHaveBeenCalledExactlyOnceWith(config);
  expect(analytics.trackCheckoutPurchase).not.toHaveBeenCalled();
  paid = true;
  await act(() => vi.advanceTimersByTimeAsync(3001));
  expect(analytics.loadGoogleTag).toHaveBeenCalledTimes(1);
  expect(analytics.trackCheckoutPurchase).toHaveBeenCalledExactlyOnceWith(config, 'cs_live_one', purchase);
});

it('does not reconsider declined consent when payment becomes paid', async () => {
  analytics.loadGoogleTag.mockReturnValue(false);
  let paid = false;
  server.use(http.get('/api/public/checkout/session-status', () => HttpResponse.json({ ok: true, data:
    paid ? { status: 'paid', analytics: purchase } : { status: 'pending' },
  })));
  await renderCheckout('/checkout/course-1?status=success&session_id=cs_live_one');
  analytics.loadGoogleTag.mockReturnValue(true);
  paid = true;
  await act(() => vi.advanceTimersByTimeAsync(3001));
  expect(analytics.loadGoogleTag).toHaveBeenCalledTimes(1);
  expect(analytics.trackCheckoutPurchase).not.toHaveBeenCalled();
});

it.each(['', '&session_id='])('loads without sending for a success return without session ID (%s)', async (query) => {
  await renderCheckout(`/checkout/course-1?status=success${query}`);
  expect(analytics.loadGoogleTag).toHaveBeenCalledExactlyOnceWith(config);
  expect(analytics.trackCheckoutPurchase).not.toHaveBeenCalled();
});

it.each(['/offer/bundle?status=cancelled', '/checkout/course-1?status=cancelled', '/checkout/course-1'])('does not load on %s', async (path) => {
  await renderCheckout(path);
  expect(analytics.loadGoogleTag).not.toHaveBeenCalled();
  expect(analytics.loadMetaPixel).not.toHaveBeenCalled();
  expect(analytics.trackCheckoutPurchase).not.toHaveBeenCalled();
});

it.each(['&test_purchase=1', ''])('ignores test sessions even when the visitor cannot test (%s)', async (query) => {
  server.use(http.get('/api/public/checkout/session-status', () => HttpResponse.json({ ok: true, data: { status: 'paid', analytics: purchase } })));
  await renderCheckout(`/checkout/course-1?status=success&session_id=cs_test_one${query}`);
  expect(analytics.loadGoogleTag).not.toHaveBeenCalled();
  expect(analytics.loadMetaPixel).not.toHaveBeenCalled();
  expect(analytics.trackCheckoutPurchase).not.toHaveBeenCalled();
});

it('does not load in an active staff test session', async () => {
  server.use(http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
    stripeConfigured: true, stripePublishableKey: 'pk_test_story', simulatedPaymentsEnabled: false, canTest: true, testEnabled: true, analytics: config,
  } })));
  await renderCheckout('/checkout/course-1?status=success');
  expect(analytics.loadGoogleTag).not.toHaveBeenCalled();
  expect(analytics.loadMetaPixel).not.toHaveBeenCalled();
});

it('loads the tag but sends nothing for a paid response without analytics', async () => {
  server.use(http.get('/api/public/checkout/session-status', () => HttpResponse.json({ ok: true, data: { status: 'paid' } })));
  await renderCheckout('/checkout/course-1?status=success&session_id=cs_live_one');
  expect(analytics.loadGoogleTag).toHaveBeenCalledExactlyOnceWith(config);
  expect(analytics.trackCheckoutPurchase).not.toHaveBeenCalled();
});


it('loads and tracks when only Meta Pixel is configured', async () => {
  const meta = { ...config, tagId: null, metaPixelId: '123456789012345' };
  analytics.loadGoogleTag.mockReturnValue(false);
  analytics.loadMetaPixel.mockReturnValue(true);
  server.use(
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      stripeConfigured: true, stripePublishableKey: 'pk_test_story', simulatedPaymentsEnabled: false, analytics: meta,
    } })),
    http.get('/api/public/checkout/session-status', () => HttpResponse.json({ ok: true, data: { status: 'paid', analytics: purchase } })),
  );
  await renderCheckout('/offer/bundle?status=success&session_id=cs_live_meta');
  expect(analytics.loadMetaPixel).toHaveBeenCalledExactlyOnceWith(meta, purchase);
  expect(analytics.trackCheckoutPurchase).toHaveBeenCalledExactlyOnceWith(meta, 'cs_live_meta', purchase);
});

it('waits for paid click attribution before initializing Meta', async () => {
  const meta = { ...config, tagId: null, metaPixelId: '123456789012345' };
  const attributed = { ...purchase, fbclid: 'click_123', attributionAt: '2026-10-15T10:00:00.000Z' };
  let paid = false;
  analytics.loadGoogleTag.mockReturnValue(false);
  analytics.loadMetaPixel.mockReturnValue(true);
  server.use(
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      stripeConfigured: true, stripePublishableKey: 'pk_test_story', simulatedPaymentsEnabled: false, analytics: meta,
    } })),
    http.get('/api/public/checkout/session-status', () => HttpResponse.json({ ok: true, data:
      paid ? { status: 'paid', analytics: attributed } : { status: 'pending' },
    })),
  );
  await renderCheckout('/offer/bundle?status=success&session_id=cs_live_attributed');
  expect(analytics.loadMetaPixel).not.toHaveBeenCalled();
  paid = true;
  await act(() => vi.advanceTimersByTimeAsync(3001));
  expect(analytics.loadMetaPixel).toHaveBeenCalledExactlyOnceWith(meta, attributed);
  expect(analytics.trackCheckoutPurchase).toHaveBeenCalledExactlyOnceWith(meta, 'cs_live_attributed', attributed);
});

it.each(['/checkout/course-1', '/offer/bundle'])('shows the sold-out refund message on %s and sends no purchase for an order cancelled because it sold out', async (path) => {
  let requests = 0;
  let cancelled = false;
  server.use(http.get('/api/public/checkout/session-status', () => {
    requests += 1;
    return HttpResponse.json({ ok: true, data: { status: cancelled ? 'cancelled' : 'pending' } });
  }));
  await renderCheckout(`${path}?status=success&session_id=cs_live_one`);
  expect(screen.getByRole('heading', { name: en.checkout.successPendingTitle })).toBeVisible();
  cancelled = true;
  await act(() => vi.advanceTimersByTimeAsync(3001));

  expect(screen.getByRole('heading', { name: en.checkout.soldOutRefundTitle })).toBeVisible();
  expect(screen.getByText(en.checkout.soldOutRefundEyebrow)).toBeVisible();
  expect(screen.getByText(en.checkout.soldOutRefundBody)).toBeVisible();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByRole('link', { name: en.checkout.goToLogin })).toBeNull();
  expect(screen.queryByText(en.checkout.successBody)).toBeNull();
  expect(analytics.loadGoogleTag).toHaveBeenCalledExactlyOnceWith(config);
  expect(analytics.trackCheckoutPurchase).not.toHaveBeenCalled();
  const requestsAtCancel = requests;
  await act(() => vi.advanceTimersByTimeAsync(180_000));
  expect(requests).toBe(requestsAtCancel);
  expect(analytics.trackCheckoutPurchase).not.toHaveBeenCalled();
  expect(screen.queryByText(en.checkout.successPendingTimeout)).toBeNull();
});

it('promises no refund on the sold-out message when nothing was charged', async () => {
  server.use(http.get('/api/public/checkout/session-status', () => HttpResponse.json({ ok: true, data: { status: 'cancelled', charged: false } })));
  await renderCheckout('/checkout/course-1?status=success&session_id=cs_live_one');
  await act(() => vi.advanceTimersByTimeAsync(0));

  expect(screen.getByRole('heading', { name: en.checkout.soldOutRefundTitle })).toBeVisible();
  expect(screen.getByText(en.checkout.soldOutNothingChargedBody)).toBeVisible();
  expect(screen.queryByText(en.checkout.soldOutRefundBody)).toBeNull();
});
