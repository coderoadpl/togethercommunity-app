import { chromium, type Page } from 'playwright-core';
import { componentScreenNames, componentStoryId } from './storybook-component-screens.js';
import { pageStoryId, serverHtmlScreenNames } from './storybook-page-screens.js';
import { rasterizeFullDocument, settlePage, waitForPaint } from './visual-browser-setup.js';
import type { ScreenSpec } from './visual-screen-inventory.js';

export const launchStorybookBrowser = () => {
  const executablePath = process.env['PLAYWRIGHT_CHROME_EXECUTABLE_PATH'];
  return chromium.launch(executablePath ? { headless: true, executablePath } : { headless: true, channel: 'chrome' });
};

export const captureStorybookFrame = async (page: Page, spec: ScreenSpec, viewport: string, port: number, options?: { path?: string; reload?: true }) => {
  const screen = spec.name;
  let failure: string | undefined;
  try {
    if (options?.reload) {
      await page.reload({ waitUntil: 'load' });
    } else {
      const id = componentStoryId(screen) ?? pageStoryId(screen, viewport);
      const host = spec.host ?? `${spec.tenantSlug ?? 'studio'}.localhost`;
      await page.goto(`http://${host}:${port}/iframe.html?id=${id}&viewMode=story`, { waitUntil: 'load' });
    }
    await spec.ready(page);
    if (!serverHtmlScreenNames.has(screen) && !componentScreenNames.has(screen)) await page.waitForFunction(() => document.documentElement.dataset['fixtureReady'] === 'true');
    await settlePage(page, spec.waitForNetworkIdle ?? true);
    if (spec.settled) {
      await spec.settled(page);
      await waitForPaint(page);
    }
    if (spec.fullPage) await rasterizeFullDocument(page);
  } catch (error) { failure = String(error); }
  const png = await screenshotStorybookFrame(page, spec, options?.path);
  return { png, failure };
};

export const screenshotStorybookFrame = (page: Page, spec: ScreenSpec, path?: string) =>
  page.screenshot({ fullPage: spec.fullPage ?? false, animations: 'disabled', caret: 'hide', scale: 'css', mask: spec.mask?.(page) ?? [], ...(path === undefined ? {} : { path }) });
