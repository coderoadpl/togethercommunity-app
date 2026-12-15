import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright-core';
import sharp from 'sharp';
import { captureDiagnosticFields } from './storybook-capture-diagnostics.js';
import { createStorybookCapture, launchStorybookBrowser, prepareStorybookCapture, readRasterizationFacts, startStorybookServer } from './storybook-capture-runtime.js';
import { clipBounds } from './storybook-clip-capture.js';
import { componentScreens } from './storybook-component-screens.js';
import { assertRasterPinActive } from './storybook-raster-pin.js';
import { captureScreenshot as captureA } from './visual-band-capture-candidate.js';
import { captureScreenshot as captureB, waitForPaint } from './visual-band-capture-under-test.js';
import { SCREENS as pageScreens, VIEWPORTS, includesViewport } from './visual-screen-inventory.js';

export const MEASUREMENT_PUSH: number = 2;
export const TOTAL_BUDGET_MS = 17 * 60 * 1000;
export const METHODS = ['a', 'B', 'a-freeze-first', 'd'] as const;
export const SCREENS = ['course-long-curriculum--shadcn--desktop', 'lesson--shadcn--desktop', 'lesson--shadcn--mobile', 'lesson--shadcn--mobile-375'] as const;
export type Method = (typeof METHODS)[number];
export interface PlannedLoad { screen: string; load: number; method: Method }
interface Band { index: number; y: number; height: number; width: number; pixelSha256: string; milliseconds: number }
export const readGeometry = (page: Page, screen: string) => page.evaluate((name) => {
  const codes = name.startsWith('lesson--') ? [...document.querySelectorAll('code')].filter((element) => !element.closest('pre')).slice(0, 3) : [];
  const inlineCode = codes.map((element) => {
    const rect = element.getBoundingClientRect();
    return { text: element.textContent, x: rect.x, y: rect.y, width: rect.width };
  });
  const next = codes[0]?.nextSibling;
  let afterCode = null;
  if (next?.nodeType === Node.TEXT_NODE) {
    const range = document.createRange();
    range.selectNodeContents(next);
    const rect = range.getBoundingClientRect();
    afterCode = { text: next.textContent, x: rect.x, y: rect.y, width: rect.width };
  }
  const input = name.startsWith('course-long-curriculum--') ? document.querySelector('[data-testid="course-discussion-search"] input') : null;
  const search = input?.getBoundingClientRect();
  return {
    inlineCode, afterCode, search: search ? { x: search.x, y: search.y, width: search.width, height: search.height } : null,
    scroll: { width: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth), height: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight) },
    viewport: { width: window.visualViewport?.width, height: window.visualViewport?.height }, devicePixelRatio: window.devicePixelRatio,
    fonts: [...document.fonts].map((font) => ({ family: font.family, status: font.status })),
  };
}, screen);
type Geometry = Awaited<ReturnType<typeof readGeometry>>;
export interface LoadResult extends PlannedLoad {
  sha256: string | null; pixelSha256: string | null; path: string | null; failure: string | null;
  bands: Band[]; shots: { path: string; pixelSha256: string; sha256: string; y: number; scrollY: number; clipped: boolean }[];
  midReading: boolean; before: Geometry | null; afterFirst: Geometry | null; after: Geometry | null; afterRelayout: Geometry | null;
  milliseconds: number; preparationMilliseconds: number; captureMilliseconds: number;
}
interface Shot { png: Buffer; y: number; scrollY: number; milliseconds: number; clipped: boolean }
export const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export const deriveTallScreens = (goldens = resolve('tasks/visual-goldens')) => [...pageScreens, ...componentScreens].flatMap((spec) => VIEWPORTS
  .filter((viewport) => includesViewport(spec, viewport) && spec.fullPage)
  .flatMap((viewport) => {
    const screen = `${spec.name}--shadcn--${viewport.name}`;
    const png = readFileSync(join(goldens, `${screen}.png`));
    return png.readUInt32BE(20) > viewport.height ? [screen] : [];
  }));
export const planLoads = (push = MEASUREMENT_PUSH, tallScreens: readonly string[] = []): PlannedLoad[] => {
  if (push === 2) return Array.from({ length: 20 }, (_, index) => tallScreens
    .filter((screen) => index < 5 || SCREENS.some((affected) => affected === screen))
    .map((screen) => ({ screen, load: index + 1, method: 'a' as const }))).flat();
  const counts = { a: 36, B: 8, 'a-freeze-first': 6, d: 6 };
  const plan: PlannedLoad[] = Array.from({ length: 36 }, (_, index) => METHODS.filter((method) => index < counts[method])
    .flatMap((method) => SCREENS.map((screen) => ({ screen, load: index + 1, method })))).flat();
  const telemetry = 'telemetry-overview--shadcn--desktop';
  if (tallScreens.includes(telemetry)) plan.push(...Array.from({ length: 16 }, (_, index) => ({ screen: telemetry, load: index + 1, method: 'a' as const })));
  return plan;
};
export const withinDeadline = async <T>(deadline: number, run: () => Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([Promise.resolve().then(run), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Load wall-clock deadline exceeded')), Math.max(0, deadline - performance.now()));
    })]);
  } finally { clearTimeout(timer); }
};

export const instrumentPage = (page: Page, method: Method, shots: Shot[], result: LoadResult) => {
  let scrollY = 0;
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('Missing viewport');
  return new Proxy(page, {
    get(target, property) {
      if (property === 'evaluate') return async (callback: Parameters<Page['evaluate']>[0], arg?: unknown) => {
        const value: unknown = await target.evaluate(callback, arg);
        if (typeof value === 'number') scrollY = value;
        return value;
      };
      if (property === 'screenshot') return async (options: Parameters<Page['screenshot']>[0]) => {
        const first = shots.length === 0;
        const actual = method === 'a-freeze-first' && first
          ? { ...options, fullPage: true, clip: { x: 0, y: 0, width: viewport.width, height: Math.min(viewport.height, result.before?.scroll.height ?? viewport.height) } }
          : options;
        const startedAt = performance.now();
        const png = await target.screenshot(actual);
        shots.push({ png, y: actual?.clip?.y ?? (shots.length * viewport.height), scrollY,
          milliseconds: performance.now() - startedAt, clipped: actual?.clip !== undefined });
        if (first && result.midReading) result.afterFirst = await readGeometry(target, result.screen);
        return png;
      };
      const value: unknown = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
};

const recordBands = async (shots: Shot[], result: LoadResult, png: Buffer) => {
  const dimensions = await sharp(png).metadata();
  if (!dimensions.width || !dimensions.height) throw new Error('Missing output dimensions');
  const viewport = VIEWPORTS.find((entry) => result.screen.endsWith(`--${entry.name}`));
  if (!viewport) throw new Error('Missing viewport');
  const bounds = clipBounds(dimensions.width, dimensions.height, viewport.height);
  for (const [index, shot] of shots.entries()) {
    const band = bounds[index];
    if (!band) throw new Error('Unexpected extra screenshot');
    const data = await sharp(shot.png, { ignoreIcc: true }).extract({ left: 0, top: shot.clipped ? 0 : band.y - shot.scrollY, width: band.width, height: band.height }).ensureAlpha().raw().toBuffer();
    result.bands.push({ index, y: band.y, width: band.width, height: band.height, pixelSha256: hash(data), milliseconds: shot.milliseconds });
  }
};
export const forceRelayout = async (page: Page) => {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('Missing viewport');
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Emulation.setDeviceMetricsOverride', { width: 1, height: 1, deviceScaleFactor: 1, mobile: false });
    await session.send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false });
    await waitForPaint(page);
  } finally { await session.detach(); }
};

export const runExperiment = async () => {
  if (process.platform !== 'darwin') throw new Error('This measurement requires the macOS CI raster pin');
  const output = resolve('out/visual');
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  const startedAt = performance.now();
  const results: LoadResult[] = [];
  const crashes: string[] = [];
  const captures = new Map<string, Awaited<ReturnType<typeof createStorybookCapture>>>();
  const tallScreens = deriveTallScreens();
  const plan = planLoads(MEASUREMENT_PUSH, tallScreens);
  let server: Awaited<ReturnType<typeof startStorybookServer>> | undefined;
  let browser: Browser | undefined;
  let rasterizationFacts: Awaited<ReturnType<typeof readRasterizationFacts>> | undefined;
  const summary = () => ({ measurement: 'first-band-document-layout', measurementPush: MEASUREMENT_PUSH, tallScreens,
    plannedLoads: plan.length, completedLoads: results.length, milliseconds: performance.now() - startedAt,
    browserVersion: browser?.version(), rasterizationFacts, crashes, results });
  const save = () => writeFileSync(join(output, 'summary.json'), JSON.stringify(summary(), null, 2));
  const watchdog = setTimeout(() => { crashes.push('Probe exceeded total wall-clock budget'); save(); process.exit(1); }, TOTAL_BUDGET_MS);
  watchdog.unref();
  try {
    server = await startStorybookServer();
    browser = await launchStorybookBrowser();
    rasterizationFacts = await readRasterizationFacts(browser);
    assertRasterPinActive(rasterizationFacts);
    for (const planned of plan) {
      const viewport = VIEWPORTS.find((entry) => planned.screen.endsWith(`--${entry.name}`));
      const name = planned.screen.split('--shadcn--')[0];
      const spec = [...pageScreens, ...componentScreens].find((entry) => entry.name === name);
      if (!viewport || !spec) throw new Error(`Unknown screen: ${planned.screen}`);
      let capture = captures.get(planned.screen);
      const currentPath = join(output, 'load.png');
      const result: LoadResult = { ...planned, sha256: null, pixelSha256: null, path: null, failure: null, bands: [], shots: [], midReading: planned.load % 2 === 0,
        before: null, afterFirst: null, after: null, afterRelayout: null, milliseconds: 0, preparationMilliseconds: 0, captureMilliseconds: 0 };
      const loadStartedAt = performance.now();
      const shots: Shot[] = [];
      try {
        if (!capture) {
          capture = await createStorybookCapture(browser, viewport);
          captures.set(planned.screen, capture);
        }
        const { page, errors } = capture;
        errors.length = 0;
        const port = server.port;
        await withinDeadline(loadStartedAt + 60_000, async () => {
          await prepareStorybookCapture(page, spec, viewport.name, port, false);
          result.preparationMilliseconds = performance.now() - loadStartedAt;
          result.before = await readGeometry(page, planned.screen);
          if (planned.method === 'd') {
            await forceRelayout(page);
            result.afterRelayout = await readGeometry(page, planned.screen);
          }
          const captureStartedAt = performance.now();
          const options = { path: currentPath, fullPage: spec.fullPage ?? false, mask: spec.mask?.(page) ?? [] };
          const observed = instrumentPage(page, planned.method, shots, result);
          await (planned.method === 'a' ? captureA : captureB)(observed, options);
          result.captureMilliseconds = performance.now() - captureStartedAt;
          result.after = await readGeometry(page, planned.screen);
          const png = readFileSync(currentPath);
          result.sha256 = hash(png);
          result.pixelSha256 = hash(await sharp(png, { ignoreIcc: true }).ensureAlpha().raw().toBuffer());
          result.path = `stitched--${planned.method}--${planned.screen}--${result.pixelSha256}.png`;
          if (!existsSync(join(output, result.path))) writeFileSync(join(output, result.path), png);
          await recordBands(shots, result, png);
          const diagnostics = await page.evaluate(() => ({ fixtureErrors: document.documentElement.dataset['fixtureErrors'], text: document.body.innerText.slice(0, 2000) }));
          const fields = captureDiagnosticFields({ ...diagnostics, pageErrors: errors });
          if (fields.failsGate) throw new Error(`Capture diagnostics: ${fields.logSuffix}`);
          if (png.length <= (spec.minBytes ?? 10 * 1024)) throw new Error(`Screenshot is only ${String(png.length)} bytes`);
        });
      } catch (error) {
        result.failure = String(error);
        if (capture) {
          const failedCapture = capture;
          await withinDeadline(performance.now() + 2000, () => failedCapture.context.close()).catch(() => undefined);
          captures.delete(planned.screen);
        }
      } finally {
        for (const shot of shots) {
          const pixelSha256 = hash(await sharp(shot.png, { ignoreIcc: true }).ensureAlpha().raw().toBuffer());
          const path = `shot--${planned.screen}--${pixelSha256}.png`;
          if (!existsSync(join(output, path))) writeFileSync(join(output, path), shot.png);
          result.shots.push({ path, pixelSha256, sha256: hash(shot.png), y: shot.y, scrollY: shot.scrollY, clipped: shot.clipped });
        }
        rmSync(currentPath, { force: true });
        result.milliseconds = performance.now() - loadStartedAt;
        results.push(result);
        appendFileSync(join(output, 'loads.jsonl'), `${JSON.stringify(result)}\n`);
        save();
        console.log(`${result.method}/${result.screen}/${result.load}: ${result.pixelSha256 ?? 'no file'}; bands=${result.bands.length}; ms=${Math.round(result.milliseconds)}; failure=${result.failure ?? 'none'}`);
      }
    }
  } catch (error) { crashes.push(String(error)); }
  finally {
    const runningBrowser = browser;
    if (runningBrowser) await withinDeadline(performance.now() + 5000, () => runningBrowser.close()).catch((error: unknown) => crashes.push(`Browser cleanup: ${String(error)}`));
    if (server) {
      const runningServer = server;
      await withinDeadline(performance.now() + 2000, () => runningServer.close()).catch((error: unknown) => crashes.push(`Server cleanup: ${String(error)}`));
    }
    clearTimeout(watchdog);
    save();
  }
  if (crashes.length > 0 || results.some((result) => result.failure !== null) || results.length !== plan.length) process.exitCode = 1;
};

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv.length !== 2) throw new Error('Usage: visual-raster-experiment.ts');
  await runExperiment();
}
