import { z } from 'zod';

import { err, ok, type RatePublication } from '#core/domain/index.js';
import type { RateProviderPort } from '#core/server/index.js';

import {
  decimalToRational,
  defaultRateProviderFetch,
  effectiveDateNotAfterFetchDay,
  fetchedBodyHash,
  isCalendarDate,
  malformedPublication,
  transportFailure,
  type RateProviderFetch,
} from './common.js';

const NBP_URL = 'https://api.nbp.pl/api/exchangerates/tables/a/?format=json';

const nbpRateSchema = z.object({
  currency: z.string(),
  code: z.string().regex(/^[A-Z]{3}$/),
  mid: z.number().finite().positive(),
}).strict();

const nbpTableSchema = z.object({
  table: z.literal('A'),
  no: z.string().min(1),
  effectiveDate: z.string(),
  rates: z.array(nbpRateSchema).min(1),
}).strict();

const exactMidSchema = z.string().regex(/^\d+(?:\.\d+)?$/).refine((value) => value.replace('.', '').length <= 100);

const rawRateEntries = (body: string): Map<string, string> => {
  const entries = new Map<string, string>();
  for (const match of body.matchAll(/\{[^{}]*\}/g)) {
    const source = match[0];
    const parsed: unknown = JSON.parse(source);
    const rate = nbpRateSchema.parse(parsed);
    if (/"(?:[^"\\]|\\.)*\\(?:[^"\\]|\\.)*"\s*:/.test(source)) throw new Error('Escaped keys are unsupported');
    const mids = [...source.matchAll(/"mid"\s*:\s*([^,}]+)/g)].map((value) => value[1]?.trim());
    if (mids.length !== 1 || mids[0] === undefined) throw new Error(`Missing exact mid for ${rate.code}`);
    const mid = exactMidSchema.parse(mids[0]);
    decimalToRational(mid);
    if (Number(mid) !== rate.mid) throw new Error(`Inexact mid for ${rate.code}`);
    if (entries.has(rate.code)) throw new Error(`Duplicate currency ${rate.code}`);
    entries.set(rate.code, mid);
  }
  return entries;
};

const parsePublication = (body: string, now: string): RatePublication => {
  const parsed: unknown = JSON.parse(body);
  if (!Array.isArray(parsed) || parsed.length !== 1) throw new Error('NBP response must contain one table');
  const table = nbpTableSchema.parse(parsed[0]);
  if (!isCalendarDate(table.effectiveDate) || !effectiveDateNotAfterFetchDay(table.effectiveDate, now)) throw new Error('Invalid NBP effective date');
  const exactMids = rawRateEntries(body);
  const required = ['EUR', 'USD'] as const;
  const rates = required.map((code) => {
    const rate = table.rates.find((entry) => entry.code === code);
    const exactMid = exactMids.get(code);
    if (rate === undefined || exactMid === undefined) throw new Error(`Missing currency ${code}`);
    const rational = decimalToRational(exactMid);
    return {
      baseCurrency: code,
      quoteCurrency: 'PLN' as const,
      ...rational,
      providerReference: table.no,
    };
  });
  if (new Set(table.rates.map((rate) => rate.code)).size !== table.rates.length) throw new Error('Duplicate currency');
  return { source: 'nbp', effectiveDate: table.effectiveDate, fetchedAt: now, rates, rawSha256: fetchedBodyHash(body) };
};

export const createNbpRateProvider = (fetchImpl: RateProviderFetch = defaultRateProviderFetch): RateProviderPort => ({
  fetchPublication: async (now) => {
    let response;
    try {
      response = await fetchImpl(NBP_URL, { headers: { accept: 'application/json' } });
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
