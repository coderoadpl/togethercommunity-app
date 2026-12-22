import { afterEach, describe, expect, it, vi } from 'vitest';

import { createVatRegister } from './vat-register.js';

const nip = '0000000000';
const date = '2026-03-29';

const withResponse = (response: Response) => {
  const fetchImpl = vi.fn<typeof fetch>(async () => response);
  return { fetchImpl, register: createVatRegister(fetchImpl) };
};

afterEach(() => vi.restoreAllMocks());

describe('VAT register adapter', () => {
  it('uses the pinned endpoint without redirects and drops unrelated register fields', async () => {
    const { fetchImpl, register } = withResponse(Response.json({ result: { requestId: 'request-1', subject: {
      name: 'Example Company', workingAddress: 'Example Street 12, 00-916 Warsaw', residenceAddress: null,
      pesel: 'discarded', representatives: ['discarded'], partners: ['discarded'], accountNumbers: ['discarded'],
    } } }));
    expect(await register.lookup(nip, date)).toEqual({ ok: true, value: {
      name: 'Example Company', workingAddress: 'Example Street 12, 00-916 Warsaw', residenceAddress: null,
    } });
    const request = fetchImpl.mock.calls[0];
    expect(String(request?.[0])).toBe(`https://wykazpodatnikowvat.mf.gov.pl/api/search/nip/${nip}?date=${date}`);
    expect(request?.[1]).toMatchObject({ method: 'GET', redirect: 'error', signal: expect.any(AbortSignal) });
  });

  it('rejects invalid path input without a request', async () => {
    const { fetchImpl, register } = withResponse(Response.json({}));
    expect(await register.lookup('123', date)).toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('distinguishes a missing subject from a subject without either address', async () => {
    expect(await withResponse(Response.json({ result: { subject: null } })).register.lookup(nip, date)).toEqual({ ok: true, value: null });
    expect(await withResponse(Response.json({ result: { subject: { name: 'Example Company' } } })).register.lookup(nip, date))
      .toEqual({ ok: true, value: { name: 'Example Company' } });
  });

  it.each([429, 400, 302, 503])('handles upstream HTTP %i without decoding the error body', async (status) => {
    const { register } = withResponse(new Response('Untrusted body', { status }));
    expect(await register.lookup(nip, date)).toMatchObject({ ok: false, error: {
      code: status === 429 ? 'rate_limited' : 'integration_unavailable',
    } });
  });

  it('passes a whole-second register delay through on a 429', async () => {
    const { register } = withResponse(new Response('Untrusted body', { status: 429, headers: { 'Retry-After': '120' } }));
    expect(await register.lookup(nip, date)).toEqual({ ok: false, error: {
      code: 'rate_limited', message: 'Too many requests', details: { retryAfterSeconds: 120 },
    } });
  });

  it.each([['Wed, 21 Oct 2026 07:28:00 GMT'], ['0'], ['-5'], ['1.5'], ['86401'], ['000000'], [''], [null]])(
    'drops an unusable register delay %j on a 429', async (retryAfter) => {
      const headers = new Headers();
      if (retryAfter !== null) headers.set('Retry-After', retryAfter);
      const { register } = withResponse(new Response('Untrusted body', { status: 429, headers }));
      expect(await register.lookup(nip, date)).toEqual({ ok: false, error: { code: 'rate_limited', message: 'Too many requests' } });
    },
  );

  it.each(['not JSON', '{"result": {"subject": {"name": 42}}}'])('refuses an unexpected 200 body', async (body) => {
    expect(await withResponse(new Response(body)).register.lookup(nip, date)).toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
  });

  it('cancels the upstream stream when it crosses the read limit without a content length', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(128 * 1024));
        controller.enqueue(new Uint8Array(1));
      },
      cancel,
    });
    expect(await withResponse(new Response(stream)).register.lookup(nip, date)).toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('gives fetch a five-second abort signal and hides network or timeout details', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('Untrusted transport detail')), { once: true });
    }));
    const response = createVatRegister(fetchImpl).lookup(nip, date);
    controller.abort();
    expect(timeout).toHaveBeenCalledExactlyOnceWith(5_000);
    expect(await response).toEqual({ ok: false, error: { code: 'integration_unavailable', message: 'The integration is unreachable' } });
  });
});
