import { describe, expect, it } from 'vitest';

import type { ChangeProposalEffect } from './change-proposal.js';
import { changeProposalCreatedProductAccess } from './change-proposal-inputs.js';
import {
  changeProposalCourseReview,
  changeProposalCourseSummary,
  changeProposalGroupCourseNameDrift,
  courseDescriptionProposalInputSchema,
  courseUpdateProposalBodySchema,
  courseUpdateProposalInputSchema,
  courseUpdateSetsDescription,
} from './course-proposal.js';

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

describe('the course description variant', () => {
  const issues = (result: { success: boolean; error?: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> } }) =>
    result.error?.issues.map((issue) => [issue.path.join('.'), issue.message]) ?? [];

  it('takes an id and a description alone, the empty text included', () => {
    expect(courseDescriptionProposalInputSchema.safeParse({ id: 'course-1', description: 'Clay\nand glaze' })).toMatchObject({ success: true, data: { id: 'course-1', description: 'Clay\nand glaze' } });
    expect(courseDescriptionProposalInputSchema.safeParse({ id: 'course-1', description: '' })).toMatchObject({ success: true });
    expect(courseDescriptionProposalInputSchema.safeParse({ id: 'course-1' }).success).toBe(false);
  });

  it.each([
    ['name', { name: 'Basics' }],
    ['publiclyVisible', { publiclyVisible: true }],
    ['salesUrl', { salesUrl: null }],
  ])('refuses %s beside the description, in the variant and in the route body', (field, extra) => {
    const input = { id: 'course-1', description: 'About', ...extra };
    expect(issues(courseDescriptionProposalInputSchema.safeParse(input))).toContainEqual([field, 'Send the description as its own item']);
    expect(issues(courseUpdateProposalBodySchema.safeParse({ description: 'About', ...extra }))).toEqual([[field, 'Send the description as its own item']]);
  });

  it.each([
    ['an unknown field', { imageUrl: null }, 'imageUrl'],
    ['a known field of the wrong type', { publiclyVisible: 'yes' }, 'publiclyVisible'],
    ['a known field holding an object', { name: { text: 'Basics' } }, 'name'],
  ])('refuses %s beside the description with the same message before reading its value', (_case, extra, field) => {
    expect(issues(courseDescriptionProposalInputSchema.safeParse({ id: 'course-1', description: 'About', ...extra }))).toEqual([[field, 'Send the description as its own item']]);
    expect(issues(courseUpdateProposalBodySchema.safeParse({ description: 'About', ...extra }))).toEqual([[field, 'Send the description as its own item']]);
  });

  it.each([
    ['constructor', { constructor: 'x' }],
    ['toString', { toString: 'x' }],
    ['hasOwnProperty', { hasOwnProperty: 'x' }],
    ['__proto__', JSON.parse('{"__proto__": "x"}')],
  ])('refuses %s beside the description on the input itself, and flatten() reads the refusal', (_field, extra) => {
    const variant = courseDescriptionProposalInputSchema.safeParse({ id: 'course-1', description: 'About', ...extra });
    const body = courseUpdateProposalBodySchema.safeParse({ description: 'About', ...extra });
    expect(issues(variant)).toEqual([['', 'Send the description as its own item']]);
    expect(issues(body)).toEqual([['', 'Send the description as its own item']]);
    expect(variant.error?.flatten()).toEqual({ formErrors: ['Send the description as its own item'], fieldErrors: {} });
    expect(body.error?.flatten()).toEqual({ formErrors: ['Send the description as its own item'], fieldErrors: {} });
  });

  it('refuses an id beside the description in the route body', () => {
    expect(issues(courseUpdateProposalBodySchema.safeParse({ description: 'About', id: 'course-1' }))).toEqual([['id', 'Send the description as its own item']]);
  });

  it('refuses a description over 5,000 characters and a carriage return or tab', () => {
    expect(courseDescriptionProposalInputSchema.safeParse({ id: 'course-1', description: 'a'.repeat(5_000) }).success).toBe(true);
    expect(issues(courseDescriptionProposalInputSchema.safeParse({ id: 'course-1', description: 'a'.repeat(5_001) }))).toEqual([['description', 'at most 5,000 characters']]);
    expect(issues(courseDescriptionProposalInputSchema.safeParse({ id: 'course-1', description: 'a\r\nb' }))).toEqual([['description', 'remove U+000D from the description; the review cannot show it as written']]);
    expect(issues(courseDescriptionProposalInputSchema.safeParse({ id: 'course-1', description: 'a\tb' }))).toEqual([['description', 'remove U+0009 from the description; the review cannot show it as written']]);
  });

  it('accepts a rename or a description body, names the description in the empty-body message and leaves it out of the stored rename and reach message', () => {
    expect(courseUpdateProposalBodySchema.safeParse({ name: 'Basics' }).success).toBe(true);
    expect(courseUpdateProposalBodySchema.safeParse({ description: '' }).success).toBe(true);
    expect(issues(courseUpdateProposalBodySchema.safeParse({}))).toEqual([['', 'A course update names at least one of name, publiclyVisible, salesUrl and description']]);
    expect(issues(courseUpdateProposalInputSchema.safeParse({ id: 'course-1' }))).toEqual([['', 'A course update names at least one of name, publiclyVisible and salesUrl']]);
  });

  it('tells a description item by its own description field and leaves its review to the description branch', () => {
    expect(courseUpdateSetsDescription({ id: 'course-1', description: '' })).toBe(true);
    expect(courseUpdateSetsDescription({ id: 'course-1', name: 'Basics' })).toBe(false);
    expect(courseUpdateSetsDescription(null)).toBe(false);
    expect(changeProposalCourseReview({
      operation: 'course.update', input: { id: 'course-1', description: 'About' },
      effect: { description: { before: '', after: 'About' }, publiclyVisible: { before: false, after: false }, archived: { before: false, after: false } },
    })).toBeNull();
  });
});


describe('changeProposalGroupCourseNameDrift', () => {
  it.each([{ description: 'About the course' }, { publiclyVisible: true }])('uses the first actual rename after an earlier update %j', (update) => {
    const first = { ...rename({ id: 'course-intro', name: 'Draft' }), groupPosition: 2, targetLabel: 'Intro course' };
    const second = { ...first, groupPosition: 3, effect: { name: { before: 'Draft', after: 'Final' } } };
    const earlier = { ...first, input: { id: 'course-intro', ...update }, effect: {}, groupPosition: 1 };
    const reference = { ...first, input: { id: '$proposal:course', name: 'Draft' }, targetLabel: 'Another name' };
    expect(changeProposalGroupCourseNameDrift([second, earlier, first, reference])).toEqual(new Map());
    expect(changeProposalGroupCourseNameDrift([earlier, { ...first, targetLabel: null }, second])).toEqual(new Map());
    expect(changeProposalGroupCourseNameDrift([second, earlier, { ...first, targetLabel: 'Live\u202e' }]))
      .toEqual(new Map([['course-intro', 'Live[U+202E]']]));
    expect(changeProposalCourseSummary(second, null)).toMatchObject({ nameBefore: 'Draft', nameAfter: 'Final', liveNameChangedTo: null });
  });
});
