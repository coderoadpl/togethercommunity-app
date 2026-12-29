import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  BETTER_AUTH_API_PATH_PATTERN,
  BETTER_AUTH_EMAIL_VERIFICATION_PATH,
  BETTER_AUTH_MAGIC_LINK_PATH,
  BETTER_AUTH_PASSWORD_RESET_PATH,
  BETTER_AUTH_PASSWORD_SIGN_IN_PATH,
  BETTER_AUTH_SIGN_UP_PATH,
} from '#adapters/auth/create-auth.js';
import { generateOidcSigningKey, loadOidcSigningKeys } from '#adapters/auth/oauth2-signing.js';
import { members, organizationMembers, organizations, tenantAdmins, tenants } from '#adapters/db/schema.js';
import { createTestDatabase } from '#adapters/db/test-database-name.js';
import {
  API_KEY_HEADER,
  API_ROUTES,
  PLATFORM_SIGN_IN_CLIENT_ROUTES,
  SCHEDULER_OPERATOR_SECRET_HEADER,
  SHOP_CATALOG_ROUTES,
  SIGN_IN_CLIENT_ACTIVATION_ROUTES,
  apiKeyCreateOutputSchema,
  apiKeysShopManagementCreateOutputSchema,
  signInClientCredentialSchema,
  signInClientDisableOutputSchema,
  signInClientPageSchema,
} from '#core/contract/index.js';
import type { SignInClientCredential, TenantApiKeyScope } from '#core/domain/index.js';

import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { envSchema, type Env } from './env.js';
import { publicRouteManifestEntry } from './public-route-manifest.js';
import { isSafeMethod, requestOriginPolicy } from './request-origin-policy.js';

const baseUrl = 'http://localhost:48730';
const workspaceOrigin = 'http://acme.localhost:48730';
const operatorSecret = 'registry-test-operator-secret';
const password = 'registry-session-password';
const now = '2026-11-27T12:00:00.000Z';
const allowed = 'acme=callback.example.test,acme=browser.example.test,acme=typed.example.test';
const input = { name: 'External application', redirectUris: ['https://callback.example.test/Return%2Fvalue'] };
const browserInput = { name: 'Browser test client', redirectUris: ['https://browser.example.test/return'] };
const accountKinds = ['owner', 'admin', 'member', 'foreign', 'derived', 'unverified'] as const;
type AccountKind = (typeof accountKinds)[number];
type Session = { id: string; cookie: string; bearer: string };

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let app: ReturnType<typeof buildApp>;
let deps: ReturnType<typeof createDeps>;
let pending: SignInClientCredential;
let impersonation: string;
const sessions = new Map<AccountKind, Session>();
const machineCredentials = new Map<string, Record<string, string>>();
const spanExporter = new InMemorySpanExporter();
const tracerProvider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(spanExporter)] });

const setup = (hosts = '', overrides: Partial<Pick<Env, 'APP_BASE_URL' | 'APP_BASE_DOMAIN' | 'APP_CUSTOM_DOMAIN_TARGET' | 'OIDC_PROVIDER' | 'OIDC_SIGNING_KEYS'>> = {}, oidcSigning?: Env['oidcSigning']) =>
  createDeps({ ...envSchema.parse({
    NODE_ENV: 'test', DATABASE_URL: database.url, REALTIME_TRANSPORT: 'in-process',
    APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost', OPERATOR_SECRET: operatorSecret,
    AUTH_TRUSTED_PROXY_HEADER: 'x-test-client-ip',
    BETTER_AUTH_SECRET: 'registry-test-signing-secret-at-least-32-characters', SIGN_IN_CLIENT_HOSTS: hosts,
    ...overrides,
  }), ...(oidcSigning === undefined ? {} : { oidcSigning }) }, { db: database.db, clock: { nowIso: () => now } });

const session = (kind: AccountKind): Session => {
  const found = sessions.get(kind);
  if (found === undefined) throw new Error(`Missing test session: ${kind}`);
  return found;
};

const request = (target: typeof app, method: string, path: string, headers: Record<string, string>, body?: unknown) =>
  target.request(`${workspaceOrigin}${path}`, {
    method,
    headers: { host: new URL(workspaceOrigin).host, ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const owner = () => ({ authorization: `Bearer ${session('owner').bearer}` });
const data = async <T>(response: Response, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<T> =>
  schema.parse(z.object({ ok: z.literal(true), data: z.unknown() }).parse(await response.json()).data);

const authRequest = (kind: AccountKind, path: string, body: unknown) => app.request(`${baseUrl}${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: baseUrl, 'x-test-client-ip': `192.0.2.${accountKinds.indexOf(kind) + 1}` },
  body: JSON.stringify(body),
});

const createSession = async (kind: AccountKind): Promise<Session> => {
  const email = `registry-${kind}@example.test`;
  const signup = await authRequest(kind, BETTER_AUTH_SIGN_UP_PATH, { name: kind, email, password });
  expect(signup.status).toBe(200);
  const { user: { id } } = z.object({ user: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]+$/u) }) }).parse(await signup.json());
  if (kind !== 'unverified') await database.db.execute(`update "user" set email_verified = true where id = '${id}'`);
  const signin = await authRequest(kind, BETTER_AUTH_PASSWORD_SIGN_IN_PATH, { email, password });
  expect(signin.status).toBe(200);
  const bearer = z.object({ token: z.string().min(1) }).parse(await signin.json()).token;
  const cookie = signin.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
  expect(cookie).toContain('session_token=');
  return { id, bearer, cookie };
};

const listPath = '/api/sign-in-clients';
const rotatePath = (id: string) => `${listPath}/${id}/rotate-secret`;
const disablePath = (id: string) => `${listPath}/${id}/disable`;
const versionInput = { expectedCredentialVersion: 1 };
const operations = () => [
  ['GET', listPath, undefined], ['POST', listPath, browserInput],
  ['POST', rotatePath(pending.client.id), versionInput], ['POST', disablePath(pending.client.id), undefined],
] as const;

const readRegistry = async () => ({
  clients: await database.db.query.signInClients.findMany(),
  events: await database.db.query.signInClientEvents.findMany(),
  reservations: await database.db.query.signInClientHostReservations.findMany(),
});

const scopedKeys: readonly TenantApiKeyScope[] = [
  'enrollment', 'marketing', 'transactional', 'subscriptions:read', 'subscriptions:adopt',
  'import:content', 'import:users', 'report:read',
];

beforeAll(async () => {
  database = await createTestDatabase('together_registry_routes', z.string().url().parse(process.env['DATABASE_URL']));
  tracerProvider.register();
  deps = setup(allowed);
  app = buildApp(deps);
  await database.db.insert(organizations).values({
    id: 'org-registry', slug: 'registry', name: 'Organization', maxWorkspaces: 2, createdAt: now, updatedAt: now,
  });
  await database.db.insert(tenants).values([
    { id: 'acme', slug: 'acme', name: 'Workspace', organizationId: 'org-registry', createdAt: now },
    { id: 'studio', slug: 'studio', name: 'Other workspace', createdAt: now },
  ]);
  for (const kind of accountKinds) sessions.set(kind, await createSession(kind));
  await database.db.insert(tenantAdmins).values([
    { id: 'owner-grant', tenantId: 'acme', userId: session('owner').id, role: 'owner' },
    { id: 'admin-grant', tenantId: 'acme', userId: session('admin').id, role: 'admin' },
    { id: 'foreign-grant', tenantId: 'studio', userId: session('foreign').id, role: 'owner' },
    { id: 'unverified-grant', tenantId: 'acme', userId: session('unverified').id, role: 'owner' },
  ]);
  await database.db.insert(organizationMembers).values({
    id: 'derived-grant', organizationId: 'org-registry', userId: session('derived').id, role: 'owner',
    createdAt: now, createdByUserId: session('owner').id,
  });
  await database.db.insert(members).values({
    id: 'registry-member', tenantId: 'acme', userId: session('member').id, email: 'registry-member@example.test', createdAt: now,
  });

  const created = await request(app, 'POST', listPath, owner(), input);
  expect(created.status).toBe(201);
  expect(created.headers.get('cache-control')).toBe('no-store');
  pending = await data(created, signInClientCredentialSchema);
  expect(pending.client).toMatchObject({ state: 'pending_activation', credentialVersion: 1, redirectUris: input.redirectUris });

  const origin = workspaceOrigin;
  const cookie = session('owner').cookie;
  const started = await request(app, 'POST', API_ROUTES.impersonationStart.path, { cookie, origin }, { memberId: 'registry-member' });
  expect(started.status).toBe(200);
  const viewCookie = started.headers.getSetCookie().find((line) => line.includes('impersonation'))?.split(';')[0];
  impersonation = `${cookie}; ${z.string().min(1).parse(viewCookie)}`;
  const me = await request(app, 'GET', '/api/me', { cookie: impersonation });
  expect(await me.json()).toMatchObject({ data: { impersonation: { subjectMemberId: 'registry-member' } } });

  for (const scope of [undefined, ...scopedKeys]) {
    const response = await request(app, 'POST', API_ROUTES.apiKeysCreate.path, owner(), {
      name: scope ?? 'legacy key', ...(scope === undefined ? {} : { scopes: [scope], expiresAt: '2026-12-02T12:00:00.000Z' }),
    });
    expect(response.status, scope).toBe(200);
    machineCredentials.set(scope ?? 'legacy key', { [API_KEY_HEADER]: (await data(response, apiKeyCreateOutputSchema)).secret });
  }
  for (const mode of ['direct', 'propose']) {
    const response = await request(app, 'POST', API_ROUTES.apiKeysShopManagementCreate.path, owner(), {
      name: `${mode} shop key`, mode, scopes: ['shop:catalog:read'], expiresAt: '2026-12-02T12:00:00.000Z',
    });
    expect(response.status).toBe(200);
    machineCredentials.set(`${mode} shop key`, { [API_KEY_HEADER]: (await data(response, apiKeysShopManagementCreateOutputSchema)).secret });
  }
  machineCredentials.set('operator secret', { [SCHEDULER_OPERATOR_SECRET_HEADER]: operatorSecret });
}, 120_000);

afterAll(async () => {
  await tracerProvider.shutdown();
  await database?.close();
});

describe('Dormant sign-in client HTTP management', () => {
  it.each(['admin', 'member', 'foreign', 'derived', 'unverified'] as const)('refuses all four operations to the %s session', async (kind) => {
    const before = await readRegistry();
    for (const [method, path, body] of operations()) {
      const response = await request(app, method, path, { authorization: `Bearer ${session(kind).bearer}` }, body);
      expect(response.status, `${method} ${path}`).toBe(403);
    }
    expect(await readRegistry()).toEqual(before);
  });

  it('refuses all four operations to an active impersonated browser session', async () => {
    const before = await readRegistry();
    for (const [method, path, body] of operations()) {
      const response = await request(app, method, path, { cookie: impersonation, origin: workspaceOrigin }, body);
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'impersonation_read_only' } });
    }
    expect(await readRegistry()).toEqual(before);
  });

  it('requires a session on all four routes even when a machine credential is sent, including as a bearer', async () => {
    const before = await readRegistry();
    for (const [kind, headers] of machineCredentials) {
      const secret = z.string().parse(Object.values(headers)[0]);
      for (const [method, path, body] of operations()) {
        for (const credential of [headers, { authorization: `Bearer ${secret}` }]) {
          const response = await request(app, method, path, credential, body);
          expect(response.status, `${kind}: ${method} ${path}`).toBe(401);
          expect(await response.text()).not.toContain(secret);
        }
      }
    }
    expect(await readRegistry()).toEqual(before);
  });

  it('classifies the five mounted mutations in the session origin inventory and refuses foreign origins', async () => {
    const before = await readRegistry();
    const activationRoutes = [...Object.values(SIGN_IN_CLIENT_ACTIVATION_ROUTES), ...Object.values(PLATFORM_SIGN_IN_CLIENT_ROUTES)];
    const registered = app.routes.filter(({ path, method }) => path.startsWith(listPath) && method !== 'ALL');
    expect(registered.map(({ method, path }) => `${method} ${path}`).sort()).toEqual([
      'GET /api/sign-in-clients', 'POST /api/sign-in-clients',
      'POST /api/sign-in-clients/:id/activation-check', 'POST /api/sign-in-clients/:id/activation-request',
      'POST /api/sign-in-clients/:id/disable',
      'POST /api/sign-in-clients/:id/rotate-secret',
    ]);
    expect(registered.every((route) => publicRouteManifestEntry(route) === undefined)).toBe(true);
    const metadataCases = [{ origin: 'https://untrusted.example.test' }, {}, { authorization: 'Bearer invalid.signature' }];
    const cookie = session('owner').cookie;
    const expectOriginDenial = async (response: Response, route: string) => {
      expect(response.status, route).toBe(403);
      expect(await response.json(), route).toMatchObject({ error: { message: 'Request origin is not allowed' } });
    };
    for (const [method, path, body] of operations().slice(1)) {
      expect(requestOriginPolicy(method, path)).toBe('session');
      for (const metadata of metadataCases) {
        await expectOriginDenial(await request(app, method, path, { cookie, ...metadata }, body), `${method} ${path}`);
      }
    }

    const oidcSigning = await loadOidcSigningKeys(JSON.stringify([await generateOidcSigningKey()]));
    const enabledApp = buildApp(setup(allowed, { OIDC_PROVIDER: 'enabled', OIDC_SIGNING_KEYS: 'lifecycle-only-fixture' }, oidcSigning));
    for (const route of activationRoutes) {
      const { method } = route;
      const path = route.path.replaceAll(/:[^/]+/g, pending.client.id);
      const label = `${method} ${path}`;
      if (!isSafeMethod(method)) expect(requestOriginPolicy(method, path), label).toBe('session');
      for (const metadata of metadataCases) {
        const headers = { cookie, ...metadata };
        const dormant = await request(app, method, path, headers);
        expect(dormant.status, label).toBe(404);
        expect(await dormant.json(), label).toEqual({ ok: false, error: { code: 'not_found', message: 'OAuth endpoint not found' } });

        const enabled = await request(enabledApp, method, path, headers);
        if (path.startsWith('/api/platform/sign-in-clients/')) {
          expect(enabled.status, label).toBe(404);
          expect(await enabled.json(), label).toEqual({ ok: false, error: { code: 'not_found', message: 'OAuth endpoint not found' } });
        } else if (isSafeMethod(method)) {
          expect(enabled.status, label).toBe(403);
          expect(await enabled.json(), label).toEqual({
            ok: false, error: { code: 'forbidden', message: 'platform:sign-in-client:activate is not permitted' },
          });
        } else {
          await expectOriginDenial(enabled, label);
        }
      }
    }
    expect(await readRegistry()).toEqual(before);
  });

  it('preserves session, impersonation and platform-owner refusals on every issuer-host approval route', async () => {
    const oidcSigning = await loadOidcSigningKeys(JSON.stringify([await generateOidcSigningKey()]));
    const enabled = setup(allowed, { APP_BASE_DOMAIN: undefined, OIDC_PROVIDER: 'enabled', OIDC_SIGNING_KEYS: 'lifecycle-only-fixture' }, oidcSigning);
    const enabledApp = buildApp(enabled);
    const issuerOrigin = new URL(z.string().parse(enabled.oauth2?.issuer)).origin;
    const before = await readRegistry();
    for (const { method, path } of Object.values(PLATFORM_SIGN_IN_CLIENT_ROUTES)) {
      const target = `${issuerOrigin}${path.replace(':id', pending.client.id)}`;
      const call = (credential: Record<string, string>) => enabledApp.request(target, {
        method, headers: { host: new URL(issuerOrigin).host, origin: issuerOrigin, 'x-tenant': 'acme',
          ...credential, 'content-type': 'application/json' },
        ...(method === 'POST' ? { body: JSON.stringify(path.endsWith('/attest-host') ? { reason: 'Hosting provider verified control' } : {}) } : {}),
      });
      const anonymous = await call({});
      expect(anonymous.status, path).toBe(401);
      expect(await anonymous.json(), path).toMatchObject({ error: { code: 'unauthorized' } });
      const workspaceOwner = await call({ authorization: `Bearer ${session('owner').bearer}` });
      expect(workspaceOwner.status, path).toBe(403);
      expect(await workspaceOwner.json(), path).toMatchObject({ error: {
        code: 'forbidden', message: 'platform:sign-in-client:activate is not permitted',
      } });
      const impersonated = await call({ cookie: impersonation });
      expect(impersonated.status, path).toBe(403);
      expect(await impersonated.json(), path).toMatchObject({ error: {
        code: 'impersonation_read_only', message: method === 'GET'
          ? 'platform:sign-in-client:activate is blocked while viewing as a member'
          : 'This action is blocked while viewing as a member',
      } });
    }
    expect(await readRegistry()).toEqual(before);
  });

  it('rejects malformed and extra fields without echoing request material', async () => {
    const marker = 'confidential-field-example';
    const responseChecks = [
      ['GET', `${listPath}?limit=1&limit=2&field=${marker}`, undefined],
      ['GET', `${listPath}?limit=101`, undefined],
      ['POST', listPath, { ...input, [marker]: marker }],
      ['POST', rotatePath(pending.client.id), { expectedCredentialVersion: '1', [marker]: marker }],
      ['POST', disablePath(pending.client.id), { [marker]: marker }],
      ['POST', disablePath(marker), undefined],
    ] as const;
    for (const [method, path, body] of responseChecks) {
      const response = await request(app, method, path, owner(), body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ ok: false, error: { code: 'validation', message: 'Invalid sign-in client request' } });
    }
  });

  it.each([
    ['', 'registry_disabled'],
    ['studio=callback.example.test', 'host_not_preapproved'],
    ['acme=other.example.test', 'host_not_preapproved'],
  ])('gates creation and rotation on the exact configured pairs (%s)', async (hosts, reason) => {
    const restricted = buildApp(setup(hosts));
    const before = await readRegistry();
    for (const [path, body] of [[listPath, input], [rotatePath(pending.client.id), versionInput]] as const) {
      const response = await request(restricted, 'POST', path, owner(), body);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'forbidden', details: { reason } } });
    }
    const listed = await request(restricted, 'GET', listPath, owner());
    expect(listed.status).toBe(200);
    expect((await data(listed, signInClientPageSchema)).clients).toContainEqual(pending.client);
    expect(await readRegistry()).toEqual(before);
  });

  it.each(['application.example.test', 'custom-target.example.test'])(
    'refuses the configured platform host %s even if its pair is approved', async (host) => {
      const configured = buildApp(setup(`acme=${host}`, {
        APP_BASE_URL: 'https://application.example.test:9443',
        APP_CUSTOM_DOMAIN_TARGET: 'CUSTOM-TARGET.EXAMPLE.TEST.',
      }));
      const before = await readRegistry();
      const response = await request(configured, 'POST', listPath, owner(), {
        name: 'Deployment hostname fixture', redirectUris: [`https://${host}/return`],
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: 'conflict', details: { reason: 'host_unavailable' } } });
      expect(await readRegistry()).toEqual(before);
    },
  );

  it('allows a same-origin browser to issue and rotate once, keeping raw secrets out of reads and refusals', async () => {
    spanExporter.reset();
    const spies = (['log', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined));
    const generateSecret = vi.spyOn(deps.signInClientCrypto, 'generateSecret');
    const hash = vi.spyOn(deps.signInClientCrypto, 'hash');
    try {
      const headers = { cookie: session('owner').cookie, origin: workspaceOrigin, 'sec-fetch-site': 'same-origin' };
      const created = await request(app, 'POST', listPath, headers, browserInput);
      expect(created.status).toBe(201);
      expect(created.headers.get('cache-control')).toBe('no-store');
      const { client, secret } = await data(created, signInClientCredentialSchema);
      const rotated = await request(app, 'POST', rotatePath(client.id), headers, versionInput);
      expect(rotated.status).toBe(200);
      expect(rotated.headers.get('cache-control')).toBe('no-store');
      const replacement = await data(rotated, signInClientCredentialSchema);
      expect(replacement.secret).not.toBe(secret);
      expect(replacement.client.credentialVersion).toBe(2);
      const refused = await request(app, 'POST', rotatePath(client.id), headers, versionInput);
      expect(refused.status).toBe(409);
      const errorText = await refused.text();
      expect(errorText).toContain('credential_version_changed');
      const list = await request(app, 'GET', `${listPath}?limit=1`, owner());
      const raw = await list.text();
      const page = z.object({ data: signInClientPageSchema }).parse(JSON.parse(raw)).data;
      expect(page.clients).toHaveLength(1);
      expect(page.nextCursor).toBe(page.clients[0]?.id);
      expect([pending.client.id, client.id]).toContain(page.nextCursor);
      const secondClient = page.nextCursor === client.id ? pending.client : replacement.client;
      const next = await request(app, 'GET', `${listPath}?limit=1&cursor=${page.nextCursor ?? ''}`, owner());
      expect(await data(next, signInClientPageSchema)).toEqual({ clients: [secondClient], nextCursor: null });
      await tracerProvider.forceFlush();
      const spans = spanExporter.getFinishedSpans();
      expect(spans.some((span) => span.attributes['http.route'] === listPath)).toBe(true);
      const observed = JSON.stringify({
        logs: spies.flatMap((spy) => spy.mock.calls),
        spans: spans.map(({ attributes, events, name, status }) => ({ attributes, events, name, status })),
      });
      const plaintexts = generateSecret.mock.results.map(({ value }) => z.string().min(1).parse(value));
      expect(plaintexts).toHaveLength(3);
      expect(plaintexts[0] === secret && plaintexts[1] === replacement.secret).toBe(true);
      expect(hash.mock.calls).toHaveLength(plaintexts.length);
      expect(hash.mock.calls.every(([plaintext], index) => plaintext === plaintexts[index])).toBe(true);
      const digests = hash.mock.results.map(({ value }) => z.string().min(1).parse(value));
      const stored = JSON.stringify(await readRegistry());
      for (const [index, credential] of [...plaintexts, ...digests].entries()) {
        expect(observed.includes(credential), `telemetry contains credential material ${index}`).toBe(false);
        expect(errorText.includes(credential), `refusal contains credential material ${index}`).toBe(false);
      }
      for (const plaintext of plaintexts) {
        expect(raw.includes(plaintext)).toBe(false);
        expect(stored.includes(plaintext)).toBe(false);
      }
    } finally {
      generateSecret.mockRestore();
      hash.mockRestore();
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('serves all four operations to a verified CLI bearer without browser origin metadata', async () => {
    const headers = owner();
    const created = await request(app, 'POST', listPath, headers, {
      name: 'CLI client', redirectUris: ['https://typed.example.test/return'],
    });
    expect(created.status).toBe(201);
    const issued = await data(created, signInClientCredentialSchema);
    const id = issued.client.id;
    const listed = await request(app, 'GET', `${listPath}?limit=100`, headers);
    expect((await data(listed, signInClientPageSchema)).clients).toContainEqual(issued.client);
    const rotated = await request(app, 'POST', rotatePath(id), headers, versionInput);
    expect((await data(rotated, signInClientCredentialSchema)).client).toMatchObject({ id, credentialVersion: 2 });
    const disabled = await request(app, 'POST', disablePath(id), headers);
    expect((await data(disabled, signInClientDisableOutputSchema)).client).toMatchObject({ id, state: 'retired' });
  });

  it('refuses the issued credential on the registry and existing key routes', async () => {
    const headers = { [API_KEY_HEADER]: pending.secret };
    const routes = [
      ['GET', listPath, undefined],
      ['GET', SHOP_CATALOG_ROUTES.listProducts.path, undefined],
      ['POST', API_ROUTES.m2mEnroll.path, {}],
    ] as const;
    for (const [method, path, body] of routes) {
      const response = await request(app, method, path, headers, body);
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain(pending.secret);
    }
    const shop = machineCredentials.get('direct shop key') ?? {};
    expect((await request(app, 'GET', SHOP_CATALOG_ROUTES.listProducts.path, shop)).status).toBe(200);
    const legacy = machineCredentials.get('legacy key') ?? {};
    expect((await request(app, 'POST', API_ROUTES.m2mEnroll.path, legacy, {})).status).toBe(400);
  });

  it('registers only the existing authentication routes under the authentication prefix', () => {
    const authPrefix = BETTER_AUTH_API_PATH_PATTERN.slice(0, -1);
    const authRoutes = app.routes.filter(({ path }) => path.startsWith(authPrefix))
      .map(({ method, path }) => `${method} ${path}`).sort();
    expect(authRoutes).toEqual([
      `GET ${BETTER_AUTH_API_PATH_PATTERN}`,
      `POST ${BETTER_AUTH_API_PATH_PATTERN}`,
      `POST ${BETTER_AUTH_PASSWORD_RESET_PATH}`,
      `POST ${BETTER_AUTH_EMAIL_VERIFICATION_PATH}`,
      `POST ${BETTER_AUTH_MAGIC_LINK_PATH}`,
      `POST ${BETTER_AUTH_SIGN_UP_PATH}`,
    ]);
  });

  it('still permits terminal disable while empty and returns the same scrubbed record on repeat', async () => {
    const disabledApp = buildApp(setup());
    const headers = { cookie: session('owner').cookie, origin: workspaceOrigin };
    const disable = () => request(disabledApp, 'POST', disablePath(pending.client.id), headers);
    const response = await disable();
    expect(response.status).toBe(200);
    const retired = await data(response, signInClientDisableOutputSchema);
    expect(retired.client).toMatchObject({ state: 'retired', name: null, redirectUris: [], secretExpiresAt: null, credentialVersion: 2 });
    expect(await data(await disable(), signInClientDisableOutputSchema)).toEqual(retired);
    const reused = await request(app, 'POST', listPath, owner(), input);
    expect(reused.status).toBe(409);
    expect(await reused.json()).toMatchObject({ error: { details: { reason: 'host_unavailable' } } });
  });
});
