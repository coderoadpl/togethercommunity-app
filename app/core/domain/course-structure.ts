import { z } from 'zod';

import type { ChangeProposal } from './change-proposal.js';
import { changeProposalReference, isChangeProposalReference } from './change-proposal-group.js';
import { computeCourseModuleName } from './course.js';
import { changeProposalChangesCourseReach, changeProposalStructureCourse } from './course-proposal.js';
import {
  changeProposalCourseRenameConflict,
  changeProposalCourseRenameConflictError,
  COURSE_STRUCTURE_NAME_LIMITS,
  structureName,
  type CourseRenameGroupConflict,
} from './course-rename.js';
import {
  CHANGE_PROPOSAL_COURSE_REACH_LIMITS,
  changeProposalCourseReachConflict,
  changeProposalCourseReachConflictError,
  courseReachSentences,
  type CourseReachGroupConflict,
  type CourseReachSentence,
  type CourseReachSentenceOptions,
} from './course-reach.js';
import { appError, type AppError } from './errors.js';
import { shopCourseCatalogIdSchema } from './shop-course-catalog.js';
import { strictInput } from './strict-input.js';
import { visibleUntrustedText } from './visible-text.js';

const CHANGE_PROPOSAL_STRUCTURE_LIMITS = {
  ...COURSE_STRUCTURE_NAME_LIMITS,
  chaptersPerModule: 50,
  lessonsPerModule: 200,
} as const;

export const lessonCreateProposalInputSchema = strictInput(z.object({
  name: structureName(CHANGE_PROPOSAL_STRUCTURE_LIMITS.nameMaxLength),
}).strict());

const moduleChapterSchema = z.object({
  name: structureName(CHANGE_PROPOSAL_STRUCTURE_LIMITS.nameMaxLength),
  lessons: z.array(shopCourseCatalogIdSchema).max(CHANGE_PROPOSAL_STRUCTURE_LIMITS.lessonsPerModule),
}).strict();

export const moduleCreateProposalInputSchema = strictInput(z.object({
  courseId: shopCourseCatalogIdSchema,
  title: structureName(CHANGE_PROPOSAL_STRUCTURE_LIMITS.nameMaxLength),
  prefix: structureName(CHANGE_PROPOSAL_STRUCTURE_LIMITS.prefixMaxLength).nullable().optional(),
  chapters: z.array(moduleChapterSchema).max(CHANGE_PROPOSAL_STRUCTURE_LIMITS.chaptersPerModule),
}).strict().superRefine((input, context) => {
  const placed = input.chapters.flatMap((chapter, chapterIndex) => chapter.lessons.map((lesson, lessonIndex) => ({ lesson, path: ['chapters', chapterIndex, 'lessons', lessonIndex] })));
  if (placed.length > CHANGE_PROPOSAL_STRUCTURE_LIMITS.lessonsPerModule) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['chapters'], message: `A module places at most ${String(CHANGE_PROPOSAL_STRUCTURE_LIMITS.lessonsPerModule)} lessons` });
    return;
  }
  const seen = new Set<string>();
  for (const { lesson, path } of placed) {
    if (seen.has(lesson)) context.addIssue({ code: z.ZodIssueCode.custom, path, message: 'A module places a lesson at most once' });
    seen.add(lesson);
  }
}));

export type ModuleCreateProposalInput = z.output<typeof moduleCreateProposalInputSchema>;

export const MODULE_CREATE_NEEDS_GROUP =
  'A module.create proposal needs a group: its course and its lessons are created by earlier items of the same group';

const CHANGE_PROPOSAL_COURSE_STRUCTURE_CAP = 'course_structure_size';

export const changeProposalCourseStructureTooLarge = (): AppError => appError(
  'conflict',
  `With this module the course would place more than ${String(CHANGE_PROPOSAL_COURSE_REACH_LIMITS.placedModules)} modules or more than ${
    String(CHANGE_PROPOSAL_COURSE_REACH_LIMITS.lessonPlacements)} lessons in them, which is more than a proposal can review; nothing was stored`,
  { changeProposalCap: CHANGE_PROPOSAL_COURSE_STRUCTURE_CAP },
);

export const CHANGE_PROPOSAL_COURSE_STRUCTURE_TOO_LARGE_NOTE =
  'With this module the course would place more modules or lessons than a proposal can review, so nothing was changed';

export interface CourseStructureChapterLesson {
  name: string;
  step: number | null;
}

export type CourseStructureSentence =
  | { kind: 'lesson-created'; name: string }
  | { kind: 'lesson-unplaced' }
  | { kind: 'lesson-placed-later' }
  | { kind: 'module-created'; name: string; courseStep: number | null }
  | { kind: 'module-chapter'; position: number; name: string; lessons: CourseStructureChapterLesson[] }
  | { kind: 'module-no-chapters' }
  | { kind: 'module-position'; afterSteps: Array<number | null> }
  | { kind: 'staff-open-new-lessons' };

export type CourseReviewSentence = CourseReachSentence | CourseStructureSentence;

type GroupItem = Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'groupPosition'>;

export interface CourseStructureSentenceOptions {
  group?: { items: readonly GroupItem[]; index: number };
}

const createdSchema = <T extends z.ZodTypeAny>(after: T) => z.object({ before: z.null(), after }).strict();

const createdTextSchema = createdSchema(z.string());

const existsSchema = z.object({ before: z.literal(false), after: z.literal(true) }).strict();

const lessonEffectSchema = z.object({
  exists: existsSchema,
  name: createdTextSchema,
  isPreview: createdSchema(z.literal(false)),
  contentBlocks: createdSchema(z.literal(0)),
}).strict();

const moduleEffectSchema = z.object({
  exists: existsSchema,
  title: createdTextSchema,
  prefix: createdTextSchema.optional(),
  name: createdTextSchema,
  chapters: createdSchema(z.array(z.object({
    id: z.string(),
    name: z.string(),
    contents: z.array(z.object({ id: z.string(), name: z.string(), lessonId: z.string() }).strict()),
  }).strict())),
  courseIds: createdSchema(z.tuple([z.string()])),
  courseModuleOrder: z.object({ before: z.array(z.string()), after: z.array(z.string()) }).strict(),
}).strict();

type ModuleEffect = z.output<typeof moduleEffectSchema>;

const sameStrings = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const appendsOwnModule = (order: ModuleEffect['courseModuleOrder'], ownId: string | undefined): boolean => {
  const own = order.after.at(-1);
  if (own === undefined || order.before.includes(own) || !sameStrings(order.after.slice(0, -1), order.before)) return false;
  return ownId === undefined ? isChangeProposalReference(own) : own === changeProposalReference(ownId);
};

const consistentWithGroup = (effect: ModuleEffect, input: ModuleCreateProposalInput, options: CourseStructureSentenceOptions): boolean => {
  const { group } = options;
  if (group === undefined) return true;
  const earlier = group.items.slice(0, group.index);
  const createdEarlier = (reference: string, operation: string, agrees: (found: GroupItem) => boolean = () => true): boolean =>
    earlier.some((found) => changeProposalReference(found.id) === reference && found.operation === operation && agrees(found));
  const earlierModules = earlier
    .filter((found) => found.operation === 'module.create' && found.input['courseId'] === input.courseId)
    .map((found) => changeProposalReference(found.id));
  return createdEarlier(input.courseId, 'course.create')
    && effect.chapters.after.every((chapter) => chapter.contents.every((entry) =>
      createdEarlier(entry.lessonId, 'lesson.create', (found) => found.input['name'] === entry.name)))
    && sameStrings(effect.courseModuleOrder.before, earlierModules);
};

const moduleEffectMatchesInput = (effect: ModuleEffect, input: ModuleCreateProposalInput, ownId: string | undefined): boolean => {
  const prefix = input.prefix ?? null;
  const chapters = effect.chapters.after;
  return effect.courseIds.after[0] === input.courseId
    && effect.title.after === input.title
    && (effect.prefix?.after ?? null) === prefix
    && effect.name.after === computeCourseModuleName(prefix, input.title)
    && chapters.length === input.chapters.length
    && chapters.every((chapter, index) => chapter.name === input.chapters[index]?.name
      && sameStrings(chapter.contents.map((entry) => entry.lessonId), input.chapters[index]?.lessons ?? []))
    && appendsOwnModule(effect.courseModuleOrder, ownId);
};

const placedLessonsOf = (item: Pick<GroupItem, 'operation' | 'input'>): string[] => {
  if (item.operation !== 'module.create') return [];
  const chapters = item.input['chapters'];
  if (!Array.isArray(chapters)) return [];
  return chapters.flatMap((chapter) => {
    if (chapter === null || typeof chapter !== 'object' || Array.isArray(chapter)) return [];
    const lessons = chapter['lessons'];
    return Array.isArray(lessons) ? lessons.filter((lesson): lesson is string => typeof lesson === 'string') : [];
  });
};

export type LessonGroupFollowUp = 'placed-later' | null;

export const lessonGroupFollowUp = (items: readonly Pick<GroupItem, 'id' | 'operation' | 'input'>[], index: number): LessonGroupFollowUp => {
  const item = items[index];
  if (item?.operation !== 'lesson.create') return null;
  const reference = changeProposalReference(item.id);
  return items.slice(index + 1).some((later) => placedLessonsOf(later).includes(reference)) ? 'placed-later' : null;
};

const stepOf = (reference: string, options: CourseStructureSentenceOptions): number | null =>
  options.group?.items.find((item) => changeProposalReference(item.id) === reference)?.groupPosition ?? null;

const STAFF_OPEN: CourseStructureSentence = { kind: 'staff-open-new-lessons' };

export const courseStructureSentences = (
  item: Pick<ChangeProposal, 'operation' | 'input' | 'effect'> & Partial<Pick<ChangeProposal, 'id'>>,
  options: CourseStructureSentenceOptions = {},
): CourseStructureSentence[] | null => {
  if (item.operation === 'lesson.create') {
    const lesson = lessonEffectSchema.safeParse(item.effect);
    const input = lessonCreateProposalInputSchema.safeParse(item.input);
    if (!lesson.success || !input.success || lesson.data.name.after !== input.data.name) return null;
    const { group } = options;
    const placedLater = group !== undefined && lessonGroupFollowUp(group.items, group.index) === 'placed-later';
    return [
      { kind: 'lesson-created', name: visibleUntrustedText(lesson.data.name.after) },
      { kind: 'lesson-unplaced' },
      ...(placedLater ? [{ kind: 'lesson-placed-later' } as const] : []),
      STAFF_OPEN,
    ];
  }
  if (item.operation !== 'module.create') return null;
  const module = moduleEffectSchema.safeParse(item.effect);
  const input = moduleCreateProposalInputSchema.safeParse(item.input);
  const ownId = item.id ?? (options.group === undefined ? undefined : options.group.items[options.group.index]?.id);
  if (!module.success || !input.success || !moduleEffectMatchesInput(module.data, input.data, ownId)) return null;
  if (!consistentWithGroup(module.data, input.data, options)) return null;
  const chapters = module.data.chapters.after;
  return [
    { kind: 'module-created', name: visibleUntrustedText(module.data.name.after), courseStep: stepOf(input.data.courseId, options) },
    ...(chapters.length === 0
      ? [{ kind: 'module-no-chapters' } as const]
      : chapters.map((chapter, index) => ({
        kind: 'module-chapter' as const,
        position: index + 1,
        name: visibleUntrustedText(chapter.name),
        lessons: chapter.contents.map((entry) => ({ name: visibleUntrustedText(entry.name), step: stepOf(entry.lessonId, options) })),
      }))),
    { kind: 'module-position', afterSteps: module.data.courseModuleOrder.before.map((reference) => stepOf(reference, options)) },
    STAFF_OPEN,
  ];
};

export const changeProposalChangesCourseStructure = (item: Pick<ChangeProposal, 'operation'>): boolean =>
  item.operation === 'lesson.create' || item.operation === 'module.create';

export const courseReviewSentences = (
  item: Pick<ChangeProposal, 'operation' | 'input' | 'effect'>,
  options: CourseReachSentenceOptions & CourseStructureSentenceOptions = {},
): CourseReviewSentence[] | null =>
  changeProposalChangesCourseStructure(item) ? courseStructureSentences(item, options) : courseReachSentences(item, options);

const reachCourseOf = (item: Pick<ChangeProposal, 'operation' | 'input' | 'target'>): string | null =>
  changeProposalChangesCourseReach(item) ? item.target.id : null;

const PRODUCT_ACCESS_OPERATIONS: readonly string[] = ['product.create', 'product.set-access'];

const productCoursesOf = (item: Pick<ChangeProposal, 'operation' | 'input'>): string[] => {
  if (!PRODUCT_ACCESS_OPERATIONS.includes(item.operation)) return [];
  const items = item.input['accessItems'];
  if (!Array.isArray(items)) return [];
  return items.flatMap((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const courseId = entry['courseId'];
    return typeof courseId === 'string' ? [courseId] : [];
  });
};

export type CourseStructureGroupConflict =
  | { kind: 'course_structure_after_reach'; existingId: string }
  | { kind: 'course_reach_after_structure'; existingId: string }
  | { kind: 'course_structure_after_product'; existingId: string }
  | { kind: 'product_access_after_structure'; existingId: string };

export type LessonContentGroupConflict =
  | { kind: 'lesson_content_repeated'; existingId: string }
  | { kind: 'lesson_content_with_reach'; existingId: string }
  | { kind: 'course_reach_with_lesson_content'; existingId: string };

export type LessonFlagsGroupConflict =
  | { kind: 'lesson_duration_repeated'; existingId: string }
  | { kind: 'lesson_preview_repeated'; existingId: string }
  | { kind: 'lesson_preview_with_content'; existingId: string }
  | { kind: 'lesson_content_with_preview'; existingId: string }
  | { kind: 'lesson_preview_with_placement'; existingId: string }
  | { kind: 'lesson_placement_with_preview'; existingId: string }
  | { kind: 'lesson_preview_with_reach'; existingId: string }
  | { kind: 'course_reach_with_lesson_preview'; existingId: string };

export type CourseDescriptionGroupConflict =
  | { kind: 'course_description_repeated'; existingId: string }
  | { kind: 'course_description_with_reach'; existingId: string }
  | { kind: 'course_reach_with_description'; existingId: string };

export type CourseGroupConflict =
  | CourseReachGroupConflict
  | CourseStructureGroupConflict
  | CourseRenameGroupConflict
  | CourseDescriptionGroupConflict
  | LessonContentGroupConflict
  | LessonFlagsGroupConflict;

type ConflictItem = Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'effect' | 'target'>;

type ConflictCandidate = Pick<ChangeProposal, 'operation' | 'input' | 'target'> & { effect?: ChangeProposal['effect'] };

const structureConflict = (items: readonly ConflictItem[], candidate: ConflictCandidate): CourseStructureGroupConflict | null => {
  const structureCourse = changeProposalStructureCourse(candidate);
  if (structureCourse !== null) {
    const reach = items.find((item) => reachCourseOf(item) === structureCourse);
    if (reach !== undefined) return { kind: 'course_structure_after_reach', existingId: reach.id };
    const product = items.find((item) => productCoursesOf(item).includes(structureCourse));
    if (product !== undefined) return { kind: 'course_structure_after_product', existingId: product.id };
  }
  const reachCourse = reachCourseOf(candidate);
  if (reachCourse !== null) {
    const structure = items.find((item) => changeProposalStructureCourse(item) === reachCourse);
    if (structure !== undefined) return { kind: 'course_reach_after_structure', existingId: structure.id };
  }
  if (candidate.operation === 'product.set-access') {
    const named = productCoursesOf(candidate);
    const structure = items.find((item) => {
      const course = changeProposalStructureCourse(item);
      return course !== null && named.includes(course);
    });
    if (structure !== undefined) return { kind: 'product_access_after_structure', existingId: structure.id };
  }
  return null;
};

export const changeProposalLessonContentTarget = (item: { operation: string; input: ChangeProposal['input'] }): string | null => {
  const id = item.operation === 'lesson.update-content' ? item.input['id'] : undefined;
  return typeof id === 'string' ? id : null;
};

const lessonContentConflict = (items: readonly ConflictItem[], candidate: ConflictCandidate): LessonContentGroupConflict | null => {
  const lessonId = changeProposalLessonContentTarget(candidate);
  if (lessonId !== null) {
    const repeated = items.find((item) => changeProposalLessonContentTarget(item) === lessonId);
    if (repeated !== undefined) return { kind: 'lesson_content_repeated', existingId: repeated.id };
    const reach = items.find(changeProposalChangesCourseReach);
    return reach === undefined ? null : { kind: 'lesson_content_with_reach', existingId: reach.id };
  }
  if (!changeProposalChangesCourseReach(candidate)) return null;
  const content = items.find((item) => changeProposalLessonContentTarget(item) !== null);
  return content === undefined ? null : { kind: 'course_reach_with_lesson_content', existingId: content.id };
};

const lessonTargetOf = (operation: string) => (item: { operation: string; input: ChangeProposal['input'] }): string | null => {
  const id = item.operation === operation ? item.input['id'] : undefined;
  return typeof id === 'string' ? id : null;
};

export const changeProposalLessonDurationTarget = lessonTargetOf('lesson.set-duration');

export const changeProposalLessonPreviewTarget = lessonTargetOf('lesson.set-preview');

const previewCandidateConflict = (items: readonly ConflictItem[], lessonId: string): LessonFlagsGroupConflict | null => {
  const repeated = items.find((item) => changeProposalLessonPreviewTarget(item) === lessonId);
  if (repeated !== undefined) return { kind: 'lesson_preview_repeated', existingId: repeated.id };
  const content = items.find((item) => changeProposalLessonContentTarget(item) === lessonId);
  if (content !== undefined) return { kind: 'lesson_preview_with_content', existingId: content.id };
  const placement = items.find((item) => placedLessonsOf(item).includes(lessonId));
  if (placement !== undefined) return { kind: 'lesson_preview_with_placement', existingId: placement.id };
  const reach = items.find(changeProposalChangesCourseReach);
  return reach === undefined ? null : { kind: 'lesson_preview_with_reach', existingId: reach.id };
};

const lessonFlagsConflict = (items: readonly ConflictItem[], candidate: ConflictCandidate): LessonFlagsGroupConflict | null => {
  const durationLesson = changeProposalLessonDurationTarget(candidate);
  if (durationLesson !== null) {
    const repeated = items.find((item) => changeProposalLessonDurationTarget(item) === durationLesson);
    return repeated === undefined ? null : { kind: 'lesson_duration_repeated', existingId: repeated.id };
  }
  const previewLesson = changeProposalLessonPreviewTarget(candidate);
  if (previewLesson !== null) return previewCandidateConflict(items, previewLesson);
  const previewOf = (lessonId: string | null) => (lessonId === null
    ? undefined
    : items.find((item) => changeProposalLessonPreviewTarget(item) === lessonId));
  const contentPreview = previewOf(changeProposalLessonContentTarget(candidate));
  if (contentPreview !== undefined) return { kind: 'lesson_content_with_preview', existingId: contentPreview.id };
  const placed = placedLessonsOf(candidate);
  const placementPreview = items.find((item) => {
    const lessonId = changeProposalLessonPreviewTarget(item);
    return lessonId !== null && placed.includes(lessonId);
  });
  if (placementPreview !== undefined) return { kind: 'lesson_placement_with_preview', existingId: placementPreview.id };
  if (!changeProposalChangesCourseReach(candidate)) return null;
  const preview = items.find((item) => changeProposalLessonPreviewTarget(item) !== null);
  return preview === undefined ? null : { kind: 'course_reach_with_lesson_preview', existingId: preview.id };
};

export const changeProposalCourseDescriptionTarget = (item: { operation: string; input: ChangeProposal['input'] }): string | null => {
  const id = item.operation === 'course.update' && Object.hasOwn(item.input, 'description') ? item.input['id'] : undefined;
  return typeof id === 'string' ? id : null;
};

const courseDescriptionConflict = (items: readonly ConflictItem[], candidate: ConflictCandidate): CourseDescriptionGroupConflict | null => {
  const courseId = changeProposalCourseDescriptionTarget(candidate);
  if (courseId !== null) {
    const repeated = items.find((item) => changeProposalCourseDescriptionTarget(item) === courseId);
    if (repeated !== undefined) return { kind: 'course_description_repeated', existingId: repeated.id };
    const reach = items.find((item) => reachCourseOf(item) === courseId);
    return reach === undefined ? null : { kind: 'course_description_with_reach', existingId: reach.id };
  }
  const reachCourse = reachCourseOf(candidate);
  if (reachCourse === null) return null;
  const description = items.find((item) => changeProposalCourseDescriptionTarget(item) === reachCourse);
  return description === undefined ? null : { kind: 'course_reach_with_description', existingId: description.id };
};

export const changeProposalCourseGroupConflict = (items: readonly ConflictItem[], candidate: ConflictCandidate): CourseGroupConflict | null =>
  lessonFlagsConflict(items, candidate)
  ?? lessonContentConflict(items, candidate)
  ?? structureConflict(items, candidate)
  ?? courseDescriptionConflict(items, candidate)
  ?? changeProposalCourseRenameConflict(items, candidate)
  ?? changeProposalCourseReachConflict(items, candidate);

const COURSE_DESCRIPTION_CONFLICT_MESSAGES: Readonly<Record<CourseDescriptionGroupConflict['kind'], string>> = {
  course_description_repeated:
    'An earlier item of this group already changes the description of this course; send one description change of this course; nothing was stored',
  course_description_with_reach:
    'An earlier item of this group sets the visibility or sales address of this course, archives it or restores it; send the description change and that course change in separate groups; nothing was stored',
  course_reach_with_description:
    'An earlier item of this group changes the description of this course; send the course change and the description change in separate groups; nothing was stored',
};

const LESSON_CONTENT_CONFLICT_MESSAGES: Readonly<Record<LessonContentGroupConflict['kind'], string>> = {
  lesson_content_repeated:
    'An earlier item of this group already changes the content of this lesson; combine the content changes of this lesson into one item; nothing was stored',
  lesson_content_with_reach:
    'An earlier item of this group sets the visibility or sales address of a course, archives it or restores it; send the lesson content change and that course change in separate groups; nothing was stored',
  course_reach_with_lesson_content:
    'An earlier item of this group changes the content of a lesson; send the course change and the lesson content change in separate groups; nothing was stored',
};

const LESSON_FLAGS_CONFLICT_MESSAGES: Readonly<Record<LessonFlagsGroupConflict['kind'], string>> = {
  lesson_duration_repeated:
    'An earlier item of this group already changes the duration of this lesson; send one duration change of this lesson; nothing was stored',
  lesson_preview_repeated:
    'An earlier item of this group already changes whether this lesson is a free preview lesson; send one preview change of this lesson; nothing was stored',
  lesson_preview_with_content:
    'An earlier item of this group changes the content of this lesson; send the preview change and the content change of this lesson in separate groups; nothing was stored',
  lesson_content_with_preview:
    'An earlier item of this group changes whether this lesson is a free preview lesson; send the content change and the preview change of this lesson in separate groups; nothing was stored',
  lesson_preview_with_placement:
    'An earlier item of this group places this lesson in a module; send the preview change of this lesson in a separate group; nothing was stored',
  lesson_placement_with_preview:
    'An earlier item of this group changes whether a lesson this module places is a free preview lesson; send the module and that preview change in separate groups; nothing was stored',
  lesson_preview_with_reach:
    'An earlier item of this group sets the visibility or sales address of a course, archives it or restores it; send the lesson preview change and that course change in separate groups; nothing was stored',
  course_reach_with_lesson_preview:
    'An earlier item of this group changes whether a lesson is a free preview lesson; send the course change and the lesson preview change in separate groups; nothing was stored',
};

const STRUCTURE_CONFLICT_MESSAGES: Readonly<Record<CourseStructureGroupConflict['kind'], string>> = {
  course_structure_after_reach:
    'An earlier item of this group sets the visibility or sales address of this course, archives it or restores it, so no module of it can join this group; withdraw the group, propose the course, its lessons and its modules in a new group, and propose that course change again once that group is approved, naming the approved course by its id; nothing was stored',
  course_reach_after_structure:
    'An earlier item of this group adds a module to this course, so no item that sets the visibility or sales address of this course, archives it or restores it can join this group; propose the same course change again once this group is approved, naming the approved course by its id; nothing was stored',
  course_structure_after_product:
    'An earlier item of this group grants this course through a product, so no module of it can join this group; withdraw the group, propose the course, its lessons and its modules in a new group with any new product that grants the course after its modules, and change the access of an existing product once that group is approved; nothing was stored',
  product_access_after_structure:
    'An earlier item of this group adds a module to a course this access list names; change the access of an existing product in a separate group; nothing was stored',
};

export const changeProposalCourseGroupConflictError = (conflict: CourseGroupConflict): AppError => {
  switch (conflict.kind) {
    case 'course_structure_after_reach':
    case 'course_reach_after_structure':
    case 'course_structure_after_product':
    case 'product_access_after_structure':
      return appError('conflict', STRUCTURE_CONFLICT_MESSAGES[conflict.kind], { changeProposalGroupItem: conflict.existingId });
    case 'course_reach_repeated':
    case 'course_reach_shares_preview':
    case 'course_rename_after_reach':
    case 'course_reach_unreadable':
      return changeProposalCourseReachConflictError(conflict);
    case 'structure_rename_repeated':
    case 'structure_rename_after_reach':
    case 'course_reach_after_structure_rename':
    case 'structure_rename_after_product':
    case 'product_access_after_structure_rename':
      return changeProposalCourseRenameConflictError(conflict);
    case 'course_description_repeated':
    case 'course_description_with_reach':
    case 'course_reach_with_description':
      return appError('conflict', COURSE_DESCRIPTION_CONFLICT_MESSAGES[conflict.kind], { changeProposalGroupItem: conflict.existingId });
    case 'lesson_content_repeated':
    case 'lesson_content_with_reach':
    case 'course_reach_with_lesson_content':
      return appError('conflict', LESSON_CONTENT_CONFLICT_MESSAGES[conflict.kind], { changeProposalGroupItem: conflict.existingId });
    case 'lesson_duration_repeated':
    case 'lesson_preview_repeated':
    case 'lesson_preview_with_content':
    case 'lesson_content_with_preview':
    case 'lesson_preview_with_placement':
    case 'lesson_placement_with_preview':
    case 'lesson_preview_with_reach':
    case 'course_reach_with_lesson_preview':
      return appError('conflict', LESSON_FLAGS_CONFLICT_MESSAGES[conflict.kind], { changeProposalGroupItem: conflict.existingId });
  }
};
