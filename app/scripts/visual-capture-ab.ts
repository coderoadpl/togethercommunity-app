import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { captureStorybookFrame, launchStorybookBrowser } from './storybook-capture-frame.js';
import { createVisualCapture } from './visual-browser-setup.js';
import type { ScreenSpec } from './visual-screen-inventory.js';

const target = 'sales-link-offer-light-mobile';
const knownAlternativePrefix = '22f4c78c8d13';
const arms = ['shared-sequence', 'isolated-context', 'shared-alone', 'fresh-browser'] as const;
const defaultBudgetMs = 825_000;
const shutdownBudgetMs = 10_000;

type Arm = typeof arms[number];
type Viewport = { name: string; width: number; height: number };
interface BrowserInfo {
  id: number;
  arm: Arm;
  version: string;
  launchArgs?: string[];
  launchArgsError?: string;
  gpu?: unknown;
  gpuError?: string;
}
interface Trial {
  arm: Arm;
  trial: number;
  offsetMs: number;
  milliseconds: number;
  browserId?: number;
  sha256?: string;
  golden?: boolean;
  failure?: string;
}

class DeadlineReached extends Error {}

const within = async <T>(work: Promise<T>, milliseconds: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new DeadlineReached()), Math.max(0, milliseconds));
    })]);
  } finally {
    clearTimeout(timer);
  }
};

const sha256 = (png: Buffer) => createHash('sha256').update(png).digest('hex');
const redactPaths = (text: string) => text.replaceAll(process.cwd(), '<app>').replaceAll(homedir(), '<home>');

const readBrowserInfo = async (browser: Browser, info: BrowserInfo): Promise<void> => {
  const session = await browser.newBrowserCDPSession();
  try {
    const [gpu, command] = await Promise.allSettled([
      session.send('SystemInfo.getInfo'),
      session.send('Browser.getBrowserCommandLine'),
    ]);
    if (gpu.status === 'fulfilled') info.gpu = gpu.value.gpu;
    else info.gpuError = redactPaths(String(gpu.reason));
    if (command.status === 'fulfilled') {
      info.launchArgs = command.value.arguments.map((argument) =>
        argument.startsWith('--user-data-dir=') ? '--user-data-dir=<temporary-profile>' : redactPaths(argument));
    } else info.launchArgsError = redactPaths(String(command.reason));
  } finally {
    await session.detach();
  }
};

export const runCaptureAb = async (output: string, port: number, viewport: Viewport, publicSpecs: readonly ScreenSpec[]): Promise<void> => {
  const directory = join(output, 'frame-diagnostic');
  const framesPath = join(directory, 'frames.json');
  mkdirSync(directory, { recursive: true });
  const startedAt = performance.now();
  const budgetMs = Number(process.env['VISUAL_AB_BUDGET_MS'] ?? defaultBudgetMs);
  const deadline = startedAt + budgetMs;
  const offsetMs = () => Math.round(performance.now() - startedAt);
  const browsers: BrowserInfo[] = [];
  const trials: Trial[] = [];
  const openBrowsers = new Set<Browser>();
  const saved = new Set<string>();
  const targetIndex = publicSpecs.findIndex((spec) => spec.name === target);
  const predecessors = publicSpecs.slice(Math.max(0, targetIndex - 3), targetIndex);
  const spec = publicSpecs[targetIndex];
  let goldenSha256: string | undefined;
  let outcome: 'running' | 'budget-ended' | 'failed' = 'running';
  let failure: string | undefined;
  let stopped = false;
  let inFlight: Promise<unknown> | undefined;
  const controlReproduced = () => trials.some((row) => row.arm === 'shared-sequence' && row.sha256?.startsWith(knownAlternativePrefix));
  const checkpoint = () => {
    writeFileSync(`${framesPath}.tmp`, `${JSON.stringify({ target, viewport, budgetMs, elapsedMs: offsetMs(), outcome, failure, goldenSha256, knownAlternativePrefix, controlReproduced: controlReproduced(), predecessors: predecessors.map(({ name }) => name), arms, browsers, trials }, null, 2)}\n`);
    renameSync(`${framesPath}.tmp`, framesPath);
  };
  checkpoint();

  const launch = async (arm: Arm) => {
    const browser = await launchStorybookBrowser();
    if (stopped) {
      await browser.close();
      throw new DeadlineReached();
    }
    openBrowsers.add(browser);
    const info: BrowserInfo = { id: browsers.length + 1, arm, version: browser.version() };
    browsers.push(info);
    await readBrowserInfo(browser, info);
    return { browser, id: info.id };
  };
  const shared = async (arm: 'shared-sequence' | 'shared-alone') => {
    const entry = await launch(arm);
    return { ...entry, ...await createVisualCapture(entry.browser, viewport) };
  };
  let sequence: Awaited<ReturnType<typeof shared>> | undefined;
  let alone: Awaited<ReturnType<typeof shared>> | undefined;

  try {
    if (!Number.isSafeInteger(budgetMs) || budgetMs < 1 || budgetMs > defaultBudgetMs) throw new Error(`VISUAL_AB_BUDGET_MS must be an integer from 1 through ${String(defaultBudgetMs)}`);
    if (!spec || spec.isolateCapture || predecessors.length !== 3 || predecessors.some((predecessor) => predecessor.isolateCapture)) throw new Error('Expected the target and its three predecessors on the shared public mobile page');
    goldenSha256 = sha256(readFileSync(resolve('tasks/visual-goldens', `${target}--shadcn--${viewport.name}.png`)));
    checkpoint();

    const shoot = async (page: Page, screen: ScreenSpec) => {
      const capture = await captureStorybookFrame(page, screen, viewport.name, port);
      if (capture.failure !== undefined) throw new Error(`${screen.name}: ${capture.failure}`);
      if (capture.png.length <= (screen.minBytes ?? 10 * 1024)) throw new Error(`${screen.name}: screenshot below the minimum size`);
      return capture.png;
    };
    const takeTrial = async (arm: Arm) => {
      switch (arm) {
        case 'shared-sequence': {
          sequence ??= await shared(arm);
          for (const predecessor of predecessors) await shoot(sequence.page, predecessor);
          return { browserId: sequence.id, png: await shoot(sequence.page, spec) };
        }
        case 'shared-alone': {
          alone ??= await shared(arm);
          return { browserId: alone.id, png: await shoot(alone.page, spec) };
        }
        case 'isolated-context': {
          if (!sequence) throw new Error('Missing shared sequence browser');
          const capture = await createVisualCapture(sequence.browser, viewport);
          try {
            return { browserId: sequence.id, png: await shoot(capture.page, spec) };
          } finally {
            await capture.context.close();
          }
        }
        case 'fresh-browser': {
          const { browser, id } = await launch(arm);
          try {
            const { page } = await createVisualCapture(browser, viewport);
            return { browserId: id, png: await shoot(page, spec) };
          } finally {
            await browser.close();
            openBrowsers.delete(browser);
          }
        }
      }
    };

    rounds: for (let trial = 1; ; trial++) {
      for (const arm of arms) {
        const remainingMs = deadline - performance.now();
        if (remainingMs <= 0) break rounds;
        const start = offsetMs();
        const row: Trial = { arm, trial, offsetMs: start, milliseconds: 0 };
        try {
          const work = takeTrial(arm);
          inFlight = work;
          const { browserId, png } = await within(work, remainingMs);
          inFlight = undefined;
          row.browserId = browserId;
          row.sha256 = sha256(png);
          row.golden = row.sha256 === goldenSha256;
          const file = `${arm}/${row.sha256}.png`;
          if (!saved.has(file)) {
            mkdirSync(join(directory, arm), { recursive: true });
            writeFileSync(join(directory, file), png);
            saved.add(file);
          }
        } catch (error) {
          if (!(error instanceof DeadlineReached)) {
            row.failure = redactPaths(String(error));
            throw error;
          }
          row.failure = 'Wall-clock deadline reached during trial';
          break rounds;
        } finally {
          row.milliseconds = offsetMs() - start;
          trials.push(row);
          checkpoint();
        }
      }
    }
    outcome = 'budget-ended';
  } catch (error) {
    outcome = 'failed';
    failure = redactPaths(String(error));
    console.error(`visual-capture-ab: ${failure}`);
    process.exitCode = 1;
  } finally {
    stopped = true;
    checkpoint();
    console.table(arms.map((arm) => {
      const rows = trials.filter((row) => row.arm === arm);
      const hashes = new Map<string, number>();
      for (const row of rows) if (row.sha256 !== undefined) hashes.set(row.sha256, (hashes.get(row.sha256) ?? 0) + 1);
      return { arm, trials: rows.length, distinct: hashes.size, golden: rows.filter((row) => row.golden).length, incomplete: rows.filter((row) => row.failure !== undefined).length, hashes: [...hashes].map(([hash, count]) => `${hash.slice(0, 12)} × ${String(count)}`).join(', ') };
    }));
    console.log(`visual-capture-ab: shared-sequence reproduced ${knownAlternativePrefix}: ${String(controlReproduced())}`);
    try {
      const closing = [...openBrowsers].map((browser) => browser.close());
      await within(Promise.allSettled([...closing, inFlight]), shutdownBudgetMs);
    } catch {
      console.error('visual-capture-ab: browser shutdown exceeded its deadline; frames.json was saved');
      process.exit(1);
    }
  }
};
