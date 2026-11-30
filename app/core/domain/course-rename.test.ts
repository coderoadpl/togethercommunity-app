import { describe, expect, it } from 'vitest';

import type { ChangeProposal, ChangeProposalEffect, ChangeProposalInput } from './change-proposal.js';
import { checkChangeProposalReferences, checkUngroupedChangeProposalReferences, changeProposalReference } from './change-proposal-group.js';
import { CHANGE_PROPOSAL_INPUT_SCHEMAS } from './change-proposal-inputs.js';
import { courseRenameSentences } from './course-rename.js';
import { changeProposalCourseGroupConflict, changeProposalCourseGroupConflictError } from './course-structure.js';
import { visibleUntrustedText } from './visible-text.js';

const NEWLINE = String.fromCodePoint(0x0a);
const OVERRIDE = String.fromCodePoint(0x202e);

const item = (id: string, operation: string, input: ChangeProposalInput, effect: ChangeProposalEffect = {}): ChangeProposal => ({
  id, tenantId: 'acme', groupId: 'group-1', groupPosition: 1, operation, input, effect,
  target: { kind: operation.split('.')[0] ?? 'course', id: typeof input['id'] === 'string' ? input['id'] : null },
  status: 'pending', proposedByKeyId: 'key-1', proposedByKeyName: 'Agent', proposedByIssuerUserId: 'owner',
  createdAt: '2026-11-30T10:00:00.000Z', expiresAt: '2026-12-30T10:00:00.000Z', decidedByUserId: null, decidedAt: null,
  decisionNote: null, appliedResourceId: null, failureCode: null, failureMessage: null,
});

const parse = (operation: 'lesson.update' | 'module.update', input: unknown) => CHANGE_PROPOSAL_INPUT_SCHEMAS[operation].safeParse(input);

const change = <T>(before: T, after: T) => ({ before, after });

describe('lesson.update and module.update inputs', () => {
  it('takes a lesson id with a name and refuses anything else', () => {
    expect(parse('lesson.update', { id: 'lesson-1', name: ' Clay ' })).toMatchObject({ success: true, data: { id: 'lesson-1', name: 'Clay' } });
    for (const input of [{ name: 'Clay' }, { id: 'lesson-1' }, { id: 'lesson-1', name: 'Clay', isPreview: true }, { id: 'lesson-1', name: 'Clay', contents: [] }]) {
      expect(parse('lesson.update', input).success, JSON.stringify(input)).toBe(false);
    }
  });

  it('takes a module id with a title, a prefix or both, a null prefix removing it, and refuses neither or anything else', () => {
    expect(parse('module.update', { id: 'module-1', title: 'Basics' }).success).toBe(true);
    expect(parse('module.update', { id: 'module-1', prefix: 'Part 1' }).success).toBe(true);
    expect(parse('module.update', { id: 'module-1', prefix: null })).toMatchObject({ success: true, data: { prefix: null } });
    for (const input of [{ id: 'module-1' }, { id: 'module-1', title: 'Basics', chapters: [] }, { id: 'module-1', title: 'Basics', courseIds: [] }, { title: 'Basics' }]) {
      expect(parse('module.update', input).success, JSON.stringify(input)).toBe(false);
    }
  });

  it('applies the name rule of new lessons and modules', () => {
    const broken = ['', '   ', `Line${NEWLINE}break`, `Bidi${OVERRIDE}text`, `Control${String.fromCodePoint(7)}`];
    for (const name of [...broken, 'x'.repeat(201)]) {
      expect(parse('lesson.update', { id: 'lesson-1', name }).success, JSON.stringify(name)).toBe(false);
      expect(parse('module.update', { id: 'module-1', title: name }).success, JSON.stringify(name)).toBe(false);
    }
    for (const prefix of [...broken, 'x'.repeat(101)]) expect(parse('module.update', { id: 'module-1', prefix }).success, JSON.stringify(prefix)).toBe(false);
    expect(parse('lesson.update', { id: 'lesson-1', name: 'x'.repeat(200) }).success).toBe(true);
    expect(parse('module.update', { id: 'module-1', prefix: 'x'.repeat(100) }).success).toBe(true);
  });

  it('refuses a proposal reference in the id, in a group and outside one', () => {
    const created = item('p-lesson', 'lesson.create', { name: 'Clay' });
    const lesson = checkChangeProposalReferences('lesson.update', { id: changeProposalReference('p-lesson'), name: 'Glaze' }, [created]);
    expect(lesson).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(lesson.ok ? '' : lesson.error.message).toContain('a lesson rename names a live lesson by its id');
    const module = checkChangeProposalReferences('module.update', { id: changeProposalReference('p-module'), title: 'Basics' }, []);
    expect(module.ok ? '' : module.error.message).toContain('a module rename names a live module by its id');
    expect(checkUngroupedChangeProposalReferences({ id: changeProposalReference('p-lesson'), name: 'Glaze' }).ok).toBe(false);
  });
});

describe('what the owner is told about a rename', () => {
  it('states a lesson rename, where the new name shows, what keeps the earlier one and that no grants change', () => {
    expect(courseRenameSentences(item('p1', 'lesson.update', { id: 'lesson-1', name: 'Glaze' }, { name: change('Clay', 'Glaze') }))).toEqual([
      { kind: 'lesson-renamed', before: 'Clay', after: 'Glaze' },
      { kind: 'lesson-name-shown' },
      { kind: 'lesson-public-page-kept' },
      { kind: 'lesson-copies-kept' },
      { kind: 'lesson-current-edition' },
      { kind: 'no-grants-change' },
    ]);
  });

  it('follows the changed module fields and claims a new display name only when it differs', () => {
    const module = (input: ChangeProposalInput, effect: ChangeProposalEffect) => courseRenameSentences(item('p1', 'module.update', { id: 'module-1', ...input }, effect));
    expect(module({ title: 'Firing' }, { title: change('Basics', 'Firing'), prefix: change('Part 1', 'Part 1') })).toEqual([
      { kind: 'module-title-changed', before: 'Basics', after: 'Firing' },
      { kind: 'module-shown-as', before: 'Part 1 - Basics', after: 'Part 1 - Firing' },
      { kind: 'module-name-shown' },
      { kind: 'module-public-page-kept' },
      { kind: 'no-grants-change' },
    ]);
    expect(module({ prefix: 'Part 2' }, { title: change('Basics', 'Basics'), prefix: change(null, 'Part 2') })?.slice(0, 2)).toEqual([
      { kind: 'module-prefix-set', after: 'Part 2' },
      { kind: 'module-shown-as', before: 'Basics', after: 'Part 2 - Basics' },
    ]);
    expect(module({ prefix: 'Part 2' }, { title: change('Basics', 'Basics'), prefix: change('Part 1', 'Part 2') })?.[0]).toEqual({ kind: 'module-prefix-changed', before: 'Part 1', after: 'Part 2' });
    expect(module({ prefix: null }, { title: change('Basics', 'Basics'), prefix: change('Part 1', null) })?.[0]).toEqual({ kind: 'module-prefix-removed', before: 'Part 1' });
    expect(module({ title: 'Basics' }, { title: change(' Basics', 'Basics'), prefix: change(null, null) })).toEqual([
      { kind: 'module-title-changed', before: ' Basics', after: 'Basics' },
      { kind: 'no-grants-change' },
    ]);
  });

  it('reads nothing it cannot match to the input', () => {
    expect(courseRenameSentences(item('p1', 'lesson.update', { id: 'lesson-1', name: 'Glaze' }, { name: change('Clay', 'Kiln') }))).toBeNull();
    expect(courseRenameSentences(item('p1', 'lesson.update', { id: 'lesson-1', name: 'Glaze' }, { name: change('Glaze', 'Glaze') }))).toBeNull();
    expect(courseRenameSentences(item('p1', 'module.update', { id: 'module-1', title: 'Firing' }, { title: change('Basics', 'Firing'), prefix: change(null, 'Moved') }))).toBeNull();
    expect(courseRenameSentences(item('p1', 'module.update', { id: 'module-1', title: 'Firing' }, { title: change('Basics', 'Firing') }))).toBeNull();
  });

  it('shows line breaks and direction overrides of an earlier value as visible labels', () => {
    const before = `Clay${NEWLINE}${OVERRIDE}evil`;
    expect(visibleUntrustedText(before)).toBe('Clay[U+000A][U+202E]evil');
    expect(courseRenameSentences(item('p1', 'lesson.update', { id: 'lesson-1', name: 'Glaze' }, { name: change(before, 'Glaze') }))?.[0])
      .toEqual({ kind: 'lesson-renamed', before: 'Clay[U+000A][U+202E]evil', after: 'Glaze' });
    const module = courseRenameSentences(item('p1', 'module.update', { id: 'module-1', title: 'Firing' }, { title: change(before, 'Firing'), prefix: change(`P${OVERRIDE}`, `P${OVERRIDE}`) }));
    expect(module?.slice(0, 2)).toEqual([
      { kind: 'module-title-changed', before: 'Clay[U+000A][U+202E]evil', after: 'Firing' },
      { kind: 'module-shown-as', before: 'P[U+202E] - Clay[U+000A][U+202E]evil', after: 'P[U+202E] - Firing' },
    ]);
  });
});

describe('group rules of renames', () => {
  const lessonRename = item('p-rename', 'lesson.update', { id: 'lesson-1', name: 'Glaze' });
  const moduleRename = item('p-module', 'module.update', { id: 'module-1', title: 'Firing' });
  const reach = item('p-reach', 'course.update', { id: 'course-1', publiclyVisible: true });
  const nameOnly = item('p-name', 'course.update', { id: 'course-1', name: 'Ceramics' });
  const LEVELS = { lessonIds: 'lessons', moduleIds: 'modules', excludedModuleIds: 'course' } as const;
  const productNaming = (field: keyof typeof LEVELS, id: string) =>
    item('p-product', 'product.set-access', { id: 'product-1', accessItems: [{ level: LEVELS[field], courseId: 'course-1', [field]: [id] }] });
  const draftDeletion = (lessonIds: string[]) => item('p-delete', 'product.delete-draft', { productId: 'product-1' }, {
    exists: change(true, false),
    accessItems: { before: [{ level: 'lessons', courseId: 'course-1', lessonIds }], after: null },
  });
  const conflict = (items: ChangeProposal[], candidate: ChangeProposal) => changeProposalCourseGroupConflict(items, candidate)?.kind ?? null;

  it('allows one rename per lesson and per module', () => {
    expect(conflict([lessonRename], item('p2', 'lesson.update', { id: 'lesson-1', name: 'Kiln' }))).toBe('structure_rename_repeated');
    expect(conflict([moduleRename], item('p2', 'module.update', { id: 'module-1', prefix: null }))).toBe('structure_rename_repeated');
    expect(conflict([lessonRename], item('p2', 'module.update', { id: 'lesson-1', title: 'Kiln' }))).toBeNull();
    expect(conflict([lessonRename, moduleRename, nameOnly], item('p2', 'lesson.update', { id: 'lesson-2', name: 'Kiln' }))).toBeNull();
  });

  it('keeps renames and course reach items apart in either order', () => {
    expect(conflict([reach], lessonRename)).toBe('structure_rename_after_reach');
    expect(conflict([moduleRename], reach)).toBe('course_reach_after_structure_rename');
    expect(conflict([lessonRename], item('p3', 'course.archive', { id: 'course-1' }))).toBe('course_reach_after_structure_rename');
    expect(conflict([nameOnly], lessonRename)).toBeNull();
  });

  it('keeps a rename and a product naming the same row apart in either order', () => {
    expect(conflict([productNaming('lessonIds', 'lesson-1')], lessonRename)).toBe('structure_rename_after_product');
    expect(conflict([productNaming('excludedModuleIds', 'module-1')], moduleRename)).toBe('structure_rename_after_product');
    expect(conflict([moduleRename], productNaming('moduleIds', 'module-1'))).toBe('product_access_after_structure_rename');
    expect(conflict([lessonRename], productNaming('lessonIds', 'lesson-2'))).toBeNull();
    expect(conflict([productNaming('moduleIds', 'lesson-1')], lessonRename)).toBeNull();
  });

  it('keeps a rename and a draft deletion whose earlier access list names the row apart in either order', () => {
    expect(conflict([draftDeletion(['lesson-1'])], lessonRename)).toBe('structure_rename_after_product');
    expect(conflict([lessonRename], draftDeletion(['lesson-1']))).toBe('product_access_after_structure_rename');
    expect(conflict([lessonRename], draftDeletion(['lesson-2']))).toBeNull();
  });

  it('says how to split the group and names the earlier item', () => {
    const found = changeProposalCourseGroupConflict([reach], lessonRename);
    if (found === null) throw new Error('A conflict is expected');
    const error = changeProposalCourseGroupConflictError(found);
    expect(error).toMatchObject({ code: 'conflict', details: { changeProposalGroupItem: 'p-reach' } });
    expect(error.message).toContain('propose the rename in a separate group or on its own');
  });
});
