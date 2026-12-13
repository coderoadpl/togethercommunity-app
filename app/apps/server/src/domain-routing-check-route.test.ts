import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { signDomainRouting } from '#adapters/crypto/domain-routing-hmac.js';
import { DOMAIN_ROUTING_CHECK_PATH } from '#core/domain/domain-routing-challenge.js';
import type { AppVars } from './app-vars.js';
import { registerDomainRoutingCheck } from './domain-routing-check-route.js';

const secret = 'synthetic-route-key'.repeat(2);
const nonce = '01'.repeat(16);
const probe = `${DOMAIN_ROUTING_CHECK_PATH}?nonce=${nonce}`;
const host = 'shop.example.net';

const harness = (key?: string, trusted: string | null = null, now?: () => number) => {
  const app = new Hono<AppVars>();
  registerDomainRoutingCheck(app, key, trusted, now);
  app.get('*', () => new Response('fallback'));
  return app;
};

describe('public domain routing challenge', () => {
  it('signs the actual canonical Host, ignoring forwarded hosts and tenant selectors', async () => {
    const response = await harness(secret).request(probe, { headers: {
      host: 'SHOP.EXAMPLE.NET.:80', 'x-forwarded-host': 'ignored.example.org', 'x-tenant': 'ignored',
      origin: 'https://other.example.net',
    } });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(response.headers.get('etag')).toBeNull();
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(await response.text()).toBe(signDomainRouting(secret, host, nonce));
  });

  it('responds with an empty no-store 404 while disabled and never signs another method or path', async () => {
    const disabled = await harness().request(probe, { headers: { host } });
    expect(disabled.status).toBe(404);
    expect(disabled.headers.get('cache-control')).toBe('no-store');
    expect(await disabled.text()).toBe('');
    const app = harness(secret);
    const head = await app.request(probe, { method: 'HEAD', headers: { host } });
    expect(head.status).toBe(405);
    expect(head.headers.get('allow')).toBe('GET');
    expect(head.headers.get('cache-control')).toBe('no-store');
    expect(await head.text()).toBe('');
    expect((await app.request(probe, { method: 'POST', headers: { host } })).status).toBe(404);
    const encoded = probe.replace('together', '%74ogether');
    expect((await app.request(encoded, { headers: { host } })).status).toBe(404);
    expect(await (await app.request(probe.replace('?', '/?'), { headers: { host } })).text()).toBe('fallback');
  });

  it.each([undefined, 'shop.example.net:0', 'shop.example.net:65536', 'shop.example.net:', 'shop.example.net/path',
    'guest@shop.example.net', 'shop.example.net, shop.example.net', '192.0.2.3', 'shop.home.arpa', 'shop.example.net:1:2',
    `${'a'.repeat(256)}.example.net`])('rejects invalid Host %s', async (authority) => {
    const response = await harness(secret).request(probe, authority === undefined ? undefined : { headers: { host: authority } });
    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe('');
  });

  it.each(['', `nonce=${nonce}&nonce=${nonce}`, `nonce=${nonce}&extra=1`, `nonce=%30${nonce.slice(1)}`, 'nonce=ABC',
    `nonce=${'ab'.repeat(100)}`])('requires the complete raw query to be one nonce: %s', async (query) => {
    const response = await harness(secret).request(`${DOMAIN_ROUTING_CHECK_PATH}?${query}`, { headers: { host } });
    expect(response.status).toBe(400);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe('');
  });

  it('uses the shared attribution bucket rather than untrusted request IP headers', async () => {
    let now = 59_000;
    const app = harness(secret, null, () => now);
    const responses = await Promise.all(Array.from({ length: 121 }, (_, index) => app.request(probe, {
      headers: { host, 'x-forwarded-for': `192.0.2.${index + 1}` },
    })));
    expect(responses.filter((response) => response.status === 200)).toHaveLength(120);
    const limited = responses.find((response) => response.status === 429);
    expect(limited?.headers.get('retry-after')).toBe('1');
    expect(limited?.headers.get('cache-control')).toBe('no-store');
    now = 60_000;
    expect((await app.request(probe, { headers: { host } })).status).toBe(200);
  });

  it('counts unattributable trusted addresses in the same shared bucket', async () => {
    const app = harness(secret, 'x-verified-client-ip', () => 10_000);
    for (let index = 0; index < 120; index += 1) {
      expect((await app.request(probe, { headers: { host, 'x-verified-client-ip': '::ffff:c000:201' } })).status).toBe(200);
    }
    for (const headers of [{ host }, { host, 'x-verified-client-ip': 'invalid' }]) {
      const response = await app.request(probe, { headers });
      expect(response.status).toBe(429);
      expect(response.headers.get('retry-after')).toBe('50');
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect((await app.request(probe, { headers: { host, 'x-verified-client-ip': '192.0.2.1' } })).status).toBe(200);
  });

  it.each([
    ['2001:db8:1:2::1', '2001:0db8:0001:0002:ffff::2', 429],
    ['2001:db8:1:2::1', '2001:db8:1:3::1', 200],
    ['::ffff:192.0.2.1', '192.0.2.1', 429],
    ['::FFFF:c000:201', '192.0.2.1', 429],
    ['192.0.2.1', '192.0.2.2', 200],
  ] as const)('buckets %s and %s with second status %s', async (first, second, status) => {
    const app = harness(secret, 'x-verified-client-ip', () => 10_000);
    for (let index = 0; index < 120; index += 1) {
      expect((await app.request(probe, { headers: { host, 'x-verified-client-ip': first } })).status).toBe(200);
    }
    expect((await app.request(probe, { headers: { host, 'x-verified-client-ip': second } })).status).toBe(status);
  });

  it('enforces the global window even when every trusted IP is distinct', async () => {
    const app = harness(secret, 'x-verified-client-ip', () => 10_000);
    const responses = await Promise.all(Array.from({ length: 1_201 }, (_, index) => app.request(probe, {
      headers: { host, 'x-verified-client-ip': `2001:db8:0:${(index + 1).toString(16)}::1` },
    })));
    expect(responses.filter(({ status }) => status === 200)).toHaveLength(1_200);
    expect(responses.find(({ status }) => status === 429)?.headers.get('retry-after')).toBe('50');
  });
});
