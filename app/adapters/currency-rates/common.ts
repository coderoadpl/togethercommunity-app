import { createHash } from 'node:crypto';

import type { Rational } from '#core/domain/currency-conversion.js';
import type { RateProviderError } from '#core/server/currency-rate-port.js';

export const MAX_RATE_RESPONSE_BYTES = 65_536;
export const MAX_RATE_ROWS = 100;

export class RateResponseTooLarge extends Error {}

export interface RateProviderHttpResponse {
  status: number;
  bytes(): Promise<Uint8Array>;
}

export type RateProviderFetch = (input: string, init?: {
  headers?: Record<string, string>;
  signal?: AbortSignal;
  redirect?: 'error';
}) => Promise<RateProviderHttpResponse>;

const readResponseBytes = async (response: Response): Promise<Uint8Array> => {
  if (response.body === null) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > MAX_RATE_RESPONSE_BYTES) {
        await reader.cancel();
        throw new RateResponseTooLarge('Rate response is too large');
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};

export const defaultRateProviderFetch: RateProviderFetch = async (input, init) => {
  const response = await fetch(input, {
    ...init,
    redirect: 'error',
    signal: init?.signal === undefined
      ? AbortSignal.timeout(10_000)
      : AbortSignal.any([init.signal, AbortSignal.timeout(10_000)]),
  });
  return { status: response.status, bytes: () => readResponseBytes(response) };
};

export const fetchedBodyHash = (body: Uint8Array): string => createHash('sha256').update(body).digest('hex');

export const decodeRateResponse = (body: Uint8Array): string => new TextDecoder('utf-8', { fatal: true }).decode(body);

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
  if (match === null || value.length > 101) throw new Error('Rate must be a bounded positive decimal');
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
