import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, realpathSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright-core';
import { z } from 'zod';
import { createStorybookCapture, launchStorybookBrowser, prepareStorybookCapture, readRasterizationFacts, screenshotStorybookCapture, startStorybookServer } from './storybook-capture-runtime.js';
import { captureDiagnosticFields } from './storybook-capture-diagnostics.js';
import { componentScreens, componentStoryId } from './storybook-component-screens.js';
import { pageScreens, pageStoryId } from './storybook-page-screens.js';
import { assertRasterPinActive } from './storybook-raster-pin.js';
import { includesViewport, VIEWPORTS } from './visual-screen-inventory.js';

const SOFTWARE_RASTER = false;
export const TOTAL_BUDGET_MS = 13 * 60 * 1000;
const ENTRY_BUDGET_MS = 60 * 1000;
const LAUNCHES = 2;
const LOADS_PER_LAUNCH = 8;
const SHOTS_PER_ENTRY = 10;
const CLEANUP_BUDGET_MS = 5000;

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
] as const;

export interface PlannedEntry {
  story: string;
  launch: number;
  load: number;
  shots: number;
}
export interface Sample {
  story: string;
  launch: number;
  load: number;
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
  featureStatus: Record<string, unknown> | null;
  driverBugWorkarounds: Facts['driverBugWorkarounds'];
  valid: boolean | null;
  cutOff: boolean;
  error: string | null;
}

export const planEntries = (stories: readonly string[], launches: number, loads: number, shots: number): PlannedEntry[] =>
  Array.from({ length: launches }, (_, launch) =>
    Array.from({ length: loads }, (_, load) =>
      stories.map((story) => ({ story, launch: launch + 1, load: load + 1, shots }))).flat()).flat();

export const summarizeStory = (story: string, samples: readonly Sample[]) => {
  const shots = samples.filter((sample) => sample.story === story);
  const counts = new Map<string, number>();
  for (const sample of shots) counts.set(sample.sha256, (counts.get(sample.sha256) ?? 0) + 1);
  const hashes = [...counts].map(([sha256, count]) => ({ sha256, count }))
    .sort((left, right) => right.count - left.count || left.sha256.localeCompare(right.sha256));
  const majoritySha256 = hashes[0]?.sha256 ?? null;
  const times = shots.map((sample) => sample.milliseconds).sort((left, right) => left - right);
  const middle = Math.floor(times.length / 2);
  const medianMilliseconds = times.length === 0 ? null : times.length % 2 === 0
    ? ((times[middle - 1] ?? 0) + (times[middle] ?? 0)) / 2 : times[middle] ?? null;
  return {
    story,
    launches: new Set(shots.map((sample) => sample.launch)).size,
    loads: new Set(shots.map((sample) => `${String(sample.launch)}/${String(sample.load)}`)).size,
    shots: shots.length,
    hashes,
    majoritySha256,
    nonMajoritySamples: shots.filter((sample) => sample.sha256 !== majoritySha256)
      .map(({ launch, load, shot, sha256 }) => ({ launch, load, shot, sha256 })),
    medianMilliseconds,
    maximumMilliseconds: times.at(-1) ?? null,
  };
};

export const notRunEntries = (plan: readonly PlannedEntry[], samples: readonly Sample[]) => plan.flatMap((entry) => {
  const captured = new Set(samples.filter((sample) => sample.story === entry.story && sample.launch === entry.launch && sample.load === entry.load)
    .map((sample) => sample.shot));
  const shots = Array.from({ length: entry.shots }, (_, shot) => shot + 1).filter((shot) => !captured.has(shot));
  return shots.length === 0 ? [] : [{ story: entry.story, launch: entry.launch, load: entry.load, shots }];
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

export const runExperiment = async (dryRun: boolean): Promise<void> => {
  const startedAt = performance.now();
  const totalBudgetMs = dryRun ? 90_000 : TOTAL_BUDGET_MS;
  const deadline = startedAt + totalBudgetMs - CLEANUP_BUDGET_MS;
  const output = resolve('out/visual');
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  for (const file of ['samples.jsonl', 'launches.jsonl']) writeFileSync(join(output, file), '');
  const stories: { story: string; spec: (typeof pageScreens)[number]; viewport: (typeof VIEWPORTS)[number]; id: string }[] = [];
  const skippedStories: { screen: string; viewport: string; reason: string }[] = [];
  for (const selected of STORY_SELECTION) {
    const spec = [...pageScreens, ...componentScreens].find((entry) => entry.name === selected.screen);
    const viewport = VIEWPORTS.find((entry) => entry.name === selected.viewport);
    if (!spec || !viewport || !includesViewport(spec, viewport)) {
      skippedStories.push({ ...selected, reason: 'Screen or viewport is not available in the shared Storybook capture inventory' });
      continue;
    }
    stories.push({ story: `${spec.name}--shadcn--${viewport.name}`, spec, viewport, id: componentStoryId(spec.name) ?? pageStoryId(spec.name, viewport.name) });
  }
  const plan = planEntries(stories.map(({ story }) => story), dryRun ? 1 : LAUNCHES, dryRun ? 1 : LOADS_PER_LAUNCH, dryRun ? 3 : SHOTS_PER_ENTRY);
  const samples: Sample[] = [];
  const launches: Launch[] = [];
  const entries: EntryResult[] = [];
  const errors: string[] = [];
  const pngs = new Set<string>();
  let cutOff = false;
  const summary = () => ({
    dryRun, totalBudgetMs, entryBudgetMs: ENTRY_BUDGET_MS,
    milliseconds: performance.now() - startedAt,
    stories: stories.map(({ story, spec, viewport, id }) => ({
      ...summarizeStory(story, samples), screen: spec.name, viewport, storyId: id,
      entries: entries.filter((entry) => entry.story === story),
    })),
    totals: {
      plannedLaunches: dryRun ? 1 : LAUNCHES, launches: launches.length,
      plannedLoads: plan.length, loads: entries.filter((entry) => entry.prepared).length,
      plannedShots: plan.reduce((sum, entry) => sum + entry.shots, 0), shots: samples.length,
    },
    skippedStories,
    notRun: notRunEntries(plan, samples).map((entry) => ({ ...entry, reason: cutOff ? 'Total wall-clock deadline' : 'Runtime failure' })),
    launches,
    cutOff,
    valid: errors.length === 0 && launches.every((launch) => launch.valid !== false),
    error: errors.length === 0 ? null : errors.join('; '),
  });
  const writeSummary = () => writeFileSync(join(output, 'summary.json'), JSON.stringify(summary(), null, 2));
  const wallClockStop = setTimeout(() => {
    cutOff = true;
    writeSummary();
    console.log(`visual-raster-experiment: total wall-clock budget exhausted; ${output}`);
    process.exit(summary().valid ? 0 : 1);
  }, Math.max(0, startedAt + totalBudgetMs - performance.now()));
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
        const launch: Launch = { launch: activeLaunch, browserVersion: null, featureStatus: null, driverBugWorkarounds: [], valid: null, cutOff: false, error: null };
        launches.push(launch);
        let acceptingLaunch = true;
        try {
          await withinDeadline(Math.min(deadline, performance.now() + ENTRY_BUDGET_MS), async () => {
            const launched = await launchStorybookBrowser(SOFTWARE_RASTER);
            if (!acceptingLaunch) { await closeBrowser(launched); return; }
            browser = launched;
            const facts = await readRasterizationFacts(launched);
            if (!acceptingLaunch) return;
            launch.browserVersion = launched.version();
            const featureStatus: Record<string, unknown> = {};
            for (const key of ['rasterization', 'gpu_compositing', 'skia_graphite']) {
              const value = facts.featureStatus?.[key];
              if (value !== undefined) featureStatus[key] = value;
            }
            launch.featureStatus = featureStatus;
            launch.driverBugWorkarounds = facts.driverBugWorkarounds;
            if (SOFTWARE_RASTER) assertRasterPinActive(facts);
            launch.valid = true;
          });
        } catch (error) {
          acceptingLaunch = false;
          if (error instanceof DeadlineError && performance.now() >= deadline) {
            launch.cutOff = true;
            cutOff = true;
          } else {
            launch.valid = false;
            launch.error = String(error);
            errors.push(`Launch ${String(activeLaunch)}: ${String(error)}`);
          }
        } finally {
          appendFlushed(join(output, 'launches.jsonl'), launch);
          writeSummary();
        }
        if (launch.valid !== true || !browser) break;
      }
      const story = stories.find((entry) => entry.story === planned.story);
      if (!story || !browser) throw new Error(`Missing planned capture: ${planned.story}`);
      const entryBrowser = browser;
      const port = server.port;
      const entryStartedAt = performance.now();
      const entry: EntryResult = { ...planned, prepared: false, prepareMilliseconds: 0, milliseconds: 0, cutOff: false, error: null };
      entries.push(entry);
      let active = true;
      try {
        await withinDeadline(Math.min(deadline, entryStartedAt + ENTRY_BUDGET_MS), async () => {
          let capture = captures.get(story.story);
          if (!capture) {
            capture = await createStorybookCapture(entryBrowser, story.viewport);
            if (!active) { await capture.context.close(); return; }
            captures.set(story.story, capture);
          }
          const { page, errors: pageErrors } = capture;
          pageErrors.length = 0;
          await prepareStorybookCapture(page, story.spec, story.viewport.name, port);
          if (!active) return;
          const diagnostics = await page.evaluate(() => ({ fixtureErrors: document.documentElement.dataset['fixtureErrors'], text: document.body.innerText.slice(0, 2000) }));
          const diagnosticFields = captureDiagnosticFields({ ...diagnostics, pageErrors });
          if (diagnosticFields.failsGate) throw new Error(`Capture diagnostics failed: ${diagnosticFields.logSuffix}`);
          entry.prepared = true;
          entry.prepareMilliseconds = performance.now() - entryStartedAt;
          for (let shot = 1; shot <= planned.shots; shot += 1) {
            if (!active) return;
            const shotStartedAt = performance.now();
            const png = await screenshotStorybookCapture(page, story.spec);
            if (!active) return;
            const milliseconds = performance.now() - shotStartedAt;
            if (pageErrors.length > 0) throw new Error(pageErrors.join('; '));
            if (png.length <= (story.spec.minBytes ?? 10 * 1024)) throw new Error(`Screenshot is only ${String(png.length)} bytes`);
            const sha256 = createHash('sha256').update(png).digest('hex');
            const sample = { story: story.story, launch: planned.launch, load: planned.load, shot, sha256, bytes: png.length, milliseconds };
            appendFlushed(join(output, 'samples.jsonl'), sample);
            samples.push(sample);
            const file = `${story.story}--${sha256.slice(0, 16)}.png`;
            if (!pngs.has(file)) { writeFileSync(join(output, file), png); pngs.add(file); }
          }
        });
      } catch (error) {
        active = false;
        if (error instanceof DeadlineError && performance.now() >= deadline) { entry.cutOff = true; cutOff = true; }
        else { entry.error = String(error); errors.push(`${story.story}, launch ${String(planned.launch)}, load ${String(planned.load)}: ${String(error)}`); }
        const capture = captures.get(story.story);
        if (capture) await withinDeadline(performance.now() + 1000, () => capture.context.close()).catch(() => undefined);
        captures.delete(story.story);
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
    writeSummary();
    for (const story of summary().stories) console.log(`${story.story}: ${String(story.shots)} shots, ${String(story.hashes.length)} hashes, median ${String(story.medianMilliseconds)} ms, max ${String(story.maximumMilliseconds)} ms`);
    console.log(`visual-raster-experiment: valid=${String(summary().valid)}, notRun=${String(summary().notRun.length)}; ${((performance.now() - startedAt) / 1000).toFixed(2)}s; ${output}`);
  }
  if (!summary().valid) process.exitCode = 1;
};

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--dry-run')) throw new Error('Usage: visual-raster-experiment.ts [--dry-run]');
  await runExperiment(args.includes('--dry-run'));
}
