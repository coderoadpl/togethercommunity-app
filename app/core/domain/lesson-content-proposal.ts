import { z } from 'zod';

import { inspectVideoEmbedUrl, VIDEO_EMBED_URL_MESSAGE, type LessonBlock } from './course.js';
import { validation, type AppError } from './errors.js';
import { inspectSandboxEmbedUrl } from './lesson-links.js';
import { shopCourseCatalogIdSchema } from './shop-course-catalog.js';
import { strictInput } from './strict-input.js';
import { isLabelledCharacterAt } from './visible-text.js';

export const LESSON_CONTENT_PROPOSAL_LIMITS = {
  entries: 50,
  htmlMaxLength: 20_000,
  descriptionMaxLength: 1_000,
  addressMaxLength: 2_048,
  liveContentMaxBytes: 512 * 1024,
  htmlMaxDepth: 32,
} as const;

export const LESSON_CONTENT_TOO_LARGE = {
  code: 'lesson_content_too_large',
  message: 'The current lesson content is too large to change through a proposal',
} as const;

export const REFUSED_HTML_NAME = {
  element: 'html_element_not_allowed',
  attribute: 'html_attribute_not_allowed',
  maxLength: 64,
} as const;

export type RefusedHtmlName =
  | { changeProposalRefusal: typeof REFUSED_HTML_NAME.element; refusedElement: string }
  | { changeProposalRefusal: typeof REFUSED_HTML_NAME.attribute; refusedElement: string; refusedAttribute: string };

const boundedName = (name: string): string => Array.from(name).slice(0, REFUSED_HTML_NAME.maxLength).join('');

export const refusedHtmlElement = (element: string): RefusedHtmlName => ({
  changeProposalRefusal: REFUSED_HTML_NAME.element,
  refusedElement: boundedName(element),
});

export const refusedHtmlAttribute = (element: string, attribute: string): RefusedHtmlName => ({
  changeProposalRefusal: REFUSED_HTML_NAME.attribute,
  refusedElement: boundedName(element),
  refusedAttribute: boundedName(attribute),
});

export interface LessonContentProblem {
  message: string;
  details?: RefusedHtmlName;
}

export interface LessonContentRefusal extends LessonContentProblem {
  block: number;
}

const keptEntrySchema = z.object({ kept: z.number().int().min(0) }).strict();
const proposedHtmlSchema = z.object({
  type: z.literal('html'),
  html: z.string().min(1).max(LESSON_CONTENT_PROPOSAL_LIMITS.htmlMaxLength),
}).strict();
const proposedLinkSchema = z.object({
  type: z.literal('link'),
  url: z.string().min(1).max(LESSON_CONTENT_PROPOSAL_LIMITS.addressMaxLength),
  description: z.string().min(1).max(LESSON_CONTENT_PROPOSAL_LIMITS.descriptionMaxLength).optional(),
}).strict();
const proposedEmbedSchema = z.object({
  type: z.literal('embed'),
  embedUrl: z.string().min(1).max(LESSON_CONTENT_PROPOSAL_LIMITS.addressMaxLength),
  collapsed: z.boolean().optional(),
}).strict();
const proposedEntrySchema = z.union([keptEntrySchema, proposedHtmlSchema, proposedLinkSchema, proposedEmbedSchema]);

export type ProposedLessonContentEntry = z.infer<typeof proposedEntrySchema>;
export type ProposedLessonBlock = Exclude<ProposedLessonContentEntry, { kept: number }>;

const FIELDS = {
  html: ['type', 'html'],
  link: ['type', 'url', 'description'],
  embed: ['type', 'embedUrl', 'collapsed'],
} as const;

const PANEL_ONLY = { video: 'video', pdf: 'PDF' } as const;

const textField = (value: unknown, field: string, max: number, optional = false): string | null => {
  if (value === undefined && optional) return null;
  return z.string().min(1).max(max).safeParse(value).success
    ? null
    : `${field} must be text of 1 to ${max.toLocaleString('en-US')} characters`;
};

const blockFieldProblem = (entry: Record<string, unknown>): string | null => {
  const { type } = entry;
  if (type === 'video' || type === 'pdf') return `a new ${PANEL_ONLY[type]} block cannot be proposed; add it in the panel`;
  if (type !== 'html' && type !== 'link' && type !== 'embed') return 'type must be html, link or embed';
  const allowed: readonly string[] = FIELDS[type];
  const extra = Object.keys(entry).find((key) => !allowed.includes(key));
  if (extra !== undefined) return `a ${type} block cannot hold the field ${extra}`;
  const limits = LESSON_CONTENT_PROPOSAL_LIMITS;
  if (type === 'html') return textField(entry.html, 'html', limits.htmlMaxLength);
  if (type === 'link') {
    return textField(entry.url, 'url', limits.addressMaxLength)
      ?? textField(entry.description, 'description', limits.descriptionMaxLength, true);
  }
  if (entry.collapsed !== undefined && typeof entry.collapsed !== 'boolean') return 'collapsed must be true or false';
  return textField(entry.embedUrl, 'embedUrl', limits.addressMaxLength);
};

const entryProblem = (raw: unknown, keptAt: Map<number, number>, block: number): string | null => {
  const record = z.record(z.unknown()).safeParse(raw);
  if (!record.success) return 'each block must be an object';
  const entry = record.data;
  if (!('kept' in entry)) return blockFieldProblem(entry);
  if (Object.keys(entry).length > 1) return 'a kept block holds only the field kept';
  const position = z.number().int().min(0).safeParse(entry.kept);
  if (!position.success) return 'kept must be a whole number from 0';
  const earlier = keptAt.get(position.data);
  if (earlier !== undefined) return `position ${String(position.data)} of the current content is already kept as block ${String(earlier)}`;
  keptAt.set(position.data, block);
  return null;
};

const contentsSchema = z.array(z.unknown()).superRefine((entries, context) => {
  if (entries.length > LESSON_CONTENT_PROPOSAL_LIMITS.entries) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: `The new content may hold at most ${String(LESSON_CONTENT_PROPOSAL_LIMITS.entries)} blocks` });
    return;
  }
  const keptAt = new Map<number, number>();
  for (const [index, entry] of entries.entries()) {
    const problem = entryProblem(entry, keptAt, index + 1);
    if (problem !== null) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [index], message: `Block ${String(index + 1)}: ${problem}` });
      return;
    }
  }
}).pipe(z.array(proposedEntrySchema));

export const lessonContentProposalInputSchema = strictInput(z.object({
  id: shopCourseCatalogIdSchema,
  contents: contentsSchema,
}).strict());

export type LessonContentProposalInput = z.infer<typeof lessonContentProposalInputSchema>;

export const lessonContentProposalBodySchema = strictInput(z.object({ contents: contentsSchema }).strict());

export const storedLessonContentsSchema = z.array(z.record(z.string(), z.unknown()));

const hex = (character: string): string => (character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0');

type ExemptCharacter = (character: string) => boolean;

const NOTHING_EXEMPT: ExemptCharacter = () => false;

const HTML_LAYOUT_WHITESPACE: ExemptCharacter = (character) => character === '\n' || character === '\t';

const LINE_FEED: ExemptCharacter = (character) => character === '\n';

const labelledCharacterIn = (text: string, exempt: ExemptCharacter): string | null => {
  let index = 0;
  for (const character of text) {
    if (!exempt(character) && isLabelledCharacterAt(text, index)) return character;
    index += character.length;
  }
  return null;
};

const characterProblem = (text: string, subject: string, exempt: ExemptCharacter): string | null => {
  const character = labelledCharacterIn(text, exempt);
  return character === null ? null : `remove U+${hex(character)} from ${subject}; the review cannot show it as written`;
};

export const proposedCharacterProblem = (text: string, subject: string, insideHtml = false): string | null =>
  characterProblem(text, subject, insideHtml ? HTML_LAYOUT_WHITESPACE : NOTHING_EXEMPT);

export const proposedMultilineTextProblem = (text: string, subject: string): string | null => characterProblem(text, subject, LINE_FEED);

const parsedAddress = (value: string): URL | null => {
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

const HTTPS_START = /^https:\/\/[A-Za-z0-9[]/u;
const PRINTABLE_ASCII = /^[\u0021-\u007E]*$/u;
const PERCENT_ESCAPE_RUN = /(?:%[0-9A-Fa-f]{2})+/gu;
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const utf8Text = (bytes: Uint8Array): string | null => {
  try {
    return UTF8.decode(bytes);
  } catch {
    return null;
  }
};

const percentDecoded = (text: string): string | null => {
  let decoded = '';
  let from = 0;
  for (const run of text.matchAll(PERCENT_ESCAPE_RUN)) {
    const bytes = Uint8Array.from(run[0].split('%').slice(1), (pair) => Number.parseInt(pair, 16));
    const runText = utf8Text(bytes);
    if (runText === null) return null;
    decoded += `${text.slice(from, run.index)}${runText}`;
    from = run.index + run[0].length;
  }
  return `${decoded}${text.slice(from)}`;
};

const HTTPS_SCHEME = 'https://';

const authorityOf = (value: string): string => value.slice(HTTPS_SCHEME.length).split(/[/?#]/u)[0] ?? '';

// The written form, not the parsed URL: the parser drops dot segments and with them any escape they held.
const encodedProblem = (value: string, subject: string): string | null => {
  const decoded = percentDecoded(value.slice(HTTPS_SCHEME.length + authorityOf(value).length));
  if (decoded === null) return `${subject} holds a percent-encoded sequence that is not UTF-8 text`;
  const character = labelledCharacterIn(decoded, NOTHING_EXEMPT);
  return character === null
    ? null
    : `${subject}, with its percent-encoded characters decoded, holds U+${hex(character)} where the review would label it; remove that character or the percent-encoded characters that make the review label it`;
};

export const proposedAddressProblem = (value: string, subject: string): string | null => {
  if (value.length > LESSON_CONTENT_PROPOSAL_LIMITS.addressMaxLength) return `${subject} must be at most 2,048 characters`;
  if (/\s/u.test(value)) return `${subject} must not hold spaces, tabs or line breaks`;
  const character = proposedCharacterProblem(value, subject);
  if (character !== null) return character;
  if (/[<>]/u.test(value)) return `${subject} must not hold < or >`;
  if (value.startsWith(HTTPS_SCHEME) && !PRINTABLE_ASCII.test(value)) {
    return `${subject} must be written in printable ASCII: write a host outside ASCII in its punycode form (xn--) and percent-encode any other character`;
  }
  if (!HTTPS_START.test(value)) return `${subject} must be a full address starting with https://`;
  if (value.includes('\\')) return `${subject} must not hold a backslash`;
  if (authorityOf(value).includes('%')) return `${subject} must not hold a percent-encoded character in its host`;
  const url = parsedAddress(value);
  if (url === null) return `${subject} must be a full address starting with https://`;
  if (url.username !== '' || url.password !== '') return `${subject} must not hold a user name or password`;
  return encodedProblem(value, subject);
};

const embedProblem = (embedUrl: string): string | null => {
  const character = proposedCharacterProblem(embedUrl, 'the embed address');
  if (character !== null) return character;
  const inspection = inspectVideoEmbedUrl(embedUrl);
  if (inspection.kind === 'supported') return null;
  if (inspection.kind === 'invalid-provider') return VIDEO_EMBED_URL_MESSAGE[inspection.provider];
  return inspection.kind === 'unsupported' ? VIDEO_EMBED_URL_MESSAGE.unsupportedHost : VIDEO_EMBED_URL_MESSAGE.url;
};

const linkProblem = (url: string, description: string | undefined): string | null => {
  const address = proposedAddressProblem(url, 'the link address');
  if (address !== null) return address;
  if (inspectSandboxEmbedUrl(url).kind === 'embeddable') {
    return 'the lesson page would show this link as an embedded code sandbox; add it in the panel';
  }
  return description === undefined ? null : proposedCharacterProblem(description, 'the description');
};

export const proposedEntryProblem = (entry: ProposedLessonContentEntry): string | null => {
  if ('kept' in entry) return null;
  if (entry.type === 'link') return linkProblem(entry.url, entry.description);
  if (entry.type === 'embed') return embedProblem(entry.embedUrl);
  return null;
};

export const lessonContentRefusal = (block: number, problem: string | LessonContentProblem): LessonContentRefusal => {
  const { message, details } = typeof problem === 'string' ? { message: problem, details: undefined } : problem;
  return details === undefined
    ? { block, message: `Block ${String(block)}: ${message}` }
    : { block, message: `Block ${String(block)}: ${message}`, details };
};

export const keptPositionRefusal = (
  contents: readonly ProposedLessonContentEntry[],
  liveBlockCount: number,
): LessonContentRefusal | null => {
  const index = contents.findIndex((entry) => 'kept' in entry && entry.kept >= liveBlockCount);
  const entry = contents[index];
  return entry === undefined || !('kept' in entry)
    ? null
    : lessonContentRefusal(index + 1, `there is no block at position ${String(entry.kept)}`);
};

export const proposedLessonBlock = (entry: ProposedLessonBlock): LessonBlock | null => {
  if (entry.type !== 'embed') return entry;
  const inspection = inspectVideoEmbedUrl(entry.embedUrl);
  if (inspection.kind !== 'supported') return null;
  return entry.collapsed === undefined
    ? { type: 'embed', embedUrl: inspection.embedUrl }
    : { type: 'embed', embedUrl: inspection.embedUrl, collapsed: entry.collapsed };
};

export const lessonContentTooLarge = (contents: unknown): boolean =>
  new TextEncoder().encode(JSON.stringify(contents)).length > LESSON_CONTENT_PROPOSAL_LIMITS.liveContentMaxBytes;

export const lessonContentTooLargeError = (): AppError =>
  validation(LESSON_CONTENT_TOO_LARGE.message, { changeProposalRefusal: LESSON_CONTENT_TOO_LARGE.code });

export const resolvedLessonContents = (
  contents: readonly ProposedLessonContentEntry[],
  stored: readonly Record<string, unknown>[],
): Record<string, unknown>[] | null => {
  const resolved: Record<string, unknown>[] = [];
  for (const entry of contents) {
    const block = 'kept' in entry ? stored[entry.kept] : proposedLessonBlock(entry);
    if (block === undefined || block === null) return null;
    resolved.push(block);
  }
  return resolved;
};

const sortedKeys = (_key: string, value: unknown): unknown => {
  const record = z.record(z.string(), z.unknown()).safeParse(value);
  return Array.isArray(value) || !record.success
    ? value
    : Object.fromEntries(Object.entries(record.data).sort(([left], [right]) => (left < right ? -1 : 1)));
};

export const sameLessonContents = (left: readonly Record<string, unknown>[], right: readonly Record<string, unknown>[]): boolean =>
  JSON.stringify(left, sortedKeys) === JSON.stringify(right, sortedKeys);
