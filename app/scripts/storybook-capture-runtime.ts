import type { Page } from 'playwright-core';
import { rasterizeFullDocument, settlePage, waitForPaint } from './visual-browser-setup.js';
import { componentScreenNames, componentStoryId } from './storybook-component-screens.js';
import { pageStoryId, serverHtmlScreenNames } from './storybook-page-screens.js';
import { repaintLocator, type ScreenSpec } from './visual-screen-inventory.js';

export const prepareStorybookCapture = async (page: Page, spec: ScreenSpec, viewportName: string, port: number): Promise<void> => {
  const id = componentStoryId(spec.name) ?? pageStoryId(spec.name, viewportName);
  const host = spec.host ?? `${spec.tenantSlug ?? 'studio'}.localhost`;
  await page.goto(`http://${host}:${port}/iframe.html?id=${id}&viewMode=story`, { waitUntil: 'load' });
  await spec.ready(page);
  if (!serverHtmlScreenNames.has(spec.name) && !componentScreenNames.has(spec.name)) await page.waitForFunction(() => document.documentElement.dataset['fixtureReady'] === 'true');
  await settlePage(page, spec.waitForNetworkIdle ?? true);
  if (spec.settled) {
    await spec.settled(page);
    await waitForPaint(page);
  }
  if (spec.fullPage) await rasterizeFullDocument(page);
  const focusedElement = await page.evaluateHandle(() => document.activeElement);
  try {
    await repaintLocator(page, page.locator(':root'));
    await focusedElement.evaluate((element) => { if (element instanceof HTMLElement) element.focus({ preventScroll: true }); });
    await waitForPaint(page);
  } finally {
    await focusedElement.dispose();
  }
};

export const screenshotStorybookCapture = (page: Page, spec: ScreenSpec, path?: string) =>
  page.screenshot({ ...(path === undefined ? {} : { path }), fullPage: spec.fullPage ?? false, animations: 'disabled', caret: 'hide', scale: 'css', mask: spec.mask?.(page) ?? [] });
