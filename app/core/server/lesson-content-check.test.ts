import { describe, expect, it } from 'vitest';

import { visibleUntrustedText } from '#core/domain/index.js';

import { htmlBlockProblem, proposedLessonContentRefusal } from './lesson-content-check.js';

const CANONICAL = '<h2>Clay</h2>\n<p>Clay &amp; kiln&nbsp;notes <strong>a</strong> <em>b</em> <b>c</b> <i>d</i> <u>e</u> <s>f</s> <code>&lt;g&gt;</code><br>line\tend</p>\n'
  + '<ul><li>a</li></ul><ol><li>b</li></ol><pre>x\ny</pre><blockquote>q</blockquote><hr><h3>t</h3><h4>t</h4>'
  + '<p><a href="https://acme.example/docs?a=1&amp;b=2">Docs</a> <a>plain</a></p>';

const hrefIn = (address: string): string => `<p><a href="${address}">Docs</a></p>`;
const linkOne = 'the address of link 1 in the HTML';

describe('htmlBlockProblem', () => {
  it.each([
    ['a script element', '<script>x</script>', '<script> is not allowed'],
    ['a style element', '<style>p{}</style>', '<style> is not allowed'],
    ['an iframe', '<iframe src="https://acme.example/"></iframe>', '<iframe> is not allowed'],
    ['an image', '<img src="https://acme.example/a.png">', '<img> is not allowed'],
    ['a form', '<form><p>a</p></form>', '<form> is not allowed'],
    ['an svg element', '<svg></svg>', '<svg> is not allowed'],
    ['a nested element outside the list', '<p>a <span>b</span></p>', '<span> is not allowed'],
    ['an h1 heading', '<h1>a</h1>', '<h1> is not allowed'],
    ['an event attribute', '<p onclick="go()">a</p>', 'attribute onclick is not allowed on <p>'],
    ['a style attribute', '<p style="color:red">a</p>', 'attribute style is not allowed on <p>'],
    ['href outside a link', '<p href="https://acme.example/">a</p>', 'attribute href is not allowed on <p>'],
    ['a target on a link', '<a href="https://acme.example/" target="_blank">a</a>', 'attribute target is not allowed on <a>'],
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
    ['an href one character over the bound', hrefIn(`https://acme.example/${'x'.repeat(2_028)}`), `${linkOne} must be at most 2,048 characters`],
    ['the second href', `<p><a href="https://acme.example/">a</a> <a href="http://acme.example/">b</a></p>`, 'the address of link 2 in the HTML must be a full address starting with https://'],
  ])('refuses %s', (_label, html, message) => {
    expect(htmlBlockProblem(html)).toBe(message);
  });

  it.each([
    ['every allowed element in canonical form', CANONICAL],
    ['an href at the bound', hrefIn(`https://acme.example/${'x'.repeat(2_027)}`)],
    ['plain text', 'Clay and kiln'],
  ])('accepts %s', (_label, html) => {
    expect(htmlBlockProblem(html)).toBeNull();
  });

  it('refuses exactly the characters the review labels, except line feed and tab', () => {
    const RANGES = [[0, 0x3000], [0xd800, 0xe000], [0xfe00, 0x10000], [0xe0000, 0xe0100], [0x1f300, 0x1f400]] as const;
    const mismatches = RANGES.flatMap(([from, to]) => Array.from({ length: to - from }, (_, offset) => from + offset))
      .filter((code) => {
        const text = `a${String.fromCodePoint(code)}b`;
        const refused = htmlBlockProblem(`<p>${text}</p>`)?.startsWith(`remove U+${code.toString(16).toUpperCase().padStart(4, '0')} from the HTML;`) ?? false;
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
    ])).toEqual({ block: 3, message: 'Block 3: <script> is not allowed' });
    expect(proposedLessonContentRefusal([{ type: 'embed', embedUrl: 'https://acme.example/video' }])).toEqual({
      block: 1,
      message: 'Block 1: Must be a YouTube, Vimeo or Bunny Stream URL',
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
});
