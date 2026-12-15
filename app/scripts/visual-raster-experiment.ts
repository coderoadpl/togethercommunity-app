import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright-core';
import sharp from 'sharp';
import { z } from 'zod';
import { createStorybookCapture, launchStorybookBrowser, prepareStorybookCapture, readRasterizationFacts, screenshotStorybookCapture, startStorybookServer } from './storybook-capture-runtime.js';
import { captureDiagnosticFields } from './storybook-capture-diagnostics.js';
import { componentScreens, componentStoryId } from './storybook-component-screens.js';
import { pageScreens, pageStoryId, serverHtmlScreenNames } from './storybook-page-screens.js';
import { assertRasterPinActive } from './storybook-raster-pin.js';
import { includesViewport, SCREENS, VIEWPORTS, type ScreenSpec } from './visual-screen-inventory.js';
import { comparePng } from './visual-png-compare.js';

export const TOTAL_BUDGET_MS = 17 * 60 * 1000;
const ENTRY_BUDGET_MS = 60 * 1000;
export const LAUNCHES = 3;
export const LOADS_PER_LAUNCH = 30;
const CLEANUP_BUDGET_MS = 30_000;
export const ACTIVE_ARMS = ['amp-control', 'amp-clips', 'wait-control'] as const;
export const ARMS = ACTIVE_ARMS;
export type Arm = (typeof ARMS)[number];
export const STORY_SELECTION = [{ screen: 'telemetry-overview', viewport: 'mobile' }, { screen: 'telemetry-overview', viewport: 'desktop' }] as const;
export const CLIP_HEIGHT = 900;

export interface PlannedEntry {
  story: string;
  arm: Arm;
  launch: number;
  load: number;
  shots: number;
}
export interface Sample extends Omit<PlannedEntry, 'shots'> {
  shot: number;
  sha256: string;
  bytes: number;
  milliseconds: number;
}
interface EntryResult extends PlannedEntry {
  prepared: boolean;
  prepareMilliseconds: number;
  milliseconds: number;
  cutOff: boolean;
  error: string | null;
}
type Facts = Awaited<ReturnType<typeof readRasterizationFacts>>;
interface Launch {
  launch: number;
  browserVersion: string | null;
  featureStatus: Facts['featureStatus'];
  driverBugWorkarounds: Facts['driverBugWorkarounds'];
  valid: boolean | null;
  error: string | null;
}

export const planEntries = (stories: readonly string[], launches: number, loads: number, shots: number): PlannedEntry[] =>
  Array.from({ length: launches }, (_, launch) =>
    Array.from({ length: loads }, (_, load) => stories.flatMap((story) => {
      const rotation = (load + launch) % ACTIVE_ARMS.length;
      const arms = [...ACTIVE_ARMS.slice(rotation), ...ACTIVE_ARMS.slice(0, rotation)];
      return arms.filter((arm) => arm !== 'wait-control' || load % 3 !== 2)
        .map((arm) => ({ story, arm, launch: launch + 1, load: load + 1, shots }));
    })).flat()).flat();

export const summarizeStory = (story: string, arm: Arm, samples: readonly Sample[]) => {
  const shots = samples.filter((sample) => sample.story === story && sample.arm === arm && sample.shot === 1);
  const counts = new Map<string, number>();
  for (const sample of shots) counts.set(sample.sha256, (counts.get(sample.sha256) ?? 0) + 1);
  return {
    story, arm,
    launches: new Set(shots.map((sample) => sample.launch)).size,
    loads: shots.length,
    firstShotHashes: [...counts].map(([sha256, count]) => ({ sha256, count }))
      .sort((left, right) => right.count - left.count || left.sha256.localeCompare(right.sha256)),
    laterShots: samples.filter((sample) => sample.story === story && sample.arm === arm && sample.shot > 1),
  };
};

export const notRunEntries = (plan: readonly PlannedEntry[], samples: readonly Sample[]) => plan.flatMap((entry) => {
  const captured = new Set(samples.filter((sample) => sample.story === entry.story && sample.arm === entry.arm && sample.launch === entry.launch && sample.load === entry.load)
    .map((sample) => sample.shot));
  const shots = Array.from({ length: entry.shots }, (_, shot) => shot + 1).filter((shot) => !captured.has(shot));
  return shots.length === 0 ? [] : [{ ...entry, shots }];
});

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
    return [{
      index, tag: element.tagName, class: element.getAttribute('class'), testId: element.getAttribute('data-testid'),
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left },
      style: { radii, transform: style.transform, zoom: style.zoom, opacity: style.opacity, filter: style.filter, fill: style.fill, color: style.color, boxShadow: style.boxShadow, background: style.background, border: style.border },
    }];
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

export const clipBounds = (width: number, height: number) => Array.from({ length: Math.ceil(height / CLIP_HEIGHT) }, (_, index) => ({ x: 0, y: index * CLIP_HEIGHT, width, height: Math.min(CLIP_HEIGHT, height - index * CLIP_HEIGHT) }));
const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export const captureClips = async (page: Page, spec: ScreenSpec, width: number, height: number) => {
  const pixels = Buffer.alloc(width * height * 4);
  const clips = [];
  let firstClip: Buffer | undefined;
  for (const clip of clipBounds(width, height)) {
    const start = performance.now();
    const png = await page.screenshot({ fullPage: spec.fullPage ?? false, clip, animations: 'disabled', caret: 'hide', scale: 'css', mask: spec.mask?.(page) ?? [] });
    firstClip ??= png;
    const milliseconds = performance.now() - start;
    const decoded = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    if (decoded.info.width !== width || decoded.info.height !== clip.height || decoded.info.channels !== 4) throw new Error('Invalid clip dimensions');
    decoded.data.copy(pixels, clip.y * width * 4);
    clips.push({ ...clip, sha256: hash(png), pixelSha256: hash(decoded.data), milliseconds });
  }
  const png = clips.length === 1 && firstClip !== undefined ? firstClip : await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer();
  return { png, clips, pixelSha256: hash(pixels), width, height };
};

class DeadlineError extends Error {}
export const withinDeadline = async <T>(deadline: number, run: () => Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(run),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DeadlineError('Entry or launch wall-clock deadline exceeded')), Math.max(0, deadline - performance.now()));
      }),
    ]);
  } finally { clearTimeout(timer); }
};
const appendFlushed = (path: string, value: unknown): void => {
  const descriptor = openSync(path, 'a');
  try { writeSync(descriptor, `${JSON.stringify(value)}\n`); fsyncSync(descriptor); }
  finally { closeSync(descriptor); }
};
const closeBrowser = async (browser: Browser): Promise<void> => {
  await withinDeadline(performance.now() + 2000, () => browser.close()).catch((error: unknown) => console.error(`Browser cleanup: ${String(error)}`));
};

export const catalogScreens = (): readonly ScreenSpec[] => [...pageScreens, ...componentScreens, ...[...serverHtmlScreenNames].map((name) => {
  const screen = SCREENS.find((entry) => entry.name === name);
  if (!screen) throw new Error(`Missing server HTML screen ${name}`);
  return {
    ...screen,
    ready: async (page) => { await page.frameLocator('iframe').getByTestId(name).waitFor({ timeout: 20000 }); },
    settled: async (page) => { await page.frameLocator('iframe').locator('body').evaluate(async () => { await document.fonts.ready; }); },
  } satisfies ScreenSpec;
})];

export const catalogOrder = (name: string): number => {
  const componentIndex = componentScreens.findIndex((entry) => entry.name === name);
  return componentIndex === -1 ? SCREENS.findIndex((entry) => entry.name === name) : SCREENS.length + componentIndex;
};

interface CatalogRecord {
  pass: string;
  story: string;
  width: number;
  height: number;
  pageHeight: number;
  countedPixels: number | null;
  withinLimit: boolean;
  pixelIdentical: boolean;
  byteIdentical: boolean;
  sha256: string;
  pixelSha256: string;
  milliseconds: number;
}

const runCatalog = async (browser: Browser, port: number, output: string, deadline: number, dryRun: boolean, records: CatalogRecord[]) => {
  const all = catalogScreens();
  const selected = dryRun ? all.filter((spec) => spec.name === 'telemetry-overview' || spec.name === 'panel-settings-security' || spec.name === [...serverHtmlScreenNames][0]) : all;
  const expected = selected.reduce((count, spec) => count + VIEWPORTS.filter((viewport) => includesViewport(spec, viewport)).length, 0);
  const index = z.object({ entries: z.record(z.object({ type: z.string() })) }).parse(JSON.parse(await readFile(resolve('storybook-static/index.json'), 'utf8')));
  for (const spec of selected) for (const viewport of VIEWPORTS.filter((viewport) => includesViewport(spec, viewport))) {
    const id = componentStoryId(spec.name) ?? pageStoryId(spec.name, viewport.name);
    if (index.entries[id]?.type !== 'story') throw new Error(`Missing catalog story: ${id}`);
    readFileSync(resolve('tasks/visual-goldens', `${spec.name}--shadcn--${viewport.name}.png`));
  }
  for (const pass of ['full', 'clips']) {
    const directory = join(output, `catalog-${pass}`);
    mkdirSync(directory, { recursive: true });
    for (const viewport of VIEWPORTS) for (const auth of ['public', 'member', 'member-free', 'creator'] as const) {
      const specs = selected.filter((entry) => entry.auth === auth && includesViewport(entry, viewport))
        .sort((left, right) => catalogOrder(left.name) - catalogOrder(right.name));
      if (specs.length === 0) continue;
      if (performance.now() >= deadline) return { expected, complete: false };
      const sharedCapture = await createStorybookCapture(browser, viewport);
      try {
        for (const spec of specs) {
          if (performance.now() >= deadline) return { expected, complete: false };
          const capture = spec.isolateCapture ? await createStorybookCapture(browser, viewport) : sharedCapture;
          try {
            await withinDeadline(Math.min(deadline, performance.now() + ENTRY_BUDGET_MS), async () => {
              const started = performance.now();
              const story = `${spec.name}--shadcn--${viewport.name}`;
              const currentPath = join(directory, `${story}.png`);
              capture.errors.length = 0;
              await prepareStorybookCapture(capture.page, spec, viewport.name, port, false);
              const dimensions = pass === 'clips' ? await capture.page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight })) : null;
              const tiled = dimensions ? await captureClips(capture.page, spec, spec.fullPage ? dimensions.width : viewport.width, spec.fullPage ? dimensions.height : viewport.height) : null;
              const png = tiled?.png ?? await screenshotStorybookCapture(capture.page, spec);
              if (png.length <= (spec.minBytes ?? 10 * 1024)) throw new Error(`Invalid catalog screenshot size: ${story}`);
              writeFileSync(currentPath, png);
              let countedPixels: number | null = null;
              const baselinePath = resolve('tasks/visual-goldens', `${story}.png`);
              const failure = dryRun ? null : comparePng({ file: story, baselinePath, currentPath, diffPath: join(directory, `diff--${story}.png`), missingBaselineReason: 'Missing golden', onCompared: (pixels) => { countedPixels = pixels; } });
              const decoded = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
              const baselinePixels = await sharp(baselinePath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
              const diagnostics = await capture.page.evaluate(() => ({ fixtureErrors: document.documentElement.dataset['fixtureErrors'], text: document.body.innerText.slice(0, 2000), pageHeight: document.documentElement.scrollHeight }));
              const fields = captureDiagnosticFields({ ...diagnostics, pageErrors: capture.errors });
              if (fields.failsGate) throw new Error(`Catalog diagnostics: ${story}: ${fields.logSuffix}`);
              const record = { pass, story, width: decoded.info.width, height: decoded.info.height, pageHeight: diagnostics.pageHeight, countedPixels, withinLimit: !dryRun && failure === null, byteIdentical: readFileSync(baselinePath).equals(png), pixelIdentical: decoded.info.width === baselinePixels.info.width && decoded.info.height === baselinePixels.info.height && decoded.data.equals(baselinePixels.data), sha256: hash(png), pixelSha256: hash(decoded.data), milliseconds: performance.now() - started };
              records.push(record);
              appendFlushed(join(output, 'catalog.jsonl'), { ...record, reason: failure?.reason ?? null, clips: tiled?.clips ?? [] });
              console.log(`catalog/${pass}/${story}: ${String(countedPixels)} px, identical=${String(record.pixelIdentical)}`);
            });
          } catch (error) {
            writeFileSync(join(output, 'catalog-error.json'), JSON.stringify({ pass, screen: spec.name, viewport: viewport.name, url: capture.page.url(), errors: capture.errors, error: String(error) }));
            throw new Error(`Catalog ${pass}/${spec.name}/${viewport.name}: ${String(error)}`);
          } finally { if (spec.isolateCapture) await capture.context.close(); }
        }
      } finally { await sharedCapture.context.close(); }
    }
  }
  return { expected, complete: records.length === expected * 2 };
};

export const runExperiment = async (dryRun: boolean): Promise<void> => {
  const startedAt = performance.now();
  const totalBudgetMs = dryRun ? 120_000 : TOTAL_BUDGET_MS;
  const deadline = startedAt + totalBudgetMs - CLEANUP_BUDGET_MS;
  const output = resolve('out/visual');
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  for (const file of ['samples.jsonl', 'launches.jsonl']) writeFileSync(join(output, file), '');
  const stories = STORY_SELECTION.map((selected) => {
    const spec = [...pageScreens, ...componentScreens].find((entry) => entry.name === selected.screen);
    const viewport = VIEWPORTS.find((entry) => entry.name === selected.viewport);
    if (!spec || !viewport || !includesViewport(spec, viewport)) throw new Error(`Missing capture inventory: ${selected.screen}/${selected.viewport}`);
    return { story: `${spec.name}--shadcn--${viewport.name}`, spec, viewport, id: componentStoryId(spec.name) ?? pageStoryId(spec.name, viewport.name) };
  });
  const plan = stories.flatMap(({ story }, storyIndex) => planEntries([story], 1, dryRun ? 1 : 200, 1)
    .filter((entry) => entry.arm !== 'wait-control').map((entry) => ({ ...entry, launch: storyIndex + 1 })));
  const catalog: CatalogRecord[] = [];
  let catalogStatus = { expected: 0, complete: false };
  let mobileDeadline = deadline;
  const samples: Sample[] = [];
  const launches: Launch[] = [];
  const entries: EntryResult[] = [];
  const errors: string[] = [];
  const pngs = new Set<string>();
  const comparisons = new Map<string, { variants: { sha256: string; countedPixelsAgainstGolden: number | null; reason: string | null }[] }>();
  let cutOff = false;
  let comparisonsComplete = false;
  const pngPath = (story: string, sha256: string) => join(output, `${story}--${sha256}.png`);
  const summary = () => ({
    dryRun, totalBudgetMs, entryBudgetMs: ENTRY_BUDGET_MS, measurement: 'whole-catalog-clips', finalRepaint: false, catalogStatus, catalog,
    milliseconds: performance.now() - startedAt, rasterMode: 'gate-default',
    comparison: { threshold: 0, includeAA: false, limit: 10, goldenPlatform: 'darwin', currentPlatform: process.platform, goldenEvidenceValid: process.platform === 'darwin' },
    stories: stories.flatMap(({ story, spec, viewport, id }) => ARMS.map((arm) => ({
      ...summarizeStory(story, arm, samples), screen: spec.name, viewport, storyId: id,
      ...comparisons.get(`${arm}/${story}`), entries: entries.filter((entry) => entry.story === story && entry.arm === arm),
    }))),
    totals: { plannedLaunches: stories.length + 1, launches: launches.length, plannedLoads: plan.length, loads: samples.length },
    notRun: notRunEntries(plan, samples), launches, cutOff, comparisonsComplete,
    valid: errors.length === 0 && comparisonsComplete && catalogStatus.complete && launches.length > 0 && launches.every((launch) => launch.valid === true),
    error: errors.length === 0 ? null : errors.join('; '),
  });
  const writeSummary = () => writeFileSync(join(output, 'summary.json'), JSON.stringify(summary(), null, 2));
  const wallClockStop = setTimeout(() => { cutOff = true; writeSummary(); process.exit(1); }, totalBudgetMs);
  wallClockStop.unref();
  let server: Awaited<ReturnType<typeof startStorybookServer>> | undefined;
  let browser: Browser | undefined;
  let activeLaunch = 0;
  const captures = new Map<string, Awaited<ReturnType<typeof createStorybookCapture>>>();
  try {
    const index = z.object({ entries: z.record(z.object({ type: z.string() })) }).parse(JSON.parse(await readFile(resolve('storybook-static/index.json'), 'utf8')));
    for (const story of stories) if (index.entries[story.id]?.type !== 'story') throw new Error(`Missing built story: ${story.id}`);
    server = await startStorybookServer();
    if (process.platform === 'linux') {
      const available = Number(/MemAvailable:\s+(\d+)/u.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1]) / 1024;
      if (available < 2500) throw new Error(`Insufficient browser headroom: ${String(Math.round(available))} MB`);
    }
    browser = await launchStorybookBrowser();
    const catalogFacts = await readRasterizationFacts(browser);
    if (process.platform === 'darwin') assertRasterPinActive(catalogFacts);
    const catalogLaunch: Launch = { launch: 0, browserVersion: browser.version(), featureStatus: catalogFacts.featureStatus, driverBugWorkarounds: catalogFacts.driverBugWorkarounds, valid: true, error: null };
    launches.push(catalogLaunch);
    appendFlushed(join(output, 'launches.jsonl'), catalogLaunch);
    catalogStatus = await runCatalog(browser, server.port, output, deadline, dryRun, catalog);
    writeSummary();
    await closeBrowser(browser);
    browser = undefined;
    mobileDeadline = performance.now() + (deadline - performance.now()) / 2;
    for (const planned of plan) {
      if (!catalogStatus.complete || performance.now() >= deadline) { cutOff = true; break; }
      if (planned.story.endsWith('--mobile') && performance.now() >= mobileDeadline) continue;
      if (activeLaunch !== planned.launch) {
        if (browser) await closeBrowser(browser);
        browser = undefined;
        captures.clear();
        activeLaunch = planned.launch;
        const launch: Launch = { launch: activeLaunch, browserVersion: null, featureStatus: null, driverBugWorkarounds: [], valid: null, error: null };
        launches.push(launch);
        try {
          if (process.platform === 'linux') {
            const available = Number(/MemAvailable:\s+(\d+)/u.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1]) / 1024;
            if (available < 2500) throw new Error(`Insufficient browser headroom: ${String(Math.round(available))} MB`);
          }
          browser = await withinDeadline(Math.min(deadline, performance.now() + ENTRY_BUDGET_MS), launchStorybookBrowser);
          const facts = await readRasterizationFacts(browser);
          launch.browserVersion = browser.version();
          launch.featureStatus = facts.featureStatus;
          launch.driverBugWorkarounds = facts.driverBugWorkarounds;
          if (process.platform === 'darwin') assertRasterPinActive(facts);
          launch.valid = true;
        } catch (error) { launch.valid = false; launch.error = String(error); errors.push(`Launch ${String(activeLaunch)}: ${String(error)}`); }
        finally { appendFlushed(join(output, 'launches.jsonl'), launch); writeSummary(); }
        if (!launch.valid || !browser) break;
      }
      const story = stories.find((entry) => entry.story === planned.story);
      if (!story || !browser) throw new Error(`Missing planned capture: ${planned.story}`);
      const entryBrowser = browser;
      const port = server.port;
      const entryStartedAt = performance.now();
      const entry: EntryResult = { ...planned, prepared: false, prepareMilliseconds: 0, milliseconds: 0, cutOff: false, error: null };
      entries.push(entry);
      const key = `${planned.arm}/${story.viewport.name}/${story.spec.auth}/${story.spec.isolateCapture ? story.story : 'shared'}`;
      let active = true;
      try {
        await withinDeadline(Math.min(deadline, entryStartedAt + ENTRY_BUDGET_MS), async () => {
          let capture = story.spec.isolateCapture ? undefined : captures.get(key);
          if (!capture) {
            capture = await createStorybookCapture(entryBrowser, story.viewport);
            if (!active) { await capture.context.close(); return; }
            captures.set(key, capture);
          }
          const { page, errors: pageErrors } = capture;
          pageErrors.length = 0;
          await prepareStorybookCapture(page, story.spec, story.viewport.name, port, false);
          if (!active) return;
          const preparedAt = performance.now();
          entry.prepared = true;
          entry.prepareMilliseconds = preparedAt - entryStartedAt;
          let dimensions: { width: number; height: number } = { width: story.viewport.width, height: story.viewport.height };
          let layoutSha256: string | null = null;
          let styleSha256: string | null = null;
          if (planned.arm !== 'wait-control') {
            const { shapes, ...signals } = await readPageSignals(page);
            const layout = shapes.map(({ index, tag, class: className, testId, rect }) => ({ index, tag, class: className, testId, rect }));
            layoutSha256 = hash(JSON.stringify(layout));
            styleSha256 = hash(JSON.stringify(shapes));
            const layoutFile = join(output, `layout--${layoutSha256}.json`);
            if (!pngs.has(layoutFile)) { writeFileSync(layoutFile, JSON.stringify(shapes)); pngs.add(layoutFile); }
            dimensions = { width: signals.root.scrollWidth, height: signals.root.scrollHeight };
          } else await new Promise<void>((resolve) => setTimeout(resolve, 70));
          const shotStartedAt = performance.now();
          const tiled = planned.arm === 'amp-clips' ? await captureClips(page, story.spec, dimensions.width, dimensions.height) : null;
          const png = tiled?.png ?? await screenshotStorybookCapture(page, story.spec);
          const captureFinishedAt = performance.now();
          if (!active) return;
          if (pageErrors.length > 0) throw new Error(pageErrors.join('; '));
          if (png.length <= (story.spec.minBytes ?? 10 * 1024)) throw new Error(`Screenshot is only ${String(png.length)} bytes`);
          const sha256 = hash(png);
          const pixelSha256 = tiled?.pixelSha256 ?? hash(await sharp(png).ensureAlpha().raw().toBuffer());
          const sample: Sample = { story: story.story, arm: planned.arm, launch: planned.launch, load: planned.load, shot: 1, sha256, bytes: png.length, milliseconds: captureFinishedAt - shotStartedAt };
          appendFlushed(join(output, 'samples.jsonl'), { ...sample, pixelSha256, width: dimensions.width, height: dimensions.height, clips: tiled?.clips ?? [], gapMilliseconds: shotStartedAt - preparedAt, layoutSha256, styleSha256, prepareMilliseconds: entry.prepareMilliseconds, screenshotStartedMilliseconds: shotStartedAt - entryStartedAt, screenshotFinishedMilliseconds: captureFinishedAt - entryStartedAt });
          samples.push(sample);
          const file = pngPath(story.story, sha256);
          if (!pngs.has(file)) { writeFileSync(file, png); pngs.add(file); }
          const diagnostics = await page.evaluate(() => ({ fixtureErrors: document.documentElement.dataset['fixtureErrors'], text: document.body.innerText.slice(0, 2000) }));
          const diagnosticFields = captureDiagnosticFields({ ...diagnostics, pageErrors });
          if (diagnosticFields.failsGate) throw new Error(`Capture diagnostics failed: ${diagnosticFields.logSuffix}`);
          if (story.spec.isolateCapture) { await capture.context.close(); captures.delete(key); }
        });
      } catch (error) {
        active = false;
        if (error instanceof DeadlineError && performance.now() >= deadline) { entry.cutOff = true; cutOff = true; }
        else { entry.error = String(error); errors.push(`${story.story}/${planned.arm}: ${String(error)}`); }
        const capture = captures.get(key);
        if (capture) await withinDeadline(performance.now() + 1000, () => capture.context.close()).catch(() => undefined);
        captures.delete(key);
      }
      entry.milliseconds = performance.now() - entryStartedAt;
      writeSummary();
      if (cutOff) break;
    }
  } catch (error) { errors.push(String(error)); }
  finally {
    if (browser) await closeBrowser(browser);
    const runningServer = server;
    if (runningServer) await withinDeadline(performance.now() + 1000, () => runningServer.close()).catch((error: unknown) => errors.push(`Server cleanup: ${String(error)}`));
    try {
      const cache = new Map<string, { pixels: number | null; reason: string | null }>();
      for (const { story } of stories) for (const arm of ARMS) {
        const variants = summarizeStory(story, arm, samples).firstShotHashes.map(({ sha256 }) => {
          let result = cache.get(`${story}/${sha256}`);
          if (!result) {
            let pixels: number | null = null;
            const failure = dryRun ? { file: story, reason: 'Comparison skipped in dry-run' } : comparePng({ file: story, baselinePath: resolve('tasks/visual-goldens', `${story}.png`), currentPath: pngPath(story, sha256), diffPath: join(output, `diff--${story}--${sha256}.png`), missingBaselineReason: 'Missing golden', onCompared: (count) => { pixels = count; } });
            result = { pixels, reason: failure?.reason ?? null };
            cache.set(`${story}/${sha256}`, result);
          }
          return { sha256, countedPixelsAgainstGolden: result.pixels, reason: result.reason };
        });
        comparisons.set(`${arm}/${story}`, { variants });
      }
      comparisonsComplete = true;
    } catch (error) { errors.push(`Comparison: ${String(error)}`); }
    clearTimeout(wallClockStop);
    writeSummary();
    for (const story of summary().stories) console.log(`${story.story}/${story.arm}: ${String(story.loads)} loads, ${String(story.firstShotHashes.length)} hashes`);
    console.log(`visual-raster-experiment: valid=${String(summary().valid)}, notRun=${String(summary().notRun.length)}; ${((performance.now() - startedAt) / 1000).toFixed(2)}s; ${output}`);
  }
  if (!summary().valid) process.exitCode = 1;
};

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--dry-run')) throw new Error('Usage: visual-raster-experiment.ts [--dry-run]');
  await runExperiment(args.includes('--dry-run'));
}
