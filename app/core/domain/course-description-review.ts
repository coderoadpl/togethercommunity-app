import { z } from 'zod';

import type { ChangeProposal } from './change-proposal.js';
import { courseDescriptionProposalInputSchema, courseUpdateSetsDescription } from './course-proposal.js';
import type { CourseRenameSentence } from './course-rename.js';
import { visibleUntrustedText } from './visible-text.js';

export type CourseDescriptionSentence =
  | { kind: 'description-set' }
  | { kind: 'description-cleared' }
  | { kind: 'description-unchanged' }
  | { kind: 'description-readers-public' }
  | { kind: 'description-readers-private' }
  | { kind: 'description-readers-archived'; publiclyVisible: boolean }
  | { kind: 'description-stale-check' }
  | Extract<CourseRenameSentence, { kind: 'no-grants-change' }>;

export interface CourseDescriptionReview {
  sentences: CourseDescriptionSentence[];
  before: string[];
  after: string[];
}

export type CourseDescriptionReviewFacts = Pick<ChangeProposal, 'operation' | 'input' | 'effect'> & { target: { kind: string; id: string | null } };

const keptFlagSchema = z.object({ before: z.boolean(), after: z.boolean() }).strict().refine((flag) => flag.before === flag.after);

const descriptionEffectSchema = z.object({
  description: z.object({ before: z.string(), after: z.string() }).strict(),
  publiclyVisible: keptFlagSchema,
  archived: keptFlagSchema,
}).strict();

export const changeProposalSetsCourseDescription = (item: Pick<ChangeProposal, 'operation' | 'input'>): boolean =>
  item.operation === 'course.update' && courseUpdateSetsDescription(item.input);

const readersSentence = (publiclyVisible: boolean, archived: boolean): CourseDescriptionSentence => {
  if (archived) return { kind: 'description-readers-archived', publiclyVisible };
  return publiclyVisible ? { kind: 'description-readers-public' } : { kind: 'description-readers-private' };
};

const shownLines = (text: string): string[] => (text === '' ? [] : text.split('\n').map(visibleUntrustedText));

export const courseDescriptionReview = (item: CourseDescriptionReviewFacts): CourseDescriptionReview | null => {
  if (!changeProposalSetsCourseDescription(item)) return null;
  const input = courseDescriptionProposalInputSchema.safeParse(item.input);
  const effect = descriptionEffectSchema.safeParse(item.effect);
  if (!input.success || !effect.success || item.target.kind !== 'course' || item.target.id !== input.data.id) return null;
  const { description, publiclyVisible, archived } = effect.data;
  if (description.after !== input.data.description) return null;
  const sentences: CourseDescriptionSentence[] = description.before === description.after
    ? [{ kind: 'description-unchanged' }]
    : [{ kind: description.after === '' ? 'description-cleared' : 'description-set' }, readersSentence(publiclyVisible.before, archived.before)];
  return {
    sentences: [...sentences, { kind: 'description-stale-check' }, { kind: 'no-grants-change' }],
    before: shownLines(description.before),
    after: shownLines(description.after),
  };
};

export const changeProposalStoredDescriptionFits = (item: CourseDescriptionReviewFacts): boolean =>
  !changeProposalSetsCourseDescription(item) || courseDescriptionReview(item) !== null;
