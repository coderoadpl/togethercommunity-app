import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createVisualCapture, rasterizeFullDocument, settlePage, waitForPaint } from './visual-browser-setup.js';
import { componentScreenNames, componentStoryId } from './storybook-component-screens.js';
import { pageStoryId, serverHtmlScreenNames } from './storybook-page-screens.js';
import { parseRasterizationFacts, rasterPinSwitch } from './storybook-raster-pin.js';
import { repaintLocator, type ScreenSpec } from './visual-screen-inventory.js';

export const readRasterizationFacts = async (browser: Browser) => {
  const session = await browser.newBrowserCDPSession();
  try {
    const { gpu } = await session.send('SystemInfo.getInfo');
    return parseRasterizationFacts(gpu);
  } finally {
    await session.detach().catch(() => undefined);
  }
};

export const launchStorybookBrowser = () => {
  const executablePath = process.env['PLAYWRIGHT_CHROME_EXECUTABLE_PATH'];
  return chromium.launch({
    headless: true,
    args: [rasterPinSwitch],
    ...(executablePath ? { executablePath } : { channel: 'chrome' }),
  });
};

export const startStorybookServer = async (root = resolve('storybook-static')) => {
  const mime: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
  const server = createServer((req, res) => {
    void (async () => {
      const path = resolve(root, `.${new URL(req.url ?? '/', 'http://localhost').pathname}`);
      if (!path.startsWith(`${root}/`)) { res.writeHead(404).end(); return; }
      try {
        await stat(path);
        res.setHeader('Content-Type', mime[extname(path)] ?? 'application/octet-stream');
        res.end(await readFile(path));
      } catch { res.writeHead(404).end(); }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '0.0.0.0', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Missing static server port');
  return {
    port: address.port,
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
};

export const createStorybookCapture = async (browser: Browser, viewport: { width: number; height: number }) => {
  const { context, page } = await createVisualCapture(browser, viewport);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return { context, page, errors };
};

export const prepareStorybookCapture = async (page: Page, spec: ScreenSpec, viewportName: string, port: number, finalRepaint = true): Promise<void> => {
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
  if (!finalRepaint) return;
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
