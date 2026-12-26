import { describe, expect, it } from 'vitest';

import { createApiClient } from './http.js';
import legacySummary from './consumer-sales-legacy.fixture.json';
import release2Summary from './consumer-sales-v2.fixture.json';

const query = { from: '2026-09-01', to: '2026-09-30' };
const csv = '"rate","net_cents"\n"TOTAL","0"';

describe('consumer sales client contracts', () => {
  it('refuses release 2 JSON and CSV replies until the server supports version 3', async () => {
    const client = createApiClient({ baseUrl: 'http://localhost', fetchImpl: async (input) => String(input).includes('format=csv')
      ? new Response(csv, { headers: { 'content-type': 'text/csv', 'x-consumer-sales-version': '2' } })
      : Response.json({ ok: true, data: release2Summary }, { headers: { 'x-consumer-sales-version': '2' } }) });
    for (const result of [await client.consumerSalesSummary(query), await client.exportConsumerSales(query)]) {
      expect(result).toMatchObject({ ok: false, error: { code: 'unavailable', details: { reason: 'report_version_unavailable' } } });
    }
    const unmarked = createApiClient({ baseUrl: 'http://localhost', fetchImpl: async () => Response.json({ ok: true, data: { ...release2Summary, crossBorderOrders: [] } }) });
    expect(await unmarked.consumerSalesSummary(query)).toMatchObject({ ok: false, error: { code: 'unavailable', details: { reason: 'report_version_unavailable' } } });
  });
  it.each(['3', '4', '1000'])('accepts a sufficient JSON and CSV version %s', async (version) => {
    const client = createApiClient({ baseUrl: 'http://localhost', fetchImpl: async (input) => String(input).includes('format=csv')
      ? new Response(csv, { headers: { 'content-type': 'text/csv', 'x-consumer-sales-version': version } })
      : Response.json({ ok: true, data: { ...release2Summary, crossBorderOrders: [] } }, { headers: { 'x-consumer-sales-version': version } }) });
    expect(await client.exportConsumerSales(query)).toMatchObject({ ok: true });
    expect(await client.consumerSalesSummary(query)).toMatchObject({ ok: true });
    const malformed = createApiClient({ baseUrl: 'http://localhost', fetchImpl: async () => Response.json({ ok: true, data: legacySummary }, { headers: { 'x-consumer-sales-version': version } }) });
    expect(await malformed.consumerSalesSummary(query)).toMatchObject({ ok: false, error: { code: 'internal', message: expect.stringContaining('contract') } });
  });
  it.each([undefined, '', '1', '2', '0'])('refuses JSON and CSV with an insufficient version %s', async (version) => {
    const headers = version === undefined ? {} : { 'x-consumer-sales-version': version };
    const client = createApiClient({ baseUrl: 'http://localhost', fetchImpl: async (input) => String(input).includes('format=csv')
      ? new Response(csv, { headers: { ...headers, 'content-type': 'text/csv' } })
      : Response.json({ ok: true, data: legacySummary }, { headers }) });
    for (const result of [await client.consumerSalesSummary(query), await client.exportConsumerSales(query)]) {
      expect(result).toMatchObject({ ok: false, error: { code: 'unavailable', details: { reason: 'report_version_unavailable' } } });
    }
  });
  it.each(['02', '2.0', '2, 2', 'invalid', '2.5', '9007199254740992'])('rejects malformed JSON and CSV response version %s as a contract error', async (version) => {
    const client = createApiClient({ baseUrl: 'http://localhost', fetchImpl: async (input) => String(input).includes('format=csv')
      ? new Response(csv, { headers: { 'content-type': 'text/csv', 'x-consumer-sales-version': version } })
      : Response.json({ ok: true, data: { ...release2Summary, crossBorderOrders: [] } }, { headers: { 'x-consumer-sales-version': version } }) });
    for (const result of [await client.consumerSalesSummary(query), await client.exportConsumerSales(query)]) {
      expect(result).toMatchObject({ ok: false, error: { code: 'internal', message: expect.stringContaining('contract') } });
    }
  });
  it.each(['json', 'csv'])('preserves the server version refusal for %s', async (format) => {
    const client = createApiClient({ baseUrl: 'http://localhost', fetchImpl: async () => Response.json({ ok: false, error: { code: 'unavailable', message: 'Update required', details: { reason: 'report_version_unavailable' } } }, { status: 503 }) });
    expect(await (format === 'csv' ? client.exportConsumerSales(query) : client.consumerSalesSummary(query))).toMatchObject({ ok: false, error: { code: 'unavailable', details: { reason: 'report_version_unavailable' } } });
  });
  it('refuses a legacy JSON report without filling in missing figures', async () => {
    const client = createApiClient({ baseUrl: 'http://localhost', fetchImpl: async () => Response.json({ ok: true, data: legacySummary }) });
    expect(await client.consumerSalesSummary(query)).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('update has finished'), details: { reason: 'report_version_unavailable' } } });
  });
  it('refuses a legacy CSV export even when it has a valid content type', async () => {
    const client = createApiClient({ baseUrl: 'http://localhost', fetchImpl: async () => new Response(csv, { headers: { 'content-type': 'text/csv' } }) });
    expect(await client.exportConsumerSales(query)).toMatchObject({ ok: false, error: { code: 'unavailable', details: { reason: 'report_version_unavailable' } } });
  });
  it('requests the date range and parses JSON through the summary schema', async () => {
    const client = createApiClient({ baseUrl: 'http://localhost', fetchImpl: async (input, init) => {
      expect(input).toBe('http://localhost/api/orders/consumer-sales-summary?from=2026-09-01&to=2026-09-30&reportVersion=3');
      expect(init).toMatchObject({ method: 'GET', credentials: 'include' });
      return Response.json({ ok: true, data: { ...query, generatedAt: '2026-09-30T22:00:00.000Z', timezone: 'Europe/Warsaw', currency: 'PLN', rates: [], totals: { orderCount: 0, lineCount: 0, netCents: 0, vatCents: 0, grossCents: 0 }, orderIds: [], orders: [], details: [], refundsNeedingManualAllocation: { count: 0, grossCents: 0, rows: [] }, foreignOrders: [], crossBorderOrders: [], refundsToReconcile: [], ordersNeedingManualHandling: [] } }, { headers: { 'x-consumer-sales-version': '3' } });
    } });
    expect(await client.consumerSalesSummary(query)).toMatchObject({ ok: true, value: { ...query, orderIds: [] } });
  });
  it('requests raw CSV with workspace headers and returns a download file', async () => {
    const client = createApiClient({ baseUrl: 'http://localhost', headers: () => ({ 'X-Tenant': 'workspace' }), fetchImpl: async (input, init) => {
      expect(input).toBe('http://localhost/api/orders/consumer-sales-summary?from=2026-09-01&to=2026-09-30&format=csv&reportVersion=3');
      expect(init).toMatchObject({ method: 'GET', credentials: 'include', headers: { 'X-Tenant': 'workspace' } });
      return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'x-consumer-sales-version': '3' } });
    } });
    expect(await client.exportConsumerSales(query)).toEqual({ ok: true, value: { filename: 'consumer-sales-2026-09-01-2026-09-30.csv', mimeType: 'text/csv; charset=utf-8', content: csv } });
  });
  it('preserves forbidden error envelopes from CSV requests', async () => {
    const client = createApiClient({ baseUrl: 'http://localhost', fetchImpl: async () => Response.json({ ok: false, error: { code: 'forbidden', message: 'Export is not permitted' } }, { status: 403 }) });
    expect(await client.exportConsumerSales(query)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
  it('rejects a successful response with the wrong CSV content type', async () => {
    const client = createApiClient({ baseUrl: 'http://localhost', fetchImpl: async () => Response.json({ ok: true, data: {} }, { headers: { 'x-consumer-sales-version': '3' } }) });
    expect(await client.exportConsumerSales(query)).toMatchObject({ ok: false, error: { code: 'internal' } });
  });
});
