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

  it('applies the course name rule to every name and the prefix, and bounds their length', () => {
    const broken = ['', '   ', 'Line\nbreak', 'Bidi\u202etext', 'Separator\u2028here', 'Control\u0007'];
    for (const name of [...broken, 'x'.repeat(201)]) {
      expect(parse('lesson.create', { name }).success, JSON.stringify(name)).toBe(false);
      expect(parse('module.create', moduleInput({ title: name })).success, JSON.stringify(name)).toBe(false);
      expect(parse('module.create', moduleInput({ chapters: [{ name, lessons: [] }] })).success, JSON.stringify(name)).toBe(false);
    }
    for (const prefix of [...broken, 'x'.repeat(101)]) expect(parse('module.create', moduleInput({ prefix })).success, JSON.stringify(prefix)).toBe(false);
    expect(parse('lesson.create', { name: 'x'.repeat(200) }).success).toBe(true);
    expect(parse('module.create', moduleInput({ title: 'x'.repeat(200), chapters: [{ name: 'y'.repeat(200), lessons: [] }] })).success).toBe(true);
    expect(parse('module.create', moduleInput({ prefix: 'x'.repeat(100) })).success).toBe(true);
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

  describe.each([
    ['product.create', { title: 'Mug' }],
    ['product.set-access', { id: 'product-live' }],
  ] as const)('%s', (operation, fields) => {
    const withModule = [...earlier, item('p-module', 'module.create', moduleInput(), 4)];
    const refusal = (accessItem: Record<string, unknown>) => {
      const checked = checkChangeProposalReferences(operation, { ...fields, accessItems: [accessItem] }, withModule);
      return checked.ok ? null : checked.error.message;
    };
    const wholeCourseOnly = '"accessItems.0" names a course an earlier item of this group creates, so it may only grant the whole course, without modules, lessons or excluded modules';

    it('refuses a created lesson or module where only a live id stands', () => {
      expect(refusal({ courseId: 'course-live', level: 'lessons', lessonIds: [ref('p-l1')] })).toBe(
        `"accessItems.0.lessonIds.0" cannot hold a proposal reference; a reference stands only where ${operation} takes the id of a product, price, sales link, course or lesson`,
      );
      expect(refusal({ courseId: 'course-live', level: 'modules', moduleIds: [ref('p-module')] })).toBe(
        `"accessItems.0.moduleIds.0" cannot hold a proposal reference; a reference stands only where ${operation} takes the id of a product, price, sales link, course or lesson`,
      );
    });

    it('grants a created course only whole', () => {
      expect(refusal({ courseId: ref('p-course'), level: 'lessons', lessonIds: ['lesson-live'] })).toBe(wholeCourseOnly);
      expect(refusal({ courseId: ref('p-course'), level: 'modules', moduleIds: ['module-live'] })).toBe(wholeCourseOnly);
      expect(refusal({ courseId: ref('p-course'), level: 'course', excludedModuleIds: ['module-live'] })).toBe(wholeCourseOnly);
      expect(refusal({ courseId: ref('p-course'), level: 'course' })).toBeNull();
    });
  });

  it('refuses any reference outside a group', () => {
    expect(checkUngroupedChangeProposalReferences(moduleInput()).ok).toBe(false);
  });
});

type EffectChapter = { name: string; contents: Array<{ name: string; lessonId: string }> };

const moduleEffect = (ownId: string, orderBefore: string[], chapters: EffectChapter[]): ChangeProposalEffect => ({
  exists: { before: false, after: true },
  title: { before: null, after: 'Basics' },
  name: { before: null, after: 'Basics' },
  courseIds: { before: null, after: [ref('p-course')] },
  chapters: {
    before: null,
    after: chapters.map((chapter, index) => ({
      id: `${ownId}.c${String(index + 1)}`,
      name: chapter.name,
      contents: chapter.contents.map((entry, position) => ({ id: `${ownId}.c${String(index + 1)}.e${String(position + 1)}`, ...entry })),
    })),
  },
  courseModuleOrder: { before: orderBefore, after: [...orderBefore, ref(ownId)] },
});

const lessonEffect: ChangeProposalEffect = {
  exists: { before: false, after: true },
  name: { before: null, after: 'Clay' },
  isPreview: { before: null, after: false },
  contentBlocks: { before: null, after: 0 },
};

const START: EffectChapter = { name: 'Start', contents: [{ name: 'Clay', lessonId: ref('p-l1') }, { name: 'Glaze', lessonId: ref('p-l2') }] };

describe('the review of lessons and modules', () => {
  const placing = item('p-m1', 'module.create', moduleInput(), 4, moduleEffect('p-m1', [], [START]));
  const second = item('p-m2', 'module.create', moduleInput({ chapters: [] }), 5, moduleEffect('p-m2', [ref('p-m1')], []));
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
      { kind: 'module-chapter', position: 1, name: 'Start', lessons: [{ name: 'Clay', step: 2 }, { name: 'Glaze', step: 3 }] },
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

  it('builds no sentences from an effect that misses, contradicts or adds to what the item creates', () => {
    const lessons: ChangeProposalEffect[] = [
      {},
      { exists: { before: false, after: true }, name: { before: null, after: 'Clay' } },
      { ...lessonEffect, isPreview: { before: null, after: true } },
      { ...lessonEffect, contentBlocks: { before: null, after: 1 } },
      { ...lessonEffect, name: { before: null, after: 'Glaze' } },
      { ...lessonEffect, exists: { before: true, after: true } },
      { ...lessonEffect, durationMinutes: { before: null, after: 5 } },
    ];
    for (const effect of lessons) expect(courseStructureSentences({ ...lessonOne, effect }), JSON.stringify(effect)).toBeNull();
    const own = placing.effect;
    const modules: ChangeProposalEffect[] = [
      { exists: { before: false, after: true } },
      { ...own, chapters: { before: null, after: [] } },
      { ...own, courseIds: { before: null, after: ['course-other'] } },
      { ...own, title: { before: null, after: 'Advanced' } },
      { ...own, name: { before: null, after: 'Advanced' } },
      { ...own, prefix: { before: null, after: 'Part 1' } },
      { ...own, courseModuleOrder: { before: [], after: [ref('p-m2')] } },
      { ...own, courseModuleOrder: { before: [], after: [ref('p-m1'), ref('p-m1')] } },
      { ...own, courseModuleOrder: { before: [ref('module-live')], after: [ref('p-m1')] } },
      moduleEffect('p-m1', [], [{ name: 'Start', contents: [{ name: 'Glaze', lessonId: ref('p-l2') }, { name: 'Clay', lessonId: ref('p-l1') }] }]),
      moduleEffect('p-m1', [], [{ ...START, name: 'Finish' }]),
      { ...own, isPreview: { before: null, after: false } },
    ];
    for (const effect of modules) expect(courseStructureSentences({ ...placing, effect }), JSON.stringify(effect)).toBeNull();
    const prefixed = { ...placing, input: moduleInput({ prefix: 'Part 1' }), effect: { ...own, prefix: { before: null, after: 'Part 1' }, name: { before: null, after: 'Part 1 - Basics' } } };
    expect(courseStructureSentences(prefixed)?.[0]).toEqual({ kind: 'module-created', name: 'Part 1 - Basics', courseStep: null });
  });

  it('builds no sentences from a module its own group contradicts, and keeps a module whose lessons share a name', () => {
    const own = placing.effect;
    const followsItself = { ...placing, effect: { ...own, courseModuleOrder: { before: [ref('p-m1')], after: [ref('p-m1'), ref('p-m1')] } } };
    const renamedEntry = { ...placing, effect: moduleEffect('p-m1', [], [{ name: 'Start', contents: [{ name: 'Kiln', lessonId: ref('p-l1') }, { name: 'Glaze', lessonId: ref('p-l2') }] }]) };
    const otherCourseFirst = [course, lessonOne, lessonTwo, { ...placing, input: moduleInput({ courseId: ref('p-l1') }) }];
    const swapped = (module: ChangeProposal) => group.map((entry) => entry.id === module.id ? module : entry);
    const contradicted: Array<[string, ChangeProposal, readonly ChangeProposal[], number]> = [
      ['a module that follows itself', followsItself, swapped(followsItself), 3],
      ['a lesson where the course stands', { ...placing, input: moduleInput({ courseId: ref('p-l1') }), effect: { ...own, courseIds: { before: null, after: [ref('p-l1')] } } }, group, 3],
      ['a lesson where an earlier module stands', { ...second, effect: moduleEffect('p-m2', [ref('p-l1')], []) }, group, 4],
      ['an earlier module of another course', second, [...otherCourseFirst, second], 4],
      ['a course where a lesson stands', {
        ...placing, input: moduleInput({ chapters: [{ name: 'Start', lessons: [ref('p-course')] }] }),
        effect: moduleEffect('p-m1', [], [{ name: 'Start', contents: [{ name: 'Ceramics', lessonId: ref('p-course') }] }]),
      }, group, 3],
      ['an entry name its lesson does not have', renamedEntry, swapped(renamedEntry), 3],
      ['a lesson of a later step', placing, group, 1],
      ['an invented predecessor', second, [course, second], 1],
      ['an omitted predecessor', { ...second, effect: moduleEffect('p-m2', [], []) }, group, 4],
      ['a missing course item', placing, [lessonOne, lessonTwo, placing], 2],
      ['a missing lesson item', placing, [course, lessonOne, placing], 2],
    ];
    for (const [label, module, items, index] of contradicted) {
      expect(courseStructureSentences(module, { group: { items, index } }), label).toBeNull();
    }
    expect(courseStructureSentences(followsItself)).toBeNull();
    expect(courseStructureSentences(renamedEntry)?.[1]).toEqual({ kind: 'module-chapter', position: 1, name: 'Start', lessons: [{ name: 'Kiln', step: null }, { name: 'Glaze', step: null }] });

    const twins = { ...placing, effect: moduleEffect('p-m1', [], [{ name: 'Start', contents: [{ name: 'Clay', lessonId: ref('p-l1') }, { name: 'Clay', lessonId: ref('p-l2') }] }]) };
    expect(courseStructureSentences(twins, { group: { items: [course, lessonOne, { ...lessonTwo, input: { name: 'Clay' } }, twins], index: 3 } })?.[1])
      .toEqual({ kind: 'module-chapter', position: 1, name: 'Start', lessons: [{ name: 'Clay', step: 2 }, { name: 'Clay', step: 3 }] });
  });

  it('places a module after the earlier modules of its own course only, in a group with two courses', () => {
    const pottery = item('p-pottery', 'course.create', { name: 'Pottery' }, 6);
    const otherModule = item('p-m3', 'module.create', moduleInput({ courseId: ref('p-pottery'), chapters: [] }), 7, {
      ...moduleEffect('p-m3', [], []), courseIds: { before: null, after: [ref('p-pottery')] },
    });
    const third = item('p-m4', 'module.create', moduleInput({ chapters: [] }), 8, moduleEffect('p-m4', [ref('p-m1'), ref('p-m2')], []));
    const items = [...group, pottery, otherModule, third];
    expect(courseStructureSentences(otherModule, { group: { items, index: 6 } })).toEqual(expect.arrayContaining([
      { kind: 'module-created', name: 'Basics', courseStep: 6 }, { kind: 'module-position', afterSteps: [] },
    ]));
    expect(courseStructureSentences(third, { group: { items, index: 7 } })).toEqual(expect.arrayContaining([{ kind: 'module-position', afterSteps: [4, 5] }]));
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

  const AFTER_REACH = 'An earlier item of this group sets the visibility or sales address of this course, archives it or restores it, so no module of it can join this group; withdraw the group, propose the course, its lessons and its modules in a new group, and propose that course change again once that group is approved, naming the approved course by its id; nothing was stored';
  const REACH_AFTER = 'An earlier item of this group adds a module to this course, so no item that sets the visibility or sales address of this course, archives it or restores it can join this group; propose the same course change again once this group is approved, naming the approved course by its id; nothing was stored';
  const AFTER_PRODUCT = 'An earlier item of this group grants this course through a product, so no module of it can join this group; withdraw the group, propose the course, its lessons and its modules in a new group with any new product that grants the course after its modules, and change the access of an existing product once that group is approved; nothing was stored';
  const courseItem = (id: string, operation: string, input: ChangeProposalInput) => ({ ...item(id, operation, input, 4), target: { kind: 'course', id: ref('p-course') } });
  const address = courseItem('p-address', 'course.update', { id: ref('p-course'), salesUrl: 'https://acme.example.test/ceramics' });
  const renameKeepingVisibility = courseItem('p-rename', 'course.update', { id: ref('p-course'), name: 'Pottery', publiclyVisible: false });
  const archive = courseItem('p-archive', 'course.archive', { courseId: ref('p-course') });

  it.each([
    ['a visibility change before a module', [course, lessonOne, reachTarget], moduleItem, 'p-reach', AFTER_REACH],
    ['a sales address change before a module', [course, lessonOne, address], moduleItem, 'p-address', AFTER_REACH],
    ['a rename that repeats the visibility before a module', [course, lessonOne, renameKeepingVisibility], moduleItem, 'p-rename', AFTER_REACH],
    ['a module before a visibility change', [course, lessonOne, moduleItem], reachTarget, 'p-m1', REACH_AFTER],
    ['a module before a sales address change', [course, lessonOne, moduleItem], address, 'p-m1', REACH_AFTER],
    ['a module before an archive of its course', [course, lessonOne, moduleItem], archive, 'p-m1', REACH_AFTER],
    ['a new product before a module', [course, lessonOne, product], moduleItem, 'p-product', AFTER_PRODUCT],
    ['an access change of an existing product before a module', [course, lessonOne, access], moduleItem, 'p-access', AFTER_PRODUCT],
    ['a module before an access change of an existing product', [course, lessonOne, moduleItem], access, 'p-m1',
      'An earlier item of this group adds a module to a course this access list names; change the access of an existing product in a separate group; nothing was stored'],
  ] as const)('refuses %s with a way that works and names the earlier item', (_label, items, candidate, existingId, message) => {
    const found = conflict(items, candidate);
    expect(found === null ? null : changeProposalCourseGroupConflictError(found)).toEqual({ code: 'conflict', message, details: { changeProposalGroupItem: existingId } });
  });
});

describe('group rules of lesson duration and preview items', () => {
  const lessonItem = (id: string, operation: string, input: ChangeProposalInput) => ({ ...item(id, operation, input, 1), target: { kind: 'lesson', id: 'lesson-live' } });
  const duration = lessonItem('p-duration', 'lesson.set-duration', { id: 'lesson-live', durationMinutes: 30 });
  const otherDuration = lessonItem('p-duration-2', 'lesson.set-duration', { id: 'lesson-live', durationMinutes: null });
  const preview = lessonItem('p-preview', 'lesson.set-preview', { id: 'lesson-live', isPreview: true });
  const otherPreview = lessonItem('p-preview-2', 'lesson.set-preview', { id: 'lesson-live', isPreview: false });
  const content = lessonItem('p-content', 'lesson.update-content', { id: 'lesson-live', contents: [] });
  const rename = lessonItem('p-rename', 'lesson.update', { id: 'lesson-live', name: 'Kiln' });
  const placing = item('p-placing', 'module.create', moduleInput({ chapters: [{ name: 'Start', lessons: ['lesson-live'] }] }), 2);
  const reach = { ...item('p-reach', 'course.archive', { courseId: 'course-other' }, 2), target: { kind: 'course', id: 'course-other' } };
  const previewElsewhere = { ...lessonItem('p-preview-3', 'lesson.set-preview', { id: 'lesson-other', isPreview: true }), target: { kind: 'lesson', id: 'lesson-other' } };

  it.each([
    ['a second duration item for the same lesson', [duration], otherDuration, 'p-duration',
      'An earlier item of this group already changes the duration of this lesson; send one duration change of this lesson; nothing was stored'],
    ['a second preview item for the same lesson', [preview], otherPreview, 'p-preview',
      'An earlier item of this group already changes whether this lesson is a free preview lesson; send one preview change of this lesson; nothing was stored'],
    ['a preview item after a content item of the lesson', [content], preview, 'p-content',
      'An earlier item of this group changes the content of this lesson; send the preview change and the content change of this lesson in separate groups; nothing was stored'],
    ['a content item after a preview item of the lesson', [preview], content, 'p-preview',
      'An earlier item of this group changes whether this lesson is a free preview lesson; send the content change and the preview change of this lesson in separate groups; nothing was stored'],
    ['a preview item after a module that places the lesson', [placing], preview, 'p-placing',
      'An earlier item of this group places this lesson in a module; send the preview change of this lesson in a separate group; nothing was stored'],
    ['a module that places the lesson after its preview item', [preview], placing, 'p-preview',
      'An earlier item of this group changes whether a lesson this module places is a free preview lesson; send the module and that preview change in separate groups; nothing was stored'],
    ['a preview item after a reach item of any course', [reach], preview, 'p-reach',
      'An earlier item of this group sets the visibility or sales address of a course, archives it or restores it; send the lesson preview change and that course change in separate groups; nothing was stored'],
    ['a reach item of any course after a preview item', [previewElsewhere], reach, 'p-preview-3',
      'An earlier item of this group changes whether a lesson is a free preview lesson; send the course change and the lesson preview change in separate groups; nothing was stored'],
  ] as const)('refuses %s and names the earlier item', (_label, items, candidate, existingId, message) => {
    const found = changeProposalCourseGroupConflict(items, candidate);
    expect(found === null ? null : changeProposalCourseGroupConflictError(found)).toEqual({ code: 'conflict', message, details: { changeProposalGroupItem: existingId } });
  });

  it.each([
    ['a duration item after a content, rename, preview and reach item', [content, rename, preview], duration],
    ['a duration item after a reach item and a placing module', [reach, placing], duration],
    ['a content item after a duration item', [duration], content],
    ['a rename after a preview item of the lesson', [preview], rename],
    ['a preview item after a rename of the lesson', [rename], preview],
    ['a preview item of another lesson after a content item', [content], previewElsewhere],
    ['a content item after a preview item of another lesson', [previewElsewhere], content],
    ['a module that places another lesson after a preview item', [previewElsewhere], placing],
  ] as const)('allows %s', (_label, items, candidate) => {
    expect(changeProposalCourseGroupConflict(items, candidate)).toBeNull();
  });

  it('allows a reach item and a placing module after a duration item', () => {
    expect(changeProposalCourseGroupConflict([duration], { operation: reach.operation, input: reach.input, target: reach.target })).toBeNull();
    expect(changeProposalCourseGroupConflict([duration], placing)).toBeNull();
    expect(changeProposalCourseGroupConflict([duration, content], rename)).toBeNull();
  });
});

describe('group rules of course description items', () => {
  const courseItem = (id: string, operation: string, input: ChangeProposalInput, courseId = 'course-live') =>
    ({ ...item(id, operation, input, 1), target: { kind: 'course', id: courseId } });
  const description = courseItem('p-description', 'course.update', { id: 'course-live', description: 'About' });
  const otherDescription = courseItem('p-description-2', 'course.update', { id: 'course-live', description: '' });
  const elsewhere = courseItem('p-description-3', 'course.update', { id: 'course-other', description: 'About' }, 'course-other');
  const visibility = courseItem('p-visibility', 'course.update', { id: 'course-live', publiclyVisible: true });
  const sales = courseItem('p-sales', 'course.update', { id: 'course-live', salesUrl: null });
  const archive = courseItem('p-archive', 'course.archive', { courseId: 'course-live' });
  const restore = courseItem('p-restore', 'course.restore', { courseId: 'course-live' });
  const rename = courseItem('p-rename', 'course.update', { id: 'course-live', name: 'Ceramics' });
  const archiveElsewhere = courseItem('p-archive-2', 'course.archive', { courseId: 'course-other' }, 'course-other');

  const REPEATED = 'An earlier item of this group already changes the description of this course; send one description change of this course; nothing was stored';
  const AFTER_REACH = 'An earlier item of this group sets the visibility or sales address of this course, archives it or restores it; send the description change and that course change in separate groups; nothing was stored';
  const BEFORE_REACH = 'An earlier item of this group changes the description of this course; send the course change and the description change in separate groups; nothing was stored';

  it.each([
    ['a second description item of the course', [description], otherDescription, 'p-description', REPEATED],
    ['a description after a visibility item', [visibility], description, 'p-visibility', AFTER_REACH],
    ['a description after a sales address item', [sales], description, 'p-sales', AFTER_REACH],
    ['a description after an archive', [archive], description, 'p-archive', AFTER_REACH],
    ['a description after a restore', [restore], description, 'p-restore', AFTER_REACH],
    ['a visibility item after a description', [description], visibility, 'p-description', BEFORE_REACH],
    ['a sales address item after a description', [description], sales, 'p-description', BEFORE_REACH],
    ['an archive after a description', [description], archive, 'p-description', BEFORE_REACH],
    ['a restore after a description', [description], restore, 'p-description', BEFORE_REACH],
  ] as const)('refuses %s and names the earlier item', (_label, items, candidate, existingId, message) => {
    const found = changeProposalCourseGroupConflict(items, candidate);
    expect(found === null ? null : changeProposalCourseGroupConflictError(found)).toEqual({ code: 'conflict', message, details: { changeProposalGroupItem: existingId } });
  });

  it.each([
    ['a rename after a description of the course', [description], rename],
    ['a description after a rename of the course', [rename], description],
    ['a description of another course after one of this course', [description], elsewhere],
    ['a description after an archive of another course', [archiveElsewhere], description],
  ] as const)('allows %s', (_label, items, candidate) => {
    expect(changeProposalCourseGroupConflict(items, candidate)).toBeNull();
  });

  it('allows an archive of another course after a description', () => {
    expect(changeProposalCourseGroupConflict([description], { operation: archiveElsewhere.operation, input: archiveElsewhere.input, target: archiveElsewhere.target })).toBeNull();
  });

  it('refuses a group reference in a description item and keeps it for a rename', () => {
    const referenced = checkChangeProposalReferences('course.update', { id: ref('p-course'), description: 'About' }, [course]);
    expect(referenced.ok ? null : referenced.error.message).toBe(
      '"id" cannot hold a proposal reference: a course description change names a live course by its id; propose the description of a course an item of this group creates once that group is approved',
    );
    expect(checkChangeProposalReferences('course.update', { id: ref('p-course'), name: 'Basics' }, [course])).toEqual({ ok: true, value: undefined });
    expect(checkChangeProposalReferences('course.update', { id: 'course-live', description: 'About' }, [course])).toEqual({ ok: true, value: undefined });
  });
});
