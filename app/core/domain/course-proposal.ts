import { z } from 'zod';

import { changeProposalIdentifierSchema, type ChangeProposalOwnerView } from './change-proposal.js';
import { singleLine } from './shipx-sender-proposal.js';
import { strictInput } from './strict-input.js';

const proposedCourseNameSchema = singleLine(z.string().trim().min(1));

export const courseCreateProposalInputSchema = strictInput(z.object({ name: proposedCourseNameSchema }).strict());

export type CourseCreateProposalInput = z.input<typeof courseCreateProposalInputSchema>;

export const courseUpdateProposalInputSchema = strictInput(z.object({
  id: changeProposalIdentifierSchema,
  name: proposedCourseNameSchema,
}).strict());

export type CourseUpdateProposalInput = z.input<typeof courseUpdateProposalInputSchema>;

export type ChangeProposalCourseReview =
  | { operation: 'course.create'; name: string }
  | { operation: 'course.update'; nameBefore: string; nameAfter: string; publiclyVisible: boolean | null };

const nameChangeSchema = z.object({ before: z.string(), after: z.string() });

const createdNameSchema = z.object({ before: z.null(), after: z.string() });

// A rename of a publicly visible course changes its public page, so the review carries that visibility; null once the course is gone.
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
