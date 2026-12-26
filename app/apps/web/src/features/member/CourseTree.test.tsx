import { useState, type ReactNode } from 'react';
import { ListItemButton, ThemeProvider } from '@mui/material';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CourseStructureWithAccess } from '#core/domain/index.js';

import { previewLessonCounts } from '#core/domain/index.js';

import { en } from '../../i18n/en.js';
import { stylesAt } from '../../lib/stylesheet.js';
import { mockCourseTreeLayout } from '../../test/course-tree-layout.js';
import { renderWithProviders } from '../../test/render.js';
import { server } from '../../test/server.js';
import { createThemeForMode } from '../../theme.js';
import { CourseTree } from './CourseTree.js';
import { GuestCourseOffer } from './GuestCourseOffer.js';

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

const renderNode = async (node: ReactNode) => {
  const rootRoute = createRootRoute({ component: () => node });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/my/courses/course-1'] }),
  });
  await router.load();
  return { router, ...renderWithProviders(<RouterProvider router={router} />) };
};

const renderTree = async (body: CourseStructureWithAccess = structure) =>
  renderNode(<CourseTree courseId="course-1" structure={body} expandAll />);

const renderFocusedTree = async (focusLessonId: string | null) =>
  renderNode(
    <CourseTree
      courseId="course-1"
      structure={structure}
      focusLessonId={focusLessonId}
      scrollFocusIntoView
    />,
  );

const withPreviews = (...lessonIds: string[]): CourseStructureWithAccess => ({
  ...structure,
  modules: structure.modules.map((module) => {
    const chapters = module.chapters.map((chapter) => {
      const lessons = chapter.lessons.map((lesson) => ({ ...lesson, isPreview: lessonIds.includes(lesson.lessonId) }));
      return { ...chapter, ...previewLessonCounts(lessons), lessons };
    });
    return { ...module, ...previewLessonCounts(chapters.flatMap((chapter) => chapter.lessons)), chapters };
  }),
});

const renderGuestTree = async (body: CourseStructureWithAccess) =>
  renderNode(<CourseTree courseId="course-1" structure={body} expandAll guest />);

const renderCollapsedTree = async () =>
  renderNode(<CourseTree courseId="course-1" structure={structure} focusLessonId="l1" />);

const cutTitles = (...titles: string[]) =>
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-course-tree-row-title') && titles.includes(this.textContent ?? '') ? 400 : 0;
  });

const pastTooltipDelay = () => new Promise((resolve) => setTimeout(resolve, 700));

afterEach(() => {
  vi.restoreAllMocks();
});

const treeItem = (testId: string) => {
  const item = screen.getByTestId(testId).closest('[role="treeitem"]');
  if (!(item instanceof HTMLElement)) throw new Error(`Missing tree item for ${testId}`);
  return item;
};

describe('CourseTree', () => {
  it('renders every node as a teaser regardless of access', async () => {
    await renderTree();

    expect(await screen.findByText('01 - Fundamentals')).toBeInTheDocument();
    expect(screen.getByText('02 - Advanced')).toBeInTheDocument();
    expect(screen.getByText('Preview chapter')).toBeInTheDocument();
    expect(screen.getByText('Closures Deep Dive')).toBeInTheDocument();
  });

  it('flattens a single chapter while preserving lesson order and module counts', async () => {
    await renderTree({
      ...structure,
      modules: structure.modules.slice(0, 1).map((module) => ({
        ...module,
        chapters: module.chapters.slice(0, 1),
      })),
    });

    expect(screen.queryByText('Getting started')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chapter-toggle-c1')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('module-toggle-m1')).getByText('1/2')).toBeInTheDocument();
    const lessons = within(treeItem('module-toggle-m1')).getAllByRole('treeitem');
    expect(lessons).toHaveLength(2);
    expect(lessons[0]).toContainElement(screen.getByTestId('lesson-button-l1'));
    expect(lessons[1]).toContainElement(screen.getByTestId('lesson-button-l2'));
  });

  it('keeps both chapter rows for a module with two chapters', async () => {
    await renderTree();

    expect(treeItem('chapter-toggle-c1')).toContainElement(screen.getByTestId('lesson-button-l1'));
    expect(treeItem('chapter-toggle-c2')).toContainElement(screen.getByTestId('lesson-button-l3'));
    expect(treeItem('module-toggle-m1')).toContainElement(screen.getByTestId('chapter-toggle-c1'));
    expect(treeItem('module-toggle-m1')).toContainElement(screen.getByTestId('chapter-toggle-c2'));
  });

  it('supports repeated lesson placements with unique items and route-driven selection', async () => {
    const user = userEvent.setup();
    await renderNode(
      <CourseTree
        courseId="course-1"
        structure={{
          ...structure,
          modules: structure.modules.map((module) => ({
            ...module,
            chapters: module.chapters.map((chapter) => ({
              ...chapter,
              lessons: chapter.lessons.map((lesson) => lesson.lessonId === 'l3'
                ? { ...lesson, lessonId: 'l1', name: 'Intro revisited' }
                : lesson),
            })),
          })),
        }}
        currentLessonId="l1"
        expandAll
      />,
    );

    const placements = screen.getAllByTestId('lesson-button-l1');
    expect(placements).toHaveLength(2);
    const items = placements.map((placement) => placement.closest('[role="treeitem"]'));
    expect(new Set(items.map((item) => item?.id)).size).toBe(2);
    for (const placement of placements) {
      expect(placement).toHaveAttribute('href', '/my/courses/course-1/lessons/l1');
      expect(placement.closest('[role="treeitem"]')).toHaveAttribute('aria-selected', 'true');
    }
    treeItem('lesson-button-l2').focus();
    await user.keyboard(' ');
    expect(treeItem('lesson-button-l2')).toHaveAttribute('aria-selected', 'false');
    for (const item of items) expect(item).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(items[1]).toHaveFocus();
  });

  it('names each tree item from its own title, progress, duration and status marks', async () => {
    await renderTree({
      ...structure,
      modules: structure.modules.map((module) => ({
        ...module,
        chapters: module.chapters.map((chapter) => ({
          ...chapter,
          lessons: chapter.lessons.map((lesson) => lesson.lessonId === 'l3'
            ? { ...lesson, completionStatus: 'partially-completed' }
            : lesson),
        })),
      })),
    });

    expect(treeItem('module-toggle-m1')).toHaveAccessibleName('01 - Fundamentals 1/3');
    expect(treeItem('chapter-toggle-c1')).toHaveAccessibleName('Getting started 1/2');
    expect(treeItem('chapter-toggle-c2')).toHaveAccessibleName(
      `Preview chapter 0/1 ${en.courseTree.accessPartiallyUnlocked}`,
    );
    expect(treeItem('lesson-button-l1')).toHaveAccessibleName(
      `Intro to Variables 12 min ${en.courseTree.completionComplete}`,
    );
    expect(treeItem('lesson-button-l3')).toHaveAccessibleName(
      `Scope Basics ${en.courseTree.completionPartial} ${en.courseTree.accessPartiallyUnlocked}`,
    );
    expect(treeItem('lesson-button-l4')).toHaveAccessibleName(
      `Closures Deep Dive 30 min ${en.courseTree.accessLocked}`,
    );
  });

  it('counts the free lessons of a guest module and chapter beside the row title', async () => {
    await renderGuestTree(withPreviews('l3'));

    const free = en.anon.previewLessonsOf({ preview: 1, total: 3 });
    expect(await screen.findByTestId('module-preview-m1')).toHaveTextContent(free);
    expect(screen.getByTestId('chapter-preview-c2')).toHaveTextContent(en.anon.previewLessonsOf({ preview: 1, total: 1 }));
    expect(treeItem('module-toggle-m1')).toHaveAccessibleName(expect.stringContaining(free));
    expect(within(screen.getByTestId('module-toggle-m1')).getByTestId('module-preview-m1')).toBeInTheDocument();
  });

  it('hides unknown guest counts instead of counting the visible subset', async () => {
    const body = { ...withPreviews('l1'), offer: { description: '', imageUrl: null, product: null, salesUrl: null, supportUrl: null }, modules: withPreviews('l1').modules.map((module) => ({
      ...module, lessonCount: undefined, previewLessonCount: undefined,
      chapters: module.chapters.map((chapter) => ({ ...chapter, lessonCount: undefined, previewLessonCount: undefined, lessons: chapter.lessons.slice(0, 1) })),
    })) };
    await renderNode(<><CourseTree courseId="course-1" structure={body} expandAll guest /><GuestCourseOffer course={body} /></>);
    expect(screen.getByText('Intro to Variables')).toBeInTheDocument();
    expect(screen.queryByTestId('module-preview-m1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chapter-preview-c1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('guest-course-lessons')).not.toBeInTheDocument();
    expect(screen.queryByText(en.courseOverview.lessonCount({ count: 1 }))).not.toBeInTheDocument();
  });

  it('counts every chapter of a guest module and stays off rows without a preview', async () => {
    await renderGuestTree(withPreviews('l1', 'l2', 'l3'));

    expect(await screen.findByTestId('module-preview-m1')).toHaveTextContent(en.anon.previewLessonsOf({ preview: 3, total: 3 }));
    expect(screen.getByTestId('chapter-preview-c1')).toHaveTextContent(en.anon.previewLessonsOf({ preview: 2, total: 2 }));
    expect(screen.queryByTestId('module-preview-m2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chapter-preview-c3')).not.toBeInTheDocument();
  });

  it('shows no free-lesson count outside the guest tree, like the lesson preview chip', async () => {
    await renderTree(withPreviews('l1', 'l3'));

    expect(await screen.findByText('01 - Fundamentals')).toBeInTheDocument();
    expect(screen.queryByTestId('module-preview-m1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chapter-preview-c1')).not.toBeInTheDocument();
    expect(screen.queryByText(en.anon.previewChip)).not.toBeInTheDocument();
  });

  it('keeps the free-lesson count out of the focus order and the arrow-key path', async () => {
    const user = userEvent.setup();
    await renderGuestTree(withPreviews('l1'));

    const mark = await screen.findByTestId('module-preview-m1');
    expect(mark).not.toHaveAttribute('tabindex');
    expect(mark).not.toHaveAttribute('role', 'button');
    treeItem('module-toggle-m1').focus();
    await user.keyboard('{ArrowDown}');
    expect(treeItem('chapter-toggle-c1')).toHaveFocus();
  });

  it('keeps the chapter level when a filter leaves one of several chapters visible', async () => {
    const user = userEvent.setup();
    await renderTree();

    await user.type(screen.getByTestId('lesson-search'), 'Scope');

    expect(screen.getByTestId('chapter-toggle-c2')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('chapter-toggle-c1')).not.toBeInTheDocument());
    expect(treeItem('chapter-toggle-c2')).toContainElement(screen.getByTestId('lesson-button-l3'));
    expect(within(screen.getByTestId('module-toggle-m1')).getByText('1/3')).toBeInTheDocument();
  });

  it('opens the focused lesson directly beneath a single-chapter module', async () => {
    await renderFocusedTree('l4');

    expect(await screen.findByTestId('lesson-button-l4')).toBeInTheDocument();
    expect(treeItem('module-toggle-m2')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByTestId('chapter-toggle-c3')).not.toBeInTheDocument();
    expect(treeItem('module-toggle-m1')).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not render modules or chapters without lessons', async () => {
    await renderTree({
      ...structure,
      modules: [
        ...structure.modules,
        {
          id: 'm-empty',
          name: 'Empty module',
          accessStatus: 'fully-accessible',
          completionStatus: 'not-completed',
          lessonCount: 0,
          previewLessonCount: 0,
          chapters: [],
        },
        {
          id: 'm-empty-chapter',
          name: 'Module with empty chapter',
          accessStatus: 'fully-accessible',
          completionStatus: 'not-completed',
          lessonCount: 0,
          previewLessonCount: 0,
          chapters: [
            {
              id: 'c-empty',
              name: 'Empty chapter',
              accessStatus: 'fully-accessible',
              completionStatus: 'not-completed',
              lessonCount: 0,
              previewLessonCount: 0,
              lessons: [],
            },
          ],
        },
      ],
    });

    expect(await screen.findByText('01 - Fundamentals')).toBeInTheDocument();
    expect(screen.queryByText('Empty module')).not.toBeInTheDocument();
    expect(screen.queryByText('Module with empty chapter')).not.toBeInTheDocument();
    expect(screen.queryByText('Empty chapter')).not.toBeInTheDocument();
  });

  it('decorates the three access states with the right icons and disabled behavior', async () => {
    await renderTree();

    const accessible = await screen.findByTestId('lesson-button-l1');
    expect(accessible.tagName).toBe('A');
    expect(accessible).toHaveAttribute('href', '/my/courses/course-1/lessons/l1');
    expect(within(accessible).queryByTestId('lock-closed')).not.toBeInTheDocument();
    expect(within(accessible).queryByTestId('lock-open')).not.toBeInTheDocument();

    const partial = screen.getByTestId('lesson-button-l3');
    expect(partial.tagName).toBe('A');
    expect(within(partial).getByTestId('lock-open')).toBeInTheDocument();
    expect(within(partial).getByText(en.courseTree.accessPartiallyUnlocked)).toBeInTheDocument();

    const locked = screen.getByTestId('lesson-button-l4');
    expect(locked.tagName).not.toBe('A');
    expect(treeItem('lesson-button-l4')).toHaveAttribute('aria-disabled', 'true');
    expect(within(locked).getByTestId('lock-closed')).toBeInTheDocument();
    expect(within(locked).getByText(en.courseTree.accessLocked)).toBeInTheDocument();
  });

  it('shows a completion checkmark per lesson and a done/total count per chapter and module', async () => {
    await renderTree();

    const completedLesson = await screen.findByTestId('lesson-button-l1');
    expect(within(completedLesson).getByTestId('completion-mark')).toHaveAccessibleName(
      en.courseTree.completionComplete,
    );

    const module = screen.getByTestId('module-toggle-m1');
    expect(within(module).getByText('1/3')).toBeInTheDocument();
    expect(within(module).queryByTestId('completion-partial')).not.toBeInTheDocument();

    const chapter = screen.getByTestId('chapter-toggle-c1');
    expect(within(chapter).getByText('1/2')).toBeInTheDocument();

    const untouchedModule = screen.getByTestId('module-toggle-m2');
    expect(within(untouchedModule).getByText('0/2')).toBeInTheDocument();
  });

  it('stretches the module, chapter and lesson rows across the full sidebar width', async () => {
    await renderTree();

    await screen.findByTestId('lesson-button-l1');
    for (const testId of ['module-toggle-m1', 'chapter-toggle-c1', 'lesson-button-l1']) {
      expect(screen.getByTestId(testId)).toHaveStyle({ width: '100%' });
    }
  });

  it('pins the module header flush to the top and offsets focus scrolling below it', async () => {
    await renderTree();

    expect(screen.getByRole('tree')).toHaveStyle({ paddingTop: '0.5rem' });
    expect(screen.getByTestId('module-toggle-m1')).toHaveStyle({
      position: 'sticky',
      top: '0px',
    });
    expect(getComputedStyle(screen.getByTestId('module-toggle-m1')).backgroundColor).toMatch(/^rgb\(/);
    await screen.findByTestId('lesson-button-l1');
    expect(treeItem('lesson-button-l1')).toHaveStyle({ scrollMarginTop: '46px' });
    expect(treeItem('chapter-toggle-c1')).toHaveStyle({ scrollMarginTop: '46px' });
  });

  it('exposes module disclosure state and toggles it from the keyboard', async () => {
    const user = userEvent.setup();
    await renderTree();

    expect(await screen.findByText('Intro to Variables')).toBeInTheDocument();
    const toggle = treeItem('module-toggle-m1');
    expect(toggle).toHaveAttribute('role', 'treeitem');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const disclosure = within(toggle).getAllByRole('group')[0];
    expect(disclosure).toContainElement(screen.getByText('Intro to Variables'));
    toggle.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByText('Intro to Variables')).not.toBeInTheDocument());
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.keyboard(' ');
    expect(await screen.findByText('Intro to Variables')).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });

  it('moves through tree items with arrow keys and follows the lesson link with Enter', async () => {
    const user = userEvent.setup();
    const { router } = await renderTree();

    expect(screen.getByRole('tree')).toBeInTheDocument();
    treeItem('module-toggle-m1').focus();
    await user.keyboard('{ArrowDown}');
    expect(treeItem('chapter-toggle-c1')).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(treeItem('lesson-button-l1')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(treeItem('lesson-button-l2')).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(treeItem('lesson-button-l1')).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(treeItem('chapter-toggle-c1')).toHaveFocus();
    await user.keyboard('{ArrowRight}{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/my/courses/course-1/lessons/l1'));
  });

  it.each(['light', 'dark'] as const)('keeps selected row styling inside its box in %s mode', async (scheme) => {
    await renderNode(
      <ThemeProvider theme={createThemeForMode('shadcn', undefined, scheme, 'member')}>
        <CourseTree courseId="course-1" structure={structure} currentLessonId="l1" expandAll />
        <ListItemButton selected data-testid="previous-selected-row">Selected lesson</ListItemButton>
      </ThemeProvider>,
    );

    expect(treeItem('lesson-button-l1')).toHaveAttribute('aria-selected', 'true');
    const selectedRow = screen.getByTestId('lesson-button-l1');
    const unselectedRow = screen.getByTestId('lesson-button-l2');
    expect(selectedRow).toHaveAttribute('data-selected');
    expect(unselectedRow).not.toHaveAttribute('data-selected');
    expect(treeItem('lesson-button-l2')).toHaveAttribute('aria-selected', 'false');
    expect(getComputedStyle(selectedRow).backgroundColor).not.toBe(getComputedStyle(unselectedRow).backgroundColor);
    expect(getComputedStyle(selectedRow).backgroundColor).toBe(
      getComputedStyle(screen.getByTestId('previous-selected-row')).backgroundColor,
    );
    for (const testId of ['module-toggle-m1', 'chapter-toggle-c1', 'lesson-button-l1']) {
      const row = screen.getByTestId(testId);
      treeItem(testId).focus();
      await waitFor(() => expect(row).toHaveAttribute('data-focused'));
      const style = getComputedStyle(row);
      expect(style.boxShadow).toContain('inset 0 0 0 2px');
      expect(Number.parseFloat(style.marginTop || '0')).toBeGreaterThanOrEqual(0);
      expect(Number.parseFloat(style.marginBottom || '0')).toBeGreaterThanOrEqual(0);
      expect(style.transform === '' || style.transform === 'none').toBe(true);
      expect(style.boxSizing).toBe('border-box');
    }
  });

  it.each([
    { key: 'Control', modifier: 'ctrlKey' },
    { key: 'Meta', modifier: 'metaKey' },
    { key: 'Shift', modifier: 'shiftKey' },
    { key: 'Alt', modifier: 'altKey' },
  ] as const)('preserves $key when Enter activates a lesson link', async ({ key, modifier }) => {
    const user = userEvent.setup();
    const { router } = await renderTree();
    const activated = vi.fn((event: MouseEvent) => event.preventDefault());
    screen.getByTestId('lesson-button-l1').addEventListener('click', activated);
    treeItem('lesson-button-l1').focus();

    await user.keyboard(`{${key}>}{Enter}{/${key}}`);

    expect(activated).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ [modifier]: true }));
    expect(router.state.location.pathname).toBe('/my/courses/course-1');
  });

  it('filters to matching lessons, auto-expands and highlights the match', async () => {
    const user = userEvent.setup();
    const { container } = await renderTree();

    await screen.findByText('Intro to Variables');
    await user.type(screen.getByTestId('lesson-search'), 'Scope');

    await waitFor(() => expect(screen.queryByText('Closures Deep Dive')).not.toBeInTheDocument());
    expect(screen.queryByText('Intro to Variables')).not.toBeInTheDocument();
    expect(screen.getByTestId('lesson-button-l3')).toBeInTheDocument();

    const mark = container.querySelector('mark');
    expect(mark).not.toBeNull();
    expect(mark?.textContent).toBe('Scope');
  });

  it('keeps every lesson of a module whose own title matches and highlights the module title', async () => {
    const user = userEvent.setup();
    await renderTree();

    await screen.findByText('Intro to Variables');
    await user.type(screen.getByTestId('lesson-search'), 'Fundamentals');

    await waitFor(() => expect(screen.queryByText('Closures Deep Dive')).not.toBeInTheDocument());
    for (const id of ['l1', 'l2', 'l3']) expect(screen.getByTestId(`lesson-button-${id}`)).toBeInTheDocument();
    expect(screen.queryByTestId('tree-no-results')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('module-toggle-m1')).getByText('Fundamentals').tagName).toBe('MARK');
  });

  it('keeps every lesson of a chapter whose own title matches and highlights the chapter title', async () => {
    const user = userEvent.setup();
    await renderTree();

    await screen.findByText('Intro to Variables');
    await user.type(screen.getByTestId('lesson-search'), 'getting');

    await waitFor(() => expect(screen.queryByText('Scope Basics')).not.toBeInTheDocument());
    expect(screen.getByTestId('lesson-button-l1')).toBeInTheDocument();
    expect(screen.getByTestId('lesson-button-l2')).toBeInTheDocument();
    expect(screen.queryByTestId('module-toggle-m2')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('chapter-toggle-c1')).getByText('Getting').tagName).toBe('MARK');
  });

  it('skips the hidden chapter title of a single-chapter module, so every kept lesson shows its match', async () => {
    const user = userEvent.setup();
    await renderTree();

    await screen.findByText('Intro to Variables');
    await user.type(screen.getByTestId('lesson-search'), 'chapter');

    await waitFor(() => expect(screen.queryByTestId('module-toggle-m2')).not.toBeInTheDocument());
    expect(screen.queryByText('Closures Deep Dive')).not.toBeInTheDocument();
    expect(screen.getByTestId('lesson-button-l3')).toBeInTheDocument();
    expect(within(screen.getByTestId('chapter-toggle-c2')).getByText('chapter').tagName).toBe('MARK');
  });

  it('uses the shared search field with a placeholder that matches the hint', async () => {
    await renderTree();

    const input = await screen.findByTestId('lesson-search');
    expect(input).toHaveAttribute('type', 'search');
    expect(input).toHaveAccessibleName(en.courseTree.filterPlaceholder);
    expect(input).toHaveAttribute('placeholder', en.courseTree.filterPlaceholder);
  });

  it('explains the filter plainly and saves the word-stem tip for an empty result', async () => {
    const user = userEvent.setup();
    await renderTree();

    await screen.findByText('Intro to Variables');
    expect(screen.getByTestId('lesson-search-hint')).toHaveTextContent(en.courseTree.filterHint);
    expect(screen.queryByText(en.search.stemHint)).not.toBeInTheDocument();

    await user.type(screen.getByTestId('lesson-search'), 'nonexistent');

    const empty = await screen.findByTestId('tree-no-results');
    expect(empty).toHaveTextContent(en.courseTree.noMatches);
    expect(empty).toHaveTextContent(en.search.stemHint);
  });

  it('marks the next lesson with a chip that is part of the row name', async () => {
    await renderNode(<CourseTree courseId="course-1" structure={structure} expandAll nextLessonId="l2" />);

    const chip = await screen.findByTestId('lesson-next-l2');
    expect(chip).toHaveTextContent(en.courseTree.nextLesson);
    expect(within(screen.getByTestId('lesson-button-l2')).getByTestId('lesson-next-l2')).toBe(chip);
    expect(treeItem('lesson-button-l2')).toHaveAccessibleName(expect.stringContaining(en.courseTree.nextLesson));
    expect(treeItem('lesson-button-l1')).not.toHaveAccessibleName(expect.stringContaining(en.courseTree.nextLesson));
  });

  it('drops the next-lesson mark once a lesson is open', async () => {
    await renderNode(<CourseTree courseId="course-1" structure={structure} expandAll currentLessonId="l1" nextLessonId="l2" />);

    expect(await screen.findByTestId('lesson-button-l2')).toBeInTheDocument();
    expect(screen.queryByTestId('lesson-next-l2')).not.toBeInTheDocument();
  });

  it('shows the no-content message without a filter or a no-match tip for an empty course', async () => {
    await renderNode(<CourseTree courseId="course-1" structure={{ ...structure, modules: [] }} />);

    expect(await screen.findByTestId('tree-empty')).toHaveTextContent(en.courseTree.noPublishedContent);
    expect(screen.queryByTestId('lesson-search')).not.toBeInTheDocument();
    expect(screen.queryByTestId('lesson-search-hint')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tree-no-results')).not.toBeInTheDocument();
    expect(screen.queryByText(en.search.stemHint)).not.toBeInTheDocument();
  });

  it('treats modules without any lesson as an empty course', async () => {
    const hollow: CourseStructureWithAccess = {
      ...structure,
      modules: structure.modules.map((module) => ({
        ...module,
        chapters: module.chapters.map((chapter) => ({ ...chapter, lessons: [] })),
      })),
    };
    await renderNode(<CourseTree courseId="course-1" structure={hollow} />);

    expect(await screen.findByTestId('tree-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('lesson-search')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tree-no-results')).not.toBeInTheDocument();
  });

  it('renders no filter when the caller leaves filtering to another tree', async () => {
    await renderNode(<CourseTree courseId="course-1" structure={structure} expandAll showFilter={false} />);

    expect(await screen.findByText('Intro to Variables')).toBeInTheDocument();
    expect(screen.queryByTestId('lesson-search')).not.toBeInTheDocument();
    expect(screen.queryByTestId('lesson-search-hint')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tree-no-results')).not.toBeInTheDocument();
  });

  it('drops a typed filter once the caller hides the field', async () => {
    const user = userEvent.setup();
    const Harness = () => {
      const [showFilter, setShowFilter] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setShowFilter(!showFilter)}>toggle filter</button>
          <CourseTree courseId="course-1" structure={structure} expandAll showFilter={showFilter} />
        </>
      );
    };
    await renderNode(<Harness />);

    await screen.findByText('Intro to Variables');
    await user.type(screen.getByTestId('lesson-search'), 'Scope');
    await waitFor(() => expect(screen.queryByText('Intro to Variables')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'toggle filter' }));

    expect(screen.queryByTestId('lesson-search')).not.toBeInTheDocument();
    expect(screen.getByText('Intro to Variables')).toBeInTheDocument();
    expect(screen.getByText('Closures Deep Dive')).toBeInTheDocument();
    expect(document.querySelector('mark')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'toggle filter' }));

    expect(screen.getByTestId('lesson-search')).toHaveValue('');
    expect(screen.getByText('Intro to Variables')).toBeInTheDocument();
  });

  it('keeps module and chapter counts on the full structure while filtering', async () => {
    const user = userEvent.setup();
    await renderTree();

    await screen.findByText('Intro to Variables');
    await user.type(screen.getByTestId('lesson-search'), 'Intro');

    await waitFor(() =>
      expect(screen.queryByText('Advanced Variables')).not.toBeInTheDocument());

    const module = screen.getByTestId('module-toggle-m1');
    expect(within(module).getByText('1/3')).toBeInTheDocument();
    expect(within(module).queryByTestId('completion-mark')).not.toBeInTheDocument();

    const chapter = screen.getByTestId('chapter-toggle-c1');
    expect(within(chapter).getByText('1/2')).toBeInTheDocument();
    expect(within(chapter).queryByTestId('completion-mark')).not.toBeInTheDocument();
  });

  it.each(['light', 'dark'] as const)('prints lesson durations in the readable secondary text colour in %s mode', async (scheme) => {
    const theme = createThemeForMode('shadcn', undefined, scheme, 'member');
    const cssColor = (value: string) => {
      const probe = document.createElement('span');
      probe.style.color = value;
      return probe.style.color;
    };
    await renderNode(
      <ThemeProvider theme={theme}>
        <CourseTree courseId="course-1" structure={structure} expandAll />
      </ThemeProvider>,
    );

    const duration = getComputedStyle(await screen.findByTestId('lesson-duration-l1')).color;
    expect(duration).toBe(cssColor(theme.palette.text.secondary));
    expect(duration).not.toBe(cssColor(theme.palette.text.disabled));
  });

  it('shows per-lesson durations only when present', async () => {
    await renderTree();

    const timed = await screen.findByTestId('lesson-duration-l1');
    expect(timed).toHaveTextContent('12 min');
    expect(screen.getByTestId('lesson-duration-l4')).toHaveTextContent('30 min');
    expect(screen.queryByTestId('lesson-duration-l3')).not.toBeInTheDocument();
  });

  it('opens only the module and chapter of the focused lesson', async () => {
    await renderFocusedTree('l3');

    expect(await screen.findByTestId('lesson-button-l3')).toBeInTheDocument();
    expect(treeItem('module-toggle-m1')).toHaveAttribute('aria-expanded', 'true');
    expect(treeItem('chapter-toggle-c2')).toHaveAttribute('aria-expanded', 'true');
    expect(treeItem('chapter-toggle-c1')).toHaveAttribute('aria-expanded', 'false');
    expect(treeItem('module-toggle-m2')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Intro to Variables')).not.toBeInTheDocument();
    expect(screen.queryByText('Closures Deep Dive')).not.toBeInTheDocument();
  });

  it('keeps every module closed when there is no lesson to focus', async () => {
    await renderFocusedTree(null);

    await screen.findByTestId('module-toggle-m1');
    expect(treeItem('module-toggle-m1')).toHaveAttribute('aria-expanded', 'false');
    expect(treeItem('module-toggle-m2')).toHaveAttribute('aria-expanded', 'false');
  });

  it('centres the focused lesson in the tree without scrolling the page', async () => {
    const layout = mockCourseTreeLayout(0, { 'lesson-button-l3': 600 });
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');

    try {
      await renderFocusedTree('l3');

      await screen.findByTestId('lesson-button-l3');
      await waitFor(() => expect(layout.scrollTop()).toBe(422));
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      scrollIntoView.mockRestore();
      layout.restore();
    }
  });

  it('keeps the focused lesson and the row above it clear of the pinned module header', async () => {
    const layout = mockCourseTreeLayout(500, { 'lesson-button-l3': 540, 'chapter-toggle-c2': 386 });

    try {
      await renderFocusedTree('l3');

      await screen.findByTestId('lesson-button-l3');
      await waitFor(() => expect(layout.scrollTop()).toBe(340));
      expect(screen.getByTestId('chapter-toggle-c2').getBoundingClientRect().top).toBe(46);
      expect(screen.getByTestId('lesson-button-l3').getBoundingClientRect().top).toBe(200);
    } finally {
      layout.restore();
    }
  });

  it('leaves scrolling to callers that own a scroll container', async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');

    await renderCollapsedTree();

    expect(await screen.findByTestId('lesson-button-l1')).toBeInTheDocument();
    expect(scrollIntoView).not.toHaveBeenCalled();
    scrollIntoView.mockRestore();
  });

  it('reveals a collapsed module with its marks on demand', async () => {
    const user = userEvent.setup();
    await renderCollapsedTree();

    await screen.findByTestId('module-toggle-m2');
    expect(treeItem('module-toggle-m2')).toHaveAttribute('aria-expanded', 'false');
    await user.click(screen.getByTestId('module-toggle-m2'));

    expect(within(screen.getByTestId('module-toggle-m2')).getByText('0/2')).toBeInTheDocument();
    expect(screen.queryByTestId('chapter-toggle-c3')).not.toBeInTheDocument();

    const locked = await screen.findByTestId('lesson-button-l4');
    expect(within(locked).getByTestId('lock-closed')).toBeInTheDocument();
    expect(screen.queryByTestId('unlock-lesson-l4')).not.toBeInTheDocument();
  });

  it('lets the reader collapse the focused module and expand another one', async () => {
    const user = userEvent.setup();
    await renderFocusedTree('l1');

    await screen.findByText('Intro to Variables');
    await user.click(screen.getByTestId('module-toggle-m1'));
    await waitFor(() => expect(screen.queryByText('Intro to Variables')).not.toBeInTheDocument());

    await user.click(screen.getByTestId('module-toggle-m2'));
    expect(await screen.findByTestId('lesson-button-l4')).toBeInTheDocument();
    expect(treeItem('module-toggle-m2')).toHaveAttribute('aria-expanded', 'true');
  });

  it('expands every match while filtering and restores the focused branch afterwards', async () => {
    const user = userEvent.setup();
    await renderFocusedTree('l1');

    await user.type(screen.getByTestId('lesson-search'), 'Closures');
    expect(await screen.findByTestId('lesson-button-l4')).toBeInTheDocument();

    await user.clear(screen.getByTestId('lesson-search'));
    expect(await screen.findByText('Intro to Variables')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByTestId('lesson-button-l4')).not.toBeInTheDocument());
  });

  it('describes each row with its full title and the lock reason', async () => {
    await renderTree();

    expect(await screen.findByTestId('lesson-button-l1')).toHaveAttribute(
      'title',
      'Intro to Variables',
    );
    expect(screen.getByTestId('module-toggle-m1')).toHaveAttribute('title', '01 - Fundamentals');
    expect(screen.getByTestId('chapter-toggle-c1')).toHaveAttribute('title', 'Getting started');
    expect(screen.getByTestId('lesson-button-l4')).toHaveAttribute(
      'title',
      en.courseTree.lockedLessonTooltip({ name: 'Closures Deep Dive' }),
    );
  });

  it('shows the full title in a tooltip on hover', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/api/student/lessons/:lessonId', () =>
        HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'x' } }, { status: 404 }),
      ),
    );
    cutTitles('Intro to Variables');
    await renderTree();

    await user.hover(await screen.findByTestId('lesson-button-l1'));

    expect(await screen.findByRole('tooltip')).toHaveTextContent('Intro to Variables');
  });

  it('keeps the tooltip closed on hover when the title fits', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/api/student/lessons/:lessonId', () =>
        HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'x' } }, { status: 404 }),
      ),
    );
    await renderTree();

    await user.hover(await screen.findByTestId('lesson-button-l2'));
    await pastTooltipDelay();

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('keeps the tooltip closed on keyboard focus when the title fits', async () => {
    await renderTree();
    treeItem('module-toggle-m1').focus();
    await pastTooltipDelay();

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('waits the hover delay before opening a cut title tooltip on keyboard focus', async () => {
    cutTitles('01 - Fundamentals');
    await renderTree();
    treeItem('module-toggle-m1').focus();

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(await screen.findByRole('tooltip', {}, { timeout: 1500 })).toHaveTextContent('01 - Fundamentals');
  });

  it('wraps lesson titles to two clamped lines instead of a single cut line', async () => {
    await renderTree();

    const title = (await screen.findByTestId('lesson-button-l1')).querySelector('[data-course-tree-row-title]');
    if (title === null) throw new Error('Missing lesson title');
    for (const width of [390, 1440]) {
      expect(stylesAt(title, width)['white-space']).not.toBe('nowrap');
      expect(stylesAt(title, width)['-webkit-line-clamp']).toBe('2');
    }
  });

  it('shows only the focused row tooltip and dismisses it with Escape or blur', async () => {
    const user = userEvent.setup();
    cutTitles('01 - Fundamentals', 'Getting started', 'Intro to Variables');
    await renderTree();
    treeItem('module-toggle-m1').focus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('01 - Fundamentals');

    await user.keyboard('{ArrowDown}');
    await waitFor(() => {
      expect(screen.getAllByRole('tooltip')).toHaveLength(1);
      expect(screen.getByRole('tooltip')).toHaveTextContent('Getting started');
    });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
    expect(treeItem('chapter-toggle-c1')).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Intro to Variables');
    await user.click(screen.getByTestId('lesson-search'));
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it('lets the keyboard reach a locked lesson tooltip without activating the lesson', async () => {
    const user = userEvent.setup();
    const { router } = await renderTree();
    treeItem('module-toggle-m2').focus();

    await user.keyboard('{ArrowDown}');

    expect(treeItem('lesson-button-l4')).toHaveFocus();
    expect(treeItem('lesson-button-l4')).toHaveAccessibleDescription(
      en.courseTree.lockedLessonTooltip({ name: 'Closures Deep Dive' }),
    );
    await waitFor(() => {
      expect(screen.getAllByRole('tooltip')).toHaveLength(1);
      expect(screen.getByRole('tooltip')).toHaveTextContent(
        en.courseTree.lockedLessonTooltip({ name: 'Closures Deep Dive' }),
      );
    });
    await user.keyboard('{Enter}');
    expect(router.state.location.pathname).toBe('/my/courses/course-1');
  });

  it('does not add a separate unlock row for locked lessons', async () => {
    await renderTree();

    expect(treeItem('lesson-button-l4')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByTestId('unlock-lesson-l4')).not.toBeInTheDocument();
    expect(screen.queryByTestId('unlock-lesson-l5')).not.toBeInTheDocument();
    expect(screen.queryByTestId('unlock-lesson-l1')).not.toBeInTheDocument();
  });
});
