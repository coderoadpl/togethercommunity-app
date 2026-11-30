const HIDDEN_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu;

const codePointLabel = (character: string): string =>
  `[U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`;

// A stored value written before the proposal name rule existed can hold line breaks, control or bidirectional
// formatting characters; the review shows each as a visible label so that what the owner reads is what is stored.
export const visibleUntrustedText = (text: string): string => text.replaceAll(HIDDEN_CHARACTERS, codePointLabel);
