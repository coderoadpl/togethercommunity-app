import { describe, expect, it, vi } from 'vitest';
import type { FurgonetkaPackagePayload } from '#core/domain/furgonetka-fulfilment.js';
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

const party = { email: 'example@example.test', phone: '500000000', country_code: 'PL' as const };
const payload = { pickup: party, receiver: party, service_id: 71,
  parcels: [{ type: 'package', quantity: 1, height: 5, width: 10, depth: 20, weight: 1.2 }] } satisfies FurgonetkaPackagePayload;
const priceRow = { service_id: 71, available: true, pricing: { price_gross: 20.76 } };

describe('Furgonetka quote wire', () => {
  it('requires a 204 validation response and asks for the matching service in v2', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ services_prices: [{ ...priceRow, service_id: 42, pricing: { price_gross: 50 } }, priceRow] }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const provider = createFurgonetkaHttpProvider(fetcher);
    expect(await provider.validatePackage('sandbox', account, payload)).toEqual({ ok: true, value: null });
    expect(await provider.calculateGrossCents('sandbox', account, payload)).toEqual({ ok: true, value: 2076 });
    expect(await provider.validatePackage('sandbox', account, payload)).toEqual({ ok: false, error: 'ambiguous' });
    const version = 'application/vnd.furgonetka.v2+json';
    const headers = expect.objectContaining({ authorization: 'Bearer example-access', 'X-Company-Id': '42', accept: version, 'content-type': version });
    expect(fetcher).toHaveBeenNthCalledWith(1, 'https://api.sandbox.furgonetka.pl/packages/validate', expect.objectContaining({ headers, body: JSON.stringify(payload) }));
    expect(fetcher).toHaveBeenNthCalledWith(2, 'https://api.sandbox.furgonetka.pl/packages/calculate-price', expect.objectContaining({
      headers, body: JSON.stringify({ package: payload, services: { service_id: [71] } }),
    }));
  });

  it.each([
    [], [priceRow, priceRow], [{ ...priceRow, available: false }], [{ ...priceRow, service_id: 42 }],
    [{ ...priceRow, calculation_pending_in_background: true }], [{ ...priceRow, pricing: { price_gross: 20.761 } }],
    [{ ...priceRow, pricing: { price_gross: null } }],
  ].map((rows) => ({ rows })))('rejects ambiguous, unavailable and pending prices: %o', async ({ rows }) => {
    const provider = createFurgonetkaHttpProvider(async () => Response.json({ services_prices: rows }));
    expect(await provider.calculateGrossCents('sandbox', account, payload)).toEqual({ ok: true, value: null });
  });

  it('requires an exact active sending point with digital support when requested', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ points: [{ ...point, is_send_point: true, digital_label: false }] }));
    const provider = createFurgonetkaHttpProvider(fetcher);
    expect(await provider.sendingPoint('sandbox', account, { code: point.code, carrierCode: 'dpd', digital: true })).toEqual({ ok: true, value: false });
    expect(await provider.sendingPoint('sandbox', account, { code: point.code, carrierCode: 'dpd', digital: false })).toEqual({ ok: true, value: true });
    expect(await provider.sendingPoint('sandbox', account, { code: '001 DPD-1', carrierCode: 'dpd', digital: false })).toEqual({ ok: true, value: false });
    expect(fetcher).toHaveBeenCalledWith('https://api.sandbox.furgonetka.pl/points/map', expect.objectContaining({ body: JSON.stringify({
      location: { search_phrase: point.code }, filters: { services: ['dpd'], point_types: ['send_points'], country_codes: ['PL'], limit: 30 },
    }) }));
  });
});

const orderCommand = 'a80300cb-4236-412c-ac00-3b0428eef001';
const commandUrl = `https://api.sandbox.furgonetka.pl/order-commands/${orderCommand}`;

describe('Furgonetka shipment wire', () => {
  it('uses the stored command UUID to read the order when the PUT response is lost', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('Connection closed after dispatch'))
      .mockResolvedValueOnce(Response.json({ uuid: orderCommand, status: 'partial_success', successfully_ordered_packages: [47001] }));
    const provider = createFurgonetkaHttpProvider(fetcher);
    expect(await provider.order(account, 'sandbox', orderCommand, '47001', 'pdf_a6')).toEqual({ ok: false, error: 'ambiguous' });
    expect(await provider.orderResult(account, 'sandbox', orderCommand, '47001', 2_000)).toEqual({ ok: true, value: 'bought' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenNthCalledWith(1, commandUrl, expect.objectContaining({ method: 'PUT',
      body: JSON.stringify({ packages: [{ id: '47001' }], label: { file_format: 'pdf', page_format: 'a6' } }) }));
    expect(fetcher).toHaveBeenNthCalledWith(2, commandUrl, expect.not.objectContaining({ method: 'PUT' }));
  });

  it('fails closed for another command UUID and does not count another package as bought', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ uuid: '00000000-0000-4000-a000-000000000001', status: 'successful', successfully_ordered_packages: ['47001'] }))
      .mockResolvedValueOnce(Response.json({ uuid: orderCommand, status: 'partial_success', successfully_ordered_packages: ['47002'] }));
    const provider = createFurgonetkaHttpProvider(fetcher);
    expect(await provider.orderResult(account, 'sandbox', orderCommand, '47001', 2_000)).toEqual({ ok: false, error: 'ambiguous' });
    expect(await provider.orderResult(account, 'sandbox', orderCommand, '47001', 2_000)).toEqual({ ok: true, value: 'unknown' });
  });

  it('downloads A6 PDF or ZPL with the matching content type and treats 204 as pending', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response('%PDF-1.4', { headers: { 'content-type': 'application/pdf' } }))
      .mockResolvedValueOnce(new Response('^XA^XZ', { headers: { 'content-type': 'text/plain; charset=utf-8' } }))
      .mockResolvedValueOnce(new Response('not a label', { headers: { 'content-type': 'application/pdf' } }));
    const provider = createFurgonetkaHttpProvider(fetcher);
    expect(await provider.label(account, 'sandbox', '47001', 'pdf_a6')).toEqual({ ok: true, value: null });
    expect(await provider.label(account, 'sandbox', '47001', 'pdf_a6')).toMatchObject({ ok: true, value: { filename: 'furgonetka-47001.pdf', contentType: 'application/pdf' } });
    expect(await provider.label(account, 'sandbox', '47001', 'zpl')).toMatchObject({ ok: true, value: { filename: 'furgonetka-47001.zpl', contentType: 'text/plain; charset=utf-8' } });
    expect(await provider.label(account, 'sandbox', '47001', 'pdf_a6')).toEqual({ ok: false, error: 'ambiguous' });
    expect(fetcher.mock.calls.map(([url]) => String(url).split('/packages/')[1])).toEqual([
      '47001/label?label%5Bpage_format%5D=a6', '47001/label?label%5Bpage_format%5D=a6', '47001/label', '47001/label?label%5Bpage_format%5D=a6',
    ]);
  });

  it('reads only the sending code, ignoring QR URLs and receiver data', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ package_id: '47001', state: 'ordered',
      parcels: [{ package_no: '0000047001' }], digital_label: [{ type: 'code', value: 'CODE123' }, { type: 'qr', value: 'https://example.test/qr' }],
      receiver: { email: 'example@example.test' },
    }));
    const provider = createFurgonetkaHttpProvider(fetcher);
    expect(await provider.packageDetails(account, 'sandbox', '47001')).toEqual({ ok: true, value: { id: '47001', reference: null, serviceId: null,
      grossCents: null, state: 'ordered', addedAt: null, draft: null, trackingNumber: '0000047001', sendingCode: 'CODE123' } });
  });
});

it('reads the matching v2 parcel and chooses status by event time, not array position', async () => {
  const account = { tenantId: 'workspace', companyId: 42, accessToken: 'example-access' };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ parcels: {
    OTHER: { tracking: [{ state: 'canceled', datetime: '2026-11-28T12:00:00Z' }] },
    TRACK001: { tracking: [
      { state: 'delivered', datetime: '2026-11-28T13:00:00+02:00', branch: 'Example branch' },
      { state: 'transit', datetime: '2026-11-28T10:15:00Z' },
      { state: 'unexpected-situation', datetime: 'not-a-date' },
    ] },
  } }));
  const provider = createFurgonetkaHttpProvider(fetcher);
  expect(await provider.tracking(account, 'sandbox', '47001', 'TRACK001')).toEqual({ ok: true, value: {
    trackingState: 'delivered', trackingObservedAt: '2026-11-28T11:00:00.000Z',
  } });
  expect(fetcher).toHaveBeenCalledWith('https://api.sandbox.furgonetka.pl/packages/47001/tracking', expect.objectContaining({
    redirect: 'error', headers: { authorization: 'Bearer example-access', 'X-Company-Id': '42', accept: 'application/vnd.furgonetka.v2+json' },
  }));
  fetcher.mockResolvedValueOnce(Response.json({ parcels: { OTHER: { tracking: [{ state: 'canceled', datetime: '2026-11-28T12:00:00Z' }] } } }));
  expect(await provider.tracking(account, 'sandbox', '47001', 'TRACK001')).toEqual({ ok: true, value: null });
});

it('normalizes documented draft fields and refuses incomplete or unexpected paid services', async () => {
  const row = { ...payload, receiver: { ...party, phone: null, phone_number_data: { phone_number: '500000000', prefix: '48', country_code: 'PL' } },
    package_id: '47001', state: 'waiting', parcels: [{ ...payload.parcels[0], quantity: null }] };
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(row))
    .mockResolvedValueOnce(Response.json({ ...row, receiver: { ...row.receiver, email: undefined } }))
    .mockResolvedValueOnce(Response.json({ ...row, additional_services: { cod: 19 } }))
    .mockResolvedValueOnce(Response.json({ ...row, receiver: { ...row.receiver, building_number: '13' } }))
    .mockResolvedValueOnce(Response.json({ ...row, state: 'future-state' }));
  const provider = createFurgonetkaHttpProvider(fetcher);
  expect(await provider.packageDetails(account, 'sandbox', '47001')).toMatchObject({ ok: true, value: { state: 'waiting', draft: payload } });
  expect(await provider.packageDetails(account, 'sandbox', '47001')).toMatchObject({ ok: true, value: { draft: null } });
  expect(await provider.packageDetails(account, 'sandbox', '47001')).toMatchObject({ ok: true, value: { draft: null } });
  expect(await provider.packageDetails(account, 'sandbox', '47001')).toMatchObject({ ok: true, value: { draft: null } });
  expect(await provider.packageDetails(account, 'sandbox', '47001')).toMatchObject({ ok: true, value: { state: null } });
});

it('recognizes only a non-contradictory terminal error as a failed command', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ uuid: orderCommand, status: 'error', successfully_ordered_packages: ['47001'] }))
    .mockResolvedValueOnce(Response.json({ uuid: orderCommand, status: 'error', successfully_ordered_packages: [] }));
  const provider = createFurgonetkaHttpProvider(fetcher);
  expect(await provider.orderResult(account, 'sandbox', orderCommand, '47001', 2_000)).toEqual({ ok: true, value: 'unknown' });
  expect(await provider.orderResult(account, 'sandbox', orderCommand, '47001', 2_000)).toEqual({ ok: true, value: 'failed' });
});

it('reads exact accepted regulations for the authenticated company', async () => {
  const terms = [{ service: 'dpd', version: 3 }];
  const regulation = { ...terms[0], accepted: true };
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ regulations: [{ ...regulation, version: 4 }] }))
    .mockResolvedValueOnce(Response.json({ regulations: [regulation, { ...regulation, accepted: false }] }))
    .mockResolvedValueOnce(Response.json({ regulations: [regulation] }));
  const provider = createFurgonetkaHttpProvider(fetcher);
  expect(await provider.regulationsAccepted(account, 'sandbox', terms)).toEqual({ ok: true, value: false });
  expect(await provider.regulationsAccepted(account, 'sandbox', terms)).toEqual({ ok: true, value: false });
  expect(await provider.regulationsAccepted(account, 'sandbox', terms)).toEqual({ ok: true, value: true });
  expect(fetcher).toHaveBeenCalledWith('https://api.sandbox.furgonetka.pl/regulations?companyOwnerRegulations=true',
    expect.objectContaining({ headers: expect.objectContaining({ 'X-Company-Id': '42' }) }));
});
