import { fireEvent, userEvent, within } from 'storybook/test';
import { en } from '../../i18n/en.js';
import { pl } from '../../i18n/pl.js';
import type { Meta, StoryObj } from '@storybook/react-vite';
import acmeFixture from '../fixtures/acme-lesson.json';
import recordedFixture from '../fixtures/lesson.json';
import { withPage } from '../page-decorators.js';

const longTextExamples = Array.from({ length: 12 }, (_, index) => `<h3>Example ${String(index + 1)}</h3><p>A variable gives a value a name. Choose a clear name that describes what the value represents. Read the example, compare the results, and use the discussion below to share your observations.</p>`).join('');
const fixture = {
  ...recordedFixture,
  calls: {
    ...recordedFixture.calls,
    'studentLesson:["lesson-js-variables-1"]': {
      ...recordedFixture.calls['studentLesson:["lesson-js-variables-1"]'],
      value: {
        ...recordedFixture.calls['studentLesson:["lesson-js-variables-1"]'].value,
        lesson: {
          ...recordedFixture.calls['studentLesson:["lesson-js-variables-1"]'].value.lesson,
          contents: recordedFixture.calls['studentLesson:["lesson-js-variables-1"]'].value.lesson.contents.map((content) => 'html' in content
            ? { ...content, html: `${content.html}${longTextExamples}<figure><pre>const total = price * quantity;</pre><figcaption>Calculate the total from the price and quantity.</figcaption></figure>` }
            : content),
        },
      },
    },
  },
};

const meta = { title: 'Pages/LessonPlayer', render: () => <></>, decorators: [withPage], parameters: { fixture, locale: 'en', layout: 'fullscreen' } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const LightDesktop: Story = { parameters: { viewport: { defaultViewport: 'desktop' } }, globals: { viewport: { value: 'desktop' } } };
export const LightMobile: Story = { parameters: { viewport: { defaultViewport: 'mobile' } }, globals: { viewport: { value: 'mobile' } } };
const lightboxFixture = (html: string) => ({
  ...fixture,
  calls: {
    ...fixture.calls,
    'studentLesson:["lesson-js-variables-1"]': {
      ok: true,
      value: {
        ...fixture.calls['studentLesson:["lesson-js-variables-1"]'].value,
        lesson: {
          ...fixture.calls['studentLesson:["lesson-js-variables-1"]'].value.lesson,
          contents: [{ type: 'html', html }],
        },
      },
    },
  },
});
// The play phase starts before the page has rendered its fixture data, and Storybook only logs a play
// function that throws, so a findByRole deadline expiring here would leave the capture without a dialog.
const lessonImageRendered = (canvasElement: HTMLElement, abortSignal: AbortSignal) => new Promise<void>((resolve) => {
  const rendered = () => canvasElement.querySelector('[data-testid="lesson-html"] img[role="button"]') !== null;
  if (rendered()) {
    resolve();
    return;
  }
  const observer = new MutationObserver(() => {
    if (!rendered()) return;
    observer.disconnect();
    resolve();
  });
  observer.observe(canvasElement, { childList: true, subtree: true });
  abortSignal.addEventListener('abort', () => observer.disconnect(), { once: true });
});
const openLightbox: Story['play'] = async ({ canvasElement, abortSignal }) => {
  await lessonImageRendered(canvasElement, abortSignal);
  const image = canvasElement.querySelector('[data-testid="lesson-html"] img[role="button"]');
  if (!(image instanceof HTMLImageElement)) return;
  await userEvent.click(image);
  await within(document.body).findByRole('dialog');
};
const vectorFigure = '<h3>Image reference</h3><p>Select the figure to inspect it at a larger size.</p><figure><img src="/brand/together-horizontal-light.svg" alt="Together wordmark"><figcaption>A vector image fills the viewer and keeps a white backing behind its transparent areas.</figcaption></figure>';
export const LightboxLightDesktop: Story = {
  parameters: {
    fixture: lightboxFixture('<h3>Image reference</h3><p>Select the icon to inspect it at a larger size.</p><figure><img src="/icons/pwa-192.png" alt="Together app icon"><figcaption>A small raster image is shown at most at its natural size.</figcaption></figure>'),
    colorScheme: 'light',
  },
  globals: { viewport: { value: 'desktop' } },
};
export const LightboxLightMobile: Story = {
  parameters: { fixture: lightboxFixture(vectorFigure), colorScheme: 'light', locale: 'pl' },
  globals: { viewport: { value: 'mobile' } },
  play: openLightbox,
};
export const LightboxDarkDesktop: Story = {
  parameters: { fixture: lightboxFixture(vectorFigure), colorScheme: 'dark' },
  globals: { viewport: { value: 'desktop' } },
  play: openLightbox,
};
export const LightboxDarkMobile: Story = {
  parameters: {
    fixture: lightboxFixture('<h3>Image reference</h3><p>Select the image to inspect it at a larger size.</p><img src="/brand/og-image-1200x630.png" alt="Together community illustration">'),
    colorScheme: 'dark',
  },
  globals: { viewport: { value: 'mobile' } },
  play: openLightbox,
};
const longModuleLessonNames = Array.from({ length: 33 }, (_, index) => `${String(index + 1)}. Long module lesson about syntax and the basics of the language`);
const buildLongModuleFixture = () => {
  const structureCall = fixture.calls['studentCourseStructure:["course-js"]'];
  const [basics, ...rest] = structureCall.value.structure.modules;
  if (basics === undefined) return fixture;
  const [introduction, variables] = basics.chapters;
  if (introduction === undefined || variables === undefined) return fixture;
  const [activeLesson] = variables.lessons;
  if (activeLesson === undefined) return fixture;
  const lessonCall = fixture.calls['studentLesson:["lesson-js-variables-1"]'];
  const longLesson = (moduleIndex: number, lessonIndex: number) => ({
    lessonId: `lesson-long-${String(moduleIndex)}-${String(lessonIndex)}`,
    contentId: `content-long-${String(moduleIndex)}-${String(lessonIndex)}`,
    name: longModuleLessonNames[lessonIndex] ?? '',
  });
  const generatedLessons = [0, 1].flatMap((moduleIndex) => longModuleLessonNames
    .map((_, lessonIndex) => longLesson(moduleIndex, lessonIndex))
    .filter((_, lessonIndex) => moduleIndex !== 0 || lessonIndex !== 7));
  const longModule = (index: number) => ({
    ...basics,
    id: index === 0 ? basics.id : `${basics.id}-${String(index)}`,
    name: `${basics.name} ${String(index + 1)}`,
    chapters: [...(index === 0 ? [introduction] : []), {
      ...variables,
      id: index === 0 ? variables.id : `${variables.id}-${String(index)}`,
      lessons: longModuleLessonNames.map((_, lessonIndex) => index === 0 && lessonIndex === 7
        ? activeLesson
        : { ...activeLesson, ...longLesson(index, lessonIndex), completionStatus: 'not-completed' }),
    }],
  });
  return {
    ...fixture,
    calls: {
      ...fixture.calls,
      ...Object.fromEntries(generatedLessons.map(({ lessonId, name }) => [
        `studentLesson:${JSON.stringify([lessonId])}`,
        { ...lessonCall, value: { ...lessonCall.value, lesson: { ...lessonCall.value.lesson, id: lessonId, name } } },
      ])),
      'studentCourseStructure:["course-js"]': {
        ...structureCall,
        value: {
          structure: {
            ...structureCall.value.structure,
            modules: [longModule(0), longModule(1), ...rest],
          },
        },
      },
    },
  };
};
const longModuleFixture = buildLongModuleFixture();
export const LongModuleDesktop: Story = { parameters: { fixture: longModuleFixture, colorScheme: 'dark' }, globals: { viewport: { value: 'desktop' } } };
export const LongModuleMobile: Story = { parameters: { fixture: longModuleFixture, colorScheme: 'dark' }, globals: { viewport: { value: 'mobile' } } };

const actionFixture = (completed: boolean, next: 'unlocked' | 'locked' | 'none') => ({
  ...fixture,
  calls: {
    ...fixture.calls,
    'studentProgress:["course-js"]': {
      ok: true,
      value: {
        progress: {
          ...fixture.calls['studentProgress:["course-js"]'].value.progress,
          completedLessonIds: completed ? ['lesson-js-variables-1'] : [],
        },
      },
    },
    'studentCourseStructure:["course-js"]': {
      ok: true,
      value: {
        structure: {
          ...fixture.calls['studentCourseStructure:["course-js"]'].value.structure,
          modules: fixture.calls['studentCourseStructure:["course-js"]'].value.structure.modules
            .filter((module) => next !== 'none' || module.id === 'module-js-basics')
            .map((module) => ({
              ...module,
              chapters: module.chapters
                .filter((chapter) => next !== 'none' || chapter.id !== 'chapter-js-functions')
                .map((chapter) => ({
                  ...chapter,
                  lessons: chapter.lessons
                    .filter((lesson) => next !== 'none' || lesson.lessonId !== 'lesson-js-variables-2')
                    .map((lesson) => ({
                      ...lesson,
                      accessStatus: next === 'locked' && lesson.lessonId !== 'lesson-js-variables-1' && lesson.lessonId !== 'lesson-js-demo-video'
                        ? 'not-accessible' : lesson.accessStatus,
                    })),
                })),
            })),
        },
      },
    },
  },
});

export const NotCompleted: Story = { parameters: { fixture: actionFixture(false, 'unlocked') }, globals: { viewport: { value: 'mobile' } } };
export const Completed: Story = { parameters: { fixture: actionFixture(true, 'unlocked') }, globals: { viewport: { value: 'mobile' } } };
export const NextLocked: Story = { parameters: { fixture: actionFixture(false, 'locked') }, globals: { viewport: { value: 'mobile' } } };
export const FinalLesson: Story = { parameters: { fixture: actionFixture(false, 'none') }, globals: { viewport: { value: 'mobile' } } };
export const Acme: Story = {
  parameters: {
    fixture: {
      ...acmeFixture,
      calls: {
        ...acmeFixture.calls,
        'studentLessonPlayback:["lesson-acme-intro"]': {
          ok: true,
          value: {
            lessonId: 'lesson-acme-intro',
            expiresAt: '2026-09-08T12:00:00.000Z',
            videos: [{
              kind: 'bunny',
              storageKey: '197133/dc48a09e-d9bb-420a-83d7-72dc2304c034',
              videoId: 'dc48a09e-d9bb-420a-83d7-72dc2304c034',
              libraryId: '197133',
              embedUrl: 'https://iframe.mediadelivery.net/embed/197133/dc48a09e-d9bb-420a-83d7-72dc2304c034',
              hlsUrl: null,
              signed: false,
            }],
          },
        },
      },
    },
  },
};

const unavailableFixture = (reason: 'missing_library_id' | 'secret_invalid') => ({
  ...fixture,
  calls: {
    ...fixture.calls,
    'studentLesson:["lesson-js-variables-1"]': {
      ok: true,
      value: {
        ...fixture.calls['studentLesson:["lesson-js-variables-1"]'].value,
        lesson: {
          ...fixture.calls['studentLesson:["lesson-js-variables-1"]'].value.lesson,
          contents: [{ type: 'video', storageKey: 'video-1', streamVideoId: 'video-1' }],
        },
      },
    },
    'studentLessonPlayback:["lesson-js-variables-1"]': {
      ok: true,
      value: {
        lessonId: 'lesson-js-variables-1',
        expiresAt: '2026-09-08T12:00:00.000Z',
        videos: [{ kind: 'unavailable', storageKey: 'video-1', reason }],
      },
    },
  },
});

export const MediaError: Story = {
  play: async ({ canvasElement, parameters }) => {
    const canvas = within(canvasElement);
    const iframe = await canvas.findByTestId('lesson-embed');
    await fireEvent.error(iframe);
    await canvas.findByText(parameters['locale'] === 'en' ? en.lesson.videoFailedTitle : pl.lesson.videoFailedTitle);
  },
};
export const MediaErrorEnglishDark: Story = { ...MediaError, parameters: { locale: 'en', colorScheme: 'dark' } };
export const MediaErrorMobile: Story = { ...MediaError, globals: { viewport: { value: 'mobile' } } };
export const MissingLibrary: Story = { parameters: { fixture: unavailableFixture('missing_library_id') } };
export const InvalidSecret: Story = { parameters: { fixture: unavailableFixture('secret_invalid') } };
export const MissingLibraryEnglishDark: Story = { parameters: { fixture: unavailableFixture('missing_library_id'), locale: 'en', colorScheme: 'dark' } };
export const InvalidSecretMobile: Story = { parameters: { fixture: unavailableFixture('secret_invalid') }, globals: { viewport: { value: 'mobile' } } };
