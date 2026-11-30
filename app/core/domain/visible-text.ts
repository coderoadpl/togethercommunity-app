// The bundler's transform fails on a regular expression literal holding these escapes.
const HIDDEN_CHARACTERS = new RegExp(
  [
    String.raw`[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u180e\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]`,
    String.raw`[\ud800-\udfff]`,
    String.raw`\[(?=U\+[0-9A-Fa-f]+\])`,
    String.raw`(?<!\p{Extended_Pictographic}[\p{Emoji_Modifier}\ufe0f]*)\u200d`,
    String.raw`\u200d(?!\p{Extended_Pictographic})`,
  ].join('|'),
  'gu',
);

const codePointLabel = (character: string): string =>
  `[U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`;

// The bracket of a literal text shaped like a label is labelled too, so a label always stands for one hidden
// character; a zero width joiner between two pictographs stays, so an emoji sequence prints as itself.
export const visibleUntrustedText = (text: string): string => text.replaceAll(HIDDEN_CHARACTERS, codePointLabel);
