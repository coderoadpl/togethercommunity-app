import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, extname, join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { z } from 'zod';
import { createVisualCapture, pinMonospaceFont, rasterizeFullDocument, settlePage, waitForPaint, waitForVisibleFramePaints } from './visual-browser-setup.js';
import { captureDiagnosticFields, requireSuccessfulPlay } from './storybook-capture-diagnostics.js';
import { captureScreenshot } from './storybook-clip-capture.js';
import { componentScreenNames, componentScreens, componentStoryId } from './storybook-component-screens.js';
import { pageScreens, pageStoryId, serverHtmlScreenNames } from './storybook-page-screens.js';
import { assertRasterPinActive, parseRasterizationFacts, rasterPinSwitch, type RasterizationFacts } from './storybook-raster-pin.js';
import { SCREENS, VIEWPORTS, includesViewport, type ScreenSpec } from './visual-screen-inventory.js';
import { comparePng } from './visual-png-compare.js';
import { createVisualReviewCheckpoint } from './storybook-visual-review-status.js';

const readRasterizationFacts = async (browser: Browser) => {
  const session = await browser.newBrowserCDPSession();
  try {
    const { gpu } = await session.send('SystemInfo.getInfo');
    return parseRasterizationFacts(gpu);
  } finally {
    await session.detach().catch(() => undefined);
  }
};

const updateMode = process.argv.includes('--update');
const goldenAuthoringPlatform = 'darwin';
if (updateMode && process.platform !== goldenAuthoringPlatform) throw new Error(`Baseline authoring requires ${goldenAuthoringPlatform}; current platform is ${process.platform}.`);
const args = process.argv.slice(2).filter((argument) => argument !== '--update');
const output = resolve(args[0] ?? 'out/visual');
const shots = join(output, 'current');
const diffs = join(output, 'diff');
mkdirSync(shots, { recursive: true });
mkdirSync(diffs, { recursive: true });
const review = !updateMode && args.length === 0 && process.env['VISUAL_REVIEW_CAPTURE'] === 'true'
  ? createVisualReviewCheckpoint(output, () => {
      const serverScreens = [...serverHtmlScreenNames].map((name) => {
        const screen = SCREENS.find((entry) => entry.name === name);
        if (!screen) throw new Error('Review inventory unavailable');
        return screen;
      });
      return [...pageScreens, ...componentScreens, ...serverScreens].flatMap((spec) => VIEWPORTS
        .filter((viewport) => includesViewport(spec, viewport))
        .map((viewport) => `${spec.name}--shadcn--${viewport.name}.png`));
    })
  : undefined;
const updates: { baseline: string; current: string }[] = [];
const root = resolve('storybook-static');
const mime: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const server = createServer((req, res) => {
  void (async () => {
    const path = resolve(root, `.${new URL(req.url ?? '/', 'http://localhost').pathname}`);
    if (!path.startsWith(`${root}/`)) { res.writeHead(404).end(); return; }
    try {
      await stat(path);
      res.setHeader('Content-Type', mime[extname(path)] ?? 'application/octet-stream');
      res.end(await readFile(path));
    } catch { res.writeHead(404).end(); }
  })();
});
await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
const address = server.address();
if (address === null || typeof address === 'string') throw new Error('Missing static server port');
const executablePath = process.env['PLAYWRIGHT_CHROME_EXECUTABLE_PATH'];
const browser = await chromium.launch({
  headless: true,
  args: [rasterPinSwitch],
  ...(executablePath ? { executablePath } : { channel: 'chrome' }),
}).catch((error: unknown) => { server.close(); throw error; });
const browserVersion = browser.version();
const measurements: unknown[] = [];
const startedAt = Date.now();
let rasterizationFacts: RasterizationFacts | undefined;
const writeMeasurements = () => writeFileSync(join(output, 'measurements.json'), JSON.stringify({
  browserVersion, ...rasterizationFacts, milliseconds: Date.now() - startedAt, measurements,
}, null, 2));
review?.preflight('raster-pin');
try {
  rasterizationFacts = await readRasterizationFacts(browser);
  assertRasterPinActive(rasterizationFacts);
  review?.preflight('coverage-inventory');
  const captureScreens: readonly ScreenSpec[] = [...pageScreens, ...componentScreens, ...[...serverHtmlScreenNames].map((name) => {
    const screen = SCREENS.find((entry) => entry.name === name);
    if (!screen) throw new Error(`Missing server HTML screen ${name}`);
    return {
      ...screen,
      ready: async (page) => {
        await page.frameLocator('iframe').getByTestId(name).waitFor({ timeout: 20000 });
      },
      settled: async (page) => {
        await page.frameLocator('iframe').locator('body').evaluate(async () => { await document.fonts.ready; });
      },
    } satisfies ScreenSpec;
  })];
  review?.preflight('storybook-index');
  const index = z.object({ entries: z.record(z.object({ type: z.string() })) }).parse(JSON.parse(await readFile(join(root, 'index.json'), 'utf8')));
  review?.preflight('golden-inventory');
  const goldens = await readdir(resolve('tasks/visual-goldens'));
  const expectedGoldens = new Set<string>();
  for (const spec of captureScreens) {
    for (const viewport of VIEWPORTS.filter((viewport) => includesViewport(spec, viewport))) {
      const id = componentStoryId(spec.name) ?? pageStoryId(spec.name, viewport.name);
      const file = `${spec.name}--shadcn--${viewport.name}.png`;
      if (index.entries[id]?.type !== 'story') {
        review?.preflight('missing-story', file);
        throw new Error(`Missing story ${id} for ${spec.name} at ${viewport.name}`);
      }
      if (expectedGoldens.has(file)) {
        review?.preflight('duplicate-mapping', file);
        throw new Error(`Duplicate golden mapping: ${file}`);
      }
      expectedGoldens.add(file);
      if (!updateMode) {
        try { await stat(resolve('tasks/visual-goldens', file)); }
        catch (error) {
          review?.preflight(error instanceof Error && 'code' in error && error.code === 'ENOENT' ? 'golden-missing' : 'golden-unreadable', file);
          throw error;
        }
      }
    }
  }
  const skipped = goldens.filter((file) => file.endsWith('.png') && !expectedGoldens.has(file));
  if (skipped.length > 0) {
    review?.uncovered(skipped);
    throw new Error(`Uncovered goldens: ${skipped.join(', ')}`);
  }
  const selected = args[1]?.split(',') ?? captureScreens.map((entry) => entry.name);
  review?.preflight('selection-check');
  for (const name of selected) {
    if (!captureScreens.some((entry) => entry.name === name)) throw new Error(`Unknown page screen ${name}`);
  }
  // Match the authoring order and page reuse to preserve rounded-shadow paint caches.
  const captureOrder = (name: string): number => {
    const componentIndex = componentScreens.findIndex((entry) => entry.name === name);
    return componentIndex === -1 ? SCREENS.findIndex((entry) => entry.name === name) : SCREENS.length + componentIndex;
  };
  for (const viewport of VIEWPORTS) {
    for (const auth of ['public', 'member', 'member-free', 'creator'] as const) {
      const specs = captureScreens.filter((entry) => selected.includes(entry.name) && entry.auth === auth && includesViewport(entry, viewport))
        .sort((left, right) => captureOrder(left.name) - captureOrder(right.name));
      if (specs.length === 0) continue;
      const mode = 'light';
      const createCapture = async () => {
        const { context, page } = await createVisualCapture(browser, viewport);
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        return { context, page, errors };
      };
      review?.capture();
      const sharedCapture = await createCapture();
      for (const spec of specs) {
        const screen = spec.name;
        const file = `${screen}--shadcn--${viewport.name}`;
        review?.capture(`${file}.png`);
        const capture = spec.isolateCapture ? await createCapture() : sharedCapture;
        const { page, errors } = capture;
        const id = componentStoryId(screen) ?? pageStoryId(screen, viewport.name);
        errors.length = 0;
        const captureStartedAt = Date.now();
        let failure: string | undefined;
        const unconfirmedFramePaints: string[] = [];
        try {
          const host = spec.host ?? `${spec.tenantSlug ?? 'studio'}.localhost`;
          await page.goto(`http://${host}:${address.port}/iframe.html?id=${id}&viewMode=story`, { waitUntil: 'load' });
          // A document-sized screenshot always ends in Chrome's own monospace font, so full-page goldens need no pin.
          if (!spec.fullPage) await page.evaluate(pinMonospaceFont);
          await requireSuccessfulPlay(page, id);
          await spec.ready(page);
          if (!serverHtmlScreenNames.has(screen) && !componentScreenNames.has(screen)) await page.waitForFunction(() => document.documentElement.dataset['fixtureReady'] === 'true');
          await settlePage(page, {
            waitForNetworkIdle: spec.waitForNetworkIdle ?? true,
            fullPage: spec.fullPage ?? false,
            onUnconfirmedFramePaint: (url) => { unconfirmedFramePaints.push(url); },
          });
          if (spec.settled) {
            await spec.settled(page);
            await waitForVisibleFramePaints(page);
            await waitForPaint(page);
          }
          if (spec.fullPage) await rasterizeFullDocument(page);
        } catch (error) { failure = String(error); }
        await captureScreenshot(page, { path: join(shots, `${file}.png`), fullPage: spec.fullPage ?? false, mask: spec.mask?.(page) ?? [], beforeShot: async () => { if (failure === undefined) await spec.beforeShot?.(page); } })
          .catch((error: unknown) => { throw new Error([file, failure, String(error)].filter(Boolean).join(': '), { cause: error }); });
        const size = (await stat(join(shots, `${file}.png`))).size;
        const minBytes = spec.minBytes ?? 10 * 1024;
        if (size <= minBytes) failure = [failure, `${file} is only ${size} bytes (expected > ${minBytes})`].filter(Boolean).join('; ');
        const baseline = resolve(`tasks/visual-goldens/${screen}--shadcn--${viewport.name}.png`);
        const diff = join(diffs, `${file}.png`);
        let countedPixels: number | undefined;
        review?.compare(`${file}.png`);
        const comparison = comparePng({ onCompared: (pixels) => { countedPixels = pixels; }, file, baselinePath: baseline, currentPath: join(shots, `${file}.png`), diffPath: diff, missingBaselineReason: 'Missing golden' });
        review?.compared(`${file}.png`, comparison === null ? 'pass' : countedPixels !== undefined ? 'changed' : comparison.reason === 'Missing golden' ? 'golden-missing' : 'size-mismatch', countedPixels);
        const hasBaseline = await stat(baseline).then(() => true, () => false);
        const diagnostics = await page.evaluate(() => ({ calls: document.documentElement.dataset['fixtureCalls'], missing: document.documentElement.dataset['fixtureErrors'], pending: document.documentElement.dataset['fixturePending'], fetching: document.documentElement.dataset['fixtureFetching'], text: document.body.innerText.slice(0, 2000) }));
        const diagnosticFields = captureDiagnosticFields({ fixtureErrors: diagnostics.missing, text: diagnostics.text, pageErrors: errors });
        if (failure && diagnostics.fetching !== undefined) failure += `; fetching queries: ${diagnostics.fetching}; held calls: ${diagnostics.pending ?? '[]'}`;
        if ((!updateMode && comparison !== null) || failure || diagnosticFields.failsGate) process.exitCode = 1;
        const fixtureFailed = Boolean(failure) || diagnosticFields.failsGate;
        if (fixtureFailed) review?.fixture(`${file}.png`, true);
        const byteIdentical = hasBaseline && (await readFile(baseline)).equals(await readFile(join(shots, `${file}.png`)));
        if (updateMode && !byteIdentical) updates.push({ baseline, current: join(shots, `${file}.png`) });
        const fixturePath = componentScreenNames.has(screen) ? null : resolve(`apps/web/src/stories/fixtures/${spec.fixtureName ?? screen}.json`);
        const fixtureSha256 = fixturePath === null ? null : createHash('sha256').update(await readFile(fixturePath)).digest('hex');
        const result = { fixturePath, fixtureSha256, baseline, file, id, mode, viewport, milliseconds: Date.now() - captureStartedAt, comparison: comparison?.reason ?? `${String(countedPixels)} px differ`, countedPixels, byteIdentical, failure, missingFixtureCalls: diagnosticFields.missingFixtureCalls, fixtureExpectationIssues: diagnosticFields.fixtureExpectationIssues, unreadableFixtureDiagnostics: diagnosticFields.unreadableFixtureDiagnostics, errorBoundaryRendered: diagnosticFields.errorBoundaryRendered, pageErrors: diagnosticFields.pageErrors, unconfirmedFramePaints, diagnostics };
        if (spec.isolateCapture) await capture.context.close();
        measurements.push(result);
        writeMeasurements();
        if (!fixtureFailed) review?.fixture(`${file}.png`, false);
        console.log(`${file}: ${result.comparison}; byte-identical=${byteIdentical}${failure ? `; ${failure}` : ''}${diagnosticFields.logSuffix}`);
      }
      review?.capture();
      await sharedCapture.context.close();
    }
  }
  if (updateMode && process.exitCode !== 1) {
    for (const update of updates) copyFileSync(update.current, update.baseline);
    console.log(`visual:update: ${updates.length} changed baselines written`);
  }
} catch (error) {
  process.exitCode = 1;
  throw error;
} finally {
  writeMeasurements();
  try {
    await browser.close();
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
  console.log(`storybook-capture: ${process.exitCode === 1 ? 'FAIL' : 'PASS'} — ${measurements.length} captures compared with committed goldens`);
}
review?.complete();
