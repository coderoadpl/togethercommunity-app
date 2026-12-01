import { describe, expect, it } from 'vitest';

import {
  CHANGE_PROPOSAL_LIST_MAX_BYTES,
  LESSON_CONTENT_PROPOSAL_LIMITS,
  LESSON_HTML_TEXT_BUDGET,
  lessonHtmlTextLine,
  lessonHtmlTextSchema,
  type ChangeProposal,
  type LessonHtmlTextMarkerWords,
} from '#core/domain/index.js';
import { LESSON_HTML_TEXT_CASES } from '#core/domain/lesson-html-text-cases.js';

import { readLessonHtml, type LessonHtmlNode } from './lesson-content-check.js';
import { groupLessonHtmlTexts, lessonHtmlText, lessonHtmlTextsOf, proposalLessonHtmlTexts } from './lesson-html-text.js';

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
    expect(proposalLessonHtmlTexts(lessonContent([{ kept: 0 }, notes, link, refused], [video, notes, link, refused]))).toEqual([
      { entry: 2, text: lessonHtmlText(notes.html) },
      { entry: 4, text: { available: false } },
    ]);
    expect(proposalLessonHtmlTexts(lessonContent([{ kept: 0 }], [video]))).toEqual([]);
  });

  it('gives nothing for another operation or for an item it cannot read', () => {
    const notes = { type: 'html', html: '<p>Clay</p>' };
    expect(proposalLessonHtmlTexts({ ...lessonContent([notes], [notes]), operation: 'lesson.update' })).toBeNull();
    expect(proposalLessonHtmlTexts({ ...lessonContent([notes], [notes]), effect: { contents: { before: [], after: [notes] } } })).toBeNull();
  });
});

const viewBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

const textEntries = (blocks: readonly { html: string }[], from = 1) =>
  blocks.map(({ html }, index) => ({ entry: from + index, text: lessonHtmlText(html) }));

describe('the byte budget of the text views', () => {
  const blocks = ['<p>Wedge</p>', '<p>Centre the clay</p>', '<p>Open</p>'].map((html) => ({ type: 'html', html }));
  const sizes = blocks.map(({ html }) => viewBytes(lessonHtmlText(html)));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const proposal = lessonContent(blocks, blocks);

  it('gives views in entry order until the next view would pass the budget, then not available for that block and every block after it', () => {
    const first = sizes[0] ?? 0;
    const within = lessonHtmlTextsOf(proposal, first + (sizes[1] ?? 0) - 1);
    expect(within.texts).toEqual([
      { entry: 1, text: lessonHtmlText('<p>Wedge</p>') },
      { entry: 2, text: { available: false } },
      { entry: 3, text: { available: false } },
    ]);
    expect(within.remainingBytes).toBe(0);
    expect(lessonHtmlTextsOf(proposal, total)).toEqual({ texts: textEntries(blocks), remainingBytes: 0 });
    expect(lessonHtmlTextsOf(proposal, 0).texts?.every(({ text }) => !text.available)).toBe(true);
  });

  it('spends nothing on a view that is not available, and nothing on a lesson content item whose stored effect it cannot read', () => {
    const refused = { type: 'html', html: '<p class="note">Clay</p>' };
    const mixed = lessonContent([refused, ...blocks], [refused, ...blocks]);
    expect(lessonHtmlTextsOf(mixed, total)).toEqual({
      texts: [{ entry: 1, text: { available: false } }, ...textEntries(blocks, 2)],
      remainingBytes: 0,
    });
    const unreadable = { ...proposal, effect: { contents: { before: [], after: blocks } } };
    expect(lessonHtmlTextsOf(unreadable, total)).toEqual({ texts: null, remainingBytes: total });
    expect(lessonHtmlTextsOf({ ...proposal, operation: 'lesson.update' }, 7)).toEqual({ texts: null, remainingBytes: 7 });
  });

  it('counts the UTF-8 bytes of a view, not its length in characters', () => {
    const accented = ['<p>Glaze café — crème</p>', '<p>Kiln 🏺 at 1 200 °C</p>'].map((html) => ({ type: 'html', html }));
    const views = accented.map(({ html }) => lessonHtmlText(html));
    const bytes = views.reduce((sum, view) => sum + viewBytes(view), 0);
    const characters = views.reduce((sum, view) => sum + JSON.stringify(view).length, 0);
    expect(characters).toBeLessThan(bytes - 1);
    const accentedProposal = lessonContent(accented, accented);
    expect(lessonHtmlTextsOf(accentedProposal, bytes)).toEqual({ texts: textEntries(accented), remainingBytes: 0 });
    expect(lessonHtmlTextsOf(accentedProposal, bytes - 1)).toEqual({
      texts: [{ entry: 1, text: views[0] }, { entry: 2, text: { available: false } }],
      remainingBytes: 0,
    });
  });

  it('carries one budget across the items of a group in item order', () => {
    const large = { type: 'html', html: `<pre>${'clay '.repeat(3_900)}</pre>` };
    const count = 15;
    const items = Array.from({ length: 4 }, (_, index) => ({
      id: `item-${String(index + 1)}`,
      ...lessonContent(Array.from({ length: count }, () => large), Array.from({ length: count }, () => large)),
    }));
    expect(items.reduce((sum, item) => sum + viewBytes(item.input) + viewBytes(item.effect), 0) + LESSON_HTML_TEXT_BUDGET.groupBytes)
      .toBeLessThan(CHANGE_PROPOSAL_LIST_MAX_BYTES);
    expect(4 * count * viewBytes(lessonHtmlText(large.html))).toBeGreaterThan(LESSON_HTML_TEXT_BUDGET.groupBytes);
    const textsOf = groupLessonHtmlTexts(items);
    const views = items.map((item) => textsOf(item) ?? []);
    const shown = views.flat().filter(({ text }) => text.available);
    expect(viewBytes(shown.map(({ text }) => text))).toBeLessThanOrEqual(LESSON_HTML_TEXT_BUDGET.groupBytes);
    expect(shown.length).toBeGreaterThan(2 * count);
    expect(views.flat().map(({ text }) => text.available)).toEqual(views.flat().map((_, index) => index < shown.length));
    expect(textsOf({ id: 'item-other' })).toBeNull();
  });

  it('gives a group only the room its items leave under 4 MiB, passing over an item it cannot read', () => {
    const unreadableOf = (padding: number) => ({
      id: 'item-unreadable',
      ...proposal,
      effect: { contents: { before: [], after: [{ type: 'html', html: 'x'.repeat(padding) }] } },
    });
    const readable = { id: 'item-readable', ...proposal };
    const stored = (item: { input: unknown; effect: unknown }): number => viewBytes(item.input) + viewBytes(item.effect);
    const padding = CHANGE_PROPOSAL_LIST_MAX_BYTES - total - stored(readable) - stored(unreadableOf(0));
    expect(padding).toBeGreaterThan(0);

    const fits = groupLessonHtmlTexts([unreadableOf(padding), readable]);
    expect(fits({ id: 'item-unreadable' })).toBeNull();
    expect(fits(readable)).toEqual(textEntries(blocks));

    const short = groupLessonHtmlTexts([unreadableOf(padding + 1), readable]);
    expect(short(readable)).toEqual([...textEntries(blocks.slice(0, 2)), { entry: 3, text: { available: false } }]);

    const over = groupLessonHtmlTexts([unreadableOf(CHANGE_PROPOSAL_LIST_MAX_BYTES), readable]);
    expect(over(readable)).toEqual(blocks.map((_, index) => ({ entry: index + 1, text: { available: false } })));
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
  it('shows every non-white-space character of the text in source order, and the address marks numbered 1 to n in source order', () => {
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
      expect(numbers, html).toEqual(view.addresses.map((_, index) => index + 1));
      expect(view.addresses, html).toEqual([...html.matchAll(/<a href="([^"]*)">/gu)].map((match) => match[1] ?? ''));
      checked += 1;
    }
    expect(checked).toBeGreaterThan(100);
  });
});
