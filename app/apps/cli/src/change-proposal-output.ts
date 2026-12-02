import {
  changeProposalCourseSummary,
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
  proposal: Pick<ChangeProposalOwnerView, 'operation' | 'status' | 'input' | 'effect'> & Partial<Pick<ChangeProposalOwnerView, 'targetCourse' | 'targetLabel'>>,
  audience = true,
  liveNameChangedTo?: string | null,
): ChangeProposalReview | null => {
  const summary = changeProposalCourseSummary({
    operation: proposal.operation,
    input: proposal.input,
    effect: proposal.effect,
    targetLabel: proposal.targetLabel ?? null,
    ...(proposal.targetCourse === undefined ? {} : { targetCourse: proposal.targetCourse }),
  }, liveNameChangedTo);
  if (summary === null) return null;
  const pending = proposal.status === 'pending';
  const rest = Object.fromEntries(Object.entries(proposal.effect).filter(([field]) => !summary.reviewedFields.includes(field)));
  if (summary.operation === 'course.create') {
    const note = summary.privateAndEmpty && pending
      ? ['  private, not archived, without modules or lessons and not on the public course list; staff see it at once, and a signed-in member of the workspace who has its id can read its name']
      : [];
    return { lines: [`new course: ${quoted(summary.name)}`, ...note], rest };
  }
  const nameDrift = pending ? summary.liveNameChangedTo : null;
  const reachDrift = pending && summary.publicPage === 'changed';
  const heading = nameDrift === null && !reachDrift ? 'now -> after approval' : 'recorded before -> proposed';
  const publicPage = pending && (reachDrift || (nameDrift === null && audience)) ? PUBLIC_PAGE_LINE[summary.publicPage] : null;
  return {
    lines: [
      `course name (${heading}): ${quoted(summary.nameBefore)} -> ${quoted(summary.nameAfter)}`,
      ...(nameDrift === null ? [] : [`  the course is now named ${quoted(nameDrift)}, so approving this rename changes nothing`]),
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

export const changeProposalGroupCourseNames = (
  items: readonly GroupCourseItem[],
  nameDrift: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> => {
  const names = new Map<string, string>();
  for (const item of items) {
    const name = inputText(item.input, 'name');
    const id = item.operation === 'course.create' ? changeProposalReference(item.id) : item.operation === 'course.update' ? inputText(item.input, 'id') : null;
    if (id !== null && name !== null && !nameDrift.has(id)) names.set(id, name);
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
  archived = false,
): string => {
  const finalName = finalNames.get(entry.id);
  if (createdBefore.has(entry.id)) return finalName === undefined ? CREATED_IN_GROUP : `${quoted(finalName)} (${CREATED_IN_GROUP})`;
  if (entry.title === null) return grouped && isChangeProposalReference(entry.id) ? 'a reference to an item of its group' : 'no longer exists';
  if (archived) return `${terminalSafeText(entry.title)} (archived)`;
  const renamed = renamedLiveCourse(entry.id, finalNames);
  return renamed === null ? terminalSafeText(entry.title) : `${quoted(renamed)} (renamed in this group)`;
};

export const changeProposalCreatedProductCourseLines = (
  proposal: Pick<ChangeProposalOwnerView, 'operation' | 'effect'>,
  createdBefore: ReadonlySet<string>,
  finalNames: ReadonlyMap<string, string>,
): string[] => {
  const grants = changeProposalCreatedProductAccess(proposal);
  if (grants === null) return [];
  const lines = [...new Set(grants.map((item) => item.courseId))].flatMap((id) => {
    const renamed = renamedLiveCourse(id, finalNames);
    const title = createdBefore.has(id) ? changeProposalAccessCourseTitle({ id, title: null }, true, createdBefore, finalNames)
      : renamed === null ? null : `${quoted(renamed)} (renamed in this group)`;
    return title === null ? [] : [`  course ${terminalSafeText(id)}: ${title}`];
  });
  return lines.length === 0 ? [] : ['names:', ...lines];
};
