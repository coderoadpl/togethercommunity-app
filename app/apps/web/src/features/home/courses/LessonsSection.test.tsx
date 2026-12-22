import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';

import { lessonUpdateInputSchema } from '#core/contract/index.js';
import {
  newCourseLessonSchema,
  type CourseLesson,
  type LessonBlock,
  type TenantSecretMasked,
} from '#core/domain/index.js';

import { en } from '../../../i18n/en.js';
import { stylesAt } from '../../../lib/stylesheet.js';
import { renderWithProviders } from '../../../test/render.js';
import { server } from '../../../test/server.js';
import { PanelLessonEditRoute } from '../panel-routes.js';
import { LessonCreatePage, LessonsSection } from './LessonsSection.js';

const renderLessonsAt = async (initialEntry = '/panel/lessons', secrets: TenantSecretMasked[] = []) => {
  server.use(http.get('/api/tenant-secrets', () => HttpResponse.json({ ok: true, data: { secrets, stripeMode: null, stripeWebhookUrl: 'https://studio.together.dev/api/stripe/webhook' } })));
  const rootRoute = createRootRoute();
  const listRoute = createRoute({ getParentRoute: () => rootRoute, path: '/panel/lessons', component: LessonsSection });
  const createRoutePage = createRoute({ getParentRoute: () => rootRoute, path: '/panel/lessons/new', component: LessonCreatePage });
  const editRoute = createRoute({ getParentRoute: () => rootRoute, path: '/panel/lessons/$lessonId', component: PanelLessonEditRoute });
  const router = createRouter({
    routeTree: rootRoute.addChildren([listRoute, createRoutePage, editRoute]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  await router.load();
  return { ...renderWithProviders(<RouterProvider router={router} />), router };
};

const referencesPayload = (courses: Array<{ courseId: string; courseName: string; publiclyVisible: boolean }>) => ({
  ok: true,
  data: {
    references: {
      lessonId: 'lesson-1',
      lessonName: 'Intro lesson',
      chapters: [],
      courses,
      products: [],
      progressCount: 0,
    },
  },
});

beforeEach(() => {
  server.use(
    http.get('/api/lessons/:lessonId/attachments', () =>
      HttpResponse.json({ ok: true, data: { attachments: [] } }),
    ),
    http.get('/api/lessons/references', () => HttpResponse.json(referencesPayload([]))),
    http.get('/api/modules', () => HttpResponse.json({ ok: true, data: { modules: [] } })),
  );
});

const privacyNoteScenarios: Array<{
  name: string;
  secrets: TenantSecretMasked[];
  showBunnyNote: boolean;
}> = [
  { name: 'without Bunny security', secrets: [], showBunnyNote: true },
  {
    name: 'with Bunny security',
    secrets: [
      {
        key: 'bunny.securityKey',
        maskedPreview: 'se••••ey',
        updatedAt: '2026-08-03T08:00:00.000Z',
      },
    ],
    showBunnyNote: false,
  },
];

describe('LessonsSection pagination', { timeout: 15000 }, () => {
  it('paginates the lesson pool and applies the type filter to the full set', async () => {
    const manyLessons: CourseLesson[] = Array.from({ length: 26 }, (_, index) => ({
      id: `lesson-${index}`,
      tenantId: 't1',
      name: `Lesson ${String(index).padStart(2, '0')}`,
      isPreview: false,
      contents: index === 0 ? [{ type: 'html', html: '<p>intro</p>' }] : [],
      legacyId: null,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    }));
    server.use(http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: manyLessons } })));

    await renderLessonsAt();
    await screen.findByText('Lesson 25');

    expect(screen.getAllByTestId('lesson-row')).toHaveLength(25);

    await userEvent.click(screen.getByRole('button', { name: en.pagination.nextPage }));
    expect(screen.getAllByTestId('lesson-row')).toHaveLength(1);
    expect(screen.getByText('Lesson 00')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('lessons-type-filter-html'));
    await waitFor(() => expect(screen.getAllByTestId('lesson-row')).toHaveLength(1));
    expect(screen.getByText('Lesson 00')).toBeInTheDocument();
    expect(screen.queryByTestId('lessons-pagination')).not.toBeInTheDocument();
  });
});

describe('LessonsSection blocks editor', { timeout: 15000 }, () => {
  it.each(['save', 'leave'])('validates duration without truncating on %s and permits clearing it', async (mode) => {
    const existing: CourseLesson = { id: 'lesson-1', tenantId: 't1', name: 'Intro lesson', isPreview: false, contents: [], durationMinutes: 12, legacyId: null, createdAt: '2026-07-12T10:00:00.000Z' };
    const requests: unknown[] = [];
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [existing] } })),
      http.post('/api/lessons/update', async ({ request }) => {
        const input = lessonUpdateInputSchema.parse(await request.json());
        requests.push(input);
        return HttpResponse.json({ ok: true, data: { lesson: existing } });
      }),
    );
    const { router } = await renderLessonsAt('/panel/lessons/lesson-1');
    const duration = await screen.findByLabelText(en.lessons.durationLabel);
    for (const value of ['1.5', '0', '-1']) {
      fireEvent.change(duration, { target: { value } });
      if (mode === 'leave' && screen.queryByRole('dialog') === null) void router.navigate({ to: '/panel/lessons' });
      await userEvent.click(await screen.findByRole('button', { name: mode === 'leave' ? en.studioEditor.saveAndLeave : en.studioEditor.save }));
      await screen.findByText(en.lessons.durationInvalid);
      expect(requests).toEqual([]);
      expect(router.state.location.pathname).toBe('/panel/lessons/lesson-1');
      if (mode === 'leave') {
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(screen.getByRole('alert')).toHaveTextContent(en.lessons.durationInvalid);
        await waitFor(() => expect(duration).toHaveFocus());
      }
    }
    fireEvent.change(duration, { target: { value: '' } });
    if (mode === 'leave') void router.navigate({ to: '/panel/lessons' });
    await userEvent.click(await screen.findByRole('button', { name: mode === 'leave' ? en.studioEditor.saveAndLeave : en.studioEditor.save }));
    await waitFor(() => expect(requests).toEqual([expect.objectContaining({ durationMinutes: null })]));
  });

  it.each(['empty name', 'failed update'])('cancels Save and leave after %s', async (failure) => {
    const existing: CourseLesson = { id: 'lesson-1', tenantId: 't1', name: 'Intro lesson', isPreview: false, contents: [], legacyId: null, createdAt: '2026-07-12T10:00:00.000Z' };
    let posts = 0;
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [existing] } })),
      http.post('/api/lessons/update', () => { posts += 1; return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Save failed' } }, { status: 500 }); }),
    );
    const { router } = await renderLessonsAt('/panel/lessons/lesson-1');
    const name = await screen.findByLabelText(en.common.name);
    fireEvent.change(name, { target: { value: failure === 'empty name' ? '' : 'Changed name' } });
    void router.navigate({ to: '/panel/lessons' });
    await userEvent.click(await screen.findByRole('button', { name: en.studioEditor.saveAndLeave }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe('/panel/lessons/lesson-1');
    expect(name).toHaveValue(failure === 'empty name' ? '' : 'Changed name');
    expect(posts).toBe(failure === 'empty name' ? 0 : 1);
    if (failure === 'empty name') {
      await waitFor(() => expect(name).toHaveFocus());
      expect(screen.getByRole('alert')).toHaveTextContent(en.common.requiredField);
    } else expect(screen.getByRole('alert')).toBeVisible();
  });

  it.each([
    { mode: 'save', rejected: false }, { mode: 'save', rejected: true },
    { mode: 'leave', rejected: false }, { mode: 'leave', rejected: true },
  ])('updates edits made during creation before $mode, rejected=$rejected', async ({ mode, rejected }) => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let creates = 0;
    let current: CourseLesson = { id: 'created-lesson', tenantId: 't1', name: 'Submitted name', isPreview: false, contents: [], legacyId: null, createdAt: '2026-07-12T10:00:00.000Z' };
    const updates: unknown[] = [];
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: creates > 0 ? [current] : [] } })),
      http.post('/api/lessons', async () => { creates += 1; await held; return HttpResponse.json({ ok: true, data: { lesson: current } }); }),
      http.post('/api/lessons/update', async ({ request }) => {
        const input = lessonUpdateInputSchema.parse(await request.json());
        updates.push(input);
        if (rejected) return HttpResponse.json({ ok: false, error: { code: 'internal', message: 'Save failed' } }, { status: 500 });
        current = { ...current, name: input.name ?? current.name };
        return HttpResponse.json({ ok: true, data: { lesson: current } });
      }),
    );
    const { router } = await renderLessonsAt('/panel/lessons/new');
    const name = await screen.findByLabelText(en.common.name);
    fireEvent.change(name, { target: { value: 'Submitted name' } });
    await userEvent.click(screen.getByRole('button', { name: en.lessons.createLesson }));
    await waitFor(() => expect(creates).toBe(1));
    fireEvent.change(name, { target: { value: 'Newer name' } });
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: en.lessons.createLesson })).toBeEnabled());
    expect(router.state.location.pathname).toBe('/panel/lessons/new');
    if (mode === 'leave') void router.navigate({ to: '/panel/lessons' });
    await userEvent.click(await screen.findByRole('button', { name: mode === 'leave' ? en.studioEditor.saveAndLeave : en.lessons.createLesson }));
    await waitFor(() => expect(updates).toEqual([{ id: current.id, name: 'Newer name', isPreview: false, contents: [], durationMinutes: null }]));
    expect(creates).toBe(1);
    if (rejected) {
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(router.state.location.pathname).toBe('/panel/lessons/new');
      expect(name).toHaveValue('Newer name');
      expect(screen.getByRole('alert')).toBeVisible();
    } else await waitFor(() => expect(router.state.location.pathname).toBe(mode === 'leave' ? '/panel/lessons' : '/panel/lessons/created-lesson'));
  });

  it('uploads an attachment directly to storage and completes the lesson record', async () => {
    const lesson: CourseLesson = {
      id: 'lesson-1',
      tenantId: 't1',
      name: 'Attachment lesson',
      isPreview: false,
      contents: [],
      legacyId: null,
      createdAt: '2026-07-12T10:00:00.000Z',
    };
    const readyAttachment = {
      id: 'attachment-1',
      lessonId: lesson.id,
      fileName: 'worksheet.pdf',
      contentType: 'application/pdf',
      sizeBytes: 7,
      status: 'ready' as const,
      createdAt: '2026-08-03T12:00:00.000Z',
      downloadPath: '/api/student/lessons/lesson-1/attachments/attachment-1/download',
    };
    let completed = false;
    let directUploadCalled = false;
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [lesson] } })),
      http.get('/api/lessons/:lessonId/attachments', () =>
        HttpResponse.json({
          ok: true,
          data: { attachments: completed ? [readyAttachment] : [] },
        }),
      ),
      http.post('/api/lessons/:lessonId/attachments/upload', () =>
        HttpResponse.json({
          ok: true,
          data: {
            attachment: {
              id: 'attachment-1',
              lessonId: lesson.id,
              fileName: 'worksheet.pdf',
              contentType: 'application/pdf',
              sizeBytes: 7,
              status: 'pending',
              createdAt: '2026-08-03T12:00:00.000Z',
            },
            upload: {
              url: 'https://storage.example.test/upload/attachment-1',
              headers: { 'content-type': 'application/pdf' },
              expiresAt: '2026-08-03T12:15:00.000Z',
            },
          },
        }),
      ),
      http.put('https://storage.example.test/upload/attachment-1', () => {
        directUploadCalled = true;
        return new HttpResponse(null, { status: 200 });
      }),
      http.post('/api/lessons/:lessonId/attachments/:attachmentId/complete', () => {
        completed = true;
        return HttpResponse.json({ ok: true, data: { attachment: readyAttachment } });
      }),
    );

    await renderLessonsAt('/panel/lessons/lesson-1');
    const input = await screen.findByLabelText(en.lessons.attachmentFileInput);
    await userEvent.upload(input, new File(['content'], 'worksheet.pdf', { type: 'application/pdf' }));

    await waitFor(() => expect(directUploadCalled).toBe(true));
    expect(await screen.findByText('worksheet.pdf')).toBeInTheDocument();
    expect(completed).toBe(true);
  });

  it('confirms before deleting an attachment', async () => {
    const lesson: CourseLesson = {
      id: 'lesson-1',
      tenantId: 't1',
      name: 'Attachment lesson',
      isPreview: false,
      contents: [],
      legacyId: null,
      createdAt: '2026-07-12T10:00:00.000Z',
    };
    const attachment = {
      id: 'attachment-1',
      lessonId: lesson.id,
      fileName: 'worksheet.pdf',
      contentType: 'application/pdf',
      sizeBytes: 7,
      status: 'ready' as const,
      createdAt: '2026-08-03T12:00:00.000Z',
      downloadPath: '/api/student/lessons/lesson-1/attachments/attachment-1/download',
    };
    let attachments = [attachment];
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [lesson] } })),
      http.get('/api/lessons/:lessonId/attachments', () =>
        HttpResponse.json({ ok: true, data: { attachments } }),
      ),
      http.delete('/api/lessons/:lessonId/attachments/:attachmentId', ({ params }) => {
        const attachmentId = String(params['attachmentId']);
        attachments = attachments.filter((candidate) => candidate.id !== attachmentId);
        return HttpResponse.json({ ok: true, data: { deleted: true } });
      }),
    );

    await renderLessonsAt('/panel/lessons/lesson-1');
    await userEvent.click(await screen.findByRole('button', { name: en.lessons.deleteAttachment({ name: attachment.fileName }) }));

    expect(await screen.findByText(en.lessons.deleteAttachmentConfirmTitle)).toBeInTheDocument();
    expect(screen.getByText(en.lessons.deleteAttachmentConfirmBody({ name: attachment.fileName }))).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('lesson-attachment-delete-confirm'));

    await waitFor(() => expect(screen.queryByText(attachment.fileName)).not.toBeInTheDocument());
  });

  it('adds a video block, reorders it and creates the lesson', async () => {
    const user = userEvent.setup();
    let lessons: CourseLesson[] = [];
    let submitted: LessonBlock[] = [];

    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons } })),
      http.post('/api/lessons', async ({ request }) => {
        const body = newCourseLessonSchema.parse(await request.json());
        submitted = body.contents;
        const created: CourseLesson = {
          id: 'lesson-new',
          tenantId: 't1',
          name: body.name,
          isPreview: body.isPreview,
          contents: body.contents,
          legacyId: null,
          createdAt: '2026-07-12T10:00:00.000Z',
        };
        lessons = [created];
        return HttpResponse.json({ ok: true, data: { lesson: created } });
      }),
    );

    await renderLessonsAt('/panel/lessons/new');

    await userEvent.type(await screen.findByLabelText(en.common.name), 'Reordered Lesson');

    await userEvent.click(screen.getByRole('button', { name: en.lessons.addBlock }));
    await userEvent.type(await screen.findByLabelText(en.lessons.storageKeyLabel), 'videos/intro.mp4');
    await userEvent.type(screen.getByLabelText(en.lessons.streamVideoIdLabel), 'vid-1');

    await userEvent.click(screen.getByRole('combobox'));
    await userEvent.click(await screen.findByRole('option', { name: en.lessons.typeEmbed }));
    await userEvent.click(screen.getByRole('button', { name: en.lessons.addBlock }));
    const embedUrlInput = await screen.findByLabelText(en.lessons.embedUrlLabel);
    await user.click(embedUrlInput);
    await user.paste('https://www.youtube.com/watch?v=dQw4w9WgXcQ');

    expect(screen.getAllByTestId('block-type').map((node) => node.textContent)).toEqual([
      en.lessons.typeVideo,
      en.lessons.typeEmbed,
    ]);

    await userEvent.click(screen.getByRole('button', { name: en.lessons.moveUp({ index: 1 }) }));

    expect(screen.getAllByTestId('block-type').map((node) => node.textContent)).toEqual([
      en.lessons.typeEmbed,
      en.lessons.typeVideo,
    ]);

    await userEvent.click(screen.getByRole('button', { name: en.lessons.createLesson }));

    await waitFor(() => {
      expect(submitted.map((block) => block.type)).toEqual(['embed', 'video']);
    });
    expect(submitted[0]).toEqual({
      type: 'embed',
      embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    });
    expect(await screen.findByText('Reordered Lesson')).toBeInTheDocument();
  });

  it('blocks the free preview switch on a new lesson, which no course references yet', async () => {
    let submittedPreview: boolean | undefined;
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.post('/api/lessons', async ({ request }) => {
        const body = newCourseLessonSchema.parse(await request.json());
        submittedPreview = body.isPreview;
        const created: CourseLesson = {
          id: 'lesson-preview',
          tenantId: 't1',
          name: body.name,
          isPreview: body.isPreview,
          contents: body.contents,
          legacyId: null,
          createdAt: '2026-07-12T10:00:00.000Z',
        };
        return HttpResponse.json({ ok: true, data: { lesson: created } });
      }),
    );

    await renderLessonsAt('/panel/lessons/new');

    fireEvent.change(await screen.findByLabelText(en.common.name), { target: { value: 'Preview' } });
    expect(screen.getByRole('switch', { name: en.lessons.previewLabel })).toBeDisabled();
    expect(screen.getByText(en.lessons.previewNeedsPublicCourseHint)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: en.lessons.createLesson }));

    await waitFor(() => expect(submittedPreview).toBe(false));
  });

  it('unblocks the free preview switch once a publicly visible course references the lesson', async () => {
    const existing: CourseLesson = {
      id: 'lesson-1',
      tenantId: 't1',
      name: 'Intro lesson',
      isPreview: false,
      contents: [],
      legacyId: null,
      createdAt: '2026-07-12T10:00:00.000Z',
    };
    let submittedPreview: boolean | undefined;
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [existing] } })),
      http.get('/api/lessons/references', () =>
        HttpResponse.json(referencesPayload([{ courseId: 'c1', courseName: 'Launch Kit', publiclyVisible: true }])),
      ),
      http.post('/api/lessons/update', async ({ request }) => {
        const body = lessonUpdateInputSchema.parse(await request.json());
        submittedPreview = body.isPreview;
        return HttpResponse.json({
          ok: true,
          data: { lesson: { ...existing, isPreview: body.isPreview ?? existing.isPreview } },
        });
      }),
    );

    await renderLessonsAt('/panel/lessons/lesson-1');

    const preview = await screen.findByRole('switch', { name: en.lessons.previewLabel });
    await waitFor(() => expect(preview).toBeEnabled());
    expect(screen.getByText(en.lessons.previewHelper)).toBeInTheDocument();
    await userEvent.click(preview);
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));

    await waitFor(() => expect(submittedPreview).toBe(true));
  });

  it('keeps the free preview switch blocked when every referencing course stays private', async () => {
    const existing: CourseLesson = {
      id: 'lesson-1',
      tenantId: 't1',
      name: 'Intro lesson',
      isPreview: false,
      contents: [],
      legacyId: null,
      createdAt: '2026-07-12T10:00:00.000Z',
    };
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [existing] } })),
      http.get('/api/lessons/references', () =>
        HttpResponse.json(referencesPayload([{ courseId: 'c1', courseName: 'Launch Kit', publiclyVisible: false }])),
      ),
    );

    await renderLessonsAt('/panel/lessons/lesson-1');

    expect(await screen.findByRole('switch', { name: en.lessons.previewLabel })).toBeDisabled();
    expect(screen.getByText(en.lessons.previewNeedsPublicCourseHint)).toBeInTheDocument();
  });

  it('preloads and updates the free preview setting for an existing lesson', async () => {
    const existing: CourseLesson = {
      id: 'lesson-preview',
      tenantId: 't1',
      name: 'Preview lesson',
      isPreview: true,
      contents: [],
      legacyId: null,
      createdAt: '2026-07-12T10:00:00.000Z',
    };
    let submittedPreview: boolean | undefined;
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [existing] } })),
      http.post('/api/lessons/update', async ({ request }) => {
        const body = lessonUpdateInputSchema.parse(await request.json());
        submittedPreview = body.isPreview;
        return HttpResponse.json({
          ok: true,
          data: { lesson: { ...existing, isPreview: body.isPreview ?? existing.isPreview } },
        });
      }),
    );

    await renderLessonsAt('/panel/lessons/lesson-preview');

    const preview = await screen.findByRole('switch', { name: en.lessons.previewLabel });
    expect(preview).toBeChecked();
    expect(preview).toBeEnabled();
    await userEvent.click(preview);
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));

    await waitFor(() => expect(submittedPreview).toBe(false));
  });

  it('warns before the first edit of a lesson used in several courses, sends nothing on cancel and saves after Continue', async () => {
    const existing: CourseLesson = {
      id: 'lesson-shared-warning',
      tenantId: 't1',
      name: 'Shared lesson',
      isPreview: false,
      contents: [],
      legacyId: null,
      createdAt: '2026-07-12T10:00:00.000Z',
    };
    const updates: unknown[] = [];
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [existing] } })),
      http.get('/api/courses', () => HttpResponse.json({ ok: true, data: { courses: [] } })),
      http.get('/api/lessons/references', () => HttpResponse.json(referencesPayload([
        { courseId: 'course-1', courseName: 'First course', publiclyVisible: false },
        { courseId: 'course-2', courseName: 'Second course', publiclyVisible: false },
      ]))),
      http.post('/api/lessons/update', async ({ request }) => {
        const body = lessonUpdateInputSchema.parse(await request.json());
        updates.push(body);
        return HttpResponse.json({ ok: true, data: { lesson: { ...existing, name: body.name ?? existing.name } } });
      }),
    );

    await renderLessonsAt('/panel/lessons/lesson-shared-warning');

    const name = await screen.findByLabelText(en.common.name);
    await waitFor(() => expect(name).toHaveValue('Shared lesson'));
    fireEvent.change(name, { target: { value: 'Renamed shared lesson' } });
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    const warning = await screen.findByRole('dialog');
    expect(warning).toHaveTextContent(en.studioEditor.shared({ count: 2 }));
    await userEvent.click(within(warning).getByRole('button', { name: en.common.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(updates).toEqual([]);
    expect(name).toHaveValue('Renamed shared lesson');
    await userEvent.click(screen.getByRole('button', { name: en.studioEditor.save }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en.studioEditor.continue }));
    await waitFor(() => expect(updates).toHaveLength(1));
    expect(updates[0]).toMatchObject({ id: 'lesson-shared-warning', name: 'Renamed shared lesson' });
  });

  it('rejects malformed provider URLs with specific inline and submit messages', async () => {
    server.use(http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })));

    await renderLessonsAt('/panel/lessons/new');

    fireEvent.change(await screen.findByLabelText(en.common.name), { target: { value: 'Provider validation' } });
    fireEvent.mouseDown(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: en.lessons.typeEmbed }));
    fireEvent.click(screen.getByRole('button', { name: en.lessons.addBlock }));
    const embedUrlInput = await screen.findByLabelText(en.lessons.embedUrlLabel);

    fireEvent.change(embedUrlInput, { target: { value: 'https://youtube.com/watch?v=bad' } });
    expect(screen.getByText(en.lessons.embedInvalidYoutubeUrl)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: en.lessons.createLesson }));
    expect(screen.getByRole('alert')).toHaveTextContent(en.lessons.embedInvalidYoutubeUrl);

    fireEvent.change(embedUrlInput, { target: { value: 'https://player.vimeo.com/video/not-a-number' } });
    expect(screen.getByText(en.lessons.embedInvalidVimeoUrl)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: en.lessons.createLesson }));
    expect(screen.getByRole('alert')).toHaveTextContent(en.lessons.embedInvalidVimeoUrl);
  });

  it.each(privacyNoteScenarios)('renders inline previews and applicable privacy notes $name', async ({ secrets, showBunnyNote }) => {
    const lesson: CourseLesson = {
      id: 'provider-lesson',
      tenantId: 't1',
      name: 'Provider lesson',
      isPreview: false,
      contents: [
        { type: 'video', storageKey: 'video-1', streamVideoId: 'video-1' },
        { type: 'embed', embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ' },
        { type: 'embed', embedUrl: 'https://player.vimeo.com/video/76979871' },
      ],
      legacyId: null,
      createdAt: '2026-08-03T08:00:00.000Z',
    };
    server.use(http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [lesson] } })));

    await renderLessonsAt('/panel/lessons/provider-lesson', secrets);

    const expectedNotes = [
      ...(showBunnyNote ? [en.integrations.bunnySecurityHint] : []),
      en.lessons.youtubePrivacyNote,
      en.lessons.vimeoPrivacyNote,
    ];
    await waitFor(() => {
      expect(screen.getAllByRole('note').map((note) => note.textContent)).toEqual(expectedNotes);
    });
    expect(screen.getAllByTestId('embed-preview').map((preview) => preview.getAttribute('src'))).toEqual([
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
      'https://player.vimeo.com/video/76979871',
    ]);
  });

  it('fills the video ids from the Bunny Stream picker', async () => {
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.get('/api/integrations/bunny/videos', () =>
        HttpResponse.json({
          ok: true,
          data: {
            page: {
              libraryId: 'lib-9',
              videos: [
                { id: 'guid-1', title: 'Intro video', lengthSeconds: 95, uploadedAt: '2026-07-01T10:00:00.000Z' },
              ],
              totalItems: 1,
              page: 1,
              pageSize: 24,
            },
          },
        }),
      ),
    );

    await renderLessonsAt('/panel/lessons/new');

    await userEvent.click(screen.getByRole('button', { name: en.lessons.addBlock }));
    await userEvent.click(await screen.findByTestId('block-0-bunny-picker'));
    await userEvent.click(await screen.findByTestId('bunny-picker-video'));

    expect(screen.getByLabelText(en.lessons.streamVideoIdLabel)).toHaveValue('guid-1');
    expect(screen.getByLabelText(en.lessons.streamLibraryIdLabel)).toHaveValue('lib-9');
    expect(screen.getByLabelText(en.lessons.storageKeyLabel)).toHaveValue('guid-1');
  });

  it('keeps manual fields and shows a settings hint when Bunny Stream is not configured', async () => {
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.get('/api/integrations/bunny/videos', () =>
        HttpResponse.json(
          {
            ok: false,
            error: { code: 'integration_not_configured', message: 'Save a Bunny Stream API key first' },
          },
          { status: 412 },
        ),
      ),
    );

    await renderLessonsAt('/panel/lessons/new');

    await userEvent.click(screen.getByRole('button', { name: en.lessons.addBlock }));
    await userEvent.click(await screen.findByTestId('block-0-bunny-picker'));

    expect(await screen.findByTestId('bunny-picker-not-configured')).toHaveTextContent(
      en.lessons.videoPickerNotConfigured,
    );
    expect(screen.getByRole('link', { name: en.lessons.videoPickerOpenIntegrations })).toHaveAttribute(
      'href',
      '/panel/integrations#video',
    );

    await userEvent.click(screen.getByRole('button', { name: en.common.cancel }));
    expect(screen.getByLabelText(en.lessons.storageKeyLabel)).toBeInTheDocument();
    expect(screen.getByLabelText(en.lessons.streamVideoIdLabel)).toBeInTheDocument();
  });

  it('inserts markup via the toolbar and renders a sanitized live preview', async () => {
    const user = userEvent.setup();
    server.use(http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })));

    const { container } = await renderLessonsAt('/panel/lessons/new');

    await userEvent.click(screen.getByRole('combobox'));
    await userEvent.click(await screen.findByRole('option', { name: en.lessons.typeHtml }));
    await userEvent.click(screen.getByRole('button', { name: en.lessons.addBlock }));

    const initialEditor = screen.getByRole('textbox', { name: en.lessons.htmlLabel });
    expect(initialEditor).toHaveAttribute('id', 'block-0-html');
    expect(container.querySelectorAll('#block-0-html')).toHaveLength(1);
    await user.click(screen.getByRole('tab', { name: en.studioEditor.source }));
    const source = await screen.findByLabelText(en.lessons.htmlLabel);
    expect(source).toHaveAttribute('id', 'block-0-html');
    expect(container.querySelectorAll('#block-0-html')).toHaveLength(1);
    await user.click(source);
    await user.paste('<p>Safe body</p><script>window.__xss=1</script>');
    expect(source).toHaveValue('<p>Safe body</p><script>window.__xss=1</script>');
    await user.click(screen.getByRole('tab', { name: en.studioEditor.edit }));
    const editor = screen.getByRole('textbox', { name: en.lessons.htmlLabel });
    expect(editor).toHaveAttribute('id', 'block-0-html');
    expect(container.querySelectorAll('#block-0-html')).toHaveLength(1);
    expect(editor).toHaveTextContent('Safe body');
    expect(editor.querySelector('script')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: en.htmlEditor.toolbarBold }));
    expect(editor.querySelector('strong')).toHaveTextContent(en.htmlEditor.placeholderBold);

    await userEvent.click(screen.getByRole('tab', { name: en.studioEditor.preview }));

    const preview = await screen.findByTestId('html-preview');
    expect(container.querySelectorAll('#block-0-html')).toHaveLength(0);
    expect(preview).toHaveTextContent('Safe body');
    expect(preview).toHaveTextContent(en.htmlEditor.placeholderBold);
    expect(container.querySelector('[data-testid="html-preview"] script')).toBeNull();
    expect(screen.queryByText('window.__xss=1')).not.toBeInTheDocument();
  });

  it('previews a link block only once its URL passes the block schema', async () => {
    const user = userEvent.setup();
    server.use(http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })));

    await renderLessonsAt('/panel/lessons/new');

    await userEvent.click(screen.getByRole('combobox'));
    await userEvent.click(await screen.findByRole('option', { name: 'Link' }));
    await userEvent.click(screen.getByRole('button', { name: en.lessons.addBlock }));

    const urlField = await screen.findByLabelText(en.lessons.linkUrlLabel);
    expect(urlField).toHaveAccessibleName(en.lessons.linkUrlLabel);
    expect(urlField).not.toHaveAccessibleDescription(en.lessons.technicalFieldHint({ field: 'url' }));

    await user.click(urlField);
    await user.paste('javascript:alert(1)');
    expect(screen.queryByTestId('lesson-links')).not.toBeInTheDocument();

    await user.clear(urlField);
    await user.paste('https://github.com/acme-courses/task-1');
    expect(await screen.findByTestId('lesson-links')).toBeInTheDocument();
    expect(screen.getByText(en.lessons.blockPreviewLabel)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /github\.com/ })).toHaveAttribute(
      'href',
      'https://github.com/acme-courses/task-1',
    );
  });

  it('shows the sandbox preview in full as soon as the block editor holds one', async () => {
    const user = userEvent.setup();
    server.use(http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })));

    await renderLessonsAt('/panel/lessons/new');

    await userEvent.click(screen.getByRole('combobox'));
    await userEvent.click(await screen.findByRole('option', { name: 'Link' }));
    await userEvent.click(screen.getByRole('button', { name: en.lessons.addBlock }));

    await user.click(await screen.findByLabelText(en.lessons.linkUrlLabel));
    await user.paste('https://codesandbox.io/s/abc123');
    await userEvent.type(await screen.findByLabelText(en.lessons.linkDescriptionLabel), 'Assignment');

    const sandbox = await screen.findByTestId('lesson-sandbox');
    expect(sandbox).toHaveAttribute('src', 'https://codesandbox.io/embed/abc123');
    expect(screen.queryByTestId('lesson-sandbox-caption')).not.toBeInTheDocument();
    expect(stylesAt(sandbox.parentElement?.parentElement, 375)).toMatchObject({
      'margin-left': '0px',
      'margin-right': '0px',
    });
  });

  it('submits the collapsed flag from the embed block checkbox and collapses the preview', async () => {
    const user = userEvent.setup();
    let submitted: LessonBlock[] = [];
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [] } })),
      http.post('/api/lessons', async ({ request }) => {
        const body = newCourseLessonSchema.parse(await request.json());
        submitted = body.contents;
        return HttpResponse.json({
          ok: true,
          data: {
            lesson: {
              id: 'lesson-new',
              tenantId: 't1',
              name: body.name,
              isPreview: body.isPreview,
              contents: body.contents,
              legacyId: null,
              createdAt: '2026-07-12T10:00:00.000Z',
            },
          },
        });
      }),
    );

    await renderLessonsAt('/panel/lessons/new');

    await userEvent.type(await screen.findByLabelText(en.common.name), 'Dialogs');
    await userEvent.click(screen.getByRole('combobox'));
    await userEvent.click(await screen.findByRole('option', { name: en.lessons.typeEmbed }));
    await userEvent.click(screen.getByRole('button', { name: en.lessons.addBlock }));
    await user.click(await screen.findByLabelText(en.lessons.embedUrlLabel));
    await user.paste('https://codesandbox.io/s/alert-demo');

    expect(await screen.findByTestId('lesson-sandbox')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('checkbox', { name: en.lessons.embedCollapsedLabel }));

    await waitFor(() => {
      expect(screen.queryByTestId('lesson-sandbox')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('lesson-embed-collapsed-warning')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: en.lessons.createLesson }));

    await waitFor(() => {
      expect(submitted).toEqual([
        { type: 'embed', embedUrl: 'https://codesandbox.io/s/alert-demo', collapsed: true },
      ]);
    });
  });

  it('filters lessons by name and by content type', async () => {
    const lessons: CourseLesson[] = [
      {
        id: 'l1',
        tenantId: 't1',
        name: 'Video intro',
        isPreview: false,
        contents: [{ type: 'video', storageKey: 'videos/a.mp4', streamVideoId: 'vid-1' }],
        legacyId: null,
        createdAt: '2026-07-10T10:00:00.000Z',
      },
      {
        id: 'l2',
        tenantId: 't1',
        name: 'Reading list',
        isPreview: false,
        contents: [{ type: 'html', html: '<p>Read me</p>' }],
        legacyId: null,
        createdAt: '2026-07-11T10:00:00.000Z',
      },
    ];
    server.use(http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons } })));

    await renderLessonsAt();
    await screen.findByText('Video intro');

    expect(screen.getAllByTestId('lesson-row').map((node) => node.textContent)).toEqual([
      expect.stringContaining('Reading list'),
      expect.stringContaining('Video intro'),
    ]);

    await userEvent.click(screen.getByTestId('lessons-type-filter-html'));
    await waitFor(() => expect(screen.getAllByTestId('lesson-row')).toHaveLength(1));
    expect(screen.getByText('Reading list')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('lessons-type-filter-all'));
    await userEvent.type(screen.getByTestId('lessons-search'), 'video');
    await waitFor(() => expect(screen.getAllByTestId('lesson-row')).toHaveLength(1));
    expect(screen.getByText('Video intro')).toBeInTheDocument();

    await userEvent.type(screen.getByTestId('lessons-search'), ' nothing-matches');
    expect(await screen.findByText(en.lessons.noMatches)).toBeInTheDocument();
  });

  it('shows what references a lesson and deletes it after confirmation', async () => {
    let lessons: CourseLesson[] = [
      {
        id: 'lesson-1',
        tenantId: 't1',
        name: 'Intro lesson',
        isPreview: false,
        contents: [],
        legacyId: null,
        createdAt: '2026-07-12T10:00:00.000Z',
      },
    ];
    let deleted = false;

    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons } })),
      http.get('/api/lessons/references', () =>
        HttpResponse.json({
          ok: true,
          data: {
            references: {
              lessonId: 'lesson-1',
              lessonName: 'Intro lesson',
              chapters: [
                {
                  moduleId: 'm1',
                  moduleName: 'Module',
                  chapterId: 'ch1',
                  chapterName: 'Chapter',
                  contentId: 'ct1',
                  contentName: 'Intro',
                },
              ],
              courses: [{ courseId: 'c1', courseName: 'Course', publiclyVisible: false }],
              products: [{ productId: 'p1', productTitle: 'Bundle' }],
              progressCount: 2,
            },
          },
        }),
      ),
      http.delete('/api/lessons/:lessonId', () => {
        deleted = true;
        lessons = [];
        return HttpResponse.json({
          ok: true,
          data: {
            references: {
              lessonId: 'lesson-1',
              lessonName: 'Intro lesson',
              chapters: [],
              courses: [],
              products: [],
              progressCount: 2,
            },
          },
        });
      }),
    );

    await renderLessonsAt();

    await userEvent.click(await screen.findByRole('button', { name: en.common.rowActions({ name: 'Intro lesson' }) }));
    await userEvent.click(await screen.findByRole('menuitem', { name: en.lessons.delete }));

    expect(await screen.findByText(en.lessons.deleteReferencesChapters({ count: 1 }))).toBeInTheDocument();
    expect(screen.getByText(en.lessons.deleteReferencesProducts({ count: 1 }))).toBeInTheDocument();
    expect(screen.getByText(en.lessons.deleteReferencesProgress({ count: 2 }))).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: en.lessons.deleteConfirm }));

    await waitFor(() => expect(deleted).toBe(true));
    expect(await screen.findByText(en.lessons.empty)).toBeInTheDocument();
  });
});
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';

describe('current lesson edition', () => {
  const lesson: CourseLesson = {
    id: 'lesson-1', tenantId: 't1', name: 'Intro lesson', isPreview: false,
    contents: [{ type: 'html', html: '<p>Current content</p>' }], legacyId: null,
    createdAt: '2026-10-01T00:00:00.000Z',
  };
  const edition = { versionId: 'version-1', number: '2.10', note: 'Updated examples', markedAt: lesson.createdAt };
  const version = {
    id: 'version-1', entityKind: 'course_lesson', entityId: lesson.id, ordinal: 1,
    schemaVersion: 7, createdAt: lesson.createdAt, createdBy: 'user-creator',
    createdByDisplayName: 'Ada Creator', subjectKind: 'lesson', subjectName: lesson.name,
  };

  it('loads the current edition and refreshes its controls after unmarking and marking', async () => {
    let marked = true;
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [lesson] } })),
      http.get('/api/courses/history', () => HttpResponse.json({
        ok: true, data: { versions: [{ ...version, edition: marked ? edition : null }] },
      })),
      http.get('/api/courses/history/version', () => HttpResponse.json({
        ok: true, data: {
          version: { ...version, edition, currentSchemaVersion: 7, payload: lesson },
          preview: { fields: [] }, current: { fields: [] }, changedFields: [],
        },
      })),
      http.post('/api/courses/history/edition/unmark', async ({ request }) => {
        expect(await request.json()).toEqual({ lessonId: lesson.id, number: edition.number });
        marked = false;
        return HttpResponse.json({ ok: true, data: { removed: true } });
      }),
      http.post('/api/courses/history/edition/mark', async ({ request }) => {
        expect(await request.json()).toEqual({ lessonId: lesson.id, edition: { number: edition.number } });
        marked = true;
        return HttpResponse.json({ ok: true, data: { edition } });
      }),
    );
    await renderLessonsAt('/panel/lessons/lesson-1');
    await waitFor(() => expect(screen.getByRole('textbox', { name: en.courses.editionNumber })).toHaveValue('2.10'));
    expect(screen.getByRole('textbox', { name: en.courses.editionNote })).toHaveValue(edition.note);
    await userEvent.click(screen.getByRole('button', { name: en.courses.editionUnmark }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: en.courses.editionNumber })).toHaveValue(''));
    expect(screen.queryByRole('button', { name: en.courses.editionUnmark })).not.toBeInTheDocument();
    expect(await screen.findByText(en.courses.editionRemoved)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: en.courses.editionNote })).toHaveValue('');
    await userEvent.type(screen.getByRole('textbox', { name: en.courses.editionNumber }), '2.10');
    await userEvent.click(screen.getByRole('button', { name: en.courses.editionMark }));
    expect(await screen.findByRole('button', { name: en.courses.editionUnmark })).toBeEnabled();
    expect(await screen.findByText(en.courses.editionSaved)).toBeInTheDocument();
    expect(screen.queryByText(en.courses.editionRemoved)).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: en.courses.editionNote })).toHaveValue(edition.note);
  });

  it('does not label changed current content with an older snapshot edition', async () => {
    server.use(
      http.get('/api/lessons', () => HttpResponse.json({ ok: true, data: { lessons: [lesson] } })),
      http.get('/api/courses/history', () => HttpResponse.json({ ok: true, data: { versions: [{ ...version, edition }] } })),
      http.get('/api/courses/history/version', () => HttpResponse.json({
        ok: true, data: {
          version: { ...version, edition, currentSchemaVersion: 7, payload: { ...lesson, name: 'Older title' } },
          preview: { fields: [] }, current: { fields: [] }, changedFields: ['title'],
        },
      })),
    );
    await renderLessonsAt('/panel/lessons/lesson-1');
    const number = await screen.findByRole('textbox', { name: en.courses.editionNumber });
    await waitFor(() => expect(number).toBeEnabled());
    expect(number).toHaveValue('');
    expect(screen.queryByRole('button', { name: en.courses.editionUnmark })).not.toBeInTheDocument();
  });
});
