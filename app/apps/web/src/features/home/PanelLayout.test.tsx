import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { useTheme } from '@mui/material/styles';
import { useQuery } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { surfaceKeySchema } from '#core/domain/surface-domain.js';

import { actions } from '../../api.js';
import { HostSurfaceOriginsContext, HostSurfacesContext, type HostSurfaceOrigins, type HostSurfaces } from '../../host-surfaces.js';
import { en } from '../../i18n/en.js';
import { pl } from '../../i18n/pl.js';
import { deterministicHue } from '../../lib/hue.js';
import { refreshForNotificationKind } from '../../notifications-data.js';
import { DashboardPanel } from './DashboardPanel.js';
import {
  PanelCoursesRoute,
  PanelIntegrationsRoute,
  PanelLessonsRoute,
  PanelMembersRoute,
  PanelProductsRoute,
  PanelSalesRoute,
  PanelSettingsRoute,
} from './panel-routes.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { applyBranding, withAccentTokens } from '../../theme-branding.js';
import { ThemeModeProvider } from '../../theme-mode.js';
import { createThemeForMode } from '../../theme.js';
import { PanelLayout } from './PanelLayout.js';
import { activeSubsection, studioSection, studioSubsections } from './studio-navigation.js';

const meWithTenant = {
  userId: 'u1',
  email: 'creator@together.dev',
  emailVerified: true,
  name: 'Demo',
  tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: null, banned: false },
};

const MarketingTestRoute = () => <div data-testid="marketing-route" />;
const ProposalsTestRoute = () => <div data-testid="proposals-route" />;
const ThemeProbeRoute = () => {
  const theme = useTheme();
  const offer = useQuery(actions.publicOffer);
  if (offer.data === undefined) return null;
  return <div data-testid="theme-probe" data-mode={theme.palette.mode} data-primary={theme.palette.primary.main} />;
};

const stubViewport = (isDesktop: boolean) => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: isDesktop,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }));
};

const commonHandlers = () => {
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ok: true, data: meWithTenant })),
    http.get('/api/products', () => HttpResponse.json({ ok: true, data: { products: [] } })),
    http.get('/api/products/access-issues', () => HttpResponse.json({ ok: true, data: { issues: [] } })),
    http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [] } })),
    http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [] } })),
    http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
    http.get('/api/members', () => HttpResponse.json({ ok: true, data: { members: [] } })),
    http.get('/api/spaces/staff', () => HttpResponse.json({ ok: true, data: { spaces: [] } })),
    http.get('/api/reports', () =>
      HttpResponse.json({ ok: true, data: { items: [], nextCursor: null, openCount: 3 } })),
    http.get('/api/dm-reports', () =>
      HttpResponse.json({ ok: true, data: { reports: [], nextCursor: null, openCount: 2 } })),
    http.get('/api/orders/consumer-sales-summary', ({ request }) => {
      const params = new URL(request.url).searchParams;
      return HttpResponse.json({ ok: true, data: { from: params.get('from'), to: params.get('to'), timezone: 'Europe/Warsaw', currency: 'PLN', rates: [], totals: { orderCount: 0, lineCount: 0, netCents: 0, vatCents: 0, grossCents: 0 }, orderIds: [], orders: [], generatedAt: '2026-12-01T10:00:00.000Z', details: [], refundsNeedingManualAllocation: { count: 0, grossCents: 0, rows: [] }, foreignOrders: [], crossBorderOrders: [], refundsToReconcile: [], ordersNeedingManualHandling: [] } }, { headers: { 'x-consumer-sales-version': '3' } });
    }),
    http.get('/api/sales/summary', () =>
      HttpResponse.json({
        ok: true,
        data: { summary: { revenueLast30Days: [], activeSubscriptions: 0, ordersLast30Days: 0 } },
      }),
    ),
    http.get('/api/orders', () =>
      HttpResponse.json({ ok: true, data: { orders: [], total: 0, page: 1, pageSize: 25 } }),
    ),
    http.get('/api/coupons/options', () =>
      HttpResponse.json({ ok: true, data: { coupons: [] } }),
    ),
    http.get('/api/orders/reconciliation', () =>
      HttpResponse.json({
        ok: true,
        data: { rows: [], checkedThrough: '2026-08-03T12:00:00.000Z' },
      }),
    ),
  );
};

const mockUnauthorizedSession = () => {
  server.use(
    http.get('/api/public/offer', () =>
      HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'no public offer' } }, { status: 404 }),
    ),
    http.get('/api/me', () =>
      HttpResponse.json(
        { ok: false, error: { code: 'unauthorized', message: 'sign in' } },
        { status: 401 },
      ),
    ),
  );
};

interface RenderPanelOptions {
  preventNavigation?: boolean;
  renderPanelOnLogin?: boolean;
  host?: { surfaces: HostSurfaces; origins: HostSurfaceOrigins | null };
}

const renderPanelAt = async (
  initialPath: string,
  { preventNavigation = false, renderPanelOnLogin = false, host = { surfaces: surfaceKeySchema.options, origins: null } }: RenderPanelOptions = {},
) => {
  const rootRoute = createRootRoute();
  const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: '/login', component: PanelLayout });
  const layoutRoute = createRoute({ getParentRoute: () => rootRoute, path: '/panel', component: PanelLayout });
  const indexRoute = createRoute({ getParentRoute: () => layoutRoute, path: '/', component: DashboardPanel });
  const productsRoute = createRoute({ getParentRoute: () => layoutRoute, path: 'products', component: PanelProductsRoute });
  const coursesRoute = createRoute({ getParentRoute: () => layoutRoute, path: 'courses', component: PanelCoursesRoute });
  const lessonsRoute = createRoute({ getParentRoute: () => layoutRoute, path: 'lessons', component: PanelLessonsRoute });
  const membersRoute = createRoute({ getParentRoute: () => layoutRoute, path: 'members', component: PanelMembersRoute });
  const salesRoute = createRoute({ getParentRoute: () => layoutRoute, path: 'sales', component: PanelSalesRoute });
  const integrationsRoute = createRoute({
    getParentRoute: () => layoutRoute,
    path: 'integrations',
    component: PanelIntegrationsRoute,
  });
  const settingsRoute = createRoute({ getParentRoute: () => layoutRoute, path: 'settings', component: PanelSettingsRoute });
  const marketingRoute = createRoute({
    getParentRoute: () => layoutRoute,
    path: 'marketing/campaigns',
    component: MarketingTestRoute,
  });
  const proposalsRoute = createRoute({ getParentRoute: () => layoutRoute, path: 'proposals', component: ProposalsTestRoute });
  const themeProbeRoute = createRoute({ getParentRoute: () => layoutRoute, path: 'theme-probe', component: ThemeProbeRoute });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      ...(renderPanelOnLogin ? [loginRoute] : []),
      layoutRoute.addChildren([
        indexRoute,
        productsRoute,
        coursesRoute,
        lessonsRoute,
        membersRoute,
        salesRoute,
        integrationsRoute,
        settingsRoute,
        marketingRoute,
        proposalsRoute,
        themeProbeRoute,
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
  await router.load();
  const navigateSpy = preventNavigation ? vi.spyOn(router, 'navigate').mockResolvedValue() : null;
  return {
    router,
    navigateSpy,
    ...renderWithProviders(
      <ThemeModeProvider>
        <HostSurfacesContext value={host.surfaces}>
          <HostSurfaceOriginsContext value={host.origins}>
            <RouterProvider router={router} />
          </HostSurfaceOriginsContext>
        </HostSurfacesContext>
      </ThemeModeProvider>,
    ),
  };
};

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Studio route mapping', () => {
  it.each([
    ['/panel', 'dashboard'],
    ['/panel/products/sales-links', 'products'],
    ['/panel/sales/coupons/new', 'products'],
    ['/panel/sales/order-1', 'sales'],
    ['/panel/lessons/lesson-1', 'courses'],
    ['/panel/members/member-1', 'members'],
    ['/panel/reports/report-1', 'spaces'],
    ['/panel/marketing/documents/document-1', 'marketingCampaigns'],
    ['/panel/integrations', 'integrations'],
    ['/panel/settings/redirects', 'settings'],
    ['/panel/orders/verify', 'sales'],
    ['/panel/proposals', null],
  ])('maps %s without changing its URL', (pathname, section) => {
    expect(studioSection(pathname ?? '')).toBe(section);
  });

  it('selects the most specific subsection and retains all ten Marketing surfaces', () => {
    const subsections = studioSubsections(en);
    expect(activeSubsection('/panel/products/sales-links', subsections['products'] ?? [])).toBe('/panel/products/sales-links');
    expect(subsections['marketingCampaigns']).toHaveLength(10);
  });
});

describe('Studio recovery banner', () => {
  const unreachableStudioOrigin = 'https://studio.example.net';

  const publicOrigins = { member: 'https://learn.example.net', storefront: window.location.origin, checkout: window.location.origin };
  const shopHostInRecovery = { surfaces: ['studio', 'storefront', 'checkout'], origins: publicOrigins } satisfies RenderPanelOptions['host'];
  const memberHostInRecovery = {
    surfaces: surfaceKeySchema.options, origins: { ...publicOrigins, studio: unreachableStudioOrigin },
  } satisfies RenderPanelOptions['host'];

  const answerAssignments = (answer: () => Response) => {
    const requested = vi.fn(answer);
    server.use(http.get('/api/tenant/surfaces', requested));
    return requested;
  };
  const assignmentsWith = (failure: { unreachableStudioOrigin?: string }) => () =>
    HttpResponse.json({ ok: true, data: { surfaces: { assignments: [], origins: [], ...failure } } });

  it.each([
    { name: 'does not publish the Studio address', host: shopHostInRecovery },
    { name: 'publishes the Studio address', host: memberHostInRecovery },
  ])('names the failing address and offers the owner the surfaces card on a host that $name', async ({ host }) => {
    commonHandlers();
    answerAssignments(assignmentsWith({ unreachableStudioOrigin }));
    await renderPanelAt('/panel', { host });

    const banner = await screen.findByTestId('studio-recovery-banner');
    expect(banner).toHaveTextContent(en.studioRecovery.explanation({ origin: unreachableStudioOrigin }));
    expect(banner).toHaveTextContent(unreachableStudioOrigin);
    expect(within(banner).getByRole('link', { name: en.studioRecovery.changeAddress })).toHaveAttribute('href', '/panel/settings#surfaces');
  });

  it('explains the address without the settings link to staff who cannot change it', async () => {
    commonHandlers();
    server.use(http.get('/api/me', () =>
      HttpResponse.json({ ok: true, data: { ...meWithTenant, tenant: { ...meWithTenant.tenant, staffRole: 'admin' } } })));
    answerAssignments(assignmentsWith({ unreachableStudioOrigin }));
    await renderPanelAt('/panel', { host: shopHostInRecovery });

    const banner = await screen.findByTestId('studio-recovery-banner');
    expect(banner).toHaveTextContent(unreachableStudioOrigin);
    expect(within(banner).queryByRole('link')).not.toBeInTheDocument();
  });

  it.each([
    { name: 'report no failure', answer: assignmentsWith({}) },
    {
      name: 'are refused to the session',
      answer: () => HttpResponse.json({ ok: false, error: { code: 'forbidden', message: 'Forbidden' } }, { status: 403 }),
    },
  ])('stays away when the surface assignments $name', async ({ answer }) => {
    commonHandlers();
    const requested = answerAssignments(answer);
    await renderPanelAt('/panel', { host: shopHostInRecovery });
    await screen.findByTestId('dashboard-tiles');
    await waitFor(() => expect(requested).toHaveBeenCalled());
    expect(screen.queryByTestId('studio-recovery-banner')).not.toBeInTheDocument();
  });

  it('stays away on the assigned Studio host itself and asks for nothing', async () => {
    commonHandlers();
    const requested = answerAssignments(assignmentsWith({ unreachableStudioOrigin: window.location.origin }));
    await renderPanelAt('/panel', { host: { surfaces: ['studio'], origins: { ...publicOrigins, studio: window.location.origin } } });
    await screen.findByTestId('dashboard-tiles');
    expect(requested).not.toHaveBeenCalled();
    expect(screen.queryByTestId('studio-recovery-banner')).not.toBeInTheDocument();
  });

  it('has its own Polish copy that names the address', () => {
    expect(pl.studioRecovery.explanation({ origin: unreachableStudioOrigin })).toContain(unreachableStudioOrigin);
    expect(pl.studioRecovery.explanation({ origin: unreachableStudioOrigin })).not.toBe(en.studioRecovery.explanation({ origin: unreachableStudioOrigin }));
    expect(pl.studioRecovery.changeAddress).not.toBe(en.studioRecovery.changeAddress);
  });
});

describe('Creator panel routing', () => {
  it('updates Studio titles on navigation and clears a title-less route', async () => {
    commonHandlers();
    const { router } = await renderPanelAt('/panel');
    await waitFor(() => expect(document.title).toBe(`${en.dashboard.heading} · Studio · Acme`));
    await act(() => router.navigate({ to: '/panel/products' }));
    await waitFor(() => expect(document.title).toBe(`${en.navigationGroups.offer} · Studio · Acme`));
    await act(() => router.navigate({ to: '/panel/marketing/campaigns' }));
    await waitFor(() => expect(document.title).toBe('Acme'));
  });

  it('renders only the branded splash while the session is pending', async () => {
    server.use(
      http.get('/api/me', async () => {
        await delay('infinite');
        return HttpResponse.json({ ok: true, data: meWithTenant });
      }),
    );

    await renderPanelAt('/panel');

    expect(await screen.findByRole('status', { name: en.tenant.openingWorkspace })).toBeInTheDocument();
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dashboard-tiles')).not.toBeInTheDocument();
  });

  it.each(['panel', 'Panel'])('keeps the splash visible while redirecting an unauthorized /%s visitor', async (segment) => {
    mockUnauthorizedSession();

    const { navigateSpy } = await renderPanelAt(`/${segment}/settings?source=domains#domains`, { preventNavigation: true });

    expect(await screen.findByRole('status', { name: en.tenant.openingWorkspace })).toBeInTheDocument();
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith({
      href: `/login?returnTo=%2F${segment}%2Fsettings%3Fsource%3Ddomains%23domains`,
      replace: true,
    }));
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('does not redirect again when the layout is still mounted at /login', async () => {
    mockUnauthorizedSession();

    const { navigateSpy, queryClient } = await renderPanelAt('/login?returnTo=%2Fpanel', {
      preventNavigation: true,
      renderPanelOnLogin: true,
    });

    expect(await screen.findByRole('status', { name: en.tenant.openingWorkspace })).toBeInTheDocument();
    await waitFor(() => expect(queryClient.getQueryState(actions.me.queryKey)?.error).toMatchObject({
      appError: { code: 'unauthorized' },
    }));
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it.each([
    [
      'tenant-less visitor',
      { ...meWithTenant, tenant: null },
      '/',
    ],
    [
      'member-only visitor',
      { ...meWithTenant, tenant: { ...meWithTenant.tenant, staffRole: null } },
      '/my',
    ],
  ])('keeps the branded splash visible while redirecting a %s', async (_label, me, destination) => {
    server.use(http.get('/api/me', () => HttpResponse.json({ ok: true, data: me })));

    const { navigateSpy } = await renderPanelAt('/panel', { preventNavigation: true });

    expect(await screen.findByRole('status', { name: en.tenant.openingWorkspace })).toBeInTheDocument();
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith({ href: destination, replace: false }));
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('renders nine flat sections and puts preferences in the avatar menu', async () => {
    stubViewport(true);
    commonHandlers();
    await renderPanelAt('/panel/members');
    await screen.findByTestId('reports-open-count');
    const navigation = screen.getByRole('navigation', { name: en.sections.aria });
    const entries = navigation.querySelectorAll('[data-testid^="section-"]');
    expect([...entries].map((entry) => entry.textContent)).toEqual([
      en.sections.dashboard, en.navigationGroups.offer, en.sections.sales, en.sections.courses,
      en.sections.members, en.navigationGroups.community + '5', en.navigationGroups.marketing,
      en.sections.integrations, en.sections.settings,
    ]);
    expect(navigation.querySelector('[aria-expanded]')).toBeNull();
    expect(screen.getByTestId('section-members')).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByTestId('reports-open-count')).toHaveTextContent('5');
    expect(screen.getByTestId('reports-open-count')).toHaveAccessibleName(en.reports.navBadge({ count: 5 }));
    const paths = [...entries].map((entry) => entry.querySelector('path')?.getAttribute('d'));
    expect(new Set(paths).size).toBe(9);
    expect(screen.queryByTestId('color-scheme-switcher')).toBeNull();
    expect(screen.queryByTestId('language-switcher')).toBeNull();
    expect(screen.getByTestId('command-palette-trigger')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('user-menu'));
    expect(screen.getByTestId('color-scheme-switcher')).toBeInTheDocument();
    expect(screen.getByTestId('language-switcher')).toBeInTheDocument();
  });

  it.each(['/api/reports', '/api/dm-reports'])('hides partial report counts while %s is pending', async (endpoint) => {
    stubViewport(true);
    commonHandlers();
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.get(endpoint, async () => {
      await pending;
      return HttpResponse.json({ ok: true, data: endpoint === '/api/reports'
        ? { items: [], nextCursor: null, openCount: 3 }
        : { reports: [], nextCursor: null, openCount: 2 } });
    }));
    const { queryClient } = await renderPanelAt('/panel/members');
    const successfulQuery = endpoint === '/api/reports'
      ? actions.dmReports({ status: 'open', limit: 1 })
      : actions.reports({ status: 'open', limit: 1 });
    try {
      await waitFor(() => expect(queryClient.getQueryState(successfulQuery.queryKey)?.status).toBe('success'));
      expect(screen.getByTestId('section-spaces')).toHaveAccessibleName(en.navigationGroups.community);
      expect(screen.queryByTestId('reports-open-count')).not.toBeInTheDocument();
    } finally {
      release();
    }
    expect(await screen.findByTestId('reports-open-count')).toHaveAccessibleName(en.reports.navBadge({ count: 5 }));
  });

  it.each(['/api/reports', '/api/dm-reports'])('hides partial report counts when %s fails and restores the sum after retry', async (endpoint) => {
    stubViewport(true);
    commonHandlers();
    let failing = true;
    server.use(http.get(endpoint, () => failing
      ? HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Report query failed' } }, { status: 500 })
      : HttpResponse.json({ ok: true, data: endpoint === '/api/reports'
        ? { items: [], nextCursor: null, openCount: 3 }
        : { reports: [], nextCursor: null, openCount: 2 } })));
    const { queryClient } = await renderPanelAt('/panel/members');
    const navigation = within(await screen.findByRole('navigation', { name: en.sections.aria }));
    const retry = await navigation.findByRole('button', { name: en.common.retry });
    const successfulQuery = endpoint === '/api/reports'
      ? actions.dmReports({ status: 'open', limit: 1 })
      : actions.reports({ status: 'open', limit: 1 });
    await waitFor(() => expect(queryClient.getQueryState(successfulQuery.queryKey)?.status).toBe('success'));
    expect(screen.getByTestId('section-spaces')).toHaveAccessibleName(en.navigationGroups.community);
    expect(screen.queryByTestId('reports-open-count')).not.toBeInTheDocument();
    failing = false;
    await userEvent.click(retry);
    const badge = await screen.findByTestId('reports-open-count');
    expect(badge).toHaveTextContent('5');
    expect(badge).toHaveAccessibleName(en.reports.navBadge({ count: 5 }));
    await waitFor(() => expect(navigation.queryByRole('button', { name: en.common.retry })).not.toBeInTheDocument());
  });

  it('keeps Offer and Courses subroutes one click away', async () => {
    stubViewport(true);
    commonHandlers();
    const { router } = await renderPanelAt('/panel/products');
    const offer = await screen.findByRole('tablist', { name: en.panel.sectionNavigation });
    expect(within(offer).getAllByRole('tab').map((tab) => tab.getAttribute('href'))).toEqual([
      '/panel/products', '/panel/products/sales-links', '/panel/sales/coupons',
    ]);
    await act(() => router.navigate({ to: '/panel/lessons' }));
    expect(screen.getByTestId('section-courses')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('tab', { name: en.sections.lessons })).toHaveAttribute('aria-selected', 'true');
  });

  it('shows five Marketing groups and the current group children', async () => {
    stubViewport(true);
    commonHandlers();
    await renderPanelAt('/panel/marketing/campaigns');
    const tabs = await screen.findByRole('tablist', { name: en.panel.sectionNavigation });
    expect(within(tabs).getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      en.sections.marketingCampaigns, en.sections.marketingContacts, en.panel.marketingFormsGroup,
      en.sections.marketingSends, en.panel.marketingLegalGroup,
    ]);
    const children = screen.getByRole('tablist', { name: en.panel.marketingNavigation });
    expect(within(children).getAllByRole('tab').map((tab) => tab.getAttribute('href'))).toEqual([
      '/panel/marketing/campaigns', '/panel/marketing/layouts', '/panel/marketing/activity',
    ]);
    expect(screen.getByTestId('section-marketingCampaigns')).toHaveAttribute('aria-current', 'page');
  });

  it('uses the same nine entries in the mobile drawer and closes it after navigation', async () => {
    stubViewport(false);
    commonHandlers();
    await renderPanelAt('/panel/products');
    await userEvent.click(await screen.findByTestId('open-navigation'));
    const navigation = screen.getByRole('navigation', { name: en.sections.aria });
    expect(navigation.querySelectorAll('[data-testid^="section-"]')).toHaveLength(9);
    await userEvent.click(screen.getByTestId('section-courses'));
    await waitFor(() => expect(screen.queryByRole('navigation', { name: en.sections.aria })).toBeNull());
  });

  it('shows the Together mark in the mobile topbar and names the tenant in the drawer', async () => {
    stubViewport(false);
    commonHandlers();

    await renderPanelAt('/panel/products');
    await screen.findByTestId('open-navigation');

    const topbar = screen.getByTestId('open-navigation').closest('header');
    if (topbar === null) throw new Error('The menu button must render inside the app bar');
    expect(within(topbar).getByTestId('panel-mobile-mark')).toBeInTheDocument();
    expect(topbar).not.toHaveTextContent('Acme');
    expect(screen.queryByTestId('panel-brand-lockup')).toBeNull();

    await userEvent.click(screen.getByTestId('open-navigation'));

    expect(screen.getByTestId('tenant-name')).toHaveTextContent('Acme');
    expect(screen.getByTestId('panel-brand-lockup')).toBeInTheDocument();
  });

  it('shows the dashboard overview at /panel index', async () => {
    stubViewport(true);
    commonHandlers();

    const { router } = await renderPanelAt('/panel');

    expect(await screen.findByTestId('dashboard-tiles')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/panel');
    expect(screen.getByRole('heading', { name: en.dashboard.heading, level: 1 })).toBeInTheDocument();
    expect(screen.getByTestId('section-dashboard')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('section-products')).not.toHaveAttribute('aria-current');
  });

  it('navigates between sections when a sidebar link is clicked', async () => {
    stubViewport(true);
    commonHandlers();

    const { router } = await renderPanelAt('/panel/products');

    await userEvent.click(await screen.findByTestId('section-courses'));

    await waitFor(() => expect(router.state.location.pathname).toBe('/panel/courses'));
    expect(screen.getByTestId('section-courses')).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByRole('heading', { name: en.courses.heading, level: 1 })).toBeInTheDocument();
  });

  it('shows the sales ledger empty state and keeps the navigation active', async () => {
    stubViewport(true);
    commonHandlers();

    await renderPanelAt('/panel/sales');

    expect(await screen.findByText(en.sales.empty, {}, { timeout: 5_000 })).toBeInTheDocument();
    expect(screen.getByTestId('section-sales')).toHaveAttribute('aria-current', 'page');
  });

  it('links to the student view from the desktop app bar', async () => {
    stubViewport(true);
    commonHandlers();
    await renderPanelAt('/panel/products');
    const link = await screen.findByTestId('panel-member-view-link');
    expect(link).toHaveAttribute('href', '/start');
    expect(link).toHaveTextContent(en.panel.memberView);
    expect(link.querySelector('svg')).toBeInTheDocument();
    expect(window.getComputedStyle(link).getPropertyValue('min-height')).toBe('44px');
  });

  it('gives the phone app bar a labelled search trigger instead of the student view link', async () => {
    stubViewport(false);
    commonHandlers();
    await renderPanelAt('/panel/products');
    expect(await screen.findByTestId('command-palette-trigger')).toHaveTextContent(en.commandPalette.trigger);
    expect(screen.queryByTestId('panel-member-view-link')).toBeNull();
  });

  it.each([true, false])('links to the student view from the avatar menu on desktop=%s', async (desktop) => {
    stubViewport(desktop);
    commonHandlers();
    await renderPanelAt('/panel/products');
    await userEvent.click(await screen.findByTestId('user-menu'));
    const menuLink = screen.getByTestId('user-menu-member-view');
    expect(menuLink).toHaveAttribute('href', '/start');
    expect(menuLink).toHaveTextContent(en.panel.memberView);
    expect(menuLink.compareDocumentPosition(screen.getByTestId('user-menu-account'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('signs out from the account menu in the app bar', async () => {
    stubViewport(true);
    commonHandlers();
    server.use(http.post('*', () => HttpResponse.json({ success: true })));
    window.sessionStorage.setItem('together-login-identifier', 'creator@together.dev');
    const layoutKeys = ['together-list-layout:orders:t1:u1', 'together-list-layout:orders:t2:staff@example.com'];
    for (const key of layoutKeys) window.localStorage.setItem(key, '{}');
    window.localStorage.setItem('together-language', 'en');

    await renderPanelAt('/panel/products');

    await userEvent.click(await screen.findByTestId('user-menu'));
    expect(await screen.findByTestId('user-menu-email')).toHaveTextContent('creator@together.dev');
    expect(screen.getByText(en.tenant.roleOwner)).toHaveClass('MuiChip-label');
    const menu = screen.getByRole('menu');
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      en.panel.memberView,
      en.student.myProducts,
      en.messages.navLabel,
      en.panel.myAccount,
      en.tenant.signOut,
    ]);
    expect(items[0]).toHaveAttribute('href', '/start');
    expect(items[1]).toHaveAttribute('href', '/my/products');
    expect(items[2]).toHaveAttribute('href', '/messages');
    expect(items[3]).toHaveAttribute('href', '/account');

    await userEvent.click(screen.getByTestId('sign-out'));

    await waitFor(() =>
      expect(window.sessionStorage.getItem('together-login-identifier')).toBeNull());
    for (const key of layoutKeys) expect(window.localStorage.getItem(key)).toBeNull();
    expect(window.localStorage.getItem('together-language')).toBe('en');
  });

  it('opens the account menu from an avatar and repeats it above the name and e-mail', async () => {
    stubViewport(true);
    commonHandlers();

    await renderPanelAt('/panel/products');

    const trigger = await screen.findByTestId('user-menu');
    expect(within(trigger).getByTestId('user-avatar')).toHaveTextContent('D');
    await userEvent.click(trigger);

    expect(await screen.findByTestId('user-menu-name')).toHaveTextContent('Demo');
    expect(screen.getByTestId('user-menu-email')).toHaveTextContent('creator@together.dev');
    expect(screen.getAllByTestId('user-avatar')).toHaveLength(2);
  });

  it('drops the messages entry from the account menu when the community has direct messages off', async () => {
    stubViewport(true);
    commonHandlers();
    server.use(
      http.get('/api/tenant/settings', () =>
        HttpResponse.json({
          ok: true,
          data: {
            settings: {
              name: 'Acme',
              socialLinks: [],
              billingPortalUrl: null,
              bunnyStreamLibraryId: null,
              bunnyStreamCdnHostname: null,
              logoUrl: null,
              logoDarkUrl: null,
              accentColor: null,
              faviconUrl: null,
              termsUrl: null,
              privacyUrl: null,
              directMessagesEnabled: false,
            },
          },
        }),
      ),
    );

    await renderPanelAt('/panel/products');

    await userEvent.click(await screen.findByTestId('user-menu'));

    await waitFor(() => expect(screen.queryByTestId('user-menu-messages')).toBeNull());
    expect(screen.getByTestId('user-menu-products')).toBeInTheDocument();
  });
});

const serveProposalSummary = (pending: number) => {
  const reads = { count: 0 };
  server.use(http.get('/api/change-proposals/summary', () => {
    reads.count += 1;
    return HttpResponse.json({ ok: true, data: { pending, pendingGroups: 0, hasProposals: pending > 0 } });
  }));
  return reads;
};

describe('Studio theme', () => {
  it('keeps the neutral Studio accent when the community has a brand colour', async () => {
    stubViewport(true);
    commonHandlers();
    const branding = { logoUrl: null, logoDarkUrl: null, accentColor: '#0E7490', accentLight: null, faviconUrl: null };
    server.use(
      http.get('/api/public/offer', () =>
        HttpResponse.json({
          ok: true,
          data: { tenant: { slug: 'acme', name: 'Acme', branding, socialLinks: [] }, contentVersion: 1, products: [] },
        })),
    );

    await renderPanelAt('/panel/theme-probe');

    const probe = await screen.findByTestId('theme-probe');
    const scheme = probe.dataset.mode === 'dark' ? 'dark' : 'light';
    const studio = createThemeForMode('shadcn', deterministicHue('acme'), scheme, 'studio');
    const branded = applyBranding(studio, branding);
    expect(branded.palette.primary.main).not.toBe(withAccentTokens(studio).palette.primary.main);
    expect(probe.dataset.primary).toBe(withAccentTokens(studio).palette.primary.main);
  });
});

describe('Owner proposal entry points', () => {
  it('shows pending proposals on Overview without adding a sidebar entry', async () => {
    stubViewport(true);
    commonHandlers();
    serveProposalSummary(7);
    const { router } = await renderPanelAt('/panel');
    expect(await screen.findByTestId('proposals-pending-count')).toHaveTextContent('7');
    expect(screen.queryByTestId('section-proposals')).toBeNull();
    await userEvent.click(screen.getByTestId('proposals-link'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/panel/proposals'));
  });

  it.each(['/panel/integrations', '/panel/settings'])('links the owner to proposals from %s even with no pending proposals', async (path) => {
    stubViewport(true);
    commonHandlers();
    serveProposalSummary(0);
    await renderPanelAt(path);
    expect(await screen.findByTestId('proposals-link')).toHaveAttribute('href', '/panel/proposals');
    expect(screen.queryByTestId('proposals-pending-count')).toBeNull();
  });

  it('updates the Overview count when a proposal notification arrives', async () => {
    stubViewport(true);
    commonHandlers();
    serveProposalSummary(0);
    const { queryClient } = await renderPanelAt('/panel');
    await screen.findByTestId('reports-open-count');
    expect(screen.queryByTestId('proposals-link')).toBeNull();
    serveProposalSummary(2);
    await act(() => refreshForNotificationKind(queryClient, 'change-proposal'));
    expect(await screen.findByTestId('proposals-pending-count')).toHaveTextContent('2');
  });

  it.each(['/panel', '/panel/integrations', '/panel/settings'])('never reads or exposes proposals to an admin at %s', async (path) => {
    stubViewport(true);
    commonHandlers();
    server.use(http.get('/api/me', () => HttpResponse.json({ ok: true, data: { ...meWithTenant, tenant: { ...meWithTenant.tenant, staffRole: 'admin' } } })));
    const reads = serveProposalSummary(7);
    await renderPanelAt(path);
    await screen.findByTestId('reports-open-count');
    expect(screen.queryByTestId('proposals-link')).toBeNull();
    expect(screen.queryByTestId('proposals-pending-count')).toBeNull();
    expect(reads.count).toBe(0);
  });

  it('does not request the summary before email verification', async () => {
    stubViewport(true);
    commonHandlers();
    server.use(http.get('/api/me', () => HttpResponse.json({ ok: true, data: { ...meWithTenant, emailVerified: false } })));
    const reads = serveProposalSummary(7);
    await renderPanelAt('/panel');
    await screen.findByTestId('reports-open-count');
    expect(screen.queryByTestId('proposals-pending-count')).toBeNull();
    expect(reads.count).toBe(0);
  });
});
