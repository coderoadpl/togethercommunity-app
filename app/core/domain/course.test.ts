import { describe, expect, it } from 'vitest';

import legacyCourse from './course-legacy.fixture.json';

import {
  bunnyEmbedUrl,
  courseSchema,
  courseStructureWithAccessSchema,
  DOCUMENT_URL_MESSAGE,
  lessonBlockSchema,
  newCourseSchema,
  updateCourseInputSchema,
  VIDEO_EMBED_URL_MESSAGE,
  withVideoAutoplay,
} from './course.js';

describe('legacy course responses', () => {
  it('derives member counts from the complete lesson list', () => {
    const parsed = courseStructureWithAccessSchema.parse(legacyCourse);
    expect(parsed.modules[0]).toMatchObject({ lessonCount: 2, previewLessonCount: 1 });
    expect(parsed.modules[0]?.chapters[0]).toMatchObject({ lessonCount: 2, previewLessonCount: 1 });
  });

  it('leaves visitor counts unknown when the response has no counts', () => {
    const parsed = courseStructureWithAccessSchema.parse({ ...legacyCourse, offer: { description: '', imageUrl: null, salesUrl: null, supportUrl: null, product: null } });
    expect(parsed.modules[0]?.lessonCount).toBeUndefined();
    expect(parsed.modules[0]?.previewLessonCount).toBeUndefined();
    expect(parsed.modules[0]?.chapters[0]?.lessonCount).toBeUndefined();
    expect(parsed.modules[0]?.chapters[0]?.previewLessonCount).toBeUndefined();
  });

  it('preserves server counts when the visitor lesson list is only a subset', () => {
    const parsed = courseStructureWithAccessSchema.parse({ ...legacyCourse, offer: { description: '', imageUrl: null, salesUrl: null, supportUrl: null, product: null }, modules: legacyCourse.modules.map((module) => ({ ...module, lessonCount: 20, previewLessonCount: 3, chapters: module.chapters.map((chapter) => ({ ...chapter, lessonCount: 20, previewLessonCount: 3, lessons: chapter.lessons.slice(0, 1) })) })) });
    expect(parsed.modules[0]).toMatchObject({ lessonCount: 20, previewLessonCount: 3 });
    expect(parsed.modules[0]?.chapters[0]).toMatchObject({ lessonCount: 20, previewLessonCount: 3 });
  });

  it('does not invent a preview count when older lesson flags are absent', () => {
    const parsed = courseStructureWithAccessSchema.parse({ ...legacyCourse, modules: legacyCourse.modules.map((module) => ({ ...module, chapters: module.chapters.map((chapter) => ({ ...chapter, lessons: chapter.lessons.map((lesson) => ({ ...lesson, isPreview: undefined })) })) })) });
    expect(parsed.modules[0]?.lessonCount).toBe(2);
    expect(parsed.modules[0]?.previewLessonCount).toBeUndefined();
  });
});

describe('course image URLs', () => {
  it('accepts root-relative image paths on stored, create, and update schemas', () => {
    const imageUrl = '/api/public/assets/course-cover/00000000-0000-4000-8000-000000000001.jpg';

    expect(courseSchema.safeParse({
      id: 'course-1',
      tenantId: 'tenant-1',
      name: 'Course',
      description: '',
      imageUrl,
      moduleOrder: [],
      legacyId: null,
      createdAt: '2026-08-16T12:00:00.000Z',
    }).success).toBe(true);
    expect(newCourseSchema.safeParse({ name: 'Course', imageUrl }).success).toBe(true);
    expect(updateCourseInputSchema.safeParse({ id: 'course-1', imageUrl }).success).toBe(true);
  });
});

describe('lesson video embed URLs', () => {
  it.each([
    ['YouTube watch', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'],
    ['YouTube short link', 'https://youtu.be/dQw4w9WgXcQ', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'],
    ['YouTube Shorts', 'https://youtube.com/shorts/dQw4w9WgXcQ', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'],
    ['YouTube live', 'https://www.youtube.com/live/jfKfPfyJRdk', 'https://www.youtube-nocookie.com/embed/jfKfPfyJRdk'],
    ['YouTube embed', 'https://youtube.com/embed/dQw4w9WgXcQ', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'],
    [
      'YouTube watch inside a playlist',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc&index=3',
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    ],
    ['Vimeo watch', 'https://vimeo.com/76979871', 'https://player.vimeo.com/video/76979871'],
    ['Vimeo channel', 'https://vimeo.com/channels/staffpicks/76979871', 'https://player.vimeo.com/video/76979871'],
    ['Vimeo group', 'https://vimeo.com/groups/motion/videos/76979871', 'https://player.vimeo.com/video/76979871'],
    [
      'Vimeo unlisted',
      'https://vimeo.com/76979871/5e2d1c1e6d',
      'https://player.vimeo.com/video/76979871?h=5e2d1c1e6d',
    ],
    [
      'Vimeo shorter unlisted hash',
      'https://vimeo.com/76979871?h=abc123',
      'https://player.vimeo.com/video/76979871?h=abc123',
    ],
    [
      'Vimeo embed',
      'https://player.vimeo.com/video/76979871?h=5e2d1c1e6d',
      'https://player.vimeo.com/video/76979871?h=5e2d1c1e6d',
    ],
    [
      'Bunny embed',
      'https://iframe.mediadelivery.net/embed/12345/6a7b8c9d-1e2f-4a5b-8c9d-0e1f2a3b4c5d',
      'https://iframe.mediadelivery.net/embed/12345/6a7b8c9d-1e2f-4a5b-8c9d-0e1f2a3b4c5d',
    ],
    [
      'Bunny embed with signed playback parameters',
      'https://iframe.mediadelivery.net/embed/12345/6A7B8C9D-1E2F-4A5B-8C9D-0E1F2A3B4C5D?token=abc123&expires=1799999999&autoplay=false',
      'https://iframe.mediadelivery.net/embed/12345/6A7B8C9D-1E2F-4A5B-8C9D-0E1F2A3B4C5D?token=abc123&expires=1799999999&autoplay=false',
    ],
  ])('normalizes a %s URL', (_name, input, expected) => {
    expect(lessonBlockSchema.parse({ type: 'embed', embedUrl: input })).toEqual({
      type: 'embed',
      embedUrl: expected,
    });
  });

  it.each([
    ['https://youtube.com/watch', VIDEO_EMBED_URL_MESSAGE.youtube],
    ['https://youtu.be/not-an-id', VIDEO_EMBED_URL_MESSAGE.youtube],
    ['https://www.youtube.com/embed/videoseries?list=PLabc', VIDEO_EMBED_URL_MESSAGE.youtube],
    ['https://vimeo.com/76979871/not-a-hash', VIDEO_EMBED_URL_MESSAGE.vimeo],
    ['https://player.vimeo.com/video/not-a-number', VIDEO_EMBED_URL_MESSAGE.vimeo],
    ['https://iframe.mediadelivery.net/embed/12345/not-a-guid', VIDEO_EMBED_URL_MESSAGE.bunny],
    ['https://iframe.mediadelivery.net/embed/library/6a7b8c9d-1e2f-4a5b-8c9d-0e1f2a3b4c5d', VIDEO_EMBED_URL_MESSAGE.bunny],
    ['https://iframe.mediadelivery.net/play/12345/6a7b8c9d-1e2f-4a5b-8c9d-0e1f2a3b4c5d', VIDEO_EMBED_URL_MESSAGE.bunny],
    ['javascript:alert(1)', VIDEO_EMBED_URL_MESSAGE.url],
  ])('rejects a malformed provider URL: %s', (embedUrl, message) => {
    const parsed = lessonBlockSchema.safeParse({ type: 'embed', embedUrl });

    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]?.message).toBe(message);
  });

  it('keeps a valid generic legacy embed unchanged', () => {
    expect(lessonBlockSchema.parse({ type: 'embed', embedUrl: 'https://codesandbox.io/embed/example' })).toEqual({
      type: 'embed',
      embedUrl: 'https://codesandbox.io/embed/example',
    });
  });

  it('accepts an optional collapsed flag and still rejects unknown embed fields', () => {
    expect(
      lessonBlockSchema.parse({
        type: 'embed',
        embedUrl: 'https://codesandbox.io/embed/example',
        collapsed: true,
      }),
    ).toEqual({ type: 'embed', embedUrl: 'https://codesandbox.io/embed/example', collapsed: true });

    expect(
      lessonBlockSchema.safeParse({
        type: 'embed',
        embedUrl: 'https://codesandbox.io/embed/example',
        collapsed: 'yes',
      }).success,
    ).toBe(false);
    expect(
      lessonBlockSchema.safeParse({
        type: 'embed',
        embedUrl: 'https://codesandbox.io/embed/example',
        folded: true,
      }).success,
    ).toBe(false);
  });
});

describe('lesson document and link URLs', () => {
  it.each([
    ['javascript:alert(1)', false],
    ['data:text/html,alert', false],
    ['vbscript:msgbox(1)', false],
    ['//evil.test/doc.pdf', false],
    ['/\\evil.test/doc.pdf', false],
    ['/uploads\\doc.pdf', false],
    ['mailto:teacher@example.test', false],
    ['ftp://files.test/doc.pdf', false],
    ['/Assignment 1.pdf', false],
    ['https://ok.test/doc.pdf', true],
    ['/local.pdf', true],
  ])('accepts %s as a pdf block URL: %s', (pdfUrl, accepted) => {
    expect(lessonBlockSchema.safeParse({ type: 'pdf', pdfUrl }).success).toBe(accepted);
  });

  it('explains why a pdf block URL was rejected', () => {
    const parsed = lessonBlockSchema.safeParse({ type: 'pdf', pdfUrl: 'ftp://files.test/doc.pdf' });

    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]?.message).toBe(DOCUMENT_URL_MESSAGE);
  });

  it.each([
    ['javascript:alert(1)', false],
    ['data:text/html,alert', false],
    ['vbscript:msgbox(1)', false],
    ['//evil.test', false],
    ['/local.pdf', false],
    ['tel:+48123456789', false],
    ['https://ok.test', true],
    ['mailto:teacher@example.test', true],
  ])('accepts %s as a link block URL: %s', (url, accepted) => {
    expect(lessonBlockSchema.safeParse({ type: 'link', url }).success).toBe(accepted);
  });
});

describe('bunny playback parameters', () => {
  const BUNNY_EMBED = 'https://iframe.mediadelivery.net/embed/12345/6a7b8c9d-1e2f-4a5b-8c9d-0e1f2a3b4c5d';

  it('builds embed URLs that neither autoplay nor preload', () => {
    expect(bunnyEmbedUrl('12345', '6a7b8c9d-1e2f-4a5b-8c9d-0e1f2a3b4c5d').toString()).toBe(
      `${BUNNY_EMBED}?autoplay=false&preload=false`,
    );
  });

  it('pins autoplay and preload off while keeping the signing parameters', () => {
    expect(withVideoAutoplay(`${BUNNY_EMBED}?token=abc&expires=1&autoplay=true`, false)).toBe(
      `${BUNNY_EMBED}?token=abc&expires=1&autoplay=false&preload=false`,
    );
  });

  it('turns both autoplay and preload on for members who opted in', () => {
    expect(withVideoAutoplay(`${BUNNY_EMBED}?autoplay=false&preload=false`, true)).toBe(
      `${BUNNY_EMBED}?autoplay=true&preload=true`,
    );
  });

  it('leaves other providers and unparseable values untouched', () => {
    expect(withVideoAutoplay('https://player.vimeo.com/video/76979871', false)).toBe(
      'https://player.vimeo.com/video/76979871',
    );
    expect(withVideoAutoplay('not-a-url', false)).toBe('not-a-url');
  });
});


describe('course sales URLs', () => {
  it.each(['http://courses.example.org/offer', 'javascript:alert(1)', '/offer', 'not a URL'])('rejects %s', (salesUrl) => {
    expect(updateCourseInputSchema.safeParse({ id: 'course-1', salesUrl }).success).toBe(false);
    expect(newCourseSchema.safeParse({ name: 'Course', salesUrl }).success).toBe(false);
  });
  it('accepts HTTPS, omission and explicit clearing', () => {
    for (const salesUrl of ['https://courses.example.org/offer', null, undefined]) {
      expect(updateCourseInputSchema.safeParse({ id: 'course-1', salesUrl }).success).toBe(true);
    }
  });
});
