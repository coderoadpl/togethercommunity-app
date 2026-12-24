import { createEmailVerificationToken } from 'better-auth/api';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { ok } from '#core/domain/index.js';
import { createEmailOutboxRepository, createPlatformAuthSendLog } from '#adapters/db/email-outbox.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { createDevEmailPort } from '#adapters/email/dev.js';

import { callbackAddressEncoding, locationSafeAddress } from './callback-address.js';
import { createAuth } from './create-auth.js';

const baseUrl = 'http://localhost:48730';
const secret = 'callback-address-test-secret-at-least-32-characters';
const googleClientId = 'callback-address-test.apps.example.test';
const email = 'callback-address@example.test';
const password = 'callback-address-password';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let auth: ReturnType<typeof createAuth>;
let ipSuffix = 1;

const postJson = (path: string, body: object) => auth.handler(new Request(`${baseUrl}/api/auth${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: baseUrl, 'x-forwarded-for': `198.51.100.${ipSuffix++}` },
  body: JSON.stringify(body),
}));

const signIn = (body: object) => postJson('/sign-in/email', { email, password, ...body });

const verifyEmail = async (callbackURL: string, neighbours: string[][] = []) => {
  const token = await createEmailVerificationToken(secret, email);
  const query = new URLSearchParams([['token', token], ['callbackURL', callbackURL], ...neighbours]);
  return auth.handler(new Request(`${baseUrl}/api/auth/verify-email?${query}`));
};

const googleTokenAnswer = (nonce: string | null) => {
  const issuedAt = Math.floor(Date.now() / 1000);
  const claims = {
    iss: 'https://accounts.google.com', aud: googleClientId, sub: 'callback-address', name: 'Social member',
    email: 'callback-address-social@example.test', email_verified: true, nonce, iat: issuedAt, exp: issuedAt + 600,
  };
  const [header, payload] = [{ alg: 'none' }, claims].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'));
  return { access_token: 'access', token_type: 'Bearer', expires_in: 600, id_token: `${header}.${payload}.signature` };
};

beforeAll(async () => {
  database = await createTestDatabase(
    'together_callback_address_test',
    process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/together',
  );
  const db = database.db;
  auth = createAuth(db, {
    secret,
    baseUrl,
    baseDomain: 'localhost',
    singleTenantMode: false,
    trustedOrigins: [baseUrl],
    secureCookies: false,
    exposeMagicLinks: false,
    emailOutbox: createEmailOutboxRepository(db),
    emailSender: {
      send: async (message) => {
        const sent = await createDevEmailPort(db).send(message);
        return sent.ok ? ok({ ...sent.value, transport: 'platform' as const }) : sent;
      },
    },
    authSendLog: createPlatformAuthSendLog(db),
    ids: { nextId: () => crypto.randomUUID() },
    clock: { nowIso: () => new Date().toISOString() },
    dispatchEmail: () => undefined,
    defaultTenantName: 'Together',
    google: { clientId: googleClientId, clientSecret: 'callback-address-client-secret' },
  });
  const signedUp = await postJson('/sign-up/email', { name: 'Ada', email, password });
  expect(signedUp.status).toBe(200);
}, 120_000);

afterAll(async () => { await database?.close(); });

describe('locationSafeAddress', () => {
  it.each([
    'https://learn.example.test',
    '/login?verification=verified&returnTo=%2Fmy%2Fcourses%2Fc1#top',
    "/a'b(c)[d]{e}|f",
  ])('keeps %s unchanged', (address) => {
    expect(locationSafeAddress(address)).toBe(address);
  });

  it.each([
    '/a\r\nb', '/\n/other.example.test', '/\tb', '/\u007f', '/\u0080', '/\u0085x', '/\u009f',
    ' ', ' /b', '\n/b', ' //other.example.test', '\u00a0https://learn.example.test', 'other:\u0085x',
  ])(
    'leaves %j to the refusal of the origin check',
    (address) => {
      expect(locationSafeAddress(address)).toBe(address);
    },
  );

  it('encodes a lone surrogate as the replacement character', () => {
    expect(locationSafeAddress('/a\ud800b')).toBe('/a%EF%BF%BDb');
  });

  it.each([
    'https://\u017cuk.example.test/\u017c',
    ' https://learn.example.test/\u017c',
    '\r\n\t https://learn.example.test/a ',
    '\u0001https://learn.example.test/a\u0000',
    'ht\ntps://learn.exa\tmple.test/a\r\nb',
    'https://learn.example.test/\u0001\u0085\ud800?q="\u017c" #"\u017c"',
    'https://user:"\u017c"@learn.example.test\\a b',
  ])('keeps the URL that the origin check reads in %j', (address) => {
    const safe = locationSafeAddress(address);
    expect(safe).toMatch(/^https:[!-~]+$/u);
    expect(new URL(safe).href).toBe(new URL(address).href);
  });

  it('drops the trailing spaces of a relative address', () => {
    expect(locationSafeAddress('/a b  ')).toBe('/a%20b');
  });

  it('reads a long run of spaces inside an address in linear time', () => {
    const spaces = 200_000;
    expect(locationSafeAddress(`/a${' '.repeat(spaces)}b`)).toHaveLength('/ab'.length + 3 * spaces);
  }, 2_000);
});

describe('callbackAddressEncoding', () => {
  it.each(['errorCallbackURL', 'newUserCallbackURL'])('encodes %s next to a null address', async (name) => {
    const [hook] = callbackAddressEncoding().hooks.before;
    const context: object = { body: { callbackURL: null, [name]: '/\u017c' } };

    expect(hook?.matcher(context)).toBe(true);
    expect(await hook?.handler(context)).toEqual({ context: { body: { [name]: '/%C5%BC' } } });
  });
});

describe('callback addresses in redirects', () => {
  const addresses = [
    ['a letter outside Latin-1', `${baseUrl}/\u017c?q=\u017c`, `${baseUrl}/%C5%BC?q=%C5%BC`],
    ['an emoji', '/\u{1f680}', '/%F0%9F%9A%80'],
    ['a Latin-1 letter', '/\u00e9', '/%C3%A9'],
    ['a line break', `${baseUrl}/a\r\nx-injected: 1`, `${baseUrl}/ax-injected:%201`],
    ['a leading space', ` ${baseUrl}/a`, `${baseUrl}/a`],
    ['a leading line feed', `\n${baseUrl}/a`, `${baseUrl}/a`],
    ['a trailing space', '/a ', '/a'],
    ['a quote', '/a"b', '/a%22b'],
    ['only safe characters', '/login?verification=verified&next=%2Fmy#top', '/login?verification=verified&next=%2Fmy#top'],
  ];

  afterEach(() => { vi.unstubAllGlobals(); });

  it.each(addresses)('encodes %s after a verified email address', async (_name, callbackURL, location) => {
    const response = await verifyEmail(callbackURL);

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(location);
    expect(response.headers.get('x-injected')).toBeNull();
  });

  it.each(addresses)('encodes %s after a social sign-in', async (_name, callbackURL, location) => {
    const started = await postJson('/sign-in/social', { provider: 'google', callbackURL });
    expect(started.status).toBe(200);
    const authorization = new URL(z.object({ url: z.string() }).parse(await started.json()).url);
    vi.stubGlobal('fetch', async () => Response.json(googleTokenAnswer(authorization.searchParams.get('nonce'))));

    const query = new URLSearchParams({ code: 'code', state: authorization.searchParams.get('state') ?? '' });
    const response = await auth.handler(new Request(`${baseUrl}/api/auth/callback/google?${query}`, {
      headers: { cookie: started.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ') },
    }));

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(location);
  });

  it.each([
    ['null', { callbackURL: '/\u017c', errorCallbackURL: null }, '/%C5%BC'],
    ['0', { callbackURL: '/\u017c', errorCallbackURL: 0 }, '/%C5%BC'],
    ['false', { callbackURL: '/\u017c', errorCallbackURL: false }, '/%C5%BC'],
    ['a new-user address that is null', { callbackURL: '/\u017c', newUserCallbackURL: null }, '/%C5%BC'],
    ['a repeated address', { callbackURL: '/\u017c', errorCallbackURL: ['/x', '/y'] }, '/%C5%BC'],
    ['null beside a quote', { callbackURL: '/a"b', errorCallbackURL: null }, '/a%22b'],
  ])('encodes the address of a password sign-in next to %s', async (_name, addressFields, location) => {
    const response = await signIn(addressFields);

    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBe(location);
  });

  it.each([
    ['a letter outside Latin-1', '/\u017c', '/%C5%BC'],
    ['a quote', '/a"b', '/a%22b'],
  ])('encodes %s after a verified email address next to a repeated field', async (_name, callbackURL, location) => {
    const response = await verifyEmail(callbackURL, [['errorCallbackURL', '/x'], ['errorCallbackURL', '/y']]);

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(location);
  });

  it('leaves a repeated callback address to the refusal of the library', async () => {
    const verified = await verifyEmail('/\u017c', [['callbackURL', '/a"b']]);
    const signedIn = await signIn({ callbackURL: ['/\u017c', '/a"b'] });

    expect([verified.status, signedIn.status]).toEqual([400, 400]);
    expect([verified.headers.get('location'), signedIn.headers.get('location')]).toEqual([null, null]);
  });

  describe('with the origin check of the library switched on', () => {
    let restoreOriginCheck = () => {};

    beforeAll(async () => {
      const context = await auth.$context;
      const skipOriginCheck = context.skipOriginCheck;
      context.skipOriginCheck = false;
      restoreOriginCheck = () => { context.skipOriginCheck = skipOriginCheck; };
    });

    afterAll(() => { restoreOriginCheck(); });

    it.each([
      ['a relative address with a line break', '/a\r\nb'],
      ['a relative address that hides a host behind a line feed', '/\n/other.example.test'],
      ['a relative address with a C1 control character', '/\u0085x'],
      ['a relative address after a space', ' /a'],
      ['a space', ' '],
      ['a foreign address', 'https://other.example.test/\u017c'],
      ['a foreign address after a space', ' https://other.example.test/'],
    ])('refuses %s', async (_name, callbackURL) => {
      const answers = await Promise.all([verifyEmail(callbackURL), signIn({ callbackURL })]);

      expect(answers.map(({ status }) => status)).toEqual([403, 403]);
    });

    it.each([
      ['a letter outside Latin-1', `${baseUrl}/\u017c`, `${baseUrl}/%C5%BC`],
      ['a leading space', ` ${baseUrl}/a`, `${baseUrl}/a`],
      ['a leading line feed', `\n${baseUrl}/a`, `${baseUrl}/a`],
    ])('accepts an own address with %s', async (_name, callbackURL, location) => {
      const answers = await Promise.all([verifyEmail(callbackURL), signIn({ callbackURL })]);

      expect(answers.map((answer) => [answer.status, answer.headers.get('location')])).toEqual([[302, location], [200, location]]);
    });
  });
});
