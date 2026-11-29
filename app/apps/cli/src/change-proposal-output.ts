import {
  changeProposalChangesCourseReach,
  changeProposalCourseSummary,
  courseReachGroupSummary,
  courseReachKeptFields,
  courseReachSentences,
  changeProposalCreatedProductAccess,
  changeProposalReference,
  isChangeProposalReference,
  isChangeProposalFileMissingNote,
  isChangeProposalImageMissingNote,
  registeredChangeProposalOperation,
  SHIPX_SENDER_EFFECT_FIELDS,
  shipxSenderReview,
  type ChangeProposalEffect,
  type ChangeProposalInput,
  type ChangeProposalOwnerView,
  type CourseReachGroupSummary,
  type CourseReachLabel,
  type CourseReachLabels,
  type CourseReachSentence,
  type CourseSalesAddress,
  type RegisteredChangeProposalOperation,
  type ShipxSenderField,
} from '#core/domain/index.js';

import { terminalSafeText } from './output.js';
import { shipxSenderValueText } from './shipx-settings.js';

const APPLIED_RESOURCE_LABEL: Record<RegisteredChangeProposalOperation, string | null> = {
  'product.create': 'product',
  'product.update': 'product',
  'product.publish': 'product',
  'product.unpublish': 'product',
  'product.delete-draft': 'product',
  'price.create': 'price',
  'price.deactivate': 'price',
  'stock.enable': 'product',
  'stock.adjust': 'product',
  'stock.set-threshold': 'product',
  'sales-link.create': 'sales link',
  'sales-link.update': 'sales link',
  'sales-link.delete': 'sales link',
  'settings.update': null,
  'product.set-access': 'product',
  'shipx.set-sender': null,
  'download.add': 'file',
  'download.replace': 'file',
  'download.remove': 'product',
  'course.create': 'course',
  'course.update': 'course',
  'course.archive': 'course',
  'course.restore': 'course',
};

export const changeProposalAppliedLine = (operation: string, appliedResourceId: string | null): string => {
  const known = registeredChangeProposalOperation(operation);
  if (known !== null && APPLIED_RESOURCE_LABEL[known] === null) return 'applied: settings';
  if (appliedResourceId === null) return 'applied';
  const label = known === null ? null : APPLIED_RESOURCE_LABEL[known];
  const resource = terminalSafeText(appliedResourceId);
  return label === null ? `applied: ${resource}` : `applied: ${label} ${resource}`;
};

const NOTE_CODE_SEPARATOR = ': ';

const changeProposalGoneReason = (note: string | null): string | null =>
  note !== null && (isChangeProposalFileMissingNote(note) || isChangeProposalImageMissingNote(note))
    ? note.slice(note.indexOf(NOTE_CODE_SEPARATOR) + NOTE_CODE_SEPARATOR.length)
    : null;

export const changeProposalNoteText = (note: string): string => changeProposalGoneReason(note) ?? note;

export const changeProposalStaleReason = (events: ReadonlyArray<{ kind: string; note: string | null }>): string | null =>
  changeProposalGoneReason([...events].reverse().find((event) => event.kind === 'stale')?.note ?? null);

const SENDER_FIELD_LABEL: Record<ShipxSenderField, string> = {
  name: 'name',
  company: 'company',
  email: 'e-mail',
  phone: 'phone',
  street: 'street',
  buildingNumber: 'building number',
  city: 'city',
  postCode: 'post code',
};

const senderValueText = (field: ShipxSenderField, value: string | null, unreadable: boolean): string => {
  if (value !== null) return `"${shipxSenderValueText(value).replaceAll('"', '\\"')}"`;
  if (unreadable) return '(could not be read)';
  return field === 'company' ? '(no company)' : '(empty)';
};

export const changeProposalSenderLines = (
  proposal: { operation: string; status: string; input: ChangeProposalInput; effect: ChangeProposalEffect },
): string[] | null => {
  const review = shipxSenderReview(proposal);
  if (review === null) return null;
  const unreadable = proposal.status === 'pending'
    ? '  the stored sender could not be read when this was proposed; approving replaces it'
    : '  the stored sender could not be read when this was proposed';
  return [
    'InPost sender (now -> after approval):',
    ...(review.storedUnreadable ? [unreadable] : []),
    ...review.rows.map((row) => `  ${SENDER_FIELD_LABEL[row.field]}: ${senderValueText(row.field, row.before, review.storedUnreadable)} -> ${
      senderValueText(row.field, row.after, false)} (${review.storedUnreadable ? 'replaced' : row.change})`),
  ];
};

export const effectOutsideSenderReview = (effect: ChangeProposalEffect): ChangeProposalEffect =>
  Object.fromEntries(Object.entries(effect).filter(([field]) => !SHIPX_SENDER_EFFECT_FIELDS.includes(field)));

const quoted = (value: string): string => `"${terminalSafeText(value).replaceAll('"', '\\"')}"`;

const PUBLIC_PAGE_LINE = {
  shown: '  the course is public, so its public page shows the new name',
  unknown: '  if the course is public and not archived when this is approved, its public page shows the new name',
  none: null,
  changed: '  the course was made public or private, or archived or restored, after this was proposed, so approving it changes nothing',
} as const;

export interface ChangeProposalReview {
  lines: string[];
  rest: ChangeProposalEffect;
}

export const changeProposalCourseReviewLines = (
  proposal: Pick<ChangeProposalOwnerView, 'operation' | 'status' | 'input' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'targetCourse'>>,
  audience = true,
): ChangeProposalReview | null => {
  const summary = changeProposalCourseSummary({
    operation: proposal.operation,
    input: proposal.input,
    effect: proposal.effect,
    ...(proposal.targetCourse === undefined ? {} : { targetCourse: proposal.targetCourse }),
  });
  if (summary === null) return null;
  const pending = proposal.status === 'pending';
  const rest = Object.fromEntries(Object.entries(proposal.effect).filter(([field]) => !summary.reviewedFields.includes(field)));
  if (summary.operation === 'course.create') {
    const note = summary.privateAndEmpty && pending
      ? ['  private, not archived, without modules or lessons and not on the public course list; staff see it at once, and a signed-in member of the workspace who has its id can read its name']
      : [];
    return { lines: [`new course: ${quoted(summary.name)}`, ...note], rest };
  }
  const publicPage = pending && (audience || summary.publicPage === 'changed') ? PUBLIC_PAGE_LINE[summary.publicPage] : null;
  return {
    lines: [
      `course name (now -> after approval): ${quoted(summary.nameBefore)} -> ${quoted(summary.nameAfter)}`,
      ...(publicPage === null ? [] : [publicPage]),
    ],
    rest,
  };
};

type GroupCourseItem = Pick<ChangeProposalOwnerView, 'id' | 'operation' | 'input'>;

const inputText = (input: ChangeProposalInput, field: string): string | null => {
  const value = input[field];
  return typeof value === 'string' ? value : null;
};

export const changeProposalGroupCourseNames = (items: readonly GroupCourseItem[]): ReadonlyMap<string, string> => {
  const names = new Map<string, string>();
  for (const item of items) {
    const name = inputText(item.input, 'name');
    const id = item.operation === 'course.create' ? changeProposalReference(item.id) : item.operation === 'course.update' ? inputText(item.input, 'id') : null;
    if (id !== null && name !== null) names.set(id, name);
  }
  return names;
};

const CREATED_IN_GROUP = 'created by an earlier item of this group';

const renamedLiveCourse = (id: string, finalNames: ReadonlyMap<string, string>): string | null =>
  isChangeProposalReference(id) ? null : finalNames.get(id) ?? null;

export const changeProposalAccessCourseTitle = (
  entry: { id: string; title: string | null },
  grouped: boolean,
  createdBefore: ReadonlySet<string>,
  finalNames: ReadonlyMap<string, string>,
): string => {
  const finalName = finalNames.get(entry.id);
  if (createdBefore.has(entry.id)) return finalName === undefined ? CREATED_IN_GROUP : `${quoted(finalName)} (${CREATED_IN_GROUP})`;
  if (entry.title === null) return grouped && isChangeProposalReference(entry.id) ? 'a reference to an item of its group' : 'no longer exists';
  const renamed = renamedLiveCourse(entry.id, finalNames);
  return renamed === null ? terminalSafeText(entry.title) : `${quoted(renamed)} (renamed in this group)`;
};

export const changeProposalCreatedProductCourseLines = (
  proposal: Pick<ChangeProposalOwnerView, 'operation' | 'effect' | 'accessLabels'>,
  createdBefore: ReadonlySet<string>,
  finalNames: ReadonlyMap<string, string>,
): string[] => {
  const grants = proposal.accessLabels === undefined ? changeProposalCreatedProductAccess(proposal) : null;
  if (grants === null) return [];
  const lines = [...new Set(grants.map((item) => item.courseId))].flatMap((id) => {
    const renamed = renamedLiveCourse(id, finalNames);
    const title = createdBefore.has(id) ? changeProposalAccessCourseTitle({ id, title: null }, true, createdBefore, finalNames)
      : renamed === null ? null : `${quoted(renamed)} (renamed in this group)`;
    return title === null ? [] : [`  course ${terminalSafeText(id)}: ${title}`];
  });
  return lines.length === 0 ? [] : ['names:', ...lines];
};

const nameList = (labels: readonly CourseReachLabel[]): string =>
  labels.map((label) => (label.title === null ? `something that no longer exists (${terminalSafeText(label.id)})` : quoted(label.title))).join(', ');

const plural = (count: number, one: string, other: string): string => (count === 1 ? one : other);

const addressText = ({ address, host, asciiHost }: CourseSalesAddress): string => {
  const site = host === null ? '' : ` (site ${terminalSafeText(host)}${asciiHost === null ? '' : `, written in ASCII as ${terminalSafeText(asciiHost)}`})`;
  return `${quoted(address)}${site}`;
};

const PAGE_CHECK = 'If the modules or preview lessons differ when you approve, nothing is applied; their text is not part of that check.';

const LESSON_RULE = 'Its lessons open only through a grant (a preview lesson opens to every signed-in member), and a signed-in member of this workspace who has its address can still see its name and outline.';

const pageOpensText = (modules: readonly CourseReachLabel[], lessons: readonly CourseReachLabel[]): string => {
  const outline = modules.length === 0
    ? 'its name, description, cover and an outline with no modules yet'
    : `its name, description, cover and outline with ${plural(modules.length, 'the module', 'the modules')} ${nameList(modules)}`;
  const previews = lessons.length === 0
    ? '. No preview lesson opens with it.'
    : plural(lessons.length, `, and the preview lesson ${nameList(lessons)} with its content as it is when you approve.`, `, and the preview lessons ${nameList(lessons)} with their content as they are when you approve.`);
  return `The course page becomes open to anyone on the internet: ${outline}${previews} ${PAGE_CHECK}`;
};

const previewsText = (lessons: readonly CourseReachLabel[], one: string, other: string): string =>
  `${plural(lessons.length, 'The preview lesson', 'The preview lessons')} ${nameList(lessons)} ${plural(lessons.length, one, other)}`;

export const courseReachSentenceText = (sentence: CourseReachSentence): string => {
  switch (sentence.kind) {
    case 'renamed':
      return `The course name changes from ${quoted(sentence.before)} to ${quoted(sentence.after)}${sentence.publicPage ? ', and its public page shows the new name' : ''}.`;
    case 'page-opens':
      return pageOpensText(sentence.modules, sentence.previewLessons);
    case 'previews-already-open':
      return previewsText(sentence.lessons, 'is already open to anyone through another public course.', 'are already open to anyone through another public course.');
    case 'page-closes': {
      const lessons = sentence.previewLessons;
      if (lessons.length === 0) return 'The course page closes: it leaves the public course list and visitors can no longer open it.';
      return `The course page closes: it leaves the public course list, visitors can no longer open it, and ${plural(lessons.length, 'the preview lesson', 'the preview lessons')} ${
        nameList(lessons)} ${plural(lessons.length, 'stops', 'stop')} being open to anyone on the internet.`;
    }
    case 'previews-stay-open':
      return previewsText(sentence.lessons, 'stays open to anyone through another public course.', 'stay open to anyone through another public course.');
    case 'no-page':
      return sentence.archived
        ? 'Visitors see no change: the course is archived, so it has no public page.'
        : 'Visitors see no change: the course is not public, so it has no public page.';
    case 'page-when-restored':
      return sentence.opens ? 'If the course is restored later, its public page opens.' : 'If the course is restored later, it stays without a public page.';
    case 'sales-address-active':
      return `Visitors who press the offer link on its public page are sent to ${addressText(sentence.address)}; the page shows that link only while it offers no product of the shop.`;
    case 'sales-address-unused':
      return `The sales address becomes ${addressText(sentence.address)}, but no page shows its offer link now: the course has no public page.`;
    case 'sales-address-removed':
      return sentence.pageShown
        ? 'The offer link leaves the public page; while the page offers no product of the shop, it says the course is not on sale.'
        : 'The sales address is removed; visitors see no change now: the course has no public page.';
    case 'member-access-unchanged':
      return 'Member access does not change.';
    case 'members-without-page':
      return sentence.archived
        ? `It is on no course list, neither the public one nor those of members. ${LESSON_RULE}`
        : `It is not on the public course list. ${LESSON_RULE}`;
    case 'members-list-leaves':
      return 'Members no longer see it in their course lists.';
    case 'members-list-returns':
      return 'Members who can open one of its lessons through a product they hold see it in their course list again.';
  }
};

const reachLabels = (labels: ChangeProposalOwnerView['accessLabels']): CourseReachLabels =>
  ({ modules: labels?.modules ?? [], lessons: labels?.lessons ?? [] });

const REACH_FIELD_LABEL: Readonly<Record<string, string>> = {
  name: 'name',
  publiclyVisible: 'publicly visible',
  salesUrl: 'sales address',
  archived: 'archived',
};

const reachValue = (value: unknown): string => {
  if (value === null) return '(none)';
  if (typeof value === 'string') return quoted(value);
  return typeof value === 'boolean' ? (value ? 'yes' : 'no') : terminalSafeText(JSON.stringify(value));
};

export const changeProposalCourseReachLines = (
  proposal: Pick<ChangeProposalOwnerView, 'id' | 'operation' | 'status' | 'input' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'accessLabels'>>,
  group: CourseReachGroupSummary | null = null,
): ChangeProposalReview | null => {
  if (!changeProposalChangesCourseReach(proposal)) return null;
  const summarized = group?.summarizedLessonIds.get(proposal.id);
  const sentences = courseReachSentences(proposal, {
    labels: reachLabels(proposal.accessLabels),
    ...(summarized === undefined ? {} : { summarizedLessonIds: summarized }),
  });
  if (sentences === null) return null;
  const kept = new Set(courseReachKeptFields(proposal));
  const changed = Object.entries(proposal.effect).flatMap(([field, change]) =>
    kept.has(field) || !('before' in change) ? [] : [`  ${REACH_FIELD_LABEL[field] ?? terminalSafeText(field)}: ${reachValue(change.before)} -> ${reachValue(change.after)}`]);
  return {
    lines: [
      'course (now -> after approval):',
      ...changed,
      proposal.status === 'pending' ? 'once you approve:' : 'what the review stated:',
      ...sentences.map((sentence) => `  ${courseReachSentenceText(sentence)}`),
    ],
    rest: {},
  };
};

export const changeProposalGroupReachSummary = (
  items: ReadonlyArray<Pick<ChangeProposalOwnerView, 'id' | 'operation' | 'input' | 'effect' | 'target'> & Partial<Pick<ChangeProposalOwnerView, 'accessLabels'>>>,
): CourseReachGroupSummary | null => courseReachGroupSummary(items, {
  modules: items.flatMap((item) => item.accessLabels?.modules ?? []),
  lessons: items.flatMap((item) => item.accessLabels?.lessons ?? []),
});

export const changeProposalGroupReachLines = (summary: CourseReachGroupSummary | null): string[] => {
  if (summary === null) return [];
  const open = summary.lessons.filter((entry) => entry.openAfterGroup).map((entry) => entry.lesson);
  const closed = summary.lessons.filter((entry) => !entry.openAfterGroup).map((entry) => entry.lesson);
  const shared = (lessons: readonly CourseReachLabel[]): string =>
    `After the whole group, ${plural(lessons.length, 'the preview lesson', 'the preview lessons')} ${nameList(lessons)}, shared by courses this group changes,`;
  return [
    ...(open.length === 0 ? [] : [`${shared(open)} ${plural(open.length, 'stays', 'stay')} open to anyone through a public course.`]),
    ...(closed.length === 0 ? [] : [`${shared(closed)} ${plural(closed.length, 'is', 'are')} no longer open to anyone on the internet.`]),
  ];
};
