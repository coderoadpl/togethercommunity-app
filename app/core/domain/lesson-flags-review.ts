import { z } from 'zod';

import type { ChangeProposal } from './change-proposal.js';
import type { CourseReachLabel } from './course-reach.js';
import type { CourseRenameSentence } from './course-rename.js';
import {
  lessonDurationProposalInputSchema,
  lessonPlacingCourseSchema,
  lessonPreviewAllowed,
  lessonPreviewProposalInputSchema,
  type LessonPlacingCourse,
} from './lesson-flags-proposal.js';

export type LessonFlagsSentence =
  | { kind: 'duration-changed'; before: number; after: number }
  | { kind: 'duration-added'; after: number }
  | { kind: 'duration-removed'; before: number }
  | { kind: 'duration-readers' }
  | { kind: 'duration-current-edition' }
  | { kind: 'duration-stale-check' }
  | { kind: 'preview-on' }
  | { kind: 'preview-public-courses'; courses: CourseReachLabel[] }
  | { kind: 'preview-archived-courses'; courses: CourseReachLabel[] }
  | { kind: 'preview-on-stale-check' }
  | { kind: 'preview-off' }
  | { kind: 'preview-off-stale-check' }
  | Extract<CourseRenameSentence, { kind: 'no-grants-change' }>;

export type LessonFlagsReviewFacts = Pick<ChangeProposal, 'operation' | 'input' | 'effect'> & { target: { kind: string; id: string | null } };

export interface LessonFlagsSentenceOptions {
  courses?: readonly CourseReachLabel[];
}

const durationEffectSchema = z.object({
  durationMinutes: z.object({ before: z.number().int().positive().nullable(), after: z.number().int().positive().nullable() }).strict(),
}).strict();

const previewOnEffectSchema = z.object({
  isPreview: z.object({ before: z.literal(false), after: z.literal(true) }).strict(),
  placingCourses: z.object({ before: lessonPlacingCourseSchema.array(), after: lessonPlacingCourseSchema.array() }).strict(),
}).strict();

const previewOffEffectSchema = z.object({
  isPreview: z.object({ before: z.literal(true), after: z.literal(false) }).strict(),
}).strict();

const NO_GRANTS_CHANGE = { kind: 'no-grants-change' } as const;

export const changeProposalSetsLessonFlag = (item: Pick<ChangeProposal, 'operation'>): boolean =>
  item.operation === 'lesson.set-duration' || item.operation === 'lesson.set-preview';

const targetsLesson = (item: LessonFlagsReviewFacts, id: string): boolean => item.target.kind === 'lesson' && item.target.id === id;

const durationChangeSentence = (before: number | null, after: number | null): LessonFlagsSentence | null => {
  if (before !== null && after !== null) return { kind: 'duration-changed', before, after };
  if (after !== null) return { kind: 'duration-added', after };
  return before === null ? null : { kind: 'duration-removed', before };
};

const durationSentences = (item: LessonFlagsReviewFacts): LessonFlagsSentence[] | null => {
  const input = lessonDurationProposalInputSchema.safeParse(item.input);
  const effect = durationEffectSchema.safeParse(item.effect);
  if (!input.success || !effect.success || !targetsLesson(item, input.data.id)) return null;
  const { before, after } = effect.data.durationMinutes;
  if (after !== input.data.durationMinutes || before === after) return null;
  const changed = durationChangeSentence(before, after);
  return changed === null
    ? null
    : [changed, { kind: 'duration-readers' }, { kind: 'duration-current-edition' }, { kind: 'duration-stale-check' }, NO_GRANTS_CHANGE];
};

const sameCourses = (before: readonly LessonPlacingCourse[], after: readonly LessonPlacingCourse[]): boolean =>
  JSON.stringify([...before].sort((a, b) => a.id.localeCompare(b.id))) === JSON.stringify([...after].sort((a, b) => a.id.localeCompare(b.id)));

const labelled = (courses: readonly LessonPlacingCourse[], labels: readonly CourseReachLabel[]): CourseReachLabel[] =>
  courses.map((course) => ({ id: course.id, title: labels.find((label) => label.id === course.id)?.title ?? null }));

const previewCourseSentence = (placing: readonly LessonPlacingCourse[], labels: readonly CourseReachLabel[]): LessonFlagsSentence => {
  const open = placing.filter((course) => course.publiclyVisible && !course.archived);
  return open.length > 0
    ? { kind: 'preview-public-courses', courses: labelled(open, labels) }
    : { kind: 'preview-archived-courses', courses: labelled(placing.filter((course) => course.publiclyVisible), labels) };
};

const previewSentences = (item: LessonFlagsReviewFacts, options: LessonFlagsSentenceOptions): LessonFlagsSentence[] | null => {
  const input = lessonPreviewProposalInputSchema.safeParse(item.input);
  if (!input.success || !targetsLesson(item, input.data.id)) return null;
  if (!input.data.isPreview) {
    return previewOffEffectSchema.safeParse(item.effect).success ? [{ kind: 'preview-off' }, { kind: 'preview-off-stale-check' }, NO_GRANTS_CHANGE] : null;
  }
  const effect = previewOnEffectSchema.safeParse(item.effect);
  if (!effect.success) return null;
  const { before, after } = effect.data.placingCourses;
  if (!sameCourses(before, after) || !lessonPreviewAllowed(before)) return null;
  return [{ kind: 'preview-on' }, previewCourseSentence(before, options.courses ?? []), { kind: 'preview-on-stale-check' }, NO_GRANTS_CHANGE];
};

export const lessonFlagsSentences = (item: LessonFlagsReviewFacts, options: LessonFlagsSentenceOptions = {}): LessonFlagsSentence[] | null => {
  switch (item.operation) {
    case 'lesson.set-duration':
      return durationSentences(item);
    case 'lesson.set-preview':
      return previewSentences(item, options);
    default:
      return null;
  }
};

export const lessonPreviewPlacingCourseIds = (item: Pick<ChangeProposal, 'operation' | 'effect'>): string[] | null => {
  if (item.operation !== 'lesson.set-preview') return null;
  const effect = previewOnEffectSchema.safeParse(item.effect);
  return effect.success ? effect.data.placingCourses.before.filter((course) => course.publiclyVisible).map((course) => course.id) : null;
};
