import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { describe, expect, it, vi } from 'vitest';

import { BETTER_AUTH_API_PATH_PATTERN, BETTER_AUTH_PASSWORD_SIGN_IN_PATH, BETTER_AUTH_SESSION_PATH } from '#adapters/auth/create-auth.js';
import { API_ROUTES } from '#core/contract/index.js';
import { OAUTH2_ROUTES } from '#core/contract/oauth2.js';
import { CHECKOUT_TEST_MARKER_COOKIE_NAMES, type Tenant, type TenantDomain } from '#core/domain/index.js';
import type { SurfaceAssignment } from '#core/domain/surface-domain.js';
import { invalidateSurfaceOrigins } from '#core/server/index.js';
import { createInMemorySurfaceAssignmentRepository } from '#core/server/testing/surface-assignment-fakes.js';
import { tenantDomainFixture, tenantDomainRepositoryStub } from '#core/server/testing/tenant-domain-fakes.js';

import type { AppVars } from './app-vars.js';
import { hostAudience, hostClassGuard, type HostClassDeps } from './host-class-guard.js';
import { assertRouteHostClassCoverage, ROUTE_HOST_CLASSES, routeHostClass } from './route-host-class.js';

const acme: Tenant = { id: 'acme', slug: 'acme', name: 'Acme', status: 'active', plan: 'hosted', contentVersion: 1 };
const verified = (id: string, domain: string): TenantDomain => tenantDomainFixture({ id, tenantId: acme.id, domain, verified: true });
const domains = [
  verified('d-main', 'example.net'),
  verified('d-studio', 'studio.example.net'),
  verified('d-shop', 'shop.example.net'),
  verified('d-pay', 'pay.example.net'),
];
const assignments: SurfaceAssignment[] = [
  { role: 'main', domainId: 'd-main' },
  { role: 'storefront', domainId: 'd-shop' },
  { role: 'checkout', domainId: 'd-pay' },
];

const fixture = (input: { rows?: TenantDomain[]; assigned?: SurfaceAssignment[]; now?: () => string } = {}) => {
  const rows = input.rows ?? domains;
  const store = new Map([[acme.id, input.assigned ?? assignments]]);
  const tenantDomains = tenantDomainRepositoryStub({
    findByDomain: async (host) => rows.find((row) => row.domain === host && row.verified) ?? null,
    findAnyByDomain: async (host) => rows.find((row) => row.domain === host) ?? null,
    listByTenant: async (tenantId) => rows.filter((row) => row.tenantId === tenantId),
  });
  const deps: HostClassDeps = {
    tenantDomains,
    tenants: {
      findById: async (id) => (id === acme.id ? acme : null),
      findBySlug: async (slug) => (slug === acme.slug ? acme : null),
      findSole: async () => acme,
    },
    baseDomain: 'together.test',
    platformHost: 'start.together.test',
    singleTenantMode: false,
    surfaceOrigins: {
      appBaseUrl: 'https://start.together.test',
      baseDomain: 'together.test',
      singleTenantMode: false,
      tenantDomains,
      surfaceAssignments: createInMemorySurfaceAssignmentRepository(rows, store),
      ...(input.now === undefined ? {} : { clock: { nowIso: input.now } }),
    },
  };
  return { deps, store };
};

const harness = (deps: HostClassDeps) => {
  const app = new Hono<AppVars>();
  const seen = vi.fn<(credentials: Record<string, string | null>) => void>();
  app.use('/api/*', hostClassGuard(deps, (c) => c.json({ ok: false, error: { code: 'not_found', message: 'unknown' } }, 404)));
  app.onError((_error, c) => c.json({ ok: false }, 500));
  app.all('/api/*', (c) => {
    seen({
      cookie: c.req.header('cookie') ?? null,
      authorization: c.req.header('authorization') ?? null,
      apiKey: c.req.header('x-api-key') ?? null,
    });
    c.header('set-cookie', 'session=refreshed; Path=/; HttpOnly');
    c.header('set-auth-token', 'refreshed');
    if (c.req.query('marker') === '1') c.header('set-cookie', '__Host-together_checkout_test=sealed; Path=/; HttpOnly; Secure; SameSite=Strict', { append: true });
    if (c.req.query('fail') === '1') throw new Error('handler failure');
    return c.json({ ok: true });
  });
  const send = (host: string, path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
    app.request(`https://${host}${path}`, { method: init.method ?? 'GET', headers: { host, ...init.headers } });
  return { send, seen };
};

const cookieReaderHarness = (deps: HostClassDeps) => {
  const app = new Hono<AppVars>();
  const read = vi.fn<(cookies: Record<string, string | undefined>) => void>();
  app.use('/api/*', hostClassGuard(deps, (c) => c.json({ ok: false }, 404)));
  app.all('/api/*', (c) => {
    read(Object.fromEntries(['together.session_token', 'together_checkout_test_other', ...CHECKOUT_TEST_MARKER_COOKIE_NAMES].map((name) => [name, getCookie(c, name)])));
    return c.json({ ok: true });
  });
  const send = (host: string, path: string, cookie: string) => app.request(`https://${host}${path}`, { headers: { host, cookie } });
  return { send, read };
};

const withFailingLookup = (deps: HostClassDeps): HostClassDeps => ({
  ...deps,
  surfaceOrigins: { ...deps.surfaceOrigins, surfaceAssignments: { listByTenant: async () => { throw new Error('database down'); } } },
});

const browserCredentials = {
  cookie: 'together.session_token=signed; __Host-together_impersonation=token; together_stripe_test=1',
  authorization: 'Bearer session-token',
};

describe('host audience', () => {
  it.each([
    { host: 'start.together.test', account: true, checkout: true },
    { host: 'acme.together.test', account: true, checkout: true },
    { host: 'example.net', account: true, checkout: false },
    { host: 'studio.example.net', account: true, checkout: false },
    { host: 'shop.example.net', account: false, checkout: false },
    { host: 'pay.example.net', account: false, checkout: true },
    { host: 'unknown.example.org', account: true, checkout: true },
  ])('derives $host from the Host header', async ({ host, account, checkout }) => {
    expect(await hostAudience(host, null, fixture().deps)).toEqual({ account, checkout });
  });

  it('serves every surface on every host of a workspace without assignments', async () => {
    const { deps } = fixture({ assigned: [] });
    for (const host of ['example.net', 'shop.example.net', 'pay.example.net', 'acme.together.test']) {
      expect(await hostAudience(host, null, deps)).toEqual({ account: true, checkout: true });
    }
  });

  it('treats an unverified domain like an unknown host, which tenant resolution refuses', async () => {
    const { deps } = fixture({ rows: [...domains, tenantDomainFixture({ id: 'd-pending', tenantId: acme.id, domain: 'pending.example.net' })] });
    expect(await hostAudience('pending.example.net', null, deps)).toEqual({ account: true, checkout: true });
  });
});

const betterAuthPath = (rest: string) => BETTER_AUTH_API_PATH_PATTERN.replaceAll('*', rest);

describe('host class guard', () => {
  it('answers account routes and auth routes on a public host with the unknown-route answer', async () => {
    const { send, seen } = harness(fixture().deps);
    for (const path of ['/api/me', BETTER_AUTH_SESSION_PATH, BETTER_AUTH_PASSWORD_SIGN_IN_PATH, betterAuthPath('anything-new'), API_ROUTES.authConfig.path]) {
      const response = await send('shop.example.net', path, { headers: browserCredentials });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ ok: false, error: { code: 'not_found', message: 'unknown' } });
    }
    expect(seen).not.toHaveBeenCalled();
  });

  it('answers a request without a declared host class as an account route on a public host', async () => {
    const { send, seen } = harness(fixture().deps);
    const path = API_ROUTES.getPublicSalesLink.path.replace(':slug', '');
    expect(routeHostClass('GET', path)).toBeUndefined();
    const response = await send('shop.example.net', path, { headers: browserCredentials });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ ok: false, error: { code: 'not_found', message: 'unknown' } });
    expect(seen).not.toHaveBeenCalled();
    expect((await send('studio.example.net', path)).status).toBe(200);
  });

  it('answers the sign-in provider routes on account hosts and the unknown-route answer on public hosts', async () => {
    const { send, seen } = harness(fixture().deps);
    for (const route of Object.values(OAUTH2_ROUTES)) {
      seen.mockClear();
      const path = route.path.replace(':id', 'request-1');
      expect(routeHostClass(route.method, path)).toBe('account');
      for (const host of ['shop.example.net', 'pay.example.net']) {
        const response = await send(host, path, { method: route.method, headers: browserCredentials });
        expect({ path, host, status: response.status, body: await response.json() })
          .toEqual({ path, host, status: 404, body: { ok: false, error: { code: 'not_found', message: 'unknown' } } });
      }
      expect(seen).not.toHaveBeenCalled();
      for (const host of ['start.together.test', 'studio.example.net']) {
        expect({ path, host, status: (await send(host, path, { method: route.method })).status }).toEqual({ path, host, status: 200 });
      }
    }
  });

  it('lets account routes through on account hosts with every credential intact', async () => {
    const { send, seen } = harness(fixture().deps);
    for (const host of ['studio.example.net', 'example.net', 'acme.together.test', 'start.together.test']) {
      const response = await send(host, '/api/me', { headers: browserCredentials });
      expect(response.status).toBe(200);
      expect(response.headers.get('set-cookie')).toContain('session=refreshed');
    }
    expect(seen).toHaveBeenCalledTimes(4);
    expect(seen).toHaveBeenLastCalledWith({ ...browserCredentials, apiKey: null });
  });

  it.each([
    API_ROUTES.checkoutSession,
    API_ROUTES.submitSurvey,
    API_ROUTES.accountEmailChangeConfirm,
  ])('runs the optional-session route $method $path as anonymous on a public host', async (route) => {
    const { send, seen } = harness(fixture().deps);
    const path = route.path.replaceAll(/:[^/]+/gu, 'value');
    const response = await send('shop.example.net', path, { method: route.method, headers: browserCredentials });

    expect(response.status).toBe(200);
    expect(seen).toHaveBeenCalledWith({ cookie: null, authorization: null, apiKey: null });
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('set-auth-token')).toBeNull();
  });

  it('keeps machine keys and drops browser credentials on public hosts', async () => {
    const { send, seen } = harness(fixture().deps);
    await send('shop.example.net', API_ROUTES.m2mEntitlementCheck.path, {
      method: API_ROUTES.m2mEntitlementCheck.method,
      headers: { ...browserCredentials, 'x-api-key': 'machine-key' },
    });
    expect(seen).toHaveBeenCalledWith({ cookie: null, authorization: null, apiKey: 'machine-key' });
  });

  it('keeps the operator and scheduler secret on platform routes and drops the cookie', async () => {
    const { send, seen } = harness(fixture().deps);
    const response = await send('shop.example.net', API_ROUTES.marketingTick.path, {
      method: API_ROUTES.marketingTick.method,
      headers: { cookie: browserCredentials.cookie, authorization: 'Bearer scheduler-secret' },
    });
    expect(response.status).toBe(200);
    expect(seen).toHaveBeenCalledWith({ cookie: null, authorization: 'Bearer scheduler-secret', apiKey: null });
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('strips session headers from an error answer on a public host', async () => {
    const { send } = harness(fixture().deps);
    const response = await send('shop.example.net', `${API_ROUTES.publicOffer.path}?fail=1`, { headers: browserCredentials });
    expect(response.status).toBe(500);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('set-auth-token')).toBeNull();
  });

  it('passes only the checkout test-mode marker through on a host that serves Checkout', async () => {
    const { send, seen } = harness(fixture().deps);
    const cookie = `${browserCredentials.cookie}; __Host-together_checkout_test=sealed; together_checkout_test=dev`;
    const path = `${API_ROUTES.checkoutTestTokenRedeem.path}?marker=1`;
    const response = await send('pay.example.net', path, { method: 'POST', headers: { ...browserCredentials, cookie } });

    expect(response.status).toBe(200);
    expect(seen).toHaveBeenCalledWith({ cookie: '__Host-together_checkout_test=sealed; together_checkout_test=dev', authorization: null, apiKey: null });
    expect(response.headers.getSetCookie()).toEqual(['__Host-together_checkout_test=sealed; Path=/; HttpOnly; Secure; SameSite=Strict']);
    expect(response.headers.get('set-auth-token')).toBeNull();
  });

  it('drops the checkout test-mode marker on a public host that does not serve Checkout', async () => {
    const { send, seen } = harness(fixture().deps);
    const cookie = `${browserCredentials.cookie}; __Host-together_checkout_test=sealed`;
    const response = await send('shop.example.net', `${API_ROUTES.publicPaymentConfig.path}?marker=1`, { headers: { cookie } });

    expect(seen).toHaveBeenCalledWith({ cookie: null, authorization: null, apiKey: null });
    expect(response.headers.get('set-cookie')).toBeNull();
    expect((await send('shop.example.net', API_ROUTES.checkoutTestTokenRedeem.path, { method: 'POST', headers: { cookie } })).status).toBe(404);
  });

  it('drops only the checkout test-mode marker from the request on an account host that does not serve Checkout', async () => {
    const { send, seen } = harness(fixture().deps);
    const cookie = `${browserCredentials.cookie}; __Host-together_checkout_test=sealed; together_checkout_test=dev`;
    for (const path of ['/api/me', API_ROUTES.health.path]) {
      seen.mockClear();
      expect((await send('studio.example.net', path, { headers: { ...browserCredentials, cookie } })).status).toBe(200);
      expect(seen).toHaveBeenCalledWith({ ...browserCredentials, apiKey: null });
    }
  });

  it('drops only the checkout test-mode marker from the response on an account host that does not serve Checkout', async () => {
    const { send } = harness(fixture().deps);
    for (const init of [{ path: '/api/me', headers: browserCredentials }, { path: API_ROUTES.health.path, headers: browserCredentials }, { path: API_ROUTES.health.path, headers: {} }]) {
      const response = await send('studio.example.net', `${init.path}?marker=1`, { headers: init.headers });
      expect(response.headers.getSetCookie()).toEqual(['session=refreshed; Path=/; HttpOnly']);
      expect(response.headers.get('set-auth-token')).toBe('refreshed');
    }
  });

  it.each(['__Host-together_checkout_test =M', '__Host-together_checkout_test\t=M', ' __Host-together_checkout_test=M', 'together_checkout_test \t =M'])(
    'drops the checkout test-mode marker spelled %j that the cookie reader returns on an account host that does not serve Checkout',
    async (marker) => {
      const { send, read } = cookieReaderHarness(fixture().deps);
      for (const path of ['/api/me', API_ROUTES.health.path]) {
        read.mockClear();
        expect((await send('studio.example.net', path, `together.session_token=signed;${marker}; together_checkout_test_other=K`)).status).toBe(200);
        expect(read).toHaveBeenCalledWith({
          'together.session_token': 'signed',
          together_checkout_test_other: 'K',
          '__Host-together_checkout_test': undefined,
          together_checkout_test: undefined,
        });
      }
    },
  );

  it.each([
    { cookie: 'a=1\u00a0; together_checkout_test=M', a: undefined },
    { cookie: 'a=X\u00a0; a=Y; together_checkout_test=M', a: 'Y' },
  ])('removes only the marker from the cookie header $cookie and keeps how every other cookie reads', async ({ cookie, a }) => {
    const app = new Hono<AppVars>();
    const read = vi.fn<(cookies: Record<string, string | undefined>) => void>();
    app.use('/api/*', hostClassGuard(fixture().deps, (c) => c.json({ ok: false }, 404)));
    app.all('/api/*', (c) => {
      read({ a: getCookie(c, 'a'), together_checkout_test: getCookie(c, 'together_checkout_test') });
      return c.json({ ok: true });
    });
    for (const path of ['/api/me', API_ROUTES.health.path]) {
      read.mockClear();
      await app.request(`https://studio.example.net${path}`, { headers: { host: 'studio.example.net', cookie } });
      expect(read).toHaveBeenCalledWith({ a, together_checkout_test: undefined });
    }
  });

  it.each([
    { cookie: 'together_checkout_test=X\u00a0' },
    { cookie: 'session=S; together_checkout_test=X\u00a0' },
    { cookie: 'together_checkout_test=X\u00a0; together_checkout_test=Y' },
  ])('passes the marker through from the cookie header $cookie so the cookie reader returns what it returns from the original header on a public host that serves Checkout', async ({ cookie }) => {
    const readMarker = (app: Hono<AppVars>, read: (marker: string | undefined) => void) =>
      app.all('/api/*', (c) => {
        read(getCookie(c, 'together_checkout_test'));
        return c.json({ ok: true });
      });
    const original = vi.fn<(marker: string | undefined) => void>();
    const guarded = vi.fn<(marker: string | undefined) => void>();
    const reference = readMarker(new Hono<AppVars>(), original);
    const app = new Hono<AppVars>();
    app.use('/api/*', hostClassGuard(fixture().deps, (c) => c.json({ ok: false }, 404)));
    readMarker(app, guarded);
    for (const route of [{ path: API_ROUTES.health.path, method: 'GET' }, { path: API_ROUTES.checkoutTestTokenRedeem.path, method: 'POST' }]) {
      original.mockClear();
      guarded.mockClear();
      const init = { method: route.method, headers: { host: 'pay.example.net', cookie } };
      await reference.request(`https://pay.example.net${route.path}`, init);
      expect((await app.request(`https://pay.example.net${route.path}`, init)).status).toBe(200);
      expect(original).toHaveBeenCalledOnce();
      expect(guarded).toHaveBeenCalledWith(original.mock.calls[0]?.[0]);
    }
  });

  it('leaves a request cookie header and a response without a marker untouched on an account host that does not serve Checkout', async () => {
    const app = new Hono<AppVars>();
    const seen = vi.fn<(cookie: string | null) => void>();
    const answers: Response[] = [];
    app.use('/api/*', hostClassGuard(fixture().deps, (c) => c.json({ ok: false }, 404)));
    app.all('/api/*', (c) => {
      seen(c.req.header('cookie') ?? null);
      const answer = new Response('{}', { headers: { 'set-cookie': 'session=refreshed; Path=/; HttpOnly', 'set-auth-token': 'refreshed' } });
      answers.push(answer);
      return answer;
    });
    for (const cookie of ['a=1;b=2', 'a=1; b=2;', 'a=1 ;\tb=2']) {
      for (const path of ['/api/me', API_ROUTES.health.path]) {
        seen.mockClear();
        const response = await app.request(`https://studio.example.net${path}`, { headers: { host: 'studio.example.net', cookie } });
        expect(seen).toHaveBeenCalledWith(cookie);
        expect(response).toBe(answers.at(-1));
      }
    }
  });

  it('keeps the checkout test-mode marker in both directions on an account host that also serves Checkout', async () => {
    const { deps } = fixture({ assigned: [{ role: 'main', domainId: 'd-main' }, { role: 'storefront', domainId: 'd-shop' }] });
    expect(await hostAudience('example.net', null, deps)).toEqual({ account: true, checkout: true });
    const { send, seen } = harness(deps);
    const cookie = `${browserCredentials.cookie}; __Host-together_checkout_test=sealed`;
    for (const path of ['/api/me', API_ROUTES.health.path]) {
      seen.mockClear();
      const response = await send('example.net', `${path}?marker=1`, { headers: { ...browserCredentials, cookie } });
      expect(seen).toHaveBeenCalledWith({ ...browserCredentials, cookie, apiKey: null });
      expect(response.headers.getSetCookie()).toEqual([
        'session=refreshed; Path=/; HttpOnly',
        '__Host-together_checkout_test=sealed; Path=/; HttpOnly; Secure; SameSite=Strict',
      ]);
    }
  });

  it('answers checkout routes only on hosts that serve Checkout', async () => {
    const { send } = harness(fixture().deps);
    const path = API_ROUTES.directSalesLinkCheckout.path.replace(':slug', 'offer');
    const answers = async (host: string) => (await send(host, path, { method: 'POST' })).status;
    expect(await answers('pay.example.net')).toBe(200);
    expect(await answers('acme.together.test')).toBe(200);
    expect(await answers('shop.example.net')).toBe(404);
    expect(await answers('studio.example.net')).toBe(404);
  });

  it.each([
    { 'x-tenant': 'acme' },
    { 'x-forwarded-host': 'studio.example.net' },
    { 'x-forwarded-host': 'acme.together.test', forwarded: 'host=acme.together.test' },
  ])('ignores client headers %o that name an account host', async (spoof) => {
    const { send } = harness(fixture().deps);
    const response = await send('shop.example.net', '/api/me', { headers: { ...browserCredentials, ...spoof } });
    expect(response.status).toBe(404);
  });

  it('never answers an account route when the surface lookup fails, and keeps public routes answering', async () => {
    const { send, seen } = harness(withFailingLookup(fixture().deps));

    expect((await send('studio.example.net', '/api/me', { headers: browserCredentials })).status).toBe(500);
    expect((await send('pay.example.net', API_ROUTES.directSalesLinkCheckout.path.replace(':slug', 'offer'), { method: 'POST' })).status).toBe(500);
    const health = await send('studio.example.net', API_ROUTES.health.path, { headers: browserCredentials });
    expect(health.status).toBe(200);
    expect(health.headers.get('set-cookie')).toBeNull();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledWith({ cookie: null, authorization: null, apiKey: null });
  });

  it('removes the credential headers an any route sets without request credentials on a public host or a failed lookup, and keeps them on an account host', async () => {
    const { deps } = fixture();
    const refreshed = async (guardDeps: HostClassDeps, host: string) => {
      const response = await harness(guardDeps).send(host, API_ROUTES.health.path);
      return { status: response.status, cookie: response.headers.get('set-cookie'), token: response.headers.get('set-auth-token') };
    };

    expect(await refreshed(deps, 'shop.example.net')).toEqual({ status: 200, cookie: null, token: null });
    expect(await refreshed(withFailingLookup(deps), 'studio.example.net')).toEqual({ status: 200, cookie: null, token: null });
    expect(await refreshed(deps, 'studio.example.net')).toEqual({ status: 200, cookie: 'session=refreshed; Path=/; HttpOnly', token: 'refreshed' });
  });

  it('removes a lone Authorization header before an any route on a public host', async () => {
    const { send, seen } = harness(fixture().deps);
    expect((await send('shop.example.net', API_ROUTES.health.path, { headers: { authorization: browserCredentials.authorization } })).status).toBe(200);
    expect(seen).toHaveBeenCalledWith({ cookie: null, authorization: null, apiKey: null });
  });

  it('keeps a cached host class for at most 60 seconds unless the change invalidates it', async () => {
    let now = Date.parse('2026-12-01T00:00:00.000Z');
    const { deps, store } = fixture({ now: () => new Date(now).toISOString() });
    const { send } = harness(deps);
    const me = async () => (await send('shop.example.net', '/api/me')).status;

    expect(await me()).toBe(404);
    store.set(acme.id, []);
    now += 59_000;
    expect(await me()).toBe(404);
    now += 2_000;
    expect(await me()).toBe(200);

    store.set(acme.id, assignments);
    expect(await me()).toBe(200);
    invalidateSurfaceOrigins(acme.id, deps.surfaceOrigins);
    expect(await me()).toBe(404);
  });

  it('treats a newly verified domain missing from a cached host list as public until the cache refreshes', async () => {
    let now = Date.parse('2026-12-01T00:00:00.000Z');
    const rows = [...domains];
    const { deps } = fixture({ rows, now: () => new Date(now).toISOString() });
    const { send } = harness(deps);

    expect((await send('example.net', '/api/me')).status).toBe(200);
    rows.push(verified('d-new', 'new.example.net'));
    expect((await send('new.example.net', '/api/me')).status).toBe(404);
    now += 61_000;
    expect((await send('new.example.net', '/api/me')).status).toBe(200);
  });

  it.each([
    { surface: 'an account host', assigned: assignments, status: 200 },
    {
      surface: 'a public host',
      assigned: [...assignments.filter(({ role }) => role !== 'storefront'), { role: 'storefront', domainId: 'd-new' } satisfies SurfaceAssignment],
      status: 404,
    },
  ])('answers sign-in on a domain verified as $surface in the committing process with $status', async ({ assigned, status }) => {
    const rows = [...domains];
    const { deps, store } = fixture({ rows });
    const { send } = harness(deps);

    expect((await send('example.net', '/api/me')).status).toBe(200);
    rows.push(verified('d-new', 'new.example.net'));
    store.set(acme.id, assigned);
    invalidateSurfaceOrigins(acme.id, deps.surfaceOrigins);
    expect((await send('new.example.net', BETTER_AUTH_PASSWORD_SIGN_IN_PATH, { method: 'POST' })).status).toBe(status);
  });

  it('serves a freshly verified domain at once in a process without a cache entry, and not in one whose entry predates the verification', async () => {
    const rows = [...domains];
    const warm = harness(fixture({ rows }).deps);
    expect((await warm.send('example.net', '/api/me')).status).toBe(200);

    rows.push(verified('d-new', 'new.example.net'));
    const cold = harness(fixture({ rows }).deps);
    const signIn = (server: ReturnType<typeof harness>) =>
      server.send('new.example.net', BETTER_AUTH_PASSWORD_SIGN_IN_PATH, { method: 'POST' });

    expect((await signIn(cold)).status).toBe(200);
    expect((await signIn(warm)).status).toBe(404);
  });
});

describe('route host class coverage', () => {
  it('stops start-up when an API route has no host class', () => {
    const declared = [API_ROUTES.me, API_ROUTES.health];
    expect(() => assertRouteHostClassCoverage([API_ROUTES.me, API_ROUTES.health], { declared, mounts: [] })).not.toThrow();
    expect(() => assertRouteHostClassCoverage([API_ROUTES.me, API_ROUTES.health, { method: 'GET', path: '/api/public/new-read' }], { declared, mounts: [] }))
      .toThrow('API routes missing host class: GET /api/public/new-read');
  });

  it('stops start-up when a host class is declared for a route that is not registered', () => {
    const declared = [API_ROUTES.me, API_ROUTES.health, API_ROUTES.authConfig, { method: 'GET', path: '/api/public/removed-read' }];
    expect(() => assertRouteHostClassCoverage([API_ROUTES.me, API_ROUTES.health], { declared, mounts: [] }))
      .toThrow(`Host classes declared for unregistered API routes: ${API_ROUTES.authConfig.method} ${API_ROUTES.authConfig.path}, GET /api/public/removed-read`);
  });

  it('accepts a declared route that the composition registers only when it is enabled', () => {
    const declared = [API_ROUTES.me, API_ROUTES.devGrant];
    expect(() => assertRouteHostClassCoverage([API_ROUTES.me], { declared, optional: [API_ROUTES.devGrant], mounts: [] })).not.toThrow();
    expect(() => assertRouteHostClassCoverage([API_ROUTES.me], { declared, optional: [], mounts: [] }))
      .toThrow(`Host classes declared for unregistered API routes: ${API_ROUTES.devGrant.method} ${API_ROUTES.devGrant.path}`);
    expect(() => assertRouteHostClassCoverage([API_ROUTES.me, API_ROUTES.health])).toThrow('Host classes declared for unregistered API routes: ');
  });

  it('stops start-up when an all-method API registration is not a named mount', () => {
    const declared = [API_ROUTES.me];
    const mount = { method: 'ALL', path: '/api/*' };
    expect(() => assertRouteHostClassCoverage([API_ROUTES.me, mount], { declared, mounts: ['/api/*'] })).not.toThrow();
    expect(() => assertRouteHostClassCoverage([API_ROUTES.me, mount, { method: 'ALL', path: '/api/public/new-endpoint' }], { declared, mounts: ['/api/*'] }))
      .toThrow('All-method API registrations outside the named mounts: ALL /api/public/new-endpoint');
    expect(() => assertRouteHostClassCoverage([API_ROUTES.me, { method: 'ALL', path: '/*' }], { declared, mounts: [] })).not.toThrow();
  });

  it('stops start-up when a named all-method mount is not registered', () => {
    expect(() => assertRouteHostClassCoverage([API_ROUTES.me], { declared: [API_ROUTES.me], mounts: ['/api/*'] }))
      .toThrow('Named all-method API mounts that are not registered: /api/*');
  });

  it('declares every route under the sign-in path prefix as account', () => {
    const signInDeclarations = ROUTE_HOST_CLASSES.filter((entry) => entry.path.startsWith(betterAuthPath('')));
    expect(signInDeclarations.length).toBeGreaterThan(0);
    expect(signInDeclarations.filter((entry) => entry.hostClass !== 'account')).toEqual([]);
  });

  it('classifies an unregistered auth path as an account route', () => {
    expect(routeHostClass('POST', betterAuthPath('sign-in/passkey'))).toBe('account');
    expect(routeHostClass('GET', '/api/public/new-read')).toBeUndefined();
  });
});
