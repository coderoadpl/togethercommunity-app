import { z } from 'zod';

import type { ChangeProposal } from './change-proposal.js';
import { changeProposalReference } from './change-proposal-group.js';
import { changeProposalChangesCourseReach, changeProposalStructureCourse, courseUpdateSetsDescription, parsedCourseSalesUrl } from './course-proposal.js';
import { appError, type AppError } from './errors.js';
import { visibleUntrustedText } from './visible-text.js';

export const CHANGE_PROPOSAL_COURSE_REACH_LIMITS = {
  placedModules: 200,
  lessonPlacements: 2_000,
} as const;

const CHANGE_PROPOSAL_COURSE_REACH_CAP = 'course_reach_size';

export const changeProposalCourseReachTooLarge = (): AppError => appError(
  'conflict',
  `This course places more than ${String(CHANGE_PROPOSAL_COURSE_REACH_LIMITS.placedModules)} modules or more than ${String(CHANGE_PROPOSAL_COURSE_REACH_LIMITS.lessonPlacements)} lessons in them, which is more than one proposal can review; nothing was stored`,
  { changeProposalCap: CHANGE_PROPOSAL_COURSE_REACH_CAP },
);

export const CHANGE_PROPOSAL_COURSE_REACH_TOO_LARGE_NOTE =
  'The course grew too large to review in one step: it now places more modules or lessons than one proposal can review, so nothing was changed';

export const CHANGE_PROPOSAL_COURSE_REFUSALS = {
  namedByProduct: 'A product\'s access list names this course, so it cannot be archived until no product names it',
  storedSalesUrlBecomesActive:
    'This change would open the course page with its stored sales address, which does not meet the rule for a proposed sales address; propose a new salesUrl (or null) in the same item',
  storedSalesUrlBlocksRestore:
    'This restore would open the course page with its stored sales address, which does not meet the rule for a proposed sales address; have a sales address change approved first (allowed while the course is archived), then propose the restore',
} as const;

const changeProposalCourseReachRepeated = (existingId: string): AppError => appError(
  'conflict',
  'A group changes who can see a course at most once; put every change of this course into one item; nothing was stored',
  { changeProposalGroupItem: existingId },
);

const changeProposalCourseReachSharesPreview = (existingId: string): AppError => appError(
  'conflict',
  'This course shares a preview lesson with a course another item of this group changes who can see; propose them in separate groups; nothing was stored',
  { changeProposalGroupItem: existingId },
);

const changeProposalCourseRenameAfterReach = (existingId: string): AppError => appError(
  'conflict',
  'An earlier item of this group changes who can see this course; put the new name into that item; nothing was stored',
  { changeProposalGroupItem: existingId },
);

const changeProposalCourseReachUnreadable = (): AppError => appError(
  'conflict',
  'The review of who can see this course cannot be built from what the submission recorded; nothing was stored',
);

const flagSchema = z.object({ before: z.boolean(), after: z.boolean() }).strict();

const addressSchema = z.object({ before: z.string().nullable(), after: z.string().nullable() }).strict();

const nameSchema = z.object({ before: z.string(), after: z.string() }).strict();

const idListSchema = z.array(z.string());

const keptSchema = <T extends z.ZodTypeAny>(value: T) => z.object({ before: value, after: value }).strict();

const placementSchema = z.object({
  placedModuleIds: keptSchema(idListSchema).optional(),
  previewLessonIds: keptSchema(idListSchema),
  previewsOpenElsewhere: keptSchema(idListSchema).optional(),
});

export interface CourseReachFacts {
  operation: 'course.update' | 'course.archive' | 'course.restore';
  name: { before: string; after: string } | null;
  publiclyVisible: { before: boolean; after: boolean };
  archived: { before: boolean; after: boolean };
  salesUrl: { before: string | null; after: string | null } | null;
  placement: {
    placedModuleIds: string[] | null;
    previewLessonIds: string[];
    previewsOpenElsewhere: string[] | null;
  } | null;
}

const REACH_OPERATIONS = ['course.update', 'course.archive', 'course.restore'] as const;

const reachOperation = (operation: string): CourseReachFacts['operation'] | null =>
  REACH_OPERATIONS.find((known) => known === operation) ?? null;

export const courseReachFacts = (item: Pick<ChangeProposal, 'operation' | 'input' | 'effect'>): CourseReachFacts | null => {
  const operation = reachOperation(item.operation);
  if (operation === null || !changeProposalChangesCourseReach(item)) return null;
  const { effect } = item;
  const publiclyVisible = flagSchema.safeParse(effect['publiclyVisible']);
  const archived = flagSchema.safeParse(effect['archived']);
  if (!publiclyVisible.success || !archived.success) return null;
  const salesUrl = effect['salesUrl'] === undefined ? null : addressSchema.safeParse(effect['salesUrl']);
  if (salesUrl !== null && !salesUrl.success) return null;
  const name = effect['name'] === undefined ? null : nameSchema.safeParse(effect['name']);
  if (name !== null && !name.success) return null;
  const hasPlacement = effect['previewLessonIds'] !== undefined || effect['previewsOpenElsewhere'] !== undefined || effect['placedModuleIds'] !== undefined;
  const placement = hasPlacement ? placementSchema.safeParse(effect) : null;
  if (placement !== null && !placement.success) return null;
  return {
    operation,
    name: name === null ? null : name.data,
    publiclyVisible: publiclyVisible.data,
    archived: archived.data,
    salesUrl: salesUrl === null ? null : salesUrl.data,
    placement: placement === null ? null : {
      placedModuleIds: placement.data.placedModuleIds?.before ?? null,
      previewLessonIds: placement.data.previewLessonIds.before,
      previewsOpenElsewhere: placement.data.previewsOpenElsewhere?.before ?? null,
    },
  };
};

const pageBefore = (facts: CourseReachFacts): boolean => facts.publiclyVisible.before && !facts.archived.before;

const pageAfter = (facts: CourseReachFacts): boolean => facts.publiclyVisible.after && !facts.archived.after;

export const courseReachActivatesStoredSalesUrl = (
  before: { publiclyVisible: boolean; archived: boolean },
  after: { publiclyVisible: boolean; archived: boolean },
  salesUrlProposed: boolean,
): boolean => !salesUrlProposed && !(before.publiclyVisible && !before.archived) && after.publiclyVisible && !after.archived;

export interface CourseReachLabel {
  id: string;
  title: string | null;
}

export interface CourseSalesAddress {
  address: string;
  site: string | null;
  writtenHost: string | null;
}

export type CourseReachSentence =
  | { kind: 'renamed'; before: string; after: string; publicPage: boolean }
  | { kind: 'page-opens'; modules: CourseReachLabel[]; previewLessons: CourseReachLabel[] }
  | { kind: 'previews-already-open'; lessons: CourseReachLabel[] }
  | { kind: 'page-closes'; previewLessons: CourseReachLabel[] }
  | { kind: 'previews-stay-open'; lessons: CourseReachLabel[] }
  | { kind: 'no-page'; archived: boolean }
  | { kind: 'page-when-restored'; opens: boolean }
  | { kind: 'sales-address-set'; address: CourseSalesAddress }
  | { kind: 'sales-address-changed'; before: CourseSalesAddress; address: CourseSalesAddress }
  | { kind: 'sales-address-kept'; address: CourseSalesAddress }
  | { kind: 'sales-address-removed'; before: CourseSalesAddress }
  | { kind: 'member-access-unchanged' }
  | { kind: 'members-see-outline' }
  | { kind: 'members-list-leaves' }
  | { kind: 'members-list-returns' };

const WRITTEN_AUTHORITY = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/\\?#]*)/u;

const writtenHostOf = (address: string, parsed: URL): string | null => {
  const authority = WRITTEN_AUTHORITY.exec(address)?.[1];
  if (authority === undefined) return null;
  const written = authority.slice(authority.lastIndexOf('@') + 1);
  return parsedCourseSalesUrl(`${parsed.protocol}//${written}`)?.host === parsed.host ? written : null;
};

export const courseSalesAddress = (address: string): CourseSalesAddress => {
  const parsed = parsedCourseSalesUrl(address);
  if (parsed === null || parsed.hostname === '') return { address, site: null, writtenHost: null };
  const written = writtenHostOf(address, parsed);
  return { address, site: parsed.host, writtenHost: written === null || written === parsed.host ? null : written };
};

type TitledIds = ReadonlyArray<{ id: string; title: string | null }>;

/** The titles the owner view reads at view time; they name the ids and never take part in a decision. */
export interface CourseReachLabels {
  modules: TitledIds;
  lessons: TitledIds;
}

const NO_LABELS: CourseReachLabels = { modules: [], lessons: [] };

const titleOf = (titled: TitledIds, id: string): string | null => {
  const title = titled.find((entry) => entry.id === id)?.title ?? null;
  return title === null ? null : visibleUntrustedText(title);
};

const labelled = (ids: readonly string[], titled: TitledIds): CourseReachLabel[] =>
  ids.map((id) => ({ id, title: titleOf(titled, id) }));

export interface CourseReachSentenceOptions {
  labels?: CourseReachLabels;
}

const pageSentences = (facts: CourseReachFacts, options: CourseReachSentenceOptions): CourseReachSentence[] | null => {
  const before = pageBefore(facts);
  const after = pageAfter(facts);
  if (before === after) {
    if (after) return [];
    const sentences: CourseReachSentence[] = [{ kind: 'no-page', archived: facts.archived.after }];
    if (facts.archived.after && facts.publiclyVisible.before !== facts.publiclyVisible.after) {
      sentences.push({ kind: 'page-when-restored', opens: facts.publiclyVisible.after });
    }
    return sentences;
  }
  const { placement } = facts;
  if (placement === null || placement.previewsOpenElsewhere === null) return null;
  const labels = options.labels ?? NO_LABELS;
  const openElsewhere = new Set(placement.previewsOpenElsewhere);
  const moving = placement.previewLessonIds.filter((id) => !openElsewhere.has(id));
  const shared = placement.previewLessonIds.filter((id) => openElsewhere.has(id));
  const sentences: CourseReachSentence[] = [];
  if (after) {
    if (placement.placedModuleIds === null) return null;
    sentences.push({ kind: 'page-opens', modules: labelled(placement.placedModuleIds, labels.modules), previewLessons: labelled(moving, labels.lessons) });
    if (shared.length > 0) sentences.push({ kind: 'previews-already-open', lessons: labelled(shared, labels.lessons) });
  } else {
    sentences.push({ kind: 'page-closes', previewLessons: labelled(moving, labels.lessons) });
    if (shared.length > 0) sentences.push({ kind: 'previews-stay-open', lessons: labelled(shared, labels.lessons) });
  }
  return sentences;
};

const addressSentences = (facts: CourseReachFacts): CourseReachSentence[] => {
  const { salesUrl } = facts;
  if (salesUrl === null) return [];
  const { before, after } = salesUrl;
  if (after === null) return before === null ? [] : [{ kind: 'sales-address-removed', before: courseSalesAddress(before) }];
  if (before === null) return [{ kind: 'sales-address-set', address: courseSalesAddress(after) }];
  if (before !== after) return [{ kind: 'sales-address-changed', before: courseSalesAddress(before), address: courseSalesAddress(after) }];
  return pageAfter(facts) ? [{ kind: 'sales-address-kept', address: courseSalesAddress(after) }] : [];
};

const memberSentences = (facts: CourseReachFacts): CourseReachSentence[] => {
  if (facts.operation === 'course.archive') return [{ kind: 'members-list-leaves' }, { kind: 'members-see-outline' }];
  if (facts.operation === 'course.restore') return [{ kind: 'members-list-returns' }];
  const madePrivate = facts.publiclyVisible.before && !facts.publiclyVisible.after;
  return madePrivate ? [{ kind: 'member-access-unchanged' }, { kind: 'members-see-outline' }] : [{ kind: 'member-access-unchanged' }];
};

export const courseReachSentences = (
  item: Pick<ChangeProposal, 'operation' | 'input' | 'effect'>,
  options: CourseReachSentenceOptions = {},
): CourseReachSentence[] | null => {
  const facts = courseReachFacts(item);
  if (facts === null) return null;
  const page = pageSentences(facts, options);
  if (page === null) return null;
  const renamed: CourseReachSentence[] = facts.name === null || facts.name.before === facts.name.after
    ? []
    : [{ kind: 'renamed', before: visibleUntrustedText(facts.name.before), after: visibleUntrustedText(facts.name.after), publicPage: pageAfter(facts) }];
  return [...renamed, ...page, ...addressSentences(facts), ...memberSentences(facts)];
};

export const courseReachKeptFields = (item: Pick<ChangeProposal, 'operation' | 'input' | 'effect'>): string[] => {
  if (!changeProposalChangesCourseReach(item)) return [];
  return Object.entries(item.effect).flatMap(([field, change]) =>
    'before' in change && JSON.stringify(change.before) === JSON.stringify(change.after) ? [field] : []);
};

type GroupItem = Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'effect' | 'target'>;

export type CourseGroupFollowUp = 'page-changes' | 'renamed' | 'gets-modules' | null;

const changesPublicPage = (item: GroupItem): boolean => {
  if (!changeProposalChangesCourseReach(item)) return false;
  const facts = courseReachFacts(item);
  if (facts === null) return item.operation !== 'course.update' || Object.hasOwn(item.input, 'publiclyVisible');
  return pageBefore(facts) !== pageAfter(facts);
};

const changesName = (item: GroupItem): boolean => {
  if (item.operation !== 'course.update') return false;
  const name = nameSchema.safeParse(item.effect['name']);
  return name.success && name.data.before !== name.data.after;
};

export const courseGroupFollowUp = (items: readonly GroupItem[], index: number): CourseGroupFollowUp => {
  const item = items[index];
  if (item === undefined || changeProposalChangesCourseReach(item) || courseUpdateSetsDescription(item.input)) return null;
  const courseId = item.operation === 'course.create' ? changeProposalReference(item.id) : item.operation === 'course.update' ? item.target.id : null;
  if (courseId === null) return null;
  const later = items.slice(index + 1).filter((entry) => entry.target.id === courseId);
  if (later.some(changesPublicPage)) return 'page-changes';
  if (item.operation === 'course.create' && items.slice(index + 1).some((entry) => changeProposalStructureCourse(entry) === courseId)) return 'gets-modules';
  return item.operation === 'course.update' && later.some(changesName) ? 'renamed' : null;
};

type GroupCandidate = Pick<ChangeProposal, 'operation' | 'input' | 'target'> & { effect?: ChangeProposal['effect'] };

export type CourseReachGroupConflict =
  | { kind: 'course_reach_repeated'; existingId: string }
  | { kind: 'course_reach_shares_preview'; existingId: string }
  | { kind: 'course_rename_after_reach'; existingId: string }
  | { kind: 'course_reach_unreadable' };

export const codeUnitOrder = (left: string, right: string): number => {
  if (left === right) return 0;
  return left < right ? -1 : 1;
};

const readableReach = (item: Pick<ChangeProposal, 'operation' | 'input' | 'effect'>): CourseReachFacts | null =>
  courseReachSentences(item) === null ? null : courseReachFacts(item);

const previewLessonsOf = (item: Pick<ChangeProposal, 'operation' | 'input' | 'effect'>): readonly string[] | null => {
  const facts = readableReach(item);
  return facts?.placement?.previewLessonIds ?? null;
};

export const changeProposalCourseReachConflict = (items: readonly GroupItem[], candidate: GroupCandidate): CourseReachGroupConflict | null => {
  const reach = items.filter((item) => changeProposalChangesCourseReach(item));
  const sameCourse = candidate.target.id === null ? undefined : reach.find((item) => item.target.id === candidate.target.id);
  if (!changeProposalChangesCourseReach(candidate)) {
    if (candidate.operation === 'course.update' && sameCourse !== undefined) return { kind: 'course_rename_after_reach', existingId: sameCourse.id };
    return null;
  }
  if (sameCourse !== undefined) return { kind: 'course_reach_repeated', existingId: sameCourse.id };
  if (candidate.effect === undefined) return null;
  const previews = previewLessonsOf({ ...candidate, effect: candidate.effect });
  if (previews === null) return { kind: 'course_reach_unreadable' };
  for (const item of reach) {
    const earlier = previewLessonsOf(item);
    if (earlier === null) return { kind: 'course_reach_unreadable' };
    if (earlier.some((lessonId) => previews.includes(lessonId))) return { kind: 'course_reach_shares_preview', existingId: item.id };
  }
  return null;
};

export const changeProposalCourseReachConflictError = (conflict: CourseReachGroupConflict): AppError => {
  switch (conflict.kind) {
    case 'course_reach_repeated':
      return changeProposalCourseReachRepeated(conflict.existingId);
    case 'course_reach_shares_preview':
      return changeProposalCourseReachSharesPreview(conflict.existingId);
    case 'course_rename_after_reach':
      return changeProposalCourseRenameAfterReach(conflict.existingId);
    case 'course_reach_unreadable':
      return changeProposalCourseReachUnreadable();
  }
};
