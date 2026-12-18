import { z } from 'zod';

import { SUPPORTED_CURRENCIES } from './product.js';
import { err, ok, type Result } from './result.js';

export const supportedCurrencySchema = z.enum(SUPPORTED_CURRENCIES);

export type SupportedCurrency = z.infer<typeof supportedCurrencySchema>;

export const roundingModeSchema = z.enum(['cent', 'whole', 'ending_90', 'ending_99']);

export type RoundingMode = z.infer<typeof roundingModeSchema>;

export type RateSource = 'nbp' | 'ecb';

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

export interface ConversionResult {
  targetAmountMinor: bigint;
  provenance: ConversionProvenance;
}

export const decimalStringSchema = z.string().regex(/^(0|[1-9]\d*)$/, 'Expected a non-negative decimal integer');

export const conversionProvenanceSchema = z.object({
  sourceAmountMinor: decimalStringSchema,
  sourceCurrency: supportedCurrencySchema,
  targetAmountMinor: decimalStringSchema,
  targetCurrency: supportedCurrencySchema,
  rateBaseCurrency: supportedCurrencySchema,
  rateQuoteCurrency: supportedCurrencySchema,
  rateNumerator: decimalStringSchema,
  rateDenominator: decimalStringSchema,
  rateSource: z.enum(['nbp', 'ecb']),
  rateEffectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a calendar date'),
  markupBps: decimalStringSchema,
  roundingMode: roundingModeSchema,
});

export type ConversionProvenance = z.infer<typeof conversionProvenanceSchema>;

export type ConversionRefusal =
  | { kind: 'unsupported_currency'; currency: string }
  | { kind: 'equal_currencies'; currency: string }
  | { kind: 'rate_direction_mismatch' }
  | { kind: 'zero_amount' }
  | { kind: 'negative_amount' }
  | { kind: 'negative_markup' }
  | { kind: 'non_positive_rate' }
  | { kind: 'result_below_one_minor_unit' }
  | { kind: 'result_above_maximum'; maximum: bigint };

const MAX_MINOR_AMOUNT = 2_147_483_647n;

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
  if (!isSupportedCurrency(input.sourceCurrency)) return err({ kind: 'unsupported_currency', currency: input.sourceCurrency });
  if (!isSupportedCurrency(input.targetCurrency)) return err({ kind: 'unsupported_currency', currency: input.targetCurrency });
  if (input.sourceCurrency === input.targetCurrency) return err({ kind: 'equal_currencies', currency: input.sourceCurrency });
  if (input.rateBaseCurrency !== input.sourceCurrency || input.rateQuoteCurrency !== input.targetCurrency) {
    return err({ kind: 'rate_direction_mismatch' });
  }
  if (input.sourceAmountMinor < 0n) return err({ kind: 'negative_amount' });
  if (input.sourceAmountMinor === 0n) return err({ kind: 'zero_amount' });
  if (input.markupBps !== undefined && input.markupBps < 0n) return err({ kind: 'negative_markup' });
  if (input.rateNumerator <= 0n || input.rateDenominator <= 0n) return err({ kind: 'non_positive_rate' });

  const markupBps = input.markupBps ?? 0n;
  const roundingMode = input.roundingMode ?? 'cent';
  const numerator = input.sourceAmountMinor * input.rateNumerator * (10_000n + markupBps);
  const denominator = input.rateDenominator * 10_000n;
  const centAmount = roundedHalfUp(numerator, denominator);
  if (centAmount < 1n) return err({ kind: 'result_below_one_minor_unit' });
  const targetAmountMinor = targetAmountAfterRounding(numerator, denominator, roundingMode);
  if (targetAmountMinor < 1n) return err({ kind: 'result_below_one_minor_unit' });
  if (targetAmountMinor > MAX_MINOR_AMOUNT) return err({ kind: 'result_above_maximum', maximum: MAX_MINOR_AMOUNT });

  const provenance = conversionProvenanceSchema.parse({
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
  return ok({ targetAmountMinor, provenance });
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

export const normalizePublication = (publication: RatePublication): DirectedRate[] => {
  const direct = new Map<string, PublicationRate>();
  for (const rate of publication.rates) direct.set(rateKey(rate.baseCurrency, rate.quoteCurrency), rate);

  return SUPPORTED_CURRENCIES.flatMap((baseCurrency) => SUPPORTED_CURRENCIES
    .filter((quoteCurrency) => quoteCurrency !== baseCurrency)
    .map((quoteCurrency): DirectedRate => {
      const directRate = direct.get(rateKey(baseCurrency, quoteCurrency));
      if (directRate !== undefined) {
        return {
          ...directRate,
          ...reduce(directRate.numerator, directRate.denominator),
          derivation: 'direct',
        };
      }

      const inverseRate = direct.get(rateKey(quoteCurrency, baseCurrency));
      if (inverseRate !== undefined) {
        const rational = invert(inverseRate);
        return {
          baseCurrency,
          quoteCurrency,
          ...rational,
          providerReference: inverseRate.providerReference,
          derivation: 'inverse',
        };
      }

      const viaCurrency = SUPPORTED_CURRENCIES.find((candidate) => {
        if (candidate === baseCurrency || candidate === quoteCurrency) return false;
        return direct.has(rateKey(baseCurrency, candidate)) || direct.has(rateKey(candidate, baseCurrency));
      });
      if (viaCurrency === undefined) throw new Error(`Cannot derive ${baseCurrency}/${quoteCurrency}`);
      const directFirst = direct.get(rateKey(baseCurrency, viaCurrency));
      const reverseFirst = direct.get(rateKey(viaCurrency, baseCurrency));
      const first = directFirst ?? (reverseFirst === undefined ? undefined : invert(reverseFirst));
      const directSecond = direct.get(rateKey(viaCurrency, quoteCurrency));
      const reverseSecond = direct.get(rateKey(quoteCurrency, viaCurrency));
      const second = directSecond ?? (reverseSecond === undefined ? undefined : invert(reverseSecond));
      if (first === undefined || second === undefined) throw new Error(`Cannot derive ${baseCurrency}/${quoteCurrency}`);
      const rational = multiply(first, second);
      return {
        baseCurrency,
        quoteCurrency,
        ...rational,
        providerReference: `${first.numerator.toString()}/${first.denominator.toString()}×${second.numerator.toString()}/${second.denominator.toString()}`,
        derivation: 'cross',
      };
    }));
};

export const isRateFresh = (fetchedAt: string, now: string, limitHours = 72): boolean => {
  const fetchedAtMs = Date.parse(fetchedAt);
  const nowMs = Date.parse(now);
  if (!Number.isFinite(fetchedAtMs) || !Number.isFinite(nowMs) || limitHours < 0) return false;
  return fetchedAtMs <= nowMs && nowMs - fetchedAtMs <= limitHours * 60 * 60 * 1000;
};
