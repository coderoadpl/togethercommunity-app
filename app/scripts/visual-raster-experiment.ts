import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, realpathSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright-core';
import { z } from 'zod';
import { createStorybookCapture, launchStorybookBrowser, prepareStorybookCapture, readRasterizationFacts, screenshotStorybookCapture, startStorybookServer } from './storybook-capture-runtime.js';
import { componentScreens, componentStoryId } from './storybook-component-screens.js';
import { assertRasterPinActive } from './storybook-raster-pin.js';
import { VIEWPORTS } from './visual-screen-inventory.js';

export const TOTAL_BUDGET_MS = 12 * 60 * 1000;
const ENTRY_BUDGET_MS = 60 * 1000;
const ENTRIES_PER_LAUNCH = 2;
const SHOTS_PER_ENTRY = 40;
const GOLDEN = 'b0cc1c13446560fe086f7f4262dfe76fc64fa13dda8ea769a276aee5ac8047fb';
const ALTERNATIVE = '19520d63d3df70ee94fd3dfe805c9aea138e1d5967da10c77501441a751aca74';
type GpuState = Awaited<ReturnType<typeof readRasterizationFacts>>;
interface Cell {
  name: 'control' | 'ganesh' | 'software';
  flags: string[];
  budgetMs: number;
}
interface Sample {
  cell: string;
  launch: number;
  entry: number;
  shot: number;
  sha256: string | null;
  bytes: number;
  milliseconds: number;
  steps: Record<string, number>;
  error: string | null;
}
interface Launch {
  launch: number;
  browserVersion: string | null;
  gpu: GpuState | null;
  valid: boolean;
  reasons: string[];
  error: string | null;
}
interface Entry {
  launch: number;
  entry: number;
  milliseconds: number;
  error: string | null;
}
interface CellResult {
  cell: Cell;
  launches: Launch[];
  entries: Entry[];
  samples: Sample[];
}

export const validateGpuState = (cell: Cell['name'], gpu: GpuState): { valid: boolean; reasons: string[] } => {
  const reasons: string[] = [];
  try { assertRasterPinActive(gpu); } catch (error) { reasons.push(String(error)); }
  const rasterization = gpu.featureStatus?.['rasterization'];
  if (cell !== 'software' && rasterization !== 'enabled') reasons.push(`GPU rasterization is not enabled: ${String(rasterization)}`);
  const backend = gpu.auxAttributes?.['skiaBackendType'];
  if (cell === 'control' && (typeof backend !== 'string' || !backend.startsWith('Graphite'))) reasons.push(`The control backend is not Graphite: ${String(backend)}`);
  if (cell === 'ganesh' && (typeof backend !== 'string' || backend.startsWith('Graphite'))) reasons.push(`Graphite was not disabled: ${String(backend)}`);
  if (cell === 'software' && (typeof rasterization !== 'string' || !/^(disabled|unavailable)/u.test(rasterization))) {
    reasons.push(`GPU rasterization was not disabled: ${String(rasterization)}`);
  }
  const device = JSON.stringify({ devices: gpu.devices, auxAttributes: gpu.auxAttributes });
  if (cell !== 'software' && /swiftshader|llvmpipe|softpipe|software rasterizer/iu.test(device)) reasons.push('The device is a software renderer');
  return { valid: reasons.length === 0, reasons };
};

export const summarizeCell = ({ cell, launches, entries, samples }: CellResult) => {
  const shots = samples.filter((sample) => sample.sha256 !== null);
  const hashes = [...new Set(shots.flatMap((sample) => sample.sha256 === null ? [] : [sample.sha256]))]
    .map((sha256) => ({ sha256, count: shots.filter((sample) => sample.sha256 === sha256).length, golden: sha256 === GOLDEN, alternative: sha256 === ALTERNATIVE }))
    .sort((left, right) => right.count - left.count || left.sha256.localeCompare(right.sha256));
  const majoritySha256 = hashes[0]?.sha256 ?? null;
  return {
    name: cell.name,
    flags: cell.flags,
    budgetMs: cell.budgetMs,
    valid: launches.length > 0 && launches.every((launch) => launch.valid),
    gpuStates: launches,
    launches: launches.length,
    entries: entries.length,
    completedEntries: entries.filter((entry) => entry.error === null).length,
    failedEntries: entries.filter((entry) => entry.error !== null),
    entryDurationsMs: entries.map((entry) => entry.milliseconds),
    shots: shots.length,
    hashes,
    majoritySha256,
    disagreeingEntries: entries.filter((entry) => {
      const entryShots = shots.filter((sample) => sample.launch === entry.launch && sample.entry === entry.entry);
      return new Set(entryShots.map((sample) => sample.sha256)).size > 1;
    }).length,
    mixedLaunches: launches.filter((launch) => new Set(shots.filter((sample) => sample.launch === launch.launch).map((sample) => sample.sha256)).size > 1).length,
    nonMajoritySamples: shots.filter((sample) => sample.sha256 !== majoritySha256)
      .map(({ launch, entry, shot, sha256 }) => ({ launch, entry, shot, sha256 })),
  };
};

export const withinDeadline = async <T>(deadline: number, run: () => Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(run),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Entry or launch wall-clock deadline exceeded')), Math.max(0, deadline - performance.now()));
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
  await withinDeadline(performance.now() + 5000, () => browser.close()).catch((error: unknown) => console.error(`Browser cleanup: ${String(error)}`));
};

export const runExperiment = async (dryRun: boolean): Promise<void> => {
  const startedAt = performance.now();
  const totalBudgetMs = dryRun ? 100_000 : TOTAL_BUDGET_MS;
  const cells: Cell[] = [
    { name: 'control', flags: [], budgetMs: dryRun ? 30_000 : 180_000 },
    { name: 'ganesh', flags: ['--disable-features=SkiaGraphite'], budgetMs: dryRun ? 30_000 : 250_000 },
    { name: 'software', flags: ['--disable-gpu-rasterization'], budgetMs: dryRun ? 30_000 : 250_000 },
  ];
  const output = resolve('out/visual');
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'samples.jsonl'), '');
  const results: CellResult[] = [];
  const distinctPngs = new Map<string, string>();
  const summary = (error: string | null = null) => ({
    dryRun,
    nativeGpuPreflightSkipped: dryRun,
    story: 'telemetry-overview--shadcn--desktop',
    totalBudgetMs,
    entryBudgetMs: ENTRY_BUDGET_MS,
    entriesPerLaunch: ENTRIES_PER_LAUNCH,
    shotsPerEntry: SHOTS_PER_ENTRY,
    milliseconds: performance.now() - startedAt,
    golden: GOLDEN,
    alternative: ALTERNATIVE,
    distinctPngs: Object.fromEntries(distinctPngs),
    cells: results.map(summarizeCell),
    error,
  });
  const hardStop = setTimeout(() => {
    writeFileSync(join(output, 'summary.json'), JSON.stringify(summary('Experiment wall-clock budget exhausted during cleanup'), null, 2));
    process.exit(1);
  }, totalBudgetMs);
  let server: Awaited<ReturnType<typeof startStorybookServer>> | undefined;
  let browser: Browser | undefined;
  let fatalError: string | null = null;
  try {
    const spec = componentScreens.find((screen) => screen.name === 'telemetry-overview');
    const viewport = VIEWPORTS.find((entry) => entry.name === 'desktop');
    if (!spec || !viewport) throw new Error('Missing telemetry overview desktop inventory');
    const id = componentStoryId(spec.name);
    const index = z.object({ entries: z.record(z.object({ type: z.string() })) }).parse(JSON.parse(await readFile(resolve('storybook-static/index.json'), 'utf8')));
    if (id === null || index.entries[id]?.type !== 'story') throw new Error(`Missing built story: ${String(id)}`);
    server = await startStorybookServer();
    const port = server.port;
    let cellDeadline = startedAt;
    for (const cell of cells) {
      cellDeadline += cell.budgetMs;
      const deadline = Math.min(cellDeadline, startedAt + totalBudgetMs - 5000);
      const result: CellResult = { cell, launches: [], entries: [], samples: [] };
      results.push(result);
      let capture: Awaited<ReturnType<typeof createStorybookCapture>> | undefined;
      let entryIndex = 0;
      const record = (sample: Sample): void => {
        appendFlushed(join(output, 'samples.jsonl'), sample);
        result.samples.push(sample);
      };
      while (performance.now() < deadline) {
        if (!browser) {
          const launch: Launch = { launch: result.launches.length + 1, browserVersion: null, gpu: null, valid: false, reasons: [], error: null };
          result.launches.push(launch);
          try {
            await withinDeadline(Math.min(deadline, performance.now() + ENTRY_BUDGET_MS), async () => {
              const launched = await launchStorybookBrowser(cell.flags);
              if (performance.now() >= deadline) { await closeBrowser(launched); return; }
              browser = launched;
              launch.browserVersion = browser.version();
              launch.gpu = await readRasterizationFacts(browser);
              Object.assign(launch, validateGpuState(cell.name, launch.gpu));
              if (!dryRun && cell.name === 'control') assertRasterPinActive(launch.gpu);
              capture = await createStorybookCapture(browser, viewport);
            });
          } catch (error) {
            launch.error = String(error);
            launch.valid = false;
            launch.reasons.push(String(error));
            throw error;
          } finally {
            appendFlushed(join(output, 'launches.jsonl'), { cell: cell.name, ...launch });
          }
          entryIndex = 0;
        }
        if (!capture || performance.now() >= deadline) break;
        entryIndex += 1;
        const entryStartedAt = performance.now();
        const entry: Entry = { launch: result.launches.length, entry: entryIndex, milliseconds: 0, error: null };
        result.entries.push(entry);
        const steps: Record<string, number> = {};
        let shot = 1;
        let active = true;
        const { page, errors } = capture;
        errors.length = 0;
        try {
          await withinDeadline(Math.min(deadline, entryStartedAt + ENTRY_BUDGET_MS), async () => {
            let stepStartedAt = performance.now();
            await prepareStorybookCapture(page, spec, viewport.name, port);
            steps['prepareMs'] = performance.now() - stepStartedAt;
            for (shot = 1; shot <= SHOTS_PER_ENTRY; shot += 1) {
              if (!active) return;
              stepStartedAt = performance.now();
              const png = await screenshotStorybookCapture(page, spec);
              if (!active) return;
              steps['shotMs'] = performance.now() - stepStartedAt;
              steps['entryMs'] = performance.now() - entryStartedAt;
              const sha256 = createHash('sha256').update(png).digest('hex');
              const error = png.length <= (spec.minBytes ?? 10 * 1024) ? `Screenshot is only ${String(png.length)} bytes` : errors.length > 0 ? errors.join('; ') : null;
              record({ cell: cell.name, launch: entry.launch, entry: entry.entry, shot, sha256, bytes: png.length, milliseconds: performance.now() - startedAt, steps: { ...steps }, error });
              if (!distinctPngs.has(sha256)) {
                const file = `${cell.name}--${sha256.slice(0, 16)}.png`;
                writeFileSync(join(output, file), png);
                distinctPngs.set(sha256, file);
              }
              if (error !== null) throw new Error(error);
            }
          });
        } catch (error) {
          active = false;
          entry.error = String(error);
          record({ cell: cell.name, launch: entry.launch, entry: entry.entry, shot, sha256: null, bytes: 0, milliseconds: performance.now() - startedAt, steps: { ...steps, entryMs: performance.now() - entryStartedAt }, error: entry.error });
        }
        entry.milliseconds = performance.now() - entryStartedAt;
        if (entry.error !== null || entryIndex >= ENTRIES_PER_LAUNCH) {
          if (browser) await closeBrowser(browser);
          browser = undefined;
          capture = undefined;
        }
      }
      if (browser) await closeBrowser(browser);
      browser = undefined;
      const cellSummary = summarizeCell(result);
      console.log(`${cell.name}: valid=${String(cellSummary.valid)}, ${String(cellSummary.launches)} launches, ${String(cellSummary.completedEntries)}/${String(cellSummary.entries)} complete entries, ${String(cellSummary.shots)} shots, ${String(cellSummary.hashes.length)} hashes, ${String(cellSummary.disagreeingEntries)} disagreeing entries, ${String(cellSummary.mixedLaunches)} mixed launches`);
      writeFileSync(join(output, 'summary.json'), JSON.stringify(summary(), null, 2));
    }
    if (results.some((result) => !result.entries.some((entry) => entry.error === null))) throw new Error('A cell could not complete any entry');
  } catch (error) {
    fatalError = String(error);
    throw error;
  } finally {
    if (browser) await closeBrowser(browser);
    await server?.close();
    writeFileSync(join(output, 'summary.json'), JSON.stringify(summary(fatalError), null, 2));
    clearTimeout(hardStop);
    console.log(`visual-raster-experiment: ${fatalError === null ? 'completed' : fatalError}; ${((performance.now() - startedAt) / 1000).toFixed(2)}s; ${output}`);
  }
};

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--dry-run')) throw new Error('Usage: visual-raster-experiment.ts [--dry-run]');
  await runExperiment(args.includes('--dry-run'));
}
