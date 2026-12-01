import { describe, expect, it } from 'vitest';

import { inspectVideoEmbedUrl, lessonBlockSchema, VIDEO_EMBED_URL_MESSAGE } from './course.js';
import { courseSalesAddress } from './course-reach.js';
import { groupLessonBlocks } from './lesson-links.js';
import {
  keptPositionRefusal,
  LESSON_CONTENT_PROPOSAL_LIMITS,
  lessonContentProposalInputSchema,
  lessonContentTooLarge,
  proposedAddressProblem,
  proposedCharacterProblem,
  proposedEntryProblem,
  proposedLessonBlock,
  type ProposedLessonContentEntry,
} from './lesson-content-proposal.js';
import { isLabelledCharacterAt, visibleUntrustedText } from './visible-text.js';

const html = (text: string): ProposedLessonContentEntry => ({ type: 'html', html: text });
const link = (url: string, description?: string): ProposedLessonContentEntry =>
  description === undefined ? { type: 'link', url } : { type: 'link', url, description };
const embed = (embedUrl: string): ProposedLessonContentEntry => ({ type: 'embed', embedUrl });

const schemaMessages = (contents: unknown): string[] => {
  const parsed = lessonContentProposalInputSchema.safeParse({ id: 'lesson-1', contents });
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
};

const SAFE = 'https://acme.example/docs';

describe('lessonContentProposalInputSchema', () => {
  it.each([
    ['a new pdf block', [{ type: 'pdf', pdfUrl: 'https://acme.example/a.pdf' }], 'Block 1: a new PDF block cannot be proposed; add it in the panel'],
    ['a new video block', [{ kept: 0 }, { type: 'video', videoId: 'v-1' }], 'Block 2: a new video block cannot be proposed; add it in the panel'],
    ['a link with a title', [{ type: 'link', url: SAFE, title: 'Docs' }], 'Block 1: a link block cannot hold the field title'],
    ['an unknown block type', [{ type: 'quiz' }], 'Block 1: type must be html, link or embed'],
    ['an entry that is not an object', ['text'], 'Block 1: each block must be an object'],
    ['a negative kept position', [{ kept: -1 }], 'Block 1: kept must be a whole number from 0'],
    ['a kept position that is not an integer', [{ kept: 1.5 }], 'Block 1: kept must be a whole number from 0'],
    ['a kept position written as text', [{ kept: '1' }], 'Block 1: kept must be a whole number from 0'],
    ['a repeated kept position', [{ kept: 2 }, html('<p>a</p>'), { kept: 2 }], 'Block 3: position 2 of the current content is already kept as block 1'],
    ['a kept entry with another field', [{ kept: 0, type: 'html' }], 'Block 1: a kept block holds only the field kept'],
    ['51 entries', Array.from({ length: 51 }, (_, index) => ({ kept: index })), 'The new content may hold at most 50 blocks'],
    ['html one character over the bound', [html('x'.repeat(20_001))], 'Block 1: html must be text of 1 to 20,000 characters'],
    ['empty html', [html('')], 'Block 1: html must be text of 1 to 20,000 characters'],
    ['a description one character over', [link(SAFE, 'x'.repeat(1_001))], 'Block 1: description must be text of 1 to 1,000 characters'],
    ['an address one character over', [link(`https://acme.example/${'x'.repeat(2_028)}`)], 'Block 1: url must be text of 1 to 2,048 characters'],
    ['an embed address one character over', [embed(`https://acme.example/${'x'.repeat(2_028)}`)], 'Block 1: embedUrl must be text of 1 to 2,048 characters'],
    ['a collapsed flag written as text', [{ type: 'embed', embedUrl: 'https://youtu.be/dQw4w9WgXcQ', collapsed: 'yes' }], 'Block 1: collapsed must be true or false'],
  ])('refuses %s', (_label, contents, message) => {
    expect(schemaMessages(contents)).toEqual([message]);
  });

  it.each([
    ['50 entries', Array.from({ length: 50 }, (_, index) => ({ kept: index }))],
    ['html at the bound', [html('x'.repeat(20_000))]],
    ['a description at the bound', [link(SAFE, 'x'.repeat(1_000))]],
    ['an address at the bound', [link(`https://acme.example/${'x'.repeat(2_027)}`)]],
    ['kept blocks reordered and left out', [{ kept: 3 }, { kept: 0 }, embed('https://youtu.be/dQw4w9WgXcQ')]],
    ['an empty content', []],
  ])('accepts %s', (_label, contents) => {
    expect(schemaMessages(contents)).toEqual([]);
  });

  it.each([
    ['a NUL character', 'lesson\u00001'],
    ['an unpaired surrogate', 'lesson-\uD800'],
  ])('refuses a lesson id with %s', (_label, id) => {
    expect(lessonContentProposalInputSchema.safeParse({ id, contents: [{ kept: 0 }] }).success).toBe(false);
  });

  it('parses to the same value on replay', () => {
    const input = { id: 'lesson-1', contents: [{ kept: 1 }, link(SAFE, 'Docs'), embed('https://youtu.be/dQw4w9WgXcQ')] };
    const first = lessonContentProposalInputSchema.parse(input);
    expect(lessonContentProposalInputSchema.parse(JSON.parse(JSON.stringify(first)))).toEqual(input);
  });
});

describe('proposedAddressProblem', () => {
  it.each([
    ['javascript', 'javascript:alert(1)', 'the link address must be a full address starting with https://'],
    ['data', 'data:text/html,x', 'the link address must be a full address starting with https://'],
    ['http', 'http://acme.example/docs', 'the link address must be a full address starting with https://'],
    ['mailto', 'mailto:team@acme.example', 'the link address must be a full address starting with https://'],
    ['a relative path', '/lessons/1', 'the link address must be a full address starting with https://'],
    ['the www shorthand', 'www.acme.example', 'the link address must be a full address starting with https://'],
    ['a user name', 'https://student@acme.example/', 'the link address must not hold a user name or password'],
    ['a password', 'https://student:secret@acme.example/', 'the link address must not hold a user name or password'],
    ['a password without a user name', 'https://:secret@acme.example/', 'the link address must be a full address starting with https://'],
    ['a space', 'https://acme.example/a b', 'the link address must not hold spaces, tabs or line breaks'],
    ['a leading space', ' https://acme.example/', 'the link address must not hold spaces, tabs or line breaks'],
    ['a tab', 'https://acme.example/\ta', 'the link address must not hold spaces, tabs or line breaks'],
    ['a control character', 'https://acme.example/\u0001', 'remove U+0001 from the link address; the review cannot show it as written'],
    ['a direction control', 'https://acme.example/\u202E', 'remove U+202E from the link address; the review cannot show it as written'],
    ['a zero-width character', 'https://acme.example/\u200B', 'remove U+200B from the link address; the review cannot show it as written'],
    ['an escape character', 'https://acme.example/\u001B', 'remove U+001B from the link address; the review cannot show it as written'],
    ['a lone surrogate', 'https://acme.example/\uD800', 'remove U+D800 from the link address; the review cannot show it as written'],
    ['an angle bracket', 'https://acme.example/]>', 'the link address must not hold < or >'],
    ['one character over the bound', `https://acme.example/${'x'.repeat(2_028)}`, 'the link address must be at most 2,048 characters'],
  ])('refuses %s', (_label, address, message) => {
    expect(proposedAddressProblem(address, 'the link address')).toBe(message);
  });

  it('accepts a full https address with a query and a fragment', () => {
    expect(proposedAddressProblem('https://acme.example/docs?page=2#top', 'the link address')).toBeNull();
  });

  const ASCII_ONLY = 'the link address must be written in printable ASCII: write a host outside ASCII in its punycode form (xn--) and percent-encode any other character';

  it.each([
    ['one slash after the scheme', 'https:/acme.example/docs', 'the link address must be a full address starting with https://'],
    ['no slash after the scheme', 'https:acme.example/docs', 'the link address must be a full address starting with https://'],
    ['backslashes after the scheme', 'https:\\\\acme.example\\docs', 'the link address must be a full address starting with https://'],
    ['an upper-case scheme', 'HTTPS://acme.example/docs', 'the link address must be a full address starting with https://'],
    ['a mixed-case scheme', 'Https://acme.example/docs', 'the link address must be a full address starting with https://'],
    ['a host that does not start with a letter or digit', 'https://-acme.example/docs', 'the link address must be a full address starting with https://'],
    ['a backslash in the path', 'https://acme.example/a\\b', 'the link address must not hold a backslash'],
    ['a path character outside ASCII', 'https://acme.example/\u017C\u00F3\u0142w', ASCII_ONLY],
    ['a host outside ASCII', 'https://b\u00FCcher.example/kurs', ASCII_ONLY],
    ['a variation selector', 'https://acme.example/a\uFE0F', ASCII_ONLY],
    ['a soft hyphen in the path', 'https://acme.example/a\u00ADb', 'remove U+00AD from the link address; the review cannot show it as written'],
    ['a percent-encoded host', 'https://acme%2Eexample/docs', 'the link address must not hold a percent-encoded character in its host'],
    ['a percent-encoded direction control', 'https://acme.example/a%E2%80%AEb', 'remove the percent-encoded U+202E from the link address; the lesson page would show it decoded'],
    ['a percent-encoded zero-width character', 'https://acme.example/a?q=%E2%80%8B', 'remove the percent-encoded U+200B from the link address; the lesson page would show it decoded'],
    ['a percent-encoded NUL', 'https://acme.example/a%00b', 'remove the percent-encoded U+0000 from the link address; the lesson page would show it decoded'],
    ['a percent-encoded line feed', 'https://acme.example/a#x%0Ay', 'remove the percent-encoded U+000A from the link address; the lesson page would show it decoded'],
    ['a percent-encoded tab', 'https://acme.example/a%09b', 'remove the percent-encoded U+0009 from the link address; the lesson page would show it decoded'],
    ['percent-encoded bytes that are not UTF-8', 'https://acme.example/a%C3%28', 'the link address holds a percent-encoded sequence that is not UTF-8 text'],
    ['a cut UTF-8 sequence', 'https://acme.example/a%E2%80', 'the link address holds a percent-encoded sequence that is not UTF-8 text'],
  ])('refuses %s', (_label, address, message) => {
    expect(proposedAddressProblem(address, 'the link address')).toBe(message);
  });

  it.each([
    ['a percent-encoded space', 'https://example.com/a%20b'],
    ['a punycode host', 'https://xn--bcher-kva.example/kurs'],
    ['a percent-encoded word in another script', 'https://acme.example/lekcje/%C5%BC%C3%B3%C5%82w'],
    ['percent-encoded punctuation', 'https://acme.example/a%2Fb%3F%23c'],
    ['a lone percent sign', 'https://acme.example/100%'],
    ['an IPv6 host', 'https://[2001:db8::1]/docs'],
  ])('accepts %s', (_label, address) => {
    expect(proposedAddressProblem(address, 'the link address')).toBeNull();
  });

  it('gives adjacent links to one host labels the lesson page shows without a labelled character', () => {
    const first = 'https://acme.example/lekcje/%C5%BC%C3%B3%C5%82w#cz%C4%99%C5%9B%C4%87-1';
    const second = 'https://acme.example/lekcje/%E2%80%9Ecytat%E2%80%9D';
    expect([proposedAddressProblem(first, 'the link address'), proposedAddressProblem(second, 'the link address')]).toEqual([null, null]);
    const groups = groupLessonBlocks([{ type: 'link', url: first }, { type: 'link', url: second }]);
    const labels = groups.flatMap((group) => (group.kind === 'links' ? group.links.map((chip) => chip.label) : []));
    expect(labels).toEqual(['acme.example / \u017C\u00F3\u0142w#cz\u0119\u015B\u0107-1', 'acme.example / \u201Ecytat\u201D']);
    const labelled = labels.filter((label) => Array.from(label, (_character, index) => index).some((index) => isLabelledCharacterAt(label, index)));
    expect(labelled).toEqual([]);
  });
});

describe('proposedEntryProblem', () => {
  it.each([
    ['a link with an http address', link('http://acme.example/'), 'the link address must be a full address starting with https://'],
    ['a code sandbox link the lesson page would embed', link('https://codesandbox.io/s/clay-demo'), 'the lesson page would show this link as an embedded code sandbox; add it in the panel'],
    ['a pen link the lesson page would embed', link('https://codepen.io/studio/pen/abc'), 'the lesson page would show this link as an embedded code sandbox; add it in the panel'],
    ['a description with a line feed', link(SAFE, 'Clay\nKiln'), 'remove U+000A from the description; the review cannot show it as written'],
    ['a description with a tab', link(SAFE, 'Clay\tKiln'), 'remove U+0009 from the description; the review cannot show it as written'],
    ['a description with a zero-width character', link(SAFE, 'Clay\u200BKiln'), 'remove U+200B from the description; the review cannot show it as written'],
    ['an embed address of an unsupported host', embed('https://acme.example/video'), VIDEO_EMBED_URL_MESSAGE.unsupportedHost],
    ['an embed code sandbox', embed('https://codesandbox.io/embed/clay-demo'), VIDEO_EMBED_URL_MESSAGE.unsupportedHost],
    ['an embed address that is not an address', embed('clay video'), VIDEO_EMBED_URL_MESSAGE.url],
    ['an embed address with another scheme', embed('ftp://acme.example/video'), VIDEO_EMBED_URL_MESSAGE.url],
    ['a malformed YouTube address', embed('https://www.youtube.com/watch?v=short'), VIDEO_EMBED_URL_MESSAGE.youtube],
    ['a malformed Vimeo address', embed('https://vimeo.com/clay'), VIDEO_EMBED_URL_MESSAGE.vimeo],
    ['a malformed Bunny address', embed('https://iframe.mediadelivery.net/embed/1/clay'), VIDEO_EMBED_URL_MESSAGE.bunny],
    ['an embed address with a zero-width character', embed('https://youtu.be/dQw4w9WgXcQ\u200B'), 'remove U+200B from the embed address; the review cannot show it as written'],
    ['a link to a host named __proto__, which does not start with a letter or digit', link('https://__proto__/x'), 'the link address must be a full address starting with https://'],
  ])('refuses %s', (_label, entry, message) => {
    expect(proposedEntryProblem(entry)).toBe(message);
  });

  it.each([
    ['a link with a description', link(SAFE, 'Clay notes')],
    ['a code sandbox address the lesson page would not embed', link('https://codesandbox.io/')],
    ['a supported embed', embed('https://www.youtube.com/watch?v=dQw4w9WgXcQ')],
    ['a kept block', { kept: 4 }],
    ['an html block, which the server checks', html('<script></script>')],
    ['a link to a host named constructor', link('https://constructor/x')],
  ])('accepts %s', (_label, entry) => {
    expect(proposedEntryProblem(entry)).toBeNull();
  });
});

describe('proposedLessonBlock', () => {
  it.each([
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'http://youtu.be/dQw4w9WgXcQ',
    'https://vimeo.com/123456',
    'http://iframe.mediadelivery.net/embed/123/0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f?autoplay=false',
  ])('stores the normalised address of %s as the live schema stores it', (embedUrl) => {
    const inspection = inspectVideoEmbedUrl(embedUrl);
    const block = proposedLessonBlock({ type: 'embed', embedUrl, collapsed: true });
    expect(inspection.kind).toBe('supported');
    expect(block).toEqual({ type: 'embed', embedUrl: inspection.kind === 'supported' ? inspection.embedUrl : '', collapsed: true });
    expect(lessonBlockSchema.parse(block)).toEqual(block);
  });

  it('keeps html and link blocks as proposed', () => {
    expect(proposedLessonBlock({ type: 'link', url: SAFE, description: 'Docs' })).toEqual({ type: 'link', url: SAFE, description: 'Docs' });
    expect(proposedLessonBlock({ type: 'html', html: '<p>a</p>' })).toEqual({ type: 'html', html: '<p>a</p>' });
  });

  it('gives no block for an embed address that is not supported', () => {
    expect(proposedLessonBlock({ type: 'embed', embedUrl: 'https://acme.example/video' })).toBeNull();
  });
});

describe('keptPositionRefusal', () => {
  it('names the first entry whose position the current content does not have', () => {
    expect(keptPositionRefusal([{ kept: 0 }, html('<p>a</p>'), { kept: 3 }], 3)).toEqual({ block: 3, message: 'Block 3: there is no block at position 3' });
    expect(keptPositionRefusal([{ kept: 0 }, html('<p>a</p>'), { kept: 3 }], 4)).toBeNull();
  });
});

describe('lessonContentTooLarge', () => {
  const contentOfBytes = (bytes: number) => [{ type: 'html', html: 'x'.repeat(bytes - '[{"type":"html","html":""}]'.length) }];

  it('measures the UTF-8 bytes of the stored content', () => {
    expect(lessonContentTooLarge(contentOfBytes(LESSON_CONTENT_PROPOSAL_LIMITS.liveContentMaxBytes))).toBe(false);
    expect(lessonContentTooLarge(contentOfBytes(LESSON_CONTENT_PROPOSAL_LIMITS.liveContentMaxBytes + 1))).toBe(true);
    expect(lessonContentTooLarge([{ type: 'html', html: '\u00E9'.repeat(262_144) }])).toBe(true);
  });
});

describe('the character rule and the review text', () => {
  const RANGES = [[0, 0x3000], [0xd800, 0xe000], [0xfe00, 0x10000], [0xe0000, 0xe0100], [0x1f300, 0x1f400]] as const;
  const samples = RANGES.flatMap(([from, to]) =>
    Array.from({ length: to - from }, (_, offset) => `a${String.fromCodePoint(from + offset)}b`));

  it('refuses exactly the characters the review labels, with line feed and tab allowed only inside html', () => {
    const mismatches = samples.filter((sample) => {
      const labelled = visibleUntrustedText(sample) !== sample;
      const exempt = sample === 'a\nb' || sample === 'a\tb';
      return (proposedCharacterProblem(sample, 'the description') !== null) !== labelled
        || (proposedCharacterProblem(sample, 'the HTML', true) !== null) !== (labelled && !exempt);
    });
    expect(mismatches).toEqual([]);
  });

  it('refuses a literal label shape and a joiner outside an emoji sequence', () => {
    expect(proposedCharacterProblem('Clay[U+000A]Kiln', 'the description')).toBe('remove U+005B from the description; the review cannot show it as written');
    expect(proposedCharacterProblem('a\u200Db', 'the description')).toBe('remove U+200D from the description; the review cannot show it as written');
    expect(proposedCharacterProblem('\u{1f469}\u{1f3fd}\u200D\u{1f4bb} [1]', 'the description')).toBeNull();
  });
});

describe('how the review shows a proposed address', () => {
  it.each([
    ['https://acme.example/docs', { address: 'https://acme.example/docs', site: 'acme.example', writtenHost: null }],
    ['https://b\u00FCcher.example/kurs', { address: 'https://b\u00FCcher.example/kurs', site: 'xn--bcher-kva.example', writtenHost: 'b\u00FCcher.example' }],
    ['https://ACME.example:443/docs', { address: 'https://ACME.example:443/docs', site: 'acme.example', writtenHost: 'ACME.example:443' }],
  ])('shows %s as its site in ASCII form and its written form', (address, shown) => {
    expect(courseSalesAddress(address)).toEqual(shown);
  });
});
