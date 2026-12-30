import { chromium } from 'playwright-core';

import { FAKE_FURGONETKA_POINT } from '#adapters/furgonetka/fake.js';
import { API_PATHS, publicOfferOutputSchema, publicPaymentConfigOutputSchema } from '#core/contract/index.js';
import { furgonetkaEn } from '../apps/web/src/i18n/furgonetka.en.js';
import { restrictBrowserToLocalRequests } from './purchase-welcome-e2e.js';

const mapScript = 'https://furgonetka.pl/js/dist/map/map.js';
const product = 'example-broker-parcel';
const mapKey = 'fake-map-ci-fixture';
const pointLabel = 'Broker parcel locker';
const doorLabel = 'Broker courier';
const routePath = `/checkout/${product}`;
const offer = publicOfferOutputSchema.parse({
  tenant: { slug: 'acme', name: 'Example shop', defaultLanguage: 'en' }, contentVersion: 1,
  products: [{ id: product, type: 'physical', deliveryMethod: 'shipping', slug: product, title: 'Example parcel', description: '',
    coverUrl: null, priceCents: 4900, currency: 'PLN', prices: [{ id: 'price-example-broker-parcel', kind: 'one_time', interval: null, amountCents: 4900, currency: 'PLN' }] }],
});
const liveConfig = publicPaymentConfigOutputSchema.parse({
  stripeConfigured: true, simulatedPaymentsEnabled: false, furgonetkaMap: { apiKey: mapKey },
  shippingRates: [
    { id: 'broker-point', label: pointLabel, amountCents: 1379, carrier: 'furgonetka', pickupPoint: 'furgonetka_point',
      furgonetka: { carrierCode: 'dpd', carrierLabel: 'DPD', pointType: 'parcel_machine' } },
    { id: 'broker-door', label: doorLabel, amountCents: 2179, carrier: 'furgonetka', pickupPoint: 'none',
      furgonetka: { carrierCode: 'dpd', carrierLabel: 'DPD' } },
  ],
});

const fakeWidget = `window.Furgonetka = { Map: class {
  constructor(options) { this.options = options; }
  show() {
    const { apiKey, env, courierServices, courierServicesFilter, availableServiceTypes, countryCodesFilter, callback } = this.options;
    if (JSON.stringify([apiKey, env, courierServices, courierServicesFilter, availableServiceTypes, countryCodesFilter]) !==
        JSON.stringify([${JSON.stringify(mapKey)}, 'production', ['dpd'], ['dpd'], ['parcel_machine'], ['PL']])) {
      throw new Error('Unexpected fake map configuration');
    }
    const dialog = document.createElement('dialog');
    const choose = document.createElement('button');
    choose.textContent = 'Select fixture point';
    choose.addEventListener('click', () => callback({ point: { code: ${JSON.stringify(FAKE_FURGONETKA_POINT.code)}, type: 'dpd', country_code: 'PL', original_point_id: null }, service_type: 'parcel_machine' }));
    dialog.append(choose);
    document.body.append(dialog);
    this.dialog = dialog;
    dialog.showModal();
  }
  close() { this.dialog?.remove(); }
} };`;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Furgonetka browser: ${message}`);
}

const launchConfiguredBrowser = () => {
  const executablePath = process.env['PLAYWRIGHT_CHROME_EXECUTABLE_PATH'];
  return chromium.launch(executablePath ? { executablePath, headless: true } : { channel: 'chrome', headless: true });
};

export const runFurgonetkaCheckoutNavigation = async (webOrigin: string, launchBrowser = launchConfiguredBrowser): Promise<void> => {
  const browser = await launchBrowser();
  try {
    for (const mode of ['live', 'test', 'staff'] as const) {
      const context = await browser.newContext({ bypassCSP: mode === 'live' });
      try {
        await restrictBrowserToLocalRequests(context);
        await context.addInitScript(() => window.localStorage.setItem('together-language', 'en'));
        await context.route((url) => url.origin === webOrigin && url.pathname === API_PATHS.publicOffer,
          (route) => route.fulfill({ json: { ok: true, data: offer } }));
        await context.route((url) => url.origin === webOrigin && url.pathname === API_PATHS.publicPaymentConfig,
          (route) => route.fulfill({ json: { ok: true, data: {
            ...liveConfig, canTest: mode === 'staff', testEnabled: mode === 'test', testConfigured: mode !== 'live',
          } } }));
        let mapRequests = 0;
        await context.route(mapScript, async (route) => {
          mapRequests += 1;
          await route.fulfill({ contentType: 'application/javascript', body: fakeWidget });
        });
        const page = await context.newPage();
        const document = await page.goto(`${webOrigin}${routePath}`);
        assert(document?.ok(), 'checkout document did not load');
        const mapButton = page.getByRole('button', { name: furgonetkaEn.openMap });
        const code = page.getByRole('textbox', { name: furgonetkaEn.pointCode });
        await page.getByRole('radio', { name: new RegExp(`^${doorLabel}`, 'u') }).check();
        assert(await mapButton.count() === 0, 'door delivery offered a map');
        const pointRate = page.getByRole('radio', { name: new RegExp(`^${pointLabel}`, 'u') });
        await pointRate.check();
        await code.waitFor({ state: 'visible' });
        assert(await page.locator(`script[src="${mapScript}"]`).count() === 0, 'map script loaded without explicit open');
        if (mode !== 'live') {
          assert(await mapButton.count() === 0 && mapRequests === 0, `the map was exposed in ${mode} mode`);
          continue;
        }
        await mapButton.click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('button', { name: 'Select fixture point' }).click();
        await dialog.waitFor({ state: 'detached' });
        assert(await code.inputValue() === FAKE_FURGONETKA_POINT.code, 'map selection did not preserve the point code');
        assert(Number(mapRequests) === 1, 'the fake map did not load exactly once');
        await page.getByRole('radio', { name: new RegExp(`^${doorLabel}`, 'u') }).check();
        const [navigation] = await Promise.all([
          page.waitForResponse((response) => response.request().isNavigationRequest() && response.url() === `${webOrigin}/login`),
          page.waitForEvent('domcontentloaded'),
          page.evaluate(() => {
            const router = window.__TSR_ROUTER__;
            if (router === undefined) throw new Error('The application router is unavailable');
            void router.navigate({ to: '/login' });
          }),
        ]);
        assert(navigation.ok() && await page.evaluate(() => !('Furgonetka' in window)), 'checkout widget survived navigation to sign-in');
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
};
