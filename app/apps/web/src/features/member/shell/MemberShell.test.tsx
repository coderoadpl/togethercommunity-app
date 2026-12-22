import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { lazy, useState, type FunctionComponent } from 'react';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  CourseStructureWithAccess,
  GrantWindowStatus,
  MemberNavigation,
  PublicNavigation,
} from '#core/domain/index.js';

import { MemberPage } from '../../../components/layout/MemberPage.js';
import { DocumentTitleProvider } from '../../../components/layout/document-title.js';
import { pl } from '../../../i18n/pl.js';
import { en } from '../../../i18n/en.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { ThemeModeProvider } from '../../../theme-mode.js';
import { CourseStructurePage } from '../CourseStructurePage.js';
import { PostComposer } from '../ThreadDiscussion.js';
import { memberHomePath, memberSearchPath } from './member-nav.js';
import { MemberShell } from './MemberShell.js';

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

const stubViewportWidth = (width: number) => {
  vi.stubGlobal('matchMedia', (query: string) => {
    const minimum = /min-width:\s*(\d+)/u.exec(query)?.[1];
    const maximum = /max-width:\s*(\d+)/u.exec(query)?.[1];
    return {
      matches:
        (minimum === undefined || width >= Number(minimum)) &&
        (maximum === undefined || width <= Number(maximum)),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    };
  });
};

const okMe = (
  overrides: {
    memberId?: string | null;
    staffRole?: 'owner' | 'admin' | null;
    banned?: boolean;
    tenant?: null;
    tenantAccess?: 'none' | 'member' | 'staff';
    displayName?: string | null;
    impersonated?: boolean;
  } = {},
) =>
  http.get('/api/me', () =>
    HttpResponse.json({
      ok: true,
      data: {
        userId: 'u1',
        email: 'jan@example.com',
        emailVerified: true,
        name: 'John Member',
        tenantAccess: overrides.tenantAccess ?? (overrides.staffRole ? 'staff' : 'member'),
        tenant: overrides.tenant === null
          ? null
          : {
              id: 't1',
              slug: 'acme',
              name: 'Acme',
              staffRole: overrides.staffRole ?? null,
              memberId: overrides.memberId ?? 'm1',
              displayName: overrides.displayName ?? null,
              banned: overrides.banned ?? false,
            },
        impersonation: overrides.impersonated === true
          ? {
              id: 'imp-1',
              subjectMemberId: 'm1',
              subjectName: 'John Member',
              actorName: 'Ala Tworczyni',
              expiresAt: '2026-09-03T11:00:00.000Z',
            }
          : null,
      },
    }),
  );

const navigation = (overrides: Partial<MemberNavigation> = {}): MemberNavigation => ({
  spaces: [
    { id: 's1', slug: 'general', name: 'General', visibility: 'members', position: 0, isFollowing: true, unread: false, courseIds: [] },
  ],
  courses: [
    {
      courseId: 'c1',
      courseName: 'JavaScript from scratch',
      completedLessonCount: 1,
      accessibleLessonCount: 3,
      lastActivityAt: '2026-08-10T10:00:00.000Z',
    },
    {
      courseId: 'c2',
      courseName: 'CSS w praktyce',
      completedLessonCount: 4,
      accessibleLessonCount: 4,
      lastActivityAt: '2026-08-09T10:00:00.000Z',
    },
  ],
  lockedSpaces: [
    {
      id: 's9',
      slug: 'premium',
      name: 'Premium',
      description: 'Students only.',
      productIds: ['p1'],
      products: [{ id: 'p1', title: 'Program Pro' }],
    },
  ],
  directMessagesEnabled: true,
  ...overrides,
});

const okNavigation = (value: MemberNavigation = navigation()) =>
  http.get('/api/member/navigation', () =>
    HttpResponse.json({ ok: true, data: { navigation: value } }));

const downloadProduct = (id: string, grantStatus: GrantWindowStatus = 'active', hasDownloads = true) => ({
  id,
  type: 'digital_download',
  title: `Field guide ${id}`,
  description: '',
  accessItems: [],
  priceCents: 1000,
  currency: 'EUR',
  purchasable: true,
  grantStatus,
  grantStartsAt: '2026-07-12T10:00:00.000Z',
  grantExpiresAt: null,
  subscription: null,
  downloads: hasDownloads ? [{
    id: `asset-${id}`,
    productId: id,
    lineageId: `asset-${id}`,
    fileName: 'guide.pdf',
    contentType: 'application/pdf',
    sizeBytes: 1000,
    status: 'ready',
    createdAt: '2026-07-12T10:00:00.000Z',
    personalisationSizeExceeded: false,
    downloadPath: `/api/my/products/${id}/downloads/asset-${id}`,
  }] : [],
});

const publicNavigation = (overrides: Partial<PublicNavigation> = {}): PublicNavigation => ({
  defaultHomeSpaceId: 's1',
  spaces: [{ id: 's1', slug: 'general', name: 'General', description: null, position: 0 }],
  courses: [{ id: 'c1', name: 'JavaScript from scratch', description: '', imageUrl: null }],
  lockedSpaces: [
    { id: 's9', slug: 'premium', name: 'Premium', description: null, productIds: ['p1'] },
  ],
  ...overrides,
});

const okPublicNavigation = (value: PublicNavigation = publicNavigation()) =>
  http.get('/api/public/navigation', () =>
    HttpResponse.json({ ok: true, data: { navigation: value } }));

const courseStructure: CourseStructureWithAccess = {
  courseId: 'c1',
  name: 'JavaScript from scratch',
  accessStatus: 'fully-accessible',
  completionStatus: 'partially-completed',
  modules: [
    {
      id: 'm1',
      name: 'Basics',
      accessStatus: 'fully-accessible',
      completionStatus: 'partially-completed',
      lessonCount: 1,
      previewLessonCount: 0,
      chapters: [
        {
          id: 'ch1',
          name: 'Start',
          accessStatus: 'fully-accessible',
          completionStatus: 'partially-completed',
          lessonCount: 1,
          previewLessonCount: 0,
          lessons: [
            {
              contentId: 'ct1',
              lessonId: 'l1',
              name: 'Zmienne',
              accessStatus: 'fully-accessible',
              completionStatus: 'not-completed',
            },
          ],
        },
      ],
    },
  ],
};

const okStructure = () =>
  http.get('/api/student/courses/:courseId/structure', () =>
    HttpResponse.json({ ok: true, data: { structure: courseStructure } }));

const okOffer = (withSocialLinks = false, logoUrl: string | null = null) =>
  http.get('/api/public/offer', () =>
    HttpResponse.json({
      ok: true,
      data: {
        tenant: {
          slug: 'acme',
          name: 'Acme',
          branding: { logoUrl, accentColor: null, faviconUrl: null },
          socialLinks: withSocialLinks ? [{ label: 'Community', url: 'https://courses.example.org/community' }] : [],
        },
        contentVersion: 1,
        products: [],
      },
    }),
  );

const noNotifications = () =>
  http.get('/api/notifications/unread-count', () =>
    HttpResponse.json({ ok: true, data: { unread: 0 } }));

const page = (label: string) => () => <p>{label}</p>;

const stubMatchingViewport = (dimension: 'min-width' | 'max-width') => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes(dimension),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }));
};

const renderShell = async (
  path: string,
  lessonComponent: FunctionComponent = page(en.redirects.targetLesson),
  courseComponent: FunctionComponent = page(en.redirects.targetCourse),
  hostname?: string,
) => {
  const rootRoute = createRootRoute();
  const shellRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: 'member-shell',
    component: () => hostname === undefined
      ? <MemberShell />
      : <MemberShell hostname={hostname} />,
  });
  const routeTree = rootRoute.addChildren([
    createRoute({ getParentRoute: () => rootRoute, path: '/', component: page('Workspace picker') }),
    createRoute({ getParentRoute: () => rootRoute, path: '/panel', component: page('Studio') }),
    shellRoute.addChildren([
      createRoute({ getParentRoute: () => shellRoute, path: '/messages', component: page(en.messages.title) }),
      createRoute({ getParentRoute: () => shellRoute, path: '/start', component: page('Start') }),
      createRoute({ getParentRoute: () => shellRoute, path: '/search', component: page(en.search.title) }),
      createRoute({ getParentRoute: () => shellRoute, path: '/my', component: page('Biblioteka') }),
      createRoute({ getParentRoute: () => shellRoute, path: '/my/products', component: page(en.members.colProducts) }),
      createRoute({ getParentRoute: () => shellRoute, path: '/my/course/$productId', component: page('Product') }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: '/my/courses/$courseId',
        component: courseComponent,
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: '/my/courses/$courseId/lessons/$lessonId',
        component: lessonComponent,
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: '/community/$spaceId',
        component: page(en.community.feedEyebrow),
      }),
    ]),
  ]);
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  await router.load();
  return {
    router,
    ...renderWithProviders(
      <ThemeModeProvider>
        <RouterProvider router={router} />
      </ThemeModeProvider>,
    ),
  };
};

afterEach(() => vi.unstubAllEnvs());

describe('MemberShell', () => {
  it('shows a non-blocking account notice in the foreign-tenant visitor shell', async () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'localhost');
    stubViewport(true);
    server.use(okMe({ tenant: null, tenantAccess: 'none' }), okOffer(), okPublicNavigation());
    await renderShell('/start', page(en.redirects.targetLesson), page(en.redirects.targetCourse), 'acme.localhost');
    expect(await screen.findByTestId('foreign-tenant-notice')).toHaveTextContent(
      en.tenant.visitorNotice({ email: 'jan@example.com' }),
    );
    expect(screen.getByRole('link', { name: en.tenant.visitorOwnCommunity })).toHaveAttribute('href', 'http://start.localhost:3000');
    expect(within(screen.getByTestId('foreign-tenant-notice')).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: en.auth.signInLink })).not.toBeInTheDocument();
    const header = screen.getByRole('banner');
    expect(within(header).getByTestId('anon-visitor-email')).toHaveTextContent('jan@example.com');
    expect(within(header).getByRole('button', { name: en.tenant.signOut })).toBeEnabled();
    expect(screen.queryByText(en.errors.messageForbidden)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en.common.retry })).not.toBeInTheDocument();
  });

  it.each([
    { host: 'a host whose tenant the user belongs to', baseDomain: 'localhost', hostname: 'acme.localhost', tenantAccess: 'member' as const },
    { host: 'a deployment without tenant hosts', baseDomain: '', hostname: 'courses.example.test', tenantAccess: 'none' as const },
  ])('hides the account notice on $host', async ({ baseDomain, hostname, tenantAccess }) => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', baseDomain);
    stubViewport(true);
    server.use(okMe({ tenant: null, tenantAccess }), okOffer(), okPublicNavigation());
    await renderShell('/start', page(en.redirects.targetLesson), page(en.redirects.targetCourse), hostname);
    const headerAction = tenantAccess === 'none'
      ? await screen.findByRole('button', { name: en.tenant.signOut })
      : await screen.findByRole('link', { name: en.auth.signInLink });
    expect(headerAction.closest('header')).not.toBeNull();
    expect(screen.queryByTestId('foreign-tenant-notice')).not.toBeInTheDocument();
  });

  it('keeps the signed-in non-member header with sign-out on a public space page', async () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'localhost');
    stubViewport(true);
    server.use(okMe({ tenant: null, tenantAccess: 'none' }), okOffer(), okPublicNavigation());
    await renderShell('/community/s1', page(en.redirects.targetLesson), page(en.redirects.targetCourse), 'acme.localhost');

    const visitorEmail = await screen.findByTestId('anon-visitor-email');
    expect(visitorEmail).toHaveTextContent('jan@example.com');
    const header = screen.getByRole('banner');
    expect(header).toContainElement(visitorEmail);
    expect(within(header).getByRole('button', { name: en.tenant.signOut })).toBeEnabled();
    expect(within(header).queryByRole('link', { name: en.auth.signInLink })).not.toBeInTheDocument();
    expect(screen.getByText(en.community.feedEyebrow)).toBeInTheDocument();
  });

  it('redirects member routes on the platform host to the workspace picker', async () => {
    vi.stubEnv('VITE_APP_BASE_DOMAIN', 'localhost');

    const { router } = await renderShell(
      '/my',
      page(en.redirects.targetLesson),
      page(en.redirects.targetCourse),
      'start.localhost',
    );

    expect(await screen.findByText('Workspace picker')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
  });

  it.each([en, pl])('uses localized Start and search titles', (t) => {
    const tree = (title: string) => (
      <DocumentTitleProvider tenantName="Acme">
        <MemberPage breadcrumbLabel={en.common.breadcrumbs} title={title} />
      </DocumentTitleProvider>
    );
    const { rerender } = renderWithProviders(tree(t.start.title));
    expect(document.title).toBe('Start · Acme');
    rerender(tree(t.search.title));
    expect(document.title).toBe(`${t.search.title} · Acme`);
    rerender(tree(''));
    expect(document.title).toBe('Acme');
  });

  it('uses the page title and restores the tenant name on a title-less route', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());
    const { router } = await renderShell(
      '/my/courses/c1',
      page('Lesson'),
      () => <MemberPage breadcrumbLabel={en.common.breadcrumbs} title="Course overview" />,
    );
    await waitFor(() => expect(document.title).toBe('Course overview · Acme'));
    await act(() => router.navigate({ to: '/my' }));
    await waitFor(() => expect(document.title).toBe('Acme'));
  });

  it.each([
    { anonymous: false, lesson: false },
    { anonymous: false, lesson: true },
    { anonymous: true, lesson: false },
    { anonymous: true, lesson: true },
  ])('keeps a suspended course route inside the shell ($anonymous, $lesson)', async ({ anonymous, lesson }) => {
    stubViewport(true);
    server.use(okMe(anonymous ? { tenant: null } : {}), okNavigation(), okStructure(), okOffer(true), noNotifications(), okPublicNavigation());
    let releaseChunk: (value: { default: FunctionComponent }) => void = () => undefined;
    const chunk = new Promise<{ default: FunctionComponent }>((resolve) => { releaseChunk = resolve; });
    const LazyLesson = lazy(() => chunk);

    await renderShell(lesson ? '/my/courses/c1/lessons/l1' : '/my/courses/c1', LazyLesson, LazyLesson);

    const sidebar = await screen.findByTestId(anonymous ? 'anon-sidebar' : 'course-sidebar');
    const loading = screen.getByTestId('course-loading');
    expect(loading.closest('main')).not.toBeNull();
    expect(within(loading).getByRole('status', { name: lesson ? en.lesson.loading : en.courseTree.loadingCourse })).toHaveAttribute('aria-busy', 'true');
    expect(within(loading).getByText(lesson ? en.lesson.eyebrow : anonymous ? en.anon.eyebrow : en.student.courseEyebrow)).toBeInTheDocument();
    expect(within(loading).queryByTestId('tenant-social-links')).not.toBeInTheDocument();
    expect(within(loading).getByRole('heading', { level: 1, name: lesson ? en.lesson.loading : en.courseTree.loadingCourse })).toBeInTheDocument();
    expect(screen.queryByTestId('brand-loader-mark')).not.toBeInTheDocument();
    const appBar = anonymous
      ? screen.getByRole('link', { name: en.auth.signInLink }).closest('header')
      : screen.getByTestId('shell-breadcrumbs').closest('header');
    expect(appBar).not.toBeNull();

    await act(async () => { releaseChunk({ default: page('Loaded lesson') }); });

    expect(await screen.findByText('Loaded lesson')).toBeInTheDocument();
    expect(screen.queryByTestId('course-loading')).not.toBeInTheDocument();
    expect(sidebar).toBeInTheDocument();
    expect(appBar).toBeInTheDocument();
  });

  it.each([767, 768, 899, 900])('switches course navigation at md (viewport: %s)', async (width) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('min-width') && width >= Number(/min-width:\s*(\d+)/u.exec(query)?.[1]),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }));
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());

    await renderShell('/my/courses/c1/lessons/l1');

    if (width >= 900) {
      expect(await screen.findByTestId('course-sidebar')).toBeInTheDocument();
      expect(screen.queryByTestId('member-bottom-nav')).not.toBeInTheDocument();
    } else {
      expect(await screen.findByTestId('member-bottom-nav')).toBeInTheDocument();
      expect(screen.queryByTestId('course-sidebar')).not.toBeInTheDocument();
    }
  });

  it.each(['/my/courses/c1', '/my/courses/c1/lessons/l1'])('keeps the sidebar beside the app bar with internal scrolling on %s', async (path) => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okStructure(), okOffer(false, 'https://courses.example.org/logo.svg'), noNotifications());

    await renderShell(path);

    const sidebar = await screen.findByTestId('course-sidebar');
    expect(sidebar.closest('aside')).toHaveStyle({
      alignSelf: 'flex-start',
      position: 'sticky',
      top: 'var(--member-app-bar-height)',
      height: 'calc(100dvh - var(--member-app-bar-height))',
      maxHeight: 'calc(100dvh - var(--member-app-bar-height))',
    });
    expect(sidebar).toHaveStyle({ overflowY: 'auto' });
    const brand = screen.getByTestId('shell-brand');
    expect(brand.closest('aside')).toBeNull();
    expect(brand.parentElement).toHaveStyle({ position: 'sticky', top: '0', height: 'var(--member-app-bar-height)' });
    expect(brand).toHaveAttribute('href', '/start');
    expect(await within(brand).findByRole('img', { name: 'Acme' })).toHaveAttribute('src', 'https://courses.example.org/logo.svg');
    expect(screen.getByTestId('course-sidebar-back')).toHaveAttribute('href', '/start');
  });

  it('carries the lesson breadcrumb in the app bar', async () => {
    stubMatchingViewport('min-width');
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());

    await renderShell('/my/courses/c1/lessons/l1');

    const crumbs = await screen.findByTestId('member-breadcrumbs');
    expect(screen.getByTestId('shell-breadcrumbs')).toContainElement(crumbs);
    expect(within(crumbs).getByRole('link', { name: 'JavaScript from scratch' })).toHaveAttribute(
      'href',
      '/my/courses/c1',
    );
    expect(within(crumbs).getByText('Basics')).toBeInTheDocument();
    expect(within(crumbs).getByText('Start')).toBeInTheDocument();
    expect(within(crumbs).getByText('Zmienne')).toBeInTheDocument();
  });

  it('compacts the app-bar breadcrumb to the course and the lesson below sm', async () => {
    stubMatchingViewport('max-width');
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());

    await renderShell('/my/courses/c1/lessons/l1');

    const crumbs = await screen.findByTestId('member-breadcrumbs');
    expect(within(crumbs).getByRole('link', { name: 'JavaScript from scratch' })).toBeInTheDocument();
    expect(within(crumbs).getByText('Zmienne')).toBeInTheDocument();
    expect(within(crumbs).queryByText('Basics')).not.toBeInTheDocument();
    expect(within(crumbs).queryByText('Start')).not.toBeInTheDocument();
  });

  it('gives the compact app bar to the breadcrumb instead of truncating the brand', async () => {
    stubMatchingViewport('max-width');
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());

    await renderShell('/my/courses/c1/lessons/l1');

    await screen.findByTestId('member-breadcrumbs');
    expect(screen.queryByTestId('shell-brand')).not.toBeInTheDocument();
  });

  it('leaves the app bar without a breadcrumb outside a lesson', async () => {
    stubMatchingViewport('min-width');
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());

    await renderShell('/my/courses/c1');

    await screen.findByTestId('course-sidebar');
    expect(screen.queryByTestId('member-breadcrumbs')).not.toBeInTheDocument();
  });

  it('gives the desktop course overview one lesson filter, in the main-column program', async () => {
    stubMatchingViewport('min-width');
    server.use(
      okMe(),
      okNavigation(),
      okStructure(),
      okOffer(),
      noNotifications(),
      http.get('/api/student/progress', () =>
        HttpResponse.json({ ok: true, data: { progress: { courseId: 'c1', completedLessonIds: [] } } })),
      http.get('/api/student/courses', () => HttpResponse.json({ ok: true, data: { courses: [] } })),
    );

    await renderShell('/my/courses/c1', page(en.redirects.targetLesson), () => <CourseStructurePage courseId="c1" />);

    const program = await screen.findByTestId('course-tree-inline');
    const sidebar = screen.getByTestId('course-sidebar');
    expect(program.closest('main')).not.toBeNull();
    expect(within(program).getByTestId('course-tree')).toBeInTheDocument();
    expect(within(sidebar).getByTestId('course-tree')).toBeInTheDocument();
    expect(screen.getAllByTestId('lesson-search')).toHaveLength(1);
    expect(within(program).getByTestId('lesson-search')).toBeInTheDocument();
    expect(within(sidebar).queryByTestId('lesson-search-hint')).not.toBeInTheDocument();
  });

  it('keeps the lesson filter in the desktop sidebar on a lesson page', async () => {
    stubMatchingViewport('min-width');
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());

    await renderShell('/my/courses/c1/lessons/l1');

    const sidebar = await screen.findByTestId('course-sidebar');
    expect(await within(sidebar).findByTestId('course-tree')).toBeInTheDocument();
    expect(screen.getAllByTestId('lesson-search')).toHaveLength(1);
    expect(within(sidebar).getByTestId('lesson-search')).toBeInTheDocument();
  });

  it('shows the full desktop sidebar program on the overview after a lesson-page filter', async () => {
    stubMatchingViewport('min-width');
    const user = userEvent.setup();
    server.use(
      okMe(),
      okNavigation(),
      okStructure(),
      okOffer(),
      noNotifications(),
      http.get('/api/student/progress', () =>
        HttpResponse.json({ ok: true, data: { progress: { courseId: 'c1', completedLessonIds: [] } } })),
    );

    const { router } = await renderShell('/my/courses/c1/lessons/l1');

    const sidebar = await screen.findByTestId('course-sidebar');
    await user.type(await within(sidebar).findByTestId('lesson-search'), 'nonexistent');
    expect(await within(sidebar).findByTestId('tree-no-results')).toBeInTheDocument();

    await act(() => router.navigate({ to: '/my/courses/$courseId', params: { courseId: 'c1' } }));

    expect(screen.getByTestId('course-sidebar')).toBe(sidebar);
    expect(within(sidebar).queryByTestId('lesson-search')).not.toBeInTheDocument();
    expect(within(sidebar).queryByTestId('tree-no-results')).not.toBeInTheDocument();
    expect(within(sidebar).getByTestId('course-tree')).toBeInTheDocument();
  });

  it('uses the member shell navigation for a definite missing course', async () => {
    stubViewport(true);
    server.use(
      okMe(),
      okNavigation(),
      okOffer(),
      noNotifications(),
      http.get('/api/student/courses/:courseId/structure', () =>
        HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'Not found' } }, { status: 404 }),
      ),
    );

    await renderShell('/my/courses/c-missing');

    expect(await screen.findByTestId('member-sidebar')).toBeInTheDocument();
    expect(screen.queryByTestId('course-sidebar')).not.toBeInTheDocument();
  });

  it('does not offer an empty program sheet below md for a definite missing course', async () => {
    stubViewport(false);
    server.use(
      okMe(),
      okNavigation(),
      okOffer(),
      noNotifications(),
      http.get('/api/student/courses/:courseId/structure', () =>
        HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'Not found' } }, { status: 404 }),
      ),
    );

    await renderShell('/my/courses/c-missing');

    expect(await screen.findByTestId('member-bottom-nav')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('program-button')).not.toBeInTheDocument());
    expect(screen.queryByTestId('program-button-wide')).not.toBeInTheDocument();
    expect(screen.queryByTestId('course-program-sheet')).not.toBeInTheDocument();
  });

  it('shows the Studio app-bar button only to staff', async () => {
    stubViewport(true);
    server.use(okMe({ staffRole: 'admin', memberId: null }), okNavigation(), okOffer(), noNotifications());

    await renderShell('/start');

    const studioLink = await screen.findByTestId('member-studio-link');
    expect(studioLink).toHaveAttribute('href', '/panel');
    expect(studioLink).toHaveTextContent('Studio');
    expect(studioLink.querySelector('svg')).toBeInTheDocument();
    expect(window.getComputedStyle(studioLink).getPropertyValue('min-height')).toBe('44px');
  });

  it('hides the Studio app-bar button from member-only accounts', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications());

    await renderShell('/start');

    expect(await screen.findByText('Start')).toBeInTheDocument();
    expect(screen.queryByTestId('member-studio-link')).not.toBeInTheDocument();
  });

  it('renders spaces, course rings and locked upsells in one sidebar list', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications());
    const user = userEvent.setup();

    await renderShell('/my');

    const space = await screen.findByTestId('sidebar-space-s1');
    const sidebar = screen.getByTestId('member-sidebar');
    expect(sidebar).toContainElement(space);
    expect(space).toHaveAttribute('href', '/community/s1');
    expect(space).toHaveTextContent('General');
    expect(space.querySelector('svg')).not.toBeNull();

    const inProgress = within(sidebar).getByTestId('sidebar-course-c1');
    expect(inProgress).toHaveAttribute('href', '/my/courses/c1');
    expect(inProgress).toHaveTextContent('33%');
    expect(within(inProgress).getByTestId('progress-ring')).toBeInTheDocument();
    expect(within(inProgress).queryByTestId('completion-mark')).not.toBeInTheDocument();

    const done = within(sidebar).getByTestId('sidebar-course-c2');
    expect(done).not.toHaveTextContent('%');
    expect(within(done).getByTestId('completion-mark')).toBeInTheDocument();
    expect(within(done).queryByTestId('progress-ring')).not.toBeInTheDocument();

    const locked = within(sidebar).getByTestId('sidebar-locked-s9');
    expect(locked).toHaveAttribute('href', '/checkout/p1');
    await user.hover(locked);
    expect(await screen.findByText(en.shell.lockedSpaceHint)).toBeInTheDocument();
    expect(await screen.findByText(en.community.productGatedFor({ product: 'Program Pro' }))).toBeInTheDocument();
    expect(within(sidebar).getByText(en.shell.spacesSection)).toBeInTheDocument();
  });

  it.each([true, false])('lists active downloads beneath spaces and selects the product page (desktop: %s)', async (desktop) => {
    stubViewport(desktop);
    server.use(
      okMe(), okNavigation(), okOffer(), noNotifications(),
      http.get('/api/my/products', () => HttpResponse.json({ ok: true, data: { products: [
        downloadProduct('p1'), downloadProduct('p2'), downloadProduct('p3', 'expired'),
        downloadProduct('p4', 'upcoming'), downloadProduct('p5', 'active', false),
      ] } })),
    );

    await renderShell('/my/course/p1');
    if (!desktop) await userEvent.click(await screen.findByTestId('member-tab-menu'));

    const sidebar = await screen.findByTestId('member-sidebar');
    const downloads = await within(sidebar).findByTestId('sidebar-downloads');
    expect(within(downloads).getByRole('heading', { name: en.shell.downloadsSection })).toBeInTheDocument();
    expect(within(downloads).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Field guide p1', 'Field guide p2',
    ]);
    const selected = within(downloads).getByTestId('sidebar-product-p1');
    expect(selected).toHaveAttribute('href', '/my/course/p1');
    expect(selected).toHaveAttribute('aria-current', 'page');
    expect(within(downloads).getByTestId('sidebar-product-p2')).not.toHaveAttribute('aria-current');
    const lastSpace = await within(sidebar).findByTestId('sidebar-locked-s9');
    expect(lastSpace.compareDocumentPosition(downloads)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(within(sidebar).queryByTestId('sidebar-products')).not.toBeInTheDocument();
  });

  it.each([true, false])('omits the downloads section without active downloadable products (desktop: %s)', async (desktop) => {
    stubViewport(desktop);
    let productsLoaded = false;
    server.use(
      okMe(), okNavigation(), okOffer(), noNotifications(),
      http.get('/api/my/products', () => {
        productsLoaded = true;
        return HttpResponse.json({ ok: true, data: { products: [
          downloadProduct('p1', 'active', false), downloadProduct('p2', 'expired'),
        ] } });
      }),
    );

    await renderShell('/start');
    if (!desktop) await userEvent.click(await screen.findByTestId('member-tab-menu'));

    const sidebar = await screen.findByTestId('member-sidebar');
    await waitFor(() => {
      expect(productsLoaded).toBe(true);
      expect(within(sidebar).queryByText(en.common.loading)).not.toBeInTheDocument();
    });
    expect(screen.queryByTestId('sidebar-downloads')).not.toBeInTheDocument();
  });

  it('keeps messages in the sidebar and avatar menu', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications());
    const user = userEvent.setup();

    await renderShell('/my');

    const sidebar = await screen.findByTestId('member-sidebar');
    expect(within(sidebar).queryByTestId('sidebar-products')).toBeNull();
    expect(await within(sidebar).findByTestId('sidebar-messages')).toHaveAttribute('href', '/messages');
    expect(within(sidebar).queryByTestId('sidebar-account')).toBeNull();
    expect(within(sidebar).queryByTestId('notification-nav')).toBeNull();

    await user.click(screen.getByTestId('member-account-menu'));

    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      en.student.myProducts,
      en.messages.navLabel,
      en.account.menuAccount,
      en.tenant.signOut,
    ]);
    expect(within(menu).getByTestId('member-account-products')).toHaveAttribute(
      'href',
      '/my/products',
    );
    expect(within(menu).getByTestId('member-account-messages')).toHaveAttribute('href', '/messages');
  });

  it('leaves messages out of the avatar menu when direct messages are off', async () => {
    stubViewport(true);
    server.use(
      okMe(),
      okNavigation(navigation({ directMessagesEnabled: false })),
      okOffer(),
      noNotifications(),
    );
    const user = userEvent.setup();

    await renderShell('/my');

    await user.click(await screen.findByTestId('member-account-menu'));

    expect(await screen.findByTestId('member-account-products')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByTestId('member-account-messages')).not.toBeInTheDocument());
    expect(screen.queryByTestId('sidebar-messages')).not.toBeInTheDocument();
  });

  it.each([true, false])('shows the messages unread badge (desktop: %s)', async (desktop) => {
    stubViewport(desktop);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications(),
      http.get('/api/messages/unread-count', () => HttpResponse.json({ ok: true, data: { unread: 3 } })),
    );
    await renderShell('/messages');
    if (!desktop) await userEvent.click(await screen.findByTestId('member-tab-menu'));
    const navigation = within(await screen.findByTestId(desktop ? 'member-sidebar' : 'member-menu-sheet'));
    const messagesId = desktop ? 'sidebar-messages' : 'member-account-messages';
    const messages = await navigation.findByTestId(messagesId);
    expect(messages).toHaveAttribute('href', '/messages');
    if (desktop) expect(messages).toHaveAttribute('aria-current', 'page');
    expect(await navigation.findByTestId(`${messagesId}-unread`)).toHaveTextContent('3');
    expect(messages).toHaveTextContent(en.messages.unreadAria({ count: 3 }));
  });

  it('marks a space row with an unread dot and a labelled row', async () => {
    stubViewport(true);
    server.use(
      okMe(),
      okNavigation(navigation({
        spaces: [
          { id: 's1', slug: 'general', name: 'General', visibility: 'members', position: 0, isFollowing: true, unread: true, courseIds: [] },
          { id: 's2', slug: 'cicha', name: 'Quiet', visibility: 'members', position: 1, isFollowing: false, unread: false, courseIds: [] },
        ],
      })),
      okOffer(),
      noNotifications(),
    );

    await renderShell('/my');

    const unread = await screen.findByTestId('sidebar-space-s1');
    expect(unread).toHaveAttribute('aria-label', en.shell.spaceUnreadLabel({ name: 'General' }));
    expect(within(unread).getByTestId('sidebar-space-s1-unread')).toBeInTheDocument();

    const quiet = screen.getByTestId('sidebar-space-s2');
    expect(quiet).not.toHaveAttribute('aria-label');
    expect(within(quiet).queryByTestId('sidebar-space-s2-unread')).not.toBeInTheDocument();
  });

  it('nests a course space under its course row instead of the flat space list', async () => {
    stubViewport(true);
    server.use(
      okMe(),
      okNavigation(navigation({
        spaces: [
          { id: 's1', slug: 'general', name: 'General', visibility: 'members', position: 0, isFollowing: true, unread: false, courseIds: [] },
          { id: 's2', slug: 'js', name: 'JS Course', visibility: 'product', position: 1, isFollowing: true, unread: true, courseIds: ['c1'] },
        ],
      })),
      okOffer(),
      noNotifications(),
    );

    await renderShell('/my');

    const nested = await screen.findByTestId('sidebar-space-s2');
    expect(screen.getByTestId('sidebar-course-c1').nextElementSibling).toBe(nested);
    expect(nested).toHaveAttribute('href', '/community/s2');
    expect(nested).toHaveStyle({ paddingLeft: '34px' });
    expect(within(nested).getByTestId('sidebar-space-s2-unread')).toBeInTheDocument();
    expect(nested).toHaveAccessibleName(en.shell.spaceUnreadLabel({ name: 'JS Course' }));
    expect(screen.getByTestId('sidebar-space-s1').nextElementSibling).toBe(
      screen.getByTestId('sidebar-course-c1'),
    );
  });

  it('keeps a space shared by two courses in the flat list', async () => {
    stubViewport(true);
    server.use(
      okMe(),
      okNavigation(navigation({
        spaces: [
          { id: 's2', slug: 'js', name: 'JS Course', visibility: 'product', position: 0, isFollowing: true, unread: false, courseIds: ['c1', 'c2'] },
        ],
      })),
      okOffer(),
      noNotifications(),
    );

    await renderShell('/my');

    const shared = await screen.findByTestId('sidebar-space-s2');
    expect(shared.nextElementSibling).toBe(screen.getByTestId('sidebar-course-c1'));
  });

  it('renders a locked space without a product as a non-interactive row', async () => {
    stubViewport(true);
    server.use(
      okMe(),
      okNavigation(navigation({
        lockedSpaces: [{ id: 's9', slug: 'premium', name: 'Premium', description: null, productIds: [] }],
      })),
      okOffer(),
      noNotifications(),
    );

    await renderShell('/my');

    const locked = await screen.findByTestId('sidebar-locked-s9');
    expect(locked).not.toHaveAttribute('href');
    expect(locked).toHaveAttribute('aria-disabled', 'true');
  });

  it('marks the open space as the current page and leaves the others unmarked', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications());

    await renderShell('/community/s1');

    expect(await screen.findByTestId('sidebar-space-s1')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('sidebar-course-c1')).not.toHaveAttribute('aria-current');
    expect(screen.getByTestId('sidebar-start')).not.toHaveAttribute('aria-current');
  });

  it('marks Start as the current page on the member home path', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications());

    await renderShell(memberHomePath());

    expect(await screen.findByTestId('sidebar-start')).toHaveAttribute('aria-current', 'page');
  });

  it('keeps Start highlighted on the course library it links to', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications());

    await renderShell('/my');

    expect(await screen.findByTestId('sidebar-start')).toHaveAttribute('aria-current', 'page');
  });

  it('lists Szukaj above the spaces section', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications());

    await renderShell(memberSearchPath());

    const search = await screen.findByTestId('sidebar-search');
    expect(search).toHaveAttribute('href', memberSearchPath());
    expect(search).toHaveTextContent(en.shell.searchEntry);
    expect(search).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('sidebar-start')).not.toHaveAttribute('aria-current');
  });

  it('keeps the bell in the app bar at every breakpoint', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications());

    const desktop = await renderShell(memberHomePath());
    expect(await screen.findByTestId('notification-bell')).toBeInTheDocument();
    expect(screen.queryByTestId('notification-nav')).not.toBeInTheDocument();
    desktop.unmount();

    stubViewport(false);
    await renderShell(memberHomePath());

    expect(await screen.findByTestId('notification-bell')).toBeInTheDocument();
  });

  it('shows the unread notification count on the app-bar bell', async () => {
    stubViewport(true);
    server.use(
      okMe(),
      okNavigation(),
      okOffer(),
      http.get('/api/notifications/unread-count', () =>
        HttpResponse.json({ ok: true, data: { unread: 4 } })),
    );

    await renderShell(memberHomePath());

    const bell = await screen.findByTestId('notification-bell');
    expect(await within(bell).findByText('4')).toBeInTheDocument();
    await waitFor(() =>
      expect(bell).toHaveAttribute('aria-label', en.notifications.unreadAria({ count: 4 })));
  });

  it('leaves the unauthenticated tier without a bell', async () => {
    stubViewport(false);
    server.use(okMe({ tenant: null }), okOffer());

    await renderShell(memberHomePath());

    expect(await screen.findByRole('link', { name: en.auth.signInLink })).toBeInTheDocument();
    expect(screen.queryByTestId('notification-bell')).not.toBeInTheDocument();
  });

  it('offers a single cycling colour scheme button in the member topbar', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications());

    await renderShell(memberHomePath());

    expect(await screen.findByTestId('color-scheme-cycle')).toBeInTheDocument();
    expect(screen.queryByTestId('color-scheme-switcher')).not.toBeInTheDocument();
  });

  it('shows the member identity block linking to the account page', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications());

    await renderShell('/my');

    const identity = await screen.findByTestId('member-identity');
    expect(identity).toHaveAttribute('href', '/account');
    expect(identity).toHaveTextContent('John Member');
    expect(identity).toHaveTextContent('jan@example.com');
    expect(identity).toHaveTextContent('JM');
  });

  it('prefers the community display name over the account name', async () => {
    stubViewport(true);
    server.use(
      okMe({ displayName: 'Janek z Acme' }),
      okNavigation(),
      okOffer(),
      noNotifications(),
    );

    await renderShell('/my');

    const identity = await screen.findByTestId('member-identity');
    expect(identity).toHaveTextContent('Janek z Acme');
    expect(identity).toHaveTextContent('JZ');
  });

  it('renders the banned banner once, above the page outlet', async () => {
    stubViewport(true);
    server.use(okMe({ banned: true }), okNavigation(), okOffer(), noNotifications());

    await renderShell('/my');

    expect(await screen.findAllByText(en.community.bannedBanner)).toHaveLength(1);
  });

  it('keeps the global banned banner on accessible lesson pages', async () => {
    stubViewport(true);
    server.use(okMe({ banned: true }), okNavigation(), okStructure(), okOffer(), noNotifications());

    await renderShell('/my/courses/c1/lessons/l1');

    expect(await screen.findByTestId('course-sidebar')).toBeInTheDocument();
    expect(screen.getByText(en.community.bannedBanner)).toBeInTheDocument();
  });

  it('keeps the member-view banner in the sticky app bar, out of the scrolling page', async () => {
    stubViewport(true);
    server.use(okMe({ impersonated: true }), okNavigation(), okOffer(), noNotifications());

    await renderShell('/my');

    const banner = await screen.findByTestId('impersonation-banner');
    expect(banner.closest('header')).not.toBeNull();
    expect(banner.closest('main')).toBeNull();
  });

  it('hands the bar over to the course while a course page is open', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());

    await renderShell('/my/courses/c1');

    const overview = await screen.findByTestId('course-sidebar-overview');
    const courseSidebar = screen.getByTestId('course-sidebar');
    expect(courseSidebar).toContainElement(overview);
    expect(overview).toHaveAttribute('aria-current', 'page');
    expect(within(courseSidebar).getByTestId('course-sidebar-back')).toHaveAttribute(
      'href',
      memberHomePath(),
    );
    expect(screen.queryByTestId('member-sidebar')).not.toBeInTheDocument();
  });

  it('keeps the course bar with the open lesson highlighted', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());

    await renderShell('/my/courses/c1/lessons/l1');

    const currentLesson = await screen.findByTestId('lesson-button-l1');
    expect(screen.getByTestId('course-sidebar')).toContainElement(currentLesson);
    expect(currentLesson).toHaveAttribute('data-selected');
  });

  it('keeps the bell and the avatar menu in the app bar on a lesson page', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());

    await renderShell('/my/courses/c1/lessons/l1');

    const bar = (await screen.findByTestId('notification-bell')).closest('header');
    expect(bar).not.toBeNull();
    const trigger = screen.getByTestId('member-account-menu');
    expect(bar).toContainElement(trigger);
    expect(within(trigger).getByTestId('user-avatar')).toHaveTextContent('JM');
    expect(screen.getByTestId('course-sidebar')).not.toContainElement(trigger);
  });

  it('restores the member bar outside course pages', async () => {
    stubViewport(true);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications());

    await renderShell('/community/s1');

    expect(await screen.findByTestId('member-sidebar')).toBeInTheDocument();
    expect(screen.queryByTestId('course-sidebar')).not.toBeInTheDocument();
  });

  it('swaps the sidebar for the bottom bar below md', async () => {
    stubViewport(false);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications());

    await renderShell(memberHomePath());

    const bar = await screen.findByTestId('member-bottom-nav');
    expect(within(bar).getByTestId('member-tab-start')).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByTestId('member-sidebar')).not.toBeInTheDocument();
  });

  it('hides the mobile bottom bar and reveals a focused composer above the keyboard', async () => {
    stubViewport(false);
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    const user = userEvent.setup();
    const Composer = () => (
      <PostComposer
        label="Question"
        placeholder="Write a question"
        submitLabel="Send"
        pendingLabel="Sending"
        busy={false}
        onSubmit={() => undefined}
        testId="keyboard-composer"
      />
    );

    await renderShell('/my/courses/c1/lessons/l1', Composer);
    scrollIntoView.mockClear();
    await user.click(await screen.findByTestId('keyboard-composer-input'));

    const input = await screen.findByTestId('keyboard-composer-input');
    expect(input).toHaveFocus();
    expect(input.closest('[data-mobile-keyboard-anchor]')).toHaveStyle({
      scrollMarginBottom: 'calc(5.5rem + env(safe-area-inset-bottom))',
    });
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
    expect(screen.queryByTestId('member-bottom-nav')).not.toBeInTheDocument();

    await user.click(document.body);
    expect(await screen.findByTestId('member-bottom-nav')).toBeInTheDocument();
    scrollIntoView.mockRestore();
  });

  it('restores the mobile bottom bar when the focused composer unmounts', async () => {
    stubViewport(false);
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    const user = userEvent.setup();
    const RemovableComposer = () => {
      const [visible, setVisible] = useState(true);
      return visible ? (
        <PostComposer
          label="Question"
          submitLabel="Send"
          pendingLabel="Sending"
          focusOnMount
          busy={false}
          onSubmit={() => undefined}
          onCancel={() => setVisible(false)}
          testId="removable-composer"
        />
      ) : null;
    };

    await renderShell('/my/courses/c1/lessons/l1', RemovableComposer);

    expect(await screen.findByTestId('removable-composer-input')).toHaveFocus();
    expect(screen.queryByTestId('member-bottom-nav')).not.toBeInTheDocument();
    scrollIntoView.mockClear();

    await user.click(screen.getByRole('button', { name: en.common.cancel }));

    expect(await screen.findByTestId('member-bottom-nav')).toBeInTheDocument();
    expect(scrollIntoView).not.toHaveBeenCalled();
    scrollIntoView.mockRestore();
  });

  it('opens the menu sheet with navigation and the avatar account actions', async () => {
    stubViewport(false);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications());
    const user = userEvent.setup();

    await renderShell('/my');
    await user.click(await screen.findByTestId('member-tab-menu'));

    const sheet = await screen.findByTestId('member-menu-sheet');
    expect(within(sheet).getByTestId('member-sidebar')).toBeInTheDocument();
    const identity = within(sheet).getByTestId('member-identity');
    const space = await within(sheet).findByTestId('sidebar-space-s1');
    const actions = within(sheet).getByTestId('member-menu-account-actions');
    expect(space).toHaveTextContent('General');
    expect(within(sheet).queryByTestId('sidebar-products')).not.toBeInTheDocument();
    expect(identity).toHaveTextContent('John Member');
    expect(identity).not.toHaveAttribute('href');
    expect(identity.compareDocumentPosition(space)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(space.compareDocumentPosition(actions)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect([
      within(actions).getByTestId('member-account-products'),
      within(actions).getByTestId('member-account-messages'),
      within(actions).getByTestId('member-account-link'),
      within(actions).getByTestId('member-sign-out'),
    ].map((item) => item.textContent)).toEqual([
      en.student.myProducts,
      en.messages.navLabel,
      en.account.menuAccount,
      en.tenant.signOut,
    ]);
    expect(within(actions).getByTestId('member-account-products')).toHaveAttribute(
      'href',
      '/my/products',
    );
    expect(within(actions).getByTestId('member-account-messages')).toHaveAttribute(
      'href',
      '/messages',
    );
    expect(within(actions).getByTestId('member-account-link')).toHaveAttribute('href', '/account');
    expect(within(sheet).getByTestId('color-scheme-switcher')).toBeInTheDocument();
    expect(within(sheet).queryByTestId('notification-nav')).not.toBeInTheDocument();
    expect(within(sheet).queryByTestId('sidebar-messages')).not.toBeInTheDocument();
    expect(within(sheet).queryByTestId('sidebar-start')).not.toBeInTheDocument();
    expect(within(sheet).queryByTestId('sidebar-search')).not.toBeInTheDocument();
  });

  it('includes the staff Studio row in the mobile menu account group', async () => {
    stubViewport(false);
    server.use(okMe({ staffRole: 'admin', memberId: null }), okNavigation(), okOffer(), noNotifications());
    const user = userEvent.setup();

    await renderShell('/my');
    await user.click(await screen.findByTestId('member-tab-menu'));

    const actions = within(await screen.findByTestId('member-menu-sheet')).getByTestId(
      'member-menu-account-actions',
    );
    const studio = within(actions).getByTestId('member-account-studio-link');
    const products = within(actions).getByTestId('member-account-products');
    expect(studio).toHaveAttribute('href', '/panel');
    expect(studio).toHaveTextContent('Studio');
    expect(studio.compareDocumentPosition(products)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('keeps a mobile menu sign-out failure visible after the sheet closes', async () => {
    stubViewport(false);
    let signOutCalls = 0;
    server.use(
      okMe(),
      okNavigation(),
      okOffer(),
      noNotifications(),
      http.post('*', () => {
        signOutCalls += 1;
        return HttpResponse.json(
          { code: 'TEST_FAILURE', message: 'Could not sign out' },
          { status: 500 },
        );
      }),
    );
    const user = userEvent.setup();

    await renderShell('/my');
    await user.click(await screen.findByTestId('member-tab-menu'));
    const sheet = await screen.findByTestId('member-menu-sheet');
    await user.click(within(sheet).getByTestId('member-sign-out'));

    await waitFor(() => expect(signOutCalls).toBe(1));
    await waitFor(() => expect(screen.queryByTestId('member-menu-sheet')).not.toBeInTheDocument());
    expect(await screen.findByRole('alert')).toHaveTextContent(en.errors.messageInternal);
  });

  it('exits impersonation from the mobile menu without signing out', async () => {
    stubViewport(false);
    const assign = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, assign });
    let stopped = false;
    const signOutCalls: string[] = [];
    server.use(
      okMe({ impersonated: true }),
      okNavigation(),
      okOffer(),
      noNotifications(),
      http.post('/api/impersonation/stop', () => {
        stopped = true;
        return HttpResponse.json({ ok: true, data: { ended: true } });
      }),
      http.post('*', ({ request }) => {
        signOutCalls.push(new URL(request.url).pathname);
        return HttpResponse.json({ success: true });
      }),
    );
    const user = userEvent.setup();

    await renderShell('/my');
    await user.click(await screen.findByTestId('member-tab-menu'));

    const sheet = await screen.findByTestId('member-menu-sheet');
    const control = within(sheet).getByTestId('member-sign-out');
    await waitFor(() => expect(control).toHaveTextContent(en.shell.impersonationExit));
    expect(within(sheet).queryByTestId('member-account-messages')).not.toBeInTheDocument();
    await user.click(control);

    await waitFor(() => {
      expect(stopped).toBe(true);
      expect(assign).toHaveBeenCalledWith('/panel/members');
    });
    expect(signOutCalls).toEqual([]);
  });

  it('offers the program in both a compact and a wide app-bar control', async () => {
    stubViewport(false);
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());
    const user = userEvent.setup();

    await renderShell('/my/courses/c1/lessons/l1');

    const compact = await screen.findByTestId('program-button');
    expect(compact).toHaveAccessibleName('Program');
    expect(screen.getByTestId('program-button-wide')).toHaveTextContent('Program');

    await user.click(screen.getByTestId('program-button-wide'));
    expect(await screen.findByTestId('course-program-sheet')).toBeInTheDocument();
  });

  it('carries the course program in a sheet opened from the app bar', async () => {
    stubViewport(false);
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());
    const user = userEvent.setup();

    await renderShell('/my/courses/c1/lessons/l1');
    await user.click(await screen.findByTestId('program-button'));

    const sheet = await screen.findByTestId('course-program-sheet');
    expect(await within(sheet).findByTestId('lesson-button-l1')).toHaveAttribute('data-selected');
    expect(within(sheet).getByTestId('course-sidebar-back')).toHaveAttribute(
      'href',
      memberHomePath(),
    );
  });

  it('closes an open sheet once navigation lands on the next page', async () => {
    stubViewport(false);
    server.use(okMe(), okNavigation(), okStructure(), okOffer(), noNotifications());
    const user = userEvent.setup();

    await renderShell('/my/courses/c1');
    await user.click(await screen.findByTestId('program-button'));
    await user.click(await screen.findByTestId('lesson-button-l1'));

    expect(await screen.findByText(en.redirects.targetLesson)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByTestId('course-program-sheet')).not.toBeInTheDocument());
  });

  it('offers the program button only in course context', async () => {
    stubViewport(false);
    server.use(okMe(), okNavigation(), okOffer(), noNotifications());

    await renderShell('/community/s1');

    expect(await screen.findByTestId('member-bottom-nav')).toBeInTheDocument();
    expect(screen.queryByTestId('program-button')).not.toBeInTheDocument();
  });

  it('serves the public tier with the anonymous sidebar and a sign-in link', async () => {
    stubViewport(true);
    server.use(okMe({ tenant: null }), okOffer(), okPublicNavigation());

    await renderShell('/my');

    const signIn = await screen.findByRole('link', { name: en.auth.signInLink });
    expect(signIn).toHaveAttribute('href', `/login?${new URLSearchParams({ returnTo: '/my' }).toString()}`);
    expect(signIn.closest('header')).not.toBeNull();
    expect(within(screen.getByTestId('anon-sidebar')).queryByRole('link', { name: en.auth.signInLink })).toBeNull();
    expect(screen.queryByTestId('member-sidebar')).not.toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: en.shell.publicNavigationAria })).toBe(screen.getByTestId('anon-sidebar'));
    expect(screen.queryByRole('navigation', { name: en.shell.navigationAria })).not.toBeInTheDocument();
    expect(screen.getByText('Biblioteka')).toBeInTheDocument();
    expect(screen.getByTestId('color-scheme-cycle')).toBeInTheDocument();
    expect(screen.queryByTestId('color-scheme-switcher')).not.toBeInTheDocument();
  });

  it('keeps the public sign-in action on one line with a compact brand below 400px', async () => {
    stubViewportWidth(390);
    server.use(okMe({ tenant: null }), okOffer(), okPublicNavigation());

    await renderShell('/my');

    const signIn = await screen.findByRole('link', { name: en.auth.signInLink });
    expect(signIn).toHaveStyle({ whiteSpace: 'nowrap', minHeight: '44px' });
    expect(screen.getByTestId('tenant-name-mark')).toHaveStyle({ fontSize: '0.95rem' });
    expect(screen.getByTestId('shell-brand')).not.toHaveAttribute('aria-label');
    expect(screen.getByRole('link', { name: 'Acme' })).toBe(screen.getByTestId('shell-brand'));
    expect(screen.getByTestId('color-scheme-cycle')).toBeVisible();
  });

  it('lists public spaces, public courses and locked rows that lead to the home offer for a visitor', async () => {
    stubViewport(true);
    server.use(
      okMe({ tenant: null }),
      okOffer(),
      okPublicNavigation(publicNavigation({
        lockedSpaces: [
          {
            id: 's9',
            slug: 'premium',
            name: 'Premium',
            description: null,
            productIds: ['p1'],
            products: [{ id: 'p1', title: 'Program Pro' }],
          },
        ],
      })),
    );
    const user = userEvent.setup();

    await renderShell('/community/s1');

    const nav = await screen.findByTestId('anon-sidebar');
    const space = await within(nav).findByTestId('anon-sidebar-space-s1');
    expect(within(nav).getByTestId('anon-sidebar-start')).toHaveAttribute('href', '/');
    expect(space).toHaveAttribute('href', '/community/s1');
    expect(space).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByTestId('anon-sidebar-course-c1')).toHaveAttribute(
      'href',
      '/my/courses/c1',
    );
    const locked = within(nav).getByTestId('anon-sidebar-locked-s9');
    expect(locked).toHaveAttribute('href', '/#locked-s9');
    expect(within(screen.getByTestId('anon-sidebar-spaces')).getByTestId('anon-sidebar-locked-s9')).toBe(locked);
    expect(within(screen.getByTestId('anon-sidebar-courses')).getByTestId('anon-sidebar-course-c1')).toBeInTheDocument();
    expect(within(nav).getByText(en.shell.spacesSection)).toBeInTheDocument();
    expect(within(nav).getByText(en.anon.coursesSection)).toBeInTheDocument();
    await user.hover(locked);
    expect(await screen.findByText(en.shell.lockedSpaceHint)).toBeInTheDocument();
    expect(await screen.findByText(en.community.productGatedFor({ product: 'Program Pro' }))).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: en.auth.signInLink })).toBeNull();
    expect(screen.getAllByRole('link', { name: en.auth.signInLink })).toHaveLength(1);
    expect(within(nav).queryByTestId('member-identity')).not.toBeInTheDocument();
  });

  it('renders a sidebar group heading only when the group has rows', async () => {
    stubViewport(true);
    server.use(
      okMe({ tenant: null }),
      okOffer(),
      okPublicNavigation(publicNavigation({ spaces: [], lockedSpaces: [] })),
    );

    await renderShell('/my');

    const nav = await screen.findByTestId('anon-sidebar');
    expect(await within(nav).findByTestId('anon-sidebar-course-c1')).toBeInTheDocument();
    expect(within(nav).getByText(en.anon.coursesSection)).toBeInTheDocument();
    expect(within(nav).queryByText(en.shell.spacesSection)).not.toBeInTheDocument();
    expect(within(nav).queryByTestId('anon-sidebar-spaces')).not.toBeInTheDocument();
  });
});
