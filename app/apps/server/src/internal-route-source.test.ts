import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { createDeps } from './composition.js';
import { envSchema } from './env.js';
import { INTERNAL_ROUTE_PATTERN, selectInternalRoutesProxyHeader, unproxiedInternalRoutes } from './internal-route-source.js';
import { SELF_AUTHENTICATING_ROUTE_MANIFEST } from './self-authenticating-route-manifest.js';

const OPERATOR_MECHANISMS = new Set([
  'Operator secret',
  'Scheduler operator secret',
  'E-mail dispatch secret',
  'Secret fingerprint read secret',
]);

describe('operator routes', () => {
  it('all live under the internal prefix the source guard covers', () => {
    const operatorRoutes = SELF_AUTHENTICATING_ROUTE_MANIFEST.filter((entry) => OPERATOR_MECHANISMS.has(entry.mechanism));
    expect(operatorRoutes.length).toBeGreaterThan(0);
    for (const entry of operatorRoutes) {
      expect(entry.path.startsWith(INTERNAL_ROUTE_PATTERN.slice(0, -1)), entry.path).toBe(true);
    }
  });
});

describe('selectInternalRoutesProxyHeader', () => {
  it('guards nothing by default', () => {
    expect(selectInternalRoutesProxyHeader(envSchema.parse({ AUTH_TRUSTED_PROXY_HEADER: 'x-forwarded-for' }))).toBeNull();
  });

  it('guards on the trusted proxy header when internal routes are unproxied-only', () => {
    expect(selectInternalRoutesProxyHeader(envSchema.parse({
      AUTH_TRUSTED_PROXY_HEADER: 'x-forwarded-for',
      INTERNAL_ROUTES: 'unproxied-only',
    }))).toBe('x-forwarded-for');
  });

  it('reaches the app dependencies built from the environment', async () => {
    const environment = {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgres://unused:unused@127.0.0.1:9/unused',
      REALTIME_TRANSPORT: 'in-process',
      APP_BASE_URL: 'http://localhost:48730',
      BETTER_AUTH_SECRET: 'internal-route-source-secret-of-32-chars',
      AUTH_TRUSTED_PROXY_HEADER: 'x-forwarded-for',
    };
    for (const [internalRoutes, expected] of [['unproxied-only', 'x-forwarded-for'], ['any-source', null]] as const) {
      const deps = createDeps(envSchema.parse({ ...environment, INTERNAL_ROUTES: internalRoutes }));
      expect(deps.internalRoutesProxyHeader).toBe(expected);
      await deps.close();
    }
  });

  it.each([
    ['without a proxy header', {}],
    ['with direct client addresses', { AUTH_TRUSTED_PROXY_HEADER: 'direct' }],
  ])('rejects unproxied-only %s', (_case, environment) => {
    const parsed = envSchema.safeParse({ ...environment, INTERNAL_ROUTES: 'unproxied-only' });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.flatten().fieldErrors.INTERNAL_ROUTES).toContain(
        'INTERNAL_ROUTES=unproxied-only needs AUTH_TRUSTED_PROXY_HEADER to name the header the proxy sets',
      );
    }
  });
});

describe('unproxiedInternalRoutes', () => {
  const warn = vi.fn<(message: string) => void>();
  const app = (proxyHeader: string | null) => {
    const hono = new Hono();
    hono.use(INTERNAL_ROUTE_PATTERN, unproxiedInternalRoutes(proxyHeader, { warn }));
    hono.get('/api/internal/readiness', (c) => c.text('ok'));
    hono.get('/api/public/page', (c) => c.text('ok'));
    return hono;
  };

  it('answers not found when the proxy header is present, whatever its value, and logs the refusal without it', async () => {
    warn.mockClear();
    for (const value of ['203.0.113.7', '', 'unknown']) {
      const response = await app('x-forwarded-for').request('/api/internal/readiness', { headers: { 'x-forwarded-for': value } });
      expect(response.status).toBe(404);
    }
    expect(warn.mock.calls).toEqual(Array.from({ length: 3 }, () => [
      'Refused GET "/api/internal/readiness": internal routes are not served through the proxy',
    ]));
  });

  it('logs a refused path containing an encoded line break on one line', async () => {
    warn.mockClear();
    const response = await app('x-forwarded-for').request('/api/internal/readiness%0AForged%20entry', { headers: { 'x-forwarded-for': '203.0.113.7' } });
    expect(response.status).toBe(404);
    expect(warn.mock.calls).toEqual([['Refused GET "/api/internal/readiness\\nForged entry": internal routes are not served through the proxy']]);
  });

  it('serves a request without the proxy header, as a port-forward sends it', async () => {
    expect(await app('x-forwarded-for').request('/api/internal/readiness')).toHaveProperty('status', 200);
  });

  it('leaves other routes and an unguarded deployment alone', async () => {
    const proxied = { headers: { 'x-forwarded-for': '203.0.113.7' } };
    expect(await app('x-forwarded-for').request('/api/public/page', proxied)).toHaveProperty('status', 200);
    expect(await app(null).request('/api/internal/readiness', proxied)).toHaveProperty('status', 200);
  });
});
