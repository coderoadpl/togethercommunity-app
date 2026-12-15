import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright-core';
import sharp from 'sharp';
import { captureDiagnosticFields } from './storybook-capture-diagnostics.js';
import { createStorybookCapture, launchStorybookBrowser, prepareStorybookCapture, readRasterizationFacts, startStorybookServer } from './storybook-capture-runtime.js';
import { captureScreenshot as captureS, clipBounds } from './storybook-clip-capture.js';
import { componentScreens } from './storybook-component-screens.js';
import { assertRasterPinActive } from './storybook-raster-pin.js';
import { captureScreenshot as captureB } from './visual-band-capture-under-test.js';
import { SCREENS as pageScreens, VIEWPORTS } from './visual-screen-inventory.js';

export const ROTATION_OFFSET = 1;
export const LOADS_PER_METHOD = 30;
export const TOTAL_BUDGET_MS = 17 * 60 * 1000;
export const METHODS = ['S', 'B'] as const;
export const SCREENS = ['course-long-curriculum--shadcn--desktop', 'lesson--shadcn--desktop', 'lesson--shadcn--mobile', 'lesson--shadcn--mobile-375'] as const;
export const VARIANTS = ['B-no-compensation', 'B-S-options', 'B-untouched-first', 'S-B-options', 'B-no-paint-wait', 'B-first-clip'] as const;
export type Method = (typeof METHODS)[number] | (typeof VARIANTS)[number];
export interface PlannedLoad { screen: string; load: number; method: Method }
interface Band { index: number; y: number; height: number; width: number; pixelSha256: string; milliseconds: number }
export interface LoadResult extends PlannedLoad {
  sha256: string | null; pixelSha256: string | null; path: string | null; failure: string | null;
  bands: Band[]; milliseconds: number; preparationMilliseconds: number; captureMilliseconds: number;
}
interface Shot { png: Buffer; y: number; scrollY: number; milliseconds: number; clipped: boolean }
export const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export const planLoads = (offset = ROTATION_OFFSET, count = LOADS_PER_METHOD): PlannedLoad[] => [
  ...Array.from({ length: count * 2 }, (_, index) => SCREENS.map((screen) => ({ screen, load: index + 1, method: METHODS[(index + offset) % 2] ?? 'S' }))).flat(),
  ...VARIANTS.flatMap((method, index) => SCREENS.map((screen) => ({ screen, method, load: count * 2 + index + 1 }))),
];
export const withinDeadline = async <T>(deadline: number, run: () => Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([Promise.resolve().then(run), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Load wall-clock deadline exceeded')), Math.max(0, deadline - performance.now()));
    })]);
  } finally { clearTimeout(timer); }
};

export const instrumentPage = (page: Page, method: Method, shots: Shot[]) => {
  let scrollY = 0;
  let bandIndex = 0;
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('Missing viewport');
  return new Proxy(page, {
    get(target, property) {
      if (property === 'evaluate') return async (callback: Parameters<Page['evaluate']>[0], arg?: unknown) => {
        if (method === 'B-untouched-first' && bandIndex === 0 && typeof arg === 'number') return undefined;
        if (method === 'B-no-paint-wait' && String(callback).includes('visual:paint-request')) return undefined;
        const result: unknown = await target.evaluate(callback, arg);
        if (typeof result === 'number') scrollY = result;
        return result;
      };
      if (property === 'evaluateHandle') return async (callback: () => unknown) => {
        const handle = await target.evaluateHandle(callback);
        return {
          evaluate: async (run: Parameters<typeof handle.evaluate>[0]) => {
            if (method === 'B-no-compensation' || (method === 'B-untouched-first' && bandIndex === 0)) return undefined;
            return handle.evaluate(run);
          },
          dispose: () => handle.dispose(),
        };
      };
      if (property === 'screenshot') return async (options: Parameters<Page['screenshot']>[0]) => {
        let actual = options;
        if (method === 'B-S-options') actual = { ...options, caret: 'hide', animations: 'disabled' };
        if (method === 'S-B-options') actual = { ...options, caret: 'initial', animations: 'allow' };
        if (method === 'B-first-clip' && bandIndex === 0) actual = { ...options, fullPage: true, clip: { x: 0, y: 0, width: viewport.width, height: viewport.height } };
        const startedAt = performance.now();
        const png = await target.screenshot(actual);
        shots.push({ png, y: options?.clip?.y ?? bandIndex * viewport.height, scrollY,
          milliseconds: performance.now() - startedAt, clipped: options?.clip !== undefined });
        bandIndex++;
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

export const runExperiment = async () => {
  if (process.platform !== 'darwin') throw new Error('This measurement requires the macOS CI raster pin');
  const output = resolve('out/visual');
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  const startedAt = performance.now();
  const results: LoadResult[] = [];
  const crashes: string[] = [];
  const captures = new Map<string, Awaited<ReturnType<typeof createStorybookCapture>>>();
  const plan = planLoads();
  let server: Awaited<ReturnType<typeof startStorybookServer>> | undefined;
  let browser: Browser | undefined;
  let rasterizationFacts: Awaited<ReturnType<typeof readRasterizationFacts>> | undefined;
  const summary = () => ({ measurement: 'alternating-reference-and-band', rotationOffset: ROTATION_OFFSET, loadsPerMethod: LOADS_PER_METHOD,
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
      const result: LoadResult = { ...planned, sha256: null, pixelSha256: null, path: null, failure: null, bands: [], milliseconds: 0, preparationMilliseconds: 0, captureMilliseconds: 0 };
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
          const captureStartedAt = performance.now();
          const options = { path: currentPath, fullPage: spec.fullPage ?? false, mask: spec.mask?.(page) ?? [] };
          const observed = instrumentPage(page, planned.method, shots);
          await (planned.method.startsWith('S') ? captureS : captureB)(observed, options);
          result.captureMilliseconds = performance.now() - captureStartedAt;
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
        for (const [index, shot] of shots.entries()) writeFileSync(join(output, `failed-shot--${planned.screen}--${planned.method}--${planned.load}--${index}.png`), shot.png);
        if (capture) {
          const failedCapture = capture;
          await withinDeadline(performance.now() + 2000, () => failedCapture.context.close()).catch(() => undefined);
          captures.delete(planned.screen);
        }
      } finally {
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
