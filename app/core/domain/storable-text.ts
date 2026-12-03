const UNPAIRED_SURROGATE = /[\uD800-\uDFFF]/u;

export const storableText = (value: string): boolean => !value.includes('\u0000') && !UNPAIRED_SURROGATE.test(value);
