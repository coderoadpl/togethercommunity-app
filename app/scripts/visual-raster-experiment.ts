import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright-core';
import sharp from 'sharp';
import { z } from 'zod';
import { captureDiagnosticFields } from './storybook-capture-diagnostics.js';
import { createStorybookCapture, launchStorybookBrowser, prepareStorybookCapture, readRasterizationFacts, startStorybookServer } from './storybook-capture-runtime.js';
import { captureScreenshot, clipBounds, stitchClips } from './storybook-clip-capture.js';
import { componentScreens, componentStoryId } from './storybook-component-screens.js';
import { assertRasterPinActive } from './storybook-raster-pin.js';
import { waitForPaint } from './visual-browser-setup.js';
import { VIEWPORTS } from './visual-screen-inventory.js';
import { comparePng } from './visual-png-compare.js';

export const METHODS = ['S', 'E', 'A'] as const;
export type Method = (typeof METHODS)[number] | 'K';
export const ROTATION_OFFSET = 1;
export const LOADS_PER_CELL = 30;
export const TOTAL_BUDGET_MS = 17 * 60 * 1000;
export const ARMS = ['gate', 'gapped', 'control'] as const;
export type Arm = (typeof ARMS)[number];
export const SCREENS = ['telemetry-overview--shadcn--desktop', 'telemetry-overview--shadcn--mobile'] as const;
export const CONTROL_PIXEL_HASHES = {
  first: '954892a7b87a60c08ce3698110d4d82b37e2baadaca41afd624389f5660216b7',
  second: '7ac734e2e0e46170fc115b23fa977dd2f74ab09af18327ad3bc30972c8309bca',
} as const;
export interface PlannedLoad { screen: string; arm: Arm; load: number; method: Method }
export interface ClipResult {
  index: number; y: number; width: number; height: number; sha256: string; pixelSha256: string;
  uniformBackground: boolean; contentExpected: boolean; path: string; milliseconds: number;
}
export interface LoadResult extends PlannedLoad {
  sha256: string | null; pixelSha256: string | null; path: string | null; failure: string | null;
  byteIdenticalToGolden: boolean; countedPixelsVsGolden: number | null; comparisonReason: string | null; comparisonReused: boolean;
  clips: ClipResult[]; milliseconds: number; preparationMilliseconds: number; captureMilliseconds: number; gapMilliseconds: number;
  geometry: PageGeometry | null; repeatedElements: number[];
}
interface Box { index: number; x: number; y: number; width: number; height: number }
interface PageGeometry {
  width: number; height: number; content: Box; boxes: Box[]; background: number[];
  positioned: (Box & { position: string; tag: string })[];
}
interface CapturedBand { png: Buffer; y: number; milliseconds: number }

export const planLoads = (offset = ROTATION_OFFSET, count = LOADS_PER_CELL): PlannedLoad[] => Array.from({ length: count }, (_, index) => SCREENS.flatMap((screen) => {
  const arms = ARMS.filter((arm) => arm !== 'control' || screen.endsWith('--desktop'));
  const rotation = index % arms.length;
  return [...arms.slice(rotation), ...arms.slice(0, rotation)].map((arm) => ({ screen, arm, load: index + 1, method: arm === 'control' ? 'K' as const : METHODS[(index + offset) % METHODS.length] ?? 'S' }));
})).flat();

export const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export const withinDeadline = async <T>(deadline: number, run: () => Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([Promise.resolve().then(run), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Load wall-clock deadline exceeded')), Math.max(0, deadline - performance.now()));
    })]);
  } finally { clearTimeout(timer); }
};

export const CLUSTERS = [
  [219, 761, 20, 8], [204, 801, 2, 2], [204, 1523, 33, 29], [219, 2027, 20, 8],
  [204, 2075, 2, 2], [204, 2794, 25, 32], [177, 5464, 4, 3], [1259, 5466, 3, 1],
  [178, 7367, 3, 1], [1259, 7367, 3, 1], [204, 9419, 2, 2],
] as const;

export const readPageSignals = (page: Page) => page.evaluate((clusters) => {
  const shapes = [...document.querySelectorAll('*')].flatMap((element, index) => {
    const style = getComputedStyle(element);
    const radii = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius];
    if (element.tagName.toLowerCase() !== 'svg' && radii.every((radius) => Number.parseFloat(radius) === 0)) return [];
    const rect = element.getBoundingClientRect();
    return {
      index, tag: element.tagName, class: element.getAttribute('class'), testId: element.getAttribute('data-testid'),
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left },
      style: { radii, transform: style.transform, zoom: style.zoom, opacity: style.opacity, filter: style.filter, fill: style.fill, color: style.color, boxShadow: style.boxShadow, background: style.background, border: style.border },
    };
  });
  return {
    shapes,
    clusterElements: clusters.map(([x, y, width, height]) => ({
      cluster: [x, y, width, height],
      elements: shapes.filter(({ rect }) => rect.left <= x + width && rect.right >= x && rect.top <= y + height && rect.bottom >= y),
    })),
    fontsStatus: document.fonts.status,
    fontFaces: [...document.fonts].map((face) => ({ family: face.family, status: face.status, weight: face.weight, style: face.style, stretch: face.stretch })),
    incompleteImages: [...document.images].filter((image) => !image.complete).length,
    animations: document.getAnimations().length,
    root: { scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight, clientWidth: document.documentElement.clientWidth, clientHeight: document.documentElement.clientHeight },
    devicePixelRatio: window.devicePixelRatio, scrollX: window.scrollX, scrollY: window.scrollY,
    visualViewport: window.visualViewport ? { width: window.visualViewport.width, height: window.visualViewport.height, scale: window.visualViewport.scale, offsetLeft: window.visualViewport.offsetLeft, offsetTop: window.visualViewport.offsetTop } : null,
    readyState: document.readyState, hidden: document.hidden,
    navigation: window.performance.getEntriesByType('navigation').map((entry) => ({ startTime: entry.startTime, duration: entry.duration })),
    resources: performance.getEntriesByType('resource').map((entry) => ({ name: new URL(entry.name).pathname, startTime: entry.startTime, duration: entry.duration })),
    browserTime: performance.now(),
  };
}, CLUSTERS);

interface CachedComparison { countedPixels: number | null; reason: string | null }
export const compareCapturedPng = (cache: Map<string, CachedComparison>, key: string, options: Parameters<typeof comparePng>[0], compare = comparePng) => {
  const cached = cache.get(key);
  if (cached) return { ...cached, reused: true };
  let countedPixels: number | null = null;
  const failure = compare({ ...options, onCompared: (pixels) => { countedPixels = pixels; } });
  const measured = { countedPixels, reason: failure?.reason ?? null };
  cache.set(key, measured);
  return { ...measured, reused: false };
};

const amplifyGap = async (page: Page, output: string) => {
  const { shapes, ...signals } = await readPageSignals(page);
  const layout = shapes.map(({ index, tag, class: className, testId, rect }) => ({ index, tag, class: className, testId, rect }));
  const layoutSha256 = hash(JSON.stringify(layout));
  const styleSha256 = hash(JSON.stringify(shapes));
  const layoutFile = join(output, `layout--${layoutSha256}.json`);
  if (!existsSync(layoutFile)) writeFileSync(layoutFile, JSON.stringify(shapes));
  return { layoutSha256, styleSha256, dimensions: { width: signals.root.scrollWidth, height: signals.root.scrollHeight } };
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

const measureSize = (page: Page) => page.evaluate(() => ({
  width: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth, document.body.offsetWidth,
    document.documentElement.offsetWidth, document.body.clientWidth, document.documentElement.clientWidth),
  height: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, document.body.offsetHeight,
    document.documentElement.offsetHeight, document.body.clientHeight, document.documentElement.clientHeight),
}));

const captureCandidate = async (page: Page, method: Method, path: string, bands: CapturedBand[], repeated: number[]) => {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('Missing viewport');
  const options = { path, fullPage: true, mask: [] };
  if (method === 'S') {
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
  const size = await measureSize(page);
  const decoded = [];
  const seen = new Map<number, number>();
  for (const clip of clipBounds(size.width, size.height, viewport.height)) {
    const startedAt = performance.now();
    let png: Buffer;
    if (method === 'A') {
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

const recordBands = async (bands: CapturedBand[], result: LoadResult, geometry: PageGeometry, output: string) => {
  for (const [index, band] of bands.entries()) {
    const decoded = await sharp(band.png, { ignoreIcc: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const sha256 = hash(band.png);
    const pixelSha256 = hash(decoded.data);
    const flags = uniformContentBackground(decoded.data, decoded.info.width, decoded.info.height, band.y, geometry);
    const path = `clip--${result.method}--${result.arm}--${result.screen}--${sha256}.png`;
    if (!existsSync(join(output, path))) writeFileSync(join(output, path), band.png);
    if (flags.uniformBackground) writeFileSync(join(output, `blank--${result.method}--${result.arm}--${result.screen}--${result.load}--${index}.png`), band.png);
    result.clips.push({ index, y: band.y, width: decoded.info.width, height: decoded.info.height, sha256, pixelSha256, ...flags, path, milliseconds: band.milliseconds });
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
  const comparisons = new Map<string, CachedComparison>();
  const captures = new Map<string, Awaited<ReturnType<typeof createStorybookCapture>>>();
  const plan = planLoads();
  const spec = componentScreens.find((entry) => entry.name === 'telemetry-overview');
  if (!spec || spec.fullPage !== true || spec.mask !== undefined) throw new Error('Unexpected telemetry capture inventory');
  let server: Awaited<ReturnType<typeof startStorybookServer>> | undefined;
  let browser: Browser | undefined;
  let rasterizationFacts: Awaited<ReturnType<typeof readRasterizationFacts>> | undefined;
  const summary = () => ({ measurement: 'five-cell-rotating-capture', rotationOffset: ROTATION_OFFSET, loadsPerCell: LOADS_PER_CELL,
    plannedLoads: plan.length, completedLoads: results.length, milliseconds: performance.now() - startedAt,
    browserVersion: browser?.version(), rasterizationFacts, comparison: { threshold: 0, includeAA: false, limit: 10, memoizedBy: 'screen/current-sha256/golden-sha256', measuredPairs: comparisons.size },
    controlPixelHashes: CONTROL_PIXEL_HASHES, crashes, results });
  const save = () => writeFileSync(join(output, 'summary.json'), JSON.stringify(summary(), null, 2));
  const watchdog = setTimeout(() => { crashes.push('Probe exceeded total wall-clock budget'); save(); process.exit(1); }, TOTAL_BUDGET_MS);
  watchdog.unref();
  try {
    const index = z.object({ entries: z.record(z.object({ type: z.string() })) }).parse(JSON.parse(readFileSync(resolve('storybook-static/index.json'), 'utf8')));
    const id = componentStoryId(spec.name);
    if (!id || index.entries[id]?.type !== 'story') throw new Error('Missing built telemetry story');
    server = await startStorybookServer();
    browser = await launchStorybookBrowser();
    rasterizationFacts = await readRasterizationFacts(browser);
    assertRasterPinActive(rasterizationFacts);
    for (const planned of plan) {
      const viewport = VIEWPORTS.find((entry) => planned.screen.endsWith(`--${entry.name}`));
      if (!viewport) throw new Error(`Unknown viewport: ${planned.screen}`);
      const key = `${planned.arm}/${planned.screen}`;
      let capture = captures.get(key);
      const currentPath = join(output, 'load.png');
      const diffPath = join(output, 'diff.png');
      const baselinePath = resolve('tasks/visual-goldens', `${planned.screen}.png`);
      const result: LoadResult = { ...planned, sha256: null, pixelSha256: null, path: null, failure: null, byteIdenticalToGolden: false,
        countedPixelsVsGolden: null, comparisonReason: null, comparisonReused: false, clips: [], milliseconds: 0,
        preparationMilliseconds: 0, captureMilliseconds: 0, gapMilliseconds: 0, geometry: null, repeatedElements: [] };
      const loadStartedAt = performance.now();
      const bands: CapturedBand[] = [];
      let gap: Awaited<ReturnType<typeof amplifyGap>> | undefined;
      try {
        if (!capture) {
          capture = await createStorybookCapture(browser, viewport);
          captures.set(key, capture);
        }
        const { page, errors } = capture;
        errors.length = 0;
        const port = server.port;
        await withinDeadline(loadStartedAt + 60_000, async () => {
          try { await prepareStorybookCapture(page, spec, viewport.name, port, false); }
          catch (error) { result.failure = String(error); }
          result.preparationMilliseconds = performance.now() - loadStartedAt;
          const preparedAt = performance.now();
          if (planned.arm !== 'gate') gap = await amplifyGap(page, output);
          result.gapMilliseconds = performance.now() - preparedAt;
          const options = { path: currentPath, fullPage: true, mask: spec.mask?.(page) ?? [] };
          const captureStartedAt = performance.now();
          if (planned.arm === 'control') {
            await page.screenshot({ ...options, animations: 'disabled', caret: 'hide', scale: 'css' });
          } else {
            await captureCandidate(page, planned.method, currentPath, bands, result.repeatedElements);
          }
          result.captureMilliseconds = performance.now() - captureStartedAt;
          const png = readFileSync(currentPath);
          result.sha256 = hash(png);
          const golden = readFileSync(baselinePath);
          result.byteIdenticalToGolden = png.equals(golden);
          result.pixelSha256 = hash(await sharp(png).ensureAlpha().raw().toBuffer());
          result.path = `stitched--${planned.method}--${planned.arm}--${planned.screen}--${result.sha256}.png`;
          const savedPath = join(output, result.path);
          if (existsSync(savedPath) && !png.equals(readFileSync(savedPath))) throw new Error('Different PNG bytes share a hash');
          const comparisonKey = `${planned.screen}/${result.sha256}/${hash(golden)}`;
          const comparison = compareCapturedPng(comparisons, comparisonKey, { file: planned.screen, baselinePath, currentPath, diffPath, missingBaselineReason: 'Missing golden' });
          result.countedPixelsVsGolden = comparison.countedPixels;
          result.comparisonReason = comparison.reason;
          result.comparisonReused = comparison.reused;
          if (!existsSync(savedPath)) writeFileSync(savedPath, png);
          const diagnostics = await page.evaluate(() => ({ fixtureErrors: document.documentElement.dataset['fixtureErrors'], text: document.body.innerText.slice(0, 2000) }));
          const fields = captureDiagnosticFields({ ...diagnostics, pageErrors: errors });
          if (fields.failsGate) throw new Error(`Capture diagnostics: ${fields.logSuffix}`);
          if (png.length <= (spec.minBytes ?? 10 * 1024)) throw new Error(`Screenshot is only ${String(png.length)} bytes`);
        });
      } catch (error) {
        result.failure = [result.failure, String(error)].filter(Boolean).join('; ');
      } finally {
        if (capture && planned.arm !== 'control') {
          const observedPage = capture.page;
          try {
            result.geometry = await withinDeadline(performance.now() + 2000, () => measureGeometry(observedPage));
            await recordBands(bands, result, result.geometry, output);
            if (result.clips.some((clip) => clip.uniformBackground) && result.path) writeFileSync(join(output, `blank-stitched--${planned.method}--${planned.arm}--${planned.screen}--${planned.load}.png`), readFileSync(join(output, result.path)));
          } catch (error) { result.failure = [result.failure, `Band observation: ${String(error)}`].filter(Boolean).join('; '); }
        }
        if (result.failure && capture) {
          const failedCapture = capture;
          await withinDeadline(performance.now() + 2000, () => failedCapture.context.close()).catch(() => undefined);
          captures.delete(key);
        }
        rmSync(currentPath, { force: true });
        rmSync(diffPath, { force: true });
        result.milliseconds = performance.now() - loadStartedAt;
        results.push(result);
        appendFileSync(join(output, 'loads.jsonl'), `${JSON.stringify({ ...result, gap })}\n`);
        save();
        console.log(`${result.method}/${result.screen}/${result.arm}/${result.load}: ${result.sha256 ?? 'no file'}; clips=${result.clips.length}; blank=${result.clips.filter((clip) => clip.uniformBackground).length}; ms=${Math.round(result.milliseconds)}; failure=${result.failure ?? 'none'}`);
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
