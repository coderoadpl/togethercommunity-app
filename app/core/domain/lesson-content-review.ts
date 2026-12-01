import { z } from 'zod';

import type { ChangeProposal } from './change-proposal.js';
import { courseSalesAddress, type CourseSalesAddress } from './course-reach.js';
import type { CourseRenameSentence } from './course-rename.js';
import {
  lessonContentProposalInputSchema,
  proposedLessonBlock,
  sameLessonContents,
  storedLessonContentsSchema,
} from './lesson-content-proposal.js';
import type { LessonHtmlText, LessonHtmlTextEntry, LessonHtmlTextLine } from './lesson-html-text.js';
import { visibleUntrustedText } from './visible-text.js';

export type LessonContentSentence =
  | { kind: 'content-unchanged' }
  | { kind: 'content-replaced' }
  | { kind: 'content-cleared' }
  | { kind: 'content-kept' }
  | { kind: 'content-html-source' }
  | { kind: 'content-external' }
  | { kind: 'content-reach-members' }
  | { kind: 'content-reach-signed-in' }
  | { kind: 'content-reach-public' }
  | { kind: 'content-editions-kept' }
  | { kind: 'content-current-edition' }
  | { kind: 'content-stale-check' }
  | Extract<CourseRenameSentence, { kind: 'no-grants-change' }>;

export type LessonBlockKind = 'html' | 'link' | 'pdf' | 'embed' | 'video';

export interface StoredLessonBlockView {
  position: number;
  kind: LessonBlockKind;
  detail: string | null;
}

export type NewLessonBlockView =
  | { kind: 'html'; lines: string[]; text: LessonHtmlTextLine[] | null; hrefs: CourseSalesAddress[] }
  | { kind: 'link'; address: CourseSalesAddress; description: string | null }
  | { kind: 'embed'; address: CourseSalesAddress; collapsed: boolean };

export type LessonContentEntryView = { kept: false; block: NewLessonBlockView } | ({ kept: true } & StoredLessonBlockView);

export interface LessonContentReview {
  sentences: LessonContentSentence[];
  entries: LessonContentEntryView[];
  leftOut: StoredLessonBlockView[];
}

const effectSchema = z.object({
  contents: z.object({ before: storedLessonContentsSchema, after: storedLessonContentsSchema }).strict(),
  isPreview: z.object({ before: z.boolean(), after: z.boolean() }).strict(),
  publicCourseIds: z.object({ before: z.array(z.string()), after: z.array(z.string()) }).strict(),
}).strict();

const shownAddress = (address: string): CourseSalesAddress => courseSalesAddress(visibleUntrustedText(address));

const ANCHOR = /<a href="([^"]*)">/gu;

const storedHrefsOf = (html: string): string[] =>
  [...html.matchAll(ANCHOR)].map((match) => (match[1] ?? '').replaceAll('&quot;', '"').replaceAll('&nbsp;', ' ').replaceAll('&amp;', '&'));

const htmlBlockView = (html: string, received: LessonHtmlText | undefined): NewLessonBlockView => {
  const lines = html.split('\n').map(visibleUntrustedText);
  const hrefs = storedHrefsOf(html);
  const matches = received?.available === true && JSON.stringify(received.addresses) === JSON.stringify(hrefs);
  return { kind: 'html', lines, text: matches ? received.lines : null, hrefs: hrefs.map(shownAddress) };
};

const text = (value: unknown): string | null => (typeof value === 'string' ? visibleUntrustedText(value) : null);

const DETAIL_FIELD: Readonly<Record<LessonBlockKind, readonly string[]>> = {
  html: [],
  link: ['url'],
  pdf: ['name', 'pdfUrl'],
  embed: ['embedUrl'],
  video: ['storageKey'],
};

const isBlockKind = (value: unknown): value is LessonBlockKind =>
  value === 'html' || value === 'link' || value === 'pdf' || value === 'embed' || value === 'video';

const storedBlockView = (block: Record<string, unknown> | undefined, index: number): StoredLessonBlockView | null => {
  const kind = block?.['type'];
  if (block === undefined || !isBlockKind(kind)) return null;
  const detail = DETAIL_FIELD[kind].map((field) => text(block[field])).find((value) => value !== null) ?? null;
  return { position: index + 1, kind, detail };
};

const newBlockView = (block: Record<string, unknown>, received: LessonHtmlText | undefined): NewLessonBlockView | null => {
  if (block['type'] === 'html' && typeof block['html'] === 'string') {
    return htmlBlockView(block['html'], received);
  }
  if (block['type'] === 'link' && typeof block['url'] === 'string') {
    return { kind: 'link', address: shownAddress(block['url']), description: text(block['description']) };
  }
  if (block['type'] !== 'embed' || typeof block['embedUrl'] !== 'string') return null;
  return { kind: 'embed', address: shownAddress(block['embedUrl']), collapsed: block['collapsed'] === true };
};

const reachSentence = (isPreview: boolean, publicCourseIds: readonly string[]): LessonContentSentence => {
  if (!isPreview) return { kind: 'content-reach-members' };
  return publicCourseIds.length === 0 ? { kind: 'content-reach-signed-in' } : { kind: 'content-reach-public' };
};

export const changeProposalUpdatesLessonContent = (item: Pick<ChangeProposal, 'operation'>): boolean =>
  item.operation === 'lesson.update-content';

export const newLessonHtmlBlocks = (item: Pick<ChangeProposal, 'operation' | 'input' | 'effect'>): { entry: number; html: string }[] | null => {
  if (!changeProposalUpdatesLessonContent(item)) return null;
  const input = lessonContentProposalInputSchema.safeParse(item.input);
  const effect = effectSchema.safeParse(item.effect);
  if (!input.success || !effect.success) return null;
  return input.data.contents.flatMap((entry, index) => {
    const after = effect.data.contents.after[index];
    if ('kept' in entry || after?.['type'] !== 'html' || typeof after['html'] !== 'string') return [];
    return [{ entry: index + 1, html: after['html'] }];
  });
};

export type LessonContentReviewFacts = Pick<ChangeProposal, 'operation' | 'input' | 'effect'> & {
  target: { kind: string; id: string | null };
  lessonHtmlTexts?: readonly LessonHtmlTextEntry[] | undefined;
};

export const lessonContentReview = (item: LessonContentReviewFacts): LessonContentReview | null => {
  const input = lessonContentProposalInputSchema.safeParse(item.input);
  const effect = effectSchema.safeParse(item.effect);
  if (!changeProposalUpdatesLessonContent(item) || !input.success || !effect.success) return null;
  if (item.target.kind !== 'lesson' || item.target.id !== input.data.id) return null;
  const { contents, isPreview, publicCourseIds } = effect.data;
  if (isPreview.before !== isPreview.after || JSON.stringify(publicCourseIds.before) !== JSON.stringify(publicCourseIds.after)) return null;
  if (contents.after.length !== input.data.contents.length) return null;
  const entries: LessonContentEntryView[] = [];
  for (const [index, entry] of input.data.contents.entries()) {
    const after = contents.after[index] ?? {};
    const expected = 'kept' in entry ? contents.before[entry.kept] : proposedLessonBlock(entry);
    if (expected === undefined || expected === null || !sameLessonContents([expected], [after])) return null;
    const received = item.lessonHtmlTexts?.find((text) => text.entry === index + 1)?.text;
    const view = 'kept' in entry ? storedBlockView(expected, entry.kept) : newBlockView(after, received);
    if (view === null) return null;
    entries.push('position' in view ? { kept: true, ...view } : { kept: false, block: view });
  }
  const keptPositions = new Set(entries.flatMap((entry) => (entry.kept ? [entry.position] : [])));
  const leftOut: StoredLessonBlockView[] = [];
  for (const [index, block] of contents.before.entries()) {
    const view = keptPositions.has(index + 1) ? undefined : storedBlockView(block, index);
    if (view === null) return null;
    if (view !== undefined) leftOut.push(view);
  }
  if (sameLessonContents(contents.before, contents.after)) return { sentences: [{ kind: 'content-unchanged' }], entries: [], leftOut: [] };
  const added = entries.flatMap((entry) => (entry.kept ? [] : [entry.block]));
  const sentences: LessonContentSentence[] = [
    { kind: contents.after.length === 0 ? 'content-cleared' : 'content-replaced' },
    ...(added.length === entries.length ? [] : [{ kind: 'content-kept' as const }]),
    ...(added.some((block) => block.kind === 'html') ? [{ kind: 'content-html-source' as const }] : []),
    ...(added.some((block) => block.kind !== 'html' || block.hrefs.length > 0) ? [{ kind: 'content-external' as const }] : []),
    reachSentence(isPreview.before, publicCourseIds.before),
    { kind: 'content-editions-kept' },
    { kind: 'content-current-edition' },
    { kind: 'content-stale-check' },
    { kind: 'no-grants-change' },
  ];
  return { sentences, entries, leftOut };
};
