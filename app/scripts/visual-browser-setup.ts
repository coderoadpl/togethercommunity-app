import type { Browser, BrowserContext, BrowserContextOptions, Frame, Page, Request } from 'playwright-core';
import { visualRequestPolicy, visualSeedTime } from './visual-request-policy.js';
import { createVisualNetworkIdle } from './visual-network-idle.js';
const languageStorageKey = 'together-language';
const placeholderPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAA8AAAAIcCAYAAAA5Xcd7AAALcUlEQVR4Ae3BAQGAAAwCMKR/zPfQHrLtubs3AAAA8HMNAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAxoAAAAY0AAAAMCABgAAAAY0AAAAMKABAACAAQ0AAAAMaAAAAGBAAwAAAAMaAAAAGNAAAADAgAYAAAAGNAAAADCgAQAAgAENAAAADGgAAABgQAMAAAADGgAAABjQAAAAwIAGAAAABjQAAAAwoAEAAIABDQAAAAxoAAAAYEADAAAAAz4BuQfjJzaLiAAAAABJRU5ErkJggg==',
  'base64',
);

const blankFrameHtml = '<!doctype html><html><body style="margin:0;background:#000"></body></html>';

const networkIdleTrackers = new WeakMap<Page, ReturnType<typeof createVisualNetworkIdle>>();

const attachNetworkIdleTracker = (page: Page): void => {
  const tracker = createVisualNetworkIdle();
  networkIdleTrackers.set(page, tracker);
  page.on('request', (request) => tracker.requestStarted(request, request.url()));
  page.on('requestfinished', tracker.requestEnded);
  page.on('requestfailed', tracker.requestEnded);
  page.on('frameattached', tracker.frameAttached);
  page.on('framenavigated', tracker.frameNavigated);
};

const isChildFrameNavigation = (request: Request): boolean => {
  if (!request.isNavigationRequest()) return false;
  try {
    return request.frame().parentFrame() !== null;
  } catch {
    return false;
  }
};

const stubNonDeterministicRequests = async (context: BrowserContext): Promise<void> => {
  await context.route('**/*', (route) => {
    const request = route.request();
    const policy = visualRequestPolicy(new URL(request.url()), request.resourceType(), isChildFrameNavigation(request));
    if (policy === 'abort') return route.abort();
    if (policy === 'continue') return route.continue();
    if (policy === 'blank-frame') return route.fulfill({ contentType: 'text/html', body: blankFrameHtml });
    return route.fulfill({ contentType: 'image/png', body: placeholderPng });
  });
};

export const applyChrome = async (context: BrowserContext): Promise<void> => {
  await context.addInitScript(
    (langKey) => {
      // Capture waits must observe compositor frames even after Playwright installs its clock.
      const nativeFrame = window.requestAnimationFrame.bind(window);
      window.addEventListener('visual:paint-request', () => {
        nativeFrame(() => nativeFrame(() => window.dispatchEvent(new Event('visual:paint-ready'))));
      });
      Object.defineProperty(window, 'EventSource', { configurable: true, value: undefined });
      try {
        window.localStorage.setItem(langKey, 'en');
      } catch {
        // storage disabled — the choice simply won't persist
      }
    },
    languageStorageKey,
  );
};

export const waitForPaint = async (page: Pick<Page, 'evaluate'> | Pick<Frame, 'evaluate'>): Promise<void> => {
  await page.evaluate(() => new Promise<void>((resolve) => {
    window.addEventListener('visual:paint-ready', () => resolve(), { once: true });
    window.dispatchEvent(new Event('visual:paint-request'));
  }));
};

const settleChildFrame = async (page: Page, frame: Frame): Promise<void> => {
  if (frame === page.mainFrame() || frame.isDetached() || !/^https?:/u.test(frame.url())) return;
  try {
    await frame.waitForLoadState('load', { timeout: 20000 });
  } catch (error) {
    if (frame.isDetached()) return;
    throw error;
  }
  let paintCap: ReturnType<typeof setTimeout> | undefined;
  // Chrome stops animation frames in a hidden or off-screen cross-origin frame, so its paint can never be confirmed.
  await Promise.race([
    waitForPaint(frame).catch(() => undefined),
    new Promise<void>((resolve) => {
      paintCap = setTimeout(resolve, 2000);
    }),
  ]);
  clearTimeout(paintCap);
};

// A full-page shot can composite tiles Chrome last rasterised off-screen; bringing the whole document on-screen first lets it rasterise them as visible content.
export const rasterizeFullDocument = async (page: Page): Promise<void> => {
  const { scrollX, scrollY, stops } = await page.evaluate(() => {
    const { clientHeight, scrollHeight } = document.documentElement;
    const bottom = Math.max(0, scrollHeight - clientHeight);
    return { scrollX: window.scrollX, scrollY: window.scrollY, stops: Array.from({ length: Math.ceil(bottom / clientHeight) + 1 }, (_, index) => Math.min(bottom, index * clientHeight)) };
  });
  for (const top of stops) {
    await page.evaluate((position) => { window.scrollTo({ left: position.x, top: position.y, behavior: 'instant' }); }, { x: scrollX, y: top });
    await waitForPaint(page);
  }
  await page.evaluate((position) => { window.scrollTo({ left: position.x, top: position.y, behavior: 'instant' }); }, { x: scrollX, y: scrollY });
  await waitForPaint(page);
};

export const settlePage = async (page: Page, waitForNetworkIdle = true): Promise<void> => {
  if (waitForNetworkIdle) {
    const tracker = networkIdleTrackers.get(page);
    if (!tracker) throw new Error('Capture page has no network-idle tracker');
    await tracker.wait();
  }
  await page.evaluate(async () => {
    await document.fonts.ready;
    // decode() never settles for a lazy image beyond Chrome's load distance, which varies with its network estimate.
    for (const image of document.images) if (image.loading === 'lazy' && !image.complete) image.loading = 'eager';
    await Promise.all([...document.images].filter((image) => !image.complete || image.naturalWidth > 0).map((image) => image.decode()));
  });
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.MuiDataGrid-virtualScrollerContent')].every((content) => {
      const rowsBottom = Math.max(...[...content.querySelectorAll('.MuiDataGrid-row')].map((row) => row.getBoundingClientRect().bottom));
      return rowsBottom === -Infinity || Math.abs(content.getBoundingClientRect().bottom - rowsBottom) <= 1;
    }), undefined, { timeout: 20000 });
  await page.addStyleTag({
    content: `
      *, *::before, *::after {
        animation: none !important;
        transition: none !important;
        caret-color: transparent !important;
      }
    `,
  });
  for (const frame of page.frames()) await settleChildFrame(page, frame);
  await waitForPaint(page);
};

export const createVisualCapture = async (
  browser: Browser,
  viewport: { width: number; height: number },
  storageState?: BrowserContextOptions['storageState'],
): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    colorScheme: 'light',
    locale: 'pl-PL',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
    ...(storageState === undefined ? {} : { storageState }),
  });
  await applyChrome(context);
  await stubNonDeterministicRequests(context);
  const page = await context.newPage();
  attachNetworkIdleTracker(page);
  await page.clock.setFixedTime(new Date(visualSeedTime));
  return { context, page };
};
