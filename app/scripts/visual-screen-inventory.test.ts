import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

import { componentScreenNames, componentScreens, retapDisclosureOnPhone } from './storybook-component-screens.js';
import { pageScreens, pageStoryId, serverHtmlScreenNames } from './storybook-page-screens.js';
import { includesViewport, repaintForStableAntialiasing, SCREENS, VIEWPORTS, type AntialiasRepaint, type ScreenSpec } from './visual-screen-inventory.js';

const screen = (auth: ScreenSpec['auth'], name = 'screen'): ScreenSpec => ({
  name,
  auth,
  path: '/',
  ready: async () => undefined,
});

const repaintProbe = (matched: boolean): { steps: AntialiasRepaint; trace: string[] } => {
  const trace: string[] = [];
  const steps: AntialiasRepaint = {
    waitForTarget: async () => {
      trace.push('waitForTarget');
      if (!matched) throw new Error('locator.waitFor: Timeout 20000ms exceeded');
    },
    setHidden: async (hidden) => {
      trace.push(hidden ? 'hide' : 'show');
    },
    repaint: async () => {
      trace.push('paint');
    },
  };
  return { steps, trace };
};

type CapturePage = Parameters<NonNullable<ScreenSpec['settled']>>[0];

interface RecordedElement {
  style: { visibility: string; removeProperty: (name: string) => void };
}

interface RecordingLocator {
  first: () => RecordingLocator;
  filter: () => RecordingLocator;
  locator: (selector: string) => RecordingLocator;
  getByTestId: (testId: string) => RecordingLocator;
  waitFor: () => Promise<void>;
  click: () => Promise<void>;
  blur: () => Promise<void>;
  evaluate: () => Promise<{ overflowY: string; top: number; height: number; scrollHeight: number }>;
  evaluateAll: (apply: (elements: RecordedElement[], hide: boolean) => void, hide: boolean) => Promise<void>;
}

const recordingPage = (width = 390) => {
  const repaints: { target: string; visibility: string }[] = [];
  const events: string[] = [];
  const elements = new Map<string, RecordedElement>();
  const elementFor = (target: string): RecordedElement => {
    const known = elements.get(target);
    if (known !== undefined) return known;
    const style = { visibility: '', removeProperty: (name: string) => { if (name === 'visibility') style.visibility = ''; } };
    elements.set(target, { style });
    return { style };
  };
  const locator = (target: string): RecordingLocator => ({
    first: () => locator(target),
    filter: () => locator(target),
    locator: (selector) => locator(`${target} > css:${selector}`),
    getByTestId: (testId) => locator(`${target} > testId:${testId}`),
    waitFor: async () => undefined,
    click: async () => undefined,
    blur: async () => undefined,
    evaluate: async () => {
      events.push(`evaluate ${target}`);
      return { overflowY: 'auto', top: 1, height: 1, scrollHeight: 2 };
    },
    evaluateAll: async (apply, hide) => {
      const element = elementFor(target);
      apply([element], hide);
      repaints.push({ target, visibility: element.style.visibility });
      events.push(`repaint ${target}`);
    },
  });
  return {
    repaints,
    events,
    page: {
      viewportSize: () => ({ width, height: 844 }),
      getByTestId: (testId: string) => locator(`testId:${testId}`),
      locator: (selector: string) => locator(`css:${selector}`),
      evaluate: async () => true,
      keyboard: { press: async () => undefined },
      mouse: { move: async () => undefined },
    },
  };
};

const isCapturePage = (value: object): value is CapturePage =>
  ['viewportSize', 'getByTestId', 'locator', 'evaluate', 'keyboard', 'mouse'].every((member) => member in value);

describe('capture viewport selection', () => {
  it('keeps full-page catalog captures free of masks', () => {
    for (const spec of [...pageScreens, ...componentScreens, ...SCREENS.filter((entry) => serverHtmlScreenNames.has(entry.name))]) {
      expect(Boolean(spec.fullPage && spec.mask), `${spec.name} combines fullPage with mask`).toBe(false);
    }
  });
  it('registers each marketing directory page for desktop and mobile capture', () => {
    for (const name of ['panel-marketing-contacts', 'panel-marketing-lists', 'panel-marketing-contact-import']) {
      const spec = pageScreens.find((entry) => entry.name === name);
      expect(spec).toBeDefined();
      if (spec) expect(VIEWPORTS.filter((viewport) => includesViewport(spec, viewport)).map((viewport) => viewport.name)).toEqual(['desktop', 'mobile']);
    }
  });
  it.each([
    ['public', 'screen', ['desktop', 'mobile']],
    ['creator', 'screen', ['desktop', 'mobile']],
    ['member', 'screen', ['desktop', 'mobile', 'mobile-375']],
    ['member-free', 'screen', ['desktop', 'mobile', 'mobile-375']],
    ['public', 'checkout', ['desktop', 'mobile', 'mobile-375']],
  ] satisfies [ScreenSpec['auth'], string, string[]][])('captures %s %s at its supported widths', (auth, name, expected) => {
    expect(VIEWPORTS.filter((viewport) => includesViewport(screen(auth, name), viewport)).map((viewport) => viewport.name)).toEqual(expected);
  });

  it.each([
    ['panel-order-billing-correction', ['panel-order-detail--billing-correction-desktop', 'panel-order-detail--billing-correction-mobile']],
    ['panel-order-ksef-invoice-preview', ['panel-order-detail--ksef-invoice-preview-desktop', 'panel-order-detail--ksef-invoice-preview-mobile']],
  ] satisfies [string, string[]][])('captures both %s stories at their matching widths', (name, storyIds) => {
    const spec = pageScreens.find((entry) => entry.name === name);
    if (spec === undefined) throw new Error(`Capture is not registered: ${name}`);
    expect(VIEWPORTS.filter((viewport) => includesViewport(spec, viewport)).map((viewport) => pageStoryId(spec.name, viewport.name)))
      .toEqual(storyIds);
  });

  it('resolves a fixture file for every page capture', async () => {
    const screens = [...pageScreens, ...SCREENS.filter((spec) => serverHtmlScreenNames.has(spec.name))];
    const fixtures = screens.filter((spec) => !componentScreenNames.has(spec.name))
      .map((spec) => `apps/web/src/stories/fixtures/${spec.fixtureName ?? spec.name}.json`);
    await Promise.all(fixtures.map((path) => readFile(path)));
  });

  it('restricts a mobile-only interaction even for members', () => {
    const spec: ScreenSpec = { ...screen('member'), viewports: ['mobile'] };
    expect(VIEWPORTS.filter((viewport) => includesViewport(spec, viewport)).map((viewport) => viewport.name)).toEqual(['mobile']);
  });
});

describe('antialias repaint', () => {
  it('fails the capture when the repainted target never appears', async () => {
    const probe = repaintProbe(false);
    await expect(repaintForStableAntialiasing(probe.steps)).rejects.toThrow('Timeout');
    expect(probe.trace).toEqual(['waitForTarget']);
  });

  it('re-rasters the target only after it is visible', async () => {
    const probe = repaintProbe(true);
    await repaintForStableAntialiasing(probe.steps);
    expect(probe.trace).toEqual(['waitForTarget', 'hide', 'paint', 'show', 'paint']);
  });

  it('keeps the repainted testids in sync with the components that render them', async () => {
    const [imageField, courseDetail, anonSidebar, lessonPlayer, notificationBell, telemetryStore, appShell] = await Promise.all([
      readFile('apps/web/src/components/ui/ImageAssetField.tsx', 'utf8'),
      readFile('apps/web/src/features/home/courses/CourseDetail.tsx', 'utf8'),
      readFile('apps/web/src/features/member/shell/AnonSidebar.tsx', 'utf8'),
      readFile('apps/web/src/features/member/LessonPlayerPage.tsx', 'utf8'),
      readFile('apps/web/src/NotificationBell.tsx', 'utf8'),
      readFile('apps/web/src/stories/TelemetryStore.stories.tsx', 'utf8'),
      readFile('apps/web/src/components/layout/AppShell.tsx', 'utf8'),
    ]);
    expect(imageField).toContain('data-testid={`${testId}-upload`}');
    expect(courseDetail).toContain('testId="course-image"');
    expect(anonSidebar).toContain('data-testid="anon-sidebar"');
    expect(lessonPlayer).toMatch(/<LessonFooterBar\b[^>]*\bcomponent="footer"/);
    expect(lessonPlayer).toContain('data-testid="prev-lesson"');
    expect(notificationBell).toMatch(/<NotificationCountBadge\b[^>]*\bdata-testid="notification-badge"/u);
    expect(telemetryStore).toContain('render: () => <Box data-testid="telemetry-overview">');
    expect(appShell).toMatch(/<SidebarColumn component="aside">\s*\{brand\}\s*<Box data-testid="navigation-scroll"/u);
  });

  it.each(['course', 'course-long-curriculum'])('hides and shows the bell wrapper itself in the %s capture', async (name) => {
    const probe = recordingPage();
    const settled = SCREENS.find((entry) => entry.name === name)?.settled;
    if (settled === undefined || !isCapturePage(probe.page)) throw new Error(`${name} has no settled hook the recording page can run`);
    await settled(probe.page);
    expect(probe.repaints).toEqual([
      { target: 'testId:notification-badge', visibility: 'hidden' },
      { target: 'testId:notification-badge', visibility: '' },
    ]);
  });

  it.each([390, 1440])('hides and shows the whole telemetry overview container in its capture at %i px', async (width) => {
    const name = 'telemetry-overview';
    const probe = recordingPage(width);
    const settled = componentScreens.find((entry) => entry.name === name)?.settled;
    if (settled === undefined || !isCapturePage(probe.page)) throw new Error(`${name} has no settled hook the recording page can run`);
    await settled(probe.page);
    expect(probe.repaints).toEqual([
      { target: 'testId:telemetry-overview', visibility: 'hidden' },
      { target: 'testId:telemetry-overview', visibility: '' },
    ]);
  });

  it('re-rasters the sticky panel sidebar after the final scroll of the desktop storefront settings capture', async () => {
    const probe = recordingPage(1440);
    const settled = SCREENS.find((entry) => entry.name === 'panel-settings-storefront')?.settled;
    if (settled === undefined || !isCapturePage(probe.page)) throw new Error('panel-settings-storefront has no settled hook the recording page can run');
    await settled(probe.page);
    expect(probe.repaints).toEqual([
      { target: 'css:aside', visibility: 'hidden' },
      { target: 'css:aside', visibility: '' },
    ]);
    expect(probe.events.lastIndexOf('evaluate testId:storefront-settings')).toBeLessThan(probe.events.indexOf('repaint css:aside'));
  });

  it('leaves the mobile storefront settings capture without a sidebar repaint', async () => {
    const probe = recordingPage(390);
    const settled = SCREENS.find((entry) => entry.name === 'panel-settings-storefront')?.settled;
    if (settled === undefined || !isCapturePage(probe.page)) throw new Error('panel-settings-storefront has no settled hook the recording page can run');
    await settled(probe.page);
    expect(probe.repaints).toEqual([]);
  });
});

describe('meta-capi-expanded capture', () => {
  const disclosurePage = (width: number) => {
    const taps: boolean[] = [];
    return {
      taps,
      page: {
        viewportSize: () => ({ width }),
        getByRole: () => ({ getByRole: (_role: 'button', options: { expanded: boolean }) => ({ click: async () => { taps.push(options.expanded); } }) }),
      },
    };
  };

  it('opens the field list on a phone with a real tap after collapsing the preset list', async () => {
    const probe = disclosurePage(390);
    await retapDisclosureOnPhone(probe.page);
    expect(probe.taps).toEqual([true, false]);
  });

  it('keeps the desktop capture on the preset list', async () => {
    const probe = disclosurePage(1440);
    await retapDisclosureOnPhone(probe.page);
    expect(probe.taps).toEqual([]);
  });
});
