import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { KeyboardReorderHandle } from './KeyboardReorderHandle.js';
import { lessonUsage } from './use-shared-edit.js';

import {
  courseSchema,
  detachModuleFromCourseInputSchema,
  newCourseModuleSchema,
  updateCourseInputSchema,
  updateCourseModuleInputSchema,
  type Course,
  type CourseLesson,
  type CourseModule,
} from '#core/domain/index.js';

import { lessonUpdateInputSchema } from '#core/contract/index.js';
import { actions } from '../../../api.js';
import { en } from '../../../i18n/en.js';
import { PanelCourseDetailRoute, PanelModuleCreateRoute } from '../panel-routes.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { CourseCreatePage, CoursesListPanel } from './CoursesPanel.js';

const renderCoursesPanel = async (initialEntry = '/panel/courses') => {
  const rootRoute = createRootRoute();
  const listRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/courses',
    component: CoursesListPanel,
  });
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/courses/$courseId',
    component: PanelCourseDetailRoute,
  });
  const createRoutePage = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/courses/new',
    component: CourseCreatePage,
  });
  const moduleCreateRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/panel/courses/$courseId/modules/new',
    component: PanelModuleCreateRoute,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([listRoute, createRoutePage, moduleCreateRoute, detailRoute]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  await router.load();
  return { ...renderWithProviders(<RouterProvider router={router} />), router };
};

const course = (over: Partial<Course> = {}): Course => ({
  id: 'course-1',
  tenantId: 't1',
  name: 'Launch Kit',
  description: 'A course',
  imageUrl: null,
  moduleOrder: [],
  publiclyVisible: false,
  legacyId: null,
  createdAt: '2026-07-12T10:00:00.000Z',
  ...over,
});

const moduleName = (prefix: string | null, title: string) => (prefix ? `${prefix} - ${title}` : title);

const courseModule = (over: Partial<CourseModule> = {}): CourseModule => {
  const base: CourseModule = {
    id: 'module-1',
    tenantId: 't1',
    courseIds: ['course-1'],
    title: 'Module One',
    prefix: null,
    name: 'Module One',
    chapters: [],
    legacyId: null,
    createdAt: '2026-07-12T10:00:00.000Z',
    ...over,
  };
  return { ...base, name: moduleName(base.prefix, base.title) };
};

const lesson = (over: Partial<CourseLesson> = {}): CourseLesson => ({
  id: 'lesson-1',
  tenantId: 't1',
  name: 'Intro lesson',
  isPreview: false,
  contents: [],
  legacyId: null,
  createdAt: '2026-07-12T10:00:00.000Z',
  ...over,
});

/** jsdom implements neither DataTransfer nor drag sequencing, so the payload is a stub the handlers can write to. */
const drag = (handle: HTMLElement, target: HTMLElement) => {
  const dataTransfer = { dropEffect: 'none', effectAllowed: 'uninitialized', setData: () => undefined };
  fireEvent.dragStart(handle, { dataTransfer });
  fireEvent.dragOver(target, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
};

describe('CoursesPanel courses tab', () => {
  it.each([
    ['/panel/courses/course-1', 'module-2', 'Module Two'],
    ['/panel/courses/course-1?module=module-1', 'module-1', 'Module One'],
  ])('renders the ordered first module or explicit module selection at %s', async (entry, moduleId, title) => {
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course({ moduleOrder: ['module-2', 'module-1'] })] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [courseModule(), courseModule({ id: 'module-2', title: 'Module Two' })] } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
    );
    await renderCoursesPanel(entry);
    const card = await screen.findByTestId('module-card');
    expect(screen.getAllByTestId('module-card')).toHaveLength(1);
    expect(within(card).getByLabelText(en.products.titleLabel)).toHaveValue(title);
    expect(within(card).getByTestId(`module-drag-handle-${moduleId}`)).toBeInTheDocument();
  });

  it('clears an unavailable module selection and opens the remaining module', async () => {
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [courseModule()] } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
    );
    const { router } = await renderCoursesPanel('/panel/courses/course-1?module=detached');
    expect(await screen.findByTestId('module-card')).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.searchStr).toBe(''));
  });

  it('retains a new module selection during a stale-cache refetch', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [courseModule()] } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
    );
    const { router, queryClient } = await renderCoursesPanel('/panel/courses/course-1?module=module-1');
    await screen.findByTestId('module-card');
    server.use(http.get('/api/modules', async () => {
      await held;
      return HttpResponse.json({ ok: true, data: { modules: [courseModule(), courseModule({ id: 'module-2', title: 'Module Two' })] } });
    }));
    let refetch: Promise<void> | undefined;
    act(() => { refetch = queryClient.invalidateQueries(actions.modulesInvalidates()); });
    await waitFor(() => expect(queryClient.getQueryState(actions.modules.queryKey)?.fetchStatus).toBe('fetching'));
    await act(() => router.navigate({ to: '/panel/courses/$courseId', params: { courseId: 'course-1' }, search: { module: 'module-2' } }));
    const pendingSelection = router.state.location.searchStr;
    await act(async () => { release(); await refetch; });
    expect(pendingSelection).toContain('module=module-2');
    expect(router.state.location.searchStr).toContain('module=module-2');
    expect(await screen.findByLabelText(en.products.titleLabel)).toHaveValue('Module Two');
  });

  it('guards edits made after saving the selected lesson inside the course', async () => {
    let current = lesson();
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [courseModule({ chapters: [{ id: 'ch1', name: 'Chapter', contents: [{ id: 'ct2', name: 'Next lesson', lessonId: 'lesson-2' }] }] })] } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [current, lesson({ id: 'lesson-2', name: 'Next lesson' })] } })),
      http.get('/api/lessons/references', () => HttpResponse.json({ ok: true, data: { references: { lessonId: current.id, lessonName: current.name, chapters: [], courses: [], products: [], progressCount: 0 } } })),
      http.post('/api/lessons/update', () => { current = { ...current, name: 'Updated lesson' }; return HttpResponse.json({ ok: true, data: { lesson: current } }); }),
    );
    const { router } = await renderCoursesPanel('/panel/courses/course-1?lesson=lesson-1');
    fireEvent.change(await screen.findByLabelText(en.common.name), { target: { value: 'Updated lesson' } });
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    await waitFor(() => expect(current.name).toBe('Updated lesson'));
    await waitFor(() => expect(screen.queryByRole('button', { name: en.studioEditor.save })).not.toBeInTheDocument());
    expect(router.state.location.searchStr).toContain('lesson=lesson-1');
    expect(screen.getByLabelText(en.common.name)).toHaveValue('Updated lesson');
    fireEvent.change(screen.getByLabelText(en.common.name), { target: { value: 'Unsaved again' } });
    await userEvent.click(screen.getByRole('link', { name: 'Next lesson' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent(en.common.unsavedChanges);
    expect(router.state.location.searchStr).toContain('lesson=lesson-1');
  });

  it('guards lesson edits made while a save is in flight', async () => {
    let current = lesson();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let saving = false;
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [courseModule({ chapters: [{ id: 'ch1', name: 'Chapter', contents: [{ id: 'ct2', name: 'Next lesson', lessonId: 'lesson-2' }] }] })] } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [current, lesson({ id: 'lesson-2', name: 'Next lesson' })] } })),
      http.get('/api/lessons/references', () => HttpResponse.json({ ok: true, data: { references: { lessonId: current.id, lessonName: current.name, chapters: [], courses: [], products: [], progressCount: 0 } } })),
      http.post('/api/lessons/update', async () => { saving = true; await held; current = { ...current, name: 'Submitted name' }; return HttpResponse.json({ ok: true, data: { lesson: current } }); }),
    );
    const { router } = await renderCoursesPanel('/panel/courses/course-1?lesson=lesson-1');
    const name = await screen.findByLabelText(en.common.name);
    fireEvent.change(name, { target: { value: 'Submitted name' } });
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    await waitFor(() => expect(saving).toBe(true));
    expect(name).toBeEnabled();
    fireEvent.change(name, { target: { value: 'Newer unsaved name' } });
    release();
    await waitFor(() => expect(current.name).toBe('Submitted name'));
    await waitFor(() => expect(screen.getByRole('button', { name: en.studioEditor.save })).toBeEnabled());
    await userEvent.click(screen.getByRole('link', { name: 'Next lesson' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent(en.common.unsavedChanges);
    expect(router.state.location.searchStr).toContain('lesson=lesson-1');
    expect(name).toHaveValue('Newer unsaved name');
  });

  it('shows an empty course hint without an empty Modules heading', async () => {
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [] } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
    );
    await renderCoursesPanel('/panel/courses/course-1');
    expect(await screen.findByText(en.courses.noModulesInCourse)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: en.courses.modulesHeading })).not.toBeInTheDocument();
  });
  it('confirms archiving, lists archived courses and restores them', async () => {
    let current = course();
    let archiveCalls = 0;
    server.use(
      http.get('/api/courses', ({ request }) => {
        const archived = new URL(request.url).searchParams.get('archived') === 'true';
        const courses = Boolean(current.archivedAt) === archived ? [current] : [];
        return HttpResponse.json({ ok: true, data: { courses } });
      }),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [] } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
      http.post('/api/courses/archive', async ({ request }) => {
        expect(await request.json()).toEqual({ courseId: current.id });
        archiveCalls += 1;
        current = { ...current, archivedAt: '2026-10-11T10:00:00.000Z' };
        return HttpResponse.json({ ok: true, data: { course: current } });
      }),
      http.post('/api/courses/restore', async ({ request }) => {
        expect(await request.json()).toEqual({ courseId: current.id });
        current = { ...current, archivedAt: null };
        return HttpResponse.json({ ok: true, data: { course: current } });
      }),
    );

    await renderCoursesPanel('/panel/courses/course-1');
    await userEvent.click(await screen.findByRole('button', { name: en.studioEditor.more }));
    await userEvent.click(await screen.findByRole('menuitem', { name: en.courses.archiveCourse }));
    expect(screen.getByText(en.courses.archiveBody)).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.common.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(archiveCalls).toBe(0);
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.more }));
    await userEvent.click(await screen.findByRole('menuitem', { name: en.courses.archiveCourse }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.courses.archiveCourse }));
    expect(await screen.findByText(en.courses.empty)).toBeInTheDocument();
    expect(screen.queryByText(current.name)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.courses.archived }));
    expect(await screen.findByText(current.name)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: current.name })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: current.name })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.courses.restore }));
    await waitFor(() => expect(screen.queryByText(current.name)).not.toBeInTheDocument());
    expect(await screen.findByText(en.courses.emptyArchived)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: en.courses.archived }));
    expect(await screen.findByText(current.name)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: en.courses.archived })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('link', { name: en.courses.manage })).toBeInTheDocument();
  });

  it('lists courses and creates a new one', async () => {
    let courses = [course()];
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [] } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.post('/api/courses', () => {
        const created = course({ id: 'course-2', name: 'Growth Course', description: 'Grow fast' });
        courses = [...courses, created];
        return HttpResponse.json({ ok: true, data: { course: created } });
      }),
    );

    await renderCoursesPanel();

    expect(await screen.findByText('Launch Kit')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('link', { name: en.courses.newCourse }));
    await userEvent.type(await screen.findByLabelText(en.common.name), 'Growth Course');
    await userEvent.type(screen.getByLabelText(en.common.description), 'Grow fast');
    await userEvent.click(screen.getByRole('button', { name: en.courses.create }));

    expect(await screen.findByText('Growth Course')).toBeInTheDocument();
  });

  it('filters courses by public visibility and counts each option', async () => {
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [
        course(),
        course({ id: 'course-2', name: 'Open Course', publiclyVisible: true, createdAt: '2026-07-13T10:00:00.000Z' }),
        course({ id: 'course-3', name: 'Second Open Course', publiclyVisible: true, createdAt: '2026-07-14T10:00:00.000Z' }),
      ] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [] } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
    );

    await renderCoursesPanel();
    await screen.findByText('Open Course');

    const filters = within(screen.getByRole('group', { name: en.courses.visibilityFilterAria }));
    const chip = (label: string) => filters.getByRole('button', { name: new RegExp(`^${label}`) });
    expect(chip(en.courses.filterAll)).toHaveTextContent('3');
    expect(chip(en.courses.filterPublic)).toHaveTextContent('2');
    expect(chip(en.courses.filterNotPublic)).toHaveTextContent('1');

    await userEvent.click(chip(en.courses.filterPublic));
    await waitFor(() => expect(screen.getAllByTestId('course-row')).toHaveLength(2));
    expect(screen.queryByText('Launch Kit')).toBeNull();

    await userEvent.click(chip(en.courses.filterNotPublic));
    await waitFor(() => expect(screen.getAllByTestId('course-row')).toHaveLength(1));
    expect(screen.getByTestId('course-row')).toHaveTextContent('Launch Kit');
  });

  it('surfaces validation details from an AppError', async () => {
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [] } })),
      http.post('/api/courses', () =>
        HttpResponse.json({
          ok: false,
          error: {
            code: 'validation',
            message: 'Invalid course',
            details: { formErrors: [], fieldErrors: { name: ['Name is required'] } },
          },
        }),
      ),
    );

    await renderCoursesPanel('/panel/courses/new');

    await userEvent.type(screen.getByLabelText(en.common.name), 'X');
    await userEvent.click(screen.getByRole('button', { name: en.courses.create }));

    const name = screen.getByLabelText(en.common.name);
    expect(await screen.findByText(en.errors.validationField({ field: en.common.name }))).toBeInTheDocument();
    expect(screen.queryByText('Name is required')).not.toBeInTheDocument();
    expect(name).toHaveAttribute('aria-describedby', 'create-course-error');
    expect(name).toHaveFocus();
  });

  it('updates course title, description, image and sales URL from the details card', async () => {
    let courses = [course()];
    let updatedInput: ReturnType<typeof updateCourseInputSchema.parse> | null = null;
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [] } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
      http.post('/api/courses/update', async ({ request }) => {
        const input = updateCourseInputSchema.parse(await request.json());
        updatedInput = input;
        const existing = courses[0];
        if (existing === undefined) {
          return HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'missing' } });
        }
        const updated: Course = {
          ...existing,
          name: input.name ?? existing.name,
          description: input.description ?? existing.description,
          imageUrl: input.imageUrl === undefined ? existing.imageUrl : input.imageUrl,
        };
        courses = [updated];
        return HttpResponse.json({ ok: true, data: { course: updated } });
      }),
    );

    await renderCoursesPanel('/panel/courses/course-1');

    const title = await screen.findByLabelText(en.courses.titleLabel);
    expect(screen.getByRole('button', { name: en.imageAssets.upload })).toBeInTheDocument();
    await userEvent.clear(title);
    await userEvent.type(title, 'Updated Launch Kit');
    await userEvent.clear(screen.getByLabelText(en.common.description));
    await userEvent.type(screen.getByLabelText(en.common.description), 'Updated description');
    await userEvent.type(screen.getByLabelText(en.courses.salesUrl), 'https://courses.example.org/offer');
    await userEvent.type(screen.getByLabelText(en.courses.imageUrl), 'https://cdn.test/course.jpg');
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));

    expect(await screen.findByText(en.courses.detailsSaved)).toBeInTheDocument();
    expect(updatedInput).toMatchObject({
      id: 'course-1',
      name: 'Updated Launch Kit',
      description: 'Updated description',
      salesUrl: 'https://courses.example.org/offer',
      imageUrl: 'https://cdn.test/course.jpg',
    });
  });

  it('opens a course to anonymous visitors from the details card', async () => {
    const existing = course();
    let updatedInput: ReturnType<typeof updateCourseInputSchema.parse> | null = null;
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [existing] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [] } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
      http.post('/api/courses/update', async ({ request }) => {
        updatedInput = updateCourseInputSchema.parse(await request.json());
        return HttpResponse.json({ ok: true, data: { course: { ...existing, publiclyVisible: true } } });
      }),
    );

    await renderCoursesPanel('/panel/courses/course-1');

    const toggle = await screen.findByRole('switch', { name: en.courses.publicVisibilityLabel });
    expect(toggle).not.toBeChecked();
    expect(screen.getByText(en.courses.publicVisibilityHelper)).toBeInTheDocument();
    await userEvent.click(toggle);
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));

    await waitFor(() => expect(updatedInput).toEqual({ id: 'course-1', publiclyVisible: true }));
  });

  const detailsSaves = (initial: Course) => {
    let current = initial;
    let gate: Promise<void> | null = null;
    const inputs: ReturnType<typeof updateCourseInputSchema.parse>[] = [];
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [current] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [] } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
      http.post('/api/courses/update', async ({ request }) => {
        const input = updateCourseInputSchema.parse(await request.json());
        inputs.push(input);
        if (gate !== null) await gate;
        current = courseSchema.parse({ ...current, ...input });
        return HttpResponse.json({ ok: true, data: { course: current } });
      }),
    );
    const holdNextSave = (): (() => void) => {
      let release: () => void = () => undefined;
      gate = new Promise<void>((resolve) => { release = () => { gate = null; resolve(); }; });
      return () => release();
    };
    return { inputs, holdNextSave, changeStored: (fields: Partial<Course>) => { current = { ...current, ...fields }; } };
  };

  it('takes the sent name as the saved value and keeps typing done while the save ran', async () => {
    const saves = detailsSaves(course());
    const release = saves.holdNextSave();
    await renderCoursesPanel('/panel/courses/course-1');

    const title = await screen.findByLabelText(en.courses.titleLabel);
    await userEvent.clear(title);
    await userEvent.type(title, ' New ');
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    await waitFor(() => expect(saves.inputs).toEqual([{ id: 'course-1', name: 'New' }]));
    await userEvent.clear(title);
    await userEvent.type(title, 'New');
    release();
    expect(await screen.findByText(en.courses.detailsSaved)).toBeInTheDocument();
    expect(title).toHaveValue('New');

    await userEvent.click(screen.getByRole('switch', { name: en.courses.publicVisibilityLabel }));
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));

    await waitFor(() => expect(saves.inputs).toHaveLength(2));
    expect(saves.inputs[1]).toEqual({ id: 'course-1', publiclyVisible: true });
  });

  it('shows the sent name in an input nobody changed while the save ran', async () => {
    detailsSaves(course());
    await renderCoursesPanel('/panel/courses/course-1');

    const title = await screen.findByLabelText(en.courses.titleLabel);
    await userEvent.clear(title);
    await userEvent.type(title, '  Spaced  ');
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));

    expect(await screen.findByText(en.courses.detailsSaved)).toBeInTheDocument();
    expect(title).toHaveValue('Spaced');
  });

  it('sends only the fields changed since the form loaded, also after a refetch brings another description', async () => {
    const saves = detailsSaves(course());
    await renderCoursesPanel('/panel/courses/course-1');

    const title = await screen.findByLabelText(en.courses.titleLabel);
    await userEvent.clear(title);
    await userEvent.type(title, 'Renamed course');
    saves.changeStored({ description: 'Written elsewhere' });
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    expect(await screen.findByText(en.courses.detailsSaved)).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Renamed course' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('switch', { name: en.courses.publicVisibilityLabel }));
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));

    await waitFor(() => expect(saves.inputs).toHaveLength(2));
    expect(saves.inputs).toEqual([
      { id: 'course-1', name: 'Renamed course' },
      { id: 'course-1', publiclyVisible: true },
    ]);
  });

  it('sends a cleared address as null and leaves an untouched stored address with surrounding spaces out', async () => {
    const saves = detailsSaves(course({ imageUrl: '  https://cdn.test/course.jpg  ', salesUrl: 'https://courses.example.org/offer' }));
    await renderCoursesPanel('/panel/courses/course-1');

    await userEvent.clear(await screen.findByLabelText(en.courses.salesUrl));
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));

    await waitFor(() => expect(saves.inputs).toEqual([{ id: 'course-1', salesUrl: null }]));
  });

  it('does not offer a save when nothing changed', async () => {
    const saves = detailsSaves(course({ imageUrl: 'https://cdn.test/course.jpg  ', salesUrl: 'https://courses.example.org/offer' }));
    await renderCoursesPanel('/panel/courses/course-1');

    await screen.findByLabelText(en.courses.titleLabel);
    expect(screen.queryByRole('button', { name: en.studioEditor.save })).not.toBeInTheDocument();
    expect(saves.inputs).toEqual([]);
  });

  it('adds a chapter and a content entry through the module editor', async () => {
    let modules: CourseModule[] = [courseModule({ chapters: [] })];
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () =>
        HttpResponse.json({ ok: true, data: { lessons: [lesson({ name: 'Intro lesson' })] } }),
      ),
      http.post('/api/modules/update', async ({ request }) => {
        const body = updateCourseModuleInputSchema.parse(await request.json());
        const current = modules[0];
        if (!current) return HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'missing' } });
        const updated: CourseModule = { ...current, chapters: body.chapters ?? current.chapters };
        modules = [updated];
        return HttpResponse.json({ ok: true, data: { module: updated } });
      }),
    );

    await renderCoursesPanel();

    await userEvent.click(await screen.findByRole('link', { name: en.courses.manage }));
    await userEvent.click(await screen.findByRole('link', { name: 'Module One' }));

    await userEvent.type(await screen.findByLabelText(en.courses.newChapterName), 'Chapter One');
    await userEvent.click(screen.getByRole('button', { name: en.courses.addChapter }));

    expect(await screen.findByDisplayValue('Chapter One')).toBeInTheDocument();

    await userEvent.click(await screen.findByRole('combobox'));
    await userEvent.click(await screen.findByRole('option', { name: 'Intro lesson' }));
    await userEvent.clear(screen.getByLabelText(en.courses.displayName));
    await userEvent.type(screen.getByLabelText(en.courses.displayName), 'Watch this');
    await userEvent.click(screen.getByRole('button', { name: en.courses.addLesson }));

    expect(await within(screen.getByTestId('module-card')).findByText('Watch this')).toBeInTheDocument();
    await waitFor(() => {
      expect(
        within(screen.getByTestId('module-card')).getByText(
          en.courses.sourceLesson({ name: 'Intro lesson' }),
        ),
      ).toBeInTheDocument();
    });
  });

  it('creates a module on the dedicated subpage and returns to the course', async () => {
    let modules: CourseModule[] = [];
    const created: Array<{ title: string }> = [];
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
      http.post('/api/modules', async ({ request }) => {
        const body = newCourseModuleSchema.parse(await request.json());
        created.push({ title: body.title });
        const module = courseModule({ id: 'module-9', title: body.title, chapters: [] });
        modules = [module];
        return HttpResponse.json({ ok: true, data: { module } });
      }),
    );

    await renderCoursesPanel('/panel/courses/course-1');

    await userEvent.click(await screen.findByTestId('add-module'));

    const titleField = await screen.findByLabelText(en.products.titleLabel);
    await userEvent.type(titleField, 'Module Nine');
    await userEvent.click(screen.getByRole('button', { name: en.courses.createModule }));

    expect(await screen.findByTestId('module-card')).toBeInTheDocument();
    expect(created).toEqual([expect.objectContaining({ title: 'Module Nine' })]);
  });

  it('auto-fills the display name, enables add on pick, and warns on a duplicate lesson', async () => {
    const chapters = [
      { id: 'ch1', name: 'Chapter', contents: [{ id: 'ct1', name: 'Existing', lessonId: 'lesson-1' }] },
    ];
    const modules = [courseModule({ chapters })];
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () =>
        HttpResponse.json({ ok: true, data: { lessons: [lesson({ id: 'lesson-1', name: 'Intro lesson' })] } }),
      ),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
    );

    await renderCoursesPanel();

    await userEvent.click(await screen.findByRole('link', { name: en.courses.manage }));
    await userEvent.click(await screen.findByRole('link', { name: 'Module One' }));

    await userEvent.click(await screen.findByRole('combobox', { name: en.courses.lessonLabel }));
    await userEvent.click(await screen.findByRole('option', { name: 'Intro lesson' }));

    expect(screen.getByLabelText(en.courses.displayName)).toHaveValue('Intro lesson');
    expect(screen.getByRole('button', { name: en.courses.addLesson })).toBeEnabled();
    expect(screen.getByText(en.courses.duplicateLessonWarning)).toBeInTheDocument();
  });

  it('names the source lesson only when the content name differs', async () => {
    const chapters = [
      {
        id: 'ch1',
        name: 'Chapter',
        contents: [
          { id: 'ct1', name: 'Intro lesson', lessonId: 'lesson-1' },
          { id: 'ct2', name: 'Watch this', lessonId: 'lesson-1' },
        ],
      },
    ];
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () =>
        HttpResponse.json({ ok: true, data: { modules: [courseModule({ chapters })] } }),
      ),
      http.get('/api/lessons', () =>
        HttpResponse.json({ ok: true, data: { lessons: [lesson({ id: 'lesson-1', name: 'Intro lesson' })] } }),
      ),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
    );

    await renderCoursesPanel();

    await userEvent.click(await screen.findByRole('link', { name: en.courses.manage }));
    await userEvent.click(await screen.findByRole('link', { name: 'Module One' }));

    const sourceLabel = en.courses.sourceLesson({ name: 'Intro lesson' });
    expect(await screen.findByTestId('lesson-content-ct1')).not.toHaveTextContent(sourceLabel);
    expect(screen.getByTestId('lesson-content-ct2')).toHaveTextContent(sourceLabel);
  });

  it('confirms before removing a lesson from a chapter', async () => {
    const chapters = [
      {
        id: 'ch1',
        name: 'Chapter',
        contents: [
          { id: 'ct1', name: 'First lesson', lessonId: 'lesson-1' },
          { id: 'ct2', name: 'Second lesson', lessonId: 'lesson-2' },
        ],
      },
    ];
    let modules = [courseModule({ chapters })];
    let sentContentIds: string[] | undefined;
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () =>
        HttpResponse.json({
          ok: true,
          data: { lessons: [lesson(), lesson({ id: 'lesson-2', name: 'Second lesson' })] },
        }),
      ),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
      http.post('/api/modules/update', async ({ request }) => {
        const body = updateCourseModuleInputSchema.parse(await request.json());
        const current = modules[0];
        if (!current) return HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'missing' } });
        sentContentIds = body.chapters?.[0]?.contents.map((content) => content.id);
        const updated = { ...current, chapters: body.chapters ?? current.chapters };
        modules = [updated];
        return HttpResponse.json({ ok: true, data: { module: updated } });
      }),
    );

    await renderCoursesPanel('/panel/courses/course-1');
    await userEvent.click(await screen.findByRole('link', { name: 'Module One' }));
    const content = await screen.findByTestId('lesson-content-ct1');

    await userEvent.click(within(content).getByRole('button', { name: en.common.remove }));

    expect(await screen.findByText(en.courses.removeContentConfirmTitle)).toBeInTheDocument();
    expect(screen.getByText(en.courses.removeContentConfirmBody({ name: 'First lesson' }))).toBeInTheDocument();
    expect(sentContentIds).toBeUndefined();
    await userEvent.click(screen.getByTestId('chapter-content-remove-confirm'));

    await waitFor(() => expect(sentContentIds).toEqual(['ct2']));
  });

  it.each([false, true])('preserves the implicit module draft through optimistic reorder and rollback: fails=%s', async (fails) => {
    let current = course({ moduleOrder: ['module-1', 'module-2'] });
    let finish: () => void = () => undefined;
    const response = new Promise<void>((resolve) => { finish = resolve; });
    let received = false;
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [current] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [courseModule(), courseModule({ id: 'module-2', title: 'Module Two' })] } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.post('/api/courses/update', async ({ request }) => {
        const input = updateCourseInputSchema.parse(await request.json());
        received = true;
        await response;
        if (fails) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Cannot reorder' } }, { status: 500 });
        current = { ...current, moduleOrder: input.moduleOrder ?? [] };
        return HttpResponse.json({ ok: true, data: { course: current } });
      }),
    );
    await renderCoursesPanel('/panel/courses/course-1');
    const card = await screen.findByTestId('module-card');
    fireEvent.change(within(card).getByLabelText(en.products.titleLabel), { target: { value: 'Unsaved module title' } });
    fireEvent.change(within(card).getByLabelText(en.courses.prefixLabel), { target: { value: 'Draft prefix' } });
    await userEvent.click(screen.getByRole('button', { name: en.courses.moveModuleDown({ name: 'Module One' }) }));
    await waitFor(() => expect(received).toBe(true));
    expect(within(screen.getByTestId('module-card')).getByLabelText(en.products.titleLabel)).toHaveValue('Unsaved module title');
    finish();
    await waitFor(() => expect(screen.getByRole('button', { name: fails ? en.courses.moveModuleDown({ name: 'Module One' }) : en.courses.moveModuleUp({ name: 'Module One' }) })).toBeEnabled());
    const remaining = screen.getByTestId('module-card');
    expect(within(remaining).getByLabelText(en.products.titleLabel)).toHaveValue('Unsaved module title');
    expect(within(remaining).getByLabelText(en.courses.prefixLabel)).toHaveValue('Draft prefix');
  });

  it('reorders modules with the keyboard-accessible controls', async () => {
    let courses = [course({ moduleOrder: ['module-1', 'module-2'] })];
    const modules = [
      courseModule({ id: 'module-1', title: 'Module One' }),
      courseModule({ id: 'module-2', title: 'Module Two' }),
    ];
    let sentOrder: string[] | undefined;
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
      http.post('/api/courses/update', async ({ request }) => {
        const body = updateCourseInputSchema.parse(await request.json());
        sentOrder = body.moduleOrder;
        const current = courses[0];
        if (!current) return HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'missing' } });
        const updated: Course = { ...current, moduleOrder: body.moduleOrder ?? current.moduleOrder };
        courses = [updated];
        return HttpResponse.json({ ok: true, data: { course: updated } });
      }),
    );

    await renderCoursesPanel();

    await userEvent.click(await screen.findByRole('link', { name: en.courses.manage }));
    await userEvent.click(await screen.findByRole('link', { name: 'Module One' }));

    const moveDown = await screen.findByRole('button', {
      name: en.courses.moveModuleDown({ name: 'Module One' }),
    });
    moveDown.focus();
    expect(moveDown).toHaveFocus();
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(sentOrder).toEqual(['module-2', 'module-1']));
    await waitFor(() => {
      const firstCard = screen.getAllByTestId('programme-module')[0];
      if (!firstCard) throw new Error('no module card rendered');
      expect(within(firstCard).getByText('Module Two')).toBeInTheDocument();
    });
  });

  it('persists module ordering changed by drag', async () => {
    let courses = [course({ moduleOrder: ['module-1', 'module-2'] })];
    const modules = [
      courseModule({ id: 'module-1', title: 'Module One' }),
      courseModule({ id: 'module-2', title: 'Module Two' }),
    ];
    let sentOrder: string[] | undefined;
    let updateCalls = 0;
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
      http.post('/api/courses/update', async ({ request }) => {
        updateCalls += 1;
        const body = updateCourseInputSchema.parse(await request.json());
        sentOrder = body.moduleOrder;
        const current = courses[0];
        if (!current) return HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'missing' } });
        const updated = { ...current, moduleOrder: body.moduleOrder ?? current.moduleOrder };
        courses = [updated];
        return HttpResponse.json({ ok: true, data: { course: updated } });
      }),
    );

    await renderCoursesPanel('/panel/courses/course-1');

    const cards = await screen.findAllByTestId('programme-module');
    const handle = screen.getByTestId('tree-module-handle-module-1');
    const target = cards[1];
    if (!target) throw new Error('module drag target missing');

    const restingBackground = getComputedStyle(target).backgroundColor;
    const dataTransfer = { dropEffect: 'none', effectAllowed: 'uninitialized', setData: () => undefined };
    fireEvent.dragStart(handle, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    expect(getComputedStyle(target).backgroundColor).not.toBe(restingBackground);

    const targetChild = within(target).getByText('Module Two');
    const internalDragLeave = createEvent.dragLeave(target, { dataTransfer });
    Object.defineProperty(internalDragLeave, 'relatedTarget', { value: targetChild });
    fireEvent(target, internalDragLeave);
    expect(getComputedStyle(target).backgroundColor).not.toBe(restingBackground);
    fireEvent.dragLeave(target, { dataTransfer, relatedTarget: document.body });
    expect(getComputedStyle(target).backgroundColor).toBe(restingBackground);

    drag(handle, target);

    await waitFor(() => expect(sentOrder).toEqual(['module-2', 'module-1']));
    await waitFor(() => {
      const firstCard = screen.getAllByTestId('programme-module')[0];
      if (!firstCard) throw new Error('no module card rendered');
      expect(within(firstCard).getByText('Module Two')).toBeInTheDocument();
    });
    expect(updateCalls).toBe(1);
  });

  it('rolls an optimistic module drag back when persistence fails', async () => {
    const courses = [course({ moduleOrder: ['module-1', 'module-2'] })];
    const modules = [
      courseModule({ id: 'module-1', title: 'Module One' }),
      courseModule({ id: 'module-2', title: 'Module Two' }),
    ];
    let coursesRequests = 0;
    let releaseRequest: () => void = () => undefined;
    const requestHeld = new Promise<void>((resolve) => {
      releaseRequest = () => resolve();
    });
    let releaseRefetch: () => void = () => undefined;
    const refetchHeld = new Promise<void>((resolve) => {
      releaseRefetch = () => resolve();
    });
    server.use(
      http.get('/api/courses', async () => {
        coursesRequests += 1;
        if (coursesRequests > 1) await refetchHeld;
        return HttpResponse.json({ ok: true, data: { courses } });
      }),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
      http.post('/api/courses/update', async () => {
        await requestHeld;
        return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'save failed' } });
      }),
    );

    await renderCoursesPanel('/panel/courses/course-1');

    const cards = await screen.findAllByTestId('programme-module');
    const target = cards[1];
    if (!target) throw new Error('module drop target missing');
    drag(screen.getByTestId('tree-module-handle-module-1'), target);

    await waitFor(() => {
      const firstCard = screen.getAllByTestId('programme-module')[0];
      if (!firstCard) throw new Error('no module card rendered');
      expect(within(firstCard).getByText('Module Two')).toBeInTheDocument();
    });

    releaseRequest();

    try {
      await waitFor(() => {
        const firstCard = screen.getAllByTestId('programme-module')[0];
        if (!firstCard) throw new Error('no module card rendered');
        expect(within(firstCard).getByText('Module One')).toBeInTheDocument();
      });
    } finally {
      releaseRefetch();
    }
  });

  it('persists lesson ordering changed by drag', async () => {
    const chapters = [
      {
        id: 'ch1',
        name: 'Chapter',
        contents: [
          { id: 'ct1', name: 'First lesson', lessonId: 'lesson-1' },
          { id: 'ct2', name: 'Second lesson', lessonId: 'lesson-2' },
        ],
      },
    ];
    let modules = [courseModule({ chapters })];
    let sentContentOrder: string[] | undefined;
    let updateCalls = 0;
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () =>
        HttpResponse.json({
          ok: true,
          data: { lessons: [lesson(), lesson({ id: 'lesson-2', name: 'Second lesson' })] },
        }),
      ),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
      http.post('/api/modules/update', async ({ request }) => {
        updateCalls += 1;
        const body = updateCourseModuleInputSchema.parse(await request.json());
        const current = modules[0];
        if (!current) return HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'missing' } });
        sentContentOrder = body.chapters?.[0]?.contents.map((content) => content.id);
        const updated = { ...current, chapters: body.chapters ?? current.chapters };
        modules = [updated];
        return HttpResponse.json({ ok: true, data: { module: updated } });
      }),
    );

    await renderCoursesPanel('/panel/courses/course-1');

    await userEvent.click(await screen.findByRole('link', { name: 'Module One' }));
    const handle = await screen.findByTestId('lesson-drag-handle-ct1');
    const target = screen.getByTestId('lesson-content-ct2');
    const restingBackground = getComputedStyle(target).backgroundColor;
    const dataTransfer = { dropEffect: 'none', effectAllowed: 'uninitialized', setData: () => undefined };
    fireEvent.dragStart(handle, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    expect(getComputedStyle(target).backgroundColor).not.toBe(restingBackground);

    const targetChild = within(target).getAllByText('Second lesson')[0];
    if (!targetChild) throw new Error('lesson drop target child missing');
    const internalDragLeave = createEvent.dragLeave(target, { dataTransfer });
    Object.defineProperty(internalDragLeave, 'relatedTarget', { value: targetChild });
    fireEvent(target, internalDragLeave);
    expect(getComputedStyle(target).backgroundColor).not.toBe(restingBackground);
    fireEvent.dragLeave(target, { dataTransfer, relatedTarget: document.body });
    expect(getComputedStyle(target).backgroundColor).toBe(restingBackground);

    drag(handle, target);

    await waitFor(() => expect(sentContentOrder).toEqual(['ct2', 'ct1']));
    await waitFor(() => {
      const firstContent = screen.getAllByTestId(/^lesson-content-/)[0];
      if (!firstContent) throw new Error('lesson content missing');
      expect(firstContent).toHaveTextContent('Second lesson');
    });
    expect(updateCalls).toBe(1);

    const moveDown = screen.getByRole('button', {
      name: en.courses.moveContentDown({ name: 'Second lesson' }),
    });
    moveDown.focus();
    expect(moveDown).toHaveFocus();
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(sentContentOrder).toEqual(['ct1', 'ct2']));
  });

  it('rolls an optimistic lesson drag back when persistence fails', async () => {
    const chapters = [
      {
        id: 'ch1',
        name: 'Chapter',
        contents: [
          { id: 'ct1', name: 'First lesson', lessonId: 'lesson-1' },
          { id: 'ct2', name: 'Second lesson', lessonId: 'lesson-2' },
        ],
      },
    ];
    const modules = [courseModule({ chapters })];
    let modulesRequests = 0;
    let releaseRequest: () => void = () => undefined;
    const requestHeld = new Promise<void>((resolve) => {
      releaseRequest = () => resolve();
    });
    let releaseRefetch: () => void = () => undefined;
    const refetchHeld = new Promise<void>((resolve) => {
      releaseRefetch = () => resolve();
    });
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', async () => {
        modulesRequests += 1;
        if (modulesRequests > 1) await refetchHeld;
        return HttpResponse.json({ ok: true, data: { modules } });
      }),
      http.get('/api/lessons', () =>
        HttpResponse.json({
          ok: true,
          data: { lessons: [lesson(), lesson({ id: 'lesson-2', name: 'Second lesson' })] },
        }),
      ),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
      http.post('/api/modules/update', async () => {
        await requestHeld;
        return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'save failed' } });
      }),
    );

    await renderCoursesPanel('/panel/courses/course-1');

    await userEvent.click(await screen.findByRole('link', { name: 'Module One' }));
    drag(await screen.findByTestId('lesson-drag-handle-ct1'), screen.getByTestId('lesson-content-ct2'));

    await waitFor(() => {
      const firstContent = screen.getAllByTestId(/^lesson-content-/)[0];
      if (!firstContent) throw new Error('lesson content missing');
      expect(firstContent).toHaveTextContent('Second lesson');
    });

    releaseRequest();

    try {
      await waitFor(() => {
        const firstContent = screen.getAllByTestId(/^lesson-content-/)[0];
        if (!firstContent) throw new Error('lesson content missing');
        expect(firstContent).toHaveTextContent('First lesson');
      });
    } finally {
      releaseRefetch();
    }
  });

  it('rejects a lesson drop into another chapter', async () => {
    const chapters = [
      {
        id: 'ch1',
        name: 'First chapter',
        contents: [{ id: 'ct1', name: 'First lesson', lessonId: 'lesson-1' }],
      },
      {
        id: 'ch2',
        name: 'Second chapter',
        contents: [{ id: 'ct2', name: 'Second lesson', lessonId: 'lesson-2' }],
      },
    ];
    const modules = [courseModule({ chapters })];
    let updateCalls = 0;
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () =>
        HttpResponse.json({
          ok: true,
          data: { lessons: [lesson(), lesson({ id: 'lesson-2', name: 'Second lesson' })] },
        }),
      ),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
      http.post('/api/modules/update', () => {
        updateCalls += 1;
        return HttpResponse.json({ ok: true, data: { module: modules[0] } });
      }),
    );

    await renderCoursesPanel('/panel/courses/course-1');

    await userEvent.click(await screen.findByRole('link', { name: 'Module One' }));
    const handle = await screen.findByTestId('lesson-drag-handle-ct1');
    const target = screen.getByTestId('lesson-content-ct2');
    const dataTransfer = { dropEffect: 'none', effectAllowed: 'uninitialized', setData: () => undefined };
    fireEvent.dragStart(handle, { dataTransfer });
    const dragOverEvent = createEvent.dragOver(target, { dataTransfer });
    fireEvent(target, dragOverEvent);
    fireEvent.drop(target, { dataTransfer });

    expect(dragOverEvent.defaultPrevented).toBe(false);
    expect(updateCalls).toBe(0);
    expect(screen.getByTestId('lesson-content-ct1')).toHaveTextContent('First lesson');
    expect(target).toHaveTextContent('Second lesson');
  });

  it('detaches a module from the course', async () => {
    let modules = [courseModule({ id: 'module-1', title: 'Module One' })];
    let detached: { courseId: string; moduleId: string } | undefined;
    server.use(
      http.get('/api/courses', () =>
        HttpResponse.json({ ok: true, data: { courses: [course({ moduleOrder: ['module-1'] })] } }),
      ),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
      http.post('/api/modules/detach', async ({ request }) => {
        detached = detachModuleFromCourseInputSchema.parse(await request.json());
        const updated = courseModule({ id: 'module-1', title: 'Module One', courseIds: [] });
        modules = [updated];
        return HttpResponse.json({ ok: true, data: { module: updated } });
      }),
    );

    await renderCoursesPanel();

    await userEvent.click(await screen.findByRole('link', { name: en.courses.manage }));
    await userEvent.click(await screen.findByRole('link', { name: 'Module One' }));
    await userEvent.click(await screen.findByRole('button', { name: en.courses.detachModule }));
    await userEvent.click(await screen.findByTestId('module-detach-confirm'));

    await waitFor(() => expect(detached).toEqual({ courseId: 'course-1', moduleId: 'module-1' }));
    expect(await screen.findByText(en.courses.noModulesInCourse)).toBeInTheDocument();
  });

  it('confirms a populated chapter delete before mutating', async () => {
    const chapters = [
      { id: 'ch1', name: 'Getting started', contents: [{ id: 'ct1', name: 'Watch this', lessonId: 'lesson-1' }] },
    ];
    let modules = [courseModule({ chapters })];
    let savedChapters: { id: string }[] | undefined;
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () =>
        HttpResponse.json({ ok: true, data: { lessons: [lesson({ id: 'lesson-1', name: 'Intro lesson' })] } }),
      ),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [] } })),
      http.post('/api/modules/update', async ({ request }) => {
        const body = updateCourseModuleInputSchema.parse(await request.json());
        const current = modules[0];
        if (!current) return HttpResponse.json({ ok: false, error: { code: 'not_found', message: 'missing' } });
        savedChapters = body.chapters ?? current.chapters;
        const updated: CourseModule = { ...current, chapters: body.chapters ?? current.chapters };
        modules = [updated];
        return HttpResponse.json({ ok: true, data: { module: updated } });
      }),
    );

    await renderCoursesPanel();

    await userEvent.click(await screen.findByRole('link', { name: en.courses.manage }));
    await userEvent.click(await screen.findByRole('link', { name: 'Module One' }));
    await userEvent.click(await screen.findByRole('button', { name: en.courses.removeChapter }));

    expect(await screen.findByText(en.courses.removeChapterConfirmTitle)).toBeInTheDocument();
    expect(savedChapters).toBeUndefined();

    await userEvent.click(screen.getByTestId('chapter-delete-confirm'));

    await waitFor(() => expect(savedChapters).toEqual([]));
  });

  it('keeps unsaved course changes on Stay and saves before leaving through the navigation dialog', async () => {
    const saves = detailsSaves(course());
    await renderCoursesPanel('/panel/courses/course-1');
    const title = await screen.findByLabelText(en.courses.titleLabel);
    await userEvent.type(title, ' revised');
    await userEvent.click(screen.getByRole('link', { name: en.courses.allCourses }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: en.studioEditor.stay }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(title).toHaveValue('Launch Kit revised');
    expect(saves.inputs).toEqual([]);
    await userEvent.click(screen.getByRole('link', { name: en.courses.allCourses }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.studioEditor.saveAndLeave }));
    expect(await screen.findByRole('link', { name: en.courses.manage })).toBeInTheDocument();
    expect(saves.inputs).toEqual([{ id: 'course-1', name: 'Launch Kit revised' }]);
  });

  it.each([false, true])('does not navigate on a late lesson attachment after leaving: retry=%s', async (retry) => {
    let modules = [courseModule({ chapters: [{ id: 'ch1', name: 'First chapter', contents: [{ id: 'content-1', lessonId: 'lesson-1', name: 'Intro lesson' }] }] })];
    let attempts = 0;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [lesson()] } })),
      http.post('/api/lessons', () => HttpResponse.json({ ok: true, data: { lesson: lesson({ id: 'saved-lesson', name: 'New lesson' }) } })),
      http.post('/api/modules/update', async ({ request }) => {
        attempts += 1;
        const input = updateCourseModuleInputSchema.parse(await request.json());
        if (retry && attempts === 1) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Attachment failed' } }, { status: 500 });
        await held;
        modules = modules.map((module) => ({ ...module, chapters: input.chapters ?? module.chapters }));
        return HttpResponse.json({ ok: true, data: { module: modules[0] } });
      }),
    );
    const rendered = await renderCoursesPanel('/panel/courses/course-1?newLesson=module-1&chapter=ch1');
    await userEvent.type(await screen.findByLabelText(en.common.name), 'New lesson');
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.saveAttach }));
    if (retry) await userEvent.click(await screen.findByRole('button', { name: en.studioEditor.retryAttach }));
    await waitFor(() => expect(attempts).toBe(retry ? 2 : 1));
    await userEvent.click(screen.getByRole('link', { name: 'Intro lesson' }));
    await waitFor(() => expect(screen.getByLabelText(en.common.name)).toHaveValue('Intro lesson'));
    release();
    await waitFor(() => expect(rendered.queryClient.isMutating()).toBe(0));
    expect(rendered.router.state.location.searchStr).toContain('lesson=lesson-1');
    expect(screen.getByLabelText(en.common.name)).toHaveValue('Intro lesson');
  });

  it.each([false, true])('saves newer lesson drafts without repeating successful attachment, retry=%s', async (retry) => {
    let modules = [courseModule({ chapters: [{ id: 'ch1', name: 'First chapter', contents: [] }] })];
    let current = lesson({ id: 'saved-lesson', name: 'Submitted name' });
    let creates = 0;
    let attachments = 0;
    const updates: unknown[] = [];
    let rejectUpdate = true;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: creates > 0 ? [current] : [] } })),
      http.post('/api/lessons', async () => { creates += 1; await held; return HttpResponse.json({ ok: true, data: { lesson: current } }); }),
      http.post('/api/lessons/update', async ({ request }) => {
        const input = lessonUpdateInputSchema.parse(await request.json());
        updates.push(input);
        if (rejectUpdate) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Save failed' } }, { status: 500 });
        current = { ...current, name: input.name ?? current.name };
        return HttpResponse.json({ ok: true, data: { lesson: current } });
      }),
      http.post('/api/modules/update', async ({ request }) => {
        attachments += 1;
        const input = updateCourseModuleInputSchema.parse(await request.json());
        if (retry && attachments === 1) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Attachment failed' } }, { status: 500 });
        modules = modules.map((module) => ({ ...module, chapters: input.chapters ?? module.chapters }));
        return HttpResponse.json({ ok: true, data: { module: modules[0] } });
      }),
    );
    const { router } = await renderCoursesPanel('/panel/courses/course-1?newLesson=module-1&chapter=ch1');
    const name = await screen.findByLabelText(en.common.name);
    fireEvent.change(name, { target: { value: 'Submitted name' } });
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.saveAttach }));
    await waitFor(() => expect(creates).toBe(1));
    fireEvent.change(name, { target: { value: 'Newer name' } });
    release();
    const saveLabel = en.studioEditor.saveAttach;
    await waitFor(() => expect(attachments).toBe(1));
    await waitFor(() => expect(screen.getByRole('button', { name: saveLabel })).toBeEnabled());
    expect(screen.getByLabelText(en.common.name)).toHaveValue('Newer name');
    expect(screen.queryByRole('button', { name: en.studioEditor.leaveLibrary })).not.toBeInTheDocument();
    expect(screen.queryAllByRole('alert')).toHaveLength(retry ? 1 : 0);
    await userEvent.click(screen.getByRole('button', { name: saveLabel }));
    await waitFor(() => expect(updates).toEqual([{ id: current.id, name: 'Newer name', isPreview: false, contents: [], durationMinutes: null }]));
    await screen.findByText(en.errors.messageInternal);
    expect(router.state.location.searchStr).toContain('newLesson=module-1');
    expect(creates).toBe(1);
    expect(attachments).toBe(1);
    rejectUpdate = false;
    await userEvent.click(screen.getByRole('button', { name: saveLabel }));
    await waitFor(() => expect(router.state.location.searchStr).not.toContain('newLesson'));
    expect(updates).toHaveLength(2);
    expect(current.name).toBe('Newer name');
    expect(creates).toBe(1);
    expect(attachments).toBe(retry ? 2 : 1);
  });

  it('creates a lesson only on submit and retries attachment with the saved lesson id', async () => {
    let modules = [courseModule({ chapters: [{ id: 'ch1', name: 'First chapter', contents: [] }] })];
    let creates = 0;
    let attachments = 0;
    let lessonsHeld = Promise.resolve();
    let releaseLessons: () => void = () => undefined;
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', async () => { await lessonsHeld; return HttpResponse.json({ ok: true, data: { lessons: [] } }); }),
      http.post('/api/lessons', () => { creates += 1; return HttpResponse.json({ ok: true, data: { lesson: lesson({ id: 'saved-lesson', name: 'New library lesson' }) } }); }),
      http.post('/api/modules/update', async ({ request }) => {
        attachments += 1;
        const input = updateCourseModuleInputSchema.parse(await request.json());
        expect(input.chapters?.[0]?.contents[0]).toMatchObject({ lessonId: 'saved-lesson', name: 'New library lesson' });
        if (attachments === 1) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Attachment failed' } }, { status: 500 });
        modules = modules.map((module) => ({ ...module, chapters: input.chapters ?? module.chapters }));
        return HttpResponse.json({ ok: true, data: { module: modules[0] } });
      }),
    );
    await renderCoursesPanel('/panel/courses/course-1?newLesson=module-1&chapter=ch1');
    await userEvent.type(await screen.findByLabelText(en.common.name), 'New library lesson');
    expect(creates).toBe(0);
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.saveAttach }));
    const retry = await screen.findByRole('button', { name: en.studioEditor.retryAttach });
    expect(creates).toBe(1);
    expect(attachments).toBe(1);
    expect(screen.getByRole('button', { name: en.studioEditor.leaveLibrary })).toBeInTheDocument();
    lessonsHeld = new Promise<void>((resolve) => { releaseLessons = resolve; });
    await userEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('button', { name: en.lessons.saving })).toBeDisabled());
    expect(screen.queryByRole('button', { name: en.studioEditor.leaveLibrary })).not.toBeInTheDocument();
    expect(attachments).toBe(1);
    releaseLessons();
    expect(await screen.findByTestId('module-card')).toBeInTheDocument();
    expect(creates).toBe(1);
    expect(attachments).toBe(2);
  });

  it('names the cancelled shared-module warning after saving a new lesson and attaches it after Continue', async () => {
    let modules = [courseModule({ id: 'attach-warning-module', courseIds: ['course-1', 'course-2'], chapters: [{ id: 'ch1', name: 'First chapter', contents: [] }] })];
    let creates = 0;
    const attachments: unknown[] = [];
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course(), course({ id: 'course-2', name: 'Second course' })] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.post('/api/lessons', () => { creates += 1; return HttpResponse.json({ ok: true, data: { lesson: lesson({ id: 'warned-lesson', name: 'Warned lesson' }) } }); }),
      http.post('/api/modules/update', async ({ request }) => {
        const input = updateCourseModuleInputSchema.parse(await request.json());
        attachments.push(input);
        modules = modules.map((module) => ({ ...module, chapters: input.chapters ?? module.chapters }));
        return HttpResponse.json({ ok: true, data: { module: modules[0] } });
      }),
    );
    const { router } = await renderCoursesPanel('/panel/courses/course-1?newLesson=attach-warning-module&chapter=ch1');
    await userEvent.type(await screen.findByLabelText(en.common.name), 'Warned lesson');
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.saveAttach }));
    const warning = await screen.findByRole('dialog');
    expect(warning).toHaveTextContent('Second course');
    await userEvent.click(within(warning).getByRole('button', { name: en.common.cancel }));
    expect(await screen.findByRole('alert')).toHaveTextContent(en.studioEditor.attachFailed({ error: en.studioEditor.sharedEditCancelled }));
    expect(screen.queryByText(en.errors.messageUnknown, { exact: false })).not.toBeInTheDocument();
    expect(creates).toBe(1);
    expect(attachments).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.retryAttach }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.studioEditor.continue }));
    await waitFor(() => expect(router.state.location.searchStr).not.toContain('newLesson'));
    expect(creates).toBe(1);
    expect(attachments).toHaveLength(1);
    expect(modules[0]?.chapters[0]?.contents[0]).toMatchObject({ lessonId: 'warned-lesson', name: 'Warned lesson' });
  });

  it('says the lesson stayed in the library when its target chapter is gone and sends no module update', async () => {
    const remaining = courseModule({ chapters: [] });
    let attachments = 0;
    let dropChapter: () => void = () => undefined;
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course()] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [courseModule({ chapters: [{ id: 'ch1', name: 'First chapter', contents: [] }] })] } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.post('/api/lessons', () => { dropChapter(); return HttpResponse.json({ ok: true, data: { lesson: lesson({ id: 'orphan-lesson', name: 'Orphan lesson' }) } }); }),
      http.post('/api/modules/update', () => { attachments += 1; return HttpResponse.json({ ok: true, data: { module: remaining } }); }),
    );
    const { router, queryClient } = await renderCoursesPanel('/panel/courses/course-1?newLesson=module-1&chapter=ch1');
    dropChapter = () => { queryClient.setQueryData(actions.modules.queryKey, { modules: [remaining] }); };
    await userEvent.type(await screen.findByLabelText(en.common.name), 'Orphan lesson');
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.saveAttach }));
    expect(await screen.findByRole('alert')).toHaveTextContent(en.studioEditor.attachFailed({ error: en.courses.noChapters }));
    expect(attachments).toBe(0);
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.leaveLibrary }));
    await waitFor(() => expect(router.state.location.searchStr).not.toContain('newLesson'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(attachments).toBe(0);
  });

  it('warns once per shared module, preserves a cancelled chapter name and guards structural edits', async () => {
    let modules = [courseModule({ id: 'shared-warning-module', courseIds: ['course-1', 'course-2'] })];
    let changes = 0;
    server.use(
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [course(), course({ id: 'course-2', name: 'Second course' })] } })),
      http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules } })),
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.post('/api/modules/update', async ({ request }) => {
        changes += 1;
        const input = updateCourseModuleInputSchema.parse(await request.json());
        modules = modules.map((module) => ({ ...module, chapters: input.chapters ?? module.chapters }));
        return HttpResponse.json({ ok: true, data: { module: modules[0] } });
      }),
    );
    await renderCoursesPanel('/panel/courses/course-1?module=shared-warning-module');
    const name = await screen.findByLabelText(en.courses.newChapterName);
    await userEvent.type(name, 'First shared chapter');
    await userEvent.click(screen.getByRole('button', { name: en.courses.addChapter }));
    const warning = await screen.findByRole('dialog');
    expect(warning).toHaveTextContent('Second course');
    await userEvent.click(within(warning).getByRole('button', { name: en.common.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(name).toHaveValue('First shared chapter');
    expect(changes).toBe(0);
    await userEvent.click(screen.getByRole('button', { name: en.courses.addChapter }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.studioEditor.continue }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(name).toHaveValue(''));
    await userEvent.type(name, 'Second shared chapter');
    await userEvent.click(screen.getByRole('button', { name: en.courses.addChapter }));
    await waitFor(() => expect(changes).toBe(2));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

it('derives lesson usage from every matching chapter and unions all module course ids', () => {
  const chapter = { id: 'chapter', name: 'Chapter', contents: [{ id: 'a', name: 'A', lessonId: 'lesson-1' }, { id: 'b', name: 'B', lessonId: 'lesson-1' }] };
  const usage = lessonUsage('lesson-1', [
    courseModule({ courseIds: ['a', 'b'], chapters: [chapter, { ...chapter, id: 'second' }] }),
    courseModule({ id: 'other', courseIds: ['b', 'c'], chapters: [chapter] }),
    courseModule({ id: 'unused', courseIds: ['unused'], chapters: [] }),
  ]);
  expect(usage).toEqual({ courseIds: ['a', 'b', 'c'], chapters: 3 });
});

it('keeps focus during a pending reorder, blocks duplicate input and still ends a drag', async () => {
  const commit = vi.fn();
  const dragStart = vi.fn();
  const dragEnd = vi.fn();
  const PendingHandle = () => {
    const [pending, setPending] = useState(false);
    return <KeyboardReorderHandle name="Chapter" index={0} count={3} pending={pending} onCommit={(index) => { commit(index); setPending(true); }} testId="pending-reorder" onDragStart={dragStart} onDragEnd={dragEnd} />;
  };
  renderWithProviders(<PendingHandle />);
  const handle = screen.getByTestId('pending-reorder');
  handle.focus();
  await userEvent.keyboard(' {ArrowDown} ');
  expect(commit).toHaveBeenCalledExactlyOnceWith(1);
  expect(handle).toHaveAttribute('aria-disabled', 'true');
  expect(handle).toBeEnabled();
  expect(handle).toHaveFocus();
  await userEvent.keyboard(' {ArrowDown}{Enter}');
  await userEvent.click(handle);
  expect(handle).toHaveFocus();
  expect(commit).toHaveBeenCalledTimes(1);
  const start = createEvent.dragStart(handle, { cancelable: true });
  fireEvent(handle, start);
  expect(start.defaultPrevented).toBe(true);
  expect(dragStart).not.toHaveBeenCalled();
  fireEvent.dragEnd(handle);
  expect(dragEnd).toHaveBeenCalledOnce();
});

it('lifts, previews a bounded keyboard position, drops once and cancels without a mutation', async () => {
  const commit = vi.fn();
  renderWithProviders(<KeyboardReorderHandle name="Chapter" index={0} count={3} pending={false} onCommit={commit} testId="keyboard-reorder" />);
  const handle = screen.getByTestId('keyboard-reorder');
  handle.focus();
  await userEvent.keyboard(' {ArrowDown}{ArrowDown}{ArrowDown}');
  expect(commit).not.toHaveBeenCalled();
  expect(handle).toHaveAttribute('aria-pressed', 'true');
  await userEvent.keyboard(' ');
  expect(commit).toHaveBeenCalledExactlyOnceWith(2);
  expect(handle).toHaveFocus();
  await userEvent.keyboard(' {ArrowDown}{Escape}');
  expect(commit).toHaveBeenCalledTimes(1);
  expect(handle).toHaveAttribute('aria-pressed', 'false');
});
