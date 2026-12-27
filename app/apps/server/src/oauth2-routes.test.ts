import { createHash, createHmac, createPublicKey, verify } from 'node:crypto';

import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { encodeSessionAuthentication } from '#adapters/auth/session-authentication.js';
import { generateOidcSigningKey, loadOidcSigningKeys } from '#adapters/auth/oauth2-signing.js';
import { closeDb, createDb, type Db } from '#adapters/db/client.js';
import { activateOAuthFixtureClient, changeOAuthFixtureIdentity, expireOAuthFixtureClientSecret, removeOAuthFixtureMembership } from '#adapters/db/oidc-activation-test-fixtures.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { session, tenantAdmins, tenants, user } from '#adapters/db/schema.js';
import {
  OAUTH2_ROUTES, oauth2ConsentDecisionOutputSchema, oauth2ConsentRequestOutputSchema, oauth2TokenOutputSchema,
} from '#core/contract/oauth2.js';
import { API_PATHS, PLATFORM_SIGN_IN_CLIENT_ROUTES, SIGN_IN_CLIENT_ACTIVATION_ROUTES, SIGN_IN_CLIENT_ROUTES } from '#core/contract/index.js';
import { impersonationCookieName } from '#core/domain/impersonation.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema, type Env } from './env.js';
import { assertRequestOriginCoverage, requestOriginPolicy } from './request-origin-policy.js';

const origin = 'https://start.platform.example.test';
const sourceIp = '203.0.113.7';
const clientIpHeader = 'x-test-client-ip';
const issuer = `${origin}/api/oauth2`;
const authSecret = 'oidc-synthetic-auth-secret-at-least-32-characters';
const verifier = 'x'.repeat(43);
const challenge = createHash('sha256').update(verifier).digest('base64url');
const nextId = () => globalThis.crypto.randomUUID();
const signedSession = (token: string) => {
  const signature = createHmac('sha256', authSecret).update(token).digest('base64');
  return `__Secure-better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
};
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
    const database = await createTestDatabase('together_oidc_routes', databaseUrl);
    db = database.db;
    close = database.close;
    databaseUrl = database.url;
  }
});
afterAll(async () => { await close?.(); });

const scenario = async (test: (tx: Db) => Promise<void>) => {
  const rollback = new Error('Discard OAuth HTTP fixtures');
  await db.transaction(async (tx) => {
    await test(tx);
    throw rollback;
  }).catch((error: unknown) => { if (error !== rollback) throw error; });
};

const fixture = async (tx: Db) => {
  let time = Date.now();
  const clock = { nowIso: () => new Date(time).toISOString() };
  const expireAt = () => new Date(time + 86_400_000).toISOString();
  const tenantId = nextId();
  const slug = `oidc-${tenantId}`;
  const host = `rp-${nextId()}.example.test`;
  const redirectUri = `https://${host}/Return/a%2Fb`;
  const userId = nextId();
  const email = `${userId}@example.test`;
  await tx.insert(tenants).values({ id: tenantId, slug, name: 'OIDC workspace', createdAt: clock.nowIso() });
  await tx.insert(user).values({ id: userId, email, emailVerified: true, name: 'Account name', image: 'https://images.example.test/avatar.png' });
  await tx.insert(tenantAdmins).values({ id: nextId(), tenantId, userId, role: 'owner' });
  const newSession = async (ageMs = 0) => {
    const id = nextId();
    const token = nextId();
    const createdAt = new Date(time - ageMs);
    await tx.insert(session).values({ id, token, userId, createdAt, updatedAt: createdAt, expiresAt: new Date(expireAt()) });
    const sessionCookie = signedSession(token);
    const proof = encodeSessionAuthentication({ sessionId: id, at: createdAt.toISOString(), factor: 'password' }, authSecret);
    return { id, token, createdAt, sessionCookie, cookie: `${sessionCookie}; __Secure-better-auth.recent_authentication=${proof}` };
  };
  const actor = await newSession();
  const env = {
    NODE_ENV: 'test', DATABASE_URL: databaseUrl, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: origin,
    APP_BASE_DOMAIN: 'platform.example.test', BETTER_AUTH_SECRET: authSecret, SECURE_COOKIES: 'true', AUTH_TRUSTED_PROXY_HEADER: clientIpHeader,
    OIDC_PROVIDER: 'enabled', OIDC_SIGNING_KEYS: 'preloaded-test-keys', SIGN_IN_CLIENT_HOSTS: `${tenantId}=${host}`,
  };
  const dependencies = (overrides: { OIDC_PROVIDER?: Env['OIDC_PROVIDER']; SIGN_IN_CLIENT_HOSTS?: string } = {}) =>
    createDeps({ ...envSchema.parse({ ...env, ...overrides }), oidcSigning: signing }, { db: tx, clock });
  const deps = dependencies();
  const { token: impersonationToken } = deps.impersonationTokens.issue(nextId());
  const impersonationCookie = `${actor.cookie}; ${impersonationCookieName(deps.secureCookies)}=${impersonationToken}`;
  const id = deps.signInClientCrypto.generateId();
  const secret = deps.signInClientCrypto.generateSecret();
  expect(await deps.signInClients.create(tenantId, {
    id, redirectHost: host, redirectUris: [redirectUri], name: 'Relying party', secretHash: deps.signInClientCrypto.hash(secret),
    secretExpiresAt: expireAt(), at: clock.nowIso(), eventId: nextId(),
  })).toMatchObject({ ok: true });
  await activateOAuthFixtureClient(tx, tenantId, id, clock.nowIso());
  const app = buildApp(deps);
  const authorize = (options?: { params?: Record<string, string>; cookie?: string; bearer?: string; app?: typeof app }) => {
    const params = new URLSearchParams({ client_id: id, redirect_uri: redirectUri, response_type: 'code', scope: 'openid profile email',
      code_challenge_method: 'S256', code_challenge: challenge, nonce: 'one-time nonce', state: 'signed in', ...options?.params });
    return (options?.app ?? app).request(`${origin}${OAUTH2_ROUTES.authorize.path}?${params.toString()}`, { headers: {
      [clientIpHeader]: sourceIp,
      ...(options?.cookie === undefined ? {} : { cookie: options.cookie }),
      ...(options?.bearer === undefined ? {} : { authorization: `Bearer ${options.bearer}` }),
    } });
  };
  const requestId = async (options?: Parameters<typeof authorize>[0]) => {
    const response = await authorize({ cookie: actor.cookie, ...options });
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location') ?? '', origin);
    expect(location.pathname).toBe('/oauth/consent');
    return z.string().parse(location.searchParams.get('request'));
  };
  const consent = (request: string, method: 'GET' | 'POST', options?: {
    cookie?: string; origin?: string | null; fetchSite?: string; decision?: 'allow' | 'deny'; bearer?: string;
  }) => {
    const path = (method === 'GET' ? OAUTH2_ROUTES.consentRequest.path : OAUTH2_ROUTES.consentDecision.path).replace(':id', request);
    const requestOrigin = options?.origin === undefined ? origin : options.origin;
    return app.request(`${origin}${path}`, { method, headers: {
      [clientIpHeader]: sourceIp, 'content-type': 'application/json', cookie: options?.cookie ?? actor.cookie,
      ...(requestOrigin === null ? {} : { origin: requestOrigin }),
      ...(options?.fetchSite === undefined ? {} : { 'sec-fetch-site': options.fetchSite }),
      ...(options?.bearer === undefined ? {} : { authorization: `Bearer ${options.bearer}` }),
    }, ...(method === 'GET' ? {} : { body: JSON.stringify({ decision: options?.decision ?? 'allow' }) }) });
  };
  const issueCode = async (scope?: string) => {
    const request = await requestId({ params: { prompt: 'consent', ...(scope === undefined ? {} : { scope }) } });
    const response = await consent(request, 'POST');
    expect(response.status).toBe(200);
    const { redirectTo } = oauth2ConsentDecisionOutputSchema.parse(await response.json());
    const redirect = new URL(redirectTo);
    expect(redirect.searchParams.get('iss')).toBe(issuer);
    expect(redirect.searchParams.get('state')).toBe('signed in');
    return z.string().parse(redirect.searchParams.get('code'));
  };
  const exchange = (code: string, options?: { app?: typeof app; extra?: Record<string, string>; basic?: string | null; browser?: boolean; cookie?: string; ip?: string }) => {
    const basic = options?.basic === undefined ? Buffer.from(`${id}:${secret}`).toString('base64') : options.basic;
    return (options?.app ?? app).request(`${origin}${OAUTH2_ROUTES.token.path}`, { method: 'POST', headers: {
      [clientIpHeader]: options?.ip ?? sourceIp,
      'content-type': 'application/x-www-form-urlencoded', ...(basic === null ? {} : { authorization: `Basic ${basic}` }),
      ...(options?.browser === true ? { 'sec-fetch-site': 'same-origin', cookie: options.cookie ?? actor.cookie } : {}),
    }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier, ...options?.extra }) });
  };
  const userinfo = (accessToken: string, options?: { app?: typeof app; method?: 'GET' | 'POST'; query?: string; body?: URLSearchParams }) =>
    (options?.app ?? app).request(`${origin}${OAUTH2_ROUTES.userinfo.path}${options?.query ?? ''}`, {
      method: options?.method ?? 'GET', headers: { authorization: `Bearer ${accessToken}` }, ...(options?.body === undefined ? {} : { body: options.body }),
    });
  const setVerified = (emailVerified: boolean) => changeOAuthFixtureIdentity(tx, userId, { emailVerified });
  const clearMembership = () => removeOAuthFixtureMembership(tx, tenantId, userId);
  const advance = (ms: number) => { time += ms; };
  return { app, deps, id, secret, actor, impersonationCookie, email, tenantId, slug, redirectUri, host, userId, clock, advance, newSession, dependencies,
    authorize, requestId, consent, issueCode, exchange, userinfo, setVerified, clearMembership };
};

const assertPrivate = (response: Response) => {
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('pragma')).toBe('no-cache');
};

it('pins the full dormant route inventory and returns not-found with all provider configuration absent', () => scenario(async (tx) => {
  const deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: databaseUrl, REALTIME_TRANSPORT: 'in-process', APP_BASE_URL: origin,
    APP_BASE_DOMAIN: 'platform.example.test', BETTER_AUTH_SECRET: authSecret, SECURE_COOKIES: 'true',
  }), { db: tx });
  expect(deps.oauth2).toBeUndefined();
  const app = buildApp(deps);
  const declared = [...Object.values(OAUTH2_ROUTES), ...Object.values(SIGN_IN_CLIENT_ACTIVATION_ROUTES), ...Object.values(PLATFORM_SIGN_IN_CLIENT_ROUTES)];
  const inventory = (routes: ReadonlyArray<{ method: string; path: string }>) => [...new Set(routes.map(({ method, path }) => `${method} ${path}`))].sort();
  expect(inventory(app.routes.filter(({ method, path }) => method !== 'ALL' && (
    path.startsWith('/api/oauth2/') || path.startsWith('/api/platform/sign-in-clients/')
    || /^\/api\/sign-in-clients\/:id\/activation-/u.test(path)
  )))).toEqual(inventory(declared));
  const sessionRead = vi.spyOn(deps.authPort, 'getAuthenticatedUser');
  const claim = vi.spyOn(deps.rateLimitBuckets, 'claim');
  for (const route of declared) {
    const response = await app.request(`${origin}${route.path.replace(':id', 'a'.repeat(43))}`, { method: route.method });
    expect(response.status, `${route.method} ${route.path}`).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
  }
  expect(sessionRead).not.toHaveBeenCalled();
  expect(claim).not.toHaveBeenCalled();
}));

it('mounts the complete surface but gates every route before authentication, limits or request writes', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const deps = f.dependencies({ OIDC_PROVIDER: 'disabled' });
  const sessionRead = vi.spyOn(deps.authPort, 'getAuthenticatedUser');
  const claim = vi.spyOn(deps.rateLimitBuckets, 'claim');
  const app = buildApp(deps);
  for (const route of Object.values(OAUTH2_ROUTES)) {
    const response = await app.request(`${origin}${route.path.replace(':id', 'a'.repeat(43))}`, { method: route.method, headers: { cookie: f.actor.cookie } });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
  }
  expect(sessionRead).not.toHaveBeenCalled();
  expect(claim).not.toHaveBeenCalled();
  expect(await tx.query.oauthAuthorizationRequests.findMany({ where: (columns, { eq }) => eq(columns.tenantId, f.tenantId) })).toEqual([]);
}));

it('short-circuits dormant lifecycle routes before parsing, identity and DNS without closing the registry', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const deps = f.dependencies({ OIDC_PROVIDER: 'disabled' });
  const host = `${f.slug}.platform.example.test`;
  const base = `https://${host}`;
  expect(await deps.tenantAccess.findMember(f.tenantId, f.userId)).toBeNull();
  const auth = vi.spyOn(deps.authPort, 'getAuthenticatedUser');
  const ensureUser = vi.spyOn(deps.authPort, 'ensureUser');
  const memberLookup = vi.spyOn(deps.tenantAccess, 'findMember');
  const createMember = vi.spyOn(deps.members, 'create');
  const memberByEmail = vi.spyOn(deps.members, 'findByEmail');
  const updateMember = vi.spyOn(deps.members, 'updateEmail');
  const dns = vi.spyOn(deps.signInClientActivation.hostControlResolver, 'resolveTxt');
  const app = buildApp(deps);
  const oauthDisabled = await app.request(`${origin}${OAUTH2_ROUTES.discovery.path}`);
  const notFound = await oauthDisabled.json();
  const routes = [...Object.values(SIGN_IN_CLIENT_ACTIVATION_ROUTES), ...Object.values(PLATFORM_SIGN_IN_CLIENT_ROUTES)];
  for (const { method, path } of routes) {
    const target = path.startsWith('/api/platform/') ? origin : base;
    const host = new URL(target).host;
    const url = `${target}${path.replace(':id', f.id)}`;
    for (const cookie of [undefined, f.actor.cookie, f.impersonationCookie]) {
      const response = await app.request(url, { method, headers: {
        origin: target, host, 'content-type': 'application/json', ...(cookie === undefined ? {} : { cookie }),
      }, ...(method === 'POST' ? { body: JSON.stringify(path.endsWith('/attest-host') ? { reason: 'Hosting provider verified control' } : {}) } : {}) });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(await response.json()).toEqual(notFound);
    }
    if (method === 'POST') {
      const invalid = await app.request(url, { method, headers: { origin: target, host, cookie: f.actor.cookie, 'content-type': 'application/json' }, body: '{' });
      expect(invalid.status).toBe(404);
      const untrustedOrigin = await app.request(url, { method, headers: { origin: 'https://other.example.test', host }, body: '{}' });
      expect(untrustedOrigin.status).toBe(404);
    } else {
      expect((await app.request(url, { method: 'HEAD', headers: { host, cookie: f.actor.cookie } })).status).toBe(404);
    }
  }
  for (const port of [auth, ensureUser, memberLookup, memberByEmail, createMember, updateMember, dns]) expect(port).not.toHaveBeenCalled();
  const registry = await app.request(`${base}${SIGN_IN_CLIENT_ROUTES.signInClients.path}`, { headers: { host, cookie: f.actor.cookie } });
  expect(registry.status).toBe(200);
  expect(auth).toHaveBeenCalled();
}));

it('publishes the v1 discovery profile and public-only JWKS at the canonical host', () => scenario(async (tx) => {
  const { app } = await fixture(tx);
  const request = (path: string) => app.request(`${origin}${path}`);
  const discovery = await request(OAUTH2_ROUTES.discovery.path);
  expect(discovery.headers.get('cache-control')).toBe('public, max-age=300');
  expect(discovery.headers.get('access-control-allow-origin')).toBe('*');
  expect(await discovery.json()).toEqual({
    issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, userinfo_endpoint: `${issuer}/userinfo`,
    jwks_uri: `${issuer}/.well-known/jwks.json`, response_types_supported: ['code'], response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code'], subject_types_supported: ['pairwise'], id_token_signing_alg_values_supported: ['RS256'],
    scopes_supported: ['openid', 'profile', 'email'], claims_supported: ['sub', 'iss', 'aud', 'exp', 'iat', 'auth_time', 'nonce', 'at_hash', 'name', 'picture', 'email', 'email_verified'],
    token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'], code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true, prompt_values_supported: ['none', 'login', 'consent'],
    claims_parameter_supported: false, request_parameter_supported: false, request_uri_parameter_supported: false,
  });
  const keys = await request(OAUTH2_ROUTES.jwks.path);
  expect(keys.headers.get('cache-control')).toBe('public, max-age=300');
  expect(await keys.json()).toEqual(signing.jwks());
  expect(Object.keys(signing.jwks().keys[0] ?? {}).sort()).toEqual(['alg', 'e', 'kid', 'kty', 'n', 'use']);
  for (const route of Object.values(OAUTH2_ROUTES)) {
    const wrongHost = await app.request(`${origin}${route.path.replace(':id', 'a'.repeat(43))}`, {
      method: route.method, headers: { host: 'tenant.platform.example.test', 'x-forwarded-host': new URL(origin).host },
    });
    expect(wrongHost.status).toBe(404);
  }
  const unknown = await request('/api/oauth2/unknown');
  expect(unknown.status).toBe(404);
  expect(unknown.headers.get('content-type')).toContain('application/json');
  expect((await app.request(`${origin}${OAUTH2_ROUTES.authorize.path}`, { method: 'HEAD' })).status).toBe(405);
}));

it('requires the issuer host for every platform sign-in client path before reading identity', () => scenario(async (tx) => {
  const f = await fixture(tx);
  for (const OIDC_PROVIDER of ['enabled', 'disabled'] as const) {
    const deps = f.dependencies({ OIDC_PROVIDER });
    const readIdentity = vi.spyOn(deps.authPort, 'getAuthenticatedUser');
    const claim = vi.spyOn(deps.rateLimitBuckets, 'claim');
    const app = buildApp(deps);
    const paths = [
      ...Object.values(PLATFORM_SIGN_IN_CLIENT_ROUTES),
      { method: 'OPTIONS', path: '/api/platform/sign-in-clients/pending' },
      { method: 'GET', path: '/api/platform/sign-in-clients/unknown' },
    ];
    for (const host of ['tenant.platform.example.test', 'workspace.example.test']) {
      const reference = await app.request(`${origin}${OAUTH2_ROUTES.discovery.path}`, { headers: { host } });
      const notFound = await reference.json();
      for (const { method, path } of paths) {
        const response = await app.request(`${origin}${path.replace(':id', f.id)}`, {
          method, headers: { host, cookie: f.actor.cookie, origin: `https://${host}`, 'x-forwarded-host': new URL(origin).host },
        });
        expect(response.status, `${OIDC_PROVIDER}: ${method} ${path}`).toBe(404);
        expect(await response.json()).toEqual(notFound);
        assertPrivate(response);
        if (method === 'GET') {
          expect((await app.request(`${origin}${path}`, { method: 'HEAD', headers: { host } })).status).toBe(404);
        }
      }
    }
    expect(readIdentity).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
  }
}));

it('publishes the configured issuer origin to the web application only while enabled', () => scenario(async (tx) => {
  const f = await fixture(tx);
  for (const OIDC_PROVIDER of ['enabled', 'disabled'] as const) {
    const app = buildApp(f.dependencies({ OIDC_PROVIDER }));
    const response = await app.request(`${origin}${API_PATHS.tenants}`, { headers: { cookie: f.actor.cookie } });
    expect(response.status).toBe(200);
    const listing = z.object({ data: z.object({ oidcIssuerOrigin: z.string().optional() }) }).parse(await response.json()).data;
    if (OIDC_PROVIDER === 'enabled') expect(listing.oidcIssuerOrigin).toBe(origin);
    else expect(listing).not.toHaveProperty('oidcIssuerOrigin');
  }
}));

it('trusts only an exact registered callback and returns fixed authorization errors with state and issuer', () => scenario(async (tx) => {
  const f = await fixture(tx);
  for (const redirectUri of [f.redirectUri.replaceAll('%2F', '%2f'), `${f.redirectUri}/`, `https://${f.host}/other`]) {
    expect((await f.authorize({ params: { redirect_uri: redirectUri } })).headers.get('location')).toBe('/oauth/error?code=invalid_request');
  }
  const removed = buildApp(f.dependencies({ SIGN_IN_CLIENT_HOSTS: '' }));
  expect((await f.authorize({ app: removed })).headers.get('location')).toBe('/oauth/error?code=invalid_client');
  for (const [param, value, error] of [
    ['response_type', 'id_token', 'unsupported_response_type'], ['code_challenge_method', 'plain', 'invalid_request'],
    ['scope', 'openid offline_access', 'invalid_scope'], ['request', 'unsupported', 'request_not_supported'],
    ['nonce', '', 'invalid_request'], ['state', '', 'invalid_request'], ['max_age', '-1', 'invalid_request'],
    ['prompt', 'none consent', 'invalid_request'], ['response_mode', 'fragment', 'invalid_request'],
  ] as const) {
    const response = await f.authorize({ params: { [param]: value } });
    assertPrivate(response);
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    const returned = new URL(response.headers.get('location') ?? '');
    expect(`${returned.origin}${returned.pathname}`).toBe(f.redirectUri);
    expect(returned.searchParams.get('error')).toBe(error);
    expect(returned.searchParams.get('iss')).toBe(issuer);
    expect(returned.searchParams.get('state')).toBe(param === 'state' ? null : 'signed in');
  }
  const duplicates = new URLSearchParams({ client_id: f.id, redirect_uri: f.redirectUri, state: 'stable-state' });
  duplicates.append('nonce', 'first');
  duplicates.append('nonce', 'second');
  const duplicate = await f.app.request(`${origin}${OAUTH2_ROUTES.authorize.path}?${duplicates.toString()}`);
  expect(new URL(duplicate.headers.get('location') ?? '').searchParams.get('error')).toBe('invalid_request');
}));

it('ignores a valid Together bearer at authorize and supplies only a server-built login continuation', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const bearer = f.actor.token;
  expect((await f.app.request(`${origin}${API_PATHS.me}`, { headers: { authorization: `Bearer ${bearer}` } })).status).toBe(200);
  const redirect = await f.authorize({ bearer });
  const login = new URL(redirect.headers.get('location') ?? '', origin);
  expect(login.pathname).toBe('/login');
  expect(login.searchParams.get('returnTo')).toMatch(/^\/oauth\/consent\?request=[A-Za-z0-9_-]{43}$/u);
  const silent = await f.authorize({ bearer, params: { prompt: 'none' } });
  expect(new URL(silent.headers.get('location') ?? '').searchParams.get('error')).toBe('login_required');
  expect((await f.userinfo(bearer)).status).toBe(401);
  expect((await f.exchange('unissued', { basic: Buffer.from(`${f.id}:${bearer}`).toString('base64') })).status).toBe(401);
}));

it('enforces cookie origin, binds consent to one session, and consumes allow and deny once', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const request = await f.requestId();
  const rejected = await f.consent(request, 'POST', { origin: 'https://other.example.test', bearer: f.actor.token });
  expect(rejected.status).toBe(403);
  assertPrivate(rejected);
  expect(rejected.headers.get('referrer-policy')).toBe('no-referrer');
  for (const fetchSite of ['cross-site', 'same-site', 'none']) {
    expect((await f.consent(request, 'POST', { fetchSite })).status).toBe(403);
  }
  expect((await f.consent(request, 'POST', { origin: null })).status).toBe(403);
  expect((await f.consent(request, 'POST', { origin: null, fetchSite: 'same-site' })).status).toBe(403);
  const details = await f.consent(request, 'GET');
  const payload = oauth2ConsentRequestOutputSchema.parse(await details.json());
  expect(payload).toMatchObject({ clientName: 'Relying party', redirectHost: f.host, workspaceName: 'OIDC workspace', email: f.email, scopes: ['openid', 'profile', 'email'] });
  const restart = new URL(payload.restartTo, origin);
  expect(restart.origin).toBe(origin);
  expect(restart.pathname).toBe(OAUTH2_ROUTES.authorize.path);
  expect(Object.fromEntries(restart.searchParams)).toEqual({ client_id: f.id, redirect_uri: f.redirectUri,
    response_type: 'code', scope: 'openid profile email', nonce: 'one-time nonce', state: 'signed in',
    code_challenge_method: 'S256', code_challenge: challenge, prompt: 'consent' });
  const next = await f.app.request(restart, { headers: { cookie: (await f.newSession()).cookie } });
  expect(next.status).toBe(302);
  const continuation = new URL(next.headers.get('location') ?? '', origin);
  expect(continuation.pathname).toBe('/oauth/consent');
  const nextId = continuation.searchParams.get('request');
  expect(nextId).toMatch(/^[a-zA-Z0-9_-]{43}$/u);
  expect(nextId).not.toBe(request);
  expect((await f.consent(request, 'POST', { cookie: (await f.newSession()).cookie })).status).toBe(404);
  const impersonated = await f.consent(request, 'POST', { cookie: f.impersonationCookie });
  expect(impersonated.status).toBe(401);
  expect(await impersonated.json()).toEqual({ error: 'login_required' });
  const denied = await f.consent(request, 'POST', { decision: 'deny', origin: null, fetchSite: 'same-origin' });
  expect(denied.status).toBe(200);
  const { redirectTo } = oauth2ConsentDecisionOutputSchema.parse(await denied.json());
  expect(new URL(redirectTo).searchParams.get('error')).toBe('access_denied');
  expect((await f.consent(request, 'POST')).status).toBe(404);
  expect(await f.issueCode()).toMatch(/^tc_ac_[A-Za-z0-9_-]{43}$/u);
  expect(() => assertRequestOriginCoverage(f.app.routes)).not.toThrow();
  expect(requestOriginPolicy('GET', OAUTH2_ROUTES.authorize.path)).toBe('public');
  expect(requestOriginPolicy('GET', OAUTH2_ROUTES.consentRequest.path)).toBe('session');
  expect(requestOriginPolicy('POST', OAUTH2_ROUTES.consentDecision.path)).toBe('session');
  expect(requestOriginPolicy('POST', OAUTH2_ROUTES.token.path)).toBe('token');
  expect(requestOriginPolicy('GET', OAUTH2_ROUTES.userinfo.path)).toBe('token');
  expect(requestOriginPolicy('POST', OAUTH2_ROUTES.userinfoPost.path)).toBe('token');
}));

it('binds a signed-in authorization to the initiating session before any consent operation', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const beforeRead = await f.requestId();
  const replacement = await f.newSession();
  expect((await f.consent(beforeRead, 'GET', { cookie: replacement.cookie })).status).toBe(404);
  expect((await f.consent(beforeRead, 'POST', { cookie: replacement.cookie })).status).toBe(404);
  expect((await f.consent(beforeRead, 'GET')).status).toBe(200);

  const beforeDecision = await f.requestId();
  expect((await f.consent(beforeDecision, 'POST', { cookie: (await f.newSession()).cookie })).status).toBe(404);
  const decided = await f.consent(beforeDecision, 'POST');
  expect(new URL(oauth2ConsentDecisionOutputSchema.parse(await decided.json()).redirectTo).searchParams.get('code')).toMatch(/^tc_ac_/u);
  expect(await tx.query.oauthAuthorizationRequests.findMany({ where: (columns, { eq }) => eq(columns.tenantId, f.tenantId) }))
    .toEqual([expect.objectContaining({ id: beforeRead, sessionId: f.actor.id, userId: f.userId })]);
}));

it('leaves a request started before login unbound until the signed-in browser first reads it', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const redirect = await f.authorize();
  const login = new URL(redirect.headers.get('location') ?? '', origin);
  expect(login.pathname).toBe('/login');
  const request = z.string().parse(new URL(z.string().parse(login.searchParams.get('returnTo')), origin).searchParams.get('request'));
  const stored = () => tx.query.oauthAuthorizationRequests.findFirst({ where: (columns, { eq }) => eq(columns.id, request) });
  expect(await stored()).toMatchObject({ sessionId: null, userId: null });
  const signedIn = await f.newSession();
  expect((await f.consent(request, 'GET', { cookie: signedIn.cookie })).status).toBe(200);
  expect(await stored()).toMatchObject({ sessionId: signedIn.id, userId: f.userId });
  expect((await f.consent(request, 'POST', { cookie: (await f.newSession()).cookie })).status).toBe(404);
  expect((await f.consent(request, 'POST', { cookie: signedIn.cookie })).status).toBe(200);
}));

it('requires fresh server-side authentication, honors max_age and prompt=login, and rejects password-only MFA proof',() => scenario(async (tx) => {
  const f = await fixture(tx);
  const stale = await f.newSession(900_001);
  const request = await f.requestId({ cookie: stale.cookie });
  expect((await f.consent(request, 'POST', { cookie: stale.cookie })).status).toBe(409);
  const stepUp = (current: typeof stale, factor: 'password' | 'totp') => `${current.sessionCookie}; __Secure-better-auth.recent_authentication=${encodeSessionAuthentication({
    sessionId: current.id, at: f.clock.nowIso(), factor,
  }, authSecret)}`;
  await changeOAuthFixtureIdentity(tx, f.userId, { twoFactorEnabled: true });
  expect((await f.consent(request, 'POST', { cookie: stepUp(stale, 'password') })).status).toBe(409);
  expect((await f.consent(request, 'POST', { cookie: stepUp(stale, 'totp') })).status).toBe(200);
  await changeOAuthFixtureIdentity(tx, f.userId, { twoFactorEnabled: false });
  const tighter = await f.requestId({ params: { max_age: '1', prompt: 'consent' } });
  f.advance(1001);
  expect((await f.consent(tighter, 'POST')).status).toBe(409);
  const login = await f.authorize({ cookie: f.actor.cookie, params: { prompt: 'login' } });
  const zero = await f.authorize({ cookie: f.actor.cookie, params: { max_age: '0' } });
  expect(new URL(zero.headers.get('location') ?? '', origin).pathname).toBe('/login');
  const target = new URL(login.headers.get('location') ?? '', origin);
  expect(target.pathname).toBe('/login');
  const renewed = new URL(target.searchParams.get('returnTo') ?? '', origin).searchParams.get('request');
  expect((await f.consent(z.string().parse(renewed), 'POST')).status).toBe(409);
  expect((await f.consent(z.string().parse(renewed), 'POST', { cookie: stepUp(f.actor, 'password') })).status).toBe(200);
}));

it.each(['missing', 'stale'] as const)('requires login for silent authorization with %s sign-in evidence', (proof) => scenario(async (tx) => {
  const f = await fixture(tx);
  const actor = proof === 'missing' ? f.actor : await f.newSession(900_001);
  const cookie = proof === 'missing' ? actor.sessionCookie : actor.cookie;
  for (const granted of [false, true]) {
    if (granted) await f.issueCode();
    const response = await f.authorize({ cookie, params: { prompt: 'none' } });
    const callback = new URL(response.headers.get('location') ?? '');
    expect(callback.searchParams.get('error')).toBe('login_required');
    expect(callback.searchParams.get('state')).toBe('signed in');
    expect(callback.searchParams.get('iss')).toBe(issuer);
  }
  expect(await tx.query.oauthAuthorizationRequests.findMany({ where: (columns, { eq }) => eq(columns.tenantId, f.tenantId) })).toEqual([]);
}));

it.each([
  ['missing', 'unverified'], ['stale', 'unverified'], ['missing', 'outside the workspace'], ['stale', 'outside the workspace'],
] as const)('keeps silent eligibility denial with %s evidence for an account %s', (proof, eligibility) => scenario(async (tx) => {
  const f = await fixture(tx);
  const actor = proof === 'missing' ? f.actor : await f.newSession(900_001);
  const cookie = proof === 'missing' ? actor.sessionCookie : actor.cookie;
  if (eligibility === 'unverified') await f.setVerified(false);
  else await f.clearMembership();
  const response = await f.authorize({ cookie, params: { prompt: 'none' } });
  const callback = new URL(response.headers.get('location') ?? '');
  expect(callback.searchParams.get('error')).toBe('access_denied');
  expect(callback.searchParams.get('code')).toBeNull();
  expect(callback.searchParams.get('state')).toBe('signed in');
  expect(callback.searchParams.get('iss')).toBe(issuer);
  const forcedLogin = await f.authorize({ cookie, params: { prompt: 'none', max_age: '0' } });
  expect(new URL(forcedLogin.headers.get('location') ?? '').searchParams.get('error')).toBe('login_required');
  expect(await tx.query.oauthAuthorizationRequests.findMany({ where: (columns, { eq }) => eq(columns.tenantId, f.tenantId) })).toEqual([]);
  expect(await tx.query.oauthAuthorizationCodes.findMany({ where: (columns, { eq }) => eq(columns.tenantId, f.tenantId) })).toEqual([]);
}));

it('reuses a fresh covering grant silently and asks consent for any ungranted scope', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const silent = { cookie: f.actor.cookie, params: { prompt: 'none', scope: 'openid email' } };
  const ungranted = await f.authorize(silent);
  expect(new URL(ungranted.headers.get('location') ?? '').searchParams.get('error')).toBe('consent_required');
  await f.issueCode('openid email');
  const sameScopes = await f.authorize(silent);
  expect(new URL(sameScopes.headers.get('location') ?? '').searchParams.get('code')).toMatch(/^tc_ac_[A-Za-z0-9_-]{43}$/u);
  const extraScope = await f.authorize({ ...silent, params: { ...silent.params, scope: 'openid email profile' } });
  expect(new URL(extraScope.headers.get('location') ?? '').searchParams.get('error')).toBe('consent_required');
}));

it('checks verified email and workspace eligibility at authorize, consent, token and userinfo', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const initialCode = await f.issueCode();
  const initialTokens = oauth2TokenOutputSchema.parse(await (await f.exchange(initialCode)).json());
  const nextCode = await f.issueCode();
  const pending = await f.requestId({ params: { prompt: 'consent' } });
  const membershipPending = await f.requestId({ params: { prompt: 'consent' } });
  await f.setVerified(false);
  const denied = await f.authorize({ cookie: f.actor.cookie });
  expect(new URL(denied.headers.get('location') ?? '').searchParams.get('error')).toBe('access_denied');
  expect((await f.consent(pending, 'POST')).status).toBe(403);
  expect(await (await f.exchange(nextCode)).json()).toEqual({ error: 'invalid_grant' });
  expect((await f.userinfo(initialTokens.access_token)).status).toBe(401);
  await f.setVerified(true);
  const membershipCode = await f.issueCode();
  await f.clearMembership();
  expect((await f.consent(membershipPending, 'GET')).status).toBe(403);
  expect(new URL((await f.authorize({ cookie: f.actor.cookie })).headers.get('location') ?? '').searchParams.get('error')).toBe('access_denied');
  expect(await (await f.exchange(membershipCode)).json()).toEqual({ error: 'invalid_grant' });
  expect((await f.userinfo(initialTokens.access_token)).status).toBe(401);
}));

it.each([
  ['allow', 'unverified'], ['deny', 'unverified'], ['allow', 'outside the workspace'], ['deny', 'outside the workspace'],
] as const)('keeps denial reads repeatable and finalizes %s once for an account %s', (decision, eligibility) => scenario(async (tx) => {
  const f = await fixture(tx);
  const response = await f.authorize();
  const login = new URL(response.headers.get('location') ?? '', origin);
  expect(login.pathname).toBe('/login');
  const continuation = new URL(z.string().parse(login.searchParams.get('returnTo')), origin);
  const request = z.string().parse(continuation.searchParams.get('request'));
  if (eligibility === 'unverified') await f.setVerified(false);
  else await f.clearMembership();
  const stale = await f.newSession(20 * 60_000);
  for (let read = 0; read < 2; read += 1) {
    const details = await f.consent(request, 'GET', { cookie: stale.cookie });
    expect(details.status).toBe(403);
    assertPrivate(details);
    expect(details.headers.get('location')).toBeNull();
    expect(await details.json()).toEqual({ error: 'access_denied' });
  }
  const denied = await f.consent(request, 'POST', { cookie: stale.cookie, decision });
  expect(denied.status).toBe(403);
  assertPrivate(denied);
  expect(denied.headers.get('location')).toBeNull();
  const { redirectTo } = z.object({ error: z.literal('access_denied'), redirectTo: z.string() }).strict().parse(await denied.json());
  const callback = new URL(redirectTo);
  expect(callback.origin + callback.pathname).toBe(f.redirectUri);
  expect(Object.fromEntries(callback.searchParams)).toEqual({ error: 'access_denied', error_description: 'Authorization was denied.', state: 'signed in', iss: issuer });
  const reread = await f.consent(request, 'GET', { cookie: stale.cookie });
  expect(reread.status).toBe(404);
  expect(await reread.json()).toMatchObject({ ok: false, error: { code: 'not_found' } });
  expect((await f.consent(request, 'POST', { cookie: stale.cookie, decision })).status).toBe(404);
  expect(await tx.query.oauthAuthorizationCodes.findMany({ where: (columns, { eq }) => eq(columns.tenantId, f.tenantId) })).toEqual([]);
  expect(await tx.query.oauthGrants.findMany({ where: (columns, { eq }) => eq(columns.tenantId, f.tenantId) })).toEqual([]);
}));

it('authenticates Basic form credentials and POST, preserves token JSON, signs scoped claims and confines token authority', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const code = await f.issueCode('openid email');
  const basic = Buffer.from(`%73${f.id.slice(1)}:%74${f.secret.slice(1)}`).toString('base64');
  const authHandler = vi.spyOn(f.deps.auth, 'handler');
  const response = await f.exchange(code, { basic, browser: true, extra: { client_id: f.id, extension: 'ignored' } });
  expect(authHandler).not.toHaveBeenCalled();
  assertPrivate(response);
  expect(response.status).toBe(200);
  expect(response.headers.has('set-auth-token')).toBe(false);
  expect(response.headers.has('set-cookie')).toBe(false);
  const tokens = oauth2TokenOutputSchema.parse(await response.json());
  const key = signing.jwks().keys[0];
  if (key === undefined) throw new Error('Missing fixture key');
  const [header, payload, signature] = tokens.id_token.split('.').map((part) => Buffer.from(part, 'base64url'));
  if (header === undefined || payload === undefined || signature === undefined) throw new Error('Malformed token');
  expect(verify('RSA-SHA256', Buffer.from(`${header.toString('base64url')}.${payload.toString('base64url')}`), createPublicKey({ format: 'jwk', key }), signature)).toBe(true);
  expect(JSON.parse(header.toString('utf8'))).toEqual({ alg: 'RS256', kid: key.kid, typ: 'JWT' });
  const claims = z.object({ sub: z.string() }).passthrough().parse(JSON.parse(payload.toString('utf8')));
  const seconds = Math.floor(f.actor.createdAt.getTime() / 1000);
  expect(claims).toEqual({ sub: expect.stringMatching(/^u_[A-Za-z0-9_-]{22}$/u), iss: issuer, aud: f.id, iat: seconds, exp: seconds + 600,
    auth_time: seconds, nonce: 'one-time nonce', at_hash: createHash('sha256').update(tokens.access_token).digest().subarray(0, 16).toString('base64url'),
    email: f.email, email_verified: true });
  expect(claims.sub).not.toBe(f.userId);
  const information = await f.userinfo(tokens.access_token);
  assertPrivate(information);
  expect(information.headers.has('access-control-allow-origin')).toBe(false);
  expect(await information.json()).toEqual({ sub: claims.sub, email: f.email, email_verified: true });
  expect((await f.userinfo(tokens.access_token, { query: '?access_token=other' })).status).toBe(400);
  expect((await f.userinfo(tokens.access_token, { method: 'POST', body: new URLSearchParams({ access_token: 'other' }) })).status).toBe(400);
  expect((await f.app.request(`${origin}${API_PATHS.me}`, { headers: { authorization: `Bearer ${tokens.access_token}` } })).status).toBe(401);
  const postCode = await f.issueCode('openid profile');
  const post = await f.exchange(postCode, { basic: null, extra: { client_id: f.id, client_secret: f.secret } });
  const postTokens = oauth2TokenOutputSchema.parse(await post.json());
  expect(await (await f.userinfo(postTokens.access_token, { method: 'POST' })).json())
    .toEqual({ sub: claims.sub, name: 'Account name', picture: 'https://images.example.test/avatar.png' });
}));

it('requires OAuth credentials and ignores impersonation cookies at token and userinfo', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const code = await f.issueCode();
  const sessionRead = vi.spyOn(f.deps.authPort, 'getAuthenticatedUser');
  const browser = { browser: true, cookie: f.impersonationCookie };

  const noClient = await f.exchange(code, { ...browser, basic: null });
  expect(noClient.status).toBe(401);
  expect(await noClient.json()).toEqual({ error: 'invalid_client' });
  expect(noClient.headers.has('set-cookie')).toBe(false);
  const exchanged = await f.exchange(code, browser);
  expect(exchanged.status).toBe(200);
  expect(exchanged.headers.has('set-cookie')).toBe(false);
  const { access_token: accessToken } = oauth2TokenOutputSchema.parse(await exchanged.json());

  const postUserinfo = (headers: Record<string, string>) => f.app.request(`${origin}${OAUTH2_ROUTES.userinfoPost.path}`, {
    method: OAUTH2_ROUTES.userinfoPost.method,
    headers: { cookie: f.impersonationCookie, ...headers },
  });
  const noBearer = await postUserinfo({});
  expect(noBearer.status).toBe(401);
  expect(await noBearer.json()).toEqual({ error: 'invalid_token' });
  const information = await postUserinfo({ authorization: `Bearer ${accessToken}` });
  expect(information.status).toBe(200);
  expect(await information.json()).toMatchObject({ email: f.email, email_verified: true });
  expect(information.headers.has('set-cookie')).toBe(false);
  expect(sessionRead).not.toHaveBeenCalled();
}));

it.each([
  ['rotate', 'basic'], ['rotate', 'post'], ['retire', 'basic'], ['retire', 'post'],
] as const)('uses the client-authentication refusal for %s during a %s exchange', (change, method) => scenario(async (tx) => {
  const f = await fixture(tx);
  const code = await f.issueCode();
  const oauth2 = f.deps.oauth2;
  if (oauth2 === undefined) throw new Error('Missing fixture provider');
  const exchangeCode = oauth2.repository.exchangeCode;
  vi.spyOn(oauth2.repository, 'exchangeCode').mockImplementationOnce(async (...args) => {
    const stamp = { at: f.clock.nowIso(), eventId: nextId() };
    const changed = change === 'retire'
      ? await f.deps.signInClients.disable(f.tenantId, f.id, stamp)
      : await f.deps.signInClients.rotate(f.tenantId, f.id, {
        ...stamp, expectedCredentialVersion: 1, secretHash: f.deps.signInClientCrypto.hash(f.deps.signInClientCrypto.generateSecret()),
        secretExpiresAt: new Date(Date.parse(f.clock.nowIso()) + 86_400_000).toISOString(),
      });
    expect(changed.ok).toBe(true);
    return exchangeCode(...args);
  });
  const claim = vi.spyOn(f.deps.rateLimitBuckets, 'claim');
  const response = await f.exchange(code, method === 'post' ? { basic: null, extra: { client_id: f.id, client_secret: f.secret } } : {});
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ error: 'invalid_client' });
  expect(response.headers.get('www-authenticate')).toBe(method === 'basic' ? 'Basic realm="together"' : null);
  assertPrivate(response);
  expect(claim.mock.calls.map(([bucket]) => bucket.scope)).toEqual([
    'oauth2-token:authenticated-client', 'oauth2-token:client-failure', 'oauth2-token:client-failure-total',
  ]);
}));

it('refuses mixed or missing client authentication, unsupported grants, expired secrets and removed host pairs', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const code = await f.issueCode();
  const mixed = await f.exchange(code, { extra: { client_id: f.id, client_secret: f.secret } });
  expect(await mixed.json()).toEqual({ error: 'invalid_request' });
  const mismatch = await f.exchange(code, { extra: { client_id: f.deps.signInClientCrypto.generateId() } });
  expect(await mismatch.json()).toEqual({ error: 'invalid_request' });
  const duplicate = await f.app.request(`${origin}${OAUTH2_ROUTES.token.path}`, {
    method: 'POST', body: new URLSearchParams([
      ['grant_type', 'authorization_code'], ['code', code], ['redirect_uri', f.redirectUri], ['code_verifier', verifier],
      ['client_id', f.id], ['client_secret', f.secret], ['extension', 'one'], ['extension', 'two'],
    ]),
  });
  expect(await duplicate.json()).toEqual({ error: 'invalid_request' });
  expect((await f.exchange(code, { basic: null })).status).toBe(401);
  const unsupported = await f.exchange(code, { extra: { grant_type: 'refresh_token' } });
  expect(await unsupported.json()).toEqual({ error: 'unsupported_grant_type' });
  const suspended = buildApp(f.dependencies({ SIGN_IN_CLIENT_HOSTS: '' }));
  const refused = await f.exchange(code, { app: suspended });
  expect(refused.status).toBe(401);
  expect(refused.headers.get('www-authenticate')).toBe('Basic realm="together"');
  const response = await f.exchange(code);
  const access = oauth2TokenOutputSchema.parse(await response.json()).access_token;
  expect((await f.userinfo(access, { app: suspended })).status).toBe(401);
  const ahead = await f.issueCode();
  await expireOAuthFixtureClientSecret(tx, f.tenantId, f.id, f.clock.nowIso());
  expect(await (await f.exchange(ahead)).json()).toEqual({ error: 'invalid_client' });
  expect((await f.userinfo(access)).status).toBe(200);
}));

it('rejects mismatched PKCE and callbacks, consumes codes once, and rejects the replayed token at userinfo', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const code = await f.issueCode();
  for (const extra of [{ code_verifier: 'y'.repeat(43) }, { redirect_uri: f.redirectUri.replaceAll('%2F', '%2f') }]) {
    const invalid = await f.issueCode();
    expect(await (await f.exchange(invalid, { extra })).json()).toEqual({ error: 'invalid_grant' });
    expect(await (await f.exchange(invalid)).json()).toEqual({ error: 'invalid_grant' });
  }
  const fresh = oauth2TokenOutputSchema.parse(await (await f.exchange(code)).json());
  expect((await f.userinfo(fresh.access_token)).status).toBe(200);
  expect(await (await f.exchange(code)).json()).toEqual({ error: 'invalid_grant' });
  const recalled = await f.userinfo(fresh.access_token);
  expect(recalled.status).toBe(401);
  expect(recalled.headers.get('www-authenticate')).toBe('Bearer error="invalid_token"');
}));

it('rejects malformed or noncanonical S256 challenges with an authorization error', () => scenario(async (tx) => {
  const f = await fixture(tx);
  for (const code_challenge of [`${challenge}A`, `${challenge.slice(1)}~`, 'a'.repeat(43)]) {
    const response = await f.authorize({ params: { code_challenge } });
    const location = new URL(response.headers.get('location') ?? '');
    expect(response.status).toBe(302);
    expect(location.searchParams.get('error')).toBe('invalid_request');
  }
}));

const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
};

const wrongBasic = (id: string) => Buffer.from(`${id}:tc_sc_${'a'.repeat(43)}`).toString('base64');

const assertTokenThrottle = async (response: Response, now: string) => {
  const retryAfter = 60 - (Math.floor(Date.parse(now) / 1000) % 60);
  expect(response.status).toBe(429);
  expect(response.headers.get('retry-after')).toBe(String(retryAfter));
  assertPrivate(response);
  expect(await response.json()).toEqual({ error: 'temporarily_unavailable', error_description: 'Too many requests' });
};

it('returns the token throttle error when an atomic failure claim is refused', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const claim = vi.spyOn(f.deps.rateLimitBuckets, 'claim').mockResolvedValue(false);
  await assertTokenThrottle(await f.exchange('unissued', { basic: wrongBasic(f.id) }), f.clock.nowIso());
  expect(claim).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    scope: 'oauth2-token:client-failure', key: `${f.id}:${sourceIp}`, limit: 5,
  }));
}));

it.each([
  { scope: 'oauth2-token:client-failure', limit: 5, source: sourceIp },
  { scope: 'oauth2-token:client-failure-total', limit: 30, source: '203.0.113.8' },
])('isolates authenticated exchanges from a full $scope budget', ({ scope, limit, source }) => scenario(async (tx) => {
  const f = await fixture(tx);
  const code = await f.issueCode();
  const time = Date.parse(f.clock.nowIso());
  const startedAt = Math.floor(time / 60_000) * 60_000;
  for (let count = 0; count < limit; count++) {
    expect(await f.deps.rateLimitBuckets.claim({
      scope, key: scope === 'oauth2-token:client-failure' ? `${f.id}:${sourceIp}` : f.id, limit,
      windowStartedAt: new Date(startedAt).toISOString(), expiresAt: new Date(startedAt + 60_000).toISOString(),
    })).toBe(true);
  }
  const claim = vi.spyOn(f.deps.rateLimitBuckets, 'claim');
  await assertTokenThrottle(await f.exchange(code, { basic: wrongBasic(f.id), ip: source }), f.clock.nowIso());
  expect(claim.mock.calls.every(([bucket]) => bucket.scope !== 'oauth2-token:authenticated-client')).toBe(true);
  claim.mockClear();
  expect((await f.exchange(code)).status).toBe(200);
  expect(claim).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    scope: 'oauth2-token:authenticated-client', key: f.id, limit: 1000,
  }));
  f.advance(60_000);
  expect((await f.exchange('unissued', { basic: wrongBasic(f.id) })).status).toBe(401);
}));

it('charges failed authentication to strict source and client budgets only', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const claim = vi.spyOn(f.deps.rateLimitBuckets, 'claim');
  expect((await f.exchange('unissued', { basic: wrongBasic(f.id) })).status).toBe(401);
  expect(claim.mock.calls.map(([{ scope, key, limit }]) => ({ scope, key, limit }))).toEqual([
    { scope: 'oauth2-token:client-failure', key: `${f.id}:${sourceIp}`, limit: 5 },
    { scope: 'oauth2-token:client-failure-total', key: f.id, limit: 30 },
  ]);
}));

it('enforces the authenticated budget before exchanging a code', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const oauth2 = f.deps.oauth2;
  if (oauth2 === undefined) throw new Error('Missing fixture provider');
  const exchange = vi.spyOn(oauth2.repository, 'exchangeCode');
  const claim = vi.spyOn(f.deps.rateLimitBuckets, 'claim').mockResolvedValue(false);
  await assertTokenThrottle(await f.exchange('unissued'), f.clock.nowIso());
  expect(claim).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    scope: 'oauth2-token:authenticated-client', key: f.id, limit: 1000,
  }));
  expect(exchange).not.toHaveBeenCalled();
}));

it('admits six concurrent valid exchanges from one source IP', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const oauth2 = f.deps.oauth2;
  if (oauth2 === undefined) throw new Error('Missing fixture provider');
  const codes: string[] = [];
  for (let count = 0; count < 6; count++) codes.push(await f.issueCode());

  const resume = deferred();
  const exchangeCode = oauth2.repository.exchangeCode;
  let admitted = deferred();
  let savepointQueue = resume.promise;
  vi.spyOn(oauth2.repository, 'exchangeCode').mockImplementation((...args) => {
    admitted.resolve();
    const result = savepointQueue.then(() => exchangeCode(...args));
    savepointQueue = result.then(() => undefined, () => undefined);
    return result;
  });

  const exchanges: Promise<Response>[] = [];
  try {
    for (const code of codes) {
      admitted = deferred();
      const exchange = Promise.resolve(f.exchange(code));
      exchanges.push(exchange);
      await Promise.race([admitted.promise, exchange]);
    }
  } finally {
    resume.resolve();
  }
  expect((await Promise.all(exchanges)).map((response) => response.status)).toEqual([200, 200, 200, 200, 200, 200]);
}));

it('does not claim a failure slot after a successful exchange or an invalid grant', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const code = await f.issueCode();
  const claim = vi.spyOn(f.deps.rateLimitBuckets, 'claim');
  expect((await f.exchange(code)).status).toBe(200);
  expect((await f.exchange('unissued')).status).toBe(400);
  expect(claim.mock.calls.map(([bucket]) => bucket.scope)).toEqual(['oauth2-token:authenticated-client', 'oauth2-token:authenticated-client']);
}));

it('admits ordinary authenticated traffic above the former token budget and limits authorization separately', () => scenario(async (tx) => {
  const f = await fixture(tx);
  const code = await f.issueCode();
  for (let count = 0; count < 31; count++) expect((await f.exchange('unissued')).status).toBe(400);
  expect((await f.exchange(code)).status).toBe(200);
  for (let count = 0; count < 59; count++) expect((await f.authorize({ params: { scope: 'offline_access' } })).status).toBe(302);
  expect((await f.authorize()).status).toBe(429);
}));
