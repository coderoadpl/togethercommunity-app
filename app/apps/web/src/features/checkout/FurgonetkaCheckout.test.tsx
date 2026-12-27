import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOSTED_CART_PATH, type PublicShippingRate } from '#core/domain/index.js';
import { configureFurgonetkaSchema } from '#core/domain/furgonetka.js';
import { actions } from '../../api.js';
import { HostSurfacesContext, type HostSurfaces } from '../../host-surfaces.js';
import { en } from '../../i18n/en.js';
import { renderWithProviders } from '../../test/render.js';
import { anonymousMe, server, staffMe } from '../../test/server.js';
import { CartCheckoutPage } from './CartCheckoutPage.js';
import { CheckoutPage } from './CheckoutPage.js';

const productId = '00000000-0000-4000-8000-0000000000a1';
const pointLabel = 'DPD pickup';
const doorLabel = 'DPD courier';
const shippingRates: PublicShippingRate[] = [
  { id: 'dpd-point', label: pointLabel, amountCents: 1377, carrier: 'furgonetka', pickupPoint: 'furgonetka_point',
    furgonetka: { carrierCode: 'dpd', carrierLabel: 'DPD', pointType: 'parcel_machine' } },
  { id: 'dpd-door', label: doorLabel, amountCents: 2177, carrier: 'furgonetka', pickupPoint: 'none',
    furgonetka: { carrierCode: 'dpd', carrierLabel: 'DPD' } },
];
const script = () => document.querySelector('script[src="https://furgonetka.pl/js/dist/map/map.js"]');
const mapButton = { name: en.furgonetka.openMap };
const pointInput = () => screen.getByRole('textbox', { name: en.furgonetka.pointCode });

const impersonatedMe = () => http.get('*/api/me', () => HttpResponse.json({ ok: true, data: {
  userId: 'u2', email: 'member@example.com', emailVerified: true, name: 'Member',
  tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: null, memberId: 'm1', displayName: null, banned: false },
  impersonation: { id: 'imp-1', subjectMemberId: 'm1', subjectName: 'Member', actorName: 'Operator', expiresAt: '2026-08-15T09:00:00.000Z' },
} }));

const serve = ({ mapKey = true, stripeConfigured = true, testEnabled = false, canTest = false, staff = false, impersonated = false }: {
  mapKey?: boolean; stripeConfigured?: boolean; testEnabled?: boolean; canTest?: boolean; staff?: boolean; impersonated?: boolean;
} = {}) => {
  server.use(
    staff ? staffMe() : impersonated ? impersonatedMe() : anonymousMe(),
    http.get('/api/public/offer', () => HttpResponse.json({ ok: true, data: {
      tenant: { slug: 'acme', name: 'Acme School' }, contentVersion: 1,
      products: [{ id: productId, type: 'physical', deliveryMethod: 'shipping', slug: 'poster', title: 'Poster', description: '',
        coverUrl: null, priceCents: 3500, currency: 'PLN', prices: [{ id: 'poster-price', kind: 'one_time', interval: null, amountCents: 3500, currency: 'PLN' }] }],
    } })),
    http.get('/api/public/payment-config', () => HttpResponse.json({ ok: true, data: {
      stripeConfigured, simulatedPaymentsEnabled: !stripeConfigured, shippingRates,
      canTest, testEnabled, testConfigured: testEnabled || canTest,
      ...(mapKey ? { furgonetkaMap: { apiKey: 'example-map-key' } } : {}),
    } })),
  );
};

const renderCheckout = (checkout: 'single product' | 'hosted cart', surfaces?: HostSurfaces) => {
  const cart = checkout === 'hosted cart';
  const path = cart ? `${HOSTED_CART_PATH}?lines=${productId}.1` : '/checkout/poster';
  window.history.replaceState(null, '', path);
  const root = createRootRoute({ component: cart ? CartCheckoutPage : () => <CheckoutPage productRef="poster" /> });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: [path] }) });
  const page = <RouterProvider router={router} />;
  return renderWithProviders(surfaces === undefined ? page : <HostSurfacesContext value={surfaces}>{page}</HostSurfacesContext>).queryClient;
};

afterEach(() => {
  server.events.removeAllListeners('request:start');
  act(() => { script()?.dispatchEvent(new Event('error')); });
  vi.unstubAllGlobals();
});

describe.each(['single product', 'hosted cart'] as const)('Furgonetka map in %s checkout', (checkout) => {
  it('accepts a pickup-point map configuration and starts checkout without newer URL functions', async () => {
    const descriptors = ['canParse', 'parse'].map((name) => [name, Object.getOwnPropertyDescriptor(URL, name)] as const);
    try {
      for (const [name] of descriptors) Object.defineProperty(URL, name, { configurable: true, value: undefined });
      expect(URL.canParse).toBeUndefined();
      expect(URL.parse).toBeUndefined();
      expect(configureFurgonetkaSchema.parse({ slot: 'production', map: { origin: 'https://checkout.example.test', apiKey: 'example-map-key' } }).map)
        .toEqual({ origin: 'https://checkout.example.test', apiKey: 'example-map-key' });
      for (const origin of ['invalid', 'http://checkout.example.test', 'https://checkout.example.test/', 'https://user:password@checkout.example.test']) {
        expect(configureFurgonetkaSchema.safeParse({ slot: 'production', map: { origin, apiKey: 'example-map-key' } }).success).toBe(false);
      }
      serve();
      renderCheckout(checkout);
      await userEvent.click(await screen.findByRole('radio', { name: /^DPD pickup/u }));
      expect(await screen.findByRole('button', mapButton)).toBeVisible();
      expect(pointInput()).toBeVisible();
      expect(script()).toBeNull();
    } finally {
      for (const [name, descriptor] of descriptors) {
        if (descriptor !== undefined) Object.defineProperty(URL, name, descriptor);
        else Reflect.deleteProperty(URL, name);
      }
    }
  });
  it('inserts the vendor script only after a live buyer picks a point rate and opens the map', async () => {
    vi.stubGlobal('WebGL2RenderingContext', vi.fn());
    serve();
    renderCheckout(checkout);

    await userEvent.click(await screen.findByRole('radio', { name: /^DPD courier/u }));
    expect(screen.queryByRole('button', mapButton)).not.toBeInTheDocument();
    expect(script()).toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: /^DPD pickup/u }));
    const open = await screen.findByRole('button', mapButton);
    expect(pointInput()).toBeVisible();
    expect(script()).toBeNull();

    await userEvent.click(open);
    expect(script()).toBeInTheDocument();
    expect(pointInput()).toBeVisible();
    act(() => { script()?.dispatchEvent(new Event('error')); });
    expect(await screen.findByText(en.furgonetka.mapUnavailable)).toBeVisible();
    await userEvent.type(pointInput(), '001 DpD-1');
    expect(pointInput()).toHaveValue('001 DpD-1');
  });

  it('offers the map without reading the session on a host that serves only Checkout', async () => {
    serve();
    const sessionReads = vi.fn();
    server.events.on('request:start', ({ request }) => { if (new URL(request.url).pathname === '/api/me') sessionReads(); });
    renderCheckout(checkout, ['checkout']);

    await userEvent.click(await screen.findByRole('radio', { name: /^DPD pickup/u }));
    expect(await screen.findByRole('button', mapButton)).toBeVisible();
    expect(sessionReads).not.toHaveBeenCalled();
  });

  it.each([
    { context: 'no map key', config: { mapKey: false } },
    { context: 'simulated payments', config: { stripeConfigured: false } },
    { context: 'test mode', config: { testEnabled: true } },
    { context: 'a staff capability in payment config', config: { canTest: true } },
    { context: 'a staff session in checkout identity', config: { staff: true } },
    { context: 'an impersonated session in checkout identity', config: { impersonated: true } },
  ])('accepts only typed codes with $context', async ({ config }) => {
    serve(config);
    const queryClient = renderCheckout(checkout);
    await userEvent.click(await screen.findByRole('radio', { name: new RegExp(`^${pointLabel}`, 'u') }));
    if (config.mapKey !== false) {
      await waitFor(() => expect(queryClient.getQueryState(actions.me.queryKey)?.status).toBe(config.staff || config.impersonated ? 'success' : 'error'));
    }
    expect(screen.queryByRole('button', mapButton)).not.toBeInTheDocument();
    await userEvent.type(pointInput(), '001 DpD-1');
    expect(pointInput()).toHaveValue('001 DpD-1');
    expect(script()).toBeNull();
  });
});
