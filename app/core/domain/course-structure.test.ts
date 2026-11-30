import { describe, expect, it } from 'vitest';

import type { ChangeProposal, ChangeProposalEffect, ChangeProposalInput } from './change-proposal.js';
import { checkChangeProposalReferences, checkUngroupedChangeProposalReferences, changeProposalReference } from './change-proposal-group.js';
import { CHANGE_PROPOSAL_INPUT_SCHEMAS } from './change-proposal-inputs.js';
import { courseGroupFollowUp } from './course-reach.js';
import {
  changeProposalCourseGroupConflict,
  changeProposalCourseGroupConflictError,
  courseReviewSentences,
  courseStructureSentences,
  lessonGroupFollowUp,
} from './course-structure.js';

const ref = changeProposalReference;

const item = (id: string, operation: string, input: ChangeProposalInput, position: number, effect: ChangeProposalEffect = {}): ChangeProposal => ({
  id,
  tenantId: 'acme',
  groupId: 'group-1',
  groupPosition: position,
  operation,
  input,
  effect,
  target: { kind: operation.split('.')[0] ?? 'course', id: null },
  status: 'pending',
  proposedByKeyId: 'key-1',
  proposedByKeyName: 'Agent',
  proposedByIssuerUserId: 'owner',
  createdAt: '2026-11-30T10:00:00.000Z',
  expiresAt: '2026-12-30T10:00:00.000Z',
  decidedByUserId: null,
  decidedAt: null,
  decisionNote: null,
  appliedResourceId: null,
  failureCode: null,
  failureMessage: null,
});

const course = item('p-course', 'course.create', { name: 'Ceramics' }, 1);
const lessonOne = item('p-l1', 'lesson.create', { name: 'Clay' }, 2);
const lessonTwo = item('p-l2', 'lesson.create', { name: 'Glaze' }, 3);
const product = item('p-product', 'product.create', { title: 'Ceramics', accessItems: [{ courseId: ref('p-course'), level: 'course' }] }, 5);

const moduleInput = (overrides: ChangeProposalInput = {}): ChangeProposalInput => ({
  courseId: ref('p-course'),
  title: 'Basics',
  chapters: [{ name: 'Start', lessons: [ref('p-l1'), ref('p-l2')] }],
  ...overrides,
});

const parse = (operation: 'lesson.create' | 'module.create', input: unknown) => CHANGE_PROPOSAL_INPUT_SCHEMAS[operation].safeParse(input);

describe('lesson.create and module.create inputs', () => {
  it('takes a lesson by its name alone and refuses any id, content or preview flag', () => {
    expect(parse('lesson.create', { name: ' Clay ' })).toMatchObject({ success: true, data: { name: 'Clay' } });
    for (const extra of [{ id: 'lesson-1' }, { isPreview: false }, { contents: [] }, { durationMinutes: 5 }]) {
      expect(parse('lesson.create', { name: 'Clay', ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
  });

  it('applies the course name rule to every name and bounds its length', () => {
    for (const name of ['', '   ', 'Line\nbreak', 'Bidi‮text', 'Separator here', 'Control\u0007', 'x'.repeat(201)]) {
      expect(parse('lesson.create', { name }).success, JSON.stringify(name)).toBe(false);
      expect(parse('module.create', moduleInput({ title: name })).success, JSON.stringify(name)).toBe(false);
      expect(parse('module.create', moduleInput({ chapters: [{ name, lessons: [] }] })).success, JSON.stringify(name)).toBe(false);
    }
    expect(parse('lesson.create', { name: 'x'.repeat(200) }).success).toBe(true);
    expect(parse('module.create', moduleInput({ prefix: 'x'.repeat(100) })).success).toBe(true);
    expect(parse('module.create', moduleInput({ prefix: 'x'.repeat(101) })).success).toBe(false);
    expect(parse('module.create', moduleInput({ prefix: null })).success).toBe(true);
  });

  it('refuses a module id, a chapter id, an entry object or any other key', () => {
    for (const input of [
      moduleInput({ id: 'module-1' }),
      moduleInput({ courseIds: [ref('p-course')] }),
      moduleInput({ chapters: [{ id: 'chapter-1', name: 'Start', lessons: [] }] }),
      moduleInput({ chapters: [{ name: 'Start', lessons: [{ id: 'entry-1', lessonId: ref('p-l1') }] }] }),
      moduleInput({ chapters: [{ name: 'Start', contents: [] }] }),
    ]) {
      expect(parse('module.create', input).success, JSON.stringify(input)).toBe(false);
    }
  });

  it('allows 50 chapters and 200 placed lessons, and refuses one more of either or a lesson placed twice', () => {
    const chapters = (count: number, each: number, offset = 0) => Array.from({ length: count }, (_, chapter) => ({
      name: `Chapter ${String(chapter)}`,
      lessons: Array.from({ length: each }, (_unused, lesson) => ref(`p-${String(offset + chapter * each + lesson)}`)),
    }));
    expect(parse('module.create', moduleInput({ chapters: chapters(50, 4) })).success).toBe(true);
    expect(parse('module.create', moduleInput({ chapters: chapters(51, 0) })).success).toBe(false);
    expect(parse('module.create', moduleInput({ chapters: [...chapters(1, 200)] })).success).toBe(true);
    expect(parse('module.create', moduleInput({ chapters: [...chapters(1, 200), ...chapters(1, 1, 1000)] })).success).toBe(false);
    expect(parse('module.create', moduleInput({ chapters: [{ name: 'A', lessons: [ref('p-l1')] }, { name: 'B', lessons: [ref('p-l1')] }] })).success).toBe(false);
  });
});

describe('references of module.create', () => {
  const earlier = [course, lessonOne, lessonTwo];
  const check = (input: ChangeProposalInput, items: readonly ChangeProposal[] = earlier) => checkChangeProposalReferences('module.create', input, items);

  it('accepts a course and lessons that earlier items of the same group create', () => {
    expect(check(moduleInput())).toEqual({ ok: true, value: undefined });
  });

  it('refuses a literal course or lesson id, a later item, an item of another kind and an item outside the group', () => {
    const refused = [
      moduleInput({ courseId: 'course-live' }),
      moduleInput({ chapters: [{ name: 'Start', lessons: ['lesson-live'] }] }),
      moduleInput({ courseId: ref('p-l1') }),
      moduleInput({ chapters: [{ name: 'Start', lessons: [ref('p-course')] }] }),
      moduleInput({ chapters: [{ name: 'Start', lessons: [ref('p-other-group')] }] }),
    ];
    for (const input of refused) expect(check(input).ok, JSON.stringify(input)).toBe(false);
    expect(check(moduleInput(), [course, lessonOne]).ok).toBe(false);
    expect(check(moduleInput({ chapters: [{ name: 'Start', lessons: [ref('p-product')] }] }), [...earlier, product]).ok).toBe(false);
  });

  it('names the reference rule in the refusal of a literal id', () => {
    const literal = check(moduleInput({ courseId: 'course-live' }));
    expect(literal.ok ? null : literal.error.message).toContain('"courseId" must name the course an earlier item of this group creates');
    const lesson = check(moduleInput({ chapters: [{ name: 'Start', lessons: ['lesson-live'] }] }));
    expect(lesson.ok ? null : lesson.error.message).toContain('"chapters.0.lessons.0" must name a lesson an earlier item of this group creates');
  });

  it('refuses a created module or lesson in a product access item, and any reference outside a group', () => {
    const lessonGrant = { title: 'Mug', accessItems: [{ courseId: ref('p-course'), level: 'lessons', lessonIds: [ref('p-l1')] }] };
    expect(checkChangeProposalReferences('product.create', lessonGrant, earlier).ok).toBe(false);
    const moduleGrant = { title: 'Mug', accessItems: [{ courseId: ref('p-course'), level: 'modules', moduleIds: [ref('p-module')] }] };
    expect(checkChangeProposalReferences('product.create', moduleGrant, [...earlier, item('p-module', 'module.create', moduleInput(), 4)]).ok).toBe(false);
    expect(checkUngroupedChangeProposalReferences(moduleInput()).ok).toBe(false);
  });
});

const moduleEffect = (orderBefore: string[], chapters: Array<{ name: string; contents: Array<{ name: string }> }>): ChangeProposalEffect => ({
  exists: { before: false, after: true },
  title: { before: null, after: 'Basics' },
  name: { before: null, after: 'Basics' },
  courseIds: { before: null, after: [ref('p-course')] },
  chapters: { before: null, after: chapters.map((chapter, index) => ({ id: `x.c${String(index + 1)}`, ...chapter })) },
  courseModuleOrder: { before: orderBefore, after: [...orderBefore, ref('p-m')] },
});

describe('the review of lessons and modules', () => {
  const lessonEffect: ChangeProposalEffect = { exists: { before: false, after: true }, name: { before: null, after: 'Clay' } };
  const placing = item('p-m1', 'module.create', moduleInput(), 4, moduleEffect([], [{ name: 'Start', contents: [{ name: 'Clay' }, { name: 'Glaze' }] }]));
  const second = item('p-m2', 'module.create', moduleInput({ chapters: [] }), 5, moduleEffect([ref('p-m1')], []));
  const group = [course, { ...lessonOne, effect: lessonEffect }, lessonTwo, placing, second];

  it('states a new lesson by its name, empty and unplaced, and that a later step places it only when one does', () => {
    expect(courseStructureSentences(group[1] ?? lessonOne, { group: { items: group, index: 1 } })).toEqual([
      { kind: 'lesson-created', name: 'Clay' },
      { kind: 'lesson-unplaced' },
      { kind: 'lesson-placed-later' },
      { kind: 'staff-open-new-lessons' },
    ]);
    const alone = [course, { ...lessonOne, effect: lessonEffect }];
    expect(courseStructureSentences({ ...lessonOne, effect: lessonEffect }, { group: { items: alone, index: 1 } })).toEqual([
      { kind: 'lesson-created', name: 'Clay' },
      { kind: 'lesson-unplaced' },
      { kind: 'staff-open-new-lessons' },
    ]);
    expect(lessonGroupFollowUp(group, 1)).toBe('placed-later');
    expect(lessonGroupFollowUp(alone, 1)).toBeNull();
  });

  it('states a new module with its course step, its chapters and lessons in order and the modules it follows', () => {
    expect(courseStructureSentences(placing, { group: { items: group, index: 3 } })).toEqual([
      { kind: 'module-created', name: 'Basics', courseStep: 1 },
      { kind: 'module-chapter', position: 1, name: 'Start', lessons: ['Clay', 'Glaze'] },
      { kind: 'module-position', afterSteps: [] },
      { kind: 'staff-open-new-lessons' },
    ]);
    expect(courseReviewSentences(second, { group: { items: group, index: 4 } })).toEqual([
      { kind: 'module-created', name: 'Basics', courseStep: 1 },
      { kind: 'module-no-chapters' },
      { kind: 'module-position', afterSteps: [4] },
      { kind: 'staff-open-new-lessons' },
    ]);
    expect(courseStructureSentences(second)).toEqual(expect.arrayContaining([{ kind: 'module-created', name: 'Basics', courseStep: null }, { kind: 'module-position', afterSteps: [null] }]));
  });

  it('builds no sentences from an effect that does not record what the item creates', () => {
    expect(courseStructureSentences({ ...placing, effect: { exists: { before: false, after: true } } })).toBeNull();
    expect(courseStructureSentences({ ...placing, effect: { ...placing.effect, courseIds: { before: null, after: ['course-other'] } } })).toBeNull();
    expect(courseStructureSentences({ ...lessonOne, effect: {} })).toBeNull();
  });

  it('replaces the private and empty note of a new course with the follow-up of its modules', () => {
    expect(courseGroupFollowUp(group, 0)).toBe('gets-modules');
    expect(courseGroupFollowUp([course, lessonOne], 0)).toBeNull();
  });
});

describe('group rules of lessons and modules', () => {
  const moduleItem = item('p-m1', 'module.create', moduleInput(), 4);
  const reach = item('p-reach', 'course.update', { id: ref('p-course'), publiclyVisible: true }, 4);
  const reachTarget = { ...reach, target: { kind: 'course', id: ref('p-course') } };
  const access = { ...item('p-access', 'product.set-access', { id: 'product-live', accessItems: [{ courseId: ref('p-course'), level: 'course' }] }, 6), target: { kind: 'product', id: 'product-live' } };

  const conflict = (items: readonly ChangeProposal[], candidate: ChangeProposal) => changeProposalCourseGroupConflict(items, candidate);

  it('refuses a module after a reach item of its course and a reach item after a module of its course', () => {
    expect(conflict([course, lessonOne, reachTarget], moduleItem)).toEqual({ kind: 'course_structure_after_reach', existingId: 'p-reach' });
    expect(conflict([course, lessonOne, moduleItem], reachTarget)).toEqual({ kind: 'course_reach_after_structure', existingId: 'p-m1' });
  });

  it('refuses a module after a product item that names its course, and a product access change of a course that gets modules', () => {
    expect(conflict([course, lessonOne, product], moduleItem)).toEqual({ kind: 'course_structure_after_product', existingId: 'p-product' });
    expect(conflict([course, lessonOne, moduleItem], access)).toEqual({ kind: 'product_access_after_structure', existingId: 'p-m1' });
  });

  it('allows a product that grants the whole created course after its modules, two modules, and a rename of the course', () => {
    expect(conflict([course, lessonOne, moduleItem], product)).toBeNull();
    expect(conflict([course, lessonOne, moduleItem], { ...moduleItem, id: 'p-m2' })).toBeNull();
    const rename = { ...item('p-rename', 'course.update', { id: ref('p-course'), name: 'Pottery' }, 5), target: { kind: 'course', id: ref('p-course') } };
    expect(conflict([course, lessonOne, moduleItem], rename)).toBeNull();
    expect(conflict([course, rename], moduleItem)).toBeNull();
  });

  it('says in each refusal how to reorder or split the group', () => {
    const messages = (['course_structure_after_reach', 'course_reach_after_structure', 'course_structure_after_product', 'product_access_after_structure'] as const)
      .map((kind) => changeProposalCourseGroupConflictError({ kind, existingId: 'p-x' }));
    for (const error of messages) {
      expect(error).toMatchObject({ code: 'conflict', details: { changeProposalGroupItem: 'p-x' } });
      expect(error.message).toMatch(/separate group|before any product/u);
      expect(error.message).toMatch(/nothing was stored$/u);
    }
  });
});
