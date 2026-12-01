import type { LessonHtmlTextMarkerWords } from './lesson-html-text.js';

export interface LessonHtmlTextCase {
  label: string;
  html: string;
  lines: ((markers: LessonHtmlTextMarkerWords) => readonly string[]) | null;
  addresses: readonly string[];
}

const plain = (lines: readonly string[]) => (): readonly string[] => lines;

const NOTES = 'https://acme.example/notes';
const KILN = 'https://studio.example/kiln';

const nested = (depth: number): string => `<p>${'<b>'.repeat(depth - 1)}deep${'</b>'.repeat(depth - 1)}</p>`;

const LIST_LEVELS = 16;
const nestedLists = (levels: number): string =>
  Array.from({ length: levels }, (_, level) => `<ul><li>level ${String(level + 1)}`).join('')
  + '</li></ul>'.repeat(levels);

export const LESSON_HTML_TEXT_CASES: readonly LessonHtmlTextCase[] = [
  { label: 'paragraphs', html: '<p>Wedge the clay.</p><p>Let it rest.</p>', lines: plain(['Wedge the clay.', 'Let it rest.']), addresses: [] },
  { label: 'headings', html: '<h2>Kiln</h2><h3>Firing</h3><h4>Cone 6</h4>', lines: plain(['Kiln', 'Firing', 'Cone 6']), addresses: [] },
  { label: 'a plain text source', html: 'Clay and kiln', lines: plain(['Clay and kiln']), addresses: [] },
  {
    label: 'an ordered list inside a bulleted list',
    html: '<ul><li>Clay<ol><li>Wedge</li><li>Rest</li></ol></li><li>Glaze</li></ul>',
    lines: plain(['- Clay', '  1. Wedge', '  2. Rest', '- Glaze']),
    addresses: [],
  },
  {
    label: 'a bulleted list inside an ordered list',
    html: '<ol><li>Throw<ul><li>centre</li><li>open</li></ul></li><li>Trim</li><li>Fire</li></ol>',
    lines: plain(['1. Throw', '  - centre', '  - open', '2. Trim', '3. Fire']),
    addresses: [],
  },
  { label: 'a list item with two paragraphs', html: '<ul><li><p>Centre</p><p>Open</p></li></ul>', lines: plain(['- Centre', '  Open']), addresses: [] },
  { label: 'an empty list item', html: '<ul><li>Clay</li><li></li></ul>', lines: plain(['- Clay', '- ']), addresses: [] },
  { label: 'text directly inside a list', html: '<ul>Tools<li>Wire</li></ul>', lines: plain(['Tools', '- Wire']), addresses: [] },
  { label: 'list items outside a list', html: '<li>Wire</li><li>Sponge</li>', lines: plain(['- Wire', '- Sponge']), addresses: [] },
  { label: 'a list directly inside a list', html: '<ul><ul><li>Wire</li></ul></ul>', lines: plain(['  - Wire']), addresses: [] },
  {
    label: `${String(LIST_LEVELS)} nested list levels`,
    html: nestedLists(LIST_LEVELS),
    lines: plain(Array.from({ length: LIST_LEVELS }, (_, level) => `${'  '.repeat(level)}- level ${String(level + 1)}`)),
    addresses: [],
  },
  {
    label: 'a link in the middle of a sentence',
    html: `<p>Read <a href="${NOTES}">the notes</a> first.</p>`,
    lines: plain(['Read the notes[1] first.']),
    addresses: [NOTES],
  },
  {
    label: 'two links to one address',
    html: `<p><a href="${KILN}">Kiln</a> and <a href="${KILN}">schedule</a></p>`,
    lines: plain(['Kiln[1] and schedule[2]']),
    addresses: [KILN, KILN],
  },
  {
    label: 'links in two blocks',
    html: `<p><a href="${NOTES}">Notes</a></p><ul><li><a href="${KILN}">Kiln</a></li></ul>`,
    lines: plain(['Notes[1]', '- Kiln[2]']),
    addresses: [NOTES, KILN],
  },
  { label: 'a link with no text', html: `<p>See <a href="${NOTES}"></a></p>`, lines: plain(['See [1]']), addresses: [NOTES] },
  { label: 'a link without an address', html: '<p><a>plain</a> text</p>', lines: plain(['plain text']), addresses: [] },
  { label: 'a link around a paragraph', html: `<a href="${NOTES}"><p>Notes</p></a>`, lines: plain(['Notes', '[1]']), addresses: [NOTES] },
  {
    label: 'character references in an address',
    html: '<p><a href="https://acme.example/?q=&quot;clay&quot;&amp;page=2">search</a></p>',
    lines: plain(['search[1]']),
    addresses: ['https://acme.example/?q="clay"&page=2'],
  },
  {
    label: 'white space runs',
    html: '<p>  Wedge\n  the\tclay  <b> well </b> .</p>\n<p>\tRest</p>',
    lines: plain(['Wedge the clay well .', 'Rest']),
    addresses: [],
  },
  { label: 'line breaks', html: '<p>One<br>Two<br><br> Three<br></p>', lines: plain(['One', 'Two', '', 'Three']), addresses: [] },
  { label: 'empty paragraphs', html: '<p></p><p> </p>', lines: plain([]), addresses: [] },
  {
    label: 'preformatted text with tabs and blank lines',
    html: '<pre>  centre\n\topen\n\npull  </pre>',
    lines: plain(['  centre', '\topen', '', 'pull  ']),
    addresses: [],
  },
  { label: 'preformatted text with markup', html: '<pre>cone <b>6</b>\n  <i>hold</i></pre>', lines: plain(['cone 6', '  hold']), addresses: [] },
  { label: 'character references in text', html: '<p>a &amp; b &lt; c &gt; d&nbsp;e</p>', lines: plain(['a & b < c > d e']), addresses: [] },
  { label: 'a label shape split across elements', html: '<p>[U+41<b>]</b></p>', lines: plain(['[U+41]']), addresses: [] },
  {
    label: 'horizontal lines',
    html: '<p>Before</p><hr><p>After</p><ul><li><hr></li></ul>',
    lines: (markers) => ['Before', `[${markers['horizontal-rule']}]`, 'After', `- [${markers['horizontal-rule']}]`],
    addresses: [],
  },
  { label: 'a quotation', html: '<blockquote><p>Quoted</p><ul><li>item</li></ul></blockquote>', lines: plain(['> Quoted', '> - item']), addresses: [] },
  { label: 'an empty quotation', html: '<blockquote></blockquote><p>After</p>', lines: plain(['After']), addresses: [] },
  {
    label: 'inline formatting',
    html: '<p><strong>Bold</strong> <em>em</em> <code>code</code> <s>s</s> <u>u</u> <i>i</i></p>',
    lines: plain(['Bold em code s u i']),
    addresses: [],
  },
  { label: 'the deepest nesting the check accepts', html: nested(32), lines: plain(['deep']), addresses: [] },
  { label: 'a refused attribute', html: '<p class="note">Clay</p>', lines: null, addresses: [] },
  { label: 'a refused element', html: '<p><img src="https://acme.example/a.png"></p>', lines: null, addresses: [] },
  { label: 'a source not in its canonical form', html: '<P>Clay</P>', lines: null, addresses: [] },
  { label: 'nesting deeper than the check accepts', html: nested(33), lines: null, addresses: [] },
  { label: 'a comment', html: '<!-- note --><p>Clay</p>', lines: null, addresses: [] },
  { label: 'a refused address', html: '<p><a href="http://acme.example/">Clay</a></p>', lines: null, addresses: [] },
  { label: 'an empty source', html: '', lines: null, addresses: [] },
];
