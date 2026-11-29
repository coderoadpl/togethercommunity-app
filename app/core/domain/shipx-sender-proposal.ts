import { z } from 'zod';

import type { ChangeProposalEffect, ChangeProposalInput } from './change-proposal.js';
import { hasControlOrBidiCharacters } from './change-proposal-download.js';
import { sha256HexOfText } from './change-proposal-group-digest.js';
import { normalizeShipxSenderPhone, shipxSenderSchema, type ShipxSender } from './shipx.js';
import { strictInput } from './strict-input.js';

export const SHIPX_SET_SENDER_OPERATION = 'shipx.set-sender';

const SINGLE_LINE_MESSAGE = 'must be a single line without control or bidirectional formatting characters';

const singleLine = (schema: z.ZodString) => schema.refine((text) => !hasControlOrBidiCharacters(text), SINGLE_LINE_MESSAGE);

export const SHIPX_SENDER_PHONE_MAX_LENGTH = 20;

const proposedPhoneSchema = singleLine(z.string().max(SHIPX_SENDER_PHONE_MAX_LENGTH).trim())
  .transform((phone, context) => {
    const normalized = normalizeShipxSenderPhone(phone);
    if (normalized === null) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Phone must be a Polish 9-digit number' });
      return z.NEVER;
    }
    return normalized;
  });

/** What a key may propose as the sender: stricter than the owner's own form, and the phone is stored as its nine digits. */
const shipxSenderProposalSchema = z.object({
  name: singleLine(z.string().trim().min(1).max(100)),
  company: singleLine(z.string().trim().min(1).max(100)).nullable().default(null),
  email: singleLine(z.string().trim().email().max(200)),
  phone: proposedPhoneSchema,
  street: singleLine(z.string().trim().min(1).max(100)),
  buildingNumber: singleLine(z.string().trim().min(1).max(20)),
  city: singleLine(z.string().trim().min(1).max(100)),
  postCode: singleLine(z.string().trim().regex(/^\d{2}-\d{3}$/, 'Post code must look like 00-000')),
}).strict();

export const shipxSetSenderInputSchema = strictInput(z.object({ sender: shipxSenderProposalSchema.nullable() }).strict());

export type ShipxSetSenderInput = z.output<typeof shipxSetSenderInputSchema>;

const storedShipxSenderSchema = shipxSenderSchema.strict();

export type ShipxStoredSender =
  | { state: 'absent' }
  | { state: 'readable'; sender: ShipxSender; digest: string }
  | { state: 'unreadable'; digest: string };

const canonicalJson = (value: unknown): string => JSON.stringify(value, (_key, nested: unknown) => {
  if (nested === null || typeof nested !== 'object' || Array.isArray(nested)) return nested;
  return Object.fromEntries(Object.entries(nested).sort(([left], [right]) => left.localeCompare(right)));
});

/** Classifies the stored sender column; unknown fields count as unreadable, and the digest binds the exact stored value. */
export const storedShipxSender = (raw: unknown): ShipxStoredSender => {
  if (raw === null || raw === undefined) return { state: 'absent' };
  const digest = sha256HexOfText(canonicalJson(raw));
  const parsed = storedShipxSenderSchema.safeParse(raw);
  return parsed.success ? { state: 'readable', sender: parsed.data, digest } : { state: 'unreadable', digest };
};

export const readableShipxSender = (stored: ShipxStoredSender): ShipxSender | null =>
  stored.state === 'readable' ? stored.sender : null;

export const SHIPX_SENDER_FIELDS = ['name', 'company', 'email', 'phone', 'street', 'buildingNumber', 'city', 'postCode'] as const;

export type ShipxSenderField = (typeof SHIPX_SENDER_FIELDS)[number];

const SNAPSHOT_FIELD: Readonly<Record<ShipxSenderField, string>> = {
  name: 'senderName',
  company: 'senderCompany',
  email: 'senderEmail',
  phone: 'senderPhone',
  street: 'senderStreet',
  buildingNumber: 'senderBuildingNumber',
  city: 'senderCity',
  postCode: 'senderPostCode',
};

const SNAPSHOT_STATE = 'senderState';

const SNAPSHOT_DIGEST = 'senderDigest';

export const SHIPX_SENDER_EFFECT_FIELDS: readonly string[] = [
  SNAPSHOT_STATE,
  SNAPSHOT_DIGEST,
  ...SHIPX_SENDER_FIELDS.map((field) => SNAPSHOT_FIELD[field]),
];

export const shipxSenderSnapshot = (stored: ShipxStoredSender): ChangeProposalInput => {
  const sender = readableShipxSender(stored);
  return {
    [SNAPSHOT_STATE]: stored.state,
    [SNAPSHOT_DIGEST]: stored.state === 'absent' ? null : stored.digest,
    ...Object.fromEntries(SHIPX_SENDER_FIELDS.map((field) => [SNAPSHOT_FIELD[field], sender?.[field] ?? null])),
  };
};

const storedStateSchema = z.enum(['absent', 'readable', 'unreadable']);

export type ShipxSenderStoredState = z.output<typeof storedStateSchema>;

export type ShipxSenderFieldChange = 'unchanged' | 'set' | 'changed' | 'removed';

export interface ShipxSenderReviewRow {
  field: ShipxSenderField;
  before: string | null;
  after: string | null;
  change: ShipxSenderFieldChange;
}

/** The sender review of a `shipx.set-sender` proposal, read only from what the proposal stored. */
export interface ShipxSenderReview {
  proposed: ShipxSender | null;
  rows: ShipxSenderReviewRow[];
  storedBefore: ShipxSenderStoredState;
  storedUnreadable: boolean;
}

const fieldChange = (before: string | null, after: string | null): ShipxSenderFieldChange => {
  if (before === after) return 'unchanged';
  if (before === null) return 'set';
  return after === null ? 'removed' : 'changed';
};

const textOrNull = z.string().nullable().catch(null);

export const shipxSenderReview = (
  proposal: { operation: string; input: ChangeProposalInput; effect: ChangeProposalEffect },
): ShipxSenderReview | null => {
  if (proposal.operation !== SHIPX_SET_SENDER_OPERATION) return null;
  const proposed = z.object({ sender: shipxSenderSchema.nullable() }).safeParse(proposal.input);
  if (!proposed.success) return null;
  const sender = proposed.data.sender;
  const stateChange = proposal.effect[SNAPSHOT_STATE];
  const afterState: ShipxSenderStoredState = sender === null ? 'absent' : 'readable';
  const storedBefore = stateChange !== undefined && 'before' in stateChange
    ? storedStateSchema.catch(afterState).parse(stateChange.before)
    : afterState;
  const rows = SHIPX_SENDER_FIELDS.map((field): ShipxSenderReviewRow => {
    const after = sender?.[field] ?? null;
    const change = proposal.effect[SNAPSHOT_FIELD[field]];
    const before = change !== undefined && 'before' in change ? textOrNull.parse(change.before) : after;
    return { field, before, after, change: fieldChange(before, after) };
  });
  return { proposed: sender, rows, storedBefore, storedUnreadable: storedBefore === 'unreadable' };
};

const connectionViewSchema = z.object({ configured: z.boolean() }).strict();

/** The narrow integration read of a propose-mode key: the sender and whether each connection is configured, never a credential. */
export const shipxSenderSettingsViewSchema = z.object({
  sender: shipxSenderSchema.strict().nullable(),
  connections: z.object({ sandbox: connectionViewSchema, production: connectionViewSchema }).strict(),
}).strict();

export type ShipxSenderSettingsView = z.output<typeof shipxSenderSettingsViewSchema>;

export const shipxSenderSavedSchema = z.object({ sender: shipxSenderSchema.strict().nullable() }).strict();

export type ShipxSenderSaved = z.output<typeof shipxSenderSavedSchema>;
