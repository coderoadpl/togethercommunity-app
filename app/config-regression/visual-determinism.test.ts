import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, Script } from 'node:vm';

import { describe, expect, it, vi } from 'vitest';
import { eventsBetween, settleTracePageSource } from '../scripts/visual-capture-ab.js';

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
const storybookFrame = readFileSync(
  join(import.meta.dirname, '..', 'scripts', 'storybook-capture-frame.ts'),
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

const diagnostic = readFileSync(join(import.meta.dirname, '..', 'scripts', 'visual-capture-ab.ts'), 'utf8');

describe('visual settle trace', () => {
  it('passes every injected probe as plain JavaScript source', () => {
    for (const [name, source] of Object.entries(settleTracePageSource)) {
      expect(typeof source, name).toBe('string');
      expect(() => new Script(source), name).not.toThrow();
      expect(source, name).not.toContain('__name');
    }
    expect(diagnostic).toContain('page.addInitScript(settleTracePageSource.init)');
    expect(diagnostic).not.toMatch(/page\.(?:evaluate|addInitScript|waitForFunction)(?:<[^>]+>)?\(\s*\(/u);
    expect(diagnostic).not.toContain('chrome://');
  });

  it('captures real mutation values and keeps the newest 400 events with their original cursors', () => {
    class ProbeElement {
      tagName = 'MAIN';
      id = 'target';
      getAttribute = () => 'state-404';
      getAttributeNS = this.getAttribute;
      getBoundingClientRect = () => ({ left: 10, top: 20, width: 30, height: 40 });
    }
    const target = new ProbeElement();
    const records = Array.from({ length: 405 }, (_, index) => ({
      type: 'attributes', target, attributeName: 'class', attributeNamespace: null,
      oldValue: index === 0 ? null : `state-${String(index - 1)}`,
    }));
    const observe = vi.fn();
    class ProbeObserver {
      observe = observe;
      takeRecords = () => records.splice(0);
    }
    const document = Object.assign(new EventTarget(), {
      fonts: Object.assign(new EventTarget(), { status: 'loaded' }), getAnimations: () => [], images: [], readyState: 'complete',
    });
    const viewport = Object.assign(new EventTarget(), { scrollX: 0, scrollY: 0 });
    const window = Object.assign(viewport, { top: viewport });
    const context = createContext({ document, window, Element: ProbeElement, MutationObserver: ProbeObserver, performance });
    const run = (source: string): unknown => new Script(source).runInContext(context);
    run(settleTracePageSource.init);
    expect(observe).toHaveBeenCalledWith(document, { subtree: true, attributes: true, attributeOldValue: true, childList: true });
    const result = run(settleTracePageSource.snapshotWithEvents);
    expect(result).toMatchObject({ snapshot: { eventLogLength: 400, dropped: 5, fontsStatus: 'loaded', incompleteImages: 0, animations: [] } });
    expect(result).toHaveProperty('events.0', expect.objectContaining({ index: 5, type: 'attributes', attribute: 'class', oldValue: 'state-4', newValue: 'state-5' }));
    expect(result).toHaveProperty('events.399', expect.objectContaining({ index: 404, oldValue: 'state-403', newValue: 'state-404', element: { tag: 'main', id: 'target', class: 'state-404', rect: [10, 20, 30, 40] } }));
  });

  it('keeps only events between the paired snapshots and reports overwritten entries', () => {
    const element = { tag: 'html', id: '', class: '', rect: null };
    const events = [10, 11, 12].map((index) => ({ index, type: 'paint:ready', ms: index, element }));
    expect(eventsBetween({ ms: 1, eventLogLength: 8, dropped: 0 }, { ms: 2, eventLogLength: 10, dropped: 2 }, events)).toEqual({
      betweenFirstAndSecond: events.slice(0, 2), betweenEventsLost: 2,
    });
  });

  it('starts the early series at readiness without the regular settle passes', () => {
    const earlyStart = diagnostic.indexOf('const pageIndex = regularFrames.length + 1');
    const regular = diagnostic.slice(diagnostic.indexOf('const regularFrames'), earlyStart);
    const early = diagnostic.slice(earlyStart, diagnostic.indexOf('Object.assign(info'));
    expect(diagnostic).toContain("const arm = 'settle-trace'");
    expect(diagnostic).toContain('const maxRegularPagesPerLaunch = 4;');
    expect(diagnostic).toContain('const trialTargetMs = 14_000;');
    expect(regular).toMatch(/if \(pageIndex > 1[^\n]+> trialTargetMs\) break;/u);
    expect(diagnostic).toContain('const earlyFramesPerLaunch = 6;');
    expect(diagnostic).toContain('const earlyPngLimit = 12;');
    expect(regular).toMatch(/await navigateTarget\([^\n]+false\);[\s\S]*await settleTarget\([\s\S]*settleTracePageSource\.snapshot\)[\s\S]*await timedScreenshot\([\s\S]*settleTracePageSource\.snapshotWithEvents\)/u);
    expect(early).toMatch(/await navigateTarget\([^\n]+true\);[\s\S]*await timedScreenshot\(/u);
    expect(early).not.toMatch(/settleTarget|waitForPaint|rasterizeFullDocument/u);
  });
});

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

  it('pins the native macOS date controls independently of JavaScript emulation', () => {
    const workflow = readFileSync(join(import.meta.dirname, '..', '..', '.github', 'workflows', 'ci.yml'), 'utf8');
    const nativeLocale = 'defaults write NSGlobalDomain AppleLocale -string en_PL';
    expect(workflow).toContain(nativeLocale);
    expect(workflow).toContain('defaults write NSGlobalDomain AppleLanguages -array en-PL');
    expect(workflow).toContain('defaults write NSGlobalDomain AppleICUForce24HourTime -bool true');
    expect(workflow.indexOf(nativeLocale)).toBeLessThan(workflow.indexOf('- run: pnpm run visual\n'));
  });

  it('settles the page before every capture', () => {
    expect(storybookCapture).toContain('await captureStorybookFrame(page, spec');
    for (const capture of [harness, storybookFrame]) {
      expect(capture).toContain("from './visual-browser-setup.js'");
      expect(capture).toContain('await settlePage(page');
    }
    expect(browserSetup).toContain('await applyChrome(context)');
    expect(browserSetup).toContain("Object.defineProperty(window, 'EventSource'");
    expect(browserSetup).toContain('await tracker.wait()');
    expect(browserSetup).toContain('networkIdleTrackers.get(page)');
    expect(browserSetup).toContain('const page = await context.newPage();\n  attachNetworkIdleTracker(page);');
    const screenInventory = readFileSync(join(import.meta.dirname, '..', 'scripts', 'visual-screen-inventory.ts'), 'utf8');
    for (const source of [browserSetup, storybookCapture, storybookFrame, harness, screenInventory]) {
      expect(source).not.toMatch(/waitForLoadState\(\s*['"]networkidle['"]/);
    }
    expect(browserSetup).toContain('document.fonts.ready');
    expect(browserSetup).toContain('animation: none !important');
    expect(browserSetup).toContain('transition: none !important');
    expect(browserSetup).toContain('const nativeFrame = window.requestAnimationFrame.bind(window)');
    expect(browserSetup).toContain("window.addEventListener('visual:paint-request'");
    for (const capture of [harness, storybookFrame]) expect(capture).toContain('await waitForPaint(page)');
    expect(browserSetup).toContain('for (const frame of page.frames()) await settleChildFrame(page, frame);');
    expect(browserSetup).toContain("await frame.waitForLoadState('load', { timeout: 20000 });");
    expect(browserSetup).not.toMatch(/attempt|retry/iu);
  });

  it('brings a full-page document on-screen right before its single shot and leaves viewport shots alone', () => {
    const pass = browserSetup.slice(browserSetup.indexOf('export const rasterizeFullDocument'), browserSetup.indexOf('export const settlePage'));
    expect(pass).toContain('const bottom = Math.max(0, scrollHeight - clientHeight);');
    expect(pass).toContain('length: Math.ceil(bottom / clientHeight) + 1 }, (_, index) => Math.min(bottom, index * clientHeight))');
    expect(pass).toMatch(/for \(const top of stops\) \{\n\s+await page\.evaluate\(\(position\) => \{ window\.scrollTo\(\{ left: position\.x, top: position\.y, behavior: 'instant' \}\); \}, \{ x: scrollX, y: top \}\);\n\s+await waitForPaint\(page\);\n\s+\}/u);
    expect(pass).toMatch(/\{ x: scrollX, y: scrollY \}\);\n\s+await waitForPaint\(page\);\n\};/u);
    expect(pass.match(/behavior: 'instant'/gu)).toHaveLength(2);
    expect(pass).not.toMatch(/attempt|retry|screenshot/iu);
    const settled = storybookFrame.indexOf('await spec.settled(page);');
    const scrollPass = storybookFrame.indexOf('if (spec.fullPage) await rasterizeFullDocument(page);');
    const shot = storybookFrame.indexOf('const png = await screenshotStorybookFrame(');
    expect(settled).toBeGreaterThan(-1);
    expect(scrollPass).toBeGreaterThan(settled);
    expect(shot).toBeGreaterThan(scrollPass);
    expect(storybookFrame.slice(scrollPass, shot)).toMatch(/^if \(spec\.fullPage\) await rasterizeFullDocument\(page\);\n\s+\} catch \(error\) \{ failure = String\(error\); \}\n\s+$/u);
    expect(storybookFrame.match(/page\.screenshot\(/gu)).toHaveLength(1);
    expect(storybookFrame).toContain('fullPage: spec.fullPage ?? false, animations');
    expect(storybookFrame.match(/rasterizeFullDocument\(page\)/gu)).toHaveLength(1);
    expect(harness).not.toContain('rasterizeFullDocument');
    expect(harness).not.toContain('fullPage');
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
