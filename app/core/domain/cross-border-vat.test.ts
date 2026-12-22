import { describe, expect, it } from 'vitest';

import {
  decideLineVat,
  decideOrderVat,
  evaluateLocationEvidence,
  OSS_THRESHOLD_PLN_CENTS,
  ossThresholdExceeded,
  splitGrossByTreatment,
  supplyKindOf,
  vatPrefixForCountry,
  type LineDecisionInput,
} from './cross-border-vat.js';
import { basisPointsPercent, destinationStandardRate, DESTINATION_STANDARD_RATES } from './destination-vat-rates.js';

const standard = { kind: 'rate', percent: 23 } as const;
const reduced = { kind: 'rate', percent: 8 } as const;

const base: LineDecisionInput = {
  buyerCountry: 'DE',
  viesStatus: 'not_given',
  supplyKind: 'electronic_service',
  productVat: standard,
  destinationTaxation: false,
  vatUeRegistered: true,
};

describe('cross-border VAT decision table', () => {
  it.each([
    ['D1', { buyerCountry: 'PL', viesStatus: 'valid', supplyKind: 'goods' }, { kind: 'domestic', vat: standard, procedure: null }, []],
    ['E1', {}, { kind: 'domestic', vat: standard, procedure: 'WSTO_EE' }, []],
    ['E2', { destinationTaxation: true }, { kind: 'oss', country: 'DE', basisPoints: 1900 }, []],
    ['E3', { supplyKind: 'goods', buyerCountry: 'FR' }, { kind: 'domestic', vat: standard, procedure: 'WSTO_EE' }, []],
    ['E4', { supplyKind: 'goods', buyerCountry: 'FR', destinationTaxation: true }, { kind: 'oss', country: 'FR', basisPoints: 2000 }, []],
    ['E5', { supplyKind: 'virtual_education', buyerCountry: 'FI' }, { kind: 'oss', country: 'FI', basisPoints: 2550 }, []],
    ['B1', { viesStatus: 'valid' }, { kind: 'reverse_charge' }, []],
    ['B2', { viesStatus: 'valid', supplyKind: 'goods' }, { kind: 'wdt' }, ['wdt_transport_evidence_required']],
    ['B3', { viesStatus: 'valid', supplyKind: 'goods', vatUeRegistered: false }, { kind: 'domestic', vat: standard, procedure: null }, []],
    ['B4', { viesStatus: 'invalid' }, { kind: 'domestic', vat: standard, procedure: 'WSTO_EE' }, []],
    ['B5', { viesStatus: 'unavailable', supplyKind: 'goods' }, { kind: 'domestic', vat: standard, procedure: 'WSTO_EE' }, ['vies_unavailable']],
    ['N1', { buyerCountry: 'US', viesStatus: 'valid' }, { kind: 'outside_scope' }, []],
    ['N2', { buyerCountry: 'GB', supplyKind: 'goods' }, { kind: 'export' }, ['export_evidence_required']],
  ] as const)('row %s', (row, overrides, treatment, flags) => {
    const decision = decideLineVat({ ...base, ...overrides });
    expect(decision).toEqual({
      ok: true,
      row,
      treatment,
      flags,
      countsTowardThreshold: row === 'E1' || row === 'E2' || row === 'E3' || row === 'E4' || row === 'B4' || row === 'B5',
    });
  });

  it('treats a business with an invalid VAT id above the threshold as a destination-taxed consumer', () => {
    expect(decideLineVat({ ...base, viesStatus: 'invalid', destinationTaxation: true })).toMatchObject({
      ok: true, row: 'B4', treatment: { kind: 'oss', country: 'DE', basisPoints: 1900 },
    });
  });

  it('blocks destination taxation of a reduced-rate product', () => {
    expect(decideLineVat({ ...base, productVat: reduced, destinationTaxation: true }))
      .toEqual({ ok: false, reason: 'destination_rate_missing', country: 'DE' });
  });

  it('blocks destination taxation of an exempt product', () => {
    expect(decideLineVat({
      ...base,
      supplyKind: 'virtual_education',
      productVat: { kind: 'exempt', basisKind: 'art_43_1', basis: 'art. 43 ust. 1 pkt 26' },
    })).toEqual({ ok: false, reason: 'destination_rate_missing', country: 'DE' });
  });

  it('maps product types to supply kinds', () => {
    expect(supplyKindOf('course', 'electronic_service')).toBe('electronic_service');
    expect(supplyKindOf('course', 'virtual_education')).toBe('virtual_education');
    expect(supplyKindOf('membership', 'virtual_education')).toBe('electronic_service');
    expect(supplyKindOf('digital_download', 'virtual_education')).toBe('electronic_service');
    expect(supplyKindOf('physical', 'electronic_service')).toBe('goods');
    expect(supplyKindOf('shipping', 'electronic_service')).toBe('goods');
  });

  it('uses EL as the VAT prefix for Greece', () => {
    expect(vatPrefixForCountry('GR')).toBe('EL');
    expect(vatPrefixForCountry('DE')).toBe('DE');
  });
});

describe('destination rates', () => {
  it('covers every member state except Poland', () => {
    expect(DESTINATION_STANDARD_RATES).toHaveLength(26);
    expect(destinationStandardRate('PL')).toBeNull();
    expect(destinationStandardRate('XX')).toBeNull();
  });

  it('prints fractional rates for FA(3)', () => {
    expect(basisPointsPercent(2550)).toBe('25.5');
    expect(basisPointsPercent(1900)).toBe('19');
    expect(basisPointsPercent(825)).toBe('8.25');
  });
});

describe('OSS threshold', () => {
  it('is exceeded only above 42 000 PLN', () => {
    expect(OSS_THRESHOLD_PLN_CENTS).toBe(4_200_000);
    expect(ossThresholdExceeded({ previousYearNetPlnCents: 0, currentYearNetPlnCents: 4_100_000, saleNetPlnCents: 100_000 })).toBe(false);
    expect(ossThresholdExceeded({ previousYearNetPlnCents: 0, currentYearNetPlnCents: 4_100_000, saleNetPlnCents: 100_001 })).toBe(true);
    expect(ossThresholdExceeded({ previousYearNetPlnCents: 4_200_001, currentYearNetPlnCents: 0, saleNetPlnCents: 1 })).toBe(true);
    expect(ossThresholdExceeded({ previousYearNetPlnCents: 4_200_000, currentYearNetPlnCents: 0, saleNetPlnCents: 1 })).toBe(false);
  });

  const order = (over: Partial<Parameters<typeof decideOrderVat>[0]> = {}) => decideOrderVat({
    buyerCountry: 'DE',
    viesStatus: 'not_given',
    settings: { enabled: true, ossOptIn: false, courseSupplyClassification: 'electronic_service', vatUeRegistered: true },
    lines: [{ supplyKind: 'electronic_service', productVat: standard, grossCents: 12_300 }],
    previousYearNetPlnCents: 0,
    currentYearNetPlnCents: 0,
    toPlnCents: (cents) => cents,
    ...over,
  });

  it('keeps Polish VAT for the sale that reaches the threshold exactly', () => {
    expect(order({ currentYearNetPlnCents: 4_190_000 })).toMatchObject({
      ok: true,
      destinationTaxation: false,
      thresholdNetPlnCents: 10_000,
      lines: [{ row: 'E1', netCents: 10_000, vatCents: 2_300 }],
    });
  });

  it('taxes the crossing sale itself at destination', () => {
    expect(order({ currentYearNetPlnCents: 4_190_001 })).toMatchObject({
      ok: true,
      destinationTaxation: true,
      thresholdNetPlnCents: 10_336,
      lines: [{ row: 'E2', treatment: { kind: 'oss', country: 'DE', basisPoints: 1900 }, netCents: 10_336, vatCents: 1_964 }],
    });
  });

  it('keeps destination taxation through the whole year after a year above the threshold', () => {
    expect(order({ previousYearNetPlnCents: 4_200_001, currentYearNetPlnCents: 0 })).toMatchObject({ ok: true, destinationTaxation: true });
  });

  it('returns to Polish VAT after two years at or below the threshold', () => {
    expect(order({ previousYearNetPlnCents: 4_200_000, currentYearNetPlnCents: 0 })).toMatchObject({ ok: true, destinationTaxation: false });
  });

  it('applies destination taxation from the first sale after opting in', () => {
    expect(order({
      settings: { enabled: true, ossOptIn: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: true },
    })).toMatchObject({ ok: true, destinationTaxation: true, lines: [{ row: 'E2' }] });
  });

  it('converts the counted net value to PLN', () => {
    expect(order({ toPlnCents: (cents) => Math.round(cents * 42_512 / 10_000) })).toMatchObject({
      ok: true, thresholdNetPlnCents: 42_512,
    });
  });

  it('flags a foreign-currency sale whose PLN value could not be computed', () => {
    expect(order({ toPlnCents: null })).toMatchObject({ ok: true, thresholdNetPlnCents: null, flags: ['threshold_value_unconverted'] });
  });

  it('does not count business, domestic, non-EU or virtual-education sales', () => {
    expect(order({ viesStatus: 'valid' })).toMatchObject({ ok: true, thresholdNetPlnCents: 0 });
    expect(order({ buyerCountry: 'PL' })).toMatchObject({ ok: true, thresholdNetPlnCents: 0 });
    expect(order({ buyerCountry: 'US' })).toMatchObject({ ok: true, thresholdNetPlnCents: 0 });
    expect(order({ lines: [{ supplyKind: 'virtual_education', productVat: standard, grossCents: 12_300 }] }))
      .toMatchObject({ ok: true, thresholdNetPlnCents: 0, lines: [{ row: 'E5' }] });
  });

  it('splits a mixed order to an EU business per line', () => {
    const result = order({
      viesStatus: 'valid',
      lines: [
        { supplyKind: 'electronic_service', productVat: standard, grossCents: 10_000 },
        { supplyKind: 'goods', productVat: standard, grossCents: 5_000 },
      ],
    });
    expect(result).toMatchObject({
      ok: true,
      flags: ['wdt_transport_evidence_required'],
      lines: [
        { row: 'B1', netCents: 10_000, vatCents: 0 },
        { row: 'B2', netCents: 5_000, vatCents: 0 },
      ],
    });
  });

  it('rejects an order with a line that has no destination rate', () => {
    expect(order({
      currentYearNetPlnCents: 4_200_000,
      lines: [{ supplyKind: 'electronic_service', productVat: reduced, grossCents: 10_800 }],
    })).toEqual({ ok: false, reason: 'destination_rate_missing', country: 'DE' });
  });
});

describe('VAT split per treatment', () => {
  it('reuses the half-up rounding of the domestic split', () => {
    expect(splitGrossByTreatment(12_345, { kind: 'domestic', vat: standard, procedure: null })).toEqual({ netCents: 10_037, vatCents: 2_308 });
    expect(splitGrossByTreatment(12_345, { kind: 'oss', country: 'FI', basisPoints: 2550 })).toEqual({ netCents: 9_837, vatCents: 2_508 });
    expect(splitGrossByTreatment(12_345, { kind: 'wdt' })).toEqual({ netCents: 12_345, vatCents: 0 });
  });
});

describe('location evidence', () => {
  it('accepts two matching items', () => {
    expect(evaluateLocationEvidence({ billingCountry: 'DE', ipCountry: 'DE', paymentCountry: 'AT' })).toEqual({
      evidence: [{ kind: 'billing_address', country: 'DE' }, { kind: 'ip_address', country: 'DE' }],
      flags: [],
    });
  });

  it('falls back to the payment card country', () => {
    expect(evaluateLocationEvidence({ billingCountry: 'DE', ipCountry: null, paymentCountry: 'DE' }).flags).toEqual([]);
  });

  it('flags conflicting and incomplete evidence', () => {
    expect(evaluateLocationEvidence({ billingCountry: 'DE', ipCountry: 'FR', paymentCountry: null }).flags).toEqual(['location_evidence_conflict']);
    expect(evaluateLocationEvidence({ billingCountry: 'DE', ipCountry: null, paymentCountry: null }).flags).toEqual(['location_evidence_incomplete']);
  });
});
