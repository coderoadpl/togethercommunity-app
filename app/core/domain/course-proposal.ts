import { z } from 'zod';

import type { ChangeProposalEffect, ChangeProposalInput, ChangeProposalOwnerView } from './change-proposal.js';
import { hasControlOrBidiCharacters } from './change-proposal-download.js';
import { isChangeProposalReference } from './change-proposal-group.js';
import { courseSchema } from './course.js';
import { proposedMultilineTextProblem } from './lesson-content-proposal.js';
import { shopCourseCatalogIdSchema } from './shop-course-catalog.js';
import { singleLine } from './shipx-sender-proposal.js';
import { strictInput } from './strict-input.js';
import { visibleUntrustedText } from './visible-text.js';

const proposedCourseNameSchema = singleLine(z.string().trim().min(1));

export const courseCreateProposalInputSchema = strictInput(z.object({ name: proposedCourseNameSchema }).strict());

const COURSE_SALES_URL_MAX_LENGTH = 2_000;

const COURSE_SALES_URL_PREFIX = 'https://';

const WHITESPACE = /\s/u;

const UNPAIRED_SURROGATE = /\p{Cs}/u;

const AUTHORITY_END = /[/?#]/u;

export const parsedCourseSalesUrl = (text: string): URL | null => {
  try {
    return new URL(text);
  } catch {
    return null;
  }
};

const writtenAuthority = (text: string): string => {
  const rest = text.slice(COURSE_SALES_URL_PREFIX.length);
  const end = rest.search(AUTHORITY_END);
  return end === -1 ? rest : rest.slice(0, end);
};

const storedSalesUrlSchema = courseSchema.shape.salesUrl;

export const courseSalesUrlPassesProposalRule = (text: string): boolean => {
  if (text.length > COURSE_SALES_URL_MAX_LENGTH || hasControlOrBidiCharacters(text) || WHITESPACE.test(text) || UNPAIRED_SURROGATE.test(text)) return false;
  if (!text.startsWith(COURSE_SALES_URL_PREFIX) || text.includes('\\')) return false;
  const authority = writtenAuthority(text);
  if (authority === '' || authority.includes('@') || authority.includes('%')) return false;
  const url = parsedCourseSalesUrl(text);
  if (url === null || url.protocol !== 'https:' || url.hostname === '' || url.username !== '' || url.password !== '') return false;
  const stored = storedSalesUrlSchema.safeParse(text);
  return stored.success && stored.data === text;
};

const COURSE_SALES_URL_RULE_MESSAGE = `must start with https://, be at most ${String(COURSE_SALES_URL_MAX_LENGTH)} characters long, and contain no spaces, control characters, backslash, user name, password or percent sign in its host`;

const proposedSalesUrlSchema = z.string().refine(courseSalesUrlPassesProposalRule, COURSE_SALES_URL_RULE_MESSAGE);

const COURSE_UPDATE_FIELDS = ['name', 'publiclyVisible', 'salesUrl'] as const;

const courseUpdateFields = z.object({
  name: proposedCourseNameSchema.optional(),
  publiclyVisible: z.boolean().optional(),
  salesUrl: proposedSalesUrlSchema.nullable().optional(),
}).strict();

const namesAField = (input: Partial<Record<(typeof COURSE_UPDATE_FIELDS)[number], unknown>>): boolean =>
  COURSE_UPDATE_FIELDS.some((field) => input[field] !== undefined);

const AT_LEAST_ONE_FIELD = { message: 'A course update names at least one of name, publiclyVisible and salesUrl' };

const AT_LEAST_ONE_BODY_FIELD = { message: 'A course update names at least one of name, publiclyVisible, salesUrl and description' };

export const courseUpdateProposalInputSchema = strictInput(
  courseUpdateFields.extend({ id: shopCourseCatalogIdSchema }).strict().refine(namesAField, AT_LEAST_ONE_FIELD),
);

export type CourseUpdateProposalInput = z.output<typeof courseUpdateProposalInputSchema>;

export const COURSE_DESCRIPTION_MAX_LENGTH = 5_000;

const DESCRIPTION_ALONE = 'Send the description as its own item';

const proposedCourseDescriptionSchema = z.string()
  .max(COURSE_DESCRIPTION_MAX_LENGTH, `at most ${COURSE_DESCRIPTION_MAX_LENGTH.toLocaleString('en-US')} characters`)
  .superRefine((text, ctx) => {
    const problem = proposedMultilineTextProblem(text, 'the description');
    if (problem !== null) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  });

const setsDescription = (input: unknown): input is object =>
  input !== null && typeof input === 'object' && !Array.isArray(input) && Object.hasOwn(input, 'description');

export const courseUpdateSetsDescription = (input: unknown): boolean => setsDescription(input);

// zod's flatten() collects field errors in a plain object, so a path named after an Object.prototype member makes it throw.
const fieldIssuePath = (field: string): string[] => (Object.hasOwn(Object.prototype, field) ? [] : [field]);

// Runs before `schema` parses any field, so a sibling of the description is refused by name whatever its value or type.
const descriptionAlone = <T extends z.ZodTypeAny>(schema: T, allowed: readonly string[]): z.ZodEffects<T> => new z.ZodEffects<T>({
  schema,
  typeName: z.ZodFirstPartyTypeKind.ZodEffects,
  effect: {
    type: 'preprocess',
    transform: (raw, ctx) => {
      if (!setsDescription(raw)) return raw;
      for (const field of Object.keys(raw)) {
        if (field !== 'description' && !allowed.includes(field)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: fieldIssuePath(field), message: DESCRIPTION_ALONE, fatal: true });
        }
      }
      return raw;
    },
  },
});

export const courseDescriptionProposalInputSchema = descriptionAlone(strictInput(z.object({
  id: shopCourseCatalogIdSchema,
  description: proposedCourseDescriptionSchema,
}).strict()), ['id']);

export type CourseDescriptionProposalInput = z.output<typeof courseDescriptionProposalInputSchema>;

export const courseUpdateVariantsInputSchema = z.union([courseDescriptionProposalInputSchema, courseUpdateProposalInputSchema]);

export const courseUpdateProposalBodySchema = descriptionAlone(strictInput(
  courseUpdateFields.extend({ description: proposedCourseDescriptionSchema.optional() }).strict()
    .refine((body) => body.description !== undefined || namesAField(body), AT_LEAST_ONE_BODY_FIELD),
), []);

const courseIdProposalInputSchema = strictInput(z.object({ courseId: shopCourseCatalogIdSchema }).strict());

export type CourseIdProposalInput = z.output<typeof courseIdProposalInputSchema>;

export const courseArchiveProposalInputSchema = courseIdProposalInputSchema;

export const courseRestoreProposalInputSchema = courseIdProposalInputSchema;

const courseUpdateChangesReach = (input: ChangeProposalInput): boolean =>
  Object.hasOwn(input, 'publiclyVisible') || Object.hasOwn(input, 'salesUrl');

export const changeProposalChangesCourseReach = (item: { operation: string; input: ChangeProposalInput }): boolean =>
  item.operation === 'course.archive' || item.operation === 'course.restore'
  || (item.operation === 'course.update' && courseUpdateChangesReach(item.input));

export const changeProposalStructureCourse = (item: { operation: string; input: ChangeProposalInput }): string | null => {
  const courseId = item.operation === 'module.create' ? item.input['courseId'] : undefined;
  return typeof courseId === 'string' ? courseId : null;
};

export type ChangeProposalCourseReview =
  | { operation: 'course.create'; name: string }
  | { operation: 'course.update'; nameBefore: string; nameAfter: string; publiclyVisible: boolean | null };

const nameChangeSchema = z.object({ before: z.string(), after: z.string() });

type CourseRenameFacts = Pick<ChangeProposalOwnerView, 'operation' | 'input' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'targetLabel'>>;

const recordedRename = (proposal: CourseRenameFacts): z.infer<typeof nameChangeSchema> | null => {
  if (proposal.operation !== 'course.update' || courseUpdateSetsDescription(proposal.input)) return null;
  const name = nameChangeSchema.safeParse(proposal.effect['name']);
  return name.success ? name.data : null;
};

const changedLiveName = (before: string, live: string | null | undefined): string | null =>
  live == null || live === before ? null : visibleUntrustedText(live);

export const changeProposalGroupCourseNameDrift = (items: readonly (CourseRenameFacts & Partial<Pick<ChangeProposalOwnerView, 'groupPosition'>>)[]): ReadonlyMap<string, string> => {
  const seen = new Set<string>();
  const drift = new Map<string, string>();
  for (const item of [...items].sort((left, right) => (left.groupPosition ?? 0) - (right.groupPosition ?? 0))) {
    const id = item.input['id'];
    if (typeof id !== 'string' || isChangeProposalReference(id) || seen.has(id)) continue;
    const rename = recordedRename(item);
    if (rename === null || rename.before === rename.after) continue;
    seen.add(id);
    const name = changedLiveName(rename.before, item.targetLabel);
    if (name !== null) drift.set(id, name);
  }
  return drift;
};

const createdNameSchema = z.object({ before: z.null(), after: z.string() });

// A rename of a course that is public and not archived changes its public page, so the review carries the live visibility; null when no live course is read.
export const changeProposalCourseReview = (
  proposal: Pick<ChangeProposalOwnerView, 'operation' | 'input' | 'effect' | 'targetCourse'>,
): ChangeProposalCourseReview | null => {
  if (proposal.operation === 'course.create') {
    const created = createdNameSchema.safeParse(proposal.effect['name']);
    return created.success ? { operation: 'course.create', name: visibleUntrustedText(created.data.after) } : null;
  }
  if (courseUpdateChangesReach(proposal.input)) return null;
  const renamed = recordedRename(proposal);
  if (renamed === null) return null;
  return {
    operation: 'course.update',
    nameBefore: visibleUntrustedText(renamed.before),
    nameAfter: visibleUntrustedText(renamed.after),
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

// Without a recorded reach the summary falls back to the live course, and for a course created earlier in the same group,
// which the group creates private, to no public page. A reach update has its own review and no summary here.
export const changeProposalCourseSummary = (
  proposal: CourseRenameFacts & Pick<ChangeProposalOwnerView, 'targetCourse'>,
  liveNameChangedTo?: string | null,
): ChangeProposalCourseSummary | null => {
  const review = changeProposalCourseReview(proposal);
  if (review === null) return null;
  if (review.operation === 'course.update') {
    const recorded = recordedReach(proposal.effect);
    const id = proposal.input['id'];
    const rename = recordedRename(proposal);
    return {
      operation: review.operation,
      nameBefore: review.nameBefore,
      nameAfter: review.nameAfter,
      liveNameChangedTo: liveNameChangedTo !== undefined ? liveNameChangedTo
        : typeof id === 'string' && !isChangeProposalReference(id) && rename !== null && rename.before !== rename.after ? changedLiveName(rename.before, proposal.targetLabel) : null,
      publicPage: publicPageOf(recorded, proposal.targetCourse ?? null, proposal.input['id']),
      reviewedFields: recorded === null ? ['name'] : ['name', ...REACH_FIELDS],
    };
  }
  const fields = privateEmptyFields(proposal.effect);
  return { ...review, privateAndEmpty: fields !== null, reviewedFields: fields ?? ['exists', 'name'] };
};
