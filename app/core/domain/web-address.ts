export const parsedUrl = (value: string, base?: string): URL | null => {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
};

export const webAddress = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const url = parsedUrl(value);
  return url !== null && ['http:', 'https:'].includes(url.protocol) ? url.toString() : null;
};
