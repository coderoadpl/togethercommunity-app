const MAX_HEADING_ID_LENGTH = 80;

const trimTrailingHyphens = (value: string): string => {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x2d) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
};

const normalizedCodeUnit = (code: number): string | null => {
  if (code === 0x0141 || code === 0x0142) return 'l';
  if (code >= 0x41 && code <= 0x5a) return String.fromCharCode(code + 32);
  if ((code >= 0x61 && code <= 0x7a) || (code >= 0x30 && code <= 0x39)) {
    return String.fromCharCode(code);
  }
  return null;
};

const headingIdBase = (text: string): string => {
  let result = '';
  let pendingSeparator = false;

  const appendCodeUnit = (code: number): boolean => {
    if (code >= 0x0300 && code <= 0x036f) return false;
    const next = normalizedCodeUnit(code);
    if (next === null) {
      if (result.length > 0) pendingSeparator = true;
      return false;
    }
    if (pendingSeparator) {
      if (result.length + 1 >= MAX_HEADING_ID_LENGTH) return true;
      result += '-';
      pendingSeparator = false;
    }
    result += next;
    return result.length === MAX_HEADING_ID_LENGTH;
  };

  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80 || code === 0x0141 || code === 0x0142 || (code >= 0x0300 && code <= 0x036f)) {
      if (appendCodeUnit(code)) break;
      continue;
    }
    const isSurrogatePair = code >= 0xd800 && code <= 0xdbff
      && index + 1 < text.length
      && text.charCodeAt(index + 1) >= 0xdc00
      && text.charCodeAt(index + 1) <= 0xdfff;
    const chunk = isSurrogatePair ? text.slice(index, index + 2) : text.charAt(index);
    if (isSurrogatePair) index += 1;
    const decomposed = chunk.normalize('NFD');
    let full = false;
    for (let partIndex = 0; partIndex < decomposed.length; partIndex += 1) {
      if (appendCodeUnit(decomposed.charCodeAt(partIndex))) {
        full = true;
        break;
      }
    }
    if (full) break;
  }

  return result === '' ? 'section' : result;
};

export const headingIds = (headings: readonly string[]): string[] => {
  const nextSuffix = new Map<string, number>();
  const used = new Set<string>();
  return headings.map((heading) => {
    const base = headingIdBase(heading);
    if (!used.has(base)) {
      used.add(base);
      return base;
    }
    let suffixNumber = nextSuffix.get(base) ?? 2;
    let candidate = '';
    do {
      const suffix = `-${String(suffixNumber)}`;
      candidate = `${trimTrailingHyphens(base.slice(0, MAX_HEADING_ID_LENGTH - suffix.length))}${suffix}`;
      suffixNumber += 1;
    } while (used.has(candidate));
    nextSuffix.set(base, suffixNumber);
    used.add(candidate);
    return candidate;
  });
};
