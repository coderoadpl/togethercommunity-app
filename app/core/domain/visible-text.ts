// The bundler's transform fails on a regular expression literal holding these escapes.
const HIDDEN_CHARACTER = new RegExp(
  String.raw`^[\u0000-\u001f\u007f-\u009f\u00AD\u034F\u061C\u180E\u200B\u200C\u200E\u200F\u2028-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{e0000}-\u{e007f}]$`,
  'u',
);
const PICTOGRAPH = /^\p{Extended_Pictographic}$/u;
const PICTOGRAPH_MODIFIER = new RegExp(String.raw`^[\p{Emoji_Modifier}\uFE0F]$`, 'u');
const HEX_DIGIT = /^[0-9A-Fa-f]$/u;
const JOINER = String.fromCodePoint(0x200d);

const isLoneSurrogate = (character: string): boolean => {
  const code = character.charCodeAt(0);
  return character.length === 1 && code >= 0xd800 && code <= 0xdfff;
};

const opensLabelShape = (text: string, from: number): boolean => {
  if (!text.startsWith('U+', from)) return false;
  let end = from + 2;
  while (HEX_DIGIT.test(text.charAt(end))) end += 1;
  return end > from + 2 && text.charAt(end) === ']';
};

const codePointLabel = (character: string): string =>
  `[U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`;

const nextCodePoint = (text: string, index: number): string => {
  const code = text.codePointAt(index);
  return code === undefined ? '' : String.fromCodePoint(code);
};

// The bracket of a literal text shaped like a label is labelled too, so a label can also stand for that bracket.
export const visibleUntrustedText = (text: string): string => {
  const shown: string[] = [];
  let index = 0;
  let afterPictograph = false;
  for (const character of text) {
    const next = index + character.length;
    const hidden = HIDDEN_CHARACTER.test(character)
      || isLoneSurrogate(character)
      || (character === '[' && opensLabelShape(text, next))
      || (character === JOINER && !(afterPictograph && PICTOGRAPH.test(nextCodePoint(text, next))));
    shown.push(hidden ? codePointLabel(character) : character);
    afterPictograph = PICTOGRAPH.test(character) || (afterPictograph && PICTOGRAPH_MODIFIER.test(character));
    index = next;
  }
  return shown.join('');
};
