import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import type { Browser } from 'playwright-core';
import { z } from 'zod';
import { createStorybookCapture, launchStorybookBrowser, prepareStorybookCapture, readRasterizationFacts, screenshotStorybookCapture, startStorybookServer } from './storybook-capture-runtime.js';
import { captureDiagnosticFields } from './storybook-capture-diagnostics.js';
import { componentScreens, componentStoryId } from './storybook-component-screens.js';
import { pageScreens, pageStoryId } from './storybook-page-screens.js';
import { assertRasterPinActive } from './storybook-raster-pin.js';
import { includesViewport, VIEWPORTS } from './visual-screen-inventory.js';
import { comparePng } from './visual-png-compare.js';

export const TOTAL_BUDGET_MS = 17 * 60 * 1000;
const ENTRY_BUDGET_MS = 60 * 1000;
export const LAUNCHES = 2;
export const LOADS_PER_LAUNCH = 75;
const CLEANUP_BUDGET_MS = 30_000;
export const ARMS = ['control', 'prime-clip', 'prime-viewport', 'traced-control', 'prime-double', 'prime-middle'] as const;
export const ACTIVE_ARMS = ['control', 'prime-middle'] as const;
export type Arm = (typeof ARMS)[number];
export const STORY_SELECTION = [{ screen: 'telemetry-overview', viewport: 'desktop' }] as const;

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
      const primary = ACTIVE_ARMS;
      const rotation = (load + launch) % primary.length;
      const arms: Arm[] = [...primary.slice(rotation), ...primary.slice(0, rotation)];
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

const startRasterTrace = async (browser: Browser, path: string) => {
  const session = await browser.newBrowserCDPSession();
  await session.send('Tracing.start', { categories: 'cc,viz,gpu,disabled-by-default-skia', transferMode: 'ReturnAsStream' });
  return {
    mark: (syncId: string) => session.send('Tracing.recordClockSyncMarker', { syncId }),
    stop: async () => {
      try {
        const complete = new Promise<string>((resolve, reject) => session.once('Tracing.tracingComplete', (event) => {
          if (event.stream) resolve(event.stream);
          else reject(new Error('Trace did not return a stream'));
        }));
        await session.send('Tracing.end');
        const handle = await complete;
        const chunks: Buffer[] = [];
        try {
          for (;;) {
            const chunk = await session.send('IO.read', { handle, size: 1024 * 1024 });
            chunks.push(Buffer.from(chunk.data, chunk.base64Encoded ? 'base64' : 'utf8'));
            if (chunk.eof) break;
          }
        } finally { await session.send('IO.close', { handle }); }
        writeFileSync(path, gzipSync(Buffer.concat(chunks)));
      } finally { await session.detach(); }
    },
  };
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
  try {
    writeSync(descriptor, `${JSON.stringify(value)}\n`);
    fsyncSync(descriptor);
  } finally { closeSync(descriptor); }
};

const closeBrowser = async (browser: Browser): Promise<void> => {
  await withinDeadline(performance.now() + 2000, () => browser.close()).catch((error: unknown) => console.error(`Browser cleanup: ${String(error)}`));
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
  const plan = planEntries(stories.map(({ story }) => story), dryRun ? 1 : LAUNCHES, dryRun ? 1 : LOADS_PER_LAUNCH, 1);
  const samples: Sample[] = [];
  const launches: Launch[] = [];
  const entries: EntryResult[] = [];
  const errors: string[] = [];
  const pngs = new Set<string>();
  const comparisons = new Map<string, { variants: { sha256: string; countedPixelsAgainstGolden: number | null; reason: string | null }[] }>();
  let cutOff = false;
  let comparisonsComplete = false;
  const pngPath = (story: string, hash: string) => join(output, `${story}--${hash}.png`);
  const summary = () => ({
    dryRun, totalBudgetMs, entryBudgetMs: ENTRY_BUDGET_MS, measurement: 'middle-clip-prime', finalRepaint: false,
    milliseconds: performance.now() - startedAt, rasterMode: 'gate-default',
    comparison: { threshold: 0, includeAA: false, limit: 10, goldenPlatform: 'darwin', currentPlatform: process.platform, goldenEvidenceValid: process.platform === 'darwin' },
    stories: stories.flatMap(({ story, spec, viewport, id }) => ARMS.map((arm) => ({
      ...summarizeStory(story, arm, samples), screen: spec.name, viewport, storyId: id,
      ...comparisons.get(`${arm}/${story}`), entries: entries.filter((entry) => entry.story === story && entry.arm === arm),
    }))),
    totals: { plannedLaunches: dryRun ? 1 : LAUNCHES, launches: launches.length, plannedLoads: plan.length, loads: samples.length },
    notRun: notRunEntries(plan, samples), launches, cutOff, comparisonsComplete,
    valid: errors.length === 0 && comparisonsComplete && launches.length > 0 && launches.every((launch) => launch.valid === true) && samples.length > 0,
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
        } finally { appendFlushed(join(output, 'launches.jsonl'), launch); writeSummary(); }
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
      let trace: Awaited<ReturnType<typeof startRasterTrace>> | undefined;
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
          entry.prepared = true;
          entry.prepareMilliseconds = performance.now() - entryStartedAt;
          const primingHashes: string[] = [];
          const primingDurations: number[] = [];
          const primeCount = planned.arm === 'prime-double' ? 2 : planned.arm === 'prime-clip' || planned.arm === 'prime-viewport' || planned.arm === 'prime-middle' ? 1 : 0;
          for (let primeIndex = 0; primeIndex < primeCount; primeIndex += 1) {
            const primeStartedAt = performance.now();
            const clipped = planned.arm === 'prime-clip' || planned.arm === 'prime-middle';
            const prime = await page.screenshot({ fullPage: clipped, ...(clipped ? { clip: { x: 0, y: planned.arm === 'prime-middle' ? 1400 : 0, width: 1440, height: 900 } } : {}), animations: 'disabled', caret: 'hide', scale: 'css' });
            primingDurations.push(performance.now() - primeStartedAt);
            primingHashes.push(createHash('sha256').update(prime).digest('hex'));
          }
          if (planned.arm === 'traced-control') trace = await startRasterTrace(entryBrowser, join(output, `trace--${String(planned.launch)}--${String(planned.load)}.json.gz`));
          const shotStartedAt = performance.now();
          await trace?.mark('full-shot-1-start');
          const png = await screenshotStorybookCapture(page, story.spec);
          await trace?.mark('full-shot-1-end');
          if (!active) return;
          if (pageErrors.length > 0) throw new Error(pageErrors.join('; '));
          if (png.length <= (story.spec.minBytes ?? 10 * 1024)) throw new Error(`Screenshot is only ${String(png.length)} bytes`);
          const sha256 = createHash('sha256').update(png).digest('hex');
          const sample: Sample = { story: story.story, arm: planned.arm, launch: planned.launch, load: planned.load, shot: 1, sha256, bytes: png.length, milliseconds: performance.now() - shotStartedAt };
          appendFlushed(join(output, 'samples.jsonl'), { ...sample, primingHashes, primingDurations, prepareMilliseconds: entry.prepareMilliseconds, screenshotStartedMilliseconds: shotStartedAt - entryStartedAt, screenshotFinishedMilliseconds: performance.now() - entryStartedAt });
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
      } finally {
        const activeTrace = trace;
        if (activeTrace) await withinDeadline(performance.now() + 10_000, () => activeTrace.stop()).catch((error: unknown) => errors.push(`Trace: ${String(error)}`));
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
            const failure = comparePng({ file: story, baselinePath: resolve('tasks/visual-goldens', `${story}.png`), currentPath: pngPath(story, sha256), diffPath: join(output, `diff--${story}--${sha256}.png`), missingBaselineReason: 'Missing golden', onCompared: (count) => { pixels = count; } });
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
