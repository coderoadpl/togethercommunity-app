import { describe, expect, it } from 'vitest';

import { lessonContentReview, newLessonHtmlBlocks, type LessonContentReviewFacts, type LessonContentSentence } from './lesson-content-review.js';
import type { LessonHtmlText, LessonHtmlTextEntry } from './lesson-html-text.js';

type Block = Record<string, string | number | boolean>;

const VIDEO: Block = { type: 'video', storageKey: 'acme/clay.mp4' };
const NOTES: Block = { type: 'html', html: '<p>Old notes</p>' };
const CHART: Block = { type: 'pdf', name: 'Glaze chart', pdfUrl: 'https://files.acme.example/glaze.pdf' };
const HTML = '<h2>Clay</h2>\n<p>Read <a href="https://acme.example/a?x=1&amp;y=&quot;2&quot;">the notes</a>.</p>';
const HTML_ADDRESS = 'https://acme.example/a?x=1&y="2"';
const HTML_VIEW = {
  available: true,
  lines: [[{ kind: 'text', text: 'Clay' }], [{ kind: 'text', text: 'Read the notes' }, { kind: 'address', number: 1 }, { kind: 'text', text: '.' }]],
  addresses: [HTML_ADDRESS],
} satisfies LessonHtmlText;

const item = (input: Block[], after: Block[], before: Block[] = [VIDEO, NOTES, CHART], reach: { isPreview?: boolean; publicCourseIds?: string[] } = {}) => ({
  operation: 'lesson.update-content',
  target: { kind: 'lesson', id: 'lesson-clay' },
  input: { id: 'lesson-clay', contents: input },
  effect: {
    contents: { before, after },
    isPreview: { before: reach.isPreview ?? false, after: reach.isPreview ?? false },
    publicCourseIds: { before: reach.publicCourseIds ?? [], after: reach.publicCourseIds ?? [] },
  },
}) satisfies LessonContentReviewFacts;

const kinds = (review: ReturnType<typeof lessonContentReview>): Array<LessonContentSentence['kind']> => review?.sentences.map((sentence) => sentence.kind) ?? [];

const TAIL = ['content-editions-kept', 'content-current-edition', 'content-stale-check', 'no-grants-change'];

describe('the lesson content review', () => {
  it('states a replacement that keeps a block and adds source and a link, and lists the blocks in their final order', () => {
    const review = lessonContentReview({
      ...item(
        [{ type: 'html', html: HTML }, { kept: 0 }, { type: 'link', url: 'https://acme.example/kiln', description: 'Kiln' }],
        [{ type: 'html', html: HTML }, VIDEO, { type: 'link', url: 'https://acme.example/kiln', description: 'Kiln' }],
      ),
      lessonHtmlTexts: [{ entry: 1, text: HTML_VIEW }],
    });
    expect(kinds(review)).toEqual(['content-replaced', 'content-kept', 'content-html-source', 'content-external', 'content-reach-members', ...TAIL]);
    expect(review?.entries).toEqual([
      {
        kept: false,
        block: {
          kind: 'html',
          lines: ['<h2>Clay</h2>', HTML.split('\n')[1]],
          text: [[{ kind: 'text', text: 'Clay' }], [{ kind: 'text', text: 'Read the notes' }, { kind: 'address', number: 1 }, { kind: 'text', text: '.' }]],
          hrefs: [{ address: HTML_ADDRESS, site: 'acme.example', writtenHost: null }],
        },
      },
      { kept: true, position: 1, kind: 'video', detail: 'acme/clay.mp4' },
      { kept: false, block: { kind: 'link', address: { address: 'https://acme.example/kiln', site: 'acme.example', writtenHost: null }, description: 'Kiln' } },
    ]);
    expect(review?.leftOut).toEqual([{ position: 2, kind: 'html', detail: null }, { position: 3, kind: 'pdf', detail: 'Glaze chart' }]);
  });

  it('states a cleared lesson, not a replacement, and lists every current block as left out', () => {
    const review = lessonContentReview(item([], []));
    expect(kinds(review)).toEqual(['content-cleared', 'content-reach-members', ...TAIL]);
    expect(review?.entries).toEqual([]);
    expect(review?.leftOut.map((block) => block.position)).toEqual([1, 2, 3]);
  });

  it('states no kept block, no source and no outside address when the new content is text without links', () => {
    const review = lessonContentReview(item([{ type: 'html', html: '<p>New</p>' }], [{ type: 'html', html: '<p>New</p>' }]));
    expect(kinds(review)).toEqual(['content-replaced', 'content-html-source', 'content-reach-members', ...TAIL]);
  });

  it('states an outside address for an embed and for a text block with a link, and no source for kept blocks only', () => {
    const embed = lessonContentReview(item(
      [{ type: 'embed', embedUrl: 'https://www.youtube.com/watch?v=abc123DEF45', collapsed: true }],
      [{ type: 'embed', embedUrl: 'https://www.youtube-nocookie.com/embed/abc123DEF45', collapsed: true }],
    ));
    expect(kinds(embed)).toEqual(['content-replaced', 'content-external', 'content-reach-members', ...TAIL]);
    expect(embed?.entries).toEqual([{ kept: false, block: { kind: 'embed', address: { address: 'https://www.youtube-nocookie.com/embed/abc123DEF45', site: 'www.youtube-nocookie.com', writtenHost: null }, collapsed: true } }]);
    expect(kinds(lessonContentReview(item([{ kept: 2 }, { kept: 0 }], [CHART, VIDEO])))).toEqual(['content-replaced', 'content-kept', 'content-reach-members', ...TAIL]);
  });

  it.each([
    [{ isPreview: false, publicCourseIds: ['course-1'] }, 'content-reach-members'],
    [{ isPreview: true, publicCourseIds: [] }, 'content-reach-signed-in'],
    [{ isPreview: true, publicCourseIds: ['course-1'] }, 'content-reach-public'],
  ] as const)('names the readers from the kept preview flag and public courses %j', (reach, kind) => {
    expect(kinds(lessonContentReview(item([], [], [VIDEO], { isPreview: reach.isPreview, publicCourseIds: [...reach.publicCourseIds] })))).toContain(kind);
  });

  it('states the unchanged content alone, with no block lists, when the new content equals the current one', () => {
    expect(lessonContentReview(item([{ type: 'html', html: '<p>Old notes</p>' }], [NOTES], [NOTES]))).toEqual({ sentences: [{ kind: 'content-unchanged' }], entries: [], leftOut: [] });
    expect(lessonContentReview(item([{ kept: 0 }], [NOTES], [NOTES]))?.sentences).toEqual([{ kind: 'content-unchanged' }]);
  });

  it('shows hidden characters of new source and of kept details as visible text', () => {
    const review = lessonContentReview(item([{ type: 'html', html: '<p>a\u202eb</p>' }, { kept: 0 }], [{ type: 'html', html: '<p>a\u202eb</p>' }, { type: 'video', storageKey: 'k\u200b' }], [{ type: 'video', storageKey: 'k\u200b' }]));
    expect(review?.entries).toEqual([
      { kept: false, block: { kind: 'html', lines: ['<p>a[U+202E]b</p>'], text: null, hrefs: [] } },
      { kept: true, position: 1, kind: 'video', detail: 'k[U+200B]' },
    ]);
  });

  it('gives no text view for a block the answer carries as not available, and still lists its addresses', () => {
    const html = '<p><a href="http://acme.example/kiln">Kiln</a></p>';
    const review = lessonContentReview({ ...item([{ type: 'html', html }], [{ type: 'html', html }]), lessonHtmlTexts: [{ entry: 1, text: { available: false } }] });
    expect(review?.entries).toEqual([
      { kept: false, block: { kind: 'html', lines: [html], text: null, hrefs: [{ address: 'http://acme.example/kiln', site: 'acme.example', writtenHost: null }] } },
    ]);
  });

  it('reads neither the input nor the effect of another operation when it looks for new HTML blocks', () => {
    const reads: string[] = [];
    const contents = [{ type: 'html', html: '<p>Clay</p>' }];
    const other = {
      operation: 'lesson.update' as const,
      input: { id: 'lesson-clay', get contents() { reads.push('input'); return contents; } },
      effect: { get contents() { reads.push('effect'); return { before: [], after: contents }; } },
    };
    expect(newLessonHtmlBlocks(other)).toBeNull();
    expect(reads).toEqual([]);
    expect(newLessonHtmlBlocks({ ...other, operation: 'lesson.update-content' })).toBeNull();
    expect(reads).toContain('input');
  });

  it('keeps the source of an older block whose anchor is not in its canonical spelling, and numbers none of its addresses', () => {
    const html = "<p>Read <a href='https://acme.example/notes'>the notes</a></p>";
    const view = {
      available: true,
      lines: [[{ kind: 'text', text: 'Read the notes' }, { kind: 'address', number: 1 }]],
      addresses: ['https://acme.example/notes'],
    } satisfies LessonHtmlText;
    for (const text of [view, { available: false } as const]) {
      const review = lessonContentReview({ ...item([{ type: 'html', html }], [{ type: 'html', html }]), lessonHtmlTexts: [{ entry: 1, text }] });
      expect(review?.entries).toEqual([{ kept: false, block: { kind: 'html', lines: [html], text: null, hrefs: [] } }]);
    }
  });

  describe('the received text views', () => {
    const htmlBlock = (texts: readonly LessonHtmlTextEntry[] | undefined) => {
      const review = lessonContentReview({ ...item([{ kept: 0 }, { type: 'html', html: HTML }], [VIDEO, { type: 'html', html: HTML }]), lessonHtmlTexts: texts });
      const entry = review?.entries[1];
      if (entry === undefined || entry.kept || entry.block.kind !== 'html') throw new Error('the second entry should be a new HTML block');
      return entry.block;
    };
    const address = { address: HTML_ADDRESS, site: 'acme.example', writtenHost: null };

    it('shows the view received for the entry of the block', () => {
      expect(htmlBlock([{ entry: 2, text: HTML_VIEW }])).toEqual({ kind: 'html', lines: HTML.split('\n'), text: HTML_VIEW.lines, hrefs: [address] });
    });

    it('shows the source alone, with its addresses, when the answer carries no view', () => {
      expect(htmlBlock(undefined)).toEqual({ kind: 'html', lines: HTML.split('\n'), text: null, hrefs: [address] });
      expect(htmlBlock([])).toMatchObject({ text: null, hrefs: [address] });
    });

    it('ignores a view received for another entry, a kept entry or a block of another kind', () => {
      expect(htmlBlock([{ entry: 1, text: HTML_VIEW }, { entry: 3, text: HTML_VIEW }])).toMatchObject({ text: null, hrefs: [address] });
      const link = { type: 'link', url: 'https://acme.example/kiln', description: 'Kiln' };
      const review = lessonContentReview({ ...item([link], [link]), lessonHtmlTexts: [{ entry: 1, text: HTML_VIEW }] });
      expect(review?.entries).toEqual([{ kept: false, block: { kind: 'link', address: { address: 'https://acme.example/kiln', site: 'acme.example', writtenHost: null }, description: 'Kiln' } }]);
    });

    it('shows the source alone when the addresses of the view are not the addresses of the source', () => {
      const other = { ...HTML_VIEW, addresses: ['https://studio.example/elsewhere'] };
      expect(htmlBlock([{ entry: 2, text: other }])).toEqual({ kind: 'html', lines: HTML.split('\n'), text: null, hrefs: [address] });
      expect(htmlBlock([{ entry: 2, text: { ...HTML_VIEW, addresses: [] } }])).toMatchObject({ text: null, hrefs: [address] });
    });
  });

  it.each([
    ['another operation', { ...item([], []), operation: 'lesson.update' }],
    ['a changed preview flag', { ...item([], []), effect: { ...item([], []).effect, isPreview: { before: false, after: true } } }],
    ['changed public courses', { ...item([], []), effect: { ...item([], []).effect, publicCourseIds: { before: [], after: ['course-1'] } } }],
    ['a stored block the input does not name', item([{ kept: 0 }], [NOTES])],
    ['a stored new block that differs from the input', item([{ type: 'html', html: '<p>A</p>' }], [{ type: 'html', html: '<p>B</p>' }])],
    ['fewer stored blocks than the input', item([{ kept: 0 }, { kept: 1 }], [VIDEO])],
    ['a kept block of an unknown kind', item([{ kept: 0 }], [{ type: 'quiz' }], [{ type: 'quiz' }])],
    ['a left-out block of an unknown kind', item([], [], [{ type: 'quiz' }])],
    ['a target that names another lesson', { ...item([], []), target: { kind: 'lesson', id: 'lesson-other' } }],
    ['a target of another kind', { ...item([], []), target: { kind: 'course', id: 'lesson-clay' } }],
    ['a target without an id', { ...item([], []), target: { kind: 'lesson', id: null } }],
    ['an extra effect field', { ...item([], []), effect: { ...item([], []).effect, name: { before: 'a', after: 'a' } } }],
  ])('reads nothing from %s', (_case, proposal) => {
    expect(lessonContentReview(proposal)).toBeNull();
  });
});
