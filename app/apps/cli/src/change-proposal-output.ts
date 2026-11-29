import {
  isChangeProposalFileMissingNote,
  isChangeProposalImageMissingNote,
  registeredChangeProposalOperation,
  SHIPX_SENDER_EFFECT_FIELDS,
  shipxSenderReview,
  type ChangeProposalEffect,
  type ChangeProposalInput,
  type RegisteredChangeProposalOperation,
  type ShipxSenderField,
} from '#core/domain/index.js';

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
  return label === null ? `applied: ${appliedResourceId}` : `applied: ${label} ${appliedResourceId}`;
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
