import { rmSync } from 'node:fs';
import { join } from 'node:path';

import pg from 'pg';
import { chromium, type Browser, type Page } from 'playwright-core';

import { uniqueTestDatabaseName } from '#adapters/db/test-database-name.js';

import { en } from '../apps/web/src/i18n/en.js';
import { prepareCartCheckout, runCartCheckout } from './checkout-cart-e2e.js';
import { prepareDeliveryCheckout, runDeliveryCheckout } from './checkout-delivery-e2e.js';
import { fillCheckoutEmail, formatPln, waitForDisabled, waitForText, withCheckoutPage } from './checkout-e2e-helpers.js';
import { assertSafeE2eDatabaseReset, resolveE2eDatabaseUrl } from './e2e-config.js';
import {
  bootServer,
  ephemeralPort,
  killServer,
  rootDir,
  run,
  tsxBin,
} from './server-harness.js';

const viteBin = join(rootDir, 'node_modules/.bin/vite');
const webDistDir = join(rootDir, 'dist/web');
const chromeExecutablePath = process.env['PLAYWRIGHT_CHROME_EXECUTABLE_PATH'];
const E2E_DB = uniqueTestDatabaseName('together_coupon_e2e');
const baseDatabaseUrl = resolveE2eDatabaseUrl(process.env);
assertSafeE2eDatabaseReset(baseDatabaseUrl, E2E_DB, process.env);
const e2eUrlObject = new URL(baseDatabaseUrl);
e2eUrlObject.pathname = `/${E2E_DB}`;
const e2eDatabaseUrl = e2eUrlObject.toString();

class E2eFailure extends Error {}
function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new E2eFailure(message);
}

const setupDatabase = async (adminUrl: string): Promise<void> => {
  const client = new pg.Client({ connectionString: adminUrl });
  try {
    await client.connect();
    await client.query(`DROP DATABASE IF EXISTS ${E2E_DB} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${E2E_DB}`);
  } catch (cause) {
    throw new E2eFailure(
      `Could not prepare the coupon-e2e database "${E2E_DB}". Is the dev Postgres up (pnpm run db:up)?\n${String(cause)}`,
    );
  } finally {
    await client.end();
  }
};

const dropDatabase = async (adminUrl: string): Promise<void> => {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS ${E2E_DB} WITH (FORCE)`);
  } finally {
    await client.end();
  }
};

const migrateAndSeed = async (databaseUrl: string): Promise<void> => {
  const migrate = await run(tsxBin, ['adapters/db/migrate.ts'], { DATABASE_URL: databaseUrl });
  assert(migrate.code === 0, `Migration failed:\n${migrate.stdout}${migrate.stderr}`);
  const seed = await run(tsxBin, ['adapters/db/seed.ts'], { DATABASE_URL: databaseUrl });
  assert(seed.code === 0, `Seed failed:\n${seed.stdout}${seed.stderr}`);
};

const buildWeb = async (): Promise<void> => {
  const build = await run(viteBin, ['build', '--config', 'apps/web/vite.config.ts'], {});
  assert(build.code === 0, `Web build failed:\n${build.stdout}${build.stderr}`);
};

const runCouponCheckout = async (page: Page, webBaseUrl: string): Promise<void> => {
  await page.goto(`${webBaseUrl}/checkout/product-studio-course-101`, {
    waitUntil: 'networkidle',
  });

  assert(
    !(await page.getByTestId('checkout-coupon-input').isVisible()),
    'coupon input was visible before reveal',
  );
  assert(
    (await page.getByTestId('checkout-coupon-reveal').getAttribute('aria-expanded')) === 'false',
    'the discount code row did not start collapsed',
  );
  await page.getByTestId('checkout-coupon-reveal').click();
  await page.getByTestId('checkout-coupon-input').waitFor({ state: 'visible', timeout: 15000 });
  assert(
    (await page.getByTestId('checkout-coupon-reveal').getAttribute('aria-expanded')) === 'true',
    'the discount code row did not report itself expanded',
  );

  await page.getByTestId('checkout-coupon-input').fill('DOES-NOT-EXIST');
  await page.getByTestId('checkout-coupon-apply').click();
  await page.getByTestId('checkout-coupon-error').waitFor({ state: 'visible', timeout: 15000 });
  assert(
    (await page.getByTestId('checkout-coupon-breakdown').count()) === 0,
    'invalid coupon rendered a price breakdown',
  );

  await page.getByTestId('checkout-coupon-input').fill('PARTNER20');
  await page.getByTestId('checkout-coupon-apply').click();
  await page.getByTestId('checkout-coupon-breakdown').waitFor({ state: 'visible', timeout: 15000 });
  const finalPrice = formatPln(15_920);
  const discount = formatPln(3_980);
  const couponFinal = page.getByTestId('checkout-coupon-final');
  const finalLabel = en.checkout.couponAfterDiscount({ price: finalPrice });
  await waitForText(couponFinal, finalLabel, 'valid coupon did not render the 159.20 final price');
  await page.getByTestId('checkout-coupon-breakdown')
    .getByText(en.checkout.couponDiscount({ price: discount }), { exact: true })
    .waitFor({ state: 'visible', timeout: 15_000 });
  await waitForText(page.getByTestId('checkout-summary-total'), finalPrice, 'the order summary row did not show the discounted total');
  const pay = page.getByTestId('checkout-pay-cta');
  assert(await pay.isVisible(), 'discounted checkout did not keep the payment affordance visible');
  await waitForText(page.getByRole('alert').filter({ hasText: en.checkout.paymentUnavailable }),
    en.checkout.paymentUnavailable, 'discounted checkout did not report that payments were unavailable');
  await waitForDisabled(page, pay, 'discounted checkout allowed payment without a configured method');

  await page.goto(`${webBaseUrl}/checkout/product-studio-course-101?code=PARTNER20`, {
    waitUntil: 'networkidle',
  });
  await fillCheckoutEmail(page, 'buyer@together.dev');
  await page.getByTestId('checkout-coupon-breakdown').waitFor({ state: 'visible', timeout: 15000 });
  await waitForText(couponFinal, finalLabel, 'coupon query parameter did not auto-apply');
};

const withCheckoutServer = async (
  simulatedPayments: boolean,
  flow: (webBaseUrl: string) => Promise<void>,
): Promise<void> => {
  const port = await ephemeralPort();
  const connectUrl = `http://127.0.0.1:${port}`;
  const webBaseUrl = `http://studio.localhost:${port}`;
  console.log(`coupon-e2e: booting server on port ${port} (simulated payments: ${String(simulatedPayments)})...`);
  const server = await bootServer({
    port,
    healthUrl: `${connectUrl}/api/health`,
    env: {
      DATABASE_URL: e2eDatabaseUrl,
      APP_BASE_URL: webBaseUrl,
      APP_BASE_DOMAIN: 'localhost',
      WEB_DIST_DIR: 'dist/web',
      PAYMENT_PROVIDER: 'fake',
      EMAIL_PROVIDER: 'dev',
      SIMULATED_PAYMENTS: String(simulatedPayments),
    },
  });
  try {
    await flow(webBaseUrl);
  } finally {
    await killServer(server);
  }
};

const startedAt = Date.now();
let browser: Browser | null = null;
try {
  console.log('coupon-e2e: preparing isolated database...');
  await setupDatabase(baseDatabaseUrl);
  await migrateAndSeed(e2eDatabaseUrl);
  await prepareCartCheckout(e2eDatabaseUrl);
  await prepareDeliveryCheckout(e2eDatabaseUrl);
  console.log('coupon-e2e: building the web SPA...');
  await buildWeb();
  const checkoutBrowser = await chromium.launch(
    process.env['PLAYWRIGHT_BUNDLED_CHROMIUM'] === 'true' ? { headless: true }
      : chromeExecutablePath ? { executablePath: chromeExecutablePath, headless: true }
        : { channel: 'chrome', headless: true },
  );
  browser = checkoutBrowser;
  await withCheckoutServer(false, async (webBaseUrl) => {
    console.log('coupon-e2e: coupon checkout...');
    await withCheckoutPage(checkoutBrowser, (page) => runCouponCheckout(page, webBaseUrl));
    console.log('coupon-e2e: cart checkout...');
    await withCheckoutPage(checkoutBrowser, (page) => runCartCheckout(page, webBaseUrl, e2eDatabaseUrl));
  });
  await withCheckoutServer(true, async (webBaseUrl) => {
    console.log('coupon-e2e: delivery checkout...');
    await withCheckoutPage(checkoutBrowser, (page) => runDeliveryCheckout(page, webBaseUrl, e2eDatabaseUrl));
  });

  console.log(`\ncoupon-e2e: PASS (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`);
} catch (error) {
  const message = error instanceof E2eFailure ? error.message : String(error);
  console.error(`\ncoupon-e2e: FAIL\n${message}`);
  process.exitCode = 1;
} finally {
  rmSync(webDistDir, { recursive: true, force: true });
  if (browser) await browser.close();
  await dropDatabase(baseDatabaseUrl);
}
