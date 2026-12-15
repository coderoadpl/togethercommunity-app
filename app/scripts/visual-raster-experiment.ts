import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright-core';
import sharp from 'sharp';
import { z } from 'zod';
import { createStorybookCapture, launchStorybookBrowser, prepareStorybookCapture, readRasterizationFacts, startStorybookServer } from './storybook-capture-runtime.js';
import { captureDiagnosticFields } from './storybook-capture-diagnostics.js';
import { captureScreenshot } from './storybook-clip-capture.js';
import { componentScreens, componentStoryId } from './storybook-component-screens.js';
import { assertRasterPinActive } from './storybook-raster-pin.js';
import { VIEWPORTS } from './visual-screen-inventory.js';
import { comparePng } from './visual-png-compare.js';

export const LOADS_PER_ARM = 30;
export const TOTAL_BUDGET_MS = 17 * 60 * 1000;
export const ARMS = ['gate', 'gapped', 'control'] as const;
export type Arm = (typeof ARMS)[number];
export const SCREENS = ['telemetry-overview--shadcn--desktop', 'telemetry-overview--shadcn--mobile'] as const;
export const CONTROL_PIXEL_HASHES = {
  first: '954892a7b87a60c08ce3698110d4d82b37e2baadaca41afd624389f5660216b7',
  second: '7ac734e2e0e46170fc115b23fa977dd2f74ab09af18327ad3bc30972c8309bca',
} as const;
export const GATE_SEQUENCE = [
  'createVisualCapture(browser, viewport); attach pageerror listener; clear errors before each load',
  'page.goto(story iframe URL, waitUntil: load)',
  'spec.ready(page)',
  'fixtureReady wait only for non-component, non-server-HTML stories (not telemetry)',
  'settlePage(page, spec.waitForNetworkIdle ?? true)',
  'spec.settled(page); waitForPaint(page) when settled is present',
  'rasterizeFullDocument(page) when fullPage is true',
  'captureScreenshot(page, { path, fullPage: true, mask: spec.mask?.(page) ?? [] })',
] as const;

export interface PlannedLoad { screen: string; arm: Arm; load: number }
export interface LoadResult extends PlannedLoad {
  sha256: string | null;
  pixelSha256: string | null;
  byteIdenticalToGolden: boolean;
  countedPixelsVsGolden: number | null;
  comparisonReason: string | null;
  comparisonReused: boolean;
  failure: string | null;
  gapMilliseconds: number;
  milliseconds: number;
}

export const planLoads = (): PlannedLoad[] => Array.from({ length: LOADS_PER_ARM }, (_, index) => SCREENS.flatMap((screen) => {
  const arms = ARMS.filter((arm) => arm !== 'control' || screen.endsWith('--desktop'));
  const rotation = index % arms.length;
  return [...arms.slice(rotation), ...arms.slice(0, rotation)].map((arm) => ({ screen, arm, load: index + 1 }));
})).flat();

export const summarizeArm = (screen: string, arm: Arm, results: readonly LoadResult[]) => {
  const loads = results.filter((result) => result.screen === screen && result.arm === arm);
  const hashes = new Map<string, number>();
  for (const result of loads) if (result.sha256 !== null) hashes.set(result.sha256, (hashes.get(result.sha256) ?? 0) + 1);
  const counted = loads.flatMap((result) => result.countedPixelsVsGolden === null ? [] : [result.countedPixelsVsGolden]);
  return {
    screen, arm, loads: loads.length,
    distinctHashes: [...hashes].map(([sha256, count]) => ({ sha256, count })),
    byteIdenticalToGolden: loads.filter((result) => result.byteIdenticalToGolden).length,
    maxCountedPixelsVsGolden: counted.length === 0 ? null : Math.max(...counted),
    failures: loads.filter((result) => result.failure !== null).length,
  };
};

export const controlShowedSecondRendering = (results: readonly LoadResult[]): boolean => results.some((result) =>
  result.arm === 'control' && result.failure === null && result.pixelSha256 === CONTROL_PIXEL_HASHES.second);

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

const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const amplifyGap = async (page: Page, output: string) => {
  const { shapes, ...signals } = await readPageSignals(page);
  const layout = shapes.map(({ index, tag, class: className, testId, rect }) => ({ index, tag, class: className, testId, rect }));
  const layoutSha256 = hash(JSON.stringify(layout));
  const styleSha256 = hash(JSON.stringify(shapes));
  const layoutFile = join(output, `layout--${layoutSha256}.json`);
  if (!existsSync(layoutFile)) writeFileSync(layoutFile, JSON.stringify(shapes));
  return { layoutSha256, styleSha256, dimensions: { width: signals.root.scrollWidth, height: signals.root.scrollHeight } };
};

export const withinDeadline = async <T>(deadline: number, run: () => Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(run),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Load wall-clock deadline exceeded')), Math.max(0, deadline - performance.now()));
      }),
    ]);
  } finally { clearTimeout(timer); }
};

export const runExperiment = async (): Promise<void> => {
  if (process.platform !== 'darwin') throw new Error('This measurement requires the macOS CI raster pin');
  const output = resolve('out/visual');
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  const startedAt = performance.now();
  const plan = planLoads();
  const results: LoadResult[] = [];
  const crashes: string[] = [];
  const comparisons = new Map<string, CachedComparison>();
  const captures = new Map<string, Awaited<ReturnType<typeof createStorybookCapture>>>();
  const spec = componentScreens.find((entry) => entry.name === 'telemetry-overview');
  if (!spec || spec.fullPage !== true || spec.mask !== undefined) throw new Error('Unexpected telemetry capture inventory');
  let browser: Browser | undefined;
  let server: Awaited<ReturnType<typeof startStorybookServer>> | undefined;
  let rasterizationFacts: Awaited<ReturnType<typeof readRasterizationFacts>> | undefined;
  const summary = () => {
    const arms = SCREENS.flatMap((screen) => ARMS.filter((arm) => arm !== 'control' || screen.endsWith('--desktop')).map((arm) => summarizeArm(screen, arm, results)));
    const control = controlShowedSecondRendering(results);
    return {
      measurement: 'shipped-clip-capture', platform: process.platform, browserVersion: browser?.version(), rasterizationFacts,
      gateSequence: GATE_SEQUENCE, gateSequenceDeviation: '', controlPixelHashes: CONTROL_PIXEL_HASHES,
      comparison: { threshold: 0, includeAA: false, limit: 10, memoizedBy: 'screen/current-sha256/golden-sha256', measuredPairs: comparisons.size },
      loadsPerArm: LOADS_PER_ARM, plannedLoads: plan.length, completedLoads: results.length,
      milliseconds: performance.now() - startedAt, arms, results, crashes,
      valid: crashes.length === 0 && results.length === plan.length,
      controlShowedSecondRendering: control,
      targetMet: crashes.length === 0 && results.length === plan.length && arms.filter((arm) => arm.arm !== 'control').every((arm) =>
        arm.loads === LOADS_PER_ARM && arm.distinctHashes.length === 1 && arm.byteIdenticalToGolden === LOADS_PER_ARM && arm.failures === 0) && control,
    };
  };
  const writeSummary = () => writeFileSync(join(output, 'summary.json'), JSON.stringify(summary(), null, 2));
  const wallClockStop = setTimeout(() => {
    crashes.push('Probe exceeded total wall-clock budget');
    writeSummary();
    process.exit(1);
  }, TOTAL_BUDGET_MS);
  wallClockStop.unref();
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
      const result: LoadResult = { ...planned, sha256: null, pixelSha256: null, byteIdenticalToGolden: false, countedPixelsVsGolden: null, comparisonReason: null, comparisonReused: false, failure: null, gapMilliseconds: 0, milliseconds: 0 };
      const loadStartedAt = performance.now();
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
          const preparedAt = performance.now();
          if (planned.arm !== 'gate') gap = await amplifyGap(page, output);
          result.gapMilliseconds = performance.now() - preparedAt;
          const options = { path: currentPath, fullPage: true, mask: spec.mask?.(page) ?? [] };
          if (planned.arm === 'control') {
            await page.screenshot({ ...options, animations: 'disabled', caret: 'hide', scale: 'css' });
          } else {
            await captureScreenshot(page, options);
          }
          const png = readFileSync(currentPath);
          result.sha256 = hash(png);
          const golden = readFileSync(baselinePath);
          result.byteIdenticalToGolden = png.equals(golden);
          result.pixelSha256 = hash(await sharp(png).ensureAlpha().raw().toBuffer());
          const savedPath = join(output, `${planned.screen}--${result.sha256}.png`);
          if (existsSync(savedPath) && !png.equals(readFileSync(savedPath))) throw new Error('Different PNG bytes share a hash');
          const comparisonKey = `${planned.screen}/${result.sha256}/${hash(golden)}`;
          const comparison = compareCapturedPng(comparisons, comparisonKey, { file: planned.screen, baselinePath, currentPath, diffPath, missingBaselineReason: 'Missing golden' });
          result.countedPixelsVsGolden = comparison.countedPixels;
          result.comparisonReason = comparison.reason;
          result.comparisonReused = comparison.reused;
          if (!existsSync(savedPath)) renameSync(currentPath, savedPath);
          const diagnostics = await page.evaluate(() => ({ fixtureErrors: document.documentElement.dataset['fixtureErrors'], text: document.body.innerText.slice(0, 2000) }));
          const fields = captureDiagnosticFields({ ...diagnostics, pageErrors: errors });
          if (fields.failsGate) throw new Error(`Capture diagnostics: ${fields.logSuffix}`);
          if (png.length <= (spec.minBytes ?? 10 * 1024)) throw new Error(`Screenshot is only ${String(png.length)} bytes`);
        });
      } catch (error) {
        result.failure = [result.failure, String(error)].filter(Boolean).join('; ');
        const failedCapture = capture;
        if (failedCapture) await withinDeadline(performance.now() + 2000, () => failedCapture.context.close()).catch(() => undefined);
        captures.delete(key);
      } finally {
        rmSync(currentPath, { force: true });
        rmSync(diffPath, { force: true });
        result.milliseconds = performance.now() - loadStartedAt;
        results.push(result);
        appendFileSync(join(output, 'loads.jsonl'), `${JSON.stringify({ ...result, gap })}\n`);
        writeSummary();
        console.log(`${result.screen}/${result.arm}/${String(result.load)}: ${result.sha256 ?? 'no file'}; identical=${String(result.byteIdenticalToGolden)}; pixels=${String(result.countedPixelsVsGolden)}; failure=${result.failure ?? 'none'}`);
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
    clearTimeout(wallClockStop);
    writeSummary();
    console.log(`visual-raster-experiment: valid=${String(summary().valid)}, targetMet=${String(summary().targetMet)}; ${String(results.length)}/${String(plan.length)} loads; ${output}`);
  }
  if (crashes.length > 0) process.exitCode = 1;
};

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv.length !== 2) throw new Error('Usage: visual-raster-experiment.ts');
  await runExperiment();
}
