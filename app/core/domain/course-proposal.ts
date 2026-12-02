import { z } from 'zod';

import type { ChangeProposalEffect, ChangeProposalOwnerView } from './change-proposal.js';
import { isChangeProposalReference } from './change-proposal-group.js';
import { shopCourseCatalogIdSchema } from './shop-course-catalog.js';
import { singleLine } from './shipx-sender-proposal.js';
import { strictInput } from './strict-input.js';

const proposedCourseNameSchema = singleLine(z.string().trim().min(1));

export const courseCreateProposalInputSchema = strictInput(z.object({ name: proposedCourseNameSchema }).strict());

export const courseUpdateProposalInputSchema = strictInput(z.object({
  id: shopCourseCatalogIdSchema,
  name: proposedCourseNameSchema,
}).strict());

export type ChangeProposalCourseReview =
  | { operation: 'course.create'; name: string }
  | { operation: 'course.update'; nameBefore: string; nameAfter: string; publiclyVisible: boolean | null };

const nameChangeSchema = z.object({ before: z.string(), after: z.string() });

const createdNameSchema = z.object({ before: z.null(), after: z.string() });

// A rename of a course that is public and not archived changes its public page, so the review carries the live visibility; null when no live course is read.
export const changeProposalCourseReview = (
  proposal: Pick<ChangeProposalOwnerView, 'operation' | 'effect' | 'targetCourse'>,
): ChangeProposalCourseReview | null => {
  if (proposal.operation === 'course.create') {
    const created = createdNameSchema.safeParse(proposal.effect['name']);
    return created.success ? { operation: 'course.create', name: created.data.after } : null;
  }
  if (proposal.operation !== 'course.update') return null;
  const renamed = nameChangeSchema.safeParse(proposal.effect['name']);
  if (!renamed.success) return null;
  return {
    operation: 'course.update',
    nameBefore: renamed.data.before,
    nameAfter: renamed.data.after,
    publiclyVisible: proposal.targetCourse?.publiclyVisible ?? null,
  };
};

const createdAs = <T extends z.ZodTypeAny>(after: T) => z.object({ before: z.null(), after }).strict();

const privateEmptyCourseEffectShape = {
  exists: z.object({ before: z.literal(false), after: z.literal(true) }).strict(),
  name: createdAs(z.string()),
  publiclyVisible: createdAs(z.literal(false)),
  moduleOrder: createdAs(z.tuple([])),
  description: createdAs(z.union([z.literal(''), z.null()])).optional(),
  archived: createdAs(z.literal(false)).optional(),
  imageUrl: createdAs(z.null()).optional(),
  salesUrl: createdAs(z.null()).optional(),
};

const privateEmptyCourseEffectSchema = z.object(privateEmptyCourseEffectShape);

type ChangeProposalCoursePublicPage = 'shown' | 'unknown' | 'none' | 'changed';

export type ChangeProposalCourseSummary =
  | { operation: 'course.create'; name: string; privateAndEmpty: boolean; reviewedFields: string[] }
  | { operation: 'course.update'; nameBefore: string; nameAfter: string; liveNameChangedTo: string | null; publicPage: ChangeProposalCoursePublicPage; reviewedFields: string[] };

const unchangedFlagSchema = z.object({ before: z.boolean(), after: z.boolean() }).strict().refine((flag) => flag.before === flag.after);

const REACH_FIELDS = ['publiclyVisible', 'archived'] as const;

interface CourseReach {
  publiclyVisible: boolean;
  archived: boolean;
}

const recordedReach = (effect: ChangeProposalEffect): CourseReach | null => {
  const publiclyVisible = unchangedFlagSchema.safeParse(effect['publiclyVisible']);
  const archived = unchangedFlagSchema.safeParse(effect['archived']);
  return publiclyVisible.success && archived.success
    ? { publiclyVisible: publiclyVisible.data.before, archived: archived.data.before }
    : null;
};

const sameReach = (left: CourseReach, right: CourseReach): boolean =>
  left.publiclyVisible === right.publiclyVisible && left.archived === right.archived;

// An approval ends stale when the live reach differs from the recorded one, so the recorded reach is the one approval
// meets; the live one only stands in when the effect records none.
const publicPageOf = (recorded: CourseReach | null, live: CourseReach | null, id: unknown): ChangeProposalCoursePublicPage => {
  if (recorded !== null && live !== null && !sameReach(recorded, live)) return 'changed';
  const reach = recorded ?? live;
  if (reach !== null) return reach.publiclyVisible && !reach.archived ? 'shown' : 'none';
  return typeof id === 'string' && isChangeProposalReference(id) ? 'none' : 'unknown';
};

const privateEmptyFields = (effect: ChangeProposalEffect): string[] | null =>
  privateEmptyCourseEffectSchema.safeParse(effect).success ? Object.keys(effect).filter((field) => Object.hasOwn(privateEmptyCourseEffectShape, field)) : null;

type CourseRenameFacts = Pick<ChangeProposalOwnerView, 'operation' | 'input' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'targetLabel'>>;

const liveRenameId = (proposal: CourseRenameFacts): string | null => {
  const id = proposal.input['id'];
  return proposal.operation === 'course.update' && typeof id === 'string' && !isChangeProposalReference(id) ? id : null;
};

const changedLiveName = (proposal: CourseRenameFacts): string | null => {
  const liveName = proposal.targetLabel ?? null;
  if (liveName === null || liveRenameId(proposal) === null) return null;
  const name = nameChangeSchema.safeParse(proposal.effect['name']);
  return name.success && name.data.before !== liveName ? liveName : null;
};

export const changeProposalGroupCourseNameDrift = (items: readonly CourseRenameFacts[]): ReadonlyMap<string, string> => {
  const seen = new Set<string>();
  const drift = new Map<string, string>();
  for (const item of items) {
    const id = liveRenameId(item);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    const name = changedLiveName(item);
    if (name !== null) drift.set(id, name);
  }
  return drift;
};

// A course created earlier in the same group is private when this release renames it, so a rename of a reference shows no public page.
export const changeProposalCourseSummary = (
  proposal: CourseRenameFacts & Pick<ChangeProposalOwnerView, 'targetCourse'>,
  liveNameChangedTo = changedLiveName(proposal),
): ChangeProposalCourseSummary | null => {
  const review = changeProposalCourseReview(proposal);
  if (review === null) return null;
  if (review.operation === 'course.update') {
    const recorded = recordedReach(proposal.effect);
    return {
      operation: review.operation,
      nameBefore: review.nameBefore,
      nameAfter: review.nameAfter,
      liveNameChangedTo,
      publicPage: publicPageOf(recorded, proposal.targetCourse ?? null, proposal.input['id']),
      reviewedFields: recorded === null ? ['name'] : ['name', ...REACH_FIELDS],
    };
  }
  const fields = privateEmptyFields(proposal.effect);
  return { ...review, privateAndEmpty: fields !== null, reviewedFields: fields ?? ['exists', 'name'] };
};
