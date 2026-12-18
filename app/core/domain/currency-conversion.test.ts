import { describe, expect, it } from 'vitest';

import type { AppError } from './errors.js';

import {
  conversionProvenanceSchema,
  convertPrice,
  isRateFresh,
  normalizePublication,
  type ConversionInput,
  type DirectedRate,
  type PublicationRate,
  type RatePublication,
} from './currency-conversion.js';

const inputWith = (overrides: Partial<ConversionInput> = {}): ConversionInput => ({
  sourceCurrency: 'PLN',
  targetCurrency: 'EUR',
  sourceAmountMinor: 1234n,
  rateBaseCurrency: 'PLN',
  rateQuoteCurrency: 'EUR',
  rateNumerator: 1n,
  rateDenominator: 1n,
  rateSource: 'nbp',
  rateEffectiveDate: '2026-12-17',
  ...overrides,
});

const expectConversionRefusal = (
  result: ReturnType<typeof convertPrice>,
  expectedKind: string,
  expected: object = {},
  exactMessage?: string,
): void => {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('expected conversion refusal');
  const applicationError: AppError = result.error;
  expect(applicationError.code).toBe('validation');
  expect(result.error.kind).toBe(expectedKind);
  expect(result.error.message).toEqual(expect.any(String));
  expect(result.error.message.length).toBeGreaterThan(0);
  expect(result.error).toMatchObject(expected);
  if (exactMessage !== undefined) expect(result.error.message).toBe(exactMessage);
};

const resultAmount = (input: ConversionInput): bigint => {
  const result = convertPrice(input);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error.kind);
  return result.value.targetAmountMinor;
};

const normalizedRates = (publication: RatePublication): DirectedRate[] => {
  const result = normalizePublication(publication);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error.kind);
  return result.value;
};

const expectPublicationRefusal = (
  result: ReturnType<typeof normalizePublication>,
  exactMessage?: string,
): void => {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('expected publication refusal');
  const applicationError: AppError = result.error;
  expect(applicationError.code).toBe('validation');
  expect(result.error.kind).toBe('malformed_publication');
  expect(result.error.message).toEqual(expect.any(String));
  expect(result.error.message.length).toBeGreaterThan(0);
  if (exactMessage !== undefined) expect(result.error.message).toBe(exactMessage);
};

const nbpPublication: RatePublication = {
  source: 'nbp',
  effectiveDate: '2026-12-17',
  fetchedAt: '2026-12-17T12:00:00.000Z',
  rawSha256: 'hash',
  rates: [
    { baseCurrency: 'EUR', quoteCurrency: 'PLN', numerator: 44504n, denominator: 10000n, providerReference: '245/A/NBP/2026' },
    { baseCurrency: 'USD', quoteCurrency: 'PLN', numerator: 41587n, denominator: 10000n, providerReference: '245/A/NBP/2026' },
  ],
};

const ecbPublication: RatePublication = {
  source: 'ecb',
  effectiveDate: '2026-12-17',
  fetchedAt: '2026-12-17T12:00:00.000Z',
  rawSha256: 'hash',
  rates: [
    { baseCurrency: 'EUR', quoteCurrency: 'PLN', numerator: 8913n, denominator: 2000n, providerReference: 'eurofxref-daily' },
    { baseCurrency: 'EUR', quoteCurrency: 'USD', numerator: 10711n, denominator: 10000n, providerReference: 'eurofxref-daily' },
  ],
};

describe('convertPrice', () => {
  it.each([
    ['cent', 1234n],
    ['whole', 1200n],
    ['ending_90', 1190n],
    ['ending_99', 1199n],
  ] as const)('rounds with %s exactly', (roundingMode, expected) => {
    expect(resultAmount(inputWith({ roundingMode }))).toBe(expected);
  });

  it('rounds a cent tie upward and keeps an odd denominator exact', () => {
    expect(resultAmount(inputWith({ sourceAmountMinor: 1n, rateNumerator: 1n, rateDenominator: 2n }))).toBe(1n);
    expectConversionRefusal(
      convertPrice(inputWith({ sourceAmountMinor: 1n, rateNumerator: 1n, rateDenominator: 3n })),
      'result_below_one_minor_unit',
      {},
      'Rounded result is below one minor unit',
    );
  });

  it('refuses a whole-price result below one minor unit', () => {
    expectConversionRefusal(convertPrice(inputWith({ sourceAmountMinor: 1n, roundingMode: 'whole' })), 'result_below_one_minor_unit');
    expectConversionRefusal(convertPrice(inputWith({ sourceAmountMinor: 49n, roundingMode: 'whole' })), 'result_below_one_minor_unit');
    expect(resultAmount(inputWith({ sourceAmountMinor: 50n, roundingMode: 'whole' }))).toBe(100n);
  });

  it('applies markup before rounding', () => {
    expect(resultAmount(inputWith({ sourceAmountMinor: 100n, rateNumerator: 1n, rateDenominator: 3n, markupBps: 50n }))).toBe(34n);
  });

  it('applies the direction named by the rate', () => {
    const normalized = normalizedRates(nbpPublication);
    const eurToUsd = normalized.find((rate) => rate.baseCurrency === 'EUR' && rate.quoteCurrency === 'USD');
    const usdToEur = normalized.find((rate) => rate.baseCurrency === 'USD' && rate.quoteCurrency === 'EUR');
    expect(eurToUsd).toMatchObject({ numerator: 44504n, denominator: 41587n, derivation: 'cross' });
    expect(usdToEur).toMatchObject({ numerator: 41587n, denominator: 44504n, derivation: 'cross' });
    if (eurToUsd === undefined || usdToEur === undefined) throw new Error('expected cross rates');
    expect(resultAmount(inputWith({ sourceCurrency: 'EUR', targetCurrency: 'USD', sourceAmountMinor: 41587n, rateBaseCurrency: eurToUsd.baseCurrency, rateQuoteCurrency: eurToUsd.quoteCurrency, rateNumerator: eurToUsd.numerator, rateDenominator: eurToUsd.denominator }))).toBe(44504n);
    expect(resultAmount(inputWith({ sourceCurrency: 'USD', targetCurrency: 'EUR', sourceAmountMinor: 44504n, rateBaseCurrency: usdToEur.baseCurrency, rateQuoteCurrency: usdToEur.quoteCurrency, rateNumerator: usdToEur.numerator, rateDenominator: usdToEur.denominator }))).toBe(41587n);
    expectConversionRefusal(
      convertPrice(inputWith({ sourceCurrency: 'EUR', targetCurrency: 'USD', rateBaseCurrency: usdToEur.baseCurrency, rateQuoteCurrency: usdToEur.quoteCurrency, rateNumerator: usdToEur.numerator, rateDenominator: usdToEur.denominator })),
      'rate_direction_mismatch',
    );
  });

  it('converts an ECB cross-rate with independently derived amounts', () => {
    const normalized = normalizedRates(ecbPublication);
    const plnToUsd = normalized.find((rate) => rate.baseCurrency === 'PLN' && rate.quoteCurrency === 'USD');
    expect(plnToUsd).toMatchObject({ numerator: 10711n, denominator: 44565n, derivation: 'cross' });
    if (plnToUsd === undefined) throw new Error('expected cross rate');
    expect(resultAmount(inputWith({ sourceCurrency: 'PLN', targetCurrency: 'USD', sourceAmountMinor: 44565n, rateBaseCurrency: plnToUsd.baseCurrency, rateQuoteCurrency: plnToUsd.quoteCurrency, rateNumerator: plnToUsd.numerator, rateDenominator: plnToUsd.denominator, rateSource: 'ecb' }))).toBe(10711n);
  });

  it('round-trips representative amounts with the named inverse rates', () => {
    const normalized = normalizedRates(nbpPublication);
    const eurToPln = normalized.find((rate) => rate.baseCurrency === 'EUR' && rate.quoteCurrency === 'PLN');
    const plnToEur = normalized.find((rate) => rate.baseCurrency === 'PLN' && rate.quoteCurrency === 'EUR');
    expect(eurToPln).toBeDefined();
    expect(plnToEur).toBeDefined();
    if (eurToPln === undefined || plnToEur === undefined) throw new Error('expected inverse rates');
    expect(resultAmount(inputWith({ sourceCurrency: 'EUR', targetCurrency: 'PLN', sourceAmountMinor: 1250n, rateBaseCurrency: eurToPln.baseCurrency, rateQuoteCurrency: eurToPln.quoteCurrency, rateNumerator: eurToPln.numerator, rateDenominator: eurToPln.denominator }))).toBe(5563n);
    for (const amount of [1n, 99n, 100n, 1234n, 49_999n, 2_000_000n]) {
      const converted = convertPrice(inputWith({ sourceCurrency: 'EUR', targetCurrency: 'PLN', sourceAmountMinor: amount, rateBaseCurrency: eurToPln.baseCurrency, rateQuoteCurrency: eurToPln.quoteCurrency, rateNumerator: eurToPln.numerator, rateDenominator: eurToPln.denominator }));
      expect(converted.ok).toBe(true);
      if (!converted.ok) continue;
      const returned = convertPrice(inputWith({ sourceCurrency: 'PLN', targetCurrency: 'EUR', sourceAmountMinor: converted.value.targetAmountMinor, rateBaseCurrency: plnToEur.baseCurrency, rateQuoteCurrency: plnToEur.quoteCurrency, rateNumerator: plnToEur.numerator, rateDenominator: plnToEur.denominator }));
      expect(returned.ok).toBe(true);
      if (!returned.ok) continue;
      const difference = returned.value.targetAmountMinor > amount
        ? returned.value.targetAmountMinor - amount
        : amount - returned.value.targetAmountMinor;
      expect(difference).toBeLessThanOrEqual(1n);
    }
  });

  it('rounds ending ties, wraps downward, and handles tiny positive values', () => {
    expect(resultAmount(inputWith({ sourceAmountMinor: 140n, roundingMode: 'ending_90' }))).toBe(190n);
    expect(resultAmount(inputWith({ sourceAmountMinor: 149n, roundingMode: 'ending_99' }))).toBe(199n);
    expect(resultAmount(inputWith({ sourceAmountMinor: 145n, roundingMode: 'ending_99' }))).toBe(99n);
    expect(resultAmount(inputWith({ sourceAmountMinor: 1n, roundingMode: 'ending_90' }))).toBe(90n);
    expect(resultAmount(inputWith({ sourceAmountMinor: 99n, roundingMode: 'ending_90' }))).toBe(90n);
    expect(resultAmount(inputWith({ sourceAmountMinor: 1n, roundingMode: 'ending_99' }))).toBe(99n);
  });

  it('accepts positive final bounds and the maximum markup', () => {
    expect(resultAmount(inputWith({ sourceAmountMinor: 1n }))).toBe(1n);
    expect(resultAmount(inputWith({ sourceAmountMinor: 2_147_483_647n }))).toBe(2_147_483_647n);
    expect(resultAmount(inputWith({ sourceAmountMinor: 100n, markupBps: 10_000n }))).toBe(200n);
  });

  it.each([
    [{ sourceCurrency: 'GBP' }, { kind: 'unsupported_currency', currency: 'GBP' }],
    [{ targetCurrency: 'GBP' }, { kind: 'unsupported_currency', currency: 'GBP' }],
    [{ targetCurrency: 'PLN' }, { kind: 'equal_currencies', currency: 'PLN' }],
    [{ sourceAmountMinor: 0n }, { kind: 'zero_amount' }],
    [{ sourceAmountMinor: -1n }, { kind: 'negative_amount' }],
    [{ markupBps: -1n }, { kind: 'negative_markup' }],
    [{ markupBps: 10_001n }, { kind: 'markup_too_large' }],
    [{ rateNumerator: 0n }, { kind: 'non_positive_rate' }],
    [{ rateDenominator: -1n }, { kind: 'non_positive_rate' }],
    [{ rateEffectiveDate: '2026-02-30' }, { kind: 'invalid_effective_date' }],
    [{ sourceAmountMinor: 2_147_483_648n }, { kind: 'result_above_maximum', maximum: '2147483647' }],
  ] as const)('returns a typed refusal for invalid input', (overrides, error) => {
    expectConversionRefusal(convertPrice(inputWith(overrides)), error.kind, error);
  });

  it('keeps the typed maximum in application error details and serializable', () => {
    const result = convertPrice(inputWith({ sourceAmountMinor: 2_147_483_648n }));
    expectConversionRefusal(result, 'result_above_maximum');
    if (result.ok || result.error.kind !== 'result_above_maximum') throw new Error('expected maximum refusal');
    const maximum: string = result.error.maximum;
    expect(maximum).toBe('2147483647');
    expect(result.error.details).toEqual({ kind: 'result_above_maximum', maximum: '2147483647' });
    expect(JSON.parse(JSON.stringify(result.error))).toMatchObject({ code: 'validation', kind: 'result_above_maximum', maximum: '2147483647' });
  });

  it('refuses a positive source amount whose converted result is below one minor unit', () => {
    expectConversionRefusal(
      convertPrice(inputWith({ sourceAmountMinor: 1n, rateNumerator: 1n, rateDenominator: 100n })),
      'result_below_one_minor_unit',
    );
  });

  it('round-trips provenance through JSON with decimal strings', () => {
    const result = convertPrice(inputWith({ markupBps: 125n, roundingMode: 'ending_99' }));
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.kind);
    const roundTripped = conversionProvenanceSchema.parse(JSON.parse(JSON.stringify(result.value.provenance)));
    expect(roundTripped).toEqual(result.value.provenance);
    expect(roundTripped.rateNumerator).toBe('1');
    expect(roundTripped.markupBps).toBe('125');
  });

  it('requires positive stored provenance amounts and rate parts', () => {
    const result = convertPrice(inputWith());
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.kind);
    expect(() => conversionProvenanceSchema.parse({ ...result.value.provenance, sourceAmountMinor: '0' })).toThrow();
    for (const field of ['sourceAmountMinor', 'targetAmountMinor', 'rateNumerator', 'rateDenominator']) {
      expect(conversionProvenanceSchema.safeParse({ ...result.value.provenance, [field]: '0' }).success).toBe(false);
      expect(conversionProvenanceSchema.safeParse({ ...result.value.provenance, [field]: '-1' }).success).toBe(false);
    }
    expect(conversionProvenanceSchema.safeParse({ ...result.value.provenance, markupBps: '0' }).success).toBe(true);
    const roundTripped = conversionProvenanceSchema.parse(JSON.parse(JSON.stringify(result.value.provenance)));
    expect(roundTripped).toEqual(result.value.provenance);
    expect(roundTripped).toMatchObject({ rateBaseCurrency: 'PLN', rateQuoteCurrency: 'EUR', rateNumerator: '1' });
  });
});

const nbpRates: readonly [PublicationRate, PublicationRate] = [
  { baseCurrency: 'EUR', quoteCurrency: 'PLN', numerator: 44504n, denominator: 10000n, providerReference: '245/A/NBP/2026' },
  { baseCurrency: 'USD', quoteCurrency: 'PLN', numerator: 41587n, denominator: 10000n, providerReference: '245/A/NBP/2026' },
];

describe('normalizePublication', () => {
  it('normalizes an NBP layout into six directed rates with shared references', () => {
    const rates = normalizedRates(nbpPublication);
    expect(rates).toHaveLength(6);
    expect(rates.find((rate) => rate.baseCurrency === 'EUR' && rate.quoteCurrency === 'PLN')).toMatchObject({ numerator: 5563n, denominator: 1250n, derivation: 'direct' });
    expect(rates.find((rate) => rate.baseCurrency === 'PLN' && rate.quoteCurrency === 'EUR')).toMatchObject({ numerator: 1250n, denominator: 5563n, derivation: 'inverse' });
    expect(rates.find((rate) => rate.baseCurrency === 'EUR' && rate.quoteCurrency === 'USD')).toMatchObject({ numerator: 44504n, denominator: 41587n, derivation: 'cross', providerReference: '245/A/NBP/2026' });
    expect(rates.find((rate) => rate.baseCurrency === 'USD' && rate.quoteCurrency === 'EUR')).toMatchObject({ numerator: 41587n, denominator: 44504n, derivation: 'cross' });
    const eurToPln = rates.find((rate) => rate.baseCurrency === 'EUR' && rate.quoteCurrency === 'PLN');
    const plnToUsd = rates.find((rate) => rate.baseCurrency === 'PLN' && rate.quoteCurrency === 'USD');
    const eurToUsd = rates.find((rate) => rate.baseCurrency === 'EUR' && rate.quoteCurrency === 'USD');
    if (eurToPln === undefined || plnToUsd === undefined || eurToUsd === undefined) throw new Error('expected cross legs');
    expect(eurToUsd.numerator * eurToPln.denominator * plnToUsd.denominator)
      .toBe(eurToPln.numerator * plnToUsd.numerator * eurToUsd.denominator);
  });

  it('normalizes an ECB layout and agrees on the constructed cross pair', () => {
    const rates = normalizedRates(ecbPublication);
    expect(rates).toHaveLength(6);
    expect(rates.find((rate) => rate.baseCurrency === 'PLN' && rate.quoteCurrency === 'USD')).toMatchObject({ numerator: 10711n, denominator: 44565n, derivation: 'cross', providerReference: 'eurofxref-daily' });
    expect(rates.find((rate) => rate.baseCurrency === 'USD' && rate.quoteCurrency === 'PLN')).toMatchObject({ numerator: 44565n, denominator: 10711n, derivation: 'cross' });
  });

  const malformedCases: readonly (readonly [string, readonly PublicationRate[]])[] = [
    ['empty', []],
    ['repeated pair', [nbpRates[0], nbpRates[0]]],
    ['zero part', [{ ...nbpRates[0], numerator: 0n }, nbpRates[1]]],
    ['negative part', [{ ...nbpRates[0], denominator: -1n }, nbpRates[1]]],
    ['zero divided by zero', [{ ...nbpRates[0], numerator: 0n, denominator: 0n }, nbpRates[1]]],
    ['unexpected leg', [{ ...nbpRates[0], quoteCurrency: 'USD' }, nbpRates[1]]],
    ['non-ASCII reference', nbpRates.map((rate) => ({ ...rate, providerReference: 'table-é' }))],
    ['missing leg', [nbpRates[0]]],
    ['mismatched references', [nbpRates[0], { ...nbpRates[1], providerReference: 'other' }]],
  ];

  it.each(malformedCases)('refuses a %s publication', (_label, rates) => {
    expectPublicationRefusal(normalizePublication({ ...nbpPublication, rates }), 'Publication is malformed');
  });

  it('refuses implausible rates and rates that exceed signed bigint bounds after reduction', () => {
    expectPublicationRefusal(normalizePublication({ ...nbpPublication, rates: [{ ...nbpRates[0], numerator: 44504n, denominator: 100n }, nbpRates[1]] }));
    expectPublicationRefusal(normalizePublication({ ...nbpPublication, rates: [{ ...nbpRates[0], numerator: 9_223_372_036_854_775_808n, denominator: 2_000_000_000_000_000_001n }, nbpRates[1]] }));
    const ecbRates = normalizedRates(ecbPublication).filter((rate) => rate.derivation === 'direct');
    const pln = ecbRates.find((rate) => rate.quoteCurrency === 'PLN');
    const usd = ecbRates.find((rate) => rate.quoteCurrency === 'USD');
    if (pln === undefined || usd === undefined) throw new Error('expected published legs');
    expectPublicationRefusal(normalizePublication({ ...ecbPublication, rates: [{ ...pln, numerator: 44504n, denominator: 100n }, usd] }));
    expectPublicationRefusal(normalizePublication({ ...ecbPublication, rates: [{ ...pln, numerator: 1n, denominator: 1n }, { ...usd, numerator: 2n, denominator: 1n }] }));
    for (const [plnPerEur, plnPerUsd] of [[1n, 1n], [10n, 10n], [1n, 2n], [2n, 1n]] as const) {
      expect(normalizePublication({ ...nbpPublication, rates: [{ ...nbpRates[0], numerator: plnPerEur, denominator: 1n }, { ...nbpRates[1], numerator: plnPerUsd, denominator: 1n }] }).ok).toBe(true);
    }
    for (const [plnNumerator, usdNumerator, usdDenominator] of [[1n, 1n, 1n], [10n, 1n, 1n], [1n, 1n, 2n], [2n, 2n, 1n]] as const) {
      expect(normalizePublication({ ...ecbPublication, rates: [{ ...pln, numerator: plnNumerator, denominator: 1n }, { ...usd, numerator: usdNumerator, denominator: usdDenominator }] }).ok).toBe(true);
    }
    expectPublicationRefusal(normalizePublication({ ...nbpPublication, effectiveDate: '2026-02-30' }));
    expectPublicationRefusal(normalizePublication({ ...nbpPublication, rates: [{ ...nbpRates[0], numerator: 44504n, denominator: 1_000_000n }, nbpRates[1]] }));
    const maximum = 9_223_372_036_854_775_807n;
    const largeLeg = { numerator: maximum, denominator: maximum - 1n };
    expect(normalizePublication({ ...nbpPublication, rates: nbpRates.map((rate) => ({ ...rate, ...largeLeg })) }).ok).toBe(true);
    expectPublicationRefusal(normalizePublication({ ...nbpPublication, rates: [{ ...nbpRates[0], ...largeLeg }, { ...nbpRates[1], numerator: maximum - 2n, denominator: maximum - 3n }] }));
  });
});

describe('isRateFresh', () => {
  const base = {
    effectiveDate: '2026-12-23',
    lastSuccessfulFetchAt: '2026-12-28T10:00:00+01:00',
  };

  it.each([
    ['holiday Monday', '2026-12-28T23:59:00+01:00', true],
    ['holiday Wednesday', '2026-12-30T00:00:00+01:00', true],
    ['holiday Thursday midnight', '2026-12-31T00:00:00+01:00', false],
  ] as const)('applies the effective-date calendar bound on %s', (_label, now, expected) => {
    expect(isRateFresh({ ...base, now })).toBe(expected);
  });

  it.each([
    ['just under', '2026-12-31T09:59:59.999Z', true],
    ['exactly at', '2026-12-31T10:00:00.000Z', true],
    ['just over', '2026-12-31T10:00:00.001Z', false],
  ] as const)('handles the 72-hour boundary %s', (_label, now, expected) => {
    expect(isRateFresh({ effectiveDate: '2026-12-28', lastSuccessfulFetchAt: '2026-12-28T10:00:00.000Z', now })).toBe(expected);
  });

  it('rejects future fetches, dates before the table, and instants without offsets', () => {
    expect(isRateFresh({ ...base, lastSuccessfulFetchAt: '2026-12-29T00:00:00+01:00', now: '2026-12-28T23:00:00+01:00' })).toBe(false);
    expect(isRateFresh({ ...base, effectiveDate: '2026-12-29', now: '2026-12-28T23:00:00+01:00' })).toBe(false);
    expect(isRateFresh({ ...base, lastSuccessfulFetchAt: '2026-12-28T10:00:00', now: '2026-12-28T11:00:00+01:00' })).toBe(false);
    expect(isRateFresh({ ...base, now: '2026-12-28T11:00:00' })).toBe(false);
    expect(isRateFresh({ ...base, effectiveDate: 'not-a-date', now: '2026-12-28T11:00:00+01:00' })).toBe(false);
  });

  it('uses Warsaw dates across both 2027 clock changes', () => {
    expect(isRateFresh({ effectiveDate: '2027-03-26', lastSuccessfulFetchAt: '2027-03-26T16:30:00+01:00', now: '2027-03-29T11:00:00+02:00' })).toBe(true);
    expect(isRateFresh({ effectiveDate: '2027-03-26', lastSuccessfulFetchAt: '2027-03-28T01:30:00+01:00', now: '2027-03-28T03:30:00+02:00' })).toBe(true);
    expect(isRateFresh({ effectiveDate: '2027-10-29', lastSuccessfulFetchAt: '2027-10-31T02:30:00+02:00', now: '2027-10-31T02:30:00+01:00' })).toBe(true);
    expect(isRateFresh({ effectiveDate: '2027-10-24', lastSuccessfulFetchAt: '2027-10-31T22:59:59Z', now: '2027-10-31T23:00:00Z' })).toBe(false);
    expect(isRateFresh({ effectiveDate: '2027-03-21', lastSuccessfulFetchAt: '2027-03-28T21:59:59Z', now: '2027-03-28T22:00:00Z' })).toBe(false);
  });
});
