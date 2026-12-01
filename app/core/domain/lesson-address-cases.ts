export interface LessonAddressCase {
  label: string;
  address: string;
  refusal: ((subject: string) => string) | null;
  refusedInWholeText?: true;
}

const fullAddress = (subject: string): string => `${subject} must be a full address starting with https://`;
const printableAscii = (subject: string): string =>
  `${subject} must be written in printable ASCII: write a host outside ASCII in its punycode form (xn--) and percent-encode any other character`;
const notUtf8 = (subject: string): string => `${subject} holds a percent-encoded sequence that is not UTF-8 text`;
const encoded = (code: string) => (subject: string): string =>
  `${subject}, with its percent-encoded characters decoded, holds U+${code} where the review would label it; remove that character or the percent-encoded characters that make the review label it`;
const percentInHost = (subject: string): string => `${subject} must not hold a percent-encoded character in its host`;

const BYTE_ORDER_MARK = '%EF%BB%BF';
const ENCODED_LETTERS = '%61%62';
const markCases = (['path', 'query', 'fragment'] as const).flatMap((part): LessonAddressCase[] => {
  const before = { path: 'https://acme.example/', query: 'https://acme.example/a?q=', fragment: 'https://acme.example/a#' }[part];
  return [
    { label: `a percent-encoded byte order mark alone in the ${part}`, address: `${before}${BYTE_ORDER_MARK}`, refusal: encoded('FEFF') },
    { label: `a percent-encoded byte order mark followed by letters in the ${part}`, address: `${before}${BYTE_ORDER_MARK}${ENCODED_LETTERS}`, refusal: encoded('FEFF') },
  ];
});

export const LESSON_ADDRESS_CASES: readonly LessonAddressCase[] = [
  { label: 'one slash after the scheme', address: 'https:/acme.example/docs', refusal: fullAddress },
  { label: 'no slash after the scheme', address: 'https:acme.example/docs', refusal: fullAddress },
  { label: 'backslashes after the scheme', address: 'https:\\\\acme.example\\docs', refusal: fullAddress },
  { label: 'an upper-case scheme', address: 'HTTPS://acme.example/docs', refusal: fullAddress },
  { label: 'a mixed-case scheme', address: 'Https://acme.example/docs', refusal: fullAddress },
  { label: 'a host that does not start with a letter or digit', address: 'https://-acme.example/docs', refusal: fullAddress },
  { label: 'a host outside ASCII without the scheme', address: '\u017C\u00F3\u0142w.example/x', refusal: fullAddress },
  { label: 'a backslash in the path', address: 'https://acme.example/a\\b', refusal: (subject) => `${subject} must not hold a backslash` },
  { label: 'a path character outside ASCII', address: 'https://acme.example/\u017C\u00F3\u0142w', refusal: printableAscii },
  { label: 'a host outside ASCII', address: 'https://b\u00FCcher.example/kurs', refusal: printableAscii },
  { label: 'a host outside ASCII in another script, refused by the printable ASCII rule before the address is parsed', address: 'https://\u017C\u00F3\u0142w.example/x', refusal: printableAscii },
  { label: 'a character outside printable ASCII and a backslash, refused by the printable ASCII rule first', address: 'https://acme.example/\u017C\\b', refusal: printableAscii },
  { label: 'a variation selector', address: 'https://acme.example/a\uFE0F', refusal: printableAscii },
  {
    label: 'a soft hyphen in the path',
    address: 'https://acme.example/a\u00ADb',
    refusal: (subject) => `remove U+00AD from ${subject}; the review cannot show it as written`,
    refusedInWholeText: true,
  },
  { label: 'a percent-encoded host', address: 'https://acme%2Eexample/docs', refusal: percentInHost },
  { label: 'a bare percent sign in the host that starts no escape', address: 'https://acme%.example/docs', refusal: percentInHost },
  { label: 'a percent-encoded opening bracket of a code point label', address: 'https://acme.example/%5BU+41]', refusal: encoded('005B') },
  { label: 'a literal opening bracket labelled through its percent-encoded closing bracket', address: 'https://acme.example/[U+41%5D', refusal: encoded('005B') },
  { label: 'a percent-encoded direction control', address: 'https://acme.example/a%E2%80%AEb', refusal: encoded('202E') },
  { label: 'a percent-encoded direction control in a dot segment', address: 'https://example.com/a%E2%80%AE/../b', refusal: encoded('202E') },
  { label: 'a percent-encoded zero-width character', address: 'https://acme.example/a?q=%E2%80%8B', refusal: encoded('200B') },
  { label: 'a percent-encoded zero-width character as the whole query', address: 'https://example.com/x?%E2%80%8B', refusal: encoded('200B') },
  { label: 'a percent-encoded NUL', address: 'https://acme.example/a%00b', refusal: encoded('0000') },
  { label: 'a percent-encoded line feed', address: 'https://acme.example/a#x%0Ay', refusal: encoded('000A') },
  { label: 'a percent-encoded tab', address: 'https://acme.example/a%09b', refusal: encoded('0009') },
  ...markCases,
  { label: 'percent-encoded bytes that are not UTF-8', address: 'https://acme.example/a%C3%28', refusal: notUtf8 },
  { label: 'percent-encoded bytes that are not UTF-8 before an encoded dot segment', address: 'https://example.com/%FF/%2e%2e/b', refusal: notUtf8 },
  { label: 'a cut UTF-8 sequence', address: 'https://acme.example/a%E2%80', refusal: notUtf8 },
  { label: 'a percent-encoded space', address: 'https://example.com/a%20b', refusal: null },
  { label: 'a dot segment', address: 'https://example.com/a/../b', refusal: null },
  { label: 'a punycode host', address: 'https://xn--bcher-kva.example/kurs', refusal: null },
  { label: 'a percent-encoded word in another script', address: 'https://acme.example/lekcje/%C5%BC%C3%B3%C5%82w', refusal: null },
  { label: 'percent-encoded letters', address: `https://acme.example/${ENCODED_LETTERS}?q=${ENCODED_LETTERS}#${ENCODED_LETTERS}`, refusal: null },
  { label: 'percent-encoded punctuation', address: 'https://acme.example/a%2Fb%3F%23c', refusal: null },
  { label: 'a lone percent sign', address: 'https://acme.example/100%', refusal: null },
  { label: 'an IPv6 host', address: 'https://[2001:db8::1]/docs', refusal: null },
];
