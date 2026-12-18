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

export const isCalendarDate = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`));
