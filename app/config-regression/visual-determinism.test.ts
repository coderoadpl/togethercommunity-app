import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const harness = readFileSync(
  join(import.meta.dirname, '..', 'scripts', 'visual-screenshots.ts'),
  'utf8',
);
const browserSetup = readFileSync(
  join(import.meta.dirname, '..', 'scripts', 'visual-browser-setup.ts'),
  'utf8',
);
const storybookCapture = readFileSync(
  join(import.meta.dirname, '..', 'scripts', 'storybook-capture.ts'),
  'utf8',
);
const clipCapture = readFileSync(
  join(import.meta.dirname, '..', 'scripts', 'storybook-clip-capture.ts'),
  'utf8',
);
const requestPolicy = readFileSync(
  join(import.meta.dirname, '..', 'scripts', 'visual-request-policy.ts'),
  'utf8',
);
const comparator = readFileSync(
  join(import.meta.dirname, '..', 'scripts', 'visual-png-compare.ts'),
  'utf8',
);

describe('visual regression determinism', () => {
  it('pins browser rendering inputs', () => {
    expect(browserSetup).toContain("colorScheme: 'light'");
    expect(browserSetup).toContain("locale: 'pl-PL'");
    expect(browserSetup).toContain("timezoneId: 'UTC'");
    expect(browserSetup).toContain("reducedMotion: 'reduce'");
    expect(browserSetup).toContain('deviceScaleFactor: 1');
    expect(browserSetup).toContain('page.clock.setFixedTime(new Date(visualSeedTime))');
    for (const capture of [harness, storybookCapture]) {
      expect(capture).toContain('await createVisualCapture(browser, viewport');
      expect(capture).not.toContain('page.clock.setFixedTime');
      expect(capture).not.toContain('timezoneId:');
    }
    expect(harness).toContain("{ APP_COMMIT_SHA: '' }");
  });

  it('verifies the GPU raster pin before creating a golden capture', () => {
    expect(storybookCapture).toContain('args: [rasterPinSwitch],');
    expect(storybookCapture).toContain("await session.send('SystemInfo.getInfo')");
    const launch = storybookCapture.indexOf('await chromium.launch(');
    const check = storybookCapture.indexOf('\ntry {\n  rasterizationFacts = await readRasterizationFacts(browser);\n  assertRasterPinActive(rasterizationFacts);\n');
    const capture = storybookCapture.indexOf('await createVisualCapture(browser, viewport');
    expect(storybookCapture.match(/assertRasterPinActive\(/gu)).toHaveLength(1);
    expect(check).toBeGreaterThan(launch);
    expect(capture).toBeGreaterThan(check);
  });

  it('pins the native macOS date controls independently of JavaScript emulation', () => {
    const workflow = readFileSync(join(import.meta.dirname, '..', '..', '.github', 'workflows', 'ci.yml'), 'utf8');
    const nativeLocale = 'defaults write NSGlobalDomain AppleLocale -string en_PL';
    expect(workflow).toContain(nativeLocale);
    expect(workflow).toContain('defaults write NSGlobalDomain AppleLanguages -array en-PL');
    expect(workflow).toContain('defaults write NSGlobalDomain AppleICUForce24HourTime -bool true');
    expect(workflow.indexOf(nativeLocale)).toBeLessThan(workflow.indexOf('- run: pnpm run visual\n'));
  });

  it('settles the page before every capture', () => {
    for (const capture of [harness, storybookCapture]) {
      expect(capture).toContain("from './visual-browser-setup.js'");
      expect(capture).toContain('await settlePage(page');
    }
    expect(browserSetup).toContain('await applyChrome(context)');
    expect(browserSetup).toContain("Object.defineProperty(window, 'EventSource'");
    expect(browserSetup).toContain('await tracker.wait()');
    expect(browserSetup).toContain('networkIdleTrackers.get(page)');
    expect(browserSetup).toContain('const page = await context.newPage();\n  attachNetworkIdleTracker(page);');
    const screenInventory = readFileSync(join(import.meta.dirname, '..', 'scripts', 'visual-screen-inventory.ts'), 'utf8');
    for (const source of [browserSetup, storybookCapture, harness, screenInventory]) {
      expect(source).not.toMatch(/waitForLoadState\(\s*['"]networkidle['"]/);
    }
    expect(browserSetup).toContain('document.fonts.ready');
    expect(browserSetup).toContain('animation: none !important');
    expect(browserSetup).toContain('transition: none !important');
    expect(browserSetup).toContain('const nativeFrame = window.requestAnimationFrame.bind(window)');
    expect(browserSetup).toContain("window.addEventListener('visual:paint-request'");
    for (const capture of [harness, storybookCapture]) expect(capture).toContain('await waitForPaint(page)');
    expect(browserSetup).toContain('  await settleChildFrames(page, childFrames);\n  await waitForPaint(page);\n};');
    for (const capture of [harness, storybookCapture]) {
      expect(capture).toMatch(/settled\(page\);\n\s+await waitForVisibleFramePaints\(page\);\n\s+await waitForPaint\(page\);/u);
    }
    expect(harness).toContain('fullPage: false,');
    expect(storybookCapture).toContain('onUnconfirmedFramePaint: (url) => { unconfirmedFramePaints.push(url); }');
    expect(storybookCapture).toContain('unconfirmedFramePaints, diagnostics };');
    expect(storybookCapture).toContain("throw new Error([file, failure, String(error)].filter(Boolean).join(': '), { cause: error })");
    expect(browserSetup).toContain("await frame.waitForLoadState('load', { timeout: 20000 });");
    expect(browserSetup).not.toMatch(/attempt|retry/iu);
  });

  it('brings a full-page document on-screen right before its capture and leaves viewport shots alone', () => {
    const pass = browserSetup.slice(browserSetup.indexOf('export const rasterizeFullDocument'), browserSetup.indexOf('export const settlePage'));
    expect(pass).toContain('const bottom = Math.max(0, scrollHeight - clientHeight);');
    expect(pass).toContain('length: Math.ceil(bottom / clientHeight) + 1 }, (_, index) => Math.min(bottom, index * clientHeight))');
    expect(pass).toMatch(/for \(const top of stops\) \{\n\s+await page\.evaluate\(\(position\) => \{ window\.scrollTo\(\{ left: position\.x, top: position\.y, behavior: 'instant' \}\); \}, \{ x: scrollX, y: top \}\);\n\s+await waitForPaint\(page\);\n\s+\}/u);
    expect(pass).toMatch(/\{ x: scrollX, y: scrollY \}\);\n\s+await waitForPaint\(page\);\n\};/u);
    expect(pass.match(/behavior: 'instant'/gu)).toHaveLength(2);
    expect(pass).not.toMatch(/attempt|retry|screenshot/iu);
    const settled = storybookCapture.indexOf('await spec.settled(page);');
    const scrollPass = storybookCapture.indexOf('if (spec.fullPage) await rasterizeFullDocument(page);');
    const shot = storybookCapture.indexOf('await captureScreenshot(page, {');
    expect(settled).toBeGreaterThan(-1);
    expect(scrollPass).toBeGreaterThan(settled);
    expect(shot).toBeGreaterThan(scrollPass);
    expect(storybookCapture.slice(scrollPass, shot)).toMatch(/^if \(spec\.fullPage\) await rasterizeFullDocument\(page\);\n\s+\} catch \(error\) \{ failure = String\(error\); \}\n\s+$/u);
    expect(storybookCapture.match(/captureScreenshot\(page, /gu)).toHaveLength(1);
    expect(storybookCapture).not.toContain('page.screenshot(');
    expect(storybookCapture).toContain('fullPage: spec.fullPage ?? false, mask');
    expect(storybookCapture.match(/rasterizeFullDocument\(page\)/gu)).toHaveLength(1);
    expect(clipCapture.match(/page\.screenshot\(/gu)).toHaveLength(3);
    expect(clipCapture).toContain("await page.screenshot({ path: options.path, fullPage: options.fullPage, animations: 'disabled', caret: 'hide', scale: 'css', mask: options.mask });");
    expect(clipCapture).toContain("await page.screenshot({ fullPage: false, animations: 'allow', caret: 'initial', scale: 'css', mask: options.mask });");
    expect(clipCapture).toContain("await page.screenshot({ fullPage: true, clip: { x: 0, y: 0, width: viewport.width, height: first.height }, animations: 'allow', caret: 'initial', scale: 'css', mask: options.mask });");
    expect(clipCapture).toContain('const bounds = clipBounds(size.width, size.height, viewport.height);');
    expect(clipCapture).toContain('for (const clip of bounds.slice(1)) {');
    const firstBand = clipCapture.indexOf('const firstPng = await page.screenshot(');
    const afterFirst = clipCapture.indexOf('const afterFirst = await measurePage(page);');
    const freeze = clipCapture.indexOf('const restore = await freezePositionedElements(page);');
    expect(firstBand).toBeGreaterThan(-1);
    expect(afterFirst).toBeGreaterThan(firstBand);
    expect(freeze).toBeGreaterThan(afterFirst);
    expect(clipCapture).toContain('validateClip(firstDecoded, { ...first, width: viewport.width });');
    expect(clipCapture).toContain('size.width !== afterFirst.width || size.height !== afterFirst.height');
    expect(clipCapture).toContain("window.scrollTo({ left: 0, top: y, behavior: 'instant' });");
    expect(clipCapture).toContain('await waitForPaint(page);');
    expect(clipCapture).toContain('top: clip.y - scrollY, width: clip.width, height: clip.height');
    expect(clipCapture).toContain('await freezePositionedElements(page)');
    expect(clipCapture).toContain('await restore.evaluate((update) => update(false));');
    expect(clipCapture).toContain('if (!documentScroll) continue;');
    expect(clipCapture).not.toMatch(/setProperty\('(position|z-index)'/u);
    expect(clipCapture).toContain('await restore.evaluate((reset) => reset());');
    expect(clipCapture).toContain('assertContentBands(bounds, clips, await measureContent(page));');
    expect(clipCapture).toContain("error.name = 'ContentlessCaptureBandError'");
    expect(clipCapture).toContain("error.name = 'UnsupportedCaptureLayoutError'");
    expect(clipCapture).not.toMatch(/attempt|retry|rasterizeFullDocument/iu);
    expect(harness).not.toContain('rasterizeFullDocument');
    expect(harness).not.toContain('fullPage: true');
  });

  it('shares the request policy across capture paths', () => {
    for (const capture of [harness, storybookCapture]) {
      expect(capture).not.toContain('context.route(');
    }
    expect(browserSetup).toContain("from './visual-request-policy.js'");
    expect(browserSetup).toContain('await stubNonDeterministicRequests(context)');
    expect(browserSetup).toContain('const policy = visualRequestPolicy(');
    expect(requestPolicy).toContain('API_PATHS.studentLastViewed');
    expect(requestPolicy).toContain('API_PATHS.spaceSeen');
    expect(requestPolicy).toContain("if (resourceType === 'document') return subframe ? 'blank-frame' : 'abort';");
    expect(browserSetup).toContain("if (policy === 'blank-frame') return route.fulfill({ contentType: 'text/html', body: blankFrameHtml });");
  });

  it('uses the shared screen inventory and viewport policy', () => {
    for (const capture of [harness, storybookCapture]) {
      expect(capture).toContain("from './visual-screen-inventory.js'");
      expect(capture).toContain('includesViewport(');
    }
    const storybookScreens = readFileSync(join(import.meta.dirname, '..', 'scripts', 'storybook-page-screens.ts'), 'utf8');
    expect(storybookScreens).toContain("from './visual-screen-inventory.js'");
    expect(storybookScreens).not.toContain('ready:');
    expect(storybookScreens).not.toContain('settled:');
    expect(storybookCapture).not.toContain('pageScreens.push(');
  });

  it('captures stable pixels with a bounded antialias tolerance', () => {
    expect(harness).toContain("animations: 'disabled'");
    expect(harness).toContain("caret: 'hide'");
    expect(harness).toContain("scale: 'css'");
    expect(harness).toContain('mask: stableMasks(page, screen)');
    expect(harness).not.toContain("page.getByTestId('build-stamp')");
    expect(storybookCapture).toContain("from './visual-png-compare.js'");
    expect(comparator).toContain('{ threshold: 0, includeAA: false }');
    expect(comparator).toContain('const maxDiffPixels = 10;');
    expect(comparator).toContain('if (mismatched <= maxDiffPixels) return null;');
  });

  it('restricts golden authoring to the declared platform', () => {
    expect(storybookCapture).toContain("const goldenAuthoringPlatform = 'darwin';");
    expect(storybookCapture).toContain('process.platform !== goldenAuthoringPlatform');
  });
});
