import assert from 'node:assert/strict';

import pg from 'pg';
import type { Page } from 'playwright-core';
import { z } from 'zod';

import { createFakePickupPointDirectory, FAKE_PICKUP_POINT_CODES } from '#adapters/shipx/fake.js';
import { API_PATHS } from '#core/contract/index.js';
import { orderShippingSchema, SIMULATED_SHIPPING_DETAILS, type OrderShipping, type ShippingRate } from '#core/domain/index.js';

import { en } from '../apps/web/src/i18n/en.js';
import { fillStudioBuyer, formatPln, waitForDisabled, waitForText } from './checkout-e2e-helpers.js';

const tenantId = 'tenant-studio';
const productId = 'c275eb77-cc40-46d4-9a4f-b3eb4b11778f';
const productCents = 4900;
const courier = { id: 'courier', label: 'Courier', amountCents: 1999, vatRatePercent: 23, carrier: 'other', pickupPoint: 'none', active: true } satisfies ShippingRate;
const locker = { id: 'locker', label: 'Parcel locker', amountCents: 1499, vatRatePercent: 23, carrier: 'inpost', pickupPoint: 'inpost_locker', active: true } satisfies ShippingRate;
const courierBuyer = 'courier-buyer@example.test';
const lockerBuyer = 'locker-buyer@example.test';
const lockerPhone = '500 600 700';

export const prepareDeliveryCheckout = async (databaseUrl: string): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('UPDATE tenants SET shipping_rates = $1 WHERE id = $2', [JSON.stringify([courier, locker]), tenantId]);
    const createdAt = new Date().toISOString();
    await client.query(
      `INSERT INTO products (tenant_id, id, slug, title, description, type, delivery_method, price_cents, currency, vat_rate,
                            published, ever_published, created_at)
       VALUES ($1, $2, 'delivery-e2e-print', 'Delivery test print', '', 'physical', 'shipping', $3, 'PLN', '23', true, true, $4)`,
      [tenantId, productId, productCents, createdAt],
    );
    await client.query(
      `INSERT INTO product_prices (id, tenant_id, product_id, kind, amount_cents, currency, created_at)
       VALUES ($1, $2, $3, 'one_time', $4, 'PLN', $5)`,
      [`price-${productId}`, tenantId, productId, productCents, createdAt],
    );
  } finally {
    await client.end();
  }
};

const buy = async (page: Page): Promise<void> => {
  const [response] = await Promise.all([
    page.waitForResponse((candidate) => new URL(candidate.url()).pathname === API_PATHS.devSimulatePurchase && candidate.request().method() === 'POST'),
    page.getByTestId('checkout-pay-cta').click(),
  ]);
  if (!response.ok()) assert.fail(`simulated delivery checkout returned HTTP ${response.status()}: ${await response.text()}`);
  await page.getByRole('heading', { level: 1, name: en.checkout.accessGrantedTitle, exact: true }).waitFor({ state: 'visible' });
};

const deliveryOrderSchema = z.object({
  status: z.string(),
  provider: z.string(),
  fulfilment_status: z.string(),
  amount_cents: z.number(),
  shipping: orderShippingSchema,
});

const assertDeliveryOrder = async (client: pg.Client, email: string, rate: ShippingRate): Promise<OrderShipping> => {
  const { rows } = await client.query(
    `SELECT o.status, o.provider, o.fulfilment_status, o.amount_cents, o.shipping
     FROM orders o JOIN members m ON m.tenant_id = o.tenant_id AND m.id = o.member_id
     WHERE o.tenant_id = $1 AND o.product_id = $2 AND m.email = $3`,
    [tenantId, productId, email],
  );
  assert.equal(rows.length, 1, `${rate.label} checkout did not create exactly one order`);
  const order = deliveryOrderSchema.parse(rows[0]);
  assert.deepEqual([order.status, order.provider, order.fulfilment_status], ['paid', 'simulated', 'to_pack'],
    `${rate.label} order was not ready to pack after simulated payment`);
  assert.equal(order.amount_cents, productCents + rate.amountCents, `${rate.label} order total did not include the delivery fee`);
  assert.equal(order.shipping.rateId, rate.id, `${rate.label} order did not retain the chosen delivery rate`);
  assert.equal(order.shipping.amountCents, rate.amountCents, `${rate.label} order did not retain the delivery fee`);
  return order.shipping;
};

const checkoutByCourier = async (page: Page, url: string): Promise<void> => {
  await page.goto(url);
  await fillStudioBuyer(page, courierBuyer);
  const pay = page.getByTestId('checkout-pay-cta');
  const total = page.getByTestId('checkout-summary-total');
  await waitForText(total, formatPln(productCents), 'checkout added a delivery fee before a rate was selected');
  await waitForDisabled(page, pay, 'physical checkout allowed payment without selecting delivery');
  await waitForText(page.getByTestId('checkout-pay-reason'), en.checkout.payBlockedDelivery,
    'checkout did not explain why payment requires a delivery choice');

  await page.getByTestId(`checkout-delivery-${courier.id}`).click();
  await waitForText(total, formatPln(productCents + courier.amountCents), 'courier delivery fee was not added to the checkout total');
  await waitForText(page.getByTestId('checkout-next-step'), en.checkout.simulatedPaymentNote, 'courier checkout did not offer simulated payment');
  await buy(page);
};

const checkoutByLocker = async (page: Page, url: string): Promise<void> => {
  await page.goto(url);
  await fillStudioBuyer(page, lockerBuyer);
  await page.getByTestId(`checkout-delivery-${locker.id}`).click();
  const code = page.getByLabel(en.shipping.lockerCodeLabel, { exact: true });
  const check = page.getByTestId('checkout-pickup-point-check');
  const useKnownLocker = async () => {
    await code.fill(FAKE_PICKUP_POINT_CODES.operating.toLowerCase());
    await code.blur();
    await check.getByText(en.shipping.lockerCheckFound, { exact: true }).waitFor({ state: 'visible' });
  };

  await useKnownLocker();
  const operatingLocker = await createFakePickupPointDirectory().lookup(FAKE_PICKUP_POINT_CODES.operating);
  assert(operatingLocker?.kind === 'found' && operatingLocker.point.address !== null, 'operating fake locker should have an address');
  const { line1, line2 } = operatingLocker.point.address;
  const lockerAddress = [line1, line2].filter(Boolean).join(', ');
  await check.getByText(lockerAddress, { exact: true }).waitFor({ state: 'visible' });
  const pay = page.getByTestId('checkout-pay-cta');
  await waitForDisabled(page, pay, 'checkout allowed payment with a locker but without a delivery phone');
  await waitForText(page.getByTestId('checkout-pay-reason'), en.checkout.payBlockedLockerPhone,
    'checkout did not explain why locker delivery requires a phone');
  await page.getByLabel(en.shipping.lockerPhoneLabel, { exact: true }).fill(lockerPhone);
  await code.fill(FAKE_PICKUP_POINT_CODES.notFound.toLowerCase());
  await code.blur();
  await check.getByText(en.shipping.lockerRejected.not_found, { exact: true }).waitFor({ state: 'visible' });
  await waitForDisabled(page, pay, 'checkout allowed payment with an unknown parcel locker');
  await useKnownLocker();
  await buy(page);
};

export const runDeliveryCheckout = async (page: Page, webBaseUrl: string, databaseUrl: string): Promise<void> => {
  await page.goto(`${webBaseUrl}/checkout/product-studio-course-101`);
  await page.getByTestId('checkout-pay-cta').waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('checkout-delivery').count(), 0, 'digital-only checkout rendered a delivery step');

  const url = `${webBaseUrl}/checkout/${productId}`;
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await checkoutByCourier(page, url);
    const courierShipping = await assertDeliveryOrder(client, courierBuyer, courier);
    const { name, address: { line1, line2, postalCode, city, country } } = SIMULATED_SHIPPING_DETAILS;
    assert.deepEqual(courierShipping.address, { name, line1, line2, postalCode, city, country },
      'courier order did not retain the simulated shipping address');
    assert.equal(courierShipping.pickupPoint, null, 'courier order unexpectedly retained a pickup point');

    await checkoutByLocker(page, url);
    const lockerShipping = await assertDeliveryOrder(client, lockerBuyer, locker);
    assert.equal(lockerShipping.pickupPoint?.code, FAKE_PICKUP_POINT_CODES.operating, 'locker order did not retain the resolved pickup point code');
    assert.equal(lockerShipping.phone, '+48500600700', 'locker order did not retain the normalized delivery phone');
  } finally {
    await client.end();
  }
};
