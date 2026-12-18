import { DOMParser } from '@xmldom/xmldom';

import { err, ok, type RatePublication } from '#core/domain/index.js';
import type { RateProviderPort } from '#core/server/index.js';

import {
  decimalToRational,
  defaultRateProviderFetch,
  fetchedBodyHash,
  isCalendarDate,
  malformedPublication,
  transportFailure,
  type RateProviderFetch,
} from './common.js';

const ECB_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';

const parsePublication = (body: string, now: string): RatePublication => {
  if (/<!DOCTYPE|<!ENTITY/i.test(body)) throw new Error('External XML declarations are unsupported');
  const errors: string[] = [];
  const document = new DOMParser({ onError: (message) => errors.push(message) }).parseFromString(body, 'application/xml');
  if (errors.length > 0) throw new Error('Invalid ECB XML');
  const timeCube = [...document.getElementsByTagName('Cube')]
    .find((element) => element.getAttribute('time') !== null);
  const effectiveDate = timeCube?.getAttribute('time');
  if (effectiveDate === null || effectiveDate === undefined || !isCalendarDate(effectiveDate)) throw new Error('Invalid ECB effective date');
  const entries = [...(timeCube?.getElementsByTagName('Cube') ?? [])];
  const seen = new Set<string>();
  const rates = new Map<string, { numerator: bigint; denominator: bigint }>();
  for (const entry of entries) {
    const currency = entry.getAttribute('currency');
    const rate = entry.getAttribute('rate');
    if (currency === null || rate === null || !/^[A-Z]{3}$/.test(currency)) throw new Error('Malformed ECB rate');
    if (seen.has(currency)) throw new Error(`Duplicate currency ${currency}`);
    seen.add(currency);
    rates.set(currency, decimalToRational(rate));
  }
  const required = ['PLN', 'USD'] as const;
  const selected = required.map((currency) => {
    const rational = rates.get(currency);
    if (rational === undefined) throw new Error(`Missing currency ${currency}`);
    return {
      baseCurrency: 'EUR' as const,
      quoteCurrency: currency,
      ...rational,
      providerReference: 'eurofxref-daily',
    };
  });
  return { source: 'ecb', effectiveDate, fetchedAt: now, rates: selected, rawSha256: fetchedBodyHash(body) };
};

export const createEcbRateProvider = (fetchImpl: RateProviderFetch = defaultRateProviderFetch): RateProviderPort => ({
  fetchPublication: async (now) => {
    let response;
    try {
      response = await fetchImpl(ECB_URL, { headers: { accept: 'application/xml' } });
    } catch (cause) {
      return err(transportFailure(cause));
    }
    if (response.status === 404) return ok({ kind: 'not_published' });
    if (response.status !== 200) return err({ kind: 'unexpected_status', status: response.status });
    let body;
    try {
      body = await response.text();
    } catch (cause) {
      return err(transportFailure(cause));
    }
    try {
      return ok(parsePublication(body, now));
    } catch (cause) {
      return err(malformedPublication(cause));
    }
  },
});
