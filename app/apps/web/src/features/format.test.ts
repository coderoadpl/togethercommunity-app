import { describe, expect, it } from 'vitest';

import { formatDateTime, formatDateTimeWithUtc, formatElapsedTime, formatFileSize, formatOfferPrice, formatOfferPriceTerms, formatPrice } from '../lib/format.js';

describe('formatDateTime', () => {
  it('uses an explicit time zone across daylight saving changes', () => {
    expect(formatDateTime('2026-10-13T18:38:00.000Z', 'en', 'Europe/Warsaw')).toBe('13 Oct 2026, 20:38');
    expect(formatDateTime('2026-12-13T18:38:00.000Z', 'en', 'Europe/Warsaw')).toBe('13 Dec 2026, 19:38');
  });

  it('keeps the runtime time zone when none is supplied', () => {
    const value = '2026-10-13T18:38:00.000Z';
    const expected = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
    expect(formatDateTime(value, 'en')).toBe(expected);
  });
});

describe('formatPrice', () => {
  it('formats prices from the app language rather than the browser locale', () => {
    expect(formatPrice(39_900, 'PLN', 'en')).toBe('PLN\u00a0399.00');
    expect(formatPrice(0, 'PLN', 'en')).toBe('PLN\u00a00.00');
  });
});

describe('formatOfferPrice', () => {
  it('labels a zero amount as free and formats every other amount', () => {
    expect(formatOfferPrice(0, 'EUR', 'en', 'Free')).toBe('Free');
    expect(formatOfferPrice(39_900, 'PLN', 'en', 'Free')).toBe('PLN\u00a0399.00');
  });
});

describe('formatOfferPriceTerms', () => {
  const labels = {
    free: 'Free',
    oneTime: ({ price }: { price: string }) => `${price} one-off`,
    monthly: ({ price }: { price: string }) => `${price} / month`,
    yearly: ({ price }: { price: string }) => `${price} / year`,
  };

  it('adds the billing cadence from the price row', () => {
    expect(
      formatOfferPriceTerms({ kind: 'one_time', interval: null, amountCents: 19_900, currency: 'PLN' }, 'en', labels),
    ).toBe('PLN\u00a0199.00 one-off');
    expect(
      formatOfferPriceTerms({ kind: 'recurring', interval: 'month', amountCents: 4_900, currency: 'PLN' }, 'en', labels),
    ).toBe('PLN\u00a049.00 / month');
    expect(
      formatOfferPriceTerms({ kind: 'recurring', interval: 'year', amountCents: 49_900, currency: 'PLN' }, 'en', labels),
    ).toBe('PLN\u00a0499.00 / year');
  });

  it('does not wrap free offers in cadence copy', () => {
    expect(
      formatOfferPriceTerms({ kind: 'recurring', interval: 'month', amountCents: 0, currency: 'PLN' }, 'en', labels),
    ).toBe('Free');
    expect(
      formatOfferPriceTerms({ kind: 'one_time', interval: null, amountCents: 0, currency: 'PLN' }, 'en', labels),
    ).toBe('Free');
  });
});

describe('formatFileSize', () => {
  it('promotes large files to localized MB and GB values', () => {
    expect(formatFileSize(2.4 * 1024 * 1024, 'en')).toBe('2.4 MB');
    expect(formatFileSize(1024 * 1024 * 1024, 'en')).toBe('1 GB');
  });
});

describe('an instant with its zone, offset and UTC', () => {
  it.each(['en', 'pl'])('names the zone and its winter offset beside UTC (%s)', (language) => {
    expect(formatDateTimeWithUtc('2030-01-01T08:00:00.000Z', language, 'Europe/Warsaw')).toMatch(/09:00 \(Europe\/Warsaw, UTC\+01:00; .*08:00 UTC\)$/u);
  });

  it.each(['en', 'pl'])('names the zone and its summer offset beside UTC (%s)', (language) => {
    expect(formatDateTimeWithUtc('2030-07-01T08:00:00.000Z', language, 'Europe/Warsaw')).toMatch(/10:00 \(Europe\/Warsaw, UTC\+02:00; .*08:00 UTC\)$/u);
  });

  it('tells the repeated local hour of an autumn clock change apart by its offset', () => {
    const first = formatDateTimeWithUtc('2030-10-27T00:30:00.000Z', 'en', 'Europe/Warsaw');
    const second = formatDateTimeWithUtc('2030-10-27T01:30:00.000Z', 'en', 'Europe/Warsaw');
    expect(first).toMatch(/02:30 \(Europe\/Warsaw, UTC\+02:00; .*00:30 UTC\)$/u);
    expect(second).toMatch(/02:30 \(Europe\/Warsaw, UTC\+01:00; .*01:30 UTC\)$/u);
  });

  it('names a zone west of UTC with its negative offset', () => {
    expect(formatDateTimeWithUtc('2030-01-01T08:00:00.000Z', 'en', 'America/New_York')).toMatch(/03:00 \(America\/New_York, UTC-05:00; .*08:00 UTC\)$/u);
  });

  it.each(['en', 'pl'])('shows UTC once when the viewer is in UTC (%s)', (language) => {
    const shown = formatDateTimeWithUtc('2030-01-01T08:00:00.000Z', language, 'UTC');
    expect(shown).toMatch(/08:00 UTC$/u);
    expect(shown).not.toContain('(');
  });
});

describe('formatElapsedTime', () => {
  const nowMs = Date.parse('2026-07-01T12:00:00.000Z');

  it('reads a past instant relative to now', () => {
    expect(formatElapsedTime('2026-06-29T12:00:00.000Z', 'en', nowMs)).toBe('2 days ago');
  });

  it('never reads an instant ahead of the local clock as future time', () => {
    expect(formatElapsedTime('2026-07-01T12:00:45.000Z', 'en', nowMs)).toBe('now');
    expect(formatElapsedTime('2026-07-01T12:00:45.000Z', 'pl', nowMs)).toBe('teraz');
  });
});
