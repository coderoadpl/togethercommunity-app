import { describe, expect, it } from 'vitest';

import {
  LESSON_CONTENT_PROPOSAL_LIMITS,
  lessonHtmlTextLine,
  lessonHtmlTextSchema,
  type ChangeProposal,
  type LessonHtmlTextMarkerWords,
} from '#core/domain/index.js';
import { LESSON_HTML_TEXT_CASES } from '#core/domain/lesson-html-text-cases.js';

import { readLessonHtml, type LessonHtmlNode } from './lesson-content-check.js';
import { lessonHtmlText, lessonHtmlTextsOf } from './lesson-html-text.js';

const MARKERS: LessonHtmlTextMarkerWords = { 'horizontal-rule': 'rule' };
const WHITE_SPACE = /[\t\n\f\r ]/gu;

describe('lessonHtmlText', () => {
  it.each(LESSON_HTML_TEXT_CASES)('reads $label', ({ html, view: expected, lines, addresses }) => {
    const view = lessonHtmlText(html);
    expect(view).toEqual(expected);
    expect(lessonHtmlTextSchema.safeParse(view).success).toBe(true);
    if (lines === null) {
      expect(view).toEqual({ available: false });
      return;
    }
    if (!view.available) throw new Error('the text view should be available');
    expect(view.lines.map((line) => lessonHtmlTextLine(line, MARKERS))).toEqual(lines(MARKERS));
    expect(view.addresses).toEqual(addresses);
  });

  it('is not available for a source longer than the check accepts', () => {
    const limit = LESSON_CONTENT_PROPOSAL_LIMITS.htmlMaxLength;
    const paragraph = '<p>Clay</p>';
    const fits = paragraph.repeat(Math.floor(limit / paragraph.length));
    const longest = `${fits}${'x'.repeat(limit - fits.length)}`;
    expect(longest).toHaveLength(limit);
    expect(lessonHtmlText(longest).available).toBe(true);
    expect(lessonHtmlText(`${longest}x`)).toEqual({ available: false });
  });

  it('numbers the address marks in the order of the address list', () => {
    const view = lessonHtmlText('<p><a href="https://acme.example/a">a</a></p><hr><a href="https://acme.example/b"><p>b</p></a>');
    if (!view.available) throw new Error('the text view should be available');
    const numbers = view.lines.flat().flatMap((part) => (part.kind === 'address' ? [part.number] : []));
    expect(numbers).toEqual([1, 2]);
    expect(view.addresses).toEqual(['https://acme.example/a', 'https://acme.example/b']);
  });

  it('is not available when the text of a view would pass the bound of the text view schema', () => {
    const quotes = 31;
    const shell = `${'<blockquote>'.repeat(quotes)}<pre>`;
    const close = `</pre>${'</blockquote>'.repeat(quotes)}`;
    const html = `${shell}${'a\n'.repeat(Math.floor((LESSON_CONTENT_PROPOSAL_LIMITS.htmlMaxLength - shell.length - close.length) / 2))}${close}`;
    expect(readLessonHtml(html).accepted).toBe(true);
    expect(lessonHtmlText(html)).toEqual({ available: false });
  });
});

type Json = ChangeProposal['input'][string];

const lessonContent = (contents: Json[], after: Json[]): Pick<ChangeProposal, 'operation' | 'input' | 'effect'> => ({
  operation: 'lesson.update-content',
  input: { id: 'lesson-clay', contents },
  effect: {
    contents: { before: [{ type: 'video', storageKey: 'acme/clay.mp4' }], after },
    isPreview: { before: false, after: false },
    publicCourseIds: { before: [], after: [] },
  },
});

describe('lessonHtmlTextsOf', () => {
  it('gives the text view of every new HTML block under its entry number, and none for kept blocks or other kinds', () => {
    const notes = { type: 'html', html: `<p>Read <a href="https://acme.example/notes">the notes</a>.</p>` };
    const refused = { type: 'html', html: '<p class="note">Clay</p>' };
    const link = { type: 'link', url: 'https://acme.example/kiln' };
    const video = { type: 'video', storageKey: 'acme/clay.mp4' };
    expect(lessonHtmlTextsOf(lessonContent([{ kept: 0 }, notes, link, refused], [video, notes, link, refused]))).toEqual([
      { entry: 2, text: lessonHtmlText(notes.html) },
      { entry: 4, text: { available: false } },
    ]);
    expect(lessonHtmlTextsOf(lessonContent([{ kept: 0 }], [video]))).toEqual([]);
  });

  it('gives nothing for another operation or for an item it cannot read', () => {
    const notes = { type: 'html', html: '<p>Clay</p>' };
    expect(lessonHtmlTextsOf({ ...lessonContent([notes], [notes]), operation: 'lesson.update' })).toBeNull();
    expect(lessonHtmlTextsOf({ ...lessonContent([notes], [notes]), effect: { contents: { before: [], after: [notes] } } })).toBeNull();
  });
});

const seeded = (seed: number) => {
  let state = seed;
  return (count: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state % count;
  };
};

const WORDS = ['clay', ' kiln ', '\n glaze', '&amp;', '&lt;', '&nbsp;', 'cone\t6', '  ', '[U+41', 'café'];
const INLINE = ['b', 'em', 'strong', 'code', 'i', 's', 'u'] as const;

const inline = (pick: (count: number) => number, depth: number): string => {
  const parts: string[] = [];
  for (let index = pick(4); index >= 0; index -= 1) {
    const choice = depth > 3 ? 0 : pick(5);
    if (choice === 0) parts.push(WORDS[pick(WORDS.length)] ?? '');
    else if (choice === 1) parts.push('<br>');
    else if (choice === 2) parts.push(`<a href="https://acme.example/${String(pick(9))}">${inline(pick, depth + 1)}</a>`);
    else {
      const name = INLINE[pick(INLINE.length)] ?? 'b';
      parts.push(`<${name}>${inline(pick, depth + 1)}</${name}>`);
    }
  }
  return parts.join('');
};

const block = (pick: (count: number) => number, depth: number): string => {
  const choice = depth > 4 ? 0 : pick(7);
  if (choice === 0) return `<p>${inline(pick, depth)}</p>`;
  if (choice === 1) return `<h3>${inline(pick, depth)}</h3>`;
  if (choice === 2) return '<hr>';
  if (choice === 3) return `<pre>x${inline(pick, depth)}</pre>`;
  if (choice === 4) return `<blockquote>${block(pick, depth + 1)}${block(pick, depth + 1)}</blockquote>`;
  const name = choice === 5 ? 'ul' : 'ol';
  const items = Array.from({ length: pick(3) + 1 }, () => `<li>${pick(2) === 0 ? inline(pick, depth) : block(pick, depth + 1)}</li>`);
  return `<${name}>${items.join('')}</${name}>`;
};

const textOf = (nodes: readonly LessonHtmlNode[]): string =>
  nodes.map((node) => (node.kind === 'text' ? node.text : textOf(node.children))).join('');

const isSubsequence = (needle: string, haystack: string): boolean => {
  let at = 0;
  for (const character of haystack) {
    if (character === needle[at]) at += 1;
  }
  return at === needle.length;
};

describe('lessonHtmlText over generated sources', () => {
  it('shows every character of the text and numbers every address', () => {
    const pick = seeded(20_261_201);
    let checked = 0;
    for (let round = 0; round < 400; round += 1) {
      const html = Array.from({ length: pick(4) + 1 }, () => block(pick, 0)).join(pick(2) === 0 ? '\n' : '');
      const reading = readLessonHtml(html);
      if (!reading.accepted) continue;
      const view = lessonHtmlText(html);
      if (!view.available) throw new Error(`the text view should be available for ${html}`);
      const shown = view.lines.map((line) => lessonHtmlTextLine(line, MARKERS)).join('\n').replace(WHITE_SPACE, '');
      expect(isSubsequence(textOf(reading.nodes).replace(WHITE_SPACE, ''), shown), html).toBe(true);
      const numbers = view.lines.flat().flatMap((part) => (part.kind === 'address' ? [part.number] : []));
      expect([...numbers].sort((left, right) => left - right), html).toEqual(view.addresses.map((_, index) => index + 1));
      checked += 1;
    }
    expect(checked).toBeGreaterThan(100);
  });
});
