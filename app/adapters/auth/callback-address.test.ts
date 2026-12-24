import { createEmailVerificationToken } from 'better-auth/api';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { ok } from '#core/domain/index.js';
import { createEmailOutboxRepository, createPlatformAuthSendLog } from '#adapters/db/email-outbox.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { createDevEmailPort } from '#adapters/email/dev.js';

import { locationSafeAddress } from './callback-address.js';
import { createAuth } from './create-auth.js';

const baseUrl = 'http://localhost:48730';
const secret = 'callback-address-test-secret-at-least-32-characters';
const googleClientId = 'callback-address-test.apps.example.test';
const email = 'callback-address@example.test';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let auth: ReturnType<typeof createAuth>;
let ipSuffix = 1;

const postJson = (path: string, body: object) => auth.handler(new Request(`${baseUrl}/api/auth${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: baseUrl, 'x-forwarded-for': `198.51.100.${ipSuffix++}` },
  body: JSON.stringify(body),
}));

const verifyEmail = async (callbackURL: string) => {
  const query = new URLSearchParams({ token: await createEmailVerificationToken(secret, email), callbackURL });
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
  const signedUp = await postJson('/sign-up/email', { name: 'Ada', email, password: 'callback-address-password' });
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

  it.each(['/a\r\nb', '/\n/other.example.test', '/\tb', '/\u007f'])(
    'leaves the relative address %j to the refusal of control characters',
    (address) => {
      expect(locationSafeAddress(address)).toBe(address);
    },
  );

  it('encodes a lone surrogate as the replacement character', () => {
    expect(locationSafeAddress('/a\ud800b')).toBe('/a%EF%BF%BDb');
  });

  it('keeps the origin of an absolute address with an international host', () => {
    const address = 'https://\u017cuk.example.test/\u017c';
    expect(new URL(locationSafeAddress(address)).href).toBe(new URL(address).href);
  });
});

describe('callback addresses in redirects', () => {
  const addresses = [
    ['a letter outside Latin-1', `${baseUrl}/\u017c?q=\u017c`, `${baseUrl}/%C5%BC?q=%C5%BC`],
    ['an emoji', '/\u{1f680}', '/%F0%9F%9A%80'],
    ['a Latin-1 letter', '/\u00e9', '/%C3%A9'],
    ['a line break', `${baseUrl}/a\r\nx-injected: 1`, `${baseUrl}/a%0D%0Ax-injected:%201`],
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

  it('keeps the origin check refusing foreign addresses and relative ones with control characters', async () => {
    const context = await auth.$context;
    const skipOriginCheck = context.skipOriginCheck;
    context.skipOriginCheck = false;
    try {
      const statuses = await Promise.all(['/a\r\nb', '/\n/other.example.test', 'https://other.example.test/\u017c', `${baseUrl}/\u017c`]
        .map(async (address) => (await verifyEmail(address)).status));

      expect(statuses).toEqual([403, 403, 403, 302]);
    } finally {
      context.skipOriginCheck = skipOriginCheck;
    }
  });
});
