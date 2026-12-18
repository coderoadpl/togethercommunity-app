import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { normalizePublication, type RatePublication } from '#core/domain/index.js';
import type { RateProviderOutcome } from '#core/server/index.js';

import { createEcbRateProvider } from './ecb.js';
import { createNbpRateProvider } from './nbp.js';
import type { RateProviderFetch, RateProviderHttpResponse } from './common.js';

const nbpFixture = readFileSync(new URL('./fixtures/nbp-table-a.json', import.meta.url), 'utf8');
const ecbFixture = readFileSync(new URL('./fixtures/ecb-daily.xml', import.meta.url), 'utf8');
const NOW = '2026-12-18T12:00:00.000Z';

const response = (status: number, body: string): RateProviderHttpResponse => ({ status, text: async () => body });
const fetchReturning = (value: RateProviderHttpResponse): RateProviderFetch => async () => value;
const fetchThrowing = (cause: Error): RateProviderFetch => async () => { throw cause; };

const nbpBody = (changes: (body: string) => string = (body) => body): string => changes(nbpFixture);
const ecbBody = (changes: (body: string) => string = (body) => body): string => changes(ecbFixture);
const isPublished = (value: RateProviderOutcome): value is RatePublication => !('kind' in value);

describe('createNbpRateProvider', () => {
  it('parses the saved table A fixture and hashes the raw body', async () => {
    const result = await createNbpRateProvider(fetchReturning(response(200, nbpFixture))).fetchPublication(NOW);
    expect(result.ok).toBe(true);
    if (!result.ok || !isPublished(result.value)) throw new Error('expected publication');
    expect(result.value).toMatchObject({ source: 'nbp', effectiveDate: '2026-12-17', fetchedAt: NOW, rawSha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(result.value.rates).toEqual([
      { baseCurrency: 'EUR', quoteCurrency: 'PLN', numerator: 5563n, denominator: 1250n, providerReference: '245/A/NBP/2026' },
      { baseCurrency: 'USD', quoteCurrency: 'PLN', numerator: 41587n, denominator: 10000n, providerReference: '245/A/NBP/2026' },
    ]);
    const normalized = normalizePublication(result.value);
    expect(normalized.ok).toBe(true);
    if (normalized.ok) expect(normalized.value).toHaveLength(6);
  });

  it('returns not_published for the documented 404 answer', async () => {
    expect(await createNbpRateProvider(fetchReturning(response(404, ''))).fetchPublication(NOW)).toEqual({ ok: true, value: { kind: 'not_published' } });
  });

  it('returns typed failures for transport, status, and malformed responses', async () => {
    expect(await createNbpRateProvider(fetchThrowing(new Error('offline'))).fetchPublication(NOW)).toEqual({ ok: false, error: { kind: 'transport_failure', message: 'offline' } });
    expect(await createNbpRateProvider(fetchReturning(response(503, ''))).fetchPublication(NOW)).toEqual({ ok: false, error: { kind: 'unexpected_status', status: 503 } });
    expect(await createNbpRateProvider(fetchReturning(response(200, 'not json'))).fetchPublication(NOW)).toMatchObject({ ok: false, error: { kind: 'malformed_publication' } });
  });

  it.each([
    ['missing currency', (body: string) => body.replace(/\{"currency":"euro"[^}]+\},?/, '')],
    ['duplicate currency', (body: string) => body.replace(']}]', ',{"currency":"duplicate","code":"EUR","mid":4.4504}]}]')],
    ['non-positive rate', (body: string) => body.replace('"code":"EUR","mid":4.4504', '"code":"EUR","mid":0')],
    ['non-positive unselected rate', (body: string) => body.replace('"code":"THB","mid":0.1221', '"code":"THB","mid":0')],
    ['lowercase exponent', (body: string) => body.replace('"code":"EUR","mid":4.4504', '"code":"EUR","mid":4.4504e-2')],
    ['uppercase exponent', (body: string) => body.replace('"code":"EUR","mid":4.4504', '"code":"EUR","mid":4.4504E+2')],
    ['exponent value', (body: string) => body.replace('"code":"EUR","mid":4.4504', '"code":"EUR","mid":4.4504e1')],
    ['repeated mid key', (body: string) => body.replace('"code":"EUR","mid":4.4504', '"code":"EUR","mid":4.4504,"mid":4.4504')],
    ['escaped mid key', (body: string) => body.replace('"code":"EUR","mid":4.4504', '"code":"EUR","m\\u0069d":4.4504')],
    ['escaped repeated mid key', (body: string) => body.replace('"code":"EUR","mid":4.4504', '"code":"EUR","mid":4.4504,"m\\u0069d":4.4504')],
  ])('rejects %s', async (_label, change) => {
    const result = await createNbpRateProvider(fetchReturning(response(200, nbpBody(change)))).fetchPublication(NOW);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected malformed publication');
    expect(result.error.kind).toBe('malformed_publication');
  });

  it('preserves an exact long decimal that a floating-point round trip cannot represent', async () => {
    const body = '[{"table":"A","no":"1/A/NBP/2026","effectiveDate":"2026-12-17","rates":[{"currency":"euro","code":"EUR","mid":4.450400000000000001},{"currency":"dollar","code":"USD","mid":4.2300}]}]';
    const result = await createNbpRateProvider(fetchReturning(response(200, body))).fetchPublication(NOW);
    if (!result.ok || !isPublished(result.value)) throw new Error('expected publication');
    const publication = result.value;
    expect(publication.rates[0]).toMatchObject({ numerator: 4_450_400_000_000_000_001n, denominator: 1_000_000_000_000_000_000n });
  });

  it('parses exact decimal text including four decimals and trailing zeros', async () => {
    const body = '[{"table":"A","no":"1/A/NBP/2026","effectiveDate":"2026-12-17","rates":[{"currency":"euro","code":"EUR","mid":4.2345},{"currency":"dollar","code":"USD","mid":4.2300}]}]';
    const result = await createNbpRateProvider(fetchReturning(response(200, body))).fetchPublication(NOW);
    expect(result.ok).toBe(true);
    if (!result.ok || !isPublished(result.value)) throw new Error('expected publication');
    expect(result.value.rates).toMatchObject([
      { baseCurrency: 'EUR', numerator: 8469n, denominator: 2000n },
      { baseCurrency: 'USD', numerator: 423n, denominator: 100n },
    ]);
  });
});

describe('createEcbRateProvider', () => {
  it('parses the saved daily XML fixture and normalizes its six directions', async () => {
    const result = await createEcbRateProvider(fetchReturning(response(200, ecbFixture))).fetchPublication(NOW);
    expect(result.ok).toBe(true);
    if (!result.ok || !isPublished(result.value)) throw new Error('expected publication');
    expect(result.value).toMatchObject({ source: 'ecb', effectiveDate: '2026-12-17', fetchedAt: NOW, rawSha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(result.value.rates).toEqual([
      { baseCurrency: 'EUR', quoteCurrency: 'PLN', numerator: 8913n, denominator: 2000n, providerReference: 'eurofxref-daily' },
      { baseCurrency: 'EUR', quoteCurrency: 'USD', numerator: 10711n, denominator: 10000n, providerReference: 'eurofxref-daily' },
    ]);
    const normalized = normalizePublication(result.value);
    expect(normalized.ok).toBe(true);
    if (normalized.ok) expect(normalized.value).toHaveLength(6);
  });

  it('returns not_published for a 404 and typed failures for other transport errors', async () => {
    expect(await createEcbRateProvider(fetchReturning(response(404, ''))).fetchPublication(NOW)).toEqual({ ok: true, value: { kind: 'not_published' } });
    expect(await createEcbRateProvider(fetchThrowing(new Error('offline'))).fetchPublication(NOW)).toEqual({ ok: false, error: { kind: 'transport_failure', message: 'offline' } });
    expect(await createEcbRateProvider(fetchReturning(response(503, ''))).fetchPublication(NOW)).toEqual({ ok: false, error: { kind: 'unexpected_status', status: 503 } });
    expect(await createEcbRateProvider(fetchReturning(response(200, '<broken'))).fetchPublication(NOW)).toMatchObject({ ok: false, error: { kind: 'malformed_publication' } });
  });

  it.each([
    ['missing currency', (body: string) => body.replace(/\n\s*<Cube currency='PLN'[^>]+\/>/, '')],
    ['duplicate currency', (body: string) => body.replace('</Cube>\n\t</Cube>', "<Cube currency='USD' rate='1.1'/></Cube>\n\t</Cube>")],
    ['non-positive rate', (body: string) => body.replace("currency='PLN' rate='4.4565'", "currency='PLN' rate='0'")],
  ])('rejects %s', async (_label, change) => {
    const result = await createEcbRateProvider(fetchReturning(response(200, ecbBody(change)))).fetchPublication(NOW);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected malformed publication');
    expect(result.error.kind).toBe('malformed_publication');
  });

  it('parses exact decimal XML attributes', async () => {
    const body = "<?xml version='1.0'?><Envelope><Cube time='2026-12-17'><Cube currency='PLN' rate='4.2345'/><Cube currency='USD' rate='4.2300'/></Cube></Envelope>";
    const result = await createEcbRateProvider(fetchReturning(response(200, body))).fetchPublication(NOW);
    expect(result.ok).toBe(true);
    if (!result.ok || !isPublished(result.value)) throw new Error('expected publication');
    expect(result.value.rates).toMatchObject([
      { quoteCurrency: 'PLN', numerator: 8469n, denominator: 2000n },
      { quoteCurrency: 'USD', numerator: 423n, denominator: 100n },
    ]);
  });
});
