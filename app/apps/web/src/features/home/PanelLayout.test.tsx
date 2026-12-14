import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { actions } from '../../api.js';
import { en } from '../../i18n/en.js';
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
import { ThemeModeProvider } from '../../theme-mode.js';
import { PanelLayout } from './PanelLayout.js';

const meWithTenant = {
  userId: 'u1',
  email: 'creator@together.dev',
  emailVerified: true,
  name: 'Demo',
  tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: null, banned: false },
};

const MarketingTestRoute = () => <div data-testid="marketing-route" />;
const ProposalsTestRoute = () => <div data-testid="proposals-route" />;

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
    http.get('/api/reports', () =>
      HttpResponse.json({ ok: true, data: { items: [], nextCursor: null, openCount: 3 } })),
    http.get('/api/dm-reports', () =>
      HttpResponse.json({ ok: true, data: { reports: [], nextCursor: null, openCount: 2 } })),
    http.get('/api/orders/consumer-sales-summary', ({ request }) => {
      const params = new URL(request.url).searchParams;
      return HttpResponse.json({ ok: true, data: { from: params.get('from'), to: params.get('to'), timezone: 'Europe/Warsaw', currency: 'PLN', rates: [], totals: { orderCount: 0, lineCount: 0, netCents: 0, vatCents: 0, grossCents: 0 }, orderIds: [], orders: [] } });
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
}

const renderPanelAt = async (
  initialPath: string,
  { preventNavigation = false, renderPanelOnLogin = false }: RenderPanelOptions = {},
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
        <RouterProvider router={router} />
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

describe('Creator panel routing', () => {
  it('updates Studio titles on navigation and clears a title-less route', async () => {
    commonHandlers();
    const { router } = await renderPanelAt('/panel');
    await waitFor(() => expect(document.title).toBe(`${en.dashboard.heading} · Studio · Acme`));
    await act(() => router.navigate({ to: '/panel/products' }));
    await waitFor(() => expect(document.title).toBe(`${en.products.heading} · Studio · Acme`));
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
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith({ to: destination }));
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('renders every group as an accessible toggle with the intended defaults', async () => {
    stubViewport(true);
    commonHandlers();

    await renderPanelAt('/panel/members');

    expect(await screen.findByTestId('tenant-name')).toHaveTextContent('Acme');
    expect(screen.getByTestId('panel-brand-lockup')).toHaveAttribute(
      'src',
      '/brand/together-horizontal-dark.svg',
    );
    const sidebar = screen.getByTestId('panel-brand-lockup').closest('aside');
    if (sidebar === null) throw new Error('Panel lockup must render inside the sidebar');
    expect(within(sidebar).getByTestId('tenant-name')).toBeInTheDocument();
    const banner = screen.getByTestId('color-scheme-switcher').closest('header');
    if (banner === null) throw new Error('The switchers must render inside the app bar');
    expect(banner).not.toHaveTextContent('Acme');
    expect(within(banner).getByTestId('color-scheme-switcher')).toBeInTheDocument();
    expect(within(banner).getByTestId('language-switcher')).toBeInTheDocument();
    expect(within(screen.getByRole('contentinfo')).queryByTestId('color-scheme-switcher')).toBeNull();
    const alwaysVisibleSectionIds = [
      'dashboard',
      'courses',
      'lessons',
      'products',
      'coupons',
      'members',
      'spaces',
      'reports',
      'sales',
      'integrations',
      'settings',
    ] as const;
    const marketingSectionIds = [
      'marketingContacts',
      'marketingForms',
      'marketingLists',
      'marketingCampaigns',
      'marketingActivity',
      'marketingSends',
      'marketingLayouts',
      'marketingConsents',
      'marketingDocuments',
    ] as const;
    for (const id of alwaysVisibleSectionIds) {
      expect(screen.getByTestId(`section-${id}`)).toBeInTheDocument();
    }
    for (const [id, label] of Object.entries(en.navigationGroups)) {
      const group = screen.getByTestId(`group-${id}`);
      expect(group.querySelector('.MuiTypography-overline')).toHaveTextContent(label);
      expect(group).toHaveAttribute('aria-controls', `panel-navigation-${id}`);
      expect(group).toHaveAttribute('tabindex', '0');
      expect(group.querySelector('svg')).toBeInTheDocument();
    }
    expect(screen.queryByTestId('group-configuration')).toBeNull();
    expect(screen.getByTestId('group-content')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('group-offer')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('group-community')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('group-sales')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('group-marketing')).toHaveAttribute('aria-expanded', 'false');
    for (const id of marketingSectionIds) {
      expect(screen.queryByTestId(`section-${id}`)).not.toBeInTheDocument();
    }

    await userEvent.click(screen.getByTestId('group-marketing'));

    expect(screen.getByTestId('group-marketing')).toHaveAttribute('aria-expanded', 'true');
    for (const id of marketingSectionIds) {
      expect(screen.getByTestId(`section-${id}`)).toBeInTheDocument();
    }
    const sectionIds = [...alwaysVisibleSectionIds, ...marketingSectionIds];
    const iconPaths = sectionIds.map((id) =>
      screen.getByTestId(`section-${id}`).querySelector('path')?.getAttribute('d'),
    );
    expect(new Set(iconPaths).size).toBe(sectionIds.length);
    expect(screen.getByTestId('section-members')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('section-products')).not.toHaveAttribute('aria-current');
    expect(await screen.findByTestId('reports-open-count')).toHaveTextContent('5');
    expect(screen.getByRole('heading', { name: en.members.heading, level: 1 })).toBeInTheDocument();
    expect(screen.getByTestId('build-stamp')).toBeInTheDocument();
  });

  it('keeps the two configuration entries ungrouped at the bottom', async () => {
    stubViewport(true);
    commonHandlers();

    await renderPanelAt('/panel/members');
    await screen.findByTestId('tenant-name');

    await userEvent.click(screen.getByTestId('group-sales'));

    await waitFor(() => {
      expect(screen.getByTestId('group-sales')).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByTestId('section-sales')).not.toBeInTheDocument();
    });
    const navigation = screen.getByRole('navigation', { name: en.sections.aria });
    const entries = [...navigation.querySelectorAll('[data-testid^="section-"]')].map((entry) =>
      entry.getAttribute('data-testid'));
    expect(entries.slice(-2)).toEqual(['section-integrations', 'section-settings']);
  });

  it('persists each group preference across panel mounts', async () => {
    stubViewport(true);
    commonHandlers();

    const firstRender = await renderPanelAt('/panel/products');
    await screen.findByTestId('tenant-name');

    await userEvent.click(screen.getByTestId('group-content'));

    expect(screen.getByTestId('group-content')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('section-courses')).not.toBeInTheDocument();
    firstRender.unmount();

    await renderPanelAt('/panel/products');

    expect(await screen.findByTestId('group-content')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('section-courses')).not.toBeInTheDocument();
    expect(screen.getByTestId('group-offer')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('group-marketing')).toHaveAttribute('aria-expanded', 'false');
  });

  it('temporarily expands the active group without changing its stored preference', async () => {
    stubViewport(true);
    commonHandlers();

    const { router } = await renderPanelAt('/panel/products');
    expect(await screen.findByTestId('group-marketing')).toHaveAttribute('aria-expanded', 'false');

    await router.navigate({ to: '/panel/marketing/campaigns' });

    expect(await screen.findByTestId('marketing-route')).toBeInTheDocument();
    expect(screen.getByTestId('group-marketing')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('section-marketingCampaigns')).toHaveAttribute('aria-current', 'page');

    await router.navigate({ to: '/panel/products' });

    await waitFor(() => {
      expect(screen.getByTestId('group-marketing')).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByTestId('section-marketingCampaigns')).not.toBeInTheDocument();
    });
  });

  it('uses the same collapsible group controls in the mobile drawer', async () => {
    stubViewport(false);
    commonHandlers();

    await renderPanelAt('/panel/products');
    await userEvent.click(await screen.findByTestId('open-navigation'));

    for (const id of Object.keys(en.navigationGroups)) {
      expect(screen.getByTestId(`group-${id}`)).toHaveAttribute(
        'aria-controls',
        `panel-navigation-${id}`,
      );
    }

    await userEvent.click(screen.getByTestId('group-content'));

    expect(screen.getByTestId('group-content')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('section-courses')).not.toBeInTheDocument();
  });

  it('names the tenant in the mobile topbar and repeats the brand block in the drawer', async () => {
    stubViewport(false);
    commonHandlers();

    await renderPanelAt('/panel/products');
    await screen.findByTestId('open-navigation');

    const topbar = screen.getByTestId('open-navigation').closest('header');
    if (topbar === null) throw new Error('The menu button must render inside the app bar');
    expect(topbar).toHaveTextContent('Acme');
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

  it.each([true, false])('links to the student view from the app bar and avatar menu on desktop=%s', async (desktop) => {
    stubViewport(desktop);
    commonHandlers();
    await renderPanelAt('/panel/products');
    const link = await screen.findByTestId('panel-member-view-link');
    expect(link).toHaveAttribute('href', '/start');
    expect(link).toHaveTextContent(en.panel.memberView);
    expect(link.querySelector('svg')).toBeInTheDocument();
    expect(window.getComputedStyle(link).getPropertyValue('min-height')).toBe('44px');
    await userEvent.click(screen.getByTestId('user-menu'));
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

const PROPOSALS_MEMORY_KEY = 'together-has-proposals-t1';

const serveProposalSummary = (data: { pending: number; hasProposals: boolean }) => {
  const reads = { count: 0 };
  server.use(http.get('/api/change-proposals/summary', () => {
    reads.count += 1;
    return HttpResponse.json({ ok: true, data: { pending: data.pending, pendingGroups: 0, hasProposals: data.hasProposals } });
  }));
  return reads;
};

describe('Proposals navigation entry', () => {
  it('shows the owner of a workspace with proposals the entry and the pending count in its badge', async () => {
    stubViewport(true);
    commonHandlers();
    serveProposalSummary({ pending: 7, hasProposals: true });

    await renderPanelAt('/panel/products');

    expect(await screen.findByTestId('proposals-pending-count')).toHaveTextContent('7');
    const entry = screen.getByTestId('section-proposals');
    expect(entry).toHaveTextContent(en.sections.proposals);
    expect(within(entry).getByText(en.changeProposals.navBadge({ count: 7 }))).toBeInTheDocument();
    await waitFor(() => expect(window.localStorage.getItem(PROPOSALS_MEMORY_KEY)).toBe('true'));
  });

  it('shows the entry without a badge when the workspace has only decided proposals', async () => {
    stubViewport(true);
    commonHandlers();
    serveProposalSummary({ pending: 0, hasProposals: true });

    await renderPanelAt('/panel/products');

    expect(await screen.findByTestId('section-proposals')).toHaveTextContent(en.sections.proposals);
    expect(screen.queryByTestId('proposals-pending-count')).toBeNull();
  });

  it('shows the owner of a workspace without proposals no entry and remembers that', async () => {
    stubViewport(true);
    commonHandlers();
    const reads = serveProposalSummary({ pending: 0, hasProposals: false });

    await renderPanelAt('/panel/products');

    expect(await screen.findByTestId('reports-open-count')).toHaveTextContent('5');
    await waitFor(() => expect(reads.count).toBeGreaterThan(0));
    await waitFor(() => expect(window.localStorage.getItem(PROPOSALS_MEMORY_KEY)).toBe('false'));
    expect(screen.queryByTestId('section-proposals')).toBeNull();
  });

  it('shows the entry while the proposals page is open, even without proposals', async () => {
    stubViewport(true);
    commonHandlers();
    serveProposalSummary({ pending: 0, hasProposals: false });

    await renderPanelAt('/panel/proposals');

    expect(await screen.findByTestId('proposals-route')).toBeInTheDocument();
    const entry = await screen.findByTestId('section-proposals');
    expect(entry).toHaveAttribute('aria-current', 'page');
  });

  it('renders the remembered entry before the summary answers', async () => {
    stubViewport(true);
    commonHandlers();
    window.localStorage.setItem(PROPOSALS_MEMORY_KEY, 'true');
    server.use(http.get('/api/change-proposals/summary', async () => {
      await delay('infinite');
      return HttpResponse.json({ ok: true, data: { pending: 0, pendingGroups: 0, hasProposals: true } });
    }));

    await renderPanelAt('/panel/products');

    expect(await screen.findByTestId('section-proposals')).toBeInTheDocument();
    expect(screen.queryByTestId('proposals-pending-count')).toBeNull();
  });

  it('remembers each workspace on its own', async () => {
    stubViewport(true);
    commonHandlers();
    window.localStorage.setItem('together-has-proposals-another-workspace', 'true');
    server.use(http.get('/api/change-proposals/summary', async () => {
      await delay('infinite');
      return HttpResponse.json({ ok: true, data: { pending: 0, pendingGroups: 0, hasProposals: true } });
    }));

    await renderPanelAt('/panel/products');

    expect(await screen.findByTestId('reports-open-count')).toHaveTextContent('5');
    expect(screen.queryByTestId('section-proposals')).toBeNull();
  });

  it('drops the remembered entry once the summary says the workspace has no proposals', async () => {
    stubViewport(true);
    commonHandlers();
    window.localStorage.setItem(PROPOSALS_MEMORY_KEY, 'true');
    serveProposalSummary({ pending: 0, hasProposals: false });

    await renderPanelAt('/panel/products');

    await waitFor(() => expect(window.localStorage.getItem(PROPOSALS_MEMORY_KEY)).toBe('false'));
    expect(screen.queryByTestId('section-proposals')).toBeNull();
  });

  it('keeps the remembered entry when the summary fails', async () => {
    stubViewport(true);
    commonHandlers();
    window.localStorage.setItem(PROPOSALS_MEMORY_KEY, 'true');
    let failures = 0;
    server.use(http.get('/api/change-proposals/summary', () => {
      failures += 1;
      return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'down' } }, { status: 500 });
    }));

    await renderPanelAt('/panel/products');

    await waitFor(() => expect(failures).toBeGreaterThan(0));
    expect(await screen.findByTestId('section-proposals')).toBeInTheDocument();
    expect(screen.queryByTestId('proposals-pending-count')).toBeNull();
    expect(window.localStorage.getItem(PROPOSALS_MEMORY_KEY)).toBe('true');
  });

  it('shows no entry when the summary fails and nothing is remembered', async () => {
    stubViewport(true);
    commonHandlers();
    server.use(http.get('/api/change-proposals/summary', () =>
      HttpResponse.json({ ok: false, error: { code: 'internal', message: 'down' } }, { status: 500 })));

    await renderPanelAt('/panel/products');

    expect(await screen.findByTestId('reports-open-count')).toHaveTextContent('5');
    expect(screen.queryByTestId('section-proposals')).toBeNull();
  });

  it('makes the entry appear when the first proposal arrives', async () => {
    stubViewport(true);
    commonHandlers();
    const served = { hasProposals: false };
    server.use(http.get('/api/change-proposals/summary', () =>
      HttpResponse.json({ ok: true, data: { pending: served.hasProposals ? 1 : 0, pendingGroups: 0, hasProposals: served.hasProposals } })));
    const { queryClient } = await renderPanelAt('/panel/products');
    await waitFor(() => expect(window.localStorage.getItem(PROPOSALS_MEMORY_KEY)).toBe('false'));
    expect(screen.queryByTestId('section-proposals')).toBeNull();

    served.hasProposals = true;
    await act(() => refreshForNotificationKind(queryClient, 'change-proposal'));

    expect(await screen.findByTestId('proposals-pending-count')).toHaveTextContent('1');
    expect(screen.getByTestId('section-proposals')).toBeInTheDocument();
  });

  it('renders from the summary when the storage is unavailable', async () => {
    stubViewport(true);
    commonHandlers();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage blocked'); });
    serveProposalSummary({ pending: 2, hasProposals: true });

    await renderPanelAt('/panel/products');

    expect(await screen.findByTestId('proposals-pending-count')).toHaveTextContent('2');
    expect(screen.getByTestId('section-proposals')).toBeInTheDocument();
  });

  it('does not ask for the summary of an owner who has not verified the e-mail and shows no entry without a remembered one', async () => {
    stubViewport(true);
    commonHandlers();
    server.use(http.get('/api/me', () => HttpResponse.json({ ok: true, data: { ...meWithTenant, emailVerified: false } })));
    const reads = serveProposalSummary({ pending: 7, hasProposals: true });

    await renderPanelAt('/panel/products');

    expect(await screen.findByTestId('reports-open-count')).toHaveTextContent('5');
    expect(screen.queryByTestId('section-proposals')).toBeNull();
    expect(reads.count).toBe(0);
  });

  it('does not ask for the summary of an owner viewing the community as a member', async () => {
    stubViewport(true);
    commonHandlers();
    window.localStorage.setItem(PROPOSALS_MEMORY_KEY, 'true');
    server.use(
      http.get('/api/me', () => HttpResponse.json({
        ok: true,
        data: {
          ...meWithTenant,
          impersonation: { id: 'imp-1', subjectMemberId: 'mem-1', subjectName: 'John Participant', actorName: 'Demo', expiresAt: '2026-08-15T09:00:00.000Z' },
        },
      })),
    );
    const reads = serveProposalSummary({ pending: 7, hasProposals: true });

    await renderPanelAt('/panel/products');

    expect(await screen.findByTestId('section-proposals')).toBeInTheDocument();
    expect(await screen.findByTestId('reports-open-count')).toHaveTextContent('5');
    expect(screen.queryByTestId('proposals-pending-count')).toBeNull();
    expect(reads.count).toBe(0);
  });

  it('hides the entry from an admin, whatever is remembered, and never reads the owner summary', async () => {
    stubViewport(true);
    commonHandlers();
    window.localStorage.setItem(PROPOSALS_MEMORY_KEY, 'true');
    server.use(http.get('/api/me', () => HttpResponse.json({ ok: true, data: { ...meWithTenant, tenant: { ...meWithTenant.tenant, staffRole: 'admin' } } })));
    const reads = serveProposalSummary({ pending: 7, hasProposals: true });

    await renderPanelAt('/panel/proposals');

    expect(await screen.findByTestId('reports-open-count')).toHaveTextContent('5');
    expect(screen.queryByTestId('section-proposals')).toBeNull();
    expect(reads.count).toBe(0);
  });
});
