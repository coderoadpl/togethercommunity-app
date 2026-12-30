import { describe, expect, it } from 'vitest';

import { headingIds } from './heading-id.js';

describe('lesson heading ids', () => {
  it('normalizes case, punctuation, diacritics, and Polish stroke letters', () => {
    expect(headingIds(['  \u017b\u00f3\u0142\u0107 & \u0141\u0104KA!  '])).toEqual(['zolc-laka']);
  });

  it.each([
    { label: 'empty string', input: [''], expected: ['section'] },
    { label: 'spaces only', input: ['   '], expected: ['section'] },
    { label: 'hyphens only', input: ['---'], expected: ['section'] },
    { label: 'punctuation only', input: ['!@#$%^&*()'], expected: ['section'] },
    { label: 'leading and trailing hyphens and spaces', input: ['  --Hello World--  '], expected: ['hello-world'] },
    { label: 'surrounding punctuation', input: ['...Intro...'], expected: ['intro'] },
    { label: 'lowercase Polish pangram', input: ['za\u017c\u00f3\u0142\u0107 g\u0119\u015bl\u0105 ja\u017a\u0144'], expected: ['zazolc-gesla-jazn'] },
    { label: 'uppercase Polish pangram', input: ['ZA\u017b\u00d3\u0141\u0106 G\u0118\u015aL\u0104 JA\u0179\u0143'], expected: ['zazolc-gesla-jazn'] },
    { label: 'Polish heading with em dash and digit', input: ['\u0141\u00f3d\u017a \u2014 cz\u0119\u015b\u0107 1'], expected: ['lodz-czesc-1'] },
    { label: 'Polish stroke letters with combining accents', input: ['\u0141\u0301\u0142\u0301'], expected: ['ll'] },
    { label: 'Latin diacritics', input: ['Caf\u00e9 r\u00e9sum\u00e9 na\u00efve'], expected: ['cafe-resume-naive'] },
    { label: 'decomposed combining marks', input: ['a\u0301b', 'e\u0301\u0302c'], expected: ['ab', 'ec'] },
    { label: 'special Unicode decompositions', input: ['\u0130stanbul', '\u212bngstr\u00f6m', '\u212aelvin'], expected: ['istanbul', 'angstrom', 'kelvin'] },
    { label: 'non-Latin scripts, symbols, and emoji', input: ['Stra\u00dfe', 'Hello \u{1F44B} World', '\u65e5\u672c\u8a9e', 'Section 1: \u03b1 + \u03b2 = \u03b3'], expected: ['stra-e', 'hello-world', 'section', 'section-1'] },
    { label: 'digits and technical separators', input: ['foo_bar.baz/qux', '0123456789', 'Chapter 2.1.3 \u2014 Setup'], expected: ['foo-bar-baz-qux', '0123456789', 'chapter-2-1-3-setup'] },
    { label: 'non-diacritic combining mark and surrogate pairs', input: ['a\u20d0b', '\u{1F680} Launch \u{1F389}', 'a\u{1F680}b'], expected: ['a-b', 'launch', 'a-b-2'] },
    {
      label: 'truncation around eighty-character boundary',
      input: [`${'a'.repeat(78)} b`, `${'a'.repeat(79)} b`, `${'a'.repeat(80)} b`],
      expected: [`${'a'.repeat(78)}-b`, 'a'.repeat(79), 'a'.repeat(80)],
    },
    {
      label: 'deduplication trimming a hyphen exposed by suffix truncation',
      input: [`${'a'.repeat(77)}-b`, `${'a'.repeat(77)}-b`, `${'a'.repeat(77)}-b`],
      expected: [`${'a'.repeat(77)}-b`, `${'a'.repeat(77)}-2`, `${'a'.repeat(77)}-3`],
    },
    {
      label: 'deduplication on eighty-character hyphenated heading',
      input: [`${'a'.repeat(78)}-b`, `${'a'.repeat(78)}-b`],
      expected: [`${'a'.repeat(78)}-b`, `${'a'.repeat(78)}-2`],
    },
    {
      label: 'duplicate fallback sections',
      input: ['Setup', 'Setup!', '\u015aetup', '', '   ', '---'],
      expected: ['setup', 'setup-2', 'setup-3', 'section', 'section-2', 'section-3'],
    },
  ])('pins normalized ids for $label', ({ input, expected }) => {
    expect(headingIds(input)).toEqual(expected);
  });

  it('deduplicates normalized headings in document order', () => {
    expect(headingIds(['Setup', 'Setup!', '\u015aetup', ''])).toEqual([
      'setup',
      'setup-2',
      'setup-3',
      'section',
    ]);
  });

  it('skips generated suffixes that another heading already uses', () => {
    expect(headingIds(['Setup', 'Setup', 'Setup 2', 'Setup'])).toEqual([
      'setup',
      'setup-2',
      'setup-2-2',
      'setup-3',
    ]);
  });

  it('caps base and suffixed ids at eighty characters', () => {
    const longHeading = 'A'.repeat(90);

    expect(headingIds([longHeading, longHeading])).toEqual([
      'a'.repeat(80),
      `${'a'.repeat(78)}-2`,
    ]);
  });

  it('removes a trailing separator introduced by truncation', () => {
    expect(headingIds([`${'a'.repeat(79)} b`])).toEqual(['a'.repeat(79)]);
  });

  it('normalizes 200,000-character inputs in linear time', () => {
    const buildInputs = (length: number): [string, string] => [
      `a${'-'.repeat(length - 2)}a`,
      `a${'\u0301\u0327'.repeat(length / 2)}b`,
    ];
    const small = buildInputs(50_000);
    const large = buildInputs(200_000);

    expect(headingIds(small)).toEqual(['a-a', 'ab']);
    expect(headingIds(large)).toEqual(['a-a', 'ab']);

    const measureMs = (inputs: readonly string[]): number => {
      const samples: number[] = [];
      for (let sample = 0; sample < 3; sample += 1) {
        const start = performance.now();
        for (let iteration = 0; iteration < 5; iteration += 1) {
          headingIds(inputs);
        }
        samples.push(performance.now() - start);
      }
      return Math.min(...samples);
    };

    const smallMs = measureMs(small);
    const largeMs = measureMs(large);
    expect(largeMs).toBeLessThan(Math.max(smallMs, 0.5) * 10);
  });
});
