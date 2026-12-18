import { DOMParser, type Element as XmlElement } from '@xmldom/xmldom';
import { z } from 'zod';

import { err, ok, type RatePublication } from '#core/domain/index.js';
import type { RateProviderPort } from '#core/server/index.js';

import {
  decodeRateResponse,
  decimalToRational,
  defaultRateProviderFetch,
  effectiveDateNotAfterFetchDay,
  fetchedBodyHash,
  isCalendarDate,
  malformedPublication,
  MAX_RATE_RESPONSE_BYTES,
  MAX_RATE_ROWS,
  RateResponseTooLarge,
  transportFailure,
  type RateProviderFetch,
} from './common.js';

const ECB_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';

const ecbDateSchema = z.string().refine(isCalendarDate, 'Expected a real calendar date');
const ecbRateSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  rate: z.string().regex(/^\d+(?:\.\d+)?$/).refine((value) => value.replace('.', '').length <= 100),
}).strict();

const directElements = (parent: XmlElement): XmlElement[] => Array.from(parent.childNodes)
  .filter((node): node is XmlElement => node.nodeType === 1);

const parsePublication = (body: string, bodyBytes: Uint8Array, now: string): RatePublication => {
  if (/<!DOCTYPE|<!ENTITY/i.test(body)) throw new Error('External XML declarations are unsupported');
  const errors: string[] = [];
  const document = new DOMParser({ onError: (message) => errors.push(message) }).parseFromString(body, 'application/xml');
  if (errors.length > 0 || document.documentElement?.localName !== 'Envelope'
    || document.documentElement.namespaceURI !== 'http://www.gesmes.org/xml/2002-08-01') throw new Error('Invalid ECB XML envelope');
  const rootCubes = directElements(document.documentElement).filter((element) => element.nodeName === 'Cube');
  const dayCubes = rootCubes.flatMap((cube) => directElements(cube))
    .filter((element) => element.nodeName === 'Cube' && element.hasAttribute('time'));
  const allDatedCubes = [...document.getElementsByTagName('Cube')].filter((element) => element.hasAttribute('time'));
  if (dayCubes.length !== 1 || allDatedCubes.length !== 1) throw new Error('ECB response must contain one dated day');
  const dayCube = dayCubes[0];
  if (dayCube === undefined) throw new Error('Missing ECB day');
  const effectiveDate = ecbDateSchema.parse(dayCube.getAttribute('time'));
  if (!effectiveDateNotAfterFetchDay(effectiveDate, now)) throw new Error('Invalid ECB effective date');
  const entries = directElements(dayCube);
  if (entries.length > MAX_RATE_ROWS || entries.some((entry) => entry.nodeName !== 'Cube')) throw new Error('Malformed ECB rates');
  const seen = new Set<string>();
  const rates = new Map<string, { numerator: bigint; denominator: bigint }>();
  for (const entry of entries) {
    const attributes = ecbRateSchema.parse({ currency: entry.getAttribute('currency'), rate: entry.getAttribute('rate') });
    if (seen.has(attributes.currency)) throw new Error(`Duplicate currency ${attributes.currency}`);
    seen.add(attributes.currency);
    rates.set(attributes.currency, decimalToRational(attributes.rate));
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
  return { source: 'ecb', effectiveDate, fetchedAt: now, rates: selected, rawSha256: fetchedBodyHash(bodyBytes) };
};

export const createEcbRateProvider = (fetchImpl: RateProviderFetch = defaultRateProviderFetch): RateProviderPort => ({
  fetchPublication: async (now) => {
    let response;
    try {
      response = await fetchImpl(ECB_URL, { headers: { accept: 'application/xml' } });
    } catch (cause) {
      return err(transportFailure(cause));
    }
    if (response.status !== 200) return err({ kind: 'unexpected_status', status: response.status });
    let bodyBytes;
    try {
      bodyBytes = await response.bytes();
    } catch (cause) {
      if (cause instanceof RateResponseTooLarge) return err(malformedPublication(cause));
      return err(transportFailure(cause));
    }
    if (bodyBytes.length > MAX_RATE_RESPONSE_BYTES) {
      return err(malformedPublication('Rate response is too large'));
    }
    try {
      const body = decodeRateResponse(bodyBytes);
      return ok(parsePublication(body, bodyBytes, now));
    } catch (cause) {
      return err(malformedPublication(cause));
    }
  },
});
