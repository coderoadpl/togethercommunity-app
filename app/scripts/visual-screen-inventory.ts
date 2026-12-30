import type { Locator, Page, Route } from 'playwright-core';
import type { TenantRouting } from '#core/domain/index.js';
import { API_PATHS } from '#core/contract/index.js';
import { waitForPaint } from './visual-browser-setup.js';
import { en } from '../apps/web/src/i18n/en.js';

export const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900, scope: 'all' },
  { name: 'mobile', width: 390, height: 844, scope: 'all' },
  { name: 'mobile-375', width: 375, height: 812, scope: 'member-checkout' },
] as const;

export type AuthKind = 'public' | 'member' | 'member-free' | 'creator';
type ViewportName = (typeof VIEWPORTS)[number]['name'];

export interface ScreenSpec {
  name: string;
  auth: AuthKind;
  path: string;
  fixtureName?: string;
  host?: string;
  viewports?: readonly ViewportName[];
  tenantSlug?: string;
  prepare?: (page: Page) => Promise<ScreenPreparation>;
  ready: (page: Page) => Promise<void>;
  settled?: (page: Page) => Promise<void>;
  beforeShot?: (page: Page) => Promise<void>;
  waitForNetworkIdle?: boolean;
  minBytes?: number;
  fullPage?: boolean;
  isolateCapture?: boolean;
  mask?: (page: Page) => Locator[];
}

interface ScreenPreparation {
  renderingInputsReady: Promise<void>;
  cleanup: () => Promise<void>;
}

export const visible = { state: 'visible', timeout: 20000 } as const;

const DASHBOARD_ASIDE_MIN_WIDTH = 1200;

const prepareBootSplash = async (page: Page): Promise<ScreenPreparation> => {
  let release = (): void => undefined;
  let complete = (): void => undefined;
  let routed = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const done = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const handler = async (route: Route): Promise<void> => {
    routed = true;
    try {
      await gate;
      await route.continue().catch(() => undefined);
    } finally {
      complete();
    }
  };

  await page.route('**/api/me', handler);
  const renderingInputsReady = page
    .waitForResponse(
      (response) => new URL(response.url()).pathname === API_PATHS.publicOffer,
      { timeout: visible.timeout },
    )
    .then(async (response) => {
      await response.body();
      assert(response.ok(), `public offer failed with HTTP ${response.status()}`);
    });
  void renderingInputsReady.catch(() => undefined);

  return {
    renderingInputsReady,
    cleanup: async () => {
      release();
      await page.unroute('**/api/me', handler);
      if (routed) await done;
    },
  };
};

const LIGHTBOX_POINTER_STORY = 'pages-lessonplayer--lightbox-light-desktop';
const SELECTED_OPTION_TEXT = /[^\s\u200b]/u;
const LESSON_HEADING_OPTION_TEXT = /\S \(#[^)]+\)$/u;
const UNREAD_BADGE_SELECTOR = '[data-testid="notification-badge"] .MuiBadge-badge:not(.MuiBadge-invisible)';

// The count arrives asynchronously, so a shot can otherwise land on a bare bell.
const waitForUnreadBadge = async (page: Page): Promise<void> => {
  await page.locator(UNREAD_BADGE_SELECTOR).waitFor(visible);
};

const waitForFixtureCall = async (page: Page, expected: string): Promise<void> => {
  await page.waitForFunction((call) => {
    const raw = document.documentElement.dataset['fixtureCalls'];
    if (raw === undefined) return false;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.some((item) => typeof item === 'string' && item === call);
  }, expected, { timeout: visible.timeout });
};

// The dialog opens before the course, module and lesson queries resolve, so its selects can still be empty.
const waitForStoredRedirectTarget = async (page: Page): Promise<void> => {
  const dialog = page.getByTestId('redirect-edit');
  for (const field of ['redirect-target-course', 'redirect-target-lesson']) {
    await dialog.getByTestId(field).getByRole('combobox').filter({ hasText: SELECTED_OPTION_TEXT }).waitFor(visible);
  }
  await dialog.getByTestId('redirect-target-anchor').getByRole('combobox').filter({ hasText: LESSON_HEADING_OPTION_TEXT }).waitFor(visible);
};

const scrollSettingsSectionIntoView = async (page: Page, testId: string): Promise<void> => {
  const section = page.getByTestId(testId);
  const appBar = page.locator('header').filter({ has: page.getByTestId('command-palette-trigger') });
  await section.waitFor(visible);
  await appBar.waitFor(visible);
  await section.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  const viewportTop = await appBar.evaluate((element) => element.getBoundingClientRect().bottom);
  await page.evaluate((top) => window.scrollBy(0, -top), viewportTop);
  const inViewport = await section.evaluate((element, top) => {
    const rect = element.getBoundingClientRect();
    return Math.round(rect.top) >= Math.round(top) && rect.top < window.innerHeight && rect.bottom > top
      && rect.left < window.innerWidth && rect.right > 0;
  }, viewportTop);
  assert(inViewport, `${testId} must be in the capture viewport below the app bar`);
};

export interface AntialiasRepaint {
  waitForTarget: () => Promise<void>;
  setHidden: (hidden: boolean) => Promise<void>;
  repaint: () => Promise<void>;
}

export const repaintForStableAntialiasing = async (steps: AntialiasRepaint): Promise<void> => {
  // Repeated captures of these screens alternated between two antialias states for the same geometry; forcing a re-raster once the async chrome is final made them byte-stable.
  // The wait is the alarm: a selector that stops matching must fail the capture instead of silently skipping the re-raster.
  await steps.waitForTarget();
  await steps.setHidden(true);
  await steps.repaint();
  await steps.setHidden(false);
  await steps.repaint();
};

export const repaintLocator = (page: Page, locator: Locator): Promise<void> => repaintForStableAntialiasing({
  waitForTarget: () => locator.first().waitFor(visible),
  setHidden: async (hidden) => {
    await locator.evaluateAll((elements, hide) => {
      for (const element of elements) {
        if (hide) element.style.visibility = 'hidden';
        else element.style.removeProperty('visibility');
      }
    }, hidden);
  },
  repaint: () => waitForPaint(page),
});

// The sticky sidebar can keep a raster from before a scroll, leaving its labels in one of several states.
export const repaintPanelSidebarOnDesktop = async (page: Page): Promise<void> => {
  if ((page.viewportSize()?.width ?? 0) < 900) return;
  await repaintLocator(page, page.locator('aside').filter({ has: page.getByTestId('navigation-scroll') }));
};

// Repainting the badge alone can change antialiasing where it overlaps the bell.
const repaintNotificationBellAndBadge = (page: Page): Promise<void> =>
  repaintLocator(page, page.getByTestId('notification-badge'));

const courseTreeScroller = (page: Page): Locator => ((page.viewportSize()?.width ?? 0) < 900
  ? page.getByTestId('course-program-sheet')
  : page.locator('aside')).getByTestId('course-tree-scroll');

const pinnedHeaderProblems = (scroller: HTMLElement): string[] => {
  const box = scroller.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const header = [...scroller.querySelectorAll('[data-course-tree-module-header]')].find((node) => {
    const rect = node.getBoundingClientRect();
    return rect.top <= box.top + 1 && rect.bottom > box.top + 1;
  });
  if (header === undefined) return [`no module header is pinned at scrollTop ${String(scroller.scrollTop)}`];
  const rect = header.getBoundingClientRect();
  const problems: string[] = [];
  if (Math.abs(rect.top - box.top) >= 1) problems.push(`the pinned header starts ${String(rect.top - box.top)}px below the scroller top`);
  const background = getComputedStyle(header).backgroundColor;
  if (!background.startsWith('rgb(')) problems.push(`the pinned header background ${background} is not opaque`);
  for (const y of [box.top + 0.5, rect.bottom - 0.5]) {
    if (document.elementFromPoint(x, y)?.closest('[data-course-tree-module-header]') !== header) {
      problems.push(`the pinned header does not cover the point ${String(y - box.top)}px below the scroller top`);
    }
  }
  for (const row of scroller.querySelectorAll('[data-course-tree-row]:not([data-course-tree-module-header])')) {
    const rowRect = row.getBoundingClientRect();
    if (rowRect.top < rect.bottom - 1 && rowRect.bottom > rect.bottom + 1) problems.push(`"${row.textContent ?? ''}" is cut by the pinned header`);
  }
  const selected = scroller.querySelector('[data-course-tree-row][data-selected]')?.getBoundingClientRect();
  if (selected === undefined || selected.top < rect.bottom - 1 || selected.bottom > box.bottom + 1) {
    problems.push(`the active lesson row ${JSON.stringify(selected)} is not fully visible below the pinned header ending at ${String(rect.bottom)}`);
  }
  return problems;
};

const scrollPositionsWithUncoveredTopBand = (scroller: HTMLElement): number[] => {
  const box = scroller.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const headerHeight = scroller.querySelector('[data-course-tree-module-header]')?.getBoundingClientRect().height ?? 0;
  const treePadding = Number.parseFloat(getComputedStyle(scroller.querySelector('[data-testid="course-tree"]') ?? scroller).paddingTop);
  const start = scroller.scrollTop;
  const uncovered: number[] = [];
  for (let top = Math.ceil(treePadding) + 1; top <= scroller.scrollHeight - scroller.clientHeight; top += 3) {
    scroller.scrollTop = top;
    const covered = [box.top + 0.5, box.top + headerHeight - 0.5]
      .every((y) => document.elementFromPoint(x, y)?.closest('[data-course-tree-module-header]') instanceof Element);
    if (!covered) uncovered.push(top);
  }
  scroller.scrollTop = start;
  return uncovered;
};

const focusedRowProblem = (scroller: HTMLElement): string | null => {
  const row = document.activeElement?.closest('[role="treeitem"]')?.querySelector(':scope > [data-course-tree-row]');
  if (row === null || row === undefined) return 'no tree row has keyboard focus';
  if (row.hasAttribute('data-course-tree-module-header')) return null;
  const box = scroller.getBoundingClientRect();
  const headerBottom = Math.max(box.top, ...[...scroller.querySelectorAll('[data-course-tree-module-header]')]
    .map((node) => node.getBoundingClientRect())
    .filter((rect) => rect.top <= box.top + 1 && rect.bottom > box.top + 1)
    .map((rect) => rect.bottom));
  const rect = row.getBoundingClientRect();
  return rect.top < headerBottom - 1 || rect.bottom > box.bottom + 1
    ? `the focused row "${row.textContent ?? ''}" at ${String(rect.top)}..${String(rect.bottom)} is hidden by the pinned header ending at ${String(headerBottom)} or the scroller bottom at ${String(box.bottom)}`
    : null;
};

const assertPinnedModuleHeaderGeometry = async (page: Page): Promise<void> => {
  const scroller = courseTreeScroller(page);
  const initial = await scroller.evaluate((element) => element.scrollTop);
  assert(initial > 0, 'The active lesson in a long module must scroll the course tree so the module header pins');
  assert(await page.evaluate(() => window.scrollY) === 0, 'Scrolling the active lesson into the course tree must not scroll the document');
  const problems = await scroller.evaluate(pinnedHeaderProblems);
  assert(problems.length === 0, `The pinned module header must sit flush and opaque with no row above or under it: ${problems.join('; ')}`);
  const uncovered = await scroller.evaluate(scrollPositionsWithUncoveredTopBand);
  assert(uncovered.length === 0, `A module header must cover the top of the course tree at every scroll position; uncovered at scrollTop ${uncovered.join(', ')}`);
  const initialFocus = await page.evaluateHandle(() => document.activeElement);
  await scroller.locator('[role="treeitem"][aria-selected="true"]').focus();
  for (let press = 0; press < 10; press += 1) {
    await page.keyboard.press('ArrowUp');
    const problem = await scroller.evaluate(focusedRowProblem);
    assert(problem === null, `Keyboard focus must reveal the row below the pinned module header: ${problem ?? ''}`);
  }
  await initialFocus.evaluate((element) => {
    if (element instanceof HTMLElement && element !== document.body) element.focus();
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await scroller.evaluate((element, top) => { element.scrollTop = top; }, initial);
  await waitForPaint(page);
  const restored = await scroller.evaluate(pinnedHeaderProblems);
  assert(restored.length === 0, `The course tree must return to its auto-scrolled state before capture: ${restored.join('; ')}`);
};

export const domainChecklistRouting = (active: boolean): TenantRouting => {
  const domain = 'courses.example.org';
  return {
    tenantHost: 'workspace.example.org',
    storageCorsOrigins: ['https://workspace.example.org', `https://${domain}`],
    canonicalOrigin: `https://${domain}`,
    customDomainTarget: 'routing.example.org',
    apexDomainsSupported: false,
    canAddCustomDomain: true,
    customDomains: [{
      domain, verified: active, status: active ? 'active' : 'pending-dns',
      lastCheckedAt: null, lastError: null, storageCorsStatus: 'unknown',
      records: [
        { type: 'CNAME', name: domain, value: 'routing.example.org', purpose: 'routing', status: active ? 'verified' : 'pending' },
        { type: 'TXT', name: `_vercel.${domain}`, value: 'vc-domain-verify=courses.example.org,challenge', purpose: 'ownership', status: 'verified' },
      ],
    }],
  };
};

const prepareDomainChecklist = async (page: Page, active: boolean): Promise<ScreenPreparation> => {
  const handler = async (route: Route): Promise<void> => {
    await route.fulfill({ json: { ok: true, data: { routing: domainChecklistRouting(active) } } });
  };
  await page.route('**/api/tenant/routing', handler);
  return {
    renderingInputsReady: Promise.resolve(),
    cleanup: () => page.unroute('**/api/tenant/routing', handler),
  };
};

export const SCREENS: readonly ScreenSpec[] = [
  {
    name: 'login',
    auth: 'public',
    path: '/login',
    host: 'localhost',
    ready: (page) => page.getByTestId('login-email').waitFor(visible),
  },
  {
    name: 'login-resolve-error',
    auth: 'public',
    path: '/login',
    fixtureName: 'login',
    viewports: ['mobile'],
    ready: (page) => page.getByTestId('sign-in-rate-limited').waitFor(visible),
  },
  {
    name: 'login-tenant',
    auth: 'public',
    path: '/login',
    fixtureName: 'login',
    ready: (page) => page.getByTestId('login-email').waitFor(visible),
  },
  {
    name: 'forgot-password',
    auth: 'public',
    path: '/forgot-password',
    ready: (page) => page.getByTestId('forgot-password-email').waitFor(visible),
  },
  {
    name: 'reset-password',
    auth: 'public',
    path: '/reset-password?token=visual-reset-token',
    ready: (page) => page.getByTestId('reset-password').waitFor(visible),
  },
  {
    name: 'reset-password-invalid',
    auth: 'public',
    path: '/reset-password?error=INVALID_TOKEN',
    ready: (page) => page.getByTestId('reset-invalid-token').waitFor(visible),
  },
  {
    name: 'checkout',
    auth: 'public',
    path: '/checkout/product-studio-course-101',
    ready: async (page) => {
      await page.getByTestId('checkout-pay-cta').waitFor(visible);
      if ((page.viewportSize()?.width ?? 0) < 896) {
        const toggle = page.getByTestId('checkout-summary-toggle');
        await toggle.waitFor(visible);
        await page.getByTestId('checkout-mobile-summary-total').waitFor(visible);
        if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
      }
      const summary = page.getByTestId('checkout-summary');
      await summary.getByRole('heading', { name: 'Together 101 Course', exact: true }).waitFor(visible);
      await summary.getByTestId('checkout-summary-total').waitFor(visible);
    },
  },
  {
    name: 'marketing-preferences',
    auth: 'public',
    tenantSlug: 'akademia',
    path: '/u/unsubscribe_akademia_visual_123456?lang=en',
    ready: (page) => page.getByTestId('marketing-preferences').waitFor(visible),
  },
  {
    name: 'hosted-legal-document',
    auth: 'public',
    tenantSlug: 'akademia',
    path: '/legal/privacy-policy/v/1?lang=en',
    ready: (page) => page.getByTestId('hosted-legal-document').waitFor(visible),
  },
  {
    name: 'marketing-confirmation-success',
    auth: 'public',
    tenantSlug: 'akademia',
    path: '/marketing/confirm/confirmation_akademia_visual_123456?lang=en',
    ready: (page) => page.getByTestId('marketing-confirmation-success').waitFor(visible),
  },
  {
    name: 'marketing-confirmation-expired',
    auth: 'public',
    tenantSlug: 'akademia',
    path: '/marketing/confirm/expired_confirmation_visual_123456?lang=en',
    ready: (page) => page.getByTestId('marketing-confirmation-expired').waitFor(visible),
  },
  {
    name: 'marketing-signup-form',
    auth: 'public',
    tenantSlug: 'akademia',
    fixtureName: 'panel-marketing-forms',
    path: '/marketing/forms/newsletter?lang=en',
    ready: (page) => page.getByTestId('marketing-signup-form').waitFor(visible),
  },
  {
    name: 'marketing-signup-thanks',
    auth: 'public',
    tenantSlug: 'akademia',
    fixtureName: 'panel-marketing-forms',
    path: '/marketing/forms/newsletter/thanks?lang=en',
    ready: (page) => page.getByTestId('marketing-signup-thanks').waitFor(visible),
  },
  {
    name: 'anon-home-branded',
    auth: 'public',
    tenantSlug: 'akademia',
    path: '/',
    ready: async (page) => {
      await page.getByTestId('anon-offer').waitFor(visible);
      await page.getByTestId('tenant-logo').first().waitFor(visible);
    },
  },
  {
    name: 'anon-home-tiles',
    auth: 'public',
    path: '/',
    ready: async (page) => {
      await page.getByTestId('anon-home-feed').waitFor(visible);
      await page.getByTestId('anon-courses').waitFor(visible);
      await page.getByTestId('anon-locked').waitFor(visible);
      await page.getByTestId('course-cover-course-js').waitFor(visible);
    },
    settled: async (page) => {
      await page
        .getByTestId('anon-courses')
        .evaluate((element) => element.scrollIntoView({ block: 'start' }));
    },
  },
  {
    name: 'anon-course',
    auth: 'public',
    path: '/my/courses/course-js',
    ready: async (page) => {
      await page.getByTestId('anon-course-program').waitFor(visible);
      await page.getByTestId('course-cover').waitFor(visible);
    },
    settled: async (page) => {
      if ((page.viewportSize()?.width ?? 0) >= 900) {
        await repaintLocator(page, page.getByTestId('anon-sidebar').locator('svg'));
      }
    },
  },
  {
    name: 'anon-space',
    auth: 'public',
    path: '/community/space-studio-community',
    fixtureName: 'anon-home-tiles',
    viewports: ['mobile'],
    ready: async (page) => {
      await page.getByTestId('anon-join-cta').waitFor(visible);
      await page.getByTestId('public-space-events').waitFor({ state: 'detached' });
      await page.getByTestId('public-post-body-post-community-hello').waitFor(visible);
    },
  },
  {
    // Waits target the LAST async element of each screen (waterfall queries),
    // otherwise a shot can land mid-load and produce a flaky golden.
    name: 'start',
    auth: 'member',
    path: '/start',
    ready: async (page) => {
      await page.getByTestId('start-continue-cta').waitFor(visible);
      await page.getByTestId('home-feed-post-post-club-challenge').waitFor(visible);
      await page.getByTestId('start-spaces').waitFor(visible);
      await page.getByTestId('start-courses').waitFor(visible);
      await page.getByTestId('start-locked').waitFor(visible);
      await waitForUnreadBadge(page);
    },
  },
  {
    name: 'start-menu-sheet',
    auth: 'member',
    path: '/start',
    viewports: ['mobile'],
    ready: async (page) => {
      await page.getByTestId('member-tab-menu').click();
      await page.getByTestId('member-menu-sheet').waitFor(visible);
      await page.getByTestId('sidebar-course-course-js').waitFor(visible);
      await page.getByTestId('sidebar-space-space-studio-club-js').waitFor(visible);
      // The sheet covers its trigger, so the click position can hover an account action.
      await page.mouse.move(0, 0);
    },
    settled: async (page) => {
      // The opening sheet moves its sign-out row under the menu trigger's pointer position.
      await page.mouse.move(0, 0);
    },
  },
  {
    name: 'search',
    auth: 'member',
    path: '/search',
    ready: async (page) => {
      await page.getByTestId('search-input').fill('lesson');
      await page.getByTestId('search-space-space-studio-community').waitFor(visible);
      await page.getByTestId('search-lesson-lesson-js-variables-1').waitFor(visible);
      await page.getByTestId('search-lesson-lesson-js-dom-1').waitFor(visible);
    },
  },
  {
    name: 'my-courses',
    auth: 'member',
    path: '/my',
    ready: async (page) => {
      await page.getByTestId('course-card-course-js').waitFor(visible);
      await page.getByTestId('course-progress-course-js').waitFor(visible);
      await waitForUnreadBadge(page);
    },
  },
  {
    name: 'course',
    auth: 'member',
    path: '/my/courses/course-js',
    ready: async (page) => {
      await page.getByTestId('progress-percent').waitFor(visible);
      await page.getByTestId('continue-cta').waitFor(visible);
      await page.getByTestId('course-cover').waitFor(visible);
      await page.getByTestId('course-discussion-search').waitFor(visible);
      await waitForUnreadBadge(page);
    },
    settled: repaintNotificationBellAndBadge,
  },
  {
    name: 'course-long-curriculum',
    fixtureName: 'course',
    auth: 'member',
    path: '/my/courses/course-js',
    viewports: ['desktop', 'mobile'],
    fullPage: true,
    ready: async (page) => {
      await page.getByTestId('course-discussion-search').waitFor(visible);
      await page.getByTestId('course-cover').waitFor(visible);
      await waitForUnreadBadge(page);
    },
    settled: async (page) => {
      const desktop = (page.viewportSize()?.width ?? 0) >= 900;
      const sidebar = page.locator('aside').filter({ has: page.getByTestId('course-sidebar') });
      const appBar = page.locator('header').filter({ has: page.getByTestId('shell-breadcrumbs') });
      const viewportHeight = page.viewportSize()?.height ?? 0;
      for (const atBottom of [false, true]) {
        await page.evaluate((bottom) => window.scrollTo(0, bottom ? document.documentElement.scrollHeight : 0), atBottom);
        await waitForPaint(page);
        if (!desktop) continue;
        const bounds = await sidebar.boundingBox();
        const barBounds = await appBar.boundingBox();
        const geometry = await sidebar.evaluate((element) => {
          const style = getComputedStyle(element);
          const ancestors = [];
          for (let node = element.parentElement; node !== null; node = node.parentElement) {
            const ancestorStyle = getComputedStyle(node);
            ancestors.push({ tag: node.tagName, overflowX: ancestorStyle.overflowX, overflowY: ancestorStyle.overflowY });
          }
          return { tag: element.tagName, position: style.position, top: style.top, maxHeight: style.maxHeight, alignSelf: style.alignSelf, overflowY: style.overflowY, scrollY: window.scrollY, ancestors };
        });
        const diagnostic = JSON.stringify({ atBottom, bounds, barBounds, viewportHeight, geometry });
        console.log(`Course sidebar geometry: ${diagnostic}`);
        assert(bounds !== null && barBounds !== null && barBounds.height > 0
          && Math.abs(barBounds.y) < 1
          && Math.abs(bounds.y - barBounds.height) < 1
          && Math.abs(bounds.height - (viewportHeight - barBounds.height)) < 1,
        `Course sidebar must fill the viewport beside the app bar at both scroll positions: ${diagnostic}`);
        assert(geometry.tag === 'ASIDE' && geometry.position === 'sticky' && geometry.alignSelf === 'flex-start'
          && geometry.overflowY === 'auto'
          && Math.abs(Number.parseFloat(geometry.top) - barBounds.height) < 1
          && Math.abs(Number.parseFloat(geometry.maxHeight) - bounds.height) < 1
          && geometry.ancestors.every((ancestor) => ancestor.overflowX === 'visible' && ancestor.overflowY === 'visible'),
        `Course sidebar must stay sticky without ancestor overflow clipping: ${diagnostic}`);
      }
      assert(await page.evaluate(() => window.scrollY > 0), 'Long curriculum must scroll the document');
      if (!desktop) {
        await page.getByTestId('program-button').click();
        await page.getByTestId('course-program-sheet').waitFor(visible);
      }
      const tree = (desktop ? sidebar : page.getByTestId('course-program-sheet')).getByTestId('course-tree-scroll');
      const documentScroll = await page.evaluate(() => window.scrollY);
      const treeScroll = await tree.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        return { top: element.scrollTop, height: element.clientHeight, scrollHeight: element.scrollHeight, overflowY: getComputedStyle(element).overflowY };
      });
      await waitForPaint(page);
      assert(treeScroll.overflowY === 'auto' && treeScroll.top > 0
        && Math.abs(treeScroll.top + treeScroll.height - treeScroll.scrollHeight) < 1,
      `Long curriculum must scroll to its bottom internally: ${JSON.stringify(treeScroll)}`);
      assert(await page.evaluate(() => window.scrollY) === documentScroll, 'Curriculum scrolling must not scroll the document');
      await tree.evaluate((element) => { element.scrollTop = 0; });
      if (!desktop) {
        await page.keyboard.press('Escape');
        await page.getByTestId('course-program-sheet').waitFor({ state: 'hidden' });
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      if (!desktop) {
        await page.mouse.move(0, 0);
        await page.getByTestId('program-button').blur();
      }
      await waitForPaint(page);
      if (!desktop) {
        assert(await page.getByTestId('program-button').evaluate((button) => !button.matches(':hover, :focus')),
          'The closed program sheet trigger must not remain hovered or focused during capture');
      }
      await repaintNotificationBellAndBadge(page);
    },
  },
  {
    name: 'my-products',
    auth: 'member',
    path: '/my/products',
    ready: async (page) => {
      await page.getByTestId('my-product-product-js-full').waitFor(visible);
      await page.getByTestId('download-download-asset-workbook-v2').waitFor(visible);
    },
  },
  {
    name: 'product-stub',
    auth: 'member',
    path: '/my/course/product-js-full',
    ready: (page) => page.getByTestId('product-course-links').waitFor(visible),
  },
  {
    name: 'account',
    auth: 'member',
    path: '/account',
    ready: (page) => page.getByTestId('account-email').waitFor(visible),
  },
  {
    name: 'course-not-found',
    auth: 'member',
    path: '/my/courses/course-does-not-exist',
    ready: (page) => page.locator('[data-state="not-found"]').waitFor(visible),
  },
  {
    name: 'route-not-found',
    auth: 'public',
    path: '/checkout/product-studio-course-101',
    fixtureName: 'checkout',
    viewports: ['desktop', 'mobile'],
    ready: (page) => page.getByTestId('route-not-found-start').waitFor(visible),
  },
  {
    name: 'lesson-locked',
    auth: 'member-free',
    path: '/my/courses/course-js/lessons/lesson-js-variables-2',
    ready: async (page) => {
      await page.getByTestId('locked-lesson-upsell').waitFor(visible);
      await page.getByTestId('unlock-lesson-cta').waitFor(visible);
    },
  },
  {
    name: 'lesson',
    auth: 'member',
    fullPage: true,
    path: '/my/courses/course-js/lessons/lesson-js-variables-1',
    ready: async (page) => {
      await page.getByTestId('member-breadcrumbs').waitFor(visible);
      await page.getByTestId('discussion-composer-input').waitFor(visible);
      await page.getByTestId('author-chip-post-js-variables-q-r2').waitFor(visible);
      await page.getByTestId('lesson-reading-preview').waitFor(visible);
    },
  },
  ...['light', 'dark'].map((colorScheme): ScreenSpec => ({
    name: `lesson-lightbox-${colorScheme}`,
    fixtureName: 'lesson',
    auth: 'member',
    path: '/my/courses/course-js/lessons/lesson-js-variables-1',
    viewports: ['desktop', 'mobile'],
    isolateCapture: true,
    ready: async (page) => {
      // Only a trusted pointer click leaves the close button without a focus ring; story play clicks are synthetic.
      if (new URL(page.url()).searchParams.get('id') === LIGHTBOX_POINTER_STORY) await page.getByTestId('lesson-html').locator('img[role="button"]').click();
      const lightbox = page.getByTestId('lesson-image-lightbox');
      await lightbox.waitFor(visible);
      await lightbox.locator('[data-slot="close"]').waitFor(visible);
      await lightbox.locator('img').evaluate(async (image) => {
        if (image instanceof HTMLImageElement) await image.decode();
      });
    },
    settled: async (page) => {
      // The lesson image can finish loading after the overlay opens and move the footer bar under the scrim; only the mobile captures showed it.
      if ((page.viewportSize()?.width ?? 0) < 900) {
        await repaintLocator(page, page.locator('footer').filter({ has: page.getByTestId('prev-lesson') }));
      }
    },
  })),
  {
    name: 'lesson-long-module',
    fixtureName: 'lesson',
    auth: 'member',
    path: '/my/courses/course-js/lessons/lesson-js-variables-1',
    viewports: ['desktop', 'mobile'],
    isolateCapture: true,
    ready: async (page) => {
      if ((page.viewportSize()?.width ?? 0) < 900) {
        await page.getByTestId('program-button').click();
        await page.getByTestId('course-program-sheet').waitFor(visible);
      }
      await courseTreeScroller(page).locator('[data-course-tree-row][data-selected]').waitFor(visible);
    },
    settled: assertPinnedModuleHeaderGeometry,
  },
  {
    name: 'community',
    auth: 'member',
    path: '/community',
    ready: async (page) => {
      await page.getByTestId('space-card-space-studio-community').waitFor(visible);
      await page.getByTestId('space-card-space-studio-club-js').waitFor(visible);
      await waitForUnreadBadge(page);
    },
  },
  {
    name: 'space-feed',
    auth: 'member',
    path: '/community/space-studio-community',
    ready: async (page) => {
      await page.getByTestId('post-body-post-community-hello').waitFor(visible);
      await page.getByTestId('reaction-post-community-hello-👍').waitFor(visible);
      await page.getByTestId('space-follow-toggle').waitFor(visible);
      await waitForUnreadBadge(page);
      await waitForFixtureCall(page, 'markSpaceSeen:[{"spaceId":"space-studio-community"}]');
    },
  },
  {
    name: 'boot-splash',
    auth: 'creator',
    path: '/panel',
    prepare: prepareBootSplash,
    ready: async (page) => {
      const splash = page.getByTestId('tenant-gate-pending');
      await splash.getByText('Loading…').waitFor(visible);
      await splash.getByTestId('brand-loader-core').waitFor(visible);
      await splash.getByTestId('brand-loader-ring').waitFor(visible);
    },
    waitForNetworkIdle: false,
    // The neutral splash compresses to about 6 KiB; the ready step and BrandLoader.test.tsx guard its content instead.
    minBytes: 4 * 1024,
  },
  {
    name: 'panel-spaces',
    auth: 'creator',
    path: '/panel/spaces',
    ready: async (page) => {
      await page.getByTestId('space-manage-space-studio-community').waitFor(visible);
      await page.getByTestId('space-manage-space-studio-club-js').waitFor(visible);
    },
  },
  {
    name: 'panel-dashboard',
    auth: 'creator',
    path: '/panel',
    ready: async (page) => {
      const desktop = (page.viewportSize()?.width ?? 0) >= DASHBOARD_ASIDE_MIN_WIDTH;
      await page.getByTestId('tenant-setup-checklist').waitFor(visible);
      await page.getByTestId('onboarding-checklist').waitFor(visible);
      await page.getByTestId('dashboard-tile-revenue').waitFor(visible);
      await page.getByTestId('dashboard-member-row').first().waitFor(visible);
      if (!desktop) return;
      await page.getByTestId('dashboard-getting-started').waitFor(visible);
      if (page.viewportSize()?.width === 1440) {
        const tiles = page.getByTestId('dashboard-tiles');
        const firstRowCount = await tiles.evaluate((grid) => {
          const firstTop = grid.firstElementChild?.getBoundingClientRect().top;
          return [...grid.children].filter((tile) => tile.getBoundingClientRect().top === firstTop).length;
        });
        assert(firstRowCount === 4, `Dashboard must have four tiles in the first row, found ${firstRowCount}`);
      }
      const memberLink = page.getByTestId('dashboard-member-row').first();
      await memberLink.waitFor(visible);
      const hit = await memberLink.evaluate((element) => {
        const scrollY = window.scrollY;
        let rect = element.getBoundingClientRect();
        if (rect.top + rect.height / 2 >= window.innerHeight) {
          element.scrollIntoView({ block: 'center', behavior: 'instant' });
          rect = element.getBoundingClientRect();
        }
        const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        if (window.scrollY !== scrollY) window.scrollTo({ top: scrollY, behavior: 'instant' });
        return { clear: top !== null && (element === top || element.contains(top)), topTestId: top instanceof HTMLElement ? top.dataset['testid'] ?? null : null, topTag: top?.tagName ?? null };
      });
      assert(hit.clear, `Dashboard member row link must not be covered: ${JSON.stringify(hit)}`);
    },
  },
  {
    name: 'panel-settings-domains',
    auth: 'creator',
    path: '/panel/settings#domains',
    prepare: (page) => prepareDomainChecklist(page, false),
    ready: async (page) => {
      await page.getByTestId('tenant-domain-courses.example.org').waitFor(visible);
      await page.getByTestId('storefront-settings').waitFor(visible);
      await page.getByTestId('surface-preview').waitFor(visible);
    },
    settled: async (page) => {
      // The initial hash jump can precede font layout and leave stale sticky-layer pixels.
      await page.evaluate(() => window.scrollTo(0, 0));
      await waitForPaint(page);
      await page.locator('#domains').evaluate((element) => element.scrollIntoView({ block: 'start' }));
    },
  },
  {
    name: 'panel-settings-storefront',
    auth: 'creator',
    path: '/panel/settings#storefront',
    fixtureName: 'panel-settings-domains',
    ready: async (page) => {
      await waitForFixtureCall(page, 'getTenantSettings:[]');
      await page.locator('#storefront-external-origin').waitFor(visible);
      await page.getByTestId('surface-preview').waitFor(visible);
      await scrollSettingsSectionIntoView(page, 'storefront-settings');
    },
    settled: async (page) => {
      await page.evaluate(() => window.scrollTo(0, 0));
      await waitForPaint(page);
      await scrollSettingsSectionIntoView(page, 'storefront-settings');
      await repaintPanelSidebarOnDesktop(page);
    },
  },
  {
    name: 'panel-settings-security',
    auth: 'creator',
    path: '/panel/settings#security',
    ready: async (page) => {
      await page.getByTestId('security-reset-password').waitFor(visible);
      await scrollSettingsSectionIntoView(page, 'security-settings');
    },
    settled: (page) => scrollSettingsSectionIntoView(page, 'security-settings'),
  },
  {
    name: 'panel-settings-team',
    auth: 'creator',
    path: '/panel/settings#team',
    fixtureName: 'panel-settings-security',
    ready: async (page) => {
      await waitForFixtureCall(page, 'listTenantTeam:[]');
      await page.getByRole('button', { name: en.tenantTeam.invite, exact: true }).waitFor(visible);
      await scrollSettingsSectionIntoView(page, 'team-settings');
    },
    settled: (page) => scrollSettingsSectionIntoView(page, 'team-settings'),
  },
  {
    name: 'panel-settings-security-unusable-passkey',
    auth: 'creator',
    path: '/panel/settings#security',
    fixtureName: 'panel-settings-security',
    ready: async (page) => {
      await page.getByTestId('passkey-unusable-former-domain').waitFor(visible);
      await scrollSettingsSectionIntoView(page, 'passkey-laptop');
    },
    settled: (page) => scrollSettingsSectionIntoView(page, 'passkey-laptop'),
  },
  {
    name: 'panel-settings-redirects',
    auth: 'creator',
    path: '/panel/settings/redirects',
    ready: async (page) => {
      await page.getByTestId('redirect-row-redirect-studio-course-js').waitFor(visible);
      await page.getByTestId('redirect-row-redirect-studio-offer').waitFor(visible);
    },
  },
  {
    name: 'panel-settings-redirects-edit',
    auth: 'creator',
    path: '/panel/settings/redirects',
    fixtureName: 'panel-settings-redirects',
    ready: async (page) => {
      await page.getByRole('heading', { name: en.redirects.editHeading }).waitFor(visible);
      await waitForStoredRedirectTarget(page);
    },
  },
  {
    name: 'panel-storage-wizard',
    auth: 'creator',
    path: '/panel/integrations#storage',
    ready: (page) => page.getByTestId('storage-provider-step').waitFor(visible),
    settled: async (page) => {
      await page.getByTestId('storage-wizard').evaluate((element) =>
        element.scrollIntoView({ block: 'start' }),
      );
    },
    // CORS instructions contain the ephemeral authoring origin.
    mask: (page) => [page.locator('[data-testid^="storage-cors-origin-"]'), page.getByTestId('storage-cors-json')],
  },
  {
    name: 'panel-storage-wizard-connection',
    auth: 'creator',
    path: '/panel/integrations#storage',
    fixtureName: 'panel-storage-wizard',
    ready: (page) => page.getByTestId('storage-connection-step').waitFor(visible),
    settled: async (page) => {
      await page.getByTestId('storage-wizard').evaluate((element) =>
        element.scrollIntoView({ block: 'start' }),
      );
    },
    mask: (page) => [page.locator('[data-testid^="storage-cors-origin-"]')],
  },
  {
    name: 'panel-lesson-attachments',
    auth: 'creator',
    path: '/panel/lessons/lesson-js-variables-1',
    ready: (page) => page.getByTestId('lesson-attachments-empty').waitFor(visible),
    settled: async (page) => {
      await page.locator('#block-1-html').evaluate((element) => { element.scrollTop = element.scrollHeight; });
      await page.getByTestId('lesson-attachments-editor').evaluate((element) =>
        element.scrollIntoView({ block: 'start' }),
      );
    },
  },
  {
    name: 'panel-products',
    auth: 'creator',
    path: '/panel/products',
    ready: (page) => page.getByTestId('product-row').first().waitFor(visible),
  },
  {
    name: 'panel-product-downloads',
    auth: 'creator',
    path: '/panel/products/product-download-workbook',
    ready: async (page) => {
      await page.getByRole('link', { name: 'member-studio-active', exact: true }).waitFor(visible);
      await page.waitForFunction(() => !(document.activeElement instanceof HTMLInputElement) && !(document.activeElement instanceof HTMLTextAreaElement));
    },
    settled: async (page) => {
      await page.getByTestId('download-copy-lookup').evaluate((element) => {
        window.scrollTo(0, window.scrollY + element.getBoundingClientRect().top - 72);
      });
    },
  },
  {
    name: 'panel-coupons',
    auth: 'creator',
    path: '/panel/sales/coupons',
    ready: (page) => page.getByTestId('coupon-row').first().waitFor(visible),
  },
  {
    name: 'panel-coupon-create',
    auth: 'creator',
    path: '/panel/sales/coupons/new',
    ready: (page) => page.locator('#coupon-code').waitFor(visible),
  },
  {
    name: 'panel-coupon-detail',
    auth: 'creator',
    path: '/panel/sales/coupons/coupon-studio-partner20',
    ready: (page) => page.getByText(en.coupons.timeSeries).waitFor(visible),
  },
  {
    name: 'panel-order-detail',
    auth: 'creator',
    path: '/panel/sales/order-studio-active-js',
    ready: async (page) => {
      await page.getByText('PARTNER20').waitFor(visible);
      await page.getByText(en.buyerTimeline.empty, { exact: true }).waitFor(visible);
    },
  },
  {
    name: 'panel-order-billing-correction',
    auth: 'creator',
    path: '/panel/sales/order-studio-active-js',
    fixtureName: 'panel-order-detail',
    ready: (page) => page.getByRole('dialog', { name: en.billingCorrection.action, exact: true }).waitFor(visible),
  },
  {
    name: 'panel-order-ksef-invoice-preview',
    auth: 'creator',
    path: '/panel/sales/order-studio-active-js',
    fixtureName: 'panel-order-detail',
    ready: (page) => page.getByRole('dialog', { name: en.sales.invoicePreview.action, exact: true })
      .getByText(en.sales.invoicePreview.pass, { exact: true }).waitFor(visible),
  },
  {
    name: 'panel-marketing-contacts',
    auth: 'creator',
    path: '/panel/marketing/contacts',
    ready: (page) => page.getByRole('table', { name: en.directory.contactsTitle, exact: true }).waitFor(visible),
  },
  {
    name: 'panel-marketing-contact-detail',
    auth: 'creator',
    path: '/panel/marketing/contacts/contact-a3bf86238a1c',
    ready: (page) => page.getByText(en.buyerTimeline.empty, { exact: true }).waitFor(visible),
  },
  {
    name: 'panel-marketing-lists',
    auth: 'creator',
    path: '/panel/marketing/lists',
    ready: (page) => page.getByRole('table', { name: en.directory.listsTitle, exact: true }).waitFor(visible),
  },
  {
    name: 'panel-marketing-contact-import',
    auth: 'creator',
    path: '/panel/marketing/contacts/import',
    ready: (page) => page.locator('input[type="file"]').waitFor({ state: 'attached', timeout: 20000 }),
  },
  {
    name: 'panel-marketing-campaigns',
    auth: 'creator',
    path: '/panel/marketing/campaigns',
    ready: (page) => page.getByRole('heading', { name: 'Email campaigns' }).waitFor(visible),
  },
  {
    name: 'panel-marketing-activity',
    auth: 'creator',
    path: '/panel/marketing/activity',
    ready: (page) => page.getByTestId('scheduler-activity-row').first().waitFor(visible),
  },
  {
    name: 'panel-marketing-activity-detail',
    auth: 'creator',
    path: '/panel/marketing/activity/scheduler-run-studio-outbox',
    ready: (page) => page.getByText('SES rejected one message').last().waitFor(visible),
  },
  {
    name: 'panel-marketing-sends',
    auth: 'creator',
    path: '/panel/marketing/sends',
    ready: (page) => page.getByTestId('email-send-row').first().waitFor(visible),
  },
  {
    name: 'panel-marketing-send-detail',
    auth: 'creator',
    path: '/panel/marketing/sends/marketing/send-studio-marketing',
    ready: (page) => page.getByTestId('email-event').last().waitFor(visible),
  },
  {
    name: 'panel-marketing-send-detail-auth',
    auth: 'creator',
    path: '/panel/marketing/sends/transactional/send-studio-auth-magic-link',
    ready: (page) => page.getByTestId('email-event').last().waitFor(visible),
  },
  {
    name: 'panel-marketing-consents',
    auth: 'creator',
    path: '/panel/marketing/consents',
    ready: (page) => page.getByRole('heading', { name: 'Consent forms' }).waitFor(visible),
  },
  {
    name: 'panel-marketing-documents',
    auth: 'creator',
    path: '/panel/marketing/documents',
    ready: (page) => page.getByRole('heading', { name: 'Legal documents' }).waitFor(visible),
  },
  {
    name: 'panel-marketing-layouts',
    auth: 'creator',
    path: '/panel/marketing/layouts',
    ready: (page) => page.getByRole('heading', { name: en.marketing.layoutsTitle, exact: true }).waitFor(visible),
  },
  {
    name: 'panel-marketing-forms',
    auth: 'creator',
    path: '/panel/marketing/forms',
    ready: (page) => page.getByRole('table', { name: en.signupForms.title }).waitFor(visible),
  },
  {
    name: 'panel-integrations-email',
    auth: 'creator',
    path: '/panel/integrations#email',
    ready: (page) => page.getByRole('tab', { name: en.marketing.transactionalHeading }).waitFor(visible),
  },
  {
    name: 'panel-courses',
    auth: 'creator',
    path: '/panel/courses',
    ready: (page) => page.getByTestId('course-row').first().waitFor(visible),
    settled: async (page) => {
      if ((page.viewportSize()?.width ?? 0) >= 900) {
        await repaintLocator(page, page.locator('a:has(> .NewCourseCard-icon)'));
      }
    },
  },
  {
    name: 'panel-members',
    auth: 'creator',
    path: '/panel/members',
    ready: (page) => page.getByTestId('member-row').first().waitFor(visible),
  },
  {
    name: 'panel-course',
    auth: 'creator',
    isolateCapture: true,
    path: '/panel/courses/course-js',
    ready: (page) => page.getByTestId('module-card').first().waitFor(visible),
    settled: async (page) => {
      if ((page.viewportSize()?.width ?? 0) >= 900) {
        await repaintLocator(page, page.getByTestId('course-image-upload'));
      }
    },
  },
  {
    name: 'member-detail',
    auth: 'creator',
    path: '/panel/members/member-studio-active',
    ready: async (page) => {
      await page.getByTestId('member-purchase-row').first().waitFor(visible);
      await page.getByTestId('member-subscription-row').first().waitFor(visible);
      await page.getByTestId('grant-row').first().waitFor(visible);
    },
  },
  {
    name: 'member-email-timeline',
    auth: 'creator',
    path: '/panel/members/member-studio-active',
    ready: async (page) => {
      await page.getByRole('tab', { name: 'Emails' }).click();
      await page.getByTestId('member-email-send').first().waitFor(visible);
    },
  },
];

export class VisualFailure extends Error {}

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new VisualFailure(message);
}

export const includesViewport = (screen: ScreenSpec, viewport: (typeof VIEWPORTS)[number]): boolean =>
  (screen.viewports?.includes(viewport.name) ?? true)
  && (viewport.scope === 'all'
    || screen.name === 'checkout'
    || screen.auth === 'member'
    || screen.auth === 'member-free');
