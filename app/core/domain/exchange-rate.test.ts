import { describe, expect, it } from 'vitest';

import { parseScaledRate, rateLookupWindow, toPlnCents, wdtTaxPointDate } from './exchange-rate.js';

describe('exchange rate', () => {
  it('parses NBP mid rates into ten-thousandths', () => {
    expect(parseScaledRate('4.2512')).toBe(42_512);
    expect(parseScaledRate('5.29')).toBe(52_900);
    expect(parseScaledRate('4.25123')).toBeNull();
    expect(parseScaledRate('0.0000')).toBeNull();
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

  it('caps the WDT tax point at the 15th of the following month', () => {
    expect(wdtTaxPointDate('2026-12-20', '2026-12-28')).toBe('2026-12-28');
    expect(wdtTaxPointDate('2026-12-20', '2027-01-20')).toBe('2027-01-15');
    expect(wdtTaxPointDate('2026-11-03', '2026-12-15')).toBe('2026-12-15');
  });
});
