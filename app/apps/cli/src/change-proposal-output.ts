import {
  changeProposalApplicable,
  changeProposalChangesCourseReach,
  changeProposalChangesCourseStructure,
  changeProposalCourseSummary,
  changeProposalRenamesCourseStructure,
  changeProposalSetsCourseDescription,
  changeProposalSetsLessonFlag,
  changeProposalUpdatesLessonContent,
  couponArchiveReview,
  couponReviewSentences,
  courseDescriptionReview,
  courseRenameSentences,
  courseStructureSentences,
  formatMinorUnits,
  isCouponWarning,
  lessonContentReview,
  lessonFlagsSentences,
  lessonHtmlAddressMark,
  lessonHtmlAddressNumber,
  lessonHtmlTextLine,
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
  type CouponReviewSentence,
  type CouponScopeProduct,
  type CourseDescriptionSentence,
  type CourseReachLabel,
  type CourseReachLabels,
  type CourseGroupFollowUp,
  type CourseReachSentence,
  type CourseRenameSentence,
  type CourseStructureChapterLesson,
  type CourseStructureSentence,
  type CourseStructureSentenceOptions,
  type CourseSalesAddress,
  type LessonBlockKind,
  type LessonContentEntryView,
  type LessonContentSentence,
  type LessonFlagsSentence,
  type LessonHtmlTextLine,
  type LessonHtmlTextMarkerWords,
  type StoredLessonBlockView,
  type RegisteredChangeProposalOperation,
  type ShipxSenderField,
  visibleUntrustedText,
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
  'lesson.create': 'lesson',
  'module.create': 'module',
  'lesson.update': 'lesson',
  'lesson.update-content': 'lesson',
  'lesson.set-duration': 'lesson',
  'lesson.set-preview': 'lesson',
  'module.update': 'module',
  'coupon.create': 'coupon',
  'coupon.archive': 'coupon',
};

const namesStoredStructure = (operation: string): boolean =>
  changeProposalRenamesCourseStructure({ operation }) || changeProposalUpdatesLessonContent({ operation }) || changeProposalSetsLessonFlag({ operation });

export const changeProposalIdText = (operation: string, id: string): string =>
  terminalSafeText(namesStoredStructure(operation) ? visibleUntrustedText(id) : id);

export const changeProposalAppliedLine = (operation: string, appliedResourceId: string | null): string => {
  const known = registeredChangeProposalOperation(operation);
  if (known !== null && APPLIED_RESOURCE_LABEL[known] === null) return 'applied: settings';
  if (appliedResourceId === null) return 'applied';
  const label = known === null ? null : APPLIED_RESOURCE_LABEL[known];
  const resource = changeProposalIdText(operation, appliedResourceId);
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
  changed: '  the course was made public or private, or archived or restored, after this was proposed; in its current state, approving would not apply this rename',
} as const;

const LATER_STEP_LINE = '  a later item of this group changes who can see this course';

const LATER_MODULES_LINE = '  private, not archived and not on the public course list; a later item of this group adds modules to it';

const groupDecidesLine = (groupId: string): string =>
  `  who can see this course after approval can depend on later items of its group; read them with: together proposals group show ${terminalSafeText(groupId)}`;

export interface ChangeProposalReview {
  lines: string[];
  rest: ChangeProposalEffect;
}

export type CourseReviewContext = CourseGroupFollowUp | { shownAloneFromGroup: string };

export const changeProposalCourseReviewLines = (
  proposal: Pick<ChangeProposalOwnerView, 'operation' | 'status' | 'input' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'targetCourse' | 'targetLabel' | 'groupId'>>,
  context: CourseReviewContext = null,
  liveNameChangedTo?: string | null,
  conditional = false,
): ChangeProposalReview | null => {
  const groupLine = context !== null && typeof context === 'object' ? groupDecidesLine(context.shownAloneFromGroup) : null;
  const followUp = context !== null && typeof context === 'object' ? null : context;
  const summary = changeProposalCourseSummary({
    operation: proposal.operation,
    input: proposal.input,
    effect: proposal.effect,
    targetLabel: proposal.targetLabel ?? null,
    ...(proposal.targetCourse === undefined ? {} : { targetCourse: proposal.targetCourse }),
  }, groupLine === null ? liveNameChangedTo : null);
  if (summary === null) return null;
  const pending = proposal.status === 'pending';
  const rest = Object.fromEntries(Object.entries(proposal.effect).filter(([field]) => !summary.reviewedFields.includes(field)));
  if (summary.operation === 'course.create') {
    const note = !pending ? [] : groupLine !== null ? [groupLine] : followUp === 'page-changes' ? [LATER_STEP_LINE]
      : followUp === 'gets-modules' && summary.privateAndEmpty ? [LATER_MODULES_LINE] : summary.privateAndEmpty
      ? ['  private, not archived, without modules or lessons and not on the public course list; staff see it at once, and a signed-in member of the workspace who has its id can read its name']
      : [];
    const heading = proposal.status === 'applied' ? 'created course' : pending && !conditional ? 'new course' : 'proposed course';
    return { lines: [`${heading}: ${quoted(summary.name)}`, ...note], rest };
  }
  const groupedPublicPage = groupLine ?? (followUp === 'page-changes' ? LATER_STEP_LINE : null);
  const nameDrift = pending ? summary.liveNameChangedTo : null;
  const reachDrift = pending && groupLine === null && summary.publicPage === 'changed';
  const heading = proposal.status === 'applied' ? 'recorded before -> after the change'
    : pending && proposal.groupId == null && nameDrift === null && !reachDrift ? 'now -> after approval' : 'recorded before -> proposed';
  const publicPage = !pending ? null : reachDrift ? PUBLIC_PAGE_LINE.changed : nameDrift !== null ? null
    : followUp !== null || groupLine !== null ? groupedPublicPage : conditional && summary.publicPage === 'shown'
      ? '  the public page shows the new name only if the whole group is applied successfully' : PUBLIC_PAGE_LINE[summary.publicPage];
  return {
    lines: [
      `course name (${heading}): ${quoted(summary.nameBefore)} -> ${quoted(summary.nameAfter)}`,
      ...(nameDrift === null ? [] : [`  the course is now named ${quoted(nameDrift)}; with that name, approving would not apply this rename`]),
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

export const changeProposalGroupCourseNames = (items: readonly GroupCourseItem[], drift: ReadonlyMap<string, string> = new Map()): ReadonlyMap<string, string> => {
  const names = new Map<string, string>();
  for (const item of items) {
    const name = inputText(item.input, 'name');
    const id = item.operation === 'course.create' ? changeProposalReference(item.id) : item.operation === 'course.update' ? inputText(item.input, 'id') : null;
    if (id !== null && name !== null && !drift.has(id)) names.set(id, visibleUntrustedText(name));
  }
  return names;
};

export interface ChangeProposalGroupCourseLabels {
  createdBefore: ReadonlySet<string>;
  finalNames: ReadonlyMap<string, string>;
  applied: boolean;
}

const renamedInGroup = (name: string, applied: boolean): string =>
  `${quoted(name)} (${applied ? 'renamed in this group' : 'name proposed in this group'})`;

const renamedLiveCourse = (id: string, finalNames: ReadonlyMap<string, string>): string | null =>
  isChangeProposalReference(id) ? null : finalNames.get(id) ?? null;

export const changeProposalAccessCourseTitle = (
  entry: { id: string; title: string | null },
  grouped: boolean,
  groupCourses: ChangeProposalGroupCourseLabels | undefined,
  archived = false,
): string => {
  if (groupCourses?.createdBefore.has(entry.id) === true) {
    const origin = groupCourses.applied ? 'created by an earlier item of this group' : 'proposed in an earlier item of this group';
    const name = groupCourses.finalNames.get(entry.id);
    return name === undefined ? `course ${origin}` : `${quoted(name)} (${origin})`;
  }
  if (grouped && isChangeProposalReference(entry.id)) return 'a reference to an item of its group';
  if (entry.title === null) return 'no longer exists';
  const title = terminalSafeText(visibleUntrustedText(entry.title));
  if (archived) return `${title} (archived)`;
  const renamed = groupCourses === undefined ? null : renamedLiveCourse(entry.id, groupCourses.finalNames);
  return renamed === null ? title : renamedInGroup(renamed, groupCourses?.applied === true);
};

export const changeProposalCreatedProductCourseLines = (
  proposal: Pick<ChangeProposalOwnerView, 'operation' | 'effect'>,
  groupCourses: ChangeProposalGroupCourseLabels | undefined,
): string[] => {
  const grants = changeProposalCreatedProductAccess(proposal);
  if (grants === null || groupCourses === undefined) return [];
  const lines = [...new Set(grants.map((item) => item.courseId))].flatMap((id) => {
    const renamed = renamedLiveCourse(id, groupCourses.finalNames);
    const title = groupCourses.createdBefore.has(id) ? changeProposalAccessCourseTitle({ id, title: null }, true, groupCourses)
      : renamed === null ? null : renamedInGroup(renamed, groupCourses.applied);
    return title === null ? [] : [`  course ${terminalSafeText(id)}: ${title}`];
  });
  return lines.length === 0 ? [] : ['names:', ...lines];
};

const nameList = (labels: readonly CourseReachLabel[]): string =>
  labels.map((label) => (label.title === null ? `something that no longer exists (${terminalSafeText(label.id)})` : quoted(label.title))).join(', ');

const plural = (count: number, one: string, other: string): string => (count === 1 ? one : other);

const addressText = ({ address, site, writtenHost }: CourseSalesAddress): string => {
  if (site === null) return `${quoted(address)}, whose destination cannot be determined`;
  return `${quoted(address)} (site ${terminalSafeText(site)}${writtenHost === null ? '' : `, written as ${terminalSafeText(writtenHost)}`})`;
};

const addressInSentence = (address: CourseSalesAddress): string => `${addressText(address)}${address.site === null ? ',' : ''}`;

const ADDRESS_TARGET = 'Where the course page links to an external offer, visitors are sent to this address.';

const PAGE_CHECK = 'If the modules or preview lessons differ when you approve, nothing is applied; their text is not part of that check.';

const pageOpensText = (modules: readonly CourseReachLabel[], lessons: readonly CourseReachLabel[]): string => {
  const outline = modules.length === 0
    ? 'The course page becomes open to anyone on the internet: its name, description, cover and an outline with no modules yet.'
    : `The course page becomes open to anyone on the internet: its name, description, cover and outline with ${plural(modules.length, 'the module', 'the modules')} ${nameList(modules)}.`;
  const previews = lessons.length === 0
    ? 'No preview lesson opens with it.'
    : plural(
      lessons.length,
      `The preview lesson ${nameList(lessons)} opens with it to anyone on the internet, with its content as it is when you approve and any edition of it marked for readers.`,
      `The preview lessons ${nameList(lessons)} open with it to anyone on the internet, with their content as they are when you approve and any edition of them marked for readers.`,
    );
  return `${outline} ${previews} ${PAGE_CHECK}`;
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
    case 'sales-address-set':
      return `The sales address is set to ${addressText(sentence.address)}. ${ADDRESS_TARGET}`;
    case 'sales-address-changed':
      return `The sales address changes from ${addressInSentence(sentence.before)} to ${addressText(sentence.address)}. ${ADDRESS_TARGET}`;
    case 'sales-address-kept':
      return `The sales address stays ${addressText(sentence.address)}. ${ADDRESS_TARGET}`;
    case 'sales-address-removed':
      return `The sales address ${addressInSentence(sentence.before)} is removed.`;
    case 'member-access-unchanged':
      return 'Member access does not change.';
    case 'members-see-outline':
      return 'A signed-in member of this workspace who has its address can still see its name and outline.';
    case 'members-list-leaves':
      return 'An archived course is not on the course list of any member.';
    case 'members-list-returns':
      return 'A course that is not archived is on the course list of every member whose grants cover one of its modules, even one without lessons, or one of its lessons; a grant of a whole course counts only for that course.';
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
  if (typeof value === 'string') return quoted(visibleUntrustedText(value));
  return typeof value === 'boolean' ? (value ? 'yes' : 'no') : terminalSafeText(JSON.stringify(value));
};

export const changeProposalCourseReachLines = (
  proposal: Pick<ChangeProposalOwnerView, 'id' | 'operation' | 'status' | 'input' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'accessLabels'>>,
): ChangeProposalReview | null => {
  if (!changeProposalChangesCourseReach(proposal)) return null;
  const sentences = courseReachSentences(proposal, { labels: reachLabels(proposal.accessLabels) });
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

const chapterLessonText = (lesson: CourseStructureChapterLesson): string =>
  lesson.step === null ? quoted(lesson.name) : `${quoted(lesson.name)} (step ${String(lesson.step)})`;

const stepList = (steps: readonly number[]): string => {
  const named = steps.map(String);
  const last = named.at(-1) ?? '';
  return named.length === 1 ? last : `${named.slice(0, -1).join(', ')} and ${last}`;
};

const modulePositionText = (afterSteps: ReadonlyArray<number | null>): string => {
  if (afterSteps.length === 0) return 'It is the first module of the course.';
  if (afterSteps.length === 1 && afterSteps[0] === null) return 'It comes after the module that an earlier step of this group adds.';
  const steps = afterSteps.filter((step): step is number => step !== null);
  if (steps.length < afterSteps.length) return 'It comes after the modules that earlier steps of this group add.';
  return `It comes after ${plural(steps.length, 'the module', 'the modules')} that ${plural(steps.length, 'step', 'steps')} ${stepList(steps)} ${plural(steps.length, 'adds', 'add')}.`;
};

export const courseStructureSentenceText = (sentence: CourseStructureSentence): string => {
  switch (sentence.kind) {
    case 'lesson-created':
      return `A new lesson ${quoted(sentence.name)} is created.`;
    case 'lesson-unplaced':
      return 'It has no content and is not a preview lesson; this step places it in no module.';
    case 'lesson-placed-later':
      return 'A later step of this group places it in a module.';
    case 'module-created':
      return sentence.courseStep === null
        ? `A new module ${quoted(sentence.name)} is added to the course this group creates.`
        : `A new module ${quoted(sentence.name)} is added to the course created in step ${String(sentence.courseStep)}.`;
    case 'module-chapter': {
      const chapter = `Chapter ${String(sentence.position)}, ${quoted(sentence.name)},`;
      if (sentence.lessons.length === 0) return `${chapter} places no lesson.`;
      const lessons = sentence.lessons.map(chapterLessonText).join(', ');
      return sentence.lessons.length === 1 ? `${chapter} places one lesson: ${lessons}.` : `${chapter} places in this order: ${lessons}.`;
    }
    case 'module-no-chapters':
      return 'It has no chapters.';
    case 'module-position':
      return modulePositionText(sentence.afterSteps);
    case 'staff-open-new-lessons':
      return 'No member\'s grants change; staff can open the new lessons.';
  }
};

const STRUCTURE_FIELD_LABEL: Readonly<Record<string, string>> = {
  name: 'name',
  title: 'title',
  prefix: 'prefix',
};

export type CourseStructureContext = CourseStructureSentenceOptions['group'] | { shownAloneFromGroup: string } | null;

const groupShownLine = (groupId: string): string =>
  `  this item is one step of a group; read the whole group with: together proposals group show ${terminalSafeText(groupId)}`;

const STRUCTURE_UNREADABLE_LINE = 'this item could not be read as a new lesson or module; its stored changes follow as they are';

export const changeProposalCourseStructureLines = (
  proposal: Pick<ChangeProposalOwnerView, 'id' | 'operation' | 'target' | 'status' | 'input' | 'effect'>,
  context: CourseStructureContext = null,
): ChangeProposalReview | null => {
  if (!changeProposalChangesCourseStructure(proposal)) return null;
  const alone = context !== null && 'shownAloneFromGroup' in context ? context.shownAloneFromGroup : null;
  const group = context !== null && !('shownAloneFromGroup' in context) ? context : undefined;
  const sentences = changeProposalApplicable(proposal) ? courseStructureSentences(proposal, group === undefined ? {} : { group }) : null;
  const pointer = alone === null || proposal.status !== 'pending' ? [] : [groupShownLine(alone)];
  if (sentences === null) return { lines: [STRUCTURE_UNREADABLE_LINE, ...pointer], rest: proposal.effect };
  const changed = Object.entries(STRUCTURE_FIELD_LABEL).flatMap(([field, label]) => {
    const change = proposal.effect[field];
    return change === undefined || !('before' in change) ? [] : [`  ${label}: ${reachValue(change.before)} -> ${reachValue(change.after)}`];
  });
  return {
    lines: [
      `${proposal.operation === 'lesson.create' ? 'lesson' : 'module'} (now -> after approval):`,
      ...changed,
      proposal.status === 'pending' ? 'once you approve:' : 'what the review stated:',
      ...sentences.map((sentence) => `  ${courseStructureSentenceText(sentence)}`),
      ...pointer,
    ],
    rest: {},
  };
};

export const courseRenameSentenceText = (sentence: CourseRenameSentence): string => {
  switch (sentence.kind) {
    case 'lesson-renamed':
      return `The lesson's name changes from ${quoted(sentence.before)} to ${quoted(sentence.after)}.`;
    case 'lesson-name-shown':
      return "The new name is shown wherever the lesson's name is read live, such as course outlines for members, public course pages and the preview lessons of the public offer.";
    case 'lesson-public-page-kept':
      return 'Unless the lesson is a preview lesson, a browser that already loaded a public course page can keep showing the earlier name there.';
    case 'lesson-copies-kept':
      return 'Copies stored earlier keep their text: saved editions, chapter entry labels, and notifications and e-mails already created.';
    case 'lesson-current-edition':
      return 'A saved edition is marked as current only while its saved name, content and duration match the lesson, so after this rename another edition, or none, can be marked as current.';
    case 'module-title-changed':
      return `The module's title changes from ${quoted(sentence.before)} to ${quoted(sentence.after)}.`;
    case 'module-prefix-set':
      return `The module gets the prefix ${quoted(sentence.after)}.`;
    case 'module-prefix-changed':
      return `The module's prefix changes from ${quoted(sentence.before)} to ${quoted(sentence.after)}.`;
    case 'module-prefix-removed':
      return `The module's prefix ${quoted(sentence.before)} is removed.`;
    case 'module-shown-as':
      return `It is shown as ${quoted(sentence.after)} (before: ${quoted(sentence.before)}).`;
    case 'module-name-shown':
      return "The new name is shown wherever the module's name is read live, such as course outlines for members and public course pages.";
    case 'module-public-page-kept':
      return 'A browser that already loaded a public course page can keep showing the earlier name there.';
    case 'no-grants-change':
      return "No member's grants change.";
  }
};

const couponInstantText = (value: string): string => `${value.slice(0, 10)} ${value.slice(11, 16)} UTC`;

export const couponCliFormat = {
  instant: couponInstantText,
  amount: formatMinorUnits,
  example: (amountMinor: number): string => (amountMinor / 100).toFixed(2),
} as const;

const FREE_ORDER = 'an otherwise eligible one-time order without shipping can then be completed without payment.';

const LIMIT_REACHED_NO_USE = 'if one is reached in the meantime, the collected payment keeps the discount and no use is recorded.';

const couponProductText = (product: CouponScopeProduct): string =>
  product.title === null ? `a product that no longer exists (id ${terminalSafeText(product.id)})` : `${quoted(product.title)} (id ${terminalSafeText(product.id)})`;

const couponWindowText = (startsAt: string | null, endsAt: string | null): string => {
  const until = endsAt === null ? ', with no end date' : ` until ${couponInstantText(endsAt)}`;
  if (startsAt === null) return endsAt === null ? 'New checkouts accept the code from approval on, with no end date.' : `New checkouts accept the code from approval${until}.`;
  return `New checkouts accept the code from ${couponInstantText(startsAt)}, or from approval if that is later,${endsAt === null ? ' with no end date' : until}.`;
};

export const couponSentenceText = (sentence: CouponReviewSentence): string => {
  switch (sentence.kind) {
    case 'coupon-created':
      return `Approving creates the coupon code ${quoted(sentence.code)}. Buyers can type it in any letter case.`;
    case 'coupon-where':
      return sentence.salesLink
        ? 'It works when a buyer enters it at checkout or opens a sales link that carries it. It changes no listed price and is shown on no page by itself.'
        : 'It works when a buyer enters it at checkout. It changes no listed price and is shown on no page by itself.';
    case 'percent-off':
      return `The discount is ${String(sentence.percent)}% of the products' total, rounded to the smallest currency unit; the code is not applied when the discount rounds to zero.`;
    case 'amount-off':
      return `The discount is ${formatMinorUnits(sentence.amountMinor, sentence.currency)}, or the products' total when that is lower; it applies only to prices in ${sentence.currency}.`;
    case 'per-unit-off':
      return `Every eligible unit receives ${formatMinorUnits(sentence.amountMinor, sentence.currency)} off, capped at its price with tax, only for prices in ${sentence.currency}. Three eligible units receive three discounts. Shipping is not discounted.`;
    case 'free-per-unit':
      return 'A one-time order without shipping is free only when every unit with a price above zero is eligible and its price is no greater than the per-unit discount.';
    case 'products-total':
      return "The products' total is each product's price with tax times its quantity, before shipping.";
    case 'purchase-kinds':
      return { one_time: 'It applies to one-time purchases only.', recurring: 'It applies to subscriptions only.', both: 'It applies to one-time purchases and to subscriptions.' }[sentence.appliesTo];
    case 'subscription-invoices':
      return sentence.duration === 'forever'
        ? 'On a subscription it discounts every invoice for as long as the subscription runs.'
        : 'On a subscription it discounts the first invoice only.';
    case 'subscription-created':
      return 'On a subscription, when the discount covers the whole invoice, the subscription is still created at the payment provider.';
    case 'scope-all':
      return 'It works on every product of the workspace, including products added later.';
    case 'scope-products': {
      const products = sentence.products.map(couponProductText).join(', ');
      if (sentence.perUnit === true) return `Only units of these products are discounted (names as they are now): ${products}. Other products may remain in the cart at full price.`;
      return sentence.products.length === 1
        ? `It works only on orders of this one product (name as it is now): ${products}.`
        : `It works only on orders whose products are all among these ${String(sentence.products.length)} products (names as they are now): ${products}.`;
    }
    case 'total-limit':
      return sentence.count === null ? 'No total limit.' : `Once ${String(sentence.count)} ${plural(sentence.count, 'use is', 'uses are')} recorded, new checkouts no longer accept the code.`;
    case 'buyer-limit':
      return sentence.count === null
        ? 'No limit per buyer.'
        : `Once ${String(sentence.count)} ${plural(sentence.count, 'use with one email address is', 'uses with one email address are')} recorded, new checkouts with that address no longer accept the code; the buyer enters the email before the code is accepted.`;
    case 'buyer-limit-email':
      return 'The per-buyer limit is counted per email address given at checkout; a different address has its own count.';
    case 'uses-kept':
      return 'A refund does not give a use back.';
    case 'renewals-not-counted':
      return 'Renewals keep the discount and are not counted against the limits.';
    case 'window':
      return couponWindowText(sentence.startsAt, sentence.endsAt);
    case 'page-opened':
      if (sentence.endsAt === null) return `A payment page opened before a limit is reached can still be paid with the discount; ${LIMIT_REACHED_NO_USE}`;
      return sentence.limited
        ? `A payment page opened before ${couponInstantText(sentence.endsAt)} and before a limit is reached can still be paid with the discount; ${LIMIT_REACHED_NO_USE}`
        : `A payment page opened before ${couponInstantText(sentence.endsAt)} can still be paid with the discount.`;
    case 'never-works':
      return `If this is approved at or after ${couponInstantText(sentence.endsAt)}, the code never works.`;
    case 'free-full':
      return 'At 100% off, an otherwise eligible one-time order without shipping can be completed without payment.';
    case 'free-amount':
      return `An order whose products' total is ${formatMinorUnits(sentence.amountMinor, sentence.currency)} or less is fully discounted: ${FREE_ORDER}`;
    case 'free-rounding':
      return `A products' total of ${String(sentence.threshold)} ${plural(sentence.threshold, 'smallest currency unit', 'smallest currency units')} or less rounds to a full discount `
        + `(for example, ${couponCliFormat.example(sentence.threshold)} in a currency with two decimal places): ${FREE_ORDER}`;
    case 'free-shipped':
      return 'An order with shipping is never completed this way: it still pays for shipping, or it is refused.';
    case 'archive-code':
      return `Approving archives the coupon with the code ${quoted(sentence.code)}: new checkouts no longer accept it.`;
    case 'archive-page-opened':
      return 'A checkout that already accepted the code can still be paid at the discounted price.';
    case 'archive-free-first-invoice':
      return 'A subscription checkout whose first invoice the discount makes free is refused if it completes after the approval: no order and no access, although the payment provider has already started the subscription.';
    case 'archive-subscription-started':
      return 'The payment provider keeps the discount on every invoice of a subscription started from a checkout that accepted the code before the approval.';
    case 'archive-renewals':
      return 'Subscriptions that already have its discount keep it on their renewals.';
    case 'archive-final':
      return 'An archived coupon cannot be made active again, and its code stays taken: no new coupon of this workspace can use it.';
  }
};

const COUPON_UNREADABLE_LINE = {
  'coupon.create': 'this item could not be read as a new coupon; its stored changes follow as they are',
  'coupon.archive': 'this item could not be read as a coupon archive; its stored changes follow as they are',
} as const;

const isCouponReviewOperation = (operation: string): operation is keyof typeof COUPON_UNREADABLE_LINE =>
  operation === 'coupon.create' || operation === 'coupon.archive';

export const changeProposalCouponTargetText = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'target' | 'effect'>): string | null => {
  const { id } = proposal.target;
  if (proposal.operation !== 'coupon.archive' || id === null) return null;
  const archive = couponArchiveReview({ operation: proposal.operation, effect: proposal.effect });
  return `coupon ${archive === null ? '' : `${quoted(archive.code)}, `}id ${terminalSafeText(visibleUntrustedText(id))}`;
};

export const changeProposalCouponLines = (
  proposal: Pick<ChangeProposalOwnerView, 'operation' | 'status' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'scopeProducts'>>,
): ChangeProposalReview | null => {
  const { operation } = proposal;
  if (!isCouponReviewOperation(operation)) return null;
  const sentences = couponReviewSentences({ operation, effect: proposal.effect }, proposal.scopeProducts);
  if (sentences === null) return { lines: [COUPON_UNREADABLE_LINE[operation]], rest: proposal.effect };
  return {
    lines: [
      proposal.status === 'pending' ? 'once you approve:' : 'what the review stated:',
      ...sentences.map((sentence) => `  ${isCouponWarning(sentence) ? 'warning: ' : ''}${couponSentenceText(sentence)}`),
    ],
    rest: {},
  };
};

const RENAME_UNREADABLE_LINE = 'this item could not be read as a lesson or module rename; its stored changes follow as they are';

const showsStoredTextVisibly = (item: Pick<ChangeProposalOwnerView, 'operation' | 'input'>): boolean =>
  namesStoredStructure(item.operation) || changeProposalSetsCourseDescription(item);

export const changeProposalRenameTargetText = (proposal: Pick<ChangeProposalOwnerView, 'operation' | 'input' | 'target' | 'targetLabel'>): string | null => {
  const { id } = proposal.target;
  if (!showsStoredTextVisibly(proposal) || id === null) return null;
  const label = proposal.targetLabel === null ? 'no longer exists' : quoted(visibleUntrustedText(proposal.targetLabel));
  return `${terminalSafeText(visibleUntrustedText(proposal.target.kind))} ${label}, id ${terminalSafeText(visibleUntrustedText(id))}`;
};

type JsonValue = Extract<ChangeProposalEffect[string], { before: unknown }>['before'];

const visibleStoredValue = (value: JsonValue): JsonValue => {
  if (typeof value === 'string') return visibleUntrustedText(value);
  if (Array.isArray(value)) return value.map(visibleStoredValue);
  return value === null || typeof value !== 'object'
    ? value
    : Object.fromEntries(Object.entries(value).map(([field, entry]) => [visibleUntrustedText(field), visibleStoredValue(entry)]));
};

export const changeProposalLiteralEffectLines = (effect: ChangeProposalEffect, item: Pick<ChangeProposalOwnerView, 'operation' | 'input'>): string[] => {
  const visible = showsStoredTextVisibly(item);
  const shown = (value: JsonValue): string => terminalSafeText(JSON.stringify(visible ? visibleStoredValue(value) : value));
  return Object.entries(effect).map(([field, change]) => {
    const name = terminalSafeText(visible ? visibleUntrustedText(field) : field);
    return 'delta' in change ? `  ${name}: ${change.delta > 0 ? '+' : ''}${String(change.delta)}` : `  ${name}: ${shown(change.before)} -> ${shown(change.after)}`;
  });
};

export const changeProposalCourseRenameLines = (
  proposal: Pick<ChangeProposalOwnerView, 'operation' | 'target' | 'status' | 'input' | 'effect'>,
  context: CourseStructureContext = null,
): ChangeProposalReview | null => {
  if (!changeProposalRenamesCourseStructure(proposal)) return null;
  const pointer = context !== null && 'shownAloneFromGroup' in context && proposal.status === 'pending' ? [groupShownLine(context.shownAloneFromGroup)] : [];
  const sentences = changeProposalApplicable(proposal) ? courseRenameSentences(proposal) : null;
  if (sentences === null) return { lines: [RENAME_UNREADABLE_LINE, ...pointer], rest: proposal.effect };
  return {
    lines: [
      proposal.status === 'pending' ? 'once you approve:' : 'what the review stated:',
      ...sentences.map((sentence) => `  ${courseRenameSentenceText(sentence)}`),
      ...pointer,
    ],
    rest: {},
  };
};

const LESSON_CONTENT_SENTENCE_TEXT: Readonly<Record<LessonContentSentence['kind'], string>> = {
  'content-unchanged': 'The proposed content is the same as the current content, so approving changes nothing.',
  'content-replaced': "The lesson's content is replaced by the blocks listed below, in this order.",
  'content-cleared': "All of the lesson's content is removed; the lesson will have no content.",
  'content-kept': 'Blocks marked as kept are copied unchanged from the current content.',
  'content-html-source': 'HTML blocks are shown here as source text, exactly as they will be stored; readers see them as formatted text.',
  'content-external': "Readers' browsers will load or open the addresses listed with the new blocks; this workspace does not control them, and what they show can change after you approve.",
  'content-reach-members': 'Staff and members whose access includes this lesson will read the new content as soon as you approve.',
  'content-reach-signed-in': 'This is a free preview lesson: staff and every signed-in member of this workspace will read the new content as soon as you approve.',
  'content-reach-public': 'This is a free preview lesson in a public course that is not archived: staff, every signed-in member of this workspace and anyone on the internet will read the new content as soon as you approve.',
  'content-editions-kept': 'Saved editions keep their content.',
  'content-current-edition': 'A saved edition is marked as current only while its saved name, content and duration match the lesson, so after this change another edition, or none, can be marked as current.',
  'content-stale-check': "If, when you approve, the lesson's content differs, the lesson has become or stopped being a free preview lesson, or the public courses that are not archived and contain it differ, nothing is applied.",
  'no-grants-change': "No member's grants change.",
};

export const lessonContentSentenceText = (sentence: LessonContentSentence): string => LESSON_CONTENT_SENTENCE_TEXT[sentence.kind];

const BLOCK_KIND_TEXT: Readonly<Record<LessonBlockKind, string>> = { html: 'text (HTML)', link: 'link', pdf: 'PDF', embed: 'embedded video', video: 'video' };

const storedBlockText = (block: StoredLessonBlockView): string =>
  `(${BLOCK_KIND_TEXT[block.kind]})${block.detail === null ? '' : `: ${quoted(block.detail)}`}`;

const LESSON_HTML_TEXT_INTRO = 'Text of this block without its markup. What is saved is the source below.';
const LESSON_HTML_TEXT_UNAVAILABLE = 'The text view is not available for this block. Read the source below.';
const LESSON_HTML_TEXT_EMPTY = 'This block shows no text.';
const LESSON_HTML_TEXT_MARKERS: LessonHtmlTextMarkerWords = { 'horizontal-rule': 'horizontal line' };

const lessonHtmlTextLineText = (line: LessonHtmlTextLine): string =>
  terminalSafeText(visibleUntrustedText(lessonHtmlTextLine(line, LESSON_HTML_TEXT_MARKERS)));

const htmlTextLines = (text: readonly LessonHtmlTextLine[] | null): string[] => {
  if (text === null) return [`     ${LESSON_HTML_TEXT_UNAVAILABLE}`];
  if (text.length === 0) return [`     ${LESSON_HTML_TEXT_INTRO}`, `     ${LESSON_HTML_TEXT_EMPTY}`];
  return [`     ${LESSON_HTML_TEXT_INTRO}`, ...text.map((line) => `     : ${lessonHtmlTextLineText(line)}`)];
};

const lessonContentEntryLines = (entry: LessonContentEntryView, position: number): string[] => {
  if (entry.kept) return [`  ${String(position)}. Kept: block ${String(entry.position)} of the current content ${storedBlockText(entry)}`];
  const { block } = entry;
  const head = `  ${String(position)}. New: ${BLOCK_KIND_TEXT[block.kind]}`;
  if (block.kind === 'html') {
    const mark = (index: number): string => (block.text === null ? '' : `${lessonHtmlAddressMark(lessonHtmlAddressNumber(index))} `);
    return [
      head,
      ...htmlTextLines(block.text),
      ...block.lines.map((line) => `     | ${terminalSafeText(line)}`),
      ...(block.hrefs.length === 0 ? [] : ['     addresses its links lead to:', ...block.hrefs.map((href, index) => `       ${mark(index)}${addressText(href)}`)]),
    ];
  }
  return [
    head,
    `     ${addressText(block.address)}`,
    ...(block.kind === 'link' && block.description !== null ? [`     description: ${quoted(block.description)}`] : []),
    ...(block.kind === 'embed' && block.collapsed ? ['     stored as collapsed'] : []),
  ];
};

const LESSON_CONTENT_UNREADABLE_LINE = 'this item could not be read as a lesson content change; its stored changes follow as they are';

export const changeProposalLessonContentLines = (
  proposal: Pick<ChangeProposalOwnerView, 'operation' | 'target' | 'status' | 'input' | 'effect' | 'lessonHtmlTexts'>,
  context: CourseStructureContext = null,
): ChangeProposalReview | null => {
  if (proposal.operation !== 'lesson.update-content') return null;
  const pointer = context !== null && 'shownAloneFromGroup' in context && proposal.status === 'pending' ? [groupShownLine(context.shownAloneFromGroup)] : [];
  const review = changeProposalApplicable(proposal) ? lessonContentReview(proposal) : null;
  if (review === null) return { lines: [LESSON_CONTENT_UNREADABLE_LINE, ...pointer], rest: proposal.effect };
  return {
    lines: [
      proposal.status === 'pending' ? 'once you approve:' : 'what the review stated:',
      ...review.sentences.map((sentence) => `  ${lessonContentSentenceText(sentence)}`),
      ...review.entries.flatMap((entry, index) => lessonContentEntryLines(entry, index + 1)),
      ...(review.leftOut.length === 0
        ? []
        : ['  These blocks of the current content are not in the new content and will be removed:', ...review.leftOut.map((block) => `    block ${String(block.position)} ${storedBlockText(block)}`)]),
      ...pointer,
    ],
    rest: {},
  };
};

export const lessonFlagsSentenceText = (sentence: LessonFlagsSentence): string => {
  switch (sentence.kind) {
    case 'duration-changed':
      return `The lesson's duration changes from ${String(sentence.before)} min to ${String(sentence.after)} min.`;
    case 'duration-added':
      return `The lesson gets a duration of ${String(sentence.after)} min.`;
    case 'duration-removed':
      return `The lesson's duration of ${String(sentence.before)} min is removed.`;
    case 'duration-readers':
      return 'The duration is shown in course outlines to members and staff and, on the page of a public course that is not archived, to anyone on the internet. Unless the lesson is a free preview lesson, a browser that already loaded such a page can keep showing the earlier duration there.';
    case 'duration-current-edition':
      return 'A saved edition is marked as current only while its saved name, content and duration match the lesson, so after this change another edition, or none, can be marked as current.';
    case 'duration-stale-check':
      return "If the lesson's duration differs when you approve, nothing is applied.";
    case 'preview-on':
      return "The lesson becomes a free preview lesson. Every signed-in member of this workspace can open it, with its content, video, attachments and every edition marked for readers, as they are when you approve and after any later change; while a public course that is not archived contains it, anyone on the internet can open its content, video and editions marked for readers, but not the list of its attachments or links to download them, and that course's public page offers it as a preview. A download link already handed out works for anyone holding it until it expires.";
    case 'preview-public-courses':
      return plural(
        sentence.courses.length,
        `It is in this public course that is not archived: ${nameList(sentence.courses)}.`,
        `It is in these public courses that are not archived: ${nameList(sentence.courses)}.`,
      );
    case 'preview-archived-courses':
      return plural(
        sentence.courses.length,
        `No public course that is not archived contains it, so anyone on the internet can open it only once such a course contains it; it is in the archived public course ${nameList(sentence.courses)}, and restoring that course opens it to anyone on the internet.`,
        `No public course that is not archived contains it, so anyone on the internet can open it only once such a course contains it; it is in the archived public courses ${nameList(sentence.courses)}, and restoring any of them opens it to anyone on the internet.`,
      );
    case 'preview-on-stale-check':
      return 'If, when you approve, the lesson is already a free preview lesson, or the courses that contain it, or whether they are public or archived, differ, nothing is applied.';
    case 'preview-off':
      return 'The lesson stops being a free preview lesson: once you approve, only staff and members whose access includes it can open it, its attachments and its editions or get new links to its attachments and media, and public course pages no longer offer it as a preview. A signed link handed out before, such as a download link for an attachment, can keep working until it expires; a media address that is public on its own (an external video or document, or a video served without a signing key) is not revoked and stays usable by anyone who kept it.';
    case 'preview-off-stale-check':
      return 'If, when you approve, the lesson is no longer a free preview lesson, nothing is applied.';
    case 'no-grants-change':
      return "No member's grants change.";
  }
};

const LESSON_FLAGS_UNREADABLE_LINE = 'this item could not be read as a lesson duration or free preview lesson change; its stored changes follow as they are';

export const changeProposalLessonFlagsLines = (
  proposal: Pick<ChangeProposalOwnerView, 'operation' | 'target' | 'status' | 'input' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'accessLabels'>>,
  context: CourseStructureContext = null,
): ChangeProposalReview | null => {
  if (!changeProposalSetsLessonFlag(proposal)) return null;
  const pointer = context !== null && 'shownAloneFromGroup' in context && proposal.status === 'pending' ? [groupShownLine(context.shownAloneFromGroup)] : [];
  const sentences = changeProposalApplicable(proposal) ? lessonFlagsSentences(proposal, { courses: proposal.accessLabels?.courses ?? [] }) : null;
  if (sentences === null) return { lines: [LESSON_FLAGS_UNREADABLE_LINE, ...pointer], rest: proposal.effect };
  return {
    lines: [
      proposal.status === 'pending' ? 'once you approve:' : 'what the review stated:',
      ...sentences.map((sentence) => `  ${lessonFlagsSentenceText(sentence)}`),
      ...pointer,
    ],
    rest: {},
  };
};

export const courseDescriptionSentenceText = (sentence: CourseDescriptionSentence): string => {
  switch (sentence.kind) {
    case 'description-set':
      return "The course's description is replaced by the text below, shown as plain text.";
    case 'description-cleared':
      return "The course's description is removed.";
    case 'description-unchanged':
      return 'The proposed description matches the current one. Approving leaves it unchanged.';
    case 'description-readers-public':
      return 'The course is public and not archived, so anyone on the internet will see this change on its public page and the public course list; members whose access includes one of its modules or lessons will see it on their course list and the course\'s page, and staff will see it too.';
    case 'description-readers-private':
      return "The course is not public and not archived, so it has no public page: staff and members whose access includes one of its modules or lessons will see this change on their course list and the course's page.";
    case 'description-readers-archived':
      return sentence.publiclyVisible
        ? "The course is archived, so until it is restored only staff can read this change. Once it is restored, members whose access includes one of its modules or lessons will see it on their course list and the course's page and, while the course is public, anyone on the internet will see it on its public page and the public course list."
        : "The course is archived, so until it is restored only staff can read this change. Once it is restored, staff and members whose access includes one of its modules or lessons will see it on their course list and the course's page. The course is not public, so restoring it does not publish the description; if the course is public when it is restored, anyone on the internet can read the description on its public page and the public course list.";
    case 'description-stale-check':
      return "If, when you approve, the course's description, or whether the course is public or archived, differs, nothing is applied.";
    case 'no-grants-change':
      return "No member's grants change.";
  }
};

const COURSE_DESCRIPTION_UNREADABLE_LINE = 'this item could not be read as a course description change; its stored changes follow as they are';

const descriptionTextLines = (heading: string, lines: readonly string[]): string[] =>
  [heading, ...(lines.length === 0 ? ['     (empty)'] : lines.map((line) => `     | ${terminalSafeText(line)}`))];

export const changeProposalCourseDescriptionLines = (
  proposal: Pick<ChangeProposalOwnerView, 'operation' | 'target' | 'status' | 'input' | 'effect'>,
  context: CourseStructureContext = null,
): ChangeProposalReview | null => {
  if (!changeProposalSetsCourseDescription(proposal)) return null;
  const pointer = context !== null && 'shownAloneFromGroup' in context && proposal.status === 'pending' ? [groupShownLine(context.shownAloneFromGroup)] : [];
  const review = changeProposalApplicable(proposal) ? courseDescriptionReview(proposal) : null;
  if (review === null) return { lines: [COURSE_DESCRIPTION_UNREADABLE_LINE, ...pointer], rest: proposal.effect };
  return {
    lines: [
      proposal.status === 'pending' ? 'once you approve:' : 'what the review stated:',
      ...review.sentences.map((sentence) => `  ${courseDescriptionSentenceText(sentence)}`),
      ...descriptionTextLines('  description at submission:', review.before),
      ...descriptionTextLines(proposal.status === 'pending' ? '  description after approval:' : '  description proposed:', review.after),
      ...pointer,
    ],
    rest: {},
  };
};
