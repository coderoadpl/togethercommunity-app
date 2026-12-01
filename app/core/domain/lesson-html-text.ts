import { z } from 'zod';

import { LESSON_CONTENT_PROPOSAL_LIMITS } from './lesson-content-proposal.js';

const SHORTEST_LINK = '<a href=""></a>';

export const LESSON_HTML_TEXT_LIMITS = {
  lines: LESSON_CONTENT_PROPOSAL_LIMITS.htmlMaxLength,
  parts: LESSON_CONTENT_PROPOSAL_LIMITS.htmlMaxLength,
  textLength: 4 * LESSON_CONTENT_PROPOSAL_LIMITS.htmlMaxLength,
  addresses: Math.floor(LESSON_CONTENT_PROPOSAL_LIMITS.htmlMaxLength / SHORTEST_LINK.length),
  addressLength: LESSON_CONTENT_PROPOSAL_LIMITS.addressMaxLength,
  addressesLength: LESSON_CONTENT_PROPOSAL_LIMITS.htmlMaxLength,
  entries: LESSON_CONTENT_PROPOSAL_LIMITS.entries,
} as const;

export const LESSON_HTML_TEXT_BUDGET = {
  proposalBytes: LESSON_CONTENT_PROPOSAL_LIMITS.liveContentMaxBytes,
  groupBytes: 1024 * 1024,
} as const;

const lessonHtmlTextMarkerSchema = z.enum(['horizontal-rule']);

export type LessonHtmlTextMarker = z.output<typeof lessonHtmlTextMarkerSchema>;

export type LessonHtmlTextMarkerWords = Readonly<Record<LessonHtmlTextMarker, string>>;

const lessonHtmlTextPartSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string().min(1).max(LESSON_HTML_TEXT_LIMITS.textLength) }).strict(),
  z.object({ kind: z.literal('address'), number: z.number().int().min(1).max(LESSON_HTML_TEXT_LIMITS.addresses) }).strict(),
  z.object({ kind: z.literal('marker'), marker: lessonHtmlTextMarkerSchema }).strict(),
]);

export type LessonHtmlTextPart = z.output<typeof lessonHtmlTextPartSchema>;

export type LessonHtmlTextLine = readonly LessonHtmlTextPart[];

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

export const lessonHtmlTextSchema = z.discriminatedUnion('available', [
  z.object({
    available: z.literal(true),
    lines: z.array(z.array(lessonHtmlTextPartSchema).max(LESSON_HTML_TEXT_LIMITS.parts)).max(LESSON_HTML_TEXT_LIMITS.lines),
    addresses: z.array(z.string().min(1).max(LESSON_HTML_TEXT_LIMITS.addressLength)).max(LESSON_HTML_TEXT_LIMITS.addresses),
  }).strict(),
  z.object({ available: z.literal(false) }).strict(),
]).superRefine((view, context) => {
  if (!view.available) return;
  const parts = view.lines.flat();
  if (parts.length > LESSON_HTML_TEXT_LIMITS.parts) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: `a text view holds at most ${String(LESSON_HTML_TEXT_LIMITS.parts)} parts` });
  }
  if (sum(parts.map((part) => (part.kind === 'text' ? part.text.length : 0))) > LESSON_HTML_TEXT_LIMITS.textLength) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: `a text view holds at most ${String(LESSON_HTML_TEXT_LIMITS.textLength)} characters of text` });
  }
  if (sum(view.addresses.map((address) => address.length)) > LESSON_HTML_TEXT_LIMITS.addressesLength) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: `the addresses of a text view hold at most ${String(LESSON_HTML_TEXT_LIMITS.addressesLength)} characters` });
  }
  if (parts.some((part) => part.kind === 'address' && part.number > view.addresses.length)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'every address mark of a text view names an address in its list' });
  }
});

export type LessonHtmlText = z.output<typeof lessonHtmlTextSchema>;

const lessonHtmlTextEntrySchema = z.object({
  entry: z.number().int().min(1).max(LESSON_HTML_TEXT_LIMITS.entries),
  text: lessonHtmlTextSchema,
}).strict();

export type LessonHtmlTextEntry = z.output<typeof lessonHtmlTextEntrySchema>;

export const lessonHtmlTextEntriesSchema = z.array(lessonHtmlTextEntrySchema).max(LESSON_HTML_TEXT_LIMITS.entries).superRefine((entries, context) => {
  if (entries.some((entry, index) => index > 0 && entry.entry <= (entries[index - 1]?.entry ?? 0))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'the text views are listed once per entry, in entry order' });
  }
});

export const lessonHtmlAddressNumber = (index: number): number => index + 1;

export const lessonHtmlAddressMark = (number: number): string => `[${String(number)}]`;

export const lessonHtmlTextLine = (line: LessonHtmlTextLine, markers: LessonHtmlTextMarkerWords): string =>
  line.map((part) => {
    if (part.kind === 'text') return part.text;
    return part.kind === 'address' ? lessonHtmlAddressMark(part.number) : `[${markers[part.marker]}]`;
  }).join('');
