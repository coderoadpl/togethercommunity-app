import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright-core';
import sharp from 'sharp';
import { captureDiagnosticFields } from './storybook-capture-diagnostics.js';
import { launchStorybookBrowser, prepareStorybookCapture, readRasterizationFacts, startStorybookServer } from './storybook-capture-runtime.js';
import { captureScreenshot, clipBounds, stitchClips } from './storybook-clip-capture.js';
import { componentScreens } from './storybook-component-screens.js';
import { pageScreens } from './storybook-page-screens.js';
import { assertRasterPinActive } from './storybook-raster-pin.js';
import { createVisualCapture, waitForPaint } from './visual-browser-setup.js';
import { SCREENS as inventory, VIEWPORTS, includesViewport } from './visual-screen-inventory.js';

export const ARMS = ['S', 'E', 'A', 'K'] as const;
export type Arm = (typeof ARMS)[number];
export type Mode = 'faithful' | 'amplified';
export const SELECTED_ARMS: readonly Arm[] = ['A'];
export const ITERATIONS_PER_MODE = 3;
export const CONTROL_ITERATIONS = 3;
export const IDLE_CONTEXTS = 4;
export const TOTAL_BUDGET_MS = 16 * 60 * 1000;
export const SCREENS = ['telemetry-overview--shadcn--desktop', 'telemetry-overview--shadcn--mobile'] as const;
export const REPLICA_DEVIATIONS = [
  'Predecessor image comparison is offline, so its gate comparator pauses are absent.',
  'The isolated panel-course predecessor uses the iteration page to keep exactly one live context in faithful mode; all predecessor navigations and captures retain gate order.',
] as const;
export interface PlannedIteration { screen: string; arm: Arm; mode: Mode; iteration: number }
export interface ClipResult {
  index: number; y: number; width: number; height: number; sha256: string; pixelSha256: string;
  uniformBackground: boolean; contentExpected: boolean; path: string; milliseconds: number;
}
export interface IterationResult extends PlannedIteration {
  sha256: string | null; pixelSha256: string | null; path: string | null; failure: string | null;
  clips: ClipResult[]; milliseconds: number; preparationMilliseconds: number; captureMilliseconds: number;
  memory: unknown; geometry: PageGeometry | null; repeatedElements: number[]; predecessorTimings: { name: string; milliseconds: number }[];
}
interface Box { index: number; x: number; y: number; width: number; height: number }
interface PageGeometry {
  width: number; height: number; content: Box; boxes: Box[]; background: number[];
  positioned: (Box & { position: string; tag: string })[];
}
interface CapturedBand { png: Buffer; y: number; milliseconds: number }

export const planIterations = (arms: readonly Arm[] = SELECTED_ARMS, count = ITERATIONS_PER_MODE, controlCount = CONTROL_ITERATIONS): PlannedIteration[] => arms.flatMap((arm) =>
  (arm === 'K' ? ['faithful'] as const : ['faithful', 'amplified'] as const).flatMap((mode) => SCREENS.flatMap((screen) =>
    Array.from({ length: arm === 'K' ? controlCount : count }, (_, index) => ({ arm, mode, screen, iteration: index + 1 })))));

export const creatorReplay = (viewport: (typeof VIEWPORTS)[number]) => {
  const order = (name: string) => {
    const index = componentScreens.findIndex((spec) => spec.name === name);
    return index === -1 ? inventory.findIndex((spec) => spec.name === name) : inventory.length + index;
  };
  const specs = [...pageScreens, ...componentScreens].filter((spec) => spec.auth === 'creator' && includesViewport(spec, viewport))
    .sort((left, right) => order(left.name) - order(right.name));
  const target = specs.findIndex((spec) => spec.name === 'telemetry-overview');
  if (target === -1) throw new Error('Missing telemetry target');
  return specs.slice(0, target + 1);
};

export const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
export const withinDeadline = async <T>(deadline: number, run: () => Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([Promise.resolve().then(run), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Iteration wall-clock deadline exceeded')), Math.max(0, deadline - performance.now()));
    })]);
  } finally { clearTimeout(timer); }
};

export const measureGeometry = (page: Pick<Page, 'evaluate'>): Promise<PageGeometry> => page.evaluate(() => {
  const root = document.querySelector('[data-testid="telemetry-overview"]');
  if (!root) throw new Error('Missing telemetry content');
  const all = [...document.querySelectorAll('*')];
  const elements = all.map((element, index) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      box: { index, x: rect.x + window.scrollX, y: rect.y + window.scrollY, width: rect.width, height: rect.height },
      visible: style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0' && rect.width > 0 && rect.height > 0,
      content: root.contains(element) && (element.matches('input,textarea,button,select,svg,img')
        || [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())),
      position: style.position, tag: element.tagName,
    };
  });
  const boxes = elements.filter((element) => element.visible && element.content).map((element) => element.box);
  const positioned = elements.filter((element) => element.visible && (element.position === 'sticky' || element.position === 'fixed'))
    .map((element) => ({ ...element.box, position: element.position, tag: element.tag }));
  const content = root.getBoundingClientRect();
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Cannot resolve page background');
  const candidates = [document.body, document.documentElement].map((element) => getComputedStyle(element).backgroundColor);
  const background = candidates.map((color) => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  }).find((color) => color[3] === 255);
  if (!background) throw new Error('No opaque root background');
  return {
    width: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth, document.body.offsetWidth, document.documentElement.offsetWidth, document.body.clientWidth, document.documentElement.clientWidth),
    height: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, document.body.offsetHeight, document.documentElement.offsetHeight, document.body.clientHeight, document.documentElement.clientHeight),
    content: { index: all.indexOf(root), x: content.x + window.scrollX, y: content.y + window.scrollY, width: content.width, height: content.height }, boxes, background, positioned,
  };
});

export const uniformContentBackground = (pixels: Buffer, width: number, height: number, y: number, geometry: PageGeometry) => {
  const left = Math.max(0, Math.ceil(geometry.content.x));
  const right = Math.min(width, Math.floor(geometry.content.x + geometry.content.width));
  const contentExpected = geometry.boxes.some((box) => box.y < y + height && box.y + box.height > y && box.x < right && box.x + box.width > left);
  if (!contentExpected || right <= left) return { contentExpected, uniformBackground: false };
  for (let row = 0; row < height; row++) for (let x = left; x < right; x++) {
    const offset = (row * width + x) * 4;
    for (let channel = 0; channel < 4; channel++) if (pixels[offset + channel] !== geometry.background[channel]) return { contentExpected, uniformBackground: false };
  }
  return { contentExpected, uniformBackground: true };
};

const readMemory = async (page: Page) => {
  const session = await page.context().newCDPSession(page);
  try {
    const dom = await session.send('Memory.getDOMCounters');
    const heap = await session.send('Runtime.getHeapUsage');
    return { dom, heap, rendererResidentBytes: null, unavailable: 'CDP exposes heap and DOM counters, not renderer resident memory on this runner' };
  } catch (error) { return { unavailable: String(error) }; }
  finally { await session.detach(); }
};

const measureSize = (page: Page) => page.evaluate(() => ({
  width: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth, document.body.offsetWidth,
    document.documentElement.offsetWidth, document.body.clientWidth, document.documentElement.clientWidth),
  height: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, document.body.offsetHeight,
    document.documentElement.offsetHeight, document.body.clientHeight, document.documentElement.clientHeight),
}));

const captureCandidate = async (page: Page, arm: Arm, geometry: PageGeometry, path: string, bands: CapturedBand[], repeated: number[]) => {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('Missing viewport');
  const options = { path, fullPage: true, mask: [] };
  if (arm === 'S') {
    await captureScreenshot({
      viewportSize: () => page.viewportSize(), evaluate: (measure) => page.evaluate(measure),
      screenshot: async (screenshotOptions) => {
        const startedAt = performance.now();
        const png = await page.screenshot(screenshotOptions);
        bands.push({ png, y: screenshotOptions?.clip?.y ?? 0, milliseconds: performance.now() - startedAt });
        return png;
      },
    }, options);
    return;
  }
  if (arm === 'K') {
    const startedAt = performance.now();
    const png = await page.screenshot({ ...options, animations: 'disabled', caret: 'hide', scale: 'css' });
    bands.push({ png, y: 0, milliseconds: performance.now() - startedAt });
    return;
  }
  const size = arm === 'E' ? await measureSize(page) : geometry;
  const decoded = [];
  const seen = new Map<number, number>();
  for (const clip of clipBounds(size.width, size.height, viewport.height)) {
    const startedAt = performance.now();
    let png: Buffer;
    if (arm === 'A') {
      await page.evaluate((y) => { window.scrollTo({ left: 0, top: y, behavior: 'instant' }); }, clip.y);
      await waitForPaint(page);
      const visible = await page.evaluate((band) => ({
        y: window.scrollY,
        elements: [...document.querySelectorAll('*')].flatMap((element, index) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return rect.bottom > 0 && rect.top < window.innerHeight && rect.width > 0 && rect.height > 0
            && rect.bottom + window.scrollY > band.y && rect.top + window.scrollY < band.y + band.height
            && style.display !== 'none' && style.visibility !== 'hidden'
            && (element.matches('input,textarea,button,select,svg,img') || [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())) ? [index] : [];
        }),
      }), { y: clip.y, height: clip.height });
      const shot = await page.screenshot({ fullPage: false, animations: 'allow', caret: 'initial', scale: 'css', mask: [] });
      png = await sharp(shot, { ignoreIcc: true }).extract({ left: 0, top: clip.y - visible.y, width: clip.width, height: clip.height }).png().toBuffer();
      for (const index of visible.elements) seen.set(index, (seen.get(index) ?? 0) + 1);
    } else {
      png = await page.screenshot({ fullPage: true, clip, animations: 'allow', caret: 'initial', scale: 'css', mask: [] });
    }
    bands.push({ png, y: clip.y, milliseconds: performance.now() - startedAt });
    decoded.push(await sharp(png, { ignoreIcc: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true }));
  }
  repeated.push(...[...seen].filter(([, count]) => count > 1).map(([index]) => index));
  const after = await measureSize(page);
  if (size.width !== after.width || size.height !== after.height) throw new Error(`Page size changed during capture: ${size.width}x${size.height} to ${after.width}x${after.height}`);
  const pixels = stitchClips(size.width, size.height, viewport.height, decoded);
  const png = await sharp(pixels, { raw: { width: size.width, height: size.height, channels: 4 } })
    .png({ compressionLevel: 9, palette: false, adaptiveFiltering: false }).toBuffer();
  writeFileSync(path, png);
};

const recordBands = async (bands: CapturedBand[], result: IterationResult, geometry: PageGeometry, output: string) => {
  for (const [index, band] of bands.entries()) {
    const decoded = await sharp(band.png, { ignoreIcc: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const sha256 = hash(band.png);
    const pixelSha256 = hash(decoded.data);
    const flags = uniformContentBackground(decoded.data, decoded.info.width, decoded.info.height, band.y, geometry);
    const path = `clip--${result.arm}--${result.screen}--${sha256}.png`;
    if (!existsSync(join(output, path))) writeFileSync(join(output, path), band.png);
    if (flags.uniformBackground) writeFileSync(join(output, `blank--${result.arm}--${result.mode}--${result.screen}--${result.iteration}--${index}.png`), band.png);
    result.clips.push({ index, y: band.y, width: decoded.info.width, height: decoded.info.height, sha256, pixelSha256, ...flags, path, milliseconds: band.milliseconds });
  }
};

export const runExperiment = async () => {
  if (process.platform !== 'darwin') throw new Error('This measurement requires the macOS CI raster pin');
  const output = resolve('out/visual');
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  const startedAt = performance.now();
  const results: IterationResult[] = [];
  const crashes: string[] = [];
  const browsers: unknown[] = [];
  const plan = planIterations();
  const summary = () => ({ measurement: 'gate-replay-capture-candidates', selectedArms: SELECTED_ARMS, iterationsPerMode: ITERATIONS_PER_MODE,
    controlIterations: CONTROL_ITERATIONS, idleContexts: IDLE_CONTEXTS, plannedIterations: plan.length, completedIterations: results.length,
    milliseconds: performance.now() - startedAt, replicaDeviations: REPLICA_DEVIATIONS,
    replay: VIEWPORTS.filter((viewport) => viewport.scope === 'all').map((viewport) => ({ viewport: viewport.name, names: creatorReplay(viewport).map((spec) => spec.name) })), browsers, crashes, results });
  const save = () => writeFileSync(join(output, 'summary.json'), JSON.stringify(summary(), null, 2));
  const watchdog = setTimeout(() => { crashes.push('Probe exceeded total wall-clock budget'); save(); process.exit(1); }, TOTAL_BUDGET_MS);
  watchdog.unref();
  let server: Awaited<ReturnType<typeof startStorybookServer>> | undefined;
  let browser: Browser | undefined;
  try {
    server = await startStorybookServer();
    const port = server.port;
    for (const arm of SELECTED_ARMS) {
      browser = await launchStorybookBrowser();
      const facts = await readRasterizationFacts(browser);
      assertRasterPinActive(facts);
      browsers.push({ arm, version: browser.version(), facts, executablePath: process.env['PLAYWRIGHT_CHROME_EXECUTABLE_PATH'] ?? null });
      for (const mode of (arm === 'K' ? ['faithful'] as const : ['faithful', 'amplified'] as const)) {
        const idle: Awaited<ReturnType<typeof createVisualCapture>>[] = [];
        try {
          if (mode === 'amplified') {
            const mobile = VIEWPORTS.find((viewport) => viewport.name === 'mobile');
            const spec = componentScreens.find((spec) => spec.name === 'telemetry-overview');
            if (!mobile || !spec) throw new Error('Missing pressure story');
            for (let index = 0; index < IDLE_CONTEXTS; index++) {
              const capture = await createVisualCapture(browser, mobile);
              idle.push(capture);
              await prepareStorybookCapture(capture.page, spec, mobile.name, server.port, false);
              await captureScreenshot(capture.page, { path: join(output, 'pressure.png'), fullPage: true, mask: [] });
              rmSync(join(output, 'pressure.png'), { force: true });
            }
          }
          for (const planned of plan.filter((entry) => entry.arm === arm && entry.mode === mode)) {
            const viewport = VIEWPORTS.find((viewport) => planned.screen.endsWith(`--${viewport.name}`));
            if (!viewport) throw new Error('Unknown viewport');
            const result: IterationResult = { ...planned, sha256: null, pixelSha256: null, path: null, failure: null, clips: [], milliseconds: 0,
              preparationMilliseconds: 0, captureMilliseconds: 0, memory: null, geometry: null, repeatedElements: [], predecessorTimings: [] };
            const iterationStartedAt = performance.now();
            const capture = await createVisualCapture(browser, viewport);
            const errors: string[] = [];
            capture.page.on('pageerror', (error) => errors.push(error.message));
            const path = join(output, 'iteration.png');
            const bands: CapturedBand[] = [];
            try {
              await withinDeadline(Math.min(startedAt + TOTAL_BUDGET_MS - 5000, iterationStartedAt + 240000), async () => {
                for (const spec of creatorReplay(viewport)) {
                  errors.length = 0;
                  const preparationStartedAt = performance.now();
                  await prepareStorybookCapture(capture.page, spec, viewport.name, port, false);
                  if (spec.name !== 'telemetry-overview') {
                    await captureScreenshot(capture.page, { path: join(output, 'predecessor.png'), fullPage: spec.fullPage ?? false, mask: spec.mask?.(capture.page) ?? [] });
                    result.predecessorTimings.push({ name: spec.name, milliseconds: performance.now() - preparationStartedAt });
                  }
                  const diagnostics = await capture.page.evaluate(() => ({ fixtureErrors: document.documentElement.dataset['fixtureErrors'], text: document.body.innerText.slice(0, 2000) }));
                  const fields = captureDiagnosticFields({ ...diagnostics, pageErrors: errors });
                  if (fields.failsGate) throw new Error(`${spec.name}: ${fields.logSuffix}`);
                }
                result.preparationMilliseconds = performance.now() - iterationStartedAt;
                const geometry = await measureGeometry(capture.page);
                result.geometry = geometry;
                const captureStartedAt = performance.now();
                await captureCandidate(capture.page, arm, geometry, path, bands, result.repeatedElements);
                result.captureMilliseconds = performance.now() - captureStartedAt;
                const png = readFileSync(path);
                result.sha256 = hash(png);
                result.pixelSha256 = hash(await sharp(png, { ignoreIcc: true }).ensureAlpha().raw().toBuffer());
                result.path = `stitched--${arm}--${planned.screen}--${result.sha256}.png`;
                if (!existsSync(join(output, result.path))) writeFileSync(join(output, result.path), png);
                result.memory = await readMemory(capture.page);
              });
            } catch (error) { result.failure = String(error); }
            finally {
              if (result.geometry) await recordBands(bands, result, result.geometry, output).catch((error: unknown) => { result.failure = [result.failure, String(error)].filter(Boolean).join('; '); });
              await withinDeadline(performance.now() + 5000, () => capture.context.close()).catch((error: unknown) => { result.failure = [result.failure, `Context close: ${String(error)}`].filter(Boolean).join('; '); });
              result.milliseconds = performance.now() - iterationStartedAt;
              results.push(result);
              appendFileSync(join(output, 'iterations.jsonl'), `${JSON.stringify(result)}\n`);
              save();
              console.log(`${arm}/${mode}/${planned.screen}/${planned.iteration}: ${result.sha256 ?? 'no file'}; clips=${result.clips.length}; blank=${result.clips.filter((clip) => clip.uniformBackground).length}; ms=${Math.round(result.milliseconds)}; failure=${result.failure ?? 'none'}`);
              rmSync(path, { force: true });
              rmSync(join(output, 'predecessor.png'), { force: true });
            }
          }
        } finally { for (const capture of idle) await capture.context.close(); }
      }
      await browser.close();
      browser = undefined;
    }
  } catch (error) { crashes.push(String(error)); }
  finally {
    if (browser) await browser.close().catch((error: unknown) => crashes.push(String(error)));
    if (server) await server.close();
    clearTimeout(watchdog);
    save();
  }
  if (crashes.length > 0 || results.some((result) => result.failure !== null) || results.length !== plan.length) process.exitCode = 1;
};

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv.length !== 2) throw new Error('Usage: visual-raster-experiment.ts');
  await runExperiment();
}
