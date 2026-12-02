import { describe, expect, it } from 'vitest';

import type { ChangeProposalEffect } from './change-proposal.js';
import { changeProposalCreatedProductAccess } from './change-proposal-inputs.js';
import { changeProposalCourseSummary, changeProposalGroupCourseNameDrift, courseUpdateProposalInputSchema } from './course-proposal.js';

const created: ChangeProposalEffect = {
  exists: { before: false, after: true },
  name: { before: null, after: 'Field course' },
  description: { before: null, after: '' },
  publiclyVisible: { before: null, after: false },
  archived: { before: null, after: false },
  moduleOrder: { before: null, after: [] },
};

const create = (effect: ChangeProposalEffect) => ({ operation: 'course.create', input: { name: 'Field course' }, effect });

const rename = (input: { id: string; name: string }, targetCourse?: { publiclyVisible: boolean; archived: boolean }) => ({
  operation: 'course.update',
  input,
  effect: { name: { before: 'Intro course', after: input.name } },
  ...(targetCourse === undefined ? {} : { targetCourse }),
});

describe('changeProposalCourseSummary', () => {
  it('reads a new course as private and empty and accounts for every field of its effect', () => {
    expect(changeProposalCourseSummary(create(created))).toEqual({
      operation: 'course.create',
      name: 'Field course',
      privateAndEmpty: true,
      reviewedFields: ['exists', 'name', 'description', 'publiclyVisible', 'archived', 'moduleOrder'],
    });
  });

  it.each([
    ['a visible course', { ...created, publiclyVisible: { before: null, after: true } }],
    ['a course with modules', { ...created, moduleOrder: { before: null, after: ['module-1'] } }],
    ['a description', { ...created, description: { before: null, after: 'About it' } }],
    ['an archived course', { ...created, archived: { before: null, after: true } }],
    ['a cover', { ...created, imageUrl: { before: null, after: '/cover.png' } }],
    ['no visibility at all', Object.fromEntries(Object.entries(created).filter(([field]) => field !== 'publiclyVisible'))],
  ])('never calls %s private and empty, and leaves every field but the name to the generic rows', (_label, effect) => {
    expect(changeProposalCourseSummary(create(effect))).toMatchObject({ privateAndEmpty: false, reviewedFields: ['exists', 'name'] });
  });

  it('leaves a field it does not know to the generic rows', () => {
    const summary = changeProposalCourseSummary(create({ ...created, giftWrap: { before: null, after: true } }));
    expect(summary).toMatchObject({ privateAndEmpty: true });
    expect(summary?.reviewedFields).not.toContain('giftWrap');
  });

  it('says whether the public page of a renamed course shows the new name', () => {
    expect(changeProposalCourseSummary(rename({ id: 'course-intro', name: 'Basics' }, { publiclyVisible: true, archived: false })))
      .toEqual({ operation: 'course.update', nameBefore: 'Intro course', nameAfter: 'Basics', liveNameChangedTo: null, publicPage: 'shown', reviewedFields: ['name'] });
    expect(changeProposalCourseSummary(rename({ id: 'course-intro', name: 'Basics' }, { publiclyVisible: false, archived: true })))
      .toMatchObject({ publicPage: 'none' });
    expect(changeProposalCourseSummary(rename({ id: 'course-intro', name: 'Basics' }))).toMatchObject({ publicPage: 'unknown' });
    expect(changeProposalCourseSummary(rename({ id: '$proposal:proposal-1', name: 'Basics' }))).toMatchObject({ publicPage: 'none' });
    expect(changeProposalCourseSummary(rename({ id: 'course-intro', name: 'Basics' }, { publiclyVisible: true, archived: true }))).toMatchObject({ publicPage: 'none' });
  });

  it('reads the public page from the reach the rename recorded at submission before the live course, and reviews those fields', () => {
    const recorded = (publiclyVisible: boolean, archived: boolean, live?: { publiclyVisible: boolean; archived: boolean }) => {
      const base = rename({ id: 'course-intro', name: 'Basics' }, live);
      return { ...base, effect: { ...base.effect, publiclyVisible: { before: publiclyVisible, after: publiclyVisible }, archived: { before: archived, after: archived } } };
    };
    expect(changeProposalCourseSummary(recorded(true, false))).toEqual({
      operation: 'course.update', nameBefore: 'Intro course', nameAfter: 'Basics', liveNameChangedTo: null, publicPage: 'shown', reviewedFields: ['name', 'publiclyVisible', 'archived'],
    });
    expect(changeProposalCourseSummary(recorded(true, true))).toMatchObject({ publicPage: 'none' });
    expect(changeProposalCourseSummary(recorded(true, false, { publiclyVisible: true, archived: false }))).toMatchObject({ publicPage: 'shown' });
    expect(changeProposalCourseSummary(recorded(false, false, { publiclyVisible: false, archived: false }))).toMatchObject({ publicPage: 'none' });
    const moved = rename({ id: 'course-intro', name: 'Basics' });
    expect(changeProposalCourseSummary({ ...moved, effect: { ...moved.effect, publiclyVisible: { before: false, after: true }, archived: { before: false, after: false } } }))
      .toMatchObject({ publicPage: 'unknown', reviewedFields: ['name'] });
  });

  it('claims no public page once the live course left the reach the rename recorded, and says the course changed since', () => {
    const recorded = (publiclyVisible: boolean, archived: boolean, live: { publiclyVisible: boolean; archived: boolean }) => {
      const base = rename({ id: 'course-intro', name: 'Basics' }, live);
      return { ...base, effect: { ...base.effect, publiclyVisible: { before: publiclyVisible, after: publiclyVisible }, archived: { before: archived, after: archived } } };
    };
    expect(changeProposalCourseSummary(recorded(true, false, { publiclyVisible: true, archived: true }))).toEqual({
      operation: 'course.update', nameBefore: 'Intro course', nameAfter: 'Basics', liveNameChangedTo: null, publicPage: 'changed', reviewedFields: ['name', 'publiclyVisible', 'archived'],
    });
    expect(changeProposalCourseSummary(recorded(true, false, { publiclyVisible: false, archived: false }))).toMatchObject({ publicPage: 'changed' });
    expect(changeProposalCourseSummary(recorded(false, false, { publiclyVisible: true, archived: false }))).toMatchObject({ publicPage: 'changed' });
    expect(changeProposalCourseSummary(recorded(false, true, { publiclyVisible: false, archived: false }))).toMatchObject({ publicPage: 'changed' });
  });

  it('flags only an observed live name difference, separately from reach drift and never for a reference', () => {
    const first = rename({ id: 'course-intro', name: 'Basics' }, { publiclyVisible: true, archived: false });
    const byName = (targetLabel: string | null) => changeProposalCourseSummary({ ...first, targetLabel });
    expect(byName('Live name')).toMatchObject({ nameBefore: 'Intro course', nameAfter: 'Basics', liveNameChangedTo: 'Live name', publicPage: 'shown' });
    expect(byName('Intro course')).toMatchObject({ liveNameChangedTo: null });
    expect(byName(null)).toMatchObject({ liveNameChangedTo: null });
    expect(changeProposalCourseSummary({ ...first, input: { ...first.input, id: '$proposal:course-new' }, targetLabel: 'Live name' }))
      .toMatchObject({ liveNameChangedTo: null });
  });

  it('compares a live course only to the earliest rename in an ordered group, not to an intermediate before', () => {
    const first = { ...rename({ id: 'course-intro', name: 'Basics' }), targetLabel: 'Intro course' };
    const second = { ...first, effect: { name: { before: 'Basics', after: 'Final' } } };
    const reference = { ...first, input: { ...first.input, id: '$proposal:course-new' }, targetLabel: 'Unrelated' };
    expect(changeProposalGroupCourseNameDrift([first, second, reference]).size).toBe(0);
    expect(changeProposalGroupCourseNameDrift([{ ...first, targetLabel: 'Live name' }, second, reference]))
      .toEqual(new Map([['course-intro', 'Live name']]));
    expect(changeProposalGroupCourseNameDrift([{ ...first, targetLabel: null }, second]).size).toBe(0);
  });

  it('has no summary for another operation or an effect without a name change', () => {
    expect(changeProposalCourseSummary({ operation: 'product.update', input: {}, effect: { name: { before: 'A', after: 'B' } } })).toBeNull();
    expect(changeProposalCourseSummary({ operation: 'course.update', input: { id: 'course-intro', name: 'B' }, effect: {} })).toBeNull();
  });
});

describe('changeProposalCreatedProductAccess', () => {
  const grants = [{ level: 'course', courseId: '$proposal:proposal-1' }];

  it('reads what a new product grants from its effect, and nothing else', () => {
    expect(changeProposalCreatedProductAccess({ operation: 'product.create', effect: { accessItems: { before: null, after: grants } } })).toEqual(grants);
    expect(changeProposalCreatedProductAccess({ operation: 'product.create', effect: { accessItems: { before: null, after: [] } } })).toBeNull();
    expect(changeProposalCreatedProductAccess({ operation: 'product.create', effect: { accessItems: { before: [], after: grants } } })).toBeNull();
    expect(changeProposalCreatedProductAccess({ operation: 'product.create', effect: { accessItems: { before: null, after: [{ level: 'chapter' }] } } })).toBeNull();
    expect(changeProposalCreatedProductAccess({ operation: 'product.set-access', effect: { accessItems: { before: null, after: grants } } })).toBeNull();
    expect(changeProposalCreatedProductAccess({ operation: 'product.create', effect: {} })).toBeNull();
  });
});

describe('courseUpdateProposalInputSchema', () => {
  it('takes the id rule of the course read routes, a group reference included', () => {
    for (const id of ['course-1', '$proposal:item-course', 'c'.repeat(200)]) {
      expect(courseUpdateProposalInputSchema.safeParse({ id, name: 'Basics' }).success, id).toBe(true);
    }
    for (const id of ['', 'c'.repeat(201), 'course\u00001', 'course-\ud800']) {
      expect(courseUpdateProposalInputSchema.safeParse({ id, name: 'Basics' }).success, JSON.stringify(id)).toBe(false);
    }
  });
});
