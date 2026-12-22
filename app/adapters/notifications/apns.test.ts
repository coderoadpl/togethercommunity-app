import { generateKeyPairSync, verify } from 'node:crypto';
import { createServer, type Http2Server, type IncomingHttpHeaders, type ServerHttp2Session, type ServerHttp2Stream } from 'node:http2';

import { afterEach, describe, expect, it } from 'vitest';

import { orderPaidPushPayload, type PushDevice } from '#core/domain/index.js';

import { APNS_TOKEN_LIFETIME_MS, createApnsSender, decodeApnsPrivateKey, signApnsProviderToken } from './apns.js';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const credentials = { keyId: 'KEYID12345', teamId: 'TEAMID1234', privateKeyP8: privateKeyPem };
const BUNDLE_ID = 'app.example.together';

const device: Pick<PushDevice, 'token' | 'environment' | 'bundleId'> = {
  token: 'ab'.repeat(32),
  environment: 'sandbox',
  bundleId: BUNDLE_ID,
};

const payload = orderPaidPushPayload({
  tenantId: 'tenant-1',
  orderId: 'order-1',
  buyer: 'Ada Buyer',
  amountCents: 12_900,
  currency: 'PLN',
  language: 'en',
});

interface ReceivedRequest {
  headers: IncomingHttpHeaders;
  body: string;
}

type Responder = (stream: ServerHttp2Stream) => void;

const reply = (status: number, body?: object): Responder => (stream) => {
  stream.respond({ ':status': status, 'content-type': 'application/json' });
  stream.end(body === undefined ? '' : JSON.stringify(body));
};

const silent: Responder = () => undefined;

let server: Http2Server | undefined;
const openSessions = new Set<ServerHttp2Session>();

const startMockApns = async (responders: Responder[]) => {
  const received: ReceivedRequest[] = [];
  const mock = createServer();
  mock.on('session', (session) => {
    openSessions.add(session);
  });
  mock.on('stream', (stream, headers) => {
    let body = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      body += chunk;
    });
    stream.on('end', () => {
      received.push({ headers, body });
      const respond = responders[Math.min(received.length - 1, responders.length - 1)] ?? silent;
      respond(stream);
    });
  });
  await new Promise<void>((resolve) => mock.listen(0, '127.0.0.1', resolve));
  server = mock;
  const address = mock.address();
  if (address === null || typeof address === 'string') throw new Error('The mock APNs server has no port');
  const origin = `http://127.0.0.1:${address.port}`;
  return { received, origins: { sandbox: origin, production: origin } };
};

afterEach(async () => {
  const running = server;
  server = undefined;
  if (running === undefined) return;
  await new Promise<void>((resolve) => {
    running.close(() => resolve());
    for (const session of openSessions) session.destroy();
    openSessions.clear();
  });
});

const bearerOf = (request: ReceivedRequest | undefined): string => {
  const authorization = request?.headers.authorization ?? '';
  return authorization.replace(/^bearer /, '');
};

const decodeSegment = (segment: string | undefined): unknown => JSON.parse(Buffer.from(segment ?? '', 'base64url').toString('utf8'));

describe('APNs provider token', () => {
  it('signs an ES256 token that verifies against the key and names the key and team', () => {
    const token = signApnsProviderToken(decodeApnsPrivateKey(privateKeyPem), 'KEYID12345', 'TEAMID1234', 1_800_000_000);
    const [header, claims, signature] = token.split('.');
    expect(decodeSegment(header)).toEqual({ alg: 'ES256', kid: 'KEYID12345' });
    expect(decodeSegment(claims)).toEqual({ iss: 'TEAMID1234', iat: 1_800_000_000 });
    const valid = verify(
      'sha256',
      Buffer.from(`${header ?? ''}.${claims ?? ''}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature ?? '', 'base64url'),
    );
    expect(valid).toBe(true);
  });

  it('accepts the key as PEM or as base64-encoded PEM and refuses a non-P-256 key', () => {
    expect(decodeApnsPrivateKey(Buffer.from(privateKeyPem).toString('base64')).asymmetricKeyType).toBe('ec');
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(() => decodeApnsPrivateKey(rsa)).toThrow(/P-256/);
  });
});

describe('createApnsSender', () => {
  it('is a logged no-op when the credentials are missing', async () => {
    const logs: string[] = [];
    const sender = createApnsSender({ credentials: undefined, log: (message) => logs.push(message) });
    expect(sender.configured).toBe(false);
    await expect(sender.send(device, payload)).resolves.toBe('failed');
    expect(logs.join('\n')).toMatch(/not set; paid-order push notifications are disabled/);
  });

  it('delivers the exact payload with the topic, push type and bearer token', async () => {
    const mock = await startMockApns([reply(200)]);
    const sender = createApnsSender({ credentials, origins: mock.origins });
    await expect(sender.send(device, payload)).resolves.toBe('delivered');
    const [request] = mock.received;
    expect(request?.headers[':method']).toBe('POST');
    expect(request?.headers[':path']).toBe(`/3/device/${device.token}`);
    expect(request?.headers['apns-topic']).toBe(BUNDLE_ID);
    expect(request?.headers['apns-push-type']).toBe('alert');
    expect(JSON.parse(request?.body ?? '')).toEqual({
      aps: { alert: { title: 'New order', body: expect.stringMatching(/^Ada Buyer · PLN\s129\.00$/u) }, sound: 'default' },
      together: { kind: 'order_paid', tenantId: 'tenant-1', orderId: 'order-1' },
    });
    expect(decodeSegment(bearerOf(request).split('.')[1])).toMatchObject({ iss: 'TEAMID1234' });
  });

  it('reuses the provider token for fifty minutes and then signs a new one', async () => {
    const mock = await startMockApns([reply(200)]);
    let now = 1_800_000_000_000;
    const sender = createApnsSender({ credentials, origins: mock.origins, nowMs: () => now });
    await sender.send(device, payload);
    now += APNS_TOKEN_LIFETIME_MS - 1;
    await sender.send(device, payload);
    now += 1;
    await sender.send(device, payload);
    const tokens = mock.received.map(bearerOf);
    expect(tokens[1]).toBe(tokens[0]);
    expect(tokens[2]).not.toBe(tokens[0]);
    expect(decodeSegment(tokens[2]?.split('.')[1])).toMatchObject({ iat: Math.floor(now / 1000) });
  });

  it('signs a fresh provider token after Apple reports it expired', async () => {
    const mock = await startMockApns([reply(403, { reason: 'ExpiredProviderToken' }), reply(200)]);
    const sender = createApnsSender({ credentials, origins: mock.origins, nowMs: () => 1_800_000_000_000 });
    await expect(sender.send(device, payload)).resolves.toBe('failed');
    await expect(sender.send(device, payload)).resolves.toBe('delivered');
    const tokens = mock.received.map(bearerOf);
    expect(tokens[1]).not.toBe(tokens[0]);
  });

  it.each([
    ['410 Unregistered', reply(410, { reason: 'Unregistered' }), 'unregistered'],
    ['400 BadDeviceToken', reply(400, { reason: 'BadDeviceToken' }), 'unregistered'],
    ['400 BadTopic', reply(400, { reason: 'BadTopic' }), 'failed'],
    ['500', reply(500, { reason: 'InternalServerError' }), 'failed'],
  ] as const)('maps %s to %s', async (_label, responder, outcome) => {
    const mock = await startMockApns([responder]);
    const logs: string[] = [];
    const sender = createApnsSender({ credentials, origins: mock.origins, log: (message) => logs.push(message) });
    await expect(sender.send(device, payload)).resolves.toBe(outcome);
    if (outcome === 'failed') expect(logs.join('\n')).not.toContain(device.token);
  });

  it('gives up on a request that does not answer in time', async () => {
    const mock = await startMockApns([silent]);
    const logs: string[] = [];
    const sender = createApnsSender({ credentials, origins: mock.origins, requestTimeoutMs: 50, log: (message) => logs.push(message) });
    await expect(sender.send(device, payload)).resolves.toBe('failed');
    expect(logs.join('\n')).toMatch(/timed out/);
  });

  it('gives up on a response that keeps trickling past the deadline', async () => {
    const trickle: Responder = (stream) => {
      stream.respond({ ':status': 200, 'content-type': 'application/json' });
      const timer = setInterval(() => stream.write(' '), 10);
      stream.on('close', () => clearInterval(timer));
    };
    const mock = await startMockApns([trickle]);
    const logs: string[] = [];
    const sender = createApnsSender({ credentials, origins: mock.origins, requestTimeoutMs: 100, log: (message) => logs.push(message) });
    await expect(sender.send(device, payload)).resolves.toBe('failed');
    expect(logs.join('\n')).toMatch(/timed out/);
  });

  it('refuses an oversized response body', async () => {
    const oversized: Responder = (stream) => {
      stream.respond({ ':status': 400, 'content-type': 'application/json' });
      stream.end(JSON.stringify({ reason: 'BadDeviceToken', padding: 'x'.repeat(10_000) }));
    };
    const mock = await startMockApns([oversized]);
    const logs: string[] = [];
    const sender = createApnsSender({ credentials, origins: mock.origins, log: (message) => logs.push(message) });
    await expect(sender.send(device, payload)).resolves.toBe('failed');
    expect(logs.join('\n')).toMatch(/exceeded/);
  });

  it('reports an unreachable host as a failed delivery', async () => {
    const sender = createApnsSender({
      credentials,
      origins: { sandbox: 'http://127.0.0.1:1', production: 'http://127.0.0.1:1' },
      requestTimeoutMs: 1000,
    });
    await expect(sender.send(device, payload)).resolves.toBe('failed');
  });

  it('pins the topic to the configured bundle and refuses other bundles', async () => {
    const mock = await startMockApns([reply(200)]);
    const sender = createApnsSender({ credentials, bundleId: BUNDLE_ID, origins: mock.origins });
    expect(sender.acceptsBundleId(BUNDLE_ID)).toBe(true);
    expect(sender.acceptsBundleId('app.example.other')).toBe(false);
    await expect(sender.send({ ...device, bundleId: 'app.example.other' }, payload)).resolves.toBe('failed');
    expect(mock.received).toHaveLength(0);
  });
});
