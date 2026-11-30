import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Browser, Page } from 'playwright-core';
import { captureStorybookFrame, launchStorybookBrowser, screenshotStorybookFrame } from './storybook-capture-frame.js';
import { componentStoryId } from './storybook-component-screens.js';
import { createVisualCapture, rasterizeFullDocument, settlePage, waitForPaint } from './visual-browser-setup.js';
import type { ScreenSpec, VIEWPORTS } from './visual-screen-inventory.js';

const target = 'sales-link-offer-light-mobile';
const loginTenant = 'login-tenant';
const knownAlternativeSha256 = '22f4c78c8d1386e543542d671412815525f62479be87e8c37c9a7f2ee8b2bec2';
const arm = 'settle-trace';
const defaultBudgetMs = 825_000;
const shutdownBudgetMs = 10_000;
const maxRegularPagesPerLaunch = 4;
const trialTargetMs = 14_000;
const browserCloseReserveMs = 500;
const earlyFramesPerLaunch = 6;
const earlyPngLimit = 12;
const eventLimit = 400;
const goldenEventWindowMs = 1500;
const points = [[346, 1074], [346, 1123], [35, 1281], [70, 1316]];

export const settleTracePageSource = {
  init: `(() => {
    if (window !== window.top) return;
    const limit = ${String(eventLimit)};
    const events = [];
    let total = 0;
    const now = performance.now.bind(performance);
    const describe = (element) => {
      if (!(element instanceof Element)) return { tag: '#document', id: '', class: '', rect: null };
      const { left, top, width, height } = element.getBoundingClientRect();
      return {
        tag: element.tagName.toLowerCase(), id: element.id, class: (element.getAttribute('class') || '').slice(0, 80),
        rect: [left + window.scrollX, top + window.scrollY, width, height].map(Math.round),
      };
    };
    const push = (type, ms, element, details = {}) => {
      events[total % limit] = { index: total, type, ms, element: describe(element), ...details };
      total++;
    };
    for (const type of ['transitionrun', 'transitionstart', 'transitionend', 'transitioncancel', 'animationstart', 'animationend', 'animationcancel']) {
      document.addEventListener(type, (event) => push(type, now(), event.target, type.startsWith('transition')
        ? { propertyName: event.propertyName }
        : { animationName: event.animationName }), true);
    }
    for (const type of ['load', 'error']) {
      document.addEventListener(type, (event) => {
        if (event.target instanceof HTMLImageElement) push(type, now(), event.target, { src: event.target.currentSrc.slice(-60) });
      }, true);
    }
    document.fonts.addEventListener('loadingdone', () => push('fonts:loadingdone', now(), document.documentElement));
    window.addEventListener('visual:paint-request', () => push('paint:request', now(), document.documentElement));
    window.addEventListener('visual:paint-ready', () => push('paint:ready', now(), document.documentElement));
    const truncate = (value) => value === null ? null : value.slice(0, 80);
    const record = (records) => {
      if (records.length === 0) return;
      const ms = now();
      const skip = Math.max(0, records.length - limit);
      const nextByTarget = new Map();
      const details = [];
      for (let index = records.length - 1; index >= skip; index--) {
        const { type, target, attributeName, attributeNamespace, oldValue, addedNodes, removedNodes } = records[index];
        if (type === 'attributes') {
          if (!nextByTarget.has(target)) nextByTarget.set(target, new Map());
          const next = nextByTarget.get(target);
          const key = JSON.stringify([attributeNamespace, attributeName]);
          const newValue = next.has(key) ? next.get(key) : target.getAttributeNS(attributeNamespace, attributeName);
          next.set(key, oldValue);
          details.push({ attribute: attributeName.slice(0, 80), oldValue: truncate(oldValue), newValue: truncate(newValue) });
        } else {
          details.push({ added: addedNodes.length, removed: removedNodes.length });
        }
      }
      total += skip;
      for (let index = skip; index < records.length; index++) {
        push(records[index].type, ms, records[index].target, details.pop());
      }
    };
    const observer = new MutationObserver(record);
    observer.observe(document, { subtree: true, attributes: true, attributeOldValue: true, childList: true });
    const stats = () => ({ ms: now(), eventLogLength: events.length, dropped: total - events.length });
    window.__visualSettleTrace = {
      snapshot: () => {
        record(observer.takeRecords());
        const animations = document.getAnimations().map((animation) => ({
          kind: animation.constructor.name,
          name: animation.transitionProperty ?? animation.animationName ?? null,
          playState: animation.playState,
          currentTime: typeof animation.currentTime === 'number' ? animation.currentTime : animation.currentTime?.toString() ?? null,
          element: describe(animation.effect?.target),
        }));
        return {
          ...stats(), animations, fontsStatus: document.fonts.status,
          incompleteImages: Array.from(document.images).filter((image) => !image.complete).length,
          readyState: document.readyState,
        };
      },
      readEvents: () => {
        record(observer.takeRecords());
        const start = total - events.length;
        return Array.from({ length: events.length }, (_, index) => events[(start + index) % limit]);
      },
      stats: () => {
        record(observer.takeRecords());
        return stats();
      },
    };
  })()`,
  snapshot: 'window.__visualSettleTrace.snapshot()',
  snapshotWithEvents: '({ snapshot: window.__visualSettleTrace.snapshot(), events: window.__visualSettleTrace.readEvents() })',
  readEvents: 'window.__visualSettleTrace.readEvents()',
  stats: 'window.__visualSettleTrace.stats()',
  bodyReady: 'Boolean(document.body)',
  repaint: "document.documentElement.style.transform = 'translateZ(0)'",
  undoRepaint: "document.documentElement.style.removeProperty('transform')",
  elementChains: `(() => {
    const properties = ['transition-property', 'transition-duration', 'animation-name', 'transform', 'opacity', 'will-change', 'color', 'border-radius', 'visibility'];
    const { scrollX, scrollY } = window;
    try {
      return ${JSON.stringify(points)}.map(([x, y]) => {
        window.scrollTo({ left: Math.max(0, x - Math.floor(window.innerWidth / 2)), top: Math.max(0, y - Math.floor(window.innerHeight / 2)), behavior: 'instant' });
        const chain = [];
        for (let element = document.elementFromPoint(x - window.scrollX, y - window.scrollY); element; element = element.parentElement) {
          const computed = getComputedStyle(element);
          chain.push({
            tag: element.tagName.toLowerCase(), id: element.id, class: (element.getAttribute('class') || '').slice(0, 120),
            styles: Object.fromEntries(properties.map((property) => [property, computed.getPropertyValue(property)])),
          });
          if (element === document.body) break;
        }
        return { x, y, chain };
      });
    } finally {
      window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
    }
  })()`,
};

type Viewport = typeof VIEWPORTS[number];
type Group = { viewport: Viewport; specs: readonly ScreenSpec[] };
type Capture = { name: string; spec: ScreenSpec; viewport: Viewport; golden: Buffer };
type ElementDescriptor = { tag: string; id: string; class: string; rect: [number, number, number, number] | null };
type TraceEvent = { index: number; type: string; ms: number; element: ElementDescriptor } & (
  { propertyName: string } | { animationName: string } | { src: string } | { attribute: string; oldValue: string | null; newValue: string | null } |
  { added: number; removed: number } | Record<never, never>
);
type TraceStats = { ms: number; eventLogLength: number; dropped: number };
type Snapshot = TraceStats & {
  animations: { kind: string; name: string | null; playState: string; currentTime: number | string | null; element: ElementDescriptor }[];
  fontsStatus: string;
  incompleteImages: number;
  readyState: string;
};
type ShotTimes = { screenshotStartMs: number; screenshotEndMs: number };
type ReadyTimes = { navigationStartMs: number; navigationEndMs: number; readyEndMs: number };
type FirstTimes = ReadyTimes & ShotTimes & {
  settleEndMs: number;
  screenSettledEndMs: number | undefined;
  screenPaintEndMs: number | undefined;
  rasterizeEndMs: number | undefined;
};
type Frame = { pageIndex: number; sha256: string; golden: boolean; knownAlternative: boolean };
type FirstFrame = Frame & { times?: FirstTimes; before?: Snapshot; after?: Snapshot; events?: TraceEvent[] };
type SecondFrame = Frame & { times?: ShotTimes; before?: Snapshot; betweenFirstAndSecond?: TraceEvent[]; betweenEventsLost?: number };
type Frames = { first: FirstFrame; second?: SecondFrame; repaint?: Frame; reload?: Frame };
type EarlyFrame = Frame & { times: ShotTimes; trace: TraceStats };
type EarlySeries = { pageIndex: number; times: ReadyTimes; frames: EarlyFrame[] };
type ElementChains = { x: number; y: number; chain: { tag: string; id: string; class: string; styles: Record<string, string> }[] }[];
interface BrowserInfo {
  id: number;
  arm: typeof arm;
  version: string;
  gpu?: { devices: unknown; featureStatus: unknown; driverBugWorkarounds: unknown };
  gpuError?: string;
}
interface Trial {
  arm: typeof arm;
  trial: number;
  offsetMs: number;
  milliseconds: number;
  launchToFirstScreenshotMs?: number;
  browserId?: number;
  frames: Partial<Record<string, Frames[]>>;
  earlySeries?: EarlySeries;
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

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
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

const readGpuInfo = async (browser: Browser): Promise<Pick<BrowserInfo, 'gpu' | 'gpuError'>> => {
  try {
    const session = await browser.newBrowserCDPSession();
    try {
      const { gpu: { devices, featureStatus, driverBugWorkarounds } } = await session.send('SystemInfo.getInfo');
      return { gpu: { devices, featureStatus, driverBugWorkarounds } };
    } finally {
      await session.detach();
    }
  } catch (error) {
    return { gpuError: redactPaths(String(error)) };
  }
};

const loadCapture = (spec: ScreenSpec, viewport: Viewport): Capture => {
  const name = `${spec.name}--shadcn--${viewport.name}`;
  return { name, spec, viewport, golden: readFileSync(resolve('tasks/visual-goldens', `${name}.png`)) };
};

const screenshotAfterRepaint = async (page: Page, spec: ScreenSpec) => {
  await page.evaluate(settleTracePageSource.repaint);
  try {
    await waitForPaint(page);
    return await screenshotStorybookFrame(page, spec);
  } finally {
    await page.evaluate(settleTracePageSource.undoRepaint);
  }
};

const validateSize = (capture: Capture, png: Buffer) => {
  if (png.length <= (capture.spec.minBytes ?? 10 * 1024)) throw new Error(`${capture.name}: screenshot below the minimum size`);
};

const shoot = async (page: Page, capture: Capture, port: number, reload?: true) => {
  const { png, failure } = await captureStorybookFrame(page, capture.spec, capture.viewport.name, port, reload ? { reload } : undefined);
  if (failure !== undefined) throw new Error(`${capture.name}: ${failure}`);
  validateSize(capture, png);
  return png;
};

const navigateTarget = async (page: Page, spec: ScreenSpec, url: string, offset: () => number, early: boolean): Promise<ReadyTimes> => {
  const navigationStartMs = offset();
  await page.goto(url, { waitUntil: early ? 'commit' : 'load' });
  const navigationEndMs = offset();
  if (early) await page.waitForFunction(settleTracePageSource.bodyReady);
  await spec.ready(page);
  return { navigationStartMs, navigationEndMs, readyEndMs: offset() };
};

const settleTarget = async (page: Page, spec: ScreenSpec, offset: () => number) => {
  await settlePage(page, spec.waitForNetworkIdle ?? true);
  const settleEndMs = offset();
  let screenSettledEndMs: number | undefined;
  let screenPaintEndMs: number | undefined;
  let rasterizeEndMs: number | undefined;
  if (spec.settled) {
    await spec.settled(page);
    screenSettledEndMs = offset();
    await waitForPaint(page);
    screenPaintEndMs = offset();
  }
  if (spec.fullPage) {
    await rasterizeFullDocument(page);
    rasterizeEndMs = offset();
  }
  return { settleEndMs, screenSettledEndMs, screenPaintEndMs, rasterizeEndMs };
};

const timedScreenshot = async (page: Page, spec: ScreenSpec, offset: () => number) => {
  const screenshotStartMs = offset();
  const png = await screenshotStorybookFrame(page, spec);
  return { png, times: { screenshotStartMs, screenshotEndMs: offset() } };
};

const eventCursor = ({ eventLogLength, dropped }: TraceStats) => eventLogLength + dropped;

export const eventsBetween = (start: TraceStats, end: TraceStats, events: TraceEvent[]) => {
  const lo = eventCursor(start);
  const hi = eventCursor(end);
  const betweenFirstAndSecond = events.filter(({ index }) => index >= lo && index < hi);
  return { betweenFirstAndSecond, betweenEventsLost: hi - lo - betweenFirstAndSecond.length };
};

export const runCaptureAb = async (output: string, port: number, { desktop, mobile }: { desktop: Group; mobile: Group }): Promise<void> => {
  const directory = join(output, 'frame-diagnostic');
  const framesPath = join(directory, 'frames.json');
  const pngDirectory = join(directory, arm);
  mkdirSync(pngDirectory, { recursive: true });
  const startedAt = performance.now();
  const budgetMs = Number(process.env['VISUAL_AB_BUDGET_MS'] ?? defaultBudgetMs);
  const deadline = startedAt + budgetMs;
  const offsetMs = () => Math.round(performance.now() - startedAt);
  const browsers: BrowserInfo[] = [];
  const trials: Trial[] = [];
  const openBrowsers = new Set<Browser>();
  const saved = new Set<string>();
  let earlyPngsSaved = 0;
  let captures: Capture[] = [];
  let goldenSha256: string | undefined;
  let targetName: string | undefined;
  let loginName: string | undefined;
  let elementChains: { trial: number; pageIndex: number; points: ElementChains } | undefined;
  let outcome: 'running' | 'budget-ended' | 'failed' = 'running';
  let failure: string | undefined;
  let stopped = false;
  let inFlight: Promise<void> | undefined;
  const targetFrames = (row: Trial) => targetName === undefined ? [] : row.frames[targetName] ?? [];
  const targetIsAlternate = (row: Trial) => targetFrames(row).some(({ first }) => first.knownAlternative);
  const loginIsNonGolden = (row: Trial) => loginName !== undefined && row.frames[loginName]?.[0]?.first.golden === false;
  const checkpoint = () => {
    const header = {
      target, viewport: mobile.viewport, budgetMs, elapsedMs: offsetMs(), outcome, failure, goldenSha256,
      knownAlternativeSha256, controlReproduced: trials.some(targetIsAlternate), arms: [arm], captures: captures.map(({ name }) => name),
      tracePolicy: { maxRegularPagesPerLaunch, trialTargetMs, earlyFramesPerLaunch, earlyPngLimit, eventLimit, goldenEventWindowMs,
        events: 'Newest events retained; golden first frames keep only the final 1500 ms before the shot and the events through the immediate post-shot snapshot.',
        clocks: 'Frame times are trial-relative; trace timestamps are document-relative. Event rects are page pixels [left, top, width, height].',
      },
      earlyPngsSaved, elementChains, browsers, trials,
    };
    writeFileSync(`${framesPath}.tmp`, `${JSON.stringify(header, null, 2)}\n`);
    renameSync(`${framesPath}.tmp`, framesPath);
  };
  const ensureRunning = () => {
    if (stopped || performance.now() >= deadline) throw new DeadlineReached();
  };
  const record = (capture: Capture, pageIndex: number, png: Buffer, early = false): Frame => {
    ensureRunning();
    const hash = sha256(png);
    if (!saved.has(hash) && (!early || earlyPngsSaved < earlyPngLimit)) {
      writeFileSync(join(pngDirectory, `${hash}.png`), png);
      saved.add(hash);
      if (early) earlyPngsSaved++;
    }
    return { pageIndex, sha256: hash, golden: capture.golden.equals(png), knownAlternative: hash === knownAlternativeSha256 };
  };
  const closeBrowser = async (browser: Browser) => {
    if (openBrowsers.delete(browser)) await browser.close();
  };
  const withMobilePage = async (browser: Browser, take: (page: Page) => Promise<void>) => {
    ensureRunning();
    const { context, page } = await createVisualCapture(browser, mobile.viewport);
    try {
      await page.addInitScript(settleTracePageSource.init);
      await take(page);
    } finally {
      await context.close();
    }
  };
  checkpoint();

  try {
    if (!Number.isSafeInteger(budgetMs) || budgetMs < 1 || budgetMs > defaultBudgetMs) throw new Error(`VISUAL_AB_BUDGET_MS must be an integer from 1 through ${String(defaultBudgetMs)}`);
    const machine = await readMachineInfo(Math.max(1, Math.min(10_000, Math.floor(deadline - performance.now()))));
    writeFileSync(join(directory, 'machine.json'), `${JSON.stringify(machine, null, 2)}\n`);
    const [firstSpec, loginSpec] = desktop.specs;
    const targetSpec = mobile.specs.find((spec) => spec.name === target);
    const storyId = componentStoryId(target);
    if (desktop.viewport.name !== 'desktop' || mobile.viewport.name !== 'mobile' ||
      !firstSpec || loginSpec?.name !== loginTenant || !targetSpec || storyId === undefined ||
      [firstSpec, loginSpec, targetSpec].some((spec) => spec.isolateCapture)) {
      throw new Error('Expected two shared public desktop captures and one shared public mobile component story');
    }
    const host = targetSpec.host ?? `${targetSpec.tenantSlug ?? 'studio'}.localhost`;
    const targetUrl = `http://${host}:${port}/iframe.html?id=${storyId}&viewMode=story`;
    const firstCapture = loadCapture(firstSpec, desktop.viewport);
    const loginCapture = loadCapture(loginSpec, desktop.viewport);
    const targetCapture = loadCapture(targetSpec, mobile.viewport);
    captures = [firstCapture, loginCapture, targetCapture];
    loginName = loginCapture.name;
    targetName = targetCapture.name;
    goldenSha256 = sha256(targetCapture.golden);
    checkpoint();

    const takeTrial = async (row: Trial) => {
      const offset = () => offsetMs() - row.offsetMs;
      const browser = await launchStorybookBrowser();
      openBrowsers.add(browser);
      try {
        ensureRunning();
        const info: BrowserInfo = { id: browsers.length + 1, arm, version: browser.version() };
        browsers.push(info);
        row.browserId = info.id;
        const { context: desktopContext, page: desktopPage } = await createVisualCapture(browser, desktop.viewport);
        const firstPng = await shoot(desktopPage, firstCapture, port);
        row.launchToFirstScreenshotMs = offset();
        row.frames[firstCapture.name] = [{ first: record(firstCapture, 0, firstPng) }];
        const loginFrames: Frames = { first: record(loginCapture, 0, await shoot(desktopPage, loginCapture, port)) };
        row.frames[loginCapture.name] = [loginFrames];
        if (!loginFrames.first.golden) loginFrames.second = record(loginCapture, 0, await screenshotStorybookFrame(desktopPage, loginSpec));
        await desktopContext.close();

        const regularFrames: Frames[] = [];
        row.frames[targetCapture.name] = regularFrames;
        let longestRegularPageMs = 0;
        for (let pageIndex = 1; pageIndex <= maxRegularPagesPerLaunch; pageIndex++) {
          const pageStartedMs = offset();
          const earlyPageReserveMs = longestRegularPageMs;
          if (pageIndex > 1 && pageStartedMs + longestRegularPageMs + earlyPageReserveMs + browserCloseReserveMs > trialTargetMs) break;
          await withMobilePage(browser, async (page) => {
            const ready = await navigateTarget(page, targetSpec, targetUrl, offset, false);
            const settled = await settleTarget(page, targetSpec, offset);
            const before = await page.evaluate<Snapshot>(settleTracePageSource.snapshot);
            const first = await timedScreenshot(page, targetSpec, offset);
            const { snapshot: after, events } = await page.evaluate<{ snapshot: Snapshot; events: TraceEvent[] }>(settleTracePageSource.snapshotWithEvents);
            validateSize(targetCapture, first.png);
            const firstFrame = record(targetCapture, pageIndex, first.png);
            const frames: Frames = { first: {
              ...firstFrame, times: { ...ready, ...settled, ...first.times }, before, after,
              events: events.filter((event) => event.index < eventCursor(after) && (!firstFrame.golden || event.ms >= before.ms - goldenEventWindowMs)),
            } };
            regularFrames.push(frames);
            if (!firstFrame.golden) {
              const beforeSecond = await page.evaluate<Snapshot>(settleTracePageSource.snapshot);
              const second = await timedScreenshot(page, targetSpec, offset);
              frames.second = {
                ...record(targetCapture, pageIndex, second.png), times: second.times, before: beforeSecond,
                ...eventsBetween(after, beforeSecond, await page.evaluate<TraceEvent[]>(settleTracePageSource.readEvents)),
              };
              frames.repaint = record(targetCapture, pageIndex, await screenshotAfterRepaint(page, targetSpec));
              frames.reload = record(targetCapture, pageIndex, await shoot(page, targetCapture, port, true));
            }
            if (elementChains === undefined) {
              const points = await page.evaluate<ElementChains>(settleTracePageSource.elementChains);
              ensureRunning();
              elementChains = { trial: row.trial, pageIndex, points };
            }
          });
          longestRegularPageMs = Math.max(longestRegularPageMs, offset() - pageStartedMs);
        }

        await withMobilePage(browser, async (page) => {
          const pageIndex = regularFrames.length + 1;
          const times = await navigateTarget(page, targetSpec, targetUrl, offset, true);
          const series: EarlySeries = { pageIndex, times, frames: [] };
          row.earlySeries = series;
          for (let index = 0; index < earlyFramesPerLaunch; index++) {
            const { png, times: shotTimes } = await timedScreenshot(page, targetSpec, offset);
            const trace = await page.evaluate<TraceStats>(settleTracePageSource.stats);
            series.frames.push({ ...record(targetCapture, pageIndex, png, true), times: shotTimes, trace });
          }
        });
        const gpuInfo = await readGpuInfo(browser);
        ensureRunning();
        Object.assign(info, gpuInfo);
      } finally {
        await closeBrowser(browser);
      }
    };

    for (let trial = 1; performance.now() < deadline; trial++) {
      const row: Trial = { arm, trial, offsetMs: offsetMs(), milliseconds: 0, frames: {} };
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
    let regularCount = 0;
    console.table(captures.map(({ name }) => {
      const frames = trials.flatMap((row) => (row.frames[name] ?? []).flatMap((set) => Object.values<Frame>(set)));
      regularCount += frames.length;
      const golden = frames.filter((frame) => frame.golden).length;
      return { capture: name, golden, nonGolden: frames.length - golden };
    }));
    const loginNonGolden = trials.filter(loginIsNonGolden).length;
    const both = trials.filter((row) => loginIsNonGolden(row) && targetIsAlternate(row)).length;
    const firstAlternates = trials.flatMap(targetFrames).filter(({ first }) => first.knownAlternative).length;
    const earlyFrames = trials.flatMap((row) => row.earlySeries?.frames ?? []);
    const earlyAlternates = earlyFrames.filter(({ knownAlternative }) => knownAlternative).length;
    console.log(`visual-capture-ab: ${arm} launches ${browsers.length}, ${loginTenant} non-golden ${loginNonGolden}, both ${both}`);
    console.log(`visual-capture-ab: frames taken ${regularCount + earlyFrames.length} (early ${earlyFrames.length}), first frames that were the second image ${firstAlternates}, early-series frames that were the second image ${earlyAlternates}`);
    if (shutdownTimedOut) process.exit(outcome === 'failed' ? 1 : 0);
  }
};
