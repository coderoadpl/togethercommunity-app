import { describe, expect, it } from 'vitest';

import { parseScaledRate, rateLookupWindow, toPlnCents } from './exchange-rate.js';

describe('exchange rate', () => {
  it('parses NBP mid rates into ten-thousandths', () => {
    expect(parseScaledRate('4.2512')).toBe(42_512);
    expect(parseScaledRate('5.29')).toBe(52_900);
    expect(parseScaledRate('4.25123')).toBeNull();
    expect(parseScaledRate('0.0000')).toBeNull();
  });

  it('parses a whole-number mid rate', () => {
    expect(parseScaledRate('4')).toBe(40_000);
    expect(parseScaledRate('9999')).toBe(99_990_000);
  });

  it.each(['', '0', '4.', '.5', '-4', '+4', '4,5', '1e2', '12345', '4.25.1'])('refuses %j as a mid rate', (value) => {
    expect(parseScaledRate(value)).toBeNull();
  });

  it('converts VAT to PLN rounding half up to the grosz', () => {
    expect(toPlnCents(1_964, 42_512)).toBe(8_349);
    expect(toPlnCents(2, 42_500)).toBe(9);
    expect(toPlnCents(-2, 42_500)).toBe(-9);
    expect(toPlnCents(0, 42_512)).toBe(0);
  });

  it('looks up the days before the tax point', () => {
    expect(rateLookupWindow('2026-12-21')).toEqual({ from: '2026-12-11', to: '2026-12-20' });
    expect(rateLookupWindow('2027-01-01')).toEqual({ from: '2026-12-22', to: '2026-12-31' });
  });
});
