import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import { normalizePublication, type RatePublication } from '#core/domain/index.js';

import { createEcbRateProvider } from './ecb.js';
import { createNbpRateProvider } from './nbp.js';
import { defaultRateProviderFetch, fetchedBodyHash, RateResponseTooLarge, type RateProviderFetch, type RateProviderHttpResponse } from './common.js';

const nbpFixtureBytes = readFileSync(new URL('./fixtures/nbp-table-a.json', import.meta.url));
const nbpFixture = nbpFixtureBytes.toString('utf8');
const ecbFixtureBytes = readFileSync(new URL('./fixtures/ecb-daily.xml', import.meta.url));
const ecbFixture = ecbFixtureBytes.toString('utf8');
const NOW = '2026-12-18T12:00:00.000Z';

const response = (status: number, body: string | Uint8Array): RateProviderHttpResponse => ({
  status,
  bytes: async () => typeof body === 'string' ? new TextEncoder().encode(body) : body,
});
const fetchReturning = (value: RateProviderHttpResponse): RateProviderFetch => async () => value;
const fetchThrowing = (cause: Error): RateProviderFetch => async () => { throw cause; };
const fetchWithBytesThrowing = (cause: Error): RateProviderFetch => async () => ({ status: 200, bytes: async () => { throw cause; } });

const nbpBody = (changes: (body: string) => string = (body) => body): string => changes(nbpFixture);
const ecbBody = (changes: (body: string) => string = (body) => body): string => changes(ecbFixture);

const codeFor = (index: number): string => {
  let value = index;
  let code = '';
  for (let position = 0; position < 3; position += 1) {
    code = String.fromCharCode(65 + (value % 26)) + code;
    value = Math.floor(value / 26);
  }
  return code;
};

const uniqueCodes = (count: number, required: readonly string[]): string[] => {
  const codes = [...required];
  for (let index = 0; codes.length < count; index += 1) {
    const code = codeFor(index);
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
};

const nbpRows = (count: number): string => JSON.stringify([{
  table: 'A',
  no: '1/A/NBP/2026',
  effectiveDate: '2026-12-17',
  rates: uniqueCodes(count, ['EUR', 'USD']).map((code) => ({
    currency: code,
    code,
    mid: code === 'EUR' ? 4.4504 : code === 'USD' ? 4.23 : 1,
  })),
}]);

const ecbRows = (count: number): string => {
  const entries = uniqueCodes(count, ['PLN', 'USD']).map((code) =>
    `<Cube currency='${code}' rate='${code === 'PLN' ? '4.4565' : code === 'USD' ? '1.0711' : '1.0'}'/>`,
  ).join('');
  return `<?xml version='1.0'?><gesmes:Envelope xmlns:gesmes='http://www.gesmes.org/xml/2002-08-01'><Cube><Cube time='2026-12-17'>${entries}</Cube></Cube></gesmes:Envelope>`;
};

const invalidUtf8InText = (body: string, marker: string): Uint8Array => {
  const markerIndex = body.indexOf(marker);
  if (markerIndex < 0) throw new Error('expected text marker');
  return new Uint8Array([
    ...new TextEncoder().encode(body.slice(0, markerIndex)),
    0xc3,
    0x28,
    ...new TextEncoder().encode(body.slice(markerIndex + marker.length)),
  ]);
};

const paddedBytes = (body: string, length: number): Uint8Array => {
  const bytes = new TextEncoder().encode(body);
  if (bytes.length > length) throw new Error('fixture exceeds byte limit');
  return new Uint8Array([...bytes, ...new TextEncoder().encode(' '.repeat(length - bytes.length))]);
};

const published = (result: { ok: true; value: RatePublication } | { ok: false; error: unknown }): RatePublication => {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('expected publication');
  return result.value;
};

it.each([
  ['NBP', createNbpRateProvider, nbpFixture],
  ['ECB', createEcbRateProvider, ecbFixture],
] as const)('returns an application error for a malformed normalized %s publication', async (_label, createProvider, fixture) => {
  const publication = published(await createProvider(fetchReturning(response(200, fixture))).fetchPublication(NOW));
  const result = normalizePublication({ ...publication, rates: [] });
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('expected normalization refusal');
  expect(result.error.code).toBe('validation');
  expect(result.error.kind).toBe('malformed_publication');
  expect(result.error.message).toEqual(expect.any(String));
  expect(result.error.message.length).toBeGreaterThan(0);
  expect(result.error.message).toBe('Publication is malformed');
});

describe('bounded rate transport', () => {
  it('disables redirects and keeps the ten-second deadline active through body consumption', async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => new Response(new ReadableStream({
      start(controller) {
        init?.signal?.addEventListener('abort', () => controller.error(new Error('deadline exceeded')));
      },
    })));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const result = await defaultRateProviderFetch('https://rates.example/latest');
      expect(timeout).toHaveBeenCalledWith(10_000);
      expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error', signal: deadline.signal });
      const body = result.bytes();
      deadline.abort();
      await expect(body).rejects.toThrow('deadline exceeded');
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it('accepts the byte limit and cancels an oversized stream', async () => {
    const cancel = vi.fn();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(new Uint8Array(65_536)))
      .mockResolvedValueOnce(new Response(new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(65_537)); },
        cancel,
      }))));
    try {
      expect((await (await defaultRateProviderFetch('https://rates.example/latest')).bytes()).length).toBe(65_536);
      await expect((await defaultRateProviderFetch('https://rates.example/latest')).bytes()).rejects.toBeInstanceOf(RateResponseTooLarge);
      expect(cancel).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['NBP', createNbpRateProvider, invalidUtf8InText(nbpFixture, 'euro')],
    ['ECB', createEcbRateProvider, invalidUtf8InText(ecbFixture, 'Reference rates')],
  ] as const)('rejects invalid UTF-8 in ignored text for %s', async (_label, createProvider, bytes) => {
    expect(await createProvider(fetchReturning(response(200, bytes))).fetchPublication(NOW))
      .toMatchObject({ ok: false, error: { kind: 'malformed_publication' } });
  });

  it.each([
    ['NBP', createNbpRateProvider, nbpFixture],
    ['ECB', createEcbRateProvider, ecbFixture],
  ] as const)('accepts exactly 65,536 bytes and refuses 65,537 bytes for %s', async (_label, createProvider, fixture) => {
    const accepted = await createProvider(fetchReturning(response(200, paddedBytes(fixture, 65_536)))).fetchPublication(NOW);
    expect(accepted.ok).toBe(true);
    const refused = await createProvider(fetchReturning(response(200, paddedBytes(fixture, 65_537)))).fetchPublication(NOW);
    expect(refused).toMatchObject({ ok: false, error: { kind: 'malformed_publication' } });
  });

  it.each([
    ['NBP', createNbpRateProvider, nbpRows],
    ['ECB', createEcbRateProvider, ecbRows],
  ] as const)('accepts 100 unique rows and refuses 101 for %s', async (_label, createProvider, bodyWithRows) => {
    expect((await createProvider(fetchReturning(response(200, bodyWithRows(100)))).fetchPublication(NOW)).ok).toBe(true);
    expect(await createProvider(fetchReturning(response(200, bodyWithRows(101)))).fetchPublication(NOW))
      .toMatchObject({ ok: false, error: { kind: 'malformed_publication' } });
  });

  it.each([
    ['NBP', createNbpRateProvider, (rate: string) => nbpFixture.replace('"mid":4.4504', `"mid":${rate}`)],
    ['ECB', createEcbRateProvider, (rate: string) => ecbFixture.replace("rate='4.4565'", `rate='${rate}'`)],
  ] as const)('accepts 100 rate digits and refuses 101 for %s', async (_label, createProvider, bodyWithRate) => {
    const atLimit = `4.${'0'.repeat(99)}`;
    const aboveLimit = `${atLimit}0`;
    const accepted = published(await createProvider(fetchReturning(response(200, bodyWithRate(atLimit)))).fetchPublication(NOW));
    expect(accepted.rates).toContainEqual(expect.objectContaining({ numerator: 4n, denominator: 1n }));
    expect(await createProvider(fetchReturning(response(200, bodyWithRate(aboveLimit)))).fetchPublication(NOW))
      .toMatchObject({ ok: false, error: { kind: 'malformed_publication' } });
  });

  it('uses the Warsaw fetch date rather than the UTC date', async () => {
    const fetchedAt = '2026-12-16T23:30:00Z';
    expect((await createNbpRateProvider(fetchReturning(response(200, nbpFixture))).fetchPublication(fetchedAt)).ok).toBe(true);
    expect((await createEcbRateProvider(fetchReturning(response(200, ecbFixture))).fetchPublication(fetchedAt)).ok).toBe(true);
  });
});

describe('createNbpRateProvider', () => {
  it('parses the saved table A fixture and hashes its raw bytes', async () => {
    const result = await createNbpRateProvider(fetchReturning(response(200, nbpFixtureBytes))).fetchPublication(NOW);
    const publication = published(result);
    expect(publication).toMatchObject({ source: 'nbp', effectiveDate: '2026-12-17', fetchedAt: NOW, rawSha256: 'fb1f161acf75d520cc4d54a46da60a9fb7c794264130bec398c83bdefeb6bb67' });
    expect(publication.rates).toEqual([
      { baseCurrency: 'EUR', quoteCurrency: 'PLN', numerator: 5563n, denominator: 1250n, providerReference: '245/A/NBP/2026' },
      { baseCurrency: 'USD', quoteCurrency: 'PLN', numerator: 41587n, denominator: 10000n, providerReference: '245/A/NBP/2026' },
    ]);
    const normalized = normalizePublication(publication);
    expect(normalized.ok).toBe(true);
    if (normalized.ok) expect(normalized.value).toHaveLength(6);
  });

  it('reports 404 as an unexpected status', async () => {
    expect(await createNbpRateProvider(fetchReturning(response(404, ''))).fetchPublication(NOW)).toEqual({ ok: false, error: { kind: 'unexpected_status', status: 404 } });
  });

  it('returns typed failures for transport, status, body, and malformed responses', async () => {
    expect(await createNbpRateProvider(fetchThrowing(new Error('offline'))).fetchPublication(NOW)).toEqual({ ok: false, error: { kind: 'transport_failure', message: 'offline' } });
    expect(await createNbpRateProvider(fetchReturning(response(503, ''))).fetchPublication(NOW)).toEqual({ ok: false, error: { kind: 'unexpected_status', status: 503 } });
    expect(await createNbpRateProvider(fetchWithBytesThrowing(new Error('body read failed'))).fetchPublication(NOW)).toEqual({ ok: false, error: { kind: 'transport_failure', message: 'body read failed' } });
    expect(await createNbpRateProvider(fetchReturning(response(200, 'not json'))).fetchPublication(NOW)).toMatchObject({ ok: false, error: { kind: 'malformed_publication' } });
  });

  it.each([
    ['missing currency', (body: string) => body.replace(/\{"currency":"euro"[^}]+\},?/, '')],
    ['duplicate currency', (body: string) => body.replace(']}]', ',{"currency":"duplicate","code":"EUR","mid":4.4504}]}]')],
    ['non-positive selected rate', (body: string) => body.replace('"code":"EUR","mid":4.4504', '"code":"EUR","mid":0')],
    ['non-positive unselected rate', (body: string) => body.replace('"code":"THB","mid":0.1221', '"code":"THB","mid":0')],
    ['lowercase exponent', (body: string) => body.replace('"code":"EUR","mid":4.4504', '"code":"EUR","mid":4.4504e-2')],
    ['uppercase exponent', (body: string) => body.replace('"code":"EUR","mid":4.4504', '"code":"EUR","mid":4.4504E+2')],
    ['exponent value', (body: string) => body.replace('"code":"EUR","mid":4.4504', '"code":"EUR","mid":4.4504e1')],
    ['repeated mid key', (body: string) => body.replace('"code":"EUR","mid":4.4504', '"code":"EUR","mid":4.4504,"mid":4.4504')],
    ['escaped mid key', (body: string) => body.replace('"code":"EUR","mid":4.4504', '"code":"EUR","m\\u0069d":4.4504')],
    ['escaped repeated mid key', (body: string) => body.replace('"code":"EUR","mid":4.4504', '"code":"EUR","mid":4.4504,"m\\u0069d":4.4504')],
    ['invalid date', (body: string) => body.replace('2026-12-17', '2026-02-30')],
    ['future date', (body: string) => body.replace('2026-12-17', '2026-12-19')],
  ])('rejects %s', async (_label, change) => {
    const result = await createNbpRateProvider(fetchReturning(response(200, nbpBody(change)))).fetchPublication(NOW);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected malformed publication');
    expect(result.error.kind).toBe('malformed_publication');
  });

  it('parses exact decimal text including four decimals and trailing zeros', async () => {
    const body = '[{"table":"A","no":"1/A/NBP/2026","effectiveDate":"2026-12-17","rates":[{"currency":"euro","code":"EUR","mid":4.2345},{"currency":"dollar","code":"USD","mid":4.2300}]}]';
    const publication = published(await createNbpRateProvider(fetchReturning(response(200, body))).fetchPublication(NOW));
    expect(publication.rates).toMatchObject([
      { baseCurrency: 'EUR', numerator: 8469n, denominator: 2000n },
      { baseCurrency: 'USD', numerator: 423n, denominator: 100n },
    ]);
  });

  it('preserves an exact long decimal that a floating-point round trip cannot represent', async () => {
    const body = '[{"table":"A","no":"1/A/NBP/2026","effectiveDate":"2026-12-17","rates":[{"currency":"euro","code":"EUR","mid":4.450400000000000001},{"currency":"dollar","code":"USD","mid":4.2300}]}]';
    const publication = published(await createNbpRateProvider(fetchReturning(response(200, body))).fetchPublication(NOW));
    expect(publication.rates[0]).toMatchObject({ numerator: 4_450_400_000_000_000_001n, denominator: 1_000_000_000_000_000_000n });
  });

  it('hashes BOM bytes differently from the same decoded text', async () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(nbpFixture)]);
    const result = await createNbpRateProvider(fetchReturning(response(200, bom))).fetchPublication(NOW);
    expect(published(result).rawSha256).toBe('7602654f410704b3c9083f720aeae43b4fe43ae9f6aa90f744a8b4d6a0f020db');
    expect(fetchedBodyHash(bom)).not.toBe(fetchedBodyHash(nbpFixtureBytes));
  });
});

describe('createEcbRateProvider', () => {
  it('parses the saved daily XML fixture and normalizes its six directions', async () => {
    const publication = published(await createEcbRateProvider(fetchReturning(response(200, ecbFixtureBytes))).fetchPublication(NOW));
    expect(publication).toMatchObject({ source: 'ecb', effectiveDate: '2026-12-17', fetchedAt: NOW, rawSha256: '157cd97d5dd47201c95707971354970b726945a32e7a5c6da3865aae1d9b3520' });
    expect(publication.rates).toEqual([
      { baseCurrency: 'EUR', quoteCurrency: 'PLN', numerator: 8913n, denominator: 2000n, providerReference: 'eurofxref-daily' },
      { baseCurrency: 'EUR', quoteCurrency: 'USD', numerator: 10711n, denominator: 10000n, providerReference: 'eurofxref-daily' },
    ]);
    const normalized = normalizePublication(publication);
    expect(normalized.ok).toBe(true);
    if (normalized.ok) expect(normalized.value).toHaveLength(6);
  });

  it('reports 404 and other status failures as typed errors', async () => {
    expect(await createEcbRateProvider(fetchReturning(response(404, ''))).fetchPublication(NOW)).toEqual({ ok: false, error: { kind: 'unexpected_status', status: 404 } });
    expect(await createEcbRateProvider(fetchThrowing(new Error('offline'))).fetchPublication(NOW)).toEqual({ ok: false, error: { kind: 'transport_failure', message: 'offline' } });
    expect(await createEcbRateProvider(fetchReturning(response(503, ''))).fetchPublication(NOW)).toEqual({ ok: false, error: { kind: 'unexpected_status', status: 503 } });
    expect(await createEcbRateProvider(fetchReturning(response(200, '<broken'))).fetchPublication(NOW)).toMatchObject({ ok: false, error: { kind: 'malformed_publication' } });
  });

  it.each([
    ['missing currency', (body: string) => body.replace(/\n\s*<Cube currency='PLN'[^>]+\/>/, '')],
    ['duplicate currency', (body: string) => body.replace('</Cube>\n\t</Cube>', "<Cube currency='USD' rate='1.1'/></Cube>\n\t</Cube>")],
    ['non-positive rate', (body: string) => body.replace("currency='PLN' rate='4.4565'", "currency='PLN' rate='0'")],
    ['two days', (body: string) => body.replace("\n\t</Cube>", "\n\t\t<Cube time='2026-12-18'><Cube currency='PLN' rate='4.4'/><Cube currency='USD' rate='1.1'/></Cube>\n\t</Cube>")],
    ['foreign root', (body: string) => body.replaceAll('gesmes:Envelope', 'gesmes:Other')],
    ['invalid date', (body: string) => body.replace("time='2026-12-17'", "time='2026-02-30'")],
    ['DOCTYPE with an internal ENTITY', (body: string) => body.replace('?>', '?>\n<!DOCTYPE gesmes:Envelope [<!ENTITY label "Reference rates">]>')],
    ['future date', (body: string) => body.replace("time='2026-12-17'", "time='2026-12-19'")],
  ])('rejects %s', async (_label, change) => {
    const result = await createEcbRateProvider(fetchReturning(response(200, ecbBody(change)))).fetchPublication(NOW);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected malformed publication');
    expect(result.error.kind).toBe('malformed_publication');
  });

  it('returns transport failure when the response body cannot be read', async () => {
    expect(await createEcbRateProvider(fetchWithBytesThrowing(new Error('body read failed'))).fetchPublication(NOW)).toEqual({ ok: false, error: { kind: 'transport_failure', message: 'body read failed' } });
  });

  it('reads only direct rate children and validates exact decimal attributes', async () => {
    const body = "<?xml version='1.0'?><gesmes:Envelope xmlns:gesmes='http://www.gesmes.org/xml/2002-08-01'><Cube><Cube time='2026-12-17'><Cube currency='PLN' rate='4.2345'/><Cube currency='USD' rate='4.2300'><Nested><Cube currency='USD' rate='99'/></Nested></Cube></Cube></Cube></gesmes:Envelope>";
    const publication = published(await createEcbRateProvider(fetchReturning(response(200, body))).fetchPublication(NOW));
    expect(publication.rates).toMatchObject([
      { quoteCurrency: 'PLN', numerator: 8469n, denominator: 2000n },
      { quoteCurrency: 'USD', numerator: 423n, denominator: 100n },
    ]);
  });
});
