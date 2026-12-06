import { describe, expect, it } from 'vitest';

import type { LessonPlacingCourse } from './lesson-flags-proposal.js';
import { changeProposalSetsLessonFlag, lessonFlagsSentences, lessonPreviewPlacingCourseIds, type LessonFlagsReviewFacts } from './lesson-flags-review.js';

const course = (id: string, publiclyVisible: boolean, archived = false): LessonPlacingCourse => ({ id, publiclyVisible, archived });

const duration = (before: number | null, after: number | null, input: number | null = after) => ({
  operation: 'lesson.set-duration',
  target: { kind: 'lesson', id: 'lesson-clay' },
  input: { id: 'lesson-clay', durationMinutes: input },
  effect: { durationMinutes: { before, after } },
}) satisfies LessonFlagsReviewFacts;

const previewOn = (before: LessonPlacingCourse[], after: LessonPlacingCourse[] = before) => ({
  operation: 'lesson.set-preview',
  target: { kind: 'lesson', id: 'lesson-clay' },
  input: { id: 'lesson-clay', isPreview: true },
  effect: { isPreview: { before: false, after: true }, placingCourses: { before, after } },
}) satisfies LessonFlagsReviewFacts;

const PREVIEW_OFF = {
  operation: 'lesson.set-preview',
  target: { kind: 'lesson', id: 'lesson-clay' },
  input: { id: 'lesson-clay', isPreview: false },
  effect: { isPreview: { before: true, after: false } },
} satisfies LessonFlagsReviewFacts;

const DURATION_TAIL = [{ kind: 'duration-readers' }, { kind: 'duration-current-edition' }, { kind: 'duration-stale-check' }, { kind: 'no-grants-change' }];

describe('the lesson duration review', () => {
  it('states a changed, an added and a removed duration with who reads it, the edition marker and the stale rule', () => {
    expect(lessonFlagsSentences(duration(30, 45))).toEqual([{ kind: 'duration-changed', before: 30, after: 45 }, ...DURATION_TAIL]);
    expect(lessonFlagsSentences(duration(null, 1440))).toEqual([{ kind: 'duration-added', after: 1440 }, ...DURATION_TAIL]);
    expect(lessonFlagsSentences(duration(25, null))).toEqual([{ kind: 'duration-removed', before: 25 }, ...DURATION_TAIL]);
  });

  it('reads nothing when the stored change does not match the proposal or changes nothing', () => {
    expect(lessonFlagsSentences(duration(30, 45, 60))).toBeNull();
    expect(lessonFlagsSentences(duration(30, 30))).toBeNull();
    expect(lessonFlagsSentences(duration(null, null))).toBeNull();
    expect(lessonFlagsSentences(duration(30, 1441))).toBeNull();
    expect(lessonFlagsSentences({ ...duration(30, 45), target: { kind: 'lesson', id: 'lesson-glaze' } })).toBeNull();
    expect(lessonFlagsSentences({ ...duration(30, 45), target: { kind: 'module', id: 'lesson-clay' } })).toBeNull();
    expect(lessonFlagsSentences({ ...duration(30, 45), effect: { durationMinutes: { before: 30, after: 45 }, isPreview: { before: false, after: false } } })).toBeNull();
  });
});

describe('the free preview lesson review', () => {
  it('names the public courses that are not archived and leaves out private and archived ones when turning a preview on', () => {
    const placing = [course('course-acme', true), course('course-studio', false), course('course-akademia', true, true)];
    expect(lessonFlagsSentences(previewOn(placing), { courses: [{ id: 'course-acme', title: 'Pottery' }] })).toEqual([
      { kind: 'preview-on' },
      { kind: 'preview-public-courses', courses: [{ id: 'course-acme', title: 'Pottery' }] },
      { kind: 'preview-on-stale-check' },
      { kind: 'no-grants-change' },
    ]);
  });

  it('names the archived public courses when no public course that is not archived contains the lesson', () => {
    const placing = [course('course-studio', false), course('course-akademia', true, true)];
    expect(lessonFlagsSentences(previewOn(placing), { courses: [{ id: 'course-akademia', title: 'Glazing' }] })?.[1])
      .toEqual({ kind: 'preview-archived-courses', courses: [{ id: 'course-akademia', title: 'Glazing' }] });
  });

  it('names a course without a known title by its id alone', () => {
    expect(lessonFlagsSentences(previewOn([course('course-acme', true)]))?.[1])
      .toEqual({ kind: 'preview-public-courses', courses: [{ id: 'course-acme', title: null }] });
  });

  it('reads a placement list in any order but nothing when the placements change or no public course contains the lesson', () => {
    const placing = [course('course-acme', true), course('course-studio', false)];
    expect(lessonFlagsSentences(previewOn(placing, [...placing].reverse()))).not.toBeNull();
    expect(lessonFlagsSentences(previewOn(placing, [course('course-acme', true)]))).toBeNull();
    expect(lessonFlagsSentences(previewOn(placing, [course('course-acme', true, true), course('course-studio', false)]))).toBeNull();
    expect(lessonFlagsSentences(previewOn([course('course-studio', false)]))).toBeNull();
    expect(lessonFlagsSentences(previewOn([]))).toBeNull();
  });

  it('states a preview turned off with its stale rule, and reads nothing when the stored change disagrees with the proposal', () => {
    expect(lessonFlagsSentences(PREVIEW_OFF)).toEqual([{ kind: 'preview-off' }, { kind: 'preview-off-stale-check' }, { kind: 'no-grants-change' }]);
    expect(lessonFlagsSentences({ ...PREVIEW_OFF, input: { id: 'lesson-clay', isPreview: true } })).toBeNull();
    expect(lessonFlagsSentences({ ...PREVIEW_OFF, effect: { isPreview: { before: false, after: false } } })).toBeNull();
    expect(lessonFlagsSentences({ ...previewOn([course('course-acme', true)]), input: { id: 'lesson-clay', isPreview: false } })).toBeNull();
  });

  it('gives the ids of the public placing courses only for a preview turned on', () => {
    expect(lessonPreviewPlacingCourseIds(previewOn([course('course-acme', true), course('course-studio', false), course('course-akademia', true, true)])))
      .toEqual(['course-acme', 'course-akademia']);
    expect(lessonPreviewPlacingCourseIds(PREVIEW_OFF)).toBeNull();
    expect(lessonPreviewPlacingCourseIds(duration(30, 45))).toBeNull();
  });
});

describe('the lesson flag operations', () => {
  it('are the duration and preview operations only', () => {
    expect(changeProposalSetsLessonFlag({ operation: 'lesson.set-duration' })).toBe(true);
    expect(changeProposalSetsLessonFlag({ operation: 'lesson.set-preview' })).toBe(true);
    expect(changeProposalSetsLessonFlag({ operation: 'lesson.update-content' })).toBe(false);
    expect(lessonFlagsSentences({ ...duration(30, 45), operation: 'lesson.update-content' })).toBeNull();
  });
});
