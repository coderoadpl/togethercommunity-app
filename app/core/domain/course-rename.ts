import { z } from 'zod';

import type { ChangeProposal } from './change-proposal.js';
import { computeCourseModuleName } from './course.js';
import { changeProposalChangesCourseReach } from './course-proposal.js';
import { appError, type AppError } from './errors.js';
import { singleLine } from './shipx-sender-proposal.js';
import { shopCourseCatalogIdSchema } from './shop-course-catalog.js';
import { strictInput } from './strict-input.js';
import { visibleUntrustedText } from './visible-text.js';

export const COURSE_STRUCTURE_NAME_LIMITS = { nameMaxLength: 200, prefixMaxLength: 100 } as const;

export const structureName = (maxLength: number) => singleLine(z.string().trim().min(1).max(maxLength));

const lessonRenameFields = z.object({ name: structureName(COURSE_STRUCTURE_NAME_LIMITS.nameMaxLength) }).strict();

export const lessonUpdateProposalBodySchema = strictInput(lessonRenameFields);

export const lessonUpdateProposalInputSchema = strictInput(lessonRenameFields.extend({ id: shopCourseCatalogIdSchema }).strict());

export type LessonUpdateProposalInput = z.output<typeof lessonUpdateProposalInputSchema>;

const moduleRenameFields = z.object({
  title: structureName(COURSE_STRUCTURE_NAME_LIMITS.nameMaxLength).optional(),
  prefix: structureName(COURSE_STRUCTURE_NAME_LIMITS.prefixMaxLength).nullable().optional(),
}).strict();

const namesAModuleField = (input: { title?: unknown; prefix?: unknown }): boolean => input.title !== undefined || input.prefix !== undefined;

const MODULE_FIELD_NAMED = { message: 'A module update names at least one of title and prefix' };

export const moduleUpdateProposalBodySchema = strictInput(moduleRenameFields.refine(namesAModuleField, MODULE_FIELD_NAMED));

export const moduleUpdateProposalInputSchema = strictInput(
  moduleRenameFields.extend({ id: shopCourseCatalogIdSchema }).strict().refine(namesAModuleField, MODULE_FIELD_NAMED),
);

export type ModuleUpdateProposalInput = z.output<typeof moduleUpdateProposalInputSchema>;

export type CourseRenameSentence =
  | { kind: 'lesson-renamed'; before: string; after: string }
  | { kind: 'lesson-name-shown' }
  | { kind: 'lesson-public-page-kept' }
  | { kind: 'lesson-copies-kept' }
  | { kind: 'lesson-current-edition' }
  | { kind: 'module-title-changed'; before: string; after: string }
  | { kind: 'module-prefix-set'; after: string }
  | { kind: 'module-prefix-changed'; before: string; after: string }
  | { kind: 'module-prefix-removed'; before: string }
  | { kind: 'module-shown-as'; before: string; after: string }
  | { kind: 'module-name-shown' }
  | { kind: 'module-public-page-kept' }
  | { kind: 'no-grants-change' };

const textChangeSchema = z.object({ before: z.string(), after: z.string() }).strict();

const prefixChangeSchema = z.object({ before: z.string().nullable(), after: z.string().nullable() }).strict();

const lessonRenameEffectSchema = z.object({ name: textChangeSchema }).strict();

const moduleRenameEffectSchema = z.object({ title: textChangeSchema, prefix: prefixChangeSchema }).strict();

type Change<T> = { before: T; after: T };

const agreesWithInput = <T>(change: Change<T>, proposed: T | undefined): boolean =>
  proposed === undefined ? change.before === change.after : change.after === proposed;

const NO_GRANTS_CHANGE: CourseRenameSentence = { kind: 'no-grants-change' };

const prefixSentences = (prefix: Change<string | null>): CourseRenameSentence[] => {
  if (prefix.before === prefix.after) return [];
  if (prefix.after === null) return prefix.before === null ? [] : [{ kind: 'module-prefix-removed', before: visibleUntrustedText(prefix.before) }];
  return prefix.before === null
    ? [{ kind: 'module-prefix-set', after: visibleUntrustedText(prefix.after) }]
    : [{ kind: 'module-prefix-changed', before: visibleUntrustedText(prefix.before), after: visibleUntrustedText(prefix.after) }];
};

const shownName = (prefix: string | null, title: string): string => computeCourseModuleName(prefix, title.trim());

type StoredRename = Pick<ChangeProposal, 'operation' | 'input' | 'effect'>;

const lessonRenameChange = (item: StoredRename): z.output<typeof lessonRenameEffectSchema> | null => {
  const effect = lessonRenameEffectSchema.safeParse(item.effect);
  const input = lessonUpdateProposalInputSchema.safeParse(item.input);
  if (!effect.success || !input.success) return null;
  const { name } = effect.data;
  return name.after !== input.data.name || name.before === name.after ? null : effect.data;
};

const moduleRenameChange = (item: StoredRename): z.output<typeof moduleRenameEffectSchema> | null => {
  const effect = moduleRenameEffectSchema.safeParse(item.effect);
  const input = moduleUpdateProposalInputSchema.safeParse(item.input);
  if (!effect.success || !input.success) return null;
  const { title, prefix } = effect.data;
  if (!agreesWithInput(title, input.data.title) || !agreesWithInput(prefix, input.data.prefix)) return null;
  return title.before === title.after && prefix.before === prefix.after ? null : effect.data;
};

export const changeProposalStoredRenameFits = (item: StoredRename): boolean => {
  if (item.operation === 'lesson.update') return lessonRenameChange(item) !== null;
  return item.operation !== 'module.update' || moduleRenameChange(item) !== null;
};

export const courseRenameSentences = (item: StoredRename): CourseRenameSentence[] | null => {
  if (item.operation === 'lesson.update') {
    const change = lessonRenameChange(item);
    if (change === null) return null;
    const { name } = change;
    return [
      { kind: 'lesson-renamed', before: visibleUntrustedText(name.before), after: visibleUntrustedText(name.after) },
      { kind: 'lesson-name-shown' },
      { kind: 'lesson-public-page-kept' },
      { kind: 'lesson-copies-kept' },
      { kind: 'lesson-current-edition' },
      NO_GRANTS_CHANGE,
    ];
  }
  const change = item.operation === 'module.update' ? moduleRenameChange(item) : null;
  if (change === null) return null;
  const { title, prefix } = change;
  const shownBefore = shownName(prefix.before, title.before);
  const shownAfter = shownName(prefix.after, title.after);
  return [
    ...(title.before === title.after
      ? []
      : [{ kind: 'module-title-changed' as const, before: visibleUntrustedText(title.before), after: visibleUntrustedText(title.after) }]),
    ...prefixSentences(prefix),
    ...(shownBefore === shownAfter
      ? []
      : [{ kind: 'module-shown-as' as const, before: visibleUntrustedText(shownBefore), after: visibleUntrustedText(shownAfter) }, { kind: 'module-name-shown' as const }, { kind: 'module-public-page-kept' as const }]),
    NO_GRANTS_CHANGE,
  ];
};

export const changeProposalRenamesCourseStructure = (item: Pick<ChangeProposal, 'operation'>): boolean =>
  item.operation === 'lesson.update' || item.operation === 'module.update';

type RenameTarget = { kind: 'lesson' | 'module'; id: string };

type RenameItem = Pick<ChangeProposal, 'operation' | 'input'> & { effect?: ChangeProposal['effect'] };

export const changeProposalRenameTarget = (item: RenameItem): RenameTarget | null => {
  if (!changeProposalRenamesCourseStructure(item)) return null;
  const id = item.input['id'];
  return typeof id === 'string' ? { kind: item.operation === 'lesson.update' ? 'lesson' : 'module', id } : null;
};

const PRODUCT_ACCESS_OPERATIONS: readonly string[] = ['product.create', 'product.set-access', 'product.delete-draft'];

const stringsAt = (entry: Record<string, unknown>, field: string): string[] => {
  const values = entry[field];
  return Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string') : [];
};

const accessListsOf = (item: RenameItem): unknown[] => {
  const change = item.effect?.['accessItems'];
  return [item.input['accessItems'], ...(change !== undefined && 'before' in change ? [change.before, change.after] : [])];
};

const productNames = (item: RenameItem, target: RenameTarget): boolean => {
  if (!PRODUCT_ACCESS_OPERATIONS.includes(item.operation)) return false;
  return accessListsOf(item).some((items) => Array.isArray(items) && items.some((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const named = target.kind === 'lesson' ? stringsAt(entry, 'lessonIds') : [...stringsAt(entry, 'moduleIds'), ...stringsAt(entry, 'excludedModuleIds')];
    return named.includes(target.id);
  }));
};

export type CourseRenameGroupConflict =
  | { kind: 'structure_rename_repeated'; existingId: string }
  | { kind: 'structure_rename_after_reach'; existingId: string }
  | { kind: 'course_reach_after_structure_rename'; existingId: string }
  | { kind: 'structure_rename_after_product'; existingId: string }
  | { kind: 'product_access_after_structure_rename'; existingId: string };

const sameTarget = (left: RenameTarget | null, right: RenameTarget): boolean => left !== null && left.kind === right.kind && left.id === right.id;

export const changeProposalCourseRenameConflict = (
  items: ReadonlyArray<RenameItem & Pick<ChangeProposal, 'id'>>,
  candidate: RenameItem,
): CourseRenameGroupConflict | null => {
  const target = changeProposalRenameTarget(candidate);
  if (target !== null) {
    const repeated = items.find((item) => sameTarget(changeProposalRenameTarget(item), target));
    if (repeated !== undefined) return { kind: 'structure_rename_repeated', existingId: repeated.id };
    const reach = items.find(changeProposalChangesCourseReach);
    if (reach !== undefined) return { kind: 'structure_rename_after_reach', existingId: reach.id };
    const product = items.find((item) => productNames(item, target));
    if (product !== undefined) return { kind: 'structure_rename_after_product', existingId: product.id };
    return null;
  }
  if (changeProposalChangesCourseReach(candidate)) {
    const rename = items.find(changeProposalRenamesCourseStructure);
    if (rename !== undefined) return { kind: 'course_reach_after_structure_rename', existingId: rename.id };
  }
  const renamedNamed = items.find((item) => {
    const renamed = changeProposalRenameTarget(item);
    return renamed !== null && productNames(candidate, renamed);
  });
  return renamedNamed === undefined ? null : { kind: 'product_access_after_structure_rename', existingId: renamedNamed.id };
};

const RENAME_CONFLICT_MESSAGES: Readonly<Record<CourseRenameGroupConflict['kind'], string>> = {
  structure_rename_repeated:
    'An earlier item of this group already renames this lesson or module; put both changes into that item, or propose this one again in a new group once this group is approved; nothing was stored',
  structure_rename_after_reach:
    'An earlier item of this group sets the visibility or sales address of a course, archives it or restores it, so no lesson or module rename can join this group; propose the rename in a separate group or on its own; nothing was stored',
  course_reach_after_structure_rename:
    'An earlier item of this group renames a lesson or module, so no item that sets the visibility or sales address of a course, archives it or restores it can join this group; propose that course change in a separate group or on its own; nothing was stored',
  structure_rename_after_product:
    'An earlier item of this group names this lesson or module in a product access list, so its rename cannot join this group; propose the rename in a separate group or on its own; nothing was stored',
  product_access_after_structure_rename:
    'An earlier item of this group renames a lesson or module this access list names; propose the product change in a separate group or on its own; nothing was stored',
};

export const changeProposalCourseRenameConflictError = (conflict: CourseRenameGroupConflict): AppError =>
  appError('conflict', RENAME_CONFLICT_MESSAGES[conflict.kind], { changeProposalGroupItem: conflict.existingId });
