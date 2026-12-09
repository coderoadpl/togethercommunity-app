import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createKsefClient } from './ksef.js';

const certificate = readFileSync(
  new URL('./fixtures/ksef-test-certificate.pem', import.meta.url),
  'utf8',
).replace(/-----[^-]+-----|\s/g, '');

const json = (value: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

describe('KSeF API client', () => {
  it.each([
    { scenario: 'different tokens in live and test slots', credentialSlot: 'test' as const, token: 'test-token', rejected: false },
    { scenario: 'the same token in live and test slots', credentialSlot: 'test' as const, token: 'live-token', rejected: false },
    { scenario: 'a rotated token in the same slot', credentialSlot: 'live' as const, token: 'rotated-token', rejected: false },
    { scenario: 'an invalid test token after live authentication', credentialSlot: 'test' as const, token: 'invalid-token', rejected: true },
  ])('isolates authentication and session material for $scenario on TEST', async ({ credentialSlot, token, rejected }) => {
    let authenticationCount = 0;
    let sessionCount = 0;
    const submissions: Array<{ path: string; authorization: string | null }> = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const authorization = new Headers(init?.headers).get('authorization');
      if (url.pathname.endsWith('/auth/challenge')) {
        return json({ challenge: 'challenge', timestampMs: 1785186000000 });
      }
      if (url.pathname.endsWith('/security/public-key-certificates')) {
        return json([{
          certificate,
          publicKeyId: 'public-key-id',
          validFrom: '1998-01-01T00:00:00Z',
          validTo: '1999-01-01T00:00:00Z',
          usage: ['KsefTokenEncryption', 'SymmetricKeyEncryption'],
        }]);
      }
      if (url.pathname.endsWith('/auth/ksef-token')) {
        authenticationCount += 1;
        if (rejected && authenticationCount > 1) return json({ title: 'Invalid token' }, 401);
        return json({
          referenceNumber: 'auth-ref',
          authenticationToken: { token: 'operation-jwt', validUntil: '1998-07-27T11:00:00Z' },
        }, 202);
      }
      if (url.pathname.endsWith('/auth/auth-ref')) {
        return json({ status: { code: 200, description: 'ok' } });
      }
      if (url.pathname.endsWith('/auth/token/redeem')) {
        return json({
          accessToken: { token: `access-${String(authenticationCount)}`, validUntil: '1998-07-27T11:00:00Z' },
          refreshToken: { token: `refresh-${String(authenticationCount)}`, validUntil: '1998-08-03T10:00:00Z' },
        });
      }
      if (url.pathname.endsWith('/sessions/online')) {
        sessionCount += 1;
        return json({ referenceNumber: `session-${String(sessionCount)}`, validUntil: '1998-07-27T22:00:00Z' }, 201);
      }
      if (url.pathname.endsWith('/invoices')) {
        submissions.push({ path: url.pathname, authorization });
        return json({ referenceNumber: 'invoice-ref' }, 202);
      }
      if (url.pathname.endsWith('/close')) return new Response(null, { status: 204 });
      throw new Error(`Unexpected request: ${url.pathname}`);
    };
    const client = createKsefClient({
      fetcher,
      baseUrls: { test: 'https://test.example.com/v2', production: 'https://production.example.com/v2' },
      now: () => new Date('1998-07-27T10:00:00Z'),
      wait: async () => undefined,
    });
    const live = {
      environment: 'test' as const,
      credentials: { tenantId: 'tenant-1', credentialSlot: 'live' as const, token: 'live-token', contextNip: '5555555555' },
    };
    const other = { ...live, credentials: { ...live.credentials, credentialSlot, token } };
    expect((await client.validateCredentials(live)).ok).toBe(true);
    expect(await client.openSession(live)).toEqual({ ok: true, value: { sessionReference: 'session-1' } });
    const validated = await client.validateCredentials(other);
    expect(authenticationCount).toBe(2);
    if (rejected) {
      expect(validated).toMatchObject({ ok: false, error: { code: 'integration_auth' } });
      expect(await client.openSession(other)).toMatchObject({ ok: false, error: { code: 'integration_auth' } });
      expect(authenticationCount).toBe(3);
      expect(sessionCount).toBe(1);
      expect(await client.openSession(live)).toEqual({ ok: true, value: { sessionReference: 'session-1' } });
      return;
    }
    expect(validated.ok).toBe(true);
    const xml = '<Faktura>frozen</Faktura>';
    const invoiceHashHex = createHash('sha256').update(xml).digest('hex');
    expect(await client.submitInvoice({ ...other, sessionReference: 'session-1', xml, invoiceHashHex }))
      .toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
    expect(submissions).toHaveLength(0);
    expect(await client.openSession(other)).toEqual({ ok: true, value: { sessionReference: 'session-2' } });
    for (const [input, sessionReference] of [[live, 'session-1'], [other, 'session-2']] as const) {
      expect((await client.submitInvoice({ ...input, sessionReference, xml, invoiceHashHex })).ok).toBe(true);
    }
    expect(submissions).toEqual([
      { path: '/v2/sessions/online/session-1/invoices', authorization: 'Bearer access-1' },
      { path: '/v2/sessions/online/session-2/invoices', authorization: 'Bearer access-2' },
    ]);
    expect((await client.closeSession({ ...other, sessionReference: 'session-2' })).ok).toBe(true);
    expect(await client.openSession(live)).toEqual({ ok: true, value: { sessionReference: 'session-1' } });
    expect(authenticationCount).toBe(2);
    expect(sessionCount).toBe(2);
  });

  it('authenticates with an encrypted BYO token, isolates tenant sessions, and refreshes access', async () => {
    const requests: Array<{ path: string; authorization: string | null; body: unknown }> = [];
    let statusCalls = 0;
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const headers = new Headers(init?.headers);
      const rawBody = typeof init?.body === 'string' ? init.body : '';
      requests.push({
        path: url.pathname,
        authorization: headers.get('authorization'),
        body: rawBody === '' ? null : JSON.parse(rawBody),
      });
      if (url.pathname.endsWith('/auth/challenge')) {
        return json({ challenge: 'challenge-1', timestampMs: 1785186000000 });
      }
      if (url.pathname.endsWith('/security/public-key-certificates')) {
        return json([{
          certificate,
          certificateId: 'certificate-id',
          publicKeyId: 'public-key-id',
          validFrom: '1998-01-01T00:00:00Z',
          validTo: '1999-01-01T00:00:00Z',
          usage: ['KsefTokenEncryption', 'SymmetricKeyEncryption'],
        }]);
      }
      if (url.pathname.endsWith('/auth/ksef-token')) {
        return json({
          referenceNumber: 'auth-ref',
          authenticationToken: { token: 'operation-jwt', validUntil: '1998-07-27T11:00:00Z' },
        }, 202);
      }
      if (url.pathname.endsWith('/auth/auth-ref')) {
        return json({ status: { code: 200, description: 'ok' } });
      }
      if (url.pathname.endsWith('/auth/token/redeem')) {
        return json({
          accessToken: { token: 'access-1', validUntil: '1998-07-27T10:15:00Z' },
          refreshToken: { token: 'refresh-1', validUntil: '1998-08-03T10:00:00Z' },
        });
      }
      if (url.pathname.endsWith('/auth/token/refresh')) {
        return json({
          accessToken: { token: 'access-2', validUntil: '1998-07-27T10:30:00Z' },
        });
      }
      if (url.pathname.endsWith('/sessions/online')) {
        return json({ referenceNumber: 'session-ref', validUntil: '1998-07-27T22:00:00Z' }, 201);
      }
      if (url.pathname.endsWith('/sessions/session-ref/invoices/invoice-ref')) {
        statusCalls += 1;
        if (statusCalls === 1) return json({ title: 'expired' }, 401);
        return json({
          referenceNumber: 'invoice-ref',
          invoiceHash: 'hash',
          ksefNumber: '5555555555-20260727-ABC-01',
          acquisitionDate: '1998-07-27T10:01:00.3403321+00:00',
          invoicingDate: '1998-07-27T12:01:00.1234567+02:00',
          permanentStorageDate: '1998-07-27T10:02:00.0000000+00:00',
          status: { code: 200, description: 'Sukces' },
        });
      }
      throw new Error(`Unexpected request: ${url.pathname}`);
    };
    const client = createKsefClient({
      fetcher,
      baseUrls: {
        test: 'https://api-test.ksef.mf.gov.pl/v2',
        production: 'https://api.ksef.mf.gov.pl/v2',
      },
      now: () => new Date('1998-07-27T10:00:00Z'),
      wait: async () => undefined,
    });
    const input = {
      environment: 'test' as const,
      credentials: { tenantId: 'tenant-1', credentialSlot: 'live' as const, token: 'tenant-ksef-token', contextNip: '5555555555' },
    };

    expect((await client.validateCredentials(input)).ok).toBe(true);
    expect(await client.openSession(input)).toEqual({
      ok: true,
      value: { sessionReference: 'session-ref' },
    });
    expect(await client.openSession({
      ...input,
      credentials: { ...input.credentials, tenantId: 'tenant-2' },
    })).toEqual({
      ok: true,
      value: { sessionReference: 'session-ref' },
    });
    expect(await client.openSession(input)).toEqual({
      ok: true,
      value: { sessionReference: 'session-ref' },
    });
    expect(await client.getInvoiceStatus({
      ...input,
      sessionReference: 'session-ref',
      invoiceReference: 'invoice-ref',
    })).toMatchObject({
      ok: true,
      value: {
        code: 200,
        ksefNumber: '5555555555-20260727-ABC-01',
        acquisitionAt: '1998-07-27T10:01:00.340Z',
        invoicingAt: '1998-07-27T10:01:00.123Z',
        permanentStorageAt: '1998-07-27T10:02:00.000Z',
      },
    });

    const authRequest = requests.find((request) => request.path.endsWith('/auth/ksef-token'));
    expect(authRequest?.body).toMatchObject({
      challenge: 'challenge-1',
      contextIdentifier: { type: 'Nip', value: '5555555555' },
      publicKeyId: 'public-key-id',
    });
    expect(authRequest?.body).not.toMatchObject({ encryptedToken: 'tenant-ksef-token' });
    expect(requests.filter((request) => request.path.endsWith('/sessions/online'))).toHaveLength(2);
    expect(requests.find((request) => request.path.endsWith('/auth/token/refresh'))?.authorization)
      .toBe('Bearer refresh-1');
    expect(requests.at(-1)?.authorization).toBe('Bearer access-2');
  });

  it('submits encrypted XML, follows correlation pages, downloads UPO, and closes the session', async () => {
    const requests: Array<{ path: string; headers: Headers; body: unknown }> = [];
    let sessionOpenCount = 0;
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const headers = new Headers(init?.headers);
      const rawBody = typeof init?.body === 'string' ? init.body : '';
      requests.push({
        path: url.pathname,
        headers,
        body: rawBody === '' ? null : JSON.parse(rawBody),
      });
      if (url.pathname.endsWith('/auth/challenge')) {
        return json({ challenge: 'challenge-1', timestampMs: 1785186000000 });
      }
      if (url.pathname.endsWith('/security/public-key-certificates')) {
        return json([{
          certificate,
          certificateId: 'certificate-id',
          publicKeyId: 'public-key-id',
          validFrom: '1998-01-01T00:00:00Z',
          validTo: '1999-01-01T00:00:00Z',
          usage: ['KsefTokenEncryption', 'SymmetricKeyEncryption'],
        }]);
      }
      if (url.pathname.endsWith('/auth/ksef-token')) {
        return json({
          referenceNumber: 'auth-ref',
          authenticationToken: { token: 'operation-jwt', validUntil: '1998-07-27T11:00:00Z' },
        }, 202);
      }
      if (url.pathname.endsWith('/auth/auth-ref')) {
        return json({ status: { code: 200, description: 'ok' } });
      }
      if (url.pathname.endsWith('/auth/token/redeem')) {
        return json({
          accessToken: { token: 'access-1', validUntil: '1998-07-27T10:15:00Z' },
          refreshToken: { token: 'refresh-1', validUntil: '1998-08-03T10:00:00Z' },
        });
      }
      if (url.pathname.endsWith('/sessions/online')) {
        sessionOpenCount += 1;
        return json({
          referenceNumber: `session-ref-${String(sessionOpenCount)}`,
          validUntil: '1998-07-27T22:00:00Z',
        }, 201);
      }
      if (url.pathname.endsWith('/sessions/online/session-ref-1/invoices')) {
        return json({ referenceNumber: 'invoice-ref' }, 202);
      }
      if (url.pathname.endsWith('/sessions/session-ref-1/invoices')) {
        return headers.get('x-continuation-token') === null
          ? json({ invoices: [], continuationToken: 'next-page' })
          : json({
              invoices: [{
                referenceNumber: 'invoice-ref',
                invoiceHash: 'hash',
                status: { code: 150, description: 'processing' },
              }],
              continuationToken: null,
            });
      }
      if (url.pathname.endsWith('/sessions/session-ref-1/invoices/invoice-ref/upo')) {
        return new Response('<UPO>signed</UPO>', {
          status: 200,
          headers: { 'content-type': 'application/xml' },
        });
      }
      if (url.pathname.endsWith('/sessions/session-ref-1/invoices/rate-limited')) {
        return json({ title: 'slow down' }, 429, { 'retry-after': '12' });
      }
      if (url.pathname.endsWith('/sessions/online/session-ref-1/close')) {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected request: ${url.pathname}`);
    };
    const client = createKsefClient({
      fetcher,
      baseUrls: {
        test: 'https://api-test.ksef.mf.gov.pl/v2',
        production: 'https://api.ksef.mf.gov.pl/v2',
      },
      now: () => new Date('1998-07-27T10:00:00Z'),
      wait: async () => undefined,
    });
    const input = {
      environment: 'test' as const,
      credentials: {
        tenantId: 'tenant-1',
        credentialSlot: 'live' as const,
        token: 'tenant-ksef-token',
        contextNip: '5555555555',
      },
    };
    const xml = '<Faktura>frozen</Faktura>\n';
    const invoiceHashHex = createHash('sha256').update(xml).digest('hex');

    const opened = await client.openSession(input);
    expect(opened).toEqual({
      ok: true,
      value: { sessionReference: 'session-ref-1' },
    });
    expect(await client.submitInvoice({
      ...input,
      sessionReference: 'session-ref-1',
      xml,
      invoiceHashHex,
    })).toEqual({
      ok: true,
      value: { invoiceReference: 'invoice-ref' },
    });
    expect(await client.listSessionInvoices({
      ...input,
      sessionReference: 'session-ref-1',
    })).toMatchObject({
      ok: true,
      value: [{ invoiceReference: 'invoice-ref' }],
    });
    expect(await client.downloadUpo({
      ...input,
      sessionReference: 'session-ref-1',
      invoiceReference: 'invoice-ref',
      ksefNumber: null,
    })).toEqual({ ok: true, value: '<UPO>signed</UPO>' });
    expect(await client.getInvoiceStatus({
      ...input,
      sessionReference: 'session-ref-1',
      invoiceReference: 'rate-limited',
    })).toMatchObject({
      ok: false,
      error: {
        code: 'rate_limited',
        details: { retryAfterMs: 12_000 },
      },
    });
    expect(await client.closeSession({
      ...input,
      sessionReference: 'session-ref-1',
    })).toEqual({ ok: true, value: undefined });
    expect(await client.openSession(input)).toEqual({
      ok: true,
      value: { sessionReference: 'session-ref-2' },
    });

    const submitted = requests.find((request) =>
      request.path.endsWith('/sessions/online/session-ref-1/invoices'));
    expect(submitted?.body).toMatchObject({
      invoiceHash: Buffer.from(invoiceHashHex, 'hex').toString('base64'),
      invoiceSize: Buffer.byteLength(xml),
      offlineMode: false,
    });
    expect(submitted?.body).not.toMatchObject({
      encryptedInvoiceContent: Buffer.from(xml).toString('base64'),
    });
    expect(requests.filter((request) =>
      request.path.endsWith('/sessions/session-ref-1/invoices'))[1]?.headers
      .get('x-continuation-token')).toBe('next-page');
  });
});

describe('KSeF failure diagnosis', () => {
  const token = 'tenant-ksef-token';
  const contextNip = '5555555555';
  const bearer = 'operation-jwt';
  const input = {
    environment: 'test' as const,
    credentials: { tenantId: 'tenant-1', credentialSlot: 'live' as const, token, contextNip },
  };

  type Route = () => Response | Promise<Response>;

  const html = (body = '<html><body>Gateway</body></html>'): Response =>
    new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });

  const timeout = (): DOMException =>
    new DOMException('The operation was aborted due to timeout', 'TimeoutError');

  const fetchFailed = (code: string, name = 'Error'): TypeError => {
    const cause = Object.assign(new Error(`connect ${code} api-test.ksef.mf.gov.pl`), { code });
    cause.name = name;
    return new TypeError('fetch failed', { cause });
  };

  const fetcherWith = (routes: Record<string, Route>): typeof fetch => async (request) => {
    const url = new URL(typeof request === 'string' ? request : request instanceof URL ? request.href : request.url);
    const path = url.pathname.replace(/^\/v2/, '');
    const route = routes[path];
    if (route !== undefined) return route();
    if (path === '/auth/challenge') return json({ challenge: 'challenge-1', timestampMs: 1785186000000 });
    if (path === '/security/public-key-certificates') {
      return json([{
        certificate,
        publicKeyId: 'public-key-id',
        validFrom: '1998-01-01T00:00:00Z',
        validTo: '1999-01-01T00:00:00Z',
        usage: ['KsefTokenEncryption', 'SymmetricKeyEncryption'],
      }]);
    }
    if (path === '/auth/ksef-token') {
      return json({
        referenceNumber: 'auth-ref',
        authenticationToken: { token: bearer, validUntil: '1998-07-27T11:00:00Z' },
      }, 202);
    }
    if (path === '/auth/auth-ref') return json({ status: { code: 200, description: 'ok' } });
    if (path === '/auth/token/redeem') {
      return json({
        accessToken: { token: 'access-1', validUntil: '1998-07-27T10:00:10Z' },
        refreshToken: { token: 'refresh-1', validUntil: '1998-08-03T10:00:00Z' },
      });
    }
    if (path === '/auth/token/refresh') {
      return json({ accessToken: { token: 'access-2', validUntil: '1998-07-27T10:30:00Z' } });
    }
    throw new Error(`Unexpected request: ${url.pathname}`);
  };

  const clientWith = (routes: Record<string, Route>, now = () => new Date('1998-07-27T10:00:00Z')) =>
    createKsefClient({
      fetcher: fetcherWith(routes),
      baseUrls: { test: 'https://test.example.com/v2', production: 'https://production.example.com/v2' },
      now,
      wait: async () => undefined,
    });

  const failure = (message: string) => ({ ok: false, error: { code: 'integration_unavailable', message } });

  it.each([
    {
      scenario: 'a timeout at the challenge',
      routes: { '/auth/challenge': () => { throw timeout(); } },
      message: 'KSeF authentication is unreachable (stage challenge: TimeoutError)',
    },
    {
      scenario: 'an HTML answer at the challenge',
      routes: { '/auth/challenge': () => html() },
      message: 'KSeF authentication got an answer that is not JSON (stage challenge: HTTP 200, text/html)',
    },
    {
      scenario: 'a timeout while reading the challenge body',
      routes: {
        '/auth/challenge': () => new Response(new ReadableStream({
          pull: (controller) => { controller.error(timeout()); },
        }), { headers: { 'content-type': 'application/json' } }),
      },
      message: 'KSeF authentication is unreachable (stage challenge: TimeoutError)',
    },
    {
      scenario: 'an unreachable certificate list',
      routes: { '/security/public-key-certificates': () => { throw fetchFailed('ECONNRESET'); } },
      message: 'KSeF public certificate endpoint is unreachable (TypeError, caused by Error ECONNRESET)',
    },
    {
      scenario: 'an HTML certificate list',
      routes: { '/security/public-key-certificates': () => html() },
      message: 'KSeF public certificate endpoint got an answer that is not JSON (HTTP 200, text/html)',
    },
    {
      scenario: 'a fetch failure at the KSeF token step',
      routes: { '/auth/ksef-token': () => { throw fetchFailed('ENOTFOUND'); } },
      message: 'KSeF authentication is unreachable (stage ksef-token: TypeError, caused by Error ENOTFOUND)',
    },
    {
      scenario: 'a timeout while polling',
      routes: { '/auth/auth-ref': () => { throw timeout(); } },
      message: 'KSeF authentication is unreachable (stage poll: TimeoutError)',
    },
    {
      scenario: 'a non-JSON poll answer without a content type',
      routes: { '/auth/auth-ref': () => new Response(new TextEncoder().encode('busy'), { status: 200 }) },
      message: 'KSeF authentication got an answer that is not JSON (stage poll: HTTP 200, no content type)',
    },
    {
      scenario: 'a connect timeout at redeem',
      routes: {
        '/auth/token/redeem': () => { throw fetchFailed('UND_ERR_CONNECT_TIMEOUT', 'ConnectTimeoutError'); },
      },
      message: 'KSeF authentication is unreachable (stage redeem: TypeError, caused by ConnectTimeoutError UND_ERR_CONNECT_TIMEOUT)',
    },
  ])('reports the step and failure class for $scenario', async ({ routes, message }) => {
    expect(await clientWith(routes).validateCredentials(input)).toEqual(failure(message));
  });

  it('reports the certificates stage when choosing the active certificate throws', async () => {
    const client = clientWith({}, () => { throw new RangeError('clock unavailable'); });
    expect(await client.validateCredentials(input)).toEqual(
      failure('KSeF authentication is unreachable (stage certificates: RangeError)'),
    );
  });

  it('reports the encrypt stage when the active certificate cannot be parsed', async () => {
    const client = clientWith({
      '/security/public-key-certificates': () => json([{
        certificate: Buffer.from('not-a-certificate').toString('base64'),
        publicKeyId: 'public-key-id',
        validFrom: '1998-01-01T00:00:00Z',
        validTo: '1999-01-01T00:00:00Z',
        usage: ['KsefTokenEncryption'],
      }]),
    });
    const result = await client.validateCredentials(input);
    expect(result).toMatchObject({ ok: false, error: { code: 'integration_unavailable' } });
    expect(result.ok ? '' : result.error.message)
      .toMatch(/^KSeF authentication is unreachable \(stage encrypt: Error ERR_OSSL_[A-Z0-9_]+\)$/);
  });

  it.each([
    {
      scenario: 'an unreachable refresh endpoint',
      route: () => { throw fetchFailed('ENOTFOUND'); },
      message: 'KSeF token refresh is unreachable (TypeError, caused by Error ENOTFOUND)',
    },
    {
      scenario: 'an HTML refresh answer',
      route: () => html(),
      message: 'KSeF token refresh got an answer that is not JSON (HTTP 200, text/html)',
    },
  ])('reports the failure class for $scenario', async ({ route, message }) => {
    const client = clientWith({ '/auth/token/refresh': route });
    expect((await client.validateCredentials(input)).ok).toBe(true);
    expect(await client.validateCredentials(input)).toEqual(failure(message));
  });

  it('reports the failure class when a protected request does not answer', async () => {
    const client = clientWith({
      '/auth/token/redeem': () => json({
        accessToken: { token: 'access-1', validUntil: '1998-07-27T11:00:00Z' },
        refreshToken: { token: 'refresh-1', validUntil: '1998-08-03T10:00:00Z' },
      }),
      '/sessions/online': () => { throw timeout(); },
    });
    expect(await client.openSession(input)).toEqual(
      failure('KSeF request outcome is unknown (TimeoutError)'),
    );
  });

  it('never puts secrets, bodies, headers or error messages into the diagnosis', async () => {
    const secrets = [token, contextNip, bearer, `Bearer ${bearer}`];
    const leaky = `token=${token} nip=${contextNip} authorization=Bearer ${bearer}`;
    const leakyError = (): Error => new Error(leaky, { cause: new Error(leaky) });
    const hostile = (name: string, code: unknown): Error =>
      Object.assign(new Error(leaky), { name, code, cause: { name: leaky, code: leaky } });
    const scenarios: Array<{ routes: Record<string, Route>; message: string }> = [
      {
        routes: { '/auth/challenge': () => { throw leakyError(); } },
        message: 'KSeF authentication is unreachable (stage challenge: Error, caused by Error)',
      },
      {
        routes: {
          '/auth/challenge': () => new Response(`<html>${leaky}</html>`, {
            status: 200,
            headers: { 'content-type': `text/html; charset=utf-8; token=${token}; nip=${contextNip}; bearer=${bearer}` },
          }),
        },
        message: 'KSeF authentication got an answer that is not JSON (stage challenge: HTTP 200, text/html)',
      },
      {
        routes: {
          '/auth/challenge': () => new Response(`{"challenge": "${leaky}`, {
            status: 200,
            headers: { 'content-type': `text/${token}-${contextNip}+${bearer}` },
          }),
        },
        message: 'KSeF authentication got an answer that is not JSON (stage challenge: HTTP 200, other content type)',
      },
      {
        routes: { '/auth/auth-ref': () => { throw hostile('Error with spaces', 'econnreset lower'); } },
        message: 'KSeF authentication is unreachable (stage poll: unknown, caused by unknown)',
      },
      {
        routes: { '/auth/token/redeem': () => { throw hostile('A'.repeat(41), `E${'E'.repeat(60)}`); } },
        message: 'KSeF authentication is unreachable (stage redeem: unknown, caused by unknown)',
      },
      {
        routes: { '/auth/ksef-token': () => { throw hostile(token, 42); } },
        message: 'KSeF authentication is unreachable (stage ksef-token: unknown, caused by unknown)',
      },
      {
        routes: { '/auth/challenge': () => Promise.reject(leaky) },
        message: 'KSeF authentication is unreachable (stage challenge: unknown)',
      },
    ];
    for (const { routes, message } of scenarios) {
      const result = await clientWith(routes).validateCredentials(input);
      expect(result).toEqual(failure(message));
      for (const secret of secrets) expect(result.ok ? '' : result.error.message).not.toContain(secret);
    }
  });
});
