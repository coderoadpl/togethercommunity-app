import { createHash } from 'node:crypto';

import type { Rational } from '#core/domain/currency-conversion.js';
import type { RateProviderError } from '#core/server/currency-rate-port.js';

export interface RateProviderHttpResponse {
  status: number;
  text(): Promise<string>;
}

export type RateProviderFetch = (input: string, init?: { headers?: Record<string, string> }) => Promise<RateProviderHttpResponse>;

export const defaultRateProviderFetch: RateProviderFetch = (input, init) => fetch(input, init);

export const fetchedBodyHash = (body: string): string => createHash('sha256').update(body).digest('hex');

export const transportFailure = (cause: unknown): RateProviderError => ({
  kind: 'transport_failure',
  message: cause instanceof Error ? cause.message : String(cause),
});

export const malformedPublication = (cause: unknown): RateProviderError => ({
  kind: 'malformed_publication',
  message: cause instanceof Error ? cause.message : String(cause),
});

export const decimalToRational = (value: string): Rational => {
  const match = /^(?<whole>\d+)(?:\.(?<fraction>\d+))?$/.exec(value);
  if (match === null || value.length > 101) throw new Error('Rate must be a positive decimal');
  const whole = match.groups?.whole;
  const fraction = match.groups?.fraction ?? '';
  if (whole === undefined || BigInt(`${whole}${fraction}`) <= 0n) throw new Error('Rate must be positive');
  const denominator = 10n ** BigInt(fraction.length);
  const numerator = BigInt(`${whole}${fraction}`);
  let left = numerator;
  let right = denominator;
  while (right !== 0n) [left, right] = [right, left % right];
  return { numerator: numerator / left, denominator: denominator / left };
};

export const isCalendarDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const localDate = (value: string): string | null => {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || !isCalendarDate(value.slice(0, 10))
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Warsaw',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(timestamp));
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  return year === undefined || month === undefined || day === undefined ? null : `${year}-${month}-${day}`;
};

export const effectiveDateNotAfterFetchDay = (effectiveDate: string, fetchedAt: string): boolean => {
  const fetchDate = localDate(fetchedAt);
  return isCalendarDate(effectiveDate) && fetchDate !== null && effectiveDate <= fetchDate;
};
