import { expect, it } from 'vitest';

import { API_PATHS, SCHEDULER_OPERATOR_SECRET_HEADER } from '#core/contract/index.js';

import { createApiClient } from './http.js';

const secret = 'test-operator-secret';
const input = { apply: true, tenantId: 'workspace', cursor: 'opaque' };
const data = { mode: 'apply', tenants: 0, unverifiedTenantIds: [], addressKeys: 2,
  suppressionsToScrub: 1, receiptsToScrub: 1, eventsToScrub: 1, written: 3, receiptsDeferred: 2, cursor: null };

it('sends the operator header and no secret in the URL or body, refuses redirects and parses the strict chunk', async () => {
  const requests: Request[] = [];
  const api = createApiClient({ baseUrl: 'https://example.test', fetchImpl: async (url, init) => {
    requests.push(new Request(url, init));
    return Response.json({ ok: true, data });
  } });
  expect(await api.operatorErasureBackfillChunk(input, secret)).toEqual({ ok: true, value: data });
  const [request] = requests;
  expect(request?.url).toBe(`https://example.test${API_PATHS.operatorErasureBackfill}`);
  expect(request?.method).toBe('POST');
  expect(request?.headers.get(SCHEDULER_OPERATOR_SECRET_HEADER)).toBe(secret);
  expect(request?.redirect).toBe('error');
  expect(await request?.text()).toBe(JSON.stringify(input));
});

it('does not expose an unexpected secret field, network failure, or non-JSON response body', async () => {
  for (const fetchImpl of [
    async () => Response.json({ ok: true, data: { ...data, secret } }),
    async () => { throw new Error(secret); },
    async () => new Response(secret, { status: 500 }),
  ]) {
    const api = createApiClient({ baseUrl: 'https://example.test', fetchImpl });
    const result = await api.operatorErasureBackfillChunk(input, secret);
    expect(result).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(JSON.stringify(result)).not.toContain(secret);
  }
});

it('refuses a redirect response even when the fetch implementation returns a valid chunk envelope', async () => {
  const api = createApiClient({ baseUrl: 'https://example.test', fetchImpl: async () =>
    Response.json({ ok: true, data }, { status: 308 }) });
  await expect(api.operatorErasureBackfillChunk(input, secret)).resolves.toEqual({
    ok: false, error: { code: 'internal', message: 'Operator request refused a redirect' },
  });
});
