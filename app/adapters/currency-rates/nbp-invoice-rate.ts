import { z } from 'zod';

import {
  err,
  exchangeRateUnavailable,
  ok,
  parseScaledRate,
  RATE_SCALE,
  rateLookupWindow,
  type ExchangeRateSnapshot,
  type ForeignInvoiceCurrency,
} from '#core/domain/index.js';
import type { InvoiceExchangeRatePort } from '#core/server/index.js';

import { decodeRateResponse, defaultRateProviderFetch, isCalendarDate, MAX_RATE_RESPONSE_BYTES, type RateProviderFetch } from './common.js';

const NBP_RATES_URL = 'https://api.nbp.pl/api/exchangerates/rates/a';
const CACHE_LIMIT = 512;

const nbpSeriesSchema = z.object({
  table: z.literal('A'),
  code: z.string(),
  rates: z.array(z.object({
    no: z.string().min(1).max(64),
    effectiveDate: z.string().refine(isCalendarDate),
    mid: z.number().finite().positive(),
  })).max(31),
});

const unavailable = (currency: ForeignInvoiceCurrency, taxPointDate: string, reason: string) =>
  err(exchangeRateUnavailable(`No NBP table A rate for ${currency} before ${taxPointDate}: ${reason}. Retry later.`));

const formatScaled = (scaled: number): string =>
  `${String(Math.trunc(scaled / RATE_SCALE))}.${String(scaled % RATE_SCALE).padStart(4, '0')}`;

export const createNbpInvoiceRates = (
  fetchImpl: RateProviderFetch = defaultRateProviderFetch,
  clock: () => Date = () => new Date(),
): InvoiceExchangeRatePort => {
  const cache = new Map<string, ExchangeRateSnapshot>();
  return {
    midRateBefore: async (currency, taxPointDate) => {
      if (!isCalendarDate(taxPointDate)) return unavailable(currency, taxPointDate, 'invalid tax point date');
      const key = `${currency}:${taxPointDate}`;
      const cached = cache.get(key);
      if (cached !== undefined) return ok(cached);
      const { from, to } = rateLookupWindow(taxPointDate);
      let response;
      try {
        response = await fetchImpl(`${NBP_RATES_URL}/${currency.toLowerCase()}/${from}/${to}/?format=json`, { headers: { accept: 'application/json' } });
      } catch {
        return unavailable(currency, taxPointDate, 'NBP did not respond');
      }
      if (response.status === 404) return unavailable(currency, taxPointDate, `no table published between ${from} and ${to}`);
      if (response.status !== 200) return unavailable(currency, taxPointDate, `NBP answered ${String(response.status)}`);
      let series;
      try {
        const bytes = await response.bytes();
        if (bytes.length > MAX_RATE_RESPONSE_BYTES) return unavailable(currency, taxPointDate, 'NBP response is too large');
        series = nbpSeriesSchema.parse(JSON.parse(decodeRateResponse(bytes)));
      } catch {
        return unavailable(currency, taxPointDate, 'NBP response is malformed');
      }
      if (series.code.toUpperCase() !== currency) return unavailable(currency, taxPointDate, 'NBP answered for another currency');
      const last = series.rates.filter((rate) => rate.effectiveDate < taxPointDate).at(-1);
      const rateScaled = last === undefined ? null : parseScaledRate(String(last.mid));
      if (last === undefined || rateScaled === null) return unavailable(currency, taxPointDate, 'no usable rate in the NBP answer');
      const snapshot: ExchangeRateSnapshot = {
        source: 'NBP_A',
        currency,
        tableNumber: last.no,
        effectiveDate: last.effectiveDate,
        rate: formatScaled(rateScaled),
        rateScaled,
        taxPointDate,
        fetchedAt: clock().toISOString(),
      };
      if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value ?? key);
      cache.set(key, snapshot);
      return ok(snapshot);
    },
  };
};

export interface PublishedNbpRate {
  no: string;
  effectiveDate: string;
  mid: number;
}

export const fakeNbpRatesFetch = (
  published: Readonly<Partial<Record<ForeignInvoiceCurrency, readonly PublishedNbpRate[]>>>,
  calls: string[] = [],
): RateProviderFetch => async (url) => {
  calls.push(url);
  const match = /\/rates\/a\/([a-z]{3})\/(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})\/\?format=json$/u.exec(url);
  const code = match?.[1]?.toUpperCase();
  const series = Object.entries(published).find(([currency]) => currency === code)?.[1] ?? [];
  const rates = series.filter((rate) => rate.effectiveDate >= (match?.[2] ?? '') && rate.effectiveDate <= (match?.[3] ?? ''));
  const body = rates.length === 0
    ? '404 NotFound - Not Found - Brak danych'
    : JSON.stringify({ table: 'A', currency: 'fake', code, rates });
  return { status: rates.length === 0 ? 404 : 200, bytes: async () => new TextEncoder().encode(body) };
};

const weekdaysBetween = (from: string, to: string): string[] => {
  const days: string[] = [];
  for (let day = new Date(`${from}T00:00:00.000Z`); day.toISOString().slice(0, 10) <= to; day.setUTCDate(day.getUTCDate() + 1)) {
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) days.push(day.toISOString().slice(0, 10));
  }
  return days;
};

export const createFakeNbpInvoiceRates = (
  mid: Readonly<Record<ForeignInvoiceCurrency, number>> = { EUR: 4.25, USD: 3.95, GBP: 5.05 },
  clock: () => Date = () => new Date(),
): InvoiceExchangeRatePort => createNbpInvoiceRates(async (url) => {
  const match = /\/rates\/a\/[a-z]{3}\/(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})\//u.exec(url);
  const days = weekdaysBetween(match?.[1] ?? '', match?.[2] ?? '');
  const series = (rate: number) => days.map((effectiveDate) => ({ no: `FAKE/A/NBP/${effectiveDate}`, effectiveDate, mid: rate }));
  return fakeNbpRatesFetch({ EUR: series(mid.EUR), USD: series(mid.USD), GBP: series(mid.GBP) })(url);
}, clock);
