import { describe, expect, it } from 'vitest';

import {
  decideLineVat,
  decideOrderVat,
  countriesRuleOutThresholdSale,
  EU_MEMBER_STATES,
  evaluateLocationEvidence,
  LEGAL_BASIS_BY_ROW,
  listedLaterSales,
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
import { destinationChoiceBindingEnds, registrationImpliesDestinationChoice } from './cross-border-settings.js';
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
  earlierRegistrationMayBind: false,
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

const threshold = (over: Partial<OrderDecisionInput['threshold']>): OrderDecisionInput['threshold'] => ({
  currentYearNetPlnCents: 0, previousYearNetPlnCents: 0, currentYearExceeded: false, previousYearExceeded: false, pendingOrders: 0, laterFinalSalesReachPlnCents: null, soldUnderOssRegistration: false, laterPolishVatOrderIds: [], ...over,
});

const order = (over: Partial<OrderDecisionInput> = {}) => decideOrderVat({
  buyerCountry: 'DE',
  deliveryCountry: null,
  buyerName: 'Example GmbH',
  vies: noVies,
  cardCountry: 'DE',
  linesKnown: true,
  taxPointDate: '2026-03-01',
  taxPointClear: true,
  sellerVatExempt: false,
  settings: { enabled: true, destinationTaxationChosen: false, ossRegistered: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: true },
  lines: [{ supplyKind: 'electronic_service', productVat: standard, grossCents: 12_300 }],
  threshold: threshold({}),
  plnRateScaled: null,
  ...over,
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

describe('countries that rule out a threshold sale', () => {
  it.each([
    ['US', null, true],
    ['US', 'CH', true],
    ['PL', null, true],
    ['PL', 'US', true],
    [null, null, false],
    [null, 'US', false],
    ['US', 'DE', false],
    ['PL', 'DE', false],
    ['DE', null, false],
    ['DE', 'US', false],
  ] as const)('buyer %s with delivery %s: %s', (buyerCountry, deliveryCountry, expected) => {
    expect(countriesRuleOutThresholdSale({ buyerCountry, deliveryCountry })).toBe(expected);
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

describe('Union OSS registration as the destination choice from 2027', () => {
  const settings = { enabled: true, destinationTaxationChosen: false, ossRegistered: true, courseSupplyClassification: 'electronic_service', vatUeRegistered: true } as const;
  const service = { supplyKind: 'electronic_service', productVat: standard, grossCents: 12_300 } as const;
  const goods = { ...service, supplyKind: 'goods' } as const;
  const invalidVatNumber = vies({ status: 'invalid' });
  const explicitServiceBasis = 'E2: VAT Act art. 28k ust. 1, 3 and 4; Directive 2006/112/EC art. 58, art. 59c';
  const registrationServiceBasis = 'VAT Act art. 28k ust. 1 and 4a; Directive 2006/112/EC art. 58, art. 59c';
  const registrationGoodsBasis = 'VAT Act art. 22 ust. 1 pkt 1a, art. 22a ust. 3a; Directive 2006/112/EC art. 33(a), art. 59c';

  it('needs both the registration and a tax point date from 1 January 2027', () => {
    expect(registrationImpliesDestinationChoice({ ossRegistered: true }, '2026-12-31')).toBe(false);
    expect(registrationImpliesDestinationChoice({ ossRegistered: true }, '2027-01-01')).toBe(true);
    expect(registrationImpliesDestinationChoice({ ossRegistered: false }, '2027-01-01')).toBe(false);
  });

  it.each([
    ['electronic services', { lines: [service] }, 'E1', 'E2', `E2: ${registrationServiceBasis}`],
    ['goods', { lines: [goods], deliveryCountry: 'DE' }, 'E3', 'E4', `E4: ${registrationGoodsBasis}`],
    ['services for a buyer with an invalid VAT number', { lines: [service], vies: invalidVatNumber }, 'B4', 'B4', `B4: Regulation (EU) 282/2011 art. 18(2); ${registrationServiceBasis}`],
    ['goods for a buyer with an invalid VAT number', { lines: [goods], deliveryCountry: 'DE', vies: invalidVatNumber }, 'B4', 'B4', `B4: Regulation (EU) 282/2011 art. 18(2); ${registrationGoodsBasis}`],
  ] as const)('taxes %s at destination below the threshold only from 1 January 2027', (_label, facts, rowBefore, rowAfter, basisAfter) => {
    expect(order({ ...facts, taxPointDate: '2026-12-31' })).toMatchObject({
      status: 'decided', destinationTaxation: false, lines: [{ row: rowBefore, treatment: { kind: 'domestic' } }], legalBasis: [`${rowBefore}: ${LEGAL_BASIS_BY_ROW[rowBefore]}`],
    });
    expect(order({ ...facts, taxPointDate: '2027-01-01' })).toMatchObject({
      status: 'decided', destinationTaxation: true, thresholdExceeded: false, thresholdNetPlnCents: 10_336,
      lines: [{ row: rowAfter, netCents: 10_336, treatment: { kind: 'oss', country: 'DE', basisPoints: 1900 } }], legalBasis: [basisAfter],
    });
  });

  const registered2027 = (facts: Partial<OrderDecisionInput>) => order({ ...facts, taxPointDate: '2027-01-15' });
  const counted = (facts: Partial<OrderDecisionInput>) => {
    const result = registered2027(facts);
    return result.status === 'blocked' ? null : { net: result.thresholdNetPlnCents, exceeded: result.thresholdExceeded };
  };

  it.each([
    ['above the threshold only at the lower German rate', { lines: [{ ...service, grossCents: 5_000_000 }] }, { net: 4_201_681, exceeded: true }],
    ['below the threshold only at the higher Hungarian rate', { buyerCountry: 'HU', cardCountry: 'HU', lines: [{ ...service, grossCents: 5_200_000 }] }, { net: 4_094_488, exceeded: false }],
    ['of goods at the rate of the country where transport ends', { deliveryCountry: 'FR', lines: [goods] }, { net: 10_250, exceeded: false }],
    ['after conversion to PLN', { plnRateScaled: 40_000, lines: [service] }, { net: 41_344, exceeded: false }],
    ['of each counting line only', { deliveryCountry: 'PL', lines: [service, goods] }, { net: 10_336, exceeded: false }],
  ] as const)('counts the destination net of a sale taxed there by the registration alone, %s', (_label, facts, expected) => {
    expect(counted(facts)).toEqual(expected);
  });

  it('keeps the net at the Polish product rate where no destination rate is maintained', () => {
    expect(registered2027({ lines: [{ ...service, productVat: reduced, grossCents: 10_800 }] })).toMatchObject({
      status: 'manual', thresholdNetPlnCents: 10_000, manualReasons: [{ reason: 'destination_rate_missing' }],
    });
  });

  it('keeps the net at the Polish product rate when destination taxation has another cause', () => {
    for (const facts of [
      { settings: { ...settings, destinationTaxationChosen: true } },
      { threshold: threshold({ previousYearExceeded: true }) },
    ]) expect(registered2027(facts)).toMatchObject({ destinationTaxation: true, thresholdNetPlnCents: 10_000 });
  });

  it('holds a registered sale while an earlier counting sale is pending', () => {
    expect(registered2027({ threshold: threshold({ pendingOrders: 1 }) })).toEqual({ status: 'blocked' });
  });

  it('sends a registered sale to manual handling when counting it would change a later final decision', () => {
    const decidedFirst = (reach: number) => registered2027({ threshold: threshold({ laterFinalSalesReachPlnCents: reach }) });
    expect(decidedFirst(4_189_664)).toMatchObject({ status: 'decided', manualReasons: [] });
    expect(decidedFirst(4_189_665)).toMatchObject({ status: 'manual', manualReasons: [{ reason: 'later_sale_decided_first' }] });
  });

  it('names each provision once for an invalid VAT number with goods and services', () => {
    expect(order({ lines: [service, goods, service], deliveryCountry: 'DE', vies: invalidVatNumber, taxPointDate: '2027-01-01' })).toMatchObject({
      legalBasis: [
        `B4: Regulation (EU) 282/2011 art. 18(2); ${registrationServiceBasis}`,
        `B4: Regulation (EU) 282/2011 art. 18(2); ${registrationGoodsBasis}`,
      ],
    });
  });

  it.each([
    ['chosen explicitly', { settings: { ...settings, destinationTaxationChosen: true } }],
    ['caused by the crossing sale', { threshold: threshold({ currentYearNetPlnCents: 4_190_001 }) }],
    ['caused by the previous year', { threshold: threshold({ previousYearExceeded: true }) }],
  ] as const)('keeps the legal basis of destination taxation %s', (_label, facts) => {
    for (const taxPointDate of ['2026-12-31', '2027-01-01']) {
      expect(order({ ...facts, taxPointDate })).toMatchObject({ destinationTaxation: true, legalBasis: [explicitServiceBasis] });
    }
  });

  it('keeps Polish VAT below the threshold without the registration', () => {
    expect(order({ settings: { ...settings, ossRegistered: false }, taxPointDate: '2027-01-01' })).toMatchObject({ status: 'decided', destinationTaxation: false, lines: [{ row: 'E1' }] });
  });

  it('leaves domestic, business, non-EU and virtual-education sales as they were', () => {
    const at = (facts: Partial<OrderDecisionInput>) => (['2026-12-31', '2027-01-01'] as const).map((taxPointDate) => {
      const result = order({ ...facts, taxPointDate });
      return result.status === 'blocked' ? result : { status: result.status, lines: result.lines, legalBasis: result.legalBasis };
    });
    for (const facts of [
      { buyerCountry: 'PL', cardCountry: 'PL' },
      { buyerCountry: 'US', cardCountry: 'US' },
      { vies: vies({ status: 'valid', name: 'EXAMPLE GMBH' }) },
      { lines: [{ ...service, supplyKind: 'virtual_education' }] },
      { lines: [{ ...service, supplyKind: 'virtual_education' }], vies: invalidVatNumber },
    ] as const) {
      const [before, after] = at(facts);
      expect(before).toMatchObject({ status: 'decided' });
      expect(after).toEqual(before);
    }
  });

  const endedRegistration = { settings: { ...settings, ossRegistered: false }, threshold: threshold({ soldUnderOssRegistration: true }) } as const;

  it.each([
    ['electronic services', { lines: [service] }, 'E1'],
    ['goods', { lines: [goods], deliveryCountry: 'DE' }, 'E3'],
    ['services for a buyer with an invalid VAT number', { lines: [service], vies: invalidVatNumber }, 'B4'],
  ] as const)('sends %s to manual handling with no end date once a registration covered a sale and none is recorded', (_label, facts, rowIn2026) => {
    expect(order({ ...facts, ...endedRegistration, taxPointDate: '2026-12-31' })).toMatchObject({ status: 'decided', lines: [{ row: rowIn2026, treatment: { kind: 'domestic' } }] });
    for (const taxPointDate of ['2027-01-01', '2028-12-31', '2029-01-01', '2040-06-01']) {
      expect(order({ ...facts, ...endedRegistration, taxPointDate })).toMatchObject({
        status: 'manual', destinationTaxation: false, lines: null, manualReasons: [{ reason: 'oss_registration_ended', lineIndex: 0, country: 'DE' }], legalBasis: [],
      });
    }
  });

  it.each([
    ['a domestic buyer', { buyerCountry: 'PL', cardCountry: 'PL' }],
    ['a buyer outside the EU', { buyerCountry: 'US', cardCountry: 'US' }],
    ['a confirmed business buyer', { vies: vies({ status: 'valid', name: 'EXAMPLE GMBH' }) }],
  ] as const)('keeps the decision for %s after the registration ended', (_label, facts) => {
    const unregistered = order({ settings: endedRegistration.settings, taxPointDate: '2029-06-01', ...facts });
    expect(unregistered).toMatchObject({ status: 'decided' });
    expect(order({ ...endedRegistration, taxPointDate: '2029-06-01', ...facts })).toEqual(unregistered);
  });

  it.each([
    ['the choice is explicit', { settings: { ...settings, ossRegistered: false, destinationTaxationChosen: true } }],
    ['this sale crosses the threshold', { threshold: threshold({ soldUnderOssRegistration: true, currentYearNetPlnCents: 4_190_001 }) }],
    ['the previous year exceeded the threshold', { threshold: threshold({ soldUnderOssRegistration: true, previousYearExceeded: true }) }],
    ['the sale is virtual education', { lines: [{ ...service, supplyKind: 'virtual_education' }] }],
  ] as const)('reports a missing rather than an ended registration when %s', (_label, facts) => {
    const result = order({
      ...endedRegistration, taxPointDate: '2027-06-01', ...facts,
    });
    expect(result).toMatchObject({ status: 'manual', manualReasons: [{ reason: 'oss_registration_missing', lineIndex: 0, country: 'DE' }] });
  });

  it.each([
    ['electronic services', { lines: [service] }],
    ['goods', { lines: [goods], deliveryCountry: 'DE' }],
  ] as const)('sends covered %s to manual handling when a later sale kept Polish VAT', (_label, facts) => {
    const at = (taxPointDate: string, ossRegistered: boolean) =>
      order({ ...facts, taxPointDate, settings: { ...settings, ossRegistered }, threshold: threshold({ laterPolishVatOrderIds: ['later'] }) });
    expect(at('2027-01-01', true)).toMatchObject({ status: 'manual', lines: null, manualReasons: [{ reason: 'later_sale_decided_first', lineIndex: null, country: null, laterOrderIds: ['later'] }] });
    expect(at('2026-12-31', true)).toMatchObject({ status: 'decided' });
    expect(at('2027-01-01', false)).toMatchObject({ status: 'decided' });
  });

  it('reports one later sale once when both the threshold and the registration put it in question', () => {
    expect(order({ taxPointDate: '2027-01-01', settings, threshold: threshold({ laterPolishVatOrderIds: ['later'], laterFinalSalesReachPlnCents: 4_200_000 }) }))
      .toMatchObject({ status: 'manual', manualReasons: [{ reason: 'later_sale_decided_first', laterOrderIds: ['later'] }] });
  });

  it('names no later sale when only the threshold puts it in question', () => {
    expect(order({ taxPointDate: '2026-12-31', settings, threshold: threshold({ laterPolishVatOrderIds: ['later'], laterFinalSalesReachPlnCents: 4_200_000 }) }))
      .toMatchObject({ status: 'manual', manualReasons: [{ reason: 'later_sale_decided_first', lineIndex: null, country: null }] });
  });

  it.each([
    [undefined, null],
    [[], null],
    [['a', 'b'], { shown: ['a', 'b'], total: 2 }],
    [Array.from({ length: 21 }, (_, index) => `sale-${String(index)}`), { shown: Array.from({ length: 20 }, (_, index) => `sale-${String(index)}`), total: 21 }],
  ])('bounds the listed later sales and keeps their full count', (laterOrderIds, listed) => {
    expect(listedLaterSales({ ...(laterOrderIds === undefined ? {} : { laterOrderIds }) })).toEqual(listed);
  });

  it.each([
    ['a business buyer', { vies: vies({ status: 'valid', name: 'EXAMPLE GMBH' }) }],
    ['virtual education', { lines: [{ ...service, supplyKind: 'virtual_education' }] }],
  ] as const)('ignores a later sale that kept Polish VAT for %s', (_label, facts) => {
    expect(order({ taxPointDate: '2027-01-01', settings, threshold: threshold({ laterPolishVatOrderIds: ['later'] }), ...facts })).toMatchObject({ status: 'decided' });
  });

  it('cites the provision that holds the choice for goods', () => {
    expect(LEGAL_BASIS_BY_ROW.E4).toContain('art. 22a ust. 2 and 3;');
  });
});
