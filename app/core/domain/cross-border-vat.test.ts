import { describe, expect, it } from 'vitest';

import {
  decideLineVat,
  decideOrderVat,
  EU_MEMBER_STATES,
  evaluateLocationEvidence,
  LEGAL_BASIS_BY_ROW,
  OSS_THRESHOLD_PLN_CENTS,
  ossThresholdExceeded,
  orderVatDecisionIsDomestic,
  splitGrossByTreatment,
  supplyKindOf,
  vatPrefixForCountry,
  viesNameMatchesBuyer,
  type LineDecisionInput,
  type OrderDecisionInput,
  type ViesConsultation,
} from './cross-border-vat.js';
import { destinationChoiceBindingEnds } from './cross-border-settings.js';
import { basisPointsPercent, destinationStandardRate, DESTINATION_STANDARD_RATES } from './destination-vat-rates.js';

const standard = { kind: 'rate', percent: 23 } as const;
const reduced = { kind: 'rate', percent: 8 } as const;

const base: LineDecisionInput = {
  placeCountry: 'DE',
  business: false,
  invalidVatNumber: false,
  supplyKind: 'electronic_service',
  productVat: standard,
  destinationTaxation: false,
  vatUeRegistered: true,
  ossRegistered: true,
};

describe('cross-border VAT decision table', () => {
  it.each([
    ['D1', { placeCountry: 'PL', business: true, supplyKind: 'goods' }, { kind: 'domestic', vat: standard, procedure: null }, []],
    ['E1', {}, { kind: 'domestic', vat: standard, procedure: 'WSTO_EE' }, []],
    ['E2', { destinationTaxation: true }, { kind: 'oss', country: 'DE', basisPoints: 1900 }, []],
    ['E3', { supplyKind: 'goods', placeCountry: 'FR' }, { kind: 'domestic', vat: standard, procedure: 'WSTO_EE' }, []],
    ['E4', { supplyKind: 'goods', placeCountry: 'FR', destinationTaxation: true }, { kind: 'oss', country: 'FR', basisPoints: 2000 }, []],
    ['E5', { supplyKind: 'virtual_education', placeCountry: 'FI' }, { kind: 'oss', country: 'FI', basisPoints: 2550 }, []],
    ['B1', { business: true }, { kind: 'reverse_charge' }, []],
    ['B3', { business: true, supplyKind: 'goods', vatUeRegistered: false }, { kind: 'domestic', vat: standard, procedure: null }, []],
    ['B4', { invalidVatNumber: true }, { kind: 'domestic', vat: standard, procedure: 'WSTO_EE' }, []],
    ['N1', { placeCountry: 'US', business: true }, { kind: 'outside_scope' }, []],
    ['N2', { placeCountry: 'GB', supplyKind: 'goods' }, { kind: 'export' }, ['export_evidence_required']],
  ] as const)('row %s', (row, overrides, treatment, flags) => {
    expect(decideLineVat({ ...base, ...overrides })).toEqual({ ok: true, row, treatment, flags });
  });

  it('sends an intra-Community supply of goods to manual handling', () => {
    expect(decideLineVat({ ...base, business: true, supplyKind: 'goods' }))
      .toEqual({ ok: false, reason: 'intra_community_supply', country: 'DE' });
  });

  it('treats a business with an invalid VAT id above the threshold as a destination-taxed consumer', () => {
    expect(decideLineVat({ ...base, invalidVatNumber: true, destinationTaxation: true })).toMatchObject({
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

  it('blocks destination taxation without an OSS registration', () => {
    expect(decideLineVat({ ...base, destinationTaxation: true, ossRegistered: false }))
      .toEqual({ ok: false, reason: 'oss_registration_missing', country: 'DE' });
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

  it('cites point 3 of art. 42 ust. 1 for a domestic supply to a business', () => {
    expect(LEGAL_BASIS_BY_ROW.B3).toContain('art. 42 ust. 1 pkt 3');
  });
});

describe('destination rates', () => {
  it('covers exactly the member states other than Poland', () => {
    expect(DESTINATION_STANDARD_RATES.map((rate) => rate.country).toSorted())
      .toEqual(EU_MEMBER_STATES.filter((country) => country !== 'PL').toSorted());
    expect(destinationStandardRate('PL')).toBeNull();
    expect(destinationStandardRate('XX')).toBeNull();
  });

  it('prints fractional rates for FA(3)', () => {
    expect(basisPointsPercent(2550)).toBe('25.5');
    expect(basisPointsPercent(1900)).toBe('19');
    expect(basisPointsPercent(825)).toBe('8.25');
  });
});

const noVies: ViesConsultation = { status: 'not_given', countryCode: null, vatNumber: null, name: null, requestIdentifier: null, requestDate: null, checkedAt: null };
const vies = (over: Partial<ViesConsultation>): ViesConsultation => ({
  ...noVies, countryCode: 'DE', vatNumber: '123456789', requestIdentifier: 'WAPIAAAA', requestDate: '2026-03-01+01:00', checkedAt: '2026-03-01T10:00:00.000Z', ...over,
});

const order = (over: Partial<OrderDecisionInput> = {}) => decideOrderVat({
  buyerCountry: 'DE',
  deliveryCountry: null,
  buyerName: 'Example GmbH',
  vies: noVies,
  cardCountry: 'DE',
  linesKnown: true,
  taxPointClear: true,
  sellerVatExempt: false,
  settings: { enabled: true, destinationTaxationChosen: false, ossRegistered: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: true },
  lines: [{ supplyKind: 'electronic_service', productVat: standard, grossCents: 12_300 }],
  threshold: { currentYearNetPlnCents: 0, previousYearNetPlnCents: 0, currentYearExceeded: false, previousYearExceeded: false, pendingOrders: 0, laterFinalSalesReachPlnCents: null },
  plnRateScaled: null,
  ...over,
});

const threshold = (over: Partial<OrderDecisionInput['threshold']>): OrderDecisionInput['threshold'] => ({
  currentYearNetPlnCents: 0, previousYearNetPlnCents: 0, currentYearExceeded: false, previousYearExceeded: false, pendingOrders: 0, laterFinalSalesReachPlnCents: null, ...over,
});

describe('OSS threshold', () => {
  it('is exceeded only above 42 000 PLN', () => {
    expect(OSS_THRESHOLD_PLN_CENTS).toBe(4_200_000);
    const state = { previousYearExceeded: false, currentYearExceeded: false, previousYearNetPlnCents: 0 };
    expect(ossThresholdExceeded({ ...state, currentYearNetPlnCents: 4_200_000 })).toBe(false);
    expect(ossThresholdExceeded({ ...state, currentYearNetPlnCents: 4_200_001 })).toBe(true);
    expect(ossThresholdExceeded({ ...state, currentYearNetPlnCents: 0, previousYearExceeded: true })).toBe(true);
  });

  it('keeps Polish VAT for the sale that reaches the threshold exactly', () => {
    expect(order({ threshold: threshold({ currentYearNetPlnCents: 4_190_000 }) })).toMatchObject({
      status: 'decided',
      destinationTaxation: false,
      thresholdExceeded: false,
      thresholdNetPlnCents: 10_000,
      lines: [{ row: 'E1', netCents: 10_000, vatCents: 2_300 }],
    });
  });

  it('taxes the crossing sale itself at destination and counts it at the Polish rate', () => {
    expect(order({ threshold: threshold({ currentYearNetPlnCents: 4_190_001 }) })).toMatchObject({
      status: 'decided',
      destinationTaxation: true,
      thresholdExceeded: true,
      thresholdNetPlnCents: 10_000,
      lines: [{ row: 'E2', treatment: { kind: 'oss', country: 'DE', basisPoints: 1900 }, netCents: 10_336, vatCents: 1_964 }],
    });
  });

  it('sends a sale decided after a later sale to manual handling only when counting it would change that later decision', () => {
    const decidedFirst = (reach: number, before: number) => order({ threshold: threshold({ currentYearNetPlnCents: before, laterFinalSalesReachPlnCents: reach }) });
    expect(decidedFirst(4_190_000, 0)).toMatchObject({ status: 'decided', manualReasons: [] });
    expect(decidedFirst(4_190_001, 0)).toMatchObject({ status: 'manual', thresholdNetPlnCents: 10_000, manualReasons: [{ reason: 'later_sale_decided_first' }] });
    expect(decidedFirst(0, 4_190_001)).toMatchObject({ status: 'manual', thresholdExceeded: true, manualReasons: [{ reason: 'later_sale_decided_first' }] });
    expect(order({ threshold: threshold({ currentYearNetPlnCents: 4_190_001 }) })).toMatchObject({ status: 'decided', manualReasons: [] });
  });

  it('keeps destination taxation for the rest of the year after the crossing', () => {
    expect(order({ threshold: threshold({ currentYearExceeded: true }) })).toMatchObject({ destinationTaxation: true, thresholdExceeded: true });
  });

  it('keeps destination taxation through the whole year after a year above the threshold', () => {
    expect(order({ threshold: threshold({ previousYearExceeded: true }) })).toMatchObject({ destinationTaxation: true, thresholdExceeded: false });
    expect(order({ threshold: threshold({ previousYearNetPlnCents: 4_200_001 }) })).toMatchObject({ destinationTaxation: true });
  });

  it('returns to Polish VAT after two years at or below the threshold', () => {
    expect(order({ threshold: threshold({ previousYearNetPlnCents: 4_200_000 }) })).toMatchObject({ destinationTaxation: false });
  });

  it('applies destination taxation from the first sale after choosing it', () => {
    expect(order({
      settings: { enabled: true, destinationTaxationChosen: true, ossRegistered: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: true },
    })).toMatchObject({ status: 'decided', destinationTaxation: true, lines: [{ row: 'E2' }] });
  });

  it('converts the counted net value to PLN', () => {
    expect(order({ plnRateScaled: 42_512 })).toMatchObject({ thresholdNetPlnCents: 42_512 });
  });

  it('waits for pending sales before deciding a sale that counts toward an open threshold', () => {
    expect(order({ threshold: threshold({ pendingOrders: 1 }) })).toEqual({ status: 'blocked' });
    expect(order({ threshold: threshold({ pendingOrders: 1, previousYearExceeded: true }) })).toEqual({ status: 'blocked' });
    expect(order({ buyerCountry: 'US', cardCountry: 'US', threshold: threshold({ pendingOrders: 1 }) })).toMatchObject({ status: 'decided' });
  });

  it('does not count business, domestic, non-EU or virtual-education sales', () => {
    expect(order({ vies: vies({ status: 'valid', name: 'EXAMPLE GMBH' }) })).toMatchObject({ status: 'decided', thresholdNetPlnCents: 0 });
    expect(order({ buyerCountry: 'PL', cardCountry: 'PL' })).toMatchObject({ status: 'decided', thresholdNetPlnCents: 0 });
    expect(order({ buyerCountry: 'US', cardCountry: 'US' })).toMatchObject({ status: 'decided', thresholdNetPlnCents: 0 });
    expect(order({ lines: [{ supplyKind: 'virtual_education', productVat: standard, grossCents: 12_300 }] }))
      .toMatchObject({ status: 'decided', thresholdNetPlnCents: 0, lines: [{ row: 'E5' }] });
  });

  it('keeps a manual sale in the threshold base', () => {
    expect(order({
      threshold: threshold({ currentYearNetPlnCents: 4_200_000 }),
      lines: [{ supplyKind: 'electronic_service', productVat: reduced, grossCents: 10_800 }],
    })).toEqual(expect.objectContaining({
      status: 'manual',
      lines: null,
      thresholdNetPlnCents: 10_000,
      thresholdExceeded: true,
      manualReasons: [{ reason: 'destination_rate_missing', lineIndex: 0, country: 'DE' }],
    }));
  });
});

describe('place of supply', () => {
  const goods = [{ supplyKind: 'goods', productVat: standard, grossCents: 12_300 }] as const;

  it('decides goods by the delivery country, not the billing country', () => {
    expect(order({ buyerCountry: 'PL', deliveryCountry: 'FR', lines: goods })).toMatchObject({
      status: 'decided', thresholdNetPlnCents: 10_000, lines: [{ row: 'E3' }],
    });
    expect(order({ buyerCountry: 'DE', deliveryCountry: 'PL', lines: goods })).toMatchObject({ status: 'decided', lines: [{ row: 'D1' }] });
  });

  it('exports goods only to a delivery address outside the EU', () => {
    expect(order({ buyerCountry: 'US', deliveryCountry: 'DE', lines: goods })).toMatchObject({ lines: [{ row: 'E3' }] });
    expect(order({ buyerCountry: 'DE', deliveryCountry: 'US', lines: goods })).toMatchObject({
      lines: [{ row: 'N2' }], flags: ['export_evidence_required'],
    });
  });

  it('sends goods without a delivery country to manual handling', () => {
    expect(order({ lines: goods })).toMatchObject({
      status: 'manual', manualReasons: [{ reason: 'delivery_country_missing', lineIndex: 0, country: null }],
    });
  });

  it('sends goods for a business delivered to another country to manual handling', () => {
    expect(order({
      deliveryCountry: 'FR',
      vies: vies({ status: 'valid', name: 'Example GmbH' }),
      settings: { enabled: true, destinationTaxationChosen: false, ossRegistered: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: false },
      lines: goods,
    })).toMatchObject({ status: 'manual', manualReasons: [{ reason: 'delivery_country_mismatch', lineIndex: 0, country: 'FR' }] });
  });
});

describe('manual handling', () => {
  it.each([
    ['order_lines_missing', { linesKnown: false }],
    ['billing_country_missing', { buyerCountry: null }],
    ['seller_vat_exempt', { sellerVatExempt: true }],
    ['tax_point_unclear', { taxPointClear: false }],
    ['location_evidence_incomplete', { cardCountry: null }],
    ['location_evidence_conflict', { cardCountry: 'AT' }],
    ['vies_unavailable', { vies: vies({ status: 'unavailable' }) }],
    ['vies_requester_error', { vies: vies({ status: 'requester_error' }) }],
    ['vat_number_country_mismatch', { vies: vies({ status: 'country_mismatch', countryCode: 'FR' }) }],
    ['vat_number_not_tied_to_buyer', { vies: vies({ status: 'valid', name: 'Other Company GmbH' }) }],
  ] as const)('%s stops the automatic treatment', (reason, over) => {
    const result = order(over);
    expect(result).toMatchObject({ status: 'manual', lines: null, legalBasis: [] });
    expect(result.status !== 'blocked' && result.manualReasons.map((item) => item.reason)).toContain(reason);
  });

  it('requires location evidence for a non-EU consumer service', () => {
    expect(order({ buyerCountry: 'US', cardCountry: null })).toMatchObject({
      status: 'manual', manualReasons: [{ reason: 'location_evidence_incomplete' }],
    });
  });

  it('requires location evidence for a Polish consumer service', () => {
    expect(order({ buyerCountry: 'PL', cardCountry: 'DE' })).toMatchObject({
      status: 'manual', manualReasons: [{ reason: 'location_evidence_conflict' }],
    });
  });

  it('treats an invalid VAT number as a consumer sale', () => {
    expect(order({ vies: vies({ status: 'invalid' }) })).toMatchObject({ status: 'decided', lines: [{ row: 'B4' }] });
  });

  it('gives reverse charge only for a valid VAT number registered to the buyer', () => {
    expect(order({ vies: vies({ status: 'valid', name: 'EXAMPLE  GMBH' }), cardCountry: null })).toMatchObject({
      status: 'decided', lines: [{ row: 'B1', treatment: { kind: 'reverse_charge' } }],
    });
  });

  it('matches VAT registry names regardless of case, accents and punctuation', () => {
    expect(viesNameMatchesBuyer('Société Exemple S.A.', 'SOCIETE EXEMPLE SA')).toBe(true);
    expect(viesNameMatchesBuyer('---', 'Example')).toBe(false);
    expect(viesNameMatchesBuyer(null, 'Example')).toBe(false);
  });

  it('separates domestic decisions from cross-border ones', () => {
    const domestic = order({ buyerCountry: 'PL', cardCountry: 'PL' });
    const foreign = order();
    expect(domestic.status !== 'blocked' && orderVatDecisionIsDomestic({ status: domestic.status, lines: (domestic.lines ?? []).map((line, index) => ({ ...line, index })) })).toBe(true);
    expect(foreign.status !== 'blocked' && orderVatDecisionIsDomestic({ status: 'decided', lines: (foreign.lines ?? []).map((line, index) => ({ ...line, index })) })).toBe(true);
    expect(orderVatDecisionIsDomestic({ status: 'manual', lines: [] })).toBe(false);
    expect(orderVatDecisionIsDomestic({
      status: 'decided',
      lines: [{ index: 0, row: 'E2', supplyKind: 'electronic_service', treatment: { kind: 'oss', country: 'DE', basisPoints: 1900 }, netCents: 1, vatCents: 0, grossCents: 1, countsTowardThreshold: true }],
    })).toBe(false);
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
  it('accepts a billing address and a payment card from the same country', () => {
    expect(evaluateLocationEvidence({ billingCountry: 'DE', paymentCountry: 'DE' })).toEqual({
      evidence: [{ kind: 'billing_address', country: 'DE' }, { kind: 'payment_card', country: 'DE' }],
      manual: null,
    });
  });

  it('rejects conflicting and incomplete evidence', () => {
    expect(evaluateLocationEvidence({ billingCountry: 'DE', paymentCountry: 'FR' }).manual).toBe('location_evidence_conflict');
    expect(evaluateLocationEvidence({ billingCountry: 'DE', paymentCountry: null }).manual).toBe('location_evidence_incomplete');
  });
});

describe('destination taxation choice', () => {
  it('binds for two years from the first covered sale', () => {
    expect(destinationChoiceBindingEnds('2026-03-15')).toBe('2028-03-15');
    expect(destinationChoiceBindingEnds('2028-02-29')).toBe('2030-03-01');
  });
});
