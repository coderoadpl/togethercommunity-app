import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { CHECKOUT_MODE_CHANGED_MESSAGE, CHECKOUT_TEST_TOKEN_FRAGMENT } from '#core/domain/index.js';

import { en } from '../../i18n/en.js';
import { renderWithProviders } from '../../test/render.js';
import { anonymousMe, server } from '../../test/server.js';
import { captureCheckoutTestToken, pendingCheckoutTestToken } from '../../lib/checkout-test-token-capture.js';
import { CheckoutPage } from './CheckoutPage.js';

const TOKEN = `ctt_${'a'.repeat(43)}`;

const offer = {
  tenant: { slug: 'acme', name: 'Acme School' },
  contentVersion: 1,
  products: [{
    id: 'course-1', type: 'course', slug: 'course-1', title: 'Course', description: 'A course.',
    coverUrl: null, priceCents: 4900, currency: 'PLN', prices: [{ id: 'price-course-1', kind: 'one_time', interval: null, amountCents: 4900, currency: 'PLN' }],
  }],
};

const liveConfig = { stripeConfigured: true, simulatedPaymentsEnabled: false, canTest: false, testConfigured: false, testEnabled: false, testBuyerEmail: null };
const testConfig = { ...liveConfig, testConfigured: true, testEnabled: true, testBuyerEmail: 'staff@example.com' };

const serve = (redeem: 'accept' | 'refuse', options: { firstConfigAfterExchange?: boolean } = {}) => {
  const redeemed: unknown[] = [];
  let exchanged = false;
  let configRequests = 0;
  let markExchanged = () => {};
  const exchangeSent = new Promise<void>((resolve) => { markExchanged = resolve; });
  server.use(
    anonymousMe(),
    http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offer })),
    http.get('/api/public/payment-config', async () => {
      configRequests += 1;
      const data = exchanged ? testConfig : liveConfig;
      if (options.firstConfigAfterExchange === true && configRequests === 1) await exchangeSent;
      return HttpResponse.json({ ok: true, data });
    }),
    http.post('/api/public/checkout/test-purchase', async ({ request }) => {
      redeemed.push(await request.json());
      if (redeem === 'refuse') return HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'This test purchase link is not valid' } }, { status: 404 });
      exchanged = true;
      setTimeout(markExchanged, 0);
      return HttpResponse.json({ ok: true, data: { enabled: true, expiresAt: '2026-12-23T11:00:00.000Z' } });
    }),
  );
  return redeemed;
};

const openLink = (hash: string) => {
  window.history.replaceState(null, '', `/checkout/course-1?utm_source=studio${hash}`);
  captureCheckoutTestToken(window, CHECKOUT_TEST_TOKEN_FRAGMENT);
  const root = createRootRoute({ component: () => <CheckoutPage productRef="course-1" /> });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ['/checkout/course-1'] }) });
  return renderWithProviders(<RouterProvider router={router} />);
};

describe('test purchase link on a separate Checkout host', () => {
  it('takes the token out of the address before the page renders and exchanges it once', async () => {
    const redeemed = serve('accept');
    openLink(`#test_purchase_token=${TOKEN}&section=pay`);
    expect(window.location.href).not.toContain(TOKEN);
    expect(window.location.search).toBe('?utm_source=studio');
    expect(window.location.hash).toBe('#section=pay');

    expect(await screen.findByTestId('checkout-test-purchase-link')).toHaveTextContent(en.checkout.testPurchaseLinkActive);
    expect(screen.getByText('staff@example.com')).toBeVisible();
    expect(redeemed).toEqual([{ token: TOKEN }]);
    expect(pendingCheckoutTestToken()).toBeNull();
    expect(screen.queryByTestId('checkout-test-purchase-refused')).toBeNull();
  });

  it('reads the payment configuration again when the first answer predates the exchange', async () => {
    serve('accept', { firstConfigAfterExchange: true });
    openLink(`#test_purchase_token=${TOKEN}`);

    expect(await screen.findByTestId('checkout-test-purchase-link')).toHaveTextContent(en.checkout.testPurchaseLinkActive);
  });

  it('stays in live mode and says so when the link is refused', async () => {
    const redeemed = serve('refuse');
    openLink(`#test_purchase_token=${TOKEN}`);
    expect(window.location.hash).toBe('');

    expect(await screen.findByTestId('checkout-test-purchase-refused')).toHaveTextContent(en.checkout.testPurchaseLinkRefused);
    expect(screen.queryByTestId('checkout-test-purchase-link')).toBeNull();
    expect(redeemed).toHaveLength(1);
  });

  it('sends nothing without a token in the fragment', async () => {
    const redeemed = serve('accept');
    openLink('#section=pay');
    expect(window.location.hash).toBe('#section=pay');

    expect(await screen.findByTestId('checkout-pay-cta')).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull());
    expect(redeemed).toEqual([]);
    expect(screen.queryByTestId('checkout-test-purchase-link')).toBeNull();
    expect(screen.queryByTestId('checkout-test-purchase-refused')).toBeNull();
  });

  it('starts no payment and reads the mode again when the server resolves another mode than the page shows', async () => {
    const sessions: unknown[] = [];
    let configRequests = 0;
    server.use(
      anonymousMe(),
      http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: offer })),
      http.get('/api/public/payment-config', () => {
        configRequests += 1;
        return HttpResponse.json({ ok: true, data: sessions.length === 0 ? testConfig : liveConfig });
      }),
      http.post('/api/public/checkout/session', async ({ request }) => {
        sessions.push(await request.json());
        return HttpResponse.json({ ok: false, error: { code: 'validation', message: CHECKOUT_MODE_CHANGED_MESSAGE } }, { status: 400 });
      }),
    );
    const assign = vi.fn();
    const current = window.location;
    vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...current, assign }));
    openLink('');
    expect(await screen.findByTestId('checkout-test-purchase-link')).toBeVisible();
    const requestsBeforePay = configRequests;

    await userEvent.click(screen.getByTestId('checkout-pay-cta'));
    expect(await screen.findByText(en.checkout.modeChanged)).toBeVisible();
    expect(sessions).toEqual([expect.objectContaining({ expectedMode: 'test' })]);
    expect(sessions[0]).not.toHaveProperty('inlineAttemptId');
    await waitFor(() => expect(configRequests).toBeGreaterThan(requestsBeforePay));
    await waitFor(() => expect(screen.queryByTestId('checkout-test-purchase-link')).toBeNull());
    expect(assign).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
