import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { Browser, Page } from 'playwright-core';
import { captureStorybookFrame, launchStorybookBrowser, screenshotStorybookFrame } from './storybook-capture-frame.js';
import { createVisualCapture, waitForPaint } from './visual-browser-setup.js';
import type { ScreenSpec, VIEWPORTS } from './visual-screen-inventory.js';

const target = 'sales-link-offer-light-mobile';
const loginTenant = 'login-tenant';
const knownAlternativePrefix = '22f4c78c8d13';
const arm = 'fresh-launch-pair';
const defaultBudgetMs = 825_000;
const shutdownBudgetMs = 10_000;
const chromePages = ['gpu', 'version'] as const;
const chromePageTimeoutMs = 3_000;
const chromePageSettleMs = 250;
const chromePageMinimumLength = 200;

type ChromePage = typeof chromePages[number];
type Viewport = typeof VIEWPORTS[number];
type Group = { viewport: Viewport; specs: readonly ScreenSpec[] };
type Capture = { name: string; spec: ScreenSpec; viewport: Viewport; golden: Buffer };
type Frame = { sha256: string; golden: boolean };
type Frames = { first: Frame; second?: Frame; repaint?: Frame; reload?: Frame };
interface BrowserInfo {
  id: number;
  arm: typeof arm;
  version: string;
  gpu?: unknown;
  gpuError?: string;
}
interface Trial {
  arm: typeof arm;
  trial: number;
  offsetMs: number;
  milliseconds: number;
  launchToFirstScreenshotMs?: number;
  browserId?: number;
  frames: Partial<Record<string, Frames>>;
  process: Partial<Record<ChromePage, string>>;
  status?: 'completed' | 'cut' | 'failed';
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

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const redactPaths = (text: string) => text.replaceAll(process.cwd(), '<app>').replaceAll(homedir(), '<home>');
const redactUuids = (text: string) => text.replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/giu, 'redacted');

const exec = promisify(execFile);
const machineCommand = async (command: string, args: string[], timeout: number, parse: (text: string) => unknown) => {
  try {
    const { stdout } = await exec(command, args, { timeout });
    return { output: parse(stdout) };
  } catch (error) {
    return { error: redactUuids(redactPaths(String(error))) };
  }
};

const parseSystemProfiler = (text: string): unknown => {
  try {
    return JSON.parse(text, (key: string, value: unknown): unknown => {
      if (/serial|uuid|udid/iu.test(key)) return 'redacted';
      return typeof value === 'string' ? redactUuids(value) : value;
    });
  } catch {
    throw new Error('system_profiler returned invalid JSON');
  }
};

const readMachineInfo = async (timeout: number) => {
  const [systemProfiler, sysctl] = await Promise.all([
    machineCommand('system_profiler', ['SPHardwareDataType', 'SPDisplaysDataType', '-json'], timeout, parseSystemProfiler),
    machineCommand('sysctl', ['-n', 'hw.model', 'machdep.cpu.brand_string', 'hw.ncpu', 'hw.memsize'], timeout, redactUuids),
  ]);
  return { systemProfiler, sysctl };
};

const readGpuInfo = async (browser: Browser) => {
  try {
    const session = await browser.newBrowserCDPSession();
    try {
      return { gpu: (await session.send('SystemInfo.getInfo')).gpu };
    } finally {
      await session.detach();
    }
  } catch (error) {
    return { gpuError: redactPaths(String(error)) };
  }
};

const readChromePage = async (page: Page, name: ChromePage) => {
  await page.goto(`chrome://${name}/`, { waitUntil: 'load', timeout: chromePageTimeoutMs });
  const stopAt = performance.now() + chromePageTimeoutMs;
  let text = '';
  let settled = false;
  while (!settled && performance.now() < stopAt) {
    const next = await page.evaluate(() => {
      const unrendered = new Set(['STYLE', 'SCRIPT', 'TEMPLATE']);
      const shadowText = (root: Document | ShadowRoot): string[] => [...root.querySelectorAll('*')].flatMap((element) => {
        const shadow = element.shadowRoot;
        if (!shadow) return [];
        const own = [...shadow.children].flatMap((child) => child instanceof HTMLElement && !unrendered.has(child.tagName) ? [child.innerText] : []);
        return [...own, ...shadowText(shadow)];
      });
      return [document.body.innerText, ...shadowText(document)].join('\n');
    });
    settled = next.trim().length >= chromePageMinimumLength && next === text;
    text = next;
    if (!settled) await delay(chromePageSettleMs);
  }
  if (text.trim() === '') throw new Error(`chrome://${name} rendered no text`);
  return text;
};

const loadCapture = (spec: ScreenSpec, viewport: Viewport): Capture => {
  const name = `${spec.name}--shadcn--${viewport.name}`;
  return { name, spec, viewport, golden: readFileSync(resolve('tasks/visual-goldens', `${name}.png`)) };
};

const screenshotAfterRepaint = async (page: Page, spec: ScreenSpec) => {
  await page.evaluate(() => { document.documentElement.style.transform = 'translateZ(0)'; });
  try {
    await waitForPaint(page);
    return await screenshotStorybookFrame(page, spec);
  } finally {
    await page.evaluate(() => { document.documentElement.style.removeProperty('transform'); });
  }
};

export const runCaptureAb = async (output: string, port: number, { desktop, mobile }: { desktop: Group; mobile: Group }): Promise<void> => {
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
  const processErrors: Partial<Record<ChromePage | 'page', string>> = {};
  const processHashes = { gpu: new Set<string>(), version: new Set<string>() };
  let captures: Capture[] = [];
  let goldenSha256: string | undefined;
  let targetName: string | undefined;
  let loginName: string | undefined;
  let outcome: 'running' | 'budget-ended' | 'failed' = 'running';
  let failure: string | undefined;
  let stopped = false;
  let inFlight: Promise<void> | undefined;
  const targetIsAlternate = (row: Trial) => targetName !== undefined &&
    row.frames[targetName]?.first.sha256.startsWith(knownAlternativePrefix) === true;
  const loginIsNonGolden = (row: Trial) => loginName !== undefined && row.frames[loginName]?.first.golden === false;
  const checkpoint = () => {
    const header = {
      target, viewport: mobile.viewport, budgetMs, elapsedMs: offsetMs(), outcome, failure, goldenSha256,
      knownAlternativePrefix, controlReproduced: trials.some(targetIsAlternate), predecessors: [], arms: [arm],
      captures: captures.map(({ name }) => name), processErrors, browsers, trials,
    };
    writeFileSync(`${framesPath}.tmp`, `${JSON.stringify(header, null, 2)}\n`);
    renameSync(`${framesPath}.tmp`, framesPath);
  };
  const ensureRunning = () => {
    if (stopped || performance.now() >= deadline) throw new DeadlineReached();
  };
  const save = (subdirectory: string, hash: string, extension: string, data: Buffer | string) => {
    ensureRunning();
    const path = join(directory, arm, subdirectory, `${hash}.${extension}`);
    if (saved.has(path)) return;
    mkdirSync(join(directory, arm, subdirectory), { recursive: true });
    writeFileSync(path, data);
    saved.add(path);
  };
  const record = (capture: Capture, png: Buffer): Frame => {
    const hash = sha256(png);
    save(capture.name, hash, 'png', png);
    return { sha256: hash, golden: capture.golden.equals(png) };
  };
  const shoot = async (page: Page, { spec, viewport, name }: Capture, reload?: true) => {
    const { png, failure } = await captureStorybookFrame(page, spec, viewport.name, port, reload ? { reload } : undefined);
    if (failure !== undefined) throw new Error(`${name}: ${failure}`);
    if (png.length <= (spec.minBytes ?? 10 * 1024)) throw new Error(`${name}: screenshot below the minimum size`);
    return png;
  };
  const closeBrowser = async (browser: Browser) => {
    if (openBrowsers.delete(browser)) await browser.close();
  };
  const recordProcess = async (browser: Browser, info: BrowserInfo, row: Trial) => {
    const gpu = await readGpuInfo(browser);
    ensureRunning();
    Object.assign(info, gpu);
    let page: Page;
    try {
      page = await browser.newPage();
    } catch (error) {
      ensureRunning();
      processErrors.page ??= redactPaths(String(error));
      return;
    }
    for (const name of chromePages) {
      let text: string;
      try {
        text = await readChromePage(page, name);
      } catch (error) {
        ensureRunning();
        processErrors[name] ??= redactPaths(String(error));
        continue;
      }
      const hash = sha256(text);
      save('process', hash, 'txt', text);
      processHashes[name].add(hash);
      row.process[name] = hash;
    }
  };
  checkpoint();

  try {
    if (!Number.isSafeInteger(budgetMs) || budgetMs < 1 || budgetMs > defaultBudgetMs) throw new Error(`VISUAL_AB_BUDGET_MS must be an integer from 1 through ${String(defaultBudgetMs)}`);
    const machine = await readMachineInfo(Math.max(1, Math.min(10_000, Math.floor(deadline - performance.now()))));
    writeFileSync(join(directory, 'machine.json'), `${JSON.stringify(machine, null, 2)}\n`);
    const [firstSpec, loginSpec] = desktop.specs;
    const targetSpec = mobile.specs.find((spec) => spec.name === target);
    if (desktop.viewport.name !== 'desktop' || mobile.viewport.name !== 'mobile' ||
      !firstSpec || loginSpec?.name !== loginTenant || !targetSpec ||
      [firstSpec, loginSpec, targetSpec].some((spec) => spec.isolateCapture)) {
      throw new Error('Expected two shared public desktop captures and one shared public mobile target');
    }
    const firstCapture = loadCapture(firstSpec, desktop.viewport);
    const loginCapture = loadCapture(loginSpec, desktop.viewport);
    const targetCapture = loadCapture(targetSpec, mobile.viewport);
    captures = [firstCapture, loginCapture, targetCapture];
    loginName = loginCapture.name;
    targetName = targetCapture.name;
    goldenSha256 = sha256(targetCapture.golden);
    checkpoint();

    const takeTrial = async (row: Trial) => {
      const browser = await launchStorybookBrowser();
      openBrowsers.add(browser);
      try {
        ensureRunning();
        const info: BrowserInfo = { id: browsers.length + 1, arm, version: browser.version() };
        browsers.push(info);
        row.browserId = info.id;
        const { context: desktopContext, page: desktopPage } = await createVisualCapture(browser, desktop.viewport);
        const firstPng = await shoot(desktopPage, firstCapture);
        const launchToFirstScreenshotMs = offsetMs() - row.offsetMs;
        row.frames[firstCapture.name] = { first: record(firstCapture, firstPng) };
        row.launchToFirstScreenshotMs = launchToFirstScreenshotMs;
        const loginFrames: Frames = { first: record(loginCapture, await shoot(desktopPage, loginCapture)) };
        row.frames[loginCapture.name] = loginFrames;
        if (!loginFrames.first.golden) loginFrames.second = record(loginCapture, await screenshotStorybookFrame(desktopPage, loginSpec));
        await desktopContext.close();

        const { context: mobileContext, page: mobilePage } = await createVisualCapture(browser, mobile.viewport);
        const targetFrames: Frames = { first: record(targetCapture, await shoot(mobilePage, targetCapture)) };
        row.frames[targetCapture.name] = targetFrames;
        if (!targetFrames.first.golden) {
          targetFrames.second = record(targetCapture, await screenshotStorybookFrame(mobilePage, targetSpec));
          targetFrames.repaint = record(targetCapture, await screenshotAfterRepaint(mobilePage, targetSpec));
          targetFrames.reload = record(targetCapture, await shoot(mobilePage, targetCapture, true));
        }
        await mobileContext.close();
        await recordProcess(browser, info, row);
      } finally {
        await closeBrowser(browser);
      }
    };

    for (let trial = 1; performance.now() < deadline; trial++) {
      const row: Trial = { arm, trial, offsetMs: offsetMs(), milliseconds: 0, frames: {}, process: {} };
      try {
        inFlight = takeTrial(row);
        await within(inFlight, deadline - performance.now());
        row.status = 'completed';
      } catch (error) {
        stopped = true;
        if (!(error instanceof DeadlineReached)) {
          row.status = 'failed';
          row.failure = redactPaths(String(error));
          throw error;
        }
        row.status = 'cut';
        break;
      } finally {
        row.milliseconds = offsetMs() - row.offsetMs;
        trials.push(row);
        checkpoint();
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
    let shutdownTimedOut = false;
    try {
      const closing = [...openBrowsers].map(closeBrowser);
      await within(Promise.allSettled([...closing, inFlight]), shutdownBudgetMs);
    } catch {
      shutdownTimedOut = true;
      console.error('visual-capture-ab: browser shutdown exceeded its deadline; frames.json was saved');
    }
    console.table(captures.map(({ name }) => {
      const frames = trials.flatMap((row) => {
        const captured = row.frames[name];
        return captured ? Object.values<Frame>(captured) : [];
      });
      const golden = frames.filter((frame) => frame.golden).length;
      return { capture: name, golden, nonGolden: frames.length - golden };
    }));
    console.log(`visual-capture-ab: distinct chrome://gpu texts ${processHashes.gpu.size}, chrome://version texts ${processHashes.version.size}`);
    const loginNonGolden = trials.filter(loginIsNonGolden).length;
    const targetAlternate = trials.filter(targetIsAlternate).length;
    const both = trials.filter((row) => loginIsNonGolden(row) && targetIsAlternate(row)).length;
    console.log(`visual-capture-ab: ${arm} launches ${browsers.length}, ${loginTenant} non-golden ${loginNonGolden}, target ${knownAlternativePrefix} ${targetAlternate}, both ${both}`);
    if (shutdownTimedOut) process.exit(outcome === 'failed' ? 1 : 0);
  }
};
