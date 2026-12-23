const LOCALE_BY_LANGUAGE: Record<string, string> = { pl: 'pl-PL', en: 'en-GB' };

const localeFor = (language: string): string => LOCALE_BY_LANGUAGE[language] ?? language;

export const formatPrice = (priceCents: number, currency: string, language: string) =>
  new Intl.NumberFormat(localeFor(language), {
    style: 'currency',
    currency,
  }).format(priceCents / 100);

export const currencyFractionDigits = (currency: string): number => {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
};

export const formatMinorUnitsPrice = (amountMinor: number, currency: string, language: string) =>
  new Intl.NumberFormat(localeFor(language), { style: 'currency', currency }).format(amountMinor / 10 ** currencyFractionDigits(currency));

export const formatMinorUnitsDecimal = (amountMinor: number, currency: string, language: string) => {
  const digits = currencyFractionDigits(currency);
  return new Intl.NumberFormat(localeFor(language), { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false }).format(amountMinor / 10 ** digits);
};

export const formatOfferPrice = (
  priceCents: number,
  currency: string,
  language: string,
  freeLabel: string,
): string => (priceCents === 0 ? freeLabel : formatPrice(priceCents, currency, language));

export type OfferPriceTerms = {
  kind: 'one_time' | 'recurring';
  interval: 'day' | 'week' | 'month' | 'year' | null;
  amountCents: number;
  currency: string;
};

type PriceTermFormatter = (params: { price: string }) => string;

export type OfferPriceTermLabels = {
  free: string;
  oneTime: PriceTermFormatter;
  monthly: PriceTermFormatter;
  yearly: PriceTermFormatter;
};

export const formatOfferPriceTerms = (
  price: OfferPriceTerms,
  language: string,
  labels: OfferPriceTermLabels,
): string => {
  const formatted = formatOfferPrice(price.amountCents, price.currency, language, labels.free);
  if (price.amountCents === 0) return formatted;
  if (price.kind === 'recurring' && price.interval === 'month') return labels.monthly({ price: formatted });
  if (price.kind === 'recurring' && price.interval === 'year') return labels.yearly({ price: formatted });
  return labels.oneTime({ price: formatted });
};

export const formatNumber = (value: number, language: string): string =>
  new Intl.NumberFormat(localeFor(language), { maximumFractionDigits: 20 }).format(value);

export const formatMonth = (value: string, language: string, timeZone?: string): string =>
  new Intl.DateTimeFormat(localeFor(language), { month: 'long', year: 'numeric', timeZone }).format(new Date(value));

export const formatDate = (value: string, language: string, timeZone?: string): string =>
  new Intl.DateTimeFormat(localeFor(language), { dateStyle: 'medium', timeZone }).format(new Date(value));

export const formatLongDate = (value: string, language: string, timeZone?: string): string =>
  new Intl.DateTimeFormat(localeFor(language), { dateStyle: 'full', timeZone }).format(new Date(value));

export const formatTime = (value: string, language: string, timeZone?: string): string =>
  new Intl.DateTimeFormat(localeFor(language), { timeStyle: 'short', timeZone }).format(new Date(value));

export const formatDateTime = (value: string, language: string, timeZone?: string): string =>
  new Intl.DateTimeFormat(localeFor(language), { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(value));

const zonedDateTime = (value: string, language: string, timeZone: string): string =>
  new Intl.DateTimeFormat(localeFor(language), {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone,
  }).format(new Date(value));

const utcOffset = (value: string, timeZone: string): string => {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(new Date(value)).find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
  return name === 'GMT' ? 'UTC+00:00' : name.replace('GMT', 'UTC');
};

export const formatDateTimeWithUtc = (value: string, language: string, timeZone?: string): string => {
  const zone = timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const utc = `${zonedDateTime(value, language, 'UTC')} UTC`;
  if (zone === 'UTC') return utc;
  return `${zonedDateTime(value, language, zone)} (${zone}, ${utcOffset(value, zone)}; ${utc})`;
};

export const formatHundredths = (amountMinor: number, language: string): string =>
  new Intl.NumberFormat(localeFor(language), { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }).format(amountMinor / 100);

export const formatDateTimeWithSeconds = (value: string, language: string): string =>
  new Intl.DateTimeFormat(localeFor(language), { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value));

export const formatFileSize = (bytes: number, language: string): string => {
  const units = [
    { threshold: 1024 * 1024 * 1024, divisor: 1024 * 1024 * 1024, label: 'GB' },
    { threshold: 1024 * 1024, divisor: 1024 * 1024, label: 'MB' },
    { threshold: 0, divisor: 1024, label: 'KB' },
  ];
  const unit = units.find((candidate) => bytes >= candidate.threshold) ?? units[2];
  if (unit === undefined) return `${String(bytes)} B`;
  const value = Math.max(1, bytes / unit.divisor);
  const formatted = new Intl.NumberFormat(localeFor(language), { maximumFractionDigits: 1 }).format(value);
  return `${formatted} ${unit.label}`;
};

const RELATIVE_STEPS: Array<{ limitMs: number; unitMs: number; unit: Intl.RelativeTimeFormatUnit }> = [
  { limitMs: 60_000, unitMs: 1_000, unit: 'second' },
  { limitMs: 3_600_000, unitMs: 60_000, unit: 'minute' },
  { limitMs: 86_400_000, unitMs: 3_600_000, unit: 'hour' },
  { limitMs: 30 * 86_400_000, unitMs: 86_400_000, unit: 'day' },
];

export const formatRelativeTime = (value: string, language: string, nowMs = Date.now()): string => {
  const diffMs = new Date(value).getTime() - nowMs;
  const step = RELATIVE_STEPS.find((candidate) => Math.abs(diffMs) < candidate.limitMs);
  if (step === undefined) return formatDate(value, language);
  return new Intl.RelativeTimeFormat(localeFor(language), { numeric: 'auto' }).format(
    Math.trunc(diffMs / step.unitMs),
    step.unit,
  );
};

export const formatElapsedTime = (value: string, language: string, nowMs = Date.now()): string =>
  formatRelativeTime(value, language, Math.max(nowMs, new Date(value).getTime()));
