import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { Agent, request as httpsRequest } from 'node:https';
import { connect } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import type { z } from 'zod';

import type { publicOfferOutputSchema } from '#core/contract/index.js';

export const REHEARSAL = {
  tenant: 'acme',
  platform: 'platform.example',
  platformAddress: 'acme.platform.example',
  main: 'main.example.com',
  shop: 'shop.example.com',
  upstream: 'app:48730',
  internalUpstream: 'app:48732',
} as const;

export const STAND_IN_HEADER = 'x-stand-in-storefront';

export const EDGE_STAGES = ['external', 'challenge', 'builtin'] as const;
export type EdgeStage = (typeof EDGE_STAGES)[number];

export interface EdgePorts {
  app: number;
  internal: number;
  standIn: number;
  https: number;
  http: number;
  admin: number;
}

const loopback = (port: number): string => `127.0.0.1:${String(port)}`;

const externalSites = (ports: EdgePorts, challengeReachesApp: boolean): string => `
https://${REHEARSAL.shop} {
	reverse_proxy ${loopback(ports.standIn)}
}

http://${REHEARSAL.shop} {
${challengeReachesApp ? `	handle /.well-known/together-domain-check {
		reverse_proxy ${loopback(ports.app)} {
			header_up X-Forwarded-For {remote_host}
		}
	}
` : ''}	handle {
		reverse_proxy ${loopback(ports.standIn)}
	}
}
`;

export const edgeConfig = (repositoryCaddyfile: string, stage: EdgeStage, ports: EdgePorts, storage: string): string => {
  if (!repositoryCaddyfile.startsWith('{\n')) throw new Error('The repository Caddyfile no longer starts with its global options');
  const options = `{
	admin ${loopback(ports.admin)}
	default_bind 127.0.0.1
	https_port ${String(ports.https)}
	http_port ${String(ports.http)}
	local_certs
	skip_install_trust
	storage file_system ${storage}
`;
  const shared = (options + repositoryCaddyfile.slice(2))
    .replaceAll(REHEARSAL.upstream, loopback(ports.app))
    .replaceAll(REHEARSAL.internalUpstream, loopback(ports.internal));
  return stage === 'builtin' ? shared : shared + externalSites(ports, stage === 'challenge');
};

export const manualApprovalSql = (customDomainsDoc: string, domain: string): string => {
  const section = customDomainsDoc.split('### Manual mode\n')[1];
  const statement = section === undefined ? undefined : /```sql\n([\s\S]*?)```/u.exec(section)?.[1];
  if (statement?.includes("'shop.example.net'") !== true) throw new Error('docs/custom-domains.md no longer contains the manual approval statement');
  if (!/^[a-z0-9.-]+$/u.test(domain)) throw new Error(`Not a domain name: ${domain}`);
  return statement.replaceAll("'shop.example.net'", `'${domain}'`);
};

type PublicOffer = z.infer<typeof publicOfferOutputSchema>;

const escapeHtml = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

const htmlPage = (title: string, body: string, product?: PublicOffer['products'][number]): string => {
  const structuredData = product === undefined ? '' : `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.title,
    offers: { '@type': 'Offer', price: (product.priceCents / 100).toFixed(2), priceCurrency: product.currency },
  }).replaceAll('<', '\\u003c')}</script>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>${structuredData}</head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
};

export interface StandInPage {
  type: string;
  body: string;
}

const link = (href: string, label: string): string => `<p><a href="${href}">${escapeHtml(label)}</a></p>`;

export const standInPage = (offer: PublicOffer, path: string): StandInPage | null => {
  const html = (body: string): StandInPage => ({ type: 'text/html; charset=utf-8', body });
  const shop = `https://${REHEARSAL.shop}`;
  const main = `https://${REHEARSAL.main}`;
  const addresses = [
    '/',
    ...offer.products.map(({ slug }) => `/products/${slug}`),
    ...offer.salesLinks.map(({ slug }) => `/sets/${slug}`),
    '/pages/about',
  ];
  if (path === '/') return html(htmlPage('Stand-in shop', addresses.slice(1).map((address) => link(address, address)).join('')));
  if (path === '/sitemap.xml') {
    return { type: 'application/xml', body: `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${addresses.map((address) => `<url><loc>${shop}${address}</loc></url>`).join('')}</urlset>` };
  }
  if (path === '/pages/about' || path === '/cart') return html(htmlPage(`Stand-in ${path}`, ''));
  const [, section, slug] = path.split('/');
  const returnAddress = encodeURIComponent(`${shop}${path}`);
  const product = section === 'products' ? offer.products.find((entry) => entry.slug === slug) : undefined;
  if (product !== undefined) return html(htmlPage(product.title, link(`${main}/checkout/${product.id}?return=${returnAddress}`, 'Buy'), product));
  const salesLink = section === 'sets' ? offer.salesLinks.find((entry) => entry.slug === slug) : undefined;
  return salesLink === undefined ? null : html(htmlPage(salesLink.heading, link(`${main}/offer/${salesLink.slug}?return=${returnAddress}`, 'Buy')));
};

export const SLOW_PATH = '/slow';

export const createStandIn = (readOffer: () => Promise<PublicOffer>, slowMs = 3_000): Server =>
  createServer((request, response) => {
    void (async () => {
      const { pathname } = new URL(request.url ?? '/', `https://${REHEARSAL.shop}`);
      response.setHeader(STAND_IN_HEADER, '1');
      if (pathname === SLOW_PATH) {
        response.write('started\n');
        await delay(slowMs);
        response.end('finished\n');
        return;
      }
      const page = standInPage(await readOffer(), pathname);
      response.writeHead(page === null ? 404 : 200, { 'content-type': page?.type ?? 'text/plain' });
      response.end(page?.body ?? 'Not found');
    })().catch((cause: unknown) => {
      response.statusCode = 502;
      response.end(String(cause));
    });
  });

export const createNameProxy = (targets: ReadonlyMap<string, number>): Server => {
  const server = createServer((request, response) => {
    const url = URL.canParse(request.url ?? '') ? new URL(request.url ?? '') : null;
    const port = url === null ? undefined : targets.get(`${url.hostname}:${url.port || '80'}`);
    if (url === null || port === undefined) {
      response.writeHead(403).end('This name is not part of the rehearsal\n');
      return;
    }
    const forwarded = httpRequest(
      { host: '127.0.0.1', port, method: request.method, path: `${url.pathname}${url.search}`, headers: { host: url.host, ...request.headers } },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    forwarded.on('error', () => response.destroy());
    request.pipe(forwarded);
  });
  server.on('connect', (request, client, head) => {
    const port = targets.get(request.url ?? '');
    if (port === undefined) {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const tunnel = connect(port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      tunnel.write(head);
      tunnel.pipe(client).pipe(tunnel);
    });
    tunnel.on('error', () => client.destroy());
    client.on('error', () => tunnel.destroy());
  });
  return server;
};

export interface ProbeOptions {
  host: string;
  httpsPort: number;
  httpPort: number;
  ca: string;
  paths: readonly string[];
  pauseMs: number;
  timeoutMs: number;
  signal: AbortSignal;
}

type ProbeKind = 'new connection' | 'kept connection' | 'http redirect' | 'open request';

export interface ProbeAnswer {
  kind: ProbeKind;
  path: string;
  startedAt: number;
  endedAt: number;
  upstream: 'stand-in' | 'built-in' | null;
  status: number | null;
  failure: string | null;
}

interface Reply {
  status: number;
  location: string | undefined;
  standIn: boolean;
}

const PROBE_REDIRECTS = 5;

const requestOnce = (url: URL, options: ProbeOptions, agent: Agent | false): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:';
    const shared = {
      host: '127.0.0.1',
      path: `${url.pathname}${url.search}`,
      headers: { host: url.host },
      signal: AbortSignal.timeout(options.timeoutMs),
    };
    const onAnswer = (answer: IncomingMessage): void => {
      answer.resume();
      answer.on('error', reject);
      answer.on('end', () => {
        resolve({ status: answer.statusCode ?? 0, location: answer.headers.location, standIn: answer.headers[STAND_IN_HEADER] !== undefined });
      });
    };
    const sent = secure
      ? httpsRequest({ ...shared, port: options.httpsPort, servername: url.hostname, ca: options.ca, agent }, onAnswer)
      : httpRequest({ ...shared, port: options.httpPort, agent: false }, onAnswer);
    sent.on('error', reject);
    sent.end();
  });

const probeOnce = async (kind: ProbeKind, path: string, options: ProbeOptions, agent: Agent | false): Promise<ProbeAnswer> => {
  const startedAt = Date.now();
  const ended = (upstream: ProbeAnswer['upstream'], status: number | null, failure: string | null): ProbeAnswer =>
    ({ kind, path, startedAt, endedAt: Date.now(), upstream, status, failure });
  let url = new URL(path, `${kind === 'http redirect' ? 'http' : 'https'}://${options.host}`);
  try {
    for (let redirects = 0; redirects <= PROBE_REDIRECTS; redirects += 1) {
      const reply = await requestOnce(url, options, agent);
      const upstream = reply.standIn ? 'stand-in' : 'built-in';
      if (reply.status >= 300 && reply.status < 400 && reply.location !== undefined) {
        url = new URL(reply.location, url);
        if (url.hostname !== options.host) return ended(upstream, reply.status, `redirected to ${url.host}`);
        continue;
      }
      const missingSlowPage = kind === 'open request' && !reply.standIn && reply.status === 404;
      const answered = (reply.status >= 200 && reply.status < 300) || missingSlowPage;
      return ended(upstream, reply.status, answered ? null : `status ${String(reply.status)}`);
    }
    return ended(null, null, 'too many redirects');
  } catch (cause) {
    return ended(null, null, cause instanceof Error ? cause.message : String(cause));
  }
};

export const runProbe = async (options: ProbeOptions): Promise<ProbeAnswer[]> => {
  const answers: ProbeAnswer[] = [];
  const keptConnection = new Agent({ keepAlive: true, maxSockets: 1 });
  const repeat = async (kind: ProbeKind, paths: readonly string[], agent: Agent | false): Promise<void> => {
    for (let turn = 0; !options.signal.aborted; turn += 1) {
      answers.push(await probeOnce(kind, paths[turn % paths.length] ?? '/', options, agent));
      await delay(options.pauseMs);
    }
  };
  await Promise.all([
    repeat('new connection', options.paths, false),
    repeat('kept connection', options.paths, keptConnection),
    repeat('http redirect', options.paths, false),
    repeat('open request', [SLOW_PATH], false),
  ]);
  keptConnection.destroy();
  return answers;
};

export const summariseProbe = (answers: readonly ProbeAnswer[]): string => {
  const kinds = [...new Set(answers.map(({ kind }) => kind))];
  const count = (kind: ProbeKind, matches: (answer: ProbeAnswer) => boolean): string =>
    String(answers.filter((answer) => answer.kind === kind && matches(answer)).length);
  const upstreams = answers.filter(({ failure }) => failure === null).sort((a, b) => a.endedAt - b.endedAt);
  const switches = upstreams.flatMap((answer, index) => {
    const previous = upstreams[index - 1];
    return previous === undefined || previous.upstream === answer.upstream ? [] : [`${new Date(answer.endedAt).toISOString()} ${String(previous.upstream)} -> ${String(answer.upstream)} (${answer.kind})`];
  });
  const failures = answers.filter(({ failure }) => failure !== null);
  return [
    'kind | requests | stand-in | built-in | failed',
    ...kinds.map((kind) => [
      kind,
      count(kind, () => true),
      count(kind, ({ upstream, failure }) => upstream === 'stand-in' && failure === null),
      count(kind, ({ upstream, failure }) => upstream === 'built-in' && failure === null),
      count(kind, ({ failure }) => failure !== null),
    ].join(' | ')),
    ...switches,
    ...failures.slice(0, 20).map(({ startedAt, kind, path, failure }) => `FAILED ${new Date(startedAt).toISOString()} ${kind} ${path}: ${String(failure)}`),
    `requests: ${String(answers.length)}, failed: ${String(failures.length)}`,
  ].join('\n');
};
