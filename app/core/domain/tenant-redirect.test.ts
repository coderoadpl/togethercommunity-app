import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { EMAIL_CHANGE_CONFIRM_PATH } from './account-email-change.js';
import { MEMBER_ROUTE_PATHS } from './member-routes.js';
import {
  isReservedRedirectPath,
  normalizeRedirectPath,
  tenantRedirectCreateInputSchema,
} from './tenant-redirect.js';

const spaRoutePaths = (): string[] => {
  const source = readFileSync(join(process.cwd(), 'apps', 'web', 'src', 'app-router.tsx'), 'utf8');
  const literals = [...source.matchAll(/path: '([^']+)'/g)].map(([, path]) => path ?? '');
  return [...literals, ...Object.values(MEMBER_ROUTE_PATHS), EMAIL_CHANGE_CONFIRM_PATH].filter((path) => path.startsWith('/'));
};

describe('normalizeRedirectPath', () => {
  it('lower-cases, collapses repeated slashes and drops the trailing slash', () => {
    expect(normalizeRedirectPath('/Course/JavaScript/')).toBe('/course/javascript');
    expect(normalizeRedirectPath('/course//javascript///intro')).toBe('/course/javascript/intro');
  });

  it('strips query strings and fragments', () => {
    expect(normalizeRedirectPath('/course/javascript?ref=x#section')).toBe('/course/javascript');
  });

  it('normalizes an empty or root-only path to /', () => {
    expect(normalizeRedirectPath('/')).toBe('/');
    expect(normalizeRedirectPath('')).toBe('/');
  });

  it('normalizes a pathological run of slashes well under 50 ms', () => {
    const start = performance.now();
    const result = normalizeRedirectPath('/'.repeat(10_000));
    const elapsed = performance.now() - start;

    expect(result).toBe('/');
    expect(elapsed).toBeLessThan(50);
  });
});

describe('isReservedRedirectPath', () => {
  it('reserves the workspace root however it is written', () => {
    for (const path of ['/', '', '///', '#anchor', '?ref=x']) {
      expect(isReservedRedirectPath(path)).toBe(true);
    }
  });

  it('reserves a platform root with everything below it and nothing else', () => {
    expect(isReservedRedirectPath('/panel')).toBe(true);
    expect(isReservedRedirectPath('/My/courses/course-js')).toBe(true);
    expect(isReservedRedirectPath('/paneller')).toBe(false);
    expect(isReservedRedirectPath('/course/javascript')).toBe(false);
  });

  it.each(['shop', 'p', 'cart'])('reserves %s as a whole root, including normalised descendants', (root) => {
    for (const path of [`/${root}`, `/${root}/`, `/${root}/old-product`, `/${root.toUpperCase()}//old-product/?ref=x#part`]) {
      expect(isReservedRedirectPath(path)).toBe(true);
    }
    expect(isReservedRedirectPath(`/${root}-archive`)).toBe(false);
  });

  it('reserves every top-level path the single-page app routes itself', () => {
    const paths = spaRoutePaths();

    expect(paths.length).toBeGreaterThan(15);
    expect(paths.filter((path) => !isReservedRedirectPath(path))).toEqual([]);
  });
});

describe('redirect text the database refuses', () => {
  const accepts = (input: object) => tenantRedirectCreateInputSchema.safeParse(input).success;

  it.each([
    ['a NUL character', 'a\0b', false],
    ['an unpaired high surrogate', 'a\ud800b', false],
    ['an unpaired low surrogate', 'a\udc00b', false],
    ['a paired surrogate', 'a\u{1f600}b', true],
  ])('handles %s in every text field', (_name, text, accepted) => {
    const path = { kind: 'path', path: '/my' };
    expect(accepts({ fromPath: `/${text}`, target: path })).toBe(accepted);
    expect(accepts({ fromPath: '/printed', target: { kind: 'path', path: `/${text}` } })).toBe(accepted);
    expect(accepts({ fromPath: '/printed', target: { kind: 'course', courseId: text } })).toBe(accepted);
    expect(accepts({ fromPath: '/printed', target: { kind: 'lesson', courseId: text, lessonId: 'lesson' } })).toBe(accepted);
    expect(accepts({ fromPath: '/printed', target: { kind: 'lesson', courseId: 'course', lessonId: text } })).toBe(accepted);
  });
});

describe('redirect lesson anchors', () => {
  it('accepts a public survey as a stored path destination', () => {
    expect(tenantRedirectCreateInputSchema.safeParse({
      fromPath: '/link/feedback',
      target: { kind: 'path', path: '/survey/feedback' },
    }).success).toBe(true);
    expect(isReservedRedirectPath('/survey/feedback')).toBe(true);
    expect(isReservedRedirectPath('/link/feedback')).toBe(false);
  });

  it.each(['section', 'part-2', 'a'.repeat(80)])('accepts %s', (anchor) => {
    expect(tenantRedirectCreateInputSchema.safeParse({
      fromPath: '/printed',
      target: { kind: 'lesson', courseId: 'course', lessonId: 'lesson', anchor },
    }).success).toBe(true);
  });

  it.each(['', 'Section', 'section_name', 'za\u017c\u00f3\u0142\u0107', 'a'.repeat(81)])('rejects %s', (anchor) => {
    expect(tenantRedirectCreateInputSchema.safeParse({
      fromPath: '/printed',
      target: { kind: 'lesson', courseId: 'course', lessonId: 'lesson', anchor },
    }).success).toBe(false);
  });
});
