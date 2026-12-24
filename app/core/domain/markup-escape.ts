export const escapeXmlText = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

const unicodeEscape = (character: string): string =>
  `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`;

export const serializeJsonForScript = (value: Readonly<Record<string, unknown>>): string =>
  JSON.stringify(value).replaceAll(/[<>&\u2028\u2029]/gu, unicodeEscape);
