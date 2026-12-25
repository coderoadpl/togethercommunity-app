import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { publicOfferOutputSchema } from '#core/contract/index.js';

import { rootDir } from './server-harness.js';
import {
  createNameProxy, createStandIn, edgeConfig, manualApprovalSql, STAND_IN_HEADER, standInPage, summariseProbe, type EdgePorts, type ProbeAnswer,
} from './storefront-rehearsal-parts.js';

const offer = publicOfferOutputSchema.parse({
  tenant: { slug: 'acme', name: 'Acme' },
  contentVersion: 1,
  products: [{
    id: 'product-1', type: 'physical', slug: 'bundle', title: 'Bundle </script> <b>', description: '', coverUrl: null,
    priceCents: 14_900, currency: 'PLN', prices: [],
  }],
  salesLinks: [{ id: 'link-1', slug: 'starter-set', heading: 'Starter set', description: '', totalCents: 19_800, currency: 'PLN' }],
});

const servers: Server[] = [];
const listen = async (server: Server): Promise<number> => {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No port');
  return address.port;
};

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
});

const ports: EdgePorts = { app: 1001, internal: 1002, standIn: 1003, https: 1004, http: 1005, admin: 1006 };

describe('edgeConfig', () => {
  const build = async (stage: 'external' | 'challenge' | 'builtin'): Promise<string> =>
    edgeConfig(await readFile(join(rootDir, 'Caddyfile'), 'utf8'), stage, ports, '/tmp/edge');

  it('keeps the sites of the repository Caddyfile and points them at loopback ports', async () => {
    const config = await build('builtin');
    expect(config).toContain('ask http://127.0.0.1:1002/internal/domain-check');
    expect(config).toContain('reverse_proxy 127.0.0.1:1001');
    expect(config).toContain('skip_install_trust');
    expect(config).not.toContain('app:');
    expect(config).not.toContain('shop.example.com');
  });

  it('sends the shop address to the stand-in until the switch, and the challenge path to the app from step 1', async () => {
    const [external, challenge] = [await build('external'), await build('challenge')];
    expect(external.match(/reverse_proxy 127\.0\.0\.1:1003/gu)).toHaveLength(2);
    expect(challenge.match(/reverse_proxy 127\.0\.0\.1:1003/gu)).toHaveLength(2);
    expect(external).not.toContain('handle /.well-known/together-domain-check');
    expect(challenge).toContain('handle /.well-known/together-domain-check');
  });

  it('refuses a Caddyfile it does not understand', () => {
    expect(() => edgeConfig('example.com {\n}\n', 'builtin', ports, '/tmp/edge')).toThrow('global options');
  });
});

describe('manualApprovalSql', () => {
  it('takes the statement from the documentation and names the given domain', async () => {
    const statement = manualApprovalSql(await readFile(join(rootDir, 'docs/custom-domains.md'), 'utf8'), 'shop.example.com');
    expect(statement).toContain("domain = 'shop.example.com'");
    expect(statement).toContain('INSERT INTO surface_assignment_events');
    expect(statement).not.toContain('shop.example.net');
  });

  it('refuses text that is not a domain name', async () => {
    const doc = await readFile(join(rootDir, 'docs/custom-domains.md'), 'utf8');
    expect(() => manualApprovalSql(doc, "x' OR true --")).toThrow('Not a domain name');
    expect(() => manualApprovalSql('', 'shop.example.com')).toThrow('no longer contains');
  });
});

describe('stand-in storefront', () => {
  it('states the product and the price of the public offer without letting a title break out of the markup', () => {
    const page = standInPage(offer, '/products/bundle')?.body ?? '';
    expect(page).toContain('"price":"149.00","priceCurrency":"PLN"');
    expect(page).not.toContain('</script> <b>');
    expect(page).toContain('/checkout/product-1?return=https%3A%2F%2Fshop.example.com%2Fproducts%2Fbundle');
  });

  it('lists every product and sales link in its sitemap', () => {
    const sitemap = standInPage(offer, '/sitemap.xml')?.body;
    expect(sitemap).toContain('https://shop.example.com/products/bundle');
    expect(sitemap).toContain('https://shop.example.com/sets/starter-set');
  });

  it('marks its answers and does not know the built-in addresses', async () => {
    const port = await listen(createStandIn(async () => offer, 1));
    const known = await fetch(`http://127.0.0.1:${String(port)}/sets/starter-set`);
    const unknown = await fetch(`http://127.0.0.1:${String(port)}/p/bundle`);
    expect([known.status, unknown.status]).toEqual([200, 404]);
    expect(known.headers.get(STAND_IN_HEADER)).toBe('1');
  });
});

describe('createNameProxy', () => {
  const ask = (proxyPort: number, url: string, headers = { host: new URL(url).host }): Promise<number | undefined> =>
    new Promise((resolve, reject) => {
      request({ host: '127.0.0.1', port: proxyPort, path: url, headers }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject).end();
    });

  it('reaches the names it maps, with their Host, and refuses every other name', async () => {
    const hosts: (string | undefined)[] = [];
    const target = await listen(createServer((incoming, response) => {
      hosts.push(incoming.headers.host);
      response.end();
    }));
    const proxy = await listen(createNameProxy(new Map([['shop.example.com:80', target]])));
    expect(await ask(proxy, 'http://shop.example.com/products/bundle')).toBe(200);
    expect(await ask(proxy, 'http://other.example.com/')).toBe(403);
    expect(hosts).toEqual(['shop.example.com']);
  });

  it('keeps a Host that names another address than the upstream', async () => {
    const hosts: (string | undefined)[] = [];
    const target = await listen(createServer((incoming, response) => {
      hosts.push(incoming.headers.host);
      response.end();
    }));
    const proxy = await listen(createNameProxy(new Map([['app:48730', target]])));
    expect(await ask(proxy, 'http://app:48730/shop', { host: 'shop.example.com' })).toBe(200);
    expect(hosts).toEqual(['shop.example.com']);
  });
});

describe('summariseProbe', () => {
  const answer = (endedAt: number, upstream: ProbeAnswer['upstream'], failure: string | null = null): ProbeAnswer =>
    ({ kind: 'new connection', path: '/', startedAt: endedAt - 1, endedAt, upstream, status: 200, failure });

  it('counts failures apart from answers and names the moment the upstream changed', () => {
    const summary = summariseProbe([answer(1, 'stand-in'), answer(2, null, 'socket hang up'), answer(3, 'built-in')]);
    expect(summary).toContain('new connection | 3 | 1 | 1 | 1');
    expect(summary).toContain('stand-in -> built-in');
    expect(summary).toContain('socket hang up');
    expect(summary.endsWith('requests: 3, failed: 1')).toBe(true);
  });
});
