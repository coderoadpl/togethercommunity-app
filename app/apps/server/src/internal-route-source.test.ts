import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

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
  const app = (proxyHeader: string | null) => {
    const hono = new Hono();
    hono.use(INTERNAL_ROUTE_PATTERN, unproxiedInternalRoutes(proxyHeader));
    hono.get('/api/internal/readiness', (c) => c.text('ok'));
    hono.get('/api/public/page', (c) => c.text('ok'));
    return hono;
  };

  it('answers not found when the proxy header is present, whatever its value', async () => {
    for (const value of ['203.0.113.7', '', 'unknown']) {
      const response = await app('x-forwarded-for').request('/api/internal/readiness', { headers: { 'x-forwarded-for': value } });
      expect(response.status).toBe(404);
    }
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
