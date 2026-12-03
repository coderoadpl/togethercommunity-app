import { describe, expect, it } from 'vitest';

import { changeProposalSetsCourseDescription, courseDescriptionReview, type CourseDescriptionReviewFacts } from './course-description-review.js';

const describing = (before: string, after: string, publiclyVisible: boolean, archived: boolean, input: string = after) => ({
  operation: 'course.update',
  target: { kind: 'course', id: 'course-acme' },
  input: { id: 'course-acme', description: input },
  effect: {
    description: { before, after },
    publiclyVisible: { before: publiclyVisible, after: publiclyVisible },
    archived: { before: archived, after: archived },
  },
}) satisfies CourseDescriptionReviewFacts;

const TAIL = [{ kind: 'description-stale-check' }, { kind: 'no-grants-change' }];

describe('the course description review', () => {
  it('states a new description, who reads it while the course is public and not archived, the stale rule and the grants', () => {
    expect(courseDescriptionReview(describing('Old', 'Wheel basics', true, false))).toEqual({
      sentences: [{ kind: 'description-set' }, { kind: 'description-readers-public' }, ...TAIL],
      before: ['Old'],
      after: ['Wheel basics'],
    });
  });

  it('states who reads it while the course is not public, and while it is archived with its visibility after a restore', () => {
    expect(courseDescriptionReview(describing('Old', 'New', false, false))?.sentences[1]).toEqual({ kind: 'description-readers-private' });
    expect(courseDescriptionReview(describing('Old', 'New', true, true))?.sentences[1]).toEqual({ kind: 'description-readers-archived', publiclyVisible: true });
    expect(courseDescriptionReview(describing('Old', 'New', false, true))?.sentences[1]).toEqual({ kind: 'description-readers-archived', publiclyVisible: false });
  });

  it('states a cleared description and lists no line for an empty text', () => {
    expect(courseDescriptionReview(describing('Old', '', true, false))).toEqual({
      sentences: [{ kind: 'description-cleared' }, { kind: 'description-readers-public' }, ...TAIL],
      before: ['Old'],
      after: [],
    });
    expect(courseDescriptionReview(describing('', 'New', true, false))?.before).toEqual([]);
  });

  it('keeps markup and line breaks as text and labels hidden characters of the current description', () => {
    const review = courseDescriptionReview(describing('<b>Clay</b>\r\nGlaze\u202e', '<script>alert(1)</script>\n\nKiln & wheel', true, false));
    expect(review?.before).toEqual(['<b>Clay</b>[U+000D]', 'Glaze[U+202E]']);
    expect(review?.after).toEqual(['<script>alert(1)</script>', '', 'Kiln & wheel']);
  });

  it('explains an unchanged description without announcing a visibility change', () => {
    expect(courseDescriptionReview(describing('Same', 'Same', true, false))?.sentences).toEqual([
      { kind: 'description-unchanged' }, ...TAIL,
    ]);
  });

  it('reads nothing when the stored change does not match the proposal or changes who sees the course', () => {
    expect(courseDescriptionReview(describing('Old', 'New', true, false, 'Other'))).toBeNull();
    expect(courseDescriptionReview({ ...describing('Old', 'New', true, false), target: { kind: 'course', id: 'course-studio' } })).toBeNull();
    expect(courseDescriptionReview({ ...describing('Old', 'New', true, false), input: { id: 'course-acme', description: 'New', name: 'Clay' } })).toBeNull();
    const opened = describing('Old', 'New', true, false);
    expect(courseDescriptionReview({ ...opened, effect: { ...opened.effect, publiclyVisible: { before: false, after: true } } })).toBeNull();
    expect(courseDescriptionReview({ ...opened, effect: { description: opened.effect.description, publiclyVisible: opened.effect.publiclyVisible } })).toBeNull();
    expect(courseDescriptionReview({ ...opened, effect: { ...opened.effect, name: { before: 'A', after: 'B' } } })).toBeNull();
    expect(courseDescriptionReview(describing('Old', 'New\u202e', true, false))).toBeNull();
  });

  it('claims only course updates that send a description', () => {
    expect(changeProposalSetsCourseDescription({ operation: 'course.update', input: { id: 'course-acme', description: '' } })).toBe(true);
    expect(changeProposalSetsCourseDescription({ operation: 'course.update', input: { id: 'course-acme', name: 'Clay' } })).toBe(false);
    expect(changeProposalSetsCourseDescription({ operation: 'course.create', input: { name: 'Clay', description: '' } })).toBe(false);
    expect(courseDescriptionReview({ ...describing('Old', 'New', true, false), input: { id: 'course-acme', name: 'New' } })).toBeNull();
  });
});
