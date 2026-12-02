import assert from 'node:assert/strict';

import pg from 'pg';
import type { Locator, Page } from 'playwright-core';
import { z } from 'zod';

import { API_PATHS } from '#core/contract/index.js';

import { en } from '../apps/web/src/i18n/en.js';
import { fillStudioBuyer, formatPln, waitForDisabled, waitForText } from './checkout-e2e-helpers.js';

const tenantId = 'tenant-studio';
const buyerEmail = 'cart-buyer@example.test';
const poster = { id: '92572430-806b-44bc-a14d-8c33fbdef966', title: 'Cart poster', type: 'physical', cents: 2500 };
const ebook = { id: '8976a609-f425-4465-bc28-9f0f735a0f1f', title: 'Cart ebook', type: 'digital_download', cents: 1500 };
const couponCode = 'CARTFREE';
const refundSessionId = 'cs_live_cartSoldOut';
const checkoutReturnPollingDeadlineMs = 3 * 60_000;
const initialStock = 6;
const initialQuantity = 2;
const purchasedQuantity = initialQuantity + 1;
const subtotal = (quantity: number): number => poster.cents * quantity + ebook.cents;

export const prepareCartCheckout = async (databaseUrl: string): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const createdAt = new Date().toISOString();
    for (const product of [poster, ebook]) {
      await client.query(
        `INSERT INTO products (tenant_id, id, slug, title, description, type, price_cents, currency, vat_rate, published, ever_published, created_at)
         VALUES ($1, $2, $2, $3, $3, $4, $5, 'PLN', '23', true, true, $6)`,
        [tenantId, product.id, product.title, product.type, product.cents, createdAt],
      );
      await client.query(
        `INSERT INTO product_prices (id, tenant_id, product_id, kind, amount_cents, currency, created_at)
         VALUES ($1, $2, $3, 'one_time', $4, 'PLN', $5)`,
        [`price-${product.id}`, tenantId, product.id, product.cents, createdAt],
      );
    }
    await client.query(
      'INSERT INTO product_stock (tenant_id, product_id, on_hand, updated_at) VALUES ($1, $2, $3, $4)',
      [tenantId, poster.id, initialStock, createdAt],
    );
    await client.query(
      `INSERT INTO coupons (id, tenant_id, code, kind, value, scope, applies_to, created_at)
       VALUES ('coupon-cart-e2e', $1, $2, 'percent', 100, $3, 'one_time', $4)`,
      [tenantId, couponCode, JSON.stringify({ kind: 'all' }), createdAt],
    );
    await client.query(
      `INSERT INTO orders (id, tenant_id, member_id, product_id, kind, status, amount_cents, currency,
         provider, provider_object_ids, cancel_reason, paid_at, created_at)
       VALUES ('order-cart-e2e-sold-out', $1, 'member-studio-active', $2, 'one_time', 'refunded', $3, 'PLN',
         'stripe', $4, 'out_of_stock', now(), $5)`,
      [tenantId, poster.id, subtotal(purchasedQuantity), JSON.stringify({ checkoutSession: refundSessionId }), createdAt],
    );
  } finally {
    await client.end();
  }
};

const showHeading = async (page: Page, name: string): Promise<void> => {
  await page.getByRole('heading', { level: 1, name, exact: true }).waitFor({ state: 'visible' });
};

const cartLines = (quantity: number): string => `${poster.id}.${quantity}~${ebook.id}.1`;

const expectCheckoutPost = async (page: Page, path: string, button: Locator): Promise<void> => {
  const [response] = await Promise.all([
    page.waitForResponse((candidate) => new URL(candidate.url()).pathname === path && candidate.request().method() === 'POST'),
    button.click(),
  ]);
  if (!response.ok()) assert.fail(`cart request ${path} returned HTTP ${response.status()}: ${await response.text()}`);
};

const assertOtherReturns = async (page: Page, cartUrl: string): Promise<void> => {
  const successUrl = `${cartUrl}?status=success&purchase_kind=one_time`;
  await page.clock.install();
  const [pendingResponse] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === API_PATHS.publicCheckoutSessionStatus),
    page.goto(`${successUrl}&session_id=cs_live_cartPending`),
  ]);
  const responseBody: unknown = await pendingResponse.json();
  assert.deepEqual(responseBody, { ok: true, data: { status: 'pending' } });
  await showHeading(page, en.checkout.successPendingTitle);
  await page.getByRole('progressbar', { name: en.checkout.successPendingTitle }).waitFor({ state: 'visible' });

  await page.clock.fastForward(checkoutReturnPollingDeadlineMs + 1_000);
  await showHeading(page, en.checkout.successTimedOutTitle);
  await page.getByRole('button', { name: en.checkout.checkAgain, exact: true }).waitFor({ state: 'visible' });

  await page.goto(`${successUrl}&session_id=invalid-cart-session`);
  await showHeading(page, en.checkout.statusErrorTitle);
  await waitForText(page.getByTestId('checkout-return-error'), en.checkout.statusErrorBody, 'cart did not explain its invalid return session');
  await page.getByRole('button', { name: en.checkout.checkAgain, exact: true }).waitFor({ state: 'visible' });

  await page.goto(`${successUrl}&session_id=${refundSessionId}`);
  await showHeading(page, en.checkout.soldOutRefundTitle);
  await page.getByText(en.checkout.soldOutRefundStarted, { exact: true }).waitFor({ state: 'visible' });
};

const cartOrderSchema = z.object({
  status: z.string(),
  provider: z.string(),
  amount_cents: z.number(),
  discount_cents: z.number(),
  lines: z.array(z.object({ productId: z.string(), quantity: z.number().default(1), grossCents: z.number() })),
});

const assertPurchasedCart = async (client: pg.Client): Promise<void> => {
  const { rows: orders } = await client.query(
    `SELECT o.status, o.provider, o.amount_cents, o.discount_cents, o.lines
     FROM orders o JOIN members m ON m.tenant_id = o.tenant_id AND m.id = o.member_id
     WHERE o.tenant_id = $1 AND m.email = $2`,
    [tenantId, buyerEmail],
  );
  assert.equal(orders.length, 1, 'cart checkout should create exactly one order for the buyer');
  const order = cartOrderSchema.parse(orders[0]);
  assert.deepEqual([order.status, order.provider, order.amount_cents, order.discount_cents],
    ['paid', 'simulated', 0, subtotal(purchasedQuantity)], 'cart order was not paid offline with the full discount');
  assert.deepEqual(order.lines.map((line) => [line.productId, line.quantity, line.grossCents]),
    [[poster.id, purchasedQuantity, poster.cents * purchasedQuantity], [ebook.id, 1, ebook.cents]], 'cart order did not preserve both product quantities and line totals');

  const { rows: stock } = await client.query<{ on_hand: number; reserved: number }>(
    'SELECT on_hand, reserved FROM product_stock WHERE tenant_id = $1 AND product_id = $2',
    [tenantId, poster.id],
  );
  assert.deepEqual(stock, [{ on_hand: initialStock - purchasedQuantity, reserved: 0 }],
    'cart checkout did not commit three tracked units and release their reservation');
};

const countOrders = async (client: pg.Client): Promise<number> => {
  const { rows } = await client.query(
    'SELECT count(*)::int AS count FROM orders WHERE tenant_id = $1', [tenantId],
  );
  return z.object({ count: z.number() }).parse(rows[0]).count;
};

export const runCartCheckout = async (page: Page, webBaseUrl: string, databaseUrl: string): Promise<void> => {
  const cartUrl = `${webBaseUrl}/checkout/cart/pay`;
  const quantity = page.getByTestId(`cart-quantity-${poster.id}`);
  const posterTotal = page.getByTestId(`cart-line-total-${poster.id}`);
  const ebookTotal = page.getByTestId(`cart-line-total-${ebook.id}`);
  const total = page.getByTestId('cart-summary-total').locator('dd');
  const increment = page.getByRole('button', { name: en.checkout.cartIncrease({ title: poster.title }) });

  await page.goto(`${cartUrl}?lines=${cartLines(8)}`);
  await waitForText(quantity, String(initialStock), 'cart did not clamp a physical quantity to its available stock');
  await waitForDisabled(page, increment, 'cart allowed another tracked unit at the stock cap');
  await page.getByText(en.checkout.cartStockLowered({ count: initialStock }), { exact: true }).waitFor({ state: 'visible' });

  await page.goto(`${cartUrl}?lines=${cartLines(initialQuantity)}`);
  await waitForText(quantity, String(initialQuantity), 'cart did not load the physical quantity from its URL');
  await waitForText(posterTotal, formatPln(poster.cents * initialQuantity), 'initial physical line total did not include two units');
  await waitForText(ebookTotal, formatPln(ebook.cents), 'digital line total did not match one unit');
  await waitForText(total, formatPln(subtotal(initialQuantity)), 'initial cart total did not include both lines');
  await increment.click();
  await waitForText(quantity, String(purchasedQuantity), 'cart increment did not increase the physical quantity');
  await waitForText(posterTotal, formatPln(poster.cents * purchasedQuantity), 'physical line total did not update after increment');
  await waitForText(total, formatPln(subtotal(purchasedQuantity)), 'cart total did not update after increment');

  await fillStudioBuyer(page, buyerEmail);
  await page.getByTestId('checkout-coupon-reveal').click();
  await page.getByTestId('checkout-coupon-input').fill(couponCode);
  await expectCheckoutPost(page, API_PATHS.couponCheckoutValidation, page.getByTestId('checkout-coupon-apply'));
  const discount = page.getByTestId('cart-summary-discount').locator('dd');
  await waitForText(discount, `−${formatPln(subtotal(purchasedQuantity))}`, 'cart coupon did not discount both lines in full');
  await waitForText(total, formatPln(0), 'the full cart coupon did not make checkout free');
  await expectCheckoutPost(page, API_PATHS.checkoutSession, page.getByTestId('checkout-pay-cta'));
  await page.waitForURL((url) => url.pathname === '/checkout/cart/pay' && url.searchParams.get('status') === 'success');
  await showHeading(page, en.checkout.successTitle);

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await assertPurchasedCart(client);
    const ordersBeforeCancel = await countOrders(client);
    await page.goto(`${cartUrl}?status=cancelled&lines=${cartLines(purchasedQuantity)}`);
    await showHeading(page, en.checkout.cancelledTitle);
    await page.getByRole('button', { name: en.checkout.retry, exact: true }).click();
    await showHeading(page, en.checkout.cartTitle);
    await page.waitForURL((url) => !url.searchParams.has('status')).catch((cause: unknown) => {
      throw new Error('cart retry did not clear the cancelled status', { cause });
    });
    await waitForText(quantity, String(purchasedQuantity), 'cancelled cart retry lost the physical quantity');
    await waitForText(ebookTotal, formatPln(ebook.cents), 'cancelled cart retry lost the digital line');
    await waitForText(total, formatPln(subtotal(purchasedQuantity)), 'cancelled cart retry did not restore the original total');
    assert.equal(await countOrders(client), ordersBeforeCancel, 'cancelled cart return created another order');
    await assertOtherReturns(page, cartUrl);
  } finally {
    await client.end();
  }
};
