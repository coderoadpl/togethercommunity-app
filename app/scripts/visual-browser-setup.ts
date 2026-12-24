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

// Playwright sets the generic monospace family to Courier once per page, and Chrome can later put its own preference (Menlo) back.
export const pinMonospaceFont = (): void => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(':where(code, kbd, pre, samp, textarea, tt) { font-family: Courier; }');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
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

const capturedFramePaintLimitMs = 20_000;
const uncapturedFramePaintCapMs = 2_000;

interface FrameElement {
  boundingBox: () => Promise<{ y: number; height: number } | null>;
  evaluate: (measure: (element: Element) => Promise<boolean>) => Promise<boolean>;
  dispose: () => Promise<void>;
}
interface CaptureFrame extends Pick<Frame, 'evaluate' | 'isDetached' | 'url'> {
  parentFrame: () => CaptureFrame | null;
  frameElement: () => Promise<FrameElement>;
  waitForLoadState: (state: 'load', options: { timeout: number }) => Promise<void>;
}
interface FramedPage extends Pick<Page, 'evaluate'> {
  frames: () => CaptureFrame[];
}
export interface ChildFrameSettling {
  fullPage: boolean;
  onUnconfirmedFramePaint: (url: string) => void;
}

const withFrameElement = async <T>(frame: CaptureFrame, use: (element: FrameElement) => Promise<T>): Promise<T> => {
  const element = await frame.frameElement();
  try {
    return await use(element);
  } finally {
    await element.dispose();
  }
};

const isInViewport = async (frame: CaptureFrame): Promise<boolean> => {
  const parent = frame.parentFrame();
  if (parent === null) return true;
  // An off-screen cross-origin parent never delivers intersection callbacks, so the parent has to be checked first.
  if (!await isInViewport(parent)) return false;
  return withFrameElement(frame, (element) => element.evaluate((target) => new Promise<boolean>((resolve) => {
    const observer = new IntersectionObserver((entries) => {
      observer.disconnect();
      resolve(target.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
        && entries.some(({ intersectionRect }) => intersectionRect.width > 0 && intersectionRect.height > 0));
    });
    observer.observe(target);
  })));
};

const withFrameScrolledIntoDocumentView = async (page: FramedPage, frame: CaptureFrame, settle: () => Promise<void>): Promise<void> => {
  const box = await withFrameElement(frame, (element) => element.boundingBox());
  const previousScroll = box === null ? null : await page.evaluate(({ y, height }) => {
    if (y + height > 0 && y < window.innerHeight) return null;
    const { scrollX: left, scrollY: top } = window;
    window.scrollTo({ left, top: top + y, behavior: 'instant' });
    return { left, top };
  }, { y: box.y, height: box.height });
  try {
    await settle();
  } finally {
    if (previousScroll !== null) await page.evaluate(({ left, top }) => { window.scrollTo({ left, top, behavior: 'instant' }); }, previousScroll);
  }
};

const paintsWithin = async (frame: CaptureFrame, limitMs: number): Promise<boolean> => {
  let limit: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      waitForPaint(frame).then(() => true),
      new Promise<boolean>((resolve) => {
        limit = setTimeout(() => resolve(false), limitMs);
      }),
    ]);
  } finally {
    clearTimeout(limit);
  }
};

const requireFramePaint = async (frame: CaptureFrame): Promise<void> => {
  const painted = await paintsWithin(frame, capturedFramePaintLimitMs).catch((error: unknown) => {
    throw new Error(`Child frame in the capture could not confirm its paint: ${frame.url()}: ${String(error)}`);
  });
  if (!painted) throw new Error(`Child frame in the capture did not paint within ${capturedFramePaintLimitMs} ms: ${frame.url()}`);
};

const forEachDocumentFrame = async (page: FramedPage, settle: (frame: CaptureFrame) => Promise<void>): Promise<void> => {
  for (const frame of page.frames()) {
    if (frame.parentFrame() === null || frame.isDetached() || !/^https?:/u.test(frame.url())) continue;
    try {
      await settle(frame);
    } catch (error) {
      if (!frame.isDetached()) throw error;
    }
  }
};

const settleFramePaint = async (frame: CaptureFrame, onUnconfirmedFramePaint: (url: string) => void): Promise<void> => {
  if (await isInViewport(frame)) return requireFramePaint(frame);
  // Chrome stops animation frames in a hidden or off-screen cross-origin frame, so its paint can never be confirmed.
  if (!await paintsWithin(frame, uncapturedFramePaintCapMs).catch(() => true)) onUnconfirmedFramePaint(frame.url());
};

export const settleChildFrames = (page: FramedPage, { fullPage, onUnconfirmedFramePaint }: ChildFrameSettling): Promise<void> =>
  forEachDocumentFrame(page, async (frame) => {
    await frame.waitForLoadState('load', { timeout: 20000 });
    const settle = () => settleFramePaint(frame, onUnconfirmedFramePaint);
    await (fullPage ? withFrameScrolledIntoDocumentView(page, frame, settle) : settle());
  });

export const waitForVisibleFramePaints = (page: FramedPage): Promise<void> => forEachDocumentFrame(page, async (frame) => {
  if (await isInViewport(frame)) await requireFramePaint(frame);
});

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

export const settlePage = async (
  page: Page,
  { waitForNetworkIdle, ...childFrames }: ChildFrameSettling & { waitForNetworkIdle: boolean },
): Promise<void> => {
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
  await settleChildFrames(page, childFrames);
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
