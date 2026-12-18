import { z } from 'zod';

import { validation, type AppError } from './errors.js';
import { SUPPORTED_CURRENCIES } from './product.js';
import { err, ok, type Result } from './result.js';

const supportedCurrencySchema = z.enum(SUPPORTED_CURRENCIES);

type SupportedCurrency = z.infer<typeof supportedCurrencySchema>;

const roundingModeSchema = z.enum(['cent', 'whole', 'ending_90', 'ending_99']);

type RoundingMode = z.infer<typeof roundingModeSchema>;

type RateSource = 'nbp' | 'ecb';

export interface Rational {
  numerator: bigint;
  denominator: bigint;
}

export interface PublicationRate extends Rational {
  baseCurrency: SupportedCurrency;
  quoteCurrency: SupportedCurrency;
  providerReference: string;
}

export interface RatePublication {
  source: RateSource;
  effectiveDate: string;
  fetchedAt: string;
  rates: readonly PublicationRate[];
  rawSha256: string;
}

export interface DirectedRate extends PublicationRate {
  derivation: 'direct' | 'inverse' | 'cross';
}

export interface ConversionInput {
  sourceCurrency: string;
  targetCurrency: string;
  sourceAmountMinor: bigint;
  rateBaseCurrency: string;
  rateQuoteCurrency: string;
  rateNumerator: bigint;
  rateDenominator: bigint;
  markupBps?: bigint;
  roundingMode?: RoundingMode;
  rateSource: RateSource;
  rateEffectiveDate: string;
}

interface ConversionResult {
  targetAmountMinor: bigint;
  provenance: ConversionProvenance;
}

const decimalStringSchema = z.string().regex(/^(0|[1-9]\d*)$/, 'Expected a non-negative decimal integer');

const positiveDecimalStringSchema = z.string().regex(/^[1-9]\d*$/, 'Expected a positive decimal integer');

const isRealCalendarDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const calendarDateSchema = z.string().refine(isRealCalendarDate, 'Expected a real calendar date');

export const conversionProvenanceSchema = z.object({
  sourceAmountMinor: positiveDecimalStringSchema,
  sourceCurrency: supportedCurrencySchema,
  targetAmountMinor: positiveDecimalStringSchema,
  targetCurrency: supportedCurrencySchema,
  rateBaseCurrency: supportedCurrencySchema,
  rateQuoteCurrency: supportedCurrencySchema,
  rateNumerator: positiveDecimalStringSchema,
  rateDenominator: positiveDecimalStringSchema,
  rateSource: z.enum(['nbp', 'ecb']),
  rateEffectiveDate: calendarDateSchema,
  markupBps: decimalStringSchema,
  roundingMode: roundingModeSchema,
});

type ConversionProvenance = z.infer<typeof conversionProvenanceSchema>;

type ConversionRefusal = AppError & (
  | { kind: 'unsupported_currency'; currency: string }
  | { kind: 'equal_currencies'; currency: string }
  | { kind: 'rate_direction_mismatch' }
  | { kind: 'zero_amount' }
  | { kind: 'negative_amount' }
  | { kind: 'negative_markup' }
  | { kind: 'markup_too_large' }
  | { kind: 'non_positive_rate' }
  | { kind: 'invalid_effective_date' }
  | { kind: 'result_below_one_minor_unit' }
  | { kind: 'result_above_maximum'; maximum: string }
);

type PublicationNormalizationError = AppError & { kind: 'malformed_publication' };

const refusal = <const T extends { kind: string }>(message: string, data: T): AppError & T =>
  ({ ...validation(message, data), ...data });

const MAX_MINOR_AMOUNT = 2_147_483_647n;
const MAX_MARKUP_BPS = 10_000n;
const MAX_SIGNED_BIGINT = 9_223_372_036_854_775_807n;
const MAX_EFFECTIVE_DATE_AGE_DAYS = 7;
const MAX_FETCH_AGE_HOURS = 72;
const WARSAW_TIME_ZONE = 'Europe/Warsaw';

const isSupportedCurrency = (value: string): value is SupportedCurrency =>
  SUPPORTED_CURRENCIES.some((currency) => currency === value);

const roundedHalfUp = (numerator: bigint, denominator: bigint): bigint => {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return quotient + (remainder * 2n >= denominator ? 1n : 0n);
};

const roundToEnding = (value: bigint, ending: 90n | 99n): bigint => {
  const base = (value / 100n) * 100n;
  const candidates = [-200n, -100n, 0n, 100n, 200n]
    .flatMap((offset) => [base + offset + ending])
    .filter((candidate) => candidate > 0n);
  return candidates.reduce((best, candidate) => {
    const bestDistance = best > value ? best - value : value - best;
    const candidateDistance = candidate > value ? candidate - value : value - candidate;
    return candidateDistance < bestDistance || (candidateDistance === bestDistance && candidate > best)
      ? candidate
      : best;
  });
};

const targetAmountAfterRounding = (numerator: bigint, denominator: bigint, roundingMode: RoundingMode): bigint => {
  const cent = roundedHalfUp(numerator, denominator);
  if (roundingMode === 'cent') return cent;
  if (roundingMode === 'whole') return roundedHalfUp(cent, 100n) * 100n;
  return roundToEnding(cent, roundingMode === 'ending_90' ? 90n : 99n);
};

export const convertPrice = (input: ConversionInput): Result<ConversionResult, ConversionRefusal> => {
  if (!isSupportedCurrency(input.sourceCurrency)) {
    return err(refusal('Source currency is unsupported', { kind: 'unsupported_currency', currency: input.sourceCurrency }));
  }
  if (!isSupportedCurrency(input.targetCurrency)) {
    return err(refusal('Target currency is unsupported', { kind: 'unsupported_currency', currency: input.targetCurrency }));
  }
  if (input.sourceCurrency === input.targetCurrency) {
    return err(refusal('Source and target currencies must differ', { kind: 'equal_currencies', currency: input.sourceCurrency }));
  }
  if (input.rateBaseCurrency !== input.sourceCurrency || input.rateQuoteCurrency !== input.targetCurrency) {
    return err(refusal('Rate direction does not match the conversion', { kind: 'rate_direction_mismatch' }));
  }
  if (input.sourceAmountMinor < 0n) return err(refusal('Source amount must not be negative', { kind: 'negative_amount' }));
  if (input.sourceAmountMinor === 0n) return err(refusal('Source amount must be greater than zero', { kind: 'zero_amount' }));
  if (input.markupBps !== undefined && input.markupBps < 0n) {
    return err(refusal('Markup must not be negative', { kind: 'negative_markup' }));
  }
  const markupBps = input.markupBps ?? 0n;
  if (markupBps > MAX_MARKUP_BPS) return err(refusal('Markup exceeds the allowed maximum', { kind: 'markup_too_large' }));
  if (input.rateNumerator <= 0n || input.rateDenominator <= 0n) {
    return err(refusal('Rate numerator and denominator must be positive', { kind: 'non_positive_rate' }));
  }
  if (!isRealCalendarDate(input.rateEffectiveDate)) {
    return err(refusal('Rate effective date is invalid', { kind: 'invalid_effective_date' }));
  }

  const roundingMode = input.roundingMode ?? 'cent';
  const numerator = input.sourceAmountMinor * input.rateNumerator * (10_000n + markupBps);
  const denominator = input.rateDenominator * 10_000n;
  const centAmount = roundedHalfUp(numerator, denominator);
  if (centAmount < 1n) return err(refusal('Rounded result is below one minor unit', { kind: 'result_below_one_minor_unit' }));
  const targetAmountMinor = targetAmountAfterRounding(numerator, denominator, roundingMode);
  if (targetAmountMinor < 1n) return err(refusal('Rounded result is below one minor unit', { kind: 'result_below_one_minor_unit' }));
  if (targetAmountMinor > MAX_MINOR_AMOUNT) {
    return err(refusal('Rounded result exceeds the allowed maximum', { kind: 'result_above_maximum', maximum: MAX_MINOR_AMOUNT.toString() }));
  }

  const parsed = conversionProvenanceSchema.safeParse({
    sourceAmountMinor: input.sourceAmountMinor.toString(),
    sourceCurrency: input.sourceCurrency,
    targetAmountMinor: targetAmountMinor.toString(),
    targetCurrency: input.targetCurrency,
    rateBaseCurrency: input.rateBaseCurrency,
    rateQuoteCurrency: input.rateQuoteCurrency,
    rateNumerator: input.rateNumerator.toString(),
    rateDenominator: input.rateDenominator.toString(),
    rateSource: input.rateSource,
    rateEffectiveDate: input.rateEffectiveDate,
    markupBps: markupBps.toString(),
    roundingMode,
  });
  if (!parsed.success) return err(refusal('Rate effective date is invalid', { kind: 'invalid_effective_date' }));
  return ok({ targetAmountMinor, provenance: parsed.data });
};

const gcd = (left: bigint, right: bigint): bigint => {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
};

const reduce = (numerator: bigint, denominator: bigint): Rational => {
  const divisor = gcd(numerator, denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
};

const invert = (rate: Rational): Rational => reduce(rate.denominator, rate.numerator);

const multiply = (left: Rational, right: Rational): Rational =>
  reduce(left.numerator * right.numerator, left.denominator * right.denominator);

const rateKey = (baseCurrency: string, quoteCurrency: string): string => `${baseCurrency}:${quoteCurrency}`;

const malformedPublication = (): Result<DirectedRate[], PublicationNormalizationError> =>
  err(refusal('Publication is malformed', { kind: 'malformed_publication' }));

const fitsSignedBigint = (rate: Rational): boolean =>
  rate.numerator <= MAX_SIGNED_BIGINT && rate.denominator <= MAX_SIGNED_BIGINT;

const isBetween = (rate: Rational, minimumNumerator: bigint, minimumDenominator: bigint, maximumNumerator: bigint, maximumDenominator: bigint): boolean =>
  rate.numerator * minimumDenominator >= minimumNumerator * rate.denominator
  && rate.numerator * maximumDenominator <= maximumNumerator * rate.denominator;

const PLAUSIBILITY_BOUNDS = [
  { base: 'EUR', quote: 'PLN', minimum: { numerator: 1n, denominator: 1n }, maximum: { numerator: 10n, denominator: 1n } },
  { base: 'USD', quote: 'PLN', minimum: { numerator: 1n, denominator: 1n }, maximum: { numerator: 10n, denominator: 1n } },
  { base: 'EUR', quote: 'USD', minimum: { numerator: 1n, denominator: 2n }, maximum: { numerator: 2n, denominator: 1n } },
] as const;

const rateWithinPlausibilityBounds = (rate: PublicationRate): boolean => {
  const bounds = PLAUSIBILITY_BOUNDS.find((bound) => bound.base === rate.baseCurrency && bound.quote === rate.quoteCurrency);
  return bounds === undefined || isBetween(rate, bounds.minimum.numerator, bounds.minimum.denominator, bounds.maximum.numerator, bounds.maximum.denominator);
};

const localWarsawDate = (instant: Date): string => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: WARSAW_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  return `${year}-${month}-${day}`;
};

const calendarDayDifference = (later: string, earlier: string): number =>
  (Date.parse(`${later}T00:00:00.000Z`) - Date.parse(`${earlier}T00:00:00.000Z`)) / 86_400_000;

const hasZoneOffset = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)
  && isRealCalendarDate(value.slice(0, 10));

export const normalizePublication = (
  publication: RatePublication,
): Result<DirectedRate[], PublicationNormalizationError> => {
  const expected: readonly (readonly [SupportedCurrency, SupportedCurrency])[] = publication.source === 'nbp'
    ? [['EUR', 'PLN'], ['USD', 'PLN']]
    : [['EUR', 'PLN'], ['EUR', 'USD']];
  if (!isRealCalendarDate(publication.effectiveDate) || publication.rates.length !== expected.length) return malformedPublication();
  const direct = new Map<string, PublicationRate>();
  for (const rate of publication.rates) {
    if (!isSupportedCurrency(rate.baseCurrency) || !isSupportedCurrency(rate.quoteCurrency)
      || rate.baseCurrency === rate.quoteCurrency || rate.numerator <= 0n || rate.denominator <= 0n
      || rate.providerReference.length === 0 || !/^[\x00-\x7F]+$/.test(rate.providerReference)) return malformedPublication();
    const key = rateKey(rate.baseCurrency, rate.quoteCurrency);
    if (direct.has(key) || !expected.some(([base, quote]) => base === rate.baseCurrency && quote === rate.quoteCurrency)) {
      return malformedPublication();
    }
    direct.set(key, rate);
  }
  if (direct.size !== expected.length || expected.some(([base, quote]) => !direct.has(rateKey(base, quote)))) return malformedPublication();
  const references = new Set(publication.rates.map((rate) => rate.providerReference));
  const sharedReference = publication.rates[0]?.providerReference;
  if (sharedReference === undefined || references.size !== 1 || publication.rates.some((rate) => !rateWithinPlausibilityBounds(rate))) return malformedPublication();

  const normalized = SUPPORTED_CURRENCIES.flatMap((baseCurrency) => SUPPORTED_CURRENCIES
    .filter((quoteCurrency) => quoteCurrency !== baseCurrency)
    .map((quoteCurrency): DirectedRate | null => {
      const directRate = direct.get(rateKey(baseCurrency, quoteCurrency));
      if (directRate !== undefined) {
        const rational = reduce(directRate.numerator, directRate.denominator);
        if (!fitsSignedBigint(rational)) return null;
        return { ...directRate, ...rational, derivation: 'direct' };
      }

      const inverseRate = direct.get(rateKey(quoteCurrency, baseCurrency));
      if (inverseRate !== undefined) {
        const rational = invert(inverseRate);
        if (!fitsSignedBigint(rational)) return null;
        return {
          baseCurrency,
          quoteCurrency,
          ...rational,
          providerReference: inverseRate.providerReference,
          derivation: 'inverse',
        };
      }

      const viaCurrency = SUPPORTED_CURRENCIES.find((candidate) =>
        candidate !== baseCurrency && candidate !== quoteCurrency
        && (direct.has(rateKey(baseCurrency, candidate)) || direct.has(rateKey(candidate, baseCurrency)))
        && (direct.has(rateKey(candidate, quoteCurrency)) || direct.has(rateKey(quoteCurrency, candidate))));
      if (viaCurrency === undefined) return null;
      const reverseFirst = direct.get(rateKey(viaCurrency, baseCurrency));
      const first: Rational | undefined = direct.get(rateKey(baseCurrency, viaCurrency))
        ?? (reverseFirst === undefined ? undefined : invert(reverseFirst));
      const reverseSecond = direct.get(rateKey(quoteCurrency, viaCurrency));
      const second: Rational | undefined = direct.get(rateKey(viaCurrency, quoteCurrency))
        ?? (reverseSecond === undefined ? undefined : invert(reverseSecond));
      if (first === undefined || second === undefined) return null;
      const rational = multiply(first, second);
      if (!fitsSignedBigint(rational)) return null;
      return {
        baseCurrency,
        quoteCurrency,
        ...rational,
        providerReference: sharedReference,
        derivation: 'cross',
      };
    }));
  const rates = normalized.filter((rate): rate is DirectedRate => rate !== null);
  if (rates.length !== normalized.length || rates.some((rate) => !rateWithinPlausibilityBounds(rate))) return malformedPublication();
  return ok(rates);
};

interface RateFreshnessInput {
  effectiveDate: string;
  lastSuccessfulFetchAt: string;
  now: string;
}

export const isRateFresh = ({ effectiveDate, lastSuccessfulFetchAt, now }: RateFreshnessInput): boolean => {
  if (!isRealCalendarDate(effectiveDate) || !hasZoneOffset(lastSuccessfulFetchAt) || !hasZoneOffset(now)) return false;
  const fetchedAtMs = Date.parse(lastSuccessfulFetchAt);
  const nowMs = Date.parse(now);
  if (!Number.isFinite(fetchedAtMs) || !Number.isFinite(nowMs) || fetchedAtMs > nowMs) return false;
  if (nowMs - fetchedAtMs > MAX_FETCH_AGE_HOURS * 60 * 60 * 1000) return false;
  const nowWarsawDate = localWarsawDate(new Date(nowMs));
  const ageInDays = calendarDayDifference(nowWarsawDate, effectiveDate);
  return ageInDays >= 0 && ageInDays <= MAX_EFFECTIVE_DATE_AGE_DAYS;
};
