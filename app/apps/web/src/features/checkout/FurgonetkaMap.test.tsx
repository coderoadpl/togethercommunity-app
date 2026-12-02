import { useReducer } from 'react';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createBrowserHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicShippingRate } from '#core/domain/index.js';
import { en } from '../../i18n/en.js';
import { renderWithProviders } from '../../test/render.js';
import { DeliveryStep } from './DeliveryStep.js';
import { createCheckoutState, reduceCheckoutState, selectDelivery } from './index.web.js';

const rates: PublicShippingRate[] = [
  { id: 'dpd', label: 'DPD pickup', amountCents: 1377, carrier: 'furgonetka', pickupPoint: 'furgonetka_point', furgonetka: {
    carrierCode: 'dpd', carrierLabel: 'DPD', pointType: 'parcel_machine',
  } },
  { id: 'orlen', label: 'ORLEN pickup', amountCents: 1242, carrier: 'furgonetka', pickupPoint: 'furgonetka_point', furgonetka: {
    carrierCode: 'orlen', carrierLabel: 'ORLEN', pointType: 'service_point',
  } },
];
const script = () => document.querySelector('script[src="https://furgonetka.pl/js/dist/map/map.js"]');
const histories: ReturnType<typeof createBrowserHistory>[] = [];

const TestForm = ({ map }: { map: boolean }) => {
  const [state, dispatch] = useReducer(reduceCheckoutState, '', createCheckoutState);
  return <>
    <DeliveryStep rates={rates} state={state} dispatch={dispatch} checkLocker={async () => null} currency="PLN" language="en"
      productsTotalCents={4500} productsPayableCents={4500}
      geowidget={{ status: 'unavailable' }} furgonetkaMap={map ? { apiKey: 'example-map-key' } : undefined} disabled={false} />
    <output data-testid="selection">{JSON.stringify(selectDelivery(state, { required: true, rates }))}</output>
  </>;
};

const openForm = async (map: boolean) => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  vi.stubGlobal('WebGL2RenderingContext', vi.fn());
  window.history.replaceState(null, '', '/checkout/example');
  const location = window.location;
  const assign = vi.fn();
  const reload = vi.fn();
  vi.spyOn(window, 'location', 'get').mockImplementation(() => ({ ...location, assign, reload }));
  const history = createBrowserHistory();
  histories.push(history);
  const root = createRootRoute({ component: Outlet });
  const checkout = createRoute({ getParentRoute: () => root, path: '/checkout/example', component: () => <TestForm map={map} /> });
  const member = createRoute({ getParentRoute: () => root, path: '/my', component: () => <p>Member view</p> });
  const router = createRouter({ routeTree: root.addChildren([checkout, member]), history });
  renderWithProviders(<RouterProvider router={router} />);
  await userEvent.click(await screen.findByRole('radio', { name: /^DPD pickup/u }));
  return { router, assign, reload };
};
const pointInput = () => screen.getByRole('textbox', { name: en.furgonetka.pointCode });
const mapButton = () => screen.getByRole('button', { name: en.furgonetka.openMap });

afterEach(() => {
  if (script() !== null) script()?.dispatchEvent(new Event('error'));
  histories.splice(0).forEach((history) => history.destroy());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Furgonetka checkout picker', () => {
  it('keeps typed fallback available without a key and preserves the exact carrier code', async () => {
    await openForm(false);
    expect(screen.queryByRole('button', { name: en.furgonetka.openMap })).toBeNull();
    await userEvent.type(pointInput(), '001 DpD-1');
    await userEvent.type(screen.getByTestId('checkout-locker-phone'), '500 000 000');
    expect(screen.getByTestId('selection').textContent).toContain('"pickupPoint":{"provider":"furgonetka","code":"001 DpD-1"}');
    expect(script()).toBeNull();
  });

  it('arms a document exit before script loading, even if the widget fails and the selected rate unmounts', async () => {
    const { router, assign } = await openForm(true);
    expect(script()).toBeNull();
    await userEvent.click(mapButton());
    expect(script()).not.toBeNull();
    expect(pointInput()).toBeVisible();
    act(() => { script()?.dispatchEvent(new Event('error')); });
    expect(await screen.findByText(en.furgonetka.mapUnavailable)).toBeVisible();
    await userEvent.click(screen.getByRole('radio', { name: /^ORLEN pickup/u }));
    act(() => { void router.navigate({ to: '/my' }); });
    await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('/my'));
    expect(screen.queryByText('Member view')).toBeNull();
  });

  it('accepts a callback only for the active carrier and closes the map', async () => {
    let callback: ((point: unknown) => void) | undefined;
    const show = vi.fn();
    const close = vi.fn();
    const configure = vi.fn();
    class FakeMap {
      constructor(options: { callback(point: unknown): void }) { configure(options); callback = options.callback; }
      show = show;
      close = close;
    }
    vi.stubGlobal('Furgonetka', { Map: FakeMap });
    await openForm(true);
    await userEvent.click(mapButton());
    act(() => { script()?.dispatchEvent(new Event('load')); });
    await waitFor(() => expect(show).toHaveBeenCalledExactlyOnceWith());
    expect(configure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      apiKey: 'example-map-key', env: 'production', courierServices: ['dpd'], courierServicesFilter: ['dpd'],
      availableServiceTypes: ['parcel_machine'], countryCodesFilter: ['PL'],
    }));
    act(() => callback?.({ point: { code: '001 DpD-1', type: 'orlen', country_code: 'PL' } }));
    act(() => callback?.({ point: { code: '001 DpD-1', type: 'dpd', country_code: 'DE' } }));
    expect(pointInput()).toHaveValue('');
    act(() => callback?.({ code: '001 DpD-1', type: 'legacy-alias', point: { code: '001 DpD-1', type: 'dpd', country_code: 'PL', original_point_id: 'carrier-id' }, service_type: 'parcel_machine' }));
    expect(pointInput()).toHaveValue('001 DpD-1');
    expect(close).toHaveBeenCalledExactlyOnceWith();
    await userEvent.click(screen.getByRole('radio', { name: /^ORLEN pickup/u }));
    act(() => callback?.({ point: { code: 'stale', type: 'dpd', country_code: 'PL' } }));
    expect(pointInput()).toHaveValue('');
  });
});
