import { describe, expect, it } from 'vitest';

import { formatDateTimeWithUtc } from './format.js';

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
