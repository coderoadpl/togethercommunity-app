import { AppBar } from '@mui/material';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { Course, CourseStructureWithAccess, ProgressView } from '#core/domain/index.js';

import { previewLessonCounts } from '#core/domain/index.js';

import { en } from '../../i18n/en.js';
import { LanguageProvider } from '../../i18n/index.js';
import { pl } from '../../i18n/pl.js';
import { stylesAt } from '../../lib/stylesheet.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { languagePreference } from '../../theme-mode.js';
import { CourseStructurePage } from './CourseStructurePage.js';

const structure: CourseStructureWithAccess = {
  courseId: 'course-1',
  name: 'JavaScript Foundations',
  accessStatus: 'partially-accessible',
  completionStatus: 'partially-completed',
  modules: [
    {
      id: 'm1',
      name: '01 - Fundamentals',
      accessStatus: 'fully-accessible',
      completionStatus: 'partially-completed',
      lessonCount: 3,
      previewLessonCount: 0,
      chapters: [
        {
          id: 'c1',
          name: 'Getting started',
          accessStatus: 'fully-accessible',
          completionStatus: 'partially-completed',
          lessonCount: 2,
          previewLessonCount: 0,
          lessons: [
            {
              contentId: 'ct1',
              lessonId: 'l1',
              name: 'Intro to Variables',
              accessStatus: 'fully-accessible',
              completionStatus: 'fully-completed',
              durationMinutes: 12,
            },
            {
              contentId: 'ct2',
              lessonId: 'l2',
              name: 'Advanced Variables',
              accessStatus: 'fully-accessible',
              completionStatus: 'not-completed',
              durationMinutes: 18,
            },
          ],
        },
        {
          id: 'c2',
          name: 'Preview chapter',
          accessStatus: 'partially-accessible',
          completionStatus: 'not-completed',
          lessonCount: 1,
          previewLessonCount: 0,
          lessons: [
            {
              contentId: 'ct3',
              lessonId: 'l3',
              name: 'Scope Basics',
              accessStatus: 'partially-accessible',
              completionStatus: 'not-completed',
            },
          ],
        },
      ],
    },
    {
      id: 'm2',
      name: '02 - Advanced',
      accessStatus: 'not-accessible',
      completionStatus: 'not-completed',
      lessonCount: 2,
      previewLessonCount: 0,
      chapters: [
        {
          id: 'c3',
          name: 'Locked chapter',
          accessStatus: 'not-accessible',
          completionStatus: 'not-completed',
          lessonCount: 2,
          previewLessonCount: 0,
          lessons: [
            {
              contentId: 'ct4',
              lessonId: 'l4',
              name: 'Closures Deep Dive',
              accessStatus: 'not-accessible',
              completionStatus: 'not-completed',
              durationMinutes: 30,
              unlockProductId: 'prod-advanced',
            },
            {
              contentId: 'ct5',
              lessonId: 'l5',
              name: 'Uncovered Lesson',
              accessStatus: 'not-accessible',
              completionStatus: 'not-completed',
            },
          ],
        },
      ],
    },
  ],
};

const catalog: Course[] = [
  {
    id: 'course-1',
    tenantId: 't1',
    name: 'JavaScript Foundations',
    description: 'Start from zero.',
    imageUrl: 'https://picsum.photos/seed/js/960/540',
    moduleOrder: [],
    publiclyVisible: false,
    legacyId: null,
    createdAt: '2026-07-12T10:00:00.000Z',
  },
];

const okMe = () =>
  http.get('/api/me', () =>
    HttpResponse.json({
      ok: true,
      data: {
        userId: 'u1',
        email: 'john@example.com',
        emailVerified: true,
        name: 'John Participant',
        tenant: {
          id: 't1',
          slug: 'acme',
          name: 'Acme',
          staffRole: null,
          memberId: 'm1',
          banned: false,
        },
      },
    }),
  );

const anonMe = () =>
  http.get('/api/me', () =>
    HttpResponse.json(
      { ok: false, error: { code: 'unauthorized', message: 'Sign in required' } },
      { status: 401 },
    ),
  );

const progressView = (lastViewedLessonId?: string): ProgressView => ({
  courseId: 'course-1',
  completedLessonIds: ['l1'],
  ...(lastViewedLessonId === undefined ? {} : { lastViewedLessonId }),
});

const closuresNext: ProgressView['resume'] = {
  target: { id: 'l4', name: 'Closures Deep Dive' },
  firstIncomplete: { id: 'l2', name: 'Advanced Variables' },
  isReview: false,
};

const mockPage = ({
  body = structure,
  lastViewedLessonId,
  progressPending = false,
  resume = { target: { id: 'l2', name: 'Advanced Variables' }, firstIncomplete: { id: 'l2', name: 'Advanced Variables' }, isReview: false },
}: {
  body?: CourseStructureWithAccess;
  lastViewedLessonId?: string;
  progressPending?: boolean;
  resume?: ProgressView['resume'];
} = {}) => {
  server.use(
    okMe(),
    http.get('/api/student/courses/:courseId/structure', () =>
      HttpResponse.json({ ok: true, data: { structure: body } }),
    ),
    http.get('/api/student/progress', () =>
      progressPending
        ? new Promise<never>(() => undefined)
        : HttpResponse.json({ ok: true, data: { progress: { ...progressView(lastViewedLessonId), resume } } }),
    ),
    http.get('/api/student/courses', () =>
      HttpResponse.json({ ok: true, data: { courses: catalog } }),
    ),
  );
};

const mediaQueryList = (query: string, matches: boolean) => ({
  matches,
  media: query,
  onchange: null,
  addListener: () => undefined,
  removeListener: () => undefined,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => false,
});

const stubViewport = (isCompact: boolean) => {
  vi.stubGlobal('matchMedia', (query: string) => mediaQueryList(query, isCompact && query.includes('max-width')));
};

const stubViewportWidth = (width: number) => {
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /min-width:\s*([\d.]+)px/u.exec(query)?.[1];
    const max = /max-width:\s*([\d.]+)px/u.exec(query)?.[1];
    return mediaQueryList(
      query,
      (min === undefined || width >= Number(min)) && (max === undefined || width <= Number(max)),
    );
  });
};

const anonOffer = {
  description: 'Start from zero.', imageUrl: null, salesUrl: null, supportUrl: null,
  product: { id: 'prod-advanced', priceCents: 19900, currency: 'PLN', interval: null },
} satisfies NonNullable<CourseStructureWithAccess['offer']>;

const anonCoursePage = (imageUrl: string | null, offer: NonNullable<CourseStructureWithAccess['offer']> = anonOffer) => {
  server.use(
    anonMe(),
    http.get('/api/public/courses/:courseId/structure', () =>
      HttpResponse.json({ ok: true, data: { structure: {
        ...structure, offer: { ...offer, imageUrl },
        modules: structure.modules.map((module) => {
          const chapters = module.chapters.map((chapter) => {
            const lessons = chapter.lessons.map((lesson) => ({ ...lesson, isPreview: lesson.lessonId === 'l1' }));
            return { ...chapter, ...previewLessonCounts(lessons), lessons };
          });
          return { ...module, ...previewLessonCounts(chapters.flatMap((chapter) => chapter.lessons)), chapters };
        }),
      } } }),
    ),
    http.get('/api/public/navigation', () =>
      HttpResponse.json({
        ok: true,
        data: {
          navigation: {
            defaultHomeSpaceId: null,
            spaces: [],
            courses: [
              {
                id: 'course-1',
                name: 'JavaScript Foundations',
                description: 'Start from zero.',
                imageUrl,
              },
            ],
            lockedSpaces: [],
          },
        },
      }),
    ),
  );
};

const STUB_HEADER_HEIGHT = 52;
const STUB_BUTTON_HEIGHT = 48;

const stubRect = (top: number, height: number): DOMRect => ({
  x: 0, y: top, top, left: 0, width: 350, height, right: 350, bottom: top + height, toJSON: () => ({}),
});

const stubOfferLayout = () => {
  const header = screen.getByTestId('test-sticky-header');
  const cardButton = screen.getByTestId('public-course-unlock-cta');
  const cardButtonSlot = cardButton.parentElement;
  let buttonTop = window.innerHeight;
  const measure = HTMLElement.prototype.getBoundingClientRect;
  const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === header) return stubRect(0, STUB_HEADER_HEIGHT);
    if (this === cardButton || this === cardButtonSlot) return stubRect(buttonTop, STUB_BUTTON_HEIGHT);
    return measure.call(this);
  });
  const heights = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(72);
  onTestFinished(() => {
    rects.mockRestore();
    heights.mockRestore();
  });
  return {
    placeCardButton: async (top: number, trigger: 'scroll' | 'resize' = 'scroll') => {
      buttonTop = top;
      await act(async () => {
        if (trigger === 'scroll') document.dispatchEvent(new Event('scroll'));
        else window.dispatchEvent(new Event('resize'));
        await new Promise<void>((resolve) => {
          window.requestAnimationFrame(() => resolve());
        });
      });
    },
  };
};

const renderPage = async (node: ReactNode) => {
  const rootRoute = createRootRoute({ component: () => node });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/my/courses/course-1'] }),
  });
  await router.load();
  return renderWithProviders(<RouterProvider router={router} />);
};

const lengthPx = (value: string | undefined): number | null => {
  if (value === undefined) return null;
  const match = /^([\d.]+)(px|rem)$/u.exec(value.trim());
  const amount = match?.[1];
  const unit = match?.[2];
  if (amount === undefined || unit === undefined) return null;
  const numeric = Number(amount);
  if (!Number.isFinite(numeric)) return null;
  return unit === 'rem' ? numeric * 16 : numeric;
};

const constrainedWidth = (
  element: Element,
  viewportWidth: number,
  columnWidth: number,
): number => {
  let width = columnWidth;
  let current: Element | null = element;
  while (current !== null && current !== document.documentElement) {
    const maxWidth = lengthPx(stylesAt(current, viewportWidth)['max-width']);
    if (maxWidth !== null) width = Math.min(width, maxWidth);
    current = current.parentElement;
  }
  return width;
};

describe('CourseStructurePage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('puts the compact program right under the progress card, ahead of tiles, cover, About and discussions', async () => {
    stubViewport(true);
    mockPage();
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const progressCard = await screen.findByTestId('course-progress-card');
    const inlineProgram = screen.getByTestId('course-tree-inline');
    const statTile = screen.getByTestId('stat-tile-lessons');
    const cover = await screen.findByTestId('course-cover');
    const aboutCard = screen.getByTestId('course-about-card');
    const discussionSearch = screen.getByTestId('course-discussion-search');
    const compactOrder = [progressCard, inlineProgram, statTile, cover, aboutCard, discussionSearch]
      .map((element) => [...document.body.querySelectorAll('*')].indexOf(element));

    expect(compactOrder).toEqual([...compactOrder].sort((left, right) => left - right));
    expect(inlineProgram).toHaveClass('MuiPaper-root');
    expect(screen.getAllByTestId('course-progress-card')).toHaveLength(1);
    expect(within(inlineProgram).getByTestId('course-tree')).toBeInTheDocument();
    expect(within(inlineProgram).getByRole('heading', { level: 2, name: en.courseOverview.curriculum })).toBeInTheDocument();
    expect(screen.getAllByTestId('course-tree')).toHaveLength(1);
    expect(within(inlineProgram).getByTestId('lesson-search')).toBeInTheDocument();
    expect(within(inlineProgram).getByTestId('module-toggle-m2').closest('[role="treeitem"]')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByText('Closures Deep Dive')).not.toBeInTheDocument();
  });

  it('keeps the one-column compact order and the About clamp between md and lg', async () => {
    stubViewportWidth(1000);
    mockPage();
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(240);
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(120);
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const progressCard = await screen.findByTestId('course-progress-card');
    const inlineProgram = screen.getByTestId('course-tree-inline');
    const statTile = screen.getByTestId('stat-tile-lessons');
    const cover = await screen.findByTestId('course-cover');
    const aboutCard = screen.getByTestId('course-about-card');
    const discussionSearch = screen.getByTestId('course-discussion-search');
    const order = [progressCard, inlineProgram, statTile, cover, aboutCard, discussionSearch]
      .map((element) => [...document.body.querySelectorAll('*')].indexOf(element));

    expect(order).toEqual([...order].sort((left, right) => left - right));
    expect(screen.queryByTestId('member-rail-leading')).not.toBeInTheDocument();
    expect(screen.queryByTestId('member-rail-trailing')).not.toBeInTheDocument();
    expect(screen.getByTestId('course-about-text')).toHaveAttribute('data-collapsed', 'true');
    expect(screen.getByTestId('course-about-toggle')).toBeInTheDocument();
    scrollHeight.mockRestore();
    clientHeight.mockRestore();
  });

  it('moves progress and discussion search into the rail from lg up', async () => {
    stubViewportWidth(1200);
    mockPage();
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const leading = await screen.findByTestId('member-rail-leading');
    expect(within(leading).getByTestId('course-progress-card')).toBeInTheDocument();
    expect(within(screen.getByTestId('member-rail-trailing')).getByTestId('course-discussion-search')).toBeInTheDocument();
    expect(screen.getByTestId('course-about-text')).toHaveAttribute('data-collapsed', 'false');
  });

  it('clamps a long compact About text to five lines behind a show more toggle', async () => {
    stubViewport(true);
    mockPage();
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(240);
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(120);
    await renderPage(<CourseStructurePage courseId="course-1" />);
    const user = userEvent.setup();

    const text = await screen.findByTestId('course-about-text');
    expect(text).toHaveAttribute('data-collapsed', 'true');
    expect(stylesAt(text, 390)['-webkit-line-clamp']).toBe('5');
    const toggle = screen.getByRole('button', { name: en.courseOverview.aboutShowMore });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', text.id);
    expect(stylesAt(toggle, 390)['margin-left']).toBe('-0.5rem');
    expect(stylesAt(toggle, 390)['padding-left']).toBe('0.5rem');

    await user.click(toggle);

    expect(text).toHaveAttribute('data-collapsed', 'false');
    expect(stylesAt(text, 390)['-webkit-line-clamp']).toBeUndefined();
    expect(screen.getByRole('button', { name: en.courseOverview.aboutShowLess })).toHaveAttribute('aria-expanded', 'true');
    scrollHeight.mockRestore();
    clientHeight.mockRestore();
  });

  it('shows a short compact About text without a toggle', async () => {
    stubViewport(true);
    mockPage();
    await renderPage(<CourseStructurePage courseId="course-1" />);

    expect(await screen.findByTestId('course-about-text')).toHaveAttribute('data-collapsed', 'true');
    expect(screen.queryByTestId('course-about-toggle')).not.toBeInTheDocument();
  });

  it('leaves the desktop About text unclamped', async () => {
    stubViewport(false);
    mockPage();
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(240);
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(120);
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const text = await screen.findByTestId('course-about-text');
    expect(text).toHaveAttribute('data-collapsed', 'false');
    expect(screen.queryByTestId('course-about-toggle')).not.toBeInTheDocument();
    scrollHeight.mockRestore();
    clientHeight.mockRestore();
  });

  it('opens the small-screen program on the branch of the next lesson', async () => {
    stubViewport(true);
    mockPage({ lastViewedLessonId: 'l4', resume: closuresNext });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const inlineProgram = await screen.findByTestId('course-tree-inline');

    expect(within(inlineProgram).getByTestId('module-toggle-m2').closest('[role="treeitem"]')).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(within(inlineProgram).getByTestId('module-toggle-m1').closest('[role="treeitem"]')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(within(inlineProgram).getByText('Closures Deep Dive')).toBeInTheDocument();
    expect(screen.queryByText('Intro to Variables')).not.toBeInTheDocument();
  });

  it('opens the branch of the next lesson when the last viewed lesson is completed and ends its chapter', async () => {
    stubViewport(true);
    const lastDone: CourseStructureWithAccess = {
      ...structure,
      modules: structure.modules.map((module) => ({
        ...module,
        chapters: module.chapters.map((chapter) => ({
          ...chapter,
          lessons: chapter.lessons.map((lesson) => lesson.lessonId === 'l2'
            ? { ...lesson, completionStatus: 'fully-completed' as const }
            : lesson),
        })),
      })),
    };
    mockPage({
      body: lastDone,
      lastViewedLessonId: 'l2',
      resume: { target: { id: 'l3', name: 'Scope Basics' }, firstIncomplete: { id: 'l3', name: 'Scope Basics' }, isReview: false },
    });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const inlineProgram = await screen.findByTestId('course-tree-inline');
    expect(await within(inlineProgram).findByTestId('lesson-next-l3')).toBeInTheDocument();
    expect(within(inlineProgram).getByTestId('chapter-toggle-c2').closest('[role="treeitem"]')).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(within(inlineProgram).getByTestId('chapter-toggle-c1').closest('[role="treeitem"]')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('marks the resume target as the next lesson in the compact program', async () => {
    stubViewport(true);
    mockPage({ lastViewedLessonId: 'l2' });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const inlineProgram = await screen.findByTestId('course-tree-inline');
    expect(await within(inlineProgram).findByTestId('lesson-next-l2')).toHaveTextContent(en.courseTree.nextLesson);
    expect(within(inlineProgram).getAllByText(en.courseTree.nextLesson)).toHaveLength(1);
  });

  it('leaves the next-lesson mark out of the program when the resume is a review', async () => {
    stubViewport(true);
    mockPage({ lastViewedLessonId: 'l2', resume: { target: { id: 'l2', name: 'Advanced Variables' }, firstIncomplete: null, isReview: true } });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const inlineProgram = await screen.findByTestId('course-tree-inline');
    expect(await within(inlineProgram).findByTestId('lesson-button-l2')).toBeInTheDocument();
    expect(within(inlineProgram).queryByTestId('lesson-next-l2')).not.toBeInTheDocument();
    expect(within(inlineProgram).queryByText(en.courseTree.nextLesson)).not.toBeInTheDocument();
  });

  it('holds the small-screen program closed until the last viewed lesson is known', async () => {
    stubViewport(true);
    mockPage({ progressPending: true });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const inlineProgram = await screen.findByTestId('course-tree-inline');

    expect(within(inlineProgram).getByTestId('module-toggle-m1').closest('[role="treeitem"]')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(within(inlineProgram).getByTestId('module-toggle-m2').closest('[role="treeitem"]')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByText('Intro to Variables')).not.toBeInTheDocument();
  });

  it('keeps the page at the top instead of scrolling to the small-screen program', async () => {
    stubViewport(true);
    mockPage({ lastViewedLessonId: 'l4', resume: closuresNext });
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    await renderPage(<CourseStructurePage courseId="course-1" />);

    expect(await within(await screen.findByTestId('course-tree-inline')).findByText('Closures Deep Dive')).toBeInTheDocument();
    expect(scrollIntoView).not.toHaveBeenCalled();
    scrollIntoView.mockRestore();
  });

  it('drops the small-screen program, progress card and stat tiles for a course without modules', async () => {
    stubViewport(true);
    mockPage({ body: { ...structure, modules: [] } });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    expect(await screen.findByTestId('course-empty-state')).toBeInTheDocument();
    expect(await screen.findByTestId('course-cover')).toBeInTheDocument();
    expect(screen.queryByTestId('course-tree-inline')).not.toBeInTheDocument();
    expect(screen.queryByTestId('course-progress-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stat-tile-lessons')).not.toBeInTheDocument();
    expect(screen.queryByText(en.courseOverview.completedOf({ done: 0, total: 0 }))).not.toBeInTheDocument();
  });

  it('puts the desktop program in the main column under the stat tiles, inside a card', async () => {
    stubViewport(false);
    mockPage({ lastViewedLessonId: 'l4', resume: closuresNext });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const program = await screen.findByTestId('course-tree-inline');
    const statTile = screen.getByTestId('stat-tile-lessons');
    const cover = await screen.findByTestId('course-cover');
    const about = screen.getByTestId('course-about-card');
    const order = [statTile, program, cover, about]
      .map((element) => [...document.body.querySelectorAll('*')].indexOf(element));

    expect(order).toEqual([...order].sort((left, right) => left - right));
    expect(program).toHaveClass('MuiPaper-root');
    expect(program.closest('[data-testid^="member-rail"]')).toBeNull();
    expect(within(program).getByRole('heading', { level: 2, name: en.courseOverview.curriculum })).toBeInTheDocument();
    expect(within(program).getByTestId('course-tree')).toBeInTheDocument();
    expect(within(program).getByTestId('lesson-search')).toBeInTheDocument();
    expect(screen.getAllByTestId('lesson-search')).toHaveLength(1);
    expect(within(program).getByText('Closures Deep Dive')).toBeInTheDocument();
  });

  it('drops the desktop program, rail progress card and stat tiles for a course without modules', async () => {
    stubViewport(false);
    mockPage({ body: { ...structure, modules: [] } });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    expect(await screen.findByTestId('course-empty-state')).toBeInTheDocument();
    expect(await screen.findByTestId('course-cover')).toBeInTheDocument();
    expect(screen.queryByTestId('course-tree-inline')).not.toBeInTheDocument();
    expect(screen.queryByTestId('member-rail-leading')).not.toBeInTheDocument();
    expect(screen.queryByTestId('course-progress-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stat-tile-lessons')).not.toBeInTheDocument();
  });

  it('keeps desktop progress and discussion search in the rail', async () => {
    stubViewport(false);
    mockPage();
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const leading = await screen.findByTestId('member-rail-leading');
    const trailing = screen.getByTestId('member-rail-trailing');

    expect(within(leading).getByTestId('course-progress-card')).toBeInTheDocument();
    expect(within(trailing).getByTestId('course-discussion-search')).toBeInTheDocument();
  });

  it('renders the course title as the single page heading', async () => {
    mockPage();
    await renderPage(<CourseStructurePage courseId="course-1" />);

    expect(await screen.findByRole('heading', { level: 1, name: 'JavaScript Foundations' })).toBeInTheDocument();
  });

  it('summarizes lessons and total duration in the stat tiles, leaving progress to the rail', async () => {
    mockPage();
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const lessonsTile = await screen.findByTestId('stat-tile-lessons');
    expect(lessonsTile).toHaveTextContent('5');
    expect(screen.getByTestId('stat-tile-duration')).toHaveTextContent(
      en.courseOverview.durationHoursMinutes({ hours: 1, minutes: 0 }),
    );
    expect(screen.queryByTestId('stat-tile-completed')).not.toBeInTheDocument();
    expect(screen.getByTestId('progress-summary')).toHaveTextContent(
      en.courseOverview.completedOf({ done: 1, total: 5 }),
    );
  });

  it('points the continue CTA at the last viewed lesson when it is unfinished', async () => {
    mockPage({ lastViewedLessonId: 'l2' });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const cta = await screen.findByTestId('continue-cta');
    expect(cta).toHaveAttribute('href', '/my/courses/course-1/lessons/l2');
    expect(cta).toHaveTextContent(en.courseOverview.continueLearning);
    expect(cta).toHaveTextContent('Advanced Variables');
    expect(cta).toHaveAttribute('title', `${en.courseOverview.continueLearning}: Advanced Variables`);
    expect(screen.queryByTestId('first-lesson-link')).not.toBeInTheDocument();
  });

  it('puts the lesson name on its own wrapping line of the continue CTA, clamped to two lines', async () => {
    stubViewport(true);
    mockPage({ lastViewedLessonId: 'l2' });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const cta = await screen.findByTestId('continue-cta');
    const lesson = within(cta).getByTestId('continue-cta-lesson');
    expect(lesson).toHaveTextContent('Advanced Variables');
    expect(lesson.previousSibling?.textContent).toBe(' ');
    expect(cta).toHaveAccessibleName(`${en.courseOverview.continueLearning} Advanced Variables`);
    for (const width of [390, 1440]) {
      const styles = stylesAt(lesson, width);
      expect(styles['white-space']).not.toBe('nowrap');
      expect(styles['-webkit-line-clamp']).toBe('2');
      expect(stylesAt(cta, width)['flex-direction']).toBe('column');
    }
  });

  it('offers the server-provided first incomplete lesson beneath a different resume target', async () => {
    mockPage({ lastViewedLessonId: 'l2', resume: {
      target: { id: 'l2', name: 'Advanced Variables' },
      firstIncomplete: { id: 'l1', name: 'Intro to Variables' }, isReview: false,
    } });
    await renderPage(<CourseStructurePage courseId="course-1" />);
    const link = await screen.findByTestId('first-lesson-link');
    expect(link).toHaveAttribute('href', '/my/courses/course-1/lessons/l1');
    expect(link).toHaveTextContent(en.courseOverview.firstIncomplete({ name: 'Intro to Variables' }));
    expect(link).toHaveTextContent('First unfinished lesson: Intro to Variables');
    expect(link).toHaveClass('MuiLink-underlineAlways');
    expect(link).toHaveClass('MuiTypography-alignCenter');
  });

  it('skips a completed last-viewed lesson and targets the first unfinished one', async () => {
    mockPage({ lastViewedLessonId: 'l1' });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const cta = await screen.findByTestId('continue-cta');
    expect(cta).toHaveAttribute('href', '/my/courses/course-1/lessons/l2');
    expect(cta).toHaveTextContent(en.courseOverview.continueLearning);
    expect(screen.queryByTestId('first-lesson-link')).not.toBeInTheDocument();
  });

  it('falls back to the first unfinished accessible lesson without a last viewed one', async () => {
    mockPage();
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const cta = await screen.findByTestId('continue-cta');
    expect(cta).toHaveAttribute('href', '/my/courses/course-1/lessons/l2');
  });

  it('switches the CTA to a review state once every accessible lesson is complete', async () => {
    const completed: CourseStructureWithAccess = {
      ...structure,
      accessStatus: 'fully-accessible',
      completionStatus: 'fully-completed',
      modules: [
        {
          id: 'm1',
          name: '01 - Fundamentals',
          accessStatus: 'fully-accessible',
          completionStatus: 'fully-completed',
          lessonCount: 2,
          previewLessonCount: 0,
          chapters: [
            {
              id: 'c1',
              name: 'Getting started',
              accessStatus: 'fully-accessible',
              completionStatus: 'fully-completed',
              lessonCount: 2,
              previewLessonCount: 0,
              lessons: [
                {
                  contentId: 'ct1',
                  lessonId: 'l1',
                  name: 'Intro to Variables',
                  accessStatus: 'fully-accessible',
                  completionStatus: 'fully-completed',
                  durationMinutes: 12,
                },
                {
                  contentId: 'ct2',
                  lessonId: 'l2',
                  name: 'Advanced Variables',
                  accessStatus: 'fully-accessible',
                  completionStatus: 'fully-completed',
                  durationMinutes: 18,
                },
              ],
            },
          ],
        },
      ],
    };
    mockPage({ body: completed, lastViewedLessonId: 'l2', resume: {
      target: { id: 'l2', name: 'Advanced Variables' }, firstIncomplete: null, isReview: true,
    } });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const cta = await screen.findByTestId('continue-cta');
    expect(cta).toHaveTextContent(en.courseOverview.reviewAgain);
    expect(cta).toHaveAttribute('href', '/my/courses/course-1/lessons/l2');
    const card = screen.getByTestId('course-progress-card');
    expect(within(card).getByTestId('completion-mark')).toHaveAccessibleName(
      en.courseOverview.courseCompleted,
    );
    expect(within(card).getByTestId('progress-percent')).toHaveTextContent('100%');
    expect(screen.queryByTestId('course-completed-note')).not.toBeInTheDocument();
  });

  it('hides the continue CTA when no lesson is accessible', async () => {
    const locked: CourseStructureWithAccess = {
      ...structure,
      accessStatus: 'not-accessible',
      modules: structure.modules.map((module) => ({
        ...module,
        accessStatus: 'not-accessible',
        chapters: module.chapters.map((chapter) => ({
          ...chapter,
          accessStatus: 'not-accessible',
          lessons: chapter.lessons.map((lesson) => ({
            ...lesson,
            accessStatus: 'not-accessible',
          })),
        })),
      })),
    };
    mockPage({ body: locked, resume: { target: null, firstIncomplete: null, isReview: false } });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    await screen.findByTestId('course-progress-card');
    expect(screen.queryByTestId('continue-cta')).not.toBeInTheDocument();
  });

  it('treats modules whose chapters hold no lesson as an empty course, with the empty state before cover and About on desktop', async () => {
    stubViewport(false);
    mockPage({
      body: {
        ...structure,
        modules: structure.modules.map((module) => ({
          ...module,
          chapters: module.chapters.map((chapter) => ({ ...chapter, lessons: [] })),
        })),
      },
      resume: { target: null, firstIncomplete: null, isReview: false },
    });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const empty = await screen.findByTestId('course-empty-state');
    const cover = await screen.findByTestId('course-cover');
    const about = screen.getByTestId('course-about-card');
    const order = [empty, cover, about]
      .map((element) => [...document.body.querySelectorAll('*')].indexOf(element));

    expect(order).toEqual([...order].sort((left, right) => left - right));
    expect(screen.queryByTestId('course-progress-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stat-tile-lessons')).not.toBeInTheDocument();
    expect(screen.queryByTestId('course-tree-inline')).not.toBeInTheDocument();
    expect(screen.queryByTestId('course-discussion-search')).not.toBeInTheDocument();
    expect(screen.queryByTestId('member-rail-leading')).not.toBeInTheDocument();
    expect(screen.queryByText(en.courseOverview.completedOf({ done: 0, total: 0 }))).not.toBeInTheDocument();
  });

  it('shows a friendly empty state for a course without modules', async () => {
    mockPage({ body: { ...structure, modules: [] } });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const empty = await screen.findByTestId('course-empty-state');
    expect(within(empty).getByTestId('empty-course-icon')).toBeInTheDocument();
    expect(empty).toHaveTextContent(en.courseTree.emptyCourseTitle);
    expect(empty).toHaveTextContent(en.courseTree.noPublishedContent);
    expect(screen.queryByTestId('course-discussion-search')).not.toBeInTheDocument();
  });

  it('shows a not-found state for a course outside the library', async () => {
    server.use(
      okMe(),
      http.get('/api/student/courses/:courseId/structure', () =>
        HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'Not found' } }, { status: 404 }),
      ),
      http.get('/api/student/progress', () =>
        HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'Not found' } }, { status: 404 }),
      ),
      http.get('/api/student/courses', () =>
        HttpResponse.json({ ok: true, data: { courses: [] } }),
      ),
    );
    await renderPage(<CourseStructurePage courseId="course-9" />);

    expect(await screen.findByRole('heading', { level: 1, name: en.courseTree.courseNotFound })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { name: en.courseTree.courseNotFound })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 2, name: en.courseTree.courseUnavailable })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: en.courseTree.courseNotInLibrary })).not.toBeInTheDocument();
    expect(screen.getByText(`${en.courseTree.courseNotInLibrary} ${en.courseTree.renewInMyProducts}`)).toBeInTheDocument();
    const myCourses = screen.getByRole('link', { name: en.courseTree.backToMyCourses });
    expect(myCourses).toHaveAttribute('href', '/my');
    expect(myCourses).toHaveClass('MuiButton-contained');
    const myProducts = screen.getByRole('link', { name: en.student.myProducts });
    expect(myProducts).toHaveAttribute('href', '/my/products');
    expect(myProducts).toHaveClass('MuiButton-text');
    expect(screen.queryByRole('button', { name: en.common.retry })).not.toBeInTheDocument();
  });

  it('tells a visitor a missing public course is not open to visitors instead of naming a library', async () => {
    server.use(
      anonMe(),
      http.get('/api/public/courses/:courseId/structure', () =>
        HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'Not found' } }, { status: 404 }),
      ),
    );
    await renderPage(<CourseStructurePage courseId="course-9" />);

    expect(await screen.findByText(en.anon.courseNotFoundBody)).toBeInTheDocument();
    expect(screen.queryByText(en.courseTree.courseNotInLibrary)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: en.shell.start })).toHaveAttribute('href', '/');
  });

  it('titles a failed course load as unavailable and offers My courses next to Retry', async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(
      okMe(),
      http.get('/api/student/courses/:courseId/structure', () => {
        calls += 1;
        return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Boom' } }, { status: 500 });
      }),
      http.get('/api/student/progress', () =>
        HttpResponse.json({ ok: true, data: { progress: progressView() } }),
      ),
      http.get('/api/student/courses', () =>
        HttpResponse.json({ ok: true, data: { courses: catalog } }),
      ),
    );
    await renderPage(<CourseStructurePage courseId="course-1" />);

    expect(await screen.findByRole('heading', { level: 1, name: en.courseTree.courseUnavailable }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: en.student.myCourses })).not.toBeInTheDocument();
    const retry = screen.getByRole('button', { name: en.common.retry });
    const myCourses = screen.getByRole('link', { name: en.courseTree.backToMyCourses });
    expect(myCourses).toHaveAttribute('href', '/my');
    expect(retry.parentElement).toBe(myCourses.parentElement);
    const before = calls;
    await user.click(retry);
    await vi.waitFor(() => expect(calls).toBeGreaterThan(before));
  });

  it('serves an anonymous visitor the public program without progress or discussion', async () => {
    anonCoursePage(null);

    await renderPage(<CourseStructurePage courseId="course-1" />);

    expect(await screen.findByTestId('anon-course-program')).toHaveTextContent(
      en.anon.lockedCourseHint,
    );
    expect(screen.getByTestId('course-tree')).toBeInTheDocument();
    expect(screen.getByTestId('module-toggle-m2').closest('[role="treeitem"]')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Closures Deep Dive')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('guest-course-offer')).getByTestId('guest-course-lessons')).toHaveTextContent(
      en.courseOverview.lessonCount({ count: 5 }),
    );
    expect(within(screen.getByTestId('guest-course-offer')).getByTestId('guest-course-duration')).toHaveTextContent(
      en.courseOverview.durationHoursMinutes({ hours: 1, minutes: 0 }),
    );
    expect(screen.queryByTestId('stat-tile-lessons')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stat-tile-completed')).not.toBeInTheDocument();
    expect(screen.queryByTestId('course-progress-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('course-discussion-search')).not.toBeInTheDocument();
    for (const testId of ['public-course-unlock-cta', 'public-course-unlock-cta-mobile', 'public-course-unlock-cta-repeat']) {
      expect(screen.getByTestId(testId)).toHaveAttribute('href', '/checkout/prod-advanced');
    }
    expect(screen.getByTestId('member-breadcrumbs')).toHaveTextContent(en.shell.start);
  });

  it('names the course once and leads the offer card with the price', async () => {
    anonCoursePage(null);
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const offer = await screen.findByTestId('guest-course-offer');
    expect(screen.getAllByRole('heading', { name: structure.name })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: structure.name })).toBeInTheDocument();
    expect(within(offer).queryByRole('heading')).not.toBeInTheDocument();
    expect(within(offer).queryByText(anonOffer.description)).not.toBeInTheDocument();
    expect(screen.getAllByText(anonOffer.description)).toHaveLength(1);
    const price = within(offer).getByTestId('guest-course-price');
    expect(price).toHaveClass('MuiTypography-h2');
    expect(price.compareDocumentPosition(within(offer).getByTestId('guest-course-facts')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('repeats the price and the unlock button under the curriculum from md up', async () => {
    anonCoursePage(null);
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const repeat = await screen.findByTestId('guest-course-offer-repeat');
    expect(repeat).toHaveTextContent(en.anon.unlockCta);
    expect(repeat).toHaveTextContent((screen.getByTestId('guest-course-price').textContent ?? '').replaceAll('\u00a0', ' '));
    expect(screen.getByTestId('anon-course-program').compareDocumentPosition(repeat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(stylesAt(repeat, 390).display).toBe('none');
    expect(stylesAt(repeat, 1440).display).toBe('flex');
  });

  it('repeats no offer under the curriculum when the course has nothing to buy', async () => {
    anonCoursePage(null, { ...anonOffer, product: null, salesUrl: null });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    await screen.findByTestId('anon-course-program');
    expect(screen.queryByTestId('guest-course-offer-repeat')).not.toBeInTheDocument();
  });

  it('keeps the phone bar hidden and inert while the in-card button is on screen', async () => {
    anonCoursePage(null);
    await renderPage(<><AppBar position="sticky" data-testid="test-sticky-header" /><CourseStructurePage courseId="course-1" /></>);

    const bar = await screen.findByTestId('guest-course-sticky-offer');
    const layout = stubOfferLayout();
    await layout.placeCardButton(300);
    expect(bar).toHaveAttribute('data-shown', 'false');
    expect(bar).toHaveAttribute('aria-hidden', 'true');
    expect(bar).toHaveAttribute('inert');
    expect(stylesAt(bar, 390).visibility).toBe('hidden');
    expect(document.documentElement.style.scrollPaddingBottom).toBe('');

    await layout.placeCardButton(10);
    expect(bar).toHaveAttribute('data-shown', 'false');
    expect(bar).toHaveAttribute('inert');
  });

  it('shows the phone bar and reserves its height once the in-card button passes under the header', async () => {
    anonCoursePage(null);
    const view = await renderPage(<><AppBar position="sticky" data-testid="test-sticky-header" /><CourseStructurePage courseId="course-1" /></>);

    const bar = await screen.findByTestId('guest-course-sticky-offer');
    const layout = stubOfferLayout();
    await layout.placeCardButton(300);
    expect(bar).toHaveAttribute('inert');

    await layout.placeCardButton(0);
    expect(bar).toHaveAttribute('data-shown', 'true');
    expect(bar).not.toHaveAttribute('aria-hidden');
    expect(bar).not.toHaveAttribute('inert');
    expect(document.documentElement.style.scrollPaddingBottom).toBe('72px');

    await layout.placeCardButton(200, 'resize');
    expect(bar).toHaveAttribute('aria-hidden', 'true');
    expect(bar).toHaveAttribute('inert');
    expect(document.documentElement.style.scrollPaddingBottom).toBe('');

    await layout.placeCardButton(-300);
    expect(document.documentElement.style.scrollPaddingBottom).toBe('72px');
    view.unmount();
    expect(document.documentElement.style.scrollPaddingBottom).toBe('');
  });

  it('shows the phone bar after a jump that skips the in-card button entirely', async () => {
    anonCoursePage(null);
    await renderPage(<><AppBar position="sticky" data-testid="test-sticky-header" /><CourseStructurePage courseId="course-1" /></>);

    const bar = await screen.findByTestId('guest-course-sticky-offer');
    const layout = stubOfferLayout();
    await layout.placeCardButton(window.innerHeight + 200);
    expect(bar).toHaveAttribute('inert');

    await layout.placeCardButton(-2000);
    expect(bar).toHaveAttribute('data-shown', 'true');
    expect(bar).not.toHaveAttribute('inert');
  });

  it('crops the anonymous cover exactly like the member cover', async () => {
    mockPage();
    const member = await renderPage(<CourseStructurePage courseId="course-1" />);
    const memberStyles = stylesAt(await screen.findByTestId('course-cover'), 1440);
    member.unmount();

    anonCoursePage('https://picsum.photos/seed/js/960/540');
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const anonStyles = stylesAt(await screen.findByTestId('course-cover'), 1440);
    expect(anonStyles).toEqual(memberStyles);
    expect(anonStyles).toMatchObject({
      'aspect-ratio': '16/9',
      'object-fit': 'cover',
      width: '100%',
    });
    expect(anonStyles['max-height']).toBeUndefined();
  });

  it('keeps the full guest description readable below the offer', async () => {
    const description = 'Learn the fundamentals through practical exercises. Build a complete project, explore advanced techniques, and apply everything in a final workshop.';
    anonCoursePage(null, { ...anonOffer, description });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const about = await screen.findByTestId('course-about-card');
    expect(about).toHaveTextContent(en.courseOverview.aboutCourse);
    const text = within(about).getByText(description);
    for (const width of [390, 1440]) {
      expect(stylesAt(text, width)['white-space']).not.toBe('nowrap');
      expect(stylesAt(text, width)['overflow']).not.toBe('hidden');
      expect(stylesAt(text, width)['-webkit-line-clamp']).toBeUndefined();
    }
    expect(screen.getByTestId('guest-course-offer').compareDocumentPosition(about) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('pads the member About card like the other stacked cards', async () => {
    stubViewport(true);
    mockPage();
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const about = await screen.findByTestId('course-about-card');
    for (const width of [390, 1440]) {
      expect(stylesAt(about, width).padding).toBe(stylesAt(screen.getByTestId('course-progress-card'), width).padding);
      expect(stylesAt(about, width).padding).toBe('1.25rem');
    }
  });

  it('keeps the member course cover and about card on the same column width', async () => {
    mockPage();
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const cover = await screen.findByTestId('course-cover');
    const about = screen.getByTestId('course-about-card');
    for (const columnWidth of [820, 375]) {
      expect(constrainedWidth(cover, columnWidth, columnWidth)).toBe(
        constrainedWidth(about, columnWidth, columnWidth),
      );
    }
  });

  it('shows a cover fallback when the anonymous course has no cover', async () => {
    anonCoursePage(null);

    await renderPage(<CourseStructurePage courseId="course-1" />);

    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(await screen.findByTestId('course-cover-fallback')).toBeInTheDocument();
    expect(screen.queryByTestId('course-cover')).not.toBeInTheDocument();
  });
  it.each([
    { name: 'product before sales URL', product: anonOffer.product, salesUrl: 'https://courses.example.org/offer', href: '/checkout/prod-advanced', label: en.anon.unlockCta },
    { name: 'sales URL without product', product: null, salesUrl: 'https://courses.example.org/offer', href: 'https://courses.example.org/offer', label: en.anon.salesCta },
  ])('resolves $name', async ({ product, salesUrl, href, label }) => {
    anonCoursePage(null, { ...anonOffer, product, salesUrl, supportUrl: 'https://courses.example.org/contact' });
    await renderPage(<CourseStructurePage courseId="course-1" />);
    for (const id of ['public-course-unlock-cta', 'public-course-unlock-cta-mobile']) {
      expect(await screen.findByTestId(id)).toHaveAttribute('href', href);
      expect(screen.getByTestId(id)).toHaveTextContent(label);
    }
    expect(screen.queryByTestId('guest-course-not-on-sale')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: en.anon.contactCreator })).not.toBeInTheDocument();
  });

  it.each([
    { name: 'with a support link', supportUrl: 'https://courses.example.org/contact' },
    { name: 'without a support link', supportUrl: null },
  ])('says a course with nothing to buy is not on sale, $name', async ({ supportUrl }) => {
    anonCoursePage(null, { ...anonOffer, product: null, salesUrl: null, supportUrl });
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const notOnSale = await screen.findByTestId('guest-course-not-on-sale');
    expect(notOnSale).toHaveTextContent(en.anon.courseNotOnSale);
    const signIn = within(notOnSale).getByTestId('public-course-sign-in');
    expect(signIn).toHaveAttribute('href', '/login?returnTo=%2Fmy%2Fcourses%2Fcourse-1');
    expect(signIn).toHaveTextContent(en.anon.courseHaveAccessSignIn);
    expect(signIn).not.toHaveClass('MuiButton-root');
    for (const width of [390, 1440]) {
      expect(stylesAt(signIn, width)['min-height']).toBe('44px');
    }
    const contact = within(notOnSale).queryByTestId('public-course-contact');
    if (supportUrl === null) {
      expect(contact).not.toBeInTheDocument();
    } else {
      expect(contact).toHaveAttribute('href', supportUrl);
      expect(contact).toHaveAttribute('target', '_blank');
      expect(contact).toHaveTextContent(en.anon.contactCreator);
      expect(contact).toHaveClass('MuiButton-contained');
    }
    expect(screen.queryByTestId('public-course-unlock-cta')).not.toBeInTheDocument();
    expect(screen.queryByTestId('guest-course-sticky-offer')).not.toBeInTheDocument();
    expect(screen.queryByTestId('guest-course-offer-repeat')).not.toBeInTheDocument();
  });

  it('drops the have-access sign-in for a signed-in visitor on a course with nothing to buy', async () => {
    anonCoursePage(null, { ...anonOffer, product: null, salesUrl: null, supportUrl: 'https://courses.example.org/contact' });
    server.use(
      http.get('/api/me', () =>
        HttpResponse.json({
          ok: true,
          data: {
            userId: 'u9', email: 'visitor@acme.example', emailVerified: true, name: 'Visitor',
            tenantAccess: 'none', tenant: null, impersonation: null,
          },
        })),
    );
    await renderPage(<CourseStructurePage courseId="course-1" />);

    const notOnSale = await screen.findByTestId('guest-course-not-on-sale');
    expect(within(notOnSale).getByTestId('public-course-contact')).toHaveAttribute('href', 'https://courses.example.org/contact');
    expect(within(notOnSale).queryByTestId('public-course-sign-in')).not.toBeInTheDocument();
  });

  it('opens only preview rows after expanding a guest module', async () => {
    anonCoursePage(null);
    await renderPage(<CourseStructurePage courseId="course-1" />);
    const user = userEvent.setup();
    const module = await screen.findByTestId('module-toggle-m1');
    expect(module.closest('[role="treeitem"]')).toHaveAttribute('aria-expanded', 'false');
    expect(module).toHaveTextContent(en.courseOverview.lessonCount({ count: 3 }));
    await user.click(module);
    expect((await screen.findByTestId('chapter-toggle-c1')).closest('[role="treeitem"]')).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByTestId('lesson-button-l1')).toHaveTextContent(en.anon.previewChip);
    expect(screen.getByTestId('lesson-button-l1')).toHaveAttribute('href', '/my/courses/course-1/lessons/l1');
    expect(screen.getByTestId('lesson-button-l2').closest('[role="treeitem"]')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('lesson-button-l2')).not.toHaveAttribute('href');
    expect(screen.queryByTestId('unlock-lesson-l2')).not.toBeInTheDocument();
  });

  it('counts the free lessons on the visitor module and chapter rows that hold a preview', async () => {
    anonCoursePage(null);
    await renderPage(<CourseStructurePage courseId="course-1" />);
    await userEvent.setup().click(await screen.findByTestId('module-toggle-m1'));

    expect(await screen.findByTestId('module-preview-m1')).toHaveTextContent(en.anon.previewLessonsOf({ preview: 1, total: 3 }));
    expect(screen.getByTestId('chapter-preview-c1')).toHaveTextContent(en.anon.previewLessonsOf({ preview: 1, total: 2 }));
    expect(screen.queryByTestId('chapter-preview-c2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('module-preview-m2')).not.toBeInTheDocument();
  });

  it('counts the visitor free lessons in Polish', async () => {
    languagePreference.save('pl');
    anonCoursePage(null);
    await renderPage(<LanguageProvider><CourseStructurePage courseId="course-1" /></LanguageProvider>);

    expect(await screen.findByTestId('module-preview-m1')).toHaveTextContent(pl.anon.previewLessonsOf({ preview: 1, total: 3 }));
  });

  it('wraps a visitor preview lesson name beside the Polish preview chip instead of truncating it', async () => {
    languagePreference.save('pl');
    anonCoursePage(null);
    await renderPage(<LanguageProvider><CourseStructurePage courseId="course-1" /></LanguageProvider>);
    await userEvent.setup().click(await screen.findByTestId('module-toggle-m1'));

    expect(await screen.findByTestId('lesson-button-l1')).toHaveTextContent(pl.anon.previewChip);
    expect(screen.getByTestId('lesson-name-l1')).not.toHaveClass('MuiTypography-noWrap');
  });

  it.each(['month', 'year'] as const)('shows the %s cadence on the offer and mobile bar', async (interval) => {
    anonCoursePage(null, { ...anonOffer, product: { ...anonOffer.product, interval } });
    await renderPage(<CourseStructurePage courseId="course-1" />);
    const price = await screen.findByTestId('guest-course-price');
    expect(price).toHaveTextContent(interval === 'month' ? en.anon.monthlyPrice({ price: '' }).trim() : en.anon.yearlyPrice({ price: '' }).trim());
    expect(screen.getByTestId('guest-course-sticky-offer')).toHaveTextContent((price.textContent ?? '').replaceAll('\u00a0', ' '));
  });

});
