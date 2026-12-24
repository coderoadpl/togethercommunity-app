import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { BETTER_AUTH_PASSWORD_SIGN_IN_PATH, BETTER_AUTH_SIGN_UP_PATH } from '#adapters/auth/create-auth.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import { members, tenants } from '#adapters/db/schema.js';
import { tenantDomainFixture } from '#core/server/testing/tenant-domain-fakes.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema } from './env.js';

const baseUrl = 'http://localhost:48730';
const tenantHost = 'acme.localhost:48730';
const deploymentHost = 'together-app-9f3a1c.vercel.app';
const branchHost = 'together-app-git-feature.vercel.app';
const email = 'origin-member@example.test';
const password = 'origin-password-15';
let database: Awaited<ReturnType<typeof createTestDatabase>>;
let deps: ReturnType<typeof createDeps>;
let app: ReturnType<typeof buildApp>;
let previewApp: ReturnType<typeof buildApp>;
let token: string;
let cookie: string;

beforeAll(async () => {
  database = await createTestDatabase('together_request_origin_test', process.env['DATABASE_URL'] ?? 'postgres://together:together@localhost:48912/postgres');
  deps = createDeps(envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost',
    BETTER_AUTH_SECRET: 'request-origin-test-secret-at-least-32-characters',
  }), { db: database.db });
  app = buildApp(deps);
  previewApp = buildApp(createDeps(envSchema.parse({
    NODE_ENV: 'production', APP_ENV: 'preview', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: 'https://staging.example.test', APP_BASE_DOMAIN: 'example.test',
    VERCEL_URL: deploymentHost, VERCEL_BRANCH_URL: branchHost,
    BETTER_AUTH_SECRET: 'request-origin-test-secret-at-least-32-characters',
  }), { db: database.db }));
  const signup = await app.request(`${baseUrl}${BETTER_AUTH_SIGN_UP_PATH}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ name: 'Origin member', email, password }),
  });
  expect(signup.status).toBe(200);
  const userId = z.object({ user: z.object({ id: z.string() }) }).parse(await signup.json()).user.id;
  for (const tenantId of ['acme', 'studio']) {
    await database.db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Workspace', createdAt: '2026-09-01T00:00:00.000Z' });
    await database.db.insert(members).values({ id: 'shared', tenantId, userId, email, createdAt: '2026-09-01T00:00:00.000Z' });
  }
  for (const domain of ['community.example.test', 'alias.example.test']) {
    await deps.tenantDomains.insert('acme', tenantDomainFixture({ id: domain, tenantId: 'acme', domain, verified: true }));
  }
  const signin = await app.request(`${baseUrl}${BETTER_AUTH_PASSWORD_SIGN_IN_PATH}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ email, password }),
  });
  expect(signin.status).toBe(200);
  token = z.object({ token: z.string() }).parse(await signin.json()).token;
  cookie = signin.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
  expect(cookie).toContain('session_token=');
}, 120_000);

afterAll(async () => { await database?.close(); });

const updateProfile = (headers: Record<string, string>) => app.request(`${baseUrl}/api/me/profile`, {
  method: 'POST', headers: { host: tenantHost, 'content-type': 'application/json', ...headers },
  body: JSON.stringify({ displayName: 'Allowed member' }),
});

describe('request origins on generated preview URLs', () => {
  it.each([deploymentHost, branchHost])('accepts a same-origin auth POST on %s', async (host) => {
    const origin = `https://${host}`;
    const response = await previewApp.request(`${origin}${BETTER_AUTH_PASSWORD_SIGN_IN_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ email, password }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ user: { email } });
  });

  it.each([
    [deploymentHost, `https://${branchHost}`],
    [branchHost, `https://${deploymentHost}`],
    [deploymentHost, 'https://together-app-other.vercel.app'],
    ['together-app-other.vercel.app', 'https://together-app-other.vercel.app'],
    ['staging.example.test', `https://${deploymentHost}`],
  ])('rejects another generated origin on target %s from %s', async (host, origin) => {
    const response = await previewApp.request(`https://${host}${BETTER_AUTH_PASSWORD_SIGN_IN_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, 'sec-fetch-site': 'cross-site' },
      body: JSON.stringify({ email, password }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: 'forbidden', message: 'Request origin is not allowed' } });
  });
});

describe('request origins with real session credentials', () => {
  it('rejects sibling origins and invalid bearer fallback before changing a member', async () => {
    const requests: Record<string, string>[] = [
      { cookie, origin: 'http://studio.localhost:48730', 'sec-fetch-site': 'same-site' },
      { cookie },
      { cookie, authorization: 'Bearer invalid.signature' },
      { cookie, authorization: 'Basic invalid' },
      { cookie, 'x-api-key': 'unverified' },
    ];
    for (const headers of requests) {
      const response = await updateProfile(headers);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'forbidden', message: 'Request origin is not allowed' } });
    }
    expect((await deps.members.findById('acme', 'shared'))?.displayName).toBeNull();
  });

  it('accepts actual cookie sessions from the platform and verified aliases', async () => {
    for (const origin of [baseUrl, 'https://community.example.test', 'https://alias.example.test']) {
      const response = await updateProfile({ cookie, origin });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ data: { displayName: 'Allowed member' } });
    }
    expect((await deps.members.findById('acme', 'shared'))?.displayName).toBe('Allowed member');
  });

  it('accepts a verified CLI bearer without browser metadata, including alongside cookies', async () => {
    const requests: Record<string, string>[] = [{ authorization: `Bearer ${token}` }, { authorization: `Bearer ${token}`, cookie }];
    for (const headers of requests) {
      const response = await updateProfile(headers);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ data: { displayName: 'Allowed member' } });
    }
  });

  it('preserves unauthorized responses for requests without session authority', async () => {
    expect((await updateProfile({})).status).toBe(401);
    expect((await updateProfile({ authorization: 'Bearer invalid.signature' })).status).toBe(401);
  });
});

describe('session tokens through the server', () => {
  const signInFrom = (headers: Record<string, string>) => app.request(`${baseUrl}${BETTER_AUTH_PASSWORD_SIGN_IN_PATH}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl, ...headers },
    body: JSON.stringify({ email, password }),
  });

  it('answers a browser sign-in with the session cookie and no readable token', async () => {
    const response = await signInFrom({ 'sec-fetch-site': 'same-origin' });

    expect(response.status).toBe(200);
    expect(response.headers.get('set-auth-token')).toBeNull();
    expect(response.headers.get('access-control-expose-headers') ?? '').not.toContain('set-auth-token');
    expect(response.headers.getSetCookie().some((entry) => entry.includes('session_token='))).toBe(true);
    expect(await response.json()).not.toHaveProperty('token');
  });

  it('keeps answering the CLI sign-in with its bearer token', async () => {
    const response = await signInFrom({});

    expect(response.status).toBe(200);
    expect(response.headers.get('set-auth-token')).not.toBeNull();
    expect(await response.json()).toHaveProperty('token');
  });
});

describe('callback address of a password sign-in through the server', () => {
  it.each([
    ['a letter outside Latin-1', `${baseUrl}/\u017c?q=\u017c`, `${baseUrl}/%C5%BC?q=%C5%BC`],
    ['an emoji', '/\u{1f680}', '/%F0%9F%9A%80'],
    ['a Latin-1 letter', '/\u00e9', '/%C3%A9'],
    ['a line break', `${baseUrl}/a\r\nx-injected: 1`, `${baseUrl}/a%0D%0Ax-injected:%201`],
    ['a quote', '/a"b', '/a%22b'],
    ['only safe characters', '/login?verification=verified&next=%2Fmy#top', '/login?verification=verified&next=%2Fmy#top'],
  ])('answers 200 with an encoded Location for %s', async (_name, callbackURL, location) => {
    const response = await app.request(`${baseUrl}${BETTER_AUTH_PASSWORD_SIGN_IN_PATH}`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ email, password, callbackURL }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBe(location);
    expect(response.headers.get('x-injected')).toBeNull();
  });
});
