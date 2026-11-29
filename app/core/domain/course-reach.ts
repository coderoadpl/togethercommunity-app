import { z } from 'zod';

import type { ChangeProposal } from './change-proposal.js';
import { changeProposalChangesCourseReach } from './course-proposal.js';
import { appError, type AppError } from './errors.js';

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
} as const;

export const changeProposalCourseReachRepeated = (existingId: string): AppError => appError(
  'conflict',
  'A group changes who can see a course at most once; put every change of this course into one item; nothing was stored',
  { changeProposalGroupItem: existingId },
);

export const changeProposalCourseReachSummaryUnavailable = (): AppError => appError(
  'conflict',
  'The review of who can see the courses of this group cannot be computed from its own items; nothing was stored',
);

const flagSchema = z.object({ before: z.boolean(), after: z.boolean() }).strict();

const addressSchema = z.object({ before: z.string().nullable(), after: z.string().nullable() }).strict();

const nameSchema = z.object({ before: z.string(), after: z.string() }).strict();

const idListSchema = z.array(z.string());

const openElsewhereSchema = z.array(z.object({ lessonId: z.string(), courseId: z.string() }).strict());

const keptSchema = <T extends z.ZodTypeAny>(value: T) => z.object({ before: value, after: value }).strict();

const placementSchema = z.object({
  placedModuleIds: keptSchema(idListSchema).optional(),
  previewLessonIds: keptSchema(idListSchema),
  previewsOpenElsewhere: keptSchema(openElsewhereSchema),
});

interface CourseReachOpenElsewhere {
  lessonId: string;
  courseId: string;
}

export interface CourseReachFacts {
  operation: 'course.update' | 'course.archive' | 'course.restore';
  name: { before: string; after: string } | null;
  publiclyVisible: { before: boolean; after: boolean };
  archived: { before: boolean; after: boolean };
  salesUrl: { before: string | null; after: string | null } | null;
  placement: {
    placedModuleIds: string[] | null;
    previewLessonIds: string[];
    previewsOpenElsewhere: CourseReachOpenElsewhere[];
  } | null;
}

const REACH_OPERATIONS = ['course.update', 'course.archive', 'course.restore'] as const;

const reachOperation = (operation: string): CourseReachFacts['operation'] | null =>
  REACH_OPERATIONS.find((known) => known === operation) ?? null;

/** The facts a reach item recorded at submission, which its approval compares; null when the effect is not one this release stores. */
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
      previewsOpenElsewhere: placement.data.previewsOpenElsewhere.before,
    },
  };
};

const pageBefore = (facts: CourseReachFacts): boolean => facts.publiclyVisible.before && !facts.archived.before;

const pageAfter = (facts: CourseReachFacts): boolean => facts.publiclyVisible.after && !facts.archived.after;

/** True when the item opens the public page of a course whose stored sales address it does not replace. */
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
  host: string | null;
  asciiHost: string | null;
}

export type CourseReachSentence =
  | { kind: 'renamed'; before: string; after: string; publicPage: boolean }
  | { kind: 'page-opens'; modules: CourseReachLabel[]; previewLessons: CourseReachLabel[] }
  | { kind: 'previews-already-open'; lessons: CourseReachLabel[] }
  | { kind: 'page-closes'; previewLessons: CourseReachLabel[] }
  | { kind: 'previews-stay-open'; lessons: CourseReachLabel[] }
  | { kind: 'no-page'; archived: boolean }
  | { kind: 'page-when-restored'; opens: boolean }
  | { kind: 'sales-address-active'; address: CourseSalesAddress }
  | { kind: 'sales-address-unused'; address: CourseSalesAddress }
  | { kind: 'sales-address-removed'; pageShown: boolean }
  | { kind: 'member-access-unchanged' }
  | { kind: 'members-without-page'; archived: boolean }
  | { kind: 'members-list-leaves' }
  | { kind: 'members-list-returns' };

const NON_ASCII = /[^\u0000-\u007F]/u;

const AUTHORITY = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)/u;

/** The host as the stored address writes it; when it holds characters outside ASCII, also the ASCII form a browser resolves. */
export const courseSalesAddress = (address: string): CourseSalesAddress => {
  const authority = AUTHORITY.exec(address)?.[1] ?? null;
  const written = authority === null ? null : authority.slice(authority.lastIndexOf('@') + 1).replace(/:\d*$/u, '');
  const host = written === null || written === '' ? null : written;
  if (host === null || !NON_ASCII.test(host)) return { address, host, asciiHost: null };
  let ascii: string | null = null;
  try {
    ascii = new URL(address).hostname;
  } catch {
    ascii = null;
  }
  return { address, host, asciiHost: ascii === null || ascii === host ? null : ascii };
};

type TitledIds = ReadonlyArray<{ id: string; title: string | null }>;

/** The titles the owner view reads at view time; they name the ids and never take part in a decision. */
export interface CourseReachLabels {
  modules: TitledIds;
  lessons: TitledIds;
}

const NO_LABELS: CourseReachLabels = { modules: [], lessons: [] };

const titleOf = (titled: TitledIds, id: string): string | null => titled.find((entry) => entry.id === id)?.title ?? null;

const labelled = (ids: readonly string[], titled: TitledIds): CourseReachLabel[] =>
  ids.map((id) => ({ id, title: titleOf(titled, id) }));

export interface CourseReachSentenceOptions {
  labels?: CourseReachLabels;
  /** Preview lessons whose shared-preview sentence the group summary states instead, from the final state of the group. */
  summarizedLessonIds?: ReadonlySet<string>;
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
  if (placement === null) return null;
  const labels = options.labels ?? NO_LABELS;
  const summarized = options.summarizedLessonIds ?? new Set<string>();
  const openElsewhere = new Set(placement.previewsOpenElsewhere.map((entry) => entry.lessonId));
  const moving = placement.previewLessonIds.filter((id) => !openElsewhere.has(id));
  const shared = placement.previewLessonIds.filter((id) => openElsewhere.has(id) && !summarized.has(id));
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
  const shown = pageAfter(facts);
  if (salesUrl.after === null) return salesUrl.before === null ? [] : [{ kind: 'sales-address-removed', pageShown: shown }];
  if (shown) return [{ kind: 'sales-address-active', address: courseSalesAddress(salesUrl.after) }];
  return salesUrl.before === salesUrl.after ? [] : [{ kind: 'sales-address-unused', address: courseSalesAddress(salesUrl.after) }];
};

const memberSentences = (facts: CourseReachFacts): CourseReachSentence[] => {
  const shown = pageAfter(facts);
  if (facts.operation === 'course.archive') return [{ kind: 'members-list-leaves' }, { kind: 'members-without-page', archived: true }];
  if (facts.operation === 'course.restore') {
    return shown ? [{ kind: 'members-list-returns' }] : [{ kind: 'members-list-returns' }, { kind: 'members-without-page', archived: false }];
  }
  return shown ? [{ kind: 'member-access-unchanged' }] : [{ kind: 'member-access-unchanged' }, { kind: 'members-without-page', archived: facts.archived.after }];
};

/**
 * The review of one reach item, composed per dimension from the transition of each fact the item recorded; the panel
 * and the owner CLI render these descriptors. Null when the stored effect is not one this release can review.
 */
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
    : [{ kind: 'renamed', before: facts.name.before, after: facts.name.after, publicPage: pageAfter(facts) }];
  return [...renamed, ...page, ...addressSentences(facts), ...memberSentences(facts)];
};

/** Entries the operation records unchanged so its approval compares them; they are facts the review states, not changes. */
export const courseReachKeptFields = (item: Pick<ChangeProposal, 'operation' | 'input' | 'effect'>): string[] => {
  if (!changeProposalChangesCourseReach(item)) return [];
  return Object.entries(item.effect).flatMap(([field, change]) =>
    'before' in change && JSON.stringify(change.before) === JSON.stringify(change.after) ? [field] : []);
};

type GroupItem = Pick<ChangeProposal, 'id' | 'operation' | 'input' | 'effect' | 'target'>;

/** The earlier item of the group that already changes who can see the same course, compared by its live id or reference. */
export const changeProposalCourseReachRepeat = (
  items: readonly GroupItem[],
  candidate: Pick<ChangeProposal, 'operation' | 'input' | 'target'>,
): string | null => {
  if (!changeProposalChangesCourseReach(candidate) || candidate.target.id === null) return null;
  return items.find((item) => changeProposalChangesCourseReach(item) && item.target.id === candidate.target.id)?.id ?? null;
};

interface CourseReachGroupLesson {
  lesson: CourseReachLabel;
  openAfterGroup: boolean;
}

export interface CourseReachGroupSummary {
  lessons: CourseReachGroupLesson[];
  /** Per item id, the preview lessons whose shared-preview sentence the summary replaces. */
  summarizedLessonIds: ReadonlyMap<string, ReadonlySet<string>>;
}

export const codeUnitOrder = (left: string, right: string): number => {
  if (left === right) return 0;
  return left < right ? -1 : 1;
};

/**
 * When a preview lesson stays open through another public course that the same group also changes, the final state of
 * the lesson is computed from the group's own items: each course keeps the page state its one reach item leaves, and a
 * course no item changes keeps the public page its recording saw. Null when an item's stored effect cannot be read.
 */
export const courseReachGroupSummary = (
  items: readonly GroupItem[],
  labels: CourseReachLabels = NO_LABELS,
): CourseReachGroupSummary | null => {
  const reach: Array<{ item: GroupItem; facts: CourseReachFacts }> = [];
  for (const item of items) {
    if (!changeProposalChangesCourseReach(item)) continue;
    const facts = courseReachFacts(item);
    if (facts === null) return null;
    reach.push({ item, facts });
  }
  const finalPage = new Map<string, boolean>();
  for (const { item, facts } of reach) if (item.target.id !== null) finalPage.set(item.target.id, pageAfter(facts));
  const summarized = new Map<string, Set<string>>();
  const placing = new Map<string, Set<string>>();
  for (const { item, facts } of reach) {
    if (facts.placement === null || item.target.id === null) continue;
    for (const lessonId of facts.placement.previewLessonIds) placing.set(lessonId, (placing.get(lessonId) ?? new Set()).add(item.target.id));
    for (const { lessonId, courseId } of facts.placement.previewsOpenElsewhere) {
      placing.set(lessonId, (placing.get(lessonId) ?? new Set()).add(courseId));
      if (courseId !== item.target.id && finalPage.has(courseId) && (pageBefore(facts) !== pageAfter(facts))) {
        summarized.set(item.id, (summarized.get(item.id) ?? new Set()).add(lessonId));
      }
    }
  }
  const lessonIds = [...new Set([...summarized.values()].flatMap((ids) => [...ids]))].sort(codeUnitOrder);
  return {
    lessons: lessonIds.map((lessonId) => ({
      lesson: { id: lessonId, title: titleOf(labels.lessons, lessonId) },
      openAfterGroup: [...placing.get(lessonId) ?? []].some((courseId) => finalPage.get(courseId) ?? true),
    })),
    summarizedLessonIds: summarized,
  };
};
