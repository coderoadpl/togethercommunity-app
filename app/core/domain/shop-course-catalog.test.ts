import { describe, expect, it } from 'vitest';

import {
  decodeShopCourseCatalogCursor,
  encodeShopCourseCatalogCursor,
  shopCourseCatalogIdSchema,
  shopCourseCatalogListQuerySchema,
  shopCourseCatalogPositionSchema,
  shopCourseSchema,
  shopLessonSchema,
  shopModuleSchema,
} from './shop-course-catalog.js';

const position = { instant: '2026-11-01T00:00:00.123456Z', id: 'course-\u00e9-1' };

describe('shop course catalog cursor', () => {
  it('reads back the position it was made from, for its own list and binding only', () => {
    const cursor = encodeShopCourseCatalogCursor('courses', 'binding-acme', position);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/u);
    expect(decodeShopCourseCatalogCursor(cursor, 'courses', 'binding-acme')).toEqual(position);
    expect(decodeShopCourseCatalogCursor(cursor, 'lessons', 'binding-acme')).toBeNull();
    expect(decodeShopCourseCatalogCursor(cursor, 'courses', 'binding-studio')).toBeNull();
  });

  it.each([
    ['a character outside base64url', 'abc+def'],
    ['a truncated value', 'a'],
    ['text that is not JSON', btoa('not json').replace(/=+$/u, '')],
    ['JSON of another shape', btoa(JSON.stringify({ l: 'courses', w: 'binding-acme', c: 'x' })).replace(/=+$/u, '')],
    ['JSON with an extra field', btoa(JSON.stringify({ l: 'courses', w: 'binding-acme', c: 'x', i: 'y', extra: 1 })).replace(/=+$/u, '')],
    ['bytes that are not UTF-8', btoa('\u00ff\u00fe').replace(/=+$/u, '')],
    ['a position at a time not written in the canonical form', encodeShopCourseCatalogCursor('courses', 'binding-acme', { instant: '2026-11-01T00:00:00.000Z', id: 'course-1' })],
    ['a position at a day that does not exist', encodeShopCourseCatalogCursor('courses', 'binding-acme', { instant: '2026-02-30T00:00:00.000000Z', id: 'course-1' })],
    ['a position whose id holds NUL', encodeShopCourseCatalogCursor('courses', 'binding-acme', { instant: position.instant, id: 'course\u00001' })],
    ['a position whose id is too long', encodeShopCourseCatalogCursor('courses', 'binding-acme', { instant: position.instant, id: 'c'.repeat(201) })],
    ['a position in the year 0000', encodeShopCourseCatalogCursor('courses', 'binding-acme', { instant: '0000-01-01T00:00:00.000000Z', id: 'course-1' })],
    ['a position whose id holds an unpaired surrogate', encodeShopCourseCatalogCursor('courses', 'binding-acme', { instant: position.instant, id: 'course-\ud800' })],
  ])('refuses %s', (_label, cursor) => {
    expect(decodeShopCourseCatalogCursor(cursor, 'courses', 'binding-acme')).toBeNull();
  });
});

describe('shop course catalog ids', () => {
  it('accepts 1 to 200 characters of well-formed Unicode without NUL', () => {
    for (const id of ['i'.repeat(200), 'lesson-\ud83d\ude00']) expect(shopCourseCatalogIdSchema.safeParse(id).success, JSON.stringify(id)).toBe(true);
    for (const id of ['', 'i'.repeat(201), 'lesson\u00001', 'lesson-\ud800', 'lesson-\udc00-1']) expect(shopCourseCatalogIdSchema.safeParse(id).success, JSON.stringify(id)).toBe(false);
  });

  it('accept a position from the year 0001 to the year 9999 only', () => {
    for (const instant of ['0001-01-01T00:00:00.000000Z', '9999-12-31T23:59:59.999999Z']) {
      expect(shopCourseCatalogPositionSchema.safeParse({ instant, id: 'course-1' }).success, instant).toBe(true);
    }
    expect(shopCourseCatalogPositionSchema.safeParse({ instant: '0000-12-31T23:59:59.999999Z', id: 'course-1' }).success).toBe(false);
  });
});

describe('shop course catalog query', () => {
  it('accepts a cursor and a limit from 1 to 100 and nothing else', () => {
    expect(shopCourseCatalogListQuerySchema.parse({ limit: '100' })).toEqual({ limit: 100 });
    expect(shopCourseCatalogListQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(shopCourseCatalogListQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(shopCourseCatalogListQuerySchema.safeParse({ archived: 'true' }).success).toBe(false);
  });
});

describe('shop course catalog projections', () => {
  it('refuse every field they do not list', () => {
    const createdAt = '2026-11-01T00:00:00.000Z';
    const course = { id: 'c', name: 'Course', publiclyVisible: false, archived: false, createdAt, moduleIds: [] };
    const module = { id: 'm', title: 'Module', prefix: null, name: 'Module', courseIds: [], chapters: [], createdAt };
    const lesson = { id: 'l', name: 'Lesson', isPreview: false, durationMinutes: null, createdAt, blocks: ['html'], attachmentCount: 0 };
    expect(shopCourseSchema.safeParse(course).success).toBe(true);
    expect(shopCourseSchema.safeParse({ ...course, imageUrl: null }).success).toBe(false);
    expect(shopCourseSchema.safeParse({ ...course, salesUrl: null }).success).toBe(false);
    expect(shopCourseSchema.safeParse({ ...course, description: '' }).success).toBe(false);
    expect(shopModuleSchema.safeParse(module).success).toBe(true);
    expect(shopModuleSchema.safeParse({ ...module, legacyId: null }).success).toBe(false);
    expect(shopModuleSchema.safeParse({ ...module, chapters: [{ id: 'ch', name: 'Chapter', lessonIds: [], contents: [] }] }).success).toBe(false);
    expect(shopLessonSchema.safeParse(lesson).success).toBe(true);
    expect(shopLessonSchema.safeParse({ ...lesson, contents: [] }).success).toBe(false);
    expect(shopLessonSchema.safeParse({ ...lesson, blocks: [{ type: 'html' }] }).success).toBe(false);
    expect(shopLessonSchema.safeParse({ ...lesson, blocks: ['quiz'] }).success).toBe(false);
  });
});
