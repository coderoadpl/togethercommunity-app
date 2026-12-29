import { describe, expect, it } from 'vitest';

import { escapeXmlText, serializeJsonForScript } from './markup-escape.js';

const hostileValues = [
  '</script><script>alert(1)</script>',
  '<!--<script>',
  ']]></loc><loc>https://example.org/',
  '"><img src=x onerror=alert(1)>',
  "' & \" < >",
  '\u2028\u2029',
];

describe('escapeXmlText', () => {
  it.each(hostileValues)('leaves no markup character in %j', (value) => {
    expect(escapeXmlText(value)).not.toMatch(/[<>"']|&(?!(?:amp|lt|gt|quot|apos);)/u);
  });

  it('escapes an ampersand once and keeps ordinary text', () => {
    expect(escapeXmlText('Tea & <Coffee> "x" \'y\'')).toBe('Tea &amp; &lt;Coffee&gt; &quot;x&quot; &apos;y&apos;');
    expect(escapeXmlText('&lt;')).toBe('&amp;lt;');
    expect(escapeXmlText('Café №1')).toBe('Café №1');
  });
});

describe('serializeJsonForScript', () => {
  it.each(hostileValues)('keeps %j inside its script element and readable as JSON', (value) => {
    const serialized = serializeJsonForScript({ name: value, nested: [{ [value]: value }] });

    expect(serialized).not.toMatch(/[<>&\u2028\u2029]/u);
    expect(JSON.parse(serialized)).toEqual({ name: value, nested: [{ [value]: value }] });
  });

  it('leaves out absent properties', () => {
    expect(serializeJsonForScript({ name: 'Poster', image: undefined })).toBe('{"name":"Poster"}');
  });
});
