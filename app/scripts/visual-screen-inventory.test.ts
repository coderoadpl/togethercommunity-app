import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { en } from '../apps/web/src/i18n/en.js';
import { componentScreenNames, componentScreens, releaseOfferDetailsToggle, retapDisclosureOnPhone, type FocusProbe } from './storybook-component-screens.js';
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
  filter: (options?: { hasText?: RegExp | string }) => RecordingLocator;
  locator: (selector: string) => RecordingLocator;
  getByTestId: (testId: string) => RecordingLocator;
  getByRole: (role: string) => RecordingLocator;
  waitFor: () => Promise<void>;
  click: () => Promise<void>;
  blur: () => Promise<void>;
  evaluate: () => Promise<{ overflowY: string; top: number; height: number; scrollHeight: number }>;
  evaluateAll: (apply: (elements: RecordedElement[], hide: boolean) => void, hide: boolean) => Promise<void>;
}

const recordingPage = (width = 390) => {
  const repaints: { target: string; visibility: string }[] = [];
  const events: string[] = [];
  const textFilters = new Map<string, RegExp | string>();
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
    filter: (options) => {
      if (options?.hasText === undefined) return locator(target);
      const filtered = `${target} hasText:${String(options.hasText)}`;
      textFilters.set(filtered, options.hasText);
      return locator(filtered);
    },
    locator: (selector) => locator(`${target} > css:${selector}`),
    getByTestId: (testId) => locator(`${target} > testId:${testId}`),
    getByRole: (role) => locator(`${target} > role:${role}`),
    waitFor: async () => {
      events.push(`wait ${target}`);
    },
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
    textFilters,
    page: {
      viewportSize: () => ({ width, height: 844 }),
      getByTestId: (testId: string) => locator(`testId:${testId}`),
      getByRole: (role: string) => locator(`role:${role}`),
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

  it('keeps the repainted selectors in sync with the components that render them', async () => {
    const [imageField, courseDetail, anonSidebar, lessonPlayer, notificationBell, telemetryStore, appShell, coursesPanel] = await Promise.all([
      readFile('apps/web/src/components/ui/ImageAssetField.tsx', 'utf8'),
      readFile('apps/web/src/features/home/courses/CourseDetail.tsx', 'utf8'),
      readFile('apps/web/src/features/member/shell/AnonSidebar.tsx', 'utf8'),
      readFile('apps/web/src/features/member/LessonPlayerPage.tsx', 'utf8'),
      readFile('apps/web/src/NotificationBell.tsx', 'utf8'),
      readFile('apps/web/src/stories/TelemetryStore.stories.tsx', 'utf8'),
      readFile('apps/web/src/components/layout/AppShell.tsx', 'utf8'),
      readFile('apps/web/src/features/home/courses/CoursesPanel.tsx', 'utf8'),
    ]);
    expect(imageField).toContain('data-testid={`${testId}-upload`}');
    expect(courseDetail).toContain('testId="course-image"');
    expect(anonSidebar).toContain('data-testid="anon-sidebar"');
    expect(lessonPlayer).toMatch(/<LessonFooterBar\b[^>]*\bcomponent="footer"/);
    expect(lessonPlayer).toContain('data-testid="prev-lesson"');
    expect(notificationBell).toMatch(/<NotificationCountBadge\b[^>]*\bdata-testid="notification-badge"/u);
    expect(telemetryStore).toContain('render: () => <Box data-testid="telemetry-overview">');
    expect(appShell).toMatch(/<SidebarColumn component="aside">\s*\{brand\}\s*<Box data-testid="navigation-scroll"/u);
    expect(coursesPanel).toMatch(/<StudioNewCourseLink component=\{Link\}[^>]*>\s*<span className="NewCourseCard-icon"/u);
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

  it.each([
    [1440, [{ target: 'css:aside', visibility: 'hidden' }, { target: 'css:aside', visibility: '' }]],
    [390, []],
  ])('re-rasters the sticky panel sidebar right before the sales grid shot only on desktop, at %i px', async (width, repaints) => {
    const probe = recordingPage(width);
    const beforeShot = componentScreens.find((entry) => entry.name === 'panel-sales-grid')?.beforeShot;
    if (beforeShot === undefined || !isCapturePage(probe.page)) throw new Error('panel-sales-grid has no beforeShot hook the recording page can run');
    await beforeShot(probe.page);
    expect(probe.repaints).toEqual(repaints);
  });

  it.each([
    [1440, [
      { target: 'css:a:has(> .NewCourseCard-icon)', visibility: 'hidden' },
      { target: 'css:a:has(> .NewCourseCard-icon)', visibility: '' },
    ]],
    [390, []],
  ])('re-rasters the new course tile in the Studio courses capture only on desktop, at %i px', async (width, repaints) => {
    const probe = recordingPage(width);
    const settled = SCREENS.find((entry) => entry.name === 'panel-courses')?.settled;
    if (settled === undefined || !isCapturePage(probe.page)) throw new Error('panel-courses has no settled hook the recording page can run');
    await settled(probe.page);
    expect(probe.repaints).toEqual(repaints);
  });
});

describe('redirect edit capture', () => {
  const dialogSelect = (field: string) => `testId:redirect-edit > testId:${field} > role:combobox`;
  const matches = (filter: RegExp | string | undefined, text: string): boolean =>
    filter instanceof RegExp ? filter.test(text) : filter !== undefined && text.includes(filter);

  it('waits until the dialog selects show the stored course, lesson and anchor', async () => {
    const probe = recordingPage(390);
    const ready = SCREENS.find((entry) => entry.name === 'panel-settings-redirects-edit')?.ready;
    if (ready === undefined || !isCapturePage(probe.page)) throw new Error('panel-settings-redirects-edit has no ready hook the recording page can run');
    await ready(probe.page);
    const waits = probe.events.filter((event) => event.startsWith('wait '));
    const waitFor = (field: string) => waits.find((event) => event.startsWith(`wait ${dialogSelect(field)} hasText:`))?.slice('wait '.length);
    const course = waitFor('redirect-target-course');
    const lesson = waitFor('redirect-target-lesson');
    const anchor = waitFor('redirect-target-anchor');
    expect([course, lesson, anchor].every((target) => target !== undefined)).toBe(true);
    for (const target of [course, lesson]) {
      const filter = probe.textFilters.get(target ?? '');
      expect(matches(filter, '\u200b')).toBe(false);
      expect(matches(filter, 'Declaring variables')).toBe(true);
    }
    const anchorFilter = probe.textFilters.get(anchor ?? '');
    expect(matches(anchorFilter, '#variables-in-javascript')).toBe(false);
    expect(matches(anchorFilter, 'Variables in JavaScript (#variables-in-javascript)')).toBe(true);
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

describe('sales link offer capture', () => {
  const offerPage = (focus: 'toggle' | 'email', blurs: boolean) => {
    const body = {};
    const ownerDocument: FocusProbe['ownerDocument'] = { body, activeElement: {} };
    const toggle: FocusProbe = { matches: (selector) => selector === ':hover, :focus' && ownerDocument.activeElement === toggle, ownerDocument };
    if (focus === 'toggle') ownerDocument.activeElement = toggle;
    const events: string[] = [];
    const page = {
      getByRole: (role: 'button', options: { name: string; expanded: boolean }) => ({
        waitFor: async () => { events.push(`wait ${role} ${options.name} expanded=${String(options.expanded)}`); },
        blur: async () => {
          events.push('blur');
          if (blurs && ownerDocument.activeElement === toggle) ownerDocument.activeElement = body;
        },
        evaluate: async (check: (element: FocusProbe) => boolean) => {
          events.push('check');
          return check(toggle);
        },
      }),
      mouse: { move: async (x: number, y: number) => { events.push(`move ${String(x)},${String(y)}`); } },
    };
    return { page, events };
  };

  it('moves the pointer away and blurs the open details toggle before asserting nothing holds focus', async () => {
    const probe = offerPage('toggle', true);
    await releaseOfferDetailsToggle(probe.page);
    expect(probe.events).toEqual([`wait button ${en.checkout.summaryDetails} expanded=true`, 'move 0,0', 'blur', 'check']);
  });

  it.each([
    ['the toggle keeps focus', offerPage('toggle', false)],
    ['another element holds focus', offerPage('email', true)],
  ])('fails the capture when %s', async (_case, probe) => {
    await expect(releaseOfferDetailsToggle(probe.page)).rejects.toThrow(/must not be hovered or focused/u);
  });

  it('releases the details toggle in every sales link offer capture', () => {
    const offerCaptures = componentScreens.filter((spec) => spec.name.startsWith('sales-link-offer-'));
    expect(offerCaptures.map((spec) => spec.name)).toEqual(['sales-link-offer-light-desktop', 'sales-link-offer-light-mobile', 'sales-link-offer-dark-desktop', 'sales-link-offer-dark-mobile']);
    for (const spec of offerCaptures) expect(spec.settled).toBe(releaseOfferDetailsToggle);
  });
});

describe('storefront capture', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  const storefrontCaptures = componentScreens.filter((spec) => spec.name.startsWith('storefront-'));
  const settleStorefront = async (spec: ScreenSpec) => {
    const page = { ...recordingPage().page, frameLocator: () => ({ locator: () => ({ evaluate: (run: () => Promise<void>) => run() }) }) };
    if (spec.settled === undefined || !isCapturePage(page)) throw new Error(`${spec.name} has no settled hook the recording page can run`);
    await spec.settled(page);
  };

  it('covers every capture that shows the stored cover', () => {
    expect(storefrontCaptures.map((spec) => spec.name)).toEqual(expect.arrayContaining([
      'storefront-product-light-desktop', 'storefront-product-dark-mobile',
      'storefront-product-sold-out-light-mobile', 'storefront-product-sold-out-polish-dark-desktop',
      'storefront-catalogue-products-light-desktop', 'storefront-catalogue-products-dark-mobile',
    ]));
  });

  const pictureBytes = Uint8Array.from({ length: 256 }, (_, index) => index);
  const pictureContent = Buffer.from(pictureBytes).toString('base64');
  const chosenCandidate = (candidates: string): string => candidates.split(', ').at(-1)?.split(' ')[0] ?? '';
  const naturalWidth = (candidates: string): number => 200 / Number(/ ([\d.]+)x$/u.exec(candidates)?.[1] ?? 1);
  const picture = (src: string, srcset = '', sources: { srcset: string; applies?: boolean }[] = [], firstChoice: 'src' | 'srcset' = 'srcset') => {
    let loaded = '';
    let width = 0;
    const shown: string[] = [];
    return {
      src, srcset, sources, baseURI: 'http://studio.localhost/shop', loading: 'lazy', shown,
      closest: () => ({ querySelectorAll: () => sources }),
      get currentSrc() { return loaded; },
      get naturalWidth() { return width; },
      get naturalHeight() { return width / 2; },
      async decode() {
        const candidates = firstChoice === 'src' && shown.length === 0 ? '' : sources.find((source) => source.applies !== false)?.srcset ?? this.srcset;
        width = naturalWidth(candidates);
        loaded = new URL(candidates === '' ? this.src : chosenCandidate(candidates), this.baseURI).href;
        if (loaded.includes('missing') || loaded.startsWith('data:text/')) throw new Error('The source image cannot be decoded.');
        shown.push(loaded);
      },
    };
  };
  const servePictures = (images: ReturnType<typeof picture>[], svgType = 'image/svg+xml') => {
    const fetched: string[] = [];
    vi.stubGlobal('document', { fonts: { ready: Promise.resolve() }, images });
    vi.stubGlobal('fetch', async (address: string) => {
      fetched.push(address);
      return new Response(pictureBytes, { headers: { 'content-type': address.endsWith('.svg') ? svgType : 'image/webp' } });
    });
    return fetched;
  };
  const firstStorefrontCapture = (): ScreenSpec => {
    const [spec] = storefrontCaptures;
    if (spec === undefined) throw new Error('There is no storefront capture');
    return spec;
  };

  it.each(storefrontCaptures.map((spec) => [spec.name, spec] as const))('decodes every picture of %s from a copy that arrived whole', async (_name, spec) => {
    const images = [picture('http://studio.localhost/cover.webp'), picture('http://studio.localhost/front.svg')];
    servePictures(images);
    await settleStorefront(spec);
    expect(images.map((image) => image.shown)).toEqual([[`data:image/webp;base64,${pictureContent}`], [`data:image/svg+xml;base64,${pictureContent}`]]);
  });

  it('keeps a picture that is already shown from a data URL', async () => {
    const address = `data:image/webp;base64,${pictureContent}`;
    const image = picture(address);
    vi.stubGlobal('document', { fonts: { ready: Promise.resolve() }, images: [image] });
    await settleStorefront(firstStorefrontCapture());
    expect(image.shown).toEqual([address]);
  });

  it.each([
    ['srcset', () => picture('http://studio.localhost/small.webp', 'http://studio.localhost/small.webp 400w, http://studio.localhost/chosen.webp 800w')],
    ['a picture source', () => picture('http://studio.localhost/small.webp', '', [{ srcset: 'http://studio.localhost/chosen.webp' }])],
    ['a picture source that wins over srcset', () => picture('http://studio.localhost/small.webp', 'http://studio.localhost/small.webp 2x', [{ srcset: 'http://studio.localhost/chosen.webp 2x' }])],
    ['src beside a picture source that does not apply', () => picture('http://studio.localhost/chosen.webp', '', [{ srcset: 'http://studio.localhost/dark.webp', applies: false }])],
    ['src that a picture source which does not apply also names', () => picture('http://studio.localhost/chosen.webp', '', [{ srcset: '/chosen.webp 2x', applies: false }])],
    ['a relative address', () => picture('http://studio.localhost/small.webp', '/small.webp 1x, chosen.webp 2x')],
  ])('shows the whole copy of the file the browser chose through %s', async (_form, create) => {
    const image = create();
    const fetched = servePictures([image]);
    await settleStorefront(firstStorefrontCapture());
    expect(image.shown.at(-1)).toBe(`data:image/webp;base64,${pictureContent}`);
    expect(fetched).toEqual(['http://studio.localhost/chosen.webp']);
  });

  it('shows the copy through srcset when its content type contains a space', async () => {
    const image = picture('http://studio.localhost/small.svg', 'http://studio.localhost/chosen.svg 2x');
    servePictures([image], 'image/svg+xml; charset=utf-8');
    await settleStorefront(firstStorefrontCapture());
    expect(image.shown.at(-1)).toBe(`data:image/svg+xml;charset=utf-8;base64,${pictureContent}`);
  });

  it.each([
    ['small.webp, chosen,cover.webp 1.5x', ' 1.5x'],
    ['small.webp 400w,large.webp 600w, chosen,cover.webp 800w', ' 800w'],
    ['small.webp 2x, chosen,cover.webp', ''],
  ])('keeps only the chosen candidate of %s, with its descriptor', async (srcset, descriptor) => {
    const image = picture('http://studio.localhost/small.webp', srcset);
    servePictures([image]);
    await settleStorefront(firstStorefrontCapture());
    expect(image.srcset).toBe(`data:image/webp;base64,${pictureContent}${descriptor}`);
  });

  it('shows the copy of src when a denser candidate has loaded since the browser chose', async () => {
    const image = picture('http://studio.localhost/chosen.webp', 'http://studio.localhost/background.webp 2x', [], 'src');
    servePictures([image]);
    await settleStorefront(firstStorefrontCapture());
    expect(image.shown).toEqual(['http://studio.localhost/chosen.webp', `data:image/webp;base64,${pictureContent}`]);
  });

  it('fails the capture when the copy changes the natural size of the picture', async () => {
    const address = 'http://studio.localhost/cover.webp';
    servePictures([picture(address, `${address} 2x`, [], 'src')]);
    await expect(settleStorefront(firstStorefrontCapture())).rejects.toThrow(`The whole copy of ${address} changed the picture from 200x100 to 100x50`);
  });

  it('fails the capture when the browser still shows a network address after the step', async () => {
    const image = { ...picture('http://studio.localhost/cover.webp'), decode: async () => undefined, currentSrc: 'http://studio.localhost/late.webp' };
    servePictures([image]);
    await expect(settleStorefront(firstStorefrontCapture())).rejects.toThrow('still shows http://studio.localhost/late.webp');
  });

  it.each([
    ['src', () => picture('http://studio.localhost/missing.webp')],
    ['srcset', () => picture('http://studio.localhost/small.webp', 'http://studio.localhost/missing.webp 2x')],
  ])('fails the capture when the file named by %s is missing', async (_form, create) => {
    vi.stubGlobal('document', { fonts: { ready: Promise.resolve() }, images: [create()] });
    vi.stubGlobal('fetch', async () => new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } }));
    await expect(settleStorefront(firstStorefrontCapture())).rejects.toThrow('cannot be decoded');
  });
});
