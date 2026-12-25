import { describe, expect, it } from 'vitest';

import { exchangeRateSnapshotSchema, ok } from '#core/domain/index.js';

import { createFakeNbpInvoiceRates, createNbpInvoiceRates, fakeNbpRatesFetch, type PublishedNbpRate } from './nbp-invoice-rate.js';

const EUR: readonly PublishedNbpRate[] = [
  { no: '243/A/NBP/2026', effectiveDate: '2026-12-16', mid: 4.2401 },
  { no: '244/A/NBP/2026', effectiveDate: '2026-12-17', mid: 4.2455 },
  { no: '245/A/NBP/2026', effectiveDate: '2026-12-18', mid: 4.2512 },
  { no: '246/A/NBP/2026', effectiveDate: '2026-12-21', mid: 4.25 },
  { no: '247/A/NBP/2026', effectiveDate: '2026-12-22', mid: 4.2533 },
  { no: '248/A/NBP/2026', effectiveDate: '2026-12-23', mid: 4.2601 },
  { no: '249/A/NBP/2026', effectiveDate: '2026-12-28', mid: 4.2702 },
  { no: '250/A/NBP/2026', effectiveDate: '2026-12-29', mid: 4.2688 },
  { no: '251/A/NBP/2026', effectiveDate: '2026-12-30', mid: 4.2644 },
  { no: '252/A/NBP/2026', effectiveDate: '2026-12-31', mid: 4.2599 },
  { no: '001/A/NBP/2027', effectiveDate: '2027-01-04', mid: 4.2611 },
];

const clock = () => new Date('2026-12-30T09:00:00.000Z');

describe('NBP table A rate for an invoice', () => {
  it.each([
    ['a weekday takes the previous working day', '2026-12-17', '243/A/NBP/2026', '2026-12-16', '4.2401'],
    ['a Monday takes the Friday table', '2026-12-21', '245/A/NBP/2026', '2026-12-18', '4.2512'],
    ['a Sunday takes the Friday table', '2026-12-20', '245/A/NBP/2026', '2026-12-18', '4.2512'],
    ['the day after Christmas holidays skips 24 to 27 December', '2026-12-28', '248/A/NBP/2026', '2026-12-23', '4.2601'],
    ['a tax point on Christmas Day takes the last table before it', '2026-12-25', '248/A/NBP/2026', '2026-12-23', '4.2601'],
    ['the first working day of a year takes the last table of the old year', '2027-01-04', '252/A/NBP/2026', '2026-12-31', '4.2599'],
    ['New Year holiday takes the last table of the old year', '2027-01-02', '252/A/NBP/2026', '2026-12-31', '4.2599'],
  ])('%s', async (_name, taxPointDate, tableNumber, effectiveDate, rate) => {
    const rates = createNbpInvoiceRates(fakeNbpRatesFetch({ EUR }), clock);

    expect(await rates.midRateBefore('EUR', taxPointDate)).toStrictEqual({
      ok: true,
      value: {
        source: 'NBP_A', currency: 'EUR', tableNumber, effectiveDate, rate,
        rateScaled: Number(rate.replace('.', '')), taxPointDate, fetchedAt: '2026-12-30T09:00:00.000Z',
      },
    });
  });

  it('never uses the table published on the tax point day itself', async () => {
    const rates = createNbpInvoiceRates(fakeNbpRatesFetch({ EUR }), clock);

    const result = await rates.midRateBefore('EUR', '2026-12-22');
    expect(result.ok && result.value.effectiveDate).toBe('2026-12-21');
    expect(result.ok && result.value.rate).toBe('4.2500');
  });

  it.each([
    ['a whole number', '4.0000', '4.0000', 40_000],
    ['one decimal', '4.5000', '4.5000', 45_000],
    ['two decimals', '4.2500', '4.2500', 42_500],
    ['three decimals', '4.2510', '4.2510', 42_510],
  ])('stores four decimals for a published rate of %s', async (_name, publishedMid, rate, rateScaled) => {
    const rates = createNbpInvoiceRates(async () => ({
      status: 200,
      bytes: async () => new TextEncoder().encode(`{"table":"A","code":"EUR","rates":[{"no":"246/A/NBP/2026","effectiveDate":"2026-12-21","mid":${publishedMid}}]}`),
    }), clock);

    const result = await rates.midRateBefore('EUR', '2026-12-22');

    expect(result).toStrictEqual(ok({
      source: 'NBP_A', currency: 'EUR', tableNumber: '246/A/NBP/2026', effectiveDate: '2026-12-21', rate, rateScaled,
      taxPointDate: '2026-12-22', fetchedAt: '2026-12-30T09:00:00.000Z',
    }));
    expect(result.ok && exchangeRateSnapshotSchema.safeParse(result.value).success).toBe(true);
  });

  it('asks for a bounded window ending the day before the tax point and caches the answer', async () => {
    const calls: string[] = [];
    const rates = createNbpInvoiceRates(fakeNbpRatesFetch({ EUR }, calls), clock);

    await rates.midRateBefore('EUR', '2026-12-28');
    await rates.midRateBefore('EUR', '2026-12-28');

    expect(calls).toStrictEqual(['https://api.nbp.pl/api/exchangerates/rates/a/eur/2026-12-18/2026-12-27/?format=json']);
  });

  it('fails visibly and retryably when no table is published in the window', async () => {
    const calls: string[] = [];
    const rates = createNbpInvoiceRates(fakeNbpRatesFetch({ EUR }, calls), clock);

    const first = await rates.midRateBefore('USD', '2026-12-28');
    await rates.midRateBefore('USD', '2026-12-28');

    expect(first).toStrictEqual({
      ok: false,
      error: {
        code: 'exchange_rate_unavailable',
        message: 'No NBP table A rate for USD before 2026-12-28: no table published between 2026-12-18 and 2026-12-27. Retry later.',
      },
    });
    expect(calls).toHaveLength(2);
  });

  it.each([
    ['a transport failure', async () => { throw new Error('offline'); }, 'NBP did not respond'],
    ['a server error', async () => ({ status: 503, bytes: async () => new Uint8Array() }), 'NBP answered 503'],
    ['a malformed answer', async () => ({ status: 200, bytes: async () => new TextEncoder().encode('{"table":"A"}') }), 'NBP response is malformed'],
    ['another currency', async () => ({
      status: 200,
      bytes: async () => new TextEncoder().encode(JSON.stringify({ table: 'A', code: 'USD', rates: [{ no: '1/A/NBP/2026', effectiveDate: '2026-12-18', mid: 3.6 }] })),
    }), 'NBP answered for another currency'],
    ['a rate with more than four decimals', async () => ({
      status: 200,
      bytes: async () => new TextEncoder().encode(JSON.stringify({ table: 'A', code: 'EUR', rates: [{ no: '1/A/NBP/2026', effectiveDate: '2026-12-18', mid: 4.25123 }] })),
    }), 'no usable rate in the NBP answer'],
  ] as const)('never guesses a rate after %s', async (_name, fetchImpl, reason) => {
    const result = await createNbpInvoiceRates(fetchImpl, clock).midRateBefore('EUR', '2026-12-21');

    expect(result).toStrictEqual({
      ok: false,
      error: { code: 'exchange_rate_unavailable', message: `No NBP table A rate for EUR before 2026-12-21: ${reason}. Retry later.` },
    });
  });
});

describe('development NBP rates', () => {
  it('publishes a fixed rate on every weekday so the Friday table serves a Monday tax point', async () => {
    expect(await createFakeNbpInvoiceRates({ EUR: 4.25, USD: 3.95, GBP: 5.05 }, () => new Date('2026-12-21T10:00:00.000Z')).midRateBefore('EUR', '2026-12-21')).toEqual(ok({
      source: 'NBP_A', currency: 'EUR', tableNumber: 'FAKE/A/NBP/2026-12-18', effectiveDate: '2026-12-18', rate: '4.2500', rateScaled: 42_500, taxPointDate: '2026-12-21', fetchedAt: '2026-12-21T10:00:00.000Z',
    }));
  });
});
