import { describe, expect, it, vi } from 'vitest';
import { createFurgonetkaHttpProvider } from './http.js';

const app = { clientId: 'example-id', clientSecret: 'example-secret' };
const redirectUri = 'https://checkout.example.test/api/integrations/furgonetka/oauth/callback';
const grant = { access_token: 'example-access', refresh_token: 'example-refresh', token_type: 'Bearer', expires_in: 3600 };

describe('Furgonetka HTTP wire', () => {
  it('pins sandbox and production origins and sends only documented OAuth form fields', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(grant)).mockResolvedValueOnce(Response.json(grant));
    const provider = createFurgonetkaHttpProvider(fetcher);
    const authorization = new URL(provider.authorize('sandbox', app.clientId, redirectUri, 'state'));
    expect(authorization.origin).toBe('https://api.sandbox.furgonetka.pl');
    expect(Object.fromEntries(authorization.searchParams)).toEqual({ response_type: 'code', scope: 'api', client_id: app.clientId, redirect_uri: redirectUri, state: 'state' });
    expect((await provider.exchange('sandbox', app, 'example-code', redirectUri)).ok).toBe(true);
    expect(fetcher).toHaveBeenNthCalledWith(1, 'https://api.sandbox.furgonetka.pl/oauth/token', expect.objectContaining({
      method: 'POST', redirect: 'error', body: new URLSearchParams({ grant_type: 'authorization_code', code: 'example-code', redirect_uri: redirectUri }),
      headers: expect.objectContaining({ authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}` }),
    }));
    expect((await provider.refresh('production', app, 'example-refresh')).ok).toBe(true);
    expect(fetcher).toHaveBeenNthCalledWith(2, 'https://api.furgonetka.pl/oauth/token', expect.objectContaining({
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'example-refresh' }),
    }));
  });

  it('fails closed for an ambiguous company or refresh result instead of guessing', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ companies: [{ company_id: 1, actual: true }, { company_id: 2, actual: true }] }))
      .mockResolvedValueOnce(Response.json({ ...grant, expires_in: -1 }))
      .mockRejectedValueOnce(new Error('Mock network interruption'));
    const provider = createFurgonetkaHttpProvider(fetcher);
    expect(await provider.company('sandbox', 'example-access')).toEqual({ ok: false, error: 'denied' });
    expect(await provider.refresh('sandbox', app, 'example-refresh')).toEqual({ ok: false, error: 'ambiguous' });
    expect(await provider.refresh('sandbox', app, 'example-refresh')).toEqual({ ok: false, error: 'ambiguous' });
  });
});

const point = {
  code: '001 DpD-1', point_id: 'internal-42', service: 'dpd', active: true, is_delivery_point: true,
  service_type: 'parcel_machine', name: 'Example point',
  address: { country_code: 'PL', street: 'Example Road 5', postcode: '00-001', city: 'Example City' },
};
const query = { code: point.code, pointType: 'parcel_machine' as const, carrierCode: 'dpd' };
const account = { tenantId: 'tenant-a', companyId: 42, accessToken: 'example-access' };

describe('Furgonetka point lookup', () => {
  it('verifies the exact typed carrier code, never the nearest result; an ID is an independent constraint', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementation(async () => Response.json({ points: [{ ...point, code: '001 DPD-1' }, point] }));
    const provider = createFurgonetkaHttpProvider(fetcher);
    expect(await provider.lookupPoint('sandbox', account, query)).toEqual({ ok: true, value: {
      kind: 'found', point: { code: point.code, name: point.name, address: 'Example Road 5 00-001 Example City' },
    } });
    const filters = { services: ['dpd'], point_types: ['delivery_points'], country_codes: ['PL'], limit: 30, type: 'parcel_machine' };
    expect(fetcher).toHaveBeenCalledWith('https://api.sandbox.furgonetka.pl/points/map', expect.objectContaining({
      method: 'POST', redirect: 'error', body: JSON.stringify({ location: { search_phrase: point.code }, filters }),
      headers: expect.objectContaining({ authorization: 'Bearer example-access', 'X-Company-Id': '42', accept: 'application/vnd.furgonetka.v1+json' }),
    }));
    expect(await provider.lookupPoint('production', account, { ...query, pointId: point.point_id })).toMatchObject({ ok: true, value: { kind: 'found' } });
    expect(fetcher).toHaveBeenLastCalledWith('https://api.furgonetka.pl/points/map', expect.objectContaining({
      body: JSON.stringify({ location: { search_phrase: point.point_id }, filters: { ...filters, point_id: point.point_id } }),
    }));
    expect(await provider.lookupPoint('production', account, { ...query, pointId: 'different-id' })).toMatchObject({ ok: true, value: { kind: 'not_found' } });
  });

  it.each([
    { service: 'orlen' }, { active: false }, { is_delivery_point: false }, { service_type: 'service_point' },
    { address: { ...point.address, country_code: 'DE' } }, { code: '001 dpd-1' },
  ])('refuses a mismatched or inactive point: %o', async (override) => {
    const provider = createFurgonetkaHttpProvider(async () => Response.json({ points: [{ ...point, ...override }] }));
    expect(await provider.lookupPoint('sandbox', account, query)).toEqual({ ok: true, value: { kind: 'not_found' } });
  });

  it('does not verify missing provider fields, ambiguous points, or an outage', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => Response.json({ points: [{ ...point, active: null }] }))
      .mockImplementationOnce(async () => Response.json({ points: [point, { ...point, point_id: 'another-id' }] }))
      .mockImplementationOnce(async () => new Response(null, { status: 429 }))
      .mockRejectedValueOnce(new Error('Mock timeout'));
    const provider = createFurgonetkaHttpProvider(fetcher);
    expect(await provider.lookupPoint('sandbox', account, query)).toEqual({ ok: true, value: { kind: 'unavailable' } });
    expect(await provider.lookupPoint('sandbox', account, query)).toEqual({ ok: true, value: { kind: 'unavailable' } });
    expect(await provider.lookupPoint('sandbox', account, query)).toEqual({ ok: false, error: 'retryable' });
    expect(await provider.lookupPoint('sandbox', account, query)).toEqual({ ok: false, error: 'ambiguous' });
  });
});
