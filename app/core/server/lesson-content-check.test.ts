import { describe, expect, it } from 'vitest';

import {
  LESSON_CONTENT_PROPOSAL_LIMITS, lessonBlockSchema, proposedLessonBlock, visibleUntrustedText, type ProposedLessonBlock,
} from '#core/domain/index.js';
import { LESSON_ADDRESS_CASES } from '#core/domain/lesson-address-cases.js';

import { htmlBlockProblem, LESSON_CONTENT_CHECK_MESSAGES, proposedLessonContentRefusal } from './lesson-content-check.js';

const CANONICAL = '<h2>Clay</h2>\n<p>Clay &amp; kiln&nbsp;notes <strong>a</strong> <em>b</em> <b>c</b> <i>d</i> <u>e</u> <s>f</s> <code>&lt;g&gt;</code><br>line\tend</p>\n'
  + '<ul><li>a</li></ul><ol><li>b</li></ol><pre>x\ny</pre><blockquote>q</blockquote><hr><h3>t</h3><h4>t</h4>'
  + '<p><a href="https://acme.example/docs?a=1&amp;b=2">Docs</a> <a>plain</a></p>';

const hrefIn = (address: string): string => `<p><a href="${address}">Docs</a></p>`;
const linkOne = 'the address of link 1 in the HTML';
const element = (refusedElement: string) => ({
  message: LESSON_CONTENT_CHECK_MESSAGES.element, details: { changeProposalRefusal: 'html_element_not_allowed', refusedElement },
});
const attribute = (refusedAttribute: string, refusedElement: string) => ({
  message: LESSON_CONTENT_CHECK_MESSAGES.attribute, details: { changeProposalRefusal: 'html_attribute_not_allowed', refusedElement, refusedAttribute },
});
const nested = (depth: number, tag = 'b'): string => `${`<${tag}>`.repeat(depth)}a${`</${tag}>`.repeat(depth)}`;

describe('htmlBlockProblem', () => {
  it.each([
    ['a script element', '<script>x</script>', element('script')],
    ['a style element', '<style>p{}</style>', element('style')],
    ['an iframe', '<iframe src="https://acme.example/"></iframe>', element('iframe')],
    ['an image', '<img src="https://acme.example/a.png">', element('img')],
    ['a form', '<form><p>a</p></form>', element('form')],
    ['an svg element', '<svg></svg>', element('svg')],
    ['a nested element outside the list', '<p>a <span>b</span></p>', element('span')],
    ['an h1 heading', '<h1>a</h1>', element('h1')],
    ['an empty template', '<template></template>', element('template')],
    ['a template holding elements', '<template><p><b>a</b></p></template>', element('template')],
    ['an event attribute', '<p onclick="go()">a</p>', attribute('onclick', 'p')],
    ['a style attribute', '<p style="color:red">a</p>', attribute('style', 'p')],
    ['href outside a link', '<p href="https://acme.example/">a</p>', attribute('href', 'p')],
    ['a target on a link', '<a href="https://acme.example/" target="_blank">a</a>', attribute('target', 'a')],
    ['a comment', '<p>a<!-- note --></p>', 'HTML comments are not allowed'],
    ['an upper-case tag', '<P>a</P>', 'write the HTML in its canonical form'],
    ['an unquoted attribute', '<a href=https://acme.example/>a</a>', 'write the HTML in its canonical form'],
    ['a single-quoted attribute', "<a href='https://acme.example/'>a</a>", 'write the HTML in its canonical form'],
    ['a missing end tag', '<p>a', 'write the HTML in its canonical form'],
    ['an attribute on an end tag', '<p>a</p id="x">', 'write the HTML in its canonical form'],
    ['a self-closing break', '<p>a<br/>b</p>', 'write the HTML in its canonical form'],
    ['a raw ampersand', '<p>a & b</p>', 'write the HTML in its canonical form'],
    ['a character reference in text', '<p>&#65;</p>', 'write the HTML in its canonical form'],
    ['a character reference in an attribute', hrefIn('https://acme.example/&#65;'), 'write the HTML in its canonical form'],
    ['a referenced hidden character in text', '<p>a&#x200B;b</p>', 'remove U+200B from the HTML text; the review cannot show it as written'],
    ['a direction control', '<p>a\u202Eb</p>', 'remove U+202E from the HTML; the review cannot show it as written'],
    ['a zero-width character', '<p>a\u200Bb</p>', 'remove U+200B from the HTML; the review cannot show it as written'],
    ['an escape character', '<p>a\u001Bb</p>', 'remove U+001B from the HTML; the review cannot show it as written'],
    ['a lone surrogate', '<p>a\uD800b</p>', 'remove U+D800 from the HTML; the review cannot show it as written'],
    ['a carriage return', '<p>a\r\nb</p>', 'remove U+000D from the HTML; the review cannot show it as written'],
    ['an href with javascript', hrefIn('javascript:alert(1)'), `${linkOne} must be a full address starting with https://`],
    ['an href with data', hrefIn('data:text/html,x'), `${linkOne} must be a full address starting with https://`],
    ['an href with http', hrefIn('http://acme.example/'), `${linkOne} must be a full address starting with https://`],
    ['an href with mailto', hrefIn('mailto:team@acme.example'), `${linkOne} must be a full address starting with https://`],
    ['an href with a relative path', hrefIn('/lessons/1'), `${linkOne} must be a full address starting with https://`],
    ['an href with a user name', hrefIn('https://student@acme.example/'), `${linkOne} must not hold a user name or password`],
    ['an href with a space', hrefIn('https://acme.example/a b'), `${linkOne} must not hold spaces, tabs or line breaks`],
    ['an href with a tab', hrefIn('https://acme.example/\ta'), `${linkOne} must not hold spaces, tabs or line breaks`],
    ['an href with a control character', hrefIn('https://acme.example/\u0001'), 'remove U+0001 from the HTML; the review cannot show it as written'],
    ['an href the reader page would drop', hrefIn('https://acme.example/]>'), `${linkOne} must not hold < or >`],
    ['an href the reader page would drop, written escaped', hrefIn('https://acme.example/]&gt;'), `${linkOne} must not hold < or >`],
    ['an href one character over the bound', hrefIn(`https://acme.example/${'x'.repeat(2_028)}`), `${linkOne} must be at most 2,048 characters`],
    ['the second href', `<p><a href="https://acme.example/">a</a> <a href="http://acme.example/">b</a></p>`, 'the address of link 2 in the HTML must be a full address starting with https://'],
  ])('refuses %s', (_label, html, problem) => {
    expect(htmlBlockProblem(html)).toEqual(typeof problem === 'string' ? { message: problem } : problem);
  });

  it('refuses an element named by any string and keeps the name out of the message', () => {
    const sentinel = 'acme-sentinel-tag';
    const problem = htmlBlockProblem(`<p><${sentinel}>a</${sentinel}></p>`);
    expect(problem).toEqual(element(sentinel));
    expect(problem?.message).not.toContain(sentinel);
  });

  it.each(LESSON_ADDRESS_CASES.map((entry) => [entry.label, entry] as const))('answers an href with %s by the shared address rule', (_label, entry) => {
    const subject = entry.refusedInWholeText === true ? 'the HTML' : linkOne;
    const refusal = entry.refusal?.(subject);
    expect(htmlBlockProblem(hrefIn(entry.address))).toEqual(refusal === undefined ? null : { message: refusal });
  });

  it('cuts a refused element name and attribute name to their first 64 code points', () => {
    const name = `x-${'a'.repeat(61)}\u{1F600}\u{1F601}${'a'.repeat(4_933)}`;
    const kept = `x-${'a'.repeat(61)}\u{1F600}`;
    expect(htmlBlockProblem(`<p><${name}>a</${name}></p>`)).toEqual(element(kept));
    expect(htmlBlockProblem(`<p ${name}="1">a</p>`)).toEqual(attribute(kept, 'p'));
  });

  it('accepts elements nested 32 deep and refuses 33 with a sentence naming the limit', () => {
    expect(htmlBlockProblem(nested(32))).toBeNull();
    expect(htmlBlockProblem(nested(33))).toEqual({ message: 'the HTML may nest elements at most 32 deep' });
  });

  it('refuses 6,000 nested elements with the depth sentence without throwing', () => {
    expect(() => htmlBlockProblem('<b>'.repeat(6_000))).not.toThrow();
    expect(htmlBlockProblem('<b>'.repeat(6_000))).toEqual({ message: LESSON_CONTENT_CHECK_MESSAGES.depth });
    expect(htmlBlockProblem(nested(6_000, 'span'))).toEqual({ message: LESSON_CONTENT_CHECK_MESSAGES.depth });
  });

  it.each([
    ['unclosed i openers', `${'<i>'.repeat(6_666)}ab`, { message: LESSON_CONTENT_CHECK_MESSAGES.depth }],
    ['unclosed p openers', `${'<p>'.repeat(6_666)}ab`, { message: 'write the HTML in its canonical form' }],
    ['p siblings', '<p>a</p>'.repeat(2_500), null],
  ])('answers 20,000 characters of %s without throwing', (_label, html, problem) => {
    expect(html).toHaveLength(LESSON_CONTENT_PROPOSAL_LIMITS.htmlMaxLength);
    expect(htmlBlockProblem(html)).toEqual(problem);
  });

  it.each([
    ['every allowed element in canonical form', CANONICAL],
    ['an href at the bound', hrefIn(`https://acme.example/${'x'.repeat(2_027)}`)],
    ['an href with a punycode host and an encoded word', hrefIn('https://xn--bcher-kva.example/%C5%BC%C3%B3%C5%82w')],
    ['plain text', 'Clay and kiln'],
  ])('accepts %s', (_label, html) => {
    expect(htmlBlockProblem(html)).toBeNull();
  });

  it('refuses exactly the characters the review labels, except line feed and tab', () => {
    const RANGES = [[0, 0x3000], [0xd800, 0xe000], [0xfe00, 0x10000], [0xe0000, 0xe0100], [0x1f300, 0x1f400]] as const;
    const mismatches = RANGES.flatMap(([from, to]) => Array.from({ length: to - from }, (_, offset) => from + offset))
      .filter((code) => {
        const text = `a${String.fromCodePoint(code)}b`;
        const refused = htmlBlockProblem(`<p>${text}</p>`)?.message.startsWith(`remove U+${code.toString(16).toUpperCase().padStart(4, '0')} from the HTML;`) ?? false;
        const labelled = visibleUntrustedText(text) !== text && code !== 0x0a && code !== 0x09;
        return refused !== labelled;
      });
    expect(mismatches).toEqual([]);
  });
});

describe('proposedLessonContentRefusal', () => {
  it('names the first refused block by its number from 1', () => {
    expect(proposedLessonContentRefusal([
      { kept: 0 },
      { type: 'link', url: 'https://acme.example/docs' },
      { type: 'html', html: '<p>a</p><script>x</script>' },
      { type: 'embed', embedUrl: 'https://acme.example/video' },
    ])).toEqual({ block: 3, message: 'Block 3: the HTML holds an element that is not allowed', details: element('script').details });
    expect(proposedLessonContentRefusal([{ type: 'embed', embedUrl: 'https://acme.example/video' }])).toEqual({
      block: 1,
      message: 'Block 1: Must be a YouTube, Vimeo or Bunny Stream URL',
    });
  });

  it.each([
    ['the short-host form', 'https://youtu.be/videoseries'],
    ['the watch form', 'https://www.youtube.com/watch?v=videoseries'],
  ])('refuses a videoseries embed in %s as block 2 with the lesson block sentence', (_label, embedUrl) => {
    expect(proposedLessonContentRefusal([{ kept: 0 }, { type: 'embed', embedUrl }])).toEqual({
      block: 2, message: `Block 2: ${LESSON_CONTENT_CHECK_MESSAGES.block}`,
    });
  });

  it('accepts a content whose every new block passes', () => {
    expect(proposedLessonContentRefusal([
      { kept: 2 },
      { type: 'html', html: CANONICAL },
      { type: 'link', url: 'https://acme.example/docs', description: 'Docs' },
      { type: 'embed', embedUrl: 'https://youtu.be/dQw4w9WgXcQ', collapsed: true },
    ])).toBeNull();
  });

  it.each<[string, ProposedLessonBlock]>([
    ['an html block', { type: 'html', html: CANONICAL }],
    ['a link block', { type: 'link', url: 'https://acme.example/docs' }],
    ['a link block with a description', { type: 'link', url: 'https://xn--bcher-kva.example/%C5%BC%C3%B3%C5%82w', description: 'Clay notes' }],
    ['a link block to a host named constructor', { type: 'link', url: 'https://constructor/x' }],
    ['an embed block', { type: 'embed', embedUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }],
    ['a collapsed embed block', { type: 'embed', embedUrl: 'https://vimeo.com/123456', collapsed: true }],
  ])('passes %s that the check accepts through the lesson block schema', (_label, entry) => {
    expect(proposedLessonContentRefusal([entry])).toBeNull();
    const block = proposedLessonBlock(entry);
    expect(lessonBlockSchema.safeParse(block).success).toBe(true);
    expect(lessonBlockSchema.parse(block)).toEqual(block);
  });
});
