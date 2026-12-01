import type { LessonHtmlText, LessonHtmlTextMarkerWords, LessonHtmlTextPart } from './lesson-html-text.js';

export interface LessonHtmlTextCase {
  label: string;
  html: string;
  view: LessonHtmlText;
  lines: ((markers: LessonHtmlTextMarkerWords) => readonly string[]) | null;
  addresses: readonly string[];
}

type Expected = Omit<LessonHtmlTextCase, 'label' | 'html'>;

const text = (value: string): LessonHtmlTextPart => ({ kind: 'text', text: value });
const address = (number: number): LessonHtmlTextPart => ({ kind: 'address', number });
const RULE: LessonHtmlTextPart = { kind: 'marker', marker: 'horizontal-rule' };

const plain = (lines: readonly string[]): Expected => ({
  view: { available: true, lines: lines.map((line) => (line === '' ? [] : [text(line)])), addresses: [] },
  lines: () => lines,
  addresses: [],
});

const linked = (parts: LessonHtmlTextPart[][], lines: readonly string[], addresses: string[]): Expected => ({
  view: { available: true, lines: parts, addresses },
  lines: () => lines,
  addresses,
});

const REFUSED: Expected = { view: { available: false }, lines: null, addresses: [] };

const NOTES = 'https://acme.example/notes';
const KILN = 'https://studio.example/kiln';
const QUOTED = 'https://acme.example/?q="clay"&page=2';

const nested = (depth: number): string => `<p>${'<b>'.repeat(depth - 1)}deep${'</b>'.repeat(depth - 1)}</p>`;

const LIST_LEVELS = 16;
const nestedLists = (levels: number): string =>
  Array.from({ length: levels }, (_, level) => `<ul><li>level ${String(level + 1)}`).join('')
  + '</li></ul>'.repeat(levels);

export const LESSON_HTML_TEXT_CASES: readonly LessonHtmlTextCase[] = [
  { label: 'paragraphs', html: '<p>Wedge the clay.</p><p>Let it rest.</p>', ...plain(['Wedge the clay.', 'Let it rest.']) },
  { label: 'headings', html: '<h2>Kiln</h2><h3>Firing</h3><h4>Cone 6</h4>', ...plain(['Kiln', 'Firing', 'Cone 6']) },
  { label: 'a plain text source', html: 'Clay and kiln', ...plain(['Clay and kiln']) },
  {
    label: 'an ordered list inside a bulleted list',
    html: '<ul><li>Clay<ol><li>Wedge</li><li>Rest</li></ol></li><li>Glaze</li></ul>',
    ...plain(['- Clay', '  1. Wedge', '  2. Rest', '- Glaze']),
  },
  {
    label: 'a bulleted list inside an ordered list',
    html: '<ol><li>Throw<ul><li>centre</li><li>open</li></ul></li><li>Trim</li><li>Fire</li></ol>',
    ...plain(['1. Throw', '  - centre', '  - open', '2. Trim', '3. Fire']),
  },
  { label: 'a list item with two paragraphs', html: '<ul><li><p>Centre</p><p>Open</p></li></ul>', ...plain(['- Centre', '  Open']) },
  { label: 'an empty list item', html: '<ul><li>Clay</li><li></li></ul>', ...plain(['- Clay', '- ']) },
  { label: 'text directly inside a list', html: '<ul>Tools<li>Wire</li></ul>', ...plain(['Tools', '- Wire']) },
  { label: 'list items outside a list', html: '<li>Wire</li><li>Sponge</li>', ...plain(['- Wire', '- Sponge']) },
  { label: 'a list directly inside a list', html: '<ul><ul><li>Wire</li></ul></ul>', ...plain(['  - Wire']) },
  { label: 'a list item holding only a bulleted list', html: '<ul><li><ul><li>Wire</li></ul></li></ul>', ...plain(['- ', '  - Wire']) },
  {
    label: 'a list item holding only an ordered list',
    html: '<ul><li><ol><li>Wire</li><li>Sponge</li></ol></li></ul>',
    ...plain(['- ', '  1. Wire', '  2. Sponge']),
  },
  {
    label: 'a list item holding a list followed by text',
    html: '<ol><li><ul><li>Wire</li></ul>Clay</li><li>Glaze</li></ol>',
    ...plain(['1. ', '  - Wire', '  Clay', '2. Glaze']),
  },
  {
    label: `${String(LIST_LEVELS)} nested list levels`,
    html: nestedLists(LIST_LEVELS),
    ...plain(Array.from({ length: LIST_LEVELS }, (_, level) => `${'  '.repeat(level)}- level ${String(level + 1)}`)),
  },
  {
    label: 'a link in the middle of a sentence',
    html: `<p>Read <a href="${NOTES}">the notes</a> first.</p>`,
    ...linked([[text('Read the notes'), address(1), text(' first.')]], ['Read the notes[1] first.'], [NOTES]),
  },
  {
    label: 'two links to one address',
    html: `<p><a href="${KILN}">Kiln</a> and <a href="${KILN}">schedule</a></p>`,
    ...linked([[text('Kiln'), address(1), text(' and schedule'), address(2)]], ['Kiln[1] and schedule[2]'], [KILN, KILN]),
  },
  {
    label: 'links in two blocks',
    html: `<p><a href="${NOTES}">Notes</a></p><ul><li><a href="${KILN}">Kiln</a></li></ul>`,
    ...linked([[text('Notes'), address(1)], [text('- Kiln'), address(2)]], ['Notes[1]', '- Kiln[2]'], [NOTES, KILN]),
  },
  { label: 'a link with no text', html: `<p>See <a href="${NOTES}"></a></p>`, ...linked([[text('See '), address(1)]], ['See [1]'], [NOTES]) },
  { label: 'a link without an address', html: '<p><a>plain</a> text</p>', ...plain(['plain text']) },
  { label: 'a link around a paragraph', html: `<a href="${NOTES}"><p>Notes</p></a>`, ...linked([[text('Notes')], [address(1)]], ['Notes', '[1]'], [NOTES]) },
  {
    label: 'character references in an address',
    html: '<p><a href="https://acme.example/?q=&quot;clay&quot;&amp;page=2">search</a></p>',
    ...linked([[text('search'), address(1)]], ['search[1]'], [QUOTED]),
  },
  {
    label: 'white space runs',
    html: '<p>  Wedge\n  the\tclay  <b> well </b> .</p>\n<p>\tRest</p>',
    ...plain(['Wedge the clay well .', 'Rest']),
  },
  { label: 'line breaks', html: '<p>One<br>Two<br><br> Three<br></p>', ...plain(['One', 'Two', '', 'Three']) },
  { label: 'empty paragraphs', html: '<p></p><p> </p>', ...plain([]) },
  {
    label: 'preformatted text with tabs and blank lines',
    html: '<pre>  centre\n\topen\n\npull  </pre>',
    ...plain(['  centre', '\topen', '', 'pull  ']),
  },
  { label: 'preformatted text ending in one line feed', html: '<pre>centre\nopen\n</pre>', ...plain(['centre', 'open']) },
  { label: 'preformatted text ending in two line feeds', html: '<pre>centre\nopen\n\n</pre>', ...plain(['centre', 'open', '']) },
  { label: 'preformatted text with markup', html: '<pre>cone <b>6</b>\n  <i>hold</i></pre>', ...plain(['cone 6', '  hold']) },
  { label: 'character references in text', html: '<p>a &amp; b &lt; c &gt; d&nbsp;e</p>', ...plain(['a & b < c > d e']) },
  {
    label: 'an element spelled with character references',
    html: '<p>&lt;b&gt;bold&lt;/b&gt; and &lt;a href="https://acme.example/"&gt;</p>',
    ...plain(['<b>bold</b> and <a href="https://acme.example/">']),
  },
  { label: 'a label shape split across elements', html: '<p>[U+41<b>]</b></p>', ...plain(['[U+41]']) },
  {
    label: 'horizontal lines',
    html: '<p>Before</p><hr><p>After</p><ul><li><hr></li></ul>',
    view: { available: true, lines: [[text('Before')], [RULE], [text('After')], [text('- '), RULE]], addresses: [] },
    lines: (markers) => ['Before', `[${markers['horizontal-rule']}]`, 'After', `- [${markers['horizontal-rule']}]`],
    addresses: [],
  },
  { label: 'a quotation', html: '<blockquote><p>Quoted</p><ul><li>item</li></ul></blockquote>', ...plain(['> Quoted', '> - item']) },
  { label: 'an empty quotation', html: '<blockquote></blockquote><p>After</p>', ...plain(['After']) },
  {
    label: 'inline formatting',
    html: '<p><strong>Bold</strong> <em>em</em> <code>code</code> <s>s</s> <u>u</u> <i>i</i></p>',
    ...plain(['Bold em code s u i']),
  },
  { label: 'the deepest nesting the check accepts', html: nested(32), ...plain(['deep']) },
  { label: 'a refused attribute', html: '<p class="note">Clay</p>', ...REFUSED },
  { label: 'a refused element', html: '<p><img src="https://acme.example/a.png"></p>', ...REFUSED },
  { label: 'a source not in its canonical form', html: '<P>Clay</P>', ...REFUSED },
  { label: 'nesting deeper than the check accepts', html: nested(33), ...REFUSED },
  { label: 'a comment', html: '<!-- note --><p>Clay</p>', ...REFUSED },
  { label: 'an older anchor written with single quotes', html: "<p><a href='https://acme.example/notes'>Notes</a></p>", ...REFUSED },
  { label: 'an older anchor with another attribute', html: '<p><a title="Notes" href="https://acme.example/notes">Notes</a></p>', ...REFUSED },
  { label: 'a refused address', html: '<p><a href="http://acme.example/">Clay</a></p>', ...REFUSED },
  { label: 'an empty source', html: '', ...REFUSED },
];
