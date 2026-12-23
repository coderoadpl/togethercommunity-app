import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';

import { serve } from '@hono/node-server';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { z } from 'zod';

import { BETTER_AUTH_SESSION_PATH } from '#adapters/auth/create-auth.js';
import { verifyRelyingPartyIdToken } from '#adapters/auth/oidc-relying-party-test-fixture.js';
import { encodeSessionAuthentication } from '#adapters/auth/session-authentication.js';
import { generateOidcSigningKey, loadOidcSigningKeys } from '#adapters/auth/oauth2-signing.js';
import { closeDb, createDb, type Db } from '#adapters/db/client.js';
import { activateOAuthFixtureClient } from '#adapters/db/oidc-activation-test-fixtures.js';
import { session, tenantAdmins, tenants, user } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { API_PATHS } from '#core/contract/index.js';
import { OAUTH2_ROUTES, oauth2ConsentDecisionOutputSchema, oauth2ConsentRequestOutputSchema } from '#core/contract/oauth2.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema, type Env } from './env.js';

const authSecret = 'oidc-flow-fixture-auth-secret-at-least-32-characters';
const clientName = 'Example client fixture';
const workspaceName = 'Relying party workspace';
const accountName = 'OIDC account';
const picture = 'https://images.example.test/avatar.png';
const scope = 'openid profile email';
const authMethods = ['client_secret_basic', 'client_secret_post'] as const;
type ClientAuthentication = typeof authMethods[number];
const discoverySchema = z.object({
  issuer: z.string().url(), authorization_endpoint: z.string().url(), token_endpoint: z.string().url(),
  userinfo_endpoint: z.string().url(), jwks_uri: z.string().url(),
  token_endpoint_auth_methods_supported: z.array(z.string()),
});
type Discovery = z.infer<typeof discoverySchema>;
const tokenResponseSchema = z.object({
  access_token: z.string().regex(/^tc_at_[A-Za-z0-9_-]{43}$/u), id_token: z.string().min(1),
  token_type: z.literal('Bearer'), expires_in: z.literal(600), scope: z.literal(scope),
}).strict();
const opaqueValue = () => randomBytes(32).toString('base64url');
const sha256 = (value: string) => createHash('sha256').update(value).digest();
const callbackBase = (url: URL) => `${url.origin}${url.pathname}`;
const formValue = (value: string) => new URLSearchParams({ v: value }).toString().slice(2);

let db: Db;
let close: () => Promise<void>;
let databaseUrl: string;
let signing: Awaited<ReturnType<typeof loadOidcSigningKeys>>;

beforeAll(async () => {
  databaseUrl = z.string().url().parse(process.env['DATABASE_URL']);
  signing = await loadOidcSigningKeys(JSON.stringify([await generateOidcSigningKey()]));
  if (process.env['TOGETHER_TEST_DATABASE_TEMPLATE'] === undefined) {
    db = createDb('node-postgres', databaseUrl);
    close = () => closeDb(db);
  } else {
    const database = await createTestDatabase('together_oidc_flow', databaseUrl);
    ({ db, close, url: databaseUrl } = database);
  }
});

afterAll(async () => { await close?.(); });

const browserSession = async (tx: Db, now: Date) => {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const slug = `flock-${tenantId}`;
  const email = `${userId}@example.test`;
  const bearer = randomUUID();
  const signature = createHmac('sha256', authSecret).update(bearer).digest('base64');
  const sessionId = randomUUID();
  const proof = encodeSessionAuthentication({ sessionId, at: now.toISOString(), factor: 'password' }, authSecret);
  const cookie = `__Secure-better-auth.session_token=${encodeURIComponent(`${bearer}.${signature}`)}; __Secure-better-auth.recent_authentication=${proof}`;
  await tx.insert(tenants).values({ id: tenantId, slug, name: workspaceName, createdAt: now.toISOString() });
  await tx.insert(user).values({ id: userId, email, emailVerified: true, name: accountName, image: picture });
  await tx.insert(tenantAdmins).values({ id: randomUUID(), tenantId, userId, role: 'owner' });
  await tx.insert(session).values({
    id: sessionId, userId, token: bearer, createdAt: now, updatedAt: now,
    expiresAt: new Date(now.getTime() + 86_400_000),
  });
  return { tenantId, userId, slug, email, cookie, bearer };
};

const provider = async (tx: Db, origin: string, setApp: (app: ReturnType<typeof buildApp>) => void) => {
  const issuer = `${origin}/api/oauth2`;
  const now = new Date();
  const at = now.toISOString();
  const actor = await browserSession(tx, now);
  const host = `example-client-${randomUUID()}.example.test`;
  const callback = `https://${host}/auth/oidc/callback`;
  const configure = (overrides: { OIDC_PROVIDER?: Env['OIDC_PROVIDER']; SIGN_IN_CLIENT_HOSTS?: string } = {}) => {
    const env = envSchema.parse({
      NODE_ENV: 'test', DATABASE_URL: databaseUrl, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: origin,
      BETTER_AUTH_SECRET: authSecret, SECURE_COOKIES: 'true', OIDC_PROVIDER: 'enabled', OIDC_SIGNING_KEYS: 'preloaded-test-keys',
      SIGN_IN_CLIENT_HOSTS: `${actor.tenantId}=${host}`, ...overrides,
    });
    const deps = createDeps({ ...env, oidcSigning: signing }, { db: tx, clock: { nowIso: () => at } });
    setApp(buildApp(deps));
    return deps;
  };
  const deps = configure();
  const clientId = deps.signInClientCrypto.generateId();
  const secret = deps.signInClientCrypto.generateSecret();
  expect(await deps.signInClients.create(actor.tenantId, {
    id: clientId, name: clientName, redirectHost: host, redirectUris: [callback], secretHash: deps.signInClientCrypto.hash(secret),
    secretExpiresAt: new Date(now.getTime() + 86_400_000).toISOString(), at, eventId: randomUUID(),
  })).toMatchObject({ ok: true });
  await activateOAuthFixtureClient(tx, actor.tenantId, clientId, at);

  const request = (url: string | URL, init?: RequestInit) => fetch(new URL(url, origin), { ...init, redirect: 'manual' });
  const discover = async () => {
    const response = await request(`${issuer}/.well-known/openid-configuration`);
    expect(response.status).toBe(200);
    const metadata = discoverySchema.parse(await response.json());
    expect(metadata).toEqual({
      issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
      userinfo_endpoint: `${issuer}/userinfo`, jwks_uri: `${issuer}/.well-known/jwks.json`,
      token_endpoint_auth_methods_supported: authMethods,
    });
    return metadata;
  };
  const begin = (metadata: Discovery, overrides: Record<string, string> = {}, headers: HeadersInit = { cookie: actor.cookie }) => {
    const state = opaqueValue();
    const nonce = opaqueValue();
    const verifier = opaqueValue();
    const url = new URL(metadata.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: clientId, redirect_uri: callback, response_type: 'code', scope, state, nonce,
      code_challenge_method: 'S256', code_challenge: sha256(verifier).toString('base64url'), ...overrides,
    }).toString();
    return { state, nonce, verifier, response: request(url, { headers }) };
  };
  const startConsent = async (metadata: Discovery) => {
    const { state, nonce, verifier, response } = begin(metadata, { prompt: 'consent' });
    const started = await response;
    expect(started.status).toBe(302);
    const consent = new URL(z.string().parse(started.headers.get('location')), origin);
    expect(consent.origin).toBe(origin);
    expect(consent.pathname).toBe('/oauth/consent');
    const id = z.string().regex(/^[A-Za-z0-9_-]{43}$/u).parse(consent.searchParams.get('request'));
    const read = await request(`${issuer}/consent-requests/${id}`, { headers: { cookie: actor.cookie } });
    expect(read.status).toBe(200);
    expect(oauth2ConsentRequestOutputSchema.parse(await read.json())).toMatchObject({
      clientName, redirectHost: host, workspaceName, email: actor.email, scopes: scope.split(' '),
    });
    return { id, state, nonce, verifier };
  };
  const decideConsent = (id: string, requestOrigin: string) => request(`${issuer}/consent-requests/${id}/decision`, {
    method: 'POST', headers: { cookie: actor.cookie, origin: requestOrigin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify({ decision: 'allow' }),
  });
  const issueCode = async (metadata: Discovery) => {
    const { id, state, nonce, verifier } = await startConsent(metadata);
    const decision = await decideConsent(id, origin);
    expect(decision.status).toBe(200);
    const redirect = new URL(oauth2ConsentDecisionOutputSchema.parse(await decision.json()).redirectTo);
    expect(callbackBase(redirect)).toBe(callback);
    expect(redirect.searchParams.get('state')).toBe(state);
    expect(redirect.searchParams.get('iss')).toBe(metadata.issuer);
    expect(redirect.searchParams.has('error')).toBe(false);
    return { code: z.string().regex(/^tc_ac_[A-Za-z0-9_-]{43}$/u).parse(redirect.searchParams.get('code')), nonce, verifier };
  };
  const exchange = (metadata: Discovery, code: { code: string; verifier: string }, method: ClientAuthentication = 'client_secret_basic', overrides: Record<string, string> = {}) => {
    const basic = Buffer.from(`${formValue(clientId)}:${formValue(secret)}`).toString('base64');
    return request(metadata.token_endpoint, {
      method: 'POST', headers: method === 'client_secret_basic' ? { authorization: `Basic ${basic}` } : {},
      body: new URLSearchParams({
        grant_type: 'authorization_code', code: code.code, code_verifier: code.verifier, redirect_uri: callback,
        ...(method === 'client_secret_post' ? { client_id: clientId, client_secret: secret } : {}), ...overrides,
      }),
    });
  };
  const userinfo = (metadata: Discovery, token: string) => request(metadata.userinfo_endpoint, { headers: { authorization: `Bearer ${token}` } });
  const retire = async () => expect(await deps.signInClients.disable(actor.tenantId, clientId, { at, eventId: randomUUID() }))
    .toMatchObject({ ok: true, value: { state: 'retired' } });
  return { actor, begin, callback, clientId, configure, decideConsent, discover, exchange, issueCode, issuer, now, request, retire, startConsent, userinfo };
};

const listen = (handle: Parameters<typeof serve>[0]['fetch']) =>
  new Promise<{ origin: string; server: ReturnType<typeof serve> }>((resolve, reject) => {
    const server = serve({ hostname: '127.0.0.1', port: 0, fetch: handle }, ({ port }) => {
      server.off('error', reject);
      resolve({ origin: `http://127.0.0.1:${port}`, server });
    });
    server.once('error', reject);
  });

type Provider = Awaited<ReturnType<typeof provider>>;
const withProvider = async (test: (f: Provider, servedJwks: () => number) => Promise<void>) => {
  const rollback = new Error('Discard OIDC flow fixtures');
  await db.transaction(async (tx) => {
    let app: ReturnType<typeof buildApp> | undefined;
    let jwksRequests = 0;
    const { origin, server } = await listen((request, env) => {
      if (new URL(request.url).pathname === OAUTH2_ROUTES.jwks.path) jwksRequests++;
      if (app === undefined) throw new Error('OIDC test app is not configured');
      return app.fetch(request, env);
    });
    try {
      const fixture = await provider(tx, origin, (next) => { app = next; });
      await test(fixture, () => jwksRequests);
    } finally {
      await new Promise<void>((done, fail) => {
        server.close((error) => { if (error === undefined) done(); else fail(error); });
      });
    }
    throw rollback;
  }).catch((error: unknown) => { if (error !== rollback) throw error; });
};

const readTokens = async (response: Response) => {
  expect(response.status).toBe(200);
  expect(response.headers.has('set-auth-token')).toBe(false);
  expect(response.headers.has('set-cookie')).toBe(false);
  return tokenResponseSchema.parse(await response.json());
};
const expectError = async (response: Response, status: number, error: string) => {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error });
};
const redirectLocation = async (response: Promise<Response>, origin: string) => {
  const redirect = await response;
  expect(redirect.status).toBe(302);
  return new URL(z.string().parse(redirect.headers.get('location')), origin);
};

it('rejects a null consent POST origin but accepts the issuer origin', () => withProvider(async (f) => {
  const metadata = await f.discover();
  const { id } = await f.startConsent(metadata);
  const rejected = await f.decideConsent(id, 'null');
  expect(rejected.status).toBe(403);
  expect(await rejected.json()).toMatchObject({ ok: false, error: { code: 'forbidden' } });

  const accepted = await f.decideConsent(id, new URL(metadata.issuer).origin);
  expect(accepted.status).toBe(200);
  const redirect = new URL(oauth2ConsentDecisionOutputSchema.parse(await accepted.json()).redirectTo);
  expect(redirect.searchParams.has('code')).toBe(true);
}));

authMethods.forEach((method) => {
  it(`completes the discovered example client flow using ${method} and verifies the ID token with remote JWKS`, () => withProvider(async (f, servedJwks) => {
    const metadata = await f.discover();
    const authorization = await f.issueCode(metadata);
    const tokens = await readTokens(await f.exchange(metadata, authorization, method));
    const { payload, protectedHeader } = await verifyRelyingPartyIdToken(tokens.id_token, metadata.jwks_uri, { issuer: metadata.issuer, audience: f.clientId });
    expect(servedJwks()).toBe(1);
    expect(protectedHeader).toEqual({ alg: 'RS256', kid: signing.jwks().keys[0]?.kid, typ: 'JWT' });
    const now = Math.floor(f.now.getTime() / 1000);
    const claims = { sub: payload.sub, name: accountName, picture, email: f.actor.email, email_verified: true };
    expect(payload).toEqual({ ...claims, iss: metadata.issuer, aud: f.clientId, iat: now, exp: now + 600, auth_time: now,
      nonce: authorization.nonce, at_hash: sha256(tokens.access_token).subarray(0, 16).toString('base64url') });
    expect(payload.sub).toMatch(/^u_[A-Za-z0-9_-]{22}$/u);
    expect(payload.sub).not.toBe(f.actor.userId);
    const response = await f.userinfo(metadata, tokens.access_token);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(claims);
  }));
});

it('rejects a code replay and revokes the access token obtained from that code', () => withProvider(async (f) => {
  const metadata = await f.discover();
  const code = await f.issueCode(metadata);
  const tokens = await readTokens(await f.exchange(metadata, code));
  expect((await f.userinfo(metadata, tokens.access_token)).status).toBe(200);
  await expectError(await f.exchange(metadata, code), 400, 'invalid_grant');
  await expectError(await f.userinfo(metadata, tokens.access_token), 401, 'invalid_token');
}));

it('consumes an otherwise valid code on a verifier or callback mismatch', () => withProvider(async (f) => {
  const metadata = await f.discover();
  const code = await f.issueCode(metadata);
  await expectError(await f.exchange(metadata, code, 'client_secret_basic', { code_verifier: opaqueValue() }), 400, 'invalid_grant');
  await expectError(await f.exchange(metadata, code), 400, 'invalid_grant');
  const other = await f.issueCode(metadata);
  await expectError(await f.exchange(metadata, other, 'client_secret_basic', { redirect_uri: `${f.callback}/` }), 400, 'invalid_grant');
  await expectError(await f.exchange(metadata, other), 400, 'invalid_grant');
}));

it('keeps an unregistered callback on the issuer and rejects offline_access with state and issuer', () => withProvider(async (f) => {
  const metadata = await f.discover();
  const wrongCallback = f.begin(metadata, { redirect_uri: `${f.callback}/` });
  const localError = await redirectLocation(wrongCallback.response, f.issuer);
  expect(localError.href).toBe(new URL('/oauth/error?code=invalid_request', f.issuer).href);
  const offline = f.begin(metadata, { scope: `${scope} offline_access` });
  const errorCallback = await redirectLocation(offline.response, f.issuer);
  expect(callbackBase(errorCallback)).toBe(f.callback);
  expect(errorCallback.searchParams.get('error')).toBe('invalid_scope');
  expect(errorCallback.searchParams.get('state')).toBe(offline.state);
  expect(errorCallback.searchParams.get('iss')).toBe(metadata.issuer);
  expect(errorCallback.searchParams.has('code')).toBe(false);
}));

it.each(['disabled provider', 'non-platform host'] as const)('returns JSON 404 for every OAuth endpoint with %s', (boundary) => withProvider(async (f) => {
  await f.discover();
  const target = new URL(f.issuer);
  if (boundary === 'disabled provider') f.configure({ OIDC_PROVIDER: 'disabled' });
  else target.hostname = 'localhost';
  for (const route of Object.values(OAUTH2_ROUTES)) {
    const url = new URL(route.path.replace(':id', 'a'.repeat(43)), target);
    const response = await f.request(url, { method: route.method });
    expect(response.status, `${route.method} ${route.path}`).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
  }
}));

it.each(['the client is retired', 'the host pair is removed'] as const)('refuses authorize, token and userinfo when %s', (boundary) => withProvider(async (f) => {
  const metadata = await f.discover();
  const initial = await f.issueCode(metadata);
  const tokens = await readTokens(await f.exchange(metadata, initial));
  const pending = await f.issueCode(metadata);
  if (boundary === 'the client is retired') await f.retire();
  else f.configure({ SIGN_IN_CLIENT_HOSTS: '' });
  const started = f.begin(metadata);
  expect((await redirectLocation(started.response, f.issuer)).href).toBe(new URL('/oauth/error?code=invalid_client', f.issuer).href);
  await expectError(await f.exchange(metadata, pending), 401, 'invalid_client');
  await expectError(await f.userinfo(metadata, tokens.access_token), 401, 'invalid_token');
}));

it('ignores a valid Together session bearer at authorize and rejects it at userinfo', () => withProvider(async (f) => {
  const metadata = await f.discover();
  const headers = { authorization: `Bearer ${f.actor.bearer}` };
  expect((await f.request(API_PATHS.me, { headers })).status).toBe(200);
  const started = f.begin(metadata, { prompt: 'none' }, headers);
  const redirect = await redirectLocation(started.response, f.issuer);
  expect(callbackBase(redirect)).toBe(f.callback);
  expect(redirect.searchParams.get('error')).toBe('login_required');
  expect(redirect.searchParams.get('state')).toBe(started.state);
  expect(redirect.searchParams.get('iss')).toBe(metadata.issuer);
  await expectError(await f.userinfo(metadata, f.actor.bearer), 401, 'invalid_token');
}));

it('rejects an OAuth access token at the Together identity route and the Better Auth session endpoint', () => withProvider(async (f) => {
  const metadata = await f.discover();
  const code = await f.issueCode(metadata);
  const tokens = await readTokens(await f.exchange(metadata, code));
  const betterAuthSession = (token: string) => f.request(BETTER_AUTH_SESSION_PATH, { headers: { authorization: `Bearer ${token}` } });
  const valid = await betterAuthSession(f.actor.bearer);
  expect(valid.status).toBe(200);
  expect(await valid.json()).toMatchObject({ user: { id: f.actor.userId } });
  const invalid = await betterAuthSession(tokens.access_token);
  expect(invalid.status).toBe(200);
  expect(await invalid.json()).toBeNull();
  expect((await f.request(API_PATHS.me, { headers: { authorization: `Bearer ${tokens.access_token}` } })).status).toBe(401);
}));
