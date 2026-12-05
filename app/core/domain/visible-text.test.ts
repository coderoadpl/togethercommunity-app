import { describe, expect, it } from 'vitest';

import { isLabelledCharacterAt, visibleUntrustedText } from './visible-text.js';

describe('visibleUntrustedText', () => {
  it('prints a stored control character and the literal text of its label differently', () => {
    const before = visibleUntrustedText('Clay\nKiln');
    const after = visibleUntrustedText('Clay[U+000A]Kiln');
    expect([before, after]).toEqual(['Clay[U+000A]Kiln', 'Clay[U+005B]U+000A]Kiln']);
    expect(visibleUntrustedText('[u+00ad] [U+00Ad]')).toBe('[u+00ad] [U+005B]U+00Ad]');
  });

  it.each([
    ['a soft hyphen', 'a­b', 'a[U+00AD]b'],
    ['a combining grapheme joiner', 'a͏b', 'a[U+034F]b'],
    ['a Mongolian vowel separator', 'a᠎b', 'a[U+180E]b'],
    ['a zero width space', 'a​b', 'a[U+200B]b'],
    ['a zero width non-joiner', 'a‌b', 'a[U+200C]b'],
    ['a word joiner', 'a⁠b', 'a[U+2060]b'],
    ['an invisible plus', 'a⁤b', 'a[U+2064]b'],
    ['a byte order mark', '﻿ab', '[U+FEFF]ab'],
    ['a tag character', 'a\u{e0041}b', 'a[U+E0041]b'],
    ['the cancel tag', 'a\u{e007f}b', 'a[U+E007F]b'],
    ['a lone high surrogate', 'a\ud800b', 'a[U+D800]b'],
    ['a lone low surrogate', 'a\udfffb', 'a[U+DFFF]b'],
    ['a zero width joiner between letters', 'a‍b', 'a[U+200D]b'],
    ['a zero width joiner after a pictograph only', '\u{1f469}‍b', '\u{1f469}[U+200D]b'],
    ['a zero width joiner before a pictograph only', 'a‍\u{1f4bb}', 'a[U+200D]\u{1f4bb}'],
  ])('labels %s', (_label, text, shown) => {
    expect(visibleUntrustedText(text)).toBe(shown);
  });

  it.each([
    ['a joined emoji sequence', '\u{1f469}‍\u{1f4bb}'],
    ['a joined sequence with a skin tone', '\u{1f469}\u{1f3fd}‍\u{1f4bb}'],
    ['a joined sequence with a variation selector', '❤️‍\u{1f525}'],
    ['a variation selector', 'Clay ❤️'],
    ['a bracket not shaped like a label', 'Part [1] [U+] [U+12'],
    ['a supplementary character', 'Clay \u{1f3fa}'],
  ])('prints %s unchanged', (_label, text) => {
    expect(visibleUntrustedText(text)).toBe(text);
  });

  it.each([
    ['a joiner inside an emoji sequence', '\u{1f469}\u{1f3fd}\u200D\u{1f4bb}', 4, false],
    ['a joiner between letters', 'a\u200Db', 1, true],
    ['a bracket opening a label shape', 'a[U+0041]', 1, true],
    ['a bracket of plain text', 'a[1]', 1, false],
    ['a supplementary pictograph', '\u{1f3fa}', 0, false],
  ])('tells whether %s is labelled', (_label, text, index, labelled) => {
    expect(isLabelledCharacterAt(text, index)).toBe(labelled);
  });

  it('reads a long run of modifiers and joiners to the same result as a short one', () => {
    const joined = `\u{1f469}${'\u{1f3fd}'.repeat(200_000)}\u200D\u{1f4bb}`;
    expect(visibleUntrustedText(joined)).toBe(joined);
    expect(visibleUntrustedText('\u{1f3fd}\u200D'.repeat(100_000))).toBe('\u{1f3fd}[U+200D]'.repeat(100_000));
    expect(visibleUntrustedText(`[U+${'0'.repeat(200_000)}`)).toBe(`[U+${'0'.repeat(200_000)}`);
  });
});
