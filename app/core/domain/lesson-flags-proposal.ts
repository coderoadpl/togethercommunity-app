import { z } from 'zod';

import { shopCourseCatalogIdSchema } from './shop-course-catalog.js';
import { strictInput } from './strict-input.js';

export const LESSON_DURATION_PROPOSAL_MAX_MINUTES = 1440;

const lessonDurationFields = z.object({
  durationMinutes: z.number().int().positive().max(LESSON_DURATION_PROPOSAL_MAX_MINUTES).nullable(),
}).strict();

export const lessonDurationProposalBodySchema = strictInput(lessonDurationFields);

export const lessonDurationProposalInputSchema = strictInput(lessonDurationFields.extend({ id: shopCourseCatalogIdSchema }).strict());

export type LessonDurationProposalInput = z.output<typeof lessonDurationProposalInputSchema>;

const lessonPreviewFields = z.object({ isPreview: z.boolean() }).strict();

export const lessonPreviewProposalBodySchema = strictInput(lessonPreviewFields);

export const lessonPreviewProposalInputSchema = strictInput(lessonPreviewFields.extend({ id: shopCourseCatalogIdSchema }).strict());

export type LessonPreviewProposalInput = z.output<typeof lessonPreviewProposalInputSchema>;

export const LESSON_PREVIEW_NEEDS_PUBLIC_COURSE = 'Preview requires a publicly visible course';

export const lessonPlacingCourseSchema = z.object({
  id: z.string(),
  publiclyVisible: z.boolean(),
  archived: z.boolean(),
}).strict();

export type LessonPlacingCourse = z.output<typeof lessonPlacingCourseSchema>;

export const lessonPreviewAllowed = (placingCourses: readonly LessonPlacingCourse[]): boolean =>
  placingCourses.some((course) => course.publiclyVisible);
