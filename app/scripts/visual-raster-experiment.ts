import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright-core';
import { z } from 'zod';
import { createStorybookCapture, launchStorybookBrowser, prepareStorybookCapture, readRasterizationFacts, screenshotStorybookCapture, startStorybookServer } from './storybook-capture-runtime.js';
import { captureDiagnosticFields } from './storybook-capture-diagnostics.js';
import { componentScreens, componentStoryId } from './storybook-component-screens.js';
import { pageScreens, pageStoryId } from './storybook-page-screens.js';
import { assertRasterPinActive } from './storybook-raster-pin.js';
import { includesViewport, SCREENS, VIEWPORTS } from './visual-screen-inventory.js';

const require = createRequire(import.meta.url);
const readPng = z.function().args(z.instanceof(Buffer)).returns(z.object({ width: z.number(), height: z.number(), data: z.instanceof(Buffer) }))
  .parse(require(require.resolve('pngjs', { paths: [require.resolve('pixelmatch')] })).PNG.sync.read);
const countPixels = z.function().args(z.instanceof(Buffer), z.instanceof(Buffer), z.undefined(), z.number(), z.number(), z.object({ threshold: z.number(), includeAA: z.boolean() }))
  .returns(z.number()).parse(require('pixelmatch').default);

export const TOTAL_BUDGET_MS = 13 * 60 * 1000;
const ENTRY_BUDGET_MS = 60 * 1000;
const LAUNCHES = 2;
const LOADS_PER_LAUNCH = 8;
const SHOTS_PER_ENTRY = 1;
const CLEANUP_BUDGET_MS = 5000;
export const ARMS = ['control', 'treatment'] as const;
export type Arm = (typeof ARMS)[number];

export const STORY_SELECTION = [
  { screen: 'telemetry-overview', viewport: 'desktop' },
  { screen: 'course', viewport: 'desktop' },
  { screen: 'course-long-curriculum', viewport: 'mobile' },
  { screen: 'anon-course', viewport: 'desktop' },
  { screen: 'panel-course', viewport: 'desktop' },
  { screen: 'lesson-lightbox-light', viewport: 'mobile' },
  { screen: 'lesson-lightbox-dark', viewport: 'mobile' },
  { screen: 'sales-link-offer-light-mobile', viewport: 'mobile' },
  { screen: 'survey-editor-light-mobile', viewport: 'mobile' },
  { screen: 'panel-dashboard', viewport: 'desktop' },
  { screen: 'telemetry-overview', viewport: 'mobile' },
] as const;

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
    Array.from({ length: loads }, (_, load) =>
      stories.flatMap((story, index) => {
        const arms = (launch + load + index) % 2 === 0 ? ARMS : [...ARMS].reverse();
        return arms.map((arm) => ({ story, arm, launch: launch + 1, load: load + 1, shots }));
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
  } finally {
    clearTimeout(timer);
  }
};

const appendFlushed = (path: string, value: unknown): void => {
  const descriptor = openSync(path, 'a');
  try {
    writeSync(descriptor, `${JSON.stringify(value)}\n`);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
};

const closeBrowser = async (browser: Browser): Promise<void> => {
  await withinDeadline(performance.now() + 2000, () => browser.close()).catch((error: unknown) => console.error(`Browser cleanup: ${String(error)}`));
};

export const runExperiment = async (dryRun: boolean, stress = false): Promise<void> => {
  const startedAt = performance.now();
  const totalBudgetMs = dryRun ? 120_000 : TOTAL_BUDGET_MS * (stress ? 2 : 1);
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
  const captureOrder = (name: string) => {
    const index = componentScreens.findIndex((spec) => spec.name === name);
    return index === -1 ? SCREENS.findIndex((spec) => spec.name === name) : SCREENS.length + index;
  };
  const authOrder = ['public', 'member', 'member-free', 'creator'];
  stories.sort((a, b) => VIEWPORTS.indexOf(a.viewport) - VIEWPORTS.indexOf(b.viewport)
    || authOrder.indexOf(a.spec.auth) - authOrder.indexOf(b.spec.auth) || captureOrder(a.spec.name) - captureOrder(b.spec.name));
  const plan = planEntries(stories.map(({ story }) => story), dryRun ? 1 : LAUNCHES, dryRun ? 1 : LOADS_PER_LAUNCH * (stress ? 2 : 1), SHOTS_PER_ENTRY);
  const samples: Sample[] = [];
  const launches: Launch[] = [];
  const entries: EntryResult[] = [];
  const errors: string[] = [];
  const pngs = new Set<string>();
  const comparisons = new Map<string, { largestCountedPixels: number | null; variants: { sha256: string; countedPixelsAgainstGolden: number | null; reason: string | null }[] }>();
  let cutOff = false;
  let comparisonsComplete = false;
  const pngPath = (story: string, hash: string) => join(output, `${story}--${hash}.png`);
  const summary = () => ({
    dryRun, stress, totalBudgetMs, entryBudgetMs: ENTRY_BUDGET_MS,
    milliseconds: performance.now() - startedAt,
    rasterMode: 'gate-default',
    comparison: { threshold: 0, includeAA: false, limit: 10, goldenPlatform: 'darwin', currentPlatform: process.platform, goldenEvidenceValid: process.platform === 'darwin' },
    stories: stories.flatMap(({ story, spec, viewport, id }) => ARMS.map((arm) => ({
      ...summarizeStory(story, arm, samples), screen: spec.name, viewport, storyId: id,
      ...comparisons.get(`${arm}/${story}`),
      entries: entries.filter((entry) => entry.story === story && entry.arm === arm),
    }))),
    totals: { plannedLaunches: dryRun ? 1 : LAUNCHES, launches: launches.length, plannedLoads: plan.length, loads: samples.filter((sample) => sample.shot === 1).length, plannedShots: plan.reduce((sum, entry) => sum + entry.shots, 0), shots: samples.length },
    notRun: notRunEntries(plan, samples), launches, cutOff, comparisonsComplete,
    valid: errors.length === 0 && !cutOff && comparisonsComplete && launches.length === (dryRun ? 1 : LAUNCHES) && launches.every((launch) => launch.valid === true) && notRunEntries(plan, samples).length === 0,
    error: errors.length === 0 ? null : errors.join('; '),
  });
  const writeSummary = () => writeFileSync(join(output, 'summary.json'), JSON.stringify(summary(), null, 2));
  const wallClockStop = setTimeout(() => {
    cutOff = true;
    writeSummary();
    console.error(`visual-raster-experiment: total wall-clock budget exhausted; ${output}`);
    process.exit(1);
  }, totalBudgetMs);
  wallClockStop.unref();
  let server: Awaited<ReturnType<typeof startStorybookServer>> | undefined;
  let browser: Browser | undefined;
  let activeLaunch = 0;
  const captures = new Map<string, Awaited<ReturnType<typeof createStorybookCapture>>>();
  try {
    const index = z.object({ entries: z.record(z.object({ type: z.string() })) }).parse(JSON.parse(await readFile(resolve('storybook-static/index.json'), 'utf8')));
    for (const story of stories) if (index.entries[story.id]?.type !== 'story') throw new Error(`Missing built story: ${story.id}`);
    server = await startStorybookServer();
    for (const planned of plan) {
      if (performance.now() >= deadline) { cutOff = true; break; }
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
        } catch (error) {
          launch.valid = false;
          launch.error = String(error);
          errors.push(`Launch ${String(activeLaunch)}: ${String(error)}`);
        } finally {
          appendFlushed(join(output, 'launches.jsonl'), launch);
          writeSummary();
        }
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
          await prepareStorybookCapture(page, story.spec, story.viewport.name, port, planned.arm === 'treatment');
          if (!active) return;
          entry.prepared = true;
          entry.prepareMilliseconds = performance.now() - entryStartedAt;
          for (let shot = 1; shot <= planned.shots; shot += 1) {
            const shotStartedAt = performance.now();
            const png = await screenshotStorybookCapture(page, story.spec);
            if (!active) return;
            if (pageErrors.length > 0) throw new Error(pageErrors.join('; '));
            if (png.length <= (story.spec.minBytes ?? 10 * 1024)) throw new Error(`Screenshot is only ${String(png.length)} bytes`);
            const sha256 = createHash('sha256').update(png).digest('hex');
            const sample: Sample = { story: story.story, arm: planned.arm, launch: planned.launch, load: planned.load, shot, sha256, bytes: png.length, milliseconds: performance.now() - shotStartedAt };
            appendFlushed(join(output, 'samples.jsonl'), sample);
            samples.push(sample);
            const file = pngPath(story.story, sha256);
            if (!pngs.has(file)) { writeFileSync(file, png); pngs.add(file); }
          }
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
  } catch (error) {
    errors.push(String(error));
  } finally {
    if (browser) await closeBrowser(browser);
    const runningServer = server;
    if (runningServer) await withinDeadline(performance.now() + 1000, () => runningServer.close()).catch((error: unknown) => errors.push(`Server cleanup: ${String(error)}`));
    try {
      const counted = (baselinePath: string, currentPath: string) => {
        const baseline = readPng(readFileSync(baselinePath));
        const current = readPng(readFileSync(currentPath));
        if (baseline.width !== current.width || baseline.height !== current.height) return { pixels: null, reason: `Size mismatch: ${String(baseline.width)}x${String(baseline.height)} vs ${String(current.width)}x${String(current.height)}` };
        return { pixels: countPixels(baseline.data, current.data, undefined, baseline.width, baseline.height, { threshold: 0, includeAA: false }), reason: null };
      };
      const cache = new Map<string, ReturnType<typeof counted>>();
      const compare = (left: string, right: string) => {
        const key = [left, right].sort().join('\n');
        const known = cache.get(key);
        if (known) return known;
        if (performance.now() >= deadline) { cutOff = true; throw new DeadlineError('Comparison wall-clock deadline exceeded'); }
        const value = counted(left, right);
        cache.set(key, value);
        return value;
      };
      for (const { story } of stories) for (const arm of ARMS) {
        const hashes = summarizeStory(story, arm, samples).firstShotHashes;
        let largestCountedPixels: number | null = hashes.length === 0 ? null : 0;
        for (let i = 0; i < hashes.length; i += 1) for (const right of hashes.slice(i + 1)) {
          const left = hashes[i];
          if (!left) continue;
          const result = compare(pngPath(story, left.sha256), pngPath(story, right.sha256));
          if (result.pixels === null) throw new Error(result.reason ?? 'Uncounted first-shot pair');
          largestCountedPixels = Math.max(largestCountedPixels ?? 0, result.pixels);
        }
        const variants = hashes.map(({ sha256 }) => {
          const result = compare(resolve('tasks/visual-goldens', `${story}.png`), pngPath(story, sha256));
          return { sha256, countedPixelsAgainstGolden: result.pixels, reason: result.reason };
        });
        comparisons.set(`${arm}/${story}`, { largestCountedPixels, variants });
      }
      comparisonsComplete = true;
    } catch (error) { errors.push(`Comparison: ${String(error)}`); }
    clearTimeout(wallClockStop);
    writeSummary();
    for (const story of summary().stories) console.log(`${story.story}/${story.arm}: ${String(story.loads)} loads, ${String(story.firstShotHashes.length)} first-shot hashes, ${String(story.largestCountedPixels)} maximum counted px`);
    console.log(`visual-raster-experiment: valid=${String(summary().valid)}, notRun=${String(summary().notRun.length)}; ${((performance.now() - startedAt) / 1000).toFixed(2)}s; ${output}`);
  }
  if (!summary().valid) process.exitCode = 1;
};

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  if (args.some((arg) => !['--dry-run', '--stress'].includes(arg))) throw new Error('Usage: visual-raster-experiment.ts [--dry-run | --stress]');
  await runExperiment(args.includes('--dry-run'), args.includes('--stress'));
}
