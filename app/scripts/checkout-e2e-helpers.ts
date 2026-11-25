import assert from 'node:assert/strict';

import type { Browser, Locator, Page } from 'playwright-core';

import { en } from '../apps/web/src/i18n/en.js';
import { restrictBrowserToLocalRequests } from './purchase-welcome-e2e.js';

const pln = new Intl.NumberFormat('en', { style: 'currency', currency: 'PLN' });

export const formatPln = (cents: number): string => pln.format(cents / 100);

export const waitForText = async (locator: Locator, expected: string, message: string): Promise<void> => {
  const escaped = expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    await locator.filter({ hasText: new RegExp(`^${escaped}$`) }).waitFor({ state: 'visible', timeout: 15_000 });
  } catch (cause) {
    throw new Error(`${message} (expected ${JSON.stringify(expected)})`, { cause });
  }
};

export const waitForDisabled = async (page: Page, locator: Locator, message: string): Promise<void> => {
  try {
    await locator.and(page.locator(':disabled')).waitFor({ state: 'visible', timeout: 15_000 });
  } catch (cause) {
    throw new Error(message, { cause });
  }
};

export const fillCheckoutEmail = (page: Page, email: string): Promise<void> =>
  page.getByLabel(en.checkout.emailLabel, { exact: true }).fill(email);

export const fillStudioBuyer = async (page: Page, email: string): Promise<void> => {
  await fillCheckoutEmail(page, email);
  assert.equal(await page.getByTestId('terms-consent').count(), 0, 'Studio seed without legal URLs rendered terms consent');
};

export const withCheckoutPage = async (browser: Browser, flow: (page: Page) => Promise<void>): Promise<void> => {
  const context = await browser.newContext();
  try {
    await restrictBrowserToLocalRequests(context);
    await context.addInitScript(() => window.localStorage.setItem('together-language', 'en'));
    await flow(await context.newPage());
  } finally {
    await context.close();
  }
};
